/**
 * @file sdk-embed.test.ts
 * @description The host side of the host bridge msc-host/1 (src/static/sdk-libs/embed/), driven as an
 *   application drives it: a stub page with one iframe, a `ready` posted by the iframe's window, the
 *   `connect` with its port, and requests over that port. The person's memory is a stub of the node's
 *   memory routes with versions, so the lock and the retry are the ones the browser runs. Covers the
 *   handshake and its refusals (wrong window, wrong origin, a reload replaces the port and closes the
 *   old one), every operation, the two dialogs (allow and not now, sign in first), the limits, the
 *   rate limit, that nothing outside the application's own record is read or written, revoke and
 *   signed-out, and the dialog strings in en, fi and es.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-embed.test.ts
 * @version-history
 *   v1.1.0 - 2026-12-25 - One sign-in question per application, "Not now" and an open question that
 *     belong to the person who got them, and the primary button's short pause (security review portion 57).
 *   v1.0.1 - 2026-12-16 - Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 - 2026-12-15 - Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';

const g = globalThis as any;
const APP = 'https://game.example';
const KEY = 'embed.game.example';

// ── The page ──────────────────────────────────────────────────────────────

type El = any;
function makeEl(tag: string): El {
  const e: El = {
    tagName: tag.toUpperCase(), children: [] as El[], attrs: {} as Record<string, string>,
    listeners: {} as Record<string, Array<(ev: any) => void>>, className: '', textContent: '', id: '', parent: null,
    appendChild(c: El) { c.parent = this; this.children.push(c); return c; },
    setAttribute(k: string, v: string) { this.attrs[k] = String(v); },
    getAttribute(k: string) { return this.attrs[k] ?? null; },
    addEventListener(t: string, f: any) { (this.listeners[t] ??= []).push(f); },
    remove() { if (this.parent) { this.parent.children = this.parent.children.filter((x: El) => x !== this); this.parent = null; } },
    focus() {},
    click() { (this.listeners.click ?? []).forEach((f: any) => f({})); },
  };
  if (tag === 'iframe') e.contentWindow = { posted: [] as any[], postMessage(msg: any, target: string, transfer: any[]) { this.posted.push({ msg, target, transfer }); } };
  return e;
}
function walk(root: El, out: El[] = []): El[] { out.push(root); for (const c of root.children ?? []) walk(c, out); return out; }
const find = (attr: string) => walk(g.document.body).find((e) => e.attrs?.['data-embed'] === attr);
const dialogText = () => walk(g.document.body).filter((e) => e.textContent).map((e) => e.textContent);
const winListeners: Array<(ev: any) => void> = [];

// ── A MessageChannel whose closed ports can be seen ─────────────────────

class FakePort {
  other: FakePort | null = null; closed = false; onmessage: ((e: any) => void) | null = null;
  postMessage(data: any) {
    const to = this.other;
    if (this.closed || !to || to.closed) return;
    const copy = data === undefined ? undefined : JSON.parse(JSON.stringify(data));
    queueMicrotask(() => { if (!to.closed && to.onmessage) to.onmessage({ data: copy }); });
  }
  close() { this.closed = true; }
}
class FakeChannel { port1 = new FakePort(); port2 = new FakePort(); constructor() { this.port1.other = this.port2; this.port2.other = this.port1; } }

// ── The person's memory, as the node's memory routes answer ─────────────

const mem = new Map<string, { value: any; version: number }>();
const touched: string[] = [];
let beforeWrite: ((key: string) => void) | null = null;
async function fakeFetch(path: string, opts: any = {}) {
  const method = opts.method ?? 'GET';
  if (method === 'GET' && path.startsWith('/v1/memory?prefix=')) {
    const prefix = decodeURIComponent(path.slice('/v1/memory?prefix='.length));
    touched.push('LIST ' + prefix);
    return { ok: true, data: { items: [...mem].filter(([k]) => k.startsWith(prefix)).map(([key, r]) => ({ key, value: structuredClone(r.value), version: r.version })) } };
  }
  if (method === 'GET') {
    const key = decodeURIComponent(path.slice('/v1/memory/'.length).split('?')[0]);
    touched.push('GET ' + key);
    const r = mem.get(key);
    return r ? { ok: true, data: { key, exists: true, value: structuredClone(r.value), version: r.version } } : { ok: true, data: { key, exists: false, value: null } };
  }
  if (method === 'POST') {
    const body = JSON.parse(opts.body);
    touched.push('POST ' + body.key);
    if (beforeWrite) { const f = beforeWrite; beforeWrite = null; f(body.key); }
    const cur = mem.get(body.key)?.version ?? 0;
    if (typeof body.expected_version === 'number' && body.expected_version !== cur) return { ok: false, error: { code: 'VERSION_CONFLICT', message: 'conflict' } };
    expect(body.visibility).toBe('private');
    mem.set(body.key, { value: body.value, version: cur + 1 });
    return { ok: true, data: { key: body.key, version: cur + 1 } };
  }
  if (method === 'DELETE') {
    const key = decodeURIComponent(path.slice('/v1/memory/'.length));
    touched.push('DELETE ' + key);
    return mem.delete(key) ? { ok: true, data: {} } : { ok: false, error: { code: 'NOT_FOUND', message: 'none' } };
  }
  throw new Error('unexpected ' + method + ' ' + path);
}

// ── aimeat-auth, as far as the library reads it ──────────────────────────

const SESSION = { owner: 'alice', ghii: 'alice@n1', displayName: 'Alice Doe', jwt: 'x', fetch: fakeFetch };
const authEvents: Record<string, Array<() => void>> = {};
const auth = {
  session: SESSION as any,
  signInGives: null as any,
  signInCalls: 0,
  getSession() { return this.session; },
  async login() { return null; },
  async signIn() { this.signInCalls += 1; this.session = this.signInGives; return this.session; },
  on(ev: string, fn: () => void) { (authEvents[ev] ??= []).push(fn); },
};

let embed: any;
let ops: any;
let rules: any;
let strings: any;

beforeAll(async () => {
  g.location = { origin: 'https://host.test', protocol: 'https:', search: '', href: 'https://host.test/' };
  Object.defineProperty(g, 'navigator', { value: { language: 'en-US' }, configurable: true, writable: true });
  const head = makeEl('head');
  const body = makeEl('body');
  g.document = {
    head, body, cookie: '',
    querySelector: () => null,
    getElementById: (id: string) => walk(head).find((e) => e.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag),
  };
  g.window = {
    AIMEAT: { auth },
    addEventListener(t: string, f: any) { if (t === 'message') winListeners.push(f); },
    removeEventListener(t: string, f: any) { const i = winListeners.indexOf(f); if (i >= 0) winListeners.splice(i, 1); },
  };
  g.MessageChannel = FakeChannel;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ embed } = await import('../../src/static/sdk-libs/embed/index.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ops = await import('../../src/static/sdk-libs/embed/ops.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  rules = await import('../../src/static/sdk-libs/embed/rules.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  strings = await import('../../src/static/sdk-libs/embed/strings.js');
});

const mounted: any[] = [];
beforeEach(() => {
  mem.clear(); touched.length = 0; beforeWrite = null;
  auth.session = SESSION; auth.signInGives = null; auth.signInCalls = 0;
  ops.forgetDeclines();
});
afterEach(() => { while (mounted.length) mounted.pop().destroy(); g.document.body.children = []; });

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until<T>(fn: () => T, what: string): Promise<T> {
  for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await tick(); }
  throw new Error('waited for ' + what);
}

/** Mount a frame, send `ready` from it, and give back the application's side of the channel. */
function open(src = APP + '/', ask: string[] = ['identity', 'data'], extra: Record<string, any> = {}) {
  const frame = embed.mount(g.document.body, { src, title: 'Powersticks', maker: 'Bob', height: 560, ...extra });
  mounted.push(frame);
  const win = frame.iframe.contentWindow;
  const origin = new URL(src).origin;
  const answers: any[] = [];
  const events: any[] = [];
  let seq = 0;
  const app = {
    frame, win, answers, events, port: null as FakePort | null,
    ready(from = { source: win, origin }) {
      for (const f of [...winListeners]) f({ source: from.source, origin: from.origin, data: { protocol: 'msc-host/1', type: 'ready', ask } });
      const last = win.posted[win.posted.length - 1];
      if (last && last.transfer && last.transfer[0] !== app.port) {
        app.port = last.transfer[0];
        app.port!.onmessage = (e: any) => { if (e.data && e.data.event) events.push(e.data); else answers.push(e.data); };
      }
    },
    send(op: string, args?: any) { const id = 'r' + (++seq); app.port!.postMessage({ id, op, args }); return id; },
    answer(id: string) { return until(() => answers.find((a) => a.id === id), 'answer ' + id); },
    async call(op: string, args?: any) { return app.answer(app.send(op, args)); },
  };
  return app;
}

