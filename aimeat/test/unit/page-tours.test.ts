/**
 * @file test/unit/page-tours.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guided tours of the node's own pages hold together: every place a tour in
 *   public/data/tours.json names is found by public/js/tours/registry.js, every step has its words in
 *   English, Finnish and Spanish, every class and id a place is found by still exists in the page code
 *   (a renamed class fails here, not in a person's tour), the addresses match the pages they name and
 *   no other, a step whose place is not on the screen is left out, and the AI's handbook part
 *   (services/handbooks/page-tours.ts) gives every tour's link and steps and refuses an id it does not have.
 * @usage cd aimeat && pnpm exec vitest run test/unit/page-tours.test.ts
 * @version-history
 *   v1.2.0 - 2026-12-29 - The AI's list says no step count and the tour part no step number.
 *   v1.1.1 - 2026-12-16 - Types follow the current code (check:test-types back to its baseline).
 *   v1.1.0 - 2026-12-16 - An open app (?app=) has its own tour, not the list's.
 *   v1.0.0 - 2026-12-13 - Initial (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = JSON.parse(readFileSync(join(ROOT, 'public/data/tours.json'), 'utf8')) as { tours: any[] };

function flat(lang: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (o: any, p: string) => {
    for (const [k, v] of Object.entries(o)) {
      const key = p ? `${p}.${k}` : k;
      if (v && typeof v === 'object') walk(v, key); else out[key] = String(v);
    }
  };
  walk(JSON.parse(readFileSync(join(ROOT, `locales/${lang}.json`), 'utf8')), '');
  return out;
}
const LOCALES = { en: flat('en'), fi: flat('fi'), es: flat('es') };

let registry: any;
let tours: any;
beforeAll(async () => {
  // @ts-expect-error a browser module under public/ with no declaration file
  registry = await import('../../public/js/tours/registry.js');
  tours = await import('../../src/services/handbooks/page-tours.js');
});

const realDocument = (globalThis as any).document;
afterEach(() => { (globalThis as any).document = realDocument; });

describe('the tours index', () => {
  it('names only places the page knows how to find', () => {
    for (const t of DATA.tours) {
      for (const s of t.steps) {
        if (s.place) expect(registry.PLACES[s.place], `${t.id}: place ${s.place}`).toBeTypeOf('function');
      }
    }
  });

  it('has every step\'s words in English, Finnish and Spanish', () => {
    for (const t of DATA.tours) {
      for (const [lang, words] of Object.entries(LOCALES)) {
        expect(words[t.titleKey], `${lang} ${t.titleKey}`).toBeTruthy();
        for (const s of t.steps) {
          const title = s.titleKey || `${s.words}.title`;
          const text = s.textKey || `${s.words}.text`;
          expect(words[title], `${lang} ${title}`).toBeTruthy();
          expect(words[text], `${lang} ${text}`).toBeTruthy();
        }
      }
    }
  });

  it('keeps ids unique and versions whole numbers from 1', () => {
    const ids = DATA.tours.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of DATA.tours) expect(Number.isInteger(t.version) && t.version >= 1).toBe(true);
  });

  it('finds every class and id a place names in the page code', () => {
    const source = readFileSync(join(ROOT, 'public/js/tours/registry.js'), 'utf8');
    const block = source.slice(source.indexOf('export const PLACES'), source.indexOf('};', source.indexOf('export const PLACES')));
    const selectors = [...block.matchAll(/first\('([^']+)'/g)].map((m) => m[1]);
    const names = new Set<string>();
    for (const sel of selectors) for (const m of sel.matchAll(/[.#]([A-Za-z][\w-]*)/g)) names.add(m[1]);
    expect(names.size).toBeGreaterThan(20);
    const skip = new Set(['registry.js', 'page-tour.css', 'PageTour.js']);
    let code = readFileSync(join(ROOT, 'public/spa.html'), 'utf8');
    const read = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) read(p);
        else if (/\.(js|css)$/.test(f) && !skip.has(f)) code += readFileSync(p, 'utf8');
      }
    };
    for (const d of ['public/components', 'public/views', 'public/css']) read(join(ROOT, d));
    for (const n of names) expect(code.includes(n), `"${n}" is in no page code`).toBe(true);
  });
});

describe('which address has which tour', () => {
  const at = (url: string) => {
    const u = new URL(url, 'http://x');
    return registry.tourFor(DATA.tours, u.pathname, u.search)?.id ?? null;
  };
  it('tells the home from the agents page and leaves their sub-views alone', () => {
    expect(at('/v1/home')).toBe('home');
    expect(at('/v1/home?agents=1')).toBe('agents');
    expect(at('/v1/home?agents=1&view=new')).toBeNull();
    expect(at('/v1/home?agents=1&a=bot')).toBeNull();
    expect(at('/v1/home?goal=x')).toBeNull();
  });
  it('tours the own apps, the admin overview, chat and every Settings page', () => {
    expect(at('/v1/appcat')).toBe('apps');
    expect(at('/v1/appcat?view=library')).toBe('apps');
    expect(at('/v1/appcat?view=get')).toBeNull();
    expect(at('/v1/admin')).toBe('admin');
    expect(at('/v1/admin?tab=overview')).toBe('admin');
    expect(at('/v1/admin?tab=config')).toBeNull();
    expect(at('/v1/chat')).toBe('chat');
    expect(at('/v1/profile?tab=memory')).toBe('settings');
    expect(at('/v1/portal')).toBeNull();
  });
  it('gives an open app its own tour, never the list\'s tour under it', () => {
    expect(at('/v1/appcat?app=alice/notes.html')).toBe('app');
    expect(at('/v1/appcat?view=library&app=alice/notes.html')).toBe('app');
    expect(at('/v1/appcat?view=community&app=bob/game.html&section=feedback')).toBe('app');
    // An empty ?app= names no app, so it has no app tour.
    expect(at('/v1/appcat?app=')).not.toBe('app');
  });
});

describe('the steps walked now', () => {
  const t = (k: string) => LOCALES.en[k] ?? k;
  /** A page with only the given selectors on the screen. */
  function page(onScreen: Record<string, any>) {
    (globalThis as any).document = {
      documentElement: { clientWidth: 1440 },
      querySelector: () => null,
      querySelectorAll: (sel: string) => (onScreen[sel] ? [onScreen[sel]] : []),
    };
  }
  const node = (left = 10) => ({
    isConnected: true,
    closest: () => null,
    getBoundingClientRect: () => ({ left, right: left + 40, top: 10, bottom: 40, width: 40, height: 30 }),
  });

  it('leaves out a step whose place is not on the screen, and keeps the cards in the middle', () => {
    page({});
    const home = DATA.tours.find((d) => d.id === 'home');
    const steps = registry.stepsNow(home, t);
    expect(steps.map((s: any) => s.title)).toEqual([t('tour.home.intro.title'), t('tour.home.ai.title')]);
    expect(steps.every((s: any) => !s.target)).toBe(true);
  });

  it('walks a place on the screen and passes one slid out beside it', () => {
    page({ '.topnav .notif-bell:not(.page-tour)': node(), '.topnav .topnav-burger': node(-300) });
    const home = DATA.tours.find((d) => d.id === 'home');
    const steps = registry.stepsNow(home, t);
    expect(steps.map((s: any) => s.title)).toEqual([t('tour.home.intro.title'), t('tour.home.bell.title'), t('tour.home.ai.title')]);
    expect(typeof steps[1].target).toBe('function');
  });
});

