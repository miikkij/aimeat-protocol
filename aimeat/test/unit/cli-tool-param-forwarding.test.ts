/**
 * @file test/unit/cli-tool-param-forwarding.test.ts
 * @description Does a parameter the catalog PUBLISHES actually reach the node from the CLI dispatch?
 *
 *   WHY THIS EXISTS, AND WHY IT REPLACED A SOURCE SCAN. `/local/call/<tool>` — the door a fleet
 *   daemon uses — dispatches through CONNECT_CLI_TOOLS, which is a third definition set beside the
 *   node's MCP and the connector's MCP. A parameter added to the other two still does not exist
 *   here, zod-style silence and all: the call returns ok having done less than it was asked. That
 *   defect has now been found three times by a crew running 61 agents through this door, twice after
 *   we had already "fixed" it on the surfaces they do not use.
 *
 *   The first attempt to gate it read the handler SOURCE for each parameter name. It was wrong in
 *   both directions within an hour — it counted a handler's own `(ctx, input)` signature as a
 *   pass-through, and it missed `input.space` property access — and a detector that is wrong in the
 *   permissive direction is worse than none, because it reports green. So this measures instead:
 *   every handler is invoked with a recording client, and the question asked of each parameter is
 *   the only one that matters, which is whether the value left the process.
 *
 *   A tool whose parameter genuinely cannot be forwarded (the REST route has no field for it) is
 *   listed in UNREACHABLE with the reason. That list is debt, and it may only shrink.
 *
 *   AND THE HOLE THAT LEFT, closed in v1.1.0. Per parameter, a handler that refuses every sentinel
 *   was filed as `unmeasured` and the run moved on — correct on its own terms. But the final
 *   assertion read `dropped` and never `unmeasured`, so a tool refusing on EVERY parameter passed in
 *   silence, and that is not a careful handler, it is a dead one. Thirty-one tools were in that state
 *   on the fleet door with this suite green.
 * @usage pnpm test -- cli-tool-param-forwarding
 * @version-history
 *   2027-01-02 — The comment on a board's rules names toll_morsels.
 *   2026-12-30 — aimeat_publish_requests is probed with a decision, which its new `revision` rides on.
 *   2026-12-30 — aimeat_admin_computers is probed on 'add'; its list is measured in hosted-computers-dispatch.test.ts.
 *   2026-12-29 — aimeat_admin_account_restore is probed on 'restore'; its other actions are measured in account-restore-dispatch.test.ts.
 *   2026-12-29 — aimeat_workspace_follow's follow chooses the method, measured in e2e-workspace-follow.ts.
 *   2026-12-27 — aimeat_app_delete's reason rides with `owner`, measured in query-value-refusals.test.ts.
 *   2026-12-25 — aimeat_ecosystem_app_revoke gets a PROBE_SETUP entry (security review, item E2.3).
 *   2026-12-25 — aimeat_admin_agents: the parameters of anchor and move_to_key ride on those two actions and are
 *     measured in ai-tools-inventory-dispatch.test.ts (security review, item E2.5).
 *   2026-12-24 — aimeat_reuse is probed on 'share'; the fields of its other actions are measured in reuse-dispatch.test.ts.
 *   2026-12-24 — aimeat_commerce_beneficiary_paid_outside: the mark and the contest each reach their route.
 *   2026-12-23 — aimeat_matter is probed on 'add' and aimeat_learned_rule on 'propose'; the fields of their
 *     other actions are measured in shared-work-dispatch.test.ts.
 *   2026-12-23 — aimeat_federation_network's digest and rejoin, and aimeat_network_agreement's ask_handover, ride on
 *     one action each and are measured in their dispatch tests (security review portion 47).
 *   2026-12-23 — aimeat_finance_invoice's content_hash (send) and again (deliver) are measured per action in
 *     finance-dispatch.test.ts (security review portion 44).
 *   2026-12-17 — aimeat_app_transfer's offered_at rides only on the accept, measured in
 *     test/unit/app-transfer-cli-dispatch.test.ts (security review portion 25).
 *   2026-12-17 — The usage watch's four tools are probed on findings, correct, take and review; the other
 *     branches are measured in usage-watch-dispatch.test.ts.
 *   2026-12-15 — aimeat_federation_network's anchor_url, serial, tier and days ride on the anchor actions, measured in federation-network-dispatch.test.ts.
 *   2026-12-15 — The dispatch checks values against zodShapeFor(name): 28 tools get a PROBE_SETUP value the
 *     schema takes (a word of its set, an object of its form, a pattern), each still tagged zqx.
 *   2026-12-14 — aimeat_network_agreement is probed on "propose"; aimeat_federation_network's `agreement` rides on "connect".
 *   2026-12-14 — aimeat_account_move: log and agents ride on "with_key", measured in account-move-dispatch.test.ts.
 *   2026-12-14 — aimeat_account_move is probed on "confirm", the action that carries request_id and move_key.
 *   2026-12-14 — aimeat_federation_network's `hub` rides on "connect" and "leave", measured in
 *     federation-network-dispatch.test.ts.
 *   2026-12-13 — aimeat_federation_network is probed on "invite"; name, roles, hub_url, code, member_url and group
 *     ride on other actions and are measured in federation-network-dispatch.test.ts.
 *   2026-12-11 — aimeat_package_buy's purchase, stripe_session and test_money ride only on catalogue_complete
 *     (measured in package-sale-dispatch.test.ts).
 *   2026-12-08 — aimeat_app_space_usage is probed with by_part, which sends `side`; aimeat_app_organism's
 *     per-action parameters are measured in app-organism-cli-dispatch.test.ts, now that "list" needs no organism.
 *   2026-12-06 — The branch's tools: aimeat_mandate is probed on a whole "prepare", aimeat_privacy_proof on
 *     "preview", aimeat_team_onboarding_done with organism_id, the two MCP lists with `calls`; the
 *     parameters that ride on another action (finance quotes and reminders, the company's two acts,
 *     a proof's id, the export's organism_id) are measured per action in finance-dispatch,
 *     nextgen-dispatch and approvals-export-dispatch.
 *   2026-12-05 — The approvals export's parameters on aimeat_trail_list and aimeat_compliance_report ride only
 *     beside `export` / `approvals_export`; measured in test/unit/approvals-export-dispatch.test.ts.
 *   2026-12-05 — aimeat_admin_agents is probed on view 'inventory'; csv, program and owners ride on its two
 *     actions and are measured in ai-tools-inventory-dispatch.test.ts.
 *   2026-12-23 — aimeat_finance_voucher: the same, per action in finance-dispatch.test.ts.
 *   2026-12-05 — aimeat_finance_invoice and aimeat_finance_report: the parameters of the actions the probe does not hold
 *     are measured per action in finance-dispatch.test.ts.
 *   2026-12-01 — aimeat_admin_domain_decide is probed with decision 'decline', the branch that carries `note`.
 *   2026-11-28 — aimeat_package_entitlements is probed with group_id and node_id held, which the schema no
 *     longer requires since action 'rebind' needs no group (secaudit2026nov26).
 *   2026-11-26 — aimeat_account_export is probed on action 'start', the branch that carries `parts`.
 *   2026-11-26 — aimeat_admin_service_access: `account` and `reason` ride only on the switch actions,
 *     measured in test/unit/operator-services-dispatch.test.ts.
 *   2026-11-26 — aimeat_admin_service_access is probed on its accounts branch.
 *   2026-11-25 — aimeat_knowledge_contribute calls the node (POST /v1/knowledge/:id/entries) and is
 *     probed like every other tool.
 *   2026-11-21 — aimeat_content_risk's status rides only on action='list'; the probe holds action at release.
 *   2026-11-07 — aimeat_admin_receivers is probed on its decide branch, as the app party registrations are.
 *   2026-11-01 — aimeat_admin_app_party_registrations is probed on its decide branch (WP9b).
 *   2026-11-01 — aimeat_dataspace is probed on its decline branch; list and settings in dataspace-dispatch.test.ts (plan D8.3).
 *   2026-11-01 — aimeat_datapackage_sell is probed with a pkg:owner/name ref (plan doc-mvwxcas3dom3, D5.1).
 *   2026-11-01 — aimeat_datapackage_withdraw is probed with a pkg:owner/name ref (plan doc-mvwxcas3dom3, D0.3).
 *   2026-10-25 — aimeat_publish_requests is probed with a request_id, which `account` rides on (secaudit2026oct22).
 *   2026-10-20 — The McpServer fake takes registerTool(name, config, handler), the form every tool registers with since the MCP SDK v2 migration step 3.
 *   2026-10-12 — The 30 tools that got a CLI dispatch definition are invoked here like every other one.
 *     Four of them branch on a parameter (beneficiary earnings, splits and approve, proposal decide)
 *     and get a PROBE_SETUP entry, and each of the six groups has one case that names the route it
 *     must reach on both connector interfaces.
 *   2026-10-06 — aimeat_organism_search's archived is probed with `include`, the scope that reaches
 *     the wire as includeArchived (secaudit 2026-10 follow-up, Part B).
 *   2026-10-06 — aimeat_memory_write.expected_version is measured: POST /v1/memory reads it (secaudit
 *     2026-10 follow-up, Part B).
 *   2026-10-05 — The connector cases take their tool from the whole connector (registerAllTools): most
 *     connector tools run their CLI dispatch definition now (dispatch-tools.ts; secaudit 2026-10, M3).
 *   2026-10-02 — aimeat_package_sale is probed on its grant branch and aimeat_package_buy on its renew
 *     branch; the sale's price and decide branches are measured in package-sale-dispatch.test.ts.
 *   2026-09-29 — aimeat_classification: every field of every action reaches its /v1/classification
 *     route under its REST name, on the CLI dispatch and on the connector MCP (TARGET-082 V5).
 *   2026-09-28 — aimeat_mail_read probes with an attachment_id, beside which store, filename, mime_type and key travel.
 *   2026-09-27 — aimeat_cortex_list probes with a name, beside which include_source travels; the stale aimeat_app_legal_set entry is gone.
 *   v1.5.0 — 2026-09-25 — aimeat_workspace_suggestions: the decide branch is probed with a suggestion,
 *     and `ws` / `status` ride only on the list branch.
 *   v1.4.0 — 2026-09-25 — aimeat_package_install_requests holds a request id constant, so `decision`
 *     is measured on the decision door instead of being filed as unmeasurable.
 *   v1.3.0 — 2026-09-24 — The connector's aimeat_memory_restore sends owner_scope on the route, as the
 *     CLI does. Failed on the old code first: the connector sent the restore without it.
 *   v1.2.0 — 2026-09-13 — The routes, not only the values: update and activate on the extension
 *     install reach PUT and the activate route, include_source reaches the scripts read, update on the
 *     cortex install reaches PUT, and board rules reach the create and the rules route, on the CLI
 *     dispatch and on the connector's MCP. Both installs hold a real manifest in PROBE_SETUP, because
 *     the old handlers JSON-parsed a YAML manifest and so could never reach the node at all.
 *   v1.1.0 — 2026-09-06 — Ask the whole-tool question too: nothing on the wire for ANY declared
 *     parameter is uncallable, not unmeasurable. PROBE_SETUP carries the shaped values and the
 *     companions a format-checking handler needs; DOES_NOT_CALL_THE_NODE is the only way to say a
 *     tool legitimately never calls out.
 *   v1.0.0 — 2026-08-16 — Written after the third report of the same defect, replacing the source
 *     scan added the same day.
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import { registerAllTools } from '../../src/cli/connect/mcp/tools/index.js';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../src/tool-catalog/definitions.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

/** Handled by withProvenanceCarrying() around every definition, not by the handlers themselves. */
const WRAPPER_PARAMS = new Set(['ai_provenance', 'ai_provenance_id']);
/** Chosen by the dispatcher / registry, never forwarded to the node as a field. */
const NOT_FORWARDED_BY_DESIGN = new Set(['response_format', 'agent_name']);

