/**
 * @file test/unit/cultivar-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Cultivar parts of an erased account (security review portion 71, F-4d7b20a80d):
 *   - the next holder of the released name reads none of the erased person's parts and cannot add a
 *     version to one, mark one urgent or remove one;
 *   - a part an app of another account holds is retired and bound to no account: that app's card
 *     still names it, and nobody new takes it;
 *   - a write of a part started for an account that is gone stores nothing (accountsNow);
 *   - the person's own use keeps working: they read, change and remove their own part.
 *
 *   Real SQLite store, real services. The test "through eraseOwner" holds the erasure itself, and goes
 *   green once services/owner/erasure.ts calls eraseCultivarOf in its step cultivar_parts.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/cultivar-erasure.test.ts
 * @version-history
 *   2026-12-26 — The run lease of the erased account goes too, from the bin and while a run holds it
 *     (security review U5, decision 19).
 *   2026-12-26 — Initial (security review portion 71, F-4d7b20a80d).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { getPart, offerPart, removePart, setPartStatus, takePart } from '../../src/services/cultivar/service.js';
import { eraseCultivarOf, cultivarExportOf, ERASED_OFFERER_PREFIX } from '../../src/services/cultivar/erasure.js';
import { readPart, readText, textRecordKey, cultivarOwner } from '../../src/services/cultivar/internal/store.js';
import { hashOf } from '../../src/services/cultivar/marks.js';
import { takeRunLease } from '../../src/services/cultivar/internal/run-lease.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
const deps = () => ({ storage, config });

async function account(name: string, createdAt = new Date().toISOString()): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}-${createdAt}`, roles: ['owner'], createdAt } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt } as never);
}
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);

const TEXT = 'export function secretCode() {\n  return "alice private part";\n}';
const card = (name: string, reach: 'own' | 'node' = 'own') => ({
  name, job: 'Reads a thing.', use: 'general' as const, use_when: 'When a thing is read.', not_when: 'Never for other things.',
  entry_points: ['secretCode()'], origin: { app: undefined as never, note: 'cut from an app of alice' }, reach,
});
async function offer(name: string, reach: 'own' | 'node' = 'own'): Promise<void> {
  const c = card(name, reach);
  delete (c.origin as { app?: string }).app;
  const out = await offerPart(deps(), person('alice'), { part: c, text: TEXT, promises: { script: 'promise(1, "x", () => true);' }, run: false });
  expect(out).toMatchObject({ ok: true, status: 201 });
}
async function heldBy(app: string, part: string): Promise<void> {
  await storage.replaceDependencyEdges('app', app, [{
    fromKind: 'app', fromRef: app, fromVersion: '1', toKind: 'part', toName: part, toVersion: hashOf(TEXT), via: 'copy', updatedAt: new Date().toISOString(),
  } as never]);
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  await account('alice', '2026-12-01T00:00:00.000Z');
  await account('bob', '2026-12-01T00:00:00.000Z');
});
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

/** What the next holder of the name sees and may do. */
async function nextHolderReach(name: string): Promise<{ read: unknown; offer: unknown; status: unknown; remove: unknown }> {
  const nextAlice = person('alice');
  return {
    read: await getPart(deps(), nextAlice, name),
    offer: await offerPart(deps(), nextAlice, { part: { name }, text: 'export const planted = 1;', run: false }),
    status: await setPartStatus(deps(), nextAlice, name, { urgent: { version: 1, why: 'take it now' } }),
    remove: await removePart(deps(), nextAlice, name),
  };
}

