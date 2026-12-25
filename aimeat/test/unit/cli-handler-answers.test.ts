/**
 * @file test/unit/cli-handler-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a CLI dispatch handler makes of the route's answer, for the tools whose answer the
 *   CLI surface lane found to differ from what the tool promises: the knowledge package list, the data
 *   package export, the direct workspace grant, the message history, the statistics period, and an input a
 *   handler refuses itself.
 *   test/unit/cli-tool-param-forwarding.test.ts measures what a handler SENDS; this file measures what
 *   it ANSWERS, with a client that gives the route's answer back.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cli-handler-answers.test.ts
 * @version-history
 *   2026-12-25 — aimeat_connection_providers with connections switched off, and aimeat_mail_aliases.
 *   2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/tool-dispatch/index.js';

type Answer = { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string; details?: unknown } };
type Sent = { method: string; path: string; body?: Record<string, unknown> };

/** Run one handler against a client that answers `reply` for each call it makes. */
async function run(name: string, input: Record<string, unknown>, reply: (sent: Sent) => Answer): Promise<{ answer: Answer; sent: Sent[] }> {
    const sent: Sent[] = [];
    const at = (method: string) => async (path: string, body?: Record<string, unknown>) => {
        const one = { method, path, ...(body !== undefined ? { body } : {}) };
        sent.push(one);
        return reply(one);
    };
    const client = { get: at('GET'), post: at('POST'), put: at('PUT'), delete: at('DELETE'), patch: at('PATCH') };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name)!;
    return { answer: await tool.handler({ client, agentPath: 'helper' } as never, input as never) as Answer, sent };
}

const REF = 'pkg:alice/prices';
const schema = { fields: [{ name: 'sku', type: 'string' }, { name: 'price', type: 'number' }] };
const rowsPage = (total: number): Answer => ({ ok: true, data: { rows: [{ sku: '001', price: 2 }], total, schema, offset: 0, count: 1 } });

describe('aimeat_knowledge_list on the CLI', () => {
    const manifest = { name: 'Prices', content_type: 'dataset', tags: ['a'], sharing: { catalog_listed: true }, entries: [{ key: 'one' }], created: '2026-01-01', updated: '2026-01-02' };

    it("lists the packages of the caller's owner, and says how many the caller may not see", async () => {
        const { answer, sent } = await run('aimeat_knowledge_list', {}, () => ({ ok: true, data: {
            items: [{ key: 'packages/prices/manifest', value: manifest, created_at: 'x', updated_at: 'y' }, { key: 'packages/prices/one', value: 'text', created_at: 'x', updated_at: 'y' }],
            total: 2, omitted: 1, note: 'one is private',
        } }));
        expect(sent).toEqual([{ method: 'GET', path: '/v1/memory?prefix=packages%2F&tags=knowledge-package&owner_scope=true' }]);
        expect(answer.data).toEqual({
            packages: [{ package_id: 'prices', name: 'Prices', content_type: 'dataset', tags: ['a'], catalog_listed: true, entry_count: 1, created: '2026-01-01', updated: '2026-01-02' }],
            total: 1, omitted: 1, note: 'one is private',
        });
    });

    it('hands on a refusal as the route gave it', async () => {
        const no = { ok: false, error: { code: 'SCOPE_DENIED', message: 'memory:read' } };
        expect((await run('aimeat_knowledge_list', {}, () => no)).answer).toEqual(no);
    });
});

describe('aimeat_connection_providers on the CLI', () => {
    it('refuses when the node has connections switched off, instead of answering a list with no reason', async () => {
        const { answer, sent } = await run('aimeat_connection_providers', {}, () => ({ ok: true, data: { providers: [], connections_enabled: false } }));
        expect(sent).toEqual([{ method: 'GET', path: '/v1/connections/providers' }]);
        expect(answer.ok).toBe(false);
        expect(answer.error?.code).toBe('CONNECTIONS_DISABLED');
        expect(answer.error?.message).toMatch(/switched off/);
    });

    it('answers the list when they are on, and from an older node that does not say', async () => {
        for (const data of [{ providers: [{ id: 'google-mail' }], connections_enabled: true }, { providers: [{ id: 'google-mail' }] }]) {
            expect((await run('aimeat_connection_providers', {}, () => ({ ok: true, data }))).answer).toEqual({ ok: true, data });
        }
    });
});

