'use strict'

// nodes/cardata-account.js: redeploy tijdens een tokenvernieuwing, opruimen bij verwijderen,
// en VIN/thuislocatie uit de credentials.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const maakNode = require('../nodes/cardata-account')

// Ver in de toekomst verlopend, zodat startAutoRefresh niet meteen vernieuwt.
const tokens = (n) => ({ gcid: 'g', refresh_token: 'r' + n, id_token: 'i' + n, expires_in: 36000, obtained_at: n })

function omgeving () {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardata-acc-'))
  let Ctor
  const creds = {}
  const RED = {
    nodes: {
      createNode (node) { node.credentials = creds[node.id] },
      registerType: (n, f) => { Ctor = f },
      addCredentials: (id, c) => { RED.opgeslagen = c },
      getNode: () => null
    },
    httpAdmin: { post () {}, get () {} },
    auth: { needsPermission: () => (req, res, next) => next() },
    settings: { userDir },
    _: (k) => k
  }
  maakNode(RED)
  function bouw (config, credentials) {
    creds[config.id] = credentials
    let sluit = null
    const node = {
      id: config.id,
      warnings: [],
      on (e, fn) { if (e === 'close') sluit = fn },
      warn (t) { this.warnings.push(String(t)) },
      errors: [],
      error (t) { this.errors.push(String(t)) }
    }
    Ctor.call(node, config)
    node.sluit = (removed) => new Promise(resolve => sluit(removed, resolve))
    return node
  }
  return { RED, userDir, bouw, tokenFile: path.join(userDir, 'cardata', 'acc.tokens.json') }
}

const wacht = () => new Promise(resolve => setTimeout(resolve, 20))

test('een nieuwe node wacht op de vernieuwing die de oude nog liep (issue #3a)', async () => {
  const o = omgeving()
  const oud = o.bouw({ id: 'acc', clientId: 'c' }, { tokens: JSON.stringify(tokens(1)) })
  await wacht()
  let klaar
  oud.client._refreshing = new Promise(resolve => { klaar = resolve })
  await oud.sluit(false)

  const nieuw = o.bouw({ id: 'acc', clientId: 'c' }, { tokens: JSON.stringify(tokens(1)) })
  // De oude vernieuwing schrijft pas nu de nieuwe tokens weg.
  fs.mkdirSync(path.dirname(o.tokenFile), { recursive: true })
  fs.writeFileSync(o.tokenFile, JSON.stringify(tokens(2)))
  klaar()
  await wacht()
  assert.strictEqual(nieuw.client.tokens.refresh_token, 'r2', 'de nieuwe node bleef met de oude refresh-token zitten')
  await nieuw.sluit(false)
})

test('verwijderen ruimt tokens en bewaarde toestand op (issue #5)', async () => {
  const o = omgeving()
  const node = o.bouw({ id: 'acc', clientId: 'c' }, { tokens: JSON.stringify(tokens(1)) })
  await wacht()
  fs.mkdirSync(path.dirname(o.tokenFile), { recursive: true })
  fs.writeFileSync(o.tokenFile, '{}')
  fs.writeFileSync(path.join(path.dirname(o.tokenFile), 'acc.state.json'), '{}')
  await node.sluit(true)
  assert.deepStrictEqual(fs.readdirSync(path.dirname(o.tokenFile)), [])
})

test('VIN en thuislocatie komen uit de credentials, met de oude velden als terugval (issue #5)', async () => {
  const o = omgeving()
  const nieuw = o.bouw({ id: 'a1', clientId: 'c', homeRadiusM: 100 }, { vinPrivate: 'WMW1', homeLatPrivate: '52.1', homeLonPrivate: '5.2' })
  assert.strictEqual(nieuw.vin, 'WMW1')
  assert.deepStrictEqual(nieuw.homeLocation, { lat: 52.1, lon: 5.2, radiusM: 100 })
  assert.ok(!nieuw.warnings.includes('cardata-account.warn.legacyVin'))

  const oud = o.bouw({ id: 'a2', clientId: 'c', vin: 'WMW2', homeLat: '52', homeLon: '5' }, {})
  assert.strictEqual(oud.vin, 'WMW2')
  assert.ok(oud.warnings.includes('cardata-account.warn.legacyVin'))

  const leeg = o.bouw({ id: 'a3', clientId: 'c', homeLat: '', homeLon: '' }, {})
  assert.strictEqual(leeg.homeLocation, null)
  await Promise.all([nieuw.sluit(false), oud.sluit(false), leeg.sluit(false)])
})

test('een 4xx bij vernieuwen pakt nieuwere tokens uit het bestand, anders: opnieuw inloggen (issue #3)', async () => {
  const o = omgeving()
  const node = o.bouw({ id: 'acc', clientId: 'c' }, { tokens: JSON.stringify(tokens(1)) })
  await wacht()
  fs.mkdirSync(path.dirname(o.tokenFile), { recursive: true })
  fs.writeFileSync(o.tokenFile, JSON.stringify(tokens(3)))
  node.bijVernieuwfout({ status: 400, message: 'invalid_grant' })
  assert.strictEqual(node.client.tokens.refresh_token, 'r3')
  assert.deepStrictEqual(node.errors, [])

  node.bijVernieuwfout({ status: 400, message: 'invalid_grant' })
  assert.deepStrictEqual(node.errors, ['cardata-account.warn.reLogin'])
  await node.sluit(false)
})

test('tokenvernieuwing laat VIN en thuislocatie in de credentials staan', async () => {
  const o = omgeving()
  const cred = { vinPrivate: 'VIN123', homeLatPrivate: '52.0', homeLonPrivate: '5.3', tokens: JSON.stringify(tokens(1)) }
  const node = o.bouw({ id: 'acc', clientId: 'c' }, cred)
  node.client.setTokens(tokens(2))
  const bewaard = o.RED.opgeslagen
  await node.sluit(false)
  assert.strictEqual(bewaard.vinPrivate, 'VIN123')
  assert.strictEqual(bewaard.homeLatPrivate, '52.0')
  assert.strictEqual(JSON.parse(bewaard.tokens).refresh_token, 'r2')
})
