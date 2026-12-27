/**
 * @file test/unit/content-risk-round-trip.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A program reads an item held from it, gets it without its words, changes a field and
 *   writes it back (security review portion 41). The words were lost. Such a write is refused before
 *   anything is stored: a draft, a batch of drafts, a direct publish, a memory write and a memory
 *   import. The writer's own whole new content is stored as before, and the read's `_contentRisk` never
 *   is. Through the write operations on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-round-trip.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readWorkspaceOp, workspaceCallerOf, writeWorkspaceDraftsOp } from '../../src/services/workspace/tool-ops.js';
import { publishRecordsBatchOp } from '../../src/services/workspace/operations/records-publish-op.js';
import { findWorkspaceRecord } from '../../src/services/place/find-record.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { readerForAgent } from '../../src/services/classification/reader.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { INJECTION, ORG, PHRASE, ROOT, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
const NOTE = `${ROOT}.shared.notes`;
const DOC = { title: 'Plan', markdown: INJECTION };
const agentOf = (name: string): string => `claude#${ghii(name)}`;
const SCOPES = ['memory:read', 'memory:write', 'organism:read', 'organism:write', 'publish:public'];

beforeEach(async () => {
  w = await makeRiskWorld();
  await w.workspaceRisk({ on_shared_write: 'hold' });
  await w.publish('bob', 'n1', DOC);
});
afterEach(async () => { await flushContentRisk(); w.close(); });

const caller = (name: string, roles = ['agent']) =>
  workspaceCallerOf({ principal: roles[0] === 'agent' ? agentOf(name) : ghii(name), ownerName: name, roles, scopes: SCOPES }, w.config);
/** The document as the workspace read gives it to this person's AI: the id and the mark, and the words when it is not held. */
async function readBack(name: string, id = 'n1'): Promise<{ value: Record<string, unknown> | null; risk: Record<string, unknown> | null }> {
  const r = await readWorkspaceOp(w.deps, caller(name), { organismId: ORG, ws: WS, ids: [id], reader: readerForAgent(w.deps, agentOf(name)) });
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  const item = (r.data.items as Array<Record<string, unknown>>)[0]!;
  return { value: item.value as Record<string, unknown> | null, risk: (item.content_risk ?? null) as Record<string, unknown> | null };
}
/** The shape GET /v1/organisms/:id/workspace gives: the fields beside the id and the mark on the item itself. */
const asListed = async (name: string, id = 'n1'): Promise<Record<string, unknown>> => {
  const { value, risk } = await readBack(name, id);
  return { ...(value ?? { id }), _createdAt: 'x', _version: 1, _writtenBy: ghii('bob'), ...(risk ? { _contentRisk: risk } : {}) };
};
const draft = (name: string, value: unknown, id = 'n1', roles?: string[]) =>
  writeWorkspaceDraftsOp(w.deps, caller(name, roles), { organismId: ORG, ws: WS, space: 'notes', id, value, pipeline: 'test' });
const stored = async (rest: string) => (await findWorkspaceRecord(w.storage, `${NOTE}.${rest}`))?.value as Record<string, unknown> | undefined;
const memory = (name: string, key: string, value: unknown) => writeMemoryRecord(w.deps as never,
  { principal: agentOf(name), targetGaii: ghii(name), scopes: SCOPES, roles: ['agent'] },
  { key, value, visibility: 'private', pipeline: 'test' } as never);
const HELD = { ok: false, status: 409, code: 'CONTENT_HELD' };

