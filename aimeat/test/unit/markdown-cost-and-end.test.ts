/**
 * @file test/unit/markdown-cost-and-end.test.ts
 * @description A text somebody else wrote is drawn in the reader's page, so drawing it always ends and
 *   its cost follows its length. Covers both copies of the parser: the served library (AIMEAT.md) and
 *   the node's own component. The cases run in a child process with a time limit, because an endless
 *   or slow parse would hold the runner; each case prints one line, so a case that is missing did not end.
 *   Also: ordinary text is drawn as before, and a live memory block follows who is signed in.
 * @usage cd aimeat && pnpm vitest run test/unit/markdown-cost-and-end.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57).
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const LIB = resolve(__dirname, '../../src/static/sdk-libs/markdown/index.js');
const COMPONENT = resolve(__dirname, '../../public/components/Markdown.js');

/** name → [a JavaScript expression for the text, the drawn form or null when only the end matters]. */
const CASES: Record<string, [string, string | null]> = {
  'a heading with a line separator': [String.raw`'# a\u2028b'`, '<h1>a</h1><p>b</p>'],
  'a heading with a paragraph separator': [String.raw`'# a\u2029b'`, '<h1>a</h1><p>b</p>'],
  'a bullet with a line separator': [String.raw`'- a\u2028b'`, null],
  'a numbered line with a line separator': [String.raw`'1. a\u2028b'`, null],
  'a fence with a line separator': [String.raw`'~~~ a\u2028b\n~~~'`, '<pre><code>b</code></pre>'],
  'quotes inside quotes': [`'>'.repeat(20000)`, null],
  'marks inside marks': [`'_'.repeat(20000) + 'a' + '_'.repeat(20000)`, null],
  'links inside links': [`'['.repeat(20000) + 'a' + '](b)'.repeat(20000)`, null],
  'underscores that never close': [`'_a '.repeat(60000)`, null],
  'brackets that never close': [`'['.repeat(100000)`, null],
  'addresses that never close': [`'[a]('.repeat(50000)`, null],
  'a table line of spaces': [`'a|b\\n|' + ' '.repeat(190000) + 'x'`, null],
  'an address with closing brackets': [`'https://a.example/' + ')'.repeat(190000)`, null],
  'a host with dashes': [`'a' + '-'.repeat(60000) + '!'`, null],
  'ordinary marks': [`'a *b* **c** _d_ \`e\` [f](https://g.example/)'`,
    '<p>a <em>b</em> <strong>c</strong> <em>d</em> <code>e</code> <a>f</a></p>'],
  'a mark inside a mark': [`'**a _b_ c** _d *e* f_'`, '<p><strong>a <em>b</em> c</strong> <em>d <em>e</em> f</em></p>'],
  'a lone underscore before a closed one': [`'snake_case _a b_ _c'`, '<p>snake_case <em>a b</em> _c</p>'],
  'a quote inside a quote': [`'> a\\n> > b'`, '<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote>'],
  'a table': [`'| a | b |\\n| :-- | --: |\\n| 1 | 2 |'`, null],
  'a code block with an empty line': [`'~~~\\na\\n\\n# b\\n~~~\\nc'`, '<pre><code>a\n\n# b</code></pre><p>c</p>'],
};

