/**
 * @file sdk-auth-modal-providers-first.test.ts
 * @description The sign-in dialog (src/static/sdk-libs/auth/modal.js) puts the sign-in providers a
 *   node configured (Microsoft Entra, Google, an organisation's SSO) first in its body: above the
 *   passkey, the password form and both tabs, with the "or" line under them. Driven against a DOM
 *   stub that records the dialog's markup; the session core, the request helpers and the dictionary
 *   loader are mocked.
 *
 *   THE CASE. On an organisation node that signs in with Microsoft, "Continue with Microsoft" was the
 *   last thing in the dialog, under "or", and people created a password account instead.
 *
 *   FIRST FAIL: against modal.js v1.33.0 the Microsoft button stands after the password form and the
 *   register tab, and the "or" line before it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-modal-providers-first.test.ts
 * @version-history
 *   2026-12-16 -- Types follow the current code (check:test-types back to its baseline).
 *   2026-12-14 -- Initial.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../src/static/sdk-libs/auth/session.js', () => ({
  api: async () => ({ ok: true, data: {} }),
  auth: new Proxy({}, { get: () => () => null }),
  restoreSessionFromCookie: async () => null,
}));
vi.mock('../../src/static/sdk-libs/auth/http.js', () => ({
  api: async () => ({ ok: true, data: {} }),
  authApi: async () => ({ ok: true, data: {} }),
  sessionHeaders: () => ({}),
}));
vi.mock('../../src/static/sdk-libs/auth/i18n.js', () => ({
  MODAL_LANG_KEY: 'aimeat-lang',
  MODAL_LANGS: ['en', 'fi', 'es'],
  currentModalLang: () => 'en',
  loadModalI18n: async () => ({}),
}));

const g = globalThis as any;

function stubElement(): any {
  return {
    value: '', disabled: false, textContent: '', innerHTML: '', style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    getAttribute: () => null, setAttribute() {},
    addEventListener() {}, dispatchEvent() {}, focus() {}, setSelectionRange() {},
    querySelector: () => null, querySelectorAll: () => [],
  };
}

let modalEl: any = null;
let showLoginModal: any;

beforeAll(async () => {
  g.location = { origin: 'https://node.test', protocol: 'https:', host: 'node.test', hostname: 'node.test', search: '', pathname: '/', hash: '', href: 'https://node.test/' };
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.document = {
    documentElement: { dataset: {}, getAttribute: () => null, setAttribute() {}, removeAttribute() {} },
    head: { appendChild() {} },
    body: { appendChild() {}, contains: () => !!modalEl },
    cookie: '', readyState: 'complete',
    querySelector: () => null, querySelectorAll: () => [],
    getElementById: (id: string) => (id === 'aimeat-modal' ? modalEl : modalEl ? stubElement() : null),
    createElement: (tag: string) => {
      if (tag === 'div' && !modalEl) {
        modalEl = Object.assign(stubElement(), { id: '', remove() { modalEl = null; } });
        return modalEl;
      }
      return { style: {}, textContent: '', get innerHTML() { return String(this.textContent); } };
    },
    addEventListener() {}, removeEventListener() {},
  };
  g.window = {
    __AIMEAT_SDK_CFG__: { nodeId: 'n1', baseUrl: 'https://node.test' },
    __AIMEAT_AUTH_CFG__: {
      providers: [
        { id: 'entra', label: 'Continue with Microsoft', i18nKey: 'entraSignIn' },
        { id: 'google', label: 'Continue with Google', i18nKey: 'googleSignIn' },
      ],
    },
    location: g.location,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    matchMedia: () => ({ matches: false }),
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ showLoginModal } = await import('../../src/static/sdk-libs/auth/modal.js'));
});

/** The dialog's body as drawn: from its opening tag to the first sub-view after it. */
async function bodyHtml(opts: Record<string, unknown>): Promise<string> {
  modalEl = null;
  showLoginModal(Object.assign({ i18n: {} }, opts), () => {});
  for (let k = 0; k < 4; k++) await new Promise(r => setTimeout(r, 0));
  const html: string = modalEl.innerHTML;
  const start = html.indexOf('id="aimeat-modal-body"');
  expect(start, 'the dialog has a body').toBeGreaterThan(-1);
  return html.slice(start);
}

describe('the configured sign-in providers come first in the sign-in dialog', () => {
  it('on the sign-in tab, Microsoft and Google stand above the password form, with "or" under them', async () => {
    const body = await bodyHtml({});
    const entra = body.indexOf('data-provider="entra"');
    const google = body.indexOf('data-provider="google"');
    const or = body.indexOf('class="aimeat-or"');
    const signinTab = body.indexOf('id="aimeat-tab-signin"');
    const username = body.indexOf('id="aimeat-username"');
    const registerTab = body.indexOf('id="aimeat-tab-register"');
    expect(entra).toBeGreaterThan(-1);
    expect(entra).toBeLessThan(google);
    expect(google).toBeLessThan(or);
    expect(or).toBeLessThan(signinTab);
    expect(signinTab).toBeLessThan(username);
    // Nothing of the provider block is left after the tabs.
    expect(body.indexOf('data-provider=', registerTab)).toBe(-1);
  });

  it('on the register tab too, because one provider button both creates an account and signs in', async () => {
    const body = await bodyHtml({ tab: 'register' });
    expect(body.indexOf('data-provider="entra"')).toBeLessThan(body.indexOf('id="aimeat-reg-username"'));
    expect(body.match(/data-provider="entra"/g)).toHaveLength(1);
  });
});
