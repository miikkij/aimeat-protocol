/**
 * @file test/unit/sdk-auth-login-link-password.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The way to the password from the emailed-link step (decided 2026-11-30). The step
 *   opened first (a store-bought node) offers "Sign in with a password" as a button beside Send, not
 *   as a link under the notes; and the app consent page lets the node decide where the dialog opens,
 *   so on a node that was not bought from the store a person with a password meets the password
 *   field first. Before, the consent page forced the emailed link on every node, and on aimeat.io a
 *   person reached the password field only through Create account and back.
 * @version-history
 *   v1.0.3 — 2026-12-22 — The consent page's call may also carry `notice`, the sentence that the code that
 *     asks is not the app's published version; the node still decides where the dialog opens.
 *   v1.0.2 — 2026-12-21 — The consent page's call takes the tab the app asked for ('register' or 'key').
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-11-30 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');

let loginLinkViewHtml: (i: Record<string, string>, field: (l: string, input: string) => string, linkFirst: boolean, lang: string) => string;

beforeAll(async () => {
  const g = globalThis as any;
  g.window = g.window ?? {};
  g.window.__AIMEAT_AUTH_CFG__ = { emailLogin: true };
  g.location = g.location ?? { protocol: 'https:', origin: 'https://node.example', pathname: '/', search: '', hash: '', href: 'https://node.example/' };
  // The auth lib's modules read the page at import; nothing here draws, so an empty page will do.
  const el = (): any => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {}, addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } });
  g.document = g.document ?? {
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: el,
    addEventListener() {}, head: el(), body: el(), documentElement: { ...el(), lang: 'en' }, cookie: '',
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ loginLinkViewHtml } = await import('../../src/static/sdk-libs/auth/modal-login-link.js') as any);
});

const field = (label: string, input: string) => `<label>${label}</label>${input}`;
const I = { loginLinkUsePassword: 'Sign in with a password', backToLogin: 'Back to Login', loginLinkSend: 'Send the link' };

describe('the emailed-link step and the password', () => {
  it('opened first, the password is a button beside Send', () => {
    const html = loginLinkViewHtml(I, field, true, 'en');
    const actions = /<div class="aimeat-actions">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
    expect(actions).toContain('id="aimeat-ll-send"');
    expect(actions).toMatch(/<button id="aimeat-ll-back"[^>]*>Sign in with a password<\/button>/);
    // One way back, not a second link at the end.
    expect(html.match(/id="aimeat-ll-back"/g)).toHaveLength(1);
  });

  it('opened from the password form, the same button goes back to it', () => {
    const html = loginLinkViewHtml(I, field, false, 'en');
    expect(html).toMatch(/<button id="aimeat-ll-back"[^>]*>Back to Login<\/button>/);
  });

  it('the app consent page lets the node decide where the dialog opens', () => {
    const page = readFileSync(join(root, 'public', 'views', 'app-grant.js'), 'utf-8');
    expect(page).not.toMatch(/linkFirst:\s*true/);
    // The tab is 'register' or 'key' (the invitation-code step) when the app asked, else none.
    // Beside it only the words, and the sentence about a draft (v1.0.3).
    expect(page).toMatch(/showLoginModal\(\{ i18n, \.\.\.\(tab \? \{ tab \} : \{\}\), \.\.\.\(notice \? \{ notice \} : \{\}\) \}\)/);
    expect(page).toMatch(/prompt === 'create' \? 'register' : prompt === 'key' \? 'key' : ''/);
  });
});
