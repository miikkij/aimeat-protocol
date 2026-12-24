/**
 * @file public/views/profile/organisms/ai-permission.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section of a shared place's page with the permission to use AI on its material: what
 *   the one whose material it is has allowed, for the whole place and for a workspace of its own rule.
 *   Every member reads it; whoever manages the place writes it down, and reads which AI programs were
 *   given the material and which AI-written work a person approved.
 *   Reads GET /v1/organisms/:id/ai-permission and writes POST on the same path
 *   (routes/organisms/ai-permission.ts); the same is done in an AI chat with aimeat_ai_permission.
 * @structure usePermission · permissionWords · AiPermission
 * @usage const permission = usePermission(org.id); … html`<${AiPermission} orgId=${org.id} permission=${permission} confirm=${confirm} num=${num} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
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
import { Mark } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { Row, Stack } from '/components/Layout.js';
import { HelpTip } from '/components/HelpTip.js';
import { Choice } from '/components/Choice.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { Action, Actions, Loud } from '/components/Action.js';

const html = htm.bind(h);
const w = (key, vars) => t(`organisms.aiPermission.${key}`, vars);
const ANSWERS = ['approved', 'named', 'local', 'none'];

/** What is written down for one place, and a way to read it again. */
export function usePermission(orgId) {
  const [view, setView] = useState(null);
  const reload = useCallback(async () => {
    try {
      const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/ai-permission`);
      setView(r?.data ?? null);
    } catch (err) { setView(null); swallowed('ai-permission: read', err); }
  }, [orgId]);
  useEffect(() => { reload(); return onLiveUpdate(['organisms'], reload); }, [reload]);
  return { view, reload };
}

/** A rule in one sentence: which AI may have the material. */
export function permissionWords(rule) {
  if (rule.ended) return w('endedOn', { date: date(rule.until) });
  if (rule.allow === 'named') return w('says.named', { programs: rule.programs.join(', ') });
  return rule.allow ? w(`says.${rule.allow}`) : w('says.some');
}

const aiName = (ai) => (ai === 'anonymous' ? w('openLink') : /:unknown$/.test(ai) ? w('noName') : ai.replace(/^(program|model):/, ''));

/** One place's rule: the whole organism's, or a workspace's own. */
function RuleRow({ name, rule, doors }) {
  return html`
    <${Box} tone="row" name=${name} doors=${doors}
      marks=${html`<${Mark} kind="status" tone=${rule.ended || rule.allow === 'none' ? 'attention' : 'fine'}>${rule.ended ? w('short.ended') : w(`short.${rule.allow}`)}<//>`}>
      <${Note}>${permissionWords(rule)}<//>
      ${rule.note ? html`<${Note}>${rule.note}<//>` : null}
      <${Note} kind="quiet">${[
        rule.given_by ? w('givenBy', { who: rule.given_by }) : null,
        rule.until && !rule.ended ? w('until', { date: date(rule.until) }) : null,
        w('writtenBy', { who: writerName(rule.by), date: date(rule.at) }),
      ].filter(Boolean).join(' ')}<//>
    <//>`;
}

/** Writes a permission down, for the whole place or for one workspace. */
function PermissionForm({ view, start, places, busy, act, onClose }) {
  const [ws, setWs] = useState(start.ws);
  const [allow, setAllow] = useState(start.rule?.written ?? start.rule?.allow ?? '');
  const [programs, setPrograms] = useState(start.rule?.programs ?? []);
  const [others, setOthers] = useState('');
  const [giver, setGiver] = useState(start.rule?.given_by ?? '');
  const [until, setUntil] = useState(start.rule?.ended ? '' : start.rule?.until ?? '');
  const [note, setNote] = useState(start.rule?.note ?? '');
  const known = [...new Set([...(view.programs ?? []).map((p) => p.id), ...(start.rule?.programs ?? [])])];
  const named = [...programs, ...others.split(',').map((x) => x.trim()).filter(Boolean)];
  const ready = !!allow && (allow === 'none' || !!giver.trim()) && (allow !== 'named' || named.length > 0);
  const save = async () => {
    const ok = await act({
      action: 'set', allow, ...(ws ? { ws } : {}), given_by: giver.trim(), note: note.trim(),
      ...(allow === 'named' ? { programs: named } : {}), ...(allow !== 'none' && until ? { until } : {}),
    });
    if (ok) onClose();
  };
  return html`
    <${Stack} gap="medium">
      <${SubHeading}>${w('formTitle')}<//>
      <${Note}>${w('formLede')}<//>
      <${Select} label=${w('where')} value=${ws} onChange=${setWs} options=${places} />
      <${Choice} boxed cols=${2} label=${w('which')} value=${allow} onChange=${setAllow}
        options=${ANSWERS.map((a) => ({ value: a, label: w(`answer.${a}`), hint: w(`answerHint.${a}`) }))} />
      ${allow === 'named' && known.length ? html`<${Choice} multi label=${w('programs')} hint=${w('programsHint')} value=${programs} onChange=${setPrograms} options=${known.map((id) => [id, id])} />` : null}
      ${allow === 'named' ? html`<${TextField} label=${known.length ? w('otherPrograms') : w('programs')} hint=${w('otherHint')} value=${others} maxLength=${500} onInput=${setOthers} />` : null}
      <${TextField} label=${allow === 'none' ? w('giverIfAny') : w('giver')} hint=${w('giverHint')} value=${giver} maxLength=${200} onInput=${setGiver} />
      ${allow === 'none' ? null : html`<${TextField} type="date" label=${w('lastDay')} hint=${w('lastDayHint')} value=${until} onInput=${setUntil} />`}
      <${TextField} label=${w('note')} hint=${w('noteHint')} value=${note} maxLength=${500} onInput=${setNote} />
      <${Actions}>
        <${Loud} control disabled=${busy || !ready} onClick=${save}>${w('save')}<//>
        <${Action} small control onClick=${onClose}>${w('cancel')}<//>
      <//>
    <//>`;
}

/** For a manager: what the AIs did with the material, by program and never by person. */
function UseOfMaterial({ view }) {
  const nameOf = (ws) => (ws ? view.workspaces.find((x) => x.ws === ws)?.name ?? w('goneWorkspace') : view.name);
  const said = (u) => [u.read ? w('didRead', { n: u.read }) : null, u.used ? w('didUse', { n: u.used }) : null, u.refused ? w('didNotGet', { n: u.refused }) : null].filter(Boolean).join(' ');
  return html`
    ${view.use?.length ? html`
      <${SubHeading}>${w('useTitle')}<//>
      <${Facts} wide rows=${view.use.slice(0, 20).map((u, i) => ({ key: i, k: aiName(u.ai), v: said(u), sub: `${nameOf(u.ws)}. ${w('last', { date: date(u.last) })}` }))} />` : null}
    ${view.results?.length ? html`
      <${SubHeading}>${w('resultsTitle')}<//>
      <${Facts} wide rows=${view.results.slice(0, 10).map((r, i) => ({ key: i, k: aiName(r.ai), v: w('approvedBy', { who: writerName(r.by), date: date(r.at) }), sub: nameOf(r.ws) }))} />` : null}`;
}

/**
 * The permission to use AI on the place's material.
 * @param {{ orgId: string, permission: { view: any, reload: () => Promise<void> }, confirm: Function, num: string }} props
 */
export function AiPermission({ orgId, permission, confirm, num }) {
  const { view, reload } = permission;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState({ text: '', error: false });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(null);
  if (!view) return null;
  const act = async (body) => {
    setBusy(true); setSaid({ text: '', error: false });
    try {
      await apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/ai-permission`, body);
      setSaid({ text: w(body.action === 'clear' ? 'cleared' : 'saved'), error: false });
      await reload();
      return true;
    } catch (err) {
      swallowed('ai-permission: act', err);
      setSaid({ text: err?.message || w('failed'), error: true });
      return false;
    } finally { setBusy(false); }
  };
  const own = view.workspaces.filter((x) => x.rule);
  const written = !!view.rule || own.length > 0;
  const rows = [...(view.rule ? [{ ws: '', name: w('whole'), rule: view.rule }] : []), ...own];
  const ended = rows.filter((r) => r.rule.ended);
  // A place that has a rule is changed on its own row, so an empty form never replaces a written permission.
  const free = [...(view.rule ? [] : [['', w('whole')]]), ...view.workspaces.filter((x) => !x.rule).map((x) => [x.ws, x.name])];
  // Removing a rule can open the material to every AI program, so the question says what applies after it.
  const askClear = (r) => confirm(
    w(r.ws && view.rule ? 'clearToWhole' : 'clearToFree', { name: r.name }),
    () => act({ action: 'clear', ...(r.ws ? { ws: r.ws } : {}) }),
    { danger: true, title: w('clearTitle'), confirmLabel: w('clear') },
  );
  const doorsOf = (r) => (view.you_manage && !form ? html`
    ${r.rule.ended ? null : html`<${Action} small disabled=${busy} onClick=${() => setForm(r)}>${w('change')}<//>`}
    <${Action} small disabled=${busy} onClick=${() => askClear(r)}>${w('clear')}<//>` : null);
  const body = html`
    <${Stack} gap="medium">
      ${said.text ? html`<${Note} kind="message" error=${said.error}>${said.text}<//>` : null}
      ${view.you_manage && !form ? ended.map((r) => html`<${Box} key=${`ended-${r.ws}`} tone="decide" beside
        doors=${html`<${Loud} control onClick=${() => setForm(r)}>${w('renew')}<//>`}><b>${w('endedBand', { name: r.name, date: date(r.rule.until) })}</b><//>`) : null}
      <${Row} align="end">
        <${Note}>${written ? w('lede') : w('none')}<//>
        <${HelpTip} term="concept.aiPermission" label=${w('title')} />
      <//>
      ${rows.map((r) => html`<${RuleRow} key=${r.ws || '*'} name=${r.name} rule=${r.rule} doors=${doorsOf(r)} />`)}
      ${written && !view.rule ? html`<${Note} kind="quiet">${w('restFree')}<//>` : null}
      ${form ? html`<${PermissionForm} key=${form.ws || '*'} view=${view} start=${form} places=${form.rule ? [[form.ws, form.name]] : free} busy=${busy} act=${act} onClose=${() => setForm(null)} />` : html`
        <${Actions}>
          ${view.you_manage && free.length ? html`<${Action} small onClick=${() => setForm({ ws: free[0][0], rule: null })}>${w('write')}<//>` : null}
          <${Action} small copy=${w('prompt', { name: view.name, id: orgId })} copiedLabel=${t('organisms.team.copied')}>${t('common.copyForAi')}<//>
        <//>`}
      ${view.you_manage ? null : html`<${Note} kind="quiet">${w('ask', { who: view.ask.map(writerName).join(', ') })}<//>`}
      <${UseOfMaterial} view=${view} />
      ${written ? html`<${Note} kind="quiet">${w('limits')}<//>` : null}
    <//>`;
  // With nothing written down the section is one row until it is opened, as the other sections of the page are.
  return written
    ? html`<${Section} id="ai-permission" num=${num} title=${w('title')}>${body}<//>`
    : html`<${Section} fold id="ai-permission" num=${num} title=${w('title')} sub=${w('sub')} wrap open=${open} onToggle=${() => setOpen((o) => !o)}>${body}<//>`;
}
