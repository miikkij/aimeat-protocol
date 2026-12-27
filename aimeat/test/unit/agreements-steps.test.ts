/**
 * @file test/unit/agreements-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The steps of a data processing agreement over the endpoints and the MCP tool, on SQLite:
 *     - an agreement that has ended takes no signature, copy, change or announcement, and its open
 *       signing request is closed; the deletion and a late breach notice are still recorded;
 *     - every reader sees the version in force the same way once an objection period has ended;
 *     - a notice counts only when it reached somebody: a breach notice, an announced change;
 *     - a repeated or simultaneous call neither mails nor stores a step twice;
 *     - a draft being sent is held, so two sends make one request and one mail;
 *     - a breach, the end and the deletion are told to the party of the version in force;
 *     - the contact e-mail of a sent version may be corrected after a notice that reached nobody.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agreements-steps.test.ts
 * @version-history
 *   2026-12-25 — The agreement with nothing in force is sent before it ends (security review, item 52.2);
 *     the contact e-mail is corrected at any time, not only after an undelivered notice (item 52.5).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52: F-c400e5f3db, F-709e0d9a1a,
 *     F-b19b13a63e, F-375cfdc746, F-d54dd6f725, F-145db9f461, F-c0ad584a9a, F-38c65dc645, coherence C8; the last two after the change proof).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { A, DAY, startAgreementsNode, type AgreementsNode } from './agreements-fixture.js';
import { syncDocsign } from '../../src/services/compliance/agreements-sign.js';
import { sweepAgreements } from '../../src/services/compliance/agreements-gaps.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';

let n: AgreementsNode;
beforeAll(async () => { n = await startAgreementsNode('steps'); }, 60_000);
afterAll(async () => { await n.stop(); });
beforeEach(() => { n.mails.length = 0; n.mailWorks.value = true; });

const HETZNER = { name: 'Hetzner Online GmbH', country: 'Germany', description: 'servers' };
/** Version 2 of an agreement in force, with a sub-processor added: ready to be announced. */
async function changed(over: Record<string, unknown> = {}): Promise<string> {
  const id = await n.inForce(over);
  expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
  expect((await n.op('PATCH', `${A}/${id}`, { annexes: { IV: { subprocessors: [HETZNER] } } })).status).toBe(200);
  n.mails.length = 0;
  return id;
}
const newestOf = async (id: string) => (await n.stored(id)).versions.at(-1)!;
const events = async (id: string) => (await n.stored(id)).history.map(h => h.event);
const requestState = async (id: string) => ((await n.storage.getMemory('sys:docsign', `docsign.req.${(await newestOf(id)).docsignId}`))!.value as { state: string }).state;

