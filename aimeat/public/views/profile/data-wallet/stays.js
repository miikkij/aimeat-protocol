/**
 * @file data-wallet/stays.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data Wallet's block of what stays when a person deletes their account, inside section
 *   07 (delete-account.js). What an account wrote into the workspaces of shared places belongs to those
 *   places and stays after an erasure, with "former member" in place of the name. The block lists each
 *   place with how many workspaces, documents, records and comments of this account stay there, links to
 *   the place so the person can delete what should go, and says so. Under them the other things that
 *   stay, each with its reason. Both come from GET /v1/owners/:name/erasure (`stays`).
 * @structure staysAfterErasure(places, other)
 * @usage ${staysAfterErasure(plan.stays.places, [{ id, name, text }])} in data-wallet/delete-account.js
 * @version-history
 *   v1.1.0 — 2026-12-24 — Moved from section 04 to 07, and lists the other things that stay too: it said
 *     that everything else goes with the account, which sales records and signed documents do not.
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
import { Facts } from '/components/Facts.js';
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

/** What an erasure of the account leaves: in shared places, and the other things with their reasons. */
export function staysAfterErasure(places, other) {
  return html`
    <${Field} label=${x('stays.title')} group>
      ${places.length === 0 ? html`<${Note} kind="hint">${x('stays.none')}<//>` : html`
        <${Note} kind="lead">${x('stays.lead')}<//>
        <${List} cols="name-desc-doors" keepCols head=${[x('stays.colPlace'), x('stays.colStays'), '']}>
          ${places.map((p) => html`
            <${Row} key=${p.organism_id}>
              <${Name}>${p.organism_name}<//>
              <${Desc}>${countsLine(p)}<//>
              <${Doors}><${Action} small row soft href=${`/v1/profile?tab=organisms&org=${encodeURIComponent(p.organism_id)}`}>${x('stays.open')}<//><//>
            <//>`)}
        <//>
        <${Note} kind="hint">${x('stays.how')}<//>`}
      <${Facts} rows=${other.map((o) => ({ key: o.id, k: o.name, v: o.text }))} />
    <//>`;
}
