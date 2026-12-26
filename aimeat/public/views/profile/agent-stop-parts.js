/**
 * @file agent-stop-parts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the three sections of "stop all and the drill" share: the calls to
 *   /v1/agent-stop, the words for a duration and a principal, and the view of one report. The
 *   sections are the owner's (fleet-tab.stop-all.js), a shared place's (organisms/place-stop.js)
 *   and the operator's (admin/security-tab.agent-stop.js).
 *
 *   A REPORT IS READ, NOT INTERPRETED HERE. The server answers what a stop holds at every point
 *   where work can start (services/agent/internal/stop-survey.ts) with counts and structured items; this
 *   file says each in the reader's language from `agentStop.*` and draws them with Facts. It decides
 *   nothing about who may stop what: every button's refusal is the server's.
 * @structure stopApi · fmtMs · whoWord · when · reportSentence · StopReportView · OlderReports
 * @usage html`<${StopReportView} stored=${picture.reports[0]} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import { h } from 'preact';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { dateTime, time, num } from '/js/format.js';
import { Facts, FactLine } from '/components/Facts.js';
import { List, Row, Name } from '/components/List.js';
import { SubHeading } from '/components/SubHeading.js';

const html = htm.bind(h);
const X = (key, vars) => t('agentStop.' + key, vars);
const XN = (key, n, vars) => tn('agentStop.' + key, n, vars);

/** The calls every section makes. Each answers the envelope's `data`. */
export const stopApi = {
  picture: () => apiGet('/v1/agent-stop').then(r => r?.data),
  nodePicture: () => apiGet('/v1/admin/agent-stop').then(r => r?.data),
  /** @param {{ reach: string, organism_id?: string, dry_run?: boolean, drill_minutes?: number, include_required?: boolean }} body */
  stop: (body) => apiPost('/v1/agent-stop', body).then(r => r?.data),
  /** @param {{ reach: string, organism_id?: string }} body */
  start: (body) => apiPost('/v1/agent-stop/start', body).then(r => r?.data),
};

/** A short duration: milliseconds under a second, else seconds with one decimal in the reader's format. */
export function fmtMs(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return X('ms', { n });
  return X('s', { n: num(n / 1000, { maximumFractionDigits: 1 }) });
}

/** Who a principal is, in words: an agent by its name and account, a person by their account. */
export function whoWord(principal) {
  const s = String(principal || '');
  if (s.startsWith('node')) return X('who.node');
  const at = s.lastIndexOf('@');
  const whole = at > 0 ? s.slice(0, at) : s;
  const hash = whole.indexOf('#');
  return hash > 0 ? X('who.agent', { agent: whole.slice(0, hash), account: whole.slice(hash + 1) }) : whole;
}

export const when = (iso) => dateTime(iso, { dateStyle: 'short', timeStyle: 'short' });

/** One report in one sentence: what it was, how many agents, how fast. */
export function reportSentence(stored) {
  const r = stored.report;
  const n = r.agents.would_stop;
  const vars = { when: when(r.at), who: whoWord(r.by), minutes: r.minutes };
  // A place's stop holds no agent: its sentence says how many agents cannot write there.
  const place = r.reach === 'place' ? 'Place' : '';
  if (r.kind === 'dry_run') return XN('report.dryRun' + place, n, { ...vars, time: fmtMs(r.timing.survey_ms) });
  return XN((r.kind === 'drill' ? 'report.drill' : 'report.stop') + place, n, { ...vars, time: fmtMs(r.timing.stop_ms ?? 0) });
}

/** How a stop or a drill ended, or that it is still in force. Nothing for a dry run. */
function endSentence(stored) {
  const r = stored.report;
  if (r.kind === 'dry_run') return null;
  const e = r.ended;
  if (!e) return r.until ? X('report.drillRuns', { when: time(r.until, { timeStyle: 'short' }) }) : X('report.open');
  if (e.how === 'replaced') return X('report.endedReplaced', { when: when(e.at) });
  const vars = { when: when(e.at), who: whoWord(e.by), agents: e.started_agents, tasks: e.released_tasks };
  return X((e.how === 'drill_end' ? 'report.endedDrill' : 'report.endedPerson') + (r.reach === 'place' ? 'Place' : ''), vars);
}

