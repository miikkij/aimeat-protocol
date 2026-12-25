/**
 * @file test/unit/markdown-two-parsers-agree.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two Markdown parsers stay: the plain form of the served library (AIMEAT.md.render) and the
 *   component of the node's own pages (public/components/Markdown.js). This test draws the same texts with
 *   both and compares what came out in a form that belongs to neither: the kind of each block and mark,
 *   what is inside what, where a link or an image points, and the text. Attributes that only style or
 *   protect (class, rel, target, tabindex) are not compared.
 *
 *   WHERE THEY DIFFER is listed in DIFFERENCES, each with its reason and with what each parser draws, so a
 *   new difference turns this test red, and so does a listed one that is gone. A change that belongs in
 *   both parsers is made in both.
 * @structure the two loaders · neutral() · CORPUS · DIFFERENCES · the line and the mark combinations
 * @usage cd aimeat && pnpm exec vitest run test/unit/markdown-two-parsers-agree.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57, decisions).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Draw = (text: string) => string;

/** One drawn node, whichever parser drew it: a tag (or the name of a live part), its attributes and its children. */
type Drawn = { tag: string; attrs: Record<string, unknown>; kids: unknown[] };
const isDrawn = (n: unknown): n is Drawn => typeof n === 'object' && n !== null && 'tag' in n;

/**
 * A drawn tree as text: `<kind to="…">…</kind>`. Neighbouring texts read as one, which is how they show.
 * The class of a live memory block in the library is its kind, as the component's own part is.
 */
function neutral(n: unknown): string {
  if (n === null || n === undefined || n === false) return '';
  if (Array.isArray(n)) return n.map(neutral).join('');
  if (!isDrawn(n)) return String(n).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  if (n.tag === 'pre' && String(n.attrs.class).includes('md-mem-src')) return `<live-memory>${text(n)}</live-memory>`;
  if (n.tag === 'live-memory') return `<live-memory>${n.attrs.spec}</live-memory>`;
  if (n.tag === 'diagram') return `<diagram>${n.attrs.chart}</diagram>`;
  const to = n.attrs.href ?? n.attrs.src;
  const about = (to === undefined ? '' : ` to="${to}"`) + (n.attrs.alt === undefined ? '' : ` alt="${n.attrs.alt}"`);
  return `<${n.tag}${about}>${neutral(n.kids)}</${n.tag}>`;
}
const text = (n: unknown): string => (Array.isArray(n) ? n.map(text).join('') : isDrawn(n) ? text(n.kids) : String(n ?? ''));
const inside = (drawn: string) => drawn.replace(/^<div>|<\/div>$/g, '');

const COMPONENT = readFileSync(resolve(__dirname, '../../public/components/Markdown.js'), 'utf8');

/** The component, read as source because it imports from the page's own addresses. */
function component(source = COMPONENT): Draw {
  const body = source.replace(/^import .*$/gm, '').replace(/^export default .*$/gm, '').replace(/^export /gm, '');
  const h = (tag: unknown, attrs: Record<string, unknown> | null, ...kids: unknown[]): Drawn => ({ tag: String(tag), attrs: attrs ?? {}, kids });
  const draw = new Function('h', 'Mermaid', 'MemoryEmbed', `${body}; return (text) => Markdown({ text });`)(h, 'diagram', 'live-memory') as (t: string) => Drawn;
  return (t) => inside(neutral(draw(t)));
}