const CHILD = `
const show = n => typeof n === 'string' ? n : n == null || n === false ? '' : Array.isArray(n) ? n.map(show).join('')
  : 's' in n ? n.s : '<' + n.t + '>' + show(n.k) + '</' + n.t + '>';
class N {
  constructor(t) { this.t = t; this.k = []; }
  setAttribute() {}
  appendChild(c) { this.k.push(c); return c; }
  set textContent(v) { this.k = [{ s: String(v) }]; }
}
let draw;
if (process.env.MD_COPY === 'library') {
  globalThis.document = { createElement: t => new N(t), createTextNode: s => ({ s }), getElementById: () => null, head: new N('head'), documentElement: { getAttribute: () => null }, querySelector: () => null };
  globalThis.window = globalThis;
  globalThis.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://node.test/' };
  await import(process.env.MD_FILE);
  draw = text => globalThis.AIMEAT.md.render(text);
} else {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL(process.env.MD_FILE), 'utf8').replace(/^import .*$/gm, '').replace(/^export default .*$/gm, '').replace(/^export /gm, '');
  const h = (t, p, ...k) => ({ t: typeof t === 'string' ? t : 'part', k });
  draw = new Function('h', 'Mermaid', 'MemoryEmbed', src + '; return text => Markdown({ text });')(h, () => null, () => null);
}
for (const [name, text] of Object.entries({ CASES_HERE })) {
  let out;
  try { out = show(draw(text)); } catch (e) { out = 'THREW ' + e.name; }
  console.log(JSON.stringify([name, out.replace(/^<div>|<\\/div>$/g, '').slice(0, 400)]));
}
if (process.env.MD_COPY === 'library') {
  const long = 'a' + ' '.repeat(150000) + 'b\\nSource: https://a.example/' + '.'.repeat(150000) + 'x\\n' + '【https://a'.repeat(15000);
  console.log(JSON.stringify(['citations of long runs', String(globalThis.AIMEAT.md.citations(long).sources.length > 0)]));
}`;

function run(copy: string, file: string): Record<string, string> {
  const cases = Object.entries(CASES).map(([n, [expr]]) => `${JSON.stringify(n)}: ${expr}`).join(',\n');
  const r = spawnSync(process.execPath, ['--max-old-space-size=600', '--input-type=module', '-e', CHILD.replace('CASES_HERE', () => cases)],
    { timeout: 25_000, encoding: 'utf8', killSignal: 'SIGKILL', env: { ...process.env, MD_COPY: copy, MD_FILE: pathToFileURL(file).href } });
  const done: Record<string, string> = {};
  for (const line of (r.stdout ?? '').split('\n')) {
    if (!line.startsWith('[')) continue;
    const [name, out] = JSON.parse(line) as [string, string];
    done[name] = out;
  }
  return done;
}

for (const [copy, file] of [['library', LIB], ['component', COMPONENT]] as const) {
  describe(`the ${copy} draws any text to its end`, () => {
    let done: ReturnType<typeof run> | null = null;
    for (const [name, [, want]] of Object.entries(CASES)) {
      it(name, () => {
        done ??= run(copy, file);
        expect(done[name], 'the parse did not end').toBeDefined();
        expect(done[name]).not.toMatch(/^THREW/);
        if (want !== null) expect(done[name]).toBe(want);
      }, 40_000);
    }
    if (copy === 'library') {
      it('citations of long runs', () => {
        done ??= run(copy, file);
        expect(done['citations of long runs'], 'the reading did not end').toBe('true');
      }, 40_000);
    }
  });

  it(`the ${copy} reads the same table dividers as the one expression did`, () => {
    const src = readFileSync(file, 'utf8');
    const name = copy === 'library' ? 'isDivider' : 'isTableDivider';
    const from = src.indexOf(`function ${name}(`);
    const now = new Function(`${src.slice(from, src.indexOf('\n}\n', from) + 2)}; return ${name};`)() as (l: string) => boolean;
    const before = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
    const parts = ['|', '---', ':--', '--:', ' ', '-', ':---:', 'a'];
    for (let n = 0; n < parts.length ** 5; n++) {
      let line = '';
      for (let k = n, i = 0; i < 5; i++, k = Math.floor(k / parts.length)) line += parts[k % parts.length];
      if (now(line) !== before.test(line)) expect(line, 'read differently').toBe('');
    }
  });
}

/** Enough of a page for the library's safe form and its live blocks. */
class Node1 {
  kids: any[] = []; on: Record<string, () => void> = {}; cls = ''; up: Node1 | null = null; text = '';
  constructor(public tag: string) {}
  setAttribute(k: string, v: string) { if (k === 'class') this.cls = v; }
  addEventListener(k: string, fn: () => void) { this.on[k] = fn; }
  appendChild(c: any) { c.up = this; this.kids.push(c); return c; }
  replaceChild(a: any, b: any) { a.up = this; this.kids[this.kids.indexOf(b)] = a; }
  replaceWith(a: any) { this.up!.replaceChild(a, this); }
  get textContent(): string { return this.text + this.kids.map(k => k.textContent).join(''); }
  set textContent(v: string) { this.text = v; this.kids = []; }
  querySelectorAll(q: string): Node1[] {
    const cls = q.split('.').pop()!;
    return this.kids.flatMap(k => (k instanceof Node1 ? [...(k.cls.split(' ').includes(cls) ? [k] : []), ...k.querySelectorAll(q)] : []));
  }
}

