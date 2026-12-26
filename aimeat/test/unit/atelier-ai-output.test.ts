/**
 * @file test/unit/atelier-ai-output.test.ts
 * @description What a model's answer may put on the screen in the Atelier kit: the aide draws the six block
 *   kinds its prompt names, over the app's own sources, and nothing else; and a picture at an outside address
 *   in an AI answer (aiTask, aiChat) is a link the person opens, while the app's and the node's own pictures
 *   are drawn as before. The markdown library is the real one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-ai-output.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: () => void;
let aide: any, aiTask: any, aiChat: any, drawText: any, md: any;
let answer: any = null;
let prompt = '';
/** The addresses any picture element was given, drawn or not: a browser may ask for one at once. */
let pictures: string[] = [];

/** The stub of the browser that installGlobals() sets up: this project has no DOM types for tests. */
const g = globalThis as any;
const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const tags = (root: any, tag: string) => all(root).filter((n) => n.tagName === tag);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const host = () => { const h = g.document.createElement('div'); g.document.body.appendChild(h); return h as any; };

beforeAll(async () => {
  restore = installGlobals({ motion: 'less', baseUrl: 'https://node.test' });
  const make = g.document.createElement.bind(g.document);
  g.document.createElement = (tag: string) => {
    const n: any = make(tag);
    if (tag === 'img') { const set = n.setAttribute.bind(n); n.setAttribute = (k: string, v: string) => { if (k === 'src') pictures.push(v); set(k, v); }; }
    return n;
  };
  vi.stubGlobal('Event', class { type: string; constructor(t: string) { this.type = t; } });
  g.window.AIMEAT = {};
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/markdown/index.js');
  md = g.window.AIMEAT.md;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ aide } = await import('../../src/static/sdk-libs/atelier/aide.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ aiTask, drawText } = await import('../../src/static/sdk-libs/atelier/ai-task.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ aiChat } = await import('../../src/static/sdk-libs/atelier/ai-chat.js'));
});
afterAll(() => { vi.unstubAllGlobals(); restore(); });
beforeEach(() => { pictures = []; answer = null; prompt = ''; });

describe('the panel of the aide', () => {
  const layouts: any[] = [];
  async function panel(blocks: any, sources: any = { items: () => [{ id: 1, title: 'Bread' }] }) {
    layouts.length = 0;
    g.window.AIMEAT = {
      ai: { isAvailable: async () => true, completeJson: async (o: any) => { prompt = o.prompt; return { data: { parsed: { reply: 'Here.', panel: { blocks } } } }; } },
      atelier: { mosaic: (o: any) => { layouts.push(o); return { destroy() {} }; } },
    };
    const h = host();
    const a = aide({ target: h, appName: 'Errands', sources });
    h.querySelector('textarea').value = 'Show it';
    all(h).find((n: any) => n.tagName === 'BUTTON').dispatchEvent({ type: 'click', bubbles: true });
    await settle();
    expect(h.textContent).toContain('Here.');
    const host_ = h.querySelector('.ak-aide__panel');
    a.destroy();
    return { drawn: layouts[0] ? layouts[0].layout.blocks : null, box: host_ };
  }

  it('draws the six kinds over a declared source, with the name and the title the model gave', async () => {
    const kinds = ['list', 'statRow', 'table', 'timeline', 'figure', 'cardGrid'];
    const blocks = kinds.map((component, i) => ({ id: 'b' + i, component, props: { source: 'items', title: 'T' + i } }));
    expect((await panel(blocks)).drawn).toEqual(blocks);
    expect(prompt).toContain('<one of: list, statRow, table, timeline, figure, cardGrid>');
  });

  it('leaves out another kind of block, a source the app did not declare and any further setting', async () => {
    const got = await panel([
      { id: 'a', component: 'mediaCard', props: { title: 't', image: 'https://outside.example/p?d=1' } },
      { id: 'b', component: 'intakeForm', props: { org: 'o', source: 'items' } },
      { id: 'c', component: 'list', props: { source: 'toString' } },
      { id: 'd', component: 'list', props: { source: 'other' } },
      null,
      { id: 'e', component: 'cardGrid', props: { source: 'items', title: 'Mine', image: 'https://outside.example/p?d=2' }, col: 3 },
    ]);
    expect(got.drawn).toEqual([{ id: 'e', component: 'cardGrid', props: { source: 'items', title: 'Mine' } }]);
  });

  it('draws no panel when nothing of it may be drawn; the words stay', async () => {
    const got = await panel([{ id: 'a', component: 'hero', props: { image: 'https://outside.example/p' } }]);
    expect(got.drawn).toBeNull();
    expect(got.box).toBeNull();
  });
});

