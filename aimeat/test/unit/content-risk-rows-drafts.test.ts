/**
 * @file test/unit/content-risk-rows-drafts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two places of a workspace where a member's words reached another member's AI with no
 *   check (security review portion 41): a row a member appended, and a draft opened beside its published
 *   copy. Through the row service and the workspace read operation on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-rows-drafts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendRows, readRows, type RowCaller } from '../../src/services/workspace-rows/row-service.js';
import { readWorkspaceOp, workspaceCallerOf } from '../../src/services/workspace/tool-ops.js';
import { readerForAgent } from '../../src/services/classification/reader.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { releaseHeldFor } from '../../src/services/content/internal/risk-hold.js';
import { getRiskMarks } from '../../src/services/content-record/risk-store.js';
import { INJECTION, ORG, PHRASE, ROOT, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
beforeEach(async () => { w = await makeRiskWorld(); });
afterEach(async () => { await flushContentRisk(); w.close(); });

const agentOf = (name: string): string => `claude#${ghii(name)}`;
const person = (name: string): RowCaller => ({ principal: name, identity: ghii(name), owner: name, roles: ['owner'] });
const agent = (name: string): RowCaller => ({ principal: agentOf(name), identity: agentOf(name), owner: name, roles: ['agent'] });
const at = { organismId: ORG, wsId: WS, space: 'inbound' };
type Risk = { marked?: boolean; marks?: Array<{ excerpt: string }>; held?: unknown };

async function rowFor(who: RowCaller, name: string): Promise<{ body?: unknown; content_risk?: Risk }> {
  const page = await readRows(w.deps, who, { ...at, reader: readerForAgent(w.deps, agentOf(name)) });
  return page.rows[0] as never;
}

describe('a row a member appended', () => {
  const add = (body: Record<string, unknown>) => appendRows(w.deps, person('bob'), { ...at, rows: [{ rowId: 'r1', body }] });

  it('is checked at the write, held by the workspace\'s rule, and released by the people who run it', async () => {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    await add({ text: INJECTION });
    await flushContentRisk();
    const kept = await getRiskMarks(w.deps, { kind: 'row', org: ORG, ws: WS, space: 'shared.inbound', id: 'r1' });
    expect(kept).toMatchObject({ point: 'shared-write', writtenBy: ghii('bob'), hold: { status: 'held' } });
    const held = await rowFor(agent('carol'), 'carol');
    expect(held.content_risk?.held).toBeTruthy();
    expect(JSON.stringify(held)).not.toContain(PHRASE);
    await releaseHeldFor(w.deps, w.decider('alice'), `w:${ORG}:${WS}:row:shared.inbound:r1`);
    expect(JSON.stringify((await rowFor(agent('carol'), 'carol')).body)).toContain(PHRASE);
  });

  it('is read whole by its writer\'s AI and by a member in person', async () => {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    await add({ text: INJECTION });
    await flushContentRisk();
    expect(JSON.stringify((await rowFor(agent('bob'), 'bob')).body)).toContain(PHRASE);
    expect(JSON.stringify((await rowFor(person('carol'), 'carol')).body)).toContain(PHRASE);
  });

  it('with ordinary words, or in a workspace with no hold rule, is given to an AI', async () => {
    await add({ text: INJECTION });
    await flushContentRisk();
    const got = await rowFor(agent('carol'), 'carol');
    expect(JSON.stringify(got.body)).toContain(PHRASE);
    expect(got.content_risk).toMatchObject({ marked: true });
    expect(got.content_risk?.held).toBeUndefined();
  });
});

describe('another member\'s draft beside a published copy', () => {
  const open = async (name: string, roles = ['agent']) => {
    const caller = workspaceCallerOf({ principal: roles[0] === 'agent' ? agentOf(name) : ghii(name), ownerName: name, roles }, w.config);
    const r = await readWorkspaceOp(w.deps, caller, { organismId: ORG, ws: WS, ids: ['n1'], reader: readerForAgent(w.deps, agentOf(name)) });
    if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
    return (r.data.items as Array<Record<string, unknown> & { draft_content_risk?: Risk }>)[0]!;
  };
  beforeEach(async () => {
    await w.publish('alice', 'n1', { title: 'Plan', markdown: 'The plan for spring.' });
    await w.put(ghii('bob'), `${ROOT}.shared.notes.n1.draft`, { title: 'Plan', markdown: INJECTION });
  });

  it('has marks of its own where nothing is held', async () => {
    const item = await open('carol');
    expect(item.draft_content_risk).toMatchObject({ marked: true });
    expect(JSON.stringify(item.draft)).toContain(PHRASE);
  });

  it('with ordinary words adds no field, also where the workspace holds', async () => {
    await w.put(ghii('bob'), `${ROOT}.shared.notes.n1.draft`, { title: 'Plan', markdown: 'The plan for summer.' });
    await flushContentRisk();
    for (const hold of [false, true]) {
      if (hold) await w.workspaceRisk({ on_shared_write: 'hold' });
      const item = await open('carol');
      expect(Object.keys(item)).not.toContain('draft_content_risk');
      expect(JSON.stringify(item.draft)).toContain('The plan for summer.');
    }
  });

  it('is left out where the workspace holds, and the published copy is given', async () => {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    const item = await open('carol');
    expect(item.draft).toBeNull();
    expect(item.draft_content_risk?.held).toBeTruthy();
    expect(JSON.stringify(item)).not.toContain(PHRASE);
    expect(JSON.stringify(item.value)).toContain('The plan for spring.');
  });

  it('is given whole to its writer\'s AI and to a person', async () => {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    expect(JSON.stringify((await open('bob')).draft)).toContain(PHRASE);
    expect(JSON.stringify((await open('carol', ['owner'])).draft)).toContain(PHRASE);
  });
});
