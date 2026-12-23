/**
 * @file sdk-auth-modal-code-labels.test.ts
 * @description The two emailed-code fields of the sign-in dialog have a label each
 *   (src/static/sdk-libs/auth/modal-recovery-views.js): the password reset asks for a reset code, and
 *   the email verification of a new account asks for a verification code. Both read modal.codeLabel
 *   until 2026-12-23, so a person creating an account saw "Reset code".
 *
 *   PASS CRITERION: with the words of locales/<lang>.json, the label drawn on #aimeat-fpw-code is the
 *   reset label and the label drawn on #aimeat-em-code is the verification label, in en, fi and es.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-modal-code-labels.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';

const g = globalThis as any;

let recoveryViewsHtml: (i: Record<string, string>, field: (label: string, input: string) => string) => string;

/** The label each input id is drawn with. */
function labelsFor(words: Record<string, string>): Map<string, string> {
  const labels = new Map<string, string>();
  recoveryViewsHtml(words, (label, input) => {
    labels.set(/\sid="([^"]+)"/.exec(input)?.[1] ?? '', label);
    return '';
  });
  return labels;
}

const modalWords = (lang: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../locales/${lang}.json`, import.meta.url), 'utf8')).modal;

describe('The code fields of the sign-in dialog', () => {
  beforeAll(async () => {
    g.location = { origin: 'https://node.test', protocol: 'https:', host: 'node.test', hostname: 'node.test', search: '', pathname: '/', hash: '', href: 'https://node.test/' };
    g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    g.document = {
      documentElement: { dataset: {}, getAttribute: () => null, setAttribute() {}, removeAttribute() {} },
      head: { appendChild() {} }, body: { appendChild() {} }, cookie: '', readyState: 'complete',
      querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
      createElement: () => ({ style: {}, textContent: '', get innerHTML() { return String(this.textContent); } }),
      addEventListener() {}, removeEventListener() {},
    };
    g.window = {
      __AIMEAT_SDK_CFG__: { nodeId: 'n1', baseUrl: 'https://node.test' },
      __AIMEAT_AUTH_CFG__: { providers: [] },
      location: g.location,
      addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
      matchMedia: () => ({ matches: false }),
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    ({ recoveryViewsHtml } = await import('../../src/static/sdk-libs/auth/modal-recovery-views.js'));
  });

  it.each([
    ['en', 'Reset code', 'Verification code'],
    ['fi', 'Palautuskoodi', 'Vahvistuskoodi'],
    ['es', 'Código de restablecimiento', 'Código de verificación'],
  ])('%s: the reset asks for "%s", the email verification for "%s"', (lang, reset, verification) => {
    const labels = labelsFor(modalWords(lang));
    expect(labels.get('aimeat-fpw-code')).toBe(reset);
    expect(labels.get('aimeat-em-code')).toBe(verification);
  });

  it('without a dictionary each field falls back to its own English label', () => {
    const labels = labelsFor({});
    expect(labels.get('aimeat-fpw-code')).toBe('Reset Code');
    expect(labels.get('aimeat-em-code')).toBe('Verification Code');
  });
});