describe('an agreement that has ended', () => {
  it('is not brought into force by a late signature, and its signing request is closed', async () => {
    const id = await n.make();
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    await n.signIn(id, `alice@${n.nodeId}`);
    await n.signIn(id, n.opGhii);
    n.mails.length = 0;
    expect((await n.op('POST', `${A}/${id}/end`, { choice: 'delete' })).status).toBe(200);
    expect((await n.op('GET', `${A}/${id}`)).body.data.status).toBe('ended');
    expect((await newestOf(id)).status).toBe('sent');
    expect(await events(id)).not.toContain('in-force');
    expect(n.mails.map(m => m.subject)).toEqual(['The data processing agreement ended']);
    expect(await requestState(id)).toBe('cancelled');
  });

  it('takes no signed copy and no decision on one', async () => {
    const id = await n.make();
    await n.op('POST', `${A}/${id}/send`);
    await n.storage.createStorageFile({ ownerGaii: `alice@${n.nodeId}`, key: 'copy.png', data: Buffer.from('scan'), size: 4, mimeType: 'image/png', visibility: 'private', tags: [], createdAt: new Date().toISOString() } as never);
    expect((await n.alice('POST', `${A}/${id}/signed-copy`, { storage_key: 'copy.png', kind: 'scan' })).status).toBe(200);
    await n.op('POST', `${A}/${id}/end`, {});
    const yes = await n.op('POST', `${A}/${id}/confirm`, { accept: true });
    expect([yes.status, yes.body.error?.code]).toEqual([409, 'ENDED']);
    const copy = await n.alice('POST', `${A}/${id}/signed-copy`, { storage_key: 'copy.png', kind: 'scan' });
    expect([copy.status, copy.body.error?.code]).toEqual([409, 'ENDED']);
    expect((await newestOf(id)).signatures).toEqual([]);
  });

  it('takes no draft change and no announcement, over REST and the MCP tool', async () => {
    const id = await changed();
    expect((await n.op('POST', `${A}/${id}/end`, {})).status).toBe(200);
    n.mails.length = 0;
    const patch = await n.op('PATCH', `${A}/${id}`, { annexes: { IV: { subprocessors: [] } } });
    expect([patch.status, patch.body.error?.code]).toEqual([409, 'ENDED']);
    const notice = await n.op('POST', `${A}/${id}/notice`);
    expect([notice.status, notice.body.error?.code]).toEqual([409, 'ENDED']);
    const tool = await n.tool('aimeat_compliance_agreement', { action: 'notice', id });
    expect(tool.isError).toBe(true);
    expect(tool.text).toContain('ENDED');
    expect((await newestOf(id)).status).toBe('draft');
    expect(n.mails).toEqual([]);
  });

  it('still records the deletion, and a breach of the data it held', async () => {
    const id = await n.inForce();
    await n.op('POST', `${A}/${id}/end`, {});
    const b = await n.op('POST', `${A}/breach-notice`, { agreements: [id], title: 'Log open', discovered_at: new Date().toISOString(), summary: 'A log was open.' });
    expect(b.body.data.results[0]).toMatchObject({ id, sent: true });
    expect((await n.op('POST', `${A}/${id}/deletion-done`, {})).status).toBe(200);
    expect(await events(id)).toEqual(expect.arrayContaining(['ended', 'breach-notice', 'deletion-done']));
  });
});

describe('a change whose objection period has ended', () => {
  const lapse = (id: string) => n.rewrite(id, a => ({ ...a, versions: a.versions.map(v => (v.notice ? { ...v, notice: { ...v.notice, objectionUntil: new Date(Date.now() - 60_000).toISOString() } } : v)) }));

  it('is in force for every reader before the hourly pass has written it', async () => {
    const id = await changed();
    expect((await n.op('POST', `${A}/${id}/notice`)).status).toBe(200);
    await lapse(id);
    const summary = (await n.op('GET', A)).body.data.items.find((i: { id: string }) => i.id === id);
    expect(summary).toMatchObject({ status: 'signed', version_in_force: 2, newest_status: 'signed' });
    const next = await n.op('POST', `${A}/${id}/versions`);
    expect([next.status, next.body.error?.code]).toEqual([200, undefined]);
    expect((await n.stored(id)).versions.map(v => v.status)).toEqual(['superseded', 'signed', 'draft']);
    // The write that recorded it also told it, since the hourly pass finds nothing left to tell.
    expect(n.mails.filter(m => m.subject === 'The data processing agreement is in force')).toHaveLength(1);
  });

  it('is written and told once by the hourly pass, and takes no late objection', async () => {
    const id = await changed();
    await n.op('POST', `${A}/${id}/notice`);
    await lapse(id);
    n.mails.length = 0;
    const late = await n.alice('POST', `${A}/${id}/object`, { reason: 'No.' });
    expect([late.status, late.body.error?.code]).toEqual([409, 'PERIOD_ENDED']);
    await Promise.all([sweepAgreements(n.deps), sweepAgreements(n.deps)]);
    expect((await newestOf(id)).status).toBe('signed');
    expect(n.mails.filter(m => m.to === 'alice@example.test' && m.subject === 'The data processing agreement is in force')).toHaveLength(1);
  });
});

