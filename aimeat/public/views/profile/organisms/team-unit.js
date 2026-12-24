/**
 * @file public/views/profile/organisms/team-unit.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section of a team's page about the unit it belongs to and the teams that belong to it.
 *   A member sees who in the unit took each blocker and the unit's decisions; a lead also decides here:
 *   which unit the team belongs to and what it shows there, which teams are taken in, who takes a
 *   blocker forward, and whether the team adopts a decision of the unit.
 *   Reads GET /v1/teams/:id/unit and writes through the routes of routes/organisms/team-unit.ts; the same is
 *   done in an AI chat with aimeat_team_unit.
 * @structure useUnit · unitWaits · TeamUnit
 * @usage const unit = useUnit(team ? org.id : null); … html`<${TeamUnit} orgId=${org.id} unit=${unit} members=${…} num=${…} />`
 * @version-history
 *   v1.0.1 — 2026-12-24 — A blocker whose record in the unit the reader may not read says that somebody has it.
 *   v1.0.0 — 2026-12-24 — Initial (wish-tieto-kulkee-projektista-tiimiin-ja-yksikk-n).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost, apiDelete } from '/js/api.js';
import { date } from '/js/format.js';
import { writerName } from '/js/page-authorship.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { SubHeading } from '/components/SubHeading.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { Stack, Row } from '/components/Layout.js';
import { Switch } from '/components/Switch.js';
import { Select } from '/components/Select.js';
import { TextArea, TextField } from '/components/TextField.js';
import { Action, Actions, Loud } from '/components/Action.js';

const html = htm.bind(h);
const u = (key, vars) => t(`organisms.team.unit.${key}`, vars);

/** What the reader sees between this team and its unit, and a way to read it again. */
export function useUnit(orgId) {
  const [view, setView] = useState(null);
  const reload = useCallback(async () => {
    if (!orgId) return;
    try {
      const r = await apiGet(`/v1/teams/${encodeURIComponent(orgId)}/unit`);
      setView(r?.data ?? null);
    } catch (err) { swallowed('team-unit: read', err); }
  }, [orgId]);
  useEffect(() => {
    if (!orgId) { setView(null); return undefined; }
    reload();
    return onLiveUpdate(['organisms'], reload);
  }, [orgId, reload]);
  return { view, reload };
}

const untaken = (view) => (view?.teams ?? []).flatMap((tm) => tm.blockers.filter((b) => b.kind === 'blocker' && !b.done && !b.taken).map((b) => ({ ...b, tm })));
const asking = (view) => (view?.teams ?? []).filter((tm) => tm.state === 'asked');
const unanswered = (view) => (view?.you_lead ? (view.unit?.decisions ?? []).filter((d) => d.state === 'open') : []);

/** How many decisions wait for the reader here. */
export const unitWaits = (view) => untaken(view).length + asking(view).length + unanswered(view).length;
/** Whether the section has anything for the reader: always for a lead, for a member once there is a unit. */
export const unitShown = (view) => !!view && (view.you_lead || !!view.unit);

/** A yes on the row, and a no that asks its reason first. */
function YesNo({ name, children, yes, no, reasonLabel, sendNo, busy, onYes, onNo }) {
  const [form, setForm] = useState(false);
  const [reason, setReason] = useState('');
  const doors = form ? html`
    <${Loud} control disabled=${busy || !reason.trim()} onClick=${() => onNo(reason.trim())}>${sendNo}<//>
    <${Action} small control onClick=${() => setForm(false)}>${u('cancel')}<//>` : html`
    <${Loud} control disabled=${busy} onClick=${onYes}>${yes}<//>
    <${Action} small control disabled=${busy} onClick=${() => setForm(true)}>${no}<//>`;
  return html`
    <${Box} tone="decide" name=${name} doors=${doors}>
      <${Stack} gap="medium">
        ${children}
        ${form ? html`<${TextArea} label=${reasonLabel} rows=${2} grow value=${reason} maxLength=${300} onInput=${setReason} />` : null}
      <//>
    <//>`;
}

