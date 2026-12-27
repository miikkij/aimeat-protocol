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
 *   v1.3.0 — 2026-12-21 — What is the browser's is not counted (an in-app browser's script, the
 *     ResizeObserver loop notice), a versioned script name and a stack column survive the redaction,
 *     and a page whose /v1/libs script did not load shows the person one reload notice.
 *   v1.2.0 — 2026-12-21 — The context: the script, run in a stand-in browser, sends the sign-in state,
 *     the failed loads and the offline flag; the node counts browsers and sign-in states per error.
 *   v1.1.0 — 2026-12-20 — The two switches: the node's AIMEAT_APP_ERRORS and the owner's marks.errorReports
 *     decide whether the reporter is served, and the read says whether new errors arrive.
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovelluksen-virheet-omistajalle-node-lis-ker-yksen-jokaiseen).
 */
import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notifyCalls: Array<{ to: string; input: Record<string, unknown> }> = [];
vi.mock('../../src/services/notify.js', () => ({
  notify: async (_s: unknown, to: string, input: Record<string, unknown>) => { notifyCalls.push({ to, input }); return { stored: true, pushed: false, held: false, muted: false }; },
}));
vi.mock('../../src/services/event-bus.js', () => ({ emitChange: () => {} }));

const { redact, cleanReport, cleanContext, signatureOf, recordAppError, readAppErrors, clearAppErrors, ownAppErrors, appErrorsKey, MAX_KINDS } = await import('../../src/services/app/error-reports.js');
const { browserLabel } = await import('../../src/services/signals/browser-label.js');
const { errorReportSnippet, ERRORS_MARK, servedErrorReportsOn } = await import('../../src/services/app-record/error-report-script.js');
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
  it('keeps a versioned library address and a stack column, which are not a person\'s', () => {
    // Seen on aimeat.io 2026-12-21: /lib/three-world@1.min.js read as an email, the column 337663 as a number.
    expect(redact('at new ff (https://aimeat.io/lib/three-world@1.min.js:4111:24152)')).toBe('at new ff (https://aimeat.io/lib/three-world@1.min.js:4111:24152)');
    expect(redact('at new ws (https://graph.apps.aimeat.io/lib/three.min.js:6:337663)')).toBe('at new ws (https://graph.apps.aimeat.io/lib/three.min.js:6:337663)');
    expect(redact('at https://shop.apps.node.example/:12:1234567')).toBe('at https://shop.apps.node.example/:12:1234567');
    // A person's address and number are still taken out, at the end of a sentence too.
    expect(redact('mail bob@example.com. call 0401234567, or carol@mail.example.fi')).toBe('mail <email>. call <n>, or <email>');
  });
  it('one error is one signature whatever number it carries', () => {
    expect(signatureOf(report('Index 3 out of range'))).toBe(signatureOf(report('Index 7 out of range')));
    expect(signatureOf(report('Index 3 out of range'))).not.toBe(signatureOf(report('Other error')));
  });
});

