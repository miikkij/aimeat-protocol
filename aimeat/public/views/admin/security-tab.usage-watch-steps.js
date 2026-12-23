/**
 * @file security-tab.usage-watch-steps.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The steps of the usage watch on the admin Security page: what the watch proposes,
 *   what holds now and what held, with the decisions on each (approve or decline a proposal, lift a
 *   step, answer a person's request to look at one again), and on one finding the steps the policy
 *   names and a step the operator takes by hand. Reads GET /v1/admin/usage-watch/steps and posts to
 *   /steps and /steps/:id/decide (routes/admin/usage-watch-steps.ts), the same service the MCP tool
 *   aimeat_admin_usage_watch_steps calls; reads again on the live domain `usage-watch`.
 * @structure StepsBlock({ busy, run, confirm }) · FindingSteps({ f, busy, run, confirm })
 * @usage html`<${StepsBlock} busy=${busy} run=${run} confirm=${confirm} />`
 * @version-history
 *   v1.1.0 — 2026-12-23 — A step that did not take effect and a planned step that was not taken say why
 *     (security review portion 49, F-d4b464b9bb).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { dateTime } from '/js/format.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { Select } from '/components/Select.js';
import { TextArea } from '/components/TextField.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space } from '/components/Layout.js';
import { List, Row, Name, Who, Cell, When } from '/components/List.js';

const html = htm.bind(h);
const S = (key, vars) => t('admin.usageWatch.steps.' + key, vars);
const STATUS_TONE = { proposed: 'attention', active: 'danger', lifted: 'off', declined: 'off', expired: 'off' };

/** What a step holds, in one line: the network, the account, the agent, and a blocked act. */
const targetLine = (s) => [s.target.source, s.target.account, s.target.actor, s.target.act].filter(Boolean).join(' · ') || '·';

