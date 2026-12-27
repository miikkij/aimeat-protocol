/**
 * @file public/views/profile/packages/choice-dialog.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The question an install or an update asks when the package uses a part another package
 *   installs and the reader has that package installed more than once (409 DEPENDENCY_CHOICE_NEEDED):
 *   which install this one works with. One choice per such package, each install by its name and the
 *   day it was installed; Cancel, or Install (Update) with the choice, which the caller sends as
 *   `dependency_instances`. Get apps (get-page.js) and the Packages page (profile/packages-tab.js) ask
 *   it the same way. Data only: Modal, Choice, Note and Action draw it; no class here.
 * @structure choicesOf(err) · ChoiceDialog({ name, kind, choices, picked, depName, onChoose, onCancel, onConfirm })
 * @usage const choices = choicesOf(err);   // [] for any other refusal
 *        html`<${ChoiceDialog} name=${name} kind="install" choices=${c.choices} picked=${c.picked}
 *          depName=${(g) => g} onChoose=${choose} onCancel=${cancel} onConfirm=${confirm} />`
 * @version-history
 *   2026-12-27 — Moved from views/appcat/ (folder boundaries).
 *   v1.0.0 — 2026-12-05 — Moved out of get-page.js (ChoiceDialog) and get-state.js (choicesOf),
 *     unchanged, so the Packages page asks with the same dialog.
 */
import { h } from 'preact';
import htm from 'htm';
import { Modal } from '/components/Modal.js';
import { Note } from '/components/Note.js';
import { Action, Loud } from '/components/Action.js';
import { Choice } from '/components/Choice.js';
import { t } from '/js/i18n.js';
import { date } from '/js/format.js';
import { x } from '/views/profile/packages/frame.js';

const html = htm.bind(h);

/**
 * The installs a refusal asks the reader to choose between (409 DEPENDENCY_CHOICE_NEEDED's `choices`):
 * [{ group_id, instances: [{ instance_id, label, installed_at }] }], each named shared package with
 * its installs. Empty for any other refusal.
 */
export function choicesOf(err) {
  const list = err?.response?.error?.details?.choices ?? err?.error?.details?.choices;
  return Array.isArray(list) ? list.filter((c) => c && c.group_id && Array.isArray(c.instances) && c.instances.length) : [];
}

/**
 * The dialog. `name` is the package being installed or updated; `kind` 'install' or 'update' names the
 * button; `picked` maps a shared package's group id to the chosen install id; `depName(group)` gives
 * the shared package's name in the page's words. The button waits until every package has a choice.
 */
export function ChoiceDialog({ name, kind, choices, picked, depName, onChoose, onCancel, onConfirm }) {
  const ready = choices.every((g) => picked[g.group_id]);
  const footer = html`
    <${Action} soft onClick=${onCancel}>${t('common.cancel')}<//>
    <${Loud} control disabled=${!ready} onClick=${onConfirm}>${kind === 'update' ? x('cat.update') : x('install')}<//>`;
  return html`<${Modal} open size="sm" title=${x('cat.pick.title', { name })} onClose=${onCancel} footer=${footer}>
    <${Note} kind="quiet">${x('cat.pick.lead', { name })}<//>
    ${choices.map((g) => html`<${Choice} key=${g.group_id} boxed dot name=${'pick-' + g.group_id} label=${depName(g.group_id)}
      value=${picked[g.group_id] ?? ''} onChange=${(v) => onChoose(g.group_id, v)}
      options=${g.instances.map((i) => ({
        value: i.instance_id, label: i.label,
        hint: i.installed_at ? x('cat.pick.installedOn', { date: date(i.installed_at) }) : '',
      }))} />`)}
  <//>`;
}
