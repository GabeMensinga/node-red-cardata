'use strict'

const { clampIntervalMinutes } = require('../lib/cardata-client')

/**
 * Haalt het laaddoel op via de REST-API (niet streambaar voor elke auto). Quotum: 50
 * aanroepen per dag; het standaard-interval van een uur gebruikt er 24.
 */
module.exports = function (RED) {
  function CardataTargetNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    const account = RED.nodes.getNode(config.account)
    if (!account) {
      node.status({ fill: 'red', shape: 'ring', text: RED._('cardata-target.status.noAccount') })
      return
    }
    // Een te kort interval (of een negatief getal) verbruikt het dagquotum van 50 aanroepen
    // in korte tijd; setInterval met een negatieve waarde draait zelfs elke milliseconde.
    const intervalMinutes = clampIntervalMinutes(config.intervalMinutes)
    if (intervalMinutes !== Number(config.intervalMinutes)) {
      node.warn(RED._('cardata-target.status.intervalClamped', { min: intervalMinutes }))
    }
    const intervalMs = intervalMinutes * 60 * 1000

    // Alleen doorsturen als het doel verandert. victron-virtual zet bij elk bericht
    // LastUpdated/EvContact op nu, en dit komt van BMW's servers, niet uit de auto.
    let laatste = null
    function poll () {
      account.client.fetchTarget()
        .then(({ targetSoc }) => {
          node.status({ fill: 'green', shape: 'dot', text: targetSoc + '% ' + new Date().toLocaleTimeString() })
          if (targetSoc === laatste) return
          laatste = targetSoc
          node.send({ payload: { '/TargetSoc': targetSoc } })
        })
        .catch((err) => {
          node.status({ fill: 'red', shape: 'ring', text: err.message })
          node.error(err.message)
        })
    }

    const timer = setInterval(poll, intervalMs)
    const eerste = setTimeout(poll, 5000)

    node.on('close', function () {
      clearInterval(timer)
      clearTimeout(eerste)
    })
  }

  RED.nodes.registerType('cardata-target', CardataTargetNode)
}