const blockerFacts = (b, teamName) => [
  teamName ? { key: 'team', k: u('team'), v: teamName } : null,
  { key: 'kind', k: u('type'), v: u(`kind.${b.kind}`) },
  b.notes ? { key: 'notes', k: u('details'), v: b.notes } : null,
  { key: 'at', k: u('written'), v: date(b.at) },
].filter(Boolean);

/** A blocker nobody has: the lead takes it, or gives it to a member of the unit. */
function TakeBox({ row, members, me, busy, act }) {
  const [who, setWho] = useState(me);
  return html`
    <${Box} tone="decide" name=${row.title} doors=${html`
      <${Loud} control disabled=${busy} onClick=${() => act('/blockers', { team: row.tm.organism_id, item: row.id, who })}>${u('take')}<//>`}>
      <${Stack} gap="medium">
        <${Facts} wide rows=${blockerFacts(row, row.tm.name)} />
        ${members.length > 1 ? html`<${Select} label=${u('whoTakes')} value=${who} onChange=${setWho} options=${members.map((m) => [m, m === me ? u('meNamed', { name: m }) : m])} />` : null}
      <//>
    <//>`;
}

// The node names nobody when the reader may not read the unit's own record of the blocker.
const takenWords = (b) => (b.done ? u('done') : b.taken?.answer ? u('answered', { who: writerName(b.taken.who), answer: b.taken.answer })
  : b.taken && !b.taken.who ? u('takenHidden', { date: date(b.taken.at) }) : b.taken ? u('takenBy', { who: writerName(b.taken.who), date: date(b.taken.at) }) : u('nobody'));

/** A blocker with an owner in the unit; the lead writes the answer when it is settled. */
function TakenRow({ row, canAnswer, busy, act }) {
  const [form, setForm] = useState(false);
  const [answer, setAnswer] = useState('');
  const send = async () => { if (await act('/blockers', { team: row.tm.organism_id, item: row.id, answer: answer.trim() })) setForm(false); };
  const doors = !canAnswer || row.done || !row.taken?.who || row.taken.answer ? null : form ? html`
    <${Loud} control disabled=${busy || !answer.trim()} onClick=${send}>${u('sendAnswer')}<//>
    <${Action} small control onClick=${() => setForm(false)}>${u('cancel')}<//>`
    : html`<${Action} small onClick=${() => setForm(true)}>${u('answer')}<//>`;
  return html`
    <${Box} tone="row" name=${row.title} doors=${doors}>
      <${Note} kind="quiet">${[row.tm?.name, u(`kind.${row.kind}`), takenWords(row)].filter(Boolean).join(' · ')}<//>
      ${form ? html`<${TextArea} label=${u('answerLabel')} hint=${u('answerHint')} rows=${2} grow value=${answer} maxLength=${2000} onInput=${setAnswer} />` : null}
    <//>`;
}

/** The lead's request to a unit, before there is one. */
function AskForm({ busy, act }) {
  const [to, setTo] = useState('');
  const [blockers, setBlockers] = useState(true);
  const [decisions, setDecisions] = useState(false);
  return html`
    <${Stack} gap="medium">
      <${Note}>${u('askLede')}<//>
      <${TextField} label=${u('address')} hint=${u('addressHint')} value=${to} maxLength=${2000} onInput=${setTo} />
      <${Row}><${Switch} on=${blockers} label=${u('showBlockers')} onToggle=${() => setBlockers((v) => !v)} /><//>
      <${Row}><${Switch} on=${decisions} label=${u('showDecisions')} onToggle=${() => setDecisions((v) => !v)} /><//>
      <${Actions}><${Loud} control disabled=${busy || !to.trim()} onClick=${() => act('', { unit: to.trim(), blockers, decisions })}>${u('ask')}<//><//>
    <//>`;
}

