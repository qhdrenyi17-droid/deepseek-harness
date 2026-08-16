/**
 * Web access-token login gate, node half.
 *
 * Deliberately empty: the gate is a browser-surface concern. The host side of
 * the access-token gate (session cookie minting and /api enforcement) belongs
 * to `@deepseek-ai/dsh-client-connection`, which owns the /api transport.
 */

/** Host plugin body — nothing to mount on the host plane. */
export function apply(): void {}