describe('the AI\'s handbook part', () => {
  it('lists every tour with the link that starts it', () => {
    const start = tours.pageTourPiece('start', 'https://node.example/');
    for (const t of DATA.tours) expect(start.text).toContain(`https://node.example${t.address}#tour`);
  });
  it('says no step count and no step number, which the index cannot know for a screen', () => {
    // The index holds every view's steps: the Apps list said 11 for a tour a person walks in 7.
    const start = tours.pageTourPiece('start', 'https://node.example');
    expect(start.text).not.toMatch(/\d+ steps/);
    for (const t of DATA.tours) expect(tours.pageTourPiece(t.id, 'https://node.example').text).not.toMatch(/^\d+\. /m);
  });
  it('gives one tour\'s steps in three languages', () => {
    const agents = tours.pageTourPiece('agents', 'https://node.example');
    expect(agents.text).toContain(LOCALES.en['tour.agents.intro.text']);
    expect(agents.text).toContain(LOCALES.fi['tour.agents.intro.text']);
    expect(agents.text).toContain(LOCALES.es['tour.agents.intro.text']);
    expect(agents.text).toContain(LOCALES.en['agentStop.own.lead']);
  });
  it('refuses an id it does not have, including an object\'s own names', () => {
    expect(tours.pageTourPiece('nope', 'https://node.example')).toBeNull();
    expect(tours.pageTourPiece('constructor', 'https://node.example')).toBeNull();
    expect(tours.pageTourPiece('__proto__', 'https://node.example')).toBeNull();
    expect(tours.pageTourPieceIds()).toEqual(['start', ...DATA.tours.map((t) => t.id)]);
  });
});
