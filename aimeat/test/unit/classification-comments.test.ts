/**
 * @file test/unit/classification-comments.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace comment reads as at least as strict as what it is on (Core COL-10: a comment
 *   is readable only by those who may read what it is anchored to), on a real SQLite store: a comment on a
 *   document, on a document named by its space's name, on a row and on a row of a classified row space. A
 *   document hidden from AI hides its comments from an AI, an audience keeps them from a member it leaves
 *   out, and the uses that stay: the person reads them, and a comment on an open document is shown.
 * @usage cd aimeat && pnpm exec vitest run test/unit/classification-comments.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ContentLabelTarget, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { effectiveLabel, effectiveLabels } from '../../src/services/classification/effective.js';
import { workspaceTarget } from '../../src/services/classification/containers.js';
import { memoryTarget, rowTarget, targetId } from '../../src/services/classification/labels.js';
import { rowSpaceTarget } from '../../src/services/classification/row-address.js';
import { readerFor, readerForAgent } from '../../src/services/classification/reader.js';
import { addException } from '../../src/services/classification/exceptions.js';
import { defaultPolicy } from '../../src/services/classification/defaults.js';
import { listComments } from '../../src/services/organism/operations/comments.js';
import { commentPrefix } from '../../src/services/place/comment-thread.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'n';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const AT = '2027-01-02T00:00:00.000Z';
const NS = 'shared.notes';

let storage: SqliteStorage;
const deps = () => ({ storage, config: { classificationMode: 'all' as const, nodeId: N } });

async function put(t: ContentLabelTarget, label: string, source: 'human' | 'default' = 'human'): Promise<void> {
  await storage.putContentLabel({
    ...t, id: `row-${t.kind}-${t.key}`, ownerGaii: null, label, source, locked: source === 'human',
    suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: AT,
  });
}
const commentKey = (space: string, instance: string, id = 'c1') => `${commentPrefix('o1', 'ws1', space, instance)}${id}`;
const commentTarget = (space: string, instance: string, id = 'c1') => memoryTarget(BOB, commentKey(space, instance, id));
/** The label address of a document of the workspace's `note` space. */
const docTarget = (instance: string) => memoryTarget(ALICE, `organism.o1.w.ws1.${NS}.${instance}`);

async function record(ownerGaii: string, key: string, value: unknown): Promise<void> {
  await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
}
async function comment(space: string, instance: string, id = 'c1'): Promise<void> {
  await record(BOB, commentKey(space, instance, id), { id, ws: 'ws1', space, instanceId: instance, anchor: null, author: BOB, body: `on ${instance}`, parentId: null, createdAt: AT });
}

beforeEach(async () => {
  setThisNodeId(N);
  storage = new SqliteStorage(':memory:');
  await storage.createOrganism({
    id: 'o1', name: 'O', description: '', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
    admins: [ALICE], members: [ALICE], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: 'organism.o1', createdAt: AT, updatedAt: AT,
  } as OrganismRecord);
  await storage.createMembership({ id: 'm-alice', organismId: 'o1', ghii: 'alice', role: 'creator', status: 'active', joinedAt: AT } as OrganismMembershipRecord);
  await record(ALICE, 'organism.o1.w.ws1.meta.manifest', {
    manifestVersion: '1', name: 'Notes', kind: 'project',
    objectTypes: [
      { name: 'note', namespace: NS, mode: 'document', backing: 'memory' },
      { name: 'event', namespace: 'shared.events', mode: 'records', backing: 'rows' },
    ],
  });
  await record(ALICE, 'organism.o1.meta.workspaces', { workspaces: [{ id: 'ws1', name: 'Notes', creator: 'alice' }] });
});
afterEach(() => { storage.close(); setThisNodeId(null); });

