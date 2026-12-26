/**
 * @file public/views/profile/reports-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settings & Controls page "Reports": the person's report subscriptions, one memory record
 *   each under `reports.sub.<id>` (services/reports/subscriptions.ts). The person's AI makes and changes
 *   them in chat; this page shows every one in its scope (own work, a workspace, an organism, the whole
 *   AIMEAT), when it goes out and to whom, when it last went out or why it did not, and holds the
 *   controls that need a screen: pause, resume and remove.
 *
 *   EVERY WRITE IS THE WHOLE RECORD ON ITS VERSION (PUT /v1/memory/:key with `version`): a version the
 *   scheduler or the AI wrote meanwhile answers 409 VERSION_CONFLICT, and the page reads the list again.
 *
 *   LIVE: read again on the `memory` domain of the `aimeat-live-update` event, so a subscription the AI
 *   saves in chat shows here without a reload. No timer.
 *
 *   SECTIONS 02 AND 03 are the value report with the time AI saved: the month's benefit report with
 *   its ready monthly subscription on one press (reports/benefit-section.js), and where the time is
 *   counted from, with the default minutes per kind of result a person can change
 *   (reports/time-defaults-section.js). Both read the person's own value report over the last 30 days.
 * @structure x · subOf · whenWords · scopeWords · stateOf · ReportsTab (default)
 * @usage registered in profile.js TABS as id 'reports', listed in the Business group of SIDEBAR_GROUPS.
 * @version-history
 *   v1.4.1 — 2026-12-26 — The skip code `admin-to-self-only` is worded: an admin who is not an owner
 *     named recipients other than themselves (security review U5 decision 1, C3).
 *   v1.4.0 — 2026-12-05 — Sections 02 (the month's benefit report, the monthly subscription on one
 *     press) and 03 (where the time saved is counted from: goals' baselines and the default minutes
 *     per kind of result, with change, remove and set); a report's contents name `time` too (the
 *     filter knew five names, so the monthly report's row said only "what AI made").
 *   v1.3.0 — 2026-11-27 — A report's organism is named in words (orgWords): its name, "a removed
 *     organism" when the scheduler found it gone, "an organism you cannot see" otherwise; the row
 *     showed its id ("Organism org-seed-missing").
 *   v1.2.0 — 2026-11-27 — With no report the strip is not drawn (FigureStrip hideZeros) and the list's
 *     empty line is the page; a report that did not go out comes first in the list, the paused ones
 *     last; the one-entry contents rail goes.
 *   v1.1.0 — 2026-11-27 — The page leads with where things stand: a figure strip (reports and how many
 *     are paused, how many did not go out last time, when one last went out) from the list it already
 *     reads, then the list as section 01 (rp-list) with the contents rail. No control was removed.
 *   v1.0.0 — 2026-11-20 — Initial (wish-ai-n-hy-ty-n-kyy-kulu-hy-ty-ja-k-yt-n-rytmi, phase 4).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { date, time } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { getOrganismsTab } from '/js/services/organisms.js';
import { useConfirm } from '/components/Modal.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { PageSection } from '/components/PageSection.js';
import { PageStart } from '/components/PageStart.js';
import { List, Row, Name, Desc, Cell, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { BenefitSection, nextSend } from './reports/benefit-section.js';
import { TimeDefaultsSection, KEY as DEFAULTS_KEY } from './reports/time-defaults-section.js';
import { lastDays } from './value-words.js';

const x = (k, v) => t('reports.' + k, v);
const PREFIX = 'reports.sub.';
/** The ready monthly subscription (services/reports/subscriptions.ts REPORT_PRESETS). */
const MONTHLY = 'monthly-benefit';
const CONTENTS = ['value', 'data', 'rhythm', 'goals', 'measures', 'time'];
const enc = encodeURIComponent;
const SKIPS = ['nothing', 'not-operator', 'organism-gone', 'not-organism-owner', 'admin-to-self-only', 'no-workspace-read', 'invalid'];

