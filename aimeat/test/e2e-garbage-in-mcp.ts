/**
 * @file e2e-garbage-in-mcp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Garbage into every tool of the node's own MCP surface, the companion of e2e-garbage-in.ts
 *   (which sends it to every REST operation). On this surface the tool's input schema and the service
 *   behind it are the only checks: no contract check of a request body runs.
 *
 *   An agent that holds every permission reads the tool list and calls each tool with arguments of the
 *   tool's own shape, filled with text of other scripts, prototype names, a path, numbers out of any
 *   range, objects where anything is accepted, and the longest text a field takes. Real ids of its
 *   owner's organism and workspace are used, so that the calls reach the code behind the first check. A
 *   tool with an `action` is called once for each action.
 *
 *   WHAT PASSES. Any answer but INTERNAL_ERROR, which withToolFault (src/mcp/tool-fault.ts) gives for a
 *   programming error, a database error and a system error, within SLOW_MS. Afterwards the same agent
 *   lists its things and the node is the one that was started.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=garbage-in-mcp
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, test } from './helpers/harness.js';
import { callTool, makeAgent, mcpRpc, openSession, type McpSession } from './helpers/mcp-session.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- the arguments are made from whatever schema a tool publishes */

const AT_ONCE = 8;
/** One call beside AT_ONCE - 1 others, on a machine that runs other work. */
const SLOW_MS = 10_000;
const HAN = '床前明月光，疑是地上霜。舉頭望明月，低頭思故鄉。𠀀';

/** Tools that end the agent or the account that sends the garbage, or that wait for an event by design. */
const SKIP = /account_delete|account_move|agent_delete|agent_stop|agent_start|own_node|_wait$/;

interface Tool { name: string; inputSchema: any }
interface Fill { text: string; number: number; any: unknown; key: string; long?: boolean }

const FILLS: Record<string, Fill> = {
  chinese: { text: HAN, number: 1e15, any: { 名: HAN, 列: [null, [], HAN] }, key: '名' },
  'prototype names': { text: '__proto__', number: -1, any: { toString: 1, valueOf: 1, length: -1 }, key: 'constructor' },
  'a path and a pattern': { text: '../../%zz%_(a+)+$', number: 0.5, any: [[null]], key: '../x' },
  'a huge number': { text: '99999999999999999999', number: 1e300, any: 1e308, key: '0' },
  'far too long': { text: '長', number: 0, any: '長'.repeat(20_000), key: 'x'.repeat(5000), long: true },
  nothing: { text: '', number: 0, any: null, key: '' },
};

let session: McpSession;
let ids: Record<string, string> = {};

/** Arguments of the tool's own shape. `required` alone, or every field. */
function fill(raw: any, f: Fill, root: any, name = '', depth = 0): any {
  let s = raw ?? {};
  for (let i = 0; s.$ref && i < 20; i++) s = s.$ref.split('/').slice(1).reduce((o: any, k: string) => o?.[k], root) ?? {};
  if (depth > 6) return null;
  if (depth > 0 && ids[name]) return ids[name];
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  if (s.anyOf ?? s.oneOf) return fill((s.anyOf ?? s.oneOf)[0], f, root, name, depth + 1);
  if (s.allOf) return Object.assign({}, ...s.allOf.map((x: any) => fill(x, f, root, name, depth + 1)));
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (s.properties) return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, fill(v, f, root, k, depth + 1)]));
  if (type === 'object') return { [f.key]: s.additionalProperties && typeof s.additionalProperties === 'object' ? fill(s.additionalProperties, f, root, '', depth + 1) : f.any };
  if (type === 'array') return Array.from({ length: Math.max(1, s.minItems ?? 1) }, () => fill(s.items, f, root, '', depth + 1));
  if (type === 'boolean') return true;
  if (type === 'integer' || type === 'number') {
    const n = type === 'integer' ? Math.trunc(Math.min(f.number, Number.MAX_SAFE_INTEGER)) : f.number;
    return Math.max(s.minimum ?? n, Math.min(s.maximum ?? n, n));
  }
  if (type !== 'string') return f.any;
  if (s.format === 'date-time') return '2026-12-30T00:00:00.000Z';
  if (s.format === 'uuid') return '00000000-0000-4000-8000-000000000000';
  const max = Math.min(s.maxLength ?? 120_000, 120_000);
  return f.long ? f.text.repeat(max) : [...f.text].slice(0, max).join('');
}

async function listTools(): Promise<Tool[]> {
  const out: Tool[] = [];
  let cursor: string | undefined;
  do {
    const body = await mcpRpc(session, 'tools/list', cursor ? { cursor } : {});
    out.push(...(body?.result?.tools ?? []));
    cursor = body?.result?.nextCursor;
  } while (cursor);
  return out;
}

