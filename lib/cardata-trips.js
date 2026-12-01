'use strict'

// Ritregistratie: begin, eind, afstand, en de pauzes onderweg. Overgenomen uit
// cardata-nodered/fn_ritten.js, als klasse i.p.v. een Node-RED function-node: dezelfde
// logica, zonder flow-context, zodat hij zonder Node-RED unit-testbaar is en door de
// cardata-trips-node als gewoon object gebruikt wordt.
//
// CarData kent geen ritten en geen historie - de stream stuurt alleen wijzigingen op het
// moment dat ze gebeuren, en de REST-kant heeft er geen eindpunt voor. Wat je niet zelf
// vastlegt is weg. Daarom bouwt deze klasse de ritten op uit wat er binnenkomt.
//
// AFSTAND komt uit de kilometerstand, niet uit de positie: die telt alleen op als er
// echt gereden wordt, en niet hemelsbreed - een auto rijdt zelden rechtuit.
//
// BEWEGING is iets anders dan afstand. "Sinds het vorige bericht" is geen maat voor
// stilstand, want de stream stuurt onregelmatig: twee kilometerstanden kunnen tien
// minuten uit elkaar liggen terwijl de auto gewoon rijdt. Daarom tellen we iets als
// beweging zodra de kilometerstand oploopt OF de positie meer dan BEWEGING_M verschuift.
//
// WANNEER IS EEN RIT AFGELOPEN? Stilstaan betekent van alles: een file, een broodje bij
// het tankstation en een snellaadsessie zijn geen einde; thuis op de oprit wel. Dus wegen
// we de stilstand tegen de omstandigheden:
//
//   thuis           ->  3 min stilstand is genoeg; thuis is de bestemming
//   aan het laden   -> 90 min; een snellaadsessie onderweg mag de rit niet afkappen
//   ergens anders   -> 45 min; ruimer dan een file, een tankstop of een kop koffie
//
// Een stilstand vanaf PAUZE_VANAF_MIN komt als pauze in de rit te staan. Een pauze
// noteren we alleen bij POSITIEF BEWIJS van stilstand (geen oplopende kilometerstand, of
// dezelfde positie); bij een gat in de stream verzinnen we niets.

const { distanceM } = require('./geo')

const THUIS_EINDE_NA_MIN = 3
const LADEN_EINDE_NA_MIN = 90
const EINDE_NA_MIN = 45
const PAUZE_VANAF_MIN = 10
// Noodrem: verschuift de positie wel maar loopt de kilometerstand zo lang niet op, dan
// klopt er iets niet (GPS-sprongen bij een geparkeerde auto). Dan toch maar afronden.
const GEEN_KM_MAX_MIN = 120
const BEWEGING_M = 300
const MIN_RIT_KM = 0.3
// Waarde van /ChargingState waarbij er daadwerkelijk stroom loopt (zie cardata-parse.js).
const LADEN_ACTIEF = 3

function plek (toestand) {
  const lat = toestand['/Position/Latitude']
  const lon = toestand['/Position/Longitude']
  if (typeof lat !== 'number' || typeof lon !== 'number') return null
  return { lat, lon }
}

class TripTracker {
  constructor ({ now } = {}) {
    this._now = now || (() => Date.now())
    this.rit = null
    this.laatstePlek = null
    this.laatsteSoc = undefined
    this.laatsteBereik = undefined
    this.laatsteKm = undefined
    this.laatstAtSite = undefined
    this.laatstLaden = false
    this.pauzeGeladen = false
    this.bewegingPlek = null
  }

  // Onthouden waar de auto staat en hoe vol hij is: het VERTREKpunt van de volgende rit.
  // Alleen aanroepen als hij stilstaat.
  _onthoudVertrekpunt (toestand) {
    if (this.rit) return
    const hier = plek(toestand)
    if (hier) this.laatstePlek = hier
    if (typeof toestand['/Soc'] === 'number') this.laatsteSoc = toestand['/Soc']
    if (typeof toestand['/RangeToGo'] === 'number') this.laatsteBereik = toestand['/RangeToGo']
  }

  _drempel () {
    if (Number(this.laatstAtSite) === 1) return { min: THUIS_EINDE_NA_MIN, waar: 'home' }
    if (this.laatstLaden === true) return { min: LADEN_EINDE_NA_MIN, waar: 'charging' }
    return { min: EINDE_NA_MIN, waar: 'on the way' }
  }

  _noteerPauze (sinds, nu) {
    const minuten = Math.round((nu - sinds) / 60000)
    if (!this.rit || !this.rit.stilGezien || minuten < PAUZE_VANAF_MIN) return
    this.rit.pauzes = this.rit.pauzes || []
    this.rit.pauzes.push({
      vanaf: new Date(sinds).toISOString(),
      tot: new Date(nu).toISOString(),
      minuten,
      plek: this.rit.eindPlek,
      kmStand: this.rit.eindKm,
      geladen: this.pauzeGeladen === true
    })
    this.pauzeGeladen = false
  }

