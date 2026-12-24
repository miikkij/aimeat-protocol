/**
 * @file test/unit/kyc-lists.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sanctions lists behind the word "clear" (security review portion 44), with a local
 *   server in the place of the official sources:
 *   - a list that is missing, or older than the operator's limit, never gives "clear", and the card and
 *     the compliance report say which list and how old (F-1b8b02d8e2, F-1737fe346c, F-e038a3bbda);
 *   - an empty or a much shorter download leaves the stored list as it is (F-7528f56390), and the
 *     operator hears of it and of a failed fetch (lead, core-jobs.ts:354);
 *   - an old list is still searched: a hit in it is a hit.
 *   And what must stay: fresh lists give "clear"; a customer who is clear is not blocked by one missed
 *   download; the operator accepts a list that did become shorter.
 * @usage cd aimeat && pnpm exec vitest run test/unit/kyc-lists.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCustomer, readCustomer, recordIdentity, screenCustomer } from '../../src/services/kyc/cards.js';
import { runKycLists } from '../../src/services/kyc/jobs.js';
import { listMetas } from '../../src/services/kyc/screening/store.js';
import { buildAmlSection } from '../../src/services/aml/report.js';
import { addAccount, kycFixture, NODE, storeList, type KycFixture } from '../helpers/kyc-fixture.js';

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const person = { kind: 'person', name: 'Bob Example', country: 'FI', pep: 'no', purpose: 'x', sourceOfFunds: 'salary' };
const seen = { level: 'substantial', method: 'document', verifiedAt: new Date().toISOString(), faceToFace: true };

describe('a list that is missing or old', () => {
  it('one of the two lists is missing: the card is not clear, says which, and does not become active', async () => {
    const f = await kycFixture();
    await storeList(f, 'eu-fsf', [{ id: 'x', names: ['Zeno Quastel'] }]);
    const v = await openCustomer(f.deps, f.alice, f.org, person);
    expect(v.screening.status).toBe('not-screened');
    expect(v.screening.gaps).toEqual([expect.objectContaining({ kind: 'list-missing', source: 'un' })]);
    const w = await recordIdentity(f.deps, f.alice, f.org, v.id, seen);
    expect(w.status).toBe('blocked');
  });

  it('a list older than the limit: not clear, with its date; a hit in it is still a hit', async () => {
    const f = await kycFixture();
    await storeList(f, 'eu-fsf', [{ id: 'x', names: ['Zeno Quastel'] }], { fetchedAt: daysAgo(4) });
    await storeList(f, 'un', [{ id: 'y', names: ['Other Person'] }]);
    const v = await openCustomer(f.deps, f.alice, f.org, person);
    expect(v.screening.status).toBe('not-screened');
    expect(v.screening.gaps?.[0]).toMatchObject({ kind: 'list-old', source: 'eu-fsf' });
    expect(v.screening.gaps?.[0].text).toContain('4 days ago');
    expect((await openCustomer(f.deps, f.alice, f.org, { ...person, name: 'Zeno Quastel' })).screening.status).toBe('possible');
  });

  it('use kept: fresh lists give clear, and the operator\'s limit decides what fresh is', async () => {
    const f = await kycFixture({ kycListMaxAgeDays: 10 } as never);
    await storeList(f, 'eu-fsf', [{ id: 'x', names: ['Zeno Quastel'] }], { fetchedAt: daysAgo(4) });
    await storeList(f, 'un', [{ id: 'y', names: ['Other Person'] }]);
    const v = await openCustomer(f.deps, f.alice, f.org, person);
    expect(v.screening.status).toBe('clear');
    expect(v.screening.listDates?.['eu-fsf']?.slice(0, 10)).toBe(daysAgo(4).slice(0, 10));
  });
});

describe('the compliance report', () => {
  const sanctions = async (f: KycFixture) => (await buildAmlSection({ storage: f.storage, config: f.config }))
    .obligations.find(x => x.code === 'aml-ob-sanctions');

  it('a missing or old list is no evidence of the screening', async () => {
    const f = await kycFixture();
    await storeList(f, 'eu-fsf', [{ id: 'x', names: ['Zeno Quastel'] }], { fetchedAt: daysAgo(30) });
    const s = await sanctions(f);
    expect(s?.status).toBe('check');
    expect(JSON.stringify(s)).toContain('eu-fsf');
  });

  it('use kept: with both lists fresh the report shows them as evidence', async () => {
    const f = await kycFixture();
    await storeList(f, 'eu-fsf', [{ id: 'x', names: ['Zeno Quastel'] }]);
    await storeList(f, 'un', [{ id: 'y', names: ['Other Person'] }]);
    expect((await sanctions(f))?.status).toBe('evidence');
  });
});

describe('the daily fetch', () => {
  let server: Server; let body: string | null; let f: KycFixture;
  const un = (names: string[]) => `<?xml version="1.0"?><CONSOLIDATED_LIST><INDIVIDUALS>${names.map((n, i) => {
    const [first, second] = n.split(' ');
    return `<INDIVIDUAL><DATAID>${i + 1}</DATAID><FIRST_NAME>${first}</FIRST_NAME><SECOND_NAME>${second}</SECOND_NAME><UN_LIST_TYPE>T</UN_LIST_TYPE></INDIVIDUAL>`;
  }).join('')}</INDIVIDUALS><ENTITIES></ENTITIES></CONSOLIDATED_LIST>`;
  const names = (n: number) => Array.from({ length: n }, (_, i) => `Quastel${i} Zeno${i}`);

  beforeEach(async () => {
    server = createServer((_req, res) => { if (body === null) { res.statusCode = 503; res.end(); } else { res.setHeader('content-type', 'application/xml'); res.end(body); } });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    f = await kycFixture({ kycSanctionsSources: `un=http://127.0.0.1:${(server.address() as AddressInfo).port}/un.xml` } as never);
    await addAccount(f.storage, 'root', new Date().toISOString(), ['owner', 'operator']);
    body = un(names(10));
    const first = await runKycLists(f.storage, f.config);
    expect(first.lists).toEqual([expect.objectContaining({ source: 'un', changed: true, entries: 10 })]);
  });
  afterEach(() => new Promise<void>(r => { server.close(() => r()); }));

  const stored = async () => (await listMetas(f.storage, NODE)).map(m => m.entries);
  const bell = async () => (await f.storage.listMemory(`root@${NODE}`, { prefix: 'notif' })).map(r => JSON.stringify(r.value)).filter(s => s.includes('kyc'));

  it.each([
    ['an empty list', un([]), 'empty'],
    ['a list cut to half', un(names(5)), 'shorter'],
    ['an answer that is no list', '<html><body>Maintenance</body></html>', undefined],
    ['no answer', null, 'failed'],
  ])('%s leaves the stored list, says so, and tells the operator', async (_what, answer, code) => {
    expect(await bell()).toEqual([]);
    body = answer;
    const run = await runKycLists(f.storage, f.config);
    expect(run.lists[0]).toMatchObject({ source: 'un', changed: false, ...(code ? { code } : {}) });
    expect(run.lists[0].error).toBeTruthy();
    expect(await stored()).toEqual([10]);
    expect(await bell()).toHaveLength(1);
    expect((await openCustomer(f.deps, f.alice, f.org, { ...person, name: 'Quastel7 Zeno7' })).screening.status).toBe('possible');
  });

  it('use kept: the operator accepts a list that did become shorter', async () => {
    body = un(names(5));
    const run = await runKycLists(f.storage, f.config, { force: true, acceptShorter: true });
    expect(run.lists[0]).toMatchObject({ changed: true, entries: 5 });
    expect(await stored()).toEqual([5]);
  });

  it('use kept: a customer who is clear stays active while a list grows old, and a new screening says why it is not clear', async () => {
    const v = await openCustomer(f.deps, f.alice, f.org, person);
    await recordIdentity(f.deps, f.alice, f.org, v.id, seen);
    const [meta] = await f.storage.listMemory(`system@${NODE}`, { prefix: 'kyc.lists.un.meta' });
    await f.storage.setMemory({ ...meta, value: { ...(meta.value as object), fetchedAt: daysAgo(9) } });
    body = null;
    expect(await runKycLists(f.storage, f.config)).toMatchObject({ failed: 0, flagged: 0 });
    expect((await readCustomer(f.deps, f.alice, f.org, v.id)).card).toMatchObject({ status: 'active', screening: { status: 'clear' } });
    expect((await screenCustomer(f.deps, f.alice, f.org, v.id)).screening).toMatchObject({ status: 'not-screened', gaps: [{ kind: 'list-old', source: 'un' }] });
  });
});