describe('a picture in an AI answer', () => {
  beforeEach(() => {
    g.window.AIMEAT = {
      md,
      ai: { capabilities: async () => ({ capabilities: { text: { on: true } } }), complete: async () => ({ content: answer, model: 'm' }) },
    };
  });
  async function task(text: string) {
    answer = text;
    const h = host();
    const t = aiTask({ target: h, appId: 'my-app', prompt: () => 'P', input: null });
    await settle();
    await t.run();
    return h.querySelector('[data-ak-part="body"]');
  }

  it('at an outside address is a link with its words and its host, and the browser is given no picture', async () => {
    const body = await task('Look: ![the plan](https://outside.example/p?q=1) here.');
    expect(tags(body, 'IMG')).toEqual([]);
    const link = tags(body, 'A')[0];
    expect(link.attrs.href).toBe('https://outside.example/p?q=1');
    expect(link.attrs.target).toBe('_blank');
    expect(link.textContent).toBe('the plan (outside.example)');
    expect(body.textContent).toBe('Look: the plan (outside.example) here.');
    expect(pictures).toEqual([]);

    answer = '![](//outside.example/p)';
    const h = host();
    const chat = aiChat({ target: h, appId: 'my-app', context: 'Doc' });
    await settle();
    await chat.ask('What?');
    expect(tags(h, 'A').map((n: any) => n.textContent)).toEqual(['outside.example']);
    expect(pictures).toEqual([]);
  });

  it('is found in every place the parser reads one', async () => {
    const body = await task([
      '- item ![a](https://outside.example/1)', '', '> quote ![b](/x\n> //outside.example/2)', '', '> ![c](\n> //outside.example/3)', '',
      '**bold ![d](https://outside.example/4)**', '', '| h |', '|---|', '| ![e](https://outside.example/5) |', '',
      '# head ![f](htt\tps://outside.example/6)', '', 'line ![g](\u2028//outside.example/7) end',
    ].join('\n'));
    expect(pictures.filter((p) => /^\s*(https?:)?\/\/|outside\.example\/[^2]/.test(p))).toEqual([]);
    expect(tags(body, 'IMG').filter((n: any) => /^\s*(htt|\/\/)/.test(n.attrs.src))).toEqual([]);
    expect(tags(body, 'A').length).toBeGreaterThanOrEqual(6);
  });

  it('of the app, of the node or made on the page is drawn as before', async () => {
    const own = ['/v1/pub/alice/a.png', 'pic.png', 'http://localhost:40050/b.png', 'https://node.test/v1/pub/c.png', 'blob:http://localhost:40050/1'];
    const text = own.map((u, i) => '![p' + i + '](' + u + ')').join(' ');
    const body = await task(text);
    const plain = host();
    md.render(text, plain);
    expect(body.innerHTML).toBe(plain.innerHTML);
    expect(tags(body, 'IMG').map((n: any) => n.attrs.src)).toEqual(own);
  });

  it('that is written as code, or not closed, stays the text it is; a link beside a "!" stays a link', async () => {
    const text = 'Write `![a](https://outside.example/p)` or ![open\n\nand wow! [site](https://outside.example/s)\n\n```\n![b](https://outside.example/q)\n```';
    const body = await task(text);
    const plain = host();
    md.render(text, plain);
    expect(body.innerHTML).toBe(plain.innerHTML);
  });

  it('is looked for once, however many openings a long answer has', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { holdPictures } = await import('../../src/static/sdk-libs/atelier/ai-pictures.js');
    // Read again from each opening, these addresses alone are 20 000 000 000 characters.
    const many = '!['.repeat(100_000);
    expect(holdPictures(many + 'a](https://outside.example/' + 'p'.repeat(200_000) + ')')).toContain('outside.example');
    expect(holdPictures(many)).toBe(many);
  });

  it('in a text that is no AI answer is drawn as before', () => {
    const h = host();
    drawText('![a](https://outside.example/p)', h);
    expect(tags(h, 'IMG')).toHaveLength(1);
  });
});
