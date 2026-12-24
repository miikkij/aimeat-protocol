/**
 * @file public/views/profile/organisms/team-work.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two sections of a team's page about work reaching the team. "From your work": what the
 *   reader's own AI proposes to the team, each with a yes and a no on the row, and the choice to let the
 *   AI write without asking. "Invite members to start", for a lead: the message with one real matter
 *   and a prompt, shown per person before it is sent, and its weekly sending.
 *   Reads GET /v1/teams/:id/proposals and writes through the routes of routes/organisms/team-work.ts; the
 *   same is done in an AI chat with aimeat_team_proposal and aimeat_team_start_message.
 * @structure useProposals · TeamProposals · TeamStart
 * @usage const mine = useProposals(team ? org.id : null); … html`<${TeamProposals} list=${mine.list} reload=${mine.reload} num=${…} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-tiimin-tila-t-yttyy-ty-st, wish-viesti-tai-s-hk-posti-her-tt-yhteiseen-ty-h-n).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { date } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { Markdown } from '/components/Markdown.js';
import { Stack, Row } from '/components/Layout.js';
import { Switch } from '/components/Switch.js';
import { TextArea, TextField } from '/components/TextField.js';
import { Action, Actions, Loud } from '/components/Action.js';

const html = htm.bind(h);
const p = (key, vars) => t(`organisms.team.proposals.${key}`, vars);
const s = (key, vars) => t(`organisms.team.start.${key}`, vars);
const baseOf = (orgId) => `/v1/teams/${encodeURIComponent(orgId)}`;

/** What waits for the reader's yes in one team: { proposals, direct } and a way to read it again. */
export function useProposals(orgId) {
  const [list, setList] = useState(null);
  const reload = useCallback(async () => {
    if (!orgId) return;
    try {
      const r = await apiGet(`${baseOf(orgId)}/proposals`);
      setList(r?.data ?? null);
    } catch (err) { swallowed('team-work: proposals', err); }
  }, [orgId]);
  useEffect(() => {
    if (!orgId) { setList(null); return undefined; }
    reload();
    return onLiveUpdate(['team-proposals'], reload);
  }, [orgId, reload]);
  return { list, reload };
}

/** One proposal: what it is, where it came from, and the reader's yes, new words or no. */
function ProposalBox({ row, busy, act }) {
  const [form, setForm] = useState(false);
  const [title, setTitle] = useState(row.title);
  const [detail, setDetail] = useState(row.detail || '');
  const doors = form ? html`
    <${Loud} control disabled=${busy || !title.trim()} onClick=${() => act('accept', { ids: [row.id], title, detail })}>${p('accept')}<//>
    <${Action} small control onClick=${() => setForm(false)}>${p('cancel')}<//>` : html`
    <${Loud} control disabled=${busy} onClick=${() => act('accept', { ids: [row.id] })}>${p('accept')}<//>
    <${Action} small control disabled=${busy} onClick=${() => setForm(true)}>${p('change')}<//>
    <${Action} small control disabled=${busy} onClick=${() => act('dismiss', { ids: [row.id] })}>${p('dismiss')}<//>`;
  const facts = [
    { key: 'kind', k: p('asWhat'), v: p(`kind.${row.kind}`, { who: row.who }) },
    row.detail && !form ? { key: 'detail', k: p('detail'), v: row.detail } : null,
    row.source ? { key: 'source', k: p('source'), v: row.source } : null,
    row.like ? { key: 'like', k: p('like'), v: row.like.title } : null,
  ].filter(Boolean);
  return html`
    <${Box} tone="decide" name=${row.title} doors=${doors}>
      <${Stack} gap="medium">
        <${Note}>${row.by ? p('by', { name: row.by, date: date(row.created_at) }) : p('byYou', { date: date(row.created_at) })}<//>
        <${Facts} wide rows=${facts} />
        ${form ? html`
          <${TextField} label=${p('titleLabel')} value=${title} maxLength=${300} onInput=${setTitle} />
          <${TextArea} label=${p('detailLabel')} rows=${3} grow value=${detail} maxLength=${2000} onInput=${setDetail} />` : null}
      <//>
    <//>`;
}

/**
 * What the reader's AI proposes to this team. Only the reader sees it.
 * @param {{ orgId: string, teamName: string, list: any, reload: () => Promise<void>, fromWork: number, num: string, first?: boolean }} props
 */
