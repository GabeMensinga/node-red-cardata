'use strict'

const { distanceM } = require('./geo')

// BMW/MINI CarData-berichten naar vlakke paden voor het virtuele EV-apparaat (victron-virtual).
// De klasse houdt zelf de laatst bekende waarde per pad bij (de stream stuurt alleen
// WIJZIGINGEN), zodat elk bericht naar victron-virtual de volledige, actuele toestand bevat.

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
  {
    path: '/Ac/Power',
    match: (n) => /battery\.charging\.power$/.test(n),
    // De eenheid uit het bericht is leidend. Alleen als die ontbreekt gokken we: onder de
    // 100 is het kW (een auto laadt niet op 80 W), anders W.
    conv: (v, item) => {
      const n = Number(v)
      const eenheid = String((item && item.unit) || '').toLowerCase()
      const kw = eenheid ? eenheid === 'kw' : n < 100
      return Math.round(kw ? n * 1000 : n)
    }
  },
  {
    path: '/ChargingState',
    match: (n) => n.endsWith('charging.status'),
    conv: (v) => {
      const k = String(v).toUpperCase().replace(/[^A-Z]/g, '')
      // INITIALIZING e.d.: nog niet aan het laden. Een onbekende status is ook 'niet laden':
      // de oude status laten staan hield anders het laadvermogen in VRM vast.
      return k in CHARGING ? CHARGING[k] : 0
    },
    onbekend: (v) => {
      const k = String(v).toUpperCase().replace(/[^A-Z]/g, '')
      return !(k in CHARGING) && !k.startsWith('INITIA')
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

  /**
   * Zet een bewaarde toestand terug. Een bewaard "niet laden" betekent vermogen 0 (zie parse): dat gaat meteen op 0, want er komt pas een correctie als
   * BMW een nieuwe laadstatus stuurt, en de auto kan dagen stilstaan.
   */
  restore (saved) {
    Object.assign(this.state, saved)
    const st = this.state['/ChargingState']
    if (st !== undefined && st !== CHARGING.CHARGINGACTIVE) this.state['/Ac/Power'] = 0
  }

  /** Geeft { state, unknown, warnings, updated } terug; `updated` zijn de paden die dit bericht vernieuwde. `state` is altijd de volledige, actuele toestand. */
  parse (payload) {
    const items = []
    walk(payload, items)
    if (items.length === 0) return null

    const state = this.state
    const gezien = this.gezien
    const onbekend = []
    const warnings = []
    const updated = []

    items.forEach((item) => {
      const naam = String(item.name)
      const regel = RULES.find((r) => r.match(naam))
      if (!regel && item.value && typeof item.value === 'object') {
        const doel = zoekDoelIn(item.value, 0)
        if (doel !== undefined) {
          state['/TargetSoc'] = doel
          if (!updated.includes('/TargetSoc')) updated.push('/TargetSoc')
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
      // Number(null) is 0 en Number('') ook: een lege waarde zou de toestand op 0 zetten
      // (SoC 0%, kilometerstand 0, positie 0,0). Een lege waarde is "geen meting".
      if (item.value === null || item.value === undefined || item.value === '') return
      const waarde = regel.conv(item.value, item)
      if (regel.onbekend && regel.onbekend(item.value)) {
        warnings.push(`onbekende waarde voor ${naam}: ${JSON.stringify(item.value)}, gemeld als niet laden`)
      }
      if (waarde === undefined || (typeof waarde === 'number' && isNaN(waarde))) {
        warnings.push(`onbekende waarde voor ${naam}: ${JSON.stringify(item.value)}`)
        return
      }
      state[regel.path] = waarde
      if (!updated.includes(regel.path)) updated.push(regel.path)
    })

    // BMW stuurt alleen wijzigingen, en het laadvermogen gaat niet vanzelf op 0 als het laden
    // stopt: in VRM bleef 9310 W staan bij "Not charging". Een nieuwe laadstatus "niet laden"
    // zonder eigen vermogensmelding betekent dus dat het vermogen 0 is. Ook als er nog geen
    // vermogen bekend was (bv. na een herstart): anders blijft VRM de laatst gelogde waarde tonen.
    // Geldt voor elke status behalve actief laden: bij CHARGINGERROR ("Blocked" in VRM, bv.
    // als de paal op DESS wacht) bleef anders 1290 W staan terwijl er niets liep.
    if (updated.includes('/ChargingState') && state['/ChargingState'] !== CHARGING.CHARGINGACTIVE &&
        !updated.includes('/Ac/Power') && state['/Ac/Power'] !== 0) {
      state['/Ac/Power'] = 0
      updated.push('/Ac/Power')
    }

    const lat = state['/Position/Latitude']
    const lon = state['/Position/Longitude']
    if (this.home && lat !== undefined && lon !== undefined) {
      const afstand = distanceM({ lat, lon }, this.home)
      state['/AtSite'] = afstand <= (this.home.radiusM || 150) ? 1 : 0
    }

    return { state, unknown: onbekend, warnings, updated }
  }
}

module.exports = { StateParser }
