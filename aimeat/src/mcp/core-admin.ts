/**
 * @file src/mcp/core-admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator-only core MCP admin tools (aimeat_admin_stats, aimeat_admin_agents,
 *   aimeat_admin_config, aimeat_admin_mint, aimeat_admin_organism_ownership,
 *   aimeat_admin_organism_owner_add). Registered only for a session holding the tool's operator word
 *   (TOOL_SCOPES), and each asks again at call time: the account is an operator, and the agent holds
 *   the word. Extracted from src/mcp/core.ts to satisfy max-file-lines.
 * @structure
 *   - registerCoreAdminTools() — registers the six operator-only admin tools on an McpServer
 * @usage
 *   import { registerCoreAdminTools } from './core-admin.js';
 *   registerCoreAdminTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes);
 * @version-history
 *   2026-12-26 — how_to_change names appliesAt "restart-to-enable" (security review portion U8).
 *   2026-12-25 — aimeat_admin_agents: actions "anchor" and "move_to_key", the operator's two acts on one
 *     person's connector (services/operator/owner-connector.ts; security review, item E2.5).
 *   2026-12-22 — aimeat_admin_stats answers `over_quota`, as GET /v1/admin/stats does (Jouni, 2026-12-22).
 *   2026-12-16 — aimeat_admin_organism_owner_add runs repairOrganismOwnership (services/organism/ownership.ts),
 *     which POST /v1/admin/organisms/:id/ownership runs too: it emits `organisms`, so the operator's open
 *     page refreshes after a repair from a chat, and a missing organism answers `NOT_FOUND: Organism not
 *     found` (portion 17 coherence remark 21). This file calls storage no more.
 *   2026-12-16 — aimeat_admin_agents answers each agent with operatorAgentRow, the row GET /v1/admin/agents
 *     answers: morsel_balance is the agent record's own (0; the owner holds the morsels) where it was the
 *     owner's balance, and default_scopes, allowed_origins and federate are added (portion 17, coherence C7).
 *   2026-12-05 — aimeat_admin_agents: view "inventory" and the actions "import" and "invite" answer from
 *     services/ai-tools-inventory/, as GET /v1/admin/ai-tools and its two POST routes do.
 *   2026-11-26 — aimeat_admin_service_access registered (mcp/operator-services.ts): the operator services
 *     and the accounts one covers, through services/operator-services/listing.ts.
 *   2026-11-26 — aimeat_admin_config_set hands the MCP session closer to the operator-services sweep.
 *   2026-11-15 — aimeat_admin_disputes and aimeat_admin_dispute_rule registered (mcp/disputes.ts).
 *   2026-11-15 — aimeat_admin_teams: every team on the node, counts only, through
 *     services/node-admin/teams-view.ts as GET /v1/admin/teams reads it (team setup T16).
 *   2026-11-14 — aimeat_admin_agents reads through operatorAgentList (services/node-admin/agent-list.ts), as
 *     GET /v1/admin/agents does: a limit that is not a positive whole number lists every agent (unit 2b, B6).
 *   2026-11-13 — aimeat_admin_stats reads through services/node-admin/activity.ts, the reads and 24-hour
 *     count GET /v1/admin/dashboard reads; aimeat_admin_organism_ownership reads through
 *     services/node-admin/organism-ownership-view.ts, as GET /v1/admin/organisms/:id/ownership does
 *     (structure programme 2026-11, unit 2b).
 *   2026-12-24 — aimeat_admin_backup registered (mcp/node-backup.ts).
 *   2026-11-05 — aimeat_admin_key_reencrypt registered (mcp/key-reencrypt.ts; codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   2026-10-25 — aimeat_admin_config answers the list GET /v1/admin/config answers (services/config-admin-view.ts),
 *     narrowed by `section` and `q`, in place of a flat twelve fields; the sealed settings are in it. New
 *     tool aimeat_admin_config_set changes settings through changeNodeSettings, PUT's function, as the
 *     session's caller (core.ts passes it; register-all.ts builds it).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-19 — aimeat_admin_agents carries each agent's `avatar` (services/agent-avatar.ts), one batched read, as GET /v1/admin/agents does.
 *   2026-10-15 — aimeat_admin_stats counts morsels in circulation with morselsInCirculation(), the function the admin dashboard uses: every account holder, with or without an agent (feature-list audit #169).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.5.0 — 2026-09-29 — aimeat_admin_config reports the classification switch (classification_mode)
 *     and names aimeat_classification switch_set, which sets it (TARGET-082). This tool stays read-only.
 *   v1.4.0 — 2026-09-24 — SECURITY (audit A8-1): the operator test asks the word as well as the
 *     account, through services/owner-lifecycle.ts resolveOperatorAgentName(): operator:admin for the
 *     four node tools, operator:organism-repair for the two repair tools. The account role alone had
 *     handed every agent an operator connected the power to mint morsels and read every owner's agents.
 *   v1.3.0 — 2026-08-18 — aimeat_admin_config reports the settings this node's host sealed, with
 *     their values. The flat payload here shows twelve fields and none of the sealed classes, so
 *     an operator asking their AI what their limits are got an answer that did not contain them.
 *     The connector tool and the CLI dispatch entry proxy GET /v1/admin/config and inherit it.
 *     https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm
 *   v1.2.0 — 2026-08-15 — Two organism-ownership tools: the operator's read of who holds an
 *     organism, and the break-glass that installs an owner on one whose creator account is
 *     unreachable. Both call services/organism-ownership.ts, the same function the HTTP door calls.
 *   v1.1.0 — 2026-08-11 — aimeat_admin_mint calls services/morsel/morsel.ts mintMorsels, the same function
 *     POST /v1/admin/mint calls. The two copies computed the daily cap, credited the balance and
 *     wrote the ledger row separately, and had already drifted apart on what they told the live
 *     wallet stream. (August 2026 audit step 8.)
 *   v1.0.0 — 2026-07-13 — Extracted from src/mcp/core.ts (max-file-lines); no behavior change
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { hasSealedKeys, sealedView } from '../services/config/sealing.js';
import { buildConfigView, changeNodeSettings } from '../services/config/admin-view.js';
import { provenanceOf } from '../services/config/provenance.js';
import type { CallerContext } from '../services/caller-context.js';
import { toolError } from './tool-error.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { mintMorsels, morselsInCirculation } from '../services/morsel/morsel.js';
import { nodeActivity } from '../services/node-admin/activity.js';
import { repairOrganismOwnership } from '../services/organism/ownership.js';
import { organismOwnershipView } from '../services/node-admin/organism-ownership-view.js';
import { nodeTeamsView } from '../services/node-admin/teams-view.js';
import { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { OPERATOR_ORGANISM_REPAIR_SCOPE } from '../utils/scope-coverage.js';
import { registerKeyReencryptTool } from './key-reencrypt.js';
import { registerNodeBackupTool } from './node-backup.js';
import { registerDisputeTools } from './disputes.js';
import { registerOperatorServiceTools } from './operator-services.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { operatorAgentList, operatorAgentRow } from '../services/node-admin/agent-list.js';
import { readInventoryView } from '../services/ai-tools-inventory/view.js';
import { importToolList } from '../services/ai-tools-inventory/import.js';
import { inviteToConnect } from '../services/ai-tools-inventory/invite.js';
import { askToolsQuestionAgain, toolsQuestionStanding } from '../services/team/tools-question.js';
import { closeMcpSessionsForGaii } from './session-registry.js';
import { anchorOwnerConnector, moveOwnerAgentsToKey } from '../services/operator/owner-connector.js';
import { accountsOverQuota } from '../services/quota/over-quota.js';

export function registerCoreAdminTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** This session's granted scopes: the operator words are asked of them at call time. */
    scopes: readonly string[] = [],
    /** The session's caller (register-all.ts), for the checks aimeat_admin_config_set shares with PUT. */
    caller?: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    // ── Admin Tools (operator-only) ──
    // Registered only for a session holding the tool's word (TOOL_SCOPES), and asked again here at
    // call time: the account behind the agent runs this node, and the agent carries the exact word.
    // The account alone armed every agent an operator connected (security audit A8-1).
    const isOperator = async (word?: string): Promise<boolean> =>
        (await resolveOperatorAgentName(storage, agentGaii, scopes, word)) !== null;
    const notOperator = { content: [{ type: 'text' as const, text: OPERATOR_AGENT_REFUSAL }], isError: true };
    // The two repair tools have a word of their own, and operator:admin does not stand in for it.
    const notRepairer = {
        content: [{ type: 'text' as const, text: `This is for the node operator's own agent, and only with the "${OPERATOR_ORGANISM_REPAIR_SCOPE}" permission, which the operator ticks for that agent.` }],
        isError: true,
    };

    // ── Tool 15: aimeat_admin_stats ──
    mcp.registerTool(
        'aimeat_admin_stats',
        {
            description: descriptionFor('aimeat_admin_stats'),
            inputSchema: zodShapeFor('aimeat_admin_stats'),
            annotations: annotationsFor('aimeat_admin_stats'),
        },
        async () => {
            if (!(await isOperator())) return notOperator;
            // The four reads and the 24-hour count are services/node-admin/activity.ts, which
            // GET /v1/admin/dashboard reads too, behind the same operator question (askOperator).
            const { agents, actions, boards, allWork, activeAgents24h: activeAgents } = await nodeActivity(storage);
            // The supply GET /v1/admin/dashboard reports, from one function: every account holder's
            // balance, including a person with no agent, whom the per-agent loop left out
            // (feature-list audit #169).
            const totalMorsels = await morselsInCirculation(storage);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        node_id: config.nodeId,
                        uptime_seconds: Math.floor(process.uptime()),
                        counts: { agents: agents.length, active_agents_24h: activeAgents, actions: actions.length, boards: boards.length, work_items: allWork.length },
                        economy: { total_morsels_in_circulation: totalMorsels },
                        over_quota: await accountsOverQuota(storage, config),
                    }),
                }],
            };
        },
    );

    // ── Tool 16: aimeat_admin_agents ──
    mcp.registerTool(
        'aimeat_admin_agents',
        {
            description: descriptionFor('aimeat_admin_agents'),
            inputSchema: zodShapeFor('aimeat_admin_agents'),
            annotations: annotationsFor('aimeat_admin_agents'),
        },
        async ({ limit, view, action, state, q, cursor, csv, program, owners, owner, public_key: publicKey, anchor_name: anchorName, agents, install_id: installId }) => {
            if (!(await isOperator())) return notOperator;
            // One person's connector: the two acts of POST /v1/admin/owners/:name/connector-anchor and
            // …/agents/migrate (services/operator/owner-connector.ts), under the same switch. The person's
            // history names this agent.
            if (action === 'anchor' || action === 'move_to_key') {
                if (!owner) return toolError('INVALID_INPUT', `Action ${action} takes \`owner\`: the account name.`);
                if (!caller) return notOperator;
                const actor = { operatorGhii: caller().ownerGhii, actorGaii: caller().principal };
                let r;
                if (action === 'anchor') {
                    if (!publicKey) return toolError('INVALID_INPUT', 'Action anchor takes `public_key`: the anchor\'s Ed25519 public key.');
                    r = await anchorOwnerConnector({ config, storage }, actor, owner, { name: anchorName, public_key: publicKey });
                } else {
                    if (!agents?.length) return toolError('INVALID_INPUT', 'Action move_to_key takes `agents`: the names of the agents to move.');
                    r = await moveOwnerAgentsToKey({ config, storage }, actor, owner, { agents, install_id: installId });
                }
                const body = r.body as { data?: unknown; error?: { code: string; message: string } };
                if (body.error) return toolError(body.error.code, body.error.message);
                return { content: [{ type: 'text' as const, text: JSON.stringify(body.data) }] };
            }
            // The inventory of AI tools: the three functions the /v1/admin/ai-tools routes call (services/ai-tools-inventory/).
            if (action === 'import') {
                const out = await importToolList({ storage, config }, csv);
                if (!out.ok) return toolError(out.code, out.message);
                return { content: [{ type: 'text' as const, text: JSON.stringify({ rows: out.rows, programs: out.programs, added: out.added, updated: out.updated, imported_at: out.imported_at }) }] };
            }
            if (action === 'invite') {
                const out = await inviteToConnect({ storage, config }, { program, owners });
                if (!out.ok) return toolError(out.code, out.message);
                return { content: [{ type: 'text' as const, text: JSON.stringify({ program: out.program, name: out.name, connect_url: out.connect_url, owners: out.owners, invited: out.invited }) }] };
            }
            if (action === 'ask') {
                return { content: [{ type: 'text' as const, text: JSON.stringify(await askToolsQuestionAgain({ storage, config })) }] };
            }
            if (view === 'inventory') {
                const inventory = await readInventoryView({ storage, config }, { state, q, limit, cursor });
                if ('ok' in inventory) return toolError(inventory.code, inventory.message);
                // The standing of the team onboarding's question goes with the first page: counts only.
                const question = cursor ? undefined : await toolsQuestionStanding(storage);
                return { content: [{ type: 'text' as const, text: JSON.stringify(question ? { ...inventory, question } : inventory) }] };
            }
            // The list, the page rule and the avatars GET /v1/admin/agents reads (services/node-admin/agent-list.ts).
            // Each row is the one the route answers (operatorAgentRow): the agent record's own morsel
            // balance, which is 0, and default_scopes, allowed_origins and federate. This tool answered
            // the owner's balance and left those three out (portion 17, coherence C7).
            const { shown: subset, avatars } = await operatorAgentList(storage, limit, 'aimeat_admin_agents');
            const result = subset.map(a => operatorAgentRow(a, avatars));
            return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
        },
    );

    // ── Tool 17: aimeat_admin_config ──
    mcp.registerTool(
        'aimeat_admin_config',
        {
            description: descriptionFor('aimeat_admin_config'),
            inputSchema: zodShapeFor('aimeat_admin_config'),
            annotations: annotationsFor('aimeat_admin_config'),
        },
        async ({ section, q }) => {
            if (!(await isOperator())) return notOperator;
            // The list the admin Config tab and GET /v1/admin/config show, built by the same function
            // (services/config/admin-view.ts). This tool answered a flat twelve fields while the
            // connector's copy proxied the whole list, so an operator's AI on the node could not see
            // most of what it was asked about.
            const view = buildConfigView({ config, storage, provenance: provenanceOf(config) }, { section, q });
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...view,
                        // Settings whoever runs this node set, with their values (a secret as whether it
                        // is set): the answer an operator asking their AI what their limits are needs
                        // in one place. services/config/sealing.ts.
                        ...(hasSealedKeys(config) ? {
                            sealed: sealedView(config),
                            sealed_note: 'Set by whoever runs this node. Readable here, changed by asking them.',
                        } : {}),
                        // The classification switch (TARGET-082) has a tool of its own, which keeps each
                        // change in the classification audit log.
                        classification_mode_note: 'Set it with aimeat_classification { action: "switch_set", mode }. Turning it off, or from all to owner, is the operator\'s to do on the admin Config page.',
                        how_to_change: 'aimeat_admin_config_set { changes: [{ path, value }] }. A row with appliesAt "restart" takes effect when the node next starts; one with "restart-to-enable" turns off at once and on at the next start. A secret shows only whether it is set; set it on its set_path.',
                    }),
                }],
            };
        },
    );

    // ── aimeat_admin_config_set ──
    mcp.registerTool(
        'aimeat_admin_config_set',
        {
            description: descriptionFor('aimeat_admin_config_set'),
            inputSchema: zodShapeFor('aimeat_admin_config_set'),
            annotations: annotationsFor('aimeat_admin_config_set'),
        },
        async ({ changes }) => {
            if (!caller || !(await isOperator())) return notOperator;
            // PUT /v1/admin/config's function: sealed paths and the classification switch are refused
            // before anything is applied, and the change is written to the operator trail.
            const r = await changeNodeSettings({ config, storage, provenance: provenanceOf(config), closeMcpSessions: closeMcpSessionsForGaii }, caller().auth, changes);
            if (!r.ok) return toolError(r.code, `${r.message}${r.details ? ` ${JSON.stringify(r.details)}` : ''}`);
            return { content: [{ type: 'text' as const, text: JSON.stringify({ applied: r.applied, errors: r.errors, note: r.note }) }] };
        },
    );

    // ── Tool 18: aimeat_admin_mint ──
    mcp.registerTool(
        'aimeat_admin_mint',
        {
            description: descriptionFor('aimeat_admin_mint'),
            inputSchema: zodShapeFor('aimeat_admin_mint'),
            annotations: annotationsFor('aimeat_admin_mint'),
        },
        async ({ gaii, amount }) => {
            if (!(await isOperator())) return notOperator;
            // ONE implementation (services/morsel/morsel.ts mintMorsels). This tool carried its own copy of
            // the cap arithmetic, the credit and the ledger row, which is a second answer to "how
            // much has been minted today" sitting next to the HTTP one.
            const minted = await mintMorsels({ storage, config }, agentGaii, gaii, amount);
            if (!minted.ok) {
                return { content: [{ type: 'text' as const, text: `${minted.code}: ${minted.message}` }], isError: true };
            }
            emitResourceUpdated(gaii, `aimeat://wallet/${encodeURIComponent(gaii)}`);
            return { content: [{ type: 'text' as const, text: JSON.stringify({ gaii, minted: minted.minted, new_balance: minted.newBalance }) }] };
        },
    );

    // ── aimeat_admin_teams ──
    // Counts only, read through services/node-admin/teams-view.ts as GET /v1/admin/teams reads it.
    mcp.registerTool(
        'aimeat_admin_teams',
        {
            description: descriptionFor('aimeat_admin_teams'),
            inputSchema: zodShapeFor('aimeat_admin_teams'),
            annotations: annotationsFor('aimeat_admin_teams'),
        },
        async () => {
            // The operator's account, which the operator question names; the team names come in its
            // language, as the REST door gives them.
            const owner = await resolveOperatorAgentName(storage, agentGaii, scopes);
            if (!owner) return notOperator;
            const view = await nodeTeamsView(storage, { now: Date.now(), reader: owner });
            return { content: [{ type: 'text' as const, text: JSON.stringify(view) }] };
        },
    );

    // ── Tool 19: aimeat_admin_organism_ownership ──
    mcp.registerTool(
        'aimeat_admin_organism_ownership',
        {
            description: descriptionFor('aimeat_admin_organism_ownership'),
            inputSchema: zodShapeFor('aimeat_admin_organism_ownership'),
            annotations: annotationsFor('aimeat_admin_organism_ownership'),
        },
        async ({ organism_id }) => {
            if (!(await isOperator(OPERATOR_ORGANISM_REPAIR_SCOPE))) return notRepairer;
            // The two reads and the view are services/node-admin/organism-ownership-view.ts, which
            // GET /v1/admin/organisms/:id/ownership reads too, behind the same operator question.
            const view = await organismOwnershipView(storage, organism_id);
            if (!view) return { content: [{ type: 'text' as const, text: `Organism not found: ${organism_id}` }], isError: true };
            return { content: [{ type: 'text' as const, text: JSON.stringify(view) }] };
        },
    );

    // ── Tool 20: aimeat_admin_organism_owner_add ──
    // The break-glass. ONE implementation (services/organism/ownership.ts handOverOwnership), the
    // same function POST /v1/admin/organisms/:id/ownership calls, so the membership rules, the
    // notifications and the three-writes-together transaction cannot differ between the surfaces.
    mcp.registerTool(
        'aimeat_admin_organism_owner_add',
        {
            description: descriptionFor('aimeat_admin_organism_owner_add'),
            inputSchema: zodShapeFor('aimeat_admin_organism_owner_add'),
            annotations: annotationsFor('aimeat_admin_organism_owner_add'),
        },
        async ({ organism_id, ghii }) => {
            if (!(await isOperator(OPERATOR_ORGANISM_REPAIR_SCOPE))) return notRepairer;
            // The repair POST /v1/admin/organisms/:id/ownership runs (services/organism/ownership.ts): it
            // writes the log line and emits `organisms`, so the operator's open page refreshes.
            const outcome = await repairOrganismOwnership(storage, config, organism_id, ghii, agentGaii);
            if (!outcome.ok) return toolError(outcome.code, outcome.message);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        organism: organism_id, added: outcome.added, owners: outcome.owners,
                        membership_created: outcome.membershipCreated,
                    }),
                }],
            };
        },
    );

    // ── aimeat_admin_key_reencrypt: the data key's re-encrypt job (mcp/key-reencrypt.ts) ──
    if (caller) registerKeyReencryptTool(mcp, config, storage, caller);

    // ── aimeat_admin_backup: the backups of the whole server (mcp/node-backup.ts) ──
    if (caller) registerNodeBackupTool(mcp, config, caller);

    // ── aimeat_admin_disputes, aimeat_admin_dispute_rule: the disputes that wait for a ruling (mcp/disputes.ts) ──
    if (caller) registerDisputeTools(mcp, config, storage, caller);

    // ── aimeat_admin_service_access: the operator services and the accounts they cover (mcp/operator-services.ts) ──
    if (caller) registerOperatorServiceTools(mcp, config, storage, caller);
}
