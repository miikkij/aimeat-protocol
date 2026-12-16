/**
 * @file sdk-auth-modal-optional-email.test.ts
 * @description The sign-in modal's Create account path on a node WITHOUT the email gate
 *   (src/static/sdk-libs/auth/modal.js, modal-email-step.js): on a node that sends mail the form has
 *   an optional email field with the one reason to fill it in, because a forgotten password is reset
 *   only through an email (decided 2026-11-28, Jouni). Driven against the same DOM stub as
 *   sdk-auth-modal-signup.test.ts: elements known by id, rebuilt on every innerHTML write.
 *
 *   PASS CRITERION: no address → the account is made exactly as before (auth.register, no code step);
 *   an address → POST /v1/ghii carries it and the code step opens with "Confirm later"; a malformed
 *   address is refused before any request and a taken one after it, both under the form with what was
 *   typed still in it and the reason in the dialog's words; a node that sends no mail shows no field.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-modal-optional-email.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  api: null as any,
  auth: null as any,
}));

vi.mock('../../src/static/sdk-libs/auth/session.js', () => ({
  api: (...a: any[]) => h.api(...a),
  auth: new Proxy({}, { get: (_t, k) => h.auth[k] }),
  restoreSessionFromCookie: async () => null,
}));
vi.mock('../../src/static/sdk-libs/auth/i18n.js', () => ({
  MODAL_LANG_KEY: 'aimeat-lang',
  MODAL_LANGS: ['en', 'fi', 'es'],
  currentModalLang: () => 'fi',
  // The dictionary never arrives: the dialog keeps the words it drew with, the English fallbacks.
  loadModalI18n: () => new Promise(() => {}),
}));

const g = globalThis as any;

function makeElement(tag: string, id: string, hidden: boolean): any {
  const listeners: Record<string, Array<(e: any) => void>> = {};
  return {
    tag, id, value: '', disabled: false, textContent: '',
    style: { display: hidden ? 'none' : '' },
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(t: string, fn: any) { (listeners[t] ??= []).push(fn); },
    dispatchEvent() {},
    focus() {},
    setSelectionRange() {},
    querySelectorAll: () => [],
    click() { if (!this.disabled) (listeners.click ?? []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} })); },
  };
}

let registry = new Map<string, any>();
let modalEl: any = null;

function makeModal(): any {
  let html = '';
  const el: any = {
    id: '', style: {},
    set innerHTML(v: string) {
      html = v;
      registry = new Map();
      const re = /<(\w+)([^>]*?)\sid="([^"]+)"([^>]*)>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(v))) {
        const attrs = m[2] + m[4];
        registry.set(m[3], makeElement(m[1], m[3], /style="display:none"/.test(attrs)));
      }
    },
    get innerHTML() { return html; },
    querySelector(sel: string) {
      if (sel === 'button:disabled') {
        for (const e of registry.values()) if (e.tag === 'button' && e.disabled) return e;
      }
      return null;
    },
    querySelectorAll: () => [],
    remove() { modalEl = null; registry = new Map(); },
  };
  return el;
}

/** The browser globals, with the node's auth prelude. */
function installDom(authCfg: Record<string, unknown>) {
  g.location = { origin: 'https://node.test', protocol: 'https:', host: 'node.test', hostname: 'node.test', search: '', pathname: '/', hash: '', href: 'https://node.test/' };
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.document = {
    documentElement: { dataset: {}, getAttribute: () => null, setAttribute() {}, removeAttribute() {} },
    head: { appendChild() {} },
    body: { appendChild() {}, contains: () => !!modalEl },
    cookie: '', readyState: 'complete',
    querySelector: () => null, querySelectorAll: () => [],
    getElementById: (id: string) => (id === 'aimeat-modal' ? modalEl : registry.get(id) ?? null),
    createElement: (tag: string) => {
      if (tag === 'div' && !modalEl) { modalEl = makeModal(); return modalEl; }
      return { style: {}, textContent: '', get innerHTML() { return String(this.textContent); } };
    },
    addEventListener() {}, removeEventListener() {},
  };
  g.window = {
    __AIMEAT_SDK_CFG__: { nodeId: 'n1', baseUrl: 'https://node.test' },
    __AIMEAT_AUTH_CFG__: { providers: [], ...authCfg },
    location: g.location,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    matchMedia: () => ({ matches: false }),
  };
}

function apiError(code: string, message: string, details?: unknown) {
  return Object.assign(new Error(message), { code, details });
}
const settle = () => new Promise(r => setTimeout(r, 0));
const focusTimer = () => new Promise(r => setTimeout(r, 60));
const $ = (id: string) => registry.get(id);

let showLoginModal: any;
let calls: Array<{ path: string; body: any }>;

/** Open the dialog on Create account and fill it in; `email` '' leaves the optional field empty. */
function fillCreate(email: string) {
  modalEl = null;
  showLoginModal({ tab: 'register', i18n: {} }, () => {});
  $('aimeat-reg-username').value = 'newperson';
  if (email) $('aimeat-reg-email').value = email;
  $('aimeat-reg-password').value = 'correct-horse-9';
  $('aimeat-reg-displayname').value = 'New Person';
}

