/**
 * @file test/helpers/mini-dom.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small stand-in for the document, so a unit test can mount a real view of public/ with
 *   preact, press its buttons and read what stands on it. The repository has no DOM library; this holds
 *   what preact and the shared components call, and measures nothing: every box is empty and nothing is
 *   styled. Layout, focus order and announcements are for the browser.
 * @structure
 *   - MiniNode — one element or text node; find(name, text), press(), write(text)
 *   - useMiniDom() — puts document, window and the storages in the globals (vi.stubGlobal)
 * @usage
 *   useMiniDom(); const page = new MiniNode('body'); render(h(View, null), page);
 *   page.find('button', 'Save')!.press();
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { vi } from 'vitest';

type Listener = (this: MiniNode, e: Record<string, unknown>) => void;
const nothing = (): void => { /* the stand-in has no layout and no focus */ };

export class MiniNode {
    childNodes: MiniNode[] = [];
    parentNode: MiniNode | null = null;
    attributes: Record<string, string> = {};
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    ownerDocument = null;
    nodeType: number;
    value = '';
    open = false;
    disabled = false;
    // preact asks for these two names on the element to learn the event is spelled in lower case
    onclick = null;
    oninput = null;
    style: Record<string, unknown> = { setProperty: nothing, removeProperty: nothing };
    private listeners = new Map<string, Set<Listener>>();

    constructor(public localName: string, public data = '') { this.nodeType = localName === '#text' ? 3 : 1; }

    get children(): MiniNode[] { return this.childNodes.filter(c => c.nodeType === 1); }
    get firstChild(): MiniNode | null { return this.childNodes[0] ?? null; }
    get nextSibling(): MiniNode | null { const all = this.parentNode?.childNodes ?? []; return all[all.indexOf(this) + 1] ?? null; }
    get parentElement(): MiniNode | null { return this.parentNode; }
    get isConnected(): boolean { return !!this.parentNode; }
    get textContent(): string { return this.data + this.childNodes.map(c => c.textContent).join(''); }

    insertBefore(node: MiniNode, before: MiniNode | null): MiniNode {
        node.remove();
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
        node.parentNode = this;
        return node;
    }
    appendChild(node: MiniNode): MiniNode { return this.insertBefore(node, null); }
    removeChild(node: MiniNode): MiniNode { node.remove(); return node; }
    contains(node: MiniNode | null): boolean { return !!node && (node === this || this.contains(node.parentNode)); }
    remove(): void {
        if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter(c => c !== this);
        this.parentNode = null;
    }

    setAttribute(name: string, value: string): void { this.attributes[name] = String(value); }
    getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
    hasAttribute(name: string): boolean { return name in this.attributes; }
    removeAttribute(name: string): void { delete this.attributes[name]; }

    addEventListener(type: string, fn: Listener): void { this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(fn)); }
    removeEventListener(type: string, fn: Listener): void { this.listeners.get(type)?.delete(fn); }
    fire(type: string): void {
        const e = { type, target: this, currentTarget: this, preventDefault: nothing, stopPropagation: nothing };
        for (const fn of this.listeners.get(type) ?? []) fn.call(this, e);
    }

    showModal(): void { this.open = true; }
    close(): void { this.open = false; }
    focus = nothing;
    blur = nothing;
    scrollIntoView = nothing;
    matches(): boolean { return false; }
    closest(): null { return null; }
    querySelector(): null { return null; }
    querySelectorAll(): MiniNode[] { return []; }
    getBoundingClientRect(): Record<string, number> { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }; }

    /** Every element under this one, in the order of the page. */
    all(): MiniNode[] { return this.children.flatMap(c => [c, ...c.all()]); }
    /** The first element `name` under this one, with exactly the words `text`, and for which `is` holds, when they are given. */
    find(name: string, text?: string, is?: (n: MiniNode) => boolean): MiniNode | undefined {
        return this.all().find(n => n.localName === name && (text === undefined || n.textContent.trim() === text) && (!is || is(n)));
    }
    press(): void { this.fire('click'); }
    /** Not `type`: preact sets that property on an input. */
    write(text: string): void { this.value = text; this.fire('input'); }
}

/** The document and the window of a page with no layout; vi.unstubAllGlobals() takes them away. */
export function useMiniDom(): { window: MiniNode } {
    const win = new MiniNode('window');
    const stored = new Map<string, string>();
    const storage = {
        getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k),
    };
    const body = new MiniNode('body');
    vi.stubGlobal('document', {
        createElementNS: (_ns: string, name: string) => new MiniNode(name),
        createElement: (name: string) => new MiniNode(name),
        createTextNode: (text: string) => new MiniNode('#text', text),
        addEventListener: nothing, removeEventListener: nothing, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
        body, head: new MiniNode('head'), documentElement: new MiniNode('html'), activeElement: body, cookie: '', visibilityState: 'visible',
    });
    const location = { origin: 'http://localhost', href: 'http://localhost/v1/profile', pathname: '/v1/profile', search: '', hash: '', host: 'localhost' };
    vi.stubGlobal('window', Object.assign(win, {
        location, localStorage: storage, sessionStorage: storage, innerHeight: 800, innerWidth: 1280,
        matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }), setTimeout, clearTimeout,
    }));
    vi.stubGlobal('location', location);
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    vi.stubGlobal('ResizeObserver', class { observe = nothing; unobserve = nothing; disconnect = nothing; });
    return { window: win };
}
