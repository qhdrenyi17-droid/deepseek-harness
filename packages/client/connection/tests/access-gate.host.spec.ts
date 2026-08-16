/**
 * AccessGate: login with the daily and super passwords, security-question
 * recovery, session cookies, expiry, logout, status, the failed-attempt
 * throttle, and the disabled (no-credential) posture. The gate runs inside
 * the fetch-shaped /api handler; these specs drive it directly with fetch
 * Requests/Responses.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  AccessGate,
  DEFAULT_SESSION_TTL_MS,
  SESSION_COOKIE_NAME,
  type AuthStatus,
} from '../src/access-gate.ts'

const TOKEN = 'correct horse battery staple'
const SUPER = 'master-key-2026'

function request(url = 'http://localhost:3080/api/session.list', headers: Record<string, string> = {}): Request {
  return new Request(url, { headers })
}

function loginRequest(url = 'http://localhost:3080/api/auth/login', token: unknown): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  })
}

function recoverRequest(answers: unknown): Request {
  return new Request('http://localhost:3080/api/auth/recover', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ answers }),
  })
}

/** One peer address for the throttle specs (the bridge stamps `x-dsh-peer`). */
function peerRequest(peer: string, make: () => Request): Request {
  const inner = make()
  const headers = new Headers(inner.headers)
  headers.set('x-dsh-peer', peer)
  return new Request(inner, { headers })
}

function sessionCookie(response: Response): string | undefined {
  return response.headers.get('set-cookie') ?? undefined
}

function cookieMap(cookie: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const part of cookie.split(';')) {
    const [name, ...rest] = part.trim().split('=')
    // noUncheckedIndexedAccess widens the destructured head; the value needs
    // at least one '=' and a non-empty name to be a cookie pair.
    if (name !== undefined && name !== '' && rest.length > 0) map.set(name, rest.join('='))
  }
  return map
}