/**
 * Tools that legitimately never reach the node, so "nothing on the wire" is the right answer for
 * them and not a dead door. Anything else putting nothing on the wire across EVERY parameter is
 * uncallable, and this list is the only way to say otherwise.
 */
const DOES_NOT_CALL_THE_NODE = new Set<string>([
    // Pure local computation: defineAppIam() turns levels + commands into an IAM block and hands it
    // back. There is no route behind it and there is not meant to be one — the caller pastes the
    // result into an app. Verified by reading the handler, which never touches `client`.
    'aimeat_iam_define',
]);

/**
 * WHAT THE PROBE MUST SEND FOR A HANDLER TO GET AS FAR AS THE WIRE.
 *
 * Two mechanisms, and the difference is the difference between a defect and a measurement limit:
 *
 * `shaped` — the parameter has a FORMAT the generic zqx sentinel cannot satisfy: `pkg:owner/name`,
 * `owner/file.html`, a manifest carrying objectTypes. The handler is right to refuse the sentinel.
 * Every shaped value still carries the zqx tag, so "did it leave the process" is still the question
 * being asked; only the wrapper around the tag changes.
 *
 * `always` — the tool's contract is a COMBINATION (space + value together, or items), so one
 * parameter at a time can never reach the wire. These are the companions, held constant.
 *
 * NEITHER IS A WAY TO SILENCE A RED TEST. A parameter whose only problem is that the handler and the
 * catalog spell it differently belongs in neither list; it belongs fixed. Every entry here names
 * what the handler actually demands, and was written after reading it.
 */
