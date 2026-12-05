/**
 * @file test/unit/approvals-export-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `aimeat_trail_list` with `export` and `aimeat_compliance_report` with
 *   `approvals_export` put on the wire from the CLI dispatch, the code path a fleet daemon and the
 *   connector MCP call, for the approvals export (routes/owners/approvals-export.ts).
 *
 *   WHY IT IS ITS OWN FILE. cli-tool-param-forwarding.test.ts probes one parameter at a time, and the
 *   export's parameters (reach, organism_id, lang; from, to, max_rows) ride only beside `export` or
 *   `approvals_export`. One probe run cannot exercise both branches of a tool, so they are listed
 *   there as conditional and measured here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approvals-export-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19).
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

describe('aimeat_trail_list with export reaches the approvals export routes from /local/call', () => {
    it('start, reach own: POST for the signed-in account, with since, before, limit and lang as from, to, max_rows and lang', async () => {
        expect(await run('aimeat_trail_list', { export: 'start', since: '2026-11-01T00:00:00Z', before: '2026-12-01T00:00:00Z', limit: 500, lang: 'fi' })).toEqual([{
            method: 'POST', path: '/v1/owners/alice/approvals-export',
            body: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z', max_rows: 500, lang: 'fi' },
        }]);
    });
    it('start with nothing else sends an empty body', async () => {
        expect(await run('aimeat_trail_list', { export: 'start' })).toEqual([{ method: 'POST', path: '/v1/owners/alice/approvals-export', body: {} }]);
    });
    it('reach organism: the organism is in the path, encoded', async () => {
        expect(await run('aimeat_trail_list', { export: 'start', reach: 'organism', organism_id: 'org/1', lang: 'es' })).toEqual([{
            method: 'POST', path: '/v1/organisms/org%2F1/approvals-export', body: { lang: 'es' },
        }]);
        expect(await run('aimeat_trail_list', { export: 'status', reach: 'organism', organism_id: 'org-1' })).toEqual([{
            method: 'GET', path: '/v1/organisms/org-1/approvals-export/current',
        }]);
    });
    it('reach organism without an organism is refused before anything is sent', async () => {
        await expect(run('aimeat_trail_list', { export: 'start', reach: 'organism' })).rejects.toThrow(/organism_id/);
    });
    it('status and cancel read and remove the account\'s current export', async () => {
        expect(await run('aimeat_trail_list', { export: 'status' })).toEqual([{ method: 'GET', path: '/v1/owners/alice/approvals-export/current' }]);
        expect(await run('aimeat_trail_list', { export: 'cancel' })).toEqual([{ method: 'DELETE', path: '/v1/owners/alice/approvals-export/current' }]);
    });
    it('without export it is the trail, as before', async () => {
        const [sent] = await run('aimeat_trail_list', { limit: 5, actor: 'me' });
        expect(sent!.method).toBe('GET');
        expect(sent!.path).toBe('/v1/build-with-you/trail?limit=5&actor=me');
    });
});

describe('aimeat_compliance_report with approvals_export reaches the whole node\'s export from /local/call', () => {
    it('start: POST with from, to, max_rows and lang', async () => {
        expect(await run('aimeat_compliance_report', { approvals_export: 'start', from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z', max_rows: 2000, lang: 'en' })).toEqual([{
            method: 'POST', path: '/v1/admin/compliance/approvals-export',
            body: { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z', max_rows: 2000, lang: 'en' },
        }]);
    });
    it('status and cancel', async () => {
        expect(await run('aimeat_compliance_report', { approvals_export: 'status' })).toEqual([{ method: 'GET', path: '/v1/admin/compliance/approvals-export/current' }]);
        expect(await run('aimeat_compliance_report', { approvals_export: 'cancel' })).toEqual([{ method: 'DELETE', path: '/v1/admin/compliance/approvals-export/current' }]);
    });
    it('without approvals_export it is the report, as before', async () => {
        const [sent] = await run('aimeat_compliance_report', { scope: 'node', month: '2026-11' });
        expect(sent!.path).toBe('/v1/admin/compliance/report?month=2026-11');
    });
});
