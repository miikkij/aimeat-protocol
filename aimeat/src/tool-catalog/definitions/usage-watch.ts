/**
 * @file src/tool-catalog/definitions/usage-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch for the operator's AI: where the watch stands and what it found, one
 *   finding with the acts it rests on, one caller's or network's timeline and a search
 *   (aimeat_admin_usage_watch), and a decision on a finding or the demo profile
 *   (aimeat_admin_usage_watch_decide). On all three surfaces: the node's MCP endpoint
 *   (src/mcp/admin-usage-watch.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-usage-watch.ts), over the routes in
 *   src/routes/admin/usage-watch.ts. One implementation: services/usage-watch/investigate.ts.
 * @structure usageWatchTools
 * @usage imported by tool-catalog/definitions.ts
 *   The steps: aimeat_admin_usage_watch_steps for the operator, aimeat_usage_watch_mine for the
 *   person a step holds (routes/admin/usage-watch-steps.ts, services/usage-watch/steps.ts).
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.2 — 2026-12-24 — aimeat_admin_usage_watch_steps says that a mail act refuses every way the
 *     account sends mail out (security review, item 49.4).
 *   v1.1.1 — 2026-12-23 — aimeat_admin_usage_watch_steps names STEPS_FULL and a stop that did not stop its agent
 *     (security review portion 49).
 *   v1.1.0 — 2026-12-17 — aimeat_admin_usage_watch_steps and aimeat_usage_watch_mine (slice 5).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const usageWatchTools = [
    {
        name: 'aimeat_admin_usage_watch',
        description: 'Operator-only. The usage watch: whether the node watches what its callers do and judges it as attacking, harmful, suspicious or harmless, and what it found. `view` picks the answer: "overview" (default; the mode, the parts that run, every rule in force with its kind 1 to 12, threshold, window and ATT&CK, ATLAS and OWASP tags, the open findings by severity, and the operator\'s corrections per rule), "findings" (findings most severe first, filtered by `status`, `class`, `min_severity`, `rule`, `kind`, `actor`, `source`, `days` and `limit`), "finding" (one finding by `id`, with the acts it rests on and the other callers and networks it links), "timeline" (one caller by `actor` or one network by `source`, or a search by `target`, `act`, `from` and `to`: the calls of the usage stream, the refusal log\'s lines and the findings that name them, newest first), "bundle" (one finding by `id` with its steps and timeline as one document the node signs; the answer gives the attestation id and the address that verifies it), "rules" (the rules in force; with `format` "sigma" as Sigma 2.1 YAML) or "stix" (the findings that name a network, confirmed by default or by `status`, as a STIX 2.1 bundle of indicators and ATT&CK patterns; never a person\'s account). A network is written as the node keeps it, for example 198.51.100.0/24; a whole address is cut to the node\'s precision. Each read is written to the operator\'s log. Before acting on a finding, read it and tell the person what it rests on in plain words. Returns an operator-role error for non-operators.',
        caller: 'operator', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Usage Watch', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            view: { type: 'string', enum: ['overview', 'findings', 'finding', 'timeline', 'bundle', 'rules', 'stix'], description: 'What to read. Left out: overview.' },
            id: { type: 'string', description: 'With view "finding" or "bundle": the finding id (uwf-...).' },
            status: { type: 'string', enum: ['open', 'confirmed', 'dismissed'], description: 'With view "findings" or "stix": only findings in this state (stix: confirmed or open).' },
            format: { type: 'string', enum: ['json', 'sigma'], description: 'With view "rules": json (default) or sigma.' },
            class: { type: 'string', enum: ['attack', 'malicious', 'suspicious', 'harmless'], description: 'With view "findings": only this class.' },
            min_severity: { type: 'string', enum: ['info', 'low', 'medium', 'high', 'critical'], description: 'With view "findings": this severity and above.' },
            rule: { type: 'string', description: 'With view "findings": one rule id.' },
            kind: { type: 'number', description: 'With view "findings": one kind of use, 1 to 12.' },
            actor: { type: 'string', description: 'With view "findings" or "timeline": a caller (a person, an agent or an app).' },
            source: { type: 'string', description: 'With view "findings" or "timeline": a network, such as 198.51.100.0/24, or an address.' },
            target: { type: 'string', description: 'With view "timeline": part of a path, an account or an id.' },
            act: { type: 'string', description: 'With view "timeline": part of a route or a tool name.' },
            from: { type: 'string', description: 'With view "timeline": the earliest time, ISO 8601.' },
            to: { type: 'string', description: 'With view "timeline": the latest time, ISO 8601.' },
            days: { type: 'number', description: 'With view "findings" or "stix": how many days back, at most the retention.' },
            limit: { type: 'number', description: 'How many rows, 1 to 1000.' },
        },
    },
    {
        name: 'aimeat_admin_usage_watch_decide',
        description: 'Operator-only. Decide a finding of the usage watch, or set the node up with the demo profile. `decision`: "correct" sets the finding\'s class as the operator judged it (`class`: attack, malicious, suspicious or harmless) and counts the correction for improving its rule; "confirm" opens an incident of the type usage_watch in the node\'s incident list, carrying the finding and its evidence until the incident is deleted; "dismiss" closes the finding as nothing to act on; "demo_profile" (no `id`) sets the watch to shadow mode with every part on, 14 days of retention, the known harmless sources, and addresses kept at /24 and /48, each setting written to the operator\'s log with its old and new value; "import_rule" (no `id`) reads a Sigma 2.1 rule from `sigma` (the detection document and its correlation) as one of the operator\'s own rules, and with `save` true adds it to usage_watch.custom_rules. Use "confirm", "dismiss", "demo_profile" or save a rule when the operator\'s request or your task covers it; otherwise say what changes and ask first. Returns NOT_FOUND for an unknown id, CONFLICT for a finding confirmed already, and an operator-role error for non-operators.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Decide a Usage Watch Finding', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            decision: { type: 'string', required: true, enum: ['correct', 'confirm', 'dismiss', 'demo_profile', 'import_rule'], description: 'What to do.' },
            id: { type: 'string', description: 'The finding id (uwf-...), for correct, confirm and dismiss.' },
            sigma: { type: 'string', description: 'With "import_rule": the Sigma rule\'s YAML.' },
            save: { type: 'boolean', description: 'With "import_rule": true adds it to the node\'s own rules; left out, the rule is only checked and shown.' },
            class: { type: 'string', enum: ['attack', 'malicious', 'suspicious', 'harmless'], description: 'With "correct": the class the operator judged.' },
            note: { type: 'string', description: 'Why, in the operator\'s words, at most 500 characters.' },
        },
    },
    {
        name: 'aimeat_admin_usage_watch_steps',
        description: 'Operator-only. The steps of the usage watch: what it does about a finding. A step is mark (noted for the operator, nothing changes for the caller), slow (each request from a network or an account waits first), block_action (one act refused to an account: an MCP tool name or `METHOD /path-prefix` in target.act; aimeat_mail_send or POST /v1/outbound/send refuses every mail the account sends out, whichever tool, route, app or schedule sends it, and never the node\'s own mail to a person about their account), block_source (a network\'s requests without a sign-in refused; signed-in people pass), stop_agent (one agent stopped; its owner can start it again) or suspend (an account and its agents may read and export their own data but not write, send or publish). No step deletes anything, and an operator\'s account is never a target. `action`: "list" (the steps, newest first, by `status`), "take" (it holds at once: the operator\'s own decision), "request" (an outside tool\'s request: it holds at once only when the step is one of usage_watch.auto_steps, and otherwise waits for approval), "approve" or "decline" a proposed step, "lift" a step that holds, "answer" a person\'s review request with `answer`. The person whose account a step holds is told what was done, why and until when, unless `defer_hours` holds the notice back (at most 168 hours). Take, approve or lift when the operator\'s request or your task covers it; otherwise say what changes for whom and ask first. Returns NOT_FOUND, CONFLICT for a step in another state, STEPS_FULL when every step in the record holds, the reason an agent was not stopped (the step then waits, with `problem`), INVALID_INPUT, and an operator-role error for non-operators.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Usage Watch Steps', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            action: { type: 'string', required: true, enum: ['list', 'take', 'request', 'approve', 'decline', 'lift', 'answer'], description: 'What to do.' },
            id: { type: 'string', description: 'The step id (uws-...), for approve, decline, lift and answer.' },
            status: { type: 'string', enum: ['proposed', 'active', 'lifted', 'declined', 'expired'], description: 'With "list": only steps in this state.' },
            kind: { type: 'string', enum: ['mark', 'slow', 'block_action', 'block_source', 'stop_agent', 'suspend'], description: 'With take or request: the step.' },
            target: { type: 'object', description: 'With take or request: what the step holds. { source } a network such as 198.51.100.0/24; { account } a person\'s account (alice@node); { actor } an agent; { act } for block_action.' },
            hours: { type: 'number', description: 'With take or request: how long it holds, 0 to 720; 0 holds until lifted. Left out: 24.' },
            delay_ms: { type: 'number', description: 'With take or request of slow: how long each request waits, 100 to 30000.' },
            reason: { type: 'string', description: 'With take or request: why, in plain words the person can read.' },
            finding: { type: 'string', description: 'With take or request: the finding the step answers (uwf-...).' },
            defer_hours: { type: 'number', description: 'With take, request or approve: hold the person\'s notice back this many hours, at most 168.' },
            answer: { type: 'string', description: 'With "answer": what was decided about the person\'s review request, in plain words.' },
        },
    },
    {
        name: 'aimeat_usage_watch_mine',
        description: 'The steps the node\'s usage watch took on your own account or your agents: what holds now and what held, why, and until when; what the watch recorded about your account (the findings, with their reason in plain words); and a request to have one looked at again. `action`: "list" (default) or "review" with `id` and `note` (in the person\'s own words why it should be looked at again; every operator hears of it). A step never keeps the person from reading and exporting their own data. Tell the person in plain words what holds and what they can still do. Only the account holder or their own agent; another account, an app or a visitor from another node is refused.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'My Usage Watch Steps', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'memory:read',
        surfaces: ['agent'],
        input: {
            action: { type: 'string', enum: ['list', 'review'], description: 'What to do. Left out: list.' },
            id: { type: 'string', description: 'With "review": the step id (uws-...).' },
            note: { type: 'string', description: 'With "review": why the step should be looked at again, in the person\'s own words.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