  _afronden (reden) {
    const rit = this.rit
    if (!rit) return { completed: null, status: null }
    const km = Math.round((rit.eindKm - rit.beginKm) * 10) / 10
    this.rit = null
    this.pauzeGeladen = false
    if (km < MIN_RIT_KM) {
      return { completed: null, status: { fill: 'grey', shape: 'ring', text: `too short (${km} km), not saved` } }
    }
    const pauzes = rit.pauzes || []
    const minuten = Math.round((rit.eindTijd - rit.beginTijd) / 60000)
    const stil = pauzes.reduce((t, p) => t + p.minuten, 0)
    return {
      completed: {
        begin: new Date(rit.beginTijd).toISOString(),
        eind: new Date(rit.eindTijd).toISOString(),
        minuten,
        rijMinuten: minuten - stil,
        km,
        kmStandBegin: rit.beginKm,
        kmStandEind: rit.eindKm,
        vanaf: rit.beginPlek,
        naar: rit.eindPlek,
        pauzes,
        socBegin: rit.beginSoc,
        socEind: rit.eindSoc,
        socVerbruik: (typeof rit.beginSoc === 'number' && typeof rit.eindSoc === 'number')
          ? Math.round((rit.beginSoc - rit.eindSoc) * 10) / 10
          : null,
        bereikBegin: rit.beginBereik,
        bereikEind: rit.eindBereik
      },
      status: { fill: 'green', shape: 'dot', text: `${km} km in ${minuten} min (${reden})` }
    }
  }

  /** Elke minuut: is de lopende rit afgelopen? Geeft { completed, inProgress, status }. */
  onTick () {
    const nu = this._now()
    const rit = this.rit
    if (!rit) return { completed: null, inProgress: null, status: { fill: 'grey', shape: 'ring', text: 'no trip in progress' } }
    const stilMin = (nu - rit.laatsteBeweging) / 60000
    const zonderKmMin = (nu - rit.eindTijd) / 60000
    const grens = this._drempel()
    if (stilMin < grens.min && zonderKmMin < GEEN_KM_MAX_MIN) {
      const km = Math.round((rit.eindKm - rit.beginKm) * 10) / 10
      return {
        completed: null,
        inProgress: rit,
        status: {
          fill: 'blue',
          shape: 'dot',
          text: stilMin >= PAUZE_VANAF_MIN
            ? `paused (${grens.waar}), ${Math.round(stilMin)}/${grens.min} min`
            : `under way, ${km} km`
        }
      }
    }
    const reden = stilMin >= grens.min
      ? `${grens.waar}, ${Math.round(stilMin)} min stationary`
      : `${Math.round(zonderKmMin)} min without an odometer reading`
    const { completed, status } = this._afronden(reden)
    return { completed, inProgress: null, status }
  }

  /**
   * Een volledig toestandsbericht ("/Soc" etc.). Geeft { completed: null, inProgress, status }.
   *
   * `updated` zijn de paden die DIT bericht vernieuwde. De stream stuurt altijd de hele
   * toestand mee, dus zonder dit lijkt elk SoC-bericht een "nieuwe" kilometerstand die niet
   * opgelopen is, en dus bewijs van stilstand. Zonder `updated` geldt alles als vers.
   */
  onState (s, updated) {
    const nu = this._now()
    const vers = (pad) => !updated || updated.includes(pad)
    const kmVers = vers('/Odometer')
    const posVers = vers('/Position/Latitude') || vers('/Position/Longitude')
    if (typeof s['/AtSite'] === 'number') this.laatstAtSite = s['/AtSite']
    const laadt = Number(s['/Ac/Power']) > 0 || Number(s['/ChargingState']) === LADEN_ACTIEF
    this.laatstLaden = laadt
    if (laadt) this.pauzeGeladen = true

    const hier = plek(s)
    let verschoof = false
    let zelfdePlek = false
    if (hier && posVers) {
      const vorige = this.bewegingPlek
      if (vorige) {
        verschoof = distanceM(hier, vorige) > BEWEGING_M
        zelfdePlek = !verschoof
      }
      if (!vorige || verschoof) this.bewegingPlek = hier
    }

    const km = kmVers ? Number(s['/Odometer']) : NaN
    const vorigeKm = this.laatsteKm
    const reed = Number.isFinite(km) && Number.isFinite(vorigeKm) && km > vorigeKm

    const stilBewijs = zelfdePlek || (Number.isFinite(km) && Number.isFinite(vorigeKm) && km <= vorigeKm)
    if (this.rit && stilBewijs && !verschoof) this.rit.stilGezien = nu

    if (!reed && !verschoof) this._onthoudVertrekpunt(s)

    if (!Number.isFinite(km)) {
      if (this.rit) {
        if (hier) this.rit.eindPlek = hier
        if (verschoof) this.rit.laatsteBeweging = nu
      }
      return { completed: null, inProgress: null, status: null }
    }

    this.laatsteKm = km

    if (!Number.isFinite(vorigeKm)) {
      return { completed: null, inProgress: null, status: { fill: 'grey', shape: 'ring', text: `odometer known: ${km}` } }
    }

    if (!reed) {
      if (this.rit) {
        if (hier) this.rit.eindPlek = hier
        if (verschoof) this.rit.laatsteBeweging = nu
      }
      return { completed: null, inProgress: this.rit, status: null }
    }

    if (this.rit) {
      this._noteerPauze(this.rit.laatsteBeweging, nu)
      this.rit.stilGezien = null
    } else {
      this.rit = {
        beginTijd: nu,
        beginKm: vorigeKm,
        beginPlek: this.laatstePlek || hier,
        beginSoc: this.laatsteSoc,
        beginBereik: this.laatsteBereik
      }
      this.pauzeGeladen = false
    }

    this.rit.eindTijd = nu
    this.rit.laatsteBeweging = nu
    this.rit.eindKm = km
    this.rit.eindPlek = hier || this.rit.eindPlek
    if (typeof s['/Soc'] === 'number') this.rit.eindSoc = s['/Soc']
    if (typeof s['/RangeToGo'] === 'number') this.rit.eindBereik = s['/RangeToGo']

    const ritKm = Math.round((this.rit.eindKm - this.rit.beginKm) * 10) / 10
    return { completed: null, inProgress: this.rit, status: { fill: 'blue', shape: 'dot', text: `under way, ${ritKm} km` } }
  }
}

module.exports = { TripTracker }
