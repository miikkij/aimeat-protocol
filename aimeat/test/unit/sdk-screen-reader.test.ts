/**
 * @file sdk-screen-reader.test.ts
 * @description What the served libraries tell a screen reader, driven against a small DOM stub: the
 *   sign-in dialog's message lines and its Escape (src/static/sdk-libs/auth/modal-speech.js), and the
 *   skip link's words, which aimeat-header.js has without the locale file (header/skip-link.js).
 *
 *   THE CASE. The first run with NVDA 2026.2 and VoiceOver on 2026-12-22: a refused sign-in showed its
 *   reason and nothing was read; Escape was pressed three times with a username typed and the dialog
 *   stayed without a word; NVDA's first Tab went past the skip link, which came with the translations.
 *
 *   FIRST FAIL: modal-speech.js and SKIP_LABELS did not exist. The dialog's own Escape on the old
 *   source was seen in a browser on production: three presses, dialog open, nothing said.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-screen-reader.test.ts
 * @version-history
 *   2026-12-24 -- The note about a second Escape is an alert: the first VoiceOver run on the fixes.
 *   2026-12-23 -- The wordmark link has one text for a screen reader, a hidden AIMEAT: the second NVDA run.
 *   2026-12-22 -- The wordmark link is named by an image inside it, on every page that writes one.
 *   2026-12-22 -- Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let speech: any;
let skip: any;
beforeAll(async () => {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  speech = await import('../../src/static/sdk-libs/auth/modal-speech.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  skip = await import('../../src/static/sdk-libs/header/skip-link.js');
});

describe('Escape in the sign-in dialog', () => {
  let listeners: Array<(e: any) => void>;
  let note: { textContent: string };
  let open: boolean;
  let form: { locked: boolean; typed: boolean };
  const press = (key: string, extra = {}) => [...listeners].forEach((f) => f({ key, ...extra }));

  beforeEach(() => {
    listeners = [];
    note = { textContent: '' };
    open = true;
    form = { locked: false, typed: false };
    const modal = { remove: () => { open = false; } };
    (globalThis as any).document = {
      body: { contains: (el: unknown) => el === modal && open },
      getElementById: (id: string) => (id === 'aimeat-esc-note' ? note : null),
      addEventListener: (_t: string, f: any) => { listeners.push(f); },
      removeEventListener: (_t: string, f: any) => { listeners = listeners.filter((g) => g !== f); },
    };
    speech.closeOnEscape(modal, { locked: () => form.locked, typed: () => form.typed, words: () => 'Press Esc again' });
  });
  afterEach(() => { delete (globalThis as any).document; });

  it('closes at once when nothing is typed', () => {
    press('Escape');
    expect(open).toBe(false);
  });

  it('with text typed, says that a second press closes, and then closes', () => {
    form.typed = true;
    press('Escape');
    expect(open).toBe(true);
    expect(note.textContent).toBe('Press Esc again');
    press('Escape');
    expect(open).toBe(false);
  });

  it('starts again from the first press after another key', () => {
    form.typed = true;
    press('Escape');
    press('a');
    expect(note.textContent).toBe('');
    press('Escape');
    expect(open).toBe(true);
    expect(note.textContent).toBe('Press Esc again');
  });

  it('starts again from the first press after the dialog was drawn anew', () => {
    form.typed = true;
    press('Escape');
    note = { textContent: '' };
    press('Escape');
    expect(open).toBe(true);
    expect(note.textContent).toBe('Press Esc again');
  });

  it('does not count a held key or an input method\'s Escape', () => {
    form.typed = true;
    press('Escape');
    press('Escape', { repeat: true });
    press('Escape', { isComposing: true });
    expect(open).toBe(true);
  });

  it('never closes the step that shows a password once', () => {
    form.locked = true;
    form.typed = true;
    press('Escape');
    press('Escape');
    expect(open).toBe(true);
  });
});

describe('the dialog\'s message lines', () => {
  it('are an alert for an error and a status for progress', () => {
    const line = () => ({ role: '', setAttribute(k: string, v: string) { if (k === 'role') this.role = v; } });
    const err = line(), msg = line();
    speech.speakMessages({ querySelectorAll: (s: string) => (s === '.aimeat-err' ? [err] : s.includes('.aimeat-msg') ? [msg] : []) });
    expect([err.role, msg.role]).toEqual(['alert', 'status']);
  });

  // A status waits for the speech before it and can be dropped: with the error "Enter your password."
  // showing, VoiceOver never read the note (Chrome 159 on macOS 27, 2026-12-24). It answers a key press
  // that seems to do nothing, so it is an alert, as the error lines are, which both readers did read.
  it('has its Escape line on the page before it has words, as an alert', () => {
    expect(speech.ESC_NOTE_HTML).toMatch(/id="aimeat-esc-note"[^>]*role="alert"[^>]*><\/p>$/);
  });
});

describe('the wordmark link', () => {
  // The link's visible text is AIME♥AT. An aria-label of AIMEAT on the LINK fails WCAG 2.5.3 in axe
  // (label-content-name-mismatch), with or without aria-hidden on the parts: 144 pages of the nightly
  // sweep of 2026-12-22. An image with that name inside the link was read together with the drawn text
  // in it: "AIMEAT AIME ♥ AT AIMEAT graphic link" (NVDA 2026.2 in Firefox 162, 2026-12-23). So the drawn
  // parts are hidden from a screen reader, and a hidden AIMEAT beside them is the link's only text.
  it.each([
    'public/spa.html', 'public/privacy.html', 'public/privacy.fi.html', 'public/privacy.es.html', 'public/terms.html', 'public/terms.fi.html', 'public/terms.es.html',
    'public/front-start.html', 'public/front-start.fi.html', 'public/front-start.es.html', 'src/static/sdk-libs/header/index.js',
    'public/aimeat-developers.html', 'public/not-found.html',
  ])('has AIMEAT as its only text for a screen reader in %s', (file) => {
    const source = readFileSync(resolve(__dirname, '../..', file), 'utf8');
    const links = [...source.matchAll(/<a [^\n]*?class="(?:topnav-brand|logo|nav-brand|mark)"[^\n]*?>\s*(?=AIME<|<span)[\s\S]*?<\/a>/g)].map((m) => m[0]);
    expect(links).toHaveLength(1);
    const [, open, inside] = links[0].match(/^(<a [\s\S]*?>)\s*((?:AIME<|<span)[\s\S]*)$/)!;
    expect(open).not.toContain('aria-label');
    expect(inside).not.toMatch(/role=|aria-label/);
    expect(inside).toMatch(/^<span [^>]*aria-hidden="true">AIME<[\s\S]*AT<(?:\/span><){1,2}\/?span[\s\S]*>AIMEAT(?:, [\p{L} ]+)?<\/span>\s*<\/a>$/u);
  });
});

describe('the skip link\'s words', () => {
  it.each(['en', 'fi', 'es'])('are the locale file\'s own in %s', (lang) => {
    const t = JSON.parse(readFileSync(resolve(__dirname, `../../locales/${lang}.json`), 'utf8'));
    expect(skip.SKIP_LABELS[lang]).toBe(t['nav.skipToContent']);
  });
});
