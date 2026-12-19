/**
 * @file src/services/node-admin/siem-formats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes a security event leaves the node in (`security.siem_format`), so an
 *   organisation's monitoring reads it without a decoder of its own:
 *   - `aimeat` (default): the node's own JSON, `{kind, node, at, ...fields}`; the Wazuh decoder in
 *     docs/operations/siem-wazuh.md reads it.
 *   - `ocsf`: OCSF 1.9.0. A finding of the usage watch is a Detection Finding (2004), an incident an
 *     Incident Finding (2005), every other kind an API Activity (6003); the node's own fields ride in
 *     `unmapped`.
 *   - `ecs`: Elastic Common Schema 9.4.0, the node's own fields under `aimeat.*`.
 *   - `cef`: ArcSight CEF 0, one line, the route Microsoft Sentinel reads through the Azure Monitor
 *     Agent into CommonSecurityLog.
 *   A finding carries its MITRE ATT&CK, ATLAS and OWASP LLM ids in every shape: OCSF
 *   `finding_info.attacks`, ECS `threat.*`, CEF `cs2`.
 *
 *   An address the node shortened (security.ip_precision_*) is a network such as 198.51.100.0/24.
 *   OCSF `ip` and ECS `source.ip` take one address, so a network goes to ECS `source.address` and
 *   to `unmapped.source`, and the address fields are filled only with a whole address.
 * @structure SiemFormat · SIEM_FORMATS · formatEvent · ocsfEvent · ecsEvent · cefLine
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, F2, F3).
 */
import { isIP } from 'node:net';
import { getSoftwareVersion } from '../../utils/version.js';

export type SiemFormat = 'aimeat' | 'ocsf' | 'ecs' | 'cef';
export const SIEM_FORMATS: readonly SiemFormat[] = ['aimeat', 'ocsf', 'ecs', 'cef'];

/** The event as siem-export.ts holds it; repeated here so this module imports nothing of the exporter. */
export interface FormattableEvent { kind: string; at: string; node: string; fields: Record<string, unknown> }

export const OCSF_VERSION = '1.9.0';
export const ECS_VERSION = '9.4.0';

const str = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const list = (v: unknown): string[] => str(v).split(',').map(s => s.trim()).filter(Boolean);

/** A whole address, or '' for a network the node shortened, a host name or nothing. */
function wholeAddress(v: unknown): string {
  const s = str(v);
  const m = /^(.+)\/(\d{1,3})$/.exec(s);
  if (!m) return isIP(s) ? s : '';
  const bits = Number(m[2]);
  return (isIP(m[1]) === 4 && bits === 32) || (isIP(m[1]) === 6 && bits === 128) ? m[1] : '';
}

/** The source of an event: a finding's `source`, a refusal's `ip`. */
const sourceOf = (e: FormattableEvent): string => str(e.fields.source ?? e.fields.ip);

// The finding's severity word as each format counts it.
const OCSF_SEVERITY: Record<string, [number, string]> = { info: [1, 'Informational'], low: [2, 'Low'], medium: [3, 'Medium'], high: [4, 'High'], critical: [5, 'Critical'] };
const CEF_SEVERITY: Record<string, number> = { info: 1, low: 3, medium: 5, high: 8, critical: 10 };

/** The severity of an event of any kind, as the finding words name it. */
function severityWord(e: FormattableEvent): string {
  if (e.kind === 'finding') return str(e.fields.severity) || 'medium';
  if (e.kind === 'incident') return 'high';
  if (e.kind === 'refusal' || e.kind === 'stop') return 'medium';
  // An operations event says how the node runs: one that reports trouble is medium, a recovery is info.
  if (e.kind === 'ops') return str(e.fields.state) === 'ok' ? 'info' : 'medium';
  return 'info';
}

/** What happened to a finding: new, update, corrected, confirmed or dismissed. */
const findingAct = (e: FormattableEvent): string => str(e.fields.act) || 'new';

