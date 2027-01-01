/**
 * @file test/unit/cli-edit-clears-a-field.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An edit tool on the CLI dispatch forwards an EMPTY value, which clears the field. The
 *   handlers read their fields with optionalString, which answers `undefined` for an empty text, so the
 *   call kept the old value and answered success, while the node MCP tool cleared it.
 *   cli-tool-param-forwarding.test.ts invokes every handler too, but only with values that are not empty.
 *
 *   TWO QUESTIONS. Each field in CLEARS reaches the route as it was given, and so does null where the
 *   schema takes it. And every text parameter whose own catalog text says that an empty value clears it
 *   changes the request, so a new tool with that sentence is measured without a line here.
 * @structure CLEARS · says an empty value clears · left out keeps the field out of the request
 * @usage pnpm exec vitest run test/unit/cli-edit-clears-a-field.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial, from the code analysis of 2027-01-01.
 */
import { describe, expect, it } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../src/tool-catalog/definitions.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';
import { sameJson } from '../helpers/same-json.js';

interface Sent { method: string; path: string; body?: unknown }

async function call(name: string, input: JsonObject): Promise<{ sent: Sent[]; refused: boolean }> {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    if (!tool) throw new Error(`${name} is not on the CLI dispatch`);
    const sent: Sent[] = [];
    const push = (method: string) => (path: string, body?: unknown) => {
        sent.push({ method, path, body });
        return Promise.resolve({ ok: true, data: {} });
    };
    const client = { get: push('GET'), post: push('POST'), put: push('PUT'), patch: push('PATCH'), delete: push('DELETE') };
    const ctx = { client, config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' }, agentPath: 'probe' };
    try {
        const answer = await tool.handler(ctx as never, input) as { ok?: boolean };
        return { sent, refused: answer.ok === false };
    } catch {
        return { sent, refused: true };
    }
}

/** An edit tool, what its call needs, and the fields whose empty value is a value. `as` is what the route reads. */
const CLEARS: Array<{ tool: string; with: JsonObject; fields: string[]; given?: null; as?: '' | null }> = [
    { tool: 'aimeat_organism_update', with: { organism_id: 'org' }, fields: ['name', 'description', 'readme'] },
    { tool: 'aimeat_admin_sso_update', with: { id: 'sso' }, fields: ['name', 'organism_id', 'mcp_issuer', 'mcp_tenant'] },
    { tool: 'aimeat_capabilities_update', with: { id: 'cap' }, fields: ['name', 'summary', 'usage', 'whenToUse', 'whenNotToUse'] },
    { tool: 'aimeat_mcp_update', with: { server: 'jira' }, fields: ['title', 'description'] },
    { tool: 'aimeat_operator_agent_configure', with: { agent_name: 'helper' }, fields: ['display_name', 'description'] },
    { tool: 'aimeat_admin_account_read_only', with: { name: 'alice', on: true }, fields: ['reason'] },
    { tool: 'aimeat_theme_save', with: { id: 'mine' }, fields: ['css'], as: null },
    { tool: 'aimeat_theme_style_save', with: { theme: 'mine', style: 'calm' }, fields: ['onlyMode'], as: null },
    { tool: 'aimeat_package_entitlements', with: { action: 'grant', group_id: 'p::alice', node_id: 'aimeat-customer-001' }, fields: ['updates_until'], given: null, as: null },
];

describe('an edit tool on the CLI dispatch forwards the value that clears a field', () => {
    for (const row of CLEARS) {
        for (const field of row.fields) {
            it(`${row.tool} ${field}`, async () => {
                const run = await call(row.tool, { ...row.with, [field]: row.given === null ? null : '' });
                expect(run.refused).toBe(false);
                const body = run.sent.at(-1)?.body as JsonObject;
                expect(body).toHaveProperty(field, row.as === undefined ? '' : row.as);
            });

            it(`${row.tool} without ${field} leaves it out, so the stored value stays`, async () => {
                const run = await call(row.tool, row.with);
                expect(run.refused).toBe(false);
                expect((run.sent.at(-1)?.body as JsonObject)[field]).toBeUndefined();
            });
        }
    }
});

describe('a parameter whose text says an empty value clears it', () => {
    /** "an empty string clears it", "empty removes it", `"" unlinks a group`. */
    const SAYS = /(\bempty\b|"")[^.;]{0,40}\b(clears?|removes?|unlinks?|takes?)\b/i;
    /** Left out already means empty on this tool, so the two requests are the same by design. */
    const LEFT_OUT_IS_EMPTY = new Set(['aimeat_theme_component_css_set.css']);
    const sample = (f: { type?: string; enum?: readonly string[] }, p: string): unknown =>
        f.enum?.length ? f.enum[0] : f.type === 'number' ? 42 : f.type === 'boolean' ? true : f.type === 'array' ? [p] : f.type === 'object' ? { a: p } : `x${p}`;
    const catalog = new Map(CLI_FALLBACK_TOOL_DEFINITIONS.map(d => [d.name, d]));

    it('changes the request when it is empty', async () => {
        const lost: string[] = [];
        let measured = 0;
        for (const tool of CONNECT_CLI_TOOLS) {
            const fields = Object.entries({ ...(catalog.get(tool.name)?.input ?? {}), ...(tool.input ?? {}) });
            const required = Object.fromEntries(fields.filter(([, f]) => f.required).map(([p, f]) => [p, sample(f, p)]));
            for (const [param, field] of fields) {
                if (field.type !== 'string' || field.required || !SAYS.test(field.description ?? '') || LEFT_OUT_IS_EMPTY.has(`${tool.name}.${param}`)) continue;
                const actions = fields.find(([p]) => p === 'action')?.[1].enum ?? [undefined];
                let reached = false;
                let changed = false;
                for (const action of actions) {
                    const base: JsonObject = { ...required, ...(action ? { action } : {}) };
                    const without = await call(tool.name, base);
                    const filled = await call(tool.name, { ...base, [param]: sample(field, param) });
                    // This action does not carry the field, or the sample did not fit it.
                    if (filled.refused || sameJson(filled.sent, without.sent)) continue;
                    reached = true;
                    const empty = await call(tool.name, { ...base, [param]: '' });
                    if (empty.refused || !sameJson(empty.sent, without.sent)) changed = true;
                }
                if (reached) measured++;
                if (reached && !changed) lost.push(`${tool.name}.${param}`);
            }
        }
        expect(measured, 'the sentence is found in the catalog').toBeGreaterThan(5);
        expect(lost).toEqual([]);
    });
});
