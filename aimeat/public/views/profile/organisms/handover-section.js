/**
 * @file public/views/profile/organisms/handover-section.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Handed-over knowledge" of a shared place's page (canvas board O12,
 *   feature 18 of NextGen 2026-12): the topics members handed over to this place, each with whom it
 *   came from and when, and the way into the workspace that holds them. The documents are the
 *   place's own, so the list stays the same after an author's account is closed or erased.
 *
 *   An owner or admin of the place also sees where each person's handover stands: how many topics
 *   they handed over and how many wait for their decision. The node sends those counts to nobody
 *   else, and never a waiting topic's title or draft (GET /v1/organisms/:id/handover).
 *
 *   The section is drawn once it holds something; `onCount` tells the page so it can number it.
 * @structure OrgHandover({ org, id, num, onCount, onOpenWs })
 * @usage <${OrgHandover} org=${org} id="og-handover" num=${numOf('og-handover')} onCount=${setHandoverCount} onOpenWs=${onOpenWs} />
 * @version-history
 *   v1.0.1 — 2026-12-26 — Two people may have had one name, one after the other: each has a row.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { placeHandover, handoverDay, handoverLine } from '/js/services/handover.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Who, Cell, Doors, Group } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);
const x = (key, vars) => t(`handover.place.${key}`, vars);

/** The mark at the end of a person's row: a handover with topics that wait is unfinished. */
function HandoverMark({ person }) {
  if (person.account === 'gone') return html`<${Mark} kind="status" tone="off">${t('handover.counts.gone')}<//>`;
  return person.waiting > 0
    ? html`<${Mark} kind="status" tone="attention">${t('handover.counts.unfinished')}<//>`
    : html`<${Mark} kind="status" tone="fine">${t('handover.counts.done')}<//>`;
}

/** @param {{ org: any, id: string, num?: string, onCount?: (n: number) => void, onOpenWs?: (ws: string) => void }} props */
export function OrgHandover({ org, id, num, onCount, onOpenWs }) {
  const [state, setState] = useState(/** @type {any} */ (null));

  const load = useCallback(() => placeHandover(org.id)
    .then((s) => setState(s))
    .catch((err) => { swallowed('handover-section: load', err); setState(null); }), [org.id]);
  useEffect(() => { load(); return onLiveUpdate(['organisms', 'memory'], load); }, [load]);

  const documents = state?.documents ?? [];
  const people = state?.lead?.people ?? [];
  const count = documents.length + people.filter((p) => p.waiting > 0 && p.handed_over === 0).length;
  useEffect(() => { onCount?.(count); }, [count, onCount]);

  if (!count) return null;
  const ws = state?.workspace?.ws;
  return html`
    <${Section} id=${id} num=${num} title=${x('title')} count=${documents.length || undefined}>
      <${Note} kind="lead">${x('lead')}<//>
      ${documents.length ? html`
        <${List} cols="name-who-doors">
          ${documents.map((d) => html`
            <${Row} key=${d.id}>
              <${Name} onOpen=${ws && onOpenWs ? () => onOpenWs(ws) : undefined}>${d.title}<//>
              <${Who}>${x('from', { name: d.from_name, day: handoverDay(d.at) })}<//>
              <${Doors}>${ws && onOpenWs ? html`<${Action} small row soft onClick=${() => onOpenWs(ws)}>${x('openWs')}<//>` : null}<//>
            <//>`)}
        <//>` : null}
      ${people.length ? html`
        <${Group} title=${x('stateTitle')} count=${people.length} apart>
          <${List} cols="name-state">
            ${people.map((p, i) => html`
              <${Row} key=${`${p.ghii}-${i}`}>
                <${Name} meta=${handoverLine(p)}>${p.name}<//>
                <${Cell}><${HandoverMark} person=${p} /><//>
              <//>`)}
          <//>
        <//>
        <${Note} kind="hint">${x('leadHint')}<//>` : null}
    <//>`;
}
