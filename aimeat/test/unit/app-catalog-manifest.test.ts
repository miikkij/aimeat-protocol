/**
 * @file app-catalog-manifest.test.ts
 * @description The App Catalog installs as an app of its own, with one manifest per language: the
 *   name on the home screen is the page's own title in that language, and every language is the same
 *   app to the browser (one `id`), so changing the language never makes a second icon.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (path: string) => JSON.parse(readFileSync(join(process.cwd(), path), 'utf8')) as Record<string, unknown>;
const manifestOf = (lang: string) => read(`src/static/manifest-apps${lang === 'en' ? '' : `.${lang}`}.json`);

describe('the App Catalog\'s manifest', () => {
  it.each(['en', 'fi', 'es'])('names the installed app as the page in %s', (lang) => {
    const manifest = manifestOf(lang);
    const title = (read(`locales/${lang}.json`).appcat as Record<string, string>)['header.title'];
    expect(manifest.short_name).toBe(title);
    expect(manifest.lang).toBe(lang);
  });

  it.each(['fi', 'es'])('is the same app in %s as in English', (lang) => {
    const words = new Set(['name', 'short_name', 'description', 'lang', 'shortcuts']);
    const rest = (m: Record<string, unknown>) => Object.fromEntries(Object.entries(m).filter(([k]) => !words.has(k)));
    const urls = (m: Record<string, unknown>) => (m.shortcuts as Array<{ url: string }>).map((s) => s.url);
    expect(rest(manifestOf(lang))).toEqual(rest(manifestOf('en')));
    expect(urls(manifestOf(lang))).toEqual(urls(manifestOf('en')));
  });
});