describe('the effective label of a comment', () => {
  it('is at least its document\'s, whether the comment names the space by its namespace or by its name', async () => {
    await put(docTarget('plan'), 'luottamuksellinen');
    for (const space of [NS, 'note']) {
      expect(await effectiveLabel(deps(), commentTarget(space, 'plan')), space).toEqual({ label: 'luottamuksellinen', from: 'document' });
    }
    expect(await effectiveLabel(deps(), commentTarget('note', 'other'))).toMatchObject({ from: 'own' });
  });

  it('is found also when the space was renamed after the comment was written, and when an id holds a ~', async () => {
    await put(docTarget('plan'), 'luottamuksellinen');
    await put(docTarget('a~b'), 'luottamuksellinen');
    expect(await effectiveLabel(deps(), commentTarget('memo', 'plan'))).toEqual({ label: 'luottamuksellinen', from: 'document' });
    expect(await effectiveLabel(deps(), commentTarget('note', 'a~b'))).toEqual({ label: 'luottamuksellinen', from: 'document' });
  });

  it('follows a label a copy of the document carries under its own key', async () => {
    const copy = { ...docTarget('plan'), key: `organism.o1.w.ws1.${NS}.plan.draft` };
    await put(copy, 'luottamuksellinen');
    expect(await effectiveLabel(deps(), commentTarget('note', 'plan'))).toEqual({ label: 'luottamuksellinen', from: 'document' });
  });

  it('is at least its row\'s, and its row space\'s when the row has none', async () => {
    await put(rowSpaceTarget('o1', 'ws1', 'shared.events'), 'luottamuksellinen');
    expect(await effectiveLabel(deps(), commentTarget('event', 'r1'))).toEqual({ label: 'luottamuksellinen', from: 'document' });
    await put(rowTarget('o1', 'ws1', 'shared.events', 'r2'), 'erittain-luottamuksellinen');
    expect(await effectiveLabel(deps(), commentTarget('event', 'r2'))).toEqual({ label: 'erittain-luottamuksellinen', from: 'document' });
    // A row's own label is the row's, also when its space has a stricter one.
    await put(rowTarget('o1', 'ws1', 'shared.events', 'r3'), 'julkinen');
    expect((await effectiveLabel(deps(), commentTarget('event', 'r3'))).from).toBe('own');
  });

  it('keeps its own stricter label and its workspace\'s', async () => {
    await put(docTarget('plan'), 'luottamuksellinen');
    await put(commentTarget('note', 'plan'), 'erittain-luottamuksellinen');
    expect(await effectiveLabel(deps(), commentTarget('note', 'plan'))).toEqual({ label: 'erittain-luottamuksellinen', from: 'own' });
    await put(workspaceTarget('o1', 'ws1'), 'erittain-luottamuksellinen');
    expect(await effectiveLabel(deps(), commentTarget('note', 'plan', 'c2'))).toEqual({ label: 'erittain-luottamuksellinen', from: 'workspace' });
  });

  it('is not raised by a document on which only a suggestion waits', async () => {
    await put(commentTarget('note', 'plan'), 'julkinen');
    await put(docTarget('plan'), 'sisainen', 'default');
    expect(await effectiveLabel(deps(), commentTarget('note', 'plan'))).toEqual({ label: 'julkinen', from: 'own' });
  });

  it('reads the documents of a whole page of comments in a few queries, not one per comment', async () => {
    await put(docTarget('n7'), 'luottamuksellinen');
    const targets = Array.from({ length: 200 }, (_, i) => commentTarget('note', `n${i}`));
    const labels = vi.spyOn(storage, 'getContentLabels');
    const manifests = vi.spyOn(storage, 'listAllMemory');
    const eff = await effectiveLabels(storage, defaultPolicy(), targets);
    expect(eff.get(targetId(targets[7]!))).toMatchObject({ label: 'luottamuksellinen', from: 'document' });
    expect(eff.get(targetId(targets[8]!))).toMatchObject({ from: 'own' });
    expect(labels.mock.calls.length).toBeLessThanOrEqual(6);
    expect(manifests.mock.calls.length).toBeLessThanOrEqual(4);
  });
});

