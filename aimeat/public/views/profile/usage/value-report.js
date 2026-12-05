/**
 * @file public/views/profile/usage/value-report.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Usage page's two reports that are neither spend nor calls: the value report (what
 *   the person's AI made, what happened to it, and the time counted as saved with where each minute
 *   comes from) and the data report (what data passed through, never the data). Both come from GET
 *   /v1/usage/summary like the page's other reports (services/value/report.ts, data-report.ts); their
 *   shape is their own, so they are drawn here and not by the page's spend and activity table.
 *
 *   THE TIME is said in sentences: the estimate and its two sources, a line per goal and per kind of
 *   result with the results counted, the minutes by hand and who set them, the kinds that have no
 *   default minutes and count no time, and how the count is made. With nothing to count from the page
 *   says so and gives the sentence that has the person's own AI propose the default minutes: a
 *   missing number is never shown as a zero.
 *
 *   Library components only; the page writes no class.
 * @structure valueStrip · ValueReport · dataStrip · DataReport
 * @usage html`<${ValueReport} data=${report} />` · html`<${FigureStrip} items=${valueStrip(report)} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista, the pages).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { num, date, hoursMinutes, fmtBytes } from '/js/format.js';
import { List, Row, Name, Num } from '/components/List.js';
import { SubHeading } from '/components/SubHeading.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { Space } from '/components/Layout.js';
import { kindWords, kindPattern, sourceWords, rateWords, askDefaultsPrompt, REPORTS_HREF } from '../value-words.js';

const x = (k, v) => t('usageValue.' + k, v);
const d = (k, v) => t('usageData.' + k, v);

const madeOf = (s) => (s?.produced ?? 0) + (s?.refined ?? 0);

/** The figures under the page's head for the value report; null when the AI made nothing in the window. */
export function valueStrip(data) {
  const s = data?.signals ?? {};
  const made = madeOf(s);
  if (!made) return null;
  const ts = data.time_saved;
  const counted = ts && ts.minutes !== null && ts.basis !== 'none';
  return [
    { key: 'made', n: num(made), label: x('made') },
    { key: 'standing', n: num(Math.max(0, made - (s.rejected ?? 0))), label: x('standing') },
    { key: 'corrected', n: num(s.corrected ?? 0), label: x('corrected') },
    { key: 'rejected', n: num(s.rejected ?? 0), label: x('rejected', { days: data.rules?.rejection_window_days ?? 14 }) },
    counted
      ? { key: 'time', n: hoursMinutes(ts.minutes), label: x('time') }
      : { key: 'time', n: '·', tone: 'dim', label: x('time'), sub: x('timeNone') },
  ];
}

/** The estimate and its sources in one sentence, by what the count rests on. */
function saysWords(ts) {
  const vars = { time: hoursMinutes(ts.minutes ?? 0), goal: hoursMinutes(ts.from_goal_baselines), kind: hoursMinutes(ts.from_kind_defaults) };
  if (ts.basis === 'goals-and-kinds') return x('says.both', vars);
  if (ts.basis === 'goals-only') return x('says.goals', vars);
  if (ts.basis === 'kinds-only') return x('says.kinds', vars);
  return x('says.none');
}

/** An agent's name from its identifier (`writer#alice@…`); a scheduled job's identifier stays whole. */
const producerName = (p) => (String(p).includes('#') ? String(p).split('#')[0] : String(p));

