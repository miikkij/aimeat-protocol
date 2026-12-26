/**
 * @file test/unit/admin-notice-at-the-edge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin pages' notice (Toast in public/views/admin/shared.js) stands at the edge of the
 *   window and not at the top of the page, where an operator who pressed a button far down did not see it.
 *   While a dialog is open the notice is inside that dialog, because everything outside an open dialog is
 *   closed to a press and to a screen reader; when the dialog closes the notice stays. The notice is not
 *   put over the control that was pressed when the other edge is free.
 * @usage cd aimeat && pnpm exec vitest run test/unit/admin-notice-at-the-edge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MiniNode, useMiniDom } from '../helpers/mini-dom.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { h, options, render } from '../../public/lib/preact.mjs';

type Notice = { type: string; text: string; onDismiss?: () => void };
const settings = options as { debounceRendering?: (run: () => void) => void };
const HEIGHT = 800;
const NOTICE = 50;
let page: MiniNode;
let body: MiniNode;
let dialogs: MiniNode[];
/** The controls of the page. */
let controls: MiniNode[];
/** The page's listener to presses: Toast.js adds it once, when it is first read. */
let clicked: (e: { target: MiniNode }) => void = () => { /* the notice does not listen */ };
let Toast: (props: Notice) => unknown;

const box = (top: number, height: number): Record<string, number> => ({ left: 300, right: 900, top, bottom: top + height, width: 600, height });
/** A control of the page at a height of the window. */
function control(top: number, height = 40): MiniNode {
    const button = new MiniNode('button');
    Object.assign(button, { closest: () => button, getBoundingClientRect: () => box(top, height) });
    controls.push(button);
    return button;
}

beforeEach(async () => {
    vi.useFakeTimers();
    useMiniDom();
    settings.debounceRendering = run => { setTimeout(run, 0); };
    dialogs = [];
    controls = [];
    const doc = (globalThis as unknown as { document: { body: MiniNode } }).document;
    body = doc.body;
    Object.assign(doc, {
        querySelectorAll: (what: string) => (what.startsWith('dialog') ? dialogs.filter(d => d.open) : controls),
        addEventListener: (type: string, fn: typeof clicked) => { if (type === 'click') clicked = fn; },
    });
    vi.spyOn(MiniNode.prototype, 'getBoundingClientRect').mockReturnValue(box(0, NOTICE));
    page = new MiniNode('main');
    body.appendChild(page);
    ({ Toast } = await import('../../public/views/admin/shared.js' as string) as { Toast: typeof Toast });
});
afterEach(() => { render(null, page); delete settings.debounceRendering; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const notices = (root: MiniNode): MiniNode[] => root.all().filter(n => /(^| )alert( |$)/.test(String((n as { className?: string }).className ?? n.attributes.class ?? '')));
const show = (...all: Notice[]): void => render(h('div', null, ...all.map((n, i) => h(Toast as never, { key: i, ...n }))), page);
const edge = (): string | null => notices(body)[0].parentNode!.parentNode!.getAttribute('data-edge');

it('stands outside the page, keeps its role and its words, and goes when it is waved away', () => {
    const gone = vi.fn();
    show({ type: 'error', text: 'Refused', onDismiss: gone });
    expect(notices(page), 'nothing of the notice is left in the flow of the page').toEqual([]);
    const [notice] = notices(body);
    expect(notice.textContent).toContain('Refused');
    expect(notice.getAttribute('role')).toBe('alert');
    expect(edge()).toBe('bottom');
    notice.find('button')!.press();
    expect(gone).toHaveBeenCalledOnce();
    show({ type: 'success', text: 'Saved' });
    expect(notices(body).map(n => n.textContent)).toEqual([expect.stringContaining('Saved')]);
    expect(notices(body)[0].getAttribute('role')).toBe('status');
    show();
    expect(notices(body)).toEqual([]);
    expect(body.children, 'the empty box is taken away with the last notice').toEqual([page]);
});

it('two notices of one page stand together, and taking one away leaves the other', () => {
    show({ type: 'error', text: 'First' }, { type: 'error', text: 'Second' });
    expect(notices(body)).toHaveLength(2);
    expect(notices(body)[0].parentNode!.parentNode).toBe(notices(body)[1].parentNode!.parentNode);
    show({ type: 'error', text: 'First' });
    expect(notices(body).map(n => n.textContent)).toEqual([expect.stringContaining('First')]);
});

it('is inside the open dialog, and stays when that dialog closes', () => {
    const dialog = new MiniNode('dialog');
    dialog.open = true;
    dialogs = [dialog];
    page.appendChild(dialog);
    show({ type: 'error', text: 'Refused' });
    expect(notices(dialog)).toHaveLength(1);
    dialog.open = false;
    dialog.remove();
    dialog.fire('close');
    expect(notices(body).map(n => n.textContent)).toEqual([expect.stringContaining('Refused')]);
    show();
    expect(notices(body)).toEqual([]);
});

it('goes to the other edge when it would cover the control that was pressed', () => {
    clicked({ target: control(HEIGHT - 60) });
    show({ type: 'success', text: 'Saved' });
    expect(edge()).toBe('top');
});

it('a page with controls at both edges keeps the pressed one free', () => {
    const [save, other] = [control(HEIGHT - 60), control(0, 300)];
    clicked({ target: save });
    show({ type: 'success', text: 'Saved' });
    expect(edge()).toBe('top');
    show();
    clicked({ target: other });
    show({ type: 'success', text: 'Saved' });
    expect(edge()).toBe('bottom');
});
