/**
 * @file src/services/node-admin/siem-export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's security events, pushed to the organisation's own monitoring (team setup
 *   T10): as syslog lines (RFC 5424 over UDP or TCP) to `siem.syslog` and as OTLP log records (JSON
 *   over HTTP) to `siem.otlp_url`. A SOC watches a node the way it watches its other systems, and a
 *   Wazuh manager reads the syslog stream with the decoder in docs/operations/siem-wazuh.md.
 *
 *   WHAT GOES OUT, by kind (`siem.events`, comma-separated):
 *   - `refusal`: every request the node turned away at the door (services/security/auth-audit.ts), the same
 *     fields as the refusal log line: never the credential, only a short digest of it.
 *   - `operator`: an operator's act on the node or on a person's data (services/operator/access-audit.ts).
 *   - `incident`: a security incident opened (services/security-incident.ts).
 *   - `team`: a team's approval gate held an AI's delete, send or payment, and a lead decided it
 *     (services/team/action-gate.ts and the approval route).
 *   - `trail`: every MCP tool call and authenticated REST change (middleware/trail-recorder.ts). Off
 *     by default: it is the busiest stream and carries every person's activity.
 *   - `gateway`: every call this node passed on to an attached MCP server, and every one it stopped
 *     (services/mcp-client/invoke.ts): the account, the caller, the server's short name and the tool,
 *     the outcome and its code, for a call the classification stopped or let go the label and the
 *     rule ids, and `unchecked` for a call the rules had no time left to read. Never an argument, an answer, a digest, an address or a credential. Off by default,
 *     as the trail is: it goes out only when the operator names it.
 *   - `agent`: an agent was created, approved, had its permissions changed, was stopped, started or
 *     deleted (services/agent/lifecycle-events.ts): the agent, its account, who did it and the
 *     permission words. Never a description, a key, an address or anything the agent stored. Sent
 *     with the default kinds, and not sent when the operator names the kinds without it.
 *   - `stop`: agents were stopped or started on a reach wider than one agent, or a drill ran
 *     (services/agent/stop-all.ts): the act (stop, start, dry_run, drill, drill_end), the reach (own,
 *     place, node), who, the place's id, how many agents, and the incident record that reports it.
 *   - `finding`: the usage watch recorded a finding, or an operator confirmed, dismissed or corrected
 *     one (services/usage-watch/): its rule, class, severity, mode, the caller, the account, the
 *     shortened source, the plain reason with its numbers, and its MITRE ATT&CK, ATLAS and OWASP LLM
 *     ids. Never an evidence line. Sent with the default kinds, and only while the watch's part
 *     `export` runs.
 *   No record content and no value ever goes out: names, codes, routes, counts and ids.
 *
 *   THE SHAPE (`security.siem_format`): the node's own JSON (default), OCSF 1.9.0, ECS 9.4.0 or a CEF
 *   line (siem-formats.ts); the syslog header and the OTLP attributes stay the same in every shape.
 *
 *   - `ops`: how the node runs, for a monitoring that also watches operations: the node's state, a
 *     failed workflow run, the AI budget, a hook gate and a custom domain's certificate
 *     (services/node-admin/ops-events.ts). Sent only to a target that names it.
 *
 *   THE TRANSPORTS: syslog, OTLP/HTTP, and an HTTPS webhook (`security.siem_webhook_url`): a JSON
 *   batch a second, `{node, format, events}`, signed like an agent's webhook with HMAC-SHA256 of the
 *   body under `security.siem_webhook_secret` (X-AIMEAT-Signature).
 *
 *   A BROKEN EXPORT IS SAID (H2). A transport that fails tells the listeners of onSiemFailure once in
 *   ten minutes; the usage watch records it as a finding, so the operator sees on the Security page
 *   that the monitoring stopped receiving.
 *
 *   SEVERAL TARGETS. The three settings above are one target each. The operator's list of targets
 *   (event-targets/store.ts) adds more: each with its own transport, address, shape, kinds and
 *   secret. Every target goes through one sender (event-targets/sender.ts), so the settings' targets
 *   and the listed ones behave alike.
 *
 *   NEVER IN THE WAY. An event is handed to each target and the caller goes on: a collector that is
 *   down, slow or unreachable never costs anyone a refusal, a delay or an error. UDP sends and
 *   forgets. Every other transport keeps a queue per target in this process's memory and tries a
 *   failed send again (the sender's header has the numbers), so a receiver's pause loses nothing
 *   until the queue is full.
 *
 *   Settings are read on every event, so an operator changes the target on the Config page without
 *   a restart; the list of targets is read again every five seconds.
 * @structure SiemKind · SiemEvent · configureSiem · setListedTargets · siemEmit · siemSendsKind · siemStatus ·
 *   eventTargetsStatus · sendTestEvent · sendActToFormerTarget · siemFormatNow · onSiemFailure · flushSiem · syslogLine · otlpBody · webhookBody
 * @usage
 *   configureSiem(config);                                  // once, at boot
 *   siemEmit('refusal', { status: 401, code: 'AUTH_REQUIRED', path: '/v1/memory' });
 * @version-history
 *   2026-12-23 — The status and the target list show a settings target's address without its path and
 *     query (security review portion 50).
 *   2026-12-23 — A text field of an event is cut to FIELD_MAX characters, so every event fits its transport
 *     (F-4e159f2ed2), and a failure is told with the target's name and its scheme, host and port in
 *     place of the whole address (security review portion 45).
 *   v1.4.1 — 2026-12-19 — A target that is switched off loses its queue and its connection at once; its
 *     queued events were still tried again after the switch.
 *   v1.4.0 — 2026-12-19 — The operator's list of targets beside the three settings, each with its own
 *     kinds; a queue and a retry per target, syslog over TLS and the kind `ops`. The transports moved
 *     to event-targets/sender.ts and the lines and bodies to siem-wire.ts
 *     (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 *   v1.3.0 — 2026-12-17 — The kind `finding` (the usage watch), the shapes OCSF, ECS and CEF
 *     (security.siem_format), the HTTPS webhook transport, and onSiemFailure for a broken export
 *     (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, F1, F2, F3, H2).
 *   v1.2.0 — 2026-12-05 — The kind `agent`: the life of an agent, sent with the default kinds; siemEmit
 *     answers whether the event was handed to a transport, so the caller can say when the last one
 *     went out (wish-agentit-n-kyviin-tunnistuspalveluun-ja-siemiin).
 *   v1.2.0 — 2026-12-05 — The kind `stop`: a stop-all, its start and a drill, on every reach
 *     (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 *   v1.1.0 — 2026-12-05 — The kind `gateway`: the calls passed on to attached MCP servers and the
 *     stopped ones, read from the usage stream; sent only when named
 *     (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 *   v1.0.0 — 2026-11-15 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T10).
 */
