/**
 * @file public/views/appcat/structure-model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app's data model on its structure page: each kind of record the app keeps, where
 *   it is stored and why, and under it every field with the components that show it. A field no ready
 *   component shows says so. Read from the structure's `model` (services/app/data-model-report.ts),
 *   which comes from the draft while the app is being built, so the person sees what a change of a
 *   field reaches before anything is published. Draws nothing for an app that declares no model.
 *
 *   Writes no class; the parts are components.
 * @structure StructureModel({ model })
 * @usage html`<${StructureModel} model=${structure.model} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { h } from 'preact';
import htm from 'htm';
import { Section } from '/components/Section.js';
import { List, Row, Name, Desc, Group } from '/components/List.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { tOr, localText } from '/js/i18n.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);

/** The components that show a field, each once, in the reader's words. */
const shownIn = (field) => [...new Set(field.shown_in.map((s) => tOr(`appcat.structure.model.component.${s.component}`, s.component)))].join(', ');

/** The lines that say where in the code each component is: for the AI and a developer, on the row's title. */
const linesOf = (field) => field.shown_in.map((s) => `${s.component}, ${x('structure.model.line', { line: s.line })}`).join('\n');

export function StructureModel({ model }) {
  if (!model || (!model.kinds.length && !model.problems.length)) return null;
  return html`<${Section} id="structure-model" title=${x('structure.model.title')}>
    <${Note} kind="lead">${x('structure.model.lead')}<//>
    ${model.problems.length ? html`<${Box} tone="waiting" name=${x('structure.model.problems')}>
      ${model.problems.map((p) => html`<${Note} key=${p}>${p}<//>`)}
    <//>` : null}
    ${model.kinds.map((k) => html`<${Group} key=${k.name} title=${localText(k.label)} count=${k.fields.length} apart>
      <${Note}>${[x(`structure.model.store.${k.store}`), k.why].filter(Boolean).join(' ')}<//>
      <${List} cols="name-desc-doors">
        ${k.fields.map((f) => html`<${Row} key=${f.name} id=${`structure-field-${k.name}-${f.name}`}>
          <${Name} meta=${[x(`structure.model.type.${f.type}`), f.required ? x('structure.model.required') : ''].filter(Boolean).join(' · ')}>${localText(f.label)}<//>
          <${Desc} title=${linesOf(f)} faint=${!f.shown_in.length}>${f.shown_in.length ? x('structure.model.shownIn', { where: shownIn(f) }) : x('structure.model.notShown')}<//>
        <//>`)}
      <//>
    <//>`)}
  <//>`;
}
