/**
 * @file connect-mcp-error-flag.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When the node refuses a call, does the connector's MCP tool SAY it was refused?
 *
 *   `isError` is the only thing in an MCP result that means "this did not happen". Leave it off and
 *   a refusal arrives as a successful tool call whose text happens to say no -- and a model reading
 *   a successful call that came back with no rows draws the obvious conclusion, which is that there
 *   are no rows. That is how "you may not read this" becomes "your inbox is empty".
 *
 *   MEASURED, NOT READ. On 2026-09-06, against a live `aimeat connect serve` daemon on the tunnel
 *   with an agent narrowed to [memory:read, memory:write], `aimeat_dm_inbox` and `aimeat_dm_thread`
 *   answered a 403 SCOPE_DENIED with `isError: undefined`, while `aimeat_schedule_list` beside them
 *   set it. A count of the surface then put 144 of 163 return sites in the first group -- the flag
 *   was present exactly where somebody had happened to think of it.
 * @structure Every tool is REGISTERED and INVOKED, not scanned. The client is the real
 *   `AimeatClient` with a transport that refuses everything, so what is measured is the result the
 *   handler actually builds. A tool whose handler never reaches the client is recorded as
 *   `unmeasured` and must be listed in NEVER_CALLS_THE_NODE with a reason -- otherwise a tool that
 *   silently refuses its own arguments would pass this suite while measuring nothing, which is the
 *   hole cli-tool-param-forwarding.test.ts had to close in its own v1.1.0.
 * @usage pnpm exec vitest run test/unit/connect-mcp-error-flag.test.ts
 * @version-history
 *   2026-12-25 — PROBE_SETUP for aimeat_secret_approval_withdraw, whose installer is optional now that the
 *     tool also reads and answers the question (security review, item E2.2).
 *   2026-12-25 — PROBE_SETUP for aimeat_agent_description_set, whose description is optional now that the
 *     tool also writes another agent's directives (security review, item E1.2).
 *   2026-12-24 — PROBE_SETUP for aimeat_agent_start (one agent; a reach is the other form) and
 *     aimeat_board_rules_set (one change a call), as aimeat_agent_stop has it (security review, items 50.5c and 32.6).
 *   2026-12-23 — PROBE_SETUP for aimeat_finance_voucher (a voucher id).
 *   2026-12-22 — PROBE_SETUP for aimeat_admin_federation_join (an address).
 *   2026-12-08 — PROBE_SETUP for aimeat_app_organism (an action and an app).
 *   2026-12-08 — PROBE_SETUP for aimeat_app_transfer (an action and an app).
 *   2026-12-08 — PROBE_SETUP for aimeat_app_space_read and aimeat_app_space_delete (a key).
 *   2026-12-06 — PROBE_SETUP for aimeat_agent_stop (one agent), aimeat_mandate (a whole "prepare") and
 *     aimeat_package_instance_set (an instance id): each takes no required field and refuses an empty call.
 *   2026-11-28 — PROBE_SETUP for aimeat_package_entitlements (an action and a group), whose group_id
 *     is optional now that the rebind action names a node instead (secaudit2026nov26).
 *   2026-11-25 — aimeat_knowledge_contribute calls the node and is probed like every other tool.
 *   2026-11-26 — PROBE_SETUP for aimeat_eval_set (a list of cases).
 *   2026-11-19 — PROBE_SETUP for aimeat_kyc_suspicion_mark (an organism and an observation).
 *   2026-11-12 — PROBE_SETUP for aimeat_access_request (an app ref, <owner>/<filename>).
 *   2026-11-09 — PROBE_SETUP for aimeat_memory_write (a value), whose value is optional now that the
 *     tool also takes a patch.
 *   2026-11-01 — PROBE_SETUP for aimeat_datapackage_sell (a package ref; plan D5.1).
 *   2026-11-01 — PROBE_SETUP for aimeat_dataproduct (an action and a product name).
 *   2026-11-01 — PROBE_SETUP for aimeat_datapackage_withdraw (a package ref, as for the export tool).
 *   2026-10-31 — PROBE_SETUP for aimeat_admin_federation_settlement_ceiling_set (a ceiling, or "node";
 *     secaudit2026oct31w2 round 10).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-30 — PROBE_SETUP for aimeat_designbook_kit_default (a kit id, or clear).
 *   2026-10-24 — PROBE_SETUP for aimeat_compliance_register_write, whose value is optional now.
 *   2026-10-21 — PROBE_SETUP conversation ids for the four aimeat_dm_group_* tools that take one (group chat).
 *   2026-10-09 — PROBE_SETUP entry for aimeat_docsign_lookup (a 64-hex SHA-256).
 *   2026-10-06 — PROBE_SETUP entries for seven tools that run their dispatch definition on the
 *     connector now (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — PROBE_SETUP conversation ids for aimeat_dm_thread, aimeat_dm_thread_as_owner and
 *     aimeat_dm_archive_as_owner: the connector registers the node's id pattern now (secaudit 2026-10, M3).
 *   2026-09-27 — aimeat_app_manage gets a PROBE_SETUP entry (action versions).
 *   v1.0.0 -- 2026-09-07 -- Written with the sweep it guards.
 */
