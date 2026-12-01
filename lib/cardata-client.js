'use strict'

// BMW/MINI CarData: OAuth (Device Code Flow), tokenvernieuwing, en de REST-API voor het
// laaddoel. Geen Node-RED-kennis hier — alleen fetch/crypto, zoals lib/peblar-client.js
// in node-red-peblar alleen http/https gebruikt. De MQTT-verbinding zelf (die wél
// node.send/node.status nodig heeft) zit in nodes/cardata-stream.js; deze klasse levert
// daarvoor alleen de credentials en het topic.

const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')

const AUTH_BASE = 'https://customer.bmwgroup.com/gcdm/oauth'
const API_BASE = 'https://api-cardata.bmwgroup.com'
const STREAM_HOST = 'customer.streaming-cardata.bmwgroup.com'
const STREAM_PORT = 9000

// BMW's broker sluit een verbinding na ongeveer 60 s zonder verkeer. Staat de keepalive
// ook op 60, dan valt de eerste ping precies op die grens en ligt de verbinding er elke
// minuut uit. MQTT v5 is nodig om uberhaupt te zien waarom hij dichtgaat; v3.1.1 geeft
// een nietszeggende verbreking. sessionExpiry blijft leeg: met een hoge waarde blijft
// elke afgebroken sessie meetellen en blokkeert hij alle nieuwe verbindingen.
const STREAM_KEEPALIVE_S = 25
const STREAM_PROTOCOL_VERSION = 5

class CardataAuthError extends Error {
  constructor (message, extra) {
    super(message)
    this.name = 'CardataAuthError'
    Object.assign(this, extra)
  }
}

function form (fields) {
  return new URLSearchParams(fields)
}

async function postForm (url, fields) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form(fields)
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

// BMW staat 50 REST-aanroepen per dag toe; 30 minuten is 48 per dag, de ondergrens.
const MIN_TARGET_INTERVAL_MIN = 30

/** Een te klein, negatief of onleesbaar interval valt terug op de ondergrens (of de standaard 60). */
function clampIntervalMinutes (value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n === 0) return 60
  return Math.max(MIN_TARGET_INTERVAL_MIN, n)
}

/** Wachttijd voor poging `attempt` (0-based): 5 s, 10 s, 20 s, … met een plafond van 5 minuten. */
function nextBackoffMs (attempt) {
  return Math.min(5 * 60 * 1000, 5000 * 2 ** Math.max(0, attempt))
}

class CardataClient extends EventEmitter {
  constructor ({ clientId, vin, containerId, tokens, authBase, apiBase } = {}) {
    super()
    this.clientId = clientId
    this.vin = vin
    this.containerId = containerId
    this.tokens = tokens || null
    // Per instantie overschrijfbaar zodat tests een lokale nepserver kunnen gebruiken.
    this.authBase = authBase || AUTH_BASE
    this.apiBase = apiBase || API_BASE
    this._refreshTimer = null
    this._retryTimer = null
    this._refreshing = null
  }

  /** Aangeroepen (door elke node die meeluistert) telkens als er nieuwe tokens zijn. */
  onTokensUpdated (cb) {
    this.on('tokens', cb)
  }

  setTokens (tokens) {
    this.tokens = tokens
    this.emit('tokens', tokens)
  }

  secondsLeft () {
    if (!this.tokens) return -Infinity
    return this.tokens.obtained_at + Number(this.tokens.expires_in || 3600) - Date.now() / 1000
  }

  // --- Device Code Flow (inloggen) ------------------------------------------------------

  static async startLogin (clientId, scopes, { authBase = AUTH_BASE } = {}) {
    const verifier = crypto.randomBytes(48).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const { status, data } = await postForm(`${authBase}/device/code`, {
      client_id: clientId,
      response_type: 'device_code',
      scope: scopes,
      code_challenge: challenge,
      code_challenge_method: 'S256'
    })
    if (status !== 200 || !data.device_code) {
      throw new CardataAuthError(`device code aanvragen mislukt (${status}): ${data.error || JSON.stringify(data)}`)
    }
    return {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      intervalS: Number(data.interval || 5),
      expiresInS: Number(data.expires_in || 300),
      verifier
    }
  }

  /** Eén keer pollen; geeft { done:false } terug tijdens het wachten, of de tokens zodra ingelogd. */
  static async pollLogin ({ clientId, deviceCode, verifier, authBase = AUTH_BASE }) {
    const { status, data } = await postForm(`${authBase}/token`, {
      client_id: clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      code_verifier: verifier
    })
    if (status === 200 && data.id_token) {
      return { done: true, tokens: Object.assign({}, data, { client_id: clientId, obtained_at: Date.now() / 1000 }) }
    }
    if (data.error === 'authorization_pending') return { done: false }
    if (data.error === 'slow_down') return { done: false, slowDown: true }
    throw new CardataAuthError(`inloggen mislukt: ${data.error || status} ${data.error_description || ''}`)
  }

  // --- Tokenvernieuwing ------------------------------------------------------------------

  /**
   * Eén vernieuwing tegelijk: meerdere aanroepers (timer, retry, ensureFreshTokens) delen
   * dezelfde lopende aanvraag. Anders draait de refresh-token tweemaal door en is de
   * tweede aanvraag met de al ingewisselde token een 4xx.
   */
  refresh () {
    if (this._refreshing) return this._refreshing
    this._refreshing = this._doRefresh().finally(() => { this._refreshing = null })
    return this._refreshing
  }