/** One item of a point, said from its structured fields. */
function itemText(point, it) {
  let text = it.name;
  if (point === 'task_start') text = X('item.tasks', { name: it.name, waiting: it.waiting ?? 0, running: it.running ?? 0 });
  else if (point === 'schedule') text = it.next_run
    ? X('item.schedule', { name: it.name, agent: (it.agents || []).join(', '), when: when(it.next_run) })
    : X('item.named', { name: it.name, what: (it.agents || []).join(', ') });
  else if (point === 'workflow' && it.agents?.length) text = X('item.named', { name: it.name, what: it.agents.join(', ') });
  else if (point === 'goal' && it.open !== undefined) text = XN('item.goal', it.open, { name: it.name });
  return it.account ? X('item.account', { account: it.account, text }) : text;
}

/** The points a page lists: the ones that hold something a person can name. */
const LISTED = ['place_write', 'task_start', 'schedule', 'socket_wake', 'webhook_wake', 'workflow', 'goal'];

/**
 * One report: the sentence, each point with what it holds, the agents the operator requires, and
 * what the log holds.
 * @param {{ stored: any }} props
 */
export function StopReportView({ stored }) {
  const r = stored.report;
  const place = r.reach === 'place';
  const points = (r.points || []).filter(p => LISTED.includes(p.point) && (p.count > 0 || p.items?.length))
    .sort((a, b) => LISTED.indexOf(a.point) - LISTED.indexOf(b.point));
  const end = endSentence(stored);
  const names = (r.stopped || []).map(a => (r.agents.owners > 1 ? X('item.account', { account: a.owner, text: a.name }) : a.name));
  const log = [
    stored.id ? X('report.logIncident', { id: stored.id.slice(0, 8) }) : null,
    r.log.operator_log ? X('report.logOperator') : null,
    r.log.owners_told > 0 ? XN('report.logOwners', r.log.owners_told) : null,
    X(r.log.siem === 'sent' ? 'report.logSiemSent' : r.log.siem === 'kind_off' ? 'report.logSiemKind' : 'report.logSiemOff'),
  ].filter(Boolean);
  const rows = [
    { key: 'what', k: X('report.what'), v: reportSentence(stored), sub: end },
    names.length ? { key: 'agents', k: X(place ? 'report.agentsPlace' : r.kind === 'dry_run' ? 'report.agentsWould' : 'report.agentsDid'), v: names.join(', '),
      sub: [
        r.agents.already_stopped > 0 ? XN('report.already', r.agents.already_stopped) : null,
        r.kept?.length ? X('report.kept', { names: r.kept.join(', ') }) : null,
      ].filter(Boolean).join(' ') || undefined } : { key: 'agents', k: X('report.agentsWould'), v: X('report.none') },
    ...points.map(p => {
      const key = place && ['socket_wake', 'workflow', 'goal'].includes(p.point) ? `${p.point}_place` : p.point;
      return {
        key: p.point, k: X(`point.${p.point}.name`), v: XN(`point.${key}`, p.count),
        // The agents that write in a place are the row above; the point does not list them again.
        sub: p.items?.length && p.point !== 'place_write' ? p.items.map(it => itemText(p.point, it)).join(' · ') : undefined,
      };
    }),
    r.required?.length ? { key: 'required', k: X('report.required'),
      v: r.required.map(a => html`<${FactLine} key=${a.owner + a.name}>${X(a.stopped ? 'report.requiredHeld' : 'report.requiredLeft', { name: a.name, service: a.service, account: a.owner })}<//>`) } : null,
    { key: 'log', k: X('report.log'), v: log.map((line, i) => html`<${FactLine} key=${i}>${line}<//>`) },
  ];
  return html`<${Facts} wide rows=${rows} />`;
}

/**
 * The reports before the newest, one line each.
 * @param {{ reports: any[] }} props
 */
export function OlderReports({ reports }) {
  if (!reports?.length) return null;
  return html`
    <${SubHeading} level=${4}>${X('report.older')}<//>
    <${List} cols="name" dense>
      ${reports.map(s => html`
        <${Row} key=${s.id}>
          <${Name} desc=${[reportSentence(s), endSentence(s)].filter(Boolean).join(' ')}>${X('report.kind.' + s.report.kind)}<//>
        <//>`)}
    <//>`;
}
