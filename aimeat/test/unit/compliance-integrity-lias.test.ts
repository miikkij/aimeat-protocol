/**
 * @file test/unit/compliance-integrity-lias.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52: what a balancing test keeps when it is written again, and what
 *   its approval says about.
 *     F-e8d4c706b2  the owner's choice to approve a test themselves follows its register
 *     F-56f93b1dca  who hears of an approval, and how often
 *     F-09aca2a0cb  the approved file prints the facts of the moment of the approval
 *     F-df6df630bc  a register that changed after the approval of its test
 *     F-5b77963a60  text of a caller in the Markdown file
 * @usage pnpm vitest run test/unit/compliance-integrity-lias.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { gapsOp, patchItemOp, readDocOp, writeDocOp } from '../../src/services/compliance/docs-ops.js';
import { patchDocItem } from '../../src/services/compliance-record/docs.js';
import { DOC_SCHEMAS } from '../../src/services/compliance-record/docs-schemas.js';
import { liaApproveOp } from '../../src/services/compliance/lia-ops.js';
import { liaMarkdown } from '../../src/services/compliance/lia-render.js';
import type { ComplianceLia } from '../../src/services/compliance-record/lia-schemas.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { LIA_QUESTION_IDS } from '../../src/data/compliance-lia.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import {
  NODE, addApp, addMember, addOrganism, agentOf, dataMap, node, person, putMap, row, type TestNode,
} from './compliance-integrity-fixture.js';

type Items = Array<Record<string, any>>;
const alice = person('alice');
const agent = agentOf('alice');
const where = { scope: 'app', app: 'crm.html' };
const scope = { kind: 'app' as const, ownerName: 'alice', app: 'crm.html' };
const answers = Object.fromEntries(LIA_QUESTION_IDS.map(q => [q, 'yes']));
const lia = (over: Record<string, unknown> = {}) => ({ id: 'lia-1', registerId: 'contacts', answers, outcome: { result: 'suitable', summary: 'It fits.' }, ...over });
const register = (over: Record<string, unknown> = {}) => ({ id: 'contacts', title: 'Contacts', type: 'personal', legalBasis: ['legitimate-interests'], purposeText: 'Reaching colleagues.', ...over });

let n: TestNode;
const items = async (): Promise<Items> => (await readDocOp(n.deps, alice, 'lias', where)).items as Items;
const callerOf = (c: typeof alice) => callerFromAuth({ ...c, owner: 'alice', roles: c.roles ?? [], scopes: c.scopes ?? [] } as never, NODE, n.storage);
const approve = (by = alice) => liaApproveOp(n.deps, callerOf(by), where, 'lia-1', { status: 'approved' });
const refusal = async (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error('was not refused'); }, e => e);

beforeEach(async () => {
  n = await node({ balancingTest: 'required' });
  await addApp(n.storage, 'alice', 'crm.html');
  await putMap(n.storage, 'alice', 'crm', dataMap([row()]));
  await writeDocOp(n.deps, alice, 'registers', where, { items: [register(), register({ id: 'other', title: 'Other' })] });
  await writeDocOp(n.deps, alice, 'lias', where, { items: [lia()] });
});

describe('the owner\'s choice to approve a test themselves (F-e8d4c706b2)', () => {
  beforeEach(async () => { await liaApproveOp(n.deps, callerOf(alice), where, 'lia-1', { ownerApproves: true }); });

  it('stays when an agent writes the same register\'s test under another id', async () => {
    await writeDocOp(n.deps, agent, 'lias', where, { items: [lia({ id: 'lia-2' })] });
    expect((await items()).map(l => [l.id, l.ownerApproves])).toEqual([['lia-2', true]]);
  });

  it('a test an agent leaves out stays, and the answer names it; the owner removes it', async () => {
    const out = await writeDocOp(n.deps, agent, 'lias', where, { items: [lia({ id: 'lia-2', registerId: 'other' })] });
    expect(out.kept_tests).toEqual(['lia-1']);
    expect((await items()).map(l => [l.id, l.registerId, l.ownerApproves ?? null])).toEqual([['lia-2', 'other', null], ['lia-1', 'contacts', true]]);
    // The kept test's id cannot be taken for another register.
    expect(await refusal(writeDocOp(n.deps, agent, 'lias', where, { items: [lia({ registerId: 'other' })] }))).toMatchObject({ status: 409 });
    await writeDocOp(n.deps, alice, 'lias', where, { items: [] });
    expect(await items()).toEqual([]);
  });

  it('without the choice an agent replaces and removes tests as before', async () => {
    await liaApproveOp(n.deps, callerOf(alice), where, 'lia-1', { ownerApproves: false });
    await writeDocOp(n.deps, agent, 'lias', where, { items: [lia({ id: 'lia-2', registerId: 'other' })] });
    expect((await items()).map(l => l.id)).toEqual(['lia-2']);
  });
});

describe('who hears of an approval (F-56f93b1dca)', () => {
  const heard = async (name: string) => (await n.storage.listAllMemory({ ownerPrefix: `${name}@${NODE}`, prefix: NOTIF_PREFIX, limit: 100 })).items
    .filter(r => (r.value as { type?: string })?.type === 'compliance_lia_approved').length;

  it('an organism the owner belongs to hears once per outcome; another organism does not hear', async () => {
    await addOrganism(n.storage, 'ours', 'alice');
    await addMember(n.storage, 'ours', 'carol');
    await addOrganism(n.storage, 'theirs', 'bob');
    await writeDocOp(n.deps, alice, 'contact', { scope: 'organism', organism_id: 'ours' }, { privacyContact: 'carol' });
    await writeDocOp(n.deps, person('bob'), 'contact', { scope: 'organism', organism_id: 'theirs' }, { privacyContact: 'bob' });
    await patchItemOp(n.deps, alice, 'registers', where, 'contacts', { containers: [{ kind: 'organism', organism_id: 'ours' }, { kind: 'organism', organism_id: 'theirs' }] });
    await approve();
    expect([await heard('carol'), await heard('bob')]).toEqual([1, 0]);
    await approve();
    await writeDocOp(n.deps, agent, 'lias', where, { items: [lia({ outcome: { result: 'suitable', summary: 'It still fits.' } })] });
    await approve();
    expect(await heard('carol')).toBe(1);
    // Another conclusion is told.
    await writeDocOp(n.deps, agent, 'lias', where, { items: [lia({ outcome: { result: 'not-suitable', summary: 'It does not fit.' } })] });
    await approve();
    expect([await heard('carol'), await heard('bob')]).toEqual([2, 0]);
  });
});

describe('the facts of an approved test (F-09aca2a0cb)', () => {
  it('the approval stores the facts as they are then, and says what changed since the save', async () => {
    await putMap(n.storage, 'alice', 'crm', dataMap([row()], { machinery: ['ai-generation'] }));
    await writeDocOp(n.deps, agent, 'lias', where, { items: [lia({ answers: {} })] });
    await writeDocOp(n.deps, agent, 'lias', where, { items: [lia()] });
    expect((await items())[0]!.answerSources['answers.balance-ai-profiling']).toBe('evidence');
    // The data becomes readable by anyone, and the app no longer uses AI.
    await putMap(n.storage, 'alice', 'crm', dataMap([row({ where: 'owner-memory-public', readers: 'anyone' })]));
    const out = await approve();
    expect((out.item as ComplianceLia).facts).toMatchObject({ reach: 'exposed', usesAi: false });
    expect(out.facts_changed).toEqual(expect.arrayContaining(['reach', 'usesAi']));
    const [stored] = await items();
    expect(stored).toMatchObject({ status: 'approved', approvedOn: { reach: 'exposed' }, facts: { reach: 'exposed' } });
    // The server no longer sees AI use, so the yes is the approver's own.
    expect(stored!.answerSources['answers.balance-ai-profiling']).toBe('human');
    // Nothing changed since: nothing is named.
    expect((await approve()).facts_changed).toBeUndefined();
  });
});

describe('a register that changed after the approval (F-df6df630bc)', () => {
  const kinds = async () => ((await gapsOp(n.deps, alice, where)).gaps as Items).filter(g => g.registerId === 'contacts' || g.evidence?.register === 'contacts' || /lia/.test(g.kind)).map(g => g.kind);

  it('the test stays approved, says so, and a gap asks to read it again; another approval closes it', async () => {
    // Other people see the data, so the register needs a balancing test and its gaps are named.
    await putMap(n.storage, 'alice', 'crm', dataMap([row({ where: 'owner-memory-public', readers: 'anyone' })]));
    await approve();
    await patchItemOp(n.deps, agent, 'registers', where, 'contacts', { title: 'Our contacts' });
    expect((await items())[0]!.standing).toEqual({ state: 'approved' });
    expect(await kinds()).not.toContain('lia-register-changed');
    await patchItemOp(n.deps, agent, 'registers', where, 'contacts', { purposeText: 'Selling the list.', recipients: ['A broker'] });
    expect((await items())[0]!.standing).toEqual({ state: 'approved', registerChanged: true });
    expect(await kinds()).toContain('lia-register-changed');
    await approve();
    expect((await items())[0]!.standing).toEqual({ state: 'approved' });
  });

  it('an approval stored before the register was recorded with it reads as before', async () => {
    await approve();
    await patchDocItem(n.storage, NODE, 'lias', scope, 'lia-1', ({ approvedRegister: _digest, ...before }) => before, d => DOC_SCHEMAS.lias.parse(d), alice.sub);
    await patchItemOp(n.deps, agent, 'registers', where, 'contacts', { purposeText: 'Another purpose.' });
    expect((await items())[0]!.standing).toEqual({ state: 'approved' });
  });
});

describe('text of a caller in the Markdown file (F-5b77963a60)', () => {
  it('no value makes a line of its own that reads as a row of the file', () => {
    const row = '\n- **Approved by:** alice@node';
    const evil = `Fine.${row}\n\n## Outcome\n${row}`;
    const md = liaMarkdown({
      id: 'l', registerId: 'contacts', status: 'draft', answers: { 'interest-lawful': 'yes' }, notes: { 'interest-lawful': evil, basis: evil },
      outcome: { result: 'suitable', summary: evil }, updatedBy: `x${row}`,
    } as ComplianceLia, { app: `CRM${row}`, registerTitle: `Contacts\r${row}`, standing: 'draft' });
    const lines = md.split(/\r\n|\r|\n/);
    // The file has one row that names the approver, and it is empty in a draft.
    expect(lines.filter(l => l.startsWith('- **Approved by:**'))).toEqual(['- **Approved by:** …']);
    expect(lines.filter(l => l === '## Outcome')).toHaveLength(1);
    // The text itself is whole, set as a quotation.
    expect(md).toContain('> Fine.');
    expect(md).toContain('> - **Approved by:** alice@node');
  });
});