/** The team's side: its unit, what it shows there, its blockers and the unit's decisions. */
function OurUnit({ view, busy, act, leave }) {
  const { unit, you_lead: lead } = view;
  if (!unit) return html`<${AskForm} busy=${busy} act=${act} />`;
  if (unit.state !== 'active') {
    return html`
      <${Stack} gap="medium">
        <${Note}>${unit.state === 'asked' ? u('waitsForYes', { name: unit.name ?? u('theUnit') }) : u('saidNo', { reason: unit.reason })}<//>
        ${lead ? html`<${Actions}><${Action} small disabled=${busy} onClick=${leave}>${unit.state === 'asked' ? u('withdraw') : u('clear')}<//><//>` : null}
      <//>`;
  }
  const open = unanswered(view);
  const settled = unit.decisions.filter((d) => !open.includes(d));
  return html`
    <${Stack} gap="medium">
      <${Note}>${u('belongsTo', { name: unit.name })}<//>
      ${open.map((d) => html`
        <${YesNo} key=${d.id} name=${d.title} yes=${u('adopt')} no=${u('notAdopt')} sendNo=${u('sendNo')} reasonLabel=${u('reasonForUnit')} busy=${busy}
          onYes=${() => act(`/decisions/${encodeURIComponent(d.id)}`, { adopt: true })}
          onNo=${(reason) => act(`/decisions/${encodeURIComponent(d.id)}`, { adopt: false, reason })}>
          <${Note}>${u('unitDecided', { date: date(d.date) })}<//>
          ${d.why ? html`<${Note}>${d.why}<//>` : null}
        <//>`)}
      ${unit.blockers.length ? html`<${SubHeading}>${u('ourBlockers')}<//>` : null}
      ${unit.blockers.map((b) => html`<${TakenRow} key=${b.id} row=${b} />`)}
      ${settled.length ? html`
        <${SubHeading}>${u('unitDecisions')}<//>
        <${Facts} wide rows=${settled.map((d) => ({ key: d.id, k: d.title, v: d.state === 'not_adopted' ? u('state.not_adopted', { reason: d.reason }) : u(`state.${d.state}`) }))} />` : null}
      ${lead ? html`
        <${SubHeading}>${u('whatUnitSees')}<//>
        <${Row}><${Switch} on=${unit.shares.blockers} label=${u('showBlockers')} disabled=${busy} onToggle=${() => act('/shares', { blockers: !unit.shares.blockers })} /><//>
        <${Row}><${Switch} on=${unit.shares.decisions} label=${u('showDecisions')} disabled=${busy} onToggle=${() => act('/shares', { decisions: !unit.shares.decisions })} /><//>
        <${Note} kind="quiet">${u('onlyThese')}<//>
        <${Actions}><${Action} small disabled=${busy} onClick=${leave}>${u('leave')}<//><//>` : null}
    <//>`;
}

