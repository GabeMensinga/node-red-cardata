'use strict'

// Dezelfde scenario's als cardata-nodered/test_ritten.js, nu tegen de TripTracker-klasse
// in plaats van een met new Function() uitgevoerde function-node.

const test = require('node:test')
const assert = require('node:assert')
const { TripTracker } = require('../lib/cardata-trips')

const HUIS = { '/Position/Latitude': 52.1, '/Position/Longitude': 5.1, '/AtSite': 1 }
const WERK = { '/Position/Latitude': 52.3, '/Position/Longitude': 5.4, '/AtSite': 0 }
const TANK = { '/Position/Latitude': 52.2, '/Position/Longitude': 5.3, '/AtSite': 0 }
const LADEN = { '/ChargingState': 3 }
const UIT = { '/ChargingState': 0, '/Ac/Power': 0 }

function waar (plek, rest) {
  return Object.assign({}, plek, UIT, rest)
}

function omgeving (start) {
  let klok = start
  return {
    tracker: new TripTracker({ now: () => klok }),
    verzet: (min) => { klok += min * 60000 }
  }
}

test('thuiskomen rondt de rit binnen een paar minuten af', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  o.tracker.onState(waar(WERK, { '/Odometer': 1000, '/Soc': 80, '/RangeToGo': 300 }))
  o.verzet(5)
  o.tracker.onState(waar(WERK, { '/Odometer': 1012, '/Soc': 76, '/RangeToGo': 285 }))
  o.verzet(3)
  o.tracker.onState(waar(HUIS, { '/Odometer': 1025, '/Soc': 72, '/RangeToGo': 270 }))

  o.verzet(2)
  assert.strictEqual(o.tracker.onTick().completed, null, 'na 2 min thuis nog niet afgerond')
  o.verzet(2)
  const klaar = o.tracker.onTick().completed
  assert.ok(klaar, 'na 4 min thuis hoort de rit afgerond te zijn')
  assert.strictEqual(klaar.km, 25, 'afstand uit de kilometerstand: 1025 - 1000')
  assert.strictEqual(klaar.socVerbruik, 8)
})

test('een ritje korter dan 300 m wordt niet bewaard', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  o.tracker.onState(waar(HUIS, { '/Odometer': 1000 }))
  o.verzet(1)
  o.tracker.onState(waar(HUIS, { '/Odometer': 1000.1 }))
  o.verzet(4)
  const klaar = o.tracker.onTick().completed
  assert.strictEqual(klaar, null, '0.1 km is onder MIN_RIT_KM')
})

test('een stop bij het tankstation onderweg is een pauze, geen einde', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  o.tracker.onState(waar(HUIS, { '/Odometer': 1000, '/Soc': 90 }))
  o.verzet(10)
  o.tracker.onState(waar(TANK, { '/Odometer': 1030 }))
  // 15 minuten stil bij het tankstation (positief bewijs: zelfde plek, geen oplopende km).
  for (let i = 0; i < 15; i++) {
    o.verzet(1)
    o.tracker.onState(waar(TANK, { '/Odometer': 1030 }))
  }
  o.verzet(10)
  o.tracker.onState(waar(HUIS, { '/Odometer': 1060, '/Soc': 70 }))
  o.verzet(5)
  const klaar = o.tracker.onTick().completed
  assert.ok(klaar, 'thuis na 5 min hoort de rit af te ronden')
  assert.strictEqual(klaar.pauzes.length, 1)
  assert.ok(klaar.pauzes[0].minuten >= 10)
})

test('een laadsessie onderweg mag de rit niet na 45 minuten afkappen', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  o.tracker.onState(waar(HUIS, { '/Odometer': 1000 }))
  o.verzet(10)
  o.tracker.onState(Object.assign({}, TANK, LADEN, { '/Odometer': 1030 }))
  // 60 minuten laden: minder dan de 90-minutengrens voor "aan het laden".
  for (let i = 0; i < 6; i++) {
    o.verzet(10)
    o.tracker.onState(Object.assign({}, TANK, LADEN, { '/Odometer': 1030 }))
  }
  assert.strictEqual(o.tracker.onTick().completed, null, '60 min laden is nog geen einde')
})

test('na thuiskomen begint de volgende rit weer bij nul', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  o.tracker.onState(waar(WERK, { '/Odometer': 1000 }))
  o.verzet(20)
  o.tracker.onState(waar(HUIS, { '/Odometer': 1020 }))
  o.verzet(5)
  assert.ok(o.tracker.onTick().completed, 'eerste rit rondt af')

  o.verzet(60)
  o.tracker.onState(waar(HUIS, { '/Odometer': 1020 }))
  o.verzet(5)
  o.tracker.onState(waar(WERK, { '/Odometer': 1045 }))
  o.verzet(50)
  const tweede = o.tracker.onTick().completed
  assert.ok(tweede, 'tweede rit rondt ook af')
  assert.strictEqual(tweede.km, 25, 'begint bij de kilometerstand van vertrek, niet bij 0')
})

test('een SoC-update tussen twee kilometerstanden is geen stilstand', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  const km = (n) => ({ updated: ['/Odometer'], s: waar(WERK, { '/Odometer': n }) })
  o.tracker.onState(km(1000).s, km(1000).updated)
  o.verzet(1)
  o.tracker.onState(km(1005).s, km(1005).updated)
  // 12 minuten later alleen een SoC-bericht: de kilometerstand in de volledige toestand is
  // dezelfde als eerst, maar die is niet vernieuwd. Dat is geen bewijs dat hij stilstond.
  o.verzet(12)
  o.tracker.onState(waar(WERK, { '/Odometer': 1005, '/Soc': 70 }), ['/Soc'])
  o.verzet(1)
  o.tracker.onState(waar(WERK, { '/Odometer': 1020 }), ['/Odometer'])
  o.verzet(60)
  const klaar = o.tracker.onTick().completed
  assert.ok(klaar)
  assert.strictEqual(klaar.pauzes.length, 0, 'geen pauze verzinnen uit een bericht zonder nieuwe kilometerstand')
})

test('een bericht zonder vernieuwde positie telt niet als "zelfde plek"', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  o.tracker.onState(waar(WERK, { '/Odometer': 1000 }), ['/Odometer', '/Position/Latitude', '/Position/Longitude'])
  o.verzet(1)
  o.tracker.onState(waar(WERK, { '/Odometer': 1010 }), ['/Odometer'])
  o.verzet(15)
  o.tracker.onState(waar(WERK, { '/Odometer': 1010, '/Soc': 60 }), ['/Soc'])
  assert.ok(!o.tracker.rit.stilGezien, 'oude positie + oude kilometerstand is geen bewijs')
})

test('zonder updated geldt alles als vers (bestaand gedrag)', () => {
  const o = omgeving(Date.parse('2026-11-03T08:00:00Z'))
  o.tracker.onState(waar(WERK, { '/Odometer': 1000 }))
  o.verzet(1)
  o.tracker.onState(waar(WERK, { '/Odometer': 1010 }))
  o.verzet(15)
  o.tracker.onState(waar(WERK, { '/Odometer': 1010 }))
  assert.ok(o.tracker.rit.stilGezien)
})