const PROBE_SETUP: Record<string, { shaped?: Record<string, unknown>; always?: JsonObject }> = {
    // value or patch, exactly one (utils/memory-write-mode.ts): the probe holds the POST branch open
    // with a value, so every write parameter is measured there; `patch` and the parameters it carries
    // onto PATCH are measured in memory-write-patch-dispatch.test.ts.
    aimeat_memory_write: { always: { value: 'zqxvaluezqx' } },
    // ref is matched against /^pkg:owner\/name(@sha256:…)?$/ before anything is sent, and `format`
    // decides WHICH request is made: the default 'url' fetches the descriptor and touches none of
    // resource / limit / offset / select.
    aimeat_datapackage_export: { shaped: { ref: 'pkg:zqxrefzqx/zqxrefzqx' }, always: { format: 'json' } },
    // ref is matched against the same pattern; owner and name go into the DELETE path.
    aimeat_datapackage_withdraw: { shaped: { ref: 'pkg:zqxrefzqx/zqxrefzqx' } },
    aimeat_datapackage_sell: { shaped: { ref: 'pkg:zqxrefzqx/zqxrefzqx' } },
    // action='settings' (the enum sentinel) carries only package and auto_agree; 'decline' carries the
    // negotiation and the reason. The list and settings branches are measured in dataspace-dispatch.test.ts.
    aimeat_dataspace: { always: { action: 'decline' } },
    // A mandate's action and its required fields are checked before anything is sent (one table,
    // tool-catalog/definitions/mandate.ts checkMandateInput), and a field another action takes is
    // refused: the probe holds a whole "prepare", so its optional fields are measured here.
    aimeat_mandate: { always: { action: 'prepare', agent: 'zqxagentzqx', what: 'zqx order supplies zqx', valid_until: '2027-03-31' } },
    // action='list' (the default) is a GET with nothing. Held at 'add', which names the matter in the path
    // of POST /v1/matters/:id/act and sends every act field in the body; the fields of 'start' and 'read'
    // are measured in test/unit/shared-work-dispatch.test.ts.
    aimeat_matter: {
        shaped: {
            action: 'read', kind: 'question', why: 'wrong', points: [{ text: 'zqxpointszqx' }], decisions: ['zqxdecisionszqx'],
            tasks: [{ what: 'zqxtaskszqx', who: 'zqxtaskszqx' }], work: { text: 'zqxworkzqx' },
        },
        always: { action: 'add', id: 'zqxidzqx' },
    },
    // Held at 'propose', the POST /v1/learned-rules that carries the rule; the fields of the other
    // actions are measured in test/unit/shared-work-dispatch.test.ts.
    aimeat_team_unit: { shaped: { action: 'take' }, always: { action: 'take', organism_id: 'zqxorgzqx', team: 'zqxteamzqx', item: 'zqxitemzqx' } },
    aimeat_team_tools: { shaped: { action: 'add' }, always: { action: 'add', organism_id: 'zqxorgzqx', app: 'zqxappzqx' } },
    // Held at 'set', the only action that carries the rule in the body of POST /v1/organisms/:id/ai-permission.
    aimeat_ai_permission: { shaped: { action: 'set', programs: ['zqxprogramszqx'] }, always: { action: 'set', organism_id: 'zqxorgzqx' } },
    aimeat_team_handover: {
        shaped: { action: 'send', refs: ['zqxrefszqx'], checks: [{ term: 'zqxcheckszqx', state: 'met', basis: 'x' }] },
        always: { action: 'send', organism_id: 'zqxorgzqx' },
    },
    aimeat_team_proposal: {
        shaped: { action: 'propose', items: [{ kind: 'open', title: 'zqxitemszqx' }] },
        always: { action: 'propose', organism_id: 'zqxorgzqx' },
    },
    aimeat_learned_rule: {
        shaped: { action: 'propose', cases: [{ asked: 'zqxcaseszqx', wrong: 'zqxcaseszqx', right: 'zqxcaseszqx' }] },
        always: { action: 'propose' },
    },
    // "preview" forwards from, to, lang and in_name_of; the id rides on "read" (nextgen-dispatch.test.ts).
    aimeat_privacy_proof: { always: { action: 'preview' } },
    // The action picks the route; `offer` is the one that sends the recipient, the choices and the note.
    aimeat_app_transfer: { always: { action: 'offer' } },
    // request_id and move_key ride only on 'confirm' (the home move); the other actions send an empty body.
    aimeat_account_move: { always: { action: 'confirm' } },
    // partner_url, partner_network, map and valid_days ride on 'propose'; `agreement` on approve, refuse and end.
    aimeat_network_agreement: { always: { action: 'propose' } },
    // by_part is what sends `side`: without it the usage route takes no side.
    aimeat_app_space_usage: { always: { by_part: true } },
    // ai_tools rides with organism_id: the onboarding of one team records the tools (POST
    // /v1/teams/:id/onboarding); the node's own guide (POST /v1/ai-onboarding) takes none.
    aimeat_team_onboarding_done: { always: { organism_id: 'zqxorgzqx' } },
    // limit, and days on the registry list, ride with `calls`, the calls view the list adds.
    aimeat_mcp_list: { always: { calls: 'all' } },
    aimeat_mcp_registry_list: { always: { calls: true } },
    // decision='remove' (the enum sentinel) is a DELETE that carries nothing, and 'resume' a POST with no
    // body; `note` rides on 'decline' (and 'approve'), and on 'suspend' as the reason. e2e-app-domains
    // calls the other decisions.
    aimeat_admin_domain_decide: { always: { decision: 'decline' } },
    // action='status' (the default) is a GET that takes the list's filters; 'restore' carries the backup, its
    // password and what comes back in the body of POST /v1/admin/owners/:name/restore.
    aimeat_admin_computers: { always: { action: 'add', name: 'zqxnamezqx', ref: 'zqxrefzqx', public_key: 'zqxpublic_keyzqx' } },
    aimeat_admin_account_restore: { always: { action: 'restore', backup: 'zqxbackupzqx' } },
    // action='plan' (the enum sentinel) is a GET that carries nothing; `parts` rides on 'start', the
    // POST. The other actions are covered by e2e-owner-export-job.
    aimeat_account_export: { always: { action: 'start' } },
    // action='list' (the default) reads nothing; 'decide' carries owner and app in the path and the
    // decision and reason in the body, so the probe holds the decision's companions (WP9b).
    aimeat_admin_app_party_registrations: { always: { action: 'decide', owner: 'zqxownerzqx', app: 'zqxappzqx', decision: 'approve' } },
    // The same shape: 'list' (the default) carries only owner; 'decide' carries owner and name in the
    // path and the decision and reason in the body (tool-call-defs-receivers.ts).
    aimeat_admin_receivers: { always: { action: 'decide', owner: 'zqxownerzqx', name: 'zqxnamezqx', decision: 'approve' } },
    // action='list' (the default) reads GET /v1/operator-services with nothing; 'accounts' carries the
    // service in the path and limit and cursor in the query.
    aimeat_admin_service_access: { always: { action: 'accounts', service: 'zqxservicezqx' } },
    // view='agents' (the default) carries only limit; 'inventory' carries state, q, limit and cursor in
    // the query of GET /v1/admin/ai-tools.
    aimeat_admin_agents: { always: { view: 'inventory' } },
    // action='status' (the default) is a GET with nothing; 'invite' carries the network in the path and
    // role, ttl_hours, label and node_id in the body of POST /v1/federation/networks/:id/invites.
    aimeat_federation_network: { always: { action: 'invite', network: 'zqxnetworkzqx', role: 'zqxrolezqx' } },
    // action='code' carries the network in the path and kind, label and ttl_hours in the body of
    // POST /v1/federation/networks/:id/own-nodes (federation phase C.1).
    aimeat_own_node: { always: { action: 'code', network: 'zqxnetworkzqx', kind: 'backup' } },
    // action='issue' carries the id in the path and the credential's fields in the body of
    // POST /v1/publications/:id/credentials; action='feedback' carries publisher and publication in the path
    // of POST /v1/publications/following/:publisher/:id/ask (federation phase E).
    aimeat_publication: { always: { action: 'issue', id: 'zqxidzqx' } },
    // action='share' carries nine fields in the body of POST /v1/reuse/share (content reuse).
    aimeat_reuse: { always: { action: 'share', name: 'zqxnamezqx' } },
    aimeat_publication_follow: { always: { action: 'feedback', publisher: 'zqxpublisherzqx', publication: 'zqxpublicationzqx' } },
    // `account` names whose request an operator reads or answers, so it rides on one request (request_id);
    // the list is always the caller's own account. `revision` rides on the approval of that request.
    aimeat_publish_requests: { always: { request_id: 'zqxrequest_idzqx', decision: 'approve' } },
    // app is split on its one slash into owner and filename; a bare word is refused.
    aimeat_datamap_get: { shaped: { app: 'zqxappzqx/zqxappzqx.html' } },
    aimeat_datamap_set: { shaped: { app: 'zqxappzqx/zqxappzqx.html' } },
    aimeat_app_agent_tie: { shaped: { app: 'zqxappzqx/zqxappzqx.html' } },
    aimeat_app_agent_untie: { shaped: { app: 'zqxappzqx/zqxappzqx.html' } },
    // The manifest must be an object with an objectTypes ARRAY, which is what makes a workspace a
    // workspace; without it the handler answers INVALID_MANIFEST and writes nothing.
    aimeat_workspace_create: { shaped: { manifest: { name: 'zqxmanifestzqx', objectTypes: [{ name: 'zqxmanifestzqx' }] } } },
    // normalizeWriteItems takes `space` + `value` together, or `items`. Holding the pair constant is
    // the only way a single-parameter probe reaches the workspace read that precedes the write.
    aimeat_workspace_write: { always: { space: 'probe', value: { title: 'probe' } } },
    // `archived` is a scope whose default, exclude, is sent as nothing; the route reads `only` and
    // includeArchived, so the probe asks for one that has to reach the wire.
    aimeat_organism_search: { shaped: { archived: 'include' } },
    // Two directions, two different second arguments. `direction` is held at 'export' so `ws` is
    // read at all; the import branch is exercised when `direction` is itself the parameter on test.
    aimeat_workspace_transfer: { always: { direction: 'export', zip_base64: 'cHJvYmU=' } },
    // action='decide' needs a requester; the other two actions ignore it.
    aimeat_workspace_access: { always: { requester: 'probe-owner' } },
    // action='decide' (the enum sentinel) needs a suggestion to decide; 'list' ignores it.
    aimeat_workspace_suggestions: { always: { suggestion_id: 'probe-suggestion' } },
    // `ws` narrows a GROUP server to one workspace inside that group, so it means nothing without
    // `organism_id`, and the owner's own attach door does not read it. Holding organism_id constant
    // sends every probe to the group door, where the whole body is still read, so nothing else
    // stops being measured by this.
    aimeat_mcp_attach: { always: { organism_id: 'zqxorganismzqx' } },
    // An inline install is a manifest AND its code, and `update` addresses the installed record by
    // the manifest's own metadata.name, so a manifest that names something is held constant. Without
    // it `update` would be measured only on the upload branch, which never reaches the redeploy door.
    aimeat_extension_install: { always: { manifest: 'metadata:\n  name: zqxprobezqx\n' } },
    // A manifest is held constant so `update` turns the POST into a PUT on the name the manifest
    // declares; without one the call asks POST /v1/cortex for the ZIP upload offer instead.
    aimeat_cortex_install: { always: { manifest: 'metadata:\n  name: zqxprobezqx\n' } },
    // A decision is made ON a request, so `decision` alone is refused before the wire. With a
    // request named it goes to the decision door, which is the branch that carries it.
    aimeat_package_install_requests: { always: { request_id: 'zqxrequest_idzqx' } },
    // action='list' (the enum sentinel) reads the records and takes no set; plan and apply post the
    // set and the secrets, so the probe holds action at plan for the other two.
    aimeat_admin_install_set: { always: { action: 'plan' } },
    // action='decide' (the enum sentinel) reads only request_id and decision. Held at 'grant', the
    // branch that carries the repository, the customer node and every field of the grant; the price
    // and decide branches are measured in test/unit/package-sale-dispatch.test.ts.
    aimeat_package_sale: { always: { action: 'grant', repository: 'zqxrepositoryzqx', group_id: 'zqxgroup_idzqx', node_id: 'zqxnode_idzqx' } },
    // action='auto_renew' (the enum sentinel) carries no `node`. 'renew' carries all five fields:
    // node_id in the offer id, node and auto_renew in the checkout line.
    aimeat_package_buy: { always: { action: 'renew' } },
    // group_id is asked by list, grant and revoke and node_id by grant, revoke and rebind, so neither is
    // required in the schema; the probe holds both, which opens the grant branch that carries every
    // field. action='rebind' posts node_id and node, measured in test/unit/package-grant-keys.test.ts
    // at the service and by e2e-package-repository at the route (secaudit2026nov26).
    aimeat_package_entitlements: { always: { action: 'grant', group_id: 'zqxgroup_idzqx', node_id: 'zqxnode_idzqx' } },
    // include_source reads the source of ONE cortex, so it only travels beside `name`.
    aimeat_cortex_list: { always: { name: 'zqxnamezqx' } },
    // store, filename, mime_type and key are about ONE attachment: without attachment_id the call is
    // the message read, which carries none of them. Held constant, every probe takes the attachment
    // branch; attachment_id itself is still probed on its own.
    aimeat_mail_read: { always: { attachment_id: 'zqxattachmentzqx' } },
    // `role` picks which of two routes is read: 'provider' reads /obligations, anything else reads
    // /earnings. A generic sentinel takes the same route as no role at all, so the probe sends the one
    // value that changes the request.
    aimeat_commerce_beneficiary_earnings: { shaped: { role: 'provider' } },
    // Withdrawing a split needs remove_ext AND remove_action; one alone is refused before the wire.
    // Both are held constant, so each is measured on the DELETE that carries the pair.
    aimeat_commerce_beneficiary_splits: { always: { remove_ext: 'zqxremove_extzqx', remove_action: 'zqxremove_actionzqx' } },
    // Without `state` the call is the read (GET), which carries only ghii. With one it is the
    // decision (POST), the branch that carries method, subject and evidence.
    aimeat_commerce_beneficiary_approve: { always: { state: 'approved' } },
    // `decision` is one of three routes, and a value outside them is refused before the wire, so the
    // required-field sentinel a probe of proposal_id would send beside it must be a real decision.
    aimeat_exchange_proposal_decide: { always: { decision: 'accept' } },
    // The usage watch's tools pick their route by view, decision or action. Each is held at the branch
    // that carries the most; the others are measured in test/unit/usage-watch-dispatch.test.ts.
    aimeat_admin_usage_watch: { always: { view: 'findings' } },
    aimeat_admin_usage_watch_decide: { always: { decision: 'correct', id: 'zqxidzqx' } },
    aimeat_admin_usage_watch_steps: { always: { action: 'take', kind: 'slow' } },
    aimeat_usage_watch_mine: { always: { action: 'review', id: 'zqxidzqx', note: 'zqxnotezqx' } },

    // ── The dispatch checks VALUES against zodShapeFor(name) since 2026-12-15, as the node MCP does
    //    (withDeclaredInputOnly, src/tool-dispatch/index.ts). A generic zqx sentinel where the schema
    //    asks for one of a set of words, an object of a given form or a pattern is refused before the
    //    handler runs, so each entry below holds a value the schema takes. Every string value keeps the
    //    zqx tag of its parameter, so "did it leave the process" is still the question being asked. ──
    // Both fields are required by the schema; the handler's own input map does not mark them.
    aimeat_agent_tags_set: { always: { target_agent_name: 'zqxtarget_agent_namezqx', tags: ['zqxtagszqx'] } },
    aimeat_agent_console_set: { always: { target_agent_name: 'zqxtarget_agent_namezqx', console_url: 'https://zqxconsole_urlzqx.example/' } },
    // One of four statuses, one of two decisions, one of the event types.
    aimeat_v2_task_status: { shaped: { status: 'completed' }, always: { status: 'completed' } },
    aimeat_connector_program_set: { shaped: { decision: 'deny' }, always: { decision: 'deny' } },
    aimeat_task_event: { shaped: { type: 'message' }, always: { type: 'message' } },
    // A question is { id, header, prompt, options: [{ id, label }] }.
    aimeat_dm_ask: (() => {
        const questions = [{ id: 'q1', header: 'zqxquestionszqx', prompt: 'zqxquestionszqx', options: [{ id: 'a', label: 'zqxquestionszqx' }] }];
        return { shaped: { questions }, always: { to: 'zqxtozqx', questions } };
    })(),
    // `output` is a record; both fields are required by the schema.
    aimeat_work_deliver: { always: { tracking_code: 'zqxtracking_codezqx', output: { title: 'zqxoutputzqx' } } },
    // A resource is { name, rows: [ {…} ] }.
    aimeat_datapackage_publish: (() => {
        const resources = [{ name: 'zqxresourceszqx', rows: [{ zqxresourceszqx: 1 }] }];
        return { shaped: { resources }, always: { name: 'zqxnamezqx', changes: 'zqxchangeszqx', resources } };
    })(),
    // A change is { path, value }.
    aimeat_admin_config_set: { shaped: { changes: [{ path: 'zqxchangeszqx', value: 1 }] } },
    aimeat_flag_report: { shaped: { target_type: 'app', reason: 'other' }, always: { target_type: 'app', reason: 'other' } },
    // A package is { name, content_type, entries: [{ key }] }.
    aimeat_knowledge_create: { shaped: { package: { name: 'zqxpackagezqx', content_type: 'idea', entries: [{ key: 'zqxpackagezqx' }] } } },
    // The rules object takes posting, categories, default_ttl_hours and toll_morsels (post_cost until 5.2.0) only.
    aimeat_board_rules_set: { shaped: { rules: { posting: 'anyone', categories: ['zqxruleszqx'] } }, always: { rules: { posting: 'anyone', categories: ['zqxruleszqx'] } } },
    // owner, members, public or organism:<id>.
    aimeat_skill_update: { shaped: { visibility: 'members' }, always: { visibility: 'members' } },
    aimeat_organism_archive: { shaped: { action: 'archive', level: 'record' }, always: { action: 'archive', level: 'record' } },
    // derived_from is { owner, filename }.
    aimeat_app_template_propose: (() => {
        const derived = { owner: 'zqxderived_fromzqx', filename: 'zqxderived_fromzqx.html' };
        return { shaped: { derived_from: derived }, always: { derived_from: derived } };
    })(),
    // A component is { id, type, content? }.
    aimeat_package_publish: (() => {
        const components = [{ id: 'zqxcomponentszqx', type: 'app', content: 'zqxcomponentszqx' }];
        return { shaped: { components }, always: { name: 'zqxnamezqx', components } };
    })(),
    aimeat_workflow_run: { shaped: { mode: 'full' }, always: { mode: 'full' } },
    // workflow_id is NOT held: the handler prefers it to `id`, its older spelling, so holding it would
    // hide `id`. The schema requires workflow_id, so a probe without it is refused and not measured.
    // answer='withdraw' and 'read' (the enum sentinels) name only the capability; 'allow' carries the question.
    aimeat_ecosystem_app_revoke: { always: { capability: 'zqxcapabilityzqx', answer: 'allow' } },
    aimeat_workflow_answer: { always: { run_id: 'zqxrun_idzqx', step_id: 'zqxstep_idzqx', picks: ['zqxpickszqx'] } },
    aimeat_workflow_consent_set: { shaped: { decision: 'allow' }, always: { decision: 'allow' } },
    aimeat_decision_review: { shaped: { outcome: 'overridden' }, always: { outcome: 'overridden' } },
    // 'resume' is the branch the generic sentinel took before the value check, and it carries run_id;
    // the fields of 'start' are refused at the generic sentinel by the schema and stay unmeasured here.
    aimeat_decide_run: { shaped: { action: 'start' }, always: { action: 'resume' } },
    // A message is { role, content }.
    aimeat_voice_reply: (() => {
        const messages = [{ role: 'user', content: 'zqxmessageszqx' }];
        return { shaped: { messages }, always: { app_id: 'zqxapp_idzqx', messages } };
    })(),
    // `what` is in the path of the read and the write; the body carries the rest.
    aimeat_files_browse: { shaped: { what: 'search' }, always: { connection_id: 'zqxconnection_idzqx', what: 'search' } },
    aimeat_files_get: { shaped: { as: 'store' }, always: { as: 'store' } },
    aimeat_files_write: { shaped: { what: 'upload' }, always: { connection_id: 'zqxconnection_idzqx', what: 'upload' } },
    // Digits, "none" or "node".
    aimeat_admin_federation_settlement_ceiling_set: { shaped: { settlement_ceiling: '1234' }, always: { settlement_ceiling: '1234' } },
    // 64 hexadecimal characters.
    aimeat_docsign_lookup: { shaped: { sha256: 'ab'.repeat(32) } },
    // A row is { body: {…} }.
    aimeat_app_space_rows_append: (() => {
        const rows = [{ body: { zqxrowszqx: 'zqxrowszqx' } }];
        return { shaped: { rows }, always: { app_id: 'zqxapp_idzqx', space: 'zqxspacezqx', rows } };
    })(),
};