describe('Create account without the email gate, on a node that sends mail', () => {
  beforeAll(async () => {
    installDom({ emailRequired: false, emailLogin: true });
    vi.resetModules();
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    ({ showLoginModal } = await import('../../src/static/sdk-libs/auth/modal.js'));
  });
  afterEach(focusTimer);
  beforeEach(() => {
    calls = [];
    h.auth = {
      loginWithPassword: vi.fn(async () => ({})),
      register: vi.fn(async () => ({})),
      signInWithPasskey: vi.fn(),
    };
    h.api = async (path: string, opts: any) => {
      calls.push({ path, body: opts?.body ? JSON.parse(opts.body) : null });
      if (path === '/v1/ghii') return { ok: true, data: { verification_id: 'ver-opt' } };
      if (path === '/v1/ghii/verify-email') return { ok: true, data: {} };
      throw new Error('unexpected ' + path);
    };
  });

  it('offers the email as optional, with the reason to give one, and no second note', () => {
    modalEl = null;
    showLoginModal({ tab: 'register', i18n: {} }, () => {});
    const markup = modalEl.innerHTML as string;
    expect($('aimeat-reg-email')).toBeTruthy();
    expect(markup).toContain('A forgotten password can be reset only through an email.');
    expect(markup).toContain('<span class="aimeat-opt">optional</span>');
    expect(markup).not.toContain('Add an email later in your settings');
  });

  it('without an address makes the account exactly as before', async () => {
    fillCreate('');
    $('aimeat-reg-btn').click();
    await settle(); await settle();
    expect(h.auth.register).toHaveBeenCalledWith('newperson', 'New Person', { password: 'correct-horse-9', locale: 'fi' });
    expect(calls).toEqual([]);
    expect(modalEl).toBeNull();
  });

  it('with an address creates the account with it and opens the code step with "Confirm later"', async () => {
    fillCreate('new@example.com');
    $('aimeat-reg-btn').click();
    await settle(); await settle();
    expect(h.auth.register).not.toHaveBeenCalled();
    expect(calls[0].path).toBe('/v1/ghii');
    expect(calls[0].body).toMatchObject({ username: 'newperson', email: 'new@example.com', password: 'correct-horse-9', display_name: 'New Person' });
    expect($('aimeat-email-view').style.display).toBe('');
    expect($('aimeat-em-step2').style.display).toBe('');
    expect($('aimeat-em-later').style.display).toBe('');

    // The code confirms the address and signs the person in, as under the gate.
    await focusTimer();
    $('aimeat-em-code').value = '123456';
    $('aimeat-em-confirm').click();
    await settle(); await settle();
    expect(calls.at(-1)).toEqual({ path: '/v1/ghii/verify-email', body: { verification_id: 'ver-opt', code: '123456' } });
    expect(h.auth.loginWithPassword).toHaveBeenCalledWith('newperson', 'correct-horse-9');
    expect(modalEl).toBeNull();
  });

  it('"Confirm later" signs the person in with the address unconfirmed', async () => {
    fillCreate('new@example.com');
    $('aimeat-reg-btn').click();
    await settle(); await settle();
    await focusTimer();
    $('aimeat-em-later').click();
    await settle(); await settle();
    expect(calls.map(c => c.path)).toEqual(['/v1/ghii']);
    expect(h.auth.loginWithPassword).toHaveBeenCalledWith('newperson', 'correct-horse-9');
    expect(modalEl).toBeNull();
  });

  it('a malformed address is refused before any request, with everything typed kept', async () => {
    fillCreate('not-an-address');
    $('aimeat-reg-btn').click();
    await settle();
    expect(calls).toEqual([]);
    expect(h.auth.register).not.toHaveBeenCalled();
    expect($('aimeat-reg-error').style.display).toBe('block');
    expect($('aimeat-reg-error').textContent).toBe('Please enter a valid email address.');
    expect($('aimeat-reg-username').value).toBe('newperson');
    expect($('aimeat-reg-email').value).toBe('not-an-address');
  });

  it('a taken address comes back to the form with the reason, and nothing typed is lost', async () => {
    h.api = async (path: string, opts: any) => {
      calls.push({ path, body: opts?.body ? JSON.parse(opts.body) : null });
      throw apiError('EMAIL_TAKEN', 'That email is already associated with another account.');
    };
    fillCreate('taken@example.com');
    $('aimeat-reg-btn').click();
    await settle(); await settle();
    expect(calls.map(c => c.path)).toEqual(['/v1/ghii']);
    expect($('aimeat-modal-body').style.display).toBe('');
    expect($('aimeat-email-view').style.display).toBe('none');
    expect($('aimeat-reg-error').style.display).toBe('block');
    expect($('aimeat-reg-error').textContent).toBe('That email is already in use on another account. Give another address.');
    expect($('aimeat-reg-username').value).toBe('newperson');
    expect($('aimeat-reg-email').value).toBe('taken@example.com');
    expect($('aimeat-reg-password').value).toBe('correct-horse-9');
    expect(h.auth.loginWithPassword).not.toHaveBeenCalled();
  });

  it('an address the node calls malformed comes back to the form in the dialog\'s words', async () => {
    h.api = async (path: string) => {
      calls.push({ path, body: null });
      throw apiError('VALIDATION_ERROR', 'Pyynnön tiedot eivät kelpaa', [{ field: 'email', message: 'Invalid email' }]);
    };
    fillCreate('odd@example.com');
    $('aimeat-reg-btn').click();
    await settle(); await settle();
    expect($('aimeat-modal-body').style.display).toBe('');
    expect($('aimeat-reg-error').textContent).toBe('Please enter a valid email address.');
    expect($('aimeat-reg-email').value).toBe('odd@example.com');
  });
});

describe('Create account on a node that sends no mail', () => {
  beforeAll(async () => {
    installDom({ emailRequired: false, emailLogin: false });
    vi.resetModules();
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    ({ showLoginModal } = await import('../../src/static/sdk-libs/auth/modal.js'));
  });

  it('shows no email field: an address there could never reset a password', () => {
    modalEl = null;
    showLoginModal({ tab: 'register', i18n: {} }, () => {});
    expect($('aimeat-reg-email')).toBeUndefined();
    expect(modalEl.innerHTML).toContain('Add an email later in your settings');
  });
});