import { hostname } from 'node:os';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { onUsageRecorded } from '../usage/usage-buffer.js';
import type { UsageCallRecord } from '../../storage/interface.js';
import { siemFormatOf, type SiemFormat } from './siem-formats.js';
import { enabledKinds, type SiemEvent, type SiemKind } from './siem-wire.js';
import {
    endpointOf, enqueue, flushTargets, forgetTargetsExcept, onTargetFailure, quietTarget, sendNow, shownAddress, targetStatus,
    type SendTarget, type TargetStatus, type TargetType,
} from './event-targets/sender.js';

export { enabledKinds, otlpBody, syslogLine, webhookBody, SIEM_KINDS, isSiemKind, type SiemEvent, type SiemKind } from './siem-wire.js';

type SiemConfig = Pick<AimeatConfig, 'nodeId' | 'siemSyslog' | 'siemOtlpUrl' | 'siemEvents'> &
    Partial<Pick<AimeatConfig, 'siemFormat' | 'siemWebhookUrl' | 'siemWebhookSecret'>>;

export type SiemTransport = TargetType;
type FailureListener = (f: { transport: SiemTransport; name: string; endpoint: string; error: string }) => void;

/**
 * Be told when a target fails: when it starts to, and at most once in ten minutes while it goes on (H2).
 * The target is its name with scheme, host and port: the path or query of an address can hold a
 * credential. Answers the detach.
 */