const page = new Node1('body');
const heard: Record<string, Array<() => void>> = {};
let reader: string | null = 'alice@node.test';
let reads: Array<{ who: string; answer: () => void }> = [];

async function library(): Promise<any> {
  const g = globalThis as any;
  g.window = g;
  g.location = { protocol: 'https:', origin: 'https://node.test' };
  g.document = {
    createElement: (t: string) => new Node1(t),
    createTextNode: (s: string) => ({ textContent: s }),
    getElementById: () => ({}), querySelector: () => null,
    querySelectorAll: (q: string) => page.querySelectorAll(q),
    documentElement: { getAttribute: () => null },
    // No script loads here, so renderRich() draws the safe form and then its live blocks.
    head: { appendChild: (s: any) => { queueMicrotask(() => s.onerror && s.onerror()); return s; } },
  };
  g.AIMEAT = g.AIMEAT ?? {};
  g.AIMEAT.auth = {
    on: (e: string, fn: () => void) => { (heard[e] ??= []).push(fn); },
    getSession: () => (reader ? {
      ghii: reader, jwt: 'x',
      fetch: () => { const who = reader!; return new Promise(ok => { reads.push({ who, answer: () => ok({ ok: true, data: { value: 'kept by ' + who } }) }); }); },
    } : null),
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/markdown/index.js');
  return g.AIMEAT.md;
}
const turn = () => new Promise(r => setTimeout(r, 0));
const tell = (e: string) => { for (const fn of heard[e] ?? []) fn(); };

describe('citations()', () => {
  it('cuts the sentence marks off an address and the spaces off a line', async () => {
    const { citations } = await library();
    const out = citations('Words here.  \nSource: https://a.example/page.,\n');
    expect(out.sources.map((s: { url: string }) => s.url)).toEqual(['https://a.example/page']);
    expect(out.body).toBe('Words here.');
  });
});

describe('a live memory block', () => {
  const block = '~~~aimeat-memory\nkey: notes.a\n~~~\n';

  it('shows what the reader may read, and nothing of it to the person who signs in next', async () => {
    const md = await library();
    page.kids = []; reads = []; reader = 'alice@node.test';
    page.appendChild(await md.renderRich(block));
    expect(reads.map(r => r.who)).toEqual(['alice@node.test']);
    reads[0].answer(); await turn();
    expect(page.textContent).toContain('kept by alice@node.test');

    tell('login'); await turn();                     // the same person's session again: nothing to do
    expect(reads.length).toBe(1);
    expect(page.textContent).toContain('kept by alice@node.test');

    reader = null; tell('logout'); await turn();
    expect(page.textContent).not.toContain('kept by');

    reader = 'alice@other.test'; tell('login'); await turn();
    reader = 'bob@node.test'; tell('login'); await turn();
    for (const r of reads.slice(1)) r.answer();      // the answer for the person before comes late
    await turn();
    expect(page.textContent).toContain('kept by bob@node.test');
    expect(page.textContent).not.toContain('kept by alice');
  });

  it('reads a few at a time, and the blocks past the first fifty when their button is pressed', async () => {
    const md = await library();
    page.kids = []; reads = []; reader = 'alice@node.test';
    page.appendChild(await md.renderRich(block.repeat(60)));
    expect(reads.length).toBe(4);
    for (let i = 0; i < 100 && i < reads.length; i++) { reads[i].answer(); await turn(); }
    expect(reads.length).toBe(50);
    page.querySelectorAll('.md-mem-refresh')[59].on.click();
    expect(reads.length).toBe(51);
    reads[50].answer(); await turn();
    expect(page.querySelectorAll('.md-mem')[59].textContent).toContain('kept by alice');
  });
});
