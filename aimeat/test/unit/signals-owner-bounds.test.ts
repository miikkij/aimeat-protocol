/**
 * @file test/unit/signals-owner-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signal streams of one owner beside those of every other owner, and the limits of
 *   the public hit (security review portion 37): another account's rows hide nothing, the 200 streams
 *   hold when requests arrive together, a deleted stream leaves no month behind, a full day costs one
 *   write a minute, a recipient of a real message keeps a place in the report, and a visitor who asked
 *   not to be followed counts in the total only. On SQLite and, when DATABASE_URL is set, on
 *   PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/signals-owner-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { MAX_HITS_PER_STREAM_PER_DAY, MAX_STREAMS_PER_OWNER, MAX_SUBJECTS_PER_MONTH, dayOf, emptyDay, emptyMonth, monthKey, monthOf, streamKey } from '../../src/models/signal-schemas.js';
import { deleteStream, listStreams, readReport, recordHit, saveStream } from '../../src/services/signals/signal-service.js';
import { resetFullDays } from '../../src/services/signals/full-days.js';
import { subjectCode } from '../../src/services/signals/subject-code.js';

requirePostgresWhenAsked('signals-owner-bounds');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const BROWSER = 'Mozilla/5.0 (Windows NT 10.0) Chrome/128.0 Safari/537.36';
const now = () => new Date().toISOString();
const thisMonth = () => monthOf(now());
/** An owner and a stream id nobody else in this file uses; the PostgreSQL database is shared. */
const fresh = () => { const id = randomUUID().slice(0, 8); return { owner: `alice${id}@n.test`, stream: `news-${id}` }; };

const put = (s: TestStorage, ownerGaii: string, key: string, value: unknown) => s.setMemory({
  key, ownerGaii, value: value as Record<string, unknown>, visibility: 'owner', tags: [], ttlHours: null,
  version: 1, createdAt: now(), updatedAt: now(),
} as Parameters<TestStorage['setMemory']>[0]);
const streamOf = (ownerGhii: string, streamId: string) => ({
  streamId, ownerGhii, label: streamId, channel: 'email', perSubject: true, enabled: true, group: null, geo: 'off',
  createdAt: now(), updatedAt: now(),
});
const monthRow = async (s: TestStorage, owner: string, stream: string) => (await s.getMemory(owner, monthKey(stream, thisMonth())))?.value as Record<string, unknown> | undefined;

/** The same storage, with chosen methods wrapped. */
const wrapped = (s: TestStorage, over: Partial<Record<keyof TestStorage, unknown>>): TestStorage =>
  new Proxy(s, { get: (t, p) => {
    if (typeof p === 'string' && p in over) return over[p as keyof TestStorage];
    const v = Reflect.get(t, p) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  } });

beforeAll(async () => {
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
});
afterEach(() => { vi.restoreAllMocks(); resetFullDays(); });

