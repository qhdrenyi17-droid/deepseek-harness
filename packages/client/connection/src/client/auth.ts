/**
 * Browser auth face over the access-token endpoints. Same-origin fetch sends
 * the session cookie automatically once the login endpoint mints it; these
 * verbs are the whole client surface (the gate UI and anything else that
 * needs to know "is this deployment gated, and am I in?").
 */

import {
  AUTH_LOGIN_PATH,
  AUTH_LOGOUT_PATH,
  AUTH_RECOVER_PATH,
  AUTH_RECOVERY_QUESTIONS_PATH,
  AUTH_STATUS_PATH,
  type AuthStatus,
} from '../auth-paths.ts'

export type { AuthStatus } from '../auth-paths.ts'

/** The auth face on `ctx.connection`. */
export interface ConnectionAuth {
  /** Whether the server gates access and whether this browser is already admitted. */
  status(): Promise<AuthStatus>
  /**
   * Exchange the login password or the super password for a session cookie.
   * @param token - the deployment's password.
   * @returns whether the server accepted it.
   */
  login(token: string): Promise<boolean>
  /** Drop the session cookie. */
  logout(): Promise<void>
  /** The configured recovery question texts, or [] when recovery is not configured. */
  questions(): Promise<string[]>
  /**
   * Answer every configured security question to mint a session without a password.
   * @param answers - one answer per configured question, in order.
   * @returns whether the server accepted them.
   */
  recover(answers: string[]): Promise<boolean>
}

function resolveOrigin(): string {
  const loc = (globalThis as { location?: { origin?: string } }).location
  return loc?.origin !== undefined && loc.origin !== 'null' ? loc.origin : 'http://dsh.internal'
}

/** Real auth face over the live server.
 * @returns the auth face bound to the current page origin.
 */
export function webAuth(): ConnectionAuth {
  return {
    async status() {
      try {
        const response = await fetch(new URL(AUTH_STATUS_PATH, resolveOrigin()), { credentials: 'same-origin' })
        if (!response.ok) return { enabled: false, authenticated: false }
        return (await response.json()) as AuthStatus
      } catch {
        // An unreachable status endpoint means the surface itself is
        // unreachable, not that a login is due; report an ungated surface so
        // the app's own connection-error path owns the presentation.
        return { enabled: false, authenticated: false }
      }
    },
    async login(token) {
      const response = await fetch(new URL(AUTH_LOGIN_PATH, resolveOrigin()), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        credentials: 'same-origin',
      })
      return response.ok
    },
    async logout() {
      await fetch(new URL(AUTH_LOGOUT_PATH, resolveOrigin()), { method: 'POST', credentials: 'same-origin' })
    },
    async questions() {
      try {
        const response = await fetch(new URL(AUTH_RECOVERY_QUESTIONS_PATH, resolveOrigin()), { credentials: 'same-origin' })
        if (!response.ok) return []
        const body = (await response.json()) as { enabled?: boolean; questions?: unknown }
        return Array.isArray(body.questions) ? body.questions.filter((q): q is string => typeof q === 'string') : []
      } catch {
        return []
      }
    },
    async recover(answers) {
      const response = await fetch(new URL(AUTH_RECOVER_PATH, resolveOrigin()), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers }),
        credentials: 'same-origin',
      })
      return response.ok
    },
  }
}

/** No-op auth face for fixture mode (no server to gate). */
export const DISABLED_AUTH: ConnectionAuth = {
  status: async () => ({ enabled: false, authenticated: true }),
  login: async () => true,
  logout: async () => {},
  questions: async () => [],
  recover: async () => true,
}
