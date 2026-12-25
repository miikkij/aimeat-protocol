/**
 * @file test/unit/memory-write-keeps-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a write keeps of the record that was under its key (security review portion 59).
 *   A patch of a deleted record goes on from its version and keeps its history, as POST does
 *   (F-a49a7a1ec5); a write that asks the owner, over a record that was archived and then deleted, gives
 *   a record people see (C2); a new text for a knowledge entry shared with a workspace stays readable to
 *   the workspace's members (C10). Through the services on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-write-keeps-record.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { patchMemoryRecord, type MemoryPatchInput } from '../../src/services/memory-patch/patch.js';
import { addKnowledgePackageEntry } from '../../src/services/knowledge/package-entry.js';
import { authorizeRead } from '../../src/services/access-guard.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { ghii, makeRiskWorld, NODE, ORG, WS, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
const BOB = ghii('bob');
const KEY = 'context.garden';
const context = (core: string) => ({ type: 'aimeat.context/v1', name: 'Garden', core });

beforeEach(async () => { w = await makeRiskWorld({ publishGate: 'agents' }); });
afterEach(async () => { await flushContentRisk(); w.close(); });

const write = (core: string, visibility: 'private' | 'public' = 'private') => writeMemoryRecord(w.deps,
  { principal: `robot#${BOB}`, targetGaii: BOB, scopes: ['memory:read', 'memory:write', 'memory:write-as-owner'], roles: ['agent'] },
  { key: KEY, value: context(core), visibility, gatePublic: true, pipeline: 'rest.memory' });
const patch = (core: string, more: Partial<MemoryPatchInput> = {}) => {
  const auth = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] };
  return patchMemoryRecord(w.deps, {
    auth, caller: callerFromAuth(auth, NODE, w.storage), reader: readerFor(w.deps, auth), organismChecked: true,
  }, { key: KEY, patch: context(core), ownerScope: false, ...more });
};
const history = async (): Promise<Array<[number, string]>> =>
  (await w.storage.listMemoryHistory(BOB, KEY)).map((h): [number, string] => [h.version, (h.value as { core: string }).core]).sort((a, b) => a[0] - b[0]);
const now = async (): Promise<[number, string]> => {
  const r = (await w.storage.getMemory(BOB, KEY))!;
  return [r.version, (r.value as { core: string }).core];
};
const twoAndDelete = async (): Promise<void> => {
  for (const n of [1, 2]) expect(await write(`v${n}`)).toMatchObject({ ok: true, record: { version: n } });
  expect(await w.storage.deleteMemory(BOB, KEY, BOB)).toBe(true);
};

describe('a patch over a deleted record', () => {
  it('goes on from its version and keeps every value in the history', async () => {
    await twoAndDelete();
    expect(await patch('v3')).toMatchObject({ ok: true });
    expect(await now()).toEqual([3, 'v3']);
    expect(await history()).toEqual([[1, 'v1'], [2, 'v2']]);
  });

  it('that names version 0 makes a new record, with none of the old history', async () => {
    await twoAndDelete();
    expect(await patch('new', { ifVersion: 0 })).toMatchObject({ ok: true });
    expect(await now()).toEqual([1, 'new']);
    expect(await history()).toEqual([]);
  });

  it('use kept: a patch of a key that never was makes version 1, and the next one version 2', async () => {
    expect(await patch('a')).toMatchObject({ ok: true, status: 201 });
    expect(await patch('b')).toMatchObject({ ok: true, status: 200 });
    expect(await now()).toEqual([2, 'b']);
    expect(await history()).toEqual([[1, 'a']]);
  });
});

describe('a record that was archived and then deleted', () => {
  for (const [name, again] of [['a write that asks the owner', () => write('v3', 'public')], ['a patch', () => patch('v3')]] as const) {
    it(`${name} gives a record that is not archived`, async () => {
      await write('v1');
      await write('v2');
      expect(await w.storage.archiveMemoryByKey(KEY, { archivedRoot: `rec:${KEY}`, archivedBy: BOB, archivedAt: new Date().toISOString(), match: 'exact' })).toBe(1);
      expect(await w.storage.deleteMemory(BOB, KEY, BOB)).toBe(true);
      expect(await again()).toMatchObject({ ok: true });
      expect((await w.storage.getMemory(BOB, KEY))!.archived ?? false).toBe(false);
      expect((await w.storage.listMemory(BOB, { prefix: KEY })).map((r) => r.version)).toEqual([3]);
      expect(await write('v4')).toMatchObject({ ok: true, record: { version: 4 } });
    });
  }
});

describe('a new text for a knowledge entry shared with a workspace', () => {
  const ENTRY = 'packages/notes/e1';
  const contribute = (content: string) => addKnowledgePackageEntry(w.deps,
    { principal: BOB, targetGaii: BOB, scopes: [], roles: ['owner'] }, { packageId: 'notes', entryKey: 'e1', content, pipeline: 'rest.knowledge' });
  const reads = async (name: string): Promise<boolean> => {
    const r = (await w.storage.getMemory(BOB, ENTRY))!;
    return (await authorizeRead(w.storage, w.config, {
      ownerGaii: BOB, accessorGaii: ghii(name), accessorSub: name, accessorOwner: name, resourceKey: ENTRY,
      visibility: r.visibility, workspaceRef: r.workspaceRef, action: 'read', noAudit: true,
    })).allowed;
  };

  it('keeps the workspace, so its members still read the entry', async () => {
    await w.put(BOB, 'packages/notes/manifest', {
      type: 'knowledge-package', name: 'Notes', version: '1.0.0', author: 'bob', content_type: 'research', tags: [], language: 'en',
      synthesis: { level: 'original', description: 'notes' }, sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 }, entries: [],
    }, { tags: ['knowledge-package'] });
    expect(await contribute('first')).toMatchObject({ ok: true });
    expect(await reads('carol')).toBe(false);
    // The step a finished task takes for an agent with a workplace (services/agent/workplace.ts).
    const rec = (await w.storage.getMemory(BOB, ENTRY))!;
    expect(await w.storage.setMemoryIfVersion({ ...rec, visibility: 'workspace', workspaceRef: `${ORG}/${WS}`, version: rec.version + 1 }, rec.version)).toBeTruthy();
    expect(await reads('carol')).toBe(true);

    expect(await contribute('second')).toMatchObject({ ok: true });
    expect(await w.storage.getMemory(BOB, ENTRY)).toMatchObject({ value: 'second', visibility: 'workspace', workspaceRef: `${ORG}/${WS}` });
    expect(await reads('carol')).toBe(true);
  });
});
