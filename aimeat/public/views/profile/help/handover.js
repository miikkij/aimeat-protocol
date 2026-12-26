/**
 * @file public/views/profile/help/handover.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Handover: what you leave to the team" of the page Ask someone who knows
 *   (canvas board O11, feature 18 of NextGen 2026-12). The person's AI finds the topics and writes
 *   the drafts (the skill aimeat-handover, into the person's own memory); this section is where the
 *   person reads a draft exactly as the team would and decides: hand over to the team, keep, delete.
 *   The decision goes to POST /v1/handover/topics/:topic/decide, which takes only the person signed
 *   in; nothing else can make a topic the team's.
 *
 *   One row per topic, its state at the right and one grey line under its name. A row opens the
 *   topic under it: the draft, the shared place it goes to, and the three choices at the panel's
 *   foot. The first topic that waits for a decision is open when the page loads.
 *
 *   Live data by the `aimeat-live-update` event, never on a timer.
 * @structure Handover({ num, showToast })
 * @usage <${Handover} num=${numOf['hp-handover']} showToast=${showToast} />
 * @version-history
 *   v1.1.1 — 2026-12-26 — A decision names the version of the topic on the screen, and a refused one loads it again.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 *   v1.1.0 — 2026-12-07 — A topic handed over to a place or document deleted since reads "Handed over,
 *     since removed" with its own line, panel and delete question, instead of "No draft yet".
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { myHandover, decideHandover, handoverDay } from '/js/services/handover.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Cell } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Markdown } from '/components/Markdown.js';
import { Select } from '/components/Select.js';
import { Stack } from '/components/Layout.js';
import { useConfirm } from '/components/Modal.js';

const html = htm.bind(h);
const x = (key, vars) => t(`handover.page.${key}`, vars);
const TONE = { draft: 'attention', found: 'off', handed_over: 'fine', handed_over_removed: 'off', kept: 'off' };
const waits = (topic) => topic.status === 'draft' || topic.status === 'found';
/** Handed over, whether or not the team's copy still exists: only the person's own line is left to decide on. */
const wentAway = (topic) => topic.status === 'handed_over' || topic.status === 'handed_over_removed';

/** The one grey line under a topic's name: where it stands, in a sentence. */
function lineOf(topic) {
  if (topic.status === 'handed_over') {
    return x('lineHandedOver', { day: handoverDay(topic.handed_over?.at), ws: topic.handed_over?.wsName || '', place: topic.handed_over?.organismName || '' });
  }
  if (topic.status === 'handed_over_removed') {
    return x('lineHandedOverRemoved', { day: handoverDay(topic.handed_over?.at), place: topic.handed_over?.organismName || '' });
  }
  if (topic.status === 'kept') return x('lineKept');
  if (topic.status === 'found') return x('lineFound');
  return topic.interviewed_at ? x('lineDraftOn', { day: handoverDay(topic.interviewed_at) }) : x('lineDraft');
}

/** What an opened topic shows: the draft as the team would read it, and where it goes. */
function TopicPanel({ topic, places, place, onPlace }) {
  if (topic.status === 'handed_over') {
    const ho = topic.handed_over || {};
    return html`<${Stack} gap="small">
      <${Note} kind="hint">${x('panelHandedOver', { place: ho.organismName || '', ws: ho.wsName || '' })}<//>
      <${Action} small soft href=${`/v1/profile?tab=organisms&org=${encodeURIComponent(ho.organism || '')}&ws=${encodeURIComponent(ho.ws || '')}`}>${x('openWorkspace')}<//>
    <//>`;
  }
  if (topic.status === 'handed_over_removed') {
    return html`<${Note} kind="hint">${x('panelHandedOverRemoved', { place: topic.handed_over?.organismName || '', day: handoverDay(topic.handed_over?.at) })}<//>`;
  }
  if (!topic.markdown) return html`<${Note} kind="hint">${x('panelNoDraft', { title: topic.title })}<//>`;
  return html`<${Stack} gap="medium">
    <${Note} kind="caption">${topic.status === 'kept' ? x('panelKept') : x('panelDraft')}<//>
    <${Box} scroll document packed><${Markdown} text=${topic.markdown} /><//>
    ${places.length
      ? html`<${Select} label=${x('place')} value=${place} onChange=${onPlace} fit
          options=${places.map((p) => [p.id, p.name])} placeholder=${places.length > 1 ? x('placeChoose') : undefined} />`
      : html`<${Note} kind="state" tone="attention">${x('noPlace')}<//>`}
  <//>`;
}

