'use strict'

// De voorbeeldflows moeten importeerbaar zijn: geldige JSON, elke draad wijst naar een
// bestaande node, en elke node is van een bekend type. Een kapot voorbeeld merk je anders
// pas als een gebruiker het importeert.

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const DIR = path.join(__dirname, '..', 'examples')
const KNOWN = new Set([
  'tab', 'debug', 'comment', 'link in', 'link out',
  'cardata-account', 'cardata-stream', 'cardata-target', 'cardata-trips',
  'victron-virtual' // uit node-red-contrib-victron, niet van dit pakket
])
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'))

test('er is minstens één voorbeeld', () => {
  assert.ok(files.length > 0)
})

for (const file of files) {
  test(`${file}: geldige draden, bekende typen, nodes horen bij een tab`, () => {
    const nodes = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'))
    const ids = new Set(nodes.map((n) => n.id))
    assert.strictEqual(ids.size, nodes.length, 'dubbele id')
    const tabs = new Set(nodes.filter((n) => n.type === 'tab').map((n) => n.id))
    for (const n of nodes) {
      assert.ok(KNOWN.has(n.type), `onbekend type ${n.type} (${n.id})`)
      if (n.z) assert.ok(tabs.has(n.z), `${n.id} hoort bij een tab die niet bestaat`)
      for (const out of n.wires || []) {
        for (const target of out) assert.ok(ids.has(target), `${n.id} wijst naar ${target}, dat niet bestaat`)
      }
      if (n.account) assert.ok(ids.has(n.account), `${n.id} verwijst naar een ontbrekende account-node`)
    }
  })
}

test('cardata-victron voedt het EV-apparaat vanuit stream én target', () => {
  const nodes = JSON.parse(fs.readFileSync(path.join(DIR, 'cardata-victron.json'), 'utf8'))
  const ev = nodes.find((n) => n.type === 'victron-virtual')
  assert.ok(ev, 'geen victron-virtual-node')
  assert.strictEqual(ev.device, 'ev')
  const stream = nodes.find((n) => n.type === 'cardata-stream')
  const target = nodes.find((n) => n.type === 'cardata-target')
  assert.ok(stream.wires[0].includes(ev.id), 'stream-uitgang 1 hoort op het EV-apparaat')
  assert.ok(target.wires[0].includes(ev.id), 'target hoort op het EV-apparaat')
  assert.ok(stream.wires[0].some((id) => nodes.find((n) => n.id === id).type === 'cardata-trips'), 'stream hoort ook op trips')
})
