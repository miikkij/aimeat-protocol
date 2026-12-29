/**
 * @file test/unit/home-move-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A move with the person's move key, seen from the old home (federation phase 4, 4.3;
 *   services/identity/move-key.ts, moved-notice.ts leftByKey): the new home signs nothing of the
 *   old home's, the person's key signs the move, and when the old home hears of it, its account
 *   becomes a member account of the new home, its access tokens end, a message to the old address
 *   goes on to the new one, and the moved agent gets no token here. A notice of the same log from a
 *   node that is not its new home is refused, and changes nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-key.test.ts
 * @version-history
 *   2026-12-29 — An agent on a computer the old home's operator ran gets a key nobody holds (consumer accounts phase 9).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.3).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { createMoveKey, homeLogOf, storedHomeLog } from '../../src/services/identity-record/person-store.js';
import { moveWithKey } from '../../src/services/identity/move-key.js';
import { receivePersonMoved } from '../../src/services/federation-accounts/moved-notice.js';
import { movedAddress, movedAgent } from '../../src/services/identity-record/move-store.js';

const H = 'aimeat-unit-key-old';
const N = 'aimeat-unit-key-new';
const PATH_H = `./test/.home-move-key-h-${process.pid}.db`;
const PATH_N = `./test/.home-move-key-n-${process.pid}.db`;
let sh: Storage;
let sn: Storage;
let moveKey = '';
let agentPublic = '';
const cfg = (nodeId: string) => ({ ...loadConfig({}).config, nodeId, baseUrl: `https://${nodeId}.test`, federationTimeoutMs: 200 });
// No peers answer: the new home's notice is delivered to the old home's handler by hand below.
const peersOf = () => new Map<string, PeerInfo>();

beforeAll(async () => {
  sh = await createStorage({ provider: 'sqlite', sqlitePath: PATH_H });
  sn = await createStorage({ provider: 'sqlite', sqlitePath: PATH_N });
  for (const s of [sh, sn]) { const k = await generateKeyPair(); await s.setNodeKey(k.publicKey, k.privateKey); }
  await provisionOwner(sh, cfg(H), { via: 'provisioning', username: 'alice', displayName: 'alice', noWelcomeBonus: true });
  await provisionOwner(sn, cfg(N), { via: 'provisioning', username: 'alicen', displayName: 'alicen', noWelcomeBonus: true });
  const agentKey = await generateKeyPair();
  agentPublic = agentKey.publicKey;
  const now = new Date().toISOString();
  await sh.createAgent({ name: 'helper', owner: 'alice', gaii: `helper#alice@${H}`, publicKey: agentPublic, trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
  await sh.createPat({
    id: 'pat-key-unit', tokenHash: 'pat-key-unit-hash', label: 'kept', owner: 'alice', scopes: [], grantOwner: true, grantOperator: false,
    readOwnerData: false, gaii: `alice@${H}`, createdAt: now, expiresAt: null, lastUsedAt: null, revoked: false,
  } as never);
  moveKey = (await createMoveKey(sh, cfg(H), `alice@${H}`)).privateKey;
}, 60_000);

afterAll(async () => {
  for (const s of [sh, sn]) await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const p of [PATH_H, PATH_N]) for (const x of ['', '-wal', '-shm']) if (existsSync(p + x)) { try { rmSync(p + x); } catch { /* scratch */ } }
});

describe('a move with the move key', () => {
  it('is refused with another key, and with no move key in the log', async () => {
    const log = await storedHomeLog(sh, `alice@${H}`);
    const wrong = await moveWithKey({ storage: sn, config: cfg(N), peers: peersOf() }, `alicen@${N}`, { move_key: (await generateKeyPair()).privateKey, log });
    expect(wrong.ok === false && wrong.code).toBe('WRONG_MOVE_KEY');
    await provisionOwner(sh, cfg(H), { via: 'provisioning', username: 'bob', displayName: 'bob', noWelcomeBonus: true });
    const bobLog = await homeLogOf(sh, cfg(H), `bob@${H}`);
    const noKey = await moveWithKey({ storage: sn, config: cfg(N), peers: peersOf() }, `alicen@${N}`, { move_key: moveKey, log: bobLog });
    expect(noKey.ok === false && noKey.code).toBe('NO_MOVE_KEY');
  });

  it('moves the person, and the old home follows the notice of the new home only', async () => {
    const log = await storedHomeLog(sh, `alice@${H}`);
    const moved = await moveWithKey({ storage: sn, config: cfg(N), peers: peersOf() }, `alicen@${N}`, {
      move_key: moveKey, log, agents: [
        { gaii: `helper#alice@${H}`, public_key: agentPublic, default_scopes: ['memory:read'] },
        // These two were on a computer the old home's operator ran, so their keys are not taken, whatever the file says.
        { gaii: `hosted#alice@${H}`, public_key: 'the-key-on-that-disk', on_hosted_computer: true, default_scopes: ['memory:read'] },
        { gaii: `hosted2#alice@${H}`, public_key: '', on_hosted_computer: true, default_scopes: ['memory:read'] },
        { gaii: `keyless#alice@${H}`, public_key: '', default_scopes: ['memory:read'] },
      ],
    });
    expect(moved.ok).toBe(true);
    expect((await sn.getAgent(`helper#alicen@${N}`))?.publicKey).toBe(agentPublic);
    const fresh = await Promise.all(['hosted', 'hosted2'].map(async n => (await sn.getAgent(`${n}#alicen@${N}`))?.publicKey ?? ''));
    expect([fresh.every(k => k.length > 20 && k !== 'the-key-on-that-disk'), new Set(fresh).size]).toEqual([true, 2]);
    expect(await sn.getAgent(`keyless#alicen@${N}`)).toBeNull();
    const newLog = await storedHomeLog(sn, `alicen@${N}`);

    const stranger = await receivePersonMoved({ storage: sh, config: { nodeId: H } }, { node: 'aimeat-unit-key-stranger', kind: 'person-moved', body: { log: newLog } });
    expect(stranger.ok === false && stranger.code).toBe('NOT_THEIR_PERSON');
    expect((await sh.getOwner('alice'))?.managedBy ?? null).toBeNull();

    const heard = await receivePersonMoved({ storage: sh, config: { nodeId: H } }, { node: N, kind: 'person-moved', body: { log: newLog } });
    expect(heard.ok).toBe(true);
    expect((await sh.getOwner('alice'))?.managedBy).toBe(`federation:${N}`);
    expect((await sh.listPats('alice', { includeRevoked: true })).find(p => p.id === 'pat-key-unit')?.revoked).toBe(true);
    expect(await movedAddress(sh, `alice@${H}`)).toEqual({ to: `alicen@${N}`, forward: true });
    expect(await movedAgent(sh, `alice@${H}`, `helper#alice@${H}`)).toBe(`helper#alicen@${N}`);
  });
});
