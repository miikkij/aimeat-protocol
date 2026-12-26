/**
 * @file test/unit/package-proof-apps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workspace Notes and Club Board, run from their sources: a name that another account wrote
 *   is text on the page and never markup. In Workspace Notes it is the name of a workspace's space; in
 *   Club Board, the identity, the role and the level in the owner's list of users.
 * @structure workspace notes · club board
 * @usage pnpm exec vitest run test/unit/package-proof-apps.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 83: P83-15).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { handlerNames, openPage } from '../helpers/package-page.js';

const file = (p: string) => readFileSync(new URL(`../../../packages/${p}`, import.meta.url), 'utf8');
const MARKUP = '<img src="a" onerror="x()">';
const auth = (session: unknown) => ({ mountLoginButton() {}, on() {}, login: async () => session, getSession: () => session });

describe('workspace notes', () => {
    it.each(['Ideas & notes', MARKUP])('the name of a space is text: %s', async (name) => {
        const AIMEAT = {
            auth: auth({}),
            organism: { read: async () => ({ manifest: { name: 'Team' }, spaces: [{ name, namespace: 'shared.notes', items: [{ title: 'First', status: 'published', updatedAt: 1 }] }] }) },
        };
        const page = openPage(file('workspace-notes/app-workspace-notes.html'), { href: 'https://notes.apps.example.test/#aimeat-ws=org-1/ws-1', globals: { AIMEAT } });
        await page.settle();
        const app = page.document.getElementById('app')!;
        expect(app.querySelector('h2')!.textContent).toBe(name);
        expect(app.textContent).toContain('First');
        expect(handlerNames(app)).toEqual([]);
        expect(app.querySelector('form')).not.toBeNull();
    });
});

describe('club board', () => {
    /** The board as its owner sees it. */
    async function board(state: Record<string, unknown>) {
        const session = {
            async fetch(url: string, opts: { body: string }) {
                const { op, command } = JSON.parse(opts.body) as { op?: string; command?: string };
                if (url.endsWith('/check')) return { ok: true, data: { allowed: command !== 'clear-my-posts', role: 'admin', level: 0 } };
                return { ok: true, data: op === 'getState' ? { isOwner: true, ...state } : {} };
            },
        };
        const AIMEAT = { auth: auth(session), data: { getPublic: async () => null, get: async () => null, set: async () => null } };
        const page = openPage(file('club-board/app-club-board.html'), { globals: { AIMEAT } });
        await page.settle();
        const app = page.document.getElementById('app')!;
        expect(app.textContent).toContain('Users (owner)');
        return app;
    }

    it('the owner\'s list shows who has which role and level', async () => {
        const app = await board({ assignments: { 'bob@node-1': 'editor' }, roles: { editor: {}, viewer: {} }, levels: { editor: 10 } });
        expect(app.textContent).toContain('bob@node-1editor · lvl 10');
        expect(app.querySelectorAll('option').map((o) => o.textContent)).toEqual(['editor', 'viewer']);
    });

    it('an identity, a role and a level are text', async () => {
        const app = await board({ assignments: { [MARKUP]: MARKUP }, roles: { [`${MARKUP}`]: {} }, levels: { [MARKUP]: MARKUP } });
        expect(handlerNames(app)).toEqual([]);
        expect(app.querySelectorAll('img')).toEqual([]);
        expect(app.textContent).toContain(`${MARKUP}${MARKUP} · lvl ${MARKUP}`);
        expect(app.querySelectorAll('option').map((o) => o.textContent)).toEqual([MARKUP]);
    });
});
