/**
 * @file public/views/home/agent-draft-card.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A drafted agent as one card with two buttons, in the new view (js/home-view.js): its
 *   name, what it does, when and where it works, what it may do, and "Change" or "Start". It stands
 *   between the person's sentence and the whole form of views/home/agent-new.js, which "Change" opens
 *   with the same draft.
 *
 *   NOTHING THAT LIMITS THE DECISION IS LEFT TO THE FORM. What the agent may do, the apps, workspaces
 *   and web sites its definition names, and a computer that is missing or off are on the card, because
 *   the press here makes the agent as the press in the form does. A choice the person has to make
 *   first (which workspace it watches) has no card: agent-new.js shows the form then.
 * @structure AgentDraftCard({ draft, when, place, reach, uses, sites, model, notes, problem, busy, onChange, onStart, onCancel })
 * @usage html`<${AgentDraftCard} draft=${draft} when=${words} reach=${areaLine(scopes, t)} onChange=${form} onStart=${start} onCancel=${back} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view's agents page).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { tOr } from '/js/i18n.js';
import { Box } from '/components/Box.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { Action, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';

const n = (key, fallback) => tOr('home.agentNew.' + key, fallback);

/**
 * @param {{ draft: any, when: string, place: { v: any, sub?: any }, reach: any, uses: string[], sites: string[], model: string,
 *   notes?: any, problem?: string, busy: boolean, onChange: () => void, onStart: () => void, onCancel?: () => void }} props
 */
export function AgentDraftCard({ draft, when, place, reach, uses, sites, model, notes, problem, busy, onChange, onStart, onCancel }) {
  return html`
    <${Box} name=${draft.displayName || draft.name}
      doors=${html`
        <${Loud} control disabled=${busy} onClick=${onStart}>${busy ? n('starting', 'Starting…') : n('cardStart', 'Start')}<//>
        <${Action} control disabled=${busy} onClick=${onChange}>${n('cardChange', 'Change')}<//>
        ${onCancel ? html`<${Action} control disabled=${busy} onClick=${onCancel}>${n('cancel', 'Cancel')}<//>` : null}`}>
      <${Stack} gap="small">
        <${Note} kind="lead">${draft.purpose}<//>
        <${Facts} rows=${[
          { k: n('when', 'Trigger'), v: when },
          { k: n('machine', 'On which computer'), v: place.v, sub: place.sub },
          { k: n('reach', 'What it can access'), v: reach },
          uses.length > 0 && { k: n('cardUses', 'Uses'), v: uses.join(', ') },
          sites.length > 0 && { k: n('browserSites', 'Allowed websites'), v: sites.map((s) => html`<${FactLine} key=${s}>${s}<//>`) },
          { k: n('model', 'Which model it uses'), v: model },
        ].filter(Boolean)} />
        ${notes}
        ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
      <//>
    <//>`;
}

export default AgentDraftCard;
