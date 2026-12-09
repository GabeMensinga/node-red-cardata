'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { StateParser } = require('../lib/cardata-parse')

function veld (naam, value, ts) {
  return { [naam]: { value, timestamp: ts || '2026-01-01T00:00:00Z' } }
}

test('SoC en de rest mappen naar hun vlakke paden', () => {
  const p = new StateParser()
  const { state } = p.parse(veld('vehicle.powertrain.electric.battery.stateOfCharge.displayed', 76))
  assert.strictEqual(state['/Soc'], 76)
})

test('TargetSoc matcht op .target, niet op .targetMin', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.chargingprofile.targetMin', 20))
  assert.strictEqual(p.state['/TargetSoc'], undefined, 'targetMin mag het laaddoel niet zetten')
  p.parse(veld('vehicle.powertrain.electric.battery.stateOfCharge.target', 80))
  assert.strictEqual(p.state['/TargetSoc'], 80)
})

test('een Professional-variant van targetSoc telt niet mee', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.targetSocProfessional', 55))
  assert.strictEqual(p.state['/TargetSoc'], undefined)
})

test('Ac/Power: een waarde onder 100 wordt als kW gelezen, erboven als W', () => {
  const p1 = new StateParser()
  p1.parse(veld('vehicle.powertrain.electric.battery.charging.power', 7.4))
  assert.strictEqual(p1.state['/Ac/Power'], 7400)

  const p2 = new StateParser()
  p2.parse(veld('vehicle.powertrain.electric.battery.charging.power', 7400))
  assert.strictEqual(p2.state['/Ac/Power'], 7400)
})

test('ChargingState: INITIALIZING en varianten tellen als niet-laden (0)', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.charging.status', 'INITIALIZING'))
  assert.strictEqual(p.state['/ChargingState'], 0)
  p.parse(veld('vehicle.powertrain.electric.battery.charging.status', 'CHARGINGACTIVE'))
  assert.strictEqual(p.state['/ChargingState'], 3)
})

test('positie en AtSite: binnen de straal is 1, erbuiten 0', () => {
  const p = new StateParser({ home: { lat: 52.1, lon: 5.1, radiusM: 150 } })
  p.parse(Object.assign(
    veld('vehicle.cabin.lights.something.latitude', 52.1),
    veld('vehicle.cabin.lights.something.longitude', 5.1)
  ))
  assert.strictEqual(p.state['/AtSite'], 1)

  const p2 = new StateParser({ home: { lat: 52.1, lon: 5.1, radiusM: 150 } })
  p2.parse(Object.assign(
    veld('vehicle.cabin.lights.something.latitude', 52.3),
    veld('vehicle.cabin.lights.something.longitude', 5.4)
  ))
  assert.strictEqual(p2.state['/AtSite'], 0)
})

test('destination-latitude/longitude tellen niet mee als positie van de auto', () => {
  const p = new StateParser({ home: { lat: 52.1, lon: 5.1, radiusM: 150 } })
  const { state } = p.parse(Object.assign(
    veld('vehicle.navigation.destination.latitude', 52.9),
    veld('vehicle.navigation.destination.longitude', 5.9)
  ))
  assert.strictEqual(state['/Position/Latitude'], undefined)
})

test('de toestand blijft staan tussen berichten: de stream stuurt alleen wijzigingen', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.stateOfCharge.displayed', 76))
  const { state } = p.parse(veld('vehicle.travelledDistance', 12345))
  assert.strictEqual(state['/Soc'], 76, 'eerder geziene waarde moet blijven staan')
  assert.strictEqual(state['/Odometer'], 12345)
})

test('onbekende velden komen in de debug-lijst, bekende waarden niet', () => {
  const p = new StateParser()
  const { unknown } = p.parse(veld('vehicle.some.new.field', 'iets'))
  assert.strictEqual(unknown.length, 1)
  assert.match(unknown[0], /vehicle\.some\.new\.field/)
})

test('locatie- en VIN-achtige namen tonen hun waarde niet in de debug-lijst', () => {
  const p = new StateParser()
  const { unknown } = p.parse(veld('vehicle.cabin.someVinField', 'WMW00000000000001'))
  assert.match(unknown[0], /\(waarde verborgen\)/)
})

test('een laaddoel verstopt in een samengesteld veld wordt toch gevonden', () => {
  const p = new StateParser()
  const { state } = p.parse(veld('vehicle.powertrain.electric.battery.chargingprofile.settingsList', { chargingTarget: 65 }))
  assert.strictEqual(state['/TargetSoc'], 65)
})

test('een lege waarde zet de toestand niet op 0', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.vehicle.travelledDistance', 12345))
  p.parse(veld('vehicle.powertrain.electric.battery.stateOfCharge.displayed', 76))
  const { state, updated } = p.parse(Object.assign(
    veld('vehicle.vehicle.travelledDistance', null),
    veld('vehicle.powertrain.electric.battery.stateOfCharge.displayed', ''),
    veld('vehicle.cabin.infotainment.navigation.currentLocation.latitude', null)
  ))
  assert.strictEqual(state['/Odometer'], 12345, 'een null-kilometerstand mag de oude niet overschrijven')
  assert.strictEqual(state['/Soc'], 76)
  assert.strictEqual(state['/Position/Latitude'], undefined)
  assert.deepStrictEqual(updated, [], 'een lege waarde is geen vernieuwing')
})