/** Call every job; the faults, one line for each tool. */
async function sweep(jobs: Array<{ tool: string; kind: string; args: Record<string, unknown> }>): Promise<string[]> {
  const faults = new Map<string, string[]>();
  const queue = jobs[Symbol.iterator]();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const j of queue) {
      const started = performance.now();
      let fault = '';
      try {
        const r = await callTool(session, j.tool, j.args);
        if (/INTERNAL_ERROR|Cannot read propert|is not a function|is not iterable|Invalid time value/.test(r.text.slice(0, 400)) && r.isError) fault = r.text.slice(0, 200);
      } catch (err) {
        fault = `no answer (${String((err as { cause?: { code?: string } }).cause?.code ?? err)})`;
      }
      const ms = performance.now() - started;
      if (!fault && ms > SLOW_MS) fault = `${Math.round(ms)} ms`;
      if (fault) faults.set(j.tool, [...(faults.get(j.tool) ?? []), `${j.kind}: ${fault}`]);
    }
  }));
  return [...faults].map(([tool, f]) => `${tool}  ${f.length} of them, first ${f[0]}`);
}

async function run(): Promise<void> {
  console.log('\n=== AIMEAT Garbage In, MCP ===\n');
  const stamp = Date.now().toString(36);
  let tools: Tool[] = [];
  let startedAt = '';
  const build = async () => ((await (await fetch(`${BASE}/v1/build`)).json()) as any).data?.started_at as string;

  await test('Setup: an owner, an agent that holds every permission, an organism and a workspace', async () => {
    const alice = await registerOwner(BASE, `garbm${stamp}`);
    startedAt = await build();
    const agent = await makeAgent(BASE, alice, ['*']);
    session = await openSession(BASE, agent.token, 'garbage-in');
    const org = await callTool(session, 'aimeat_organism_create', { name: 'Garbage', visibility: 'private' });
    const organism_id = org.data?.organism_id ?? org.data?.id ?? org.data?.organism?.id;
    assert(!!organism_id, `organism: ${org.text.slice(0, 300)}`);
    const w = await callTool(session, 'aimeat_workspace_create', {
      organism_id, name: 'Everything', manifest: {
        manifestVersion: '1', name: 'Everything', kind: 'project',
        objectTypes: [{ name: 'pages', namespace: 'shared.pages', schemaRef: 'schema:page@1', mode: 'document', backing: 'memory', writeRole: 'member' }],
      },
    });
    const ws = w.data?.ws ?? w.data?.id ?? w.data?.workspace?.id;
    assert(!!ws, `workspace: ${w.text.slice(0, 300)}`);
    ids = { organism_id, org_id: organism_id, ws };
    tools = (await listTools()).filter(t => !SKIP.test(t.name));
    assert(tools.length > 300, `only ${tools.length} tools are listed`);
  });

  await test('Refused: the agent of another account does not read the organism, and its own agent does', async () => {
    const mallory = await registerOwner(BASE, `garbn${stamp}`);
    const other = await openSession(BASE, (await makeAgent(BASE, mallory, ['*'])).token, 'garbage-in-other');
    const refused = await callTool(other, 'aimeat_organism_get', { organism_id: ids.organism_id });
    assert(refused.isError, `another account's agent read it: ${refused.text.slice(0, 200)}`);
    const own = await callTool(session, 'aimeat_organism_get', { organism_id: ids.organism_id });
    assert(!own.isError, `its own agent: ${own.text.slice(0, 200)}`);
  });

  for (const [kind, f] of Object.entries(FILLS)) {
    const jobs = tools.flatMap(t => {
      const all = fill(t.inputSchema, f, t.inputSchema) ?? {};
      const required = Object.fromEntries(Object.entries(all).filter(([k]) => (t.inputSchema.required ?? []).includes(k)));
      const actions: unknown[] = t.inputSchema.properties?.action?.enum ?? [undefined];
      return actions.flatMap(action => [all, required].map(args => ({ tool: t.name, kind, args: action === undefined ? args : { ...args, action } })));
    });
    await test(`${jobs.length} calls filled with ${kind} are all answered`, async () => {
      const faults = await sweep(jobs);
      assert(faults.length === 0, `${faults.length} tool(s) failed:\n      ${faults.slice(0, 80).join('\n      ')}`);
    });
  }

  await test('the agent still reads its things, and the node never restarted', async () => {
    const faults = await sweep(['aimeat_memory_list', 'aimeat_organism_list', 'aimeat_app_list', 'aimeat_skill_list', 'aimeat_schedule_list', 'aimeat_workflow_health', 'aimeat_home_waiting', 'aimeat_overview', 'aimeat_task_list']
      .filter(n => tools.some(t => t.name === n)).map(tool => ({ tool, kind: 'read', args: {} })));
    assert(faults.length === 0, faults.join('\n      '));
    const now = await build();
    assert(now === startedAt, `started at ${startedAt}, now ${now}`);
  });
}

await run();
finish();
