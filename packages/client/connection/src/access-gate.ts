/**
 * Access-token gate for the Web /api transport. A deployment that configures
 * credentials turns the browser surface from "whoever can reach the port is
 * the operator" into a password gate: every /api request and every event
 * WebSocket upgrade must carry a session cookie minted by the login or the
 * recovery endpoint.
 *
 * Credentials are layered so the operator can never lock themselves out:
 * - the login password (the configured access token) — the daily credential,
 *   changeable at any time;
 * - an optional super password — independent of the login password: changing
 *   either leaves the other working, so a forgotten daily password is not a
 *   lockout;
 * - optional recovery security questions — the last remote resort, answered
 *   through the recovery endpoint (answers are compared against in-memory
 *   hashes; the question texts are served, never the answers).
 * Every comparison is constant-time; the session is a random HttpOnly
 * SameSite=Strict cookie remembered in-process (a restart logs every browser
 * out).
 *
 * Failed attempts are throttled per peer (the HTTP bridge stamps the socket
 * address into an internal header): login locks after a burst, recovery locks
 * sooner and longer, because both are high-value credentials. The thresholds
 * are security invariants and deliberately not configurable.
 *
 * This is an authentication layer, separate from the browser-trust fence
 * (api-request-trust.ts), which stays a DNS-rebinding and cross-site defense.
 * Both run for every /api request: the fence first, the gate second.
 *
 * @module @deepseek-ai/dsh-client-connection/access-gate
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { PEER_HEADER, type AuthStatus } from './auth-paths.ts'

export {
  AUTH_LOGIN_PATH,
  AUTH_LOGOUT_PATH,
  AUTH_RECOVER_PATH,
  AUTH_RECOVERY_QUESTIONS_PATH,
  AUTH_STATUS_PATH,
} from './auth-paths.ts'
export type { AuthStatus } from './auth-paths.ts'

/** Name of the HttpOnly session cookie the login endpoint mints. */
export const SESSION_COOKIE_NAME = 'dsh_session'

/** Default session lifetime: 7 days, matching a typical local-operator surface. */
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** One configured security question: the text the browser shows and the plaintext answer (hashed at load). */
export interface RecoveryQuestion {
  /** The question text served to the recovery form. */
  question: string
  /** The expected answer, compared through its hash only. */
  answer: string
}

/** Credential configuration handed to the gate. */
export interface AccessGateOptions {
  /** The daily login password; absent or empty disables login. */
  accessToken?: string
  /** How long one login session stays valid. */
  sessionTtlMs?: number
  /** The independent recovery password; works regardless of `accessToken`. */
  superPassword?: string
  /** Optional last-resort security questions. */
  recoveryQuestions?: readonly RecoveryQuestion[]
}

/** Failed-attempt throttle policy; thresholds are security invariants, not tunables. */
interface ThrottlePolicy {
  /** Consecutive failures that arm the lockout. */
  limit: number
  /** Lockout duration for the first lock; doubles per escalation, capped at `maxMs`. */
  baseMs: number
  /** Upper bound for the escalating lockout. */
  maxMs: number
}

const LOGIN_THROTTLE: ThrottlePolicy = { limit: 5, baseMs: 30_000, maxMs: 15 * 60_000 }
const RECOVERY_THROTTLE: ThrottlePolicy = { limit: 3, baseMs: 60_000, maxMs: 30 * 60_000 }

/** Request facts the gate reads from either HTTP representation. */
type GateHeaders = IncomingHttpHeaders | Headers

function header(headers: GateHeaders, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

/** SHA-256 digest of a secret, normalizing length for a constant-time compare. */
function digest(secret: string): Buffer {
  return createHash('sha256').update(secret).digest()
}

/** Constant-time secret comparison: length is normalized by hashing first. */
function secretMatches(candidate: string, expected: string): boolean {
  return timingSafeEqual(digest(candidate), digest(expected))
}

/** The session cookie value from a request's Cookie header, or undefined. */
function cookieValue(headers: GateHeaders): string | undefined {
  const raw = header(headers, 'cookie')
  if (raw === undefined) return undefined
  for (const part of raw.split(';')) {
    const name = part.trim().slice(0, SESSION_COOKIE_NAME.length)
    const value = part.trim().slice(SESSION_COOKIE_NAME.length + 1)
    if (name === SESSION_COOKIE_NAME && value !== '') return value
  }
  return undefined
}

function jsonResponse(body: unknown, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
  })
}

