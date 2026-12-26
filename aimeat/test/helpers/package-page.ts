/**
 * @file test/helpers/package-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small page for a package app: the app's own script runs in node:vm against a document
 *   that parse5 parsed, so what the script writes as HTML becomes elements and attributes as in a
 *   browser. It has what the package pages use and nothing more: no layout, no events that fire by
 *   themselves, no loading of pictures, scripts or frames.
 * @structure PageNode · MiniDocument · parseDocument · openPage · pressText · handlerNames
 * @usage const page = openPage(html, { AIMEAT, fetch }); await page.settle(); page.document.getElementById('app')
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import vm from 'node:vm';
import { html as htmlNames, parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';

type P5Node = DefaultTreeAdapterMap['childNode'];
type P5Parent = DefaultTreeAdapterMap['parentNode'];

const XHTML = htmlNames.NS.HTML as string;
const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\u00a0/g, '&nbsp;');

/** One element, text (`#text`) or comment (`#comment`) of the page. */
export class PageNode {
    childNodes: PageNode[] = [];
    parentNode: PageNode | null = null;
    data = '';
    style: Record<string, unknown> & { setProperty(name: string, value: string): void; getPropertyValue(name: string): string };
    onclick?: (e: { target: PageNode; preventDefault(): void }) => unknown;
    onsubmit?: (e: { target: PageNode; preventDefault(): void }) => unknown;
    disabled = false;
    hidden = false;
    private typed: string | null = null;
    private readonly attrs = new Map<string, string>();

    constructor(readonly localName: string, readonly namespaceURI: string = XHTML) {
        const vars = new Map<string, string>();
        this.style = { setProperty: (n: string, v: string) => { vars.set(n, v); }, getPropertyValue: (n: string) => vars.get(n) ?? '' };
    }

    get nodeType(): number { return this.localName === '#text' ? 3 : this.localName === '#comment' ? 8 : 1; }
    get tagName(): string { return this.localName.toUpperCase(); }
    get attributes(): Array<{ name: string; value: string }> { return [...this.attrs].map(([name, value]) => ({ name, value })); }
    get children(): PageNode[] { return this.childNodes.filter((n) => n.nodeType === 1); }
    get firstChild(): PageNode | null { return this.childNodes[0] ?? null; }
    getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
    hasAttribute(name: string): boolean { return this.attrs.has(name); }
    setAttribute(name: string, value: string): void { this.attrs.set(name, String(value)); }
    removeAttribute(name: string): void { this.attrs.delete(name); }

    get id(): string { return this.attrs.get('id') ?? ''; }
    set id(v: string) { this.attrs.set('id', v); }
    get className(): string { return this.attrs.get('class') ?? ''; }
    set className(v: string) { this.attrs.set('class', v); }
    get src(): string { return this.attrs.get('src') ?? ''; }
    set src(v: string) { this.attrs.set('src', String(v)); }
    get srcdoc(): string { return this.attrs.get('srcdoc') ?? ''; }
    set srcdoc(v: string) { this.attrs.set('srcdoc', String(v)); }
    get value(): string { return this.typed ?? this.attrs.get('value') ?? (this.localName === 'textarea' ? this.textContent : ''); }
    set value(v: string) { this.typed = String(v); }

    get classList() {
        const names = () => this.className.split(/\s+/).filter(Boolean);
        const set = (list: string[]) => { this.className = list.join(' '); };
        return {
            add: (n: string) => { set([...new Set([...names(), n])]); },
            remove: (n: string) => { set(names().filter((x) => x !== n)); },
            contains: (n: string) => names().includes(n),
            toggle: (n: string, on: boolean) => { set(on ? [...new Set([...names(), n])] : names().filter((x) => x !== n)); },
        };
    }

    appendChild(node: PageNode): PageNode {
        if (node.parentNode) node.parentNode.childNodes = node.parentNode.childNodes.filter((n) => n !== node);
        node.parentNode = this;
        this.childNodes.push(node);
        return node;
    }
    append(...nodes: Array<PageNode | string>): void {
        for (const n of nodes) this.appendChild(typeof n === 'string' ? textNode(n) : n);
    }

    get textContent(): string { return this.nodeType === 1 ? this.childNodes.filter((n) => n.nodeType !== 8).map((n) => n.textContent).join('') : this.data; }
    set textContent(v: string) { this.childNodes = v == null || v === '' ? [] : [textNode(String(v))]; }
    get innerHTML(): string { return this.childNodes.map(write).join(''); }
    set innerHTML(v: string) {
        this.childNodes = [];
        for (const n of read(parseFragment(String(v)))) this.appendChild(n);
    }

