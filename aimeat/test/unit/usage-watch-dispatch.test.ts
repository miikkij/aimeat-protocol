/**
 * @file test/unit/usage-watch-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the usage watch's tools put on the wire from the CLI dispatch, the code path a
 *   fleet daemon and the connector MCP call (src/tool-dispatch/tool-call-defs-usage-watch.ts), for
 *   every branch: the views of aimeat_admin_usage_watch, each decision of _decide, each action of
 *   _steps, and both actions of aimeat_usage_watch_mine.
 *
 *   WHY IT IS ITS OWN FILE. cli-tool-param-forwarding.test.ts probes one parameter at a time with one
 *   branch held, and these tools pick their route by `view`, `decision` or `action`. The parameters of
 *   the branches that probe does not hold are listed there as conditional and measured here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

async function run(name: string, input: JsonObject): Promise<Sent[]> {
    const sent: Sent[] = [];
    const ok = { ok: true, data: {} } as never;
    const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, ...(body === undefined ? {} : { body }) }); return Promise.resolve(ok); };
    const ctx = {
        client: {
            get: (p: string) => push('GET', p),
            post: (p: string, b?: unknown) => push('POST', p, b),
            put: (p: string, b?: unknown) => push('PUT', p, b),
            patch: (p: string, b?: unknown) => push('PATCH', p, b),
            delete: (p: string) => push('DELETE', p),
        },
        config: { agent: 'probe', owner: 'alice', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    if (!tool) throw new Error(`${name} is not in the CLI dispatch table`);
    await tool.handler(ctx as never, input);
    return sent;
}

describe('aimeat_admin_usage_watch reaches its four reads', () => {
    it('overview, the default', async () => {
        expect(await run('aimeat_admin_usage_watch', {})).toEqual([{ method: 'GET', path: '/v1/admin/usage-watch' }]);
    });
    it('one finding by id, encoded', async () => {
        expect(await run('aimeat_admin_usage_watch', { view: 'finding', id: 'uwf-1/x' })).toEqual([{ method: 'GET', path: '/v1/admin/usage-watch/findings/uwf-1%2Fx' }]);
    });
    it('findings with every filter', async () => {
        const [s] = await run('aimeat_admin_usage_watch', { view: 'findings', status: 'open', class: 'attack', min_severity: 'high', rule: 'uw-x', kind: 4, actor: 'a', source: '198.51.100.0/24', days: 3, limit: 10 });
        const q = new URL(`http://x${s.path}`).searchParams;
        expect(s.path.startsWith('/v1/admin/usage-watch/findings?')).toBe(true);
        expect(Object.fromEntries(q)).toEqual({ status: 'open', class: 'attack', min_severity: 'high', rule: 'uw-x', kind: '4', actor: 'a', source: '198.51.100.0/24', days: '3', limit: '10' });
    });
    it('a timeline with every field of its search', async () => {
        const [s] = await run('aimeat_admin_usage_watch', { view: 'timeline', actor: 'a', source: 's', target: 't', act: 'x', from: '2026-12-01', to: '2026-12-02', limit: 5 });
        expect(Object.fromEntries(new URL(`http://x${s.path}`).searchParams)).toEqual({ actor: 'a', source: 's', target: 't', act: 'x', from: '2026-12-01', to: '2026-12-02', limit: '5' });
    });
});

describe('aimeat_admin_usage_watch reaches the bundle, the rules and STIX', () => {
    it('a bundle by id, the rules as Sigma, and STIX with its filters', async () => {
        expect(await run('aimeat_admin_usage_watch', { view: 'bundle', id: 'uwf-1' })).toEqual([{ method: 'GET', path: '/v1/admin/usage-watch/findings/uwf-1/bundle' }]);
        expect(await run('aimeat_admin_usage_watch', { view: 'rules', format: 'sigma' })).toEqual([{ method: 'GET', path: '/v1/admin/usage-watch/rules?format=sigma' }]);
        const [s] = await run('aimeat_admin_usage_watch', { view: 'stix', status: 'open', days: 3 });
        expect(s.path.startsWith('/v1/admin/usage-watch/stix?')).toBe(true);
        expect(Object.fromEntries(new URL(`http://x${s.path}`).searchParams)).toEqual({ status: 'open', days: '3' });
    });
});

describe('aimeat_admin_usage_watch_decide', () => {
    it('import_rule carries the Sigma text and save', async () => {
        expect(await run('aimeat_admin_usage_watch_decide', { decision: 'import_rule', sigma: 'title: x', save: true })).toEqual([{
            method: 'POST', path: '/v1/admin/usage-watch/rules/import', body: { sigma: 'title: x', save: true },
        }]);
    });
    it('correct carries class and note to the finding\'s decide route', async () => {
        expect(await run('aimeat_admin_usage_watch_decide', { decision: 'correct', id: 'uwf-1', class: 'harmless', note: 'n' })).toEqual([{
            method: 'POST', path: '/v1/admin/usage-watch/findings/uwf-1/decide', body: { decision: 'correct', class: 'harmless', note: 'n' },
        }]);
    });
    it('demo_profile posts the profile', async () => {
        expect(await run('aimeat_admin_usage_watch_decide', { decision: 'demo_profile' })).toEqual([{ method: 'POST', path: '/v1/admin/usage-watch/profile', body: { profile: 'demo' } }]);
    });
});

describe('aimeat_admin_usage_watch_steps', () => {
    it('list with a status', async () => {
        expect(await run('aimeat_admin_usage_watch_steps', { action: 'list', status: 'proposed' })).toEqual([{ method: 'GET', path: '/v1/admin/usage-watch/steps?status=proposed' }]);
    });
    it('take carries every field of the step', async () => {
        expect(await run('aimeat_admin_usage_watch_steps', {
            action: 'take', kind: 'slow', target: { source: '198.51.100.0/24' }, reason: 'r', hours: 2, delay_ms: 500, defer_hours: 1, finding: 'uwf-1',
        })).toEqual([{
            method: 'POST', path: '/v1/admin/usage-watch/steps',
            body: { kind: 'slow', target: { source: '198.51.100.0/24' }, external: false, reason: 'r', hours: 2, delay_ms: 500, defer_hours: 1, finding: 'uwf-1' },
        }]);
    });
    it('request marks the step as an outside tool\'s', async () => {
        const [s] = await run('aimeat_admin_usage_watch_steps', { action: 'request', kind: 'block_source', target: { source: 's' }, reason: 'r' });
        expect(s.body).toMatchObject({ kind: 'block_source', external: true });
    });
    it('approve with a held-back notice, lift, and an answer', async () => {
        expect(await run('aimeat_admin_usage_watch_steps', { action: 'approve', id: 'uws-1', defer_hours: 24 })).toEqual([{
            method: 'POST', path: '/v1/admin/usage-watch/steps/uws-1/decide', body: { decision: 'approve', defer_hours: 24 },
        }]);
        expect(await run('aimeat_admin_usage_watch_steps', { action: 'lift', id: 'uws-1' })).toEqual([{
            method: 'POST', path: '/v1/admin/usage-watch/steps/uws-1/decide', body: { decision: 'lift' },
        }]);
        expect(await run('aimeat_admin_usage_watch_steps', { action: 'answer', id: 'uws-1', answer: 'a' })).toEqual([{
            method: 'POST', path: '/v1/admin/usage-watch/steps/uws-1/decide', body: { decision: 'answer', answer: 'a' },
        }]);
    });
});

describe('aimeat_usage_watch_mine', () => {
    it('list reads the person\'s own steps', async () => {
        expect(await run('aimeat_usage_watch_mine', {})).toEqual([{ method: 'GET', path: '/v1/usage-watch/mine' }]);
    });
    it('review posts the note to the step\'s review route', async () => {
        expect(await run('aimeat_usage_watch_mine', { action: 'review', id: 'uws-1', note: 'n' })).toEqual([{
            method: 'POST', path: '/v1/usage-watch/mine/uws-1/review', body: { note: 'n' },
        }]);
    });
});