/** One peer's failed-attempt record. */
interface ThrottleBucket {
  failures: number
  /** Escalation count: how many lockouts this peer has armed (never decays while the peer keeps failing). */
  lockCount: number
  /** Epoch ms until which attempts are refused. */
  lockedUntil: number
}

/**
 * The access gate. Construct one per plugin load with the composed config;
 * every method is safe to call whether or not the gate is enabled.
 */
export class AccessGate {
  /** Live sessions: session id -> expiry epoch ms. */
  private readonly sessions = new Map<string, number>()
  /** Failed-attempt buckets by peer address (throttle). */
  private readonly throttle = new Map<string, ThrottleBucket>()
  /** Answer hashes per configured question, in order. */
  private readonly answerHashes: readonly Buffer[]
  private readonly questionTexts: readonly string[]

  private readonly accessToken: string | undefined
  private readonly superPassword: string | undefined
  private readonly sessionTtlMs: number

  /**
   * @param options - the composed credential configuration.
   */
  constructor(options: AccessGateOptions) {
    this.accessToken = options.accessToken
    this.superPassword = options.superPassword
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS
    const questions = options.recoveryQuestions ?? []
    this.questionTexts = questions.map(q => q.question)
    // Answers are compared through their hashes only; the plaintext answers
    // never leave the config and never appear in any response or log.
    this.answerHashes = questions.map(q => digest(q.answer))
  }

  /** Whether this deployment requires a credential: any of login, super password, or questions. */
  get enabled(): boolean {
    return this.hasLoginCredential || this.answerHashes.length > 0
  }

  /** Whether at least one password-style credential is configured. */
  private get hasLoginCredential(): boolean {
    return (this.accessToken !== undefined && this.accessToken !== '')
      || (this.superPassword !== undefined && this.superPassword !== '')
  }

  /**
   * Whether one request is admitted: always true when the gate is disabled,
   * otherwise true only for a request carrying a live session cookie.
   * @param headers - request headers (Node or fetch representation).
   * @returns whether the request may reach the API.
   */
  hasSession(headers: GateHeaders): boolean {
    if (!this.enabled) return true
    const id = cookieValue(headers)
    if (id === undefined) return false
    const expiresAt = this.sessions.get(id)
    if (expiresAt === undefined) return false
    if (expiresAt <= Date.now()) {
      this.sessions.delete(id)
      return false
    }
    return true
  }