export function onSiemFailure(listener: FailureListener): () => void {
    return onTargetFailure(f => listener({ transport: f.transport, name: f.name, endpoint: endpointOf(f.target), error: f.error }));
}

const formatNow = (): SiemFormat => siemFormatOf(bound?.siemFormat);

/** The shape the settings' targets send in now (security.siem_format), for a caller that shows a line as it goes out. */
export function siemFormatNow(): SiemFormat {
    return formatNow();
}

// process-local: nothing; every process binds the same config at boot and sends its own events.
let bound: SiemConfig | null = null;

// process-local: nothing; each process listens to its own usage stream, which holds its own calls.
let offTrail: (() => void) | null = null;

/** One target of the operator's list as the exporter needs it. */
export interface ListedTarget { send: SendTarget; kinds: readonly string[]; enabled: boolean }
// process-local: the operator's list of targets as this process last read it (event-targets/store.ts refreshes it).
let listed: Array<ListedTarget & { kindSet: Set<SiemKind> }> = [];

/** The ids the three settings' targets have in the sender and in every status. */
export const SETTINGS_TARGET_IDS = { syslog: 'settings:syslog', otlp: 'settings:otlp', webhook: 'settings:webhook' } as const;

/** The targets the three settings name now, each in the settings' one shape. */
function settingsTargets(cfg: SiemConfig): SendTarget[] {
    const out: SendTarget[] = [];
    const format = siemFormatOf(cfg.siemFormat);
    const syslog = cfg.siemSyslog?.trim();
    const otlp = cfg.siemOtlpUrl?.trim();
    const hook = cfg.siemWebhookUrl?.trim();
    if (syslog) out.push({ id: SETTINGS_TARGET_IDS.syslog, name: 'security.siem_syslog', type: 'syslog', address: syslog, format });
    if (otlp) out.push({ id: SETTINGS_TARGET_IDS.otlp, name: 'security.siem_otlp_url', type: 'otlp', address: otlp, format });
    if (hook) {
        const secret = cfg.siemWebhookSecret?.trim();
        out.push({ id: SETTINGS_TARGET_IDS.webhook, name: 'security.siem_webhook_url', type: 'webhook', address: hook, format, ...(secret ? { secret } : {}) });
    }
    return out;
}

function forgetGone(): void {
    const ids = new Set<string>(listed.map(l => l.send.id));
    if (bound) for (const t of settingsTargets(bound)) ids.add(t.id);
    forgetTargetsExcept(ids);
    // A target that is switched off keeps its counts and loses what its queue held, its retry and
    // its connection, so nothing more reaches a target an operator switched off.
    for (const l of listed) if (!l.enabled) quietTarget(l.send.id);
}

/**
 * Bind the node's settings; the exporter reads them on every event. The trail is read from the
 * usage stream every measured call is written to (services/usage/usage-buffer.ts), so every
 * surface's calls go out without a line in each.
 */
export function configureSiem(config: SiemConfig): void {
    bound = config;
    forgetGone();
    offTrail?.();
    offTrail = onUsageRecorded(call => {
        siemEmit('trail', {
            account: call.ownerGhii, actor: call.actorGaii, actor_kind: call.actorKind, surface: call.surface,
            call: call.coordinate, outcome: call.outcome, ...(call.reason ? { reason: call.reason } : {}),
            ...(call.counterpartyGhii ? { counterparty: call.counterpartyGhii } : {}), duration_ms: call.durationMs,
        });
        if (call.surface === 'mcp-remote') siemEmit('gateway', gatewayFields(call));
    });
}

/**
 * The operator's list of targets, as event-targets/store.ts read it: it replaces the list this
 * process held. A target that left the list loses its queue and its connection.
 */
export function setListedTargets(targets: readonly ListedTarget[]): void {
    listed = targets.map(t => ({ ...t, kindSet: enabledKinds(t.kinds) }));
    forgetGone();
}

/**
 * What goes out of one call the node passed on to an attached MCP server, or stopped: names and codes.
 * `call` is `<server's short name>/<tool>`. The label and the rule ids are the classification's own
 * names; the row's digests and its sentence for the owner stay on the node.
 */