export function ValueReport({ data }) {
  const s = data?.signals ?? {};
  const ts = data?.time_saved;
  const days = data?.rules?.rejection_window_days ?? 14;
  if (!ts) return null;
  const goals = ts.goals ?? [];
  const kinds = ts.kinds ?? [];
  const open = ts.without_default ?? [];
  const nothingToCountFrom = ts.basis === 'none';
  const ask = askDefaultsPrompt();
  const lines = goals.length + kinds.length + open.length;
  const countedAll = goals.reduce((n, g) => n + (g.per === 'result' ? g.counted : 0), 0) + kinds.reduce((n, k) => n + k.counted, 0);

  const next = nothingToCountFrom || ts.basis === 'goals-only' || open.length ? html`
    <${Note} kind="aside">
      <b>${x('nextTitle')}</b>${' '}
      ${open.length && !nothingToCountFrom ? tn('usageValue.nextOpen', open.length, { n: num(open.length) }) : x('nextNone')}
      <${Space} above="small"><em>${ask}</em><//>
      <${Space} above="small">
        <${Action} small copy=${ask} copiedLabel=${x('askCopied')}>${x('askCopy')}<//>${' '}
        <${Action} small href=${REPORTS_HREF}>${x('toReports')}<//>
      <//>
    <//>` : null;

  return html`
    <${Note} kind="lead">${saysWords(ts)}<//>
    ${next}

    ${lines ? html`
      <${SubHeading} level=${3} desc=${x('whereDesc')}>${x('whereTitle')}<//>
      <${List} keepCols cols="name-n-n-n"
        head=${[x('col.source'), { label: x('col.results'), num: true }, { label: x('col.each'), num: true }, { label: x('col.time'), num: true }]}>
        ${goals.map((g) => html`
          <${Row} key=${'g' + g.goal_id}>
            <${Name} meta=${x('fromGoal')}>${g.title}<//>
            <${Num}>${num(g.counted)}<//>
            <${Num}>${g.per === 'result' ? hoursMinutes(g.minutes_each) : rateWords(g.minutes_each, g.per)}<//>
            <${Num} strong>${hoursMinutes(g.minutes)}<//>
          <//>`)}
        ${kinds.map((k) => html`
          <${Row} key=${'k' + k.kind}>
            <${Name} meta=${sourceWords(k)}>${kindWords(k.kind, k.label).name}<//>
            <${Num}>${num(k.counted)}<//>
            <${Num}>${hoursMinutes(k.minutes_each)}<//>
            <${Num} strong>${hoursMinutes(k.minutes)}<//>
          <//>`)}
        ${open.map((o) => html`
          <${Row} key=${'o' + o.kind} rail="warn">
            <${Name} meta=${x('noDefault')}>${kindPattern(o.kind)}<//>
            <${Num}>${num(o.standing)}<//>
            <${Num} quiet>${x('noEach')}<//>
            <${Num} quiet>${x('noTime')}<//>
          <//>`)}
        ${!nothingToCountFrom ? html`
          <${Row} key="total">
            <${Name}>${x('total')}<//>
            <${Num}>${num(countedAll + open.reduce((n, o) => n + o.standing, 0))}<//>
            <${Num}><//>
            <${Num} strong>${hoursMinutes(ts.minutes ?? 0)}<//>
          <//>` : null}
      <//>` : null}

    <${SubHeading} level=${3}>${x('howTitle')}<//>
    <${Note} kind="hint">${x('how', { days })} ${tn('usageValue.howCorrected', s.corrected ?? 0, { n: num(s.corrected ?? 0) })}<//>
    ${ts.defaults?.set ? html`<${Note} kind="hint">${x('defaultsLine', {
      ai: num(ts.defaults.by_ai), owner: num(ts.defaults.by_owner),
      when: ts.defaults.last_set_at ? date(`${ts.defaults.last_set_at}T12:00:00`) : '·',
    })}<//>` : null}

    ${(data.by_producer ?? []).length ? html`
      <${SubHeading} level=${3}>${x('agentsTitle')}<//>
      <${List} keepCols cols="name-n-n-n-n"
        head=${[x('col.agent'), { label: x('col.made'), num: true }, { label: x('col.corrected'), num: true }, { label: x('col.rejected'), num: true }, { label: x('col.used'), num: true }]}>
        ${data.by_producer.map((p) => html`
          <${Row} key=${p.producer}>
            <${Name}>${producerName(p.producer)}<//>
            <${Num}>${num(madeOf(p))}<//>
            <${Num}>${num(p.corrected ?? 0)}<//>
            <${Num}>${num(p.rejected ?? 0)}<//>
            <${Num}>${num(p.used ?? 0)}<//>
          <//>`)}
      <//>` : null}`;
}

/** The figures under the page's head for the data report; null when nothing was written in the window. */
export function dataStrip(data) {
  const total = data?.total ?? { count: 0, bytes: 0 };
  if (!total.count) return null;
  const by = (list, key) => (list ?? []).find((g) => g.key === key)?.count ?? 0;
  return [
    { key: 'count', n: num(total.count), label: d('items') },
    { key: 'bytes', n: fmtBytes(total.bytes), label: d('size') },
    { key: 'agent', n: num(by(data.by_source, 'agent')), label: d('byAgents') },
    { key: 'person', n: num(by(data.by_source, 'person')), label: d('byYou') },
  ];
}

/**
 * One grouping of the data report. A kind, a source, a direction and a size class have words (the
 * operator's page has them already, `admin.value.<group>.*`); a label and a content class are the
 * node's own names and are shown as they are, with words for "none".
 */
function dataGroup(title, list, prefix, none) {
  if (!(list ?? []).length) return null;
  return html`
    <${Space} above="medium">
      <${List} keepCols cols="name-n-n" head=${[title, { label: d('col.items'), num: true }, { label: d('col.size'), num: true }]}>
        ${list.map((g) => html`
          <${Row} key=${title + g.key}>
            <${Name}>${prefix ? t(`admin.value.${prefix}.${g.key || 'unknown'}`) : (g.key || t(`admin.value.data.${none}`))}<//>
            <${Num}>${num(g.count)}<//>
            <${Num}>${fmtBytes(g.bytes)}<//>
          <//>`)}
      <//>
    <//>`;
}

export function DataReport({ data }) {
  if (!data) return null;
  return html`
    <${Note} kind="lead">${d('lead')}<//>
    ${dataGroup(d('byKind'), data.by_kind, 'kind')}
    ${dataGroup(d('bySource'), data.by_source, 'source')}
    ${dataGroup(d('byDirection'), data.by_direction, 'direction')}
    ${dataGroup(d('bySize'), data.by_size, 'size')}
    ${dataGroup(d('byLevel'), data.by_level, '', 'noLabel')}
    ${dataGroup(d('byClass'), data.by_class, '', 'noClass')}
    <${Note} kind="hint">${d('never')}<//>`;
}