async function press(attr: string) { (await until(() => find(attr), 'button ' + attr)).click(); }

describe('the address check of mount()', () => {
  it('takes https, and http only for localhost and *.localhost', () => {
    expect(rules.checkSrc('https://a.example/x').key).toBe('embed.a.example');
    expect(rules.checkSrc('http://localhost:5173/').key).toBe('embed.localhost:5173');
    expect(rules.checkSrc('http://game.localhost/').origin).toBe('http://game.localhost');
    for (const bad of ['http://a.example/', 'javascript:alert(1)', 'data:text/html,x', 'https://u:p@a.example/', '', 'not a url']) {
      expect(() => rules.checkSrc(bad), bad).toThrow();
    }
    expect(() => embed.mount(g.document.body, { src: 'http://a.example/' })).toThrow(/https/);
  });

  it('makes the iframe with the protocol\'s attributes', () => {
    const { frame } = open();
    const a = frame.iframe.attrs;
    expect(a.sandbox).toBe('allow-scripts allow-same-origin allow-pointer-lock allow-forms');
    expect(a.allow).toBe('fullscreen; gamepad');
    expect(a.referrerpolicy).toBe('strict-origin-when-cross-origin');
    expect(a.loading).toBe('lazy');
    expect(a.src).toBe(APP + '/');
    expect(a.height).toBe('560');
    expect(frame.origin).toBe(APP);
  });
});

