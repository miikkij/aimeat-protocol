/**
 * @file test/unit/extension-permission-view.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person reads about one extension's permission, on a real storage:
 *     - E-4: the detail reads the newest rows of the trail from the storage, not a year of them;
 *     - H-8: the list and the detail say the same of an extension whose installer's account is closed, and
 *       both show the permission that still stands (security review portions 85 and 86).
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-permission-view.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portions 85 and 86).
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, now, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { ConsentAuditEntry, ExtensionRecord } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { attachExtensionPerson } from '../../src/services/extension/internal/person-data.js';
import { PERSON_DATA_KEY } from '../../src/services/extension/person-data-declaration.js';
import {
  allowPersonAreas, deletePersonSpace, personExtensionView, personExtensionsOf, withdrawPersonPermission, type PersonExtensionDetail,
} from '../../src/services/extension/person-permission.js';

requirePostgresWhenAsked('extension-permission-view');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };

beforeAll(() => { setThisNodeId(NODE); });
afterEach(() => { setWithheldState([], []); });

const DECLARED = { space: { purpose: 'Remembers your city' }, reads: [{ kind: 'memory' as const, pattern: 'notes.**', purpose: 'Reads your notes' }] };

async function allowedCoach(s: TestStorage, p: People) {
  const ext = await s.createExtension({
    name: `${p.bob}/coach`, version: '1.0.0', description: 'A coach', author: p.bob, status: 'active', requiredApis: [], actions: [], limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 20 }, federation: { advertise: false, capabilities: [] },
    installedBy: p.bob, installedAt: now(), updatedAt: now(), config: { [PERSON_DATA_KEY]: DECLARED },
  } as unknown as ExtensionRecord);
  const deps = { storage: s, config };
  const person = { inPerson: true, ownerGhii: p.aliceGhii };
  const seen = await personExtensionView(deps, p.aliceGhii, ext.name);
  if (!seen.ok) throw new Error(seen.message);
  const out = await allowPersonAreas(deps, person, ext.name, { areas: ['space', 'memory:notes.**'], asked: seen.value.asked! });
  if (!out.ok) throw new Error(out.message);
  const consentId = (await s.listConsents(p.aliceGhii, { status: 'active' }))[0]!.id;
  const run = attachExtensionPerson({ config, storage: s, ext, actionId: 'run', purchased: false, caller: { gaii: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] } })!;
  const detail = async (): Promise<PersonExtensionDetail> => {
    const r = await personExtensionView(deps, p.aliceGhii, ext.name);
    if (!r.ok) throw new Error(r.message);
    return r.value;
  };
  const listed = async () => (await personExtensionsOf(deps, p.aliceGhii)).find(e => e.extension === ext.name)!;
  return { ext, deps, person, consentId, run, detail, listed };
}

describe.each(names)('the latest reads of one extension (%s)', (which) => {
  it('are the only rows of the trail that leave the storage, newest first, the waiting and the refused ones included', async () => {
    const s = storageOf(which); const p = await people(s);
    const { ext, consentId, run, detail } = await allowedCoach(s, p);
    const start = Date.now() - 3_600_000;
    const row = (i: number, over: Partial<ConsentAuditEntry> = {}): ConsentAuditEntry => ({
      id: randomUUID(), consentId, ownerGaii: p.aliceGhii, accessorGaii: `ext:${ext.name}:run`, memoryKey: `notes.${i}`, action: 'read',
      timestamp: new Date(start + i * 1000).toISOString(), allowed: true, ...over,
    });
    for (let i = 0; i < 600; i++) await s.addConsentAuditEntry(row(i, i === 598 ? { allowed: false } : {}));
    // Newer than every read: a row of another kind takes no place among the latest reads.
    for (let i = 0; i < 30; i++) await s.addConsentAuditEntry(row(700 + i, { action: 'grant', memoryKey: 'extension-data' }));
    const real = s.listConsentAudit.bind(s);
    const sizes: number[] = [];
    const spy = vi.spyOn(s, 'listConsentAudit').mockImplementation(async (...a) => { const rows = await real(...a); sizes.push(rows.length); return rows; });
    try {
      await run.read('notes.waiting');
      const d = await detail();
      expect(Math.max(...sizes)).toBeLessThanOrEqual(20);
      expect(d.recent_reads).toHaveLength(20);
      expect(d.recent_reads.slice(0, 3).map(r => [r.key, r.allowed])).toEqual([['notes.waiting', true], ['notes.599', true], ['notes.598', false]]);
      expect(d.reads.count, 'the count is still of all of them').toBe(600);
    } finally { spy.mockRestore(); }
    // The other readers name no limit and get every row.
    expect(await s.listConsentAudit(p.aliceGhii, { consentId })).toHaveLength(630 + (await s.listConsentAudit(p.aliceGhii, { consentId })).filter(e => e.memoryKey === 'notes.waiting').length);
  }, 60_000);
});

describe.each(names)('an extension whose installer\'s account is closed (%s)', (which) => {
  it('reads the same in the list and in the detail, with the permission that stands', async () => {
    const s = storageOf(which); const p = await people(s);
    const { listed, detail, run } = await allowedCoach(s, p);
    await run.set('city', 'Turku');
    const open = await detail();
    expect(open).toMatchObject({ installed: true, state: 'allowed' });
    setWithheldState([p.bob, `${p.bob}@${NODE}`], []);
    const one = await detail();
    const inList = await listed();
    for (const seen of [one, inList]) {
      expect(seen).toMatchObject({ installed: false, state: 'allowed', installer: p.bob, allowed_at: open.allowed_at, withdrawn_at: null });
      expect(seen.areas.map(a => [a.id, a.purpose, a.allowed])).toEqual([['space', 'Remembers your city', true], ['memory:notes.**', 'Reads your notes', true]]);
      expect(seen.spaces).toHaveLength(1);
    }
    expect(one.asked, 'nothing is asked for an extension that is not here').toBeNull();
    expect(one.description).toBeNull();
  });

  it('USE KEPT: the person withdraws the permission and deletes the space', async () => {
    const s = storageOf(which); const p = await people(s);
    const { ext, deps, person, listed, detail, run } = await allowedCoach(s, p);
    await run.set('city', 'Turku');
    setWithheldState([p.bob, `${p.bob}@${NODE}`], []);
    const part = (await detail()).spaces[0]!.part;
    expect(await withdrawPersonPermission(deps, person, ext.name)).toEqual({ ok: true, value: { extension: ext.name, withdrawn: 1 } });
    for (const seen of [await detail(), await listed()]) {
      expect(seen).toMatchObject({ state: 'none', allowed_at: null, areas: [] });
      expect(seen.withdrawn_at).not.toBeNull();
    }
    expect(await deletePersonSpace(deps, person, ext.name, part)).toMatchObject({ ok: true, value: { deleted: 1 } });
  });

  it('USE KEPT: the installer sees their own extension as it is, and a reopened account shows it again', async () => {
    const s = storageOf(which); const p = await people(s);
    const { ext, deps, listed } = await allowedCoach(s, p);
    setWithheldState([p.bob, `${p.bob}@${NODE}`], []);
    expect(await personExtensionView(deps, p.bobGhii, ext.name)).toMatchObject({ ok: true, value: { installed: true, state: 'none' } });
    setWithheldState([], []);
    expect(await listed()).toMatchObject({ installed: true, state: 'allowed' });
  });

  it('an uninstalled extension reads the same way', async () => {
    const s = storageOf(which); const p = await people(s);
    const { ext, listed, detail } = await allowedCoach(s, p);
    await s.deleteExtension(ext.name);
    for (const seen of [await detail(), await listed()]) expect(seen).toMatchObject({ installed: false, state: 'allowed', installer: p.bob });
  });
});
