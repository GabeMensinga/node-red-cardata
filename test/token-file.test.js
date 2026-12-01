'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pickNewest, readTokenFile, writeTokenFile } = require('../lib/token-file')

test('pickNewest kiest de tokens met de laatste obtained_at', () => {
  const oud = { id_token: 'a', obtained_at: 100 }
  const nieuw = { id_token: 'b', obtained_at: 200 }
  assert.strictEqual(pickNewest(oud, nieuw), nieuw)
  assert.strictEqual(pickNewest(nieuw, oud), nieuw)
  assert.strictEqual(pickNewest(null, oud), oud)
  assert.strictEqual(pickNewest(oud, null), oud)
  assert.strictEqual(pickNewest(null, null), null)
})

test('het tokenbestand heeft rechten 600, overleeft een rondje, en een ontbrekend bestand is null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardata-'))
  const file = path.join(dir, 'sub', 'x.tokens.json')
  assert.strictEqual(readTokenFile(file), null)
  writeTokenFile(file, { id_token: 'a', obtained_at: 1 })
  assert.deepStrictEqual(readTokenFile(file), { id_token: 'a', obtained_at: 1 })
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600)
  writeTokenFile(file, { id_token: 'b', obtained_at: 2 })
  assert.strictEqual(readTokenFile(file).id_token, 'b')
  assert.ok(!fs.existsSync(file + '.tmp'), 'geen tmp-bestand achterlaten')
  fs.rmSync(dir, { recursive: true })
})

test('een onleesbaar tokenbestand is null, geen uitzondering', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardata-'))
  const file = path.join(dir, 'kapot.json')
  fs.writeFileSync(file, '{niet af')
  assert.strictEqual(readTokenFile(file), null)
  fs.rmSync(dir, { recursive: true })
})
