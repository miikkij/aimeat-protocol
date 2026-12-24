/**
 * @file test/unit/app-marks-focus.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every control the node adds to a served app shows the keyboard's focus (WCAG 2.2 AA,
 *   2.4.7). For each mark the test reads the controls out of the mark's own markup and asks its own
 *   `<style>` for a `:focus-visible` outline on each: the toggle's outline is drawn on its label, a
 *   link's and a button's on itself. The outline is `!important`, because an app's own
 *   `*{outline:none}` reset is common and would otherwise take the browser's outline away.
 *   The install button builds itself in the page (public/js/install-chip.js), so its script runs here
 *   against a stand-in document. The last test holds public/js/app-news.js to showing a tucked row
 *   while the focus is on any tuckable mark: a focused mark at opacity 0 shows no outline either.
 *   FIRST FAIL: before the change no link and no button in any mark had the rule, and the focus on
 *   the feedback mark did not bring a tucked row back.
 * @structure the marks in the served HTML · the install button · a tucked row
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-marks-focus.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { applyServeMarks } from '../../src/services/app/serve-marks.js';
import { aiUseBadgeSnippet } from '../../src/utils/app-ai-use-badge.js';
import { badgeSnippet } from '../../src/utils/app-badge.js';
import { feedbackBadgeSnippet } from '../../src/utils/app-feedback-badge.js';
import { appInfoBadgeSnippet } from '../../src/utils/app-info-badge.js';
import { FIXTURE_CONFIG, provFixture } from './serve-marks-fixtures.js';

const WORDS = { draft: '', draftBy: '', draftSaved: '', draftStale: '', draftOpen: '', tuck: 'Hide', untuck: 'Keep', reloaded: '' };

const INFO = appInfoBadgeSnippet({
  appId: 'alice/a.html', version: 2, tucked: false, moreUrl: '/v1/appcat?app=alice%2Fa.html',
  open: 'About', title: 'About', versionLine: 'Version 2', changesTitle: 'What changed', changes: [], more: 'More', words: WORDS,
});

/** The visible AI label as a served page carries it. */
function aiLabel(): string {
  const html = applyServeMarks('<!doctype html><html><head><title>t</title></head><body><p>hi</p></body></html>', {
    badge: false, provenance: provFixture('labelled'), visibleLabel: { config: FIXTURE_CONFIG, locale: 'en' },
  }).toString('utf-8');
  const from = html.indexOf('<div id="aimeat-ai-label"');
  expect(from).toBeGreaterThan(-1);
  return html.slice(from, html.indexOf('</div>', from));
}

/** The declarations of the rule whose selector list holds exactly `selector`; '' when there is none. */
function rule(css: string, selector: string): string {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].split(',').map((s) => s.trim()).includes(selector)) return m[2];
  }
  return '';
}

const OUTLINE = /(^|;)outline:2px solid [^;]+!important/;

const MARKS: Array<[id: string, html: () => string, controls: string[]]> = [
  ['aimeat-app-info', () => INFO, ['a', 'button', 'input']],
  ['aimeat-ai-use', () => aiUseBadgeSnippet({ guideUrl: '/g', title: 'T', counts: '1 tool', link: 'How', open: 'Open' }), ['a', 'input']],
  ['aimeat-feedback', () => feedbackBadgeSnippet({ url: '/f', title: 'T', text: 'x', link: 'Send', open: 'Open' }), ['a', 'input']],
  ['aimeat-app-badge', () => badgeSnippet(), ['a', 'input']],
  ['aimeat-ai-label', aiLabel, ['a', 'input']],
];

describe('every control in a served mark has a visible keyboard focus', () => {
  for (const [id, build, controls] of MARKS) {
    it(id, () => {
      const html = build();
      const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
      const markup = html.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, '');
      const found = [...new Set([...markup.matchAll(/<(a|button|input|select|textarea|summary)\b/g)].map((m) => m[1]))].sort();
      expect(found).toEqual(controls);
      const missing = found.filter((tag) => !OUTLINE.test(rule(css, tag === 'input' ? `#${id} input:focus-visible~label` : `#${id} ${tag}:focus-visible`)));
      expect(missing).toEqual([]);
    });
  }
});