/** The library, on a document that keeps what is made with it. */
async function library(): Promise<Draw> {
  class Element1 implements Drawn {
    attrs: Record<string, unknown> = {}; kids: unknown[] = [];
    constructor(public tag: string) {}
    setAttribute(k: string, v: unknown) { this.attrs[k] = v; }
    appendChild(c: unknown) { this.kids.push(c); return c; }
  }
  const g = globalThis as any;
  g.window = g;
  g.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://node.test/' };
  g.document = {
    createElement: (t: string) => new Element1(t), createTextNode: (s: string) => s, getElementById: () => null,
    head: new Element1('head'), documentElement: { getAttribute: () => null }, querySelector: () => null,
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/markdown/index.js');
  return (t) => inside(neutral(g.AIMEAT.md.render(t)));
}

let lib: Draw;
const comp = component();
beforeAll(async () => { lib = await library(); });

/** Texts that both parsers draw the same: name → [the text, a piece that has to be in what they draw]. */
const CORPUS: Record<string, [string, string]> = {
  'headings of every level': ['# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six\n####### Seven', '<h6>Six</h6><p>####### Seven</p>'],
  'headings with marks, and what is no heading': ['# A *b* `c`\n#none\n #  spaced', '<h1>A <em>b</em> <code>c</code></h1><p>#none  #  spaced</p>'],
  'a heading that ends a paragraph': ['text\n# Head\nmore', '<p>text</p><h1>Head</h1><p>more</p>'],
  'a list of each mark': ['- a\n* b\n+ c', '<ul><li>a</li><li>b</li><li>c</li></ul>'],
  'a numbered list that starts later': ['3. a\n4. b\n10. c', '<ol><li>a</li><li>b</li><li>c</li></ol>'],
  'an indented list, which neither nests': ['- a\n  - b\n    - c\n- d', '<ul><li>a</li><li>b</li><li>c</li><li>d</li></ul>'],
  'a numbered list inside a list': ['- a\n  1. b\n  2. c\n- d', '<ul><li>a</li></ul><ol><li>b</li><li>c</li></ol><ul><li>d</li></ul>'],
  'an item over several lines': ['1. a\n   goes on\nand on\n2. b', '<li>a goes on and on</li><li>b</li>'],
  'a list cut by an empty line': ['- a\n\n- b', '<ul><li>a</li></ul><ul><li>b</li></ul>'],
  'a list with marks and links': ['- **a** and [b](https://b.example/x)', '<li><strong>a</strong> and <a to="https://b.example/x">b</a></li>'],
  'a quote with blocks in it': ['> # Head\n> - a\n> - b\n>\n> text', '<blockquote><h1>Head</h1><ul><li>a</li><li>b</li></ul><p>text</p></blockquote>'],
  'quotes inside quotes': ['> a\n> > b\n> > > c', '<blockquote><p>a</p><blockquote><p>b</p><blockquote><p>c</p></blockquote></blockquote></blockquote>'],
  'quotes past the deepest level': ['>'.repeat(60) + ' a', '<blockquote><p>>>>>>>>>>> a</p></blockquote>'],
  'a table with marks': ['| A | *B* |\n| :--- | ---: |\n| `1` | [2](/two) |\n| 3 |', '<th><em>B</em></th></tr></thead><tbody><tr><td><code>1</code></td><td><a to="/two">2</a></td></tr><tr><td>3</td></tr></tbody>'],
  'a table with no outer lines': ['A | B\n--- | ---\n1 | 2\nafter', '<tr><td>1</td><td>2</td></tr></tbody></table><p>after</p>'],
  'a table with an empty cell and an escaped line': ['| a || b |\n|---|---|---|\n| 1 | \\| | 2 |', '<th></th>'],
  'a line that looks like a table': ['a | b\nc | d', '<p>a | b c | d</p>'],
  'a code fence': ['```js\nconst a = "<b>";\n  indented\n```\nafter', '<pre><code>const a = "&lt;b>";\n  indented</code></pre><p>after</p>'],
  'a code fence with an empty line and marks': ['~~~\na\n\n# *b*\n- c\n~~~', '<pre><code>a\n\n# *b*\n- c</code></pre>'],
  'a code fence that nothing closes': ['text\n```\na\n\nb', '<p>text</p><pre><code>a\n\nb</code></pre>'],
  'a fence with the other mark inside, and a longer one': ['~~~\n```\na\n~~~~~\nb', '<pre><code>```\na</code></pre><p>b</p>'],
  'an indented fence': ['  ```\n  a\n  ```', '<pre><code>  a</code></pre>'],
  'emphasis': ['*a* **b** _c_ **d *e* f** _g **h** i_', '<strong>d <em>e</em> f</strong> <em>g <strong>h</strong> i</em>'],
  // Three stars at once: both read the first two as bold and leave the rest, which is not what GitHub draws.
  'three stars at once': ['***d***', '<strong>*d</strong>*'],
  'emphasis that is not closed, or empty': ['*a **b _c **** * d', '_c'],
  'underscores inside words': ['snake_case_name _a b_ x_y_ _z', 'snake_case_name <em>a b</em> x_y_ _z'],
  'code in a line, with marks in it': ['`*a*` `` b ` c', '<code>*a*</code>'],
  'links': ['[a](https://a.example/) [b](/b?c=1&d=2) [c](#d) [d](mailto:x@a.example) [*e* f](g)', '<a to="mailto:x@a.example">d</a> <a to="g"><em>e</em> f</a>'],
  'links that are refused, empty or not closed': ['[a](javascript:alert(1)) [b]() [c](d [e] [f]', '<span>a</span>'],
  'links inside links': ['[a [b](/c) d](/e)', '<a to="/c">a [b</a> d](/e)'],
  'images': ['![a *b*](/c.png) ![d](blob:https://x.example/1) ![e](data:image/png;base64,x) ![f]', '<img to="/c.png" alt="a *b*"></img>'],
  'an image as a link': ['[![a](/a.png)](/b)', '/a.png'],
  'lines across a page': ['---\n***\n___\n- - -\n--\ntext\n---', '<hr></hr><hr></hr><hr></hr><ul>'],
  'every kind of line end': ['a\r\nb\rc\u2028# d\u2029- e\n\r\nf', '<p>a b c</p><h1>d</h1><ul><li>e</li></ul><p>f</p>'],
  'HTML, which is text': ['<b>a</b> <script>x</script>\n\n<div>', '<p>&lt;b>a&lt;/b> &lt;script>x&lt;/script></p><p>&lt;div></p>'],
  'nothing at all': ['', ''],
  'a live memory block': ['```aimeat-memory\nkey: notes.a\n```', '<live-memory>key: notes.a</live-memory>'],
  'a live memory block in a longer fence': ['````AIMEAT-memory\nkey: notes.a\n````', '<live-memory>key: notes.a</live-memory>'],
  'a letter': [
    '# Trip\n\nHello **all**,\nthe plan is *almost* ready.\n\n1. Pack `gear`\n2. Read [the map](/map)\n   before we go\n\n> Bring water.\n> - 2 litres\n\n| Day | Place |\n| --- | --- |\n| 1 | Hut |\n\n```\nsh go\n\ndone\n```\n---\nBye _now_',
    '</table><pre><code>sh go\n\ndone</code></pre><hr></hr><p>Bye <em>now</em></p>'],
};

/** Texts the two draw differently, why, and what each of them draws. */
const DIFFERENCES: Record<string, { why: string; text: string; library: string; component: string }> = {
  'a bare web address': {
    why: 'Only the component makes a link of an address written without link marks; an app gets it from renderRich().',
    text: 'see https://a.example/b.', library: '<p>see https://a.example/b.</p>', component: '<p>see <a to="https://a.example/b">https://a.example/b</a>.</p>',
  },
  'a bare host name': {
    why: 'Only the component makes a link of a host name with a known ending, because agents list addresses that way.',
    text: 'open notes.apps.example.org now', library: '<p>open notes.apps.example.org now</p>',
    component: '<p>open <a to="https://notes.apps.example.org">notes.apps.example.org</a> now</p>',
  },
  'marks inside a page link': {
    why: 'Only the component reads [[Page]] itself, so marks in the name stay as written; the library rewrites page links before it parses, when the app gives a resolver.',
    text: '[[A *b* c]]', library: '<p>[[A <em>b</em> c]]</p>', component: '<p>[[A *b* c]]</p>',
  },
  'spaces inside a page link': {
    why: 'The same: the component shows the page name it read, without the spaces around it.',
    text: '[[ Page ]]', library: '<p>[[ Page ]]</p>', component: '<p>[[Page]]</p>',
  },
  'a mermaid diagram': {
    why: 'The component draws the diagram; the plain form of the library shows its source, and renderRich() draws it.',
    text: '```mermaid\ngraph TD\n```', library: '<pre><code>graph TD</code></pre>', component: '<diagram>graph TD</diagram>',
  },
};

describe('both parsers draw the same', () => {
  for (const [name, [md, piece]] of Object.entries(CORPUS)) {
    it(name, () => {
      expect(lib(md)).toBe(comp(md));
      expect(lib(md)).toContain(piece);
    });
  }
});

describe('a listed difference is still the only one of its kind', () => {
  for (const [name, d] of Object.entries(DIFFERENCES)) {
    it(name, () => {
      expect({ library: lib(d.text), component: comp(d.text) }, d.why).toEqual({ library: d.library, component: d.component });
      expect(d.library).not.toBe(d.component);
    });
  }
});

/** The first texts of all the combinations of three pieces that the two draw differently. */
function firstDifferences(pieces: string[], join: string, a: Draw, b: Draw): string[] {
  const found: string[] = [];
  for (const x of pieces) for (const y of pieces) for (const z of pieces) {
    const md = [x, y, z].join(join);
    // Two opening brackets make the page link of DIFFERENCES.
    if (!md.includes('[[') && a(md) !== b(md)) found.push(md);
    if (found.length === 5) return found;
  }
  return found;
}
const LINES = ['', 'text', '  text *a', '# head', '#', '- item', '  - in', '-', '1. one', '2.', '> quote', '>', '> - q', '| a | b |', '|---|---|', 'a | b', '```', '~~~ x', '````', '---', '* * *', '**', '![a](/b)'];
const MARKS = ['a', ' ', '*', '**', '_', '`', '[', ']', '(', ')', '](/u)', '!', '[x](/y)', '\\', '|', '<', '![i](/j)', '**b**', '_c_'];

describe('combinations nobody wrote by hand', () => {
  it('any three lines draw the same', () => { expect(firstDifferences(LINES, '\n', lib, comp)).toEqual([]); });
  it('any three marks draw the same', () => { expect(firstDifferences(MARKS, '', lib, comp)).toEqual([]); });
  it('a parser that reads one thing differently is found', () => {
    const changed = component(COMPONENT.replaceAll('#{1,6}', '#{1,5}').replace('MAX_NEST = 50', 'MAX_NEST = 40'));
    const names = Object.entries(CORPUS).filter(([, [md]]) => lib(md) !== changed(md)).map(([n]) => n);
    expect(names).toEqual(['headings of every level', 'quotes past the deepest level']);
  });
});