describe('the handshake', () => {
  it('answers ready with connect to the app origin, carrying exactly one port', () => {
    const app = open();
    app.ready();
    expect(app.win.posted).toHaveLength(1);
    const { msg, target, transfer } = app.win.posted[0];
    expect(msg).toEqual({ protocol: 'msc-host/1', type: 'connect' });
    expect(target).toBe(APP);
    expect(transfer).toHaveLength(1);
  });

  it('ignores a ready from another window, from another origin, or of another protocol', () => {
    const app = open();
    app.ready({ source: { postMessage() {} }, origin: APP });
    app.ready({ source: app.win, origin: 'https://evil.example' });
    app.ready({ source: app.win, origin: 'http://game.example' });
    for (const f of [...winListeners]) f({ source: app.win, origin: APP, data: { protocol: 'msc-host/2', type: 'ready' } });
    for (const f of [...winListeners]) f({ source: app.win, origin: APP, data: { protocol: 'msc-host/1', type: 'connect' } });
    expect(app.win.posted).toHaveLength(0);
  });

  it('answers only over the port, never to a window', async () => {
    const app = open();
    app.ready();
    const a = await app.call('hello', { ask: ['identity'] });
    expect(a.ok).toBe(true);
    expect(app.win.posted).toHaveLength(1);   // the connect, and nothing after it
  });

  it('a second ready (the application reloaded) gets a new channel, and the old port is closed', async () => {
    const app = open();
    app.ready();
    const first = app.frame && app.port!;
    const hostOld = first.other!;
    app.ready();
    expect(app.win.posted).toHaveLength(2);
    expect(app.port).not.toBe(first);
    expect(hostOld.closed).toBe(true);
    expect((await app.call('hello', {})).ok).toBe(true);
  });

  it('destroy() removes the iframe, closes the port, and stops listening', () => {
    const app = open();
    app.ready();
    const hostPort = app.port!.other!;
    const frame = mounted.pop();
    frame.destroy();
    expect(hostPort.closed).toBe(true);
    expect(g.document.body.children).not.toContain(frame.iframe);
    app.ready();
    expect(app.win.posted).toHaveLength(1);
  });
});