import { describe, it, expect } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { AimeatClient, type Transport } from '../../src/cli/connect/api-client.js';
import { AgentRegistry } from '../../src/cli/connect/agent-registry.js';
import { registerAllTools } from '../../src/cli/connect/mcp/tools/index.js';

const AGENT = 'flagbot';
const OWNER = 'flagowner';
const NODE_ID = 'aimeat-local-001-dev';
const GAII = `${AGENT}#${OWNER}@${NODE_ID}`;

/** The node's real refusal, copied from a sandbox measurement on 2026-09-06. */
const REFUSAL = {
  ok: false,
  protocol: 'aimeat',
  version: 'v1',
  error: {
    code: 'SCOPE_DENIED',
    message: 'Scope "messages:read" required. Agent scopes: [memory:read, memory:write]',
  },
};

/**
 * Tools whose handler legitimately never reaches the node on this surface, so "the client was not
 * called" is the right answer for them rather than a dead door. Every entry carries the reason.
 */
const NEVER_CALLS_THE_NODE = new Map<string, string>([
  ['aimeat_iam_define', 'Pure local computation: levels + commands become an IAM block the caller pastes into an app. There is no route behind it.'],
]);

/**
 * Shaped arguments for tools that check the SHAPE of an optional parameter before calling, so a
 * generic "probe" string never gets them as far as the node. Without these they would sit in
 * REFUSES_A_GENERIC_PROBE untested; with them the node-refusal path is actually measured.
 */
