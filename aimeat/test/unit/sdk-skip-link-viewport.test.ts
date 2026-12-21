/**
 * @file sdk-skip-link-viewport.test.ts
 * @description Two accessibility fixes in the served libraries, driven against a small DOM stub:
 *   the skip link aimeat-header.js adds to a page that has none (src/static/sdk-libs/header/skip-link.js),
 *   and the sign-in dialog following the visual viewport, which a phone's keyboard shrinks
 *   (src/static/sdk-libs/auth/modal-focus.js, followViewport through holdFocus).
 *
 *   THE CASE. On 2026-12-21 a hand test in Firefox 162, Safari 26.4 and an iPhone found the node's
 *   front page template with no skip link (the first Tab went to the wordmark) and the iPhone keyboard
 *   over the sign-in dialog's username field, which the dialog could not scroll into view.
 *
 *   FIRST FAIL: skip-link.js did not exist, and against modal-focus.js v1.0.0 the dialog carried no
 *   --aimeat-vv-top or --aimeat-vv-height and nothing listened to the visual viewport.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-skip-link-viewport.test.ts
 * @version-history
 *   2026-12-21 -- Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

type Listener = (e: any) => void;

class El {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  href = '';
  rel = '';
  children: El[] = [];
  parent: El | null = null;
  attrs: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};
  styleProps: Record<string, string> = {};
  style = { setProperty: (k: string, v: string) => { this.styleProps[k] = v; } };
  focused = 0;
  scrolled = 0;
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get nextElementSibling(): El | null {
    if (!this.parent) return null;
    const i = this.parent.children.indexOf(this);
    return this.parent.children[i + 1] || null;
  }
  get firstChild(): El | null { return this.children[0] || null; }
  appendChild(c: El) { c.parent = this; this.children.push(c); return c; }
  insertBefore(c: El, ref: El | null) {
    c.parent = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  setAttribute(k: string, v: string) { this.attrs[k] = v; if (k === 'id') this.id = v; }
  getAttribute(k: string) { return k === 'href' ? this.href || this.attrs.href || null : (this.attrs[k] ?? null); }
  hasAttribute(k: string) { return k in this.attrs; }
  addEventListener(t: string, f: Listener) { (this.listeners[t] ||= []).push(f); }
  contains(el: El | null): boolean {
    for (let n = el; n; n = n.parent) if (n === this) return true;
    return false;
  }
  focus() { this.focused++; doc.activeElement = this; }
  scrollIntoView() { this.scrolled++; }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  querySelectorAll() { return []; }
  all(): El[] { return this.children.flatMap((c) => [c, ...c.all()]); }
}

let doc: any;

function matches(el: El, sel: string): boolean {
  return sel.split(',').map((s) => s.trim()).some((s) => {
    if (s === 'main') return el.tagName === 'MAIN';
    if (s === '[role="main"]') return el.attrs.role === 'main';
    if (s === '[data-skip-target]') return 'data-skip-target' in el.attrs;
    if (s === '#main-content') return el.id === 'main-content';
    if (s === '.skip-link') return el.className.split(' ').includes('skip-link');
    if (s === 'link[rel=stylesheet]') return el.tagName === 'LINK' && el.rel === 'stylesheet';
    return false;
  });
}

function page(build: (body: El) => El | null): { body: El; head: El; mount: El | null } {
  const head = new El('head');
  const body = new El('body');
  doc = {
    head, body, activeElement: body,
    addEventListener: () => {}, removeEventListener: () => {},
    createElement: (t: string) => new El(t),
    querySelector: (s: string) => [...head.all(), ...body.all()].find((e) => matches(e, s)) || null,
    querySelectorAll: (s: string) => [...head.all(), ...body.all()].filter((e) => matches(e, s)),
  };
  (globalThis as any).document = doc;
  const mount = build(body);
  return { body, head, mount };
}

afterEach(() => {
  delete (globalThis as any).document;
  delete (globalThis as any).window;
});

describe('the skip link a template page gets from aimeat-header.js', () => {
  let addSkipLink: (mount: any, label: string) => void;
  beforeEach(async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    ({ addSkipLink } = await import('../../src/static/sdk-libs/header/skip-link.js'));
  });

  it('is the first element of the body, and moves the focus to the first element after the bar', () => {
    const { body, head, mount } = page((b) => {
      const m = b.appendChild(new El('div')); m.id = 'aimeat-header';
      b.appendChild(new El('script'));
      const hero = b.appendChild(new El('div')); hero.className = 'hero';
      b.appendChild(new El('section'));
      return m;
    });
    addSkipLink(mount, 'Siirry sisältöön');
    const link = body.children[0];
    expect(link.className).toBe('skip-link');
    expect(link.textContent).toBe('Siirry sisältöön');
    const hero = body.children.find((c) => c.className === 'hero')!;
    expect(link.href).toBe('#' + hero.id);
    expect(hero.attrs.tabindex).toBe('-1');
    expect('data-skip-target' in hero.attrs).toBe(true);
    let prevented = false;
    link.listeners.click[0]({ preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(true);
    expect(doc.activeElement).toBe(hero);
    expect(head.children.some((l) => l.href === '/css/skip-link.css')).toBe(true);
  });

  it('goes to the main region when the page has one, and keeps its id', () => {
    const { body, mount } = page((b) => {
      const m = b.appendChild(new El('div'));
      b.appendChild(new El('div'));
      const main = b.appendChild(new El('main')); main.id = 'content';
      return m;
    });
    addSkipLink(mount, 'Skip to content');
    expect(body.children[0].href).toBe('#content');
  });

  it('adds nothing to a page that has its own skip link', () => {
    const { body, mount } = page((b) => {
      const own = b.appendChild(new El('a')); own.className = 'skip-link';
      const m = b.appendChild(new El('div'));
      b.appendChild(new El('div'));
      return m;
    });
    addSkipLink(mount, 'Skip to content');
    expect(body.children.filter((c) => c.className === 'skip-link')).toHaveLength(1);
  });
});

describe('the sign-in dialog follows the visual viewport', () => {
  it('writes the visible top and height on the dialog, brings the focused field into view, and stops when it closes', async () => {
    const { body } = page(() => null);
    const vvListeners: Record<string, Listener[]> = {};
    const vv = {
      offsetTop: 0, height: 844,
      addEventListener: (t: string, f: Listener) => { (vvListeners[t] ||= []).push(f); },
      removeEventListener: (t: string, f: Listener) => { vvListeners[t] = (vvListeners[t] || []).filter((g) => g !== f); },
    };
    (globalThis as any).window = { visualViewport: vv };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { holdFocus } = await import('../../src/static/sdk-libs/auth/modal-focus.js');
    const modal = body.appendChild(new El('div'));
    const field = modal.appendChild(new El('input'));
    holdFocus(modal as any);
    expect(modal.styleProps['--aimeat-vv-height']).toBe('844px');
    expect(modal.styleProps['--aimeat-vv-top']).toBe('0px');

    field.focus();
    vv.height = 514; vv.offsetTop = 12;
    vvListeners.resize.forEach((f) => f({}));
    expect(modal.styleProps['--aimeat-vv-height']).toBe('514px');
    expect(modal.styleProps['--aimeat-vv-top']).toBe('12px');
    expect(field.scrolled).toBeGreaterThan(0);

    modal.remove();
    expect(vvListeners.resize).toHaveLength(0);
    expect(vvListeners.scroll).toHaveLength(0);
    // holdFocus moves the focus on a 30 ms timer; let it run while the stub page is still here.
    await new Promise((r) => setTimeout(r, 50));
  });
});
