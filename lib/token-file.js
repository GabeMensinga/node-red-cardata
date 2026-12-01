'use strict'

// Node-RED schrijft credentials alleen naar schijf bij een deploy (runtime.nodes.addCredentials
// zet ze alleen in de cache). Een tokenvernieuwing tussen twee deploys zou dus verloren gaan
// bij een herstart, en de refresh-token van het inlogmoment is dan allang vervangen. Daarom
// houden we de laatste tokens óók in een eigen bestand bij, met rechten 600.
// shortcut: onversleuteld op schijf (zoals de oude tokens.json), niet in flows_cred.json;
// upgraden zodra Node-RED credentials direct kan wegschrijven.

const fs = require('node:fs')
const path = require('node:path')

/** Kiest de tokens met de laatste obtained_at; een ontbrekende kant verliest altijd. */
function pickNewest (a, b) {
  if (!a) return b || null
  if (!b) return a
  return (Number(b.obtained_at) || 0) > (Number(a.obtained_at) || 0) ? b : a
}

function readTokenFile (file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    return null
  }
}

/** Atomair schrijven (tmp + rename): een stroomstoring laat nooit een half bestand achter. */
function writeTokenFile (file, tokens) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(tokens), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

module.exports = { pickNewest, readTokenFile, writeTokenFile }