const PROBE_SETUP: Record<string, Record<string, unknown>> = {
  // The question names the installer when it is withdrawn; reading or answering one names none.
  aimeat_secret_approval_withdraw: { installer: 'probe' },
  // A key or a path of the app space, one of the two: the handler builds no address without one.
  aimeat_app_space_read: { key: 'probe' },
  aimeat_app_space_delete: { key: 'probe' },
  aimeat_finance_voucher: { id: 'probe' },
  // The action picks the route; without one the handler builds no address.
  aimeat_app_transfer: { action: 'preview', app_id: 'app_probe' },
  // A decision on a finding names the finding; demo_profile and import_rule name none.
  aimeat_admin_usage_watch_decide: { decision: 'dismiss', id: 'uwf-20261217-probe' },
  aimeat_app_organism: { action: 'status', app_id: 'app_probe' },
  // One agent or a reach, never neither: the handler refuses an empty stop before any call.
  aimeat_agent_stop: { target_agent_name: 'probe' },
  aimeat_agent_start: { target_agent_name: 'probe' },
  // One of three a call: a description, the directives or their removal.
  aimeat_agent_description_set: { target_agent_name: 'probe', description: 'Writes the week report' },
  // One change a call: the rules, the visibility or a post to remove.
  aimeat_board_rules_set: { rules: { posting: 'owner' } },
  // An action and its required fields (tool-catalog/definitions/mandate.ts checkMandateInput).
  aimeat_mandate: { action: 'prepare', agent: 'probe', what: 'Order office supplies', valid_until: '2027-03-31' },
  // instance_id or set_id, one of the two.
  aimeat_package_instance_set: { instance_id: 'probe' },
  // The cases are a list of { id, prompt, expect }; the generic probe's string is not one.
  aimeat_eval_set: { kind: 'skill', name: 'probe', cases: [{ id: 'probe', prompt: 'probe', expect: [{ kind: 'contains', value: 'probe' }] }] },
  // `value` is optional now that `patch` is the other way to write; exactly one of them is needed.
  aimeat_memory_write: { value: { probe: true } },
  aimeat_datapackage_export: { ref: 'pkg:someone/thing' },
  // The ref is parsed before the call (owner/name, or pkg:owner/name), as for the export tool.
  aimeat_datapackage_withdraw: { ref: 'pkg:someone/thing' },
  aimeat_datapackage_sell: { ref: 'pkg:someone/thing' },
  // The ceiling is a whole number, "none" or "node" on the catalog's pattern; 'probe' is none of them.
  aimeat_admin_federation_settlement_ceiling_set: { settlement_ceiling: 'node' },
  // The url is checked as an address of 8 to 500 characters; 'probe' is too short.
  aimeat_admin_federation_join: { url: 'https://peer.example' },
  aimeat_dataproduct: { action: 'get', name: 'thing' },
  // An observation of at least a sentence is required before the call reaches the node.
  aimeat_kyc_suspicion_mark: { organism: 'org-probe', observation: 'A probe observation long enough.' },
  // Neither field is required, because clear: true takes the place of the kit, so the probe names one.
  aimeat_designbook_kit_default: { kit: 'kit-probe' },
  // value became optional (item_id + set change one entry instead), so the probe sends the document.
  aimeat_compliance_register_write: { part: 'registers', value: { items: [] } },
  // A conversation id is 8 to 128 of [A-Za-z0-9_.:-] on the node's schema, which the connector has
  // registered too since 2026-10-05 (secaudit 2026-10, M3); the generic 'probe' is too short.
  aimeat_dm_thread: { conversation_id: 'conv-probe-0001' },
  aimeat_dm_thread_as_owner: { conversation_id: 'conv-probe-0001' },
  aimeat_dm_archive_as_owner: { conversation_ids: ['conv-probe-0001'] },
  aimeat_dm_group_get: { conversation_id: 'conv-probe-0001' },
  aimeat_dm_group_members: { conversation_id: 'conv-probe-0001', add: ['someone'] },
  aimeat_dm_group_leave: { conversation_id: 'conv-probe-0001' },
  aimeat_dm_group_answer: { conversation_id: 'conv-probe-0001', accept: true },
  // A document's SHA-256 is 64 hex characters on the catalog schema; the generic 'probe' is not one.
  aimeat_docsign_lookup: { sha256: 'a'.repeat(64) },
  aimeat_datamap_get: { app: 'someone/thing.html' },
  // For an app the ref is <owner>/<filename>, which picks the route; the generic 'probe' has no slash.
  aimeat_access_request: { kind: 'app', ref: 'someone/thing.html' },
  aimeat_app_agent_tie: { app: 'someone/thing.html', target_agent_name: 'some-agent' },
  aimeat_app_agent_untie: { app: 'someone/thing.html', target_agent_name: 'some-agent' },
  aimeat_datamap_set: { app: 'someone/thing.html', data_map: { spec: 'aimeat.datamap/1' } },
  aimeat_skill_get: { name: 'probe' },
  // One tool, an action per job: the first action in its enum needs fields the probe does not send.
  aimeat_app_manage: { action: 'versions', filename: 'probe.html' },
  aimeat_skill_publish: { skill_md: '---\nname: probe\ndescription: probe\n---\nbody\n' },
  aimeat_crew_try: { doc: { name: 'probe' }, prompt: 'probe' },
  aimeat_crew_publish: { doc: { name: 'probe' } },
  aimeat_workspace_create: { manifest: { objectTypes: [] } },
  aimeat_workspace_update: { name: 'probe' },
  aimeat_workspace_member_grant: { ws: 'ws-probe' },
  aimeat_workspace_member_revoke: { ws: 'ws-probe' },
  aimeat_workspace_transfer: { direction: 'export', ws: 'ws-probe' },
  aimeat_workspace_rows_delete: { row_id: 'row-probe' },
  aimeat_operator_ai_config: { daily_budget_usd: 1 },
  aimeat_operator_agent_configure: { mode: 'interactive' },
  aimeat_workspace_write: { space: 'note', id: 'probe', value: { title: 'probe', markdown: 'probe' } },
  // `tools` is a union of the literal '*' or a list of names, so a generic string placeholder
  // is refused before anything is called. A setup entry keeps the tool inside the probe's
  // reach, which is the whole point: an exemption would stop measuring it.
  aimeat_mcp_grant_set: { grantee: 'probe#someone@node-id', tools: ['probe'] },
  // These run their CLI dispatch definition on the connector since secaudit 2026-10 follow-up Part B,
  // and the definition asks for the field the catalog marks optional because another one can stand
  // in for it (a rule for questions, ext for offering_id, an upload for content).
  aimeat_dm_send: { to: 'someone@node-id', body: 'probe' },
  aimeat_app_draft_save: { content: 'PGh0bWw+PC9odG1sPg==' },
  aimeat_app_template_propose: { reuse_notes: 'probe probe probe' },
  aimeat_decide: { questions: { q1: { type: 'noul', instructions: 'probe' } } },
  aimeat_exchange_accept: { offering_id: 'off-probe' },
  aimeat_admin_install_set: { install_set: { spec: 'aimeat.install-set/1' } },
  aimeat_package_sale: { repository: 'repo-probe', group_id: 'grp-probe' },
  aimeat_package_entitlements: { action: 'list', group_id: 'grp-probe' },
};

