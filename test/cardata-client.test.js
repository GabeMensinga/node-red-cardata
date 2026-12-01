'use strict'

const test = require('node:test')
const assert = require('node:assert')
const {
  CardataClient, CardataAuthError, clampIntervalMinutes, nextBackoffMs, MIN_TARGET_INTERVAL_MIN
} = require('../lib/cardata-client')
const { startFakeCardataServer } = require('./fake-cardata-auth')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function inloggen (urls, clientId = 'test-client') {
  const login = await CardataClient.startLogin(clientId, 'scope', { authBase: urls.authBase })
  const { tokens } = await CardataClient.pollLogin({ clientId, deviceCode: login.deviceCode, verifier: login.verifier, authBase: urls.authBase })
  return tokens
}

test('device-code login, refresh, container en laaddoel tegen een nep-BMW', async (t) => {
  const server = startFakeCardataServer()
  const urls = await server.listen()
  t.after(() => server.close())
  const maak = (extra) => new CardataClient(Object.assign({
    clientId: 'test-client', vin: 'WMW00000000000001', authBase: urls.authBase, apiBase: urls.apiBase
  }, extra))

  await t.test('eerste poll is nog pending, tweede slaagt', async () => {
    server.state.approveAfterPolls = 2
    const login = await CardataClient.startLogin('test-client', 'scope', { authBase: urls.authBase })
    assert.strictEqual(login.userCode, '1234-ABCD')
    const poll = () => CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier, authBase: urls.authBase })
    assert.strictEqual((await poll()).done, false)
    const tweede = await poll()
    assert.strictEqual(tweede.done, true)
    assert.strictEqual(tweede.tokens.gcid, 'gcid-test')
    server.state.approveAfterPolls = 1
  })

  await t.test('slow_down komt terug als slowDown, niet als fout', async () => {
    const login = await CardataClient.startLogin('test-client', 'scope', { authBase: urls.authBase })
    server.state.slowDownOnce = true
    const r = await CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier, authBase: urls.authBase })
    assert.deepStrictEqual(r, { done: false, slowDown: true })
  })

  await t.test('refresh vervangt de tokens en behoudt het client-ID', async () => {
    const client = maak({ tokens: await inloggen(urls) })
    const vernieuwd = await client.refresh()
    assert.strictEqual(vernieuwd.id_token, 'idtok-2')
    assert.strictEqual(vernieuwd.access_token, 'acc-2')
  })

  await t.test('een onbekend refresh_token mislukt expliciet', async () => {
    const client = maak({ tokens: { refresh_token: 'onbestaand', client_id: 'test-client', obtained_at: Date.now() / 1000, expires_in: 3600 } })
    await assert.rejects(() => client.refresh(), CardataAuthError)
  })

  await t.test('gelijktijdige refreshes delen één aanvraag', async () => {
    const client = maak({ tokens: await inloggen(urls) })
    server.state.refreshCount = 0
    const [a, b, c] = await Promise.all([client.refresh(), client.refresh(), client.ensureFreshTokens(Infinity)])
    assert.strictEqual(server.state.refreshCount, 1, 'de refresh-token mag maar één keer worden ingewisseld')
    assert.strictEqual(a, b)
    assert.strictEqual(b, c)
  })

  await t.test('ensureFreshTokens vernieuwt alleen als het nodig is', async () => {
    const client = maak({ tokens: await inloggen(urls) })
    await client.ensureFreshTokens(300)
    assert.strictEqual(client.tokens.id_token, 'idtok-1', 'nog vers genoeg: geen refresh nodig')
    client.tokens.obtained_at = Date.now() / 1000 - 3600
    await client.ensureFreshTokens(300)
    assert.strictEqual(client.tokens.id_token, 'idtok-2', 'verlopen: wel vernieuwd')
  })

  await t.test('startAutoRefresh vernieuwt niet meteen als de token nog vers is', async () => {
    const client = maak({ tokens: await inloggen(urls) })
    server.state.refreshCount = 0
    client.startAutoRefresh({ intervalMs: 45 * 60 * 1000 })
    await sleep(60)
    client.stopAutoRefresh()
    assert.strictEqual(server.state.refreshCount, 0, 'een redeploy vlak na inloggen hoeft niet te vernieuwen')
  })

  await t.test('na een storing blijft er één retry-keten; stoppen laat niets achter', async () => {
    const client = maak({ tokens: await inloggen(urls) })
    client.tokens.obtained_at = Date.now() / 1000 - 3500 // bijna verlopen: meteen vernieuwen
    server.state.refreshStatus = 500
    server.state.refreshCount = 0
    const fouten = []
    // Het interval (30 ms) is korter dan de retry (50 ms): precies het geval waarin een
    // tweede keten ontstond doordat de interval-tick de retry-timer overschreef.
    client.startAutoRefresh({ intervalMs: 30, retryMs: 50, onError: (e) => fouten.push(e) })
    await sleep(200)
    client.stopAutoRefresh()
    const naStop = server.state.refreshCount
    await sleep(150)
    assert.strictEqual(server.state.refreshCount, naStop, 'na stopAutoRefresh mag er geen verzoek meer komen')
    assert.ok(fouten.length > 0)
    server.state.refreshStatus = 200
  })

  await t.test('een 4xx bij het vernieuwen krijgt geen retry', async () => {
    const client = maak({ tokens: { refresh_token: 'onbestaand', client_id: 'test-client', obtained_at: Date.now() / 1000 - 3500, expires_in: 3600 } })
    let fouten = 0
    client.startAutoRefresh({ intervalMs: 10 * 60 * 1000, retryMs: 20, onError: () => { fouten++ } })
    await sleep(120)
    client.stopAutoRefresh()
    assert.strictEqual(fouten, 1, 'een ingetrokken token lost zichzelf niet op')
  })

  await t.test('container aanmaken en het laaddoel ophalen', async () => {
    const client = maak({ tokens: await inloggen(urls) })
    const containerId = await client.createContainer(['vehicle.powertrain.electric.battery.stateOfCharge.target'])
    assert.ok(containerId.startsWith('container-'))
    client.containerId = containerId
    server.state.telematicData = {
      'vehicle.powertrain.electric.battery.stateOfCharge.target': { value: '72' },
      'vehicle.powertrain.electric.battery.charging.acLimit.selected': { value: '16' }
    }
    const doel = await client.fetchTarget()
    assert.strictEqual(doel.targetSoc, 72)
    assert.strictEqual(doel.acLimitA, 16)
  })

  await t.test('zonder laaddoel in het antwoord geeft fetchTarget een duidelijke fout', async () => {
    const client = maak({ containerId: 'iets', tokens: await inloggen(urls) })
    server.state.telematicData = {}
    await assert.rejects(() => client.fetchTarget(), CardataAuthError)
  })
})

test('een te klein, negatief of leeg interval wordt begrensd', () => {
  assert.strictEqual(clampIntervalMinutes(60), 60)
  assert.strictEqual(clampIntervalMinutes(45), 45)
  assert.strictEqual(clampIntervalMinutes(5), MIN_TARGET_INTERVAL_MIN)
  assert.strictEqual(clampIntervalMinutes(-1), MIN_TARGET_INTERVAL_MIN)
  assert.strictEqual(clampIntervalMinutes(0), 60, '0 betekent "niet ingevuld"')
  assert.strictEqual(clampIntervalMinutes(''), 60)
  assert.strictEqual(clampIntervalMinutes('abc'), 60)
})

test('de backoff verdubbelt en stopt bij 5 minuten', () => {
  assert.deepStrictEqual([0, 1, 2, 3].map(nextBackoffMs), [5000, 10000, 20000, 40000])
  assert.strictEqual(nextBackoffMs(20), 5 * 60 * 1000)
})