  /**
   * Handle the login endpoint: exchange the login password OR the super
   * password for a session cookie.
   * @param request - the login POST request.
   * @returns 200 + Set-Cookie on success, 401 on a wrong credential, 429 while throttled, 400 on a malformed body, 404 when no password is configured.
   */
  async login(request: Request): Promise<Response> {
    if (!this.hasLoginCredential) {
      return jsonResponse({ error: 'access control is disabled on this server' }, 404)
    }
    const peer = this.peerOf(request)
    const throttled = this.throttled(peer)
    if (throttled !== undefined) return throttled
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return jsonResponse({ error: 'login body must be JSON' }, 400)
    }
    const token = (body as { token?: unknown } | null)?.token
    // Compare both passwords in constant time; never echo anything about them.
    const accepted = typeof token === 'string' && token !== '' && (
      (this.accessToken !== undefined && this.accessToken !== '' && secretMatches(token, this.accessToken))
      || (this.superPassword !== undefined && this.superPassword !== '' && secretMatches(token, this.superPassword))
    )
    if (!accepted) {
      this.recordFailure(peer, LOGIN_THROTTLE)
      return jsonResponse({ error: 'invalid access token' }, 401)
    }
    this.clearThrottle(peer)
    return this.mintSession(request)
  }

  /**
   * Handle the recovery endpoint: answer every configured security question
   * to mint a session without any password.
   * @param request - the recovery POST request.
   * @returns 200 + Set-Cookie when every answer matches, 401 otherwise, 429 while throttled, 400 on a malformed body, 404 when no questions are configured.
   */
  async recover(request: Request): Promise<Response> {
    if (this.answerHashes.length === 0) {
      return jsonResponse({ error: 'recovery is not configured on this server' }, 404)
    }
    const peer = this.peerOf(request)
    const throttled = this.throttled(peer)
    if (throttled !== undefined) return throttled
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return jsonResponse({ error: 'recovery body must be JSON' }, 400)
    }
    const answers = (body as { answers?: unknown } | null)?.answers
    if (!Array.isArray(answers) || answers.length !== this.answerHashes.length) {
      return jsonResponse({ error: 'recovery requires an answer for every configured question' }, 400)
    }
    const accepted = this.answerHashes.every((hash, index) => {
      const answer = answers[index]
      return typeof answer === 'string' && answer !== '' && timingSafeEqual(digest(answer), hash)
    })
    if (!accepted) {
      this.recordFailure(peer, RECOVERY_THROTTLE)
      return jsonResponse({ error: 'recovery answers are not correct' }, 401)
    }
    this.clearThrottle(peer)
    return this.mintSession(request)
  }

  /**
   * Handle the recovery-question list endpoint: the question texts the
   * recovery form renders. The answers never leave the gate.
   * @returns 200 with `{ enabled, questions }`.
   */
  async recoveryQuestionList(): Promise<Response> {
    return jsonResponse({
      enabled: this.answerHashes.length > 0,
      questions: [...this.questionTexts],
    }, 200)
  }

  /**
   * Handle the logout endpoint: drop the session and clear the cookie.
   * @param request - the logout POST request.
   * @returns 200 with a clearing Set-Cookie, or 404 when the gate is disabled.
   */
  async logout(request: Request): Promise<Response> {
    if (!this.enabled) return jsonResponse({ error: 'access control is disabled on this server' }, 404)
    const id = cookieValue(request.headers)
    if (id !== undefined) this.sessions.delete(id)
    const clear = `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
    return jsonResponse({ ok: true }, 200, { 'set-cookie': clear })
  }

  /**
   * Handle the status endpoint: report whether access is gated and whether
   * this request is already admitted.
   * @param request - the status GET request.
   * @returns 200 with the `{ enabled, authenticated }` status body.
   */
  async status(request: Request): Promise<Response> {
    return jsonResponse({ enabled: this.enabled, authenticated: this.hasSession(request.headers) } satisfies AuthStatus, 200)
  }

  private peerOf(request: Request): string {
    return header(request.headers, PEER_HEADER) ?? 'unknown'
  }

  /** 429 response when the peer is currently locked out, else undefined. */
  private throttled(peer: string): Response | undefined {
    const bucket = this.throttle.get(peer)
    if (bucket === undefined) return undefined
    if (bucket.lockedUntil <= Date.now()) {
      // Only a bucket that actually went through a lockout resets here; a
      // never-locked bucket must keep accumulating failures toward the limit.
      if (bucket.lockCount > 0) {
        // The lockout elapsed; start the peer's next burst from a clean slate
        // (lockCount keeps escalating while the peer keeps failing).
        bucket.failures = 0
        bucket.lockedUntil = 0
      }
      return undefined
    }
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.lockedUntil - Date.now()) / 1000))
    return jsonResponse({ error: 'too many failed attempts; try again later' }, 429, {
      'retry-after': String(retryAfterSeconds),
    })
  }

  /** Record one failed attempt; arming the escalating lockout at the policy limit. */
  private recordFailure(peer: string, policy: ThrottlePolicy): void {
    const bucket = this.throttle.get(peer) ?? { failures: 0, lockCount: 0, lockedUntil: 0 }
    bucket.failures += 1
    if (bucket.failures >= policy.limit) {
      bucket.failures = 0
      bucket.lockCount += 1
      const duration = Math.min(policy.maxMs, policy.baseMs * 2 ** (bucket.lockCount - 1))
      bucket.lockedUntil = Date.now() + duration
    }
    this.throttle.set(peer, bucket)
  }

  /** A successful credential exchange clears the peer's failed-attempt record. */
  private clearThrottle(peer: string): void {
    this.throttle.delete(peer)
  }

  /** Mint a session cookie for the request and remember the session. */
  private mintSession(request: Request): Response {
    const sessionId = randomBytes(24).toString('hex')
    const expiresAt = Date.now() + this.sessionTtlMs
    this.sessions.set(sessionId, expiresAt)
    return jsonResponse({ ok: true }, 200, { 'set-cookie': this.sessionCookie(sessionId, request.url, expiresAt) })
  }

  private sessionCookie(sessionId: string, requestUrl: string, expiresAt: number): string {
    const ttlSeconds = Math.max(1, Math.floor((expiresAt - Date.now()) / 1000))
    // Secure only when the connection this request arrived on is already TLS:
    // the dsh web server speaks plain HTTP, so deployments put TLS at a proxy
    // in front and the cookie rides that hop in clear. SameSite=Strict keeps
    // the cookie off cross-site requests; the browser-trust fence stays the
    // cross-site defense regardless.
    const secure = requestUrl.startsWith('https:')
    return `${SESSION_COOKIE_NAME}=${sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${String(ttlSeconds)}${secure ? '; Secure' : ''}`
  }
}