/**
 * Tools that refuse a generic probe before they call anything -- every one of them by checking an
 * optional parameter it was not given. They are NOT holes: each answers `isError: true`, and that
 * is asserted below rather than taken on trust, so nothing can hide here. What they are is
 * unmeasured for the node-refusal path, which makes this list debt: it may only shrink, and the way
 * to shrink it is a PROBE_SETUP entry that drives the tool as far as the node.
 */
const REFUSES_A_GENERIC_PROBE = new Set<string>([]);

/** Refuses everything, and counts what it was asked, so "nothing reached the node" is visible. */
class RefusingTransport implements Transport {
  calls = 0;
  async request(): Promise<{ status: number; body: unknown }> {
    this.calls++;
    return { status: 403, body: REFUSAL };
  }
}

/** One plausible value per declared field, from the tool's own published JSON Schema. */
function probeValue(schema: Record<string, unknown>, depth = 0): unknown {
  if (depth > 3) return 'probe';
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) return probeValue(schema.anyOf[0] as Record<string, unknown>, depth + 1);
  switch (schema.type) {
    case 'string': return 'probe';
    case 'number': case 'integer': return 1;
    case 'boolean': return true;
    case 'array': return [probeValue((schema.items ?? { type: 'string' }) as Record<string, unknown>, depth + 1)];
    case 'object': {
      const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
      const req = new Set((schema.required as string[] | undefined) ?? []);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) if (req.has(k)) out[k] = probeValue(v, depth + 1);
      return out;
    }
    default: return 'probe';
  }
}

/** Arguments that satisfy every REQUIRED field, so the handler runs instead of zod refusing it. */
function probeArgs(tool: string, inputSchema: Record<string, unknown>): Record<string, unknown> {
  const props = (inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set((inputSchema.required as string[] | undefined) ?? []);
  const args: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(props)) {
    // `agent_name` picks which loaded agent acts, and there is only one; but on a few tools it
    // names the TARGET agent instead and is required, and skipping it there means zod refuses the
    // call and the handler never runs.
    if (name === 'agent_name' && !required.has(name)) continue;
    if (required.has(name)) args[name] = probeValue(schema);
  }
  return { ...args, ...(PROBE_SETUP[tool] ?? {}) };
}

