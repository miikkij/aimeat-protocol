/**
 * @file data-wallet/stays.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data Wallet's block "What stays if you erase your account", inside section 04
 *   (the data export), where a person takes their data out before they go. What an account wrote
 *   into the workspaces of shared places belongs to those places and stays after an erasure, with
 *   "former member" in place of the name. The block lists each place with how many workspaces,
 *   documents, records and comments of this account stay there, links to the place so the person
 *   can delete what should go, and says so. The numbers are `stays_after_erasure` of the export
 *   plan (GET /v1/owners/:name/exports/plan), which the page reads at mount.
 * @structure staysAfterErasure(plan)
 * @usage ${staysAfterErasure(ctx.exportPlan)} in data-wallet/page.js secExport
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Field } from '/components/Field.js';
import { x, n } from './frame.js';

/** One place's line: only the kinds it has, as "2 workspaces, 14 documents". */
function countsLine(p) {
  return [
    p.workspaces ? x(p.workspaces === 1 ? 'stays.workspace' : 'stays.workspaces', { n: n(p.workspaces) }) : '',
    p.documents ? x(p.documents === 1 ? 'stays.document' : 'stays.documents', { n: n(p.documents) }) : '',
    p.records ? x(p.records === 1 ? 'stays.record' : 'stays.records', { n: n(p.records) }) : '',
    p.comments ? x(p.comments === 1 ? 'stays.comment' : 'stays.comments', { n: n(p.comments) }) : '',
  ].filter(Boolean).join(', ');
}

/** What an erasure of the account would leave in shared places. */
export function staysAfterErasure(plan) {
  const places = plan?.stays_after_erasure?.places || [];
  return html`
    <${Field} label=${x('stays.title')} group>
      <${Note} kind="lead">${x('stays.lead')}<//>
      ${places.length === 0 ? html`<${Note} kind="hint">${x('stays.none')}<//>` : html`
        <${List} cols="name-desc-doors" keepCols head=${[x('stays.colPlace'), x('stays.colStays'), '']}>
          ${places.map((p) => html`
            <${Row} key=${p.organism_id}>
              <${Name}>${p.organism_name}<//>
              <${Desc}>${countsLine(p)}<//>
              <${Doors}><${Action} small row soft href=${`/v1/profile?tab=organisms&org=${encodeURIComponent(p.organism_id)}`}>${x('stays.open')}<//><//>
            <//>`)}
        <//>
        <${Note} kind="hint">${x('stays.how')}<//>`}
    <//>`;
}