/** One-line summary every format carries as its message. */
function summary(e: FormattableEvent): string {
  const f = e.fields;
  switch (e.kind) {
    case 'finding': return `${str(f.title)}: ${str(f.reason)}`.slice(0, 500);
    case 'refusal': return `Refused ${str(f.status)} ${str(f.code)} ${str(f.method)} ${str(f.path)}`.trim();
    case 'incident': return `Security incident ${str(f.type)} ${str(f.code)}`.trim();
    case 'ops': return `${str(f.event)} ${str(f.state)} ${str(f.subject)}`.replace(/\s+/g, ' ').trim();
    default: return `${e.kind} ${str(f.act ?? f.event ?? f.action ?? f.call)}`.trim();
  }
}

/** ATT&CK ids split into techniques and sub-techniques (T1110.001 is technique T1110). */
function attackPairs(v: unknown): Array<{ technique: string; sub?: string }> {
  return list(v).map(id => {
    const dot = id.indexOf('.');
    return dot > 0 ? { technique: id.slice(0, dot), sub: id } : { technique: id };
  });
}

// ── OCSF 1.9.0 ──

export function ocsfEvent(e: FormattableEvent): Record<string, unknown> {
  const f = e.fields;
  const [severity_id, severity] = OCSF_SEVERITY[severityWord(e)] ?? OCSF_SEVERITY.info;
  const time = Date.parse(e.at);
  const metadata = {
    version: OCSF_VERSION, log_name: e.kind,
    product: { name: 'AIMEAT', vendor_name: 'AIMEAT', version: getSoftwareVersion() },
    ...(f.id ? { uid: str(f.id) } : {}),
  };
  const ip = wholeAddress(sourceOf(e));
  const src_endpoint = ip ? { ip } : undefined;
  const actorUid = str(f.actor ?? f.principal_sub ?? f.operator ?? f.agent);
  const actor = actorUid ? { user: { uid: actorUid, name: actorUid } } : undefined;
  const unmapped = { ...f, kind: e.kind, node: e.node };
  const common = { time, severity_id, severity, message: summary(e), metadata, ...(actor ? { actor } : {}), ...(src_endpoint ? { src_endpoint } : {}), unmapped };

  if (e.kind === 'finding') {
    const act = findingAct(e);
    const activity_id = act === 'new' ? 1 : act === 'confirmed' || act === 'dismissed' ? 3 : 2;
    const status = str(f.status);
    const status_id = status === 'confirmed' ? 2 : status === 'dismissed' ? 3 : 1;
    const attacks = attackPairs(f.attack).map(p => ({
      version: 'v20', technique: { uid: p.technique }, ...(p.sub ? { sub_technique: { uid: p.sub } } : {}),
    }));
    return {
      class_uid: 2004, class_name: 'Detection Finding', category_uid: 2, category_name: 'Findings',
      activity_id, type_uid: 2004 * 100 + activity_id, status_id, ...common,
      finding_info: {
        uid: str(f.id), title: str(f.title), desc: str(f.reason), types: [str(f.class)],
        analytic: { uid: str(f.rule), name: str(f.title), type_id: 1, type: 'Rule' },
        ...(attacks.length ? { attacks } : {}),
        ...(f.first_at ? { first_seen_time: Date.parse(str(f.first_at)) } : {}),
        ...(f.last_at ? { last_seen_time: Date.parse(str(f.last_at)) } : {}),
        related_events_count: Number(f.count) || 0,
      },
    };
  }
  if (e.kind === 'incident') {
    return {
      class_uid: 2005, class_name: 'Incident Finding', category_uid: 2, category_name: 'Findings',
      activity_id: 1, type_uid: 200501, status_id: 1, ...common,
      finding_info_list: [{ uid: str(f.id), title: str(f.type), desc: str(f.code) }],
    };
  }
  // API Activity: a refusal failed; everything else is an act the node recorded.
  const failed = e.kind === 'refusal' || str(f.outcome) === 'denied' || str(f.outcome) === 'error' || (e.kind === 'ops' && str(f.state) !== 'ok');
  return {
    class_uid: 6003, class_name: 'API Activity', category_uid: 6, category_name: 'Application Activity',
    activity_id: 99, type_uid: 600399, status_id: failed ? 2 : 1, ...common,
    api: { operation: str(f.call ?? f.act ?? f.event ?? f.action ?? e.kind) },
    ...(e.kind === 'refusal' ? {
      status_code: str(f.status), status_detail: str(f.code),
      http_request: { http_method: str(f.method), url: { path: str(f.path) }, user_agent: str(f.ua) },
    } : {}),
  };
}