/**
 * Parameters this probe cannot see reach the node, each with the reason. Two kinds live here and the
 * difference matters: the route genuinely has no field for it (debt — shrink it), or it is only
 * meaningful alongside another value the probe does not set (correct — explain it).
 *
 * DEBT IS NOT APPROVAL. Never add a line here to turn a red test green without reading the route
 * first; that is the move that would have hidden every defect this file exists to catch.
 */
const UNREACHABLE: Record<string, Record<string, string>> = {
    aimeat_workspace_follow: {
        follow: "Conditional, not dropped: false sends DELETE /v1/workspace-follows in place of the POST. The handler runs both ways against a node in test/e2e-workspace-follow.ts.",
    },
    aimeat_reuse: Object.fromEntries(['q', 'uses', 'free', 'where', 'limit', 'id', 'purpose', 'work', 'name_visible', 'accept_price', 'accept_currency', 'material', 'max_month', 'currency', 'organism_id', 'ws', 'file', 'sheet', 'space', 'importable', 'filter', 'receipt', 'language', 'why', 'maker', 'from', 'watch', 'folder', 'share', 'stop', 'auto', 'accept_licence']
        .map(p => [p, "Conditional, not dropped: it rides on another action than 'share', where the probe holds `action`. Every action is measured with every parameter in test/unit/reuse-dispatch.test.ts."])),
    aimeat_commerce_beneficiary_paid_outside: {
        provider: "Conditional, not dropped: it rides only with contest=true, in the body of POST /v1/commerce/beneficiary/paid-outside/contest. Measured below, in 'one tool from each group that joined the CLI dispatch'.",
        reason: "Same condition (contest=true) and the same test.",
    },
    aimeat_matter: {
        with: "Conditional, not dropped: it rides only on action='start', in the body of POST /v1/matters, and the probe holds `action` at 'add'. Measured in test/unit/shared-work-dispatch.test.ts.",
        title: "Same condition (action 'start') and the same test.",
        goal: "Same condition (action 'start') and the same test.",
        before: "Conditional, not dropped: it rides only on action='read', in the query of GET /v1/matters/:id. The same test.",
        include_closed: "Conditional, not dropped: it rides only on action='list', in the query of GET /v1/matters. The same test.",
    },
    aimeat_team_proposal: {
        ids: "Conditional, not dropped: it rides only on 'accept' and 'dismiss', in their bodies, and the probe holds `action` at 'propose'. Measured in test/unit/shared-work-dispatch.test.ts.",
        title: "Conditional, not dropped: it rides only on 'accept'. The same test.",
        detail: "Conditional, not dropped: it rides only on 'accept'. The same test.",
        reason: "Conditional, not dropped: it rides only on 'dismiss'. The same test.",
        direct: "Conditional, not dropped: it rides only on 'mode'. The same test.",
    },
    aimeat_team_unit: {
        unit: "Conditional, not dropped: it rides only on action='ask', in the body of POST /v1/teams/:id/unit, and the probe holds `action` at 'take'. Measured in test/unit/shared-work-dispatch.test.ts.",
        blockers: "Conditional, not dropped: it rides only on 'ask' and 'shares'. The same test.",
        decisions: "Conditional, not dropped: it rides only on 'ask' and 'shares'. The same test.",
        accept: "Conditional, not dropped: it rides only on 'answer', in the body of POST /v1/teams/:id/unit/teams/:team. The same test.",
        reason: "Conditional, not dropped: it rides only on 'answer' and 'adopt'. The same test.",
        decision: "Conditional, not dropped: it rides only on 'for_teams' and 'adopt'. The same test.",
        on: "Conditional, not dropped: it rides only on 'for_teams'. The same test.",
        adopt: "Conditional, not dropped: it rides only on 'adopt', in the body of POST /v1/teams/:id/unit/decisions/:decision. The same test.",
    },
    aimeat_team_tools: {
        q: "Conditional, not dropped: it rides only on action='read', in the query of GET /v1/teams/:id/tools, and the probe holds `action` at 'add'. Measured in test/unit/shared-work-dispatch.test.ts.",
        on: "Conditional, not dropped: it rides only on 'everyone', in the body of POST /v1/teams/:id/tools, and the probe holds `action` at 'add'. Measured in test/unit/shared-work-dispatch.test.ts.",
    },
    aimeat_team_handover: {
        who: "Conditional, not dropped: it rides only on 'take', in the body of POST /v1/teams/:id/handovers/:handover, and the probe holds `action` at 'send'. Measured in test/unit/shared-work-dispatch.test.ts.",
        reason: "Conditional, not dropped: it rides only on 'return'. The same test.",
        answer: "Conditional, not dropped: it rides only on 'done'. The same test.",
        on: "Conditional, not dropped: it rides only on 'intake', in the body of POST /v1/teams/:id/handovers/intake. The same test.",
        takes: "Conditional, not dropped: it rides only on 'intake'. The same test.",
        terms: "Conditional, not dropped: it rides only on 'intake'. The same test.",
        receivers: "Conditional, not dropped: it rides only on 'intake'. The same test.",
    },
    aimeat_team_start_message: {
        weekly: "Conditional, not dropped: a boolean goes to POST /v1/teams/:id/start-message/weekly in place of the sending. The same test.",
    },
    aimeat_learned_rule: {
        id: "Conditional, not dropped: it names the rule in the path of 'read' and of every act, and the probe holds `action` at 'propose'. Measured in test/unit/shared-work-dispatch.test.ts.",
        results: "Conditional, not dropped: it rides only on action='check', in the body of POST /v1/learned-rules/:id/act. The same test.",
        reason: "Conditional, not dropped: it rides only on 'decline' and 'remove', in the same body. The same test.",
        include_declined: "Conditional, not dropped: it rides only on action='list', in the query of GET /v1/learned-rules. The same test.",
    },
    aimeat_admin_usage_watch: {
        id: "Conditional, not dropped: it names the finding of view='finding', in the path of GET /v1/admin/usage-watch/findings/:id, and the probe holds `view` at 'findings'. Measured in test/unit/usage-watch-dispatch.test.ts.",
        target: "Conditional, not dropped: it rides only on view='timeline'. The same test.",
        act: "Conditional, not dropped: it rides only on view='timeline'. The same test.",
        from: "Conditional, not dropped: it rides only on view='timeline'. The same test.",
        to: "Conditional, not dropped: it rides only on view='timeline'. The same test.",
        format: "Conditional, not dropped: it rides only on view='rules'. The same test.",
    },
    aimeat_admin_usage_watch_decide: {
        sigma: "Conditional, not dropped: it rides only on decision='import_rule', in the body of POST /v1/admin/usage-watch/rules/import, and the probe holds `decision` at 'correct'. Measured in test/unit/usage-watch-dispatch.test.ts.",
        save: "Conditional, not dropped: it rides only on decision='import_rule'. The same test.",
    },
    aimeat_admin_usage_watch_steps: {
        id: "Conditional, not dropped: it names the step of approve, decline, lift and answer, in the path of POST /v1/admin/usage-watch/steps/:id/decide, and the probe holds `action` at 'take'. Measured in test/unit/usage-watch-dispatch.test.ts.",
        status: "Conditional, not dropped: it rides only on action='list'. The same test.",
        answer: "Conditional, not dropped: it rides only on action='answer'. The same test.",
    },
    aimeat_account_move: {
        log: "Conditional, not dropped: it rides only on action='with_key', in the body of POST /v1/identity/move/with-key, and the probe holds `action` at 'confirm'. Every action is measured in test/unit/account-move-dispatch.test.ts.",
        agents: "Same condition (action='with_key') and the same test.",
    },
    aimeat_own_node: {
        node_id: "Conditional, not dropped: it rides only on action='remove', in the path of DELETE /v1/federation/networks/{id}/own-nodes/{nodeId}, and the probe holds `action` at 'code'. Every action is measured in test/unit/own-node-dispatch.test.ts.",
    },
    aimeat_publication: {
        title: "Conditional, not dropped: it rides only on action='create', 'update' and 'post', in the body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        narrowing: "Conditional, not dropped: it rides only on action='create' and 'update', in the body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        feedback_route: "Conditional, not dropped: it rides only on action='create' and 'update', in the body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        serial: "Conditional, not dropped: it rides only on action='revoke', in the path of DELETE /v1/publications/{id}/credentials/{serial}, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        kind: "Conditional, not dropped: it rides only on action='post', in the body of POST /v1/publications/{id}/changes, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        text: "Conditional, not dropped: it rides only on action='post', in the same body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        version: "Conditional, not dropped: it rides only on action='post', in the same body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        section: "Conditional, not dropped: it rides only on action='post', under ref in the same body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        lang: "Conditional, not dropped: it rides only on action='post', under ref in the same body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        seq: "Conditional, not dropped: it rides only on action='acks', in the path of GET /v1/publications/{id}/changes/{seq}/acks, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        status: "Conditional, not dropped: it rides only on action='feedback' and 'feedback_update', in the query of GET /v1/publications/{id}/feedback and the body of PATCH /v1/publications/{id}/feedback/{itemId}, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        item_id: "Conditional, not dropped: it rides only on action='feedback_update', in the path of PATCH /v1/publications/{id}/feedback/{itemId}, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        reply: "Conditional, not dropped: it rides only on action='feedback_update', in its body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        fixed_version: "Conditional, not dropped: it rides only on action='feedback_update', in its body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        duplicate_of: "Conditional, not dropped: it rides only on action='feedback_update', in its body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        known_title: "Conditional, not dropped: it rides only on action='feedback_update', as known.title in its body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        clear_known: "Conditional, not dropped: it rides only on action='feedback_update', as known: null in its body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        acknowledge: "Conditional, not dropped: it rides only on action='feedback_update', in its body, and the probe holds `action` at 'issue'. Every action is measured in test/unit/publication-dispatch.test.ts.",
    },
    aimeat_publication_follow: {
        publisher_url: "Conditional, not dropped: it rides only on action='follow', in the body of POST /v1/publications/following, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        seq: "Conditional, not dropped: it rides only on action='ack', in the body of POST /v1/publications/following/{publisher}/{id}/ask, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        url: "Conditional, not dropped: it rides only on action='notify', in the same body, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        holder_key: "Conditional, not dropped: it rides only on action='narrow', in the body of POST /v1/publications/following/{publisher}/{id}/narrow, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        holder_pq_key: "Conditional, not dropped: it rides only on action='narrow', in the same body, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        holder_node: "Conditional, not dropped: it rides only on action='narrow', in the same body, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        label: "Conditional, not dropped: it rides only on action='narrow', in the same body, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        may_narrow: "Conditional, not dropped: it rides only on action='narrow', in the same body, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
        may_send_feedback: "Conditional, not dropped: it rides only on action='narrow', in the same body, and the probe holds `action` at 'feedback'. Every action is measured in test/unit/publication-dispatch.test.ts.",
    },
    aimeat_network_agreement: {
        agreement: "Conditional, not dropped: it rides on action='approve', 'refuse', 'end', 'hand_over' and 'retire', in the path of POST /v1/federation/agreements/{id}/..., and the probe holds `action` at 'propose'. Every action is measured in test/unit/network-agreement-dispatch.test.ts.",
    },
    aimeat_federation_network: {
        agreement: "Same test as `hub` below: it rides only on action='connect' (POST /v1/federation/network/connect-to).",
        name: "Conditional, not dropped: it rides only on action='create', in the body of POST /v1/federation/networks, "
            + "and the probe holds `action` at 'invite'. Every action is measured in test/unit/federation-network-dispatch.test.ts.",
        roles: "Same test: it rides on action='create' and 'roles' (PUT /v1/federation/networks/:id/roles).",
        hub_url: "Same test: it rides only on action='join' (POST /v1/federation/network/join).",
        code: "Same condition (action='join') and the same test.",
        member_url: "Same test: it rides only on action='connect' (POST /v1/federation/network/connect-to).",
        group: "Same test: it rides only on action='distribution' (PUT /v1/federation/networks/:id/distribution).",
        hub: "Same test: it rides only on action='connect' and 'leave' (POST /v1/federation/network/connect-to and /leave).",
        anchor_url: "Same test: it rides only on action='anchor_trust' and 'vouch' (POST /v1/federation/anchors and /v1/federation/anchor/vouches).",
        serial: "Same test: it rides only on action='vouch_revoke', in the path of DELETE /v1/federation/anchor/vouches/{serial}.",
        tier: "Same test: it rides only on action='vouch' (POST /v1/federation/anchor/vouches).",
        days: "Same condition (action='vouch') and the same test.",
        digest: "Same test: it rides only on action='publish_rules' (POST /v1/federation/networks/:id/publish).",
        rejoin: "Same test: it rides only on action='revoke' (the query of DELETE /v1/federation/networks/:id/members/:nodeId).",
    },
    aimeat_skill_list: {
        organism_id: 'Conditional, not dropped: only sent with view="workspace", which is the only listing that scopes to one workspace.',
        workspace_id: 'Same condition.',
    },
    aimeat_admin_computers: Object.fromEntries(['limit', 'cursor']
        .map(p => [p, "Conditional, not dropped: it rides only on action='list', in the query of GET /v1/admin/computers, and the probe holds `action` at 'add'. Measured in test/unit/hosted-computers-dispatch.test.ts."])),
    aimeat_admin_account_restore: Object.fromEntries(['state', 'kind', 'offset', 'limit']
        .map(p => [p, "Conditional, not dropped: it rides only on action='status', in the query of GET /v1/admin/owners/:name/restore, and the probe holds `action` at 'restore'. Measured in test/unit/account-restore-dispatch.test.ts."])),
    aimeat_app_delete: {
        reason: "Conditional, not dropped: it rides with `owner`, on the operator's DELETE /v1/admin/apps/:owner/:filename; an owner who "
            + 'deletes their own app gives none. Measured in test/unit/query-value-refusals.test.ts.',
    },
    aimeat_app_transfer: {
        offered_at: "Conditional, not dropped: it rides only on action='accept', in the body of POST /v1/apps/{appId}/transfer/accept, "
            + "and the probe holds `action` at 'offer'. The accept is measured in test/unit/app-transfer-cli-dispatch.test.ts.",
    },
    aimeat_app_organism: Object.fromEntries(['app_id', 'group', 'level', 'note'].map(p => [p,
        'Conditional, not dropped: the probe holds `action` at its last value "list", which names no app. '
        + 'Every action forwards its own parameters, measured per action in '
        + 'test/unit/app-organism-cli-dispatch.test.ts.'])),
    aimeat_compliance_snapshot: {
        id: 'Conditional, not dropped: the probe holds `action` at its sentinel "save", which POSTs a new '
            + 'snapshot and has no id to send. The handler forwards id on every other action — verified '
            + 'directly in test/unit/compliance-snapshot-dispatch.test.ts, because the two parameters here '
            + 'are mutually exclusive and one probe run cannot exercise both.',
    },
    aimeat_compliance_agreement: Object.fromEntries(
        ['id', 'dry_run', 'message', 'storage_key', 'kind', 'party', 'accept', 'reason', 'choice', 'note', 'version', 'uploaded_at'].map(p => [p,
            'Conditional, not dropped: each belongs to one or a few actions, and the probe holds `action` at one '
            + 'sentinel. Every action forwards its parameters, measured per action in '
            + 'test/unit/compliance-agreement-dispatch.test.ts.'])),
    aimeat_memory_search: {
        include_versions: 'GET /v1/memory/search does not read it; the node MCP applies that filter itself after the query.',
    },
    aimeat_workflow_save: {
        propose: 'Server-MCP only by design (workflows.ts v1.1.0): the propose-then-confirm flow is an operator path, and PUT /v1/workflows/:id takes the definition as its whole body with no field for it. The shell and the connector refuse it with NOT_ON_THIS_SURFACE (2026-10-06).',
        confirm_token: 'Same flow, same reason, the same refusal.',
    },
    aimeat_crew_try: {
        try_id: 'Conditional, not dropped: the probe sets doc as well, which STARTS a trial and gets its own id; try_id is only read when there is no doc (continue waiting). Both branches reach the node in test/e2e-agent-crew.ts.',
        wait_seconds: 'Consumed by the door itself, like response_format: the routes have no wait; the handler polls GET .../crew/try/:id for that long before handing the id back.',
    },
    aimeat_crew_publish: {
        revision: 'Conditional, not dropped: the probe sets doc as well, which publishes; revision is only read when there is no doc (restore). Both reach the node in test/e2e-agent-crew.ts.',
    },
    aimeat_workspace_access: {
        message: "Conditional, not dropped: `message` rides only on action='request', and the probe holds "
            + "`action` at its enum sentinel 'decide' so that `decision` and `role` are measurable at all. "
            + 'The three are mutually exclusive branches of one tool and one probe run cannot exercise two '
            + "of them; the request branch is covered end to end by test/e2e-organism-workspace-access.ts.",
    },
    aimeat_content_risk: {
        status: "Conditional, not dropped: `status` narrows action='list', and the probe holds `action` at its "
            + "enum sentinel 'release' so that `ref` is measurable. The list branch sends it as a query "
            + 'parameter of GET /v1/content/risk/items, covered end to end by test/e2e-content-risk.ts.',
    },
    aimeat_workspace_suggestions: {
        ws: "Conditional, not dropped: `ws` narrows action='list', and the probe holds `action` at its enum "
            + "sentinel 'decide' so that `decision` and `note` are measurable at all. The list branch sends it "
            + 'as a query parameter, covered end to end by test/e2e-workspace-member-changes.ts.',
        status: 'Same condition: it picks which suggestions action=\'list\' returns.',
    },
    aimeat_package_sale: {
        price: "Conditional, not dropped: it rides only on action='price', and the probe holds `action` at 'grant'. "
            + 'The price branch is measured in test/unit/package-sale-dispatch.test.ts.',
        renewal: 'Same condition and the same test.',
        title: 'Same condition and the same test.',
        state: 'Same condition and the same test.',
        request_id: "Conditional, not dropped: it rides only on action='decide'; measured in test/unit/package-sale-dispatch.test.ts.",
        decision: 'Same condition and the same test.',
    },
    aimeat_admin_service_access: {
        account: "Conditional, not dropped: it rides only on action='account_off' or 'account_on', in the path of "
            + "PUT /v1/operator-services/:id/accounts/:account, and the probe holds `action` at 'accounts'. "
            + 'Both switch branches are measured in test/unit/operator-services-dispatch.test.ts.',
        reason: "Same condition (action='account_off', in the body) and the same test.",
    },
    aimeat_admin_agents: {
        csv: "Conditional, not dropped: it rides only on action='import', in the body of POST /v1/admin/ai-tools/import, "
            + "and the probe holds `view` at 'inventory' with no action. Measured in test/unit/ai-tools-inventory-dispatch.test.ts.",
        program: "Conditional, not dropped: it rides only on action='invite', in the body of POST /v1/admin/ai-tools/invite; the same test.",
        owners: "Same condition (action='invite') and the same test.",
        owner: "Conditional, not dropped: it rides only on action='anchor' and 'move_to_key', in the path of "
            + 'POST /v1/admin/owners/:name/connector-anchor and /agents/migrate; the same test.',
        public_key: "Same condition (action='anchor', in the body) and the same test.",
        anchor_name: "Same condition (action='anchor', in the body as name) and the same test.",
        agents: "Same condition (action='move_to_key', in the body) and the same test.",
        install_id: "Same condition (action='move_to_key', in the body) and the same test.",
    },
    aimeat_dataspace: {
        state: "Conditional, not dropped: it rides only on action='list', and the probe holds `action` at 'decline'. "
            + 'The list branch is measured in test/unit/dataspace-dispatch.test.ts.',
        waiting: 'Same condition and the same test.',
        auto_agree: "Conditional, not dropped: it rides only on action='settings' with a package; measured in test/unit/dataspace-dispatch.test.ts.",
    },
    aimeat_finance_invoice: Object.fromEntries(
        ['id', 'delivery_method', 'reference_style', 'paid_at', 'q', 'status', 'type', 'from', 'to', 'owner', 'page', 'per_page', 'title', 'valid_days', 'message', 'subject', 'text_hash', 'content_hash', 'again'].map(p => [p,
            "Conditional, not dropped: each belongs to one or a few actions (id to every action on one invoice, the list filters to 'list', "
            + "q to 'buyers', paid_at to 'mark_paid', delivery_method and reference_style to 'send' and to 'draft' with send_now, title and "
            + "valid_days to a draft or update with kind 'quote', message and subject to 'remind', text_hash to 'send_reminder', content_hash to 'send', again to 'deliver'), and the probe holds "
            + "`action` at its enum sentinel 'draft'. Every action forwards its parameters, measured per action in test/unit/finance-dispatch.test.ts."])),
    aimeat_finance_voucher: Object.fromEntries(['id', 'reason', 'files'].map(p => [p,
        'Conditional, not dropped: it belongs to attach or reverse, and the probe holds `action` at book. '
        + 'Every action forwards its parameters, measured per action in test/unit/finance-dispatch.test.ts.'])),
    aimeat_finance_report: {
        id: "Conditional, not dropped: it names the voucher of report='voucher', and the probe holds `report` at its enum sentinel 'vouchers'. Measured in test/unit/finance-dispatch.test.ts.",
        date: "Conditional, not dropped: it rides only on report='vat_codes'. The same test.",
    },
    aimeat_trail_list: {
        reach: "Conditional, not dropped: it rides only with `export`, where it picks the route (/v1/owners/:name/approvals-export "
            + 'or /v1/organisms/:id/approvals-export), and the probe sends one parameter at a time, so it is never beside `export`. '
            + 'Measured in test/unit/approvals-export-dispatch.test.ts.',
        organism_id: 'Same condition (in the path, with reach "organism") and the same test.',
        lang: "Same condition (in the body of export 'start') and the same test.",
    },
    aimeat_company_update: {
        storage_key: "Conditional, not dropped: it rides only on action='signatories_propose', in the body of POST "
            + '/v1/companies/:id/signatories/proposal, and the probe holds no action. Measured in test/unit/nextgen-dispatch.test.ts.',
        include_signatories: "Conditional, not dropped: it rides only on action='statement', in the body of POST /v1/companies/:id/statement; the same test.",
    },
    aimeat_privacy_proof: {
        id: "Conditional, not dropped: it names the proof of action='read' (GET /v1/privacy-proof/:id), and the probe holds action "
            + "'preview', where from, to and in_name_of ride. Measured in test/unit/nextgen-dispatch.test.ts.",
    },
    aimeat_package_buy: {
        purchase: "Conditional, not dropped: it rides only on action='catalogue_complete', in the body of POST "
            + "/v1/package-catalogue/buy/complete, and the probe holds `action` at 'renew'. Measured in test/unit/package-sale-dispatch.test.ts.",
        stripe_session: 'Same condition (action catalogue_complete) and the same test.',
        test_money: 'Same condition (action catalogue_complete) and the same test.',
    },
    aimeat_compliance_report: {
        organism_id: "Conditional, not dropped: it rides only on approvals_export 'start' (the export of one organism), in the body "
            + 'of POST /v1/admin/compliance/approvals-export, or with scope on a scoped document. Measured in test/unit/nextgen-dispatch.test.ts.',
        from: "Conditional, not dropped: it rides only on approvals_export 'start', in the body of POST "
            + '/v1/admin/compliance/approvals-export, and the probe sends one parameter at a time, so it is never beside '
            + '`approvals_export`. Measured in test/unit/approvals-export-dispatch.test.ts.',
        to: 'Same condition and the same test.',
        max_rows: 'Same condition and the same test.',
        lang: 'Same condition and the same test.',
    },
};