test('updated noemt alleen de paden uit dit bericht', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.vehicle.travelledDistance', 100))
  const { updated } = p.parse(veld('vehicle.powertrain.electric.battery.stateOfCharge.displayed', 76))
  assert.deepStrictEqual(updated, ['/Soc'])
})

test('het laadvermogen gaat op 0 zodra de laadstatus "niet laden" wordt', () => {
  const p = new StateParser()
  p.parse(Object.assign(
    veld('vehicle.powertrain.electric.battery.charging.power', 9.31),
    veld('vehicle.drivetrain.electricEngine.charging.status', 'CHARGINGACTIVE')
  ))
  assert.strictEqual(p.state['/Ac/Power'], 9310)
  const { state, updated } = p.parse(veld('vehicle.drivetrain.electricEngine.charging.status', 'NOCHARGING'))
  assert.strictEqual(state['/ChargingState'], 0)
  assert.strictEqual(state['/Ac/Power'], 0, 'anders blijft 9310 W staan terwijl de auto niet laadt')
  assert.ok(updated.includes('/Ac/Power'), 'victron-virtual moet de 0 ook krijgen')
})

test('een eigen vermogensmelding in hetzelfde bericht wint van de nul', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.charging.power', 9.31))
  const { state } = p.parse(Object.assign(
    veld('vehicle.drivetrain.electricEngine.charging.status', 'NOCHARGING'),
    veld('vehicle.powertrain.electric.battery.charging.power', 7.4)
  ))
  assert.strictEqual(state['/Ac/Power'], 7400)
})

test('"laden actief" laat het vermogen met rust', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.charging.power', 9.31))
  const { state } = p.parse(veld('vehicle.drivetrain.electricEngine.charging.status', 'CHARGINGACTIVE'))
  assert.strictEqual(state['/Ac/Power'], 9310)
})

test('een bewaarde toestand wordt teruggezet, met een verouderd vermogen op 0', () => {
  const p = new StateParser()
  p.restore({ '/Soc': 45, '/Position/Latitude': 52.1, '/ChargingState': 0, '/Ac/Power': 9310 })
  assert.strictEqual(p.state['/Soc'], 45)
  assert.strictEqual(p.state['/Position/Latitude'], 52.1)
  assert.strictEqual(p.state['/Ac/Power'], 0)

  const laden = new StateParser()
  laden.restore({ '/ChargingState': 3, '/Ac/Power': 7400 })
  assert.strictEqual(laden.state['/Ac/Power'], 7400, 'tijdens het laden blijft het vermogen')
})

test('"niet laden" zet het vermogen op 0, ook als er nog geen vermogen bekend was', () => {
  const p = new StateParser()
  const { state, updated } = p.parse(veld('vehicle.drivetrain.electricEngine.charging.status', 'NOCHARGING'))
  assert.strictEqual(state['/Ac/Power'], 0, 'anders houdt VRM de oude waarde vast')
  assert.ok(updated.includes('/Ac/Power'))

  const q = new StateParser()
  q.restore({ '/ChargingState': 0, '/Soc': 45 })
  assert.strictEqual(q.state['/Ac/Power'], 0)
})

test('een onbekende laadstatus telt als niet laden en zet het vermogen op 0 (issue #5)', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.charging.status', 'CHARGINGACTIVE'))
  p.parse(veld('vehicle.powertrain.electric.battery.charging.power', 7.4))
  const r = p.parse(veld('vehicle.powertrain.electric.battery.charging.status', 'SOMETHINGNEW'))
  assert.strictEqual(r.state['/ChargingState'], 0)
  assert.strictEqual(r.state['/Ac/Power'], 0)
  assert.ok(r.warnings.some(w => w.includes('SOMETHINGNEW')))
})

test('laadvermogen volgt de eenheid uit het bericht, niet de gok (issue #5)', () => {
  const p = new StateParser()
  const msg = { data: { 'vehicle.powertrain.electric.battery.charging.power': { value: 80, unit: 'W' } } }
  assert.strictEqual(p.parse(msg).state['/Ac/Power'], 80)
  const kw = { data: { 'vehicle.powertrain.electric.battery.charging.power': { value: 7.4, unit: 'kW' } } }
  assert.strictEqual(p.parse(kw).state['/Ac/Power'], 7400)
})

test('CHARGINGERROR ("Blocked" in VRM) zet het laadvermogen ook op 0', () => {
  const p = new StateParser()
  p.parse(veld('vehicle.powertrain.electric.battery.charging.power', 1290))
  const { state } = p.parse(veld('vehicle.drivetrain.electricEngine.charging.status', 'CHARGINGERROR'))
  assert.strictEqual(state['/Ac/Power'], 0, 'anders blijft 1290 W staan terwijl de paal niets levert')
  const q = new StateParser()
  q.restore({ '/ChargingState': 250, '/Ac/Power': 1290 })
  assert.strictEqual(q.state['/Ac/Power'], 0)
})