describe.each(names)('signal streams of one owner: %s', which => {
  it('another account with more streams than one page hides nothing from the list, the report or the deletion', async () => {
    const s = storageOf(which);
    const { owner, stream } = fresh();
    // Ids and months that sort before this owner's own.
    for (let i = 0; i < MAX_STREAMS_PER_OWNER + 60; i++) await put(s, `mallory-${stream}@n.test`, streamKey(`0000-${stream}-${i}`), streamOf('mallory', `0000-${i}`));
    for (let i = 0; i < 510; i++) await put(s, `m${i}-${stream}@n.test`, monthKey(stream, '2001-01'), emptyMonth(stream, '2001-01', now()));

    await saveStream(s, owner, { streamId: stream, channel: 'email' });
    await recordHit(s, { ownerGhii: owner, streamId: stream, event: 'open', subject: 'bob', userAgent: BROWSER });

    expect((await listStreams(s, owner)).map((c) => c.streamId)).toEqual([stream]);
    const report = await readReport(s, owner, stream, { includeSubjects: true });
    expect(report.totals.hits).toBe(1);
    expect(Object.keys(report.subjects ?? {})).toEqual(['bob']);

    expect(await deleteStream(s, owner, stream)).toEqual({ deleted: true, monthsRemoved: 1 });
    expect(await monthRow(s, owner, stream)).toBeUndefined();
    expect(await s.getMemory(`m7-${stream}@n.test`, monthKey(stream, '2001-01')), 'another account keeps its month').toBeTruthy();
    for (let i = 0; i < 510; i++) await s.deleteMemory(`m${i}-${stream}@n.test`, monthKey(stream, '2001-01'));
  }, 120_000);

  it('months past the window are cleared although another account has the same stream id', async () => {
    const s = storageOf(which);
    const { owner, stream } = fresh();
    for (let i = 0; i < 210; i++) await put(s, `m${i}-${stream}@n.test`, monthKey(stream, '2001-01'), emptyMonth(stream, '2001-01', now()));
    for (let y = 2002; y < 2005; y++) for (let m = 1; m <= 12; m++) {
      const month = `${y}-${String(m).padStart(2, '0')}`;
      await put(s, owner, monthKey(stream, month), emptyMonth(stream, month, now()));
    }
    await saveStream(s, owner, { streamId: stream });
    await recordHit(s, { ownerGhii: owner, streamId: stream, event: 'open', userAgent: BROWSER });
    expect((await s.listMemoryMeta(owner, { prefix: `signals.hits.${stream}.` })).length).toBe(24);
  }, 60_000);

  it('streams saved at the same moment stop at the limit, and two changes of one stream both stay', async () => {
    const s = storageOf(which);
    const { owner, stream } = fresh();
    for (let i = 0; i < MAX_STREAMS_PER_OWNER - 2; i++) await put(s, owner, streamKey(`${stream}-${i}`), streamOf(owner, `${stream}-${i}`));
    const answers = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => saveStream(s, owner, { streamId: `${stream}-new-${i}` })));
    expect(answers.filter((a) => a.status === 'fulfilled')).toHaveLength(2);
    expect(answers.filter((a) => a.status === 'rejected').map((a) => (a as PromiseRejectedResult).reason.code)).toEqual(Array(6).fill('TOO_MANY_STREAMS'));
    expect(await listStreams(s, owner)).toHaveLength(MAX_STREAMS_PER_OWNER);

    // A stream that exists is still changed at the limit, and neither change is lost.
    const id = `${stream}-0`;
    await Promise.all([saveStream(s, owner, { streamId: id, label: 'Spring letter' }), saveStream(s, owner, { streamId: id, perSubject: false })]);
    expect((await listStreams(s, owner)).find((c) => c.streamId === id)).toMatchObject({ label: 'Spring letter', perSubject: false });
  }, 60_000);

  it('a hit that read the stream before its deletion leaves no month behind', async () => {
    const s = storageOf(which);
    const { owner, stream } = fresh();
    await saveStream(s, owner, { streamId: stream });
    let reached!: () => void; let go!: () => void;
    const atMonth = new Promise<void>((r) => { reached = r; });
    const released = new Promise<void>((r) => { go = r; });
    const slow = wrapped(s, { getMemory: async (o: string, k: string) => {
      if (k.startsWith('signals.hits.')) { reached(); await released; }
      return s.getMemory(o, k);
    } });
    const hit = recordHit(slow, { ownerGhii: owner, streamId: stream, event: 'open', subject: 'bob', userAgent: BROWSER });
    await atMonth;
    await deleteStream(s, owner, stream);
    go();
    expect(await hit).toMatchObject({ counted: false, reason: 'unknown-stream' });
    expect(await monthRow(s, owner, stream)).toBeUndefined();
    // The same id made again starts empty.
    await saveStream(s, owner, { streamId: stream });
    expect((await readReport(s, owner, stream, { includeSubjects: true })).subjects).toEqual({});
  });
});

