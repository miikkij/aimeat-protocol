/**
 * @file test/unit/living-foreign-document.test.ts
 * @description A DOCUMENT IS DATA, AND ITS READER IS OFTEN NOT ITS WRITER. The record decides which
 *   values go where, so each rule here holds what a record may not decide on the reader's page: a
 *   binding's path stays inside the block it writes to, a formula and a sample have an end, a
 *   change that a machine refused is not shown as made, every recipient of a change is named, and
 *   one account's readings do not stay on the page for the next account.
 * @usage cd aimeat && pnpm vitest run test/unit/living-foreign-document.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57).
 */
import { describe, it, expect, afterEach } from 'vitest';

(globalThis as unknown as { window: unknown }).window = globalThis;
(globalThis as unknown as { document: unknown }).document = {
  documentElement: { getAttribute: () => null },
  querySelector: () => null,
};
(globalThis as unknown as { location: unknown }).location = { protocol: 'file:', origin: '' };

// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { createGraph } = await import('../../src/static/sdk-libs/living/graph.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { planBindings, composeBlock } = await import('../../src/static/sdk-libs/living/bindings.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { setPath } = await import('../../src/static/sdk-libs/living/nodes/binding.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { shapeFor, digPath } = await import('../../src/static/sdk-libs/living/json-path.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { parse } = await import('../../src/static/sdk-libs/living/formula-parse.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { evaluate } = await import('../../src/static/sdk-libs/living/formula-eval.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { createDecisions } = await import('../../src/static/sdk-libs/living/decide-run.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { createDeliveries } = await import('../../src/static/sdk-libs/living/deliver.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { outwardShape } = await import('../../src/static/sdk-libs/living/hooks-shapes.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const { validate } = await import('../../src/static/sdk-libs/living/index.js');

type Any = Record<string, any>;

function bound(prop: string): Any {
  return {
    v: 1, lang: 'en', register: 'x', layout: { blocks: [{ id: 'dial', component: 'gauge', props: {} }] },
    model: { nodes: {
      t: { type: 'value', value: 'words from the record' },
      wire: { type: 'binding', block: 'dial', prop, from: 't' },
    } },
  };
}

describe('a binding writes inside its own block and nowhere else', () => {
  const proto = Object.prototype as unknown as Any;
  afterEach(() => { delete proto.livingMark; });

  for (const prop of ['__proto__.livingMark', 'series.__proto__.livingMark', 'constructor.prototype.livingMark']) {
    it(`leaves every other object as it was for ${prop}`, () => {
      const doc = bound(prop);
      const graph = createGraph(doc);
      graph.refresh();
      for (const [, entries] of planBindings(doc)) composeBlock(graph, entries, { series: {} });
      expect(({} as Any).livingMark).toBeUndefined();
      expect(validate(doc).refusals.join(' ')).toContain('wire');
    });
  }

  it('still reaches a nested prop, a row position and the block as a whole', () => {
    const into: Any = {};
    setPath(into, ['series', '0', 'values'], [1, 2]);
    setPath(into, ['value'], 5);
    expect(into).toEqual({ series: [{ values: [1, 2] }], value: 5 });
    expect(validate(bound('series.0.values')).refusals.join(' ')).not.toContain('wire');
  });
});

describe('work that a record asks for has an end', () => {
  const none = { get: () => undefined };
  it('answers with words when rows inside rows take too many steps', () => {
    const out = evaluate(parse('sum(map(range(20000), sum(map(range(20000), x * i))))'), none) as Any;
    expect(String(out.error)).toContain('steps');
  });
  it('answers with words when a row of whole rows takes too much', () => {
    const out = evaluate(parse('count(map(range(20000), range(20000)))'), none) as Any;
    expect(String(out.error)).toContain('steps');
  });
  it('answers with words when a text joins itself again and again', () => {
    const out = evaluate(parse('fold(range(60), "ab", acc & acc)'), none) as Any;
    expect(String(out.error)).toContain('text');
  });
  it('still works a full row out, and the next formula starts from nothing', () => {
    const full = parse('sum(map(range(20000), x * 2 + 1))');
    for (let i = 0; i < 12; i++) expect(evaluate(full, none)).toBe(400000000);
    expect(evaluate(parse('sum(map(range(365), sum(map(range(24), x))))'), none)).toBe(365 * 276);
  });
  it('shows a sample for a very late position without building every place before it', () => {
    const shape = JSON.stringify(shapeFor('prices[900000000].now', 4.2));
    expect(shape.length).toBeLessThan(500);
    expect(shape).toContain('900000000');
    expect(shape).toContain('"now":4.2');
  });
  it('shows the exact structure for an ordinary position', () => {
    const shape = shapeFor('prices[2].now', 4.2);
    expect(digPath(shape, 'prices[2].now')).toBe(4.2);
    expect(shape.prices).toHaveLength(3);
  });
});

