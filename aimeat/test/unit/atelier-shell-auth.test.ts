/**
 * @file test/unit/atelier-shell-auth.test.ts
 * @description Exercise the Atelier shell's public and private session transitions.
 * @version-history
 *   v1.1.0 - 2026-12-03 - The sign-in state: the bottom bar sits on the gated root and the stylesheet
 *     hides it, and the card stands at the top on a narrow or low window (atelier 0.73.1).
 *   v1.0.0 - 2026-09-09 - Cover stale-session logout, explicit logout and private re-login.
 */
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: any;
let app: (spec: any) => any;
let handle: any;
let session: any;
let callbacks: { onLogin: () => void; onLogout: () => void };

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  ({ app } = await import('../../src/static/sdk-libs/atelier/shell.js'));
});

beforeEach(() => {
  vi.useFakeTimers();
  session = null;
  (window as any).AIMEAT = { auth: {
    getSession: () => session,
    mountLoginButton: (_pill: any, handlers: typeof callbacks) => { callbacks = handlers; },
  } };
});

afterEach(() => {
  handle?.destroy();
  vi.clearAllTimers();
  vi.useRealTimers();
});
afterAll(() => restore());

function mount(requireLogin?: boolean) {
  const onReady = vi.fn();
  const onLogout = vi.fn();
  handle = app({ title: 'Session example', requireLogin, ambient: false, motion: false, onReady, onLogout });
  vi.advanceTimersByTime(1);
  return { onReady, onLogout };
}

describe('Atelier shell session transitions', () => {
  it.each(['stale stored session', 'explicit logout'])('keeps a public app open after %s', (reason) => {
    if (reason === 'explicit logout') session = { jwt: 'test-session' };
    const { onReady, onLogout } = mount(false);
    const content = document.createElement('button');
    content.textContent = 'Browse public content';
    handle.main.appendChild(content);
    session = null;
    callbacks.onLogout();
    vi.advanceTimersByTime(3000);
    expect(handle.el.classList.contains('ak-app--gate')).toBe(false);
    expect(handle.el.querySelector('.ak-app__status').hidden).toBe(true);
    expect(handle.main.contains(content)).toBe(true);
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([true, undefined])('gates a private app and boots again after login (requireLogin=%s)', (required) => {
    session = { jwt: 'first-session' };
    const { onReady, onLogout } = mount(required);
    expect(handle.el.classList.contains('ak-app--gate')).toBe(false);
    session = null;
    callbacks.onLogout();
    expect(handle.el.classList.contains('ak-app--gate')).toBe(true);
    expect(handle.el.querySelector('.ak-app__status').hidden).toBe(false);
    expect(onLogout).toHaveBeenCalledTimes(1);
    session = { jwt: 'second-session' };
    callbacks.onLogin();
    expect(handle.el.classList.contains('ak-app--gate')).toBe(false);
    expect(handle.el.querySelector('.ak-app__status').hidden).toBe(true);
    expect(onReady).toHaveBeenCalledTimes(2);
    expect(onReady).toHaveBeenLastCalledWith(session);
  });
});

describe('Atelier shell sign-in state: no navigation, the card at the top on a small window', () => {
  const sheet = (name: string) => readFileSync(new URL(`../../public/lib/aimeat-atelier/${name}`, import.meta.url), 'utf8');

  it('puts the bottom bar straight on the gated root, which the stylesheet hides it on', () => {
    handle = app({
      title: 'Session example', ambient: false, motion: false,
      navItems: [{ id: 'list', label: 'List' }, { id: 'settings', label: 'Settings' }],
    });
    vi.advanceTimersByTime(3000);
    expect(handle.el.classList.contains('ak-app--gate')).toBe(true);
    expect(handle.el.querySelector('.ak-app__status').hidden).toBe(false);
    expect(handle.el.querySelector('.ak-bottomnav').parentNode).toBe(handle.el);
  });

  it('hides every navigation while the gate stands', () => {
    expect(sheet('shell.css')).toMatch(/\n\.ak-app--gate > \.ak-bottomnav \{ display: none; \}/);
    // The side column stands inside the frame, which the gate hides whole.
    expect(sheet('workbench.css')).toMatch(/\n\.ak-app--gate \.ak-app__frame \{ display: none; \}/);
  });

  it('centres the card on a large window and puts it at the top on a narrow or low one', () => {
    const css = sheet('shell.css');
    expect(css).toMatch(/\n\.ak-app--gate \.ak-app__status:not\(\[hidden\]\) \{[^}]*justify-content: center;/);
    const small = css.match(/@media \(max-width: 1023px\), \(max-height: 700px\) \{\n([^}]*\})/);
    expect(small?.[1]).toMatch(/\.ak-app--gate \.ak-app__status:not\(\[hidden\]\) \{ justify-content: flex-start; \}/);
  });
});