interface Sent { method: string; path: string; body?: unknown }

function recordingClient(sent: Sent[]) {
    const ok = { ok: true, data: {} } as never;
    const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
    return {
        get: (p: string) => push('GET', p),
        post: (p: string, b?: unknown) => push('POST', p, b),
        put: (p: string, b?: unknown) => push('PUT', p, b),
        patch: (p: string, b?: unknown) => push('PATCH', p, b),
        delete: (p: string) => push('DELETE', p),
    };
}

/**
 * Values distinctive enough to find again in a URL or a JSON body. An ARRAY gets two candidate
 * shapes and a parameter counts as forwarded if EITHER survives, because the shape a handler
 * accepts is not knowable from the catalog: `tags` wants strings and is filtered to them, `todos`
 * wants objects with a title and is refused without one. Probing one shape only makes the other
 * handler look like it drops the field, which is a measurement artefact dressed as a defect.
 */
function sentinelsFor(field: { type?: string; enum?: string[] }, param: string, tool?: string): unknown[] {
    const shaped = tool ? PROBE_SETUP[tool]?.shaped?.[param] : undefined;
    if (shaped !== undefined) return [shaped];
    const tag = `zqx${param}zqx`;
    // An ENUM must be probed with a value it accepts, and with the one FURTHEST from the default —
    // handlers branch on these, and a value outside the set lands in the same else-branch as an
    // omitted one, which is indistinguishable from being ignored.
    if (Array.isArray(field.enum) && field.enum.length) return [field.enum[field.enum.length - 1], field.enum[0]];
    switch (field.type) {
        case 'number': return [4242];
        case 'boolean': return [true];
        case 'array': return [
            [tag],
            [{ title: tag, name: tag, id: tag, key: tag, value: tag, identifier: tag, gaii: tag, ref: tag }],
        ];
        case 'object': return [{ title: tag, name: tag, id: tag, key: tag, value: tag }];
        default: return [tag];
    }
}
const sentinelFor = (field: { type?: string }, param: string, tool?: string): unknown => sentinelsFor(field, param, tool)[0];

