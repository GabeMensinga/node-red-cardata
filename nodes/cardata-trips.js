'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { TripTracker } = require('../lib/cardata-trips')

/**
 * Bouwt ritten op uit de volledige toestand die cardata-stream stuurt (CarData kent zelf
 * geen ritten of historie). Geen account nodig: wire de "state"-uitgang van
 * cardata-stream hier rechtstreeks op aan.
 */
module.exports = function (RED) {
  function CardataTripsNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const tracker = new TripTracker()
    const filePath = (config.filePath && config.filePath.trim())
      ? config.filePath.trim()
      : path.join(RED.settings.userDir || '.', 'cardata', 'trips-' + node.id + '.jsonl')

    // Erbij schrijven in plaats van herschrijven: dat scheelt slijtage op de flash, en bij
    // een stroomstoring raak je hooguit de laatste regel kwijt.
    function schrijfRit (rit) {
      fs.mkdir(path.dirname(filePath), { recursive: true }, () => {
        fs.appendFile(filePath, JSON.stringify(rit) + '\n', () => {})
      })
    }

    function verwerk (result, send) {
      if (result.status) node.status(result.status)
      if (result.completed) schrijfRit(result.completed)
      send([
        result.completed ? { payload: result.completed } : null,
        result.inProgress ? { payload: result.inProgress } : null
      ])
    }

    node.on('input', function (msg, send, done) {
      const s = (msg.payload && typeof msg.payload === 'object') ? msg.payload : {}
      verwerk(tracker.onState(s), send)
      if (done) done()
    })

    const tik = setInterval(() => verwerk(tracker.onTick(), (out) => node.send(out)), 60000)

    node.on('close', function () {
      clearInterval(tik)
    })
  }

  RED.nodes.registerType('cardata-trips', CardataTripsNode)
}
