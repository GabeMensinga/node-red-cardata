'use strict'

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
    const intervalMs = (Number(config.intervalMinutes) || 60) * 60 * 1000

    function poll () {
      account.client.fetchTarget()
        .then(({ targetSoc }) => {
          node.status({ fill: 'green', shape: 'dot', text: targetSoc + '% ' + new Date().toLocaleTimeString() })
          node.send({ payload: { '/TargetSoc': targetSoc } })
        })
        .catch((err) => {
          node.status({ fill: 'red', shape: 'ring', text: err.message })
          node.warn(err.message)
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