/** One step opened: what holds, why, who took it, and the decisions it waits for. */
function StepPanel({ s, busy, decideStep }) {
  const [answer, setAnswer] = useState('');
  const openReview = s.review && !s.review.answered_at;
  return html`
    <${Note} kind="lead">${s.reason}<//>
    <${Facts} rows=${[
      { k: S('f.kind'), v: S('kind.' + s.kind), sub: S('what.' + s.kind) },
      { k: S('f.target'), v: targetLine(s), mono: true },
      { k: S('f.by'), v: s.by === 'watch' ? S('byWatch') : s.by, sub: S('via.' + s.via) },
      { k: S('f.created'), v: dateTime(s.created_at) },
      s.problem && { k: S('f.problem'), v: s.problem.message, sub: dateTime(s.problem.at) },
      s.until && { k: S('f.until'), v: dateTime(s.until) },
      s.notify_after && !s.notified_at && { k: S('f.deferred'), v: dateTime(s.notify_after) },
      s.notified_at && { k: S('f.notified'), v: dateTime(s.notified_at) },
      s.finding && { k: S('f.finding'), v: s.finding, mono: true },
      s.review && { k: S('f.review'), v: s.review.note, sub: s.review.answered_at ? S('answered', { answer: s.review.answer }) : S('reviewOpen') },
    ]} />
    <${Space} above="medium"><${Actions}>
      ${s.status === 'proposed' ? html`
        <${Loud} control disabled=${busy} onClick=${() => decideStep(s, 'approve')}>${S('approve')}<//>
        <${Action} disabled=${busy} onClick=${() => decideStep(s, 'decline')}>${S('decline')}<//>` : null}
      ${s.status === 'active' ? html`<${Action} disabled=${busy} onClick=${() => decideStep(s, 'lift')}>${S('lift')}<//>` : null}
    <//><//>
    ${openReview ? html`
      <${Space} above="medium">
        <${TextArea} label=${S('answerLabel')} hint=${S('answerHint')} rows=${2} value=${answer} onInput=${setAnswer} />
        <${Actions}><${Action} disabled=${busy || !answer.trim()} onClick=${() => decideStep(s, 'answer', answer)}>${S('answer')}<//><//>
      <//>` : null}`;
}

/** The steps: proposed first, then what holds, then the last ones that ended. */
export function StepsBlock({ busy, run, confirm }) {
  const [data, setData] = useState(/** @type {any} */ (null));
  const [openId, setOpenId] = useState('');
  const load = useCallback(() => apiGet('/v1/admin/usage-watch/steps')
    .then((r) => setData(r?.data ?? null)).catch((err) => swallowed('security-tab.usage-watch-steps: load', err)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['usage-watch', 'config'], load), [load]);

  const decideStep = (s, decision, answer) => {
    const post = () => run(() => apiPost(`/v1/admin/usage-watch/steps/${encodeURIComponent(s.id)}/decide`, { decision, ...(answer ? { answer } : {}) }), S('done.' + decision));
    if (decision === 'approve' || decision === 'lift') confirm(S(decision + 'Ask', { kind: S('kind.' + s.kind), target: targetLine(s) }), post, { title: S(decision), confirmLabel: S(decision) });
    else post();
  };

  if (!data) return null;
  const order = { proposed: 0, active: 1 };
  const ended = data.steps.filter((s) => !(s.status in order)).slice(0, 10);
  const rows = [...data.steps.filter((s) => s.status in order).sort((a, b) => order[a.status] - order[b.status]), ...ended];
  return html`
    <${SubHeading} level=${3}>${S('title')}<//>
    <${Note} kind="hint">${data.auto_steps.length ? S('auto', { list: data.auto_steps.map((k) => S('kind.' + k)).join(', ') }) : S('autoNone')}<//>
    <${List} cols="name-kind-id-when-state-doors" empty=${S('empty')}
      head=${[S('col.step'), S('col.via'), S('col.target'), S('col.when'), S('col.state')]}
      rows=${rows} render=${(s) => html`
        <${Row} key=${s.id} open=${openId === s.id} onToggle=${() => setOpenId(openId === s.id ? '' : s.id)}
          faded=${!(s.status in order)}
          panel=${openId === s.id ? html`<${StepPanel} s=${s} busy=${busy} decideStep=${decideStep} />` : null}>
          <${Name} attention=${s.status === 'proposed' || (s.review && !s.review.answered_at)}
            meta=${s.review && !s.review.answered_at ? S('reviewOpen') : ''}>${S('kind.' + s.kind)}<//>
          <${Cell} line><${Mark} kind="word">${S('via.' + s.via)}<//><//>
          <${Who}>${targetLine(s)}<//>
          ${s.until ? html`<${When}>${dateTime(s.until)}<//>` : html`<${Cell}>·<//>`}
          <${Cell} line><${Mark} kind="status" tone=${STATUS_TONE[s.status]}>${S('status.' + s.status)}<//><//>
        <//>`} />`;
}

/** The steps a step of this finding can be: those its caller and network leave room for. */
function kindsFor(f) {
  return [
    'mark',
    (f.source || f.owner) && 'slow',
    f.source && !f.owner && 'block_source',
    f.actor_kind === 'agent' && f.actor && 'stop_agent',
    f.owner && 'suspend',
  ].filter(Boolean);
}

/** On one finding: the steps the policy names, and a step taken by hand. */
export function FindingSteps({ f, busy, run, confirm }) {
  const kinds = kindsFor(f);
  const [kind, setKind] = useState(kinds[0]);
  const [hours, setHours] = useState('24');
  const take = () => {
    const target = kind === 'block_source' ? { source: f.source }
      : kind === 'stop_agent' ? { actor: f.actor, account: f.owner }
        : kind === 'suspend' ? { account: f.owner }
          : kind === 'slow' ? (f.owner ? { account: f.owner } : { source: f.source })
            : { ...(f.source ? { source: f.source } : {}), ...(f.owner ? { account: f.owner } : {}) };
    const post = () => run(() => apiPost('/v1/admin/usage-watch/steps', { kind, target, hours: Number(hours), reason: f.reason, finding: f.id }), S('done.take'));
    confirm(S('takeAsk', { kind: S('kind.' + kind), target: targetLine({ target }) }), post, { title: S('take'), confirmLabel: S('take') });
  };
  return html`
    ${f.steps?.length ? html`<${Note}>${S('planned', { list: f.steps.map((p) => `${S('kind.' + p.kind)} (${p.refused ? S('plannedRefused', { why: p.refused }) : S(p.step ? (p.auto ? 'plannedTaken' : 'plannedProposed') : 'plannedWould')})`).join(', ') })}<//>` : null}
    <${Space} above="small"><${Actions}>
      <${Select} fit ariaLabel=${S('kindLabel')} value=${kind} onChange=${setKind} options=${kinds.map((k) => [k, S('kind.' + k)])} />
      <${Select} fit ariaLabel=${S('hoursLabel')} value=${hours} onChange=${setHours}
        options=${[['1', S('hours.1')], ['24', S('hours.24')], ['72', S('hours.72')], ['0', S('hours.0')]]} />
      <${Action} disabled=${busy || !kind} onClick=${take}>${S('take')}<//>
    <//><//>`;
}
