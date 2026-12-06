/**
 * @file test/unit/nextgen-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parameters of the 2026-12 tools that ride on one action, measured per action on the
 *   CLI dispatch behind /local/call (test/unit/cli-tool-param-forwarding.test.ts probes one branch per
 *   tool and names these in UNREACHABLE): the company's two acts on its checked details, a privacy
 *   proof's id, and the approvals export of one organism on the compliance report.
 * @usage cd aimeat && pnpm exec vitest run test/unit/nextgen-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

function run(name: string, input: JsonObject): Promise<Sent[]> {
    const sent: Sent[] = [];
    const ok = { ok: true, data: {} } as never;
    const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
    const ctx = {
        client: {
            get: (p: string) => push('GET', p),
            post: (p: string, b?: unknown) => push('POST', p, b),
            put: (p: string, b?: unknown) => push('PUT', p, b),
            patch: (p: string, b?: unknown) => push('PATCH', p, b),
            delete: (p: string) => push('DELETE', p),
        },
        config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    if (!tool) throw new Error(`${name} is not in the CLI dispatch table`);
    return Promise.resolve(tool.handler(ctx as never, input)).then(() => sent);
}

describe('aimeat_company_update: the acts on the checked details carry their own parameters', () => {
    it('signatories_propose carries the extract\'s storage_key', async () => {
        const sent = await run('aimeat_company_update', { company_id: 'c1', action: 'signatories_propose', storage_key: 'extracts/kaupparekisteri.pdf' });
        expect(sent).toEqual([{ method: 'POST', path: '/v1/companies/c1/signatories/proposal', body: { storage_key: 'extracts/kaupparekisteri.pdf' } }]);
    });
    it('statement carries include_signatories when it is true, and nothing when it is not', async () => {
        expect(await run('aimeat_company_update', { company_id: 'c1', action: 'statement', include_signatories: true }))
            .toEqual([{ method: 'POST', path: '/v1/companies/c1/statement', body: { include_signatories: true } }]);
        expect(await run('aimeat_company_update', { company_id: 'c1', action: 'statement' }))
            .toEqual([{ method: 'POST', path: '/v1/companies/c1/statement', body: {} }]);
    });
});

describe('aimeat_privacy_proof: a proof by its id', () => {
    it('read names the proof in the path and carries the language', async () => {
        expect(await run('aimeat_privacy_proof', { action: 'read', id: 'att 1', lang: 'fi' }))
            .toEqual([{ method: 'GET', path: '/v1/privacy-proof/att%201?lang=fi' }]);
    });
});

describe('aimeat_compliance_report: the approvals export of one organism', () => {
    it('start carries organism_id beside the period', async () => {
        const [s] = await run('aimeat_compliance_report', { approvals_export: 'start', organism_id: 'org-1', from: '2026-11-01', to: '2026-11-30' });
        expect(s).toEqual({ method: 'POST', path: '/v1/admin/compliance/approvals-export', body: { organism_id: 'org-1', from: '2026-11-01', to: '2026-11-30' } });
    });
});