describe('the Cultivar parts of an erased account', () => {
  it('through eraseOwner: the next holder of the name reads and changes none of them', async () => {
    await offer('alice-secret');
    await eraseOwner(storage, NODE, 'alice', config);
    await account('alice');
    const r = await nextHolderReach('alice-secret');
    expect(r.read).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(r.offer).toMatchObject({ ok: false });
    expect(await readText(deps(), 'alice-secret', hashOf('export const planted = 1;'))).toBeNull();
  });

  it('eraseCultivarOf removes a part no other app holds: card, texts and promises, not into the bin', async () => {
    await offer('alice-secret');
    expect(await eraseCultivarOf(storage, NODE, ALICE)).toBe('cultivar_parts:1');
    expect(await readPart(deps(), 'alice-secret')).toBeNull();
    expect(await storage.getMemory(cultivarOwner(config), textRecordKey('alice-secret', hashOf(TEXT)))).toBeNull();
    expect((await storage.listMemory(cultivarOwner(config), { prefix: 'cultivar.' })).length).toBe(0);
    // Nothing is left in the bin either: no restore brings it back.
    expect(await storage.restoreMemory(cultivarOwner(config), 'cultivar.part.alice-secret')).toBe(false);
    expect(await getPart(deps(), person('alice'), 'alice-secret')).toMatchObject({ ok: false, status: 404 });
  });

  it('a part held by another account\'s app is retired and bound to no account; that app still reads its card', async () => {
    await offer('shared-part', 'node');
    // The operator offered it to the node earlier; stored so here, as setPartStatus by the operator does.
    const part = (await readPart(deps(), 'shared-part'))!;
    await storage.setMemory({ ...(await storage.getMemory(cultivarOwner(config), 'cultivar.part.shared-part'))!, value: JSON.stringify({ ...part, status: 'offered', origin: { app: 'alice/source.html', note: 'n' } }) });
    await heldBy('bob/reader.html', 'shared-part');
    await heldBy('alice/own.html', 'shared-part');
    expect(await eraseCultivarOf(storage, NODE, ALICE)).toBe('cultivar_parts:0,retired:1');
    const after = (await readPart(deps(), 'shared-part'))!;
    expect(after.status).toBe('retired');
    expect(after.offered_by_owner.startsWith(ERASED_OFFERER_PREFIX)).toBe(true);
    expect(after.offered_by).toBe(after.offered_by_owner);
    expect(after.origin).toEqual({ note: 'n' });
    // Bob's app keeps the text it runs and reads the card of the part it holds.
    expect(await readText(deps(), 'shared-part', hashOf(TEXT))).toContain('alice private part');
    expect(await getPart(deps(), person('bob'), 'shared-part')).toMatchObject({ ok: true });
    expect(await takePart(deps(), person('bob'), 'shared-part', {})).toMatchObject({ ok: false, status: 409, code: 'NOT_OFFERED' });
    // The next alice is not its account.
    await eraseOwner(storage, NODE, 'alice', config);
    await account('alice');
    const r = await nextHolderReach('shared-part');
    expect(r.offer).toMatchObject({ ok: false, status: 409, code: 'NAME_TAKEN' });
    expect(r.status).toMatchObject({ ok: false, status: 403, code: 'NOT_ALLOWED' });
    expect(r.remove).toMatchObject({ ok: false, status: 403, code: 'NOT_ALLOWED' });
    expect((await readPart(deps(), 'shared-part'))!.versions).toHaveLength(1);
  });

  // Security review U5, decision 19: the run lease names the account, and a released one lies in the bin.
  it('eraseCultivarOf removes the account\'s run lease from the bin, and one a run still holds', async () => {
    const owner = cultivarOwner(config);
    const ended = await takeRunLease(deps(), 'alice');
    await ended!.release();
    expect((await storage.listBinnedMemory(owner, { limit: 10, prefix: 'cultivar.running.' })).map((r) => r.key)).toEqual(['cultivar.running.alice']);
    expect(await eraseCultivarOf(storage, NODE, ALICE)).toBe('cultivar_parts:0,leases:1');
    expect(await storage.listBinnedMemory(owner, { limit: 10, prefix: 'cultivar.' })).toEqual([]);
    expect(await storage.restoreMemory(owner, 'cultivar.running.alice')).toBe(false);
    // A run that still holds its lease when the account is erased leaves nothing when it ends.
    const held = await takeRunLease(deps(), 'alice');
    expect(await eraseCultivarOf(storage, NODE, ALICE)).toBe('cultivar_parts:0,leases:1');
    await held!.release();
    expect(await storage.listBinnedMemory(owner, { limit: 10, prefix: 'cultivar.' })).toEqual([]);
    expect(await storage.getMemory(owner, 'cultivar.running.alice')).toBeNull();
  });

  it('use kept: another account\'s run lease stays, and the next holder\'s live lease after the line stays', async () => {
    const owner = cultivarOwner(config);
    const bobs = await takeRunLease(deps(), 'bob');
    expect(await eraseCultivarOf(storage, NODE, ALICE)).toBeNull();
    expect(await storage.getMemory(owner, 'cultivar.running.bob')).not.toBeNull();
    await bobs!.release();
    const next = await takeRunLease(deps(), 'alice');
    expect(await eraseCultivarOf(storage, NODE, ALICE, { madeUpTo: '2026-01-01T00:00:00.000Z' })).toBeNull();
    expect(await storage.getMemory(owner, 'cultivar.running.alice')).not.toBeNull();
    await next!.release();
  });

  it('a part the next holder made after the line is theirs', async () => {
    await offer('later-part');
    expect(await eraseCultivarOf(storage, NODE, ALICE, { madeUpTo: '2026-01-01T00:00:00.000Z' })).toBeNull();
    expect(await readPart(deps(), 'later-part')).not.toBeNull();
  });

  it('a write of a part for an account erased after the caller was read stores nothing', async () => {
    const before = person('alice');
    await eraseOwner(storage, NODE, 'alice', config);
    const c = card('ghost-part');
    delete (c.origin as { app?: string }).app;
    await expect(offerPart(deps(), before, { part: c, text: TEXT, run: false })).rejects.toMatchObject({ code: 'ACCOUNT_GONE', status: 410 });
    expect(await readPart(deps(), 'ghost-part')).toBeNull();
  });

  it('the export carries the person\'s parts whole', async () => {
    await offer('alice-secret');
    const parts = await cultivarExportOf(storage, ALICE);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ name: 'alice-secret', promises: { script: 'promise(1, "x", () => true);', fixtures: {} } });
    expect((parts[0]!.versions as Array<{ text: string }>)[0]!.text).toContain('alice private part');
    expect(await cultivarExportOf(storage, `bob@${NODE}`)).toEqual([]);
  });

  it('use kept: the person reads, changes, marks and removes their own part', async () => {
    await offer('alice-own');
    expect(await getPart(deps(), person('alice'), 'alice-own')).toMatchObject({ ok: true });
    expect(await offerPart(deps(), person('alice'), { part: { name: 'alice-own' }, text: 'export const v2 = 2;', run: false })).toMatchObject({ ok: true, status: 200 });
    expect(await setPartStatus(deps(), person('alice'), 'alice-own', { urgent: { version: 2, why: 'fix' } })).toMatchObject({ ok: true });
    expect((await readPart(deps(), 'alice-own'))!.versions.map((v) => v.urgent ?? null)).toEqual([null, 'fix']);
    expect(await removePart(deps(), person('alice'), 'alice-own')).toMatchObject({ ok: true, data: { removed: true, versions: 2 } });
    expect(await readPart(deps(), 'alice-own')).toBeNull();
  });
});
