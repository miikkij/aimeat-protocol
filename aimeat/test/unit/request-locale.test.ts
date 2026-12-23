/**
 * @file test/unit/request-locale.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The language a request asks for (?lang, the language cookie, Accept-Language) becomes one
 *   of LOCALES or the default, whatever text the request carries. The result goes into a file name
 *   (the static front pages) and into a served page (the admin setup page), so a path or markup in any
 *   of the three places must end as a listed language (CodeQL #1913-#1916).
 * @usage cd aimeat && pnpm exec vitest run test/unit/request-locale.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, detectLocale, knownLocale, LOCALES, localeFromCookie, pickedLocale, resolveLocale, servedPageLocale, toLocale } from '../../src/i18n.js';
import { ADMIN_LOGIN_HTML } from '../../src/routes/admin/setup-html.js';
import { setupPageInLanguage } from '../../src/routes/admin/setup-html-words.js';

const HOSTILE = ['../../../etc/passwd', 'fi/../../secret', 'fi.html', '"><script>alert(1)</script>', 'fi"onload="x', 'FI', ' fi', '__proto__', 'constructor', 'toString', ''];

describe('the language a request asks for', () => {
    it('is one of the listed languages or the default, whatever the text', () => {
        for (const text of HOSTILE) {
            expect(knownLocale(text), text).toBeUndefined();
            expect(toLocale(text), text).toBe(DEFAULT_LOCALE);
            expect(localeFromCookie(`aimeat-lang=${text}`), text).toBeUndefined();
            expect(pickedLocale(`aimeat-lang=${text}; aimeat-lang-chosen=1`), text).toBeUndefined();
            expect(resolveLocale(text, undefined, undefined), text).toBe(DEFAULT_LOCALE);
            expect(servedPageLocale({ query: { lang: text }, headers: {} }, text === ' fi' ? '' : text), text).toBe(DEFAULT_LOCALE);
            expect(LOCALES, text).toContain(detectLocale(text));
        }
        for (const value of [undefined, null, 1, ['fi'], { fi: 1 }]) expect(toLocale(value)).toBe(DEFAULT_LOCALE);
    });

    it('is still read from each of the three places, in their order', () => {
        for (const locale of LOCALES) {
            expect(toLocale(locale)).toBe(locale);
            expect(localeFromCookie(`x=1; aimeat-lang=${locale}`)).toBe(locale);
            expect(pickedLocale(`aimeat-lang=${locale}; aimeat-lang-chosen=1`)).toBe(locale);
            expect(detectLocale(`de-DE, ${locale.toUpperCase()}-XX;q=0.8`)).toBe(locale);
        }
        expect(resolveLocale('es', 'aimeat-lang=fi', 'en')).toBe('es');
        expect(resolveLocale(undefined, 'aimeat-lang=fi', 'en')).toBe('fi');
        expect(resolveLocale(undefined, undefined, 'fi-FI,en;q=0.5')).toBe('fi');
        expect(detectLocale(undefined)).toBe(DEFAULT_LOCALE);
    });

    it('puts no request text into the admin sign-in page', () => {
        const page = setupPageInLanguage(ADMIN_LOGIN_HTML, resolveLocale('fi"><script>alert(1)</script>', undefined, undefined));
        expect(page).toBe(setupPageInLanguage(ADMIN_LOGIN_HTML, 'en'));
        expect(setupPageInLanguage(ADMIN_LOGIN_HTML, resolveLocale('fi', undefined, undefined))).toContain('lang="fi"');
    });
});
