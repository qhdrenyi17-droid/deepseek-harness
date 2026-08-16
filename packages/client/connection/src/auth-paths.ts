/**
 * Access-token auth endpoint paths shared by the host gate and the browser
 * client. This module carries no imports so both halves of the package can
 * consume it (the browser bundle inlines it without dragging host code).
 */

/** Login endpoint: POST `{ token }`, answers 200 + session cookie or 401. */
export const AUTH_LOGIN_PATH = '/api/auth/login' as const

/** Logout endpoint: POST, answers 200 and clears the session cookie. */
export const AUTH_LOGOUT_PATH = '/api/auth/logout' as const

/** Status endpoint: GET, answers `{ enabled, authenticated }`. */
export const AUTH_STATUS_PATH = '/api/auth/status' as const

/** Recovery endpoint: POST `{ answers }`, answers the configured security questions for a session. */
export const AUTH_RECOVER_PATH = '/api/auth/recover' as const

/** Recovery-question list endpoint: GET, answers `{ enabled, questions }` (never the answers). */
export const AUTH_RECOVERY_QUESTIONS_PATH = '/api/auth/recovery-questions' as const

/** Internal request header the HTTP bridge stamps with the peer address, used by the gate's failed-attempt throttle. */
export const PEER_HEADER = 'x-dsh-peer' as const

/** Status answer of the status endpoint: whether access is gated and whether this request is admitted. */
export interface AuthStatus {
  /** Whether the server configured an access token. */
  enabled: boolean
  /** Whether the request already carries a valid session (true whenever `enabled` is false). */
  authenticated: boolean
}
