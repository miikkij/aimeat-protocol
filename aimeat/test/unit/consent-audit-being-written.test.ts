/**
 * @file test/unit/consent-audit-being-written.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A consent-audit entry while the write buffer stores it: the audit trail and the owner's
 *   export show it once at every moment, waiting, being written or stored. An entry left the queue before
 *   it was stored, so a read in that time did not show it. The storage keeps the entry's own id, and an
 *   entry stored a second time stays one row. Both providers when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/consent-audit-being-written.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders, people, holdFirst, type TestStorage } from './erasure-test-kit.js';
import { bufferConsentAudit, flushConsentAudit, initConsentAuditBuffer, getPendingConsentAudit } from '../../src/services/consent-audit/audit-buffer.js';
import { consentAuditOf } from '../../src/services/consent/consent-read.js';
import type { ConsentAuditEntry, Storage } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('consent-audit-being-written');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const entry = (ownerGaii: string, memoryKey: string, at = Date.now()): ConsentAuditEntry => ({
  id: randomUUID(), consentId: 'none', ownerGaii, accessorGaii: 'reader#carol@elsewhere', memoryKey,
  action: 'read', timestamp: new Date(at).toISOString(), allowed: false,
});
const keysOf = async (s: Storage, holder: string) => (await consentAuditOf(s, [holder])).map(e => e.memoryKey);

describe.each(names)('a consent-audit entry that is being written, %s', (provider) => {
  it('is in the audit trail once while the write runs, and once after it', async () => {
    const s: TestStorage = storageOf(provider);
    const p = await people(s);
    initConsentAuditBuffer(s);
    await flushConsentAudit();
    const at = Date.now();
    bufferConsentAudit(entry(p.aliceGhii, 'notes.first', at - 2000));
    bufferConsentAudit(entry(p.aliceGhii, 'notes.second', at - 1000));
    // The first write has begun and has not reached the storage; the second waits behind it.
    const held = holdFirst(s, 'addConsentAuditEntry', 'before');
    const flushing = flushConsentAudit();
    await held.began;
    bufferConsentAudit(entry(p.aliceGhii, 'notes.third', at));

    expect(await keysOf(s, p.aliceGhii)).toEqual(['notes.third', 'notes.second', 'notes.first']);

    held.release();
    await flushing;
    held.restore();
    expect(await keysOf(s, p.aliceGhii)).toEqual(['notes.third', 'notes.second', 'notes.first']);
    await flushConsentAudit();
    expect(getPendingConsentAudit(p.aliceGhii)).toEqual([]);
    expect(await keysOf(s, p.aliceGhii)).toEqual(['notes.third', 'notes.second', 'notes.first']);
  });

  it('is shown once when it is stored between the two reads of the trail', async () => {
    const s = storageOf(provider);
    const p = await people(s);
    initConsentAuditBuffer(s);
    await flushConsentAudit();
    bufferConsentAudit(entry(p.aliceGhii, 'notes.crossing'));
    const list = s.listConsentAudit.bind(s);
    // The entry is stored just before the storage answers the read.
    s.listConsentAudit = async (...args) => { await flushConsentAudit(); return list(...args); };
    try {
      expect(await keysOf(s, p.aliceGhii)).toEqual(['notes.crossing']);
    } finally { s.listConsentAudit = list; }
    expect(await keysOf(s, p.aliceGhii)).toEqual(['notes.crossing']);
  });

  it('usage: a failed write is tried again and an entry that is stored already stays one row', async () => {
    const s = storageOf(provider);
    const p = await people(s);
    initConsentAuditBuffer(s);
    await flushConsentAudit();
    // The storage kept the row and its answer was lost, so the buffer tries the same entry again.
    const add = s.addConsentAuditEntry.bind(s);
    let lost = true;
    s.addConsentAuditEntry = async (e) => { const done = await add(e); if (lost) { lost = false; throw new Error('connection lost'); } return done; };
    try {
      bufferConsentAudit(entry(p.aliceGhii, 'notes.retried', Date.now() - 1000));
      bufferConsentAudit(entry(p.aliceGhii, 'notes.behind'));
      await flushConsentAudit();
      expect(await keysOf(s, p.aliceGhii)).toEqual(['notes.retried', 'notes.behind'].reverse());
      await flushConsentAudit();
    } finally { s.addConsentAuditEntry = add; }
    expect(getPendingConsentAudit(p.aliceGhii)).toEqual([]);
    const stored = await s.listConsentAudit(p.aliceGhii);
    expect(stored.map(e => e.memoryKey)).toEqual(['notes.behind', 'notes.retried']);
    // Another reader's filter still works on what is stored.
    expect(await s.listConsentAudit(p.aliceGhii, { accessorGaii: 'someone#else@elsewhere' })).toEqual([]);
  });
});