// ── ECS 9.4.0 ──

const ECS_CATEGORY: Record<string, string[]> = {
  finding: ['intrusion_detection'], incident: ['intrusion_detection'], refusal: ['authentication'],
  operator: ['configuration'], agent: ['iam'], team: ['iam'], stop: ['iam'], trail: ['web'], gateway: ['network'],
  ops: ['process'],
};

/**
 * What happened, as one word a rule can match: the kind and the event's own act, such as
 * `agent.created`, `operator.config.set`, `refusal.AUTH_REQUIRED` or `ops.workflow_failed`. Microservices
 * Central sends its audit action in the same field, so one rule reads both products.
 */
export function eventAction(e: FormattableEvent): string {
  const f = e.fields;
  const act = str(e.kind === 'refusal' ? f.code : e.kind === 'incident' ? f.type : f.act ?? f.event ?? f.status ?? f.call ?? f.action ?? f.type ?? f.code);
  return act ? `${e.kind}.${act}`.slice(0, 120) : e.kind;
}

/** Whether the event says that something failed or was refused; `unknown` for every other event. */
export function eventOutcome(e: FormattableEvent): 'failure' | 'success' | 'unknown' {
  const f = e.fields;
  if (e.kind === 'refusal') return 'failure';
  const outcome = str(f.outcome);
  if (outcome === 'ok') return 'success';
  if (outcome) return 'failure';
  if (e.kind === 'ops') return str(f.state) === 'ok' ? 'success' : 'failure';
  return 'unknown';
}

export function ecsEvent(e: FormattableEvent): Record<string, unknown> {
  const f = e.fields;
  const word = severityWord(e);
  const src = sourceOf(e);
  const ip = wholeAddress(src);
  const actorUid = str(f.actor ?? f.operator ?? f.agent);
  const account = str(f.account ?? f.owner);
  const out: Record<string, unknown> = {
    '@timestamp': e.at, ecs: { version: ECS_VERSION }, message: summary(e),
    event: {
      kind: e.kind === 'finding' || e.kind === 'incident' ? 'alert' : 'event',
      category: ECS_CATEGORY[e.kind] ?? ['web'],
      type: e.kind === 'refusal' ? ['denied'] : e.kind === 'operator' || e.kind === 'agent' ? ['change'] : ['info'],
      module: 'aimeat', dataset: `aimeat.${e.kind}`, provider: e.node,
      severity: (OCSF_SEVERITY[word] ?? OCSF_SEVERITY.info)[0],
      action: eventAction(e), outcome: eventOutcome(e),
      ...(f.id ? { id: str(f.id) } : {}),
    },
    observer: { vendor: 'AIMEAT', product: 'AIMEAT', type: 'aimeat', version: getSoftwareVersion(), name: e.node },
    ...(src ? { source: { address: src, ...(ip ? { ip } : {}) } } : {}),
    ...(actorUid ? { user: { id: actorUid, name: actorUid } } : {}),
    ...(actorUid || account ? { related: { user: [...new Set([actorUid, account].filter(Boolean))] } } : {}),
    aimeat: { kind: e.kind, ...f },
  };
  if (e.kind === 'refusal') {
    out.url = { path: str(f.path) };
    out.http = { request: { method: str(f.method) }, response: { status_code: Number(f.status) || 0 } };
    if (f.ua) out.user_agent = { original: str(f.ua) };
  }
  if (e.kind === 'finding') {
    out.rule = { id: str(f.rule), name: str(f.title), description: str(f.reason), category: str(f.class), ruleset: 'aimeat-usage-watch' };
    const pairs = attackPairs(f.attack);
    if (pairs.length) {
      const subs = pairs.map(p => p.sub).filter((s): s is string => !!s);
      out.threat = {
        framework: 'MITRE ATT&CK',
        technique: { id: [...new Set(pairs.map(p => p.technique))], ...(subs.length ? { subtechnique: { id: subs } } : {}) },
      };
    }
  }
  return out;
}