    /** Every element below this one, in document order. */
    all(): PageNode[] { return this.children.flatMap((c) => [c, ...c.all()]); }
    /** `*`, `#id`, `tag`, `.class`, `[attribute]` and `[attribute="value"]`, one of them at a time. */
    querySelectorAll(selector: string): PageNode[] {
        const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
        return this.all().filter((el) => selector === '*'
            || (attr ? el.hasAttribute(attr[1]) && (attr[2] === undefined || el.getAttribute(attr[1]) === attr[2]) : false)
            || (selector.startsWith('#') && el.id === selector.slice(1))
            || (selector.startsWith('.') && el.classList.contains(selector.slice(1)))
            || el.localName === selector);
    }
    querySelector(selector: string): PageNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

function textNode(text: string): PageNode { const n = new PageNode('#text'); n.data = text; return n; }

function write(n: PageNode): string {
    if (n.nodeType === 3) return escapeText(n.data);
    if (n.nodeType === 8) return `<!--${n.data}-->`;
    const attrs = n.attributes.map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join('');
    return `<${n.localName}${attrs}>${n.innerHTML}</${n.localName}>`;
}

function read(parent: P5Parent): PageNode[] {
    const out: PageNode[] = [];
    for (const n of parent.childNodes as P5Node[]) {
        if (n.nodeName === '#text') out.push(textNode((n as DefaultTreeAdapterMap['textNode']).value));
        else if (n.nodeName === '#comment') { const c = new PageNode('#comment'); c.data = (n as DefaultTreeAdapterMap['commentNode']).data; out.push(c); }
        else if (n.nodeName !== '#documentType') {
            const el = n as DefaultTreeAdapterMap['element'];
            const made = new PageNode(el.tagName, el.namespaceURI);
            for (const a of el.attrs) made.setAttribute(a.prefix ? `${a.prefix}:${a.name}` : a.name, a.value);
            const content = 'content' in el ? (el as DefaultTreeAdapterMap['template']).content : el;
            // The text of a script or a style is raw; the parser gives it as one text node.
            for (const c of read(content)) made.appendChild(c);
            out.push(made);
        }
    }
    return out;
}

/** A parsed document, as `document` and as what DOMParser answers with. */
export class MiniDocument {
    title = '';
    readonly documentElement: PageNode;
    readonly head: PageNode;
    readonly body: PageNode;
    constructor(source: string) {
        this.documentElement = read(parse(source)).find((n) => n.localName === 'html')!;
        this.head = this.documentElement.children.find((n) => n.localName === 'head')!;
        this.body = this.documentElement.children.find((n) => n.localName === 'body')!;
    }
    createElement(name: string): PageNode { return new PageNode(name); }
    /** The node itself: a page that copies a node into itself appends it next, which moves it here. */
    importNode(node: PageNode): PageNode { return node; }
    getElementById(id: string): PageNode | null { return this.documentElement.querySelector(`#${id}`); }
    querySelectorAll(selector: string): PageNode[] { return this.documentElement.querySelectorAll(selector); }
    querySelector(selector: string): PageNode | null { return this.documentElement.querySelector(selector); }
}

export interface PageOptions {
    /** The address the page was opened at. */
    href?: string;
    /** What the page finds beside its own script: AIMEAT, fetch, prompt, and so on. */
    globals?: Record<string, unknown>;
}

/** Open a package page and run its own script (the last inline one). */
export function openPage(source: string, opts: PageOptions = {}) {
    const document = new MiniDocument(source);
    const script = source.slice(source.lastIndexOf('<script>') + 8, source.lastIndexOf('</script>'));
    const url = new URL(opts.href ?? 'https://page.apps.example.test/');
    const copied: string[] = [];
    // A script element the page adds counts as loaded at once: the test gives the library itself.
    const add = document.head.appendChild.bind(document.head);
    document.head.appendChild = (node: PageNode) => { add(node); (node as unknown as { onload?: () => void }).onload?.(); return node; };
    class DOMParser { parseFromString(text: string): MiniDocument { return new MiniDocument(text); } }
    const globals: Record<string, unknown> = {
        document, DOMParser, URL, URLSearchParams, console, Date, setTimeout,
        // The page's clocks do not run: a test looks at what one pass puts on the page.
        setInterval: () => 0, clearInterval: () => undefined,
        getComputedStyle: (el: PageNode) => el.style,
        navigator: { language: 'en', clipboard: { writeText: async (s: string) => { copied.push(s); } } },
        location: { href: url.href, origin: url.origin, protocol: url.protocol, hostname: url.hostname, host: url.host, search: url.search, hash: url.hash, reload() {} },
        ...opts.globals,
    };
    globals.window = globals;
    vm.runInNewContext(script, globals);
    const settle = async () => { for (let i = 0; i < 80; i++) await new Promise((r) => { setImmediate(r); }); };
    return { document, settle, copied };
}

/** Press the first button whose text contains `text`. */
export async function pressText(page: ReturnType<typeof openPage>, text: string): Promise<void> {
    const button = page.document.querySelectorAll('button').find((b) => b.textContent.includes(text));
    if (!button?.onclick) throw new Error(`no button "${text}" on the page`);
    void button.onclick({ target: button, preventDefault() {} });
    await page.settle();
}

/** The event handler attributes of everything below `node`, as `tag@name`. */
export const handlerNames = (node: PageNode): string[] =>
    node.all().flatMap((el) => el.attributes.filter((a) => a.name.startsWith('on')).map((a) => `${el.localName}@${a.name}`));