/** A message that a model reads, and a machine whose move has a guard. */
function ticket(): Any {
  return {
    v: 1, lang: 'en', key: 'sheet',
    model: { nodes: {
      message: { type: 'value', value: '' },
      open: { type: 'value', value: 0 },
      ticket: { type: 'machine', initial: 'new', states: {
        new: { on: { URGENT: { target: 'urgent', guard: 'open > 0' } } }, urgent: {},
      } },
      triage: { type: 'decide', input: 'message', machine: 'ticket', event: 'kind', thresholds: { kind: 0.9 },
        questions: { kind: { type: 'choice', instructions: 'Which?', criteria: { URGENT: 'now', NONE: 'no' } } } },
    } },
  };
}

function judged(open: number) {
  const doc = ticket();
  doc.model.nodes.open.value = open;
  const graph = createGraph(doc);
  graph.refresh();
  const reviews: Any[] = [];
  const asked: string[] = [];
  const judge = createDecisions({
    doc, graph,
    timers: { set: () => 0, clear: () => undefined },
    decide: () => ({
      isAvailable: async () => true,
      ask: async (s: string) => { asked.push(s); return { decision_id: 'd1', answers: { kind: { type: 'choice', value: 'URGENT', confidence: 0.5 } } }; },
      review: async (...a: unknown[]) => { reviews.push(a); },
    }),
  } as Any);
  return { doc, graph, judge, reviews, asked };
}

describe('a timer in the state a document opens in', () => {
  it('waits its time from the opening and does not fire at once', () => {
    const graph = createGraph({ v: 1, model: { nodes: {
      phase: { type: 'machine', initial: 'open', states: { open: { after: { 60000: 'late' } }, late: {} } },
    } } });
    graph.refresh();
    const now = Date.now();
    expect(graph.nextDue(now)).toBeGreaterThan(50000);
    expect(graph.tick(now + 1000).transitions).toEqual([]);
    expect(graph.valueOf('phase')).toBe('open');
    graph.tick(now + 61000);
    expect(graph.valueOf('phase')).toBe('late');
  });
});

describe('a move that the machine refused is not shown as made', () => {
  it('says that the state stayed when a guard refuses the choice of the person', async () => {
    const d = judged(0);
    d.graph.set('message', 'the house is cold');
    await d.judge.ask('triage', true);
    expect(d.graph.valueOf('triage')).toBe('person');
    d.judge.resolve('triage', 'URGENT');
    expect(d.graph.valueOf('ticket')).toBe('new');
    expect(d.graph.valueOf('triage')).toBe('stayed');
    expect(d.judge.list().at(-1)).toMatchObject({ outcome: 'stayed', event: '', by: 'person' });
  });
  it('says that it moved when the machine takes the choice', async () => {
    const d = judged(1);
    d.graph.set('message', 'the house is cold');
    await d.judge.ask('triage', true);
    d.judge.resolve('triage', 'URGENT');
    expect(d.graph.valueOf('ticket')).toBe('urgent');
    expect(d.graph.valueOf('triage')).toBe('moved');
    expect(d.judge.list().at(-1)).toMatchObject({ outcome: 'moved', event: 'URGENT', by: 'person' });
    expect(d.reviews).toHaveLength(1);
  });
});

