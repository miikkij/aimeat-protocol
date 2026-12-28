/**
 * @file public/views/profile/organisms/team-handover.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section of a team's page about work that goes between it and other teams: what came in
 *   and waits for somebody to take it, the team's own work that came back, what is under way, the form that
 *   sends work (team-handover-send.js), and for a lead what the team takes in and what it needs first.
 *   Reads GET /v1/teams/:id/handovers and writes through the routes of routes/organisms/team-handovers.ts; the
 *   same is done in an AI chat with aimeat_team_handover.
 * @structure useHandovers · handoverWaits · TeamHandovers
 * @usage const work = useHandovers(team ? org.id : null); … html`<${TeamHandovers} orgId=${org.id} work=${work} me=${ghii} members=${…} num=${…} />`
 * @version-history
 *   v1.1.1 — 2026-12-28 — Returned work of somebody who left the team has the lead's form to correct it.
 *   v1.1.0 — 2026-12-24 — Work that came in says what the sending team may do with AI on it; the prompt of the form follows the team's own permission.
 *   v1.0.0 — 2026-12-24 — Initial (wish-ty-siirtyy-tiimilt-toiselle-ilman-aukkoja).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { date } from '/js/format.js';
import { writerName } from '/js/page-authorship.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { SubHeading } from '/components/SubHeading.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { Check } from '/components/Check.js';
import { Stack, Row } from '/components/Layout.js';
import { Switch } from '/components/Switch.js';
import { Select } from '/components/Select.js';
import { TextArea } from '/components/TextField.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { SendForm } from '/views/profile/organisms/team-handover-send.js';
import { permissionWords } from '/views/profile/organisms/ai-permission.js';

const html = htm.bind(h);
const w = (key, vars) => t(`organisms.team.handovers.${key}`, vars);

/** What the reader sees of the work between this team and others, and a way to read it again. */
export function useHandovers(orgId) {
  const [view, setView] = useState(null);
  const reload = useCallback(async () => {
    if (!orgId) return;
    try {
      const r = await apiGet(`/v1/teams/${encodeURIComponent(orgId)}/handovers`);
      setView(r?.data ?? null);
    } catch (err) { swallowed('team-handover: read', err); }
  }, [orgId]);
  useEffect(() => {
    if (!orgId) { setView(null); return undefined; }
    reload();
    return onLiveUpdate(['organisms'], reload);
  }, [orgId, reload]);
  return { view, reload };
}

const waiting = (view) => (view?.incoming ?? []).filter((r) => r.state === 'sent');
/** Work that came back and the reader corrects: their own, and for a lead what somebody who left had sent (the server says which). */
const cameBack = (view, me) => (view?.outgoing ?? []).filter((r) => r.state === 'returned' && (r.by === me || r.waits_for_you));

/** How many works wait for the reader here. */
export const handoverWaits = (view, me) => waiting(view).length + cameBack(view, me).length;

/** One work whole, read when it is opened, and again when it has changed. */
function useWork(orgId, row, open) {
  const [work, setWork] = useState(null);
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    apiGet(`/v1/teams/${encodeURIComponent(orgId)}/handovers/${encodeURIComponent(row.id)}`)
      .then((r) => { if (live) setWork(r?.data ?? null); })
      .catch((err) => swallowed('team-handover: one', err));
    return () => { live = false; };
  }, [orgId, row.id, row.changed_at, open]);
  return work;
}

const checkWords = (c) => [w(`state.${c.state}`), c.basis].filter(Boolean).join(': ');

function Whole({ work }) {
  if (!work) return html`<${Note} kind="loading" />`;
  return html`
    <${Stack} gap="medium">
      <${Facts} wide rows=${[
        work.text ? { key: 'text', k: w('work'), v: work.text, pre: true } : null,
        ...work.checks.map((c, i) => ({ key: `c${i}`, k: c.term, v: checkWords(c), warn: c.state === 'missing' })),
        work.sender_ai_permission ? { key: 'ai', k: t('organisms.aiPermission.senderRule'), v: permissionWords(work.sender_ai_permission), sub: t('organisms.aiPermission.senderRuleHint') } : null,
        work.refs.length ? { key: 'refs', k: w('refs'), v: work.refs.join('\n'), pre: true } : null,
        ...work.returns.map((r, i) => ({ key: `r${i}`, k: w('returnedOn', { date: date(r.at) }), v: r.reason, sub: r.checks.filter((c) => c.state === 'missing').map((c) => c.text).join(' · ') || undefined })),
      ]} />
    <//>`;
}