describe('hello and identity', () => {
  it('hello needs nothing and says who is signed in and what is allowed', async () => {
    auth.session = null;
    const app = open();
    app.ready();
    const a = await app.call('hello', { ask: ['identity', 'data', 'money'] });
    expect(a.result).toEqual({ host: { name: 'AIMEAT', version: '1.0.0' }, ops: ['hello', 'identity', 'data.get', 'data.set', 'data.list', 'data.remove'], signedIn: false, granted: [] });
    expect(find('allow')).toBeUndefined();
  });

  it('identity asks once, shows the address first and the title only as what the application says', async () => {
    const app = open();
    app.ready();
    const id1 = app.send('identity', {});
    await until(() => find('allow'), 'dialog');
    const text = dialogText();
    expect(text.indexOf(APP)).toBeGreaterThan(-1);
    expect(text.indexOf(APP)).toBeLessThan(text.findIndex((t: string) => t.includes('Powersticks')));
    expect(text).toContain('The application says its name is Powersticks.');
    expect(text).toContain('The application says Bob made it.');
    expect(text).toContain('see your name');
    expect(text).toContain('save its own data in your AIMEAT, nothing else');
    await press('allow');
    const a1 = await app.answer(id1);
    expect(a1.result.name).toBe('Alice Doe');
    expect(a1.result.id).toMatch(/^[0-9a-f-]{36}$/);
    const rec = mem.get(KEY)!.value;
    expect(rec).toMatchObject({ app: APP, id: a1.result.id, granted: ['identity', 'data'], items: {} });
    expect(typeof rec.grantedAt).toBe('string');
    const a2 = await app.call('identity', {});
    expect(a2.result).toEqual(a1.result);
    expect(find('allow')).toBeUndefined();
    expect((await app.call('hello', {})).result.granted).toEqual(['identity', 'data']);
  });

  it('the question about identity says that the application knows the person again on every visit', async () => {
    const app = open();
    app.ready();
    app.send('identity', {});
    await until(() => find('allow'), 'dialog');
    expect(dialogText()).toContain('recognise you on every visit by an identifier that stays the same. Other applications get a different one');
    await press('not-now');
  });

  it('Not now answers denied, and is kept until the page reloads', async () => {
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await press('not-now');
    expect((await app.answer(id)).error.code).toBe('denied');
    expect(mem.has(KEY)).toBe(false);
    const again = await app.call('data.list', {});
    expect(again.error.code).toBe('denied');
    expect(find('allow')).toBeUndefined();
  });

  it('two requests waiting for the same permission share one dialog and its answer', async () => {
    const app = open();
    app.ready();
    const a = app.send('identity', {});
    const b = app.send('data.list', {});
    await press('allow');
    expect((await app.answer(a)).ok).toBe(true);
    expect((await app.answer(b)).result).toEqual([]);
    expect(find('allow')).toBeUndefined();
  });

  it('a person who is not signed in is asked to sign in; declining answers not_signed_in', async () => {
    auth.session = null;
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await press('not-now');
    expect((await app.answer(id)).error.code).toBe('not_signed_in');
    expect(auth.signInCalls).toBe(0);
  });

  it('signing in from the dialog uses the host\'s sign-in, then asks the permission', async () => {
    auth.session = null;
    auth.signInGives = SESSION;
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await press('sign-in');
    await press('allow');
    expect((await app.answer(id)).result.name).toBe('Alice Doe');
    expect(auth.signInCalls).toBe(1);
  });

  it('a sign-in that brings no session answers not_signed_in', async () => {
    auth.session = null;
    auth.signInGives = null;
    const app = open();
    app.ready();
    const id = app.send('data.list', {});
    await press('sign-in');
    expect((await app.answer(id)).error.code).toBe('not_signed_in');
  });
});