/** @param {{ num?: string, showToast?: (msg: string, kind?: unknown) => void }} props */
export function Handover({ num, showToast }) {
  const [state, setState] = useState(/** @type {any} */ (null));
  const [error, setError] = useState('');
  const [open, setOpen] = useState(/** @type {string | null | undefined} */ (undefined));
  const [placeOf, setPlaceOf] = useState(/** @type {Record<string, string>} */ ({}));
  const [busy, setBusy] = useState(false);
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try { setState(await myHandover()); setError(''); }
    catch (err) { swallowed('handover: load', err); setError(err?.message || x('loadFailed')); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  const topics = state?.topics ?? [];
  const places = state?.places ?? [];
  // What waits for the person first, then what they kept, then what the team has.
  const rank = { draft: 0, found: 1, kept: 2, handed_over: 3, handed_over_removed: 4 };
  const rows = topics.map((tp, i) => [tp, i]).sort((a, b) => (rank[a[0].status] - rank[b[0].status]) || (a[1] - b[1])).map(([tp]) => tp);
  // Until the person opens or closes a row themselves, the first draft that waits is open.
  const opened = open === undefined ? (rows.find((tp) => tp.status === 'draft')?.topic ?? null) : open;
  const placeFor = (tp) => placeOf[tp.topic] ?? tp.place?.id ?? (places.length === 1 ? places[0].id : '');

  const decide = async (tp, decision, done) => {
    if (busy) return;
    setBusy(true);
    try {
      await decideHandover(tp.topic, { decision, version: tp.version, ...(decision === 'hand_over' ? { organism_id: placeFor(tp) } : {}) });
      showToast?.(done, 'success');
      setOpen(null);
      await load();
    } catch (err) {
      swallowed('handover: decide', err);
      showToast?.(err?.message || x('failed'), 'error');
      // A topic that changed meanwhile is shown as it is now, so the next press is about what is on the screen.
      await load();
    } finally { setBusy(false); }
  };
  const askHandOver = (tp) => {
    const place = places.find((p) => p.id === placeFor(tp));
    if (!place) { showToast?.(x('placeChoose'), 'error'); return; }
    confirm(x('askHandOver', { title: tp.title, place: place.name }), () => decide(tp, 'hand_over', x('doneHandOver', { place: place.name })),
      { title: x('askHandOverTitle'), confirmLabel: x('handOver') });
  };
  const askDelete = (tp) => confirm(
    tp.status === 'handed_over' ? x('askDeleteOwnLine', { title: tp.title })
      : tp.status === 'handed_over_removed' ? x('askDeleteRemovedLine', { title: tp.title })
        : x('askDelete', { title: tp.title }),
    () => decide(tp, 'delete', x('doneDelete')), { title: x('askDeleteTitle'), confirmLabel: x('delete'), danger: true });

  const doorsOf = (tp) => {
    if (wentAway(tp)) return html`<${Action} small tone="danger" disabled=${busy} onClick=${() => askDelete(tp)}>${x('deleteOwnLine')}<//>`;
    return html`
      ${tp.markdown ? html`<${Loud} control disabled=${busy || !places.length} onClick=${() => askHandOver(tp)}>${x('handOver')}<//>` : null}
      ${tp.status !== 'kept' ? html`<${Action} disabled=${busy} onClick=${() => decide(tp, 'keep', x('doneKeep'))}>${x('keep')}<//>` : null}
      <${Action} tone="danger" disabled=${busy} onClick=${() => askDelete(tp)}>${x('delete')}<//>`;
  };

  const waiting = topics.filter(waits).length;
  return html`
    <${Section} id="hp-handover" num=${num} title=${x('title')} count=${waiting || undefined}>
      <${Stack} gap="medium">
        <${Note} kind="lead">${x('lead')}<//>
        ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
        <${List} cols="name-state" empty=${x('empty')} loading=${!state && !error}
          rows=${state ? rows : []}
          render=${(tp) => html`
            <${Row} key=${tp.topic} open=${opened === tp.topic} onToggle=${() => setOpen(opened === tp.topic ? null : tp.topic)}
              panel=${html`<${TopicPanel} topic=${tp} places=${places} place=${placeFor(tp)} onPlace=${(v) => setPlaceOf((m) => ({ ...m, [tp.topic]: v }))} />`}
              panelDoors=${doorsOf(tp)}>
              <${Name} meta=${lineOf(tp)}>${tp.title}<//>
              <${Cell}><${Mark} kind="status" tone=${TONE[tp.status] || 'off'}>${x(`state.${tp.status}`)}<//><//>
            <//>`} />
        ${topics.length ? html`<${Note} kind="hint">${x('whoSees')}<//>` : null}
        <${Note} kind="aside">${x('aside')}<//>
      <//>
      <${ConfirmUI} />
    <//>`;
}
