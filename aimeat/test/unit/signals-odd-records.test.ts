/**
 * @file test/unit/signals-odd-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signal streams and their month records are the account's own memory: a stream or a
 *   month of another form stops neither the list, a hit nor the report, and an amount that is no number
 *   counts as nothing instead of being joined to one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/signals-odd-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-11).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { getStream, listStreams, readReport, readReports, recordHit, saveStream } from '../../src/services/signals/signal-service.js';
import { dayOf, monthKey, monthOf, streamKey } from '../../src/models/signal-schemas.js';

const ALICE = 'alice@aimeat-signals-odd-001';
const ODD: unknown[] = [null, 5, 'text', [], {}, [null]];
const WORDS = '我能吞下玻璃 مرحبا 👩‍👩‍👧‍👦 𝄞';
const NOW = new Date().toISOString();
const [MONTH, DAY] = [monthOf(NOW), dayOf(NOW)];
let storage: Storage;
const record = (key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: ALICE, value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW,
} as never);
const stored = async (id: string) => (await storage.getMemory(ALICE, monthKey(id, MONTH)))!.value as Record<string, any>;
const hit = (streamId: string, subject?: string) => recordHit(storage, { ownerGhii: ALICE, streamId, event: 'open', subject, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' });

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

describe('the streams', () => {
  it('are listed beside records of another form', async () => {
    for (const [i, v] of ODD.entries()) await record(streamKey(`odd${i}`), v);
    const good = await saveStream(storage, ALICE, { streamId: 'good', label: WORDS, channel: 'email', geo: 'city' });
    await record(streamKey('half'), { streamId: 'half', label: 5, channel: 'x', enabled: true, perSubject: 'x', createdAt: 5 });
    const list = await listStreams(storage, ALICE);
    expect(list.map(s => s.streamId)).toEqual(['good', 'half']);
    expect(list[0]).toEqual(good);
    expect(list[1]).toMatchObject({ label: 'half', channel: 'other', enabled: true });
  });

  it('one of another form is defined again', async () => {
    await record(streamKey('odd'), 'text');
    expect(await getStream(storage, ALICE, 'odd')).toBeNull();
    expect((await hit('odd')).reason).toBe('unknown-stream');
    expect(await saveStream(storage, ALICE, { streamId: 'odd', label: WORDS })).toMatchObject({ streamId: 'odd', label: WORDS, enabled: true });
    expect((await hit('odd')).counted).toBe(true);
  });
});

describe('the months', () => {
  beforeEach(async () => { await saveStream(storage, ALICE, { streamId: 'mail', label: 'S', channel: 'email' }); });

  it.each(ODD.map(v => [JSON.stringify(v), v] as const))('a hit is counted when the month is %s', async (_what, value) => {
    await record(monthKey('mail', MONTH), value);
    expect(await hit('mail', WORDS)).toMatchObject({ counted: true });
    expect((await stored('mail')).days[DAY].total).toBe(1);
    expect((await readReport(storage, ALICE, 'mail')).totals.hits).toBe(1);
  });

  it('a hit is added to a number and never joined to a text', async () => {
    await record(monthKey('mail', MONTH), {
      type: 'aimeat.signals.month', month: MONTH, later_field: 1, dropped: 'x', subjects: { bob: null, carol: { firstAt: NOW, lastAt: NOW, events: 'x', lastRef: 5 } },
      days: { [DAY]: { total: '7', events: { open: '3', click: 2 }, channels: null, classes: 5 }, '2026-01-01': null },
    });
    expect((await hit('mail', 'carol')).counted).toBe(true);
    expect((await hit('mail', 'bob')).counted).toBe(true);
    const month = await stored('mail');
    expect(month).toMatchObject({ later_field: 1, dropped: 0 });
    expect(month.days[DAY]).toMatchObject({ total: 2, events: { open: 2, click: 2 } });
    const report = await readReport(storage, ALICE, 'mail', { includeSubjects: true });
    expect(report.totals).toMatchObject({ hits: 2, events: { open: 2, click: 2 } });
    expect(Object.keys(report.subjects ?? {}).sort()).toEqual(['bob', 'carol']);
  });

  it('the report sums what can be read, and a month that fits is counted whole', async () => {
    const day = { total: 4, events: { open: 4 }, channels: { email: 4 }, classes: { human: 4 }, aiAgents: {}, countries: { FI: 4 }, places: { 'FI|Uusimaa|': 4, 'FI|x|': 'y' } };
    const good = { type: 'aimeat.signals.month', month: MONTH, days: { [DAY]: day }, subjects: { [WORDS]: { firstAt: NOW, lastAt: NOW, events: { open: 4 }, lastRef: null, machine: false } }, subjectsTruncated: false, dropped: 1, updatedAt: NOW, places: { 'FI|Uusimaa|': { country: 'FI', region: 'Uusimaa', city: null, lat: null, lon: null }, 'FI|x|': null } };
    await record(monthKey('mail', MONTH), good);
    await saveStream(storage, ALICE, { streamId: 'page', label: 'T' });
    await record(monthKey('page', MONTH),{ month: MONTH, days: { [DAY]: { total: { a: 1 }, events: 5 }, [`${MONTH}-02`]: 'x' }, subjects: { x: 5 }, dropped: { a: 1 } });
    const asked: string[] = [];
    const reports = await readReports(storage, ALICE, await listStreams(storage, ALICE), { includeSubjects: true, markPlace: p => { asked.push(p.region); return true; } });
    expect(reports.get('mail')).toMatchObject({ totals: { hits: 4, countries: { FI: 4 }, places: { 'FI|Uusimaa|': 4 }, dropped: 1, markedPeople: 4 }, subjects: { [WORDS]: { events: { open: 4 } } } });
    expect(asked).toEqual(['Uusimaa']);
    expect(reports.get('page')).toMatchObject({ totals: { hits: 0, dropped: 0 }, subjects: {} });
  });
});