/** A memory row as the page reads a subscription; the scheduler checks the same record again at every send. */
function subOf(row) {
  const v = row?.value;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const id = String(row.key).slice(PREFIX.length);
  return { key: row.key, id, version: row.version, value: v, name: typeof v.name === 'string' && v.name.trim() ? v.name.trim() : id };
}

/** "Every Monday at 09:00": the UTC hour the record holds, on the reader's own clock. */
function whenWords(v) {
  const at = new Date();
  at.setUTCHours(Number.isInteger(v.hour) ? v.hour : 7, 0, 0, 0);
  const clock = time(at, { hour: '2-digit', minute: '2-digit' });
  if (v.cadence === 'weekly') {
    // 2026-11-23 is a Monday: weekday 1..7 lands on Monday..Sunday.
    const day = new Date(Date.UTC(2026, 10, 22 + (Number.isInteger(v.weekday) ? v.weekday : 1), 12));
    return x('cadence.weekly', { day: date(day, { weekday: 'long' }), time: clock });
  }
  if (v.cadence === 'monthly') return x('cadence.monthly', { d: Number.isInteger(v.monthDay) ? v.monthDay : 1, time: clock });
  if (v.cadence === 'cron') return x('cadence.cron', { cron: String(v.cron ?? '') });
  if (['daily', 'every-other-day', 'burst'].includes(v.cadence)) return x('cadence.' + v.cadence, { time: clock });
  return x('cadence.unknown');
}

/**
 * The organism a report names: its name when the person can see it, the suffix of the scope's own
 * words for a removed organism (the scheduler found it gone) or one the person's list does not hold,
 * and '…' while the list is read. Never its id ("Organism org-seed-missing"). `orgNames` is null
 * until the person's organisms are read.
 */
function orgWords(v, orgNames) {
  if (orgNames && orgNames[v.orgId]) return { org: orgNames[v.orgId] };
  if (v.lastSkip === 'organism-gone') return { suffix: 'Gone' };
  return orgNames ? { suffix: 'Unseen' } : { org: '…' };
}

/** Whose work the report covers, with the organism's name when the person can see it. */
function scopeWords(v, orgNames) {
  if (v.scope === 'organism' || v.scope === 'workspace') {
    const w = orgWords(v, orgNames);
    return w.suffix ? x(`scope.${v.scope}${w.suffix}`) : x('scope.' + v.scope, { org: w.org });
  }
  if (v.scope === 'node') return x('scope.node');
  return x('scope.own');
}

/** The state mark and the line under the name: paused, not sent and why, or when it last went out. */
function stateOf(v) {
  if (v.paused === true) return { tone: 'off', word: x('state.paused') };
  if (typeof v.lastSkip === 'string' && v.lastSkip !== 'nothing') return { tone: 'attention', word: x('state.skipped') };
  return { tone: 'fine', word: x('state.on') };
}

/** The list order of the states: not sent first, then on, then paused. */
const STATE_RANK = { attention: 0, fine: 1, off: 2 };

function lastWords(v) {
  if (typeof v.lastSkip === 'string' && SKIPS.includes(v.lastSkip)) {
    return x('skip.' + v.lastSkip, { detail: typeof v.lastSkipDetail === 'string' ? v.lastSkipDetail : '' });
  }
  return v.lastSentAt ? x('lastSent', { when: date(v.lastSentAt) }) : x('never');
}