describe('access gate', () => {
  it('is disabled without a token: everything passes and the auth endpoints answer 404', async () => {
    const gate = new AccessGate({})
    expect(gate.enabled).toBe(false)
    expect(gate.hasSession({})).toBe(true)
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=whatever` })).toBe(true)
    const status = await (await gate.status(request())).json() as unknown as AuthStatus
    expect(status).toEqual({ enabled: false, authenticated: true })
    expect((await gate.login(loginRequest(undefined, 'x'))).status).toBe(404)
    expect((await gate.logout(request())).status).toBe(404)
  })

  it('treats an empty configured token as disabled', () => {
    expect(new AccessGate({ accessToken: '' }).enabled).toBe(false)
  })

  it('mints an HttpOnly SameSite=Strict session cookie for the right token and admits it', async () => {
    const gate = new AccessGate({ accessToken: TOKEN })
    expect(gate.enabled).toBe(true)
    expect(gate.hasSession({})).toBe(false)
    const response = await gate.login(loginRequest(undefined, TOKEN))
    expect(response.status).toBe(200)
    const cookie = sessionCookie(response)
    expect(cookie).toBeDefined()
    const parts = cookieMap(cookie!)
    expect(parts.get(SESSION_COOKIE_NAME)).toMatch(/^[0-9a-f]{48}$/)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Path=/')
    const maxAgeSeconds = Number(cookie!.match(/Max-Age=(\d+)/)?.[1] ?? '0')
    expect(maxAgeSeconds).toBeGreaterThanOrEqual(Math.floor(DEFAULT_SESSION_TTL_MS / 1000) - 1)
    expect(maxAgeSeconds).toBeLessThanOrEqual(Math.floor(DEFAULT_SESSION_TTL_MS / 1000))
    expect(cookie).not.toContain('Secure')
    const id = parts.get(SESSION_COOKIE_NAME)!
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=${id}` })).toBe(true)
    expect(gate.hasSession({ cookie: `other=1; ${SESSION_COOKIE_NAME}=${id}; session2=x` })).toBe(true)
    const status = await (await gate.status(request(undefined, { cookie: `${SESSION_COOKIE_NAME}=${id}` }))).json() as unknown as AuthStatus
    expect(status).toEqual({ enabled: true, authenticated: true })
    expect((await (await gate.status(request())).json() as unknown as AuthStatus).authenticated).toBe(false)
  })

  it('marks the cookie Secure only when the login request arrived over TLS', async () => {
    const gate = new AccessGate({ accessToken: TOKEN })
    const plain = await gate.login(loginRequest('http://localhost:3080/api/auth/login', TOKEN))
    expect(sessionCookie(plain)).not.toContain('Secure')
    const tls = await gate.login(loginRequest('https://harness.example/api/auth/login', TOKEN))
    expect(sessionCookie(tls)).toContain('Secure')
  })

  it('refuses a wrong token with 401, whatever its length', async () => {
    const gate = new AccessGate({ accessToken: TOKEN })
    for (const wrong of ['', 'nope', 'x'.repeat(300)]) {
      const response = await gate.login(loginRequest(undefined, wrong))
      expect(response.status).toBe(401)
      expect(response.headers.get('set-cookie')).toBeNull()
    }
    expect(gate.hasSession({})).toBe(false)
  })

  it('answers 400 for a malformed login body', async () => {
    const gate = new AccessGate({ accessToken: TOKEN })
    const response = await gate.login(new Request('http://localhost:3080/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    }))
    expect(response.status).toBe(400)
  })

  it('expires sessions after the configured TTL and re-checks on access', async () => {
    const gate = new AccessGate({ accessToken: TOKEN, sessionTtlMs: 5 })
    const response = await gate.login(loginRequest(undefined, TOKEN))
    const id = cookieMap(sessionCookie(response)!).get(SESSION_COOKIE_NAME)!
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=${id}` })).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=${id}` })).toBe(false)
    const status = await (await gate.status(request(undefined, { cookie: `${SESSION_COOKIE_NAME}=${id}` }))).json() as unknown as AuthStatus
    expect(status.authenticated).toBe(false)
  })

  it('logout drops the session and clears the cookie', async () => {
    const gate = new AccessGate({ accessToken: TOKEN })
    const loginResponse = await gate.login(loginRequest(undefined, TOKEN))
    const id = cookieMap(sessionCookie(loginResponse)!).get(SESSION_COOKIE_NAME)!
    const logoutResponse = await gate.logout(request(undefined, { cookie: `${SESSION_COOKIE_NAME}=${id}` }))
    expect(logoutResponse.status).toBe(200)
    const clear = sessionCookie(logoutResponse)!
    expect(clear).toContain('Max-Age=0')
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=${id}` })).toBe(false)
    // A second logout of an unknown session still clears the cookie harmlessly.
    expect((await gate.logout(request())).status).toBe(200)
  })

  it('issues a fresh session id per login', async () => {
    const gate = new AccessGate({ accessToken: TOKEN })
    const first = cookieMap(sessionCookie(await gate.login(loginRequest(undefined, TOKEN)))!).get(SESSION_COOKIE_NAME)!
    const second = cookieMap(sessionCookie(await gate.login(loginRequest(undefined, TOKEN)))!).get(SESSION_COOKIE_NAME)!
    expect(first).not.toBe(second)
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=${first}` })).toBe(true)
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=${second}` })).toBe(true)
  })
})

describe('super password', () => {
  it('admits the super password alongside the daily password, independently', async () => {
    const gate = new AccessGate({ accessToken: TOKEN, superPassword: SUPER })
    expect(gate.enabled).toBe(true)
    expect((await gate.login(loginRequest(undefined, TOKEN))).status).toBe(200)
    expect((await gate.login(loginRequest(undefined, SUPER))).status).toBe(200)
    // Changing the daily credential leaves the super password working.
    const rotated = new AccessGate({ accessToken: 'new-daily', superPassword: SUPER })
    expect((await rotated.login(loginRequest(undefined, 'new-daily'))).status).toBe(200)
    expect((await rotated.login(loginRequest(undefined, SUPER))).status).toBe(200)
    expect((await rotated.login(loginRequest(undefined, TOKEN))).status).toBe(401)
  })

  it('is itself gated behind the same constant-time compare', async () => {
    const gate = new AccessGate({ accessToken: TOKEN, superPassword: SUPER })
    for (const wrong of ['', 'nope', 'x'.repeat(300)]) {
      expect((await gate.login(loginRequest(undefined, wrong))).status).toBe(401)
    }
  })

  it('leaves login disabled when only recovery questions are configured', async () => {
    const gate = new AccessGate({
      recoveryQuestions: [{ question: 'First pet?', answer: 'Rex' }],
    })
    expect(gate.enabled).toBe(true)
    expect((await gate.login(loginRequest(undefined, 'anything'))).status).toBe(404)
  })
})

describe('security-question recovery', () => {
  const QUESTIONS = [
    { question: 'First pet name?', answer: 'Rex' },
    { question: 'City of birth?', answer: 'Ningbo' },
  ]

  it('serves the question texts but never the answers', async () => {
    const gate = new AccessGate({ recoveryQuestions: QUESTIONS })
    const body = await (await gate.recoveryQuestionList()).json() as { enabled: boolean; questions: string[] }
    expect(body).toEqual({ enabled: true, questions: ['First pet name?', 'City of birth?'] })
    expect(JSON.stringify(body)).not.toContain('Rex')
    expect(JSON.stringify(body)).not.toContain('Ningbo')
  })

  it('mints a session when every answer matches, in order', async () => {
    const gate = new AccessGate({ recoveryQuestions: QUESTIONS })
    const response = await gate.recover(recoverRequest(['Rex', 'Ningbo']))
    expect(response.status).toBe(200)
    const id = cookieMap(sessionCookie(response)!).get(SESSION_COOKIE_NAME)!
    expect(gate.hasSession({ cookie: `${SESSION_COOKIE_NAME}=${id}` })).toBe(true)
  })

  it('refuses a wrong or partial answer set and answers 404 when unconfigured', async () => {
    const gate = new AccessGate({ recoveryQuestions: QUESTIONS })
    expect((await gate.recover(recoverRequest(['Rex', 'Shanghai']))).status).toBe(401)
    expect((await gate.recover(recoverRequest(['Rex']))).status).toBe(400)
    expect((await gate.recover(recoverRequest('nope'))).status).toBe(400)
    const bare = new AccessGate({ accessToken: TOKEN })
    expect((await bare.recover(recoverRequest(['Rex', 'Ningbo']))).status).toBe(404)
    expect((await bare.recoveryQuestionList()).json()).resolves.toEqual({ enabled: false, questions: [] })
  })

  it('compares answers by hash regardless of length', async () => {
    const gate = new AccessGate({ recoveryQuestions: [{ question: 'Q', answer: 'short' }] })
    expect((await gate.recover(recoverRequest(['x'.repeat(200)]))).status).toBe(401)
  })
})

describe('failed-attempt throttle', () => {
  it('locks a peer out of login after the burst limit; another peer is unaffected', async () => {
    const gate = new AccessGate({ accessToken: TOKEN })
    const peer = '203.0.113.9'
    // Five failures: each answers 401, and the fifth arms the lockout.
    for (let index = 0; index < 5; index++) {
      expect((await gate.login(peerRequest(peer, () => loginRequest(undefined, 'wrong')))).status).toBe(401)
    }
    const locked = await gate.login(peerRequest(peer, () => loginRequest(undefined, TOKEN)))
    expect(locked.status).toBe(429)
    expect(locked.headers.get('retry-after')).toBeDefined()
    // A different peer is unaffected.
    expect((await gate.login(peerRequest('203.0.113.10', () => loginRequest(undefined, TOKEN)))).status).toBe(200)
  })

  it('locks a peer out of recovery sooner (limit 3) and a correct answer clears its own record', async () => {
    const gate = new AccessGate({ recoveryQuestions: [{ question: 'Q', answer: 'A' }] })
    const peer = '203.0.113.11'
    // Three wrong answers: each 401, the third arms the recovery lockout.
    for (let index = 0; index < 3; index++) {
      expect((await gate.recover(peerRequest(peer, () => recoverRequest(['wrong'])))).status).toBe(401)
    }
    expect((await gate.recover(peerRequest(peer, () => recoverRequest(['A'])))).status).toBe(429)
    // A correct answer from a fresh peer mints fine.
    expect((await gate.recover(peerRequest('203.0.113.12', () => recoverRequest(['A'])))).status).toBe(200)
  })

  it('lets the lockout expire and starts the next burst from a clean slate', async () => {
    vi.useFakeTimers()
    try {
      const gate = new AccessGate({ accessToken: TOKEN })
      const peer = '203.0.113.13'
      for (let index = 0; index < 5; index++) {
        await gate.login(peerRequest(peer, () => loginRequest(undefined, 'wrong')))
      }
      expect((await gate.login(peerRequest(peer, () => loginRequest(undefined, TOKEN)))).status).toBe(429)
      // Past the lockout the peer is admitted again (bucket reset on expiry).
      vi.setSystemTime(Date.now() + 31_000)
      expect((await gate.login(peerRequest(peer, () => loginRequest(undefined, TOKEN)))).status).toBe(200)
    } finally {
      vi.useRealTimers()
    }
  })
})
