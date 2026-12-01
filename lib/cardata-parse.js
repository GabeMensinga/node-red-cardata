'use strict'

// BMW/MINI CarData-berichten naar vlakke paden voor het virtuele EV-apparaat (victron-virtual).
// Overgenomen uit cardata-nodered/fn_parse.js, als klasse i.p.v. function-node: hij houdt
// zelf de laatst bekende waarde per pad bij (de stream stuurt alleen WIJZIGINGEN), zodat elk
// bericht naar victron-virtual de volledige, actuele toestand bevat.

// GOKKEN, controleren tegen de stream: de exacte waarden van charging.status.
const CHARGING = {
  NOCHARGING: 0,
  CHARGINGENDED: 0,
  CHARGINGPAUSED: 0,
  CHARGINGACTIVE: 3,
  CHARGINGERROR: 250,
  INVALID: 255
}

const RULES = [
  { path: '/Soc', match: (n) => /stateOfCharge\.displayed$|batteryManagement\.header$/.test(n), conv: Number },
  // Het laaddoel is stateOfCharge.target (BEVESTIGD via evcc/BavarianData); targetMin is de
  // ondergrens voor slim laden/V2X en mag hier dus NIET op matchen (vandaar het anker $).
  { path: '/TargetSoc', match: (n) => /stateOfCharge\.target$|chargingTarget$|targetSoc$/i.test(n) && !/Professional/i.test(n), conv: Number },
  { path: '/RangeToGo', match: (n) => n.endsWith('kombiRemainingElectricRange'), conv: Number },
  { path: '/Odometer', match: (n) => n.endsWith('vehicle.travelledDistance'), conv: Number },
  { path: '/Ac/Power', match: (n) => /battery\.charging\.power$/.test(n), conv: (v) => Math.round(Number(v) < 100 ? Number(v) * 1000 : Number(v)) },
  {
    path: '/ChargingState',
    match: (n) => n.endsWith('charging.status'),
    conv: (v) => {
      const k = String(v).toUpperCase().replace(/[^A-Z]/g, '')
      return k.startsWith('INITIA') ? 0 : CHARGING[k] // INITIALIZING e.d.: nog niet aan het laden
    }
  },
  { path: '/Position/Latitude', match: (n) => /latitude/i.test(n) && !/destination/i.test(n), conv: Number },
  { path: '/Position/Longitude', match: (n) => /longitude/i.test(n) && !/destination/i.test(n), conv: Number }
]
// Van deze velden tonen we in de debug wel de naam, maar nooit de waarde.
const PRIVE = /location|latitude|longitude|vin|heading|altitude|gps|position/i

function walk (n, out) {
  if (Array.isArray(n)) {
    n.forEach((i) => walk(i, out))
  } else if (n && typeof n === 'object') {
    if ('name' in n && 'value' in n) out.push(n)
    Object.keys(n).forEach((k) => {
      const v = n[k]
      if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v && String(k).startsWith('vehicle.')) {
        out.push(Object.assign({ name: k }, v))
      } else {
        walk(v, out)
      }
    })
  }
}

function afstandM (lat1, lon1, lat2, lon2) {
  const r = 6371000
  const rad = (x) => (x * Math.PI) / 180
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2
  return 2 * r * Math.asin(Math.sqrt(a))
}

// Sommige velden (settingsList, charging.profile) zijn samengesteld: zoek daarin naar het laaddoel.
function zoekDoelIn (node, diepte) {
  if (diepte > 5 || !node || typeof node !== 'object') return undefined
  for (const k of Object.keys(node)) {
    const v = node[k]
    if (/chargingTarget|targetSoc|targetStateOfCharge/i.test(k) && !/Professional/i.test(k)) {
      const n = Number(v)
      if (!isNaN(n) && n > 0 && n <= 100) return n
    }
    const dieper = zoekDoelIn(v, diepte + 1)
    if (dieper !== undefined) return dieper
  }
  return undefined
}

class StateParser {
  constructor ({ home } = {}) {
    this.home = home || null // { lat, lon, radiusM }
    this.state = {}
    this.gezien = {}
  }

  setHome (home) {
    this.home = home || null
  }

  /** Geeft { state, unknown, warnings } terug. `state` is altijd de volledige, actuele toestand. */
  parse (payload) {
    const items = []
    walk(payload, items)
    if (items.length === 0) return null

    const state = this.state
    const gezien = this.gezien
    const onbekend = []
    const warnings = []

    items.forEach((item) => {
      const naam = String(item.name)
      const regel = RULES.find((r) => r.match(naam))
      if (!regel && item.value && typeof item.value === 'object') {
        const doel = zoekDoelIn(item.value, 0)
        if (doel !== undefined) {
          state['/TargetSoc'] = doel
          warnings.push(`laaddoel ${doel}% gevonden in ${naam}`)
        }
      }
      if (!regel) {
        // Melden zodra de WAARDE verandert, niet alleen de eerste keer.
        const tekst = PRIVE.test(naam) ? '(waarde verborgen)' : JSON.stringify(item.value)
        if (gezien[naam] !== tekst) onbekend.push(`${naam} = ${tekst}`)
        gezien[naam] = tekst
        return
      }
      const waarde = regel.conv(item.value)
      if (waarde === undefined || (typeof waarde === 'number' && isNaN(waarde))) {
        warnings.push(`onbekende waarde voor ${naam}: ${JSON.stringify(item.value)}`)
        return
      }
      state[regel.path] = waarde
    })

    const lat = state['/Position/Latitude']
    const lon = state['/Position/Longitude']
    if (this.home && lat !== undefined && lon !== undefined) {
      const afstand = afstandM(lat, lon, this.home.lat, this.home.lon)
      state['/AtSite'] = afstand <= (this.home.radiusM || 150) ? 1 : 0
    }

    return { state, unknown: onbekend, warnings }
  }
}

module.exports = { StateParser }
