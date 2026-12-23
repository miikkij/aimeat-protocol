/**
 * @file app-catalog-manifest.test.ts
 * @description The App Catalog installs as an app of its own, with one manifest per language: the
 *   name on the home screen is the page's own title in that language, and every language is the same
 *   app to the browser (one `id`), so changing the language never makes a second icon. No installed
 *   app of the node takes a link into a window that is already open.
 * @version-history
 *   v1.1.0 — 2026-12-23 — No manifest carries `launch_handler`.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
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

// `navigate-existing` sent every link into the app window that was already open. In Edge that window
// came to the front with its old page instead of the link's page, and where it did navigate, the
// page the person had open was replaced. Without `launch_handler` the link gets a window or tab of its own.
describe('a link to the node while its installed app is open', () => {
  const manifests = readdirSync(join(process.cwd(), 'src/static')).filter((f) => /^manifest.*\.json$/.test(f));

  it('covers the node\'s own app and the App Catalog in each language', () => {
    expect(manifests).toEqual(expect.arrayContaining(['manifest.json', 'manifest-apps.json', 'manifest-apps.fi.json', 'manifest-apps.es.json']));
  });

  it.each(manifests)('%s does not take over the open window', (file) => {
    expect(read(`src/static/${file}`)).not.toHaveProperty('launch_handler');
  });
});
