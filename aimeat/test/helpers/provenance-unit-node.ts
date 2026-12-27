/**
 * @file test/helpers/provenance-unit-node.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node small enough for a unit test of who may state how content was made: a real SQLite
 *   store, the real routers on a local port with the real token check, and the accounts, agents and app
 *   grants a test names. Every request goes through requestIdMiddleware, so the app grant of a request is
 *   known to the services as it is on a running node.
 * @structure ProvenanceUnitNode · provenanceUnitNode(routers, over?)
 * @usage
 *   const node = await provenanceUnitNode((config, storage) => [memoryRouter(config, storage)]);
 *   const app = await node.app('alice', 'notes.html', ['memory:write']);
 *   const r = await node.call('/v1/memory', { method: 'POST', token: app, body: { key, value } });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38).
 */
import express, { type Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AiProvenanceRecordRow, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { getNodeCryptoKeys, initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';
import { initSessionAuth, optionalAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { mintProvenance, type MintProvenanceInput } from '../../src/services/ai-provenance/provenance.js';

export const NODE_ID = 'aimeat-provenance-unit';
export const ghiiOf = (owner: string): string => `${owner}@${NODE_ID}`;
export const gaiiOf = (name: string, owner: string): string => `${name}#${ghiiOf(owner)}`;

/** The answer of a route, read field by field in a test. */
export interface Answer { status: number; body: any }

export interface ProvenanceUnitNode {
    storage: Storage;
    config: AimeatConfig;
    /** An account, and the token of its person. */
    owner(name: string): Promise<string>;
    /** An agent of the account with exactly these permissions, and its token. */
    agent(name: string, owner: string, scopes: string[]): Promise<string>;
    /** A live app grant of the account with exactly these permissions, and its token. */
    app(owner: string, file: string, scopes: string[]): Promise<string>;
    call(path: string, opts?: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> }): Promise<Answer>;
    /** Raw bytes to a presigned address, with no token, as a client's upload sends them. */
    put(path: string, bytes: Buffer, mimeType: string): Promise<Answer>;
    /** A stored record; a node record of a watched AI call of `owner` unless `over` says otherwise. */
    record(owner: string, over?: Partial<MintProvenanceInput>): Promise<AiProvenanceRecordRow>;
    /** The record the memory key carries now, or null. */
    recordOnKey(principal: string, key: string): Promise<AiProvenanceRecordRow | null>;
    close(): Promise<void>;
}

async function answerOf(res: Response): Promise<Answer> {
    const text = await res.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body };
}

export async function provenanceUnitNode(
    routers: (config: AimeatConfig, storage: Storage) => Router[], over: Partial<AimeatConfig> = {},
): Promise<ProvenanceUnitNode> {
    setThisNodeId(null);
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', aiProvenance: true, ...over } as AimeatConfig;
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    const crypto = getNodeCryptoKeys();
    initUploadTokenKeys(crypto.privateKey, crypto.publicKey);
    initSessionAuth(storage, config);
    initRevocationStorage(storage, NODE_ID);
    await initStats();

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use(requestIdMiddleware());
    app.use(optionalAuth({}));
    for (const r of routers(config, storage)) app.use(r);
    const server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const now = () => new Date().toISOString();
    let n = 0;
    const session = async (gaii: string, owner: string): Promise<string> => {
        const sessionId = `sess-${++n}`;
        await storage.createSession({ sessionId, gaii, owner, issuedAt: now(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
        return sessionId;
    };

    return {
        storage, config,
        async owner(name) {
            await storage.createOwner({ name, displayName: name, publicKey: keys.publicKey, roles: ['owner'], createdAt: now() } as never);
            await storage.createGHII({ username: name, nodeId: NODE_ID, ghii: ghiiOf(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt: now(), updatedAt: now(), totpEnabled: false } as never);
            return issueJWT({ sub: name, owner: name, node: NODE_ID, roles: ['owner'] }, 3600, await session(name, name));
        },
        async agent(name, owner, scopes) {
            const gaii = gaiiOf(name, owner);
            await storage.createAgent({
                name, owner, gaii, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [],
                defaultScopes: scopes, createdAt: now(), lastSeen: now(),
            } as never);
            return issueJWT({ sub: gaii, owner, node: NODE_ID, roles: ['agent'], scopes }, 3600, await session(gaii, owner));
        },
        async app(owner, file, scopes) {
            const grantId = `grant-${++n}`;
            await storage.createAppGrant({
                grantId, app: `${owner}/${file}`, appName: file, appOrigin: 'https://app.node.test', owner, gaii: ghiiOf(owner),
                scopes, refreshTokenHash: null, createdAt: new Date(Date.now() + 1000).toISOString(), lastUsedAt: null, revoked: false,
            } as never);
            return issueJWT({ sub: ghiiOf(owner), owner, node: NODE_ID, roles: ['app'], scopes, app_grant: grantId, app: `${owner}/${file}` } as never, 3600);
        },
        async call(path, opts = {}) {
            return answerOf(await fetch(`${base}${path}`, {
                method: opts.method ?? 'GET',
                headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...opts.headers },
                ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
            }));
        },
        async put(path, bytes, mimeType) {
            return answerOf(await fetch(`${base}${path}`, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: new Uint8Array(bytes) }));
        },
        record: (owner, overIn = {}) => mintProvenance(storage, {
            stampedBy: 'node', ownerGhii: ghiiOf(owner), principal: ghiiOf(owner), level: 'ai-generated', humanInvolvement: 'none',
            method: 'fully-generated', content: 'What the model answered.', nodeId: NODE_ID, ...overIn,
        }),
        async recordOnKey(principal, key) {
            const id = (await storage.getMemory(principal, key))?.aiProvenanceId;
            return id ? await storage.getAiProvenance(id) ?? null : null;
        },
        async close() {
            server.closeAllConnections();
            await new Promise(r => server.close(() => r(null)));
            setThisNodeId(null);
        },
    };
}
