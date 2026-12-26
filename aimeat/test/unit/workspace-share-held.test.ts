/**
 * @file test/unit/workspace-share-held.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer of a workspace share names the pages it opens that are held from AIs for their
 *   content risk marks. The share itself is stored in every case, for a person and for an agent with the
 *   permission alike, and no approval is asked. A share with no held page, a call that closes one, a
 *   page that was released and a workspace that only marks answer without the field.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-share-held.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setWorkspaceShareOp, readShareMetaOf } from '../../src/services/workspace/share.js';
import { searchOrganismContent } from '../../src/services/organism/operations/search.js';
import { readerForAgent } from '../../src/services/classification/reader.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { listRiskItemsFor, releaseHeldFor } from '../../src/services/content/internal/risk-hold.js';
import { INJECTION, ORG, ROOT, WS, ghii, makeRiskWorld } from '../helpers/content-risk-world.js';

let w: Awaited<ReturnType<typeof makeRiskWorld>>;

async function fill(behaviour: string): Promise<void> {
  await w.workspaceRisk({ on_shared_write: behaviour });
  await w.publish('bob', 'report', { title: 'Zebra budget', markdown: INJECTION });
  await w.publish('bob', 'plain', { title: 'Plain', markdown: 'The invoices went out on Monday.' });
  // A read by an AI the page is held from stores its entry, as the write path does on a node.
  const carol = `claude#${ghii('carol')}`;
  await searchOrganismContent(w.storage, w.config, (await w.storage.getOrganism(ORG))!, carol, 'zebra', undefined, { reader: readerForAgent(w.deps, carol) });
  await flushContentRisk();
}
beforeEach(async () => { w = await makeRiskWorld(); });
afterEach(async () => { await flushContentRisk(); w.close(); });

const PERSON = { sub: 'alice', owner: 'alice' };
const AGENT = { sub: `claude#${ghii('alice')}`, owner: 'alice' };
async function share(body: Record<string, unknown>, who = PERSON): Promise<Record<string, unknown>> {
  const r = await setWorkspaceShareOp(w.deps, who, { orgId: ORG, ws: WS, body });
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.data as Record<string, unknown>;
}

describe('a share that opens a held page', () => {
  for (const [name, who] of [['a person', PERSON], ['an agent with the permission', AGENT]] as const) {
    it(`is stored for ${name} and its answer names the page`, async () => {
      await fill('hold');
      const data = await share({ docs: { 'notes/report': true }, access: 'account' }, who);
      expect(data.held_items).toEqual([{ space: 'notes', id: 'report' }]);
      expect(data.held_count).toBe(1);
      expect(String(data.held_note)).toContain('The share is on');
      expect(JSON.stringify(data)).not.toContain('Zebra');
      expect(data.publish_request).toBeUndefined();
      expect((await readShareMetaOf(w.storage, w.config, ORG, WS)).docs).toEqual({ 'notes/report': true });
    });
  }
  it('names it when the whole space or the whole workspace is shared', async () => {
    await fill('hold');
    expect((await share({ spaces: { notes: true } })).held_items).toEqual([{ space: 'notes', id: 'report' }]);
    expect((await share({ spaces: { notes: false }, public: true })).held_items).toBeUndefined();
    expect((await share({ spaces: { notes: true }, docs: { 'notes/report': false } })).held_items).toBeUndefined();
  });
});

describe('which pages the answer names', () => {
  it('names a page whose ended share this call opens again with a new end date', async () => {
    await fill('hold');
    await share({ docs: { 'notes/report': true }, until: { 'notes/report': '2030-01-01T00:00:00.000Z' } });
    const meta = (await w.storage.listMemory(ghii('dave'), { prefix: `${ROOT}.meta.share` }))[0]!;
    await w.storage.setMemory({ ...meta, value: { ...(meta.value as object), until: { 'notes/report': '2020-01-01T00:00:00.000Z' } } });
    expect((await share({ until: { 'notes/report': '2031-01-01T00:00:00.000Z' } })).held_items).toEqual([{ space: 'notes', id: 'report' }]);
  });
  it('does not name a page of a space inside the shared one, which the share does not open', async () => {
    await w.put(ghii('alice'), `${ROOT}.meta.manifest`, { manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [
      { name: 'notes', namespace: 'shared.notes', kind: 'document', writeRole: 'member' },
      { name: 'archive', namespace: 'shared.notes.old', kind: 'document', writeRole: 'member' },
    ] });
    await w.publish('bob', 'old.p1', { title: 'Zebra old', markdown: INJECTION });
    await fill('hold');
    expect((await share({ spaces: { notes: true } })).held_items).toEqual([{ space: 'notes', id: 'report' }]);
    expect((await share({ spaces: { notes: false, archive: true } })).held_items).toEqual([{ space: 'archive', id: 'p1' }]);
  });
});

describe('an answer without the field', () => {
  it('for a page that is not held, and for a call that closes a share', async () => {
    await fill('hold');
    expect(await share({ docs: { 'notes/plain': true } })).not.toHaveProperty('held_items');
    await share({ docs: { 'notes/report': true } });
    expect(await share({ docs: { 'notes/report': false } })).not.toHaveProperty('held_items');
  });
  it('after the page is released', async () => {
    await fill('hold');
    const held = await listRiskItemsFor(w.deps, w.decider('dave'), 'held');
    expect(held.length).toBeGreaterThan(0);
    for (const item of held) await releaseHeldFor(w.deps, w.decider('dave'), item.ref);
    expect(await share({ docs: { 'notes/report': true } })).not.toHaveProperty('held_items');
  });
  it('in a workspace that only marks', async () => {
    await fill('mark');
    expect(await share({ docs: { 'notes/report': true } })).not.toHaveProperty('held_items');
  });
});