describe('aimeat_mail_aliases on the CLI', () => {
    const raw = { sendAs: [{ sendAsEmail: 'alice@example.test', isPrimary: true }, { sendAsEmail: 'pending@example.test', verificationStatus: 'pending' }] };

    it('answers the verified addresses and the primary one, and no unverified alias', async () => {
        const { answer, sent } = await run('aimeat_mail_aliases', { connection_id: 'c1' }, () => ({ ok: true, data: {
            provider: 'google-mail', resource: 'sendAs', data: raw, addresses: ['alice@example.test'], primary: 'alice@example.test',
        } }));
        expect(sent).toEqual([{ method: 'POST', path: '/v1/connections/c1/read/sendAs', body: {} }]);
        expect(answer).toEqual({ ok: true, data: { addresses: ['alice@example.test'], primary: 'alice@example.test' } });
    });

    it("hands on an older node's answer and a refusal as they came", async () => {
        const older = { ok: true, data: { provider: 'google-mail', resource: 'sendAs', data: raw } };
        expect((await run('aimeat_mail_aliases', { connection_id: 'c1' }, () => older)).answer).toEqual(older);
        const no = { ok: false, error: { code: 'NO_ALIAS_SOURCE', message: 'no reading connection' } };
        expect((await run('aimeat_mail_aliases', { connection_id: 'c1' }, () => no)).answer).toEqual(no);
    });
});

describe('aimeat_datapackage_export on the CLI', () => {
    it('asks the address of the resource by default, and leaves the refusal of a search beside it to the route', async () => {
        const address = { ok: true, data: { format: 'url', url: 'https://node.example/v1/pub/x.csv' } };
        const plain = await run('aimeat_datapackage_export', { ref: REF, resource: 'rows' }, () => address);
        expect(plain.sent).toEqual([{ method: 'GET', path: '/v1/datapackages/alice/prices/rows/rows?format=url' }]);
        expect(plain.answer).toEqual(address);
        const searched = await run('aimeat_datapackage_export', { ref: REF, resource: 'rows', filter: 'price gt 1' }, () => address);
        expect(searched.sent[0]!.path).toContain('filter=price');
    });

    it('answers CSV when CSV is asked, and says when the window is not the whole table', async () => {
        const cut = await run('aimeat_datapackage_export', { ref: REF, resource: 'rows', format: 'csv' }, () => rowsPage(3));
        expect(cut.answer.data).toMatchObject({ format: 'csv', csv: 'sku,price\n001,2\n', total: 3, returned: 1, truncated: true });
        expect(cut.answer.data).not.toHaveProperty('rows');
        const whole = await run('aimeat_datapackage_export', { ref: REF, resource: 'rows', format: 'json' }, () => rowsPage(1));
        expect(whole.answer.data).toMatchObject({ format: 'json', rows: [{ sku: '001', price: 2 }], truncated: false });
    });

    it('hands on a refusal as the route gave it', async () => {
        const no = { ok: false, error: { code: 'NOT_FOUND', message: 'No such resource' } };
        expect((await run('aimeat_datapackage_export', { ref: REF, resource: 'rows', format: 'csv' }, () => no)).answer).toEqual(no);
    });
});

