'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { CardataClient, CardataAuthError, setBaseUrlsForTests } = require('../lib/cardata-client')
const { startFakeCardataServer } = require('./fake-cardata-auth')

test('device-code login, refresh, container en laaddoel tegen een nep-BMW', async (t) => {
  const server = startFakeCardataServer()
  const { authBase, apiBase } = await server.listen()
  setBaseUrlsForTests({ auth: authBase, api: apiBase })
  t.after(async () => {
    setBaseUrlsForTests({ auth: 'https://customer.bmwgroup.com/gcdm/oauth', api: 'https://api-cardata.bmwgroup.com' })
    await server.close()
  })

  await t.test('eerste poll is nog pending, tweede slaagt', async () => {
    server.state.approveAfterPolls = 2
    const login = await CardataClient.startLogin('test-client', 'authenticate_user openid cardata:streaming:read')
    assert.strictEqual(login.userCode, '1234-ABCD')

    const eerste = await CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier })
    assert.strictEqual(eerste.done, false)

    const tweede = await CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier })
    assert.strictEqual(tweede.done, true)
    assert.strictEqual(tweede.tokens.gcid, 'gcid-test')
    assert.ok(tweede.tokens.obtained_at > 0)
  })

  await t.test('refresh vervangt de tokens en behoudt het client-ID', async () => {
    server.state.approveAfterPolls = 1
    const login = await CardataClient.startLogin('test-client', 'scope')
    const { tokens } = await CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier })

    const client = new CardataClient({ clientId: 'test-client', vin: 'WMW00000000000001', tokens })
    const vernieuwd = await client.refresh()
    assert.strictEqual(vernieuwd.id_token, 'idtok-2')
    assert.strictEqual(vernieuwd.access_token, 'acc-2')
  })

  await t.test('een onbekend refresh_token mislukt expliciet', async () => {
    const client = new CardataClient({
      clientId: 'test-client',
      vin: 'WMW00000000000001',
      tokens: { refresh_token: 'onbestaand', client_id: 'test-client', obtained_at: Date.now() / 1000, expires_in: 3600 }
    })
    await assert.rejects(() => client.refresh(), CardataAuthError)
  })

  await t.test('ensureFreshTokens vernieuwt alleen als het nodig is', async () => {
    server.state.approveAfterPolls = 1
    const login = await CardataClient.startLogin('test-client', 'scope')
    const { tokens } = await CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier })
    const client = new CardataClient({ clientId: 'test-client', vin: 'WMW00000000000001', tokens })

    await client.ensureFreshTokens(300)
    assert.strictEqual(client.tokens.id_token, 'idtok-1', 'nog vers genoeg: geen refresh nodig')

    client.tokens.obtained_at = Date.now() / 1000 - 3600 // nu "verlopen"
    await client.ensureFreshTokens(300)
    assert.strictEqual(client.tokens.id_token, 'idtok-2', 'verlopen: wel vernieuwd')
  })

  await t.test('container aanmaken en het laaddoel ophalen', async () => {
    server.state.approveAfterPolls = 1
    const login = await CardataClient.startLogin('test-client', 'scope')
    const { tokens } = await CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier })
    const client = new CardataClient({ clientId: 'test-client', vin: 'WMW00000000000001', tokens })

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
    server.state.approveAfterPolls = 1
    const login = await CardataClient.startLogin('test-client', 'scope')
    const { tokens } = await CardataClient.pollLogin({ clientId: 'test-client', deviceCode: login.deviceCode, verifier: login.verifier })
    const client = new CardataClient({ clientId: 'test-client', vin: 'WMW00000000000001', containerId: 'iets', tokens })
    server.state.telematicData = {}
    await assert.rejects(() => client.fetchTarget(), CardataAuthError)
  })
})
