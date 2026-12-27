/**
 * @file test/unit/atelier-help-and-introduction.test.ts
 * @description What explains an app in the Atelier kit: the introduction page and its first-visit card,
 *   the one Help button with its entries, the shell that joins them, and the group-card navigation with
 *   its phone bar. An app that asks for none of these keeps the bar and the navigation it had.
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (wish-sovelluksen-perusrunko-parempi-vasen-menu-ohje-yl-palkkiin-e).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;
declare const localStorage: any;

let restore: () => void;
let introduction: any;
let helpMenu: any;
let app: any;
let bottomNav: any;
let sideNav: any;
let icons: any;
let art: any;
let i18n: any;

function all(root: any): any[] {
  const out: any[] = [];
  const walk = (n: any) => { out.push(n); for (const c of n.children || []) walk(c); };
  walk(root);
  return out;
}
const byClass = (root: any, cls: string) => all(root).filter((n) => n.classList && n.classList.contains(cls));
const words = (nodes: any[]) => nodes.map((n) => n.textContent);
const entries = () => words(byClass(document.body, 'ak-menu__label'));

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const at = '../../src/static/sdk-libs/atelier/';
  ({ introduction } = await import(at + 'introduction.js'));
  ({ helpMenu } = await import(at + 'help-menu.js'));
  ({ app } = await import(at + 'shell.js'));
  ({ bottomNav } = await import(at + 'shell-parts.js'));
  ({ sideNav } = await import(at + 'workbench.js'));
  icons = await import(at + 'nav-icons.js');
  art = await import(at + 'brand-art.js');
  i18n = (await import(at + 'i18n.js')).i18n;
});
afterAll(() => restore());
beforeEach(() => {
  for (const c of (document.body as any).children.slice()) document.body.removeChild(c);
  (window as any).AIMEAT = { auth: { getSession: () => null, mountLoginButton: () => {} } };
  i18n.setLang('en');
});

const ABOUT = {
  title: { en: 'One list for the home', fi: 'Yksi lista kotiin' }, lead: 'For everyone in it.',
  stages: [{ title: 'New', text: 'You add it' }, { title: 'Done' }],
  audiences: [{ title: 'You run the home', text: 'You see everything.' }],
  goodFor: ['Shopping'], notFor: ['Bookkeeping'], prompts: ['Add milk to my list.'],
};

describe('the introduction', () => {
  it('opens as a page with every part that was given, and closes', () => {
    const it1 = introduction(ABOUT);
    it1.open();
    expect(it1.isOpen()).toBe(true);
    const page = byClass(document.body, 'ak-introduction')[0];
    expect(words(byClass(page, 'ak-introduction__title'))).toEqual(['One list for the home']);
    expect(byClass(page, 'ak-introduction__stage').length).toBe(2);
    expect(words(byClass(page, 'ak-introduction__h2'))).toEqual(
      ['How it works', 'Who it is for', 'A good fit', 'Choose another app', 'Start with your own AI']);
    it1.close();
    expect(it1.isOpen()).toBe(false);
    expect(byClass(document.body, 'ak-introduction').length).toBe(0);
    it1.destroy();
  });

  it('leaves out the parts that were not given', () => {
    const it1 = introduction({ title: 'Small', lead: 'One thing.' });
    it1.open();
    expect(byClass(document.body, 'ak-introduction__h2').length).toBe(0);
    it1.destroy();
    expect(byClass(document.body, 'ak-introduction').length).toBe(0);
  });

  it('speaks the language in force while it is open', () => {
    const it1 = introduction(ABOUT);
    it1.open();
    i18n.setLang('fi');
    expect(words(byClass(document.body, 'ak-introduction__title'))).toEqual(['Yksi lista kotiin']);
    it1.destroy();
  });

  it('offers signing in, and not the tour, before the app has started', () => {
    const signIn = vi.fn();
    const it1 = introduction(ABOUT);
    it1.attach({ tour: { start: vi.fn() }, ready: () => false, signIn });
    it1.open();
    const first = byClass(byClass(document.body, 'ak-introduction__actions')[0], 'ak-btn--primary')[0];
    first.click();
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(it1.isOpen()).toBe(false);
    it1.destroy();
  });

  it('starts the tour from its first button once the app has started', () => {
    const start = vi.fn();
    const it1 = introduction(ABOUT);
    it1.attach({ tour: { start }, ready: () => true });
    it1.open();
    byClass(byClass(document.body, 'ak-introduction__actions')[0], 'ak-btn--primary')[0].click();
    expect(start).toHaveBeenCalledTimes(1);
    it1.destroy();
  });

  it('shows the first-visit card once, again when forced, and never without one', () => {
    localStorage.clear();
    const it1 = introduction({ ...ABOUT, welcome: { text: 'Welcome.', points: [{ who: 'You', text: 'add things' }] } });
    expect(it1.welcome()).toBe(true);
    expect(byClass(document.body, 'ak-welcome').length).toBe(1);
    it1.destroy();
    const it2 = introduction({ ...ABOUT, welcome: { text: 'Welcome.' } });
    expect(it2.welcome()).toBe(false);
    expect(it2.welcome(true)).toBe(true);
    it2.destroy();
    const it3 = introduction(ABOUT);
    expect(it3.welcome(true)).toBe(false);
    it3.destroy();
  });
});

describe('the Help menu', () => {
  it('names only what the app has, and hides its button when that is nothing', () => {
    const empty = helpMenu({});
    expect(empty.button().hidden).toBe(true);
    empty.destroy();
    const h = helpMenu({ introduction: { open: vi.fn() }, news: [{ title: 'A' }] });
    document.body.appendChild(h.button());
    expect(h.button().hidden).toBe(false);
    h.open();
    expect(entries()).toEqual(['Introduction', 'What is new']);
    h.destroy();
    expect(all(document.body).includes(h.button())).toBe(false);
  });

  it('keeps the tour out until the app has started, then says how many places it has', () => {
    let started = false;
    const h = helpMenu({ guide: { open: vi.fn() }, tour: { start: vi.fn(), list: () => [{ id: 'main', steps: 5 }] }, ready: () => started });
    document.body.appendChild(h.button());
    h.open();
    expect(entries()).toEqual(['Guide']);
    h.close();
    started = true;
    h.set({});
    h.open();
    expect(entries()).toEqual(['Show how it works', 'Guide']);
    expect(words(byClass(document.body, 'ak-menu__sub'))[0]).toBe('5 places on the screen, one at a time');
    h.destroy();
  });

  it('shows an entry with whenReady only when the app has started', () => {
    let started = false;
    const h = helpMenu({ guide: { open: vi.fn() }, items: [{ id: 'ai', label: 'Your own AI', whenReady: true, run: vi.fn() }, { id: 'web', label: 'Website', run: vi.fn() }], ready: () => started });
    document.body.appendChild(h.button());
    h.open();
    expect(entries()).toEqual(['Guide', 'Website']);
    h.close();
    started = true;
    h.set({});
    h.open();
    expect(entries()).toEqual(['Guide', 'Your own AI', 'Website']);
    h.destroy();
  });

  it('puts the narrow entries in the menu on a phone only', () => {
    const before = window.matchMedia;
    const item = { id: 'motion', label: 'Less motion', run: vi.fn() };
    const listed = (matches: boolean) => {
      (window as any).matchMedia = () => ({ matches, addEventListener() {}, removeEventListener() {} });
      const h = helpMenu({ guide: { open: vi.fn() }, narrowItems: [item] });
      document.body.appendChild(h.button());
      h.open();
      const got = entries();
      h.destroy();
      return got;
    };
    try {
      expect(listed(true)).toEqual(['Guide', 'Less motion']);
      expect(listed(false)).toEqual(['Guide']);
    } finally { (window as any).matchMedia = before; }
  });
});

describe('the shell', () => {
  // The shell starts on a timer; these tests look at what it draws before that.
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
  const base = { title: 'Errands', ambient: false, motion: false };
  const nav = [
    { id: 'home', label: 'Home', icon: 'home' },
    { id: 'list', label: 'List', icon: 'list', group: 'Work', bottom: true },
    { id: 'ask', label: 'Questions', icon: 'question', group: 'Work', bottom: true, count: 2, tone: 'warn' },
    { id: 'set', label: 'Settings', icon: 'settings', group: 'Manage' },
  ];

  it('gives an app with an introduction one Help button, and an app without one no such button', () => {
    const a = app({ ...base, introduction: ABOUT });
    expect(byClass(a.el, 'ak-help__button').length).toBe(1);
    a.destroy();
    const b = app(base);
    expect(byClass(b.el, 'ak-help__button').length).toBe(0);
    b.destroy();
  });

  it('says the sign-in card again in the language that was chosen', () => {
    i18n.setLang('en');
    const a = app({ ...base, introduction: ABOUT, signInWhy: () => (i18n.lang() === 'fi' ? 'Listasi ovat tililläsi.' : 'Your lists are in your account.') });
    a.status('signin');
    const card = () => byClass(a.el, 'ak-empty')[0].textContent || '';
    expect(card()).toContain('Your lists are in your account.');
    i18n.setLang('fi');
    expect(card()).toContain('Listasi ovat tililläsi.');
    expect(card()).toContain('Lue esittely');
    i18n.setLang('en');
    a.destroy();
  });

  it('draws the cards only for navStyle: cards, with icons in the phone bar', () => {
    const a = app({ ...base, nav: 'side', navStyle: 'cards', navItems: nav });
    expect(a.el.classList.contains('ak-app--navcards')).toBe(true);
    const bar = byClass(a.el, 'ak-bottomnav')[0];
    expect(words(byClass(bar, 'ak-bottomnav__word'))).toEqual(['Home', 'List', 'Questions', 'Menu']);
    expect(words(byClass(bar, 'ak-bottomnav__count'))).toEqual(['2']);
    a.destroy();
    const b = app({ ...base, nav: 'side', navItems: nav });
    expect(b.el.classList.contains('ak-app--navcards')).toBe(false);
    expect(byClass(b.el, 'ak-bottomnav__mark').length).toBe(0);
    b.destroy();
  });
});

describe('the bar', () => {
  const bar = (a: any) => a.el.querySelector('.ak-app__bar');
  const make = (more: any) => { const a = app({ title: 'Boat Places', requireLogin: false, ...more }); bars.push(a); return a; };
  const bars: any[] = [];
  afterEach(() => { bars.splice(0).forEach((a) => a.destroy()); });

  it('draws the mark, the name in two parts, the motto and the pattern, and follows a new name', () => {
    const a = make({ mark: 'calendar', motto: 'A place for every boat' });
    expect(bar(a).classList.contains('ak-app__bar--colour')).toBe(true);
    expect(words(byClass(a.el, 'ak-app__name'))).toEqual(['Boat ', 'Places']);
    expect(byClass(a.el, 'ak-app__title')[0].textContent).toBe('Boat Places');
    expect(byClass(a.el, 'ak-app__tagline')[0].textContent).toBe('A place for every boat');
    expect(byClass(a.el, 'ak-app__mark')[0].children[0].tagName.toLowerCase()).toBe('svg');
    expect(byClass(a.el, 'ak-app__art')[0].children.length).toBe(1);
    a.set({ title: 'Boats' });
    expect(words(byClass(a.el, 'ak-app__name'))).toEqual(['Boats']);
  });

  it('gives an app that named nothing the first letter and a plain pattern, and leaves a long tagline out', () => {
    const a = make({ title: '\u{1F30D} Quake Map', tagline: 'Every earthquake of the last week on one map, with its size and its depth.' });
    expect(byClass(a.el, 'ak-app__mark-letter')[0].textContent).toBe('Q');
    expect(byClass(a.el, 'ak-app__art')[0].children.length).toBe(1);
    expect(byClass(a.el, 'ak-app__tagline')[0].hidden).toBe(true);
  });

  it('goes back to the plain bar when the app put its own control in it, and keeps the control', () => {
    vi.useFakeTimers();
    const a = make({});
    const own = document.createElement('nav');
    bar(a).appendChild(own);
    vi.advanceTimersByTime(500);
    vi.useRealTimers();
    expect(bar(a).classList.contains('ak-app__bar--colour')).toBe(false);
    expect(byClass(a.el, 'ak-app__mark').length + byClass(a.el, 'ak-app__art').length + byClass(a.el, 'ak-app__brand').length).toBe(0);
    expect(bar(a).children[0].textContent).toBe('Boat Places');
    expect(own.parentNode).toBe(bar(a));
  });

  it('keeps the coloured bar with an own control in it for an app that named a mark', () => {
    vi.useFakeTimers();
    const a = make({ mark: 'home' });
    bar(a).appendChild(document.createElement('nav'));
    vi.advanceTimersByTime(500);
    vi.useRealTimers();
    expect(bar(a).classList.contains('ak-app__bar--colour')).toBe(true);
  });

  it('has a mark and a pattern for every subject', () => {
    expect(art.SUBJECTS.length).toBe(20);
    for (const s of art.SUBJECTS) expect(art.markArt(s) && art.patternArt(s), s).toBeTruthy();
    for (const p of art.PLAIN_PATTERNS) expect(art.patternArt(p), p).toBeTruthy();
  });
});

describe('the feedback page', () => {
  it('starts with the words the panel sent after the #, and with nothing for any other address', async () => {
    const { prefilledText } = await import('../../public/views/' + 'app-feedback.js');
    expect(prefilledText('#text=' + encodeURIComponent('Hyvä & 100 %\nkiitos'))).toBe('Hyvä & 100 %\nkiitos');
    expect(prefilledText('#text=' + 'a'.repeat(5000)).length).toBe(4000);
    expect(prefilledText('#other=1')).toBe('');
    expect(prefilledText('')).toBe('');
    expect(prefilledText('#text=%E0%A4%A')).toBe('');
  });
});

describe('the navigation parts on their own', () => {
  it('a bottom bar without the variant keeps to words', () => {
    const n = bottomNav({ items: [{ id: 'a', label: 'A', icon: 'home', count: 3, tone: 'warn' }] });
    expect(words(byClass(n.el, 'ak-bottomnav__item'))).toEqual(['A']);
    n.destroy();
  });

  it('a side column in cards marks each group by its order, for its colour', () => {
    const n = sideNav({ variant: 'cards', items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', group: 'One' }, { id: 'c', label: 'C', group: 'Two' }] });
    expect(byClass(n.el, 'ak-sidenav__group').map((g) => g.getAttribute('data-ak-group'))).toEqual([null, '1', '2']);
    n.destroy();
  });

  it('knows its icons, takes path data, and says once when a name is unknown', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const name of icons.ICON_NAMES) expect(icons.icon(name)).toBeTruthy();
      expect(icons.icon('M4 4h4')).toBeTruthy();
      expect(warn).not.toHaveBeenCalled();
      expect(icons.icon('no-such-icon')).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(icons.icon(undefined)).toBeNull();
    } finally { warn.mockRestore(); }
  });
});
