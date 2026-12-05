/**
 * @file scripts/sandbox-demos/client.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What every sandbox demo shares: the context a demo is handed, the result it returns,
 *   and one HTTP client over the node's REST API with an owner's bearer token.
 *
 *   A demo reads nothing from disk and keeps no state file. It is handed the node's address and the
 *   owners' tokens (by `pnpm sandbox --demo`, or by test/e2e-sandbox-demos.ts), and it finds what an
 *   earlier run made by reading the node, so a second run adds nothing.
 * @structure DemoOwner · DemoContext · DemoLink · DemoResult · SandboxDemo · Answer · demoClient · waitFor
 * @usage
 *   const api = demoClient(ctx.baseUrl);
 *   const list = await api.must(owner, 'GET', '/v1/organisms?member=alice');   // data, or a throw
 *   const r = await api.call(owner, 'POST', '/v1/agents', { name: 'bot' });     // { status, data, error }
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial, with `pnpm sandbox --demo`.
 */

/** An owner on the node: the bare account name and a session token. */
export interface DemoOwner { name: string; token: string }

/** What a demo is handed. `owners[0]` is the node's operator; the demos need three owners. */
export interface DemoContext {
    baseUrl: string;
    owners: DemoOwner[];
    /** One line of progress, in plain words. */
    log: (line: string) => void;
}

/** An address to open, and the account to sign in with there. */
export interface DemoLink { what: string; url: string; signIn: string }

/** What a demo made: the ids a reader or a test needs, and the addresses to open. */
export interface DemoResult {
    ids: Record<string, string>;
    open: DemoLink[];
}

/** One demo, as the registry lists it. */
export interface SandboxDemo {
    name: string;
    /** One sentence: what the demo puts on the node. */
    summary: string;
    run: (ctx: DemoContext) => Promise<DemoResult>;
}

/** A node answer, unwrapped from its envelope. */
export interface Answer<T = unknown> {
    status: number;
    data: T;
    error: { code?: string; message?: string } | undefined;
}

/** The REST client a demo uses: `call` returns the answer, `must` returns its data or throws. */
export function demoClient(baseUrl: string) {
    async function call<T = unknown>(who: DemoOwner, method: string, path: string, body?: unknown): Promise<Answer<T>> {
        for (let attempt = 0; ; attempt++) {
            const res = await fetch(`${baseUrl}${path}`, {
                method,
                headers: { Authorization: `Bearer ${who.token}`, 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            // A limiter is not what a demo is about: wait and ask again, a few times.
            if (res.status === 429 && attempt < 5) { await sleep(1500); continue; }
            const text = await res.text();
            let json: { data?: T; error?: { code?: string; message?: string } } = {};
            if (text) {
                try { json = JSON.parse(text); } catch { json = { error: { message: text.slice(0, 300) } }; }
            }
            return { status: res.status, data: json.data as T, error: json.error };
        }
    }
    async function must<T = unknown>(who: DemoOwner, method: string, path: string, body?: unknown): Promise<T> {
        const r = await call<T>(who, method, path, body);
        if (r.status >= 400) throw new Error(`${who.name} ${method} ${path} -> ${r.status} ${JSON.stringify(r.error ?? r.data).slice(0, 700)}`);
        return r.data;
    }
    /** A SCIM request with a connection's own bearer, scim+json both ways. */
    async function scim<T = unknown>(conn: string, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
        const res = await fetch(`${baseUrl}/v1/scim/v2/${encodeURIComponent(conn)}${path}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/scim+json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
    }
    return { call, must, scim };
}

export const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** Read until `ok` holds, every 250 ms, for at most `ms`; the error names what never happened. */
export async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 60_000, show: (v: T) => string = v => JSON.stringify(v).slice(0, 600)): Promise<T> {
    const until = Date.now() + ms;
    for (;;) {
        const v = await read();
        if (ok(v)) return v;
        if (Date.now() > until) throw new Error(`${what} did not happen within ${ms / 1000} s: ${show(v)}`);
        await sleep(250);
    }
}
