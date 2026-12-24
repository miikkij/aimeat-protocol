/**
 * @file security-tab.usage-watch.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch on the admin Security page: whether the node watches what its callers
 *   do and judges it as attacking or harmful use, what it found (open findings first, most severe
 *   first), one finding opened with the acts it rests on and the decisions on it (confirm as an
 *   incident, dismiss, correct the class), and one network's or one caller's timeline. Reads
 *   GET /v1/admin/usage-watch, /findings and /timeline (routes/admin/usage-watch.ts), the same service
 *   the MCP tool aimeat_admin_usage_watch calls, and reads again on the live domain `usage-watch`.
 * @structure UsageWatchSection({ number, confirm, onOk, onError })
 * @usage html`<${UsageWatchSection} number="09" confirm=${confirm} onOk=${showOk} onError=${showErr} />`
 * @version-history
 *   v1.1.2 — 2026-12-24 — A finding of an attack or of harmful use from a known source says that it keeps its
 *     severity (security review, item 49.2).
 *   v1.1.1 — 2026-12-23 — A finding stored without tags opens (security review portion 49, F-542494f5c9).
 *   v1.1.0 — 2026-12-17 — The steps (security-tab.usage-watch-steps.js): the list under the findings,
 *     and on one finding the steps its policy names and a step taken by hand.
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { num, dateTime } from '/js/format.js';
import { Section } from '/components/Section.js';
import { Readings } from '/components/Readings.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Marks } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { Select } from '/components/Select.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space } from '/components/Layout.js';
import { List, Row, Name, Who, Cell, Num, When } from '/components/List.js';
import { StepsBlock, FindingSteps } from './security-tab.usage-watch-steps.js';

const html = htm.bind(h);
const U = (key, vars) => t('admin.usageWatch.' + key, vars);
const SEVERITY_TONE = { critical: 'danger', high: 'danger', medium: 'attention', low: 'off', info: 'off' };
const CLASSES = ['attack', 'malicious', 'suspicious', 'harmless'];

/** The line under an act: its status and code, and its target when the act does not already name it. */
const actLine = (a) => [a.status ? String(a.status) : '', a.code, a.target && !String(a.act).endsWith(a.target) ? a.target : '']
  .filter(Boolean).join(' · ');

/** The finding's caller or network in words: the person or agent, else the network. */
const whoOf = (f) => f.actor || f.source || U('unknown');