// ── CEF 0 ──

const cefHeader = (v: string): string => v.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
const cefValue = (v: string): string => v.replace(/\\/g, '\\\\').replace(/=/g, '\\=').replace(/\r?\n/g, '\\n');

export function cefLine(e: FormattableEvent): string {
  const f = e.fields;
  const word = severityWord(e);
  const signature = e.kind === 'finding' ? str(f.rule) : e.kind === 'refusal' ? `refusal:${str(f.code)}` : `${e.kind}:${str(f.act ?? f.event ?? f.action ?? f.type ?? 'event')}`;
  const name = e.kind === 'finding' ? str(f.title) : summary(e);
  const ip = wholeAddress(sourceOf(e));
  const ext: Array<[string, string]> = [
    ['rt', String(Date.parse(e.at))], ['cat', e.kind], ['deviceExternalId', e.node], ['msg', summary(e)],
  ];
  const add = (k: string, v: unknown) => { const s = str(v); if (s) ext.push([k, s]); };
  add('externalId', f.id);
  if (ip) ext.push(['src', ip]);
  add('suser', f.actor ?? f.operator ?? f.agent);
  add('duser', f.account ?? f.owner);
  if (e.kind === 'refusal') {
    add('request', f.path); add('requestMethod', f.method); add('requestClientApplication', f.ua);
    ext.push(['outcome', 'failure']);
  } else {
    add('outcome', f.outcome);
  }
  if (e.kind === 'finding') {
    add('act', findingAct(e));
    add('cnt', f.count);
    ext.push(['cs1Label', 'class'], ['cs1', str(f.class)]);
    if (f.attack) ext.push(['cs2Label', 'attack'], ['cs2', str(f.attack)]);
    ext.push(['cs3Label', 'mode'], ['cs3', str(f.mode)]);
    ext.push(['cs4Label', 'status'], ['cs4', str(f.status)]);
    const other = [f.atlas, f.owasp_llm].map(str).filter(Boolean).join(',');
    if (other) ext.push(['cs5Label', 'ai_tags'], ['cs5', other]);
  }
  const src = sourceOf(e);
  if (src && src !== ip) ext.push(['cs6Label', 'source_network'], ['cs6', src]);
  const sev = CEF_SEVERITY[word] ?? 1;
  return `CEF:0|AIMEAT|AIMEAT node|${cefHeader(getSoftwareVersion())}|${cefHeader(signature)}|${cefHeader(name)}|${sev}|${ext.map(([k, v]) => `${k}=${cefValue(v)}`).join(' ')}`;
}

/** The event in the chosen shape: a JSON object, or the CEF line. */
export function formatEvent(e: FormattableEvent, format: SiemFormat): Record<string, unknown> | string {
  switch (format) {
    case 'ocsf': return ocsfEvent(e);
    case 'ecs': return ecsEvent(e);
    case 'cef': return cefLine(e);
    default: return { kind: e.kind, node: e.node, at: e.at, ...e.fields };
  }
}

/** A setting's word as a format; anything else is the node's own. */
export function siemFormatOf(raw: string | undefined): SiemFormat {
  return (SIEM_FORMATS as readonly string[]).includes(raw ?? '') ? raw as SiemFormat : 'aimeat';
}
