/**
 * @file test/unit/toast-new-message.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new message in the shared toast (public/components/Toast.js) gets its own time and its
 *   own fade. A browser starts an element's animation once: a second message written into the box of the
 *   first one stood there at opacity 0, or faded when the first one's time was up. So a new message is a
 *   new element, and a page that draws again keeps the element (a new one would be announced again).
 *   The real component is mounted with preact into a small stand-in for the document.
 * @usage cd aimeat && pnpm exec vitest run test/unit/toast-new-message.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { h, options, render } from '../../public/lib/preact.mjs';
// @ts-expect-error a browser module under public/ with no declaration file
import { useState } from '../../public/lib/preact-hooks.mjs';
// @ts-expect-error a browser module under public/ with no declaration file
import { ToastBox, useToast, useToastState } from '../../public/components/Toast.js';

/** As much of a DOM node as preact needs to put elements in, change them and take them out. */
class Node {
    childNodes: Node[] = [];
    parentNode: Node | null = null;
    attributes: Record<string, string> = {};
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    nodeType: number;
    constructor(public localName: string, public data = '') { this.nodeType = localName === '#text' ? 3 : 1; }
    get firstChild(): Node | null { return this.childNodes[0] ?? null; }
    get nextSibling(): Node | null { const all = this.parentNode?.childNodes ?? []; return all[all.indexOf(this) + 1] ?? null; }
    get textContent(): string { return this.data + this.childNodes.map(c => c.textContent).join(''); }
    insertBefore(node: Node, before: Node | null): Node {
        node.remove();
        this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
        node.parentNode = this;
        return node;
    }
    appendChild(node: Node): Node { return this.insertBefore(node, null); }
    removeChild(node: Node): Node { node.remove(); return node; }
    contains(node: Node | null): boolean { return !!node && (node === this || this.contains(node.parentNode)); }
    remove(): void {
        if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter(c => c !== this);
        this.parentNode = null;
    }
    setAttribute(name: string, value: string): void { this.attributes[name] = String(value); }
    removeAttribute(name: string): void { delete this.attributes[name]; }
}

const REFUSAL = 'The memory is full: 9.8 MB of 10 MB is in use, and this would add 1 MB. Nothing was saved. Remove something and try again.';
let page: Node;
let say: (msg: string, kind?: boolean | string) => void;
let drawAgain: () => void;
const settings = options as { debounceRendering?: (run: () => void) => void };

/** A page that takes the toast whole, as most do. */
function Page(): unknown {
    const [, set] = useState(0) as [number, (f: (n: number) => number) => void];
    const { showToast, ToastContainer } = useToast() as { showToast: typeof say; ToastContainer: () => unknown };
    say = showToast;
    drawAgain = () => set(n => n + 1);
    return h('main', null, h(ToastContainer, null));
}
/** A page that hands the call down to its parts and draws the box itself: the Settings shell, the home. */
function Shell(): unknown {
    const [now, showToast] = useToastState() as [unknown, typeof say];
    say = showToast;
    return h('main', null, h(ToastBox, { toast: now }));
}
/** A view with a state of its own and no mark of the moment: only `{ msg, type }`. */
function OwnState(): unknown {
    const [now, set] = useState(null) as [unknown, (toast: unknown) => void];
    say = (msg, kind) => set({ msg, type: kind ? 'error' : 'success' });
    return h('main', null, h(ToastBox, { toast: now }));
}
const toast = (): Node | null => page.firstChild!.firstChild;
const open = (view: () => unknown): void => { render(null, page); render(h(view, null), page); };

beforeEach(() => {
    vi.useFakeTimers();
    settings.debounceRendering = run => run();
    vi.stubGlobal('document', {
        createElementNS: (_ns: string, name: string) => new Node(name),
        createElement: (name: string) => new Node(name),
        createTextNode: (text: string) => new Node('#text', text),
    });
    page = new Node('body');
    render(h(Page, null), page);
});
afterEach(() => { render(null, page); delete settings.debounceRendering; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('a new message in the toast', () => {
    it.each([['the whole toast', Page], ['the Settings shell', Shell], ['a state of its own', OwnState]])('is a new element, so its fade starts from the beginning: %s', (_name, view) => {
        open(view);
        say(REFUSAL, true);
        const refusal = toast()!;
        expect(refusal.textContent).toBe(REFUSAL);
        vi.advanceTimersByTime(5_000);
        say('Entry saved!');
        expect(toast()!.textContent).toBe('Entry saved!');
        expect(toast()).not.toBe(refusal);
        expect(page.firstChild!.childNodes).toHaveLength(1);
    });

    it.each([['the whole toast', Page], ['the Settings shell', Shell]])('is a new element also when it says the same words again: %s', (_name, view) => {
        open(view);
        say(REFUSAL, true);
        const first = toast();
        say(REFUSAL, true);
        expect(toast()!.textContent).toBe(REFUSAL);
        expect(toast()).not.toBe(first);
    });

    it.each([['the whole toast', Page], ['the Settings shell', Shell]])('stays for its own time, counted from when it was said: %s', (_name, view) => {
        open(view);
        say(REFUSAL, true);
        vi.advanceTimersByTime(11_000);
        say(REFUSAL, true);
        vi.advanceTimersByTime(11_900);
        expect(toast()?.textContent).toBe(REFUSAL);
        say('Entry saved!');
        vi.advanceTimersByTime(2_900);
        expect(toast()?.textContent).toBe('Entry saved!');
        vi.advanceTimersByTime(200);
        expect(toast()).toBeNull();
    });

    it('keeps its element when the page draws again, so it is announced once', () => {
        say(REFUSAL, true);
        const shown = toast();
        drawAgain();
        drawAgain();
        expect(toast()).toBe(shown);
    });

    it.each([
        ['Entry saved!', false, 'toast toast-success', 'status'],
        ['Could not save', true, 'toast toast-error', 'alert'],
        ['The account is erased. Its name is free again for a new account.', false, 'toast toast-success toast-hold', 'status'],
        [REFUSAL, true, 'toast toast-error toast-read', 'alert'],
    ] as const)('fades at the end of its time: %s', (msg, kind, className, role) => {
        say(msg, kind);
        const box = toast()! as Node & { className?: string };
        expect(box.attributes.class ?? box.className).toBe(className);
        expect(box.attributes.role).toBe(role);
    });
});