describe.each(names)('the public hit: %s', which => {
  it('a full day costs one write a minute, and the report shows every refused hit', async () => {
    const s = storageOf(which);
    const { owner, stream } = fresh();
    await saveStream(s, owner, { streamId: stream });
    const rec = emptyMonth(stream, thisMonth(), now());
    rec.days[dayOf(now())] = { ...emptyDay(), total: MAX_HITS_PER_STREAM_PER_DAY };
    await put(s, owner, monthKey(stream, thisMonth()), rec);

    let writes = 0; let reads = 0;
    const counting = wrapped(s, {
      setMemoryIfVersion: (r: Parameters<TestStorage['setMemoryIfVersion']>[0], v: number) => { writes++; return s.setMemoryIfVersion(r, v); },
      getMemory: (o: string, k: string) => { reads++; return s.getMemory(o, k); },
    });
    const hit = () => recordHit(counting, { ownerGhii: owner, streamId: stream, event: 'open', userAgent: BROWSER });
    expect(await hit()).toEqual({ counted: false, reason: 'daily-cap' });
    const readsOfFirst = reads;
    for (let i = 0; i < 100; i++) expect((await hit()).reason).toBe('daily-cap');
    await Promise.all(Array.from({ length: 100 }, hit));
    expect(writes).toBe(1);
    expect(reads).toBe(readsOfFirst);
    expect((await readReport(s, owner, stream)).totals.dropped).toBe(201);

    // A minute later the next refused hit writes the sum.
    const later = Date.now() + 61_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await hit();
    expect(writes).toBe(2);
    expect((await monthRow(s, owner, stream))?.dropped).toBe(202);
    expect((await readReport(s, owner, stream)).totals).toMatchObject({ hits: MAX_HITS_PER_STREAM_PER_DAY, dropped: 202 });

    // The stream deleted and made again counts from the start.
    vi.restoreAllMocks();
    await deleteStream(s, owner, stream);
    await saveStream(s, owner, { streamId: stream });
    expect((await hit()).counted).toBe(true);
    expect((await readReport(s, owner, stream)).totals).toMatchObject({ hits: 1, dropped: 0 });
  });

  it('a recipient of a real message has a place in the report when made-up subjects filled the month', async () => {
    const s = storageOf(which);
    const { owner, stream } = fresh();
    await saveStream(s, owner, { streamId: stream });
    const rec = emptyMonth(stream, thisMonth(), now());
    for (let i = 0; i < MAX_SUBJECTS_PER_MONTH; i++) {
      rec.subjects[`made-up-${i}`] = { firstAt: now(), lastAt: i === 5 ? '2020-01-01T00:00:00.000Z' : now(), events: { open: 1 }, lastRef: null, machine: false };
    }
    await put(s, owner, monthKey(stream, thisMonth()), rec);
    const open = (subject: string, code: string | null) => recordHit(s, { ownerGhii: owner, streamId: stream, event: 'open', subject, subjectCode: code, userAgent: BROWSER });

    expect((await open('carol', null)).counted).toBe(true);
    expect((await open('dave', await subjectCode(owner, 'another-stream', 'dave'))).counted).toBe(true);
    expect((await open('bob', await subjectCode(owner, stream, 'bob'))).counted).toBe(true);
    const report = await readReport(s, owner, stream, { includeSubjects: true });
    const seen = Object.keys(report.subjects ?? {});
    expect(seen).toHaveLength(MAX_SUBJECTS_PER_MONTH);
    expect(seen).toContain('bob');
    expect(seen, 'the quietest one without a code made room').not.toContain('made-up-5');
    expect(seen).not.toContain('carol');
    expect(seen, 'a code of another stream proves nothing').not.toContain('dave');
    expect(report.subjectsTruncated).toBe(true);
    expect(report.totals.hits).toBe(3);
  });

  it('a visitor who asked not to be followed counts in the total only, also when the hit names a subject', async () => {
    const s = storageOf(which);
    const { owner, stream } = fresh();
    await saveStream(s, owner, { streamId: stream, geo: 'city' });
    const code = await subjectCode(owner, stream, 'bob');
    const hit = (subject: string | null, optedOut = true) => recordHit(s, {
      ownerGhii: owner, streamId: stream, event: 'open', channel: 'email', subject, subjectCode: subject ? code : null, optedOut, userAgent: BROWSER,
      geo: { country: 'FI', region: 'Uusimaa', city: 'Helsinki' },
    });
    expect(await hit(null)).toEqual({ counted: true });
    expect((await readReport(s, owner, stream, { includeSubjects: true }))).toMatchObject({
      totals: { hits: 1, events: {}, channels: {}, classes: {}, countries: {}, places: {} }, subjects: {},
    });
    // The recipient of a mail, by the image or a link of it: the total, and nothing about them.
    expect(await hit('bob')).toEqual({ counted: true });
    expect((await readReport(s, owner, stream, { includeSubjects: true }))).toMatchObject({
      totals: { hits: 2, events: {}, channels: {}, classes: {}, countries: {}, places: {} }, subjects: {},
    });
    // The same recipient without the header is counted in full.
    expect((await hit('bob', false)).counted).toBe(true);
    const all = await readReport(s, owner, stream, { includeSubjects: true });
    expect(all.totals).toMatchObject({ hits: 3, events: { open: 1 }, classes: { human: 1 }, countries: { FI: 1 } });
    expect(Object.keys(all.subjects ?? {})).toEqual(['bob']);
  });
});