export default function ReportsTab({ showToast }) {
  const { confirm, ConfirmUI } = useConfirm();
  const toast = (msg, isError) => showToast?.(msg, isError);
  const [items, setItems] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [orgNames, setOrgNames] = useState(null);

  const load = useCallback(async () => {
    try {
      const rows = (await apiGet(`/v1/memory?prefix=${enc(PREFIX)}&limit=200`))?.data?.items || [];
      // A report that did not go out comes first (it needs a look), then the ones on, the paused
      // ones last; by name within each.
      setItems(rows.map(subOf).filter(Boolean).sort((a, b) =>
        (STATE_RANK[stateOf(a.value).tone] - STATE_RANK[stateOf(b.value).tone]) || a.name.localeCompare(b.name)));
      setFailed(false);
    } catch (e) { swallowed('reports-tab: list', e); setFailed(true); }
  }, []);

  // The person's own value report over the last 30 days (sections 02 and 03) and the record of the
  // default minutes, which the page reads only to write it back on its version.
  const [value, setValue] = useState(null);
  const [valueFailed, setValueFailed] = useState(false);
  const [defaults, setDefaults] = useState(null);
  const loadValue = useCallback(async () => {
    const { from, to } = lastDays(30);
    try {
      const [report, rows] = await Promise.all([
        apiGet(`/v1/usage/summary?report=value&from=${from}&to=${to}`),
        apiGet(`/v1/memory?prefix=${enc(DEFAULTS_KEY)}&limit=5`),
      ]);
      setValue(report?.data ?? null);
      const rec = (rows?.data?.items || []).find((r) => r.key === DEFAULTS_KEY);
      setDefaults(rec ? { version: rec.version, value: rec.value } : null);
      setValueFailed(!report?.data);
    } catch (e) { swallowed('reports-tab: value report', e); setValueFailed(true); }
  }, []);

  const loadAll = useCallback(() => Promise.all([load(), loadValue()]), [load, loadValue]);
  useEffect(() => { loadAll(); }, [loadAll]);
  const liveRef = useRef(loadAll);
  liveRef.current = loadAll;
  useEffect(() => onLiveUpdate(['memory'], () => liveRef.current()), []);

  // An organism's name, read only when a subscription names one.
  const needsOrgs = (items || []).some((s) => s.value.orgId);
  useEffect(() => {
    if (!needsOrgs) return undefined;
    let live = true;
    getOrganismsTab()
      .then((tab) => { if (live) setOrgNames(Object.fromEntries((tab?.mine || []).map((o) => [o.id, o.name]))); })
      .catch((e) => { swallowed('reports-tab: organisms', e); if (live) setOrgNames({}); });
    return () => { live = false; };
  }, [needsOrgs]);

  const setPaused = async (s, paused) => {
    setBusy(true);
    try {
      await apiPut(`/v1/memory/${enc(s.key)}`, { value: { ...s.value, paused }, version: s.version });
      toast(x(paused ? 'pausedToast' : 'resumedToast', { name: s.name }));
    } catch (e) {
      toast(e?.code === 'VERSION_CONFLICT' ? x('conflict') : (e?.message || x('failed')), true);
    } finally { setBusy(false); await load(); }
  };

  // The ready monthly benefit report, on with one press: the preset's record as the node gives it
  // (GET /v1/usage/reports, fields spelled out so the list above reads it like any other), or
  // `paused` taken off the one that exists. Off sets `paused`, so the day it last went out stays.
  const monthly = (items || []).find((s) => s.id === MONTHLY) || null;
  const monthlyOn = async () => {
    setBusy(true);
    try {
      let v;
      if (monthly) {
        v = { ...monthly.value, paused: false };
        await apiPut(`/v1/memory/${enc(monthly.key)}`, { value: v, version: monthly.version });
      } else {
        const preset = ((await apiGet('/v1/usage/reports'))?.data?.subscriptions?.presets || []).find((p) => p.id === MONTHLY);
        if (!preset) throw new Error(x('failed'));
        // The name is the person's to read in the list and in the notification's title: in their language.
        v = { ...preset.value, name: x('benefit.title') };
        await apiPost('/v1/memory', { key: preset.key, value: v });
      }
      toast(x('benefit.onToast', { next: date(nextSend(v)) }));
    } catch (e) {
      toast(e?.code === 'VERSION_CONFLICT' ? x('conflict') : (e?.message || x('failed')), true);
    } finally { setBusy(false); await load(); }
  };
  const monthlyOff = async () => {
    if (!monthly) return;
    setBusy(true);
    try {
      await apiPut(`/v1/memory/${enc(monthly.key)}`, { value: { ...monthly.value, paused: true }, version: monthly.version });
      toast(x('benefit.offToast'));
    } catch (e) {
      toast(e?.code === 'VERSION_CONFLICT' ? x('conflict') : (e?.message || x('failed')), true);
    } finally { setBusy(false); await load(); }
  };

  const remove = (s) => confirm(x('deleteConfirm', { name: s.name }), async () => {
    setBusy(true);
    try {
      await apiDelete(`/v1/memory/${enc(s.key)}`);
      toast(x('deletedToast', { name: s.name }));
    } catch (e) { toast(e?.message || x('failed'), true); } finally { setBusy(false); await load(); }
  }, { danger: true, title: x('delete'), confirmLabel: x('delete') });

  const row = (s) => {
    const v = s.value;
    const st = stateOf(v);
    const to = ['me', 'owners', 'members', 'operators'].includes(v.recipients) ? v.recipients : 'me';
    const what = (Array.isArray(v.contents) ? v.contents : []).filter((c) => CONTENTS.includes(c)).map((c) => x('content.' + c)).join(', ');
    return html`
      <${Row} key=${s.key} faded=${v.paused === true}>
        <${Name} meta=${scopeWords(v, orgNames)}>${s.name}<//>
        <${Desc} sub=${lastWords(v)}>${[whenWords(v), x('to.' + to), what].filter(Boolean).join(' · ')}<//>
        <${Cell}><${Mark} kind="status" tone=${st.tone}>${st.word}<//><//>
        <${Doors}>
          <${Action} small row disabled=${busy} onClick=${() => setPaused(s, v.paused !== true)}>${v.paused === true ? x('resume') : x('pause')}<//>
          <${Action} small row disabled=${busy} onClick=${() => remove(s)}>${x('delete')}<//>
        <//>
      <//>`;
  };

  // The figures under the head, from the list the page already read: how many reports there are (and
  // how many are paused), how many did not go out last time, and when one last went out.
  const all = items || [];
  const paused = all.filter((s) => s.value.paused === true).length;
  const skipped = all.filter((s) => stateOf(s.value).tone === 'attention').length;
  const lastSent = all.map((s) => s.value.lastSentAt).filter((d) => typeof d === 'string' && d).sort().pop();
  const strip = failed ? null : !items ? html`<${FigureStrip} loading=${3} />` : html`<${FigureStrip} wrap hideZeros items=${[
    { key: 'subs', n: all.length, label: x('stripSubs'), sub: paused ? x('stripPaused', { n: paused }) : undefined },
    { key: 'skipped', n: skipped, tone: skipped ? 'notice' : undefined, label: x('stripSkipped'), sub: skipped ? x('stripSkippedSub') : undefined },
    lastSent
      ? { key: 'last', n: date(lastSent), tone: 'coral', label: x('stripLast') }
      : { key: 'last', n: '·', tone: 'dim', label: x('stripLast'), sub: x('never') },
  ]} />`;

  return html`
    <${SettingsPage} name="reports"
      crumb=${[t('nav.profile'), t('profile.landing.menuBusiness'), t('profile.tabs.reports')]}
      title=${t('profile.tabs.reports')} help="concept.reportSubscription" desc=${x('desc')}
      strip=${strip}
      start=${html`<${PageStart} id="reports" done=${items ? items.length > 0 : null} />`}
      after=${html`<${ConfirmUI} />`}>
      ${/* The subscriptions are the page: the AI makes them in chat, and here a person sees each one's
            state and pauses or removes it. */''}
      <${PageSection} id="rp-list" num="01" first title=${x('secList')} count=${items ? all.length : undefined}>
      ${failed ? html`<${Note} kind="quiet">${x('failed')}<//>` : null}
      <${List} cols="name-desc-state-doors" loading=${!items && !failed ? x('loading') : false}
        head=${[x('col.name'), x('col.when'), x('col.state'), '']}
        empty=${html`<${Note} kind="quiet"><b>${x('emptyLead')}</b> ${x('emptyBody')}<//>`}>
        ${(items || []).map(row)}
      <//>
      <//>
      <${BenefitSection} value=${value} failed=${valueFailed && !value} sub=${monthly} when=${monthly ? whenWords(monthly.value) : ''}
        busy=${busy} onOn=${monthlyOn} onOff=${monthlyOff} />
      <${TimeDefaultsSection} time=${value?.time_saved} failed=${valueFailed && !value} record=${defaults}
        onChanged=${loadValue} toast=${toast} confirm=${confirm} />
    <//>`;
}
