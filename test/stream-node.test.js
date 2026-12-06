'use strict'

// Gedrag van nodes/cardata-stream.js rond opstarten en herverbinden, met een nep-mqtt.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')

// Nep-mqtt in de require-cache, voordat de node hem laadt.
const verbindingen = []
require.cache[require.resolve('mqtt')] = {
  id: 'mqtt',
  filename: require.resolve('mqtt'),
  loaded: true,
  exports: {
    connect () {
      const c = new EventEmitter()
      c.subscribe = () => {}
      c.end = (force, opts, cb) => { c.beeindigd = true; if (cb) setImmediate(cb) }
      verbindingen.push(c)
      return c
    }
  }
}
const maakNode = require('../nodes/cardata-stream')

function bouw ({ state, home } = {}) {
  verbindingen.length = 0
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardata-'))
  const account = { id: 'acc', homeLocation: home === undefined ? { lat: 52, lon: 5 } : home, client: new EventEmitter() }
  account.client.tokens = { gcid: 'x' }
  account.client.secondsLeft = () => 3600
  account.client.streamOptions = () => ({})
  account.client.subscribeTopic = () => 'x/+'
  if (state) {
    fs.mkdirSync(path.join(userDir, 'cardata'))
    fs.writeFileSync(path.join(userDir, 'cardata', 'acc.state.json'), JSON.stringify(state))
  }
  const uit = { verzonden: [], waarschuwingen: [] }
  let sluit = null
  const node = {
    on (e, fn) { if (e === 'close') sluit = fn },
    send: (m) => uit.verzonden.push(m),
    status: () => {},
    warn: (t) => uit.waarschuwingen.push(String(t)),
    error: () => {}
  }
  let Ctor
  maakNode({
    nodes: { createNode () {}, getNode: () => account, registerType: (n, f) => { Ctor = f } },
    settings: { userDir },
    _: (k) => k
  })
  Ctor.call(node, { account: 'acc' })
  return { account, uit, sluit: () => new Promise(resolve => sluit(resolve)) }
}

test('de bewaarde toestand gaat na een herstart niet naar buiten (issue #1)', async () => {
  const { uit, sluit } = bouw({ state: { '/Soc': 70, '/Position/Latitude': 52 } })
  await new Promise(resolve => setTimeout(resolve, 2500))
  assert.strictEqual(uit.verzonden.length, 0, 'oude toestand werd als vers doorgestuurd')
  await sluit()
})

test('zonder thuislocatie komt er een waarschuwing (issue #2)', async () => {
  const { uit, sluit } = bouw({ home: null })
  assert.ok(uit.waarschuwingen.includes('cardata-stream.warn.noHome'))
  await sluit()
})

test('twee tokenvernieuwingen vlak na elkaar geven één nieuwe verbinding (issue #3c)', async () => {
  const { account, sluit } = bouw()
  assert.strictEqual(verbindingen.length, 1)
  account.client.emit('tokens')
  account.client.emit('tokens')
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  assert.strictEqual(verbindingen.length, 2, 'er werden ' + verbindingen.length + ' verbindingen geopend')
  await sluit()
})
