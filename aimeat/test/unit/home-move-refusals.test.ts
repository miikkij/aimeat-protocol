/**
 * @file test/unit/home-move-refusals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a home move refuses (federation phase 4, 4.2; services/identity/move-*.ts), on
 *   the handlers a checked message reaches: a move request from a node that is not the new home it
 *   names, or under another key, or for a person who is not of this node, writes nothing; a move
 *   notice from a node that is not the home the person left is refused and the member account stays
 *   where it is; a confirm with a wrong move key is refused and the move still waits.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-refusals.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { loadConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { createMoveKey, homeLogOf } from '../../src/services/identity-record/person-store.js';
import { PERSON_LOG_KIND, entryHash, verifyPersonLog, type PersonLog } from '../../src/services/identity-record/person-log.js';
import { confirmMoveOut, receiveMoveRequest } from '../../src/services/identity/move-home.js';
import { getMoveOut, movedAgent } from '../../src/services/identity-record/move-store.js';
import { receivePersonMoved } from '../../src/services/federation-accounts/moved-notice.js';

const SQLITE_PATH = `./test/.home-move-refusals-${process.pid}.db`;
const HOME = 'aimeat-unit-old-home';
const NEW = 'aimeat-unit-new-home';
let storage: Storage;
let newKey: { publicKey: string; privateKey: string };
const peers = new Map<string, PeerInfo>();
const config = () => ({ ...loadConfig({}).config, nodeId: HOME, baseUrl: 'https://old.test', federationTimeoutMs: 200 });

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const k = await generateKeyPair();
  await storage.setNodeKey(k.publicKey, k.privateKey);
  newKey = await generateKeyPair();
  peers.set(NEW, { nodeId: NEW, url: 'https://new.test', publicKey: newKey.publicKey, status: 'active', tier: 'member' } as PeerInfo);
  for (const name of ['alice', 'bob']) await provisionOwner(storage, config(), { via: 'provisioning', username: name, displayName: name, noWelcomeBonus: true });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

const request = (node: string, over: Record<string, unknown> = {}) => ({
  node, kind: 'move-request' as const,
  body: { request_id: 'mv-unitrequest01', ghii: `alice@${HOME}`, to: { node_id: NEW, url: 'https://new.test', key: newKey.publicKey, ghii: `fx-a@${NEW}` }, ...over },
});

describe('a home move refuses', () => {
  it('a request from a node that is not the new home it names, or under another key, or for no person of this node', async () => {
    const deps = { storage, config: config(), peers };
    const id = (await homeLogOf(storage, config(), `alice@${HOME}`)).id;
    const stranger = await receiveMoveRequest(deps, request('aimeat-unit-stranger', { person_id: id }));
    expect(stranger.ok === false && stranger.code).toBe('NOT_THE_NEW_HOME');
    const other = await generateKeyPair();
    const wrongKey = await receiveMoveRequest(deps, request(NEW, { person_id: id, to: { node_id: NEW, url: 'https://new.test', key: other.publicKey, ghii: `fx-a@${NEW}` } }));
    expect(wrongKey.ok === false && wrongKey.code).toBe('NOT_THE_NEW_HOME');
    const bobId = (await homeLogOf(storage, config(), `bob@${HOME}`)).id;
    const notHers = await receiveMoveRequest(deps, request(NEW, { person_id: bobId }));
    expect(notHers.ok === false && notHers.code).toBe('NOT_OUR_PERSON');
    expect(await getMoveOut(storage, `alice@${HOME}`)).toBeNull();
  });

  it('a confirm with a wrong move key, and the move still waits', async () => {
    const deps = { storage, config: config(), peers };
    await createMoveKey(storage, config(), `bob@${HOME}`);
    const bobId = (await homeLogOf(storage, config(), `bob@${HOME}`)).id;
    const asked = await receiveMoveRequest(deps, request(NEW, { person_id: bobId, ghii: `bob@${HOME}`, to: { node_id: NEW, url: 'https://new.test', key: newKey.publicKey, ghii: `fx-b@${NEW}` } }));
    expect(asked.ok).toBe(true);
    const none = await confirmMoveOut(deps, `bob@${HOME}`, {});
    expect(none.ok === false && none.code).toBe('MOVE_KEY_REQUIRED');
    const wrong = await confirmMoveOut(deps, `bob@${HOME}`, { move_key: (await generateKeyPair()).privateKey });
    expect(wrong.ok === false && wrong.code).toBe('WRONG_MOVE_KEY');
    expect((await getMoveOut(storage, `bob@${HOME}`))?.state).toBe('waiting');
    const read = await verifyPersonLog(await homeLogOf(storage, config(), `bob@${HOME}`));
    expect(read.ok && read.state.home.node_id).toBe(HOME);
  });

  it('after a confirmed move: every access token here ends, and a token for a moved agent is refused with its new address', async () => {
    const deps = { storage, config: config(), peers };
    const now = new Date().toISOString();
    await storage.createAgent({
      name: 'helper', owner: 'alice', gaii: `helper#alice@${HOME}`, publicKey: 'pk', trustScore: 50,
      morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now,
    } as never);
    await storage.createPat({
      id: 'pat-move-unit', tokenHash: 'pat-move-unit-hash', label: 'kept', owner: 'alice', scopes: [], grantOwner: true, grantOperator: false,
      readOwnerData: false, gaii: `alice@${HOME}`, createdAt: now, expiresAt: null, lastUsedAt: null, revoked: false,
    } as never);
    expect(await movedAgent(storage, `alice@${HOME}`, `helper#alice@${HOME}`)).toBeNull();
    expect((await storage.listPats('alice')).find(p => p.id === 'pat-move-unit')?.revoked).toBe(false);
    const id = (await homeLogOf(storage, config(), `alice@${HOME}`)).id;
    expect((await receiveMoveRequest(deps, request(NEW, { request_id: 'mv-unitrequest02', person_id: id }))).ok).toBe(true);
    const done = await confirmMoveOut(deps, `alice@${HOME}`, {});
    expect(done.ok).toBe(true);
    expect((await storage.listPats('alice', { includeRevoked: true })).find(p => p.id === 'pat-move-unit')?.revoked).toBe(true);
    expect(await movedAgent(storage, `alice@${HOME}`, `helper#alice@${HOME}`)).toBe(`helper#fx-a@${NEW}`);
    expect(await movedAgent(storage, `alice@${HOME}`, `other#alice@${HOME}`)).toBeNull();
  });

  it('a move notice from a node that is not the home the person left', async () => {
    // A log whose home is H1 and moves to H2, sent by a third node.
    const h1 = await generateKeyPair();
    const h2 = await generateKeyPair();
    const e0 = { kind: PERSON_LOG_KIND, op: 'inception', seq: 0, prev: null, at: '2026-12-14T00:00:00.000Z', home: { node_id: 'aimeat-h-one', url: 'https://h1.test', key: h1.publicKey }, ghii: 'carol@aimeat-h-one' };
    const t0 = JSON.stringify(e0);
    const { personIdOf } = await import('../../src/services/identity-record/person-log.js');
    const e1 = { kind: PERSON_LOG_KIND, op: 'move', seq: 1, prev: entryHash(t0), at: '2026-12-14T01:00:00.000Z', home: { node_id: 'aimeat-h-two', url: 'https://h2.test', key: h2.publicKey }, ghii: 'carol@aimeat-h-two' };
    const t1 = JSON.stringify(e1);
    const log: PersonLog = { id: personIdOf(t0), entries: [{ text: t0, signature: await sign(h1.privateKey, t0), signer: 'home' }, { text: t1, signature: await sign(h1.privateKey, t1), signer: 'home' }] };
    const out = await receivePersonMoved({ storage, config: { nodeId: HOME } }, { node: 'aimeat-unit-stranger', kind: 'person-moved', body: { log } });
    expect(out.ok === false && out.code).toBe('NOT_THEIR_PERSON');
  });
});
