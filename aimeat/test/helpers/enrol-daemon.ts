/**
 * @file test/helpers/enrol-daemon.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A connector as a socket, for suites whose key-and-card agents the node enrols over a
 *   tunnel: it presents its install id and run modes, and answers the node's enrolment offer (create,
 *   move, migrate) with a card per agent signed by a key it makes, as the connector does
 *   (cli/connect/enrolment.ts). It keeps the key each agent holds after its latest enrolment, mints a
 *   token from a key at POST /v1/agents/v2/token, and gives an agent an MCP OAuth credential the way
 *   an AI connects (the owner's consent, then the code exchange with PKCE).
 * @structure TestKey · makeKey · signWith · mintWith · tokenOf · openDaemon · keysByAgent · until ·
 *   mcpOauthCredential · mcpCall · refreshMcp · startWebhook
 * @usage
 *   const daemon = await openDaemon(BASE, seat.token, { owner, nodeId, installId: 'x', installName: 'X', runModes: 'spawn' });
 *   const token = tokenOf(await mintWith(BASE, nodeId, gaii, keysByAgent.get(name)!));
 * @version-history
 *   2026-12-29 — A daemon says which agents it was offered (`offered`) and whether the node ended its socket or
 *     its token (`cutOff`), for e2e-connector-remove.
 *   2026-12-16 — Initial, for e2e-agent-holder-change and e2e-agent-key-change (security review
 *     portion 18).
 */
import { WebSocket } from 'ws';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { CompactSign, importJWK, exportJWK, generateKeyPair, calculateJwkThumbprint } from 'jose';
import { mcpPkce, authorizeParams, tokenParams } from './mcp-oauth-pkce.js';

const ENROL_CAPABILITY = 'aimeat.agents.enrol';
const KEY_GRANT = 'urn:aimeat:params:oauth:grant-type:agent-key';

/** An Ed25519 key as JWK halves: `privateKey` is `d`, `publicKey` is `x`, both base64url. */
export interface TestKey { privateKey: string; publicKey: string; kid: string }

async function post(base: string, path: string, body: unknown, token?: string): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: any;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}

export async function makeKey(): Promise<TestKey> {
    const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const priv = await exportJWK(pair.privateKey);
    const pub = await exportJWK(pair.publicKey);
    const kid = await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: pub.x! }, 'sha256');
    return { privateKey: priv.d!, publicKey: pub.x!, kid };
}

/** A key the node handed out as base64 halves (the device flow, a rekey), as a TestKey. */
export async function keyFromBase64(privateKey: string, publicKey: string): Promise<TestKey> {
    const x = Buffer.from(publicKey, 'base64').toString('base64url');
    const d = Buffer.from(privateKey, 'base64').toString('base64url');
    return { privateKey: d, publicKey: x, kid: await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x }, 'sha256') };
}

export async function signWith(payload: unknown, key: TestKey): Promise<string> {
    const jwk = await importJWK({ kty: 'OKP', crv: 'Ed25519', d: key.privateKey, x: key.publicKey }, 'EdDSA');
    return new CompactSign(new TextEncoder().encode(JSON.stringify(payload))).setProtectedHeader({ alg: 'EdDSA', kid: key.kid }).sign(jwk);
}

/** A fresh key assertion for `gaii`, signed by `key`. */
export async function assertionFor(nodeId: string, gaii: string, key: TestKey): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return signWith({ sub: gaii, aud: nodeId, iat: now, exp: now + 60, jti: randomUUID() }, key);
}

/** POST /v1/agents/v2/token with an assertion signed by `key`, and `extra` fields (assertion_pq). */
export async function mintWith(base: string, nodeId: string, gaii: string, key: TestKey, extra: Record<string, unknown> = {}) {
    return post(base, '/v1/agents/v2/token', { grant_type: KEY_GRANT, assertion: await assertionFor(nodeId, gaii, key), ...extra });
}
export const tokenOf = (r: { body: any }): string | undefined => r.body?.access_token ?? r.body?.data?.access_token;