async function surface(): Promise<{ client: Client; transport: RefusingTransport; close: () => Promise<void> }> {
  const transport = new RefusingTransport();
  const api = new AimeatClient(`http://127.0.0.1:9`, 'narrow-token', { agent: AGENT, owner: OWNER });
  api.setTransport(transport);

  const registry = new AgentRegistry();
  registry.add({
    gaii: GAII, agent: AGENT, owner: OWNER, client: api,
    config: { node_url: 'http://127.0.0.1:9' },
  });

  const mcp = new McpServer({ name: 'connector', version: '0.0.0' }, { capabilities: { tools: {} } });
  registerAllTools(mcp, registry);

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'flag-probe', version: '1.0.0' }, { capabilities: {} });
  await Promise.all([mcp.server.connect(serverSide), client.connect(clientSide)]);
  return { client, transport, close: async () => { await client.close(); await mcp.close(); } };
}

describe('the connector MCP says when a call was refused', () => {
  it('flags every tool the node refused, and reaches the node for all but the listed few', async () => {
    const { client, transport, close } = await surface();
    try {
      const listed = await client.listTools();
      expect(listed.tools.length).toBeGreaterThan(250);

      const missingFlag: string[] = [];
      const answeredOkHavingDoneNothing: string[] = [];
      const refusedProbe: string[] = [];
      const measured: string[] = [];
      const threw: string[] = [];

      for (const tool of listed.tools) {
        const before = transport.calls;
        let result: { isError?: unknown } | null = null;
        try {
          result = await client.callTool({
            name: tool.name,
            arguments: probeArgs(tool.name, (tool.inputSchema ?? {}) as Record<string, unknown>),
          }) as { isError?: unknown };
        } catch (err) {
          threw.push(`${tool.name}: ${(err as Error).message}`);
          continue;
        }
        if (transport.calls > before) {
          measured.push(tool.name);
          if (result?.isError !== true) missingFlag.push(tool.name);
          continue;
        }
        if (NEVER_CALLS_THE_NODE.has(tool.name)) continue;
        // Nothing reached the node. That is allowed only when the tool SAID it did nothing --
        // otherwise it is the very defect this suite exists for, one step earlier: a tool answering
        // ok having refused its own input.
        if (result?.isError !== true) answeredOkHavingDoneNothing.push(tool.name);
        else refusedProbe.push(tool.name);
      }

      expect(threw, 'tools that threw instead of answering').toEqual([]);
      expect(missingFlag, 'tools that reached a REFUSING node and answered without isError').toEqual([]);
      expect(answeredOkHavingDoneNothing, 'tools that called nothing and did not say so').toEqual([]);
      expect([...refusedProbe].sort(), 'tools this probe cannot drive as far as the node; add a PROBE_SETUP entry, or list them in REFUSES_A_GENERIC_PROBE')
        .toEqual([...REFUSES_A_GENERIC_PROBE].sort());

      // The suite has to be reaching most of the surface, or an empty `missingFlag` means nothing.
      expect(measured.length).toBeGreaterThan(listed.tools.length * 0.9);
    } finally {
      await close();
    }
  }, 120_000);

  it('does not flag a call the node accepted', async () => {
    // The other half of the gate: a flag that is always on says as little as one that is always off.
    const api = new AimeatClient('http://127.0.0.1:9', 'token', { agent: AGENT, owner: OWNER });
    api.setTransport({ async request() { return { status: 200, body: { ok: true, data: { items: [], total: 0 } } }; } });
    const registry = new AgentRegistry();
    registry.add({ gaii: GAII, agent: AGENT, owner: OWNER, client: api, config: { node_url: 'http://127.0.0.1:9' } });
    const mcp = new McpServer({ name: 'connector', version: '0.0.0' }, { capabilities: { tools: {} } });
    registerAllTools(mcp, registry);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'ok-probe', version: '1.0.0' }, { capabilities: {} });
    await Promise.all([mcp.server.connect(serverSide), client.connect(clientSide)]);
    try {
      for (const name of ['aimeat_dm_inbox', 'aimeat_memory_list', 'aimeat_schedule_list', 'aimeat_agents_list']) {
        const r = await client.callTool({ name, arguments: {} }) as { isError?: unknown };
        expect(r.isError, `${name} flagged an accepted call as an error`).not.toBe(true);
      }
    } finally {
      await client.close();
      await mcp.close();
    }
  }, 60_000);
});
