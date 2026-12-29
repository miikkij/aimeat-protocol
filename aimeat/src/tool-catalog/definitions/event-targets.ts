/**
 * @file src/tool-catalog/definitions/event-targets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's tools for the node's event targets (the outside systems the node
 *   sends its events to: a SIEM, a log system, a monitoring) and for the operator alerts (what the
 *   people who run the node are told by bell and by email). Five tools, each the same service the
 *   REST route calls (routes/admin/event-targets.ts).
 * @structure eventTargetTools
 * @version-history
 *   2026-12-29 — The operator alert ai_key_spent.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.1 — 2026-12-23 — `secret` says when it is given again (security review portion 45, F-ae54c9137a).
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const KINDS = ['refusal', 'operator', 'incident', 'team', 'trail', 'gateway', 'agent', 'stop', 'finding', 'ops'] as const;
const ALERTS = ['security_incident', 'usage_watch_finding', 'agents_stopped', 'export_failed', 'node_degraded', 'certificate_failed', 'hook_action_missing', 'job_failed', 'content_reported', 'ai_key_spent'] as const;
const CHANNELS = ['off', 'bell', 'email', 'digest'] as const;

export const eventTargetTools = [
    {
        name: 'aimeat_admin_event_targets',
        description: 'Operator-only. Where this node sends its events: every target, with its transport (syslog, otlp, webhook), address, the shape of each event (`format`), the kinds it takes (`takes`), whether it is on, whether it has a secret (never the secret), and what THIS process has sent, queued and dropped since it started (`status`: sent, queued, dropped, fails, last_error, next_try_at). `source` "settings" is one of the three settings security.siem_syslog, security.siem_otlp_url and security.siem_webhook_url, changed with aimeat_admin_config_set; `source` "list" is a target added with aimeat_admin_event_target_set. Also the kinds a target can take, the default kinds, the formats and the most targets the list holds. A node with several processes counts in each: ask again to see another process. Same data as GET /v1/admin/event-targets. Returns an operator-role error for non-operators.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Event Targets', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_event_target_set',
        description: 'Operator-only. Add an outside system this node sends its events to, or change one: a SIEM, a log system or a monitoring. Without `id` it adds (name, type and address are then required); with `id` it changes that target, and a field left out keeps its value. `type` syslog takes `address` udp://host:port, tcp://host:port or tls://host:port (TLS checks the receiver\'s certificate; give `ca` when the receiver has its own authority); otlp takes an OTLP/HTTP logs URL and sends `secret` in the request header `header` (Authorization by default); webhook takes an https:// URL and signs each batch with `secret` (X-AIMEAT-Signature: sha256= and the HMAC-SHA256 of the body). `format` is ecs by default (Elastic Common Schema, the shape Microservices Central sends too), or aimeat, ocsf or cef. `kinds` names the events it takes; empty takes refusal, operator, incident, team, agent, stop and finding, and trail, gateway and ops go only to a target that names them (ops: the node\'s state, a failed workflow run, the AI budget, a hook gate, a certificate, a scheduled job). The secret is kept encrypted on the node and never returned; `secret: ""` removes it. A target keeps up to 2000 events while its receiver is down and tries again by itself. Refused: a link-local address, a webhook over plain http, a secret over plain http to another machine, a name in use, an eleventh target. Test it afterwards with aimeat_admin_event_target_test. Same as POST /v1/admin/event-targets and PUT /v1/admin/event-targets/{id}.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Add or Change an Event Target', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', description: 'The target to change, as aimeat_admin_event_targets lists it. Leave out to add one.', zod: z.string().min(1).max(80) },
            name: { type: 'string', description: 'The target\'s name, 1 to 60 letters, digits, spaces, dots, hyphens or underscores. Required when adding.', zod: z.string().min(1).max(60) },
            type: { type: 'string', enum: ['syslog', 'otlp', 'webhook'], description: 'The transport. Required when adding; a target keeps its type.' },
            address: { type: 'string', description: 'syslog: udp://host:port, tcp://host:port or tls://host:port. otlp: a URL such as https://collector.example:4318/v1/logs. webhook: an https:// URL. Required when adding.', zod: z.string().min(1).max(2048) },
            format: { type: 'string', enum: ['aimeat', 'ocsf', 'ecs', 'cef'], description: 'The shape of each event. Default ecs.' },
            kinds: { type: 'array', description: `The kinds it takes, of ${KINDS.join(', ')}. Empty: every kind but trail, gateway and ops.`, zod: z.array(z.enum(KINDS)).max(KINDS.length) },
            enabled: { type: 'boolean', description: 'false switches the target off without removing it. Default true.' },
            secret: { type: 'string', description: 'otlp: the value of the header; give it again when `address` moves to another scheme, host or port, because the stored one is not sent to another receiver. webhook: the signing secret. Kept encrypted, never returned. An empty string removes it.', zod: z.string().max(4096) },
            header: { type: 'string', description: 'otlp: the request header that takes the secret, such as x-api-key. Default Authorization.', zod: z.string().max(64) },
            ca: { type: 'string', description: 'syslog over TLS: the PEM certificate of the receiver\'s own authority, used in place of the system\'s roots. An empty string removes it.', zod: z.string().max(20_000) },
        },
    },
    {
        name: 'aimeat_admin_event_target_delete',
        description: 'Operator-only. Take a target off the list of event targets. What its queue held is dropped, and nothing more is sent to it. A target of the settings (`source` "settings") is removed by emptying its setting with aimeat_admin_config_set. Same as DELETE /v1/admin/event-targets/{id}.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Delete an Event Target', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The target, as aimeat_admin_event_targets lists it.', zod: z.string().min(1).max(80) },
        },
    },
    {
        name: 'aimeat_admin_event_target_test',
        description: 'Operator-only. Send one test event to a target now and answer whether its receiver took it: `ok`, `confirmed` (false for syslog over UDP, which gives no answer: look for the event at the receiver) and `error` when nothing arrived (a status code or the system\'s own error, never the secret). The event is of the kind operator with the act event_target.test. Works for a target of the settings too (ids settings:syslog, settings:otlp, settings:webhook) and for a target that is switched off. Same as POST /v1/admin/event-targets/{id}/test.',
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Test an Event Target', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The target, as aimeat_admin_event_targets lists it.', zod: z.string().min(1).max(80) },
        },
    },
    {
        name: 'aimeat_admin_operator_alerts',
        description: `Operator-only. What the people who run this node are told when something needs them, and how. With no input it answers the alerts and the channel each has: ${ALERTS.join(', ')}; a channel is off, bell (a notification), email (a notification and an email at once) or digest (a notification and a place in one email a day). It also answers who gets the email (every operator with a verified address, and the further addresses in \`emails\`), whether this node sends mail, and what waits for the day's email. \`alerts\` changes channels, \`emails\` replaces the further addresses (at most 5, such as a SOC mailbox), and \`test\` sends one test alert: "bell" to your own account, "email" to every address the alerts go to. By default a security incident and the node's own state (its database, its mail transport) are mailed at once, a failed scheduled job is off, and the rest ring the bell. At most 10 immediate emails leave per alert in an hour; the rest go into the day's email. A person's own email settings are another thing and are not changed here. Same as GET and PUT /v1/admin/operator-alerts and POST /v1/admin/operator-alerts/test.`,
        caller: 'operator', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Operator Alerts', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            alerts: { type: 'object', description: `The channels to change: { "<alert>": "off" | "bell" | "email" | "digest" }. The alerts: ${ALERTS.join(', ')}.`, zod: z.partialRecord(z.enum(ALERTS), z.enum(CHANNELS)) },
            emails: { type: 'array', description: 'The further addresses the emailed alerts go to, beside the operators\' own: the whole list, at most 5. An empty list removes them.', zod: z.array(z.string().max(254)).max(5) },
            test: { type: 'string', enum: ['bell', 'email'], description: 'Send one test alert on this channel. Given alone, it changes nothing.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