/** The unit's side, for its lead: who asks, what is stuck, and the decisions for the teams. */
function OurTeams({ view, members, me, busy, act }) {
  const [pick, setPick] = useState('');
  const active = view.teams.filter((tm) => tm.state === 'active');
  const rest = active.flatMap((tm) => tm.blockers.filter((b) => b.taken || b.done || b.kind === 'risk').map((b) => ({ ...b, tm })));
  const decided = active.flatMap((tm) => tm.decisions.map((d) => ({ ...d, tm })));
  return html`
    <${Stack} gap="medium">
      <${SubHeading}>${u('ourTeams', { n: active.length })}<//>
      ${asking(view).map((tm) => html`
        <${YesNo} key=${tm.organism_id} name=${u('asks', { name: tm.name })} yes=${u('accept')} no=${u('refuse')} sendNo=${u('sendNo')} reasonLabel=${u('reasonForTeam')} busy=${busy}
          onYes=${() => act(`/teams/${encodeURIComponent(tm.organism_id)}`, { accept: true })}
          onNo=${(reason) => act(`/teams/${encodeURIComponent(tm.organism_id)}`, { accept: false, reason })}>
          <${Note}>${u('askedBy', { who: writerName(tm.by), date: date(tm.at) })} ${u(`willSee.${tm.shares.blockers ? (tm.shares.decisions ? 'both' : 'blockers') : (tm.shares.decisions ? 'decisions' : 'nothing')}`)}<//>
        <//>`)}
      ${untaken(view).map((b) => html`<${TakeBox} key=${`${b.tm.organism_id}/${b.id}`} row=${b} members=${members} me=${me} busy=${busy} act=${act} />`)}
      ${active.length ? html`<${Note}>${active.map((tm) => tm.name).join(', ')}<//>` : null}
      ${rest.length ? html`<${SubHeading}>${u('blockersAndRisks')}<//>` : null}
      ${rest.map((b) => html`<${TakenRow} key=${`${b.tm.organism_id}/${b.id}`} row=${b} canAnswer busy=${busy} act=${act} />`)}
      ${view.days_to_taken === null || view.days_to_taken === undefined ? null : html`<${Note} kind="quiet">${u('daysToTaken', { n: view.days_to_taken })}<//>`}
      ${decided.length ? html`
        <${SubHeading}>${u('teamDecisions')}<//>
        <${Facts} wide rows=${decided.map((d) => ({ key: `${d.tm.organism_id}/${d.id}`, k: d.tm.name, v: d.title }))} />` : null}
      ${active.length ? html`<${SubHeading}>${u('forTeams')}<//>` : null}
      ${view.for_teams.map((d) => html`
        <${Box} key=${d.id} tone="row" name=${d.title} doors=${html`<${Action} small disabled=${busy} onClick=${() => act('/for-teams', { decision: d.id, on: false })}>${u('unmark')}<//>`}>
          <${Facts} wide rows=${d.teams.map((tm) => ({ key: tm.name, k: tm.name, v: tm.state === 'not_adopted' ? u('state.not_adopted', { reason: tm.reason }) : u(`state.${tm.state}`) }))} />
        <//>`)}
      ${active.length && view.unmarked?.length ? html`
        <${Select} label=${u('pickDecision')} hint=${u('pickHint')} value=${pick} onChange=${setPick} placeholder=${u('choose')} options=${view.unmarked.map((d) => [d.id, d.title])} />
        <${Actions}><${Action} small disabled=${busy || !pick} onClick=${async () => { if (await act('/for-teams', { decision: pick, on: true })) setPick(''); }}>${u('askTeams')}<//><//>` : null}
    <//>`;
}

/**
 * The unit this team belongs to and, for its lead, the teams that belong to it.
 * @param {{ orgId: string, unit: { view: any, reload: () => Promise<void> }, members: string[], me: string, num: string }} props
 */
export function TeamUnit({ orgId, unit, members, me, num }) {
  const { view, reload } = unit;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState({ text: '', error: false });
  // With no unit and no teams there is nothing to look at: the section is one row until it is opened.
  const empty = !view?.unit && !view?.teams?.length;
  const [open, setOpen] = useState(false);
  if (!unitShown(view)) return null;
  const run = async (fn, done) => {
    setBusy(true); setSaid({ text: '', error: false });
    try {
      await fn();
      if (done) setSaid({ text: done, error: false });
      await reload();
      return true;
    } catch (err) {
      swallowed('team-unit: act', err);
      setSaid({ text: err?.message || t('organisms.team.failed'), error: true });
      return false;
    } finally { setBusy(false); }
  };
  const base = `/v1/teams/${encodeURIComponent(orgId)}/unit`;
  const act = (path, body) => run(() => apiPost(`${base}${path}`, body), u('saved'));
  const leave = () => run(() => apiDelete(base), u('left'));
  const body = html`
    <${Stack} gap="medium">
      ${said.text ? html`<${Note} kind="message" error=${said.error}>${said.text}<//>` : null}
      ${view.teams?.length ? html`<${OurTeams} view=${view} members=${members} me=${me} busy=${busy} act=${act} />` : null}
      ${view.unit || view.you_lead ? html`<${SubHeading}>${u('ourUnit')}<//><${OurUnit} view=${view} busy=${busy} act=${act} leave=${leave} />` : null}
      ${view.you_lead ? html`<${Note} kind="quiet">${u('teamsJoin', { url: view.url.replace(/#.*$/, '') })}<//>` : null}
      <${Actions}><${Action} small copy=${u('prompt', { team: view.team, id: orgId })} copiedLabel=${t('organisms.team.copied')}>${t('common.copyForAi')}<//><//>
    <//>`;
  return empty
    ? html`<${Section} fold id="team-unit" num=${num} title=${u('title')} sub=${u('sub')} wrap open=${open} onToggle=${() => setOpen((o) => !o)}>${body}<//>`
    : html`<${Section} id="team-unit" num=${num} title=${u('title')} count=${unitWaits(view)}>${body}<//>`;
}