function gatewayFields(call: UsageCallRecord): Record<string, unknown> {
    const label = typeof call.meta?.label === 'string' ? call.meta.label : '';
    const rules = Array.isArray(call.meta?.rules) ? call.meta.rules.filter((r): r is string => typeof r === 'string').slice(0, 10) : [];
    return {
        account: call.ownerGhii, actor: call.actorGaii, actor_kind: call.actorKind, call: call.coordinate,
        outcome: call.outcome, ...(call.reason ? { reason: call.reason } : {}),
        ...(label ? { label } : {}), ...(rules.length ? { rules: rules.join(',') } : {}),
        // The classification rules ran out of their time for the minute, so the call went unchecked.
        ...(call.meta?.unchecked === true ? { unchecked: true } : {}), duration_ms: call.durationMs,
    };
}

// process-local: nothing; each process warns once in its own log.
let warnedEmit = false;

/**
 * The most characters of one text field. The shapes repeat a field up to three times, and a whole
 * event must fit one UDP datagram (65 507 bytes); names, codes and ordinary paths are far shorter.
 */
const FIELD_MAX = 1000;

function shortFields(fields: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' && v.length > FIELD_MAX ? `${v.slice(0, FIELD_MAX)}…` : v]));
}

/**
 * Send one event to whatever the operator configured. Never throws, never waits. `fields` are the
 * event's facts: a caller hands names, codes and ids, never a record value or a credential.
 * Answers the event when it was handed to a target, and null when nothing was sent (no target, or
 * no target takes the kind); a target that drops it later is not known here.
 */
export function siemEmit(kind: SiemKind, fields: Record<string, unknown>): SiemEvent | null {
    try {
        const cfg = bound;
        if (!cfg) return null;
        const fromSettings = settingsTargets(cfg);
        if (!fromSettings.length && !listed.length) return null;
        const event: SiemEvent = { kind, at: new Date().toISOString(), node: cfg.nodeId, fields: shortFields(fields) };
        let handed = false;
        if (fromSettings.length && enabledKinds(cfg.siemEvents).has(kind)) {
            for (const t of fromSettings) enqueue(t, event, cfg.nodeId);
            handed = true;
        }
        for (const l of listed) {
            if (!l.enabled || !l.kindSet.has(kind)) continue;
            enqueue(l.send, event, cfg.nodeId);
            handed = true;
        }
        return handed ? event : null;
    } catch (err) {
        if (!warnedEmit) { warnedEmit = true; logger.warn('siem: an event could not be sent', { kind, error: String(err) }); }
        return null;
    }
}

/** Whether any target takes this kind now: a target of the settings, or an enabled one of the list. */
export function siemSendsKind(kind: SiemKind): boolean {
    const cfg = bound;
    if (!cfg) return false;
    if (settingsTargets(cfg).length && enabledKinds(cfg.siemEvents).has(kind)) return true;
    return listed.some(l => l.enabled && l.kindSet.has(kind));
}

/** Whether any target is set at all, whatever its kinds. */
export function siemHasTarget(): boolean {
    return !!bound && (settingsTargets(bound).length > 0 || listed.some(l => l.enabled));
}

/** What waits and what fails across every target this process sends to. */
function queuesNow(): { queued: number; failing: string[]; listed_targets: number } {
    const rows = eventTargetsStatus();
    return {
        queued: rows.reduce((n, r) => n + r.status.queued, 0),
        failing: rows.filter(r => r.status.fails > 0).map(r => r.name),
        listed_targets: rows.filter(r => r.source === 'list').length,
    };
}

const NO_STATUS: TargetStatus = { queued: 0, sent: 0, dropped: 0, fails: 0, last_ok_at: null, last_error: null, last_error_at: null, next_try_at: null };

