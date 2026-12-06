'use strict'

const mqtt = require('mqtt')
const fs = require('node:fs')
const path = require('node:path')
const { StateParser } = require('../lib/cardata-parse')
const { nextBackoffMs } = require('../lib/cardata-client')

// BMW staat één streamverbinding per account toe; alle voertuigen van dat account komen
// over die ene verbinding. Gebruik dus één cardata-stream-node per account. Een tweede
// verbruiker (nog een Node-RED, een testscript) duwt deze van de broker af.
const MQTT_CLIENT_ID_PREFIX = 'venus-cardata-'

// Pas na zo lang verbonden zijn telt een verbinding als geslaagd en begint de wachttijd
// weer bij 5 s. Anders duwen twee verbruikers elkaar elke 5 s van de broker af.
const STABIEL_NA_MS = 60 * 1000

/**
 * Verbindt met de CarData-stream, parseert naar paden, en stuurt de volledige toestand
 * (de stream levert alleen wijzigingen) door naar victron-virtual. Bewaart die toestand
 * ook op schijf, zodat een herstart van Node-RED het apparaat niet leeg laat te staan.
 */
module.exports = function (RED) {
  function CardataStreamNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const account = RED.nodes.getNode(config.account)
    if (!account) {
      node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-stream.status.noAccount') })
      return
    }

    const stateFile = path.join(RED.settings.userDir || '.', 'cardata', account.id + '.state.json')
    const parser = new StateParser({ home: account.homeLocation })

    // De bewaarde toestand gaat NIET meteen naar buiten: victron-virtual zet bij elk bericht
    // LastUpdated/EvContact (en bij een positie LastUpdated/Location) op nu, en dan lijkt
    // dagen oude informatie na een herstart vers uit de auto. victron-virtual bewaart Soc,
    // TargetSoc en Odometer zelf. De toestand vult alleen de berichten aan die de auto
    // daarna stuurt (BMW stuurt alleen wijzigingen).
    try {
      parser.restore(JSON.parse(fs.readFileSync(stateFile, 'utf8')))
      node.status({ fill: 'blue', shape: 'dot', text: RED._('cardata-stream.status.restored', { n: Object.keys(parser.state).length }) })
    } catch (err) { /* geen eerdere toestand, of onleesbaar: begin leeg */ }

    // Zonder thuislocatie geen /AtSite, en zonder /AtSite koppelt victron-virtual de auto
    // nooit aan de gekozen EV-lader. Dat gaat stil mis, dus hier melden.
    if (!account.homeLocation) node.warn(RED._('cardata-stream.warn.noHome'))

    let saveTimer = null
    function saveStateSoon () {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        fs.mkdir(path.dirname(stateFile), { recursive: true }, (err) => {
          if (err) return node.warn(RED._('cardata-stream.warn.saveFailed', { error: err.message }))
          fs.writeFile(stateFile, JSON.stringify(parser.state), (err2) => {
            if (err2) node.warn(RED._('cardata-stream.warn.saveFailed', { error: err2.message }))
          })
        })
      }, 2000)
    }

    let client = null
    let closed = false
    let reconnectTimer = null
    let attempt = 0
    let verbondenSinds = 0
    let wachtOpEinde = false

    function subscribe () {
      client.subscribe(account.client.subscribeTopic(), { qos: 0 })
    }

    // mqtt.js verbindt zelf standaard elke seconde opnieuw met het wachtwoord van de eerste
    // verbinding. Is dat id_token verlopen, dan bestookt dat BMW's broker (één verbinding per
    // account) met afgewezen pogingen. Daarom zetten we dat uit en plannen we zelf: met
    // backoff, en elke poging met de actuele tokens.
    function scheduleReconnect () {
      if (closed) return
      clearTimeout(reconnectTimer)
      const wait = nextBackoffMs(attempt++)
      node.status({ fill: 'yellow', shape: 'ring', text: RED._('cardata-stream.status.reconnecting', { s: Math.round(wait / 1000) }) })
      reconnectTimer = setTimeout(connect, wait)
    }

    function connect () {
      if (closed) return
      clearTimeout(reconnectTimer)
      if (account.client.secondsLeft() <= 0) {
        // Verlopen token: opnieuw verbinden heeft geen zin. De 'tokens'-gebeurtenis na een
        // geslaagde vernieuwing verbindt zelf weer.
        node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-stream.status.tokenExpired') })
        return
      }
      let opts
      try {
        opts = account.client.streamOptions(MQTT_CLIENT_ID_PREFIX + node.id)
      } catch (err) {
        node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-stream.status.notLoggedIn') })
        return
      }
      const mine = mqtt.connect(Object.assign({}, opts, { reconnectPeriod: 0 }))
      client = mine
      mine.on('connect', () => {
        verbondenSinds = Date.now()
        subscribe()
        node.status({ fill: 'green', shape: 'dot', text: RED._('cardata-stream.status.connected') })
      })
      mine.on('message', (topic, payload) => {
        let data
        try {
          data = JSON.parse(payload.toString())
        } catch (err) {
          return
        }
        const result = parser.parse(data)
        if (!result) return
        result.warnings.forEach((w) => node.warn(w))
        saveStateSoon()
        node.status({
          fill: 'green',
          shape: 'dot',
          text: new Date().toLocaleTimeString() + ' · ' + RED._('cardata-stream.status.fields', { n: Object.keys(result.state).length })
        })
        node.send([
          { payload: Object.assign({}, result.state), updated: result.updated },
          result.unknown.length ? { payload: result.unknown.join('\n') } : null
        ])
      })
      // De broker zegt bij MQTT v5 waarom hij de verbinding sluit; 0x8E (session taken
      // over) betekent dat een andere verbruiker op hetzelfde account is verbonden.
      mine.on('disconnect', (packet) => {
        node.warn(RED._('cardata-stream.warn.disconnected', { code: '0x' + Number(packet && packet.reasonCode).toString(16) }))
      })
      mine.on('close', () => {
        // Alleen de huidige verbinding plant een nieuwe; een bewust afgesloten oude niet.
        if (closed || mine !== client) return
        if (verbondenSinds && Date.now() - verbondenSinds >= STABIEL_NA_MS) attempt = 0
        verbondenSinds = 0
        scheduleReconnect()
      })
      mine.on('error', (err) => node.error(err.message))
    }

    // Bij elke tokenvernieuwing moet de verbinding opnieuw: het wachtwoord (id_token) van
    // de vorige verbinding werkt dan niet meer, en de broker controleert dat alleen bij
    // het verbinden zelf, niet lopend.
    //
    // Twee 'tokens'-gebeurtenissen vlak na elkaar mogen geen twee verbindingen opleveren:
    // staat er al een herverbinding klaar, dan gebruikt die vanzelf de nieuwste tokens.
    function opNieuweTokens () {
      attempt = 0
      clearTimeout(reconnectTimer)
      if (wachtOpEinde) return
      const oud = client
      client = null
      if (!oud) return connect()
      wachtOpEinde = true
      oud.end(true, {}, () => {
        wachtOpEinde = false
        connect()
      })
    }
    account.client.on('tokens', opNieuweTokens)

    if (account.client.tokens) connect()
    else node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-stream.status.notLoggedIn') })

    node.on('close', function (done) {
      closed = true
      clearTimeout(saveTimer)
      clearTimeout(reconnectTimer)
      account.client.removeListener('tokens', opNieuweTokens)
      if (client) client.end(true, {}, done)
      else done()
    })
  }

  RED.nodes.registerType('cardata-stream', CardataStreamNode)
}
