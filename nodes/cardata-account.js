'use strict'

const { CardataClient } = require('../lib/cardata-client')

// Scope in één keer compleet aangevraagd (stream + REST-API), zodat een tweede
// inlog-ronde zoals bij de losse cardata_api.py niet meer nodig is.
const SCOPES = 'authenticate_user openid cardata:streaming:read cardata:api:read'

// Het laaddoel plus wat context; de stream levert de rest al.
const DESCRIPTORS = [
  'vehicle.powertrain.electric.battery.stateOfCharge.target',
  'vehicle.powertrain.electric.battery.stateOfCharge.displayed',
  'vehicle.powertrain.electric.battery.charging.acLimit.selected'
]

/**
 * Config-node: bezit de BMW/MINI-tokens en deelt één CardataClient met de stream- en
 * target-node. Device-code-login en tokenvernieuwing horen hier, niet in de nodes die
 * er gebruik van maken — zelfde opzet als peblar-charger.js met zijn PeblarClient.
 */
module.exports = function (RED) {
  // Inlogpogingen zijn kortstondig en horen niet in de node zelf: de editor kan de
  // start-aanvraag doen vóór de node voor het eerst is opgeslagen.
  const pendingLogins = new Map()

  function parseTokens (raw) {
    if (!raw) return null
    try {
      return JSON.parse(raw)
    } catch (e) {
      return null
    }
  }

  function CardataAccountNode (config) {
    RED.nodes.createNode(this, config)
    const node = this

    node.clientId = config.clientId
    node.vin = config.vin
    node.homeLocation = (config.homeLat && config.homeLon)
      ? { lat: Number(config.homeLat), lon: Number(config.homeLon), radiusM: Number(config.homeRadiusM) || 150 }
      : null

    const tokens = parseTokens(node.credentials && node.credentials.tokens)
    node.client = new CardataClient({
      clientId: config.clientId,
      vin: config.vin,
      containerId: config.containerId,
      tokens
    })
    node.client.onTokensUpdated((nieuw) => {
      RED.nodes.addCredentials(node.id, { tokens: JSON.stringify(nieuw) })
    })

    if (tokens) {
      node.client.startAutoRefresh({
        onError: (err) => node.warn(RED._('cardata-account.warn.refreshFailed', { error: err.message }))
      })
    } else {
      node.warn(RED._('cardata-account.warn.notLoggedIn'))
    }

    node.on('close', function () {
      node.client.stopAutoRefresh()
      pendingLogins.delete(node.id)
    })
  }

  RED.nodes.registerType('cardata-account', CardataAccountNode, {
    credentials: {
      tokens: { type: 'password' }
    }
  })

  /** Knop "Inloggen", stap 1: vraagt een device-code aan. */
  RED.httpAdmin.post('/cardata-account/:id/login/start', RED.auth.needsPermission('cardata-account.write'), function (req, res) {
    const node = RED.nodes.getNode(req.params.id)
    if (!node) {
      res.json({ ok: false, error: RED._('cardata-account.login.notDeployed') })
      return
    }
    CardataClient.startLogin(node.clientId, SCOPES)
      .then((result) => {
        pendingLogins.set(node.id, Object.assign({}, result, { deadline: Date.now() + result.expiresInS * 1000 }))
        res.json({ ok: true, verificationUri: result.verificationUri, userCode: result.userCode, intervalS: result.intervalS })
      })
      .catch((err) => res.json({ ok: false, error: err.message }))
  })

  /** Knop "Inloggen", stap 2: de editor pollt dit totdat `done` waar is. */
  RED.httpAdmin.get('/cardata-account/:id/login/poll', RED.auth.needsPermission('cardata-account.write'), function (req, res) {
    const node = RED.nodes.getNode(req.params.id)
    const pending = pendingLogins.get(req.params.id)
    if (!node || !pending) {
      res.json({ ok: false, done: true, error: RED._('cardata-account.login.noAttempt') })
      return
    }
    if (Date.now() > pending.deadline) {
      pendingLogins.delete(req.params.id)
      res.json({ ok: false, done: true, error: RED._('cardata-account.login.expired') })
      return
    }
    CardataClient.pollLogin({ clientId: node.clientId, deviceCode: pending.deviceCode, verifier: pending.verifier })
      .then((result) => {
        if (!result.done) {
          res.json({ ok: true, done: false })
          return
        }
        pendingLogins.delete(req.params.id)
        node.client.setTokens(result.tokens)
        node.client.startAutoRefresh({
          onError: (err) => node.warn(RED._('cardata-account.warn.refreshFailed', { error: err.message }))
        })
        res.json({ ok: true, done: true })
      })
      .catch((err) => {
        pendingLogins.delete(req.params.id)
        res.json({ ok: false, done: true, error: err.message })
      })
  })

  /** Knop "Container aanmaken". */
  RED.httpAdmin.post('/cardata-account/:id/container', RED.auth.needsPermission('cardata-account.write'), function (req, res) {
    const node = RED.nodes.getNode(req.params.id)
    if (!node) {
      res.json({ ok: false, error: RED._('cardata-account.login.notDeployed') })
      return
    }
    node.client.createContainer(DESCRIPTORS)
      .then((containerId) => res.json({ ok: true, containerId }))
      .catch((err) => res.json({ ok: false, error: err.message }))
  })
}