/** Work that came in and nobody has: take it, give it to somebody, or return it with the reason. */
function IncomingBox({ orgId, row, view, members, me, busy, act }) {
  const [open, setOpen] = useState(false);
  const [back, setBack] = useState(false);
  const [reason, setReason] = useState('');
  const [lacks, setLacks] = useState([]);
  const [who, setWho] = useState(me);
  const work = useWork(orgId, row, open || back);
  const send = () => act(`/${encodeURIComponent(row.id)}`, { action: 'return', reason: reason.trim(), checks: lacks.map((term) => ({ term, state: 'missing' })) });
  const doors = back ? html`
    <${Loud} control disabled=${busy || !reason.trim()} onClick=${send}>${w('sendBack')}<//>
    <${Action} small control onClick=${() => setBack(false)}>${w('cancel')}<//>` : html`
    <${Loud} control disabled=${busy || !row.title} onClick=${() => act(`/${encodeURIComponent(row.id)}`, { action: 'take', ...(who === me ? {} : { who }) })}>${w('take')}<//>
    <${Action} small control disabled=${busy} onClick=${() => setBack(true)}>${w('return')}<//>
    <${Action} small control onClick=${() => setOpen((o) => !o)}>${open ? w('hide') : w('show')}<//>`;
  return html`
    <${Box} tone="decide" name=${row.title ?? w('notReadable')} doors=${doors}>
      <${Stack} gap="medium">
        <${Note}>${w('cameFrom', { team: row.team, who: writerName(row.by), date: date(row.changed_at) })}<//>
        ${row.missing.length ? html`<${Note}>${w('missingTerms', { terms: row.missing.join(' · ') })}<//>` : null}
        ${open || back ? html`<${Whole} work=${work} />` : null}
        ${!back && view.you_lead && members.length > 1 ? html`<${Select} label=${w('whoTakes')} value=${who} onChange=${setWho} options=${members.map((m) => [m, m === me ? w('meNamed', { name: m }) : m])} />` : null}
        ${back ? html`
          <${TextArea} label=${w('reason')} hint=${w('reasonHint')} rows=${2} grow value=${reason} maxLength=${1000} onInput=${setReason} />
          ${(view.intake?.terms ?? []).length ? html`<${Note} kind="quiet">${w('whatLacks')}<//>` : null}
          ${(view.intake?.terms ?? []).map((term) => html`
            <${Check} key=${term.id} checked=${lacks.includes(term.id)} onChange=${(on) => setLacks((l) => (on ? [...l, term.id] : l.filter((x) => x !== term.id)))}>${term.text}<//>`)}` : null}
      <//>
    <//>`;
}

const rowWords = (row, out) => {
  const state = row.state === 'returned' ? w('row.returned', { reason: row.reason ?? '' })
    : row.state === 'taken' ? w('row.taken', { who: writerName(row.who) }) : row.state === 'done' ? (row.answer ? w('row.answered', { answer: row.answer }) : w('row.done')) : w('row.sent');
  return [w(out ? 'to' : 'from', { team: row.team }), state, date(row.changed_at)].join(' · ');
};

/** A work under way, in either direction, with what the reader may do to it. */
function WorkRow({ orgId, row, out, view, me, busy, act }) {
  const [open, setOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [answer, setAnswer] = useState('');
  const work = useWork(orgId, row, open);
  const path = `/${encodeURIComponent(row.id)}`;
  const mayEnd = !out && row.state === 'taken' && (row.who === me || view.you_lead);
  const mayWithdraw = out && (row.state === 'sent' || row.state === 'returned') && (row.by === me || view.you_lead);
  const doors = ending ? html`
    <${Loud} control disabled=${busy} onClick=${async () => { if (await act(path, { action: 'done', answer: answer.trim() })) setEnding(false); }}>${w('markDone')}<//>
    <${Action} small control onClick=${() => setEnding(false)}>${w('cancel')}<//>` : html`
    <${Action} small onClick=${() => setOpen((o) => !o)}>${open ? w('hide') : w('show')}<//>
    ${mayEnd ? html`<${Action} small disabled=${busy} onClick=${() => setEnding(true)}>${w('markDone')}<//>` : null}
    ${mayWithdraw ? html`<${Action} small disabled=${busy} onClick=${() => act(path, { action: 'withdraw' })}>${w('withdraw')}<//>` : null}`;
  return html`
    <${Box} tone="row" name=${row.title ?? w('notReadable')} doors=${doors}>
      <${Note} kind="quiet">${rowWords(row, out)}<//>
      ${open ? html`<${Whole} work=${work} />` : null}
      ${ending ? html`<${TextArea} label=${w('answer')} hint=${w('answerHint', { team: row.team })} rows=${2} grow value=${answer} maxLength=${2000} onInput=${setAnswer} />` : null}
    <//>`;
}

/** The sender's work that came back: the reason, and the same form with what was sent before. */
function ReturnedBox({ orgId, row, rule, busy, act }) {
  const [open, setOpen] = useState(false);
  const work = useWork(orgId, row, open);
  const doors = open ? null : html`
    <${Loud} control disabled=${busy} onClick=${() => setOpen(true)}>${w('fix')}<//>
    <${Action} small control disabled=${busy} onClick=${() => act(`/${encodeURIComponent(row.id)}`, { action: 'withdraw' })}>${w('withdraw')}<//>`;
  return html`
    <${Box} tone="decide" name=${row.title ?? w('notReadable')} doors=${doors}>
      <${Stack} gap="medium">
        <${Note}>${w('cameBack', { team: row.team, reason: row.reason ?? '' })}<//>
        ${open && !work ? html`<${Note} kind="loading" />` : null}
        ${open && work ? html`<${SendForm} orgId=${orgId} again=${work} rule=${rule} busy=${busy} act=${act} onClose=${() => setOpen(false)} />` : null}
      <//>
    <//>`;
}

/** What the team takes in and what it needs first. A lead writes it, everybody reads it. */
function IntakePart({ view, members, busy, act }) {
  const { intake, you_lead: lead } = view;
  const [edit, setEdit] = useState(false);
  const [takes, setTakes] = useState('');
  const [terms, setTerms] = useState('');
  const [receivers, setReceivers] = useState([]);
  const start = () => { setTakes(intake?.takes ?? ''); setTerms((intake?.terms ?? []).map((x) => x.text).join('\n')); setReceivers(intake?.receivers ?? []); setEdit(true); };
  const lines = terms.split('\n').map((x) => x.trim()).filter(Boolean);
  const save = async () => { if (await act('/intake', { on: true, takes: takes.trim(), terms: lines, receivers })) setEdit(false); };
  if (edit) {
    return html`
      <${Stack} gap="medium">
        <${TextArea} label=${w('takes')} hint=${w('takesHint')} rows=${2} grow value=${takes} maxLength=${500} onInput=${setTakes} />
        <${TextArea} label=${w('terms')} hint=${w('termsHint')} rows=${5} grow value=${terms} maxLength=${6000} onInput=${setTerms} />
        ${members.length > 1 ? html`<${Note} kind="quiet">${w('receivers')}<//>` : null}
        ${members.length > 1 ? members.map((m) => html`
          <${Check} key=${m} checked=${receivers.includes(m)} onChange=${(on) => setReceivers((l) => (on ? [...l, m] : l.filter((x) => x !== m)))}>${m}<//>`) : null}
        <${Actions}>
          <${Loud} control disabled=${busy || !lines.length} onClick=${save}>${w('save')}<//>
          <${Action} small control onClick=${() => setEdit(false)}>${w('cancel')}<//>
        <//>
      <//>`;
  }
  return html`
    <${Stack} gap="medium">
      ${intake ? html`
        <${Facts} wide rows=${[
          intake.takes ? { key: 'takes', k: w('takes'), v: intake.takes } : null,
          { key: 'terms', k: w('terms'), v: intake.terms.map((x) => x.text).join('\n'), pre: true },
          lead ? { key: 'who', k: w('hears'), v: intake.receivers.length ? intake.receivers.join(', ') : w('leadsHear') } : null,
        ]} />` : html`<${Note}>${lead ? w('intakeLede') : w('noIntake')}<//>`}
      ${view.first_time === null ? null : html`<${Note} kind="quiet">${w('firstTime', { n: Math.round(view.first_time * 100) })} ${view.most_missing ? w('mostMissing', { term: view.most_missing.text }) : ''}<//>`}
      ${lead && intake ? html`<${Row}><${Switch} on=${true} label=${w('takesWork')} disabled=${busy} onToggle=${() => act('/intake', { on: false })} /><//>` : null}
      ${lead ? html`<${Actions}><${Action} small disabled=${busy} onClick=${start}>${intake ? w('change') : w('startTaking')}<//><//>` : null}
      ${intake ? html`<${Note} kind="quiet">${w('giveAddress', { url: view.url.replace(/#.*$/, '') })}<//>` : null}
    <//>`;
}

/**
 * Work that goes between this team and other teams.
 * @param {{ orgId: string, work: { view: any, reload: () => Promise<void> }, members: string[], me: string, num: string }} props
 */
export function TeamHandovers({ orgId, work, members, me, num }) {
  const { view, reload } = work;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState({ text: '', error: false });
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  if (!view) return null;
  const act = async (path, body) => {
    setBusy(true); setSaid({ text: '', error: false });
    try {
      await apiPost(`/v1/teams/${encodeURIComponent(orgId)}/handovers${path}`, body);
      setSaid({ text: w(`did.${body.action ?? (path === '/intake' ? 'intake' : 'send')}`), error: false });
      await reload();
      return true;
    } catch (err) {
      swallowed('team-handover: act', err);
      setSaid({ text: err?.message || t('organisms.team.failed'), error: true });
      return false;
    } finally { setBusy(false); }
  };
  const back = cameBack(view, me);
  const going = [...view.incoming.filter((r) => r.state !== 'sent').map((row) => ({ row, out: false })), ...view.outgoing.filter((r) => !back.includes(r)).map((row) => ({ row, out: true }))];
  // Nothing has gone either way and the team takes nothing in: one row until it is opened.
  const empty = !view.intake && !view.incoming.length && !view.outgoing.length;
  const body = html`
    <${Stack} gap="medium">
      ${said.text ? html`<${Note} kind="message" error=${said.error}>${said.text}<//>` : null}
      ${empty ? html`<${Note}>${w('lede')}<//>` : null}
      ${waiting(view).map((row) => html`<${IncomingBox} key=${row.id} orgId=${orgId} row=${row} view=${view} members=${members} me=${me} busy=${busy} act=${act} />`)}
      ${back.map((row) => html`<${ReturnedBox} key=${row.id} orgId=${orgId} row=${row} rule=${view.prompt_rule} busy=${busy} act=${act} />`)}
      ${going.length ? html`<${SubHeading}>${w('underWay')}<//>` : null}
      ${going.map(({ row, out }) => html`<${WorkRow} key=${`${out ? 'o' : 'i'}${row.id}`} orgId=${orgId} row=${row} out=${out} view=${view} me=${me} busy=${busy} act=${act} />`)}
      <${SubHeading}>${w('sendTitle')}<//>
      ${sending ? html`<${SendForm} orgId=${orgId} targets=${view.targets} matters=${view.sendable} rule=${view.prompt_rule} busy=${busy} act=${act} onClose=${() => setSending(false)} />`
        : html`<${Actions}><${Action} small onClick=${() => setSending(true)}>${w('startSending')}<//><//>`}
      <${SubHeading}>${w('intakeTitle')}<//>
      <${IntakePart} view=${view} members=${members} busy=${busy} act=${act} />
      <${Actions}><${Action} small copy=${w('prompt', { team: view.team, id: orgId })} copiedLabel=${t('organisms.team.copied')}>${t('common.copyForAi')}<//><//>
    <//>`;
  return empty
    ? html`<${Section} fold id="team-handovers" num=${num} title=${w('title')} sub=${w('sub')} wrap open=${open} onToggle=${() => setOpen((o) => !o)}>${body}<//>`
    : html`<${Section} id="team-handovers" num=${num} title=${w('title')} count=${handoverWaits(view, me)}>${body}<//>`;
}
