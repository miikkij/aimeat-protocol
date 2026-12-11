/**
 * @file test/helpers/retry-json.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A JSON request to a node a suite started itself, retried while the node still resets
 *   connections. Moved unchanged out of test/e2e-email-delivery.ts, which may only shrink.
 * @structure retryJson(base) → json(path, opts)
 * @usage const json = retryJson(`http://127.0.0.1:${PORT}`); const r = await json('/v1/spec');
 * @version-history
 *   v1.0.0 — 2026-12-11 — Moved from test/e2e-email-delivery.ts.
 */

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** The request function for one node: the status and the body, JSON when the node answered JSON. */
export function retryJson(base: string) {
    return async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
        let res: Response | null = null;
        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                res = await fetch(`${base}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
                break;
            } catch (err) {
                // Extensions keep mounting for a few seconds after /v1/spec answers, and a connection
                // made in that window is reset. Retrying beats widening the readiness probe into
                // something that lies about what is ready.
                if (attempt === 4) throw err;
                await sleep(500);
            }
        }
        if (!res) throw new Error('unreachable');
        const ct = res.headers.get('content-type') ?? '';
        const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
        return { status: res.status, body };
    };
}
