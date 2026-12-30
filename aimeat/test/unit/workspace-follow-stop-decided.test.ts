/**
 * @file test/unit/workspace-follow-stop-decided.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent stops a follow of a document that a moderator decided against. The document is
 *   gone for every reader but its owner and the operator, so the answer of the stop says of it what it
 *   says of any document the agent may not read: nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-follow-stop-decided.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 97).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';
import { followDocument, listFollows, stopFollowing } from '../../src/services/workspace-follow/follow.js';

const SQLITE_PATH = `./test/.workspace-follow-stop-${process.pid}.db`;
const NODE = 'follow-stop-decided';
const ORG = 'org-p97';
const WS = 'ws-p97';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const AGENT = `claude#alice@${NODE}`;
const LATEST = `organism.${ORG}.w.${WS}.shared.notes.guide.latest`;
const target = { organismId: ORG, ws: WS, space: 'notes', instanceId: 'guide' };

let storage: Storage;
let config: AimeatConfig;

async function put(ownerGaii: string, key: string, value: unknown): Promise<void> {
    const at = new Date().toISOString();
    await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
}

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob']) {
        await storage.createOwner({ name, publicKey: '', createdAt: now, roles: ['owner'], displayName: name } as never);
        await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
    }
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now } as never);
    await storage.createOrganism({
        id: ORG, name: 'Notes', description: '', type: 'project', interests: [], creatorGhii: 'alice', admins: [], members: ['alice', 'bob'], agentGaiis: [], boardId: 'b-p97', joinPolicy: 'approval_required',
        maxMembers: 50, visibility: 'private', moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as unknown as OrganismRecord);
    for (const [ghii, role] of [['alice', 'creator'], ['bob', 'member']]) {
        await storage.createMembership({ id: randomUUID(), organismId: ORG, ghii, role, status: 'active', joinedAt: now } as never);
    }
    await put(organismNamespace(ORG), `organism.${ORG}.w.${WS}.meta.manifest`, { name: 'Notes', objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document' }] });
    await put(BOB, LATEST, { title: 'Guide' });
}, 60_000);

afterAll(async () => {
    setWithheldState([], [], [], false);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + suffix)) rmSync(SQLITE_PATH + suffix);
});

const as = (auth: { sub: string; owner: string; roles: string[]; scopes: string[] }) => ({
    caller: callerFromAuth(auth, NODE, storage), reader: readerFor({ storage, config }, auth),
});

describe('an agent stops a follow of a document that a moderator decided against', () => {
    it('hears of it what it hears of every document it may not read: not whether there was a follow', async () => {
        const deps = { storage, config };
        const alice = as({ sub: ALICE, owner: 'alice', roles: ['owner'], scopes: [] });
        const agent = as({ sub: AGENT, owner: 'alice', roles: ['agent'], scopes: ['organism:read'] });
        expect(await followDocument(deps, alice.caller, alice.reader, target)).toMatchObject({ ok: true, data: { following: true } });
        // Before the decision the agent reads the document.
        expect(await listFollows(deps, agent.caller, agent.reader)).toMatchObject({ ok: true, data: { follows: [{ instance_id: 'guide' }] } });

        // moderation.hide_closed_content is on, and a moderator decided against bob's document.
        setWithheldState([], [{ targetType: 'memory', targetId: `${BOB}::${LATEST}` }]);
        expect(await listFollows(deps, agent.caller, agent.reader)).toEqual({ ok: true, data: { follows: [] } });
        expect(await followDocument(deps, agent.caller, agent.reader, target)).toMatchObject({ ok: false, status: 404 });

        expect(await stopFollowing(deps, agent.caller, agent.reader, target)).toEqual({ ok: true, data: { following: false } });
    });
});
