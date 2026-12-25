/**
 * @file test/unit/living-next-account.test.ts
 * @description A MOUNTED DOCUMENT WHEN ANOTHER ACCOUNT SIGNS IN on the same open page: the readings
 *   are the next person's also without `live`, the decision of the person before is not drawn any
 *   more, and a delivery that was under way sends nothing further in the next person's name.
 * @usage cd aimeat && pnpm vitest run test/unit/living-next-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (change proof of security review portion 57).
 */
import { describe, it, expect, beforeEach } from 'vitest';

type Any = any;
const g = globalThis as Any;

class El {
  children: El[] = []; attrs: Record<string, string> = {}; ls: Record<string, Any[]> = {}; parentNode: El | null = null;
  own = ''; hidden = false; className = ''; disabled = false; value = ''; id = '';
  style = { setProperty() {}, removeProperty() {} }; dataset = {};
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tagName: string) {}
  setAttribute(k: string, v: string) { this.attrs[k] = String(v); }
  getAttribute(k: string) { return this.attrs[k] ?? null; }
  removeAttribute(k: string) { delete this.attrs[k]; }
  addEventListener(t: string, f: Any) { (this.ls[t] ??= []).push(f); }
  removeEventListener() {}
  dispatchEvent() { return true; }
  appendChild(c: El) { c.parentNode = this; this.children.push(c); return c; }
  append(...c: El[]) { c.forEach((x) => this.appendChild(x)); }
  insertBefore(c: El) { return this.appendChild(c); }
  removeChild(c: El) { this.children = this.children.filter((x) => x !== c); return c; }
  remove() { this.parentNode?.removeChild(this); }
  get firstChild() { return this.children[0] ?? null; }
  get textContent(): string { return this.own + this.children.map((c) => c.textContent).join(' '); }
  set textContent(v: string) { this.children = []; this.own = String(v); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}
const text = (s: string) => { const e = new El('#text'); e.own = s; return e; };

g.window = g;
g.addEventListener = () => undefined;
g.removeEventListener = () => undefined;
g.document = {
  documentElement: new El('html'), body: new El('body'), head: new El('head'), visibilityState: 'visible', readyState: 'complete',
  createElement: (t: string) => new El(t), createElementNS: (_: string, t: string) => new El(t), createTextNode: text,
  getElementById: () => null, querySelector: () => null, addEventListener() {}, removeEventListener() {},
};
g.location = { protocol: 'file:', origin: '' };

// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { mount } = await import('../../src/static/sdk-libs/living/index.js') as Any;

const listeners: Record<string, Any[]> = {};
let who: string | null = 'alice@node-a';
const became = (next: string | null) => { who = next; for (const f of listeners[next ? 'login' : 'logout'] ?? []) f(); };
const memory: Record<string, Any> = { 'alice@node-a': 50, 'bob@node-a': 5 };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => {
  who = 'alice@node-a';
  for (const k of Object.keys(listeners)) delete listeners[k];
  g.AIMEAT = {
    auth: {
      getSession: () => (who ? { ghii: who, fetch: async () => ({ ok: true, data: {} }) } : null),
      on: (e: string, f: Any) => { (listeners[e] ||= []).push(f); }, off() {},
    },
    data: { get: async () => (who ? memory[who] : undefined) },
    atelier: {
      mosaic(spec: Any) {
        for (const k of Object.keys(spec.fill)) spec.fill[k](spec.target);
        return { blocks: () => [], refresh() {}, destroy() {} };
      },
    },
  };
});

const layout = { blocks: [{ id: 'sec', component: 'section', props: { title: 'S' } }] };
const base = (nodes: Any) => ({ v: 1, lang: 'en', register: 'x', key: 'sheet', title: 'Sheet', layout, model: { nodes } });

describe('a mounted document and the next account', () => {
  it('the reading of the next account comes with live on', async () => {
    const d = mount(new El('div'), base({ salary: { type: 'source', key: 'my.salary', value: 0 } }));
    expect(d.refusals ?? []).toEqual([]);
    await d.ready;
    expect(d.get('salary')).toBe(50);
    became('bob@node-a'); await settle();
    expect(d.get('salary')).toBe(5);
    d.destroy();
  });

  it('live: false reads the key once at mount, and once for the next account', async () => {
    const d = mount(new El('div'), base({ salary: { type: 'source', key: 'my.salary', value: 0 } }), { live: false });
    await d.ready;
    expect(d.get('salary')).toBe(50);
    became('bob@node-a'); await settle();
    expect(d.get('salary')).toBe(5);
    d.destroy();
  });

  it('the decision of the account before is not drawn any more', async () => {
    const host = new El('div');
    const changes: Any[] = [];
    const d = mount(host, base({
      message: { type: 'value', value: 'private words' },
      triage: { type: 'decide', input: 'message', block: 'sec', gates: 'x',
        questions: { kind: { pickOne: 'Which?', options: { URGENT: 'now', NONE: 'no' } } } },
    }), {
      onChange: (e: Any) => changes.push(e),
      decide: { isAvailable: async () => true, ask: async () => ({ decision_id: 'd1', answers: { kind: { type: 'choice', value: 'URGENT', confidence: 0.99 } } }) },
    });
    expect(d.refusals ?? []).toEqual([]);
    await d.ready;
    await d.decide('triage');
    expect(host.textContent).toContain('URGENT');
    became('bob@node-a'); await settle();
    expect(d.decisions()).toEqual([]);
    expect(String(d.get('triage') ?? '')).toBe('');
    expect(host.textContent).not.toContain('URGENT');
    d.destroy();
  });

  it('a delivery under way ends with its account: not in the next log, and no further message in the next name', async () => {
    const sent: Array<{ as: string | null; url: string }> = [];
    const answers: Array<() => void> = [];
    const told: Any[] = [];
    const d = mount(new El('div'), base({
      phase: { type: 'machine', initial: 'a', states: { a: { on: { GO: 'b' } }, b: {} } },
      one: { type: 'trigger', on: 'phase', target: { kind: 'url', url: 'https://one.example/h' } },
      two: { type: 'trigger', on: 'phase', target: { kind: 'url', url: 'https://two.example/h' } },
    }), {
      onDelivery: (e: Any) => told.push(e.trigger),
      hooks: { transport: (r: Any) => { sent.push({ as: who, url: r.url }); return new Promise((ok) => { answers.push(() => ok({ ok: true, status: 200 })); }); } },
    });
    expect(d.refusals ?? []).toEqual([]);
    await d.ready;
    d.send('GO'); await settle();
    expect(sent).toEqual([{ as: 'alice@node-a', url: 'https://one.example/h' }]);
    became('bob@node-a'); await settle();
    expect(d.deliveries()).toEqual([]);
    answers[0](); await settle();
    answers[1]?.(); await settle();
    expect.soft(d.deliveries().map((e: Any) => e.trigger)).toEqual([]);
    expect.soft(sent.filter((s) => s.as === 'bob@node-a')).toEqual([]);
    d.destroy();
  });
});