describe('a notice that reached nobody', () => {
  const silent = () => n.counterparty({ account: undefined });
  const breach = (over: Record<string, unknown>) => n.op('POST', `${A}/breach-notice`, { title: 'Log open', discovered_at: new Date(Date.now() - 3 * DAY).toISOString(), summary: 'A log was open.', ...over });
  const gapsOf = async (kind: string) => ((await n.op('GET', `${A}/gaps`)).body.data.gaps as { kind: string; agreement?: string; agreements?: string[]; detail: string }[]).filter(g => g.kind === kind);

  it('of a breach is not called sent, and the history says so', async () => {
    const id = await n.inForce({ counterparty: n.counterparty() });
    await n.rewrite(id, a => ({ ...a, counterparty: { ...a.counterparty, account: undefined } }));
    n.mailWorks.value = false;
    const r = await breach({ agreements: [id] });
    expect(r.body.data.results[0]).toMatchObject({ id, sent: false });
    expect(r.body.data.results[0].reason).toBeTruthy();
    expect(await events(id)).not.toContain('breach-notice');
    expect(await events(id)).toContain('breach-notice-undelivered');
    n.mailWorks.value = true;
    expect((await breach({ agreements: [id] })).body.data.results[0]).toMatchObject({ id, sent: true });
    expect(await events(id)).toContain('breach-notice');
  });

  it('names the agreements it did not handle', async () => {
    const id = await n.inForce();
    const ids = [id, id, ...Array.from({ length: 205 }, (_, i) => `dpa-${String(i).padStart(12, '0')}`)];
    const r = await breach({ agreements: ids });
    expect(r.body.data.results.filter((x: { id: string }) => x.id === id)).toHaveLength(1);
    expect(r.body.data.not_handled).toEqual(ids.slice(-6));
  });

  it('of an announced change does not let the period run out until it is sent again', async () => {
    const id = await changed();
    await n.rewrite(id, a => ({ ...a, counterparty: { ...a.counterparty, account: undefined } }));
    n.mailWorks.value = false;
    const first = await n.op('POST', `${A}/${id}/notice`);
    expect(first.status).toBe(200);
    expect(first.body.data.told).toMatchObject({ counterpartyEmail: false, counterpartyBell: false });
    await n.rewrite(id, a => ({ ...a, versions: a.versions.map(v => (v.notice ? { ...v, notice: { ...v.notice, objectionUntil: new Date(Date.now() - 60_000).toISOString() } } : v)) }));
    await sweepAgreements(n.deps);
    expect((await newestOf(id)).status).toBe('sent');
    expect((await gapsOf('agreement-notice-undelivered')).map(g => g.agreement)).toContain(id);

    n.mailWorks.value = true;
    const again = await n.op('POST', `${A}/${id}/notice`);
    expect(again.status).toBe(200);
    const v = await newestOf(id);
    expect(v.notice!.delivered).toBe(true);
    expect(Date.parse(v.notice!.objectionUntil)).toBeGreaterThan(Date.now() + 29 * DAY);
    expect((await gapsOf('agreement-notice-undelivered')).map(g => g.agreement)).not.toContain(id);
    // A change that was delivered is announced once.
    const third = await n.op('POST', `${A}/${id}/notice`);
    expect([third.status, third.body.error?.code]).toEqual([409, 'NOT_A_DRAFT']);
  });

  it('can be recorded as delivered another way, over the MCP tool too', async () => {
    const id = await changed();
    await n.rewrite(id, a => ({ ...a, counterparty: { ...a.counterparty, account: undefined } }));
    n.mailWorks.value = false;
    await n.op('POST', `${A}/${id}/notice`);
    const r = await n.tool('aimeat_compliance_agreement', { action: 'notice', id, input: { delivered_by: 'Registered letter, 24 December' } });
    expect(r.isError, r.text).toBe(false);
    expect((await newestOf(id)).notice!.delivered).toBe(true);
    expect((await n.stored(id)).history.at(-1)).toMatchObject({ event: 'notice-delivered', detail: expect.stringContaining('Registered letter') });
  });

  it('is refused when nobody could be reached', async () => {
    const id = await changed();
    await n.rewrite(id, a => ({ ...a, counterparty: { name: a.counterparty.name } }));
    const r = await n.op('POST', `${A}/${id}/notice`);
    expect([r.status, r.body.error?.code]).toEqual([400, 'NO_RECIPIENT']);
    expect((await newestOf(id)).status).toBe('draft');
  });

  it('of a breach to one customer leaves the others on the list, each by its own hours', async () => {
    const told = await n.inForce();
    const forgotten = await n.inForce();
    const spared = await n.inForce({ counterparty: silent() }).catch(() => null);
    expect(spared).toBeNull(); // no account: the fixture signs only for accounts
    const stamp = { changedBy: 'opal', changedAt: new Date().toISOString() };
    const discoveredAt = new Date(Date.now() - 2 * DAY).toISOString();
    await writeDoc(n.storage, n.nodeId, 'breaches', { kind: 'node' }, { items: [
      { id: 'br-1', title: 'Log open', discoveredAt, status: 'open', riskToPeople: 'risk', ...stamp },
      { id: 'br-2', title: 'Lost disk', discoveredAt, status: 'open', riskToPeople: 'risk', ...stamp },
    ] } as never, 'opal');
    await breach({ agreements: [told], breach_id: 'br-1', discovered_at: discoveredAt });
    const byBreach = async () => Object.fromEntries((await gapsOf('breach-notice-overdue')).map(g => [/"([^"]+)"/.exec(g.detail)![1], g.agreements ?? []]));
    let gaps = await byBreach();
    expect(gaps['Log open']).toContain(forgotten);
    expect(gaps['Log open']).not.toContain(told);
    expect(gaps['Lost disk']).toEqual(expect.arrayContaining([told, forgotten]));
    // The operator says that a breach does not touch an agreement: nobody is told, and it leaves the list.
    n.mails.length = 0;
    const r = await breach({ agreements: [forgotten], breach_id: 'br-1', not_affected: true, summary: 'Their data is on another server.' });
    expect(r.body.data.results[0]).toMatchObject({ id: forgotten, sent: false, not_affected: true });
    expect(n.mails).toEqual([]);
    gaps = await byBreach();
    expect(gaps['Log open'] ?? []).not.toContain(forgotten);
    expect(gaps['Lost disk']).toContain(forgotten);
  });
});

describe('a step made twice', () => {
  it('an objection is stored and told once', async () => {
    const id = await changed();
    await n.op('POST', `${A}/${id}/notice`);
    const before = await n.bells(n.opGhii, 'agreement_objection');
    expect((await n.alice('POST', `${A}/${id}/object`, { reason: 'Not Germany.' })).status).toBe(200);
    const again = await n.alice('POST', `${A}/${id}/object`, { reason: 'Something else entirely.' });
    expect(again.status).toBe(200);
    expect(again.body.data.versions.at(-1).notice.objection).toBe('Not Germany.');
    expect(await n.bells(n.opGhii, 'agreement_objection')).toBe(before + 1);
  });

  it('two reads after the last signature send one mail that the agreement is in force', async () => {
    const id = await n.make();
    await n.op('POST', `${A}/${id}/send`);
    await n.signIn(id, `alice@${n.nodeId}`);
    await n.signIn(id, n.opGhii);
    n.mails.length = 0;
    const a = await n.stored(id);
    await Promise.all([syncDocsign(n.deps, a), syncDocsign(n.deps, a)]);
    expect((await newestOf(id)).status).toBe('signed');
    expect(n.mails.filter(m => m.to === 'alice@example.test')).toHaveLength(1);
    expect(n.mails[0]!.attachments).toHaveLength(1);
  });

  it('two sends at once make one request and one mail, and the other call is refused', async () => {
    const id = await n.make();
    // The PDF of each call is stored only when both calls have come that far, or one of them never does.
    const store = n.storage.createStorageFile.bind(n.storage);
    let arrived = 0;
    let open = (): void => undefined;
    const both2 = new Promise<void>(r => { open = r; });
    n.storage.createStorageFile = async (f) => {
      if (++arrived === 2) open();
      await Promise.race([both2, new Promise(r => setTimeout(r, 1_000))]);
      return store(f);
    };
    const both = await Promise.all([n.op('POST', `${A}/${id}/send`), n.op('POST', `${A}/${id}/send`)])
      .finally(() => { n.storage.createStorageFile = store; });
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    expect(n.mails).toHaveLength(1);
    const requests = await n.storage.listAllMemory({ ownerPrefix: 'sys:docsign', prefix: 'docsign.req.', limit: 500 });
    expect(requests.items.filter(r => JSON.stringify(r.value).includes(id))).toHaveLength(1);
  });

  it('a draft being sent takes no change, and a send that stopped half way is sent again later', async () => {
    const id = await n.make();
    await n.rewrite(id, a => ({ ...a, versions: a.versions.map(v => ({ ...v, sending: { id: 'x', at: new Date().toISOString() } })) }));
    const patch = await n.op('PATCH', `${A}/${id}`, { subject: 'Another' });
    expect([patch.status, patch.body.error?.code]).toEqual([409, 'SENDING']);
    await n.rewrite(id, a => ({ ...a, versions: a.versions.map(v => ({ ...v, sending: { id: 'x', at: new Date(Date.now() - DAY).toISOString() } })) }));
    expect((await n.op('PATCH', `${A}/${id}`, { subject: 'Another' })).body.data.subject).toBe('Another');
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
  });
});

describe('the party of the version in force, while a draft names another', () => {
  const swapped = async () => {
    const id = await n.inForce();
    await n.op('POST', `${A}/${id}/versions`);
    expect((await n.op('PATCH', `${A}/${id}`, { counterparty: { name: 'Carol Oy', contactEmail: 'carol@example.test', signerName: 'Carol Example' } })).status).toBe(200);
    n.mails.length = 0;
    return id;
  };

  it('is told of a breach', async () => {
    const id = await swapped();
    const r = await n.op('POST', `${A}/breach-notice`, { agreements: [id], title: 'Lost laptop', discovered_at: new Date().toISOString(), summary: 'A laptop was lost.' });
    expect(r.body.data.results[0].sent).toBe(true);
    expect(n.mails.map(m => m.to)).toEqual(['alice@example.test']);
  });

  it('is told that the agreement ended, and that the data was deleted', async () => {
    const id = await swapped();
    expect((await n.op('POST', `${A}/${id}/end`, { choice: 'delete' })).status).toBe(200);
    expect(n.mails.map(m => m.to)).toEqual(['alice@example.test']);
    expect((await n.op('POST', `${A}/${id}/deletion-done`, {})).status).toBe(200);
    expect(n.mails.map(m => m.to)).toEqual(['alice@example.test', 'alice@example.test']);
  });

  it('an agreement with nothing in force tells the party it names now', async () => {
    const id = await n.make({ counterparty: n.counterparty({ name: 'Carol Oy', account: undefined, contactEmail: 'carol@example.test' }) });
    // Sent and not signed; one that was never sent is told to nobody (item 52.2, agreements-counterparty.test.ts).
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    n.mails.length = 0;
    expect((await n.op('POST', `${A}/${id}/end`, { choice: 'delete' })).status).toBe(200);
    expect(n.mails.map(m => m.to)).toEqual(['carol@example.test']);
  });
});

describe('the contact e-mail after a notice that reached nobody', () => {
  const typo = () => n.counterparty({ account: undefined, contactEmail: 'typo@example.test' });
  const right = () => ({ counterparty: { ...typo(), contactEmail: 'right@example.test' } });
  /** Version 1 in force with an address nobody reads. */
  const inForceAtTypo = async () => {
    const id = await n.make({ counterparty: typo() });
    await n.op('POST', `${A}/${id}/send`);
    await n.rewrite(id, a => ({ ...a, versions: a.versions.map(v => ({ ...v, status: 'signed' as const, signedAt: v.sentAt, effectiveFrom: v.sentAt })) }));
    return id;
  };
  const breach = (id: string) => n.op('POST', `${A}/breach-notice`, { agreements: [id], title: 'Lost laptop', discovered_at: new Date().toISOString(), summary: 'A laptop was lost.' });

  it('is corrected on an announced change, which is then announced to the right address', async () => {
    const id = await inForceAtTypo();
    expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
    expect((await n.op('PATCH', `${A}/${id}`, { annexes: { IV: { subprocessors: [HETZNER] } } })).status).toBe(200);
    n.mailWorks.value = false;
    expect((await n.op('POST', `${A}/${id}/notice`)).body.data.delivered).toBe(false);
    n.mailWorks.value = true;
    const texts = async () => Promise.all([1, 2].map(async v => (await n.op('GET', `${A}/${id}/document?version=${v}&format=text`)).text));
    const before = await texts();
    n.mails.length = 0;
    const r = await n.op('PATCH', `${A}/${id}`, right());
    expect([r.status, r.body.data.counterparty.contactEmail]).toEqual([200, 'right@example.test']);
    expect(await texts()).toEqual(before);
    const a = await n.stored(id);
    expect(a.history.at(-1)).toMatchObject({ event: 'contact-corrected', detail: expect.stringContaining('typo@example.test') });
    expect(a.versions.map(v => [v.status, v.terms!.counterparty.contactEmail])).toEqual([['signed', 'typo@example.test'], ['sent', 'typo@example.test']]);
    expect((await n.op('POST', `${A}/${id}/notice`)).body.data.delivered).toBe(true);
    // The version in force has the same party, so a breach goes to the corrected address too.
    expect((await breach(id)).body.data.results[0].sent).toBe(true);
    expect(n.mails.map(m => m.to)).toEqual(['right@example.test', 'right@example.test']);
  });

  it('is corrected on an agreement in force after a breach notice, also while a draft is open', async () => {
    for (const draft of [false, true]) {
      const id = await inForceAtTypo();
      if (draft) expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
      n.mailWorks.value = false;
      expect((await breach(id)).body.data.results[0].sent).toBe(false);
      n.mailWorks.value = true;
      n.mails.length = 0;
      expect((await n.op('PATCH', `${A}/${id}`, right())).status).toBe(200);
      expect((await breach(id)).body.data.results[0].sent).toBe(true);
      expect(n.mails.map(m => m.to)).toEqual(['right@example.test']);
    }
  });

  it('is corrected with every notice delivered, on REST and the MCP tool, and the history says so (item 52.5)', async () => {
    const id = await inForceAtTypo();
    const text = (await n.op('GET', `${A}/${id}/document?format=text`)).text;
    const r = await n.op('PATCH', `${A}/${id}`, right());
    expect([r.status, r.body.data.counterparty.contactEmail]).toEqual([200, 'right@example.test']);
    expect((await n.op('GET', `${A}/${id}/document?format=text`)).text).toBe(text);
    const tool = await n.tool('aimeat_compliance_agreement', { action: 'update', id, input: { counterparty: { name: 'Alice Oy', contactEmail: 'third@example.test' } } });
    expect(tool.isError).toBe(false);
    const a = await n.stored(id);
    expect(a.history.filter(h => h.event === 'contact-corrected').map(h => h.detail)).toEqual([
      expect.stringContaining('right@example.test in place of typo@example.test'), expect.stringContaining('third@example.test in place of right@example.test'),
    ]);
    // The other fields of the party stay, though the tool named only two.
    expect(a.counterparty).toMatchObject({ signerName: 'Alice Example', contactEmail: 'third@example.test' });
    n.mails.length = 0;
    expect((await n.op('POST', `${A}/${id}/end`, {})).status).toBe(200);
    expect(n.mails.map(m => m.to)).toEqual(['third@example.test']);
    // An ended agreement takes no change.
    const late = await n.op('PATCH', `${A}/${id}`, right());
    expect([late.status, late.body.error?.code]).toEqual([409, 'ENDED']);
    expect((await n.stored(id)).counterparty.contactEmail).toBe('third@example.test');
  });

  it('is corrected on a draft without writing its annexes again (item 52.5)', async () => {
    const id = await n.make({ counterparty: typo() });
    const mine = { area: 'physical', text: 'The servers stand in a locked room.', source: 'human' };
    expect((await n.op('PATCH', `${A}/${id}`, { annexes: { III: { measures: [mine] } } })).status).toBe(200);
    expect((await n.op('PATCH', `${A}/${id}`, right())).status).toBe(200);
    const v = (await n.stored(id)).versions[0]!;
    expect(v.annexes.III.measures).toContainEqual(mine);
    expect(v.annexes.I.controller).toMatchObject({ name: 'Alice Oy', contactEmail: 'right@example.test' });
    n.mails.length = 0;
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    expect(n.mails.map(m => m.to)).toEqual(['right@example.test']);
  });

  it('nothing else changes with it', async () => {
    const id = await inForceAtTypo();
    const refused = async (body: unknown) => {
      const r = await n.op('PATCH', `${A}/${id}`, body);
      expect([r.status, r.body.error?.code]).toEqual([409, 'NOT_A_DRAFT']);
    };
    n.mailWorks.value = false;
    await breach(id);
    await refused({ counterparty: { ...right().counterparty, name: 'Carol Oy' } });
    await refused({ ...right(), subject: 'Another' });
    expect((await n.stored(id)).counterparty.contactEmail).toBe('typo@example.test');
  });
});