/** For the operator's Security page and a test: where the settings' events go and how many went. */
export function siemStatus(): {
    syslog: string | null; otlp_url: string | null; webhook_url: string | null; webhook_signed: boolean;
    format: SiemFormat; events: SiemKind[]; sent: { syslog: number; otlp: number; webhook: number; dropped: number };
    /** Events that wait in the queues of every target, the listed ones included, and the targets that fail now. */
    queued: number; failing: string[]; listed_targets: number;
} {
    const of = (id: string) => targetStatus(id) ?? NO_STATUS;
    const s = of(SETTINGS_TARGET_IDS.syslog); const o = of(SETTINGS_TARGET_IDS.otlp); const w = of(SETTINGS_TARGET_IDS.webhook);
    return {
        // Shown by the receiver: the path or the query can hold a credential. The Config page has the whole address.
        syslog: bound?.siemSyslog?.trim() || null, otlp_url: shownAddress(bound?.siemOtlpUrl?.trim() ?? '') || null,
        webhook_url: shownAddress(bound?.siemWebhookUrl?.trim() ?? '') || null, webhook_signed: !!bound?.siemWebhookSecret?.trim(),
        format: formatNow(), events: [...enabledKinds(bound?.siemEvents)],
        sent: { syslog: s.sent, otlp: o.sent, webhook: w.sent, dropped: s.dropped + o.dropped + w.dropped },
        ...queuesNow(),
    };
}

export interface EventTargetStatusRow {
    id: string; name: string;
    /** `settings`: one of the three settings, changed on the Config page. `list`: the operator's list. */
    source: 'settings' | 'list';
    /** A `list` target's whole address; a `settings` target's by its receiver (shownAddress). */
    type: TargetType; address: string; format: SiemFormat; kinds: SiemKind[]; enabled: boolean;
    /** What this process has sent to it since it started. Each node process counts its own. */
    status: TargetStatus;
}

/** Every target the node sends to now, the settings' and the listed, with what this process did. */
export function eventTargetsStatus(): EventTargetStatusRow[] {
    const cfg = bound;
    if (!cfg) return [];
    const settingsKinds = [...enabledKinds(cfg.siemEvents)];
    return [
        ...settingsTargets(cfg).map(t => ({ id: t.id, name: t.name, source: 'settings' as const, type: t.type, address: shownAddress(t.address), format: t.format, kinds: settingsKinds, enabled: true, status: targetStatus(t.id) ?? NO_STATUS })),
        ...listed.map(l => ({ id: l.send.id, name: l.send.name, source: 'list' as const, type: l.send.type, address: l.send.address, format: l.send.format, kinds: [...l.kindSet], enabled: l.enabled, status: targetStatus(l.send.id) ?? NO_STATUS })),
    ];
}

/**
 * Send one test event to a target now, apart from its queue, and answer whether the receiver took
 * it. The event is of the kind `operator` with the act `event_target.test`, so a rule that reads
 * operator acts shows it. `by` is who asked.
 */
export async function sendTestEvent(target: SendTarget, by: string): Promise<{ ok: boolean; confirmed: boolean; error?: string }> {
    const node = bound?.nodeId ?? hostname();
    const event: SiemEvent = { kind: 'operator', at: new Date().toISOString(), node, fields: { operator: by, actor: by, act: 'event_target.test', target: target.name, note: 'A test event. Nothing happened.' } };
    return sendNow(target, event, node);
}

/**
 * Send one operator act to a target that the change just took off the list, or moved to another
 * address: its receiver is told that the events stop. Apart from the queue, which is gone. Never throws.
 */
export async function sendActToFormerTarget(target: SendTarget, fields: Record<string, unknown>): Promise<void> {
    const node = bound?.nodeId ?? hostname();
    const r = await sendNow(target, { kind: 'operator', at: new Date().toISOString(), node, fields: shortFields(fields) }, node);
    if (!r.ok) logger.warn('siem: the former address of a target did not take the event about its change', { target: target.name, error: r.error });
}

/** The settings' target of one transport as the sender takes it, or null when its setting is empty. */
export function settingsTarget(type: TargetType): SendTarget | null {
    return bound ? settingsTargets(bound).find(t => t.type === type) ?? null : null;
}

/** Send what every queue holds now (a test, and a stopping node). */
export async function flushSiem(): Promise<void> {
    if (!bound) return;
    await flushTargets([...settingsTargets(bound), ...listed.map(l => l.send)], bound.nodeId);
}
