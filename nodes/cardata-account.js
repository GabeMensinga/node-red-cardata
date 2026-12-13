'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { CardataClient } = require('../lib/cardata-client')
const { pickNewest, readTokenFile, writeTokenFile } = require('../lib/token-file')

// Scope in één keer compleet aangevraagd (stream + REST-API), zodat er geen tweede
// inlog-ronde nodig is voor het laaddoel.
const SCOPES = 'authenticate_user openid cardata:streaming:read cardata:api:read'

// Het laaddoel plus wat context; de stream levert de rest al.
const DESCRIPTORS = [
  'vehicle.powertrain.electric.battery.stateOfCharge.target',
  'vehicle.powertrain.electric.battery.stateOfCharge.displayed',
  'vehicle.powertrain.electric.battery.charging.acLimit.selected'
]

// RFC 8628: bij slow_down moet de client het interval met 5 s verhogen.
const SLOW_DOWN_STEP_S = 5

/**
 * Config-node: bezit de BMW/MINI-tokens en deelt één CardataClient met de stream- en
 * target-node. Device-code-login en tokenvernieuwing horen hier, niet in de nodes die
 * er gebruik van maken.
 */
module.exports = function (RED) {
  // Inlogpogingen zijn kortstondig en horen niet in de node zelf: de editor kan de
  // start-aanvraag doen vóór de node voor het eerst is opgeslagen.
  const pendingLogins = new Map()
  // Een tokenvernieuwing die nog loopt als de node bij een redeploy sluit. De nieuwe node
  // wacht daarop, anders leest hij het tokenbestand voordat de oude het bijwerkt en
  // vernieuwt hij met een refresh-token die BMW misschien al heeft ingewisseld.
  const lopendeVernieuwing = new Map()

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
    // VIN en thuislocatie staan in de credentials, zodat ze niet meekomen in een
    // geexporteerde flow. Oudere flows hadden ze nog als gewone eigenschap.
    const cred = node.credentials || {}
    const vin = cred.vinPrivate || config.vin
    const homeLat = Number(cred.homeLatPrivate || config.homeLat)
    const homeLon = Number(cred.homeLonPrivate || config.homeLon)
    node.vin = vin
    // Number('') is 0: een lege of onleesbare locatie is geen locatie (en niet 0,0).
    node.homeLocation = (homeLat && homeLon && Number.isFinite(homeLat) && Number.isFinite(homeLon))
      ? { lat: homeLat, lon: homeLon, radiusM: Number(config.homeRadiusM) || 150 }
      : null
    if (!cred.vinPrivate && config.vin) node.warn(RED._('cardata-account.warn.legacyVin'))

    // Credentials halen alleen de tokens van het laatste deploy; het tokenbestand heeft ook
    // de vernieuwingen daarna. De nieuwste wint.
    const tokenFile = path.join(RED.settings.userDir || '.', 'cardata', node.id + '.tokens.json')
    const tokens = pickNewest(parseTokens(node.credentials && node.credentials.tokens), readTokenFile(tokenFile))

    // Kwam de nieuwste tokens uit het bestand, dan weet de editor (die alleen credentials
    // ziet) niet dat we ingelogd zijn. Zet ze in de cache; de volgende deploy bewaart ze.
    // addCredentials VERVANGT het hele credentials-object van de node. Alleen { tokens } zou
    // VIN en thuislocatie uit de cache wissen, en de volgende deploy schrijft dat weg: de
    // stream abonneert dan stil op gcid/undefined. Daarom altijd samenvoegen.
    const bewaarTokens = (t) => RED.nodes.addCredentials(node.id, Object.assign({}, cred, { tokens: JSON.stringify(t) }))
    if (tokens) bewaarTokens(tokens)

    node.client = new CardataClient({
      clientId: config.clientId,
      vin,
      containerId: config.containerId,
      tokens
    })
    node.client.onTokensUpdated((nieuw) => {
      bewaarTokens(nieuw)
      try {
        writeTokenFile(tokenFile, nieuw)
      } catch (err) {
        node.warn(RED._('cardata-account.warn.tokenFileFailed', { error: err.message }))
      }
    })

    // Een 4xx bij vernieuwen betekent meestal: deze refresh-token is al ingewisseld. Dat kan
    // een andere instantie hebben gedaan (de vorige node bij een redeploy), en die schreef de
    // nieuwe tokens naar het bestand. Staan daar nieuwere, dan die gebruiken; anders is de
    // token echt verlopen of ingetrokken en moet de gebruiker opnieuw inloggen.
    node.bijVernieuwfout = function (err) {
      if (err.status >= 400 && err.status < 500) {
        const vers = readTokenFile(tokenFile)
        if (vers && pickNewest(node.client.tokens, vers) !== node.client.tokens) {
          node.client.setTokens(vers)
          return
        }
        node.error(RED._('cardata-account.warn.reLogin', { error: err.message }))
        return
      }
      node.error(RED._('cardata-account.warn.refreshFailed', { error: err.message }))
    }

    let gesloten = false
    const vorige = lopendeVernieuwing.get(node.id) || Promise.resolve()
    lopendeVernieuwing.delete(node.id)
    vorige.catch(() => {}).then(() => {
      if (gesloten) return
      // Heeft de vorige node net vernieuwd, dan staan de nieuwste tokens nu in het bestand.
      const vers = readTokenFile(tokenFile)
      if (vers && pickNewest(node.client.tokens, vers) !== node.client.tokens) node.client.setTokens(vers)
      if (node.client.tokens) {
        node.client.startAutoRefresh({
          onError: (err) => node.bijVernieuwfout(err)
        })
      } else {
        node.warn(RED._('cardata-account.warn.notLoggedIn'))
      }
    })

    node.on('close', function (removed, done) {
      gesloten = true
      node.client.stopAutoRefresh()
      pendingLogins.delete(node.id)
      if (node.client._refreshing) lopendeVernieuwing.set(node.id, node.client._refreshing)
      // Verwijderd (niet alleen herstart): tokens en bewaarde toestand horen niet te blijven.
      if (removed) {
        for (const f of [tokenFile, path.join(path.dirname(tokenFile), node.id + '.state.json')]) {
          try { fs.unlinkSync(f) } catch (e) { /* bestond niet */ }
        }
      }
      done()
    })
  }

  RED.nodes.registerType('cardata-account', CardataAccountNode, {
    credentials: {
      tokens: { type: 'password' },
      vinPrivate: { type: 'text' },
      homeLatPrivate: { type: 'text' },
      homeLonPrivate: { type: 'text' }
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
          if (result.slowDown) pending.intervalS += SLOW_DOWN_STEP_S
          res.json({ ok: true, done: false, intervalS: pending.intervalS })
          return
        }
        pendingLogins.delete(req.params.id)
        node.client.setTokens(result.tokens)
        node.client.startAutoRefresh({
          onError: (err) => node.bijVernieuwfout(err)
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
