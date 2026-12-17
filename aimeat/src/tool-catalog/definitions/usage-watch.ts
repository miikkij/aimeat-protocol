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
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const usageWatchTools = [
    {
        name: 'aimeat_admin_usage_watch',
        description: 'Operator-only. The usage watch: whether the node watches what its callers do and judges it as attacking, harmful, suspicious or harmless, and what it found. `view` picks the answer: "overview" (default; the mode, the parts that run, every rule in force with its kind 1 to 12, threshold, window and ATT&CK, ATLAS and OWASP tags, the open findings by severity, and the operator\'s corrections per rule), "findings" (findings most severe first, filtered by `status`, `class`, `min_severity`, `rule`, `kind`, `actor`, `source`, `days` and `limit`), "finding" (one finding by `id`, with the acts it rests on and the other callers and networks it links), or "timeline" (one caller by `actor` or one network by `source`, or a search by `target`, `act`, `from` and `to`: the calls of the usage stream, the refusal log\'s lines and the findings that name them, newest first). A network is written as the node keeps it, for example 198.51.100.0/24; a whole address is cut to the node\'s precision. Each read is written to the operator\'s log. Before acting on a finding, read it and tell the person what it rests on in plain words. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Usage Watch', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            view: { type: 'string', enum: ['overview', 'findings', 'finding', 'timeline'], description: 'What to read. Left out: overview.' },
            id: { type: 'string', description: 'With view "finding": the finding id (uwf-...).' },
            status: { type: 'string', enum: ['open', 'confirmed', 'dismissed'], description: 'With view "findings": only findings in this state.' },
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
            days: { type: 'number', description: 'With view "findings": how many days back, at most the retention.' },
            limit: { type: 'number', description: 'How many rows, 1 to 1000.' },
        },
    },
    {
        name: 'aimeat_admin_usage_watch_decide',
        description: 'Operator-only. Decide a finding of the usage watch, or set the node up with the demo profile. `decision`: "correct" sets the finding\'s class as the operator judged it (`class`: attack, malicious, suspicious or harmless) and counts the correction for improving its rule; "confirm" opens an incident of the type usage_watch in the node\'s incident list, carrying the finding and its evidence until the incident is deleted; "dismiss" closes the finding as nothing to act on; "demo_profile" (no `id`) sets the watch to shadow mode with every part on, 14 days of retention, the known harmless sources, and addresses kept at /24 and /48, each setting written to the operator\'s log with its old and new value. Ask the operator before "confirm", "dismiss" or "demo_profile", and say what changes. Returns NOT_FOUND for an unknown id, CONFLICT for a finding confirmed already, and an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Decide a Usage Watch Finding', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            decision: { type: 'string', required: true, enum: ['correct', 'confirm', 'dismiss', 'demo_profile'], description: 'What to do.' },
            id: { type: 'string', description: 'The finding id (uwf-...), for every decision but demo_profile.' },
            class: { type: 'string', enum: ['attack', 'malicious', 'suspicious', 'harmless'], description: 'With "correct": the class the operator judged.' },
            note: { type: 'string', description: 'Why, in the operator\'s words, at most 500 characters.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
