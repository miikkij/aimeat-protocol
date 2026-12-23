/**
 * @file test/unit/admin-setup-page-languages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin sign-in and setup pages in en, fi and es (routes/admin/setup-html-words.ts):
 *   every place in the page is filled, the script parses and holds the same words, a refusal has its
 *   own text and not its key, and the id and script places the route fills afterwards are still there.
 * @usage cd aimeat && pnpm exec vitest run test/unit/admin-setup-page-languages.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the pages were in English for every reader.
 */
import { describe, it, expect } from 'vitest';
import { Script } from 'node:vm';
import { ADMIN_LOGIN_HTML, ADMIN_SETUP_HTML } from '../../src/routes/admin/setup-html.js';
import { SETUP_WORDS, setupPageInLanguage } from '../../src/routes/admin/setup-html-words.js';

const LANGS = ['en', 'fi', 'es'] as const;
const PAGES = { login: ADMIN_LOGIN_HTML, setup: ADMIN_SETUP_HTML };

function scriptOf(page: string): string {
  const m = /<script>([\s\S]*?)<\/script>/.exec(page);
  expect(m).not.toBeNull();
  return m![1]!;
}

describe('the admin setup pages', () => {
  for (const [name, html] of Object.entries(PAGES)) for (const lang of LANGS) {
    it(`${name} page in ${lang}: every place filled, and the script parses`, () => {
      const page = setupPageInLanguage(html, lang);
      expect(page).toContain(`<html lang="${lang}">`);
      const left = [...new Set(page.match(/\{\{[^}]*\}\}/g) ?? [])].sort();
      expect(left).toEqual(name === 'setup' ? ['{{NODE_ID}}', '{{START_TAB}}'] : []);
      expect(page).not.toContain('undefined</');
      const script = scriptOf(page);
      expect(() => new Script(script)).not.toThrow();
      const words = JSON.parse(/const W=(\{.*\});/.exec(script)![1]!) as { refused: Record<string, string> };
      expect(words).toMatchObject(SETUP_WORDS[lang]);
      for (const [code, text] of Object.entries(words.refused)) expect(text, code).not.toBe(`refusal.${code}`);
      // Each word the script reads is in the table.
      for (const [, key] of script.matchAll(/\bW\.(\w+)/g)) expect(words, key).toHaveProperty(key!);
    });
  }

  it('says each text in the reader\'s language', () => {
    // Words that are the same in two languages.
    const same = new Set(['roles']);
    for (const lang of ['fi', 'es'] as const) for (const [key, text] of Object.entries(SETUP_WORDS[lang])) {
      expect(text.trim(), `${lang} ${key}`).not.toBe('');
      if (!same.has(key)) expect(text, `${lang} ${key}`).not.toBe(SETUP_WORDS.en[key as keyof typeof SETUP_WORDS.en]);
    }
    expect(setupPageInLanguage(ADMIN_SETUP_HTML, 'fi')).toContain('<label>Käyttäjätunnus</label>');
    expect(setupPageInLanguage(ADMIN_LOGIN_HTML, 'es')).toContain('Contraseña de administración');
  });

  it('has its own words for a taken name, an invalid name and a weak password', () => {
    for (const lang of LANGS) {
      const words = JSON.parse(/const W=(\{.*\});/.exec(scriptOf(setupPageInLanguage(ADMIN_SETUP_HTML, lang)))![1]!) as { refused: Record<string, string> };
      expect(words.refused).toMatchObject({ NAME_TAKEN: SETUP_WORDS[lang].nameTaken, INVALID_NAME: SETUP_WORDS[lang].badName });
      expect(words.refused.WEAK_PASSWORD).toMatch(/8/);
    }
  });

  it('keeps the English start-log words the reader looks for in the log', () => {
    for (const lang of LANGS) expect(SETUP_WORDS[lang].setupCodeHint).toContain('"Setup code"');
  });
});
