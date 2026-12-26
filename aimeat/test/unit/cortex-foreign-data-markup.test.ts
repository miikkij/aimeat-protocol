/**
 * @file test/unit/cortex-foreign-data-markup.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bundled libraries draw a record another person wrote as data, never as markup of its
 *   own: aimeat-flow gives its engine only plain markup for an imported node (the engine writes a node's
 *   `html` with innerHTML), and aimeat-dag and aimeat-ui-motion put a stored value into an attribute with
 *   its quotes escaped. A graph a person made with the same library comes back unchanged.
 *
 *   The libraries run in a small stand-in for the page; the markup they produce is read with parse5, the
 *   parser a browser's rules are written in. The engine is a stand-in that keeps what it is given.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 82).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { parse, parseFragment } from 'parse5';

type Any = any;
const source = (name: string) => readFileSync(fileURLToPath(new URL(`../../public/cortex-bundled/${name}.js`, import.meta.url)), 'utf8');
const XHTML = 'http://www.w3.org/1999/xhtml';

/** A parse5 node with the names a browser's node has, as far as the libraries read them. */
function asDom(n: Any): Any {
  const text = n.nodeName === '#text';
  return {
    nodeType: text ? 3 : n.nodeName === '#comment' ? 8 : 1,
    nodeValue: text ? n.value : null,
    localName: n.tagName, namespaceURI: n.namespaceURI,
    attributes: (n.attrs ?? []).map((a: Any) => ({ name: a.name, value: a.value })),
    childNodes: (n.childNodes ?? []).map(asDom),
  };
}