describe('a held document written back without its words', () => {
  it('the read gives the held shape this file writes back', async () => {
    const item = await asListed('carol');
    expect((item._contentRisk as { held?: unknown }).held).toBeTruthy();
    expect(JSON.stringify(item)).not.toContain(PHRASE);
  });

  it('is refused as a draft, with the marker and one field changed', async () => {
    const r = await draft('carol', { ...await asListed('carol'), title: 'New title' });
    expect(r).toMatchObject(HELD);
    expect(r.ok ? '' : r.message).toMatch(/nothing was written/i);
    expect(await stored('n1.draft')).toBeUndefined();
  });

  it('is refused as a draft in the emptied shape alone: the id, no field, the marker in a JSON string', async () => {
    for (const value of [{ id: 'n1' }, {}, { id: 'n1', _createdAt: 'x', _version: 3 }, JSON.stringify(await asListed('carol'))]) {
      expect(await draft('carol', value), JSON.stringify(value)).toMatchObject(HELD);
    }
    expect(await stored('n1.draft')).toBeUndefined();
  });

  it('refuses the whole batch and names the item', async () => {
    const r = await writeWorkspaceDraftsOp(w.deps, caller('carol'), { organismId: ORG, ws: WS, pipeline: 'test', items: [
      { space: 'notes', id: 'n2', value: { title: 'Own', markdown: 'Words of her own.' } },
      { space: 'notes', id: 'n1', value: { ...await asListed('carol'), title: 'New title' } },
    ] });
    expect(r).toMatchObject(HELD);
    expect(r.ok ? '' : r.message).toContain('items[1]');
    expect(await stored('n2.draft')).toBeUndefined();
  });

  it('is refused over another member\'s held draft, which keeps its words', async () => {
    await w.put(ghii('bob'), `${NOTE}.d1.draft`, DOC);
    expect(await draft('carol', { id: 'd1' }, 'd1')).toMatchObject(HELD);
    expect(await draft('carol', { ...await asListed('carol', 'd1'), title: 'x', _contentRisk: { held: { since: 'x' } } }, 'd1')).toMatchObject(HELD);
    expect(await stored('d1.draft')).toMatchObject(DOC);
  });

  it('fails alone in a direct publish, and the other record is published', async () => {
    const r = await publishRecordsBatchOp(w.deps, caller('carol'), { organismId: ORG, ws: WS, namespace: 'shared.notes', records: [
      { id: 'n1', value: { ...await asListed('carol'), title: 'New title' } },
      { id: 'n3', value: { title: 'Own', markdown: 'Words of her own.' } },
    ] });
    expect(r.ok && r.data.results).toEqual(expect.arrayContaining([
      expect.objectContaining({ instance: 'n1', ok: false, code: 'CONTENT_HELD' }), expect.objectContaining({ instance: 'n3', ok: true }),
    ]));
    expect(await stored('n1.latest')).toMatchObject(DOC);
  });

  it('is refused as a memory write under the workspace key, with the marker or as null', async () => {
    for (const value of [{ ...await asListed('carol'), title: 'New title' }, null, { id: 'n1' }]) {
      expect(await memory('carol', `${NOTE}.n1.latest`, value), JSON.stringify(value)).toMatchObject(HELD);
    }
    expect(await w.storage.getMemory(ghii('carol'), `${NOTE}.n1.latest`)).toBeFalsy();
    expect(await stored('n1.latest')).toMatchObject(DOC);
  });
});

describe('use kept', () => {
  it('the reader\'s own whole new content replaces the held document\'s draft', async () => {
    const own = { title: 'Plan', markdown: 'A new text that the agent wrote whole.' };
    expect((await draft('carol', own)).ok).toBe(true);
    expect(await stored('n1.draft')).toMatchObject(own);
  });

  it('a new item, empty or not, is written', async () => {
    expect((await draft('carol', { id: 'n9' }, 'n9')).ok).toBe(true);
    expect((await draft('carol', { title: 'T', markdown: 'text' }, 'n8')).ok).toBe(true);
  });

  it('a marked document that is not held is read, changed and written back, and the mark is not stored', async () => {
    await w.workspaceRisk({ on_shared_write: 'mark' });
    const item = await asListed('carol');
    expect(item._contentRisk).toMatchObject({ marked: true });
    expect((await draft('carol', { ...item, title: 'New title' })).ok).toBe(true);
    const now = await stored('n1.draft');
    expect(now).toMatchObject({ title: 'New title', markdown: INJECTION });
    expect(now).not.toHaveProperty('_contentRisk');
    expect((await memory('carol', `${NOTE}.n1.draft`, { ...item, title: 'Again' })).ok).toBe(true);
    expect((await w.storage.getMemory(ghii('carol'), `${NOTE}.n1.draft`))?.value).not.toHaveProperty('_contentRisk');
    const pub = await publishRecordsBatchOp(w.deps, caller('carol'), { organismId: ORG, ws: WS, namespace: 'shared.notes', records: [{ id: 'n1', value: item }] });
    expect(pub.ok && pub.data.published).toBe(1);
    expect(await stored('n1.latest')).not.toHaveProperty('_contentRisk');
  });

  it('the people it is not held from empty it: its writer\'s AI, an approver\'s AI and a member in person', async () => {
    for (const [name, roles] of [['bob', ['agent']], ['alice', ['agent']], ['carol', ['owner']]] as const) {
      expect((await draft(name, { id: 'n1' }, 'n1', [...roles])).ok, name).toBe(true);
    }
  });

  it('a value with the marker in the writer\'s own memory outside an organism is stored', async () => {
    const copy = await asListed('carol');
    expect((await memory('carol', 'notes.copy-of-a-read', copy)).ok).toBe(true);
    expect((await w.storage.getMemory(ghii('carol'), 'notes.copy-of-a-read'))?.value).toMatchObject({ id: 'n1' });
  });
});
