# Agent Note: Web access-token gate for remote `dsh web` instances

Status: implemented

English | [中文](2026-08-16-web-access-token-gate.zh.md)

## Problem

The Web GUI is a remote-code-execution surface: `session.prompt` drives an agent that runs bash, and the browser-trust fence ([api browser-trust boundary](2026-07-28-api-browser-trust-boundary.md)) is a confused-deputy defense, explicitly not authentication. Any instance reachable beyond the operator's own machine — a tunnel, port forwarding, a LAN bind, or a shared desktop — gives everyone who can open the URL full control of the host. The docs said so outright ("no TLS, auth, or origin policy"), and the CLI refused `--host 0.0.0.0` "until remote access has an authentication layer", but no such layer existed, so the only safe deployment was loopback-only.

## Decision

Add an opt-in access-token gate at the `/api` carrier. A deployment that configures `accessToken` (the web app's `--access-token` flag) requires every `/api` request and every event-WebSocket upgrade to carry a session cookie; without one, requests answer 401 and upgrades are refused before any event frame. The gate (`dsh-client-connection/src/access-gate.ts`) runs after the trust fence, keeps its own three unauthenticated endpoints, and is a shared single secret, not user accounts:

- `POST /api/auth/login` compares the offered token in constant time (SHA-256 + `timingSafeEqual`, length normalized) against the configured secret and mints a random HttpOnly `SameSite=Strict` session cookie. Sessions live in an in-process map with `sessionTtlMs` lifetime (default 7 days); a restart logs every browser out. The cookie is `Secure` only when the request already arrived over TLS — the server speaks plain HTTP, so TLS stays a proxy concern, documented as such.
- `POST /api/auth/logout` drops the session and clears the cookie; `GET /api/auth/status` reports `{ enabled, authenticated }` so the browser knows whether a login is due.
- `dsh-client-connection` Config gains `accessToken` (empty string fails the load loud) and `sessionTtlMs`; the web startup provider parses `--access-token`; the connection row of `cordis.patch.yml` reads it from `webStartup`.

Client side: the transport now distinguishes an HTTP 401 (`TransportHttpError` from `dsh-host-apiproxy/client`) from other faults, and the `ConnectionController` parks the loop in a new `auth-required` state on a 401 instead of retrying forever, resuming through `retry()` after a login. The `ctx.connection` handle gains an `auth` face (`status`/`login`/`logout`), a `state` observable, and `retry()`. The new `dsh-client-ui-auth` plugin registers one `shell.overlay` entry: a full-screen login card shown exactly while the surface is gated and the browser holds no session, so an ordinary ungated `dsh web` renders nothing extra. A session that lapses mid-use puts the gate back up without a reload (the connection reports `auth-required`, the gate re-checks).

## Alternatives considered

- **HTTP Basic Auth.** Rejected: browsers do not attach `Authorization` to WebSocket handshakes, so the event downlinks would never open; a cookie is the one credential that flows to both fetch and WebSocket same-origin.
- **Bearer token in `localStorage` + header.** Rejected: WebSocket cannot set headers (token would leak into query strings or subprotocols), and an HttpOnly cookie keeps the secret out of JS-readable storage.
- **Reverse-proxy auth only.** Kept as the documented companion for TLS, but it is deployment infrastructure, not a product answer; the built-in gate covers tunnel and LAN cases with no extra service.

## Consequences

- Any `/api` method and both event downlinks are covered by construction when the gate is armed — there is no per-method decision left to forget, mirroring the carrier-level trust fence.
- The gate is opt-in and off by default: existing loopback and trusted-network deployments behave exactly as before; `--access-token` flips the surface to password-gated.
- Public deployments should pair the token with TLS at a proxy; there is no in-app logout UI yet (`connection.auth.logout()` exists for callers). Recovery layers keep the operator from locking themselves out: `superPassword` (an independent login-accepted credential) and optional `recoveryQuestions` (question texts served, answers compared through in-memory hashes). Failed attempts are throttled per peer by the HTTP bridge's `x-dsh-peer` stamp — login locks after a burst, recovery sooner and longer; the thresholds are fixed security invariants. The connection plugin warns at boot when `trustedHosts` declares remote authorities without a token (OpenClaw's non-loopback-auth guardrail, as a warning; a hard requirement could follow).
- The browser-trust fence stays the reachability/CSRF boundary; the gate is the authentication boundary. `--host 0.0.0.0` remains refused at the CLI — remote serving still goes through a tunnel or proxy with `--trusted-host`.