/** An application the person already allowed both capabilities. */
async function allowed(src = APP + '/') {
  const app = open(src);
  app.ready();
  const id = app.send('hello', {});
  await app.answer(id);
  const l = app.send('data.list', {});
  await press('allow');
  await app.answer(l);
  return app;
}

describe('the data operations', () => {
  it('set, get, list and remove the application\'s own items', async () => {
    const app = await allowed();
    const s = await app.call('data.set', { name: 'save', value: { level: 3 } });
    expect(s.result).toMatchObject({ name: 'save', bytes: 11 });
    expect(typeof s.result.updatedAt).toBe('string');
    expect((await app.call('data.get', { name: 'save' })).result).toEqual({ level: 3 });
    expect((await app.call('data.get', { name: 'none' })).result).toBeNull();
    expect((await app.call('data.list', {})).result).toEqual([{ name: 'save', bytes: 11, updatedAt: s.result.updatedAt }]);
    expect((await app.call('data.remove', { name: 'save' })).result).toEqual({ removed: true });
    expect((await app.call('data.remove', { name: 'save' })).result).toEqual({ removed: false });
    expect(mem.get(KEY)!.value.items).toEqual({});
  });

  it('a write keeps another tab\'s write made between the read and the write', async () => {
    const app = await allowed();
    beforeWrite = (key) => {
      const r = mem.get(key)!;
      const v = structuredClone(r.value);
      v.items.other = { value: 'from the other tab', updatedAt: 'x' };
      mem.set(key, { value: v, version: r.version + 1 });
    };
    expect((await app.call('data.set', { name: 'mine', value: 1 })).ok).toBe(true);
    expect(Object.keys(mem.get(KEY)!.value.items).sort()).toEqual(['mine', 'other']);
  });

  it('reads and writes nothing but the application\'s own record', async () => {
    mem.set('embed.other.example', { value: { app: 'https://other.example', id: 'x', granted: ['data'], grantedAt: '', items: { save: { value: 'theirs', updatedAt: '' } } }, version: 1 });
    mem.set('profile', { value: { secret: true }, version: 1 });
    const app = await allowed();
    await app.call('data.set', { name: 'embed.other.example', value: 'mine' });
    await app.call('data.get', { name: 'profile', key: 'profile' });
    await app.call('data.list', { key: 'embed.other.example' });
    await app.call('data.remove', { name: 'save', key: 'embed.other.example' });
    await app.call('identity', { key: 'profile' });
    const keys = new Set(touched.map((t) => t.split(' ')[1]));
    expect([...keys]).toEqual([KEY]);
    expect(mem.get('embed.other.example')!.value.items.save.value).toBe('theirs');
    expect(mem.get('profile')!.value).toEqual({ secret: true });
  });

  it('refuses a record under the same key that belongs to another origin', async () => {
    mem.set('embed.localhost:5173', { value: { app: 'https://localhost:5173', id: 'x', granted: ['data'], grantedAt: '', items: {} }, version: 1 });
    const app = open('http://localhost:5173/');
    app.ready();
    const a = await app.call('data.list', {});
    expect(a.error.code).toBe('failed');
    expect(mem.get('embed.localhost:5173')!.version).toBe(1);
  });
});

