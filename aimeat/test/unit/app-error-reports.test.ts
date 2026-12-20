/**
 * @file test/unit/app-error-reports.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's uncaught page errors, counted for its owner (services/app/error-reports.ts and
 *   the script every served app page carries, error-report-script.ts). Proved here: what a message may
 *   carry of a person is taken out on the node; one error counts once however often it repeats, with
 *   its versions; concurrent reports lose no count; the record keeps at most MAX_KINDS errors; the owner
 *   is told of a new error once a day at most; the record of an erased owner is taken back out; and the
 *   script is stripped from an uploaded served copy, leaving the author's bytes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-error-reports.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-20 — The two switches: the node's AIMEAT_APP_ERRORS and the owner's marks.errorReports
 *     decide whether the reporter is served, and the read says whether new errors arrive.
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovelluksen-virheet-omistajalle-node-lis-ker-yksen-jokaiseen).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notifyCalls: Array<{ to: string; input: Record<string, unknown> }> = [];
vi.mock('../../src/services/notify.js', () => ({
  notify: async (_s: unknown, to: string, input: Record<string, unknown>) => { notifyCalls.push({ to, input }); return { stored: true, pushed: false, held: false, muted: false }; },
}));
vi.mock('../../src/services/event-bus.js', () => ({ emitChange: () => {} }));

const { redact, cleanReport, signatureOf, recordAppError, readAppErrors, clearAppErrors, ownAppErrors, appErrorsKey, MAX_KINDS } = await import('../../src/services/app/error-reports.js');
const { errorReportSnippet, ERRORS_MARK, servedErrorReportsOn } = await import('../../src/services/app/error-report-script.js');
const { parseMarksInput } = await import('../../src/services/app/marks.js');
const { ownerTagsFor } = await import('../../src/services/visibility/analytics-tags.js');
const { stripServedMarks } = await import('../../src/services/app/serve-marks-strip.js');

/** A storage with the calls the service makes: versioned memory records, owners and apps. */
function fakeStorage(opts: { owners?: string[]; apps?: string[] } = {}) {
  const mem = new Map<string, any>();
  const owners = new Set(opts.owners ?? ['alice']);
  const apps = new Set(opts.apps ?? ['alice@node-1/shop.html']);
  const k = (o: string, key: string) => `${o}|${key}`;
  return {
    mem, owners,
    async getMemory(o: string, key: string) { await Promise.resolve(); return mem.get(k(o, key)) ?? null; },
    async createMemoryIfAbsent(r: any) { await Promise.resolve(); if (mem.has(k(r.ownerGaii, r.key))) return false; mem.set(k(r.ownerGaii, r.key), r); return true; },
    async setMemoryIfVersion(r: any, v: number) { await Promise.resolve(); const cur = mem.get(k(r.ownerGaii, r.key)); if (!cur || cur.version !== v) return false; mem.set(k(r.ownerGaii, r.key), r); return true; },
    async deleteMemorySubtree(o: string, key: string) { mem.delete(k(o, key)); },
    async getOwner(name: string) { return owners.has(name) ? { name } : null; },
    async getApp(o: string, f: string) { return apps.has(`${o}/${f}`) ? { versionNumber: 3 } : null; },
  } as any;
}

const config = { baseUrl: 'https://node.example', nodeId: 'node-1' } as any;
const report = (m: string, extra: Record<string, unknown> = {}) => cleanReport({ k: 'error', m, s: 'https://shop.apps.node.example/app.js', l: 12, c: 4, st: 'TypeError: x\n    at f (https://shop.apps.node.example/app.js:12:4)', ...extra })!;

beforeEach(() => { notifyCalls.length = 0; });

describe('nothing of a person is kept', () => {
  it('takes out query strings, emails, tokens, keys and long digit runs', () => {
    const out = redact('Failed https://api.example/v1/x?token=abc#frag for bob@example.com Bearer abcdefghijk eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.sig sk-proj-abcdefghijklmnop 4111111111111111 id 12345');
    expect(out).toBe('Failed https://api.example/v1/x for <email> Bearer <token> <token> <key> <n> id 12345');
  });
  it('cuts the message, the source and the stack to size, and refuses an empty message', () => {
    // Words, not one long run: a run of 40 or more letters reads as an identifier and is taken out.
    const r = cleanReport({ m: 'word '.repeat(1000), s: 'path/'.repeat(1000), st: Array.from({ length: 20 }, (_, i) => 'at line ' + i).join('\n') })!;
    expect(r.message.length).toBe(300);
    expect(r.source.length).toBe(200);
    expect(r.stack.split('\n')).toHaveLength(8);
    expect(cleanReport({ m: '   ' })).toBeNull();
  });
  it('one error is one signature whatever number it carries', () => {
    expect(signatureOf(report('Index 3 out of range'))).toBe(signatureOf(report('Index 7 out of range')));
    expect(signatureOf(report('Index 3 out of range'))).not.toBe(signatureOf(report('Other error')));
  });
});

