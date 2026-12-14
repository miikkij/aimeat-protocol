/**
 * @file test/e2e-cli-mcp-parity.ts
 * @description Every CLI dispatch tool (the handler behind /local/call/<tool>, which a fleet daemon and
 *   the connector MCP run) and the node MCP tool of the same name answer the same input the same way:
 *   both do it, or both refuse it. Two rounds of the stub-test scan found 14 CLI handlers that did less
 *   or something else than their MCP twin, one by one (wish-kaikki-620-cli-ty-kalua-ajetaan-mcp-kaksosta-vasten-oikealla).
 *   This suite asks all of them at once.
 *
 *   How: two worlds that start the same, each a fresh owner with an agent holding `*`. The CLI handler
 *   runs as world A's agent and the MCP tool as world B's, so neither sees what the other created. The
 *   input is built from the tool's catalog schema, once with the required fields and once with every
 *   field; text values carry the world's own suffix, so a name the node keeps globally (a company
 *   address) does not collide between the worlds.
 *
 *   What is compared: whether the call did its work (ok) or was refused. The refusal codes are not
 *   compared: the surfaces word the same refusal differently (ACCESS_DENIED and SCOPE_DENIED, a code and
 *   a sentence), and the first run showed that is not where the defects are. A difference that is
 *   intended is listed with its reason in security/cli-mcp-parity.json; the suite fails on a new
 *   difference, and on a listed one that no longer happens, so the list only shrinks.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=cli-mcp-parity
 * @version-history
 *   2026-12-14 — Initial.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, mcpRpc, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { getAimeatToolDefinition } from '../src/tool-catalog/definitions.js';
import { zodShapeFor } from '../src/tool-catalog/zod-shape.js';

const STAMP = Date.now().toString(36).slice(-5);
const BASELINE_FILE = fileURLToPath(new URL('../security/cli-mcp-parity.json', import.meta.url));
const baseline: Record<string, string> = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')).exempt;
const BATCH = 6;

/** The first value that fits a JSON-schema node; text carries the world's suffix. */
function sample(schema: any, name: string, world: string): unknown {
    if (!schema || typeof schema !== 'object') return `probe${STAMP}${world}`;
    if (schema.const !== undefined) return schema.const;
    if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
    if (schema.default !== undefined) return schema.default;
    const alt = schema.anyOf ?? schema.oneOf;
    if (Array.isArray(alt) && alt.length) return sample(alt.find((s: any) => s.type !== 'null') ?? alt[0], name, world);
    const t = Array.isArray(schema.type) ? schema.type.find((x: string) => x !== 'null') : schema.type;
    switch (t) {
        case 'string': {
            if (schema.format === 'uri' || /url$/i.test(name)) return 'https://example.org/probe';
            if (schema.format === 'email' || /email/i.test(name)) return `probe${STAMP}${world}@example.org`;
            if (schema.format === 'date-time') return new Date().toISOString();
            if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
            let s = `probe${STAMP}${world}`;
            while (s.length < (schema.minLength ?? 0)) s += 'x';
            return typeof schema.maxLength === 'number' ? s.slice(0, schema.maxLength) : s;
        }
        case 'integer': case 'number':
            return typeof schema.minimum === 'number' ? Math.max(schema.minimum, 1) : (typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum + 1 : 1);
        case 'boolean': return false;
        case 'array': return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items, name, world));
        case 'object': {
            const o: Record<string, unknown> = {};
            for (const k of schema.required ?? []) o[k] = sample(schema.properties?.[k], k, world);
            return o;
        }
        default: return `probe${STAMP}${world}`;
    }
}

function inputFor(tool: string, every: boolean, world: string): Record<string, unknown> | null {
    const def = getAimeatToolDefinition(tool);
    if (!def) return null;
    let js: any = null;
    try { js = z.toJSONSchema(z.object(zodShapeFor(tool)), { unrepresentable: 'any' }); } catch { /* the catalog's coarse types below */ }
    const fields = def.input ?? {};
    const keys = every ? Object.keys(js?.properties ?? fields)
        : (js?.required ?? Object.entries(fields).filter(([, f]) => (f as { required?: boolean }).required).map(([k]) => k));
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = sample(js?.properties?.[k] ?? { type: (fields as Record<string, { type?: string }>)[k]?.type }, k, world);
    return out;
}

interface World { owner: { name: string; token: string }; agent: { name: string; gaii: string; token: string }; session: McpSession }
async function makeWorld(label: string): Promise<World> {
    const owner = await registerOwner(BASE, `par${label}${STAMP}`);
    const agent = await makeAgent(BASE, { name: owner.name, token: owner.token }, ['*'], `par${label}`);
    return { owner, agent, session: await openSession(BASE, agent.token, `cli-mcp-parity-${label}`) };
}

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
    Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('TIMEOUT')), ms))]);

async function cliOk(w: World, tool: (typeof CONNECT_CLI_TOOLS)[number], input: Record<string, unknown>): Promise<boolean> {
    try {
        const r = await withTimeout(tool.handler({ client: new AimeatClient(BASE, w.agent.token), config: { node_url: BASE, agent: w.agent.name, owner: w.owner.name }, agentPath: w.agent.name }, input), 30_000);
        return r?.ok !== false;
    } catch { return false; }
}
async function mcpOk(w: World, name: string, input: Record<string, unknown>): Promise<boolean> {
    try {
        const r = await withTimeout(mcpRpc(w.session, 'tools/call', { name, arguments: input }), 30_000);
        if (r.error || r.result?.isError === true) return false;
        // A tool that answers its refusal as a result, `{ "ok": false, ... }` (aimeat_iam_define, whose
        // suite holds that shape), refused, as the CLI's `{ ok: false }` did.
        try { return JSON.parse(r.result?.content?.[0]?.text ?? '')?.ok !== false; } catch { return true; }
    } catch { return false; }
}