describe('the limits and the refusals', () => {
  it('refuses a bad name, a missing or non-JSON value, an unknown op and bad args, before any dialog', async () => {
    const app = open();
    app.ready();
    expect((await app.call('data.get', { name: '' })).error.code).toBe('bad_request');
    expect((await app.call('data.get', { name: 'a/b' })).error.code).toBe('bad_request');
    expect((await app.call('data.set', { name: 'x'.repeat(65), value: 1 })).error.code).toBe('bad_request');
    expect((await app.call('data.set', { name: 'ok' })).error.code).toBe('bad_request');
    expect((await app.call('data.remove', {})).error.code).toBe('bad_request');
    expect((await app.call('data.delete', {})).error.code).toBe('not_supported');
    expect((await app.call('data.get', [1])).error.code).toBe('bad_request');
    expect(find('allow')).toBeUndefined();
    expect(touched).toEqual([]);
  });

  it('ignores a message with no usable id, since no answer could name it', async () => {
    const frame = { origin: APP, key: KEY, ask: [], limiter: rules.rateLimiter(30, 1000) };
    expect(await ops.handleRequest(frame, { op: 'hello' })).toBeNull();
    expect(await ops.handleRequest(frame, { id: 7, op: 'hello' })).toBeNull();
    expect(await ops.handleRequest(frame, null)).toBeNull();
    expect(await ops.handleRequest(frame, { id: 'x'.repeat(201), op: 'hello' })).toBeNull();
  });

  it('a value over 256 kB, a 21st item and more than 900 kB in all are too_large', async () => {
    const app = await allowed();
    const big = 'x'.repeat(256 * 1024);
    expect((await app.call('data.set', { name: 'big', value: big })).error.code).toBe('too_large');
    const chunk = 'y'.repeat(200 * 1024);
    for (let i = 0; i < 4; i++) expect((await app.call('data.set', { name: 'c' + i, value: chunk })).ok).toBe(true);
    expect((await app.call('data.set', { name: 'c4', value: chunk })).error.code).toBe('too_large');
    expect((await app.call('data.set', { name: 'c0', value: 'small' })).ok).toBe(true);   // replacing an item counts its new size
    for (let i = 4; i < 20; i++) expect((await app.call('data.set', { name: 'c' + i, value: i })).ok).toBe(true);
    expect((await app.call('data.set', { name: 'c20', value: 1 })).error.code).toBe('too_large');
    expect(Object.keys(mem.get(KEY)!.value.items)).toHaveLength(20);
  });

  it('answers too_many past 30 requests a second from one frame', async () => {
    const frame = { origin: APP, key: KEY, ask: [], limiter: rules.rateLimiter(30, 1000) };
    for (let i = 0; i < 30; i++) expect((await ops.handleRequest(frame, { id: 'h' + i, op: 'hello' }, 1000)).ok).toBe(true);
    const over = await ops.handleRequest(frame, { id: 'h30', op: 'hello' }, 1500);
    expect(over.error.code).toBe('too_many');
    expect((await ops.handleRequest(frame, { id: 'h31', op: 'hello' }, 2001)).ok).toBe(true);
  });
});

describe('grants, revoke and signed-out', () => {
  it('grants() lists the person\'s applications with their items and size', async () => {
    const app = await allowed();
    await app.call('data.set', { name: 'save', value: { level: 3 } });
    expect(await embed.grants()).toEqual([{ app: APP, granted: ['identity', 'data'], grantedAt: expect.any(String), items: 1, bytes: 11 }]);
  });

  it('revoke() takes the permission back, keeps the items, and sends revoked to the open frame', async () => {
    const app = await allowed();
    await app.call('data.set', { name: 'save', value: 1 });
    expect(await embed.revoke(APP)).toEqual({ revoked: true, forgotten: false });
    await until(() => app.events.length, 'event');
    expect(app.events).toEqual([{ event: 'revoked' }]);
    expect(mem.get(KEY)!.value.granted).toEqual([]);
    expect(mem.get(KEY)!.value.items.save.value).toBe(1);
    const id = app.send('data.get', { name: 'save' });
    await press('not-now');
    expect((await app.answer(id)).error.code).toBe('denied');
  });

  it('revoke() with forget removes the record', async () => {
    await allowed();
    expect(await embed.revoke(APP + '/', { forget: true })).toEqual({ revoked: true, forgotten: true });
    expect(mem.has(KEY)).toBe(false);
  });

  it('sends signed-out to every open frame when the person signs out', async () => {
    const app = open();
    app.ready();
    for (const fn of authEvents.logout ?? []) fn();
    await until(() => app.events.length, 'event');
    expect(app.events).toEqual([{ event: 'signed-out' }]);
  });
});

/** Sign in as `session` (null signs out), and send the event aimeat-auth sends. */
function person(session: any) {
  auth.session = session;
  for (const fn of [...(authEvents[session ? 'login' : 'logout'] ?? [])]) fn();
}
const BOB = { ...SESSION, owner: 'bob', ghii: 'bob@n1', displayName: 'Bob Roe' };
const dialogs = () => walk(g.document.body).filter((e) => e.attrs?.role === 'dialog');
/** Let everything that can happen without the person happen. */
const quiet = async () => { for (let i = 0; i < 20; i++) await tick(); };