describe('who reads the thread of a classified document', () => {
  const ai = () => readerForAgent(deps(), `claude#${ALICE}`);
  const person = (name: string) => readerFor(deps(), { sub: name, owner: name, roles: ['owner'] } as never);
  const bodies = async (reader: ReturnType<typeof ai>, instance: string) =>
    (await listComments(storage, reader, 'o1', 'ws1', 'note', instance)).map(c => c.body);

  it('a document hidden from AI hides its comments from an AI; the person reads them, and the AI reads the open document\'s', async () => {
    await hideFromAiOnNode(storage, N);
    await comment('note', 'plan');
    await comment('note', 'open');
    await put(docTarget('plan'), HIDDEN_LABEL);
    expect(await bodies(ai(), 'plan')).toEqual([]);
    expect(await bodies(ai(), 'open')).toEqual(['on open']);
    expect(await bodies(person('alice'), 'plan')).toEqual(['on plan']);
  });

  const except = (target: ContentLabelTarget, action: 'ai-send' | 'leave', label = HIDDEN_LABEL) => addException(deps(), {
    by: ALICE, byKind: 'human', app: null, scope: target.scope, target, label, action, reason: 'the AI prepares the meeting', auto: false, until: null,
  } as never);

  it('the AI a person let read the document or the row reads its comments, and no other thread', async () => {
    await hideFromAiOnNode(storage, N);
    const row = rowTarget('o1', 'ws1', 'shared.events', 'r1');
    await put(rowSpaceTarget('o1', 'ws1', 'shared.events'), HIDDEN_LABEL);
    for (const instance of ['plan', 'budget']) { await put(docTarget(instance), HIDDEN_LABEL); await comment('note', instance); }
    for (const instance of ['r1', 'r2']) await comment('event', instance);
    const rows = async (instance: string) => (await listComments(storage, ai(), 'o1', 'ws1', 'event', instance)).map(c => c.body);
    expect([await bodies(ai(), 'plan'), await rows('r1')], 'hidden without the exceptions').toEqual([[], []]);
    await except(docTarget('plan'), 'ai-send');
    await except(row, 'ai-send');
    expect(await bodies(ai(), 'plan')).toEqual(['on plan']);
    expect(await rows('r1')).toEqual(['on r1']);
    expect([await bodies(ai(), 'budget'), await rows('r2')], 'the others stay hidden').toEqual([[], []]);
  });

  it('a comment with a stricter label than its document stays hidden, and so does one whose document was raised after the exception', async () => {
    await hideFromAiOnNode(storage, N, ['luottamuksellinen', HIDDEN_LABEL]);
    await put(docTarget('plan'), 'luottamuksellinen');
    await except(docTarget('plan'), 'ai-send', 'luottamuksellinen');
    await comment('note', 'plan');
    await comment('note', 'plan', 'c2');
    await put(commentTarget('note', 'plan', 'c2'), HIDDEN_LABEL);
    expect(await bodies(ai(), 'plan'), 'only the comment that takes the document\'s label').toHaveLength(1);
    await put(docTarget('plan'), HIDDEN_LABEL);
    expect(await bodies(ai(), 'plan')).toEqual([]);
  });

  it('an exception that lets the document leave lets its comments leave with it', async () => {
    await hideFromAiOnNode(storage, N);
    await put(docTarget('plan'), HIDDEN_LABEL);
    await put(docTarget('budget'), HIDDEN_LABEL);
    await except(docTarget('plan'), 'leave');
    const targets = [commentTarget('note', 'plan'), commentTarget('note', 'budget')];
    const { kept, left } = await ai().leave(targets, t => t, { kind: 'export', organismId: 'o1' });
    expect(kept).toEqual([targets[0]]);
    expect(left.map(l => l.item)).toEqual([targets[1]]);
  });
});