/** An element as escaping by textContent and innerHTML needs it: no quote is escaped, as in a browser. */
function el(): Any {
  let html = '';
  const node: Any = {
    style: {}, children: [], className: '', offsetWidth: 10, offsetHeight: 10, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    get innerHTML() { return html; }, set innerHTML(v: string) { html = String(v); },
    set textContent(v: string) { html = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
    get textContent() { return html; },
    appendChild(c: Any) { if (c?.text !== undefined) node.textContent = c.text; node.children.push(c); return c; },
    setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  };
  return node;
}

/** A page with a library on it. `made` holds every element the library created. */
function page(name: string, extra: Record<string, unknown> = {}) {
  const made: Any[] = [];
  const make = () => { const e = el(); made.push(e); return e; };
  const document = {
    head: el(), body: el(), documentElement: el(), createElement: make, createElementNS: make,
    createTextNode: (text: string) => ({ text: String(text) }), querySelector: () => null, getElementById: () => null, addEventListener() {}, removeEventListener() {},
  };
  class DOMParser {
    parseFromString(text: string) {
      const root = (parse(text) as Any).childNodes.find((n: Any) => n.nodeName === 'html');
      return { body: asDom(root.childNodes.find((n: Any) => n.nodeName === 'body')) };
    }
  }
  const box: Any = {
    document, DOMParser, setTimeout, clearTimeout, console, matchMedia: () => ({ matches: true, addEventListener() {} }),
    getComputedStyle: () => ({ position: 'static' }), requestAnimationFrame: () => 0, cancelAnimationFrame() {}, addEventListener() {}, removeEventListener() {}, ...extra,
  };
  box.window = box;
  runInNewContext(source(name), box);
  return { AIMEAT: box.AIMEAT, made, box };
}

/** Every element in a piece of markup, by the parser's rules. */
function elements(markup: string): Array<{ tag: string; ns: string; attrs: Record<string, string> }> {
  const out: Array<{ tag: string; ns: string; attrs: Record<string, string> }> = [];
  const walk = (n: Any) => {
    if (n.tagName) out.push({ tag: n.tagName, ns: n.namespaceURI, attrs: Object.fromEntries(n.attrs.map((a: Any) => [a.name, a.value])) });
    for (const c of [...(n.childNodes ?? []), ...(n.content?.childNodes ?? [])]) walk(c);
  };
  walk(parseFragment(markup));
  return out;
}

/** What a browser would run in the markup: a handler, a script address, or an element that loads a page. */
function active(markup: string): string[] {
  return elements(markup).flatMap((e) => [
    ...(e.ns !== XHTML || /^(script|iframe|object|embed|base|meta|link|style|form|template)$/.test(e.tag) ? [`<${e.tag}>`] : []),
    ...Object.entries(e.attrs).filter(([k, v]) => /^(on|srcdoc|formaction)/.test(k)
      || (/^(href|src|action)$/.test(k) && /^(javascript|vbscript|data:text)/i.test(v.replace(/[\0-\x20]/g, '')))).map(([k]) => `${e.tag}[${k}]`),
  ]);
}

/** The flow library over an engine that keeps the graph it is given. */
function flowPage() {
  class Drawflow {
    drawflow: Any = { drawflow: { Home: { data: {} } } };
    start() {} on() {} zoom_in() {} zoom_out() {} zoom_reset() {}
    addNode(name: string, ins: number, outs: number, x: number, y: number, cls: string, data: Any, html: string, typenode: boolean) {
      const id = Object.keys(this.drawflow.drawflow.Home.data).length + 1;
      this.drawflow.drawflow.Home.data[id] = { id, name, data, class: cls, html, typenode, inputs: {}, outputs: {}, pos_x: x, pos_y: y };
      return id;
    }
    import(g: Any) { this.drawflow = JSON.parse(JSON.stringify(g)); }
    export() { return JSON.parse(JSON.stringify(this.drawflow)); }
  }
  const { AIMEAT } = page('aimeat-flow', { Drawflow });
  return AIMEAT.flow.create(el());
}
const node = (html: unknown, over: Any = {}) => ({ id: 1, name: 'n', data: { label: 'x' }, class: 'af-node', html, typenode: false, inputs: {}, outputs: {}, pos_x: 0, pos_y: 0, ...over });
const graphOf = (html: unknown, over: Any = {}) => ({ drawflow: { Home: { data: { 1: node(html, over) } } } });
const drawn = (flow: Any): string => String(flow.export().graph.drawflow.Home.data[1].html);

describe('aimeat-flow: an imported graph', () => {
  it.each([
    ['a handler', '<img src=x onerror=go()>'],
    ['a script', '<b>a</b><script>go()</script>'],
    ['a frame', '<iframe srcdoc="<script>go()</script>"></iframe>'],
    ['an svg handler', '<svg onload=go()><a xlink:href="javascript:go()"><text>x</text></a></svg>'],
    ['a script address', '<a href="java&#9;script:go()">go</a><a href=" &#1;javascript:go()">go</a>'],
    ['a page as an address', '<a href="data:text/html,<script>go()</script>">go</a>'],
    ['a button that sends to a script', '<form action="javascript:go()"><button formaction="javascript:go()">go</button></form>'],
    ['markup hidden in a title that a second reading opens', '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=x onerror=go()&gt;">'],
    ['markup hidden in a noscript', '<noscript><p title="</noscript><img src=x onerror=go()>"></noscript>'],
    ['a value that is no text', ['<img src=x onerror=go()>']],
  ])('gives the engine nothing that runs: %s', (_name, html) => {
    const flow = flowPage();
    flow.import({ format: 'drawflow@0', graph: graphOf(html) });
    expect(active(drawn(flow))).toEqual([]);
  });

  it('reads every module of the graph, through create({ data }) and load() too', async () => {
    const bad = '<img src=x onerror=go()>';
    const flow = flowPage();
    flow.import({ format: 'drawflow@0', graph: { drawflow: { Home: { data: {} }, Other: { data: { 7: node(bad) } } } } });
    expect(active(flow.export().graph.drawflow.Other.data[7].html)).toEqual([]);

    class Drawflow { g: Any = {}; start() {} on() {} import(g: Any) { this.g = JSON.parse(JSON.stringify(g)); } export() { return this.g; } }
    const { AIMEAT } = page('aimeat-flow', { Drawflow });
    const started = AIMEAT.flow.create(el(), { data: { format: 'drawflow@0', graph: graphOf(bad) } });
    expect(active(drawn(started))).toEqual([]);
    AIMEAT.data = { get: async () => ({ format: 'drawflow@0', graph: graphOf(bad) }) };
    const loaded = AIMEAT.flow.create(el());
    await loaded.load('flow:shared');
    expect(active(drawn(loaded))).toEqual([]);
  });

  it('leaves the caller\'s own object as it was', () => {
    const graph = graphOf('<img src=x onerror=go()>');
    flowPage().import(graph);
    expect(graph.drawflow.Home.data[1].html).toBe('<img src=x onerror=go()>');
  });

  it('keeps a graph made with addNode exactly: labels, data, places and connections', () => {
    const flow = flowPage();
    flow.addNode({ label: 'Order <b> & "co"', x: 80, y: 120, data: { price: 3 } });
    flow.addNode({ label: 'Pakkaus — ä 5 < 6', type: 'step' });
    const made = flow.export();
    const other = flowPage();
    other.import(made);
    expect(other.export()).toEqual(made);
    expect(made.graph.drawflow.Home.data[1].html).toBe('<div class="af-label">Order &lt;b&gt; &amp; "co"</div>');
  });

  it('keeps the plain markup of an engine export: text styles, form fields, links and pictures', () => {
    const own = '<div class="title-box"><i class="fab fa-github"></i> Stars</div><div class="box" style="color: red; font-weight: 700"><p>Url</p>'
      + '<input type="text" df-name=""><select df-ch=""><option value="a">A</option></select><textarea df-t="" rows="2"></textarea>'
      + '<a href="https://example.org/a?b=1&amp;c=2" target="_blank">Open</a><a href="#top">Top</a><img src="data:image/png;base64,AA==" alt="p"></div>';
    const flow = flowPage();
    flow.import(graphOf(own));
    expect(elements(drawn(flow))).toEqual(elements(own));
  });

  it('keeps the text of an element it does not draw, and drops a style that covers the page', () => {
    const flow = flowPage();
    flow.import(graphOf('<article>Plan <b>A</b></article><p style="position:fixed;inset:0">x</p><p style="background:url(//a.example/p)">y</p>'));
    expect(drawn(flow)).toBe('Plan <b>A</b><p>x</p><p>y</p>');
  });

  it('leaves a node whose card the app registered with the engine to the engine', () => {
    const flow = flowPage();
    flow.import(graphOf('my-card', { typenode: true }));
    expect(flow.export().graph.drawflow.Home.data[1]).toMatchObject({ html: 'my-card', typenode: true });
  });

  it('an empty graph and no graph do nothing wrong', () => {
    const flow = flowPage();
    expect(() => { flow.import(null); flow.import({ drawflow: { Home: { data: {} } } }); }).not.toThrow();
  });
});

const QUOTED = 'x" onmouseover="go()';

describe('a stored value in an attribute', () => {
  it('aimeat-dag: a badge tone stays inside its class, and a normal one is unchanged', () => {
    const { AIMEAT, made } = page('aimeat-dag');
    AIMEAT.dag.Canvas(el(), { nodes: [{ id: 'a', label: 'A "b"', badges: [{ text: 't', tone: QUOTED }, { text: 'ok', tone: 'green' }] }], edges: [], fit: false });
    const card = made.map((e) => e.innerHTML).find((h) => h.includes('class="ad-badges"'))!;
    expect(active(card)).toEqual([]);
    const badges = elements(card).filter((e) => e.tag === 'span');
    expect(badges.map((b) => b.attrs)).toEqual([{ class: `ad-badge ad-tone-${QUOTED}` }, { class: 'ad-badge ad-tone-green' }]);
  });

  it('aimeat-ui-motion: a trend direction stays inside its class, and a normal one is unchanged', () => {
    const { AIMEAT } = page('aimeat-ui-motion');
    const host = el();
    AIMEAT.ui.motion.statTiles(host, [{ label: 'A', value: 1, trend: { value: '2', dir: QUOTED } }, { label: 'B', value: 2, trend: { value: '3', dir: 'up' } }]);
    expect(active(host.innerHTML)).toEqual([]);
    expect(elements(host.innerHTML).filter((e) => e.attrs.class?.startsWith('aum-trend')).map((e) => e.attrs))
      .toEqual([{ class: `aum-trend aum-trend-${QUOTED}` }, { class: 'aum-trend aum-trend-up' }]);
  });
});