describe('one sign-in question per application', () => {
  afterEach(() => { g.document.body.children = []; person(SESSION); });

  it('many requests share one dialog, and Not now is kept until somebody signs in', async () => {
    person(null);
    const app = open();
    app.ready();
    const ids = ['identity', 'data.list', 'identity', 'data.list'].map((op) => app.send(op, {}));
    await until(() => find('sign-in'), 'dialog');
    await quiet();
    expect(dialogs()).toHaveLength(1);
    await press('not-now');
    for (const id of ids) expect((await app.answer(id)).error.code).toBe('not_signed_in');
    expect((await app.call('identity', {})).error.code).toBe('not_signed_in');
    await quiet();
    expect(dialogs()).toHaveLength(0);
    person(SESSION);
    const id = app.send('identity', {});
    await press('allow');
    expect((await app.answer(id)).result.name).toBe('Alice Doe');
  });

  it('one sign-in answers every waiting request, with one permission question after it', async () => {
    person(null);
    auth.signInGives = SESSION;
    const app = open();
    app.ready();
    const a = app.send('identity', {});
    const b = app.send('data.list', {});
    await press('sign-in');
    await press('allow');
    expect((await app.answer(a)).result.name).toBe('Alice Doe');
    expect((await app.answer(b)).result).toEqual([]);
    expect(auth.signInCalls).toBe(1);
    await quiet();
    expect(dialogs()).toHaveLength(0);
  });

  it('a sign-in window that was closed asks again at the next request', async () => {
    person(null);
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await press('sign-in');
    expect((await app.answer(id)).error.code).toBe('not_signed_in');
    const again = app.send('identity', {});
    await press('not-now');
    expect((await app.answer(again)).error.code).toBe('not_signed_in');
  });

  it('a question that waits behind another one does not open when the person signed in meanwhile', async () => {
    person(null);
    auth.signInGives = SESSION;
    const one = open();
    const two = open('https://other.example/');
    one.ready(); two.ready();
    const a = one.send('identity', {});
    const b = two.send('identity', {});
    await press('sign-in');
    await press('allow');
    await one.answer(a);
    await press('allow');
    expect((await two.answer(b)).ok).toBe(true);
    expect(auth.signInCalls).toBe(1);
  });

  it('signing in elsewhere on the page answers the open question', async () => {
    person(null);
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await until(() => find('sign-in'), 'dialog');
    person(SESSION);
    await press('allow');
    expect((await app.answer(id)).result.name).toBe('Alice Doe');
    expect(auth.signInCalls).toBe(0);
  });

  it('the questions of a destroyed frame go with it, the open one and the waiting one', async () => {
    person(null);
    const one = open();
    const two = open('https://other.example/');
    one.ready(); two.ready();
    one.send('identity', {});
    await until(() => find('sign-in'), 'dialog');
    two.send('identity', {});
    await quiet();
    two.frame.destroy();
    one.frame.destroy();
    await quiet();
    expect(dialogs()).toHaveLength(0);
    const fresh = open();
    fresh.ready();
    const id = fresh.send('identity', {});
    await press('not-now');
    expect((await fresh.answer(id)).error.code).toBe('not_signed_in');
  });

  it('a question two frames of one application wait for stays while one of them is there', async () => {
    const one = open(); const two = open();
    one.ready(); two.ready();
    one.send('identity', {});
    await until(() => find('allow'), 'dialog');
    const id = two.send('identity', {});
    await quiet();
    one.frame.destroy();
    await press('allow');
    expect((await two.answer(id)).result.name).toBe('Alice Doe');
  });
});