describe('aimeat_workspace_member_grant on the CLI', () => {
    const grant = { organism_id: 'org', grantee: 'bob', role: 'viewer', workspaces: ['w1', 'w2'] };

    it('says where the grantee stands, from the first grant', async () => {
        const { answer } = await run('aimeat_workspace_member_grant', grant, s => ({
            ok: true, data: { ws: s.body!.ws, grantee: 'bob', role: 'viewer', organism_member: false, invitation: s.body!.ws === 'w1' ? 'sent' : 'pending' },
        }));
        expect(answer.data).toMatchObject({ granted: 2, organism_member: false, invitation: 'sent' });
    });

    it('tells the creator of the workspace from a workspace it may not manage', async () => {
        const { answer } = await run('aimeat_workspace_member_grant', grant, s => (s.body!.ws === 'w1'
            ? { ok: false, error: { code: 'INVALID_INPUT', message: 'The creator already has full access', details: { reason: 'workspace_creator' } } }
            : { ok: false, error: { code: 'ACCESS_DENIED', message: 'Only the creator' } }));
        expect(answer.ok).toBe(true);
        expect(answer.data!.results).toEqual([{ ws: 'w1', status: 'skipped_creator' }, { ws: 'w2', status: 'forbidden_or_not_found' }]);
    });
});

describe('aimeat_message_history on the CLI', () => {
    it('answers a page oldest first', async () => {
        const at = (id: string, m: number) => ({ id, createdAt: `2026-12-25T10:0${m}:00.000Z` });
        const { answer } = await run('aimeat_message_history', {}, () => ({ ok: true, data: { messages: [at('c', 3), at('b', 2), at('a', 1)], total: 3 } }));
        expect((answer.data!.messages as Array<{ id: string }>).map(m => m.id)).toEqual(['a', 'b', 'c']);
        expect(answer.data!.total).toBe(3);
    });
});

describe('aimeat_surface_layout_set on the CLI', () => {
    const set = { surface: 'home', blocks: [{ id: 'home.feed', key: 'home.feed' }] };

    it('names the version the write replaced', async () => {
        const { answer, sent } = await run('aimeat_surface_layout_set', set, s => (s.method === 'PUT'
            ? { ok: true, data: { layout: { blocks: set.blocks }, source: 'stored' } }
            : { ok: true, data: { versions: [{ version: 7 }] } }));
        expect(sent.map(s => `${s.method} ${s.path}`)).toEqual(['PUT /v1/site/layout/home', 'GET /v1/site/layout/home/versions?limit=1']);
        expect(answer.data).toMatchObject({ source: 'stored', replaced_version: 7 });
    });

    it('answers a refused write as it is, and asks nothing more', async () => {
        const no = { ok: false, error: { code: 'ACCESS_DENIED', message: 'Node operator required' } };
        const { answer, sent } = await run('aimeat_surface_layout_set', set, () => no);
        expect(answer).toEqual(no);
        expect(sent).toHaveLength(1);
    });
});

describe('aimeat_admin_statistics on the CLI', () => {
    const whole = (): Answer => ({ ok: true, data: { requests_total: 9 } });

    it('refuses a period the route would answer with the whole life of the node', async () => {
        await expect(run('aimeat_admin_statistics', { from: '2026-12-01' }, whole)).rejects.toThrow(/^INVALID_INPUT: Give both/);
        await expect(run('aimeat_admin_statistics', { from: '1.12.2026', to: '2026-12-02' }, whole)).rejects.toThrow(/^INVALID_INPUT: `from` must be a day/);
        await expect(run('aimeat_admin_statistics', { from: '2026-12-03', to: '2026-12-02' }, whole)).rejects.toThrow(/is after/);
    });

    it('sends a whole period, and none when none was given', async () => {
        expect((await run('aimeat_admin_statistics', { from: '2026-12-01', to: '2026-12-02' }, whole)).sent[0].path).toBe('/v1/stats?from=2026-12-01&to=2026-12-02');
        expect((await run('aimeat_admin_statistics', {}, whole)).sent[0].path).toBe('/v1/stats');
    });
});

describe('an input a handler refuses itself', () => {
    const never = (): Answer => { throw new Error('the handler called the node'); };

    it('carries INVALID_INPUT', async () => {
        await expect(run('aimeat_workspace_member_grant', { organism_id: 'org', grantee: 'bob', role: 'viewer' }, never)).rejects.toThrow(/^INVALID_INPUT: Provide `ws`/);
        await expect(run('aimeat_package_instance_set', { set_id: 's1' }, never)).rejects.toThrow(/^INVALID_INPUT: With set_id/);
    });
});
