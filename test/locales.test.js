'use strict'

// Controleert de vertalingen: elke sleutel die de code of het bewerkscherm gebruikt moet
// in en-US bestaan, en nl moet precies dezelfde sleutels hebben als en-US.

const test = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const fs = require('node:fs')

const NODES_DIR = path.join(__dirname, '..', 'nodes')
const LOCALES_DIR = path.join(NODES_DIR, 'locales')
const NODE_NAMES = ['cardata-account', 'cardata-stream', 'cardata-target', 'cardata-trips']
const TALEN = fs.readdirSync(LOCALES_DIR).filter((naam) =>
  fs.statSync(path.join(LOCALES_DIR, naam)).isDirectory())

function catalogus (taal, node) {
  return JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, taal, node + '.json'), 'utf8'))
}

function sleutels (object, prefix) {
  return Object.entries(object).flatMap(([sleutel, waarde]) => {
    const pad = prefix ? prefix + '.' + sleutel : sleutel
    return typeof waarde === 'object' && waarde !== null ? sleutels(waarde, pad) : [pad]
  })
}

function bestaat (taal, node, sleutel) {
  return sleutels(catalogus(taal, node), '').includes(sleutel)
}

test('elke taal heeft een catalogus voor elke node', () => {
  for (const taal of TALEN) {
    for (const node of NODE_NAMES) {
      assert.ok(fs.existsSync(path.join(LOCALES_DIR, taal, node + '.json')), `${taal}/${node}.json ontbreekt`)
    }
  }
})

test('alle talen hebben precies dezelfde sleutels als en-US', () => {
  for (const node of NODE_NAMES) {
    const basis = sleutels(catalogus('en-US', node), '').sort()
    for (const taal of TALEN.filter((t) => t !== 'en-US')) {
      const andere = sleutels(catalogus(taal, node), '').sort()
      assert.deepStrictEqual(andere, basis, `${taal}/${node}.json wijkt af van en-US`)
    }
  }
})

test('elke sleutel uit de node-code staat in de catalogus', () => {
  for (const node of NODE_NAMES) {
    const code = fs.readFileSync(path.join(NODES_DIR, node + '.js'), 'utf8')
    const gebruikt = [...code.matchAll(/RED\._\('([^']+)'/g)].map((m) => m[1])
    for (const sleutel of gebruikt) {
      assert.ok(bestaat('en-US', node, sleutel), `${node}.js gebruikt ${sleutel}, maar die staat niet in en-US/${node}.json`)
    }
  }
})

test('elke sleutel uit het bewerkscherm staat in de catalogus', () => {
  for (const node of NODE_NAMES) {
    const html = fs.readFileSync(path.join(NODES_DIR, node + '.html'), 'utf8')
    const uitScript = [...html.matchAll(/def\._\('([^']+)'/g)].map((m) => m[1])
    const uitTemplate = [...html.matchAll(/data-i18n="([^"]+)"/g)]
      .flatMap((m) => m[1].split(';'))
      .map((sleutel) => sleutel.replace(/^\[[^\]]+\]/, ''))
    const gebruikt = [...uitScript, ...uitTemplate]
    assert.ok(gebruikt.length > 0, `${node}.html gebruikt helemaal geen vertalingen`)
    for (const sleutel of gebruikt) {
      assert.ok(bestaat('en-US', node, sleutel), `${node}.html gebruikt ${sleutel}, maar die staat niet in en-US/${node}.json`)
    }
  }
})
