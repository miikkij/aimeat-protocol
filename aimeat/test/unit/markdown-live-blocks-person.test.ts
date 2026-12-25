/**
 * @file test/unit/markdown-live-blocks-person.test.ts
 * @description Whose readings a live memory block shows when the session comes late: aimeat-auth
 *   loaded after the library, and a session that is restored after the text was drawn.
 * @usage cd aimeat && pnpm vitest run test/unit/markdown-live-blocks-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (change proof of security review portion 57).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Any = any;
const g = globalThis as Any;

class Node1 {
  kids: Any[] = []; on: Record<string, () => void> = {}; cls = ''; up: Node1 | null = null; text = '';
  constructor(public tag: string) {}
  setAttribute(k: string, v: string) { if (k === 'class') this.cls = v; }
  addEventListener(k: string, fn: () => void) { this.on[k] = fn; }
  appendChild(c: Any) { c.up = this; this.kids.push(c); return c; }
  replaceChild(a: Any, b: Any) { a.up = this; this.kids[this.kids.indexOf(b)] = a; }
  replaceWith(a: Any) { this.up!.replaceChild(a, this); }
  get textContent(): string { return this.text + this.kids.map((k) => k.textContent).join(''); }
  set textContent(v: string) { this.text = v; this.kids = []; }
  querySelectorAll(q: string): Node1[] {
    const cls = q.split('.').pop()!;
    return this.kids.flatMap((k) => (k instanceof Node1 ? [...(k.cls.split(' ').includes(cls) ? [k] : []), ...k.querySelectorAll(q)] : []));
  }
}

let page: Node1; let heard: Record<string, Any[]>; let parsed: Any[]; let reader: string | null; let reads: string[];
const block = '~~~aimeat-memory\nkey: notes.a\n~~~\n';
const auth = {
  on: (e: string, fn: Any) => { (heard[e] ??= []).push(fn); }, off() {},
  getSession: () => (reader ? { ghii: reader, jwt: 'x', fetch: async () => { reads.push(reader!); return { ok: true, data: { value: 'kept by ' + reader } }; } } : null),
};
const tell = (e: string) => { for (const fn of heard[e] ?? []) fn(); };
const settle = async () => { for (let i = 0; i < 200; i++) await new Promise((r) => setTimeout(r, 0)); };

async function library(readyState: string, withAuth: boolean) {
  vi.resetModules();
  g.window = g;
  g.location = { protocol: 'https:', origin: 'https://node.test' };
  g.document = {
    readyState, addEventListener: (_: string, fn: Any) => parsed.push(fn),
    createElement: (t: string) => new Node1(t), createTextNode: (s: string) => ({ textContent: s }),
    getElementById: () => ({}), querySelector: () => null, querySelectorAll: (q: string) => page.querySelectorAll(q),
    documentElement: { getAttribute: () => null },
    head: { appendChild: (s: Any) => { queueMicrotask(() => s.onerror && s.onerror()); return s; } },
  };
  g.AIMEAT = withAuth ? { auth } : {};
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/markdown/index.js');
  return g.AIMEAT.md;
}
beforeEach(() => { page = new Node1('body'); heard = {}; parsed = []; reader = null; reads = []; });

describe('whose readings a live block shows', () => {
  it('aimeat-auth loaded after the library and signed in before the document was parsed: a sign-out clears the page', async () => {
    const md = await library('loading', false);
    g.AIMEAT.auth = auth;                       // the next script tag
    reader = 'alice@node.test'; tell('login');  // its restore answers while a later script still loads
    page.appendChild(await md.renderRich(block)); await settle();
    expect(page.textContent).toContain('kept by alice@node.test');
    for (const f of parsed) f();                // DOMContentLoaded
    reader = null; tell('logout'); await settle();
    expect(page.textContent).not.toContain('kept by alice@node.test');
  });

  it('sixty blocks, and the page restores the session after it drew them: fifty are read', async () => {
    const md = await library('complete', true);
    page.appendChild(await md.renderRich(block.repeat(60))); await settle();
    expect(reads).toHaveLength(0);
    reader = 'alice@node.test'; tell('login'); await settle();
    expect(reads).toHaveLength(50);
  });
});
