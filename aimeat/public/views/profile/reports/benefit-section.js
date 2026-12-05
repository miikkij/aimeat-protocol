/**
 * @file public/views/profile/reports/benefit-section.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 02 of the Reports page, "The month's benefit report": what the person's AI
 *   made in the last 30 days, how much of it is still in use, what was corrected or deleted, the time
 *   counted as saved and what the AI calls cost, read from the person's own value report (GET
 *   /v1/usage/summary?report=value); and the ready monthly subscription with one press: whether it is
 *   on, who gets it, what it says and when the next one goes out.
 *
 *   THE SUBSCRIPTION is the record `reports.sub.monthly-benefit` (services/reports/subscriptions.ts,
 *   preset `monthly-benefit`). On writes the preset's record as GET /v1/usage/reports gives it, or
 *   takes `paused` off an existing one; off sets `paused`, so the record and the day it last went out
 *   stay and the same period is not sent twice. The page (reports-tab.js) does the writes and passes
 *   the handlers; this file draws.
 *
 *   The figures cover the last 30 days, the span a first monthly report covers (windowOf), and the
 *   Usage page shows the same span behind "Show where the figures come from".
 * @structure nextSend · BenefitSection
 * @usage html`<${BenefitSection} value=${report} sub=${monthly} when=${whenWords(v)} onOn=${on} onOff=${off} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista, the pages).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { date, money, num, hoursMinutes } from '/js/format.js';
import { PageSection } from '/components/PageSection.js';
import { Facts } from '/components/Facts.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { openUsageValue } from '../value-words.js';

const x = (k, v) => t('reports.benefit.' + k, v);

/**
 * When a monthly subscription next goes out: its day of the month at its UTC hour, this month when
 * that is still ahead (or is today and nothing went out yet), else next month. The scheduler's own
 * rule is isDue in services/reports/subscriptions.ts.
 */
export function nextSend(v, now = new Date()) {
  const d = Number.isInteger(v.monthDay) ? v.monthDay : 1;
  const hour = Number.isInteger(v.hour) ? v.hour : 7;
  const sentToday = typeof v.lastSentAt === 'string' && v.lastSentAt.slice(0, 10) === now.toISOString().slice(0, 10);
  const past = now.getUTCDate() > d || (now.getUTCDate() === d && sentToday);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + (past ? 1 : 0), d, hour));
}

/** The time row: the estimate, and under it where it comes from or why there is none yet. */
function timeRow(ts) {
  if (!ts) return null;
  if (ts.basis === 'none' || ts.minutes === null) {
    return { key: 'time', k: x('time'), v: x('timeNone'), missing: true, sub: x('timeNoneSub') };
  }
  const sub = ts.basis === 'goals-and-kinds'
    ? x('timeBoth', { goal: hoursMinutes(ts.from_goal_baselines), kind: hoursMinutes(ts.from_kind_defaults) })
    : ts.basis === 'goals-only' ? x('timeGoals') : x('timeKinds');
  return { key: 'time', k: x('time'), v: html`<b>${hoursMinutes(ts.minutes)}</b>`, sub };
}

export function BenefitSection({ value, failed, sub, when, busy, onOn, onOff }) {
  const s = value?.signals ?? {};
  const made = (s.produced ?? 0) + (s.refined ?? 0);
  const standing = Math.max(0, made - (s.rejected ?? 0));
  const days = value?.rules?.rejection_window_days ?? 14;
  const on = !!sub && sub.value.paused !== true;
  const monthly = on && sub.value.cadence === 'monthly';
  const subWords = !on ? x('subOffWords')
    : monthly ? x('subOnWords', { when, next: date(nextSend(sub.value)) }) : x('subOnOther', { when });

  const rows = value ? [
    {
      key: 'made', k: x('period'),
      v: made ? `${tn('reports.benefit.made', made, { n: num(made) })} ${x('standing', { n: num(standing) })}` : x('madeNone'),
      sub: x('dates', { from: date(`${value.from}T12:00:00`), to: date(`${value.to}T12:00:00`) }),
    },
    made ? { key: 'corrected', k: x('corrected'), v: tn('reports.benefit.results', s.corrected ?? 0, { n: num(s.corrected ?? 0) }), sub: x('correctedSub') } : null,
    made ? { key: 'rejected', k: x('rejected'), v: tn('reports.benefit.results', s.rejected ?? 0, { n: num(s.rejected ?? 0) }), sub: x('rejectedSub', { days }) } : null,
    made ? timeRow(value.time_saved) : null,
    made && value.cost_usd !== null && value.cost_usd !== undefined
      ? { key: 'cost', k: x('cost'), v: money(Number(value.cost_usd) || 0, 'USD'), sub: x('costSub') } : null,
    {
      key: 'sub', k: x('sub'),
      v: html`<${Mark} kind="status" tone=${on ? 'fine' : 'off'}>${on ? x('subOn') : x('subOff')}<//> ${subWords}`,
      sub: x('subWhat'),
    },
  ] : [];

  return html`
    <${PageSection} id="rp-benefit" num="02" title=${x('title')}>
      <${Note} kind="lead">${x('lead')}<//>
      ${failed ? html`<${Note} kind="quiet">${x('failed')}<//>` : null}
      ${!value && !failed ? html`<${Note} kind="loading" />` : null}
      ${value ? html`<${Facts} wide rows=${rows} />` : null}
      ${value ? html`<${Actions} under>
        ${on
          ? html`<${Action} control disabled=${busy} onClick=${onOff}>${x('stop')}<//>`
          : html`<${Loud} control disabled=${busy} onClick=${onOn}>${x('subscribe')}<//>`}
        <${Action} control onClick=${openUsageValue}>${x('show')}<//>
      <//>` : null}
    <//>`;
}

export default BenefitSection;
