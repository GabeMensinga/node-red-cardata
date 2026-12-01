'use strict'

// Laadt de vier node-modules met een nep-RED. Vangt fouten die je anders pas ziet als
// Node-RED op het toestel niet meer opstart: een typefout boven in het bestand, een node
// die zich onder de verkeerde naam aanmeldt, een vertaalsleutel die niet bestaat.

const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const fs = require('node:fs')

const NODES_DIR = path.join(__dirname, '..', 'nodes')
const LOCALES_DIR = path.join(NODES_DIR, 'locales')
const NODE_NAMES = ['cardata-account', 'cardata-stream', 'cardata-target', 'cardata-trips']

function vertaal (node, sleutel) {
  const catalogus = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, 'en-US', node + '.json'), 'utf8'))
  return sleutel.split('.').reduce((waarde, deel) => (waarde === undefined ? undefined : waarde[deel]), catalogus)
}

function nepRed (node) {
  const aangemeld = []
  return {
    aangemeld,
    nodes: {
      createNode () {},
      getNode () { return null },
      registerType (type) { aangemeld.push(type) },
      addCredentials () {}
    },
    settings: { userDir: '/tmp' },
    httpAdmin: { get () {}, post () {} },
    auth: { needsPermission () { return function () {} } },
    _ (sleutel) {
      const tekst = vertaal(node, sleutel)
      assert.ok(tekst !== undefined, 'onbekende vertaalsleutel: ' + sleutel)
      return tekst
    }
  }
}

test('elke node-module laadt en meldt zijn eigen type aan', () => {
  for (const naam of NODE_NAMES) {
    const module = require(path.join(NODES_DIR, naam + '.js'))
    assert.strictEqual(typeof module, 'function', naam + '.js exporteert geen functie')
    const RED = nepRed(naam)
    module(RED)
    assert.deepStrictEqual(RED.aangemeld, [naam], naam + '.js meldt zich aan als ' + RED.aangemeld)
  }
})

test('de locales-map staat naast de node-bestanden', () => {
  assert.ok(fs.existsSync(LOCALES_DIR), 'nodes/locales ontbreekt')
  for (const naam of NODE_NAMES) {
    assert.ok(fs.existsSync(path.join(NODES_DIR, naam + '.js')))
    assert.ok(fs.existsSync(path.join(LOCALES_DIR, 'en-US', naam + '.json')))
  }
})
