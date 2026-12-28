/**
 * @file consent-audit-buffer.test.ts
 * @description Unit tests for the off-request-path consent-audit buffer: entries are queued
 *   in memory (no synchronous storage write), flushed in batches, retried on failure, exposed
 *   to the audit endpoint as pending, and bounded so a wedged DB can't grow memory unbounded.
 * @version-history
 *   2026-12-28 -- An entry the storage refuses for its content (security review portion 86).
 *   v1.0.0 -- 2026-06-21 -- Initial coverage for the buffered consent-audit writer.
 */
import { describe, it, expect } from 'vitest';
import type { Storage, ConsentAuditEntry } from '../../src/storage/interface.js';
import {
  initConsentAuditBuffer,
  bufferConsentAudit,
  flushConsentAudit,
  getPendingConsentAudit,
  pendingConsentAuditCount,
} from '../../src/services/consent-audit/audit-buffer.js';

function entry(owner: string, over: Partial<ConsentAuditEntry> = {}): ConsentAuditEntry {
  return {
    id: Math.random().toString(36).slice(2),
    consentId: 'none',
    ownerGaii: owner,
    accessorGaii: 'b#o@n',
    memoryKey: 'k',
    action: 'read',
    timestamp: new Date().toISOString(),
    allowed: false,
    ...over,
  };
}

function makeStorage(failFirst = 0): { storage: Storage; written: ConsentAuditEntry[]; calls: () => number } {
  const written: ConsentAuditEntry[] = [];
  let n = 0;
  const storage = {
    async addConsentAuditEntry(e: ConsentAuditEntry) {
      n++;
      if (n <= failFirst) throw new Error('boom');
      written.push(e);
      return e;
    },
  } as unknown as Storage;
  return { storage, written, calls: () => n };
}

describe('consent-audit-buffer', () => {
  it('queues entries without writing, then flushes them all', async () => {
    const { storage, written } = makeStorage();
    initConsentAuditBuffer(storage);
    const owner = `o#x@n-${Date.now()}-a`;

    bufferConsentAudit(entry(owner));
    bufferConsentAudit(entry(owner));
    expect(written.length).toBe(0);           // nothing written synchronously
    expect(pendingConsentAuditCount()).toBeGreaterThanOrEqual(2);

    await flushConsentAudit();
    expect(written.filter(e => e.ownerGaii === owner).length).toBe(2);
  });

  it('exposes pending entries to the audit endpoint, filtered by owner', async () => {
    const { storage } = makeStorage();
    initConsentAuditBuffer(storage);
    const owner = `o#x@n-${Date.now()}-b`;
    bufferConsentAudit(entry(owner, { memoryKey: 'mine' }));
    bufferConsentAudit(entry(`someone#else@n-${Date.now()}`, { memoryKey: 'theirs' }));

    const mine = getPendingConsentAudit(owner);
    expect(mine.every(e => e.ownerGaii === owner)).toBe(true);
    expect(mine.some(e => e.memoryKey === 'mine')).toBe(true);
    expect(mine.some(e => e.memoryKey === 'theirs')).toBe(false);
    await flushConsentAudit();
  });

  it('retries failed writes on the next flush (does not lose audit entries)', async () => {
    const { storage, written } = makeStorage(/* failFirst */ 1);
    initConsentAuditBuffer(storage);
    const owner = `o#x@n-${Date.now()}-c`;
    bufferConsentAudit(entry(owner, { memoryKey: 'retryme' }));

    await flushConsentAudit(); // first attempt throws → entry returned to queue
    expect(written.some(e => e.memoryKey === 'retryme')).toBe(false);

    await flushConsentAudit(); // second attempt succeeds
    expect(written.some(e => e.memoryKey === 'retryme')).toBe(true);
  });
});

