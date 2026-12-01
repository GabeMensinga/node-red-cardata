'use strict'

// Een nep-BMW: genoeg van de Device Code Flow, tokenvernieuwing en de CarData REST-API om
// CardataClient tegen een echte (lokale) server te testen, zonder een BMW-account nodig te
// hebben. Twee servers, zoals in het echt: de oauth-host en de api-host zijn niet dezelfde.

const http = require('node:http')

function readBody (req) {
  return new Promise((resolve) => {
    let data = ''
    req.on('data', (c) => { data += c })
    req.on('end', () => resolve(data))
  })
}

function json (res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) })
  res.end(text)
}

function startFakeCardataServer () {
  const state = {
    deviceCodes: new Map(),
    refreshTokens: new Set(),
    approveAfterPolls: 1,
    telematicData: {},
    refreshCount: 0,
    refreshStatus: 200, // zet op 500 om een storing bij BMW na te bootsen
    slowDownOnce: false
  }

  const authServer = http.createServer(async (req, res) => {
    const body = await readBody(req)
    const params = new URLSearchParams(body)
    if (req.method === 'POST' && req.url === '/gcdm/oauth/device/code') {
      const deviceCode = 'dc-' + Math.random().toString(36).slice(2)
      state.deviceCodes.set(deviceCode, { polls: 0, clientId: params.get('client_id') })
      json(res, 200, {
        device_code: deviceCode,
        user_code: '1234-ABCD',
        verification_uri: 'https://example.invalid/activate',
        interval: 0,
        expires_in: 300
      })
      return
    }
    if (req.method === 'POST' && req.url === '/gcdm/oauth/token') {
      const grant = params.get('grant_type')
      if (grant === 'urn:ietf:params:oauth:grant-type:device_code') {
        const entry = state.deviceCodes.get(params.get('device_code'))
        if (!entry) {
          json(res, 400, { error: 'invalid_grant' })
          return
        }
        entry.polls++
        if (state.slowDownOnce) {
          state.slowDownOnce = false
          json(res, 400, { error: 'slow_down' })
          return
        }
        if (entry.polls < state.approveAfterPolls) {
          json(res, 428, { error: 'authorization_pending' })
          return
        }
        const refreshToken = 'rt-' + Math.random().toString(36).slice(2)
        state.refreshTokens.add(refreshToken)
        json(res, 200, {
          id_token: 'idtok-1',
          access_token: 'acc-1',
          refresh_token: refreshToken,
          gcid: 'gcid-test',
          expires_in: 3600,
          scope: 'authenticate_user openid cardata:streaming:read cardata:api:read'
        })
        return
      }
      if (grant === 'refresh_token') {
        state.refreshCount++
        if (state.refreshStatus !== 200) {
          json(res, state.refreshStatus, { error: 'server_error' })
          return
        }
        // Een kleine vertraging zodat gelijktijdige aanroepers elkaar echt overlappen.
        await new Promise((resolve) => setTimeout(resolve, 20))
        const rt = params.get('refresh_token')
        if (!state.refreshTokens.has(rt)) {
          json(res, 400, { error: 'invalid_grant' })
          return
        }
        json(res, 200, { id_token: 'idtok-2', access_token: 'acc-2', refresh_token: rt, gcid: 'gcid-test', expires_in: 3600 })
        return
      }
      json(res, 400, { error: 'unsupported_grant_type' })
      return
    }
    json(res, 404, { error: 'not_found' })
  })

  const apiServer = http.createServer(async (req, res) => {
    const body = await readBody(req)
    if (req.method === 'POST' && req.url === '/customers/containers/') {
      const id = 'container-' + Math.random().toString(36).slice(2)
      json(res, 200, { containerId: id, submitted: JSON.parse(body || '{}') })
      return
    }
    if (req.method === 'GET' && /^\/customers\/vehicles\/[^/]+\/telematicData\?/.test(req.url)) {
      json(res, 200, { telematicData: state.telematicData })
      return
    }
    json(res, 404, { error: 'not_found' })
  })

  return {
    state,
    async listen () {
      await Promise.all([
        new Promise((resolve) => authServer.listen(0, '127.0.0.1', resolve)),
        new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve))
      ])
      return {
        authBase: `http://127.0.0.1:${authServer.address().port}/gcdm/oauth`,
        apiBase: `http://127.0.0.1:${apiServer.address().port}`
      }
    },
    close () {
      return Promise.all([
        new Promise((resolve) => authServer.close(resolve)),
        new Promise((resolve) => apiServer.close(resolve))
      ])
    }
  }
}

module.exports = { startFakeCardataServer }
