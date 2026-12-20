/**
 * @file test/unit/atelier-router.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Atelier kit's hash router (atelier/router.js): parameters and query, first
 *   match wins, notFound and the fallback to the home view, the previous view's cleanup, replace
 *   without a history entry, a link as a real <a>, destroy, and the focus move to the new view's
 *   heading on a view change but not on the first render. The stub DOM has no location or
 *   history, so the test installs a small fake of each whose hash setter fires hashchange.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-router.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-20 - Initial (wish-atelier-kittiin-n-kymien-reititys-osoite-joka-n-kym-lle-ja-t).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const window: any;
/** The fake location installLocation() puts on globalThis. */
declare const location: any;

// The kit is plain JavaScript with no declaration files, so its modules are loaded by a path the
// compiler does not resolve.
const KIT = '../../src/static/sdk-libs/atelier/';

let restore: any;
let doc: any;
let router: (spec: any) => any;
let fake: { hash: string; pushes: number; entries: string[] };

/** A location whose hash setter pushes an entry and fires hashchange, and a history to match. */
function installLocation(start: string): void {
  let hash = start;
  const entries: string[] = [start];
  const state = { pushes: 0, entries };
  const setHash = (v: string, push: boolean): void => {
    const next = v.charAt(0) === '#' ? v : '#' + v;
    if (next === hash) return;
    hash = next;
    if (push) { entries.push(next); state.pushes++; }
    window.dispatchEvent({ type: 'hashchange' });
  };
  const loc = {
    get hash() { return hash; },
    set hash(v: string) { setHash(v, true); },
  };
  const hist = {
    state: null,
    replaceState(_s: any, _t: string, url: string) { hash = url; entries[entries.length - 1] = url; },
    back() {
      if (entries.length < 2) return;
      entries.pop();
      setHash(entries[entries.length - 1], false);
    },
  };
  Object.defineProperty(globalThis, 'location', { value: loc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'history', { value: hist, configurable: true, writable: true });
  fake = {
    get hash() { return hash; },
    get pushes() { return state.pushes; },
    entries,
  } as any;
}

/** Let the router's first render (a microtask after router() returns) run. */
async function settled(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function host(): any {
  const node = doc.createElement('div');
  doc.body.appendChild(node);
  return node;
}

function heading(h: any, text: string): any {
  const node = doc.createElement('h2');
  node.textContent = text;
  h.appendChild(node);
  return node;
}

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  doc = restore.document;
  ({ router } = await import(KIT + 'router.js'));
});
afterAll(() => {
  delete (globalThis as any).history;
  restore();
});
beforeEach(() => installLocation(''));

