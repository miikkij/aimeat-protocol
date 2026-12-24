/**
 * @file connect-auth-events.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat connect --events json` (src/cli/connect/auth-events.ts): a program that starts
 *   the sign-in learns the approval address and every way it can end from its own lines, never from
 *   the sentences written for a person. AIMEAT Desktop's Connect button reads them, so a result
 *   without a line would leave that button waiting. A loopback stub stands in for the node.
 * @structure approved · already connected · denied · expired · refused request · no flag · wrong format
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-auth-events.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 *   v1.1.0 — 2026-12-24 — A failed poll prints the command's own text and nothing of the token endpoint's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOKEN = 'secret-token-value';
const KEY = 'secret-key-value';
const approved = { access_token: TOKEN, gaii: 'claude-desktop#alice@node-A', name: 'claude-desktop', privateKey: KEY };

let home = '';
let server: Server;
let url = '';
/** What the stub answers to the device request and to the poll. */
let request: { status: number; body: unknown };
let poll: { status: number; body: unknown };

beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'aimeat-events-'));
    process.env.AIMEAT_HOME = home;
    request = { status: 200, body: { ok: true, data: { device_code: 'dc', user_code: 'UC-1', verification_uri: 'http://localhost:1/v1/agents/verify', interval: 0 } } };
    poll = { status: 200, body: approved };
    server = createServer((req, res) => {
        const path = (req.url ?? '').split('?')[0];
        const answer = path === '/v1/agents/device-authorize' ? request
            : path === '/v1/agents/device-token' ? poll
                : path.endsWith('/inbox') ? { status: 200, body: { ok: true, data: {} } }
                    : { status: 404, body: { ok: false, error: { code: 'NOT_FOUND', message: 'no' } } };
        req.resume();
        req.on('end', () => { res.writeHead(answer.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(answer.body)); });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
    delete process.env.AIMEAT_HOME;
    await new Promise<void>(r => server.close(() => r()));
    rmSync(home, { recursive: true, force: true });
});

/** Runs the sign-in and answers with the event lines, and with everything that was printed. */
async function connect(events?: string): Promise<{ events: Array<Record<string, unknown>>; printed: string; exit: number | null }> {
    vi.resetModules();
    const { runAuth } = await import('../../src/cli/connect/auth.js');
    const out: string[] = [];
    let exit: number | null = null;
    const log = (...a: unknown[]) => { out.push(a.map(String).join(' ')); };
    const spies = [
        vi.spyOn(console, 'log').mockImplementation(log),
        vi.spyOn(console, 'warn').mockImplementation(log),
        vi.spyOn(console, 'error').mockImplementation(log),
        vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { out.push(String(chunk)); return true; }) as never),
        vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { exit = code ?? 0; throw new Error('exit'); }) as never),
    ];
    try {
        await runAuth({ url, owner: 'alice', agent: 'claude-desktop', events }).catch((e: Error) => { if (e.message !== 'exit') throw e; });
    } finally {
        for (const s of spies) s.mockRestore();
    }
    const printed = out.join('\n');
    const lines = printed.split('\n').filter(l => l.startsWith('AIMEAT-EVENT ')).map(l => JSON.parse(l.slice('AIMEAT-EVENT '.length)));
    return { events: lines, printed, exit };
}

describe('aimeat connect --events json', () => {
    it('names the approval page, then the account, and prints no token or key', async () => {
        const run = await connect('json');
        expect(run.events).toEqual([
            { event: 'authorize', url: 'http://localhost:1/v1/agents/verify?code=UC-1', user_code: 'UC-1' },
            { event: 'connected', owner: 'alice', agent: 'claude-desktop' },
        ]);
        expect(run.printed).not.toContain(TOKEN);
        expect(run.printed).not.toContain(KEY);
        expect(run.exit).toBeNull();
    });

    it('a connection that is still valid ends at once, with no page to open', async () => {
        await connect('json');
        const again = await connect('json');
        expect(again.events).toEqual([{ event: 'connected', owner: 'alice', agent: 'claude-desktop' }]);
    });

    it('the owner\'s no is DENIED', async () => {
        poll = { status: 400, body: { error: 'access_denied' } };
        const run = await connect('json');
        expect(run.events.at(-1)).toMatchObject({ event: 'failed', code: 'DENIED' });
        expect(run.exit).toBe(1);
    });

    it('a request that ran out is TIMEOUT', async () => {
        poll = { status: 400, body: { error: 'expired_token', error_description: 'This authorization request has expired.' } };
        expect((await connect('json')).events.at(-1)).toMatchObject({ event: 'failed', code: 'TIMEOUT' });
    });

    // The token endpoint is the one that answers with credentials, so no text of its answer is printed.
    it.each([
        ['expired_token', 'TIMEOUT', 'has expired, or its credentials were already collected'],
        ['invalid_grant', 'FAILED', 'does not know this authorization request'],
        ['server_error', 'FAILED', 'unrecognized response'],
    ])('a poll that ends in %s says so in the command\'s own words', async (error, code, words) => {
        poll = { status: 400, body: { error, error_description: `text of the server ${TOKEN}` } };
        const run = await connect('json');
        expect(run.events.at(-1)).toMatchObject({ event: 'failed', code, message: expect.stringContaining(words) });
        expect(run.printed).not.toContain('text of the server');
        expect(run.printed).not.toContain(TOKEN);
        expect(run.exit).toBe(1);
    });

    it('a request the node refused is FAILED with the node\'s own words', async () => {
        request = { status: 404, body: { ok: false, error: { code: 'OWNER_NOT_FOUND', message: 'No such account' } } };
        expect((await connect('json')).events).toEqual([{ event: 'failed', code: 'FAILED', message: 'No such account' }]);
    });

    it('without the flag nothing changes: no event line is printed', async () => {
        const run = await connect();
        expect(run.events).toEqual([]);
        expect(run.printed).toContain('Open http://localhost:1/v1/agents/verify?code=UC-1 to approve.');
    });

    it('a format that does not exist is refused', async () => {
        const run = await connect('xml');
        expect(run.exit).toBe(1);
        expect(run.printed).toContain('Invalid --events: xml');
    });
});