describe('counted for the owner', () => {
  it('counts a repeated error once, with its versions, and keeps the record owner-only', async () => {
    const storage = fakeStorage();
    await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', version: 3, report: report('Boom 1') });
    await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', version: 4, report: report('Boom 2') });
    const rec = await readAppErrors(storage, 'alice@node-1', 'shop.html');
    expect(rec.total).toBe(2);
    expect(rec.items).toHaveLength(1);
    expect(rec.items[0]).toMatchObject({ count: 2, versions: { 3: 1, 4: 1 }, line: 12 });
    expect(storage.mem.get(`alice@node-1|${appErrorsKey('shop.html')}`).visibility).toBe('owner');
  });

  it('loses no count when reports arrive at the same time', async () => {
    const storage = fakeStorage();
    await Promise.all(Array.from({ length: 8 }, () => recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', report: report('Same') })));
    const rec = await readAppErrors(storage, 'alice@node-1', 'shop.html');
    expect(rec.total).toBe(8);
    expect(rec.items[0].count).toBe(8);
  });

  it('keeps at most MAX_KINDS distinct errors, the least recently seen dropped', async () => {
    const storage = fakeStorage();
    for (let i = 0; i < MAX_KINDS + 5; i++) {
      await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', report: report(`Error kind ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`) });
    }
    expect((await readAppErrors(storage, 'alice@node-1', 'shop.html')).items).toHaveLength(MAX_KINDS);
  });

  it('tells the owner of a new error once a day at most, never of a repeat', async () => {
    const storage = fakeStorage();
    await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', report: report('First') });
    await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', report: report('First') });
    await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', report: report('Second') });
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0].to).toBe('alice@node-1');
    expect(notifyCalls[0].input.link).toBe('https://node.example/v1/appcat?app=alice%2Fshop.html&section=errors');
  });

  it('takes the record back out when the owner was erased meanwhile', async () => {
    const storage = fakeStorage({ owners: [] });
    await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', report: report('Late') });
    expect(storage.mem.size).toBe(0);
  });

  it('the owner reads and clears only an app they have, the same answer on both surfaces', async () => {
    const storage = fakeStorage();
    await recordAppError({ storage, config }, { ownerGhii: 'alice@node-1', filename: 'shop.html', report: report('One') });
    const read = await ownAppErrors(storage, 'alice@node-1', 'shop.html', 'read');
    expect('answer' in read && read.answer.distinct).toBe(1);
    expect(await ownAppErrors(storage, 'alice@node-1', 'none.html', 'read')).toEqual({ refusal: { code: 'NOT_FOUND', message: 'You have no app none.html' } });
    expect(await clearAppErrors(storage, 'alice@node-1', 'shop.html')).toBe(1);
    expect((await readAppErrors(storage, 'alice@node-1', 'shop.html')).items).toHaveLength(0);
  });
});

describe('the two switches: the node\'s and the owner\'s per app', () => {
  it('collects unless the node or the app switched it off', () => {
    const on = { appErrorsEnabled: true };
    expect(servedErrorReportsOn(on, undefined)).toBe(true);
    expect(servedErrorReportsOn(on, { marks: {} } as any)).toBe(true);
    expect(servedErrorReportsOn(on, { marks: { errorReports: false } } as any)).toBe(false);
    expect(servedErrorReportsOn({ appErrorsEnabled: false }, { marks: { errorReports: true } } as any)).toBe(false);
  });

  it('marks takes errorReports as a boolean and refuses anything else', () => {
    expect(parseMarksInput({ errorReports: false })).toEqual({ marks: { errorReports: false } });
    expect(parseMarksInput({ errorReports: 'no' })).toEqual({ error: 'marks.errorReports must be a boolean' });
  });

  it('serves the reporter only where both switches leave it on', async () => {
    const storage = fakeStorage();
    const tags = (cfg: Record<string, unknown>, manifest?: unknown) =>
      ownerTagsFor(storage, { ...config, analyticsTagsEnabled: false, behaviourEnabled: false, ...cfg } as any, 'alice@node-1', 'shop.html', manifest as any);
    expect(await tags({ appErrorsEnabled: true })).toContain(ERRORS_MARK);
    expect(await tags({ appErrorsEnabled: true }, { marks: { errorReports: false } })).not.toContain(ERRORS_MARK);
    expect(await tags({ appErrorsEnabled: false })).not.toContain(ERRORS_MARK);
  });

  it('the owner\'s read says whether new errors arrive', async () => {
    const storage = fakeStorage();
    const read = await ownAppErrors(storage, 'alice@node-1', 'shop.html', 'read', { appErrorsEnabled: false });
    expect('answer' in read && read.answer.collecting).toEqual({ node: false, app: true });
  });
});

describe('the script on every served app page', () => {
  it('names the owner and the app as safe literals and reports to the node', () => {
    const s = errorReportSnippet('https://node.example/', 'alice@node-1', 'a</script>.html');
    expect(s.startsWith(`<script ${ERRORS_MARK}>`)).toBe(true);
    expect(s).toContain('"https://node.example/v1/signals/errors"');
    expect(s.indexOf('</script>')).toBe(s.length - '</script>'.length);
    expect(s).toContain('unhandledrejection');
  });

  it('is taken back out of an uploaded served copy, leaving the author\'s bytes', () => {
    const author = '<!DOCTYPE html><html><head><title>x</title></head><body><p>hi</p></body></html>';
    const served = author.replace('</head>', errorReportSnippet('https://node.example', 'alice@node-1', 'shop.html') + '</head>');
    const out = stripServedMarks(Buffer.from(served, 'utf8'));
    expect(out.data.toString('utf8')).toBe(author);
    expect(out.removed.map((r: any) => r.mark)).toContain('errors');
  });
});
