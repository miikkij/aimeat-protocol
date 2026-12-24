/**
 * @file public/views/ai-act-table.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI Act status as a page draws it: one table of obligation, evidence and gap, the
 *   same on the operator's Compliance page (the whole server) and on a company's page (one company),
 *   and the same facts as a printed document. The data is `ai_act` of GET /v1/admin/compliance/report
 *   and of GET /v1/companies/:id/ai-act (services/compliance/ai-act-status.ts).
 *
 *   THE WORDS. Every sentence comes from the locale files under `aiAct.*`: the obligation texts under
 *   `aiAct.ob.<row>.*` (title, article, text), the evidence under `aiAct.ev.<row>.<variant>` and the
 *   gap under `aiAct.gap.<row>.*`, filled from the row's figures. A row whose words the page does not
 *   have falls back to the server's English sentence. No sentence says that an organisation meets
 *   the Regulation: a row says what the server holds and what is missing, and `aiAct.note` says the
 *   table is no legal advice.
 *
 *   Made of the component kit: it passes data and never a class.
 * @structure rowWords · stateMark · AiActTable · AiActNote · AiActPrint · tabOfFix
 * @usage html`<${AiActTable} status=${report.ai_act} onDoor=${(fix) => open(fix)} />`
 * @version-history
 *   v1.0.1 — 2026-12-24 — The apps' row names the apps whose data map could not be read (security review
 *     portion 52, F-69c6e23fb5).
 *   v1.0.0 — 2026-12-05 — Initial (wish-ai-act-tila-yhdell-sivulla-velvoitteet-todisteet-ja-puutteet).
 */
import { h } from 'preact';
import htm from 'htm';
import { t, tOr } from '/js/i18n.js';
import { date as fmtDate } from '/js/format.js';
import { Readings } from '/components/Readings.js';
import { Mark } from '/components/Mark.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { PrintHead, PrintHeading, PrintTable } from '/components/PrintPage.js';

const html = htm.bind(h);
const A = (key, vars) => t('aiAct.' + key, vars);
const AOr = (key, fallback, vars) => tOr('aiAct.' + key, fallback, vars);
const n = (v) => String(v ?? 0);

/** A row's state as a mark: evidence (fine), partly (attention), gap (danger), nothing to show (off). */
const STATE_TONE = { evidence: 'fine', check: 'attention', missing: 'danger', not_applicable: 'off' };
export function stateMark(status) {
  return html`<${Mark} kind="status" tone=${STATE_TONE[status] || 'off'}>${A('state.' + status)}<//>`;
}

/** The gap sentences of a row, from its figures; an empty list when the server found no gap. */
function gapParts(row) {
  const e = row.evidence || {};
  const G = (key, vars) => A(`gap.${row.code}.${key}`, vars);
  if (!row.gap) return [];
  if (row.code === 'ai-literacy') {
    if (row.variant === 'node') return [G('node', { missing: n(e.missing), outside: n(e.missing_outside_teams) })];
    if (row.variant === 'soloNone') return [G('solo')];
    return [
      e.missing > 0 ? (Array.isArray(e.missing_people) ? G('named', { missing: n(e.missing), names: e.missing_people.join(', ') }) : G('count', { missing: n(e.missing) })) : '',
      e.old_version > 0 ? G('old', { old: n(e.old_version) }) : '',
    ];
  }
  if (row.code === 'human-oversight') return [row.variant === 'node' ? G('node', { without: n(e.places_without_rules) }) : G(row.variant)];
  if (row.code === 'log-keeping') {
    const list = (e.logs || []).filter((l) => (e.short || []).includes(l.log))
      .map((l) => A('log.item', { name: A('log.' + l.log), days: n(l.days) })).join(', ');
    return [G('days', { threshold: n(e.threshold_days), list })];
  }
  if (row.code === 'transparency') return [G(row.variant, { unlabelled: n(e.unlabelled) })];
  if (row.code === 'use-case-register') {
    return [
      e.unclassified > 0 ? G('unclassified', { n: n(e.unclassified) }) : '',
      e.apps_not_in_register > 0 ? G('apps', { n: n(e.apps_not_in_register) }) : '',
      e.models_not_in_register > 0 ? G('models', { n: n(e.models_not_in_register) }) : '',
    ];
  }
  if (row.code === 'app-statements') {
    const named = (key, count, list) => (count > 0 ? (Array.isArray(list) && list.length ? G(key + 'Named', { n: n(count), list: list.join(', ') }) : G(key, { n: n(count) })) : '');
    return [named('noMap', e.without_map, e.apps_without_map), named('noAnswers', e.without_answers, e.apps_without_answers), named('unread', e.unread, e.apps_unread)];
  }
  return [row.gap];
}