function mentionsValue(sent: Sent[], param: string, value: unknown): boolean {
    const haystack = sent.map(s => `${s.path} ${JSON.stringify(s.body ?? null)}`).join('   ');
    if (typeof value === 'number') return haystack.includes('4242');
    if (typeof value === 'boolean') return /"[a-z_]+":true|=true/i.test(haystack);
    return haystack.includes(`zqx${param}zqx`);
}

/** The whole outgoing conversation as one comparable string. */
function wire(sent: Sent[]): string {
    return sent.map(s => `${s.method} ${s.path} ${JSON.stringify(s.body ?? null)}`).join(' | ');
}

interface Run { sent: Sent[]; refused: boolean }

/**
 * Invoke a handler against a recording client and return what it put on the wire, plus whether it
 * REFUSED the probe.
 *
 * The refusal flag matters more than it looks. `aimeat_offer_price_set` GETs the agent's offers,
 * fails to find the synthetic offer id, and returns { ok: false } before it reads any of the six
 * pricing fields it forwards perfectly well. Counting that as six dropped parameters would send
 * somebody to "fix" a handler that is already correct, which is how an audit loses the trust that
 * makes it worth running.
 */
async function record(tool: { handler: (ctx: never, input: JsonObject) => Promise<unknown> }, input: JsonObject): Promise<Run> {
    const sent: Sent[] = [];
    const ctx = {
        client: recordingClient(sent),
        config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    let refused: boolean;
    try {
        const result = await tool.handler(ctx as never, input) as { ok?: boolean } | undefined;
        refused = result?.ok === false;
    } catch {
        // A handler that throws on this synthetic input still had its chance to send; whatever
        // reached the wire before it threw is what we measure.
        refused = true;
    }
    return { sent, refused };
}

const catalog = new Map(CLI_FALLBACK_TOOL_DEFINITIONS.map(d => [d.name, d]));

describe('every parameter the catalog publishes reaches the node from /local/call', () => {
    const gaps: string[] = [];
    const unmeasured: string[] = [];

    for (const tool of CONNECT_CLI_TOOLS) {
        const def = catalog.get(tool.name);
        const declared = { ...(def?.input ?? {}), ...(tool.input ?? {}) } as Record<string, { type?: string }>;
        const params = Object.keys(declared)
            .filter(p => !WRAPPER_PARAMS.has(p) && !NOT_FORWARDED_BY_DESIGN.has(p));
        if (!params.length) continue;

        // ONE PARAMETER AT A TIME, alongside the required ones. Sending them all together makes an
        // ALIAS look dropped — aimeat_task_complete takes `message` OR `summary` and prefers the
        // first, so a run carrying both would report `summary` as lost when it is doing its job.
        const required = Object.entries(declared).filter(([, f]) => (f as { required?: boolean }).required).map(([p]) => p);

        it(`${tool.name} forwards ${params.length} declared parameter(s)`, async () => {
            const unreachable = UNREACHABLE[tool.name] ?? {};
            const dropped: string[] = [];
            /**
             * Did this tool reach the wire AT ALL, on any probe, for any parameter?
             *
             * THE HOLE THIS CLOSES. Per parameter, a handler that refuses every sentinel is filed as
             * `unmeasured` and the run moves on — correct on its own terms, because a handler
             * rejecting a zqx-tagged string where a base64 blob belongs is doing its job. But a tool
             * that refuses on EVERY parameter is not being careful, it is uncallable: the catalog and
             * the handler are reading different names, `withDeclaredInputOnly` refuses the ones the
             * catalog publishes, and nothing the caller can send will ever get through. Sixteen tools
             * were in exactly that state on the fleet door for three weeks with this suite green,
             * because the final assertion reads `dropped` and `gaps` and never `unmeasured`.
             */
            let toolEverSent = false;

            for (const param of params) {
                if (param in unreachable) continue;
                let forwarded = false;
                let everSent = false;

                // The baseline: the same call WITHOUT this parameter. A parameter has reached the
                // node if the outgoing request differs at all — `aimeat_skill_list` turns `view`
                // into a different PATH rather than echoing it, and demanding the value appear
                // verbatim would call that a drop when the parameter is doing its whole job.
                const baseInput: JsonObject = {};
                for (const r of required) if (r !== param) baseInput[r] = sentinelFor(declared[r] ?? {}, r, tool.name) as never;
                // Companions LAST, so they hold a branch open against the generic sentinel a
                // required parameter would otherwise get — `format` decides which of two requests
                // aimeat_datapackage_export makes, and its default hides four other parameters.
                for (const [k, v] of Object.entries(PROBE_SETUP[tool.name]?.always ?? {})) if (k !== param) baseInput[k] = v as never;
                const baseline = await record(tool, baseInput);
                if (baseline.sent.length) toolEverSent = true;

                let refusedEveryTime = true;
                for (const candidate of sentinelsFor(declared[param] ?? {}, param, tool.name)) {
                    const input: JsonObject = { ...baseInput };
                    input[param] = candidate as never;
                    const run = await record(tool, input);
                    if (run.sent.length) { everSent = true; toolEverSent = true; }
                    if (!run.refused) refusedEveryTime = false;
                    if (mentionsValue(run.sent, param, candidate) || wire(run.sent) !== wire(baseline.sent)) { forwarded = true; break; }
                }
                // The handler bailed out on the probe every time, so the forwarding code below its
                // guard was never reached. Not measurable, not a drop.
                if (!forwarded && refusedEveryTime) { unmeasured.push(`${tool.name}.${param}`); continue; }

                // NOTHING ON THE WIRE MEANS THE HANDLER REFUSED THE SYNTHETIC INPUT, not that the
                // parameter is dropped. Several validate their shape and return an error object
                // before calling the client — a zqx-tagged string where a base64 blob belongs is
                // exactly the case they are right to reject. Counting those as drops is how a
                // measurement starts lying in the alarming direction, which is no better than
                // lying in the reassuring one.
                if (forwarded) continue;
                if (!everSent) { unmeasured.push(`${tool.name}.${param}`); continue; }
                dropped.push(param);
            }

            if (dropped.length) gaps.push(`${tool.name}: ${dropped.join(', ')}`);
            expect(dropped, `${tool.name} never put these on the wire: ${dropped.join(', ')}`).toEqual([]);

            // The whole-tool question, asked after every parameter has had its turn.
            if (!toolEverSent && !DOES_NOT_CALL_THE_NODE.has(tool.name)) {
                gaps.push(`${tool.name}: UNCALLABLE \u2014 nothing reached the node on any of its ${params.length} declared parameter(s)`);
            }
            expect(toolEverSent || DOES_NOT_CALL_THE_NODE.has(tool.name),
                `${tool.name} put NOTHING on the wire for any of its ${params.length} declared parameter(s). `
                + 'That is not an unmeasurable tool, it is a dead one: the catalog and the handler are '
                + 'reading different parameter names, so every call the catalog permits is refused before '
                + 'the handler runs. Fix the names, or add the tool to DOES_NOT_CALL_THE_NODE with the '
                + 'reason it legitimately never reaches the node.').toBe(true);
        });
    }

    it('reports the whole set in one place when anything is dropped', () => {
        expect(gaps, gaps.join('\n')).toEqual([]);
    });
});

/**
 * FORWARDED IS NOT THE SAME AS ARRIVING AT THE RIGHT DOOR. The probe above proves a value leaves the
 * process; it cannot tell a redeploy sent to the redeploy route from one sent to the install route,
 * which answers 409 and reads neither flag. These cases name the route each parameter must reach, on
 * the CLI dispatch and on the connector's MCP registration, because both doors forward to HTTP and
 * both lost the same flags.
 */
describe('the redeploy, source and board-rules parameters reach the route that reads them', () => {
    const manifest = 'metadata:\n  name: probe-ext\n  version: 1.0.0\n';
    const cli = (name: string) => {
        const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
        if (!tool) throw new Error(`${name} is not on the CLI dispatch`);
        return tool as unknown as { handler: (ctx: never, input: JsonObject) => Promise<unknown> };
    };

    /** The connector's MCP tools, registered against a fake server and a recording client. */
    // Every connector tool, wherever it lives: a module of its own, or its CLI dispatch definition
    // (dispatch-tools.ts) since 2026-10-05. The module argument names where the tool used to live.
    function connectorTools(_module: unknown, sent: Sent[]) {
        const tools = new Map<string, { shape: Record<string, unknown>; handler: (args: Record<string, unknown>) => Promise<{ isError?: boolean }> }>();
        const mcp = {
            registerTool: (...args: unknown[]) => {
                const shape = ((args[1] as { inputSchema?: Record<string, unknown> } | undefined)?.inputSchema ?? {}) as Record<string, unknown>;
                tools.set(args[0] as string, { shape, handler: args[args.length - 1] as never });
            },
        };
        const client = recordingClient(sent);
        const agent = { client, agent: 'probe', owner: 'prober', config: { node_url: 'http://node.test' } };
        registerAllTools(mcp as never, { resolve: () => agent, list: () => [agent], size: () => 1 } as never);
        return tools;
    }

    it('CLI aimeat_extension_install update:true redeploys through PUT /v1/extensions/:name', async () => {
        const run = await record(cli('aimeat_extension_install'), { manifest, scripts: { a: 'x' }, update: true } as never);
        expect(run.refused, wire(run.sent)).toBe(false);
        expect(run.sent[0]?.method).toBe('PUT');
        expect(run.sent[0]?.path).toBe('/v1/extensions/probe-ext');
        expect(run.sent[0]?.body).toEqual({ manifest, scripts: { a: 'x' } });
    });

    it('CLI aimeat_extension_install activate:true activates what it installed', async () => {
        const run = await record(cli('aimeat_extension_install'), { manifest, scripts: { a: 'x' }, activate: true } as never);
        expect(wire(run.sent)).toContain('POST /v1/extensions ');
        expect(wire(run.sent)).toContain('POST /v1/extensions/probe-ext/activate');
    });

    it('CLI aimeat_extension_install with no manifest asks for an upload URL that carries both flags', async () => {
        const run = await record(cli('aimeat_extension_install'), { update: true, activate: true } as never);
        expect(run.sent).toEqual([{ method: 'POST', path: '/v1/extensions', body: { mode: 'presigned', update: true, activate: true } }]);
    });

    it('CLI aimeat_extension_get include_source reads the scripts behind the installer check', async () => {
        const run = await record(cli('aimeat_extension_get'), { name: 'probe-ext', include_source: true } as never);
        expect(run.sent.map(s => `${s.method} ${s.path}`)).toEqual(['GET /v1/extensions/probe-ext?full=true&source=true']);
    });

    it('CLI aimeat_extension_get script and offset read one script', async () => {
        const run = await record(cli('aimeat_extension_get'), { name: 'probe-ext', script: 'a b.js', offset: 500 } as never);
        expect(run.sent.map(s => `${s.method} ${s.path}`)).toEqual(['GET /v1/extensions/probe-ext?full=true&source=true&script=a%20b.js&offset=500']);
    });

    it('CLI aimeat_cortex_install update:true redeploys through PUT /v1/cortex/:name', async () => {
        const run = await record(cli('aimeat_cortex_install'), { manifest, libs: { 'a.js': 'x' }, update: true } as never);
        expect(run.refused, wire(run.sent)).toBe(false);
        expect(run.sent).toEqual([{ method: 'PUT', path: '/v1/cortex/probe-ext', body: { manifest, libs: { 'a.js': 'x' } } }]);
    });

    it('CLI aimeat_board_create sends the board rules, and aimeat_board_rules_set changes them', async () => {
        const rules = { default_ttl_hours: 8760, posting: 'anyone' };
        const made = await record(cli('aimeat_board_create'), { name: 'b', visibility: 'public', rules } as never);
        expect((made.sent[0]?.body as JsonObject | undefined)?.rules).toEqual(rules);
        const set = await record(cli('aimeat_board_rules_set'), { board_id: 'board-1', rules } as never);
        expect(set.sent).toEqual([{ method: 'PATCH', path: '/v1/boards/board-1/rules', body: { rules } }]);
    });

    it('connector MCP aimeat_extension_install declares and routes update, activate and upload mode', async () => {
        const sent: Sent[] = [];
        const tools = connectorTools('extensions', sent);
        const install = tools.get('aimeat_extension_install')!;
        // agent_name only picks which registered agent makes the call, as on every connector tool.
        expect(Object.keys(install.shape).filter(k => k !== 'agent_name').sort()).toEqual(['activate', 'manifest', 'scripts', 'update']);
        await install.handler({ manifest, scripts: { a: 'x' }, update: true, activate: true });
        expect(wire(sent)).toContain('PUT /v1/extensions/probe-ext');
        expect(wire(sent)).toContain('POST /v1/extensions/probe-ext/activate');
        sent.length = 0;
        await install.handler({});
        expect(sent).toEqual([{ method: 'POST', path: '/v1/extensions', body: { mode: 'presigned' } }]);

        const get = tools.get('aimeat_extension_get')!;
        expect(Object.keys(get.shape)).toContain('include_source');
        sent.length = 0;
        await get.handler({ name: 'probe-ext', include_source: true });
        expect(sent.map(s => s.path)).toEqual(['/v1/extensions/probe-ext?full=true&source=true']);
    });

    // The connector's restore declared `owner_scope` and dropped it, so an owner-scoped restore went out
    // as a plain one and reached only the caller's own bin: the node's tool and the CLI both send it.
    it('connector MCP aimeat_memory_restore sends owner_scope, as the node tool and the CLI do', async () => {
        const sent: Sent[] = [];
        const tools = connectorTools('core', sent);
        const restore = tools.get('aimeat_memory_restore')!;
        expect(Object.keys(restore.shape)).toContain('owner_scope');
        await restore.handler({ key: 'notes.one', owner_scope: true });
        expect(sent.map(s => `${s.method} ${s.path}`)).toEqual(['POST /v1/memory/notes.one/restore?owner_scope=true']);
        sent.length = 0;
        await restore.handler({ key: 'notes.one' });
        expect(sent.map(s => `${s.method} ${s.path}`)).toEqual(['POST /v1/memory/notes.one/restore']);
        const viaCli = await record(cli('aimeat_memory_restore'), { key: 'notes.one', owner_scope: true } as never);
        expect(viaCli.sent.map(s => `${s.method} ${s.path}`)).toEqual(['POST /v1/memory/notes.one/restore?owner_scope=true']);
        // `preview` reads the deleted record and sends no restore, on both.
        sent.length = 0;
        await restore.handler({ key: 'notes.one', preview: true, owner_scope: true });
        const look = await record(cli('aimeat_memory_restore'), { key: 'notes.one', preview: true, owner_scope: true } as never);
        for (const calls of [sent, look.sent]) expect(calls.map(s => `${s.method} ${s.path}`)).toEqual(['GET /v1/memory/deleted/notes.one?owner_scope=true']);
    });

    // aimeat_classification refuses a field its action does not read, so the generic probe above
    // (which holds `action` at its last enum value, scan) measures only keys, prefix and key. Every
    // other field is measured here, action by action, on the CLI dispatch and on the connector MCP,
    // with the REST name each one must arrive under.
    it('aimeat_classification sends every field of every action to its /v1/classification route, on both connector interfaces', async () => {
        const target = { kind: 'row', key: 'k1', organism_id: 'org-1', ws: 'ws-1', space: 'sp', row_id: 'r1' };
        const cases: [JsonObject, Sent][] = [
            [{ action: 'get', ...target }, { method: 'GET', path: '/v1/classification/label?kind=row&key=k1&organism_id=org-1&ws=ws-1&space=sp&row_id=r1' }],
            [{ action: 'set', ...target, label: 'confidential', justification: 'j', human_said: 'h', confidence: 0.5, reason: 'r' },
                { method: 'PUT', path: '/v1/classification/label', body: { ...target, label: 'confidential', justification: 'j', confidence: 0.5, reason: 'r', humanSaid: 'h' } }],
            [{ action: 'review', ...target, decision: 'accept', justification: 'j', human_said: 'h' },
                { method: 'POST', path: '/v1/classification/label/review', body: { ...target, decision: 'accept', justification: 'j', humanSaid: 'h' } }],
            [{ action: 'policy_get', level: 'organism', organism_id: 'org-1' }, { method: 'GET', path: '/v1/classification/policy?level=organism&organism_id=org-1' }],
            [{ action: 'policy_set', level: 'organism', organism_id: 'org-1', policy: { enabled: true }, human_said: 'h' },
                { method: 'PUT', path: '/v1/classification/policy', body: { level: 'organism', organism_id: 'org-1', policy: { enabled: true }, humanSaid: 'h' } }],
            [{ action: 'audit', level: 'organism', organism_id: 'org-1', since: '2026-09-01T00:00:00Z', audit_action: 'refused', limit: 7 },
                { method: 'GET', path: '/v1/classification/audit?level=organism&organism_id=org-1&since=2026-09-01T00%3A00%3A00Z&action=refused&limit=7' }],
            [{ action: 'scan', keys: ['a', 'b'], prefix: 'notes.' }, { method: 'POST', path: '/v1/classification/scan', body: { keys: ['a', 'b'], prefix: 'notes.' } }],
            [{ action: 'scan', key: 'a' }, { method: 'POST', path: '/v1/classification/scan', body: { keys: ['a'] } }],
        ];
        const sent: Sent[] = [];
        const tool = connectorTools('classification', sent).get('aimeat_classification')!;
        for (const [input, expected] of cases) {
            const viaCli = await record(cli('aimeat_classification'), input);
            expect(viaCli.sent, `CLI ${JSON.stringify(input)}`).toEqual([expected]);
            sent.length = 0;
            await tool.handler(input);
            expect(sent, `connector ${JSON.stringify(input)}`).toEqual([expected]);
        }

        // A field its action does not read is refused before anything is sent, on both.
        const foreign = await record(cli('aimeat_classification'), { action: 'scan', keys: ['a'], label: 'public' } as never);
        expect(foreign.refused).toBe(true);
        expect(foreign.sent).toEqual([]);
        sent.length = 0;
        const refused = await tool.handler({ action: 'get', key: 'a', level: 'owner' });
        expect(refused.isError).toBe(true);
        expect(sent).toEqual([]);
    });

    // Until 2026-10-12 thirty agent tools had a handler on the connector MCP only, so /local/call
    // answered UNKNOWN_TOOL for them. One tool from each of the six groups, with the route it must
    // reach and the body it must carry, on the CLI dispatch and on the connector MCP.
    it('one tool from each group that joined the CLI dispatch reaches its route on both connector interfaces', async () => {
        const cases: [string, JsonObject, Sent][] = [
            ['aimeat_contact_add', { name: 'Anna', email: 'anna@example.fi', tags: ['client'] },
                { method: 'POST', path: '/v1/contacts', body: { name: 'Anna', email: 'anna@example.fi', tags: ['client'] } }],
            ['aimeat_company_front_page', { company_id: 'co-1', kind: 'app', target: 'me/shop.html' },
                { method: 'PUT', path: '/v1/companies/co-1/front-page', body: { kind: 'app', target: 'me/shop.html' } }],
            ['aimeat_commerce_beneficiary_release', { tracking_code: 'trk-1', beneficiary: 'bob@node' },
                { method: 'POST', path: '/v1/commerce/beneficiary/release', body: { tracking_code: 'trk-1', beneficiary: 'bob@node' } }],
            ['aimeat_commerce_beneficiary_paid_outside', { tracking_code: 'trk-1', beneficiary: 'bob@node', reference: 'RF18 5390' },
                { method: 'POST', path: '/v1/commerce/beneficiary/paid-outside', body: { tracking_code: 'trk-1', beneficiary: 'bob@node', reference: 'RF18 5390' } }],
            ['aimeat_commerce_beneficiary_paid_outside', { tracking_code: 'trk-1', contest: true, provider: 'alice@node', reason: 'no money' },
                { method: 'POST', path: '/v1/commerce/beneficiary/paid-outside/contest', body: { tracking_code: 'trk-1', provider: 'alice@node', reason: 'no money' } }],
            ['aimeat_exchange_work', { offering_id: 'off-1', input: { q: 'x' }, note: 'n' },
                { method: 'POST', path: '/v1/exchange/work', body: { offering_id: 'off-1', input: { q: 'x' }, note: 'n' } }],
            ['aimeat_organism_invite_email', { organism_id: 'org-1', email: 'new@example.fi', org_role: 'admin', expires_in_days: 3 },
                { method: 'POST', path: '/v1/organisms/org-1/invitations/email', body: { email: 'new@example.fi', orgRole: 'admin', expiresInDays: 3 } }],
            ['aimeat_notify', { title: 'Done', body: 'The report is ready', link: '/profile' },
                { method: 'POST', path: '/v1/notifications', body: { title: 'Done', body: 'The report is ready', link: '/profile' } }],
        ];
        const sent: Sent[] = [];
        const tools = connectorTools('dispatch', sent);
        // JSON, as the request leaves the process: a field given no value is not sent.
        const onWire = (list: Sent[]) => JSON.parse(JSON.stringify(list)) as Sent[];
        for (const [name, input, expected] of cases) {
            const viaCli = await record(cli(name), input);
            expect(viaCli.refused, `CLI ${name}`).toBe(false);
            expect(onWire(viaCli.sent), `CLI ${name}`).toEqual([expected]);
            const tool = tools.get(name);
            expect(tool, `${name} is registered on the connector MCP`).toBeDefined();
            sent.length = 0;
            await tool!.handler(input);
            expect(onWire(sent), `connector ${name}`).toEqual([expected]);
        }

        // A decision outside the three routes is refused before anything is sent.
        const odd = await record(cli('aimeat_exchange_proposal_decide'), { proposal_id: 'p-1', decision: '../../admin' } as never);
        expect(odd.refused).toBe(true);
        expect(odd.sent).toEqual([]);
    });

    it('connector MCP aimeat_board_create declares rules, and aimeat_board_rules_set exists', async () => {
        const sent: Sent[] = [];
        const tools = connectorTools('boards', sent);
        const rules = { default_ttl_hours: 8760 };
        expect(Object.keys(tools.get('aimeat_board_create')!.shape)).toContain('rules');
        await tools.get('aimeat_board_create')!.handler({ name: 'b', visibility: 'public', rules });
        expect((sent[0]?.body as JsonObject | undefined)?.rules).toEqual(rules);
        const setRules = tools.get('aimeat_board_rules_set');
        expect(setRules, 'aimeat_board_rules_set is registered on the connector').toBeDefined();
        sent.length = 0;
        await setRules!.handler({ board_id: 'board-1', rules });
        expect(sent).toEqual([{ method: 'PATCH', path: '/v1/boards/board-1/rules', body: { rules } }]);
    });
});
