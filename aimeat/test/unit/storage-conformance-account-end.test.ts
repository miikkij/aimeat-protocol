/**
 * @file test/unit/storage-conformance-account-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The storage methods that take back what was written for an account beside its erasure, on
 *   both providers:
 *   - OutboundRepository: deleteOutboundMessage takes one log row, deleteOutboundRecordsOf the contacts
 *     (a removed one that kept its marks included) and the log rows of one account up to a time;
 *   - AiProvenanceRepository: pseudonymiseAiProvenance rewrites whose record it is, for the named
 *     records or those stored up to a time, matches the person as the erasure does, and leaves what the
 *     record says.
 *   Another account's rows, one whose name ends with the person's included, stay in every case. Each
 *   case runs on every configured provider and, where both run, requires the same answer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-account-end.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 51).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import type { AiProvenanceRecordRow } from '../../src/storage/interface.js';

requirePostgresWhenAsked('storage-conformance-account-end');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const EARLY = '2026-12-01T10:00:00.000Z', LINE = '2026-12-01T11:00:00.000Z', LATE = '2026-12-01T12:00:00.000Z';
/** Run on every provider, with names of its own, and require one answer. */
async function onEach<T>(fn: (s: TestStorage, tag: string) => Promise<T>): Promise<T> {
  const out: T[] = [];
  for (const n of names) out.push(await fn(storageOf(n), randomUUID().slice(0, 8)));
  for (const o of out.slice(1)) expect(o).toEqual(out[0]);
  return out[0]!;
}

describe('the outbound records of an account', () => {
  const contact = (ownerGhii: string, name: string, createdAt: string) => {
    const id = randomUUID();
    return { id, ownerGhii, name, email: `${id}@example.com`, emailHash: id, ghii: null, tags: [], links: [], relation: null, optedOut: false, optOutAt: null, optOutBy: null, optOutToken: id, bounceCount: 0, suppressedAt: null, notes: null, createdAt, updatedAt: createdAt };
  };
  const message = (ownerGhii: string, subject: string, createdAt: string, sentBy = ownerGhii) => ({
    id: randomUUID(), ownerGhii, organismId: null, companyId: null, sentBy, contactId: 'c', channel: 'email' as const, kind: 'transactional' as const,
    subject, templateId: null, status: 'sent' as const, error: null, invoiceId: null, createdAt,
  });
  const left = async (s: TestStorage, ghii: string) => [
    ...(await s.listOutboundContacts({ ownerGhii: ghii })).map((c) => c.name), ...(await s.listOutboundMessages({ ownerGhii: ghii })).map((m) => m.subject),
  ].sort();

  it('one log row is taken back by its id, once', async () => {
    expect(await onEach(async (s, t) => {
      const alice = `alice${t}@n.test`;
      const [a, b] = [message(alice, 'one', EARLY), message(alice, 'two', EARLY)];
      await s.createOutboundMessage(a); await s.createOutboundMessage(b);
      return [await s.deleteOutboundMessage(a.id), await s.deleteOutboundMessage(a.id), await left(s, alice)];
    })).toEqual([true, false, ['two']]);
  });

  it('the book goes up to the line, the marks of a removed contact included; later rows and other books stay', async () => {
    expect(await onEach(async (s, t) => {
      const alice = `alice${t}@n.test`, namesake = `x${alice}`, bob = `bob${t}@n.test`;
      const removed = contact(alice, 'removed', EARLY);
      for (const c of [contact(alice, 'early', EARLY), contact(alice, 'at the line', LINE), contact(alice, 'late', LATE), removed, contact(namesake, 'namesake', EARLY)]) await s.createOutboundContact(c);
      await s.markOutboundContactMailed(removed.id, EARLY);
      await s.removeOutboundContact(removed.id, removed.emailHash, EARLY);
      for (const m of [message(alice, 'early mail', EARLY), message(alice, 'late mail', LATE), message(namesake, 'namesake mail', EARLY), message(bob, 'sent by alice in bob\'s book', EARLY, alice)]) await s.createOutboundMessage(m);
      const n = await s.deleteOutboundRecordsOf(alice, LINE);
      return [n, await left(s, alice), await left(s, namesake), await left(s, bob), await s.findOutboundContactByToken(removed.optOutToken) === undefined, await s.deleteOutboundRecordsOf(alice, LINE)];
    })).toEqual([4, ['late', 'late mail'], ['namesake', 'namesake mail'], ['sent by alice in bob\'s book'], true, 0]);
  });
});

describe('the AI provenance of an erased person', () => {
  it('the named records, or those up to the line, take the pseudonym; the statement and everybody else\'s stay', async () => {
    expect(await onEach(async (s, t) => {
      const name = `alice${t}`, ghii = `${name}@n.test`, other = `x${ghii}`;
      const ids: Record<string, string> = {};
      const store = async (label: string, ownerGhii: string, principal: string, createdAt: string) => {
        ids[label] = randomUUID();
        await s.createAiProvenance({ id: ids[label], ownerGhii, principal, contentHash: null, generatedAt: createdAt, createdAt, record: { note: label } } as unknown as AiProvenanceRecordRow);
      };
      await store('own', ghii, ghii, EARLY);
      await store('agent', ghii, `writer#${ghii}`, EARLY);
      await store('app', ghii, `eco:notes#${ghii}`, LINE);
      await store('late', ghii, `writer#${ghii}`, LATE);
      await store('other', other, `writer#${other}`, EARLY);
      const read = async () => {
        const out: Record<string, unknown> = {};
        for (const [label, id] of Object.entries(ids)) {
          const r = (await s.getAiProvenance(id))!;
          out[label] = [r.ownerGhii.replace(t, ''), r.principal.replace(t, ''), (r.record as unknown as { note: string }).note];
        }
        return out;
      };
      const none = await s.pseudonymiseAiProvenance(name, [ghii], 'erased:0', { ids: [] });
      // An id that is somebody else's record is not theirs to rewrite.
      const named = await s.pseudonymiseAiProvenance(name, [ghii], 'erased:1', { ids: [ids.own!, ids.other!] });
      const upTo = await s.pseudonymiseAiProvenance(name, [ghii], 'erased:2', { storedUpTo: LINE });
      return [none, named, upTo, await read()];
    })).toEqual([0, 1, 2, {
      own: ['erased:1', 'erased:1', 'own'],
      agent: ['erased:2', 'erased:2', 'agent'],
      app: ['erased:2', 'erased:2', 'app'],
      late: ['alice@n.test', 'writer#alice@n.test', 'late'],
      other: ['xalice@n.test', 'writer#xalice@n.test', 'other'],
    }]);
  });
});
