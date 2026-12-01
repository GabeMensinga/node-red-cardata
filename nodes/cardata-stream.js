'use strict'

const mqtt = require('mqtt')
const fs = require('node:fs')
const path = require('node:path')
const { StateParser } = require('../lib/cardata-parse')
const { nextBackoffMs } = require('../lib/cardata-client')

// Uniek per node: twee cardata-stream-nodes (twee voertuigen) met hetzelfde MQTT
// client-ID zouden elkaar van de broker af duwen bij het verbinden.
const MQTT_CLIENT_ID_PREFIX = 'venus-cardata-'

// Node-RED maakt de nodes één voor één aan; een bericht uit de constructor komt aan voordat
// de nodes stroomafwaarts bestaan en verdwijnt dan stil. Even wachten lost dat op.
const RESTORE_DELAY_MS = 2000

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

    let restoreTimer = null
    try {
      Object.assign(parser.state, JSON.parse(fs.readFileSync(stateFile, 'utf8')))
      restoreTimer = setTimeout(() => {
        node.send([{ payload: Object.assign({}, parser.state) }, null])
        node.status({ fill: 'blue', shape: 'dot', text: RED._('cardata-stream.status.restored', { n: Object.keys(parser.state).length }) })
      }, RESTORE_DELAY_MS)
    } catch (err) { /* geen eerdere toestand, of onleesbaar: begin leeg */ }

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
        attempt = 0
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
      mine.on('close', () => {
        // Alleen de huidige verbinding plant een nieuwe; een bewust afgesloten oude niet.
        if (closed || mine !== client) return
        scheduleReconnect()
      })
      mine.on('error', (err) => node.warn(err.message))
    }

    // Bij elke tokenvernieuwing moet de verbinding opnieuw: het wachtwoord (id_token) van
    // de vorige verbinding werkt dan niet meer, en de broker controleert dat alleen bij
    // het verbinden zelf, niet lopend.
    function opNieuweTokens () {
      const oud = client
      client = null
      attempt = 0
      if (oud) oud.end(true, {}, connect)
      else connect()
    }
    account.client.on('tokens', opNieuweTokens)

    if (account.client.tokens) connect()
    else node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-stream.status.notLoggedIn') })

    node.on('close', function (done) {
      closed = true
      clearTimeout(saveTimer)
      clearTimeout(restoreTimer)
      clearTimeout(reconnectTimer)
      account.client.removeListener('tokens', opNieuweTokens)
      if (client) client.end(true, {}, done)
      else done()
    })
  }

  RED.nodes.registerType('cardata-stream', CardataStreamNode)
}