/** One finding opened: the reason, what it rests on, what it is linked to, and the decisions. */
function FindingPanel({ f, busy, decide, openTimeline, run, confirm }) {
  const [cls, setCls] = useState(f.class);
  const open = f.status === 'open';
  return html`
    <${Note} kind="lead">${f.reason}<//>
    <${Facts} rows=${[
      { k: U('f.rule'), v: f.rule, mono: true, sub: U('kind.' + f.kind) },
      { k: U('f.judged'), v: html`<${Marks}><${Mark} kind="status" tone=${SEVERITY_TONE[f.severity]}>${U('sev.' + f.severity)}<//><${Mark}>${U('class.' + f.class)}<//><//>`,
        sub: f.rule_severity !== f.severity || f.rule_class !== f.class ? U('f.ruleSaid', { severity: U('sev.' + f.rule_severity), cls: U('class.' + f.rule_class) }) : '' },
      { k: U('f.mode'), v: U('mode.' + f.mode) },
      f.known && { k: U('f.known'), v: f.known, mono: true, sub: U(['info', 'low'].includes(f.severity) ? 'f.knownWhy' : 'f.knownWhyAttack') },
      f.own_automation && { k: U('f.own'), v: U('f.ownWhy') },
      { k: U('f.related'), v: [...f.related.actors, ...f.related.sources].join(', ') || '·', sub: f.related.basis ? U('f.basis', { basis: f.related.basis }) : '' },
      { k: U('f.tags'), v: [...(f.tags?.attack ?? []), ...(f.tags?.atlas ?? []), ...(f.tags?.owasp_llm ?? []), ...(f.tags?.appsensor ?? [])].join(' · ') || '·', mono: true },
      f.incident && { k: U('f.incident'), v: f.incident, mono: true },
      f.corrected && { k: U('f.corrected'), v: U('class.' + f.corrected.class), sub: [f.corrected.by, f.corrected.note].filter(Boolean).join(' · ') },
      f.model && { k: U('f.model'), v: U('f.modelValue', { cls: U('class.' + f.model.class), pct: Math.round(f.model.confidence * 100) }), sub: f.model.why },
    ]} />
    <${SubHeading} level=${4}>${tn('admin.usageWatch.evidence', f.evidence.length)}<//>
    <${List} cols="when-kind-name-who" dense
      head=${[U('col.time'), U('col.stream'), U('col.act'), U('col.who')]}
      rows=${f.evidence} render=${(e, i) => html`
        <${Row} key=${`${e.ref}|${i}`}>
          <${When}>${dateTime(e.at)}<//>
          <${Cell} line><${Mark} kind="word">${U('stream.' + e.stream)}<//><//>
          <${Name} asKey meta=${actLine(e)}>${e.act}<//>
          <${Who} sub=${e.source}>${e.actor || '·'}<//>
        <//>`} />
    <${Space} above="medium"><${Actions}>
      ${open && !f.incident ? html`<${Loud} control disabled=${busy} onClick=${() => decide(f, 'confirm')}>${U('confirm')}<//>` : null}
      ${open ? html`<${Action} disabled=${busy} onClick=${() => decide(f, 'dismiss')}>${U('dismiss')}<//>` : null}
      ${f.source ? html`<${Action} soft onClick=${() => openTimeline({ source: f.source })}>${U('timelineSource')}<//>` : null}
      ${f.actor ? html`<${Action} soft onClick=${() => openTimeline({ actor: f.actor })}>${U('timelineActor')}<//>` : null}
    <//><//>
    <${Space} above="small"><${Actions}>
      <${Select} fit ariaLabel=${U('correctLabel')} value=${cls} onChange=${setCls}
        options=${CLASSES.map((c) => [c, U('class.' + c)])} />
      <${Action} disabled=${busy || cls === f.class} onClick=${() => decide(f, 'correct', cls)}>${U('correct')}<//>
    <//><//>
    <${FindingSteps} f=${f} busy=${busy} run=${run} confirm=${confirm} />`;
}

/** One network's or one caller's acts, newest first, with the findings that name them. */
function TimelineView({ tl, close }) {
  return html`
    <${SubHeading} level=${3}>${U('timelineTitle', { who: tl.query.actor || tl.query.source })}<//>
    <${Note} kind="hint">${U('timelineLead', { lines: num(tl.total), findings: num(tl.findings.length) })}<//>
    ${tl.related.actors.length || tl.related.sources.length ? html`
      <${Note}>${U('timelineRelated', { list: [...tl.related.actors, ...tl.related.sources].join(', ') })}<//>` : null}
    <${List} cols="when-kind-name-who" dense empty=${U('timelineEmpty')}
      head=${[U('col.time'), U('col.stream'), U('col.act'), U('col.who')]}
      rows=${tl.lines} render=${(l, i) => html`
        <${Row} key=${`${l.ref}|${i}`}>
          <${When}>${dateTime(l.at)}<//>
          <${Cell} line><${Mark} kind="word">${U('stream.' + l.stream)}<//><//>
          <${Name} asKey meta=${actLine(l)}>${l.act}<//>
          <${Who} sub=${l.source}>${l.actor || '·'}<//>
        <//>`} />
    <${Space} above="small"><${Action} soft onClick=${close}>${U('timelineClose')}<//><//>`;
}

/**
 * @param {{ number?: string, confirm: (message: string, onConfirm: () => void, opts?: any) => void,
 *   onOk?: (text: string) => void, onError?: (text: string) => void }} props
 */
