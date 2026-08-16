/** Host HTTP bridge for browser-client RPC. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-attachment'
// Activates the webServer Context merge used below.
import type { WebRoute, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import { toFetchHandler } from '@deepseek-ai/dsh-host-apiproxy'
import { API_PATH, HOST_EVENTS_PATH, MUX_EVENTS_PATH } from './api-path.ts'
import { bridge, DEFAULT_MAX_REQUEST_BODY_BYTES } from './http-bridge.ts'
import { assertTrustedAuthority, isTrustedApiRequest } from './api-request-trust.ts'
import { AccessGate, DEFAULT_SESSION_TTL_MS } from './access-gate.ts'
import { HostConnectionService } from './rpc-host.ts'
import { rejectWebSocketUpgrade, WebSocketDownlinks } from './websocket-downlink.ts'

export type {
  ConnectionRpcAuthority,
  ConnectionRpcEndpointMatcher,
  ConnectionRpcHandler,
  ConnectionRpcHandlerOptions,
  HostConnectionHandle,
  HostConnectionRpc,
} from './rpc.ts'
export { HostConnectionService } from './rpc-host.ts'

export { API_PATH, HOST_EVENTS_PATH, MUX_EVENTS_PATH } from './api-path.ts'

/** Stable Cordis plugin name. */
export const name = 'client-connection'

/** Headroom for RPC JSON fields around aggregate base64 image payloads. */
const REQUEST_ENVELOPE_HEADROOM_BYTES = 1024 * 1024

function assertImageBodyCapacity(ctx: Context, maxRequestBodyBytes: number): void {
  const attachments = ctx.get('attachments')
  if (attachments === undefined) return
  const requiredImageBodyBytes = Math.ceil(
    attachments.imageLimits.maxMessageImageBytes * 4 / 3,
  ) + REQUEST_ENVELOPE_HEADROOM_BYTES
  if (maxRequestBodyBytes < requiredImageBodyBytes) {
    throw new Error(
      `client-connection maxRequestBodyBytes (${String(maxRequestBodyBytes)}) must be at least `
      + `${String(requiredImageBodyBytes)} for the configured aggregate image limit`,
    )
  }
}

/** Services required before providing Connection; API Proxy is an optional `/api` fallback. */
export const inject = ['webServer']

/** One recovery security question configured in `connection.recoveryQuestions`. */
export interface RecoveryQuestionConfig {
  /** The question text served to the recovery form. */
  question: string
  /** The expected answer, compared through its hash only; the API never returns it. */
  answer: string
}