  async _doRefresh () {
    if (!this.tokens || !this.tokens.refresh_token) throw new CardataAuthError('geen refresh_token, log opnieuw in')
    const { status, data } = await postForm(`${this.authBase}/token`, {
      grant_type: 'refresh_token',
      refresh_token: this.tokens.refresh_token,
      client_id: this.tokens.client_id || this.clientId
    })
    if (status !== 200 || !data.id_token) {
      throw new CardataAuthError(`token vernieuwen mislukt (${status}): ${data.error || JSON.stringify(data)}`, { status, code: data.error })
    }
    this.setTokens(Object.assign({}, this.tokens, data, { obtained_at: Date.now() / 1000 }))
    return this.tokens
  }

  async ensureFreshTokens (marginS = 300) {
    if (this.secondsLeft() < marginS) await this.refresh()
    return this.tokens
  }

  /**
   * Vernieuwt elke intervalMs (standaard 45 min), met een nieuwe poging over 2 minuten bij
   * een netwerkfout of 5xx — een 4xx (refresh-token verlopen/ingetrokken) lost zichzelf
   * niet op en krijgt geen nieuwe poging. Er loopt hooguit één retry tegelijk, en bij het
   * starten wordt alleen vernieuwd als de huidige token binnen een interval verloopt: een
   * redeploy vlak na een inlog hoeft de stream niet meteen opnieuw te verbinden.
   */
  startAutoRefresh ({ intervalMs = 45 * 60 * 1000, retryMs = 2 * 60 * 1000, onError } = {}) {
    this.stopAutoRefresh()
    const tick = () => {
      clearTimeout(this._retryTimer)
      this._retryTimer = null
      this.refresh().catch((err) => {
        if (onError) onError(err)
        if (err.status >= 400 && err.status < 500) return
        if (this._refreshTimer) this._retryTimer = setTimeout(tick, retryMs)
      })
    }
    this._refreshTimer = setInterval(tick, intervalMs)
    if (this.secondsLeft() * 1000 < intervalMs) tick()
  }

  stopAutoRefresh () {
    if (this._refreshTimer) clearInterval(this._refreshTimer)
    if (this._retryTimer) clearTimeout(this._retryTimer)
    this._refreshTimer = null
    this._retryTimer = null
  }

  // --- De stream ---------------------------------------------------------------------

  streamOptions (clientIdMqtt) {
    if (!this.tokens || !this.tokens.gcid) throw new CardataAuthError('nog niet ingelogd')
    return {
      host: STREAM_HOST,
      port: STREAM_PORT,
      protocolVersion: STREAM_PROTOCOL_VERSION,
      keepalive: STREAM_KEEPALIVE_S,
      clientId: clientIdMqtt,
      username: this.tokens.gcid,
      password: this.tokens.id_token,
      protocol: 'mqtts'
    }
  }

  subscribeTopic () {
    if (!this.tokens || !this.tokens.gcid) throw new CardataAuthError('nog niet ingelogd')
    return `${this.tokens.gcid}/${this.vin}`
  }

  // --- REST API (laaddoel) ----------------------------------------------------------

  async _apiRequest (path, { method = 'GET', body } = {}) {
    await this.ensureFreshTokens()
    const token = this.tokens.access_token || this.tokens.id_token
    const res = await fetch(this.apiBase + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'x-version': 'v1',
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await res.json().catch(() => ({}))
    return { status: res.status, data }
  }

  async createContainer (descriptors) {
    const { status, data } = await this._apiRequest('/customers/containers/', {
      method: 'POST',
      body: {
        name: 'victron-dess',
        purpose: 'Laaddoel en laadinstellingen voor thuisbatterij-planning',
        technicalDescriptors: descriptors
      }
    })
    if (status >= 400) throw new CardataAuthError(`container aanmaken mislukt (${status})`, { status, data })
    const id = data.containerId || data.id || data.container_id
    if (!id) throw new CardataAuthError('geen container-ID in het antwoord', { status, data })
    return id
  }

  /** Haalt het laaddoel (en, ter info, de ingestelde AC-limiet) op uit de container. */
  async fetchTarget () {
    if (!this.containerId) throw new CardataAuthError('geen containerId ingesteld')
    const path = `/customers/vehicles/${this.vin}/telematicData?containerId=${encodeURIComponent(this.containerId)}`
    const { status, data } = await this._apiRequest(path)
    if (status !== 200) throw new CardataAuthError(`CarData API gaf ${status}`, { status, data })
    const items = (data && data.telematicData) || data || {}
    let targetSoc
    let acLimitA
    Object.keys(items).forEach((naam) => {
      const v = items[naam] && items[naam].value
      if (v === null || v === undefined) return
      const n = Number(v)
      if (Number.isNaN(n)) return
      if (/stateOfCharge\.target$/.test(naam)) targetSoc = n
      if (/acLimit\.selected$/.test(naam)) acLimitA = n
    })
    if (targetSoc === undefined) throw new CardataAuthError('geen laaddoel in het antwoord', { status, data })
    return { targetSoc, acLimitA }
  }
}

module.exports = { CardataClient, CardataAuthError, clampIntervalMinutes, nextBackoffMs, MIN_TARGET_INTERVAL_MIN }
