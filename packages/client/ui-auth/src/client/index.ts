/**
 * Web access-token login gate, browser half: one `shell.overlay` entry that
 * covers the whole frame with a login form while the deployment's access
 * token is unmet. The gate renders nothing when the surface is ungated or
 * already authenticated, so an ordinary `dsh web` stays untouched. All verbs
 * arrive through the inject face (the connection handle lives in apply); the
 * component holds only its own form state.
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type { ConnectionHandle, ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the layout plugin's SlotMap merge (the shell.overlay seat).
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { AuthGate, type AuthGateProps } from './AuthGate.tsx'
import { en, NS, zh, type AuthKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The login gate's copy. */
    auth: AuthKey
  }
}

export { AuthGate } from './AuthGate.tsx'
export type { AuthGateProps } from './AuthGate.tsx'

/** Required services: the slot registry, the dictionary face, and the wire handle. */
export const inject = ['slots', 'locale', 'connection']

/**
 * Client plugin body: register the dictionaries and the login gate entry.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-auth: dictionaries')
  ctx.slots.register({
    name: 'shell.overlay',
    id: 'auth-gate',
    // Front-most among overlay entries: the gate must sit above anything the
    // app floats while it is up.
    order: -1000,
    locale: NS,
    inject: (): Pick<AuthGateProps, 'check' | 'login' | 'questions' | 'recover' | 'subscribeState'> => {
      const connection = ctx.get('connection') as ConnectionHandle
      return {
        check: async () => {
          const status = await connection.auth.status()
          return !status.enabled || status.authenticated
        },
        login: async (token: string) => {
          const accepted = await connection.auth.login(token)
          if (accepted) connection.retry()
          return accepted
        },
        questions: () => connection.auth.questions(),
        recover: async (answers: string[]) => {
          const accepted = await connection.auth.recover(answers)
          if (accepted) connection.retry()
          return accepted
        },
        subscribeState: (listener: (state: ConnectionState | undefined) => void) =>
          connection.state.subscribe(() => {
            listener(connection.state.getSnapshot())
          }),
      }
    },
  }, AuthGate)
}