console.log('\n=== CLI ↔ node MCP parity E2E ===\n');

const A = await makeWorld('a');
const B = await makeWorld('b');
const listed = await mcpRpc(B.session, 'tools/list', {});
const mcpTools = new Set<string>((listed.result?.tools ?? []).map((t: { name: string }) => t.name));
type CliTool = (typeof CONNECT_CLI_TOOLS)[number];
const tools = [...CONNECT_CLI_TOOLS].sort((x, y) => x.name.localeCompare(y.name));
const destructive = (t: CliTool): boolean => getAimeatToolDefinition(t.name)?.annotations?.destructiveHint === true;
/**
 * The tools of one family (aimeat_app_draft_read, _save, _discard) share the record they work on, so
 * a family runs one tool after the other, and the families run side by side. Run in one batch, a
 * draft read raced the draft write of the other world's turn and the two surfaces seemed to differ.
 */
function families(list: CliTool[]): CliTool[][] {
    const by = new Map<string, CliTool[]>();
    for (const t of list) {
        const family = t.name.split('_').slice(0, -1).join('_');
        by.set(family, [...(by.get(family) ?? []), t]);
    }
    return [...by.values()];
}

const differ = new Map<string, string>();
async function compare(tool: CliTool, every: boolean): Promise<void> {
    const inA = inputFor(tool.name, every, 'a');
    const inB = inputFor(tool.name, every, 'b');
    if (!inA || !inB) return;
    const [c, m] = await Promise.all([cliOk(A, tool, inA), mcpOk(B, tool.name, inB)]);
    if (c !== m && !differ.has(tool.name)) differ.set(tool.name, `${every ? 'every field' : 'required fields'}: CLI ${c ? 'did it' : 'refused'}, MCP ${m ? 'did it' : 'refused'}${mcpTools.has(tool.name) ? '' : ' (not on the MCP list)'}`);
}
for (const every of [false, true]) {
    // The destructive tools run after every other, so a tool that removes something cannot take a
    // later tool's world away.
    for (const phase of [tools.filter(t => !destructive(t)), tools.filter(destructive)]) {
        const lanes = families(phase);
        for (let i = 0; i < lanes.length; i += BATCH) {
            await Promise.all(lanes.slice(i, i + BATCH).map(async (lane) => {
                for (const tool of lane) await compare(tool, every);
            }));
        }
    }
}

await test(`the ${tools.length} CLI tools and their node MCP twins answer alike, or the difference is listed with its reason`, () => {
    const fresh = [...differ].filter(([t]) => !(t in baseline)).map(([t, why]) => `${t} — ${why}`);
    assert(fresh.length === 0, `new differences between the CLI handler and the node MCP tool (fix the lagging surface, or list it with its reason in security/cli-mcp-parity.json):\n  ${fresh.join('\n  ')}`);
});

await test('every listed difference still happens: the list only shrinks', () => {
    const gone = Object.keys(baseline).filter(t => !differ.has(t));
    assert(gone.length === 0, `listed in security/cli-mcp-parity.json and no longer different (remove the entries): ${gone.join(', ')}`);
});

await test('another owner\'s agent is refused the same private record on both surfaces, and the record stays', async () => {
    // The worlds are two owners, so the comparison above never asks one of them for the other's data.
    // This does: owner A keeps a private record, and B's agent asks for it through the CLI handler and
    // the node MCP tool.
    const key = `parity.private.${STAMP}`;
    const value = { note: `kept by A ${STAMP}` };
    const put = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${A.owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ key, value, visibility: 'private' }) });
    assert(put.status === 200 || put.status === 201, `A writes its record: ${put.status} ${JSON.stringify(put.body?.error ?? {})}`);
    const ownerA = A.agent.gaii.slice(A.agent.gaii.indexOf('#') + 1);
    const readPublic = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_memory_read_public')!;
    const viaCli = await cliOk(B, readPublic, { gaii: ownerA, key });
    const viaMcp = await mcpRpc(B.session, 'tools/call', { name: 'aimeat_memory_read_public', arguments: { gaii: ownerA, key } });
    assert(viaCli === false, 'the CLI handler refuses B\'s agent A\'s private record');
    assert(viaMcp.result?.isError === true || !!viaMcp.error, `the node MCP tool refuses it too: ${JSON.stringify(viaMcp.result ?? viaMcp.error).slice(0, 200)}`);
    assert(!JSON.stringify(viaMcp).includes(value.note), 'the refusal does not carry the record');
    const back = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${A.owner.token}` } });
    assert(back.status === 200 && JSON.stringify(back.body.data).includes(value.note), `A still reads its record unchanged: ${back.status}`);
});

await test('both worlds are still usable after the run (no tool took the world away)', async () => {
    for (const w of [A, B]) {
        const r = await json('/v1/memory?limit=1', { headers: { Authorization: `Bearer ${w.agent.token}` } });
        assert(r.status === 200, `${w.agent.name}: ${r.status}`);
    }
});

finish();