describe('what is the browser\'s, not the app\'s, is not counted', () => {
  it('drops an error raised by a script the host app put in the page (an in-app browser)', () => {
    // The stack seen on aimeat.io 2026-12-20, every frame in the Android in-app browser's own script.
    const iab = cleanReport({ k: 'error', m: 'Uncaught Error: Error invoking postMessage: Java object is gone', s: 'iabjs://navigation_performance_logger_android', l: 1, c: 11722,
      st: 'Error: Error invoking postMessage: Java object is gone\nat sendDataToNative (iabjs://navigation_performance_logger_android:1:11722)' });
    expect(iab).toBeNull();
    expect(cleanReport({ m: 'x', s: 'chrome-extension://abc/content.js' })).toBeNull();
    // The app's own code, inline or in a worker it made, is still the app's.
    expect(cleanReport({ m: 'TypeError: x', s: 'https://shop.apps.node.example/' })).not.toBeNull();
    expect(cleanReport({ m: 'TypeError: x', s: 'blob:https://shop.apps.node.example/1-2' })).not.toBeNull();
    expect(cleanReport({ m: 'TypeError: x', s: '' })).not.toBeNull();
  });
  it('drops the ResizeObserver loop notice, which the browser raises and recovers from by itself', () => {
    expect(cleanReport({ m: 'ResizeObserver loop completed with undelivered notifications.', s: 'https://shop.apps.node.example/', l: 0, c: 0 })).toBeNull();
    expect(cleanReport({ m: 'ResizeObserver loop limit exceeded' })).toBeNull();
    expect(cleanReport({ m: 'TypeError: ResizeObserver is not a constructor' })).not.toBeNull();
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

  it('counts the browsers and sign-in states behind an error and keeps its newest failed loads', async () => {
    const storage = fakeStorage();
    const send = (ua: string, raw: Record<string, unknown>) => recordAppError({ storage, config }, {
      ownerGhii: 'alice@node-1', filename: 'shop.html', version: 3, report: report('AIMEAT is not defined'), context: cleanContext(raw, browserLabel(ua)),
    });
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.86 Safari/537.36';
    await send(chrome, { si: 0, fl: [{ u: 'https://shop.apps.node.example/v1/libs/aimeat-auth.js?t=bob@example.com', s: 0 }], off: 1 });
    await send(chrome, { si: 2, fl: [{ u: 'https://shop.apps.node.example/v1/libs/aimeat-data.js', s: 502 }] });
    await send('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', {});
    const [item] = (await readAppErrors(storage, 'alice@node-1', 'shop.html')).items;
    expect(item.count).toBe(3);
    expect(item.browsers).toEqual({ 'Chrome 131 · Windows · desktop': 2, 'bot: googlebot': 1 });
    expect(item.who).toEqual({ signed_out: 1, owner: 1, unknown: 1 });
    expect(item.offline).toBe(1);
    expect(item.failed_loads).toEqual([
      { url: 'https://shop.apps.node.example/v1/libs/aimeat-data.js', status: 502 },
      { url: 'https://shop.apps.node.example/v1/libs/aimeat-auth.js', status: 0 },
    ]);
  });

  it('labels browsers coarsely, without what tells one person from another', () => {
    expect(browserLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe('Safari 18 · iOS · phone');
    expect(browserLabel('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('Firefox 133 · Linux · desktop');
    expect(browserLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70')).toBe('Edge 131 · Windows · desktop');
    expect(browserLabel('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toBe('Chrome 131 · Android · tablet');
    expect(browserLabel('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36')).toBe('bot: headlesschrome');
    expect(browserLabel('')).toBe('unknown');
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

  type Fire = (type: string, e: any, capture: boolean) => void;
  /** An element of the stand-in page: what the reload notice builds is kept to be read back. */
  function fakeElement(tag: string): any {
    const node: any = { tagName: tag.toUpperCase(), nodeType: 1, children: [], attrs: {}, style: {}, textContent: '', listeners: {} };
    node.setAttribute = (k: string, v: string) => { node.attrs[k] = v; };
    node.appendChild = (c: any) => { node.children.push(c); return c; };
    node.addEventListener = (t: string, fn: () => void) => { node.listeners[t] = fn; };
    return node;
  }
  /** A script that did not load (its element's error event, seen only in the capture phase), then the app's own code meeting the missing global. */
  const libsFailed = (win: any, fire: Fire) => {
    fire('error', { target: { nodeType: 1, tagName: 'SCRIPT', src: 'https://shop.apps.node.example/v1/libs/aimeat-auth.js?v=1' } }, true);
    fire('error', { target: win, message: 'Uncaught ReferenceError: AIMEAT is not defined', filename: 'https://shop.apps.node.example/', lineno: 4865, colno: 11, error: { stack: 'ReferenceError: AIMEAT is not defined' } }, false);
  };

  /** Run the snippet in a stand-in browser, fire the events, and give back what it sent and the notices it put in the page. */
  function runPage(opts: { session?: unknown; online?: boolean; entries?: any[]; lang?: string; events?: (win: any, fire: Fire) => void }) {
    const listeners: Array<{ type: string; fn: (e: any) => void; capture: boolean }> = [];
    const sent: string[] = [];
    const store: Record<string, string> = opts.session === undefined ? {} : { aimeat_session: JSON.stringify(opts.session) };
    const win: any = {
      addEventListener: (type: string, fn: (e: any) => void, capture?: boolean) => listeners.push({ type, fn, capture: !!capture }),
    };
    win.window = win;
    const body = fakeElement('body');
    let reloaded = 0;
    const sandbox = {
      window: win,
      navigator: { sendBeacon: (_u: string, b: string) => { sent.push(b); return true; }, onLine: opts.online !== false, language: 'en-GB' },
      localStorage: { getItem: (k: string) => store[k] ?? null },
      location: { origin: 'https://shop.apps.node.example', reload: () => { reloaded++; } },
      document: { body, documentElement: { lang: opts.lang ?? '' }, createElement: fakeElement, addEventListener: () => {} },
      performance: {
        getEntriesByName: (n: string) => (opts.entries ?? []).filter(e => e.name === n),
        getEntriesByType: () => opts.entries ?? [],
      },
    };
    const code = errorReportSnippet('https://node.example', 'alice@node-1', 'shop.html').replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
    vm.runInNewContext(code, sandbox);
    const fire: Fire = (type, e, capture) => listeners.filter(l => l.type === type && l.capture === capture).forEach(l => l.fn(e));
    (opts.events ?? libsFailed)(win, fire);
    return { sent: sent.map(b => JSON.parse(b)), notices: body.children, reloaded: () => reloaded };
  }
  const runSnippet = (opts: { session?: unknown; online?: boolean; entries?: any[] }) => runPage(opts).sent;

  /** Every text inside a stand-in element, depth first. */
  const textOf = (n: any): string => [n.textContent, ...n.children.map(textOf)].join(' ').trim();

  it('sends nothing for an in-app browser\'s own script or the ResizeObserver loop notice', () => {
    const { sent } = runPage({ events: (win, fire) => {
      fire('error', { target: win, message: 'Uncaught Error: Error invoking postMessage: Java object is gone', filename: 'iabjs://navigation_performance_logger_android', lineno: 1, colno: 11722,
        error: { stack: 'Error: Error invoking postMessage: Java object is gone\nat sendDataToNative (iabjs://navigation_performance_logger_android:1:11722)' } }, false);
      fire('error', { target: win, message: 'ResizeObserver loop completed with undelivered notifications.', filename: '', lineno: 0, colno: 0, error: null }, false);
      fire('error', { target: win, message: 'Uncaught TypeError: x is not a function', filename: 'https://shop.apps.node.example/', lineno: 5, colno: 2, error: { stack: 'TypeError' } }, false);
    } });
    expect(sent.map(b => b.m)).toEqual(['Uncaught TypeError: x is not a function']);
  });

  it('tells the person to reload when a /v1/libs script did not load, once, in the page\'s language', () => {
    const page = runPage({ lang: 'fi' });
    expect(page.notices).toHaveLength(1);
    expect(page.notices[0].attrs.role).toBe('alert');
    expect(textOf(page.notices[0])).toBe('Osa sivusta ei latautunut. Lataa sivu uudelleen');
    const button = page.notices[0].children.find((c: any) => c.tagName === 'BUTTON');
    button.listeners.click();
    expect(page.reloaded()).toBe(1);
    // A second error of the same page adds no second notice; English is the fallback language.
    const twice = runPage({ events: (win, fire) => { libsFailed(win, fire); fire('error', { target: win, message: 'TypeError: y', filename: 'https://shop.apps.node.example/', lineno: 9, colno: 1, error: null }, false); } });
    expect(twice.notices).toHaveLength(1);
    expect(textOf(twice.notices[0])).toBe('Part of this page did not load. Reload the page');
  });

  it('puts no notice in the page for an error of the app\'s own code', () => {
    const page = runPage({ events: (win, fire) => fire('error', { target: win, message: 'TypeError: x', filename: 'https://shop.apps.node.example/', lineno: 3, colno: 1, error: null }, false) });
    expect(page.sent).toHaveLength(1);
    expect(page.notices).toHaveLength(0);
  });

  it('sends the page\'s sign-in state, its failed loads with their status, and whether it was offline', () => {
    const entries = [
      { name: 'https://shop.apps.node.example/v1/libs/aimeat-auth.js?v=1', initiatorType: 'script', responseStatus: 0 },
      { name: 'https://shop.apps.node.example/v1/libs/aimeat-data.js', initiatorType: 'script', responseStatus: 502 },
      { name: 'https://shop.apps.node.example/ok.js', initiatorType: 'script', responseStatus: 200 },
      { name: 'https://cdn.example/x.js', initiatorType: 'script', responseStatus: 0 },
    ];
    const [owner] = runSnippet({ session: { ghii: 'alice@node-1' }, entries, online: false });
    expect(owner).toMatchObject({ o: 'alice@node-1', a: 'shop.html', l: 4865, si: 2, off: 1 });
    expect(owner.fl).toEqual([
      { u: 'https://shop.apps.node.example/v1/libs/aimeat-auth.js', s: 0 },
      { u: 'https://shop.apps.node.example/v1/libs/aimeat-data.js', s: 502 },
    ]);
    expect(runSnippet({ session: { ghii: 'bob@node-1' } })[0]).toMatchObject({ si: 1, off: 0 });
    expect(runSnippet({})[0]).toMatchObject({ si: 0 });
    // The session's identity never leaves the page.
    expect(JSON.stringify(runSnippet({ session: { ghii: 'bob@node-1', jwt: 'eyJsecret' } }))).not.toMatch(/bob|eyJ/);
  });

  it('is taken back out of an uploaded served copy, leaving the author\'s bytes', () => {
    const author = '<!DOCTYPE html><html><head><title>x</title></head><body><p>hi</p></body></html>';
    const served = author.replace('</head>', errorReportSnippet('https://node.example', 'alice@node-1', 'shop.html') + '</head>');
    const out = stripServedMarks(Buffer.from(served, 'utf8'));
    expect(out.data.toString('utf8')).toBe(author);
    expect(out.removed.map((r: any) => r.mark)).toContain('errors');
  });
});