/** Plugin config: the deployment's non-loopback serving authorities. */
export interface ConnectionConfig {
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The /api trust fence refuses any
   * request whose Host is neither loopback nor listed here, so a
   * non-loopback (`0.0.0.0`) deployment must declare the names it is reached
   * by (the dsh CLI derives the machine's LAN IP literals itself). An entry
   * that is not a bare, canonical authority fails the plugin load.
   */
  trustedHosts?: string[]
  /** Maximum buffered JSON body for every `/api` request. */
  maxRequestBodyBytes?: number
  /**
   * Access token guarding every `/api` request and event WebSocket when set.
   * The browser must log in through `/api/auth/login` to mint a session
   * cookie; absent or empty serves without authentication. An explicit empty
   * string is a misconfiguration and fails the load.
   */
  accessToken?: string
  /** How long one login session stays valid. */
  sessionTtlMs?: number
  /**
   * Independent recovery password accepted by the login endpoint regardless
   * of `accessToken` changes — the operator's "cannot lock myself out"
   * credential. An explicit empty string fails the load like `accessToken`.
   */
  superPassword?: string
  /**
   * Optional last-resort security questions: answering every one through
   * `/api/auth/recover` mints a session without any password. Question texts
   * are served to the recovery form; answers are compared through in-memory
   * hashes only.
   */
  recoveryQuestions?: RecoveryQuestionConfig[]
}

export const Config: z<ConnectionConfig> = z.object({
  trustedHosts: z.array(String).default([]),
  maxRequestBodyBytes: z.natural().min(1).default(DEFAULT_MAX_REQUEST_BODY_BYTES),
  // Schemastery object fields are optional unless `.required()`; absent means
  // no gate, and an explicit empty value fails the load in apply.
  accessToken: z.string(),
  sessionTtlMs: z.natural().min(1).default(DEFAULT_SESSION_TTL_MS),
  superPassword: z.string(),
  recoveryQuestions: z.array(z.object({
    question: z.string(),
    answer: z.string(),
  })),
})

/**
 * Methods gated to loopback while no access-token gate is armed. Native
 * dialogs act on the host machine; the settings and credential domains mutate
 * the user's configuration and secret store, and READING them is equally
 * privileged — `settings.describe` returns every exposed namespace's
 * configuration and `credentials.describe` reports whether an arbitrary
 * environment-variable name is configured and where from, which is
 * reconnaissance no anonymous caller should have. `trustedHosts` is a
 * DNS-rebinding fence, explicitly not authentication, so without a gate the
 * whole configuration plane stays loopback-same-origin. An ARMED gate lifts
 * the pin: the session cookie is the authentication, so the plane follows the
 * ordinary trusted-host fence for authenticated requests.
 * `llm.discoverModels` belongs to that plane on both counts: it carries a
 * draft credential, and it makes the HOST issue a GET to a URL the caller
 * chose and reports back the status or the parsed body — an anonymous LAN
 * caller would have a probe for whatever the host can reach and the browser
 * cannot.
 *
 * The model catalog (`llm.providers`, `llm.models`) is deliberately NOT here:
 * it carries provider ids, display names, and model lists — no endpoints,
 * keys, or key state — and a LAN client's model picker legitimately needs it.
 */
const PRIVILEGED_METHODS = new Set([
  // A preset composition names the plugins a session runs, so reading one is
  // reconnaissance; copy and remove rearrange what the deployment offers, and
  // openDocument drives the host desktop — all more than the roster beside
  // them. (Authoring is copy-only, so no method here accepts composition text
  // or a path; the pin is about who may manage the roster at all.)
  //
  // CHOOSING one is not pinned, and `agentPreset.list` is not either. Picking a
  // preset looks like escalation — one of them mounts the toolset that edits the
  // live runtime — but `session.create` already takes an `agentPreset`, so
  // pinning only the switch would leave the same capability one method over.
  // The deeper reason is that the capability is not the preset's to grant: the
  // deployment's own default already carries `bash` and the filesystem tools, so
  // any caller that may start a session at all can already run commands as this
  // process. Pinning the switch would be a fence beside an open gate.
  'agentPreset.read',
  'agentPreset.copy',
  'agentPreset.openDocument',
  'agentPreset.remove',
  'host.pickDirectory',
  'host.openPath',
  'settings.describe',
  'settings.openDocument',
  'settings.update',
  'settings.replace',
  'settings.mutate',
  'credentials.describe',
  'credentials.set',
  'credentials.unset',
  'llm.discoverModels',
])

/**
 * Mounts the API gateway under the browser transport prefix. Every request on
 * the prefix passes the browser-trust fence first (DNS-rebinding and
 * cross-site defense — [api-request-trust](./api-request-trust.ts));
 * privileged methods additionally pass it with an empty trust list, which
 * pins them to loopback.
 * @param ctx - Host plugin context.
 * @param config - resolved plugin config (schema defaults applied).
 */
export function apply(ctx: Context, config?: ConnectionConfig): void {
  // The Loader resolves schema defaults; hand-built test contexts may pass none.
  const trustedHosts = config?.trustedHosts ?? []
  const maxRequestBodyBytes = config?.maxRequestBodyBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES
  // An explicit empty credential would silently disable the gate it was meant
  // to arm; fail the load instead of serving the surface without protection.
  if (config?.accessToken === '' || config?.superPassword === '') {
    throw new Error('client-connection: accessToken and superPassword must not be empty; omit them to serve without authentication')
  }
  const gate = new AccessGate({
    ...config?.accessToken !== undefined && { accessToken: config.accessToken },
    ...config?.sessionTtlMs !== undefined && { sessionTtlMs: config.sessionTtlMs },
    ...config?.superPassword !== undefined && { superPassword: config.superPassword },
    ...config?.recoveryQuestions !== undefined && { recoveryQuestions: config.recoveryQuestions },
  })
  // Config boundary: a malformed entry fails the load loudly here rather than
  // silently authorizing its hostname prefix at request time.
  for (const entry of trustedHosts) assertTrustedAuthority(entry)
  if (ctx.get('apiProxy') !== undefined) assertImageBodyCapacity(ctx, maxRequestBodyBytes)
  // OpenClaw-style guardrail: declaring remote serving authorities without an
  // access token means every device that can reach this machine's URL can
  // operate the agent. Warn loudly at boot — the browser-trust fence is a
  // reachability policy, not authentication.
  if (trustedHosts.length > 0 && !gate.enabled) {
    ctx.logger.warn(
      'client-connection: serving trusted remote authorities without an access token; '
      + 'anyone who can open this server\'s URL can operate the agent. '
      + 'Arm the gate with `--access-token <secret>` (dsh web) or connection.accessToken.',
    )
  }
  const connection = new HostConnectionService(ctx, trustedHosts, gate)
  const fetchHandler = connection.createSharedFetchHandler(API_PATH, {
    async fetch(request) {
      const pathname = new URL(request.url).pathname
      const method = pathname.startsWith(`${API_PATH}/`)
        ? pathname.slice(API_PATH.length + 1)
        : undefined
      // The loopback pin exists to protect the configuration plane while no
      // authentication exists. An armed gate authenticates every request that
      // reaches this handler (the shared channel answered 401 otherwise), so
      // the pin lifts and the ordinary trusted-host fence applies.
      if (method !== undefined
        && PRIVILEGED_METHODS.has(method)
        && !isTrustedApiRequest(request, [])
        && !gate.enabled) {
        return new Response('forbidden', { status: 403 })
      }
      if (request.method === 'GET' && (pathname === MUX_EVENTS_PATH || pathname === HOST_EVENTS_PATH)) {
        return new Response('upgrade required', {
          status: 426,
          headers: { connection: 'Upgrade', upgrade: 'websocket' },
        })
      }
      const apiProxy = ctx.get('apiProxy')
      if (apiProxy === undefined) return new Response('not found', { status: 404 })
      return toFetchHandler(apiProxy).fetch(request)
    },
  })
  const route: WebRoute = {
    kind: 'prefix',
    path: API_PATH,
    handler: async (req, res) => {
      if (!isTrustedApiRequest(req, trustedHosts)) {
        res.writeHead(403)
        res.end('forbidden')
        return
      }
      await bridge(req, res, fetchHandler, maxRequestBodyBytes)
    },
  }
  ctx.effect(() => ctx.webServer.register(route), 'client-connection: /api route')
  ctx.inject(['apiProxy'], (apiCtx) => {
    assertImageBodyCapacity(apiCtx, maxRequestBodyBytes)
    const downlinks = new WebSocketDownlinks(apiCtx.apiProxy)
    const registerDownlink = (
      path: string,
      handle: WebUpgradeRoute['handler'],
    ): void => {
      apiCtx.effect(() => apiCtx.webServer.registerUpgrade({
        path,
        handler: (req, socket, head) => {
          if (!isTrustedApiRequest(req, trustedHosts)) {
            rejectWebSocketUpgrade(socket)
            return
          }
          // The handshake carries the session cookie like any same-origin
          // request; a gated deployment without one is refused here, before
          // any event frame leaks to the unauthenticated socket.
          if (gate.enabled && !gate.hasSession(req.headers)) {
            rejectWebSocketUpgrade(socket, 401)
            return
          }
          return handle(req, socket, head)
        },
      }), `client-connection: ${path} WebSocket`)
    }
    apiCtx.effect(() => () => downlinks.close(), 'client-connection: WebSocket downlinks')
    registerDownlink(MUX_EVENTS_PATH, (req, socket, head) => { downlinks.handleMux(req, socket, head) })
    registerDownlink(HOST_EVENTS_PATH, (req, socket, head) => { downlinks.handleHost(req, socket, head) })
  })
}