export function UsageWatchSection({ number, confirm, onOk, onError }) {
  const [ov, setOv] = useState(/** @type {any} */ (null));
  const [found, setFound] = useState(/** @type {any} */ (null));
  const [showAll, setShowAll] = useState(false);
  const [openId, setOpenId] = useState('');
  const [busy, setBusy] = useState(false);
  const [tl, setTl] = useState(/** @type {any} */ (null));

  const load = useCallback(() => Promise.all([
    apiGet('/v1/admin/usage-watch'),
    apiGet(`/v1/admin/usage-watch/findings?limit=200${showAll ? '' : '&status=open'}`),
  ]).then(([o, f]) => { setOv(o?.data ?? null); setFound(f?.data ?? null); })
    .catch((err) => swallowed('security-tab.usage-watch: load', err)), [showAll]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['usage-watch', 'config'], load), [load]);

  const run = async (call, done) => {
    if (busy) return;
    setBusy(true);
    try { await call(); onOk?.(done); await load(); }
    catch (err) { onError?.(err?.message || t('common.error')); }
    finally { setBusy(false); }
  };
  const decide = (f, decision, cls) => {
    const post = () => run(() => apiPost(`/v1/admin/usage-watch/findings/${encodeURIComponent(f.id)}/decide`, { decision, ...(cls ? { class: cls } : {}) }), U('decided.' + decision));
    if (decision === 'confirm') confirm(U('confirmAsk', { title: f.title }), post, { title: U('confirm'), confirmLabel: U('confirm') });
    else if (decision === 'dismiss') confirm(U('dismissAsk', { title: f.title }), post, { title: U('dismiss'), confirmLabel: U('dismiss') });
    else post();
  };
  const openTimeline = (q) => apiGet(`/v1/admin/usage-watch/timeline?${new URLSearchParams(q)}`)
    .then((r) => setTl(r?.data ?? null)).catch((err) => onError?.(err?.message || t('common.error')));
  const demo = () => confirm(U('demoAsk'), () => run(() => apiPost('/v1/admin/usage-watch/profile', { profile: 'demo' }), U('demoDone')),
    { title: U('demo'), confirmLabel: U('demo') });

  if (!ov || !found) return html`<${Section} id="adm-sec-usage-watch" num=${number} title=${U('title')}><${Note} kind="loading" /><//>`;

  const st = ov.status;
  const on = ov.settings.mode !== 'off';
  const sev = ov.open.by_severity;
  const serious = (sev.critical ?? 0) + (sev.high ?? 0);
  return html`
    <${Section} id="adm-sec-usage-watch" num=${number} title=${U('title')}>
      <${Note} kind="lead">${U('lead')}<//>
      ${st.errors > 0 || st.store.write_errors > 0 ? html`<${Note} kind="state" tone="danger">${U('faults', { errors: num(st.errors), writes: num(st.store.write_errors), last: st.last_error || st.store.last_error })}<//>` : null}
      <${Readings} rows=${[
        { key: 'mode', name: U('modeName'), why: U('modeWhy.' + ov.settings.mode), value: U('mode.' + ov.settings.mode) },
        { key: 'open', name: U('openName'), why: U('openWhy', { serious: num(serious), all: num(ov.open.total) }), value: num(ov.open.total),
          mark: serious ? html`<${Mark} kind="status" tone="danger">${U('sev.high')}<//>` : undefined },
        { key: 'acts', name: U('actsName'), why: U('actsWhy', { matched: num(st.matched), findings: num(st.findings) }), value: num(st.events) },
        { key: 'rules', name: U('rulesName'), why: ov.rule_problems.length ? U('rulesProblems', { n: ov.rule_problems.length }) : U('rulesWhy'), value: num(ov.rules.length) },
        { key: 'ip', name: U('ipName'), why: U('ipWhy'), value: `/${ov.settings.ip_precision.v4} · /${ov.settings.ip_precision.v6}`, last: true },
      ]} />
      ${on ? null : html`
        <${Note} kind="hint">${U('offHint')}<//>
        <${Space} above="medium" below="large"><${Actions}><${Loud} control disabled=${busy} onClick=${demo}>${U('demo')}<//><//><//>`}
      <${SubHeading} level=${3}>${U(showAll ? 'allTitle' : 'openTitle')}<//>
      <${Actions}><${Action} soft onClick=${() => setShowAll(!showAll)}>${U(showAll ? 'showOpen' : 'showAll')}<//><//>
      <${List} cols="name-who-state-count-when-doors" empty=${U(on ? 'empty' : 'emptyOff')}
        head=${[U('col.finding'), U('col.who'), U('col.severity'), { label: U('col.count'), num: true }, U('col.last')]}
        rows=${found.items} render=${(f) => html`
          <${Row} key=${f.id} open=${openId === f.id} onToggle=${() => setOpenId(openId === f.id ? '' : f.id)}
            faded=${f.status !== 'open'}
            panel=${openId === f.id ? html`<${FindingPanel} f=${f} busy=${busy} decide=${decide} openTimeline=${openTimeline} run=${run} confirm=${confirm} />` : null}>
            <${Name} attention=${f.severity === 'high' || f.severity === 'critical'}
              meta=${[U('class.' + f.class), U('mode.' + f.mode), f.status !== 'open' ? U('status.' + f.status) : ''].filter(Boolean).join(' · ')}>${f.title}<//>
            <${Who} sub=${f.actor ? f.source : ''}>${whoOf(f)}<//>
            <${Cell} line><${Mark} kind="status" tone=${SEVERITY_TONE[f.severity]}>${U('sev.' + f.severity)}<//><//>
            <${Num}>${num(f.count)}<//>
            <${When}>${dateTime(f.last_at)}<//>
          <//>`} />
      ${found.dropped ? html`<${Note} kind="hint">${U('dropped', { n: num(found.dropped) })}<//>` : null}
      ${tl ? html`<${TimelineView} tl=${tl} close=${() => setTl(null)} />` : null}
      ${on ? html`<${StepsBlock} busy=${busy} run=${run} confirm=${confirm} />` : null}
      <${Note} kind="hint">${U('chat')}<//>
    <//>`;
}

export default UsageWatchSection;