/** The evidence sentence of a row, from its figures. */
function evidenceText(row) {
  const e = row.evidence || {};
  const key = `ev.${row.code}.${row.variant}`;
  const byLog = Object.fromEntries((e.logs || []).map((l) => [l.log, l.days]));
  const acts = (e.acts_that_wait || []).map((a) => A('act.' + a));
  const vars = {
    recorded: n(e.recorded), people: n(e.people),
    with: n(e.places_with_rules), places: n(e.places), approvals: n(e.approvals_recorded), place: e.place || '',
    acts: acts.length > 1 ? acts.slice(0, -1).join(', ') + A('or') + acts[acts.length - 1] : (acts[0] || ''),
    access: n(byLog.access), decisions: n(byLog.decisions), execution: n(byLog.execution), aiJobs: n(byLog['ai-jobs']),
    public: n(e.public_total), labelled: n(e.labelled),
    usecases: n(e.usecases), high: n(e.high_risk),
    withMap: n(e.with_map), apps: n(e.apps), useAi: n(e.use_ai), withAnswers: n(e.with_answers), highArea: n(e.high_risk_area),
  };
  return AOr(key, row.text, vars);
}

/** One row in words: the obligation's name, its article and text, the evidence, the gap. */
export function rowWords(row) {
  const gaps = gapParts(row).filter(Boolean);
  return {
    title: AOr(`ob.${row.code}.title`, row.code),
    article: AOr(`ob.${row.code}.article`, row.ref?.article || ''),
    obligation: AOr(`ob.${row.code}.text`, row.ref?.text || ''),
    evidence: evidenceText(row),
    gap: gaps.join(' '),
  };
}

/** The admin or profile tab a row's fix opens, and the section on it: { tab, anchor, key }. */
export function tabOfFix(fix) {
  if (!fix?.url) return null;
  const url = new URL(fix.url, window.location.origin);
  const tab = url.searchParams.get('tab') || '';
  const anchor = url.hash ? url.hash.slice(1) : '';
  return { tab, anchor, admin: url.pathname.startsWith('/v1/admin'), key: anchor === 'adm-cmp-04' ? 'register' : tab };
}

/**
 * The table: one row per obligation. `onDoor(fix)` opens the place where a row's gap is fixed;
 * `extra(row)` gives a row more controls at its end (the reminder on a company's literacy row).
 */
export function AiActTable({ status, onDoor, extra }) {
  const rows = (status?.rows || []).map((row, i, list) => {
    const w = rowWords(row);
    const fix = tabOfFix(row.fix);
    const more = extra ? extra(row) : null;
    return {
      key: row.code,
      // The state stands after the name, so the row has two columns and its button goes under the
      // words on a phone (the three-column row leaves the words half the width there).
      name: html`${w.article} · ${w.title} ${stateMark(row.status)}`,
      // The obligation in the row's grey line; the evidence and the gap under it in the row's own letters.
      why: w.obligation,
      children: html`<strong>${A('label.evidence')}</strong> ${w.evidence}
        <br /><strong>${A('label.gap')}</strong> ${w.gap || A('noGap')}`,
      end: html`${fix && onDoor ? html`<${Action} small soft onClick=${() => onDoor(row.fix)}>${AOr('door.' + fix.key, row.fix.url)}<//>` : null}${more}`,
      last: i === list.length - 1,
    };
  });
  return html`<${Readings} rows=${rows} />`;
}

/** What the table is and is not, with the sentence to say to one's own AI. */
export function AiActNote({ status }) {
  const chat = status?.ring === 'company' ? A('chat.company', { company: status.company?.name || '' }) : A('chat.node');
  return html`
    <${Note} kind="hint">${A('regulation')}<//>
    <${Note} kind="aside" size="small">${A('note')} ${chat}<//>`;
}

/** The same facts as a document: the note first, the table, then the days the articles apply from. */
export function AiActPrint({ status, alone = false, place = '' }) {
  if (!status) return null;
  const at = A('printAt', { at: fmtDate(status.generated_at) });
  const who = status.ring === 'company' ? (status.company?.name || '') : A('printWhole');
  return html`
    ${alone ? html`<${PrintHead} title=${A('printTitle')} line=${[who, place, at].filter(Boolean).join(' · ')} />` : null}
    <${Note} kind="quiet">${A('note')}<//>
    <${Note} kind="quiet">${A('regulation')}<//>
    <${PrintTable} head=${[A('col.obligation'), A('col.evidence'), A('col.gap'), A('col.state')]}
      rows=${(status.rows || []).map((row) => {
        const w = rowWords(row);
        // One element per cell: PrintTable reads a list as several values and joins them with commas.
        return [html`<span><strong>${w.article} · ${w.title}</strong><br />${w.obligation}</span>`, w.evidence, w.gap || A('noGap'), A('state.' + row.status)];
      })} />
    <${PrintHeading}>${A('dates.title')}<//>
    <${PrintTable} lead head=${[A('dates.col.date'), A('dates.col.what')]}
      rows=${(status.regulation?.dates || []).map((d) => [fmtDate(d.date), AOr('date.' + d.code, d.text)])} />`;
}
