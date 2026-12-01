'use strict'

const mqtt = require('mqtt')
const fs = require('node:fs')
const path = require('node:path')
const { StateParser } = require('../lib/cardata-parse')

// Uniek per node: twee cardata-stream-nodes (twee voertuigen) met hetzelfde MQTT
// client-ID zouden elkaar van de broker af duwen bij het verbinden.
const MQTT_CLIENT_ID_PREFIX = 'venus-cardata-'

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

    try {
      Object.assign(parser.state, JSON.parse(fs.readFileSync(stateFile, 'utf8')))
      node.send([{ payload: Object.assign({}, parser.state) }, null])
      node.status({ fill: 'blue', shape: 'dot', text: RED._('cardata-stream.status.restored', { n: Object.keys(parser.state).length }) })
    } catch (err) { /* geen eerdere toestand, of onleesbaar: begin leeg */ }

    let saveTimer = null
    function saveStateSoon () {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(() => {
        fs.mkdir(path.dirname(stateFile), { recursive: true }, () => {
          fs.writeFile(stateFile, JSON.stringify(parser.state), () => {})
        })
      }, 2000)
    }

    let client = null
    let closed = false

    function subscribe () {
      const topic = account.client.subscribeTopic()
      client.subscribe(topic, { qos: 0 })
    }

    function connect () {
      if (closed) return
      let opts
      try {
        opts = account.client.streamOptions(MQTT_CLIENT_ID_PREFIX + node.id)
      } catch (err) {
        node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-stream.status.notLoggedIn') })
        return
      }
      client = mqtt.connect(opts)
      client.on('connect', () => {
        subscribe()
        node.status({ fill: 'green', shape: 'dot', text: RED._('cardata-stream.status.connected') })
      })
      client.on('message', (topic, payload) => {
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
          text: new Date().toLocaleTimeString() + ' · ' + Object.keys(result.state).length + ' velden'
        })
        node.send([
          { payload: Object.assign({}, result.state) },
          result.unknown.length ? { payload: result.unknown.join('\n') } : null
        ])
      })
      client.on('close', () => {
        if (!closed) node.status({ fill: 'grey', shape: 'ring', text: RED._('cardata-stream.status.disconnected') })
      })
      client.on('error', (err) => node.warn(err.message))
    }

    // Bij elke tokenvernieuwing moet de verbinding opnieuw: het wachtwoord (id_token) van
    // de vorige verbinding werkt dan niet meer, en de broker controleert dat alleen bij
    // het verbinden zelf, niet lopend.
    function opNieuweTokens () {
      if (client) client.end(true, {}, connect)
      else connect()
    }
    account.client.on('tokens', opNieuweTokens)

    if (account.client.tokens) connect()
    else node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-stream.status.notLoggedIn') })

    node.on('close', function (done) {
      closed = true
      clearTimeout(saveTimer)
      account.client.removeListener('tokens', opNieuweTokens)
      if (client) client.end(true, {}, done)
      else done()
    })
  }

  RED.nodes.registerType('cardata-stream', CardataStreamNode)
}
