/**
 * @file test/unit/compliance-integrity-requests.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52: the data subject requests stay on the list, their due date is
 *   the same wherever it is read, and each app keeps documents of its own.
 *     F-12a3bae5e1  repeated exports never push an open request or a person's entry off the list
 *     F-2a071410e1  two apps whose names give one slug keep separate documents
 *     F-4795d1f6b7  a change of one entry passes every check a whole write passes
 *     C1            the due date of a request with no stored due date
 *     C5            the node's own gaps read the same with every caller
 * @usage pnpm vitest run test/unit/compliance-integrity-requests.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { patchItemOp, readDocOp, writeDocOp } from '../../src/services/compliance/docs-ops.js';
import { appendRequest, docKey, listDocs, oneMonthAfter, readDoc, removeComplianceDocs, writeDoc } from '../../src/services/compliance-record/docs.js';
import { nodeOnlyGaps, nodeWideScopeGaps, scopeGaps } from '../../src/services/compliance/scope-gaps.js';
import { NODE, DAY_AGO, addApp, addOrganism, node, person, type TestNode } from './compliance-integrity-fixture.js';

type Items = Array<Record<string, any>>;
const op = person('op', true);
const AT_NODE = { scope: 'node' };
let n: TestNode;
beforeEach(async () => { n = await node(); });

const exported = (subject: string, at: string) => appendRequest(n.storage, NODE, { kind: 'node' }, {
  kind: 'portability', subject, receivedAt: at, closedAt: at, status: 'done', channel: 'node', auto: true,
});
const requests = async (): Promise<Items> => (await readDoc(n.storage, NODE, 'requests', { kind: 'node' })).items as Items;

describe('the list of data subject requests (F-12a3bae5e1)', () => {
  const day = (i: number): string => new Date(Date.UTC(2020, 0, 1 + i)).toISOString();

  it('a full list loses its oldest closed automatic export, never an open entry, a person\'s or an erasure', async () => {
    const letter = { id: 'letter', kind: 'access', subject: 'carol', receivedAt: day(0), status: 'open' };
    const closed = { id: 'phone', kind: 'rectification', subject: 'dave', receivedAt: day(0), closedAt: day(1), status: 'done' };
    await writeDoc(n.storage, NODE, 'requests', { kind: 'node' }, { items: [letter, closed] } as never, op.sub);
    await appendRequest(n.storage, NODE, { kind: 'node' }, { kind: 'erasure', subject: 'erin', receivedAt: day(0), closedAt: day(0), status: 'done', channel: 'node', auto: true });
    // The rest of the list as the node logs it: one export a day, up to the limit.
    const rec = (await n.storage.getMemory(`system@${NODE}`, docKey('requests', { kind: 'node' })!))!;
    const head = (rec.value as { items: Items }).items;
    const exports = Array.from({ length: 2000 - head.length }, (_, i) => ({
      id: `exp-${i}`, kind: 'portability', subject: 'bob', receivedAt: day(i), closedAt: day(i), status: 'done', channel: 'node', auto: true, updatedBy: `system@${NODE}`,
    }));
    await n.storage.setMemory({ ...rec, value: { items: [...head, ...exports] }, version: rec.version + 1 } as never);
    await exported('alice', '2026-12-20T10:00:00.000Z');
    const now = await requests();
    expect(now).toHaveLength(2000);
    expect(now.map(i => i.subject).slice(0, 3)).toEqual(['carol', 'dave', 'erin']);
    expect(now.some(i => i.id === 'exp-0')).toBe(false);
    expect(now.at(-1)).toMatchObject({ subject: 'alice', kind: 'portability' });
  });

  it('the exports of one account on one day are one entry with a count; another day or account is its own', async () => {
    await exported('bob', '2026-12-20T08:00:00.000Z');
    await exported('bob', '2026-12-20T09:00:00.000Z');
    await exported('bob', '2026-12-20T23:00:00.000Z');
    await exported('alice', '2026-12-20T09:00:00.000Z');
    await exported('bob', '2026-12-21T08:00:00.000Z');
    const now = await requests();
    expect(now.map(i => [i.subject, i.receivedAt.slice(0, 10), i.count ?? 1])).toEqual([['bob', '2026-12-20', 3], ['alice', '2026-12-20', 1], ['bob', '2026-12-21', 1]]);
    expect(now[0]).toMatchObject({ receivedAt: '2026-12-20T08:00:00.000Z', closedAt: '2026-12-20T23:00:00.000Z', auto: true });
    // The operator can still save the list the node made.
    const list = await readDocOp(n.deps, op, 'requests', AT_NODE);
    await writeDocOp(n.deps, op, 'requests', AT_NODE, { items: list.items, record_version: list.record_version });
    expect((await requests())[0]!.count).toBe(3);
  });
});

describe('two apps of one owner whose names give one slug (F-2a071410e1)', () => {
  const A = { kind: 'app' as const, ownerName: 'alice', app: 'a.b.html' };
  const B = { kind: 'app' as const, ownerName: 'alice', app: 'a-b.html' };
  const breach = (id: string) => ({ items: [{ id, title: id, discoveredAt: DAY_AGO, status: 'open' as const }] });
  const ids = async (s: typeof A) => (await readDoc(n.storage, NODE, 'breaches', s)).items.map(i => i.id);

  beforeEach(async () => { await addApp(n.storage, 'alice', 'a.b.html'); await addApp(n.storage, 'alice', 'a-b.html'); });

  it('each app keeps its own, both are listed by filename, and a delete takes only one app\'s', async () => {
    expect(docKey('breaches', A)).toBe(docKey('breaches', B));
    await writeDoc(n.storage, NODE, 'breaches', A, breach('of-a'), 'alice@test-node');
    await writeDoc(n.storage, NODE, 'breaches', B, breach('of-b'), 'alice@test-node');
    expect([await ids(A), await ids(B)]).toEqual([['of-a'], ['of-b']]);
    expect((await listDocs(n.storage, NODE, 'breaches')).map(d => (d.scope as typeof A).app).sort()).toEqual(['a-b.html', 'a.b.html']);
    await n.storage.deleteApp(`alice@${NODE}`, 'a.b.html');
    await removeComplianceDocs(n.storage, NODE, A);
    expect(await ids(B)).toEqual(['of-b']);
    expect((await listDocs(n.storage, NODE, 'breaches'))).toHaveLength(1);
    await removeComplianceDocs(n.storage, NODE, B);
    expect(await listDocs(n.storage, NODE, 'breaches')).toEqual([]);
  });

  it('a document stored before the name was kept with it is read by both, and a delete of one app keeps it', async () => {
    await n.storage.setMemory({
      key: docKey('breaches', A)!, ownerGaii: `system@${NODE}`, value: breach('older'), visibility: 'private', tags: ['compliance', 'breaches'],
      ttlHours: null, version: 1, createdAt: DAY_AGO, updatedAt: DAY_AGO,
    } as never);
    expect([await ids(A), await ids(B)]).toEqual([['older'], ['older']]);
    await n.storage.deleteApp(`alice@${NODE}`, 'a.b.html');
    await removeComplianceDocs(n.storage, NODE, A);
    expect(await ids(B)).toEqual(['older']);
  });

  it('an app with a slug of its own is stored under the key it always had', async () => {
    await addApp(n.storage, 'alice', 'crm.html');
    const crm = { kind: 'app' as const, ownerName: 'alice', app: 'crm.html' };
    await writeDoc(n.storage, NODE, 'breaches', crm, breach('x'), 'alice@test-node');
    expect((await n.storage.getMemory(`system@${NODE}`, 'compliance.breaches.app.alice.crm-html'))!.value).toMatchObject({ items: [{ id: 'x' }] });
    await removeComplianceDocs(n.storage, NODE, crm);
    expect(await n.storage.getMemory(`system@${NODE}`, 'compliance.breaches.app.alice.crm-html')).toBeNull();
  });
});

describe('a change of one entry passes the checks of a whole write (F-4795d1f6b7)', () => {
  it('a review turned into a declaration is refused where the server offers none', async () => {
    const off = await node({ amlMode: 'none' } as never);
    await addOrganism(off.storage, 'org-a', 'alice');
    const where = { scope: 'organism', organism_id: 'org-a' };
    const alice = person('alice');
    await writeDocOp(off.deps, alice, 'aml', where, { items: [{ id: 'f1', type: 'review', decision: 'accepted' }] });
    const set = { type: 'declaration', legalName: 'Bob Oy', businessId: '1234567-1', sector: 'accounting', complianceOfficer: 'alice', scope: 'Books', decision: null };
    const whole = await writeDocOp(off.deps, alice, 'aml', where, { items: [{ id: 'f1', ...set, decision: undefined }] }).catch(e => e);
    expect(whole).toMatchObject({ status: 403, code: 'AML_NOT_OFFERED' });
    for (const dryRun of [true, false]) {
      const one = await patchItemOp(off.deps, alice, 'aml', where, 'f1', set, { dryRun }).catch(e => e);
      expect(one).toMatchObject({ status: 403, code: 'AML_NOT_OFFERED' });
    }
    expect((await readDocOp(off.deps, alice, 'aml', where)).items).toMatchObject([{ type: 'review' }]);
    // The review itself is still changed in place.
    await patchItemOp(off.deps, alice, 'aml', where, 'f1', { note: 'Read.' });
    expect((await readDocOp(off.deps, alice, 'aml', where)).items).toMatchObject([{ type: 'review', note: 'Read.' }]);
  });
});

describe('the due date of a request (C1)', () => {
  const open = (receivedAt: string, over: object = {}) => ({ id: 'r1', kind: 'access', subject: 'bob', receivedAt, status: 'open', ...over });
  const overdue = async (item: object) => {
    await writeDoc(n.storage, NODE, 'requests', { kind: 'node' }, { items: [item] } as never, op.sub);
    return (await scopeGaps(n.deps, { kind: 'node' })).filter(g => g.kind === 'request-overdue');
  };

  it('a request without a stored due date is due one month after it came in, not on the day it came', async () => {
    expect(await overdue(open(DAY_AGO))).toEqual([]);
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const [gap] = await overdue(open(old));
    expect(gap!.evidence!.dueAt).toBe(oneMonthAfter(old));
    const [stated] = await overdue(open(old, { dueAt: DAY_AGO }));
    expect(stated!.evidence!.dueAt).toBe(DAY_AGO);
    expect(await overdue(open(old, { dueAt: DAY_AGO, extendedTo: new Date(Date.now() + 86_400_000).toISOString() }))).toEqual([]);
  });

  it('a month after the 31st is the last day of the next month', () => {
    expect(oneMonthAfter('2027-01-31T10:00:00.000Z')).toBe('2027-02-28T10:00:00.000Z');
    expect(oneMonthAfter('2026-12-24T10:00:00.000Z')).toBe('2027-01-24T10:00:00.000Z');
  });
});

describe('the gaps of the node itself (C5)', () => {
  it('read alone and in the node-wide list they are the same', async () => {
    const at = { kind: 'node' as const };
    await writeDoc(n.storage, NODE, 'registers', at, { items: [{ id: 'reg', title: 'Care', type: 'personal', legalBasis: ['contract'], domains: ['health', 'export-controlled'] }] } as never, op.sub);
    await writeDoc(n.storage, NODE, 'processors', at, { items: [{ id: 'host', name: 'Host Oy', service: 'hosting', country: 'FI', dpaSignedAt: DAY_AGO }] } as never, op.sub);
    await writeDoc(n.storage, NODE, 'frameworks', at, { answers: { hipaa: { 'q-covered-entity': true, 'q-business-associate': false } } } as never, op.sub);
    const about = (l: Array<{ kind: string; evidence?: unknown }>) => l.filter(g => /baa|itar/.test(g.kind)).map(g => g.kind).sort();
    const wide = about(await nodeWideScopeGaps(n.deps));
    expect(wide).toEqual(['processor-not-itar-eligible', 'processor-without-baa']);
    expect(about(await nodeOnlyGaps(n.deps))).toEqual(wide);
  });
});