export function TeamProposals({ orgId, teamName, list, reload, fromWork, num, first }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState({ text: '', error: false });
  const rows = list?.proposals ?? [];
  const act = async (what, body) => {
    setBusy(true); setSaid({ text: '', error: false });
    try {
      const r = await apiPost(`${baseOf(orgId)}/proposals/${what}`, body);
      if (what === 'accept') setSaid({ text: p('accepted', { n: r?.data?.written?.length ?? 0 }), error: false });
      if (what === 'dismiss') setSaid({ text: p('dismissed'), error: false });
      await reload();
    } catch (err) {
      swallowed('team-work: act', err);
      setSaid({ text: err?.message || t('organisms.team.failed'), error: true });
    } finally { setBusy(false); }
  };
  return html`
    <${Section} id="team-proposals" num=${num} first=${first} title=${p('title')} count=${rows.length}>
      <${Stack} gap="medium">
        ${said.text ? html`<${Note} kind="message" error=${said.error}>${said.text}<//>` : null}
        ${rows.length ? html`<${Note}>${p('lede')}<//>` : html`<${Note}>${p('none')}<//>`}
        ${rows.map((row) => html`<${ProposalBox} key=${row.id} row=${row} busy=${busy} act=${act} />`)}
        ${rows.length > 1 ? html`
          <${Actions}><${Action} small disabled=${busy} onClick=${() => act('accept', { ids: rows.map((r) => r.id) })}>${p('acceptAll', { n: rows.length })}<//><//>` : null}
        <${Actions}>
          <${Action} small copy=${p('prompt', { team: teamName, id: orgId })} copiedLabel=${t('organisms.team.copied')}>${t('common.copyForAi')}<//>
        <//>
        <${Row}><${Switch} on=${list?.direct === true} label=${p('direct')} disabled=${busy || !list} onToggle=${() => act('mode', { direct: list?.direct !== true })} /><//>
        <${Note} kind="quiet">${p('directNote')}<//>
        ${fromWork > 0 ? html`<${Note} kind="quiet">${p('fromWork', { n: fromWork })}<//>` : null}
      <//>
    <//>`;
}

/** The text one person gets, and whether it goes. */
function PersonRow({ row }) {
  const [open, setOpen] = useState(false);
  const state = [s(`result.${row.result}`), row.email ? s('alsoEmail') : ''].filter(Boolean).join(' ');
  return html`
    <${Box} tone="row" name=${row.name}
      doors=${row.message ? html`<${Action} small aria-expanded=${open ? 'true' : 'false'} onClick=${() => setOpen((o) => !o)}>${open ? s('hide') : s('show')}<//>` : null}>
      <${Note} kind="quiet">${state}${row.example ? ` ${s('about', { title: row.example.title })}` : ''}${row.why ? ` ${row.why}` : ''}<//>
      ${open ? html`<${Box} tone="copy" scroll document><${Markdown} text=${`**${row.message.subject}**\n\n${row.message.body}`} /><//>` : null}
    <//>`;
}

/**
 * For a lead: the message that asks the members for a first matter, previewed per person, sent, and sent
 * once a week when the lead chooses so.
 * @param {{ orgId: string, start: { weekly: boolean, result: { sent: number, brought: number } | null }, num: string }} props
 */
export function TeamStart({ orgId, start, num }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [people, setPeople] = useState(null);
  const [sent, setSent] = useState(false);
  const [weekly, setWeekly] = useState(start.weekly);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setWeekly(start.weekly); }, [start.weekly]);
  const run = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); } catch (err) {
      swallowed('team-work: start message', err);
      setError(err?.message || t('organisms.team.failed'));
    } finally { setBusy(false); }
  };
  const ask = (dryRun) => run(async () => {
    const r = await apiPost(`${baseOf(orgId)}/start-message`, { dry_run: dryRun, ...(note.trim() ? { note: note.trim() } : {}) });
    setPeople(r?.data?.people ?? []);
    setSent(!dryRun);
  });
  const toggleWeekly = () => run(async () => {
    const r = await apiPost(`${baseOf(orgId)}/start-message/weekly`, { on: !weekly });
    setWeekly(r?.data?.weekly === true);
  });
  const toSend = (people ?? []).filter((r) => r.result === 'would_send').length;
  const went = (people ?? []).filter((r) => r.result === 'sent').length;
  return html`
    <${Section} fold id="team-start" num=${num} title=${s('title')} sub=${weekly ? s('subWeekly') : s('sub')} wrap open=${open} onToggle=${() => setOpen((o) => !o)}>
      <${Stack} gap="medium">
        <${Note}>${s('lede')}<//>
        ${start.result ? html`<${Note}>${s('resultLine', start.result)}<//>` : null}
        <${TextArea} label=${s('noteLabel')} hint=${s('noteHint')} rows=${2} grow value=${note} maxLength=${600} onInput=${(v) => { setNote(v); setPeople(null); setSent(false); }} />
        ${people && !sent ? null : html`<${Actions}><${Action} small disabled=${busy} onClick=${() => ask(true)}>${s('preview')}<//><//>`}
        ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
        ${sent ? html`<${Note} kind="message">${s('sentN', { n: went })}<//>` : null}
        ${(people ?? []).map((row) => html`<${PersonRow} key=${row.account} row=${row} />`)}
        ${people && !sent && toSend > 0 ? html`<${Actions}><${Loud} control disabled=${busy} onClick=${() => ask(false)}>${s('send', { n: toSend })}<//><//>` : null}
        <${Row}><${Switch} on=${weekly} label=${s('weekly')} disabled=${busy} onToggle=${toggleWeekly} /><//>
        <${Note} kind="quiet">${s('weeklyNote')}<//>
      <//>
    <//>`;
}
