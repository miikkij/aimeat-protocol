/**
 * @file test/unit/chat-refused-message.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the chat page is told when the node refuses a message before a turn begins: the
 *   node kept nothing of it, so the page has to give the person their text back. An error inside a
 *   running turn is another case: that message is saved.
 * @usage pnpm exec vitest run test/unit/chat-refused-message.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const answer = (body: string, status: number, type: string): Response => new Response(body, { status, headers: { 'Content-Type': type } });

async function updatesOf(response: Response): Promise<Array<Record<string, unknown>>> {
    vi.stubGlobal('fetch', vi.fn(async () => response));
    // @ts-expect-error a browser module under public/ with no declaration file
    const chat = await import('../../public/js/services/chat.js');
    const seen: Array<Record<string, unknown>> = [];
    for await (const u of chat.streamTurn('t1', 'a long message')) seen.push(u as Record<string, unknown>);
    return seen;
}

describe('streamTurn and a message the node does not take', () => {
    beforeEach(() => {
        const store = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
        vi.stubGlobal('localStorage', store);
        vi.stubGlobal('sessionStorage', store);
        vi.stubGlobal('window', { location: { origin: 'http://node.test', href: 'http://node.test/', hostname: 'node.test' }, addEventListener: () => undefined });
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('says that a refused message was not sent, with the reason', async () => {
        const seen = await updatesOf(answer(JSON.stringify({ ok: false, error: { code: 'MESSAGE_TOO_LARGE', message: 'Too long.' } }), 413, 'application/json'));
        expect(seen).toEqual([{ kind: 'error', notSent: true, message: 'Too long.' }]);
    });

    it('does not say it of an error inside a turn that began', async () => {
        const seen = await updatesOf(answer('data: {"kind":"error","message":"The model did not answer."}\n\n', 200, 'text/event-stream'));
        const error = seen.find((u) => u.kind === 'error');
        expect(error?.message).toBe('The model did not answer.');
        expect(error?.notSent).toBeUndefined();
    });
});
