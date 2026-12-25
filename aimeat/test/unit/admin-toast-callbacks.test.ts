/**
 * @file test/unit/admin-toast-callbacks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin pages' useToast (public/views/admin/shared.js) gives the same callbacks on every
 *   draw. A page puts them in the dependencies of the effect that reads its data, so a new callback on each
 *   draw starts the read again, and the read draws the page again: the CORS overview read in a loop.
 * @usage cd aimeat && pnpm exec vitest run test/unit/admin-toast-callbacks.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved from test/playwright/admin-toast.spec.ts, which no job ran.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MiniNode, useMiniDom } from '../helpers/mini-dom.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { h, options, render } from '../../public/lib/preact.mjs';
// @ts-expect-error a browser module under public/ with no declaration file
import { useCallback, useEffect, useState } from '../../public/lib/preact-hooks.mjs';

type Say = (text: string) => void;
const settings = options as { debounceRendering?: (run: () => void) => void };
/** Past this many reads the broken case stops by itself. */
const LIMIT = 5;
let reads = 0;
let page: MiniNode;

beforeEach(() => {
    vi.useFakeTimers();
    useMiniDom();
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    settings.debounceRendering = run => { setTimeout(run, 0); };
    reads = 0;
    page = new MiniNode('body');
});
afterEach(() => { render(null, page); delete settings.debounceRendering; vi.unstubAllGlobals(); vi.useRealTimers(); });

it('a finished read is not started again by the answer it drew, nor by a message', async () => {
    // @ts-expect-error a browser module under public/ with no declaration file
    const { useToast } = await import('../../public/views/admin/shared.js') as { useToast: () => [{ type: string; text: string } | null, Say, Say, () => void] };
    /** As the CORS overview reads: the callback that reports a failed read is a dependency of the read. */
    function Overview(): unknown {
        const [data, setData] = useState(null) as [{ ready: boolean } | null, (d: { ready: boolean }) => void];
        const [toast, showError, showSuccess, clear] = useToast();
        const load = useCallback(async () => {
            if (++reads <= LIMIT) setData(await Promise.resolve({ ready: true }));
        }, [showError]) as () => Promise<void>;
        useEffect(() => { void load(); }, [load]);
        return h('main', null,
            h('output', null, `${data?.ready ? 'read' : 'reading'} ${toast ? `${toast.type}: ${toast.text}` : 'no message'}`),
            h('button', { onClick: () => showError('Refused') }, 'Fail'),
            h('button', { onClick: () => showSuccess('Saved') }, 'Save'),
            h('button', { onClick: clear }, 'Clear'));
    }
    render(h(Overview, null), page);
    await vi.advanceTimersByTimeAsync(500);
    expect(page.find('output')!.textContent).toBe('read no message');
    expect(reads).toBe(1);
    for (const [button, message] of [['Fail', 'error: Refused'], ['Save', 'success: Saved'], ['Clear', 'no message']] as const) {
        page.find('button', button)!.press();
        await vi.advanceTimersByTimeAsync(500);
        expect(page.find('output')!.textContent).toBe(`read ${message}`);
        expect(reads).toBe(1);
    }
});