const script = (name: string): string => readFileSync(fileURLToPath(new URL(`../../public/js/${name}`, import.meta.url)), 'utf-8');

interface FakeEl { tag: string; id: string; textContent: string; children: FakeEl[] }

describe('the install button', () => {
  it('draws its focus inside the button, where the pill does not clip it', () => {
    const listeners: Record<string, (e: unknown) => void> = {};
    const appended: FakeEl[] = [];
    const createElement = (tag: string) => {
      const el = { tag, id: '', textContent: '', children: [] as FakeEl[], style: {}, setAttribute() {}, addEventListener() {},
        appendChild(c: FakeEl) { el.children.push(c); } };
      return el;
    };
    vm.runInNewContext(script('install-chip.js'), {
      window: { addEventListener: (n: string, fn: (e: unknown) => void) => { listeners[n] = fn; } },
      document: { documentElement: { getAttribute: () => 'en' }, createElement, body: { appendChild: (c: FakeEl) => appended.push(c) }, addEventListener() {} },
      navigator: { language: 'en' }, location: { pathname: '/a' }, localStorage: { getItem: () => null, setItem() {} },
    });
    listeners.beforeinstallprompt({});
    expect(appended.map((e) => e.id)).toEqual(['aimeat-install-chip']);
    const css = appended[0].children.filter((c) => c.tag === 'style').map((c) => c.textContent).join('');
    const focus = rule(css, '#aimeat-install-chip button:focus-visible');
    expect(focus).toMatch(OUTLINE);
    expect(focus).toMatch(/outline-offset:-\dpx!important/);
  });
});

describe('a tucked row', () => {
  const tuckable = [...new Set([...INFO.matchAll(/html\.aimeat-marks-tucked:not\(\.aimeat-marks-peek\) #([a-z-]+)/g)].map((m) => m[1]))];

  /** Runs the mark's script with the focus on a control of `markId`; true when the row came back. */
  function peeksFor(markId: string): boolean {
    const classes = new Set<string>();
    const listeners: Record<string, (e: unknown) => void> = {};
    const data = /id="aimeat-app-info-data">(.*?)<\/script>/.exec(INFO)![1];
    const root = { querySelector: () => null, contains: () => false, addEventListener() {}, classList: { toggle() {} } };
    const document = {
      documentElement: { lang: 'en', classList: {
        add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), contains: (c: string) => classes.has(c),
        toggle: (c: string, on: boolean) => { if (on) classes.add(c); else classes.delete(c); },
      } },
      activeElement: { closest: (sel: string) => (sel.split(',').includes(`#${markId}`) ? {} : null) },
      getElementById: (id: string) => (id === 'aimeat-app-info' ? root : id === 'aimeat-app-info-data' ? { textContent: data } : null),
      querySelector: () => null, querySelectorAll: () => [],
      addEventListener: (n: string, fn: (e: unknown) => void) => { listeners[n] ??= fn; },
    };
    const window = { addEventListener() {}, localStorage: { getItem: () => '1', setItem() {} }, sessionStorage: { getItem: () => null, removeItem() {} } };
    vm.runInNewContext(script('app-news.js'), {
      window, document, navigator: { language: 'en' }, location: { href: 'https://a.example/' }, setTimeout: () => 0, clearTimeout() {},
      fetch: () => new Promise(() => {}), console,
    });
    expect(classes.has('aimeat-marks-tucked')).toBe(true);
    listeners.focusin({});
    return classes.has('aimeat-marks-peek');
  }

  it('comes back while the keyboard is on any mark it hides', () => {
    expect(tuckable).toContain('aimeat-feedback');
    expect(tuckable.filter((id) => !peeksFor(id))).toEqual([]);
  });
});
