/**
 * @file public/views/profile/organisms/team-tools.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section of a team's page with the apps the team uses: each with who made it, how many
 *   teams use it and what this team uses it for. Any member adds one, whoever added it or a lead takes it
 *   out, and the lead of a unit takes one into use for all the unit's teams.
 *   Reads GET /v1/teams/:id/tools and writes POST on the same path (routes/organisms/team-tools.ts); the
 *   same is done in an AI chat with aimeat_team_tools.
 * @structure useTools · TeamTools
 * @usage const tools = useTools(team ? org.id : null); … html`<${TeamTools} orgId=${org.id} tools=${tools} num=${num} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-yhden-tekem-st-ty-kalusta-tulee-kaikkien-ty-kalu).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { date } from '/js/format.js';
import { writerName } from '/js/page-authorship.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { SubHeading } from '/components/SubHeading.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Mark } from '/components/Mark.js';
import { Stack } from '/components/Layout.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { Action, Actions, Loud } from '/components/Action.js';

const html = htm.bind(h);
const w = (key, vars) => t(`organisms.team.tools.${key}`, vars);

/** The apps the team uses, and a way to read them again. */
export function useTools(orgId) {
  const [view, setView] = useState(null);
  const reload = useCallback(async () => {
    if (!orgId) return;
    try {
      const r = await apiGet(`/v1/teams/${encodeURIComponent(orgId)}/tools`);
      setView(r?.data ?? null);
    } catch (err) { swallowed('team-tools: read', err); }
  }, [orgId]);
  useEffect(() => {
    if (!orgId) { setView(null); return undefined; }
    reload();
    return onLiveUpdate(['organisms', 'apps'], reload);
  }, [orgId, reload]);
  return { view, reload };
}

/** One app: what it is, who uses it, and what the reader may do with it. */
function ToolRow({ tool, view, busy, act }) {
  const [form, setForm] = useState(false);
  const [note, setNote] = useState(tool.used?.note ?? '');
  const leadsTeams = view.you_lead && view.teams_in_unit > 0;
  const save = async () => { if (await act({ action: 'add', app: tool.app, note: note.trim() })) setForm(false); };
  const doors = form ? html`
    <${Loud} control disabled=${busy} onClick=${save}>${w('save')}<//>
    <${Action} small control onClick=${() => setForm(false)}>${w('cancel')}<//>` : html`
    ${tool.url ? html`<${Action} small href=${tool.url} target="_blank" rel="noopener">${w('open')}<//>` : null}
    ${tool.used ? html`<${Action} small disabled=${busy} onClick=${() => setForm(true)}>${w('editNote')}<//>` : null}
    ${leadsTeams ? html`<${Action} small disabled=${busy} onClick=${() => act({ action: 'everyone', app: tool.app, on: !tool.for_our_teams })}>${tool.for_our_teams ? w('endForTeams') : w('forTeams')}<//>` : null}
    ${tool.can_remove ? html`<${Action} small disabled=${busy} onClick=${() => act({ action: 'remove', app: tool.app })}>${w('remove')}<//>` : null}`;
  return html`
    <${Box} tone="row" name=${tool.name} doors=${doors}
      marks=${html`<${Mark} kind="status" tone=${tool.state === 'everyone' ? 'fine' : undefined}>${tool.state === 'everyone' ? t('appcat.teamUse.everyone') : tn('appcat.teamUse.team', tool.teams)}<//>`}>
      ${tool.description ? html`<${Note}>${tool.description}<//>` : null}
      ${tool.used?.note && !form ? html`<${Note}>${w('usedFor', { note: tool.used.note })}<//>` : null}
      <${Note} kind="quiet">${[w('madeBy', { who: tool.made_by }),
        tool.used ? w('addedBy', { who: writerName(tool.used.by), date: date(tool.used.at) }) : null,
        tool.from_unit ? w('fromUnit', { unit: tool.from_unit }) : null].filter(Boolean).join(' ')}<//>
      ${form ? html`<${TextField} label=${w('note')} value=${note} maxLength=${300} onInput=${setNote} />` : null}
    <//>`;
}

/** Adds an app: one of those the whole team can open, or any by its address. */
function AddForm({ view, busy, act }) {
  const [pick, setPick] = useState('');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const app = address.trim() || pick;
  const add = async () => {
    if (await act({ action: 'add', app, ...(note.trim() ? { note: note.trim() } : {}) })) { setPick(''); setAddress(''); setNote(''); }
  };
  return html`
    <${Stack} gap="medium">
      <${SubHeading}>${w('addTitle')}<//>
      ${view.candidates.length ? html`
        <${Select} label=${w('pick')} hint=${w('pickHint')} value=${pick} onChange=${setPick} placeholder=${w('choose')}
          options=${view.candidates.map((c) => [c.app, `${w('candidate', { name: c.name, who: c.made_by })}${c.teams ? ` (${tn('appcat.teamUse.team', c.teams)})` : ''}`])} />` : null}
      <${TextField} label=${view.candidates.length ? w('orAddress') : w('address')} hint=${w('addressHint')} value=${address} maxLength=${2000} onInput=${setAddress} />
      <${TextField} label=${w('note')} value=${note} maxLength=${300} onInput=${setNote} />
      <${Actions}><${Loud} control disabled=${busy || !app} onClick=${add}>${w('add')}<//><//>
    <//>`;
}

/**
 * The apps the team uses.
 * @param {{ orgId: string, tools: { view: any, reload: () => Promise<void> }, num: string }} props
 */
export function TeamTools({ orgId, tools, num }) {
  const { view, reload } = tools;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState({ text: '', error: false });
  const [open, setOpen] = useState(false);
  if (!view) return null;
  const act = async (body) => {
    setBusy(true); setSaid({ text: '', error: false });
    try {
      await apiPost(`/v1/teams/${encodeURIComponent(orgId)}/tools`, body);
      setSaid({ text: w(body.action === 'remove' ? 'removed' : 'saved'), error: false });
      await reload();
      return true;
    } catch (err) {
      swallowed('team-tools: act', err);
      setSaid({ text: err?.message || t('organisms.team.failed'), error: true });
      return false;
    } finally { setBusy(false); }
  };
  const body = html`
    <${Stack} gap="medium">
      ${said.text ? html`<${Note} kind="message" error=${said.error}>${said.text}<//>` : null}
      <${Note}>${view.tools.length ? w('lede') : w('none')}<//>
      ${view.tools.map((tool) => html`<${ToolRow} key=${tool.app} tool=${tool} view=${view} busy=${busy} act=${act} />`)}
      ${view.not_open_to_you ? html`<${Note} kind="quiet">${tn('organisms.team.tools.notOpen', view.not_open_to_you)}<//>` : null}
      <${AddForm} view=${view} busy=${busy} act=${act} />
      <${Actions}><${Action} small copy=${w('prompt', { team: view.team, id: orgId })} copiedLabel=${t('organisms.team.copied')}>${t('common.copyForAi')}<//><//>
    <//>`;
  // With no app in use the section is one row until it is opened, as the other sections of the page are.
  return view.tools.length || view.not_open_to_you
    ? html`<${Section} id="team-tools" num=${num} title=${w('title')} count=${view.tools.length}>${body}<//>`
    : html`<${Section} fold id="team-tools" num=${num} title=${w('title')} sub=${w('sub')} wrap open=${open} onToggle=${() => setOpen((o) => !o)}>${body}<//>`;
}
