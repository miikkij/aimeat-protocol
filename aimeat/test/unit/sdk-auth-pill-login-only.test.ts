/**
 * @file test/unit/sdk-auth-pill-login-only.test.ts
 * @description mountLoginButton given onLogin and no onSession on an app's page writes one console warning
 *   that names the fix (pass onSession, or the same function to both) and the pitfall id
 *   handle-both-auth-paths. That trap came back twice after it was retired: onLogin runs after a sign-in
 *   only, so an app that restores a saved session never starts its signed-in read. The warning is the
 *   only change: the markup and the callbacks (onLogin on a sign-in, not on a restore) are asserted the
 *   same with and without it. The node's own pages, which use onLogin for a sign-in on purpose, get none.
 *
 *   The harness is sdk-auth-pill.test.ts's: a stub container, a fake auth on the lib's real event bus.
 *   The warning is once per page load, so the cases that must not warn run before the one that does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-pill-login-only.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (aimeat-auth 1.17.1).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/static/sdk-libs/auth/modal.js', () => ({ showLoginModal: () => {} }));

const APEX = 'https://node.test';
const g = globalThis as any;
const store = new Map<string, string>();
const styles: Record<string, any> = {};
// The block the node writes into the head of every app it serves (_core/app-ref.js reads it).
let appRefBlock: any = null;

function makeContainer(): any {
  const els = new Map<string, any>();
  return {
    nodeType: 1, html: '',
    set innerHTML(v: string) { this.html = v; els.clear(); },
    get innerHTML() { return this.html; },
    querySelector: () => null,
    querySelectorAll: () => [],
    byId(id: string) {
      if (!this.html.includes(`id="${id}"`)) return null;
      if (!els.has(id)) els.set(id, { id, attrs: {}, addEventListener() {}, setAttribute() {} });
      return els.get(id);
    },
  };
}

let current: any = null;
let mountPill: any;
let events: any;
let warn: any;

beforeAll(async () => {
  g.location = { origin: APEX, protocol: 'https:', host: 'node.test', hostname: 'node.test', search: '', href: `${APEX}/` };
  Object.defineProperty(g, 'navigator', { value: { language: 'en-US' }, configurable: true, writable: true });
  g.localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k) : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };
  g.document = {
    documentElement: { dataset: {}, getAttribute: () => null, setAttribute() {}, removeAttribute() {} },
    head: { appendChild(st: any) { styles[st.id] = st; } },
    body: { appendChild() {} },
    cookie: '', readyState: 'complete',
    querySelector: () => null, querySelectorAll: () => [],
    getElementById: (id: string) => (id === 'aimeat-app-ref' ? appRefBlock : (styles[id] ?? current?.byId(id) ?? null)),
    createElement: () => ({
      style: {}, textContent: '', id: '',
      get innerHTML() { return String(this.textContent).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
    }),
    addEventListener() {}, removeEventListener() {},
  };
  g.window = {
    __AIMEAT_SDK_CFG__: { nodeId: 'n1', baseUrl: APEX },
    __AIMEAT_AUTH_CFG__: { providers: [] },
    location: g.location,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    matchMedia: () => ({ matches: false }),
  };
  ({ mountPill } = await import(new URL('../../src/static/sdk-libs/auth/pill.js', import.meta.url).href));
  events = await import(new URL('../../src/static/sdk-libs/auth/events.js', import.meta.url).href);
});

beforeEach(() => {
  store.clear();
  appRefBlock = null;
  for (const k of Object.keys(events.listeners)) events.listeners[k].length = 0;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

const SESSION = { owner: 'alice', ghii: 'alice@n1', displayName: 'Alice Doe', jwt: 'x.y.z' };
const onAppPage = () => { appRefBlock = { textContent: JSON.stringify({ owner: 'alice', app_id: 'notes.html' }) }; };
const loginOnlyWarnings = () => warn.mock.calls.filter((c: any[]) => String(c[0]).includes('handle-both-auth-paths'));

function fakeAuth(over: Record<string, any> = {}): any {
  return {
    getSession: () => null,
    login: vi.fn(async () => null), signIn: vi.fn(async () => null), logout: vi.fn(), manageGrant: vi.fn(async () => null),
    on: events.on, off: events.off,
    ...over,
  };
}

function mount(auth: any, opts: Record<string, any> = {}): any {
  current = makeContainer();
  mountPill(auth, current, opts);
  return current;
}

describe('mountLoginButton: onLogin without onSession', () => {
  it('the node\'s own pages (no app reference) get no warning', () => {
    mount(fakeAuth(), { onLogin: () => {} });
    expect(loginOnlyWarnings()).toHaveLength(0);
  });

  it('an app that passes onSession gets no warning', () => {
    onAppPage();
    mount(fakeAuth(), { onLogin: () => {}, onSession: () => {} });
    mount(fakeAuth(), { onSession: () => {} });
    expect(loginOnlyWarnings()).toHaveLength(0);
  });

  it('an app that passes the same function to both gets no warning', () => {
    onAppPage();
    const start = () => {};
    mount(fakeAuth(), { onLogin: start, onSession: start });
    expect(loginOnlyWarnings()).toHaveLength(0);
  });

  it('an app that passes onLogin alone gets one warning naming onSession and the pitfall, and the same pill', async () => {
    // The same mount on a page without the warning, for the markup and the callbacks to compare with.
    const plainLogin = vi.fn();
    const plain = mount(fakeAuth(), { onLogin: plainLogin });
    const plainHtml = plain.innerHTML;
    events.emit('login', SESSION, { restored: true });
    events.emit('logout');
    events.emit('login', SESSION, { restored: false });
    for (const k of Object.keys(events.listeners)) events.listeners[k].length = 0;

    onAppPage();
    const onLogin = vi.fn();
    const pill = mount(fakeAuth(), { onLogin });
    const lines = loginOnlyWarnings();
    expect(lines).toHaveLength(1);
    expect(String(lines[0][0])).toContain('onSession');
    expect(String(lines[0][0])).toContain('the same function as both onLogin and onSession');
    // Nothing else changed: the same markup, onLogin not called for a restore and called for a sign-in.
    expect(pill.innerHTML).toBe(plainHtml);
    events.emit('login', SESSION, { restored: true });
    expect(onLogin).not.toHaveBeenCalled();
    events.emit('logout');
    events.emit('login', SESSION, { restored: false });
    expect(onLogin).toHaveBeenCalledTimes(1);
    expect(onLogin.mock.calls).toEqual(plainLogin.mock.calls);
  });

  it('a second mount on the same page (a redraw) writes no second warning', () => {
    onAppPage();
    mount(fakeAuth(), { onLogin: () => {} });
    mount(fakeAuth(), { onLogin: () => {} });
    expect(loginOnlyWarnings()).toHaveLength(0);
  });
});
