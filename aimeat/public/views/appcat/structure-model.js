/**
 * @file public/views/appcat/structure-model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app's data model on its structure page: each kind of record the app keeps, where
 *   it is stored and why, and under it every field with the components that show it. A field no ready
 *   component shows says so. Read from the structure's `model` (services/app/data-model-report.ts),
 *   which comes from the draft while the app is being built, so the person sees what a change of a
 *   field reaches before anything is published. An app that keeps data and declares no model says so, with
 *   the reason its builder wrote or what happens at the next update (the structure's `model_absent`).
 *   Draws nothing for an app that keeps no data.
 *
 *   Writes no class; the parts are components.
 * @structure StructureModel({ model, absent })
 * @usage html`<${StructureModel} model=${structure.model} absent=${structure.model_absent} />`
 * @version-history
 *   v1.1.0 — 2026-12-27 — `absent`: why the app has no data model.
 *   v1.0.1 — 2026-12-24 — The fields are Facts rows: the list grid had three columns for two cells, so
 *     a field's name and the components that show it stood on different lines.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { h } from 'preact';
import htm from 'htm';
import { Section } from '/components/Section.js';
import { Group } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { tOr, localText } from '/js/i18n.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);

/** The components that show a field, each once, in the reader's words. */
const shownIn = (field) => [...new Set(field.shown_in.map((s) => tOr(`appcat.structure.model.component.${s.component}`, s.component)))].join(', ');

/** The lines that say where in the code each component is: for the AI and a developer, on the row's title. */
const linesOf = (field) => field.shown_in.map((s) => `${s.component}, ${x('structure.model.line', { line: s.line })}`).join('\n');

/** An app with no data model: the reason, or that there is none and what the next update needs. */
function NoModel({ absent }) {
  return html`<${Section} id="structure-model" title=${x('structure.model.title')}>
    <${Note} kind="lead">${x('structure.model.absent')}<//>
    ${absent.reason ? html`<${Facts} wide rows=${[{ k: x('structure.model.reason'), v: absent.reason, sub: x('structure.model.reasonBy') }]} />`
      : absent.update === 'refused' ? html`<${Box} tone="waiting" name=${x('structure.model.noReason')}><${Note}>${x('structure.model.refused')}<//><//>`
        : html`<${Note}>${[x('structure.model.noReason'), absent.update === 'as_before' ? x('structure.model.asBefore') : ''].filter(Boolean).join(' ')}<//>`}
  <//>`;
}

export function StructureModel({ model, absent }) {
  if (!model && absent) return html`<${NoModel} absent=${absent} />`;
  if (!model || (!model.kinds.length && !model.problems.length)) return null;
  return html`<${Section} id="structure-model" title=${x('structure.model.title')}>
    <${Note} kind="lead">${x('structure.model.lead')}<//>
    ${model.problems.length ? html`<${Box} tone="waiting" name=${x('structure.model.problems')}>
      ${model.problems.map((p) => html`<${Note} key=${p}>${p}<//>`)}
    <//>` : null}
    ${model.kinds.map((k) => html`<${Group} key=${k.name} title=${localText(k.label)} count=${k.fields.length} apart>
      <${Note}>${[x(`structure.model.store.${k.store}`), localText(k.why)].filter(Boolean).join(' ')}<//>
      <${Facts} wide rows=${k.fields.map((f) => ({
        key: f.name,
        k: localText(f.label),
        v: html`<span title=${linesOf(f)}>${f.shown_in.length ? x('structure.model.shownIn', { where: shownIn(f) }) : x('structure.model.notShown')}</span>`,
        missing: !f.shown_in.length,
        sub: [x(`structure.model.type.${f.type}`), f.required ? x('structure.model.required') : ''].filter(Boolean).join(' · '),
      }))} />
    <//>`)}
  <//>`;
}