describe('atelier router', () => {
  it('passes decoded params and the query to the matched view', async () => {
    installLocation('#/items/a%20b?tab=notes&x=1');
    const seen: any[] = [];
    const r = router({
      target: host(),
      routes: { 'items/:id': (_h: any, params: any, query: any) => { seen.push([params.id, query.get('tab'), query.get('x')]); } },
    });
    await settled();
    expect(seen).toEqual([['a b', 'notes', '1']]);
    expect(r.current().route).toBe('items/:id');
    expect(r.current().path).toBe('items/a%20b');
    r.destroy();
  });

  it('first match wins in the order the routes are given', async () => {
    installLocation('#/items/new');
    const hits: string[] = [];
    const r = router({
      target: host(),
      routes: {
        'items/new': () => { hits.push('new'); },
        'items/:id': () => { hits.push('id'); },
      },
    });
    await settled();
    location.hash = '#/items/9';
    expect(hits).toEqual(['new', 'id']);
    r.destroy();
  });

  it('renders notFound for an unknown address when it is given', async () => {
    installLocation('#/nowhere/at/all');
    const missed: string[] = [];
    const r = router({
      target: host(),
      routes: { '': () => { missed.push('home'); } },
      notFound: (_h: any, path: string) => { missed.push('404:' + path); },
    });
    await settled();
    expect(missed).toEqual(['404:nowhere/at/all']);
    expect(r.current().route).toBeNull();
    r.destroy();
  });

  it('falls back to the home view in place when there is no notFound', async () => {
    installLocation('#/');
    const hits: string[] = [];
    const r = router({ target: host(), routes: { '': () => { hits.push('home'); }, about: () => { hits.push('about'); } } });
    await settled();
    location.hash = '#/missing';
    expect(hits).toEqual(['home', 'home']);
    expect(fake.hash).toBe('#/');
    // The unknown address was replaced, so it is not an entry back would return to.
    expect(fake.entries).toEqual(['#/', '#/']);
    r.destroy();
  });

  it('runs the previous view\'s cleanup before the next view', async () => {
    installLocation('#/a');
    const log: string[] = [];
    const r = router({
      target: host(),
      routes: {
        a: () => { log.push('draw a'); return () => log.push('clean a'); },
        b: () => { log.push('draw b'); return () => log.push('clean b'); },
      },
    });
    await settled();
    r.go('b');
    expect(log).toEqual(['draw a', 'clean a', 'draw b']);
    r.destroy();
    expect(log).toEqual(['draw a', 'clean a', 'draw b', 'clean b']);
  });

  it('go with replace adds no history entry, a push does, and back returns', async () => {
    installLocation('#/');
    const seen: string[] = [];
    const r = router({
      target: host(),
      routes: { '': () => { seen.push('home'); }, 'items/:id': (_h: any, p: any) => { seen.push('item ' + p.id); } },
    });
    await settled();
    r.go('items/1', { replace: true });
    expect(fake.pushes).toBe(0);
    expect(fake.hash).toBe('#/items/1');
    r.go('items/2');
    expect(fake.pushes).toBe(1);
    r.back();
    expect(seen).toEqual(['home', 'item 1', 'item 2', 'item 1']);
    expect(r.current().params).toEqual({ id: '1' });
    r.destroy();
  });

  it('link answers a real <a> with the hash address', async () => {
    const r = router({ target: host(), routes: { '': () => {} } });
    await settled();
    const a = r.link('items/42?tab=notes', 'Open');
    expect(a.tagName.toLowerCase()).toBe('a');
    expect(a.getAttribute('href')).toBe('#/items/42?tab=notes');
    expect(a.textContent).toBe('Open');
    expect(r.href('/items/42/')).toBe('#/items/42');
    expect(r.href('')).toBe('#/');
    r.destroy();
  });

  it('a view may use the router itself on the first render', async () => {
    const box = host();
    const r: any = router({ target: box, routes: { '': (h: any) => { h.appendChild(r.link('about', 'About')); } } });
    await settled();
    expect(box.querySelector('a').getAttribute('href')).toBe('#/about');
    r.destroy();
  });

  it('destroy stops rendering on a later hashchange', async () => {
    const hits: string[] = [];
    const r = router({ target: host(), routes: { '': () => { hits.push('home'); }, b: () => { hits.push('b'); } } });
    await settled();
    r.destroy();
    location.hash = '#/b';
    expect(hits).toEqual(['home']);
  });

  it('moves focus to the new view\'s heading, but not on the first render', async () => {
    installLocation('#/one');
    const box = host();
    const before = doc.createElement('button');
    doc.body.appendChild(before);
    before.focus();
    const headings: any = {};
    const onChange: any[] = [];
    const r = router({
      target: box,
      routes: {
        one: (h: any) => { headings.one = heading(h, 'One'); },
        two: (h: any) => { headings.two = heading(h, 'Two'); },
      },
      onChange: (s: any) => onChange.push(s.path),
    });
    await settled();
    expect(doc.activeElement).toBe(before);
    expect(headings.one.hasAttribute('tabindex')).toBe(false);
    r.go('two');
    expect(doc.activeElement).toBe(headings.two);
    expect(headings.two.getAttribute('tabindex')).toBe('-1');
    expect(box.textContent).toBe('Two');
    expect(onChange).toEqual(['one', 'two']);
    r.destroy();
  });
});
