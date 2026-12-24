/**
 * @file test/helpers/confirm-own-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Loaded with `--import` in front of every E2E suite (run-e2e-lane.ts). A person who
 *   deletes their own account confirms it with their password (services/owner/erasure-confirmation.ts).
 *   About a hundred suites erase the accounts they made as their last step; this does for them what the
 *   person does on the page: when the node asks for the password, it is typed and the request is sent
 *   once more.
 *
 *   WHAT IT DOES NOT HIDE. The first request goes out as the suite wrote it, and only the node's own
 *   answer 403 CONFIRMATION_REQUIRED with `confirm_with: password` brings the second one, with the
 *   password this suite itself gave for that name and the node accepted. A node that erased without
 *   asking, a wrong password, a two-step code, a sign-in that is too old and every other refusal reach
 *   the suite unchanged. The suite of the confirmation itself (e2e-account-delete.ts) calls
 *   leaveErasureToTheSuite() first.
 * @structure the passwords this process sent, by account name · globalThis.fetch · leaveErasureToTheSuite
 * @usage node --import tsx --import ./test/helpers/confirm-own-erasure.ts test/e2e-x.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
const passwords = new Map<string, string>();
let on = true;

/** The suite sends every confirmation itself from here on. */
export function leaveErasureToTheSuite(): void { on = false; }

const bodyOf = (init: RequestInit | undefined): Record<string, unknown> | null => {
    if (typeof init?.body !== 'string' || !init.body.startsWith('{')) return null;
    try { return JSON.parse(init.body) as Record<string, unknown>; } catch { return null; /* not JSON: nothing to read from it */ }
};

const send = globalThis.fetch;
globalThis.fetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    if (!on || (typeof input !== 'string' && !(input instanceof URL))) return send(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = bodyOf(init);
    const res = await send(input, init);
    // Only a password the node took counts: a suite also sends wrong ones on purpose.
    if (method === 'POST' && res.ok && typeof body?.password === 'string') {
        for (const name of [body.username, body.name, body.owner]) {
            if (typeof name === 'string') passwords.set(name.split('@')[0].toLowerCase(), body.password);
        }
    }
    if (method !== 'DELETE' || res.status !== 403) return res;
    const name = /^\/v1\/owners\/([^/]+)$/.exec(new URL(String(input)).pathname)?.[1];
    const password = name ? passwords.get(decodeURIComponent(name).toLowerCase()) : undefined;
    if (!password) return res;
    const answer = await res.clone().json().catch(() => null) as { error?: { code?: string; details?: { confirm_with?: string } } } | null;
    if (answer?.error?.code !== 'CONFIRMATION_REQUIRED' || answer.error.details?.confirm_with !== 'password') return res;
    const headers = new Headers(init?.headers);
    headers.set('Content-Type', 'application/json');
    return send(input, { ...init, headers, body: JSON.stringify({ ...(body ?? {}), password }) });
};
