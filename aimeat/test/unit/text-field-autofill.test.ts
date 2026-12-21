/**
 * @file test/unit/text-field-autofill.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser does not fill a hidden key: what a typed field tells the browser
 *   (public/js/autocomplete-for.js), and that the admin Config page's fields ask for it.
 *
 *   On 2026-12-14 Chrome filled the operator's saved password into a secret setting marked
 *   autocomplete="off" and the sign-in name into the text setting before it (wish
 *   wish-config-sivun-salaiset-kent-t-selain-ei-t-yt-niit).
 * @usage cd aimeat && pnpm exec vitest run test/unit/text-field-autofill.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-21 — A Config page secret stands in a form of its own (TextField ownForm), so
 *     Chrome logs no "Password field is not contained in a form".
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
// @ts-expect-error a browser module under public/ with no declaration file
import { autoCompleteFor } from '../../public/js/autocomplete-for.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, '..', '..', p), 'utf8');

describe('what a typed field tells the browser', () => {
  it('a hidden key password managers keep out of says new-password, which Chrome does not fill', () => {
    expect(autoCompleteFor({ keepOut: true, hidden: true })).toBe('new-password');
  });

  it('a kept-out field shown as typed says off, and an ordinary field leaves the browser its default', () => {
    expect(autoCompleteFor({ keepOut: true, hidden: false })).toBe('off');
    expect(autoCompleteFor({ keepOut: false, hidden: false })).toBeUndefined();
  });

  it('the page\'s own value wins, as for a real password field', () => {
    expect(autoCompleteFor({ autoComplete: 'current-password', keepOut: true, hidden: true })).toBe('current-password');
  });
});

describe('the fields read it', () => {
  it('TextField takes its autocomplete from the rule and drops input no person made on every kept-out field', () => {
    const src = read('public/components/TextField.js');
    expect(src).toContain('autoCompleteFor({ autoComplete, keepOut, hidden: !!(secret || unmanaged) })');
    expect(src).toMatch(/onInput=\$\{onInput \? \(e\) => \{ if \(!keepOut \|\| typedByPerson\(/);
  });

  it('the Config page keeps password managers out of a text setting and draws a secret as a hidden key', () => {
    const src = read('public/views/admin/config-tab.js');
    expect(src).toMatch(/<\$\{TextField\} noManager size="medium" ariaLabel=\$\{label\(p\)\}/);
    expect(src).toMatch(/<\$\{TextField\} unmanaged ownForm size="medium"/);
  });

  it('ownForm puts the field in a form that sends nothing, draws no box and names no sign-in', () => {
    const src = read('public/components/TextField.js');
    expect(src).toContain('<form class="text-field-form" onSubmit=${(e) => e.preventDefault()}>');
    expect(src).toContain('<input type="text" hidden autoComplete="off" tabIndex="-1" aria-hidden="true" />');
    expect(read('public/css/components/text-field.css')).toContain('.text-field-form { display: contents; }');
  });
});