// Red before an entry the storage can never take left the queue: it was written again on every flush.
describe('consent-audit-buffer, an entry the storage refuses for its content', () => {
  /** A storage that refuses one memory key with `code`, as a database refuses a value a column does not take. */
  function refusing(memoryKey: string, code: string): { storage: Storage; written: string[]; tries: () => number } {
    const written: string[] = [];
    let tries = 0;
    const storage = {
      async addConsentAuditEntry(e: ConsentAuditEntry) {
        if (e.memoryKey === memoryKey) { tries++; throw Object.assign(new Error('refused'), { code }); }
        written.push(e.memoryKey);
        return e;
      },
    } as unknown as Storage;
    return { storage, written, tries: () => tries };
  }

  it.each(['22021', '54000', 'SQLITE_TOOBIG'])('drops it after one try and writes the others (%s)', async (code) => {
    const { storage, written, tries } = refusing('never', code);
    initConsentAuditBuffer(storage);
    await flushConsentAudit();
    written.length = 0;
    const owner = `o#x@n-${Date.now()}-refused-${code}`;
    bufferConsentAudit(entry(owner, { memoryKey: 'never' }));
    bufferConsentAudit(entry(owner, { memoryKey: 'notes.a' }));
    await flushConsentAudit();
    await flushConsentAudit();
    expect(tries()).toBe(1);
    expect(written).toEqual(['notes.a']);
    expect(getPendingConsentAudit(owner)).toEqual([]);
  });

  it('USE KEPT: an entry refused for a lost connection waits and is written later', async () => {
    const owner = `o#x@n-${Date.now()}-later`;
    initConsentAuditBuffer(refusing('notes.a', '08006').storage);
    bufferConsentAudit(entry(owner, { memoryKey: 'notes.a' }));
    await flushConsentAudit();
    expect(getPendingConsentAudit(owner)).toHaveLength(1);
    const { storage, written } = makeStorage();
    initConsentAuditBuffer(storage);
    await flushConsentAudit();
    expect(written.filter(e => e.ownerGaii === owner)).toHaveLength(1);
  });
});

// Security review F-7a21496b63: denied reads from one accessor filled the node-wide queue while
// storage was slow, and the oldest entries of every owner were dropped, grants and revokes included.
// Red before the full queue dropped only denials, the heaviest accessor's newest first.
describe('consent-audit-buffer, full queue', () => {
  const CAP = 10_000; // MAX_QUEUE in services/consent-audit/audit-buffer.ts

  it('drops denials only, the heaviest accessor\'s newest first, and keeps every grant and revoke', async () => {
    const { storage, written } = makeStorage();
    initConsentAuditBuffer(storage);
    await flushConsentAudit();
    const tag = `${Date.now()}-full`;
    const owner = `o#x@n-${tag}`, other = `p@n-${tag}`;
    const flooder = `flood#z@n-${tag}`, quiet = `quiet#w@n-${tag}`;
    bufferConsentAudit(entry(owner, { action: 'grant', allowed: true, accessorGaii: 'r@n', memoryKey: 'notes.*' }));
    bufferConsentAudit(entry(other, { accessorGaii: quiet, memoryKey: 'quiet.first' }));
    for (let i = 0; i < CAP; i++) bufferConsentAudit(entry(other, { accessorGaii: flooder, memoryKey: `flood.${i}` }));
    bufferConsentAudit(entry(owner, { action: 'revoke', allowed: true, accessorGaii: 'r@n', memoryKey: 'notes.*' }));

    expect(pendingConsentAuditCount()).toBe(CAP);
    expect(getPendingConsentAudit(owner).map(e => e.action)).toEqual(['grant', 'revoke']);
    expect(getPendingConsentAudit(other, { accessorGaii: quiet }).map(e => e.memoryKey)).toEqual(['quiet.first']);
    const flood = getPendingConsentAudit(other, { accessorGaii: flooder });
    expect(flood.length).toBe(CAP - 3);
    expect(flood[0]!.memoryKey).toBe('flood.0');
    expect(flood.some(e => e.memoryKey === `flood.${CAP - 1}`)).toBe(false);

    await flushConsentAudit();
    expect(written.filter(e => e.ownerGaii === owner).map(e => e.action)).toEqual(['grant', 'revoke']);
    expect(pendingConsentAuditCount()).toBe(0);
  });

  it('USE KEPT: below the limit a grant, a revoke and a denial are each written', async () => {
    const { storage, written } = makeStorage();
    initConsentAuditBuffer(storage);
    const owner = `o#x@n-${Date.now()}-kept`;
    bufferConsentAudit(entry(owner, { action: 'grant', allowed: true, memoryKey: 'notes.*' }));
    bufferConsentAudit(entry(owner, { memoryKey: 'notes.a' }));
    bufferConsentAudit(entry(owner, { action: 'revoke', allowed: true, memoryKey: 'notes.*' }));
    await flushConsentAudit();
    expect(written.filter(e => e.ownerGaii === owner).map(e => e.action)).toEqual(['grant', 'read', 'revoke']);
  });
});