describe('an answer belongs to the person who gave it', () => {
  afterEach(() => { g.document.body.children = []; person(SESSION); });

  it('Not now of one person does not answer for the next one', async () => {
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await press('not-now');
    expect((await app.answer(id)).error.code).toBe('denied');
    person(null); person(BOB);
    const next = app.send('identity', {});
    await press('allow');
    expect((await app.answer(next)).result.name).toBe('Bob Roe');
  });

  it('a renewed session of the same person keeps Not now, and an open question stays open', async () => {
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await until(() => find('allow'), 'dialog');
    person({ ...SESSION });
    await quiet();
    expect(dialogs()).toHaveLength(1);
    await press('not-now');
    await app.answer(id);
    person({ ...SESSION });
    expect((await app.call('identity', {})).error.code).toBe('denied');
  });

  for (const [what, next, code] of [
    ['another person', BOB, 'failed'],
    ['the namesake on another server', { ...SESSION, ghii: 'alice@n2' }, 'failed'],
    ['nobody', null, 'not_signed_in'],
  ] as const) {
    it('an open permission question closes when ' + what + ' is signed in, and nothing is allowed', async () => {
      const app = open();
      app.ready();
      const id = app.send('identity', {});
      await until(() => find('allow'), 'dialog');
      person(next);
      expect((await app.answer(id)).error.code).toBe(code);
      expect(dialogs()).toHaveLength(0);
      expect(mem.has(KEY)).toBe(false);
    });
  }

  it('an Allow is not written for a person who came without an event', async () => {
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await until(() => find('allow'), 'dialog');
    auth.session = BOB;   // another tab's cookie, adopted at a token renewal
    await press('allow');
    expect((await app.answer(id)).error.code).toBe('failed');
    expect(mem.has(KEY)).toBe(false);
  });
});

describe('the primary button right after the dialog opens', () => {
  /** A press of the pointer, as a browser reports it (`detail` counts the clicks). */
  const pointer = (attr: string) => { for (const f of find(attr).listeners.click) f({ detail: 1, pointerType: 'mouse' }); };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('does not take a pointer press meant for the application, and shows that it is not ready', async () => {
    const app = open();
    app.ready();
    const id = app.send('identity', {});
    await until(() => find('allow'), 'dialog');
    expect(find('allow').attrs['aria-disabled']).toBe('true');
    expect(find('allow').attrs.disabled).toBeUndefined();   // it keeps its place in the tab order
    pointer('allow');
    await quiet();
    expect(dialogs()).toHaveLength(1);
    expect(mem.has(KEY)).toBe(false);
    while (find('allow').attrs['aria-disabled'] !== 'false') await wait(50);
    pointer('allow');
    expect((await app.answer(id)).result.name).toBe('Alice Doe');
  });

  it('Not now, Escape and a key press work at once', async () => {
    const app = open();
    app.ready();
    const first = app.send('identity', {});
    await until(() => find('not-now'), 'dialog');
    pointer('not-now');
    expect((await app.answer(first)).error.code).toBe('denied');
    ops.forgetDeclines();
    const second = app.send('identity', {});
    await until(() => find('allow'), 'dialog');
    const scrim = walk(g.document.body).find((e) => e.className === 'aimeat-embed-scrim');
    for (const f of scrim.listeners.keydown) f({ key: 'Escape' });
    expect((await app.answer(second)).error.code).toBe('denied');
    ops.forgetDeclines();
    const third = app.send('identity', {});
    await until(() => find('allow'), 'dialog');
    for (const f of find('allow').listeners.click) f({ detail: 0, pointerType: '' });   // Enter, Space, a screen reader
    expect((await app.answer(third)).ok).toBe(true);
  });
});

describe('the dialog strings', () => {
  const keys = ['consent.title', 'consent.address', 'consent.saysTitle', 'consent.saysMaker', 'consent.asks',
    'consent.identity', 'consent.data', 'consent.allow', 'consent.notNow', 'signIn.title', 'signIn.lead', 'signIn.button', 'signIn.notNow'];
  for (const lang of ['en', 'fi', 'es']) {
    it(`every key resolves in ${lang}, in that language`, () => {
      for (const k of keys) {
        const v = strings.STRINGS[lang][k.split('.')[0]][k.split('.')[1]];
        expect(typeof v, lang + ' ' + k).toBe('string');
        expect(strings.pick(k, lang, { title: 'T', maker: 'M' })).not.toMatch(/\{\{/);
      }
    });
  }
});
