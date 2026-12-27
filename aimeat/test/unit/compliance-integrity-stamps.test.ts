/**
 * @file test/unit/compliance-integrity-stamps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52: who wrote an entry of a compliance document, who answered it,
 *   and which entries the node wrote itself, are decided by the server and not by the request.
 *     F-67e7586eb4  a whole write stamps only the entries that changed
 *     F-cc64fdb73d  the stamp of a use case never comes from the request
 *     F-816947c890  `auto` and the source of an answer in a document
 *     F-fdc741c9cb  the source of an answer in the AI use-case register
 *     F-4ea32d1a7a  who prepared a balancing test
 * @usage pnpm vitest run test/unit/compliance-integrity-stamps.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { patchItemOp, readDocOp, writeDocOp } from '../../src/services/compliance/docs-ops.js';
import { appendRequest, writeDoc } from '../../src/services/compliance-record/docs.js';
import { readUseCases, writeUseCases } from '../../src/services/compliance-record/register.js';
import { patchUseCase } from '../../src/services/compliance/usecase-patch.js';
import { replaceUseCases } from '../../src/services/compliance/usecase-write.js';
import { liaMarkdown } from '../../src/services/compliance/lia-render.js';
import { LIA_QUESTION_IDS } from '../../src/data/compliance-lia.js';
import type { ComplianceLia } from '../../src/services/compliance-record/lia-schemas.js';
import { approveLiaAs } from '../../src/services/compliance/lia-write.js';
import { NODE, addApp, agentOf, dataMap, node, person, putMap, row, type TestNode } from './compliance-integrity-fixture.js';

type Items = Array<Record<string, any>>;
const itemsOf = (v: Record<string, unknown>): Items => v.items as Items;
const op = person('op', true);
const opAgent = agentOf('op');
const AT_NODE = { scope: 'node' };

let n: TestNode;
beforeEach(async () => { n = await node(); });

describe('the stamp of an entry (F-67e7586eb4)', () => {
  const two = [{ id: 'a', title: 'Accounts', type: 'personal' }, { id: 'b', title: 'Billing', type: 'personal' }];

  it('a whole write with one changed entry keeps the writer and the time of the other', async () => {
    await writeDocOp(n.deps, op, 'registers', AT_NODE, { items: two });
    const before = itemsOf(await readDocOp(n.deps, op, 'registers', AT_NODE));
    await new Promise(r => setTimeout(r, 5));
    await writeDocOp(n.deps, opAgent, 'registers', AT_NODE, { items: [before[0], { ...before[1], title: 'Billing and tax' }] });
    const after = itemsOf(await readDocOp(n.deps, op, 'registers', AT_NODE));
    expect(after[0]).toMatchObject({ updatedBy: op.sub, updatedAt: before[0]!.updatedAt });
    expect(after[1]).toMatchObject({ title: 'Billing and tax', updatedBy: opAgent.sub });
    expect(after[1]!.updatedAt).not.toBe(before[1]!.updatedAt);
  });

  it('a stamp the request carries is not taken, and a new entry gets the writer', async () => {
    await writeDocOp(n.deps, op, 'registers', AT_NODE, { items: two });
    await writeDocOp(n.deps, opAgent, 'registers', AT_NODE, {
      items: [{ ...two[0], updatedBy: 'bob@test-node', updatedAt: '2020-01-01T00:00:00Z' }, two[1], { id: 'c', title: 'Camera', type: 'personal', updatedBy: 'bob@test-node' }],
    });
    const after = itemsOf(await readDocOp(n.deps, op, 'registers', AT_NODE));
    expect(after.map(i => i.updatedBy)).toEqual([op.sub, op.sub, opAgent.sub]);
  });
});

describe('the stamp of a use case (F-cc64fdb73d)', () => {
  it('a changed entry sent back with the old stamp names the caller; an unchanged one keeps its own', async () => {
    await writeUseCases(n.storage, NODE, [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }], op.sub);
    const read = await readUseCases(n.storage, NODE);
    await writeUseCases(n.storage, NODE, [read[0]!, { ...read[1]!, title: 'Two, by an agent' }], opAgent.sub);
    const after = await readUseCases(n.storage, NODE);
    expect(after[0]).toMatchObject({ updatedBy: op.sub, updatedAt: read[0]!.updatedAt });
    expect(after[1]).toMatchObject({ title: 'Two, by an agent', updatedBy: opAgent.sub });
  });
});

describe('the marks the node itself writes (F-816947c890)', () => {
  it('`auto` stays on the node\'s own entry and is taken from no request', async () => {
    await appendRequest(n.storage, NODE, { kind: 'node' }, { kind: 'erasure', subject: 'bob', receivedAt: '2026-12-01T00:00:00Z', closedAt: '2026-12-01T00:00:00Z', status: 'done', channel: 'node', auto: true });
    const [own] = itemsOf(await readDocOp(n.deps, op, 'requests', AT_NODE));
    await writeDocOp(n.deps, opAgent, 'requests', AT_NODE, {
      items: [{ ...own, notes: 'Checked.' }, { id: 'made-up', kind: 'erasure', subject: 'carol', receivedAt: '2026-12-02T00:00:00Z', status: 'done', auto: true }],
    });
    let after = itemsOf(await readDocOp(n.deps, op, 'requests', AT_NODE));
    expect(after.map(i => [i.subject, i.auto ?? null])).toEqual([['bob', true], ['carol', null]]);
    expect(after[0]!.notes).toBe('Checked.');
    // Another person's name on the node's own entry is no longer what the node wrote.
    await writeDocOp(n.deps, opAgent, 'requests', AT_NODE, { items: [{ ...own, subject: 'dave' }, after[1]] });
    after = itemsOf(await readDocOp(n.deps, op, 'requests', AT_NODE));
    expect(after[0]).toMatchObject({ subject: 'dave' });
    expect(after[0]!.auto).toBeUndefined();
    await patchItemOp(n.deps, opAgent, 'requests', AT_NODE, 'made-up', { auto: true });
    after = itemsOf(await readDocOp(n.deps, op, 'requests', AT_NODE));
    expect(after[1]!.auto).toBeUndefined();
  });

  it('a "human" answer an agent sends names the agent beside it; the person\'s own does not', async () => {
    const reg = { id: 'a', title: 'Accounts', type: 'personal', domains: ['employment'], purpose: 'member' };
    await writeDocOp(n.deps, opAgent, 'registers', AT_NODE, { items: [{ ...reg, answerSources: { domains: 'human', purpose: 'ai' } }] });
    let [item] = itemsOf(await readDocOp(n.deps, op, 'registers', AT_NODE));
    expect(item!.answerSources).toEqual({ domains: 'human', purpose: 'ai' });
    expect(item!.answerSentBy).toEqual({ domains: opAgent.sub });
    // The person answers the same question themselves: the statement is theirs.
    await patchItemOp(n.deps, op, 'registers', AT_NODE, 'a', { domains: ['employment'] });
    [item] = itemsOf(await readDocOp(n.deps, op, 'registers', AT_NODE));
    expect(item!.answerSentBy).toBeUndefined();
    // An agent changes the answer in place: its source word stays, and who sent it is said.
    await patchItemOp(n.deps, opAgent, 'registers', AT_NODE, 'a', { domains: ['children'] });
    [item] = itemsOf(await readDocOp(n.deps, op, 'registers', AT_NODE));
    expect(item!.answerSentBy).toEqual({ domains: opAgent.sub });
  });

  it('"evidence" the node\'s own draft holds is stored as it is; another value names its sender', async () => {
    const draft = itemsOf(await (await import('../../src/services/compliance/docs-ops.js')).draftOp(n.deps, opAgent, AT_NODE))
      .find(d => d.answerSources?.dataCategories === 'evidence')!;
    expect(draft).toBeDefined();
    await writeDocOp(n.deps, opAgent, 'registers', AT_NODE, { items: [draft, { ...draft, id: 'made-up' }] });
    const after = itemsOf(await readDocOp(n.deps, op, 'registers', AT_NODE));
    expect(after[0]!.answerSentBy).toBeUndefined();
    expect(after[1]!.answerSentBy).toMatchObject({ dataCategories: opAgent.sub });
  });
});

describe('the source of an answer in the AI register (F-fdc741c9cb)', () => {
  it('an agent\'s "human" and "evidence" name the agent beside them, on the whole write and on one entry', async () => {
    await replaceUseCases(n.deps, { usecases: [{ id: 'one', title: 'One', answers: { 'q-publishes-publicly': false }, answerSources: { 'q-publishes-publicly': 'evidence' } }] },
      { by: opAgent.sub, forSomeone: true });
    await patchUseCase(n.storage, n.config, {
      id: 'one', by: opAgent.sub, set: { answers: { 'q-interacts-with-people': true }, answerSources: { 'q-interacts-with-people': 'human' } },
    });
    let [uc] = await readUseCases(n.storage, NODE);
    expect(uc!.answerSources).toEqual({ 'q-publishes-publicly': 'evidence', 'q-interacts-with-people': 'human' });
    expect(uc!.answerSentBy).toEqual({ 'q-publishes-publicly': opAgent.sub, 'q-interacts-with-people': opAgent.sub });
    // The person gives the answer themselves.
    await patchUseCase(n.storage, n.config, { id: 'one', by: op.sub, set: { answers: { 'q-interacts-with-people': true }, answerSources: { 'q-interacts-with-people': 'human' } } });
    [uc] = await readUseCases(n.storage, NODE);
    expect(uc!.answerSentBy).toEqual({ 'q-publishes-publicly': opAgent.sub });
  });

  it('a person takes an agent\'s answer over on the page; one sent back with its mark, or by an agent, keeps it', async () => {
    const Q = 'q-publishes-publicly', OTHER = 'q-interacts-with-people';
    const entry = { id: 'one', title: 'One', answers: { [Q]: true, [OTHER]: true }, answerSources: { [Q]: 'human' as const, [OTHER]: 'human' as const } };
    const agent = { by: opAgent.sub, forSomeone: true }, me = { by: op.sub, forSomeone: false };
    const marks = async () => (await readUseCases(n.storage, NODE))[0]!.answerSentBy;
    await replaceUseCases(n.deps, { usecases: [entry] }, agent);
    const both = { [Q]: opAgent.sub, [OTHER]: opAgent.sub };
    expect(await marks()).toEqual(both);
    // The register as it was read, a client that does not know the field, and an agent that leaves the marks out.
    await replaceUseCases(n.deps, { usecases: [{ ...entry, answerSentBy: both }] }, me);
    await replaceUseCases(n.deps, { usecases: [entry] }, me);
    await replaceUseCases(n.deps, { usecases: [{ ...entry, answerSentBy: {} }] }, agent);
    expect(await marks()).toEqual(both);
    // What the page sends after the person gives one answer: the same value, and that answer's mark taken away.
    await replaceUseCases(n.deps, { usecases: [{ ...entry, answerSentBy: { [OTHER]: opAgent.sub } }] }, me);
    expect(await marks()).toEqual({ [OTHER]: opAgent.sub });
    await replaceUseCases(n.deps, { usecases: [{ ...entry, answerSentBy: {} }] }, me);
    expect(await marks()).toBeUndefined();
  });

  it('an entry taken from the node\'s draft keeps its evidence as evidence', async () => {
    await addApp(n.storage, 'alice', 'shop.html', { operatorHidden: true }, { aiPosture: { usesAi: true, generates: ['text'] } });
    await putMap(n.storage, 'alice', 'shop', dataMap([row({ personalData: 'no' })], { machinery: ['ai-generation'] }));
    const { draftRegisterFromActivity } = await import('../../src/services/compliance/draft.js');
    const drafted = (await draftRegisterFromActivity(n.storage, n.config)).usecases.find(u => u.apps?.includes('alice/shop.html'))!;
    expect(Object.values(drafted.answerSources ?? {})).toContain('evidence');
    await patchUseCase(n.storage, n.config, { id: drafted.id, by: opAgent.sub, set: { title: 'The shop' } });
    const [uc] = await readUseCases(n.storage, NODE);
    expect(uc).toMatchObject({ title: 'The shop', answerSources: drafted.answerSources });
    expect(uc!.answerSentBy).toBeUndefined();
  });
});

describe('who prepared a balancing test (F-4ea32d1a7a)', () => {
  const answers = Object.fromEntries(LIA_QUESTION_IDS.map(q => [q, 'yes']));
  const where = { scope: 'app', app: 'crm.html' };
  const scope = { kind: 'app' as const, ownerName: 'alice', app: 'crm.html' };
  const ctx = (standing: 'draft' | 'approved') => ({ app: 'CRM', registerTitle: 'Contacts', standing, lang: 'en' as const });
  const preparedRow = (l: ComplianceLia, standing: 'draft' | 'approved') => liaMarkdown(l, ctx(standing)).split('\n').find(x => /edited by/i.test(x)) ?? '';

  beforeEach(async () => {
    await addApp(n.storage, 'alice', 'crm.html');
    await putMap(n.storage, 'alice', 'crm', dataMap([row()]));
    await writeDoc(n.storage, NODE, 'registers', scope, { items: [{ id: 'contacts', title: 'Contacts', type: 'personal', legalBasis: ['legitimate-interests'] }] }, 'alice@test-node');
    await writeDocOp(n.deps, agentOf('alice'), 'lias', where, { items: [{ id: 'lia-1', registerId: 'contacts', answers, outcome: { result: 'suitable', summary: 'It fits.' } }] });
  });

  it('the approval by the person leaves the agent as the one who prepared it, in the record and in the file', async () => {
    const done = await approveLiaAs(n.deps, scope, 'lia-1', { approvedBy: 'alice@test-node', kind: 'person' });
    expect(done.ok).toBe(true);
    const [lia] = itemsOf(await readDocOp(n.deps, person('alice'), 'lias', where)) as unknown as ComplianceLia[];
    expect(lia).toMatchObject({ approvedBy: 'alice@test-node', preparedBy: 'claude#alice@test-node' });
    expect(preparedRow(lia!, 'approved')).toContain('claude#alice@test-node');
    // The owner sends the approved test back unchanged: who prepared it stays.
    await writeDocOp(n.deps, person('alice'), 'lias', where, { items: [lia] });
    const [again] = itemsOf(await readDocOp(n.deps, person('alice'), 'lias', where));
    expect(again).toMatchObject({ status: 'approved', preparedBy: 'claude#alice@test-node' });
  });

  it('an older approved test without the field reads as not recorded; a draft names its last writer as before', () => {
    const old = { id: 'l', registerId: 'contacts', status: 'approved', updatedBy: 'alice@test-node', updatedAt: '2026-11-20T00:00:00Z' } as ComplianceLia;
    expect(preparedRow(old, 'approved')).not.toContain('alice@test-node');
    expect(preparedRow(old, 'approved')).toMatch(/not recorded/i);
    expect(preparedRow({ ...old, status: 'draft' }, 'draft')).toContain('alice@test-node');
  });
});