/** The card a connector signs for one offered agent, with `key`. */
export function cardFor(offered: any, owner: string, nodeId: string, key: TestKey): Record<string, unknown> {
    return {
        spec: 'aimeat.agent-card/v1', gaii: offered.gaii, name: offered.name, owner, node: nodeId,
        displayName: offered.display_name ?? offered.name, description: offered.description ?? '',
        runtime: { platform: 'e2e-daemon', version: '1.0.0' }, runMode: offered.run_mode === 'resident' ? 'resident' : 'spawn',
        skills: [], modalities: ['text'], requestedScopes: offered.scopes ?? [],
        publicKey: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey, kid: key.kid },
        jwksUri: offered.jwks_url, cardUri: offered.card_url, issuedAt: new Date().toISOString(),
    };
}

/** The key each agent holds after its latest enrolment, by agent name, as the machine that enrolled it would. */
export const keysByAgent = new Map<string, TestKey>();

/** A connector socket: `cardPatch` is merged into every card it signs next, `lastRefusal` is the node's last refusal of its cards,
 *  `lateAnswer` makes it answer the offer with an error and send its cards a second later, as a slow computer does, `offered` every agent name the node offered it, `cutOff` whether the node ended its socket or its token. */
export interface TestDaemon { close(): void; cardPatch: Record<string, unknown>; lastRefusal: any; lateAnswer: boolean; offered: string[]; cutOff: boolean }

/** Open a connector socket that answers enrolment offers; resolves at the node's welcome. */
export function openDaemon(
    base: string, token: string,
    opts: { owner: string; nodeId: string; installId: string; installName: string; runModes: string },
): Promise<TestDaemon> {
    return new Promise((resolve, reject) => {
        const daemon: TestDaemon = { close: () => undefined, cardPatch: {}, lastRefusal: null, lateAnswer: false, offered: [], cutOff: false };
        const ws = new WebSocket(base.replace(/^http/, 'ws') + '/v1/connect/tunnel', {
            headers: {
                Authorization: `Bearer ${token}`, 'X-AIMEAT-Install': opts.installId,
                'X-AIMEAT-Install-Name': encodeURIComponent(opts.installName), 'X-AIMEAT-Run-Modes': opts.runModes,
            },
        });
        const close = () => { try { ws.close(); } catch { /* already gone */ } };
        const timer = setTimeout(() => reject(new Error('tunnel did not welcome in time')), 10_000);
        const enrol = async (offer: any) => {
            const cards: string[] = [];
            const made = new Map<string, TestKey>();
            for (const offered of offer.agents) {
                daemon.offered.push(offered.name);
                const key = await makeKey();
                made.set(offered.name, key);
                cards.push(await signWith({ ...cardFor(offered, opts.owner, opts.nodeId, key), ...daemon.cardPatch }, key));
            }
            const res = await post(base, '/v1/agents/v2/enrol', { grant_id: offer.grant_id, cards }, token);
            if (res.status !== 200) { daemon.lastRefusal = res.body?.error ?? null; return { ok: false, result: res.body?.error ?? null }; }
            for (const [name, key] of made) keysByAgent.set(name, key);
            return { ok: true, result: { attached: (res.body.data.enrolled as any[]).map(e => e.name) } };
        };
        ws.on('message', (data) => {
            let frame: any;
            try { frame = JSON.parse(data.toString()); } catch { return; }
            if (frame.type === 'welcome') { clearTimeout(timer); daemon.close = close; resolve(daemon); return; }
            if (frame.type === 'auth_revoked') { daemon.cutOff = true; return; }
            if (frame.type !== 'invoke') return;
            const late = daemon.lateAnswer && frame.capability === ENROL_CAPABILITY;
            if (late) setTimeout(() => void enrol(frame.input), 1_000);
            const answer = late ? Promise.resolve({ ok: false, result: { code: 'SLOW', message: 'not ready yet' } })
                : frame.capability === ENROL_CAPABILITY ? enrol(frame.input)
                : Promise.resolve({ ok: false, result: { code: 'NO_HANDLER', message: 'nothing listening' } });
            void answer.then(r => ws.send(JSON.stringify({ type: 'invoke_result', id: frame.id, ok: r.ok, result: r.result })));
        });
        ws.on('close', () => { daemon.cutOff = true; });
        ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
}

/** Wait until `cond` holds, polling. */
export async function until(what: string, cond: () => Promise<boolean> | boolean, ms = 25_000): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await cond()) return; await new Promise(r => setTimeout(r, 200)); }
    throw new Error(`timed out waiting for ${what}`);
}

