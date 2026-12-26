/**
 * @file test/unit/agreements-counterparty.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the other party of a data processing agreement reads (services/compliance/
 *   agreements-counterparty.ts): what was sent to it, the state, what it did itself and the dates, on
 *   every read: the list, the agreement, the document, the answers of its own steps, the MCP tool and the
 *   mails. The operator's reads are unchanged (security review, item 52.2).
 *
 *   The field lists below are written out: a field added to the record, or to what the counterparty is
 *   answered, turns the first test red until somebody decides on it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agreements-counterparty.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item 52.2).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AgreementSchema, HistorySchema, NoticeSchema, ReviewSchema, SignatureSchema, VersionSchema } from '../../src/services/compliance/internal/agreements-schemas.js';
import { counterpartyAnswer, sentTo } from '../../src/services/compliance/internal/agreements-counterparty.js';
import type { Agreement } from '../../src/services/compliance/internal/agreements-schemas.js';
import { A, startAgreementsNode, type AgreementsNode } from './agreements-fixture.js';

let n: AgreementsNode;
beforeAll(async () => { n = await startAgreementsNode('agreements-counterparty'); }, 120_000);
afterAll(async () => { await n.stop(); });
beforeEach(() => { n.mails.length = 0; });

const read = async (id: string) => (await n.alice('GET', `${A}/${id}`)).body.data as Record<string, any>;
const mine = async () => (await n.alice('GET', `${A}/mine`)).body.data.items as Array<Record<string, any>>;
const SECRET = 'order-7741';

describe('the fields the counterparty reads', () => {
  it('are the listed ones, and every other field of the record stays with the node', async () => {
    const id = await n.inForce({ externalRef: SECRET, registerId: 'reg-hosting' });
    const alice = `alice@${n.nodeId}`;
    // Every optional field filled, so a field that would be answered is seen.
    await n.rewrite(id, (a) => ({
      ...a, endedAt: a.updatedAt, endReason: 'a private reason', deletion: { choice: 'delete', dueAt: a.updatedAt, doneAt: a.updatedAt, note: 'Volume wiped.' },
      versions: a.versions.map(v => ({
        ...v, noticeEmail: 'new@example.test', remindersSent: [a.updatedAt], copiesWaiting: 1, sending: { id: 'x', at: a.updatedAt }, terms: { language: a.language, product: a.product, subject: a.subject, counterparty: a.counterparty },
        notice: { sentAt: a.updatedAt, objectionUntil: a.updatedAt, objectedAt: a.updatedAt, objection: 'No.', delivered: true },
        review: { kind: 'scan' as const, storageKey: 'k', storageOwner: 'o', sha256: 'f'.repeat(64), copyKey: 'o:k', uploadedBy: `claude#${alice}`, uploadedAt: a.updatedAt, party: 'controller' as const,
          checks: [{ id: 'signature', ok: true, note: 'a note for the operator' }], verdict: 'pass' as const, level: 'scanned' as const, checkedBy: 'some-model', decidedBy: n.opGhii, decidedAt: a.updatedAt, decision: 'accepted' as const, reason: 'a remark' },
        signatures: [...v.signatures, { party: 'controller' as const, method: 'scan' as const, level: 'scanned' as const, signer: 'Alice Example', at: a.updatedAt, evidence: { sha256: 'f'.repeat(64), storageKey: 'k', copyKey: 'o:k', confirmedBy: n.opGhii } }],
      })),
    }));
    const stored = await n.stored(id);
    const seen = await read(id);
    const hidden = (shape: object, shown: object) => Object.keys(shape).filter(k => !(k in shown)).sort();
    expect(hidden(AgreementSchema.shape, seen)).toEqual(['counterpartyNamedAt', 'createdAt', 'endReason', 'externalRef', 'operatorAccount', 'registerId']);
    const v = seen.versions[0];
    expect(hidden(VersionSchema.shape, v)).toEqual(['createdAt', 'createdBy', 'noticeEmail', 'pdfKey', 'remindersSent', 'sending', 'sources', 'terms']);
    expect(hidden(ReviewSchema.shape, v.review)).toEqual(['checkedBy', 'copyKey', 'decidedBy', 'level', 'reason', 'storageKey', 'storageOwner', 'uploadedBy']);
    expect(v.review.checks).toEqual([{ id: 'signature', ok: true }]);
    expect(hidden(NoticeSchema.shape, v.notice)).toEqual([]);
    expect(hidden(SignatureSchema.shape, v.signatures[0])).toEqual([]);
    expect(v.signatures.at(-1).evidence).toEqual({ sha256: 'f'.repeat(64) });
    expect(hidden(HistorySchema.shape, seen.history.find((h: { detail?: string }) => h.detail))).toEqual(['ref']);
    // What the agreement says is all there, and nothing of the node's own.
    expect(v.annexes.II).toEqual(stored.versions[0]!.annexes.II);
    expect(v.annexes.III.measures.map((m: { text: string }) => m.text)).toEqual(stored.versions[0]!.annexes.III.measures.map(m => m.text));
    expect(Object.keys(v.annexes.III.measures[0]).sort()).toEqual(['area', 'text']);
    expect(v.annexes.I.controller.account).toBe(alice);
    expect(v.annexes.I.processor.account).toBeUndefined();
    expect(seen.counterparty).toMatchObject({ name: 'Alice Oy', account: alice, contactEmail: 'new@example.test' });
    expect(seen.deletion.note).toBe('Volume wiped.');
    const text = JSON.stringify(seen);
    for (const secret of [SECRET, 'reg-hosting', 'a private reason', 'a note for the operator', 'some-model', 'a remark', 'agreements/']) expect(text).not.toContain(secret);
    expect(JSON.stringify(await mine())).not.toContain(SECRET);
  });

  it('leave the operator\'s own read as it was', async () => {
    const id = await n.inForce({ externalRef: SECRET });
    const stored = await n.stored(id);
    const op = (await n.op('GET', `${A}/${id}`)).body.data;
    expect(op).toMatchObject(stored as never);
    expect(op.summary.external_ref).toBe(SECRET);
    const line = ((await n.op('GET', A)).body.data.items as Array<Record<string, unknown>>).find(x => x.id === id)!;
    expect(line.external_ref).toBe(SECRET);
  });
});

describe('a draft', () => {
  it('is not there for the counterparty until it is sent, on any read', async () => {
    const id = await n.make({ externalRef: SECRET });
    expect((await n.alice('GET', `${A}/${id}`)).status).toBe(404);
    expect((await n.alice('GET', `${A}/${id}/document`)).status).toBe(404);
    expect((await mine()).map(x => x.id)).not.toContain(id);
    expect((await n.op('GET', `${A}/${id}`)).body.data.status).toBe('draft');
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    expect((await read(id)).status).toBe('sent');
    expect((await n.alice('GET', `${A}/${id}/document`)).status).toBe(200);
    expect((await mine()).map(x => x.id)).toContain(id);
  });

  it('beside an agreement in force is not shown, neither its text nor that it exists', async () => {
    const id = await n.inForce();
    const before = await read(id);
    expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
    expect((await n.op('PATCH', `${A}/${id}`, { subject: 'A plan nobody has heard of', annexes: { IV: { subprocessors: [{ name: 'Dave Hosting', description: 'a plan' }] } } })).status).toBe(200);
    const seen = await read(id);
    expect(seen).toEqual(before);
    expect((await mine()).find(x => x.id === id)).toMatchObject({ newest_version: 1, newest_status: 'signed', status: 'signed', updated_at: before.updatedAt });
    expect((await n.alice('GET', `${A}/${id}/document?version=2`)).status).toBe(404);
    expect((await n.alice('GET', `${A}/${id}/document?format=text`)).text).not.toContain('Dave Hosting');
    // The operator reads both versions, and once the draft is announced or sent the counterparty does too.
    expect((await n.op('GET', `${A}/${id}`)).body.data.versions).toHaveLength(2);
    expect((await n.op('POST', `${A}/${id}/send`)).status).toBe(200);
    expect((await read(id)).versions.map((v: { n: number }) => v.n)).toEqual([1, 2]);
  });
});

describe('what the counterparty does', () => {
  it('answers its own objection and signed copy without the node\'s fields', async () => {
    const id = await n.inForce({ externalRef: SECRET });
    await n.op('POST', `${A}/${id}/versions`);
    await n.op('PATCH', `${A}/${id}`, { annexes: { IV: { subprocessors: [{ name: 'Erin Storage', country: 'Germany', description: 'backups' }] } } });
    expect((await n.op('POST', `${A}/${id}/notice`)).status).toBe(200);
    const objected = await n.alice('POST', `${A}/${id}/object`, { reason: 'Not Germany.' });
    expect(objected.status).toBe(200);
    expect(objected.body.data.versions[1].notice.objection).toBe('Not Germany.');
    expect(objected.text).not.toContain(SECRET);
    expect(objected.body.data.history.at(-1)).toMatchObject({ event: 'objection', detail: 'Not Germany.', by: `alice@${n.nodeId}` });
    expect(objected.body.data.history.find((h: { event: string }) => h.event === 'sent').by).toBe('operator');

    const other = await n.make();
    await n.op('POST', `${A}/${other}/send`);
    await n.storage.createStorageFile({ ownerGaii: `alice@${n.nodeId}`, key: 'copy.png', data: Buffer.from('scan'), size: 4, mimeType: 'image/png', visibility: 'private', tags: [], createdAt: new Date().toISOString() } as never);
    const copy = await n.alice('POST', `${A}/${other}/signed-copy`, { storage_key: 'copy.png', kind: 'scan' });
    expect(copy.status).toBe(200);
    expect(Object.keys(copy.body.data.review).sort()).toEqual(['checks', 'kind', 'party', 'sha256', 'uploadedAt', 'verdict']);
    expect(copy.body.data.review.checks.every((c: object) => !('note' in c))).toBe(true);
    // The operator decides with everything the check found.
    expect((await n.op('GET', `${A}/${other}`)).body.data.versions[0].review.checks[0].note).toBeTruthy();
    // A copy the operator sent in: the counterparty sees that one waits, not how its check went.
    const own = await n.stored(other);
    const asOperators = { ...own, versions: own.versions.map(v => ({ ...v, review: { ...v.review!, uploadedBy: n.opGhii } })) } as Agreement;
    const review = (counterpartyAnswer(sentTo(asOperators, `alice@${n.nodeId}`)!, `alice@${n.nodeId}`).versions as Array<{ review: object }>)[0]!.review;
    expect(Object.keys(review).sort()).toEqual(['kind', 'party', 'sha256', 'uploadedAt']);
  });

  it('reads of a breach what it was told: the title and the time, not the node\'s id nor its note on the hours', async () => {
    const id = await n.inForce();
    const at = new Date(Date.now() - 90 * 3_600_000).toISOString();
    expect((await n.op('POST', `${A}/breach-notice`, { agreements: [id], breach_id: 'br-17', title: 'Log open', discovered_at: at, summary: 'One log file.' })).status).toBe(200);
    const line = (await read(id)).history.find((h: { event: string }) => h.event === 'breach-notice');
    expect(line.detail).toBe(`Log open; discovered ${at}.`);
    expect((await n.stored(id)).history.at(-1)).toMatchObject({ ref: 'br-17' });
    expect((await n.op('GET', `${A}/${id}`)).text).toContain('later than the agreed');
  });
});

describe('the end of an agreement', () => {
  it('that was never sent is not told to the counterparty', async () => {
    const id = await n.make();
    const told = await n.op('POST', `${A}/${id}/end`, {});
    expect(told.body.data.told).toMatchObject({ counterpartyEmail: false, counterpartyBell: false, operatorBell: true });
    expect((await n.op('POST', `${A}/${id}/deletion-done`, { note: 'Nothing was kept.' })).status).toBe(200);
    expect(n.mails).toEqual([]);
    expect((await n.alice('GET', `${A}/${id}`)).status).toBe(404);
  });

  it('that was sent is told as before', async () => {
    const id = await n.make();
    await n.op('POST', `${A}/${id}/send`);
    n.mails.length = 0;
    expect((await n.op('POST', `${A}/${id}/end`, {})).body.data.told.counterpartyEmail).toBe(true);
    expect(n.mails[0]!.text).toContain(`${id} v1`);
    expect((await read(id)).status).toBe('ended');
  });
});
