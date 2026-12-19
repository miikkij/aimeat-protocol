/**
 * @file src/services/node-admin/siem-wire.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one event of the node's security export is, and the bytes it leaves as: the
 *   kinds, the RFC 5424 line, the OTLP/HTTP logs body and the webhook body. Pure: no socket, no
 *   setting, no state. siem-export.ts decides what goes out and event-targets/sender.ts sends it;
 *   both read this module, so neither imports the other's half.
 *
 *   The kinds are described in siem-export.ts. `ops` is the one kind that is not about security: how
 *   the node runs (its state, a failed workflow run, the AI budget, a hook gate, a custom domain's
 *   certificate, a scheduled job). It leaves only for a target that names it.
 * @structure SiemKind · SIEM_KINDS · SiemEvent · enabledKinds · isSiemKind · syslogLine · otlpBody · webhookBody
 * @version-history
 *   v1.0.0 — 2026-12-19 — Moved out of siem-export.ts unchanged, with the kind `ops`
 *     (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { hostname } from 'node:os';
import { cefLine, formatEvent, type SiemFormat } from './siem-formats.js';

export const SIEM_KINDS = ['refusal', 'operator', 'incident', 'team', 'trail', 'gateway', 'agent', 'stop', 'finding', 'ops'] as const;
export type SiemKind = typeof SIEM_KINDS[number];
export interface SiemEvent { kind: SiemKind; at: string; node: string; fields: Record<string, unknown> }

export const isSiemKind = (v: unknown): v is SiemKind => typeof v === 'string' && (SIEM_KINDS as readonly string[]).includes(v);

/**
 * The kinds an empty list does not send. `trail` and `gateway` carry people's own calls; `ops` is
 * about how the node runs, which a security monitoring did not ask for.
 */
export const ONLY_WHEN_NAMED: ReadonlySet<SiemKind> = new Set(['trail', 'gateway', 'ops']);

/** The kinds a list of words chooses; `trail`, `gateway` and `ops` only when named. */
export function enabledKinds(raw: string | readonly string[] | undefined): Set<SiemKind> {
    const words = (Array.isArray(raw) ? raw as readonly string[] : String(raw ?? '').split(',')).map(w => w.trim().toLowerCase()).filter(Boolean);
    return new Set(words.length ? SIEM_KINDS.filter(k => words.includes(k)) : SIEM_KINDS.filter(k => !ONLY_WHEN_NAMED.has(k)));
}

// RFC 5424: facility 13 (log audit) for the security kinds, 16 (local0) for the trail and the
// operations kind; severity 4 (warning) for a refusal and an incident, 5 (notice) for an operator or
// team act and a call the node passed on or stopped, 6 (info) for the trail. A change in an agent's
// life is a notice too; 4 (warning) for a stop of agents and a drill, and for a finding of the usage
// watch. An operations event is a warning when it reports trouble and info when it reports a recovery.
const PRI: Record<Exclude<SiemKind, 'ops'>, number> = { refusal: 13 * 8 + 4, incident: 13 * 8 + 4, operator: 13 * 8 + 5, team: 13 * 8 + 5, trail: 16 * 8 + 6, gateway: 13 * 8 + 5, agent: 13 * 8 + 5, stop: 13 * 8 + 4, finding: 13 * 8 + 4 };
const SEVERITY: Record<Exclude<SiemKind, 'ops'>, [number, string]> = { refusal: [13, 'WARN'], incident: [17, 'ERROR'], operator: [10, 'INFO'], team: [10, 'INFO'], trail: [9, 'INFO'], gateway: [10, 'INFO'], agent: [10, 'INFO'], stop: [13, 'WARN'], finding: [13, 'WARN'] };

const opsOk = (e: SiemEvent): boolean => e.fields.state === 'ok';
const priOf = (e: SiemEvent): number => e.kind === 'ops' ? 16 * 8 + (opsOk(e) ? 6 : 4) : PRI[e.kind];
const severityOf = (e: SiemEvent): [number, string] => e.kind === 'ops' ? (opsOk(e) ? [9, 'INFO'] : [13, 'WARN']) : SEVERITY[e.kind];

/** The event's message in the chosen shape: the CEF line, or the JSON object as text. */
function messageOf(e: SiemEvent, format: SiemFormat): string {
    return format === 'cef' ? cefLine(e) : JSON.stringify(formatEvent(e, format));
}

/**
 * One RFC 5424 line: `<PRI>1 TIME HOST aimeat - KIND - MESSAGE`. In the node's own shape the message
 * is the whole event as JSON; otherwise it is the OCSF or ECS object, or the CEF line.
 */
export function syslogLine(e: SiemEvent, host = hostname(), format: SiemFormat = 'aimeat'): string {
    const safeHost = (host || '-').replace(/\s+/g, '').slice(0, 255) || '-';
    return `<${priOf(e)}>1 ${e.at} ${safeHost} aimeat - ${e.kind} - ${messageOf(e, format)}`;
}

/** The OTLP/HTTP JSON body for a batch of events (logs signal, one resource: this node). */
export function otlpBody(events: SiemEvent[], node: string, format: SiemFormat = 'aimeat'): unknown {
    const attr = (key: string, v: unknown) => ({ key, value: typeof v === 'number' ? { intValue: String(Math.trunc(v)) } : typeof v === 'boolean' ? { boolValue: v } : { stringValue: typeof v === 'string' ? v : JSON.stringify(v) } });
    return {
        resourceLogs: [{
            resource: { attributes: [attr('service.name', 'aimeat'), attr('aimeat.node', node)] },
            scopeLogs: [{
                scope: { name: 'aimeat.security' },
                logRecords: events.map(e => ({
                    timeUnixNano: String(Date.parse(e.at) * 1_000_000),
                    severityNumber: severityOf(e)[0], severityText: severityOf(e)[1],
                    body: { stringValue: format === 'aimeat' ? JSON.stringify({ kind: e.kind, ...e.fields }) : messageOf(e, format) },
                    attributes: [attr('aimeat.kind', e.kind), ...Object.entries(e.fields).slice(0, 30).map(([k, v]) => attr(`aimeat.${k}`, v))],
                })),
            }],
        }],
    };
}

/** The webhook's body: the node, the shape, and each event in it (the CEF shape sends its lines). */
export function webhookBody(events: SiemEvent[], node: string, format: SiemFormat): string {
    return JSON.stringify({ node, format, events: events.map(e => formatEvent(e, format)) });
}
