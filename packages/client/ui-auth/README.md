# @deepseek-ai/dsh-client-ui-auth

English | [中文](README.zh.md)

Web access-token login gate: when a deployment arms `dsh web --access-token <token>`, the browser half registers one `shell.overlay` entry that covers the whole frame with a token login form until the browser holds a valid session. The host side of the same gate lives in `@deepseek-ai/dsh-client-connection` (session cookie minting, `/api` and event-WebSocket enforcement); this package is only the browser face.

The gate renders nothing while the surface is ungated or already authenticated, so an ordinary `dsh web` is untouched. On mount it probes `/api/auth/status` and, when access is required, swaps the whole frame for a login card; submitting the token exchanges it for an HttpOnly session cookie through `/api/auth/login` and resumes the paused connection loop (`connection.retry()`). A session that lapses mid-use puts the gate back up without a reload: the connection reports `auth-required` and the gate re-checks. Wrong passwords show an inline error and never leave the form. When the deployment configured security questions, a "forgot password" link swaps the form for the recovery questions; answering every one mints the same session. All server verbs arrive through the inject face (the `ctx.connection` handle lives in `apply`), so the component holds only its own form state.

Copy is bilingual: the plugin registers zh/en dictionaries under the `auth` namespace of `dsh-client-locale`.

## Model Experience

None, as the login gate is a host transport and UI concern; it never reaches a model request — an unauthenticated browser cannot start a session, and an authenticated one behaves exactly as before.

#### KV Cache effect

No invalidation; the gate adds no model-visible input.

## Known Limitations and Deferred Work

- **No logout UI yet** — `connection.auth.logout()` and `/api/auth/logout` exist, but no in-app control exposes them; sessions end by expiry or by clearing the `dsh_session` cookie.
- **Sessions are in-process and single-secret** — a restart logs every browser out, and all browsers share one token (that is the point of a single access token; multi-user accounts are not a goal).
- **Recovery answers and passwords live in the deployment config** — `superPassword` and `recoveryQuestions` sit beside `accessToken` (root-only env file / profile patch); anyone who can read them owns the surface, which is the same trust as shell access.