export interface McpOauthCredential { clientId: string; clientSecret: string; accessToken: string; refreshToken: string }

/** An MCP OAuth credential for the agent `gaii`: a client registers, the owner consents, the code is exchanged with PKCE. */
export async function mcpOauthCredential(base: string, ownerToken: string, gaii: string): Promise<McpOauthCredential> {
    const reg = await post(base, '/v1/mcp/register', { client_name: `holder-${randomUUID().slice(0, 8)}`, redirect_uris: [] });
    if (reg.status !== 201) throw new Error(`mcp/register ${reg.status}: ${JSON.stringify(reg.body)}`);
    const pkce = mcpPkce(base);
    const consent = await post(base, '/v1/mcp/authorize-consent', { client_id: reg.body.client_id, gaii, owner_token: ownerToken, ...authorizeParams(pkce) });
    if (consent.status !== 200 || typeof consent.body?.code !== 'string') throw new Error(`authorize-consent ${consent.status}: ${JSON.stringify(consent.body)}`);
    const tok = await post(base, '/v1/mcp/token', {
        grant_type: 'authorization_code', code: consent.body.code,
        client_id: reg.body.client_id, client_secret: reg.body.client_secret, ...tokenParams(pkce),
    });
    if (tok.status !== 200) throw new Error(`mcp/token ${tok.status}: ${JSON.stringify(tok.body)}`);
    return { clientId: reg.body.client_id, clientSecret: reg.body.client_secret, accessToken: tok.body.access_token, refreshToken: tok.body.refresh_token };
}

/** The refresh grant of an MCP OAuth credential. */
export function refreshMcp(base: string, cred: McpOauthCredential) {
    return post(base, '/v1/mcp/token', { grant_type: 'refresh_token', refresh_token: cred.refreshToken, client_id: cred.clientId, client_secret: cred.clientSecret });
}

let rpcId = 0;
/** One JSON-RPC request on /v1/mcp; the HTTP status is the answer that matters (401 is a refused bearer). */
export async function mcpCall(base: string, token: string, method: string, params: Record<string, unknown>, sessionId?: string) {
    const id = ++rpcId;
    const res = await fetch(`${base}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
            ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await res.text();
    const messages: any[] = (res.headers.get('content-type') ?? '').includes('text/event-stream')
        ? text.split('\n').filter(l => l.startsWith('data: ')).map(l => { try { return JSON.parse(l.slice(6)); } catch { return null; } }).filter(Boolean)
        : [(() => { try { return JSON.parse(text); } catch { return { _raw: text }; } })()];
    return { status: res.status, sessionId: res.headers.get('mcp-session-id') ?? sessionId, body: messages.find(m => m?.id === id) ?? messages[0] ?? {} };
}

/** initialize on /v1/mcp with `token`; answers the status and the session id. */
export function mcpInitialize(base: string, token: string, label: string) {
    return mcpCall(base, token, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: label, version: '1.0.0' } });
}

/** A delivery target on loopback that records what reaches it. */
export function startWebhook(): Promise<{ url: string; received: Array<{ body: any }>; stop: () => Promise<void> }> {
    const received: Array<{ body: any }> = [];
    return new Promise((resolve) => {
        const server: Server = createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', c => chunks.push(c as Buffer));
            req.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf-8');
                const body = (() => { try { return JSON.parse(text); } catch { return null; } })();
                received.push({ body });
                res.writeHead(204).end();
            });
        });
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            resolve({ url: `http://127.0.0.1:${port}/hook`, received, stop: () => new Promise<void>(done => server.close(() => done())) });
        });
    });
}
