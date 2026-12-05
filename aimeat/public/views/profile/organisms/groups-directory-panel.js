/**
 * @file public/views/profile/organisms/groups-directory-panel.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The part of a shared place's groups that follows the identity provider's directory,
 *   for the place's creator and admins (only they read it: GET /v1/organisms/:id/groups answers
 *   `directory` to them). Without a bound identity provider it is one quiet line saying how groups from
 *   one come into use. With one, the three ways stand on their own rows, each saying what happens when
 *   it is chosen, and the chosen one is marked; in the way "suggestions" the suggested directory groups
 *   follow, each with "Take into use" and "Dismiss", and the dismissed ones with "Suggest again". The
 *   choices go to PATCH /v1/organisms/:id/groups; taking a suggestion is the group save the panel does.
 * @structure GroupsDirectoryPart({ directory, busy, onMode, onDismiss, onRestore, onTake })
 * @usage html`<${GroupsDirectoryPart} directory=${dir} busy=${busy} onMode=${setMode} onDismiss=${dismiss} onRestore=${restore} onTake=${take} />`
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';

const html = htm.bind(h);
const G = (key, vars) => t('organisms.groups.' + key, vars);
const MODES = ['manual', 'suggest', 'auto'];

export function GroupsDirectoryPart({ directory, busy, onMode, onDismiss, onRestore, onTake }) {
  if (!directory) return null;
  if (!directory.connected) return html`<${Note} kind="quiet">${G('dirNone')}<//>`;
  const dismissed = (directory.groups || []).filter(g => g.dismissed && !g.linked_to);
  return html`
    <${SubHeading} desc=${G('dirLead')}>${G('dirTitle', { name: directory.connection_name || '' })}<//>
    <${List} cols="name-doors">
      ${MODES.map(m => html`<${Row} key=${m}>
        <${Name} desc=${G('mode.' + m + 'Desc')}>${G('mode.' + m)}<//>
        <${Doors}>
          ${directory.mode === m
            ? html`<${Mark} kind="status" tone="fine">${G('inUse')}<//>`
            : html`<${Action} small row disabled=${busy} ariaLabel=${G('chooseLabel', { mode: G('mode.' + m) })} onClick=${() => onMode(m)}>${G('choose')}<//>`}
        <//>
      <//>`)}
    <//>
    ${directory.mode === 'suggest' ? html`
      <${SubHeading}>${G('suggestionsTitle')}<//>
      <${List} cols="name-desc-doors" empty=${G('suggestionsNone')}>
        ${(directory.suggestions || []).map(s => html`<${Row} key=${s.id}>
          <${Name}>${s.name}<//>
          <${Desc}>${tn('organisms.groups.dirMembers', s.members_now)}<//>
          <${Doors}>
            <${Action} small row disabled=${busy} onClick=${() => onTake(s)}>${G('take')}<//>
            <${Action} small row tone="quiet" disabled=${busy} onClick=${() => onDismiss(s)}>${G('dismiss')}<//>
          <//>
        <//>`)}
      <//>
      ${dismissed.length ? html`
        <${SubHeading}>${G('dismissedTitle')}<//>
        <${List} cols="name-desc-doors">
          ${dismissed.map(s => html`<${Row} key=${s.id} faded>
            <${Name}>${s.name}<//>
            <${Desc}>${tn('organisms.groups.dirMembers', s.members_now)}<//>
            <${Doors}><${Action} small row disabled=${busy} onClick=${() => onRestore(s)}>${G('restore')}<//><//>
          <//>`)}
        <//>` : null}` : null}`;
}