describe('the gear of a machine names everybody the change goes to', () => {
  function told(): Any {
    return { v: 1, lang: 'en', model: { nodes: {
      phase: { type: 'machine', initial: 'a', states: { a: { on: { GO: 'b' } }, b: {} } },
      first: { type: 'trigger', on: 'phase', target: { kind: 'url', url: 'https://one.example/hook' } },
      second: { type: 'trigger', on: 'phase', target: { kind: 'agent', agent: 'helper' } },
      third: { type: 'trigger', on: 'phase', enabled: false, target: { kind: 'url', url: 'https://three.example/hook' } },
    } } };
  }
  it('lists the other recipients beside the one that is edited', () => {
    const doc = told();
    const graph = createGraph(doc);
    graph.refresh();
    const shape = outwardShape({ id: 'phase', node: doc.model.nodes.phase, doc, graph });
    expect(shape.trigger).toBe('first');
    expect(shape.others).toEqual([
      { id: 'second', kind: 'agent', to: 'helper', enabled: true },
      { id: 'third', kind: 'url', to: 'https://three.example/hook', enabled: false },
    ]);
    expect(outwardShape({ id: 'second', node: doc.model.nodes.second, doc, graph }).others.map((o: Any) => o.id))
      .toEqual(['first', 'third']);
  });
});

describe('the readings of one account do not stay for the next one', () => {
  function page() {
    const doc: Any = { v: 1, lang: 'en', key: 'sheet', model: { nodes: {
      typed: { type: 'value', value: 1 },
      salary: { type: 'source', key: 'my.salary', value: 0 },
      spot: { type: 'source', url: 'https://api.example/p', value: 0 },
      sum: { type: 'formula', expr: 'typed + salary' },
      phase: { type: 'machine', initial: 'low', states: { low: { on: { UP: 'high' } }, high: { on: { DOWN: 'low' } } },
        when: [{ expr: 'salary > 10', send: 'UP' }, { expr: 'salary < 10', send: 'DOWN' }] },
      tell: { type: 'trigger', on: 'phase', target: { kind: 'agent', agent: 'helper' } },
    } } };
    const graph = createGraph(doc);
    graph.refresh();
    const sent: Any[] = [];
    const deliveries = createDeliveries({ doc, graph, hooks: {
      task: async (t: Any) => { sent.push(t); return { status: 201, ms: 1 }; }, words: () => '', status: () => ({ signedIn: true }),
    } } as Any);
    deliveries.prime();
    let who: string | null = 'alice@node-a';
    const listeners: Record<string, Array<() => void>> = {};
    (globalThis as Any).AIMEAT = { auth: {
      getSession: () => (who ? { ghii: who } : null),
      on: (e: string, f: () => void) => { (listeners[e] ||= []).push(f); },
      off: (e: string, f: () => void) => { listeners[e] = (listeners[e] || []).filter((x) => x !== f); },
    } };
    const became = (next: string | null, event: string) => { who = next; for (const f of listeners[event] || []) f(); };
    return { doc, graph, sent, deliveries, became, listeners };
  }

  it('empties what was read when another person signs in, keeps what was typed and tells nobody', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { followAccount } = await import('../../src/static/sdk-libs/living/account.js');
    const p = page();
    const drawn: string[][] = [];
    const calls: string[] = [];
    const stop = followAccount({
      doc: p.doc, graph: p.graph, announce: (c: string[]) => drawn.push(c),
      forget: () => { calls.push('forget'); return []; }, read: () => calls.push('read'),
    });
    p.graph.set('typed', 7);
    p.graph.set('salary', 50);
    p.graph.set('spot', 3);

    p.became('alice@node-a', 'login');
    expect(p.graph.valueOf('salary')).toBe(50);
    expect(calls).toEqual([]);

    // The same first name on another server is another person.
    p.became('alice@node-b', 'login');
    expect(p.graph.valueOf('salary')).toBe(0);
    expect(p.graph.valueOf('spot')).toBe(0);
    expect(p.graph.valueOf('sum')).toBe(7);
    expect(p.graph.valueOf('typed')).toBe(7);
    expect(drawn.flat()).toContain('salary');
    expect(calls).toEqual(['forget', 'read']);
    expect(p.sent).toEqual([]);

    p.graph.set('salary', 60);
    p.became(null, 'logout');
    expect(p.graph.valueOf('salary')).toBe(0);

    stop();
    p.graph.set('salary', 70);
    p.became('bob@node-a', 'login');
    expect(p.graph.valueOf('salary')).toBe(70);
  });

  it('drops an answer that was asked for the person before', async () => {
    const d = judged(1);
    d.graph.set('message', 'private words');
    const asking = d.judge.ask('triage', true);
    d.judge.forget();
    await asking;
    expect(d.graph.valueOf('triage')).not.toBe('person');
    expect(d.judge.list()).toEqual([]);
  });
});
