/**
 * @file public/views/profile/discover/reuse-import.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settings, Discover, Data and content: a found item brought into a project. ProjectPick
 *   chooses the shared place and the workspace, and ImportedPanel says what came of it and where it is.
 *   The place chosen stays for the next item (the view holds it), because one piece of work takes several.
 * @structure usePlaces() · ProjectPick({ project, onChange, places }) · ImportedPanel({ done, project, onAgain, busy, error })
 * @usage <${ProjectPick} places=${places} project=${project} onChange=${setProject} />
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material is taken into a project).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { num } from '/js/format.js';
import * as reuse from '/js/services/reuse.js';
import { listWorkspaces } from '/js/services/dataproducts.js';
import { Fields } from '/components/Field.js';
import { Select } from '/components/Select.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Hint } from '/components/Hint.js';
import { Action } from '/components/Action.js';

const m = (key, vars) => t('discover.material.' + key, vars);
const OTHERS_SHOWN = 8;

/** The person's shared places, null until they are read. */
export function usePlaces() {
  const [places, setPlaces] = useState(null);
  useEffect(() => { reuse.myPlaces().then(setPlaces); }, []);
  return places;
}

export function ProjectPick({ project, onChange, places }) {
  const [list, setList] = useState([]);
  const org = project.organism_id;
  useEffect(() => {
    let alive = true;
    setList([]);
    if (org) {
      listWorkspaces(org).then((found) => {
        if (!alive) return;
        setList(found);
        if (found.length === 1) onChange({ organism_id: org, ws: found[0].value });
      });
    }
    return () => { alive = false; };
  }, [org, onChange]);
  if (places && !places.length) return html`<${Note} kind="hint">${m('noPlace')}<//>`;
  return html`
    <${Fields} cols=${2}>
      <${Select} label=${m('place')} value=${org} placeholder=${m('pick')} options=${places || []} onChange=${(v) => onChange({ organism_id: v, ws: '' })} />
      <${Select} label=${m('ws')} value=${project.ws} placeholder=${m('pick')} disabled=${!org || !list.length} options=${list} onChange=${(v) => onChange({ organism_id: org, ws: v })} />
    <//>
    <${Hint}>${m('importHint')}<//>`;
}

export function ImportedPanel({ done, onAgain, busy, error }) {
  const others = (done.other_files || []).slice(0, OTHERS_SHOWN);
  const page = `/v1/profile?tab=organisms&org=${encodeURIComponent(done.organism_id)}&ws=${encodeURIComponent(done.ws)}`;
  return html`
    <${Note} kind="lead">${done.rows === null || done.resource === 'works' ? m('importedWorks') : m('imported', { rows: num(done.rows), columns: num(done.columns.length) })}<//>
    ${done.document && !done.document.published ? html`<${Note} kind="hint">${m('documentWaits')}<//>` : null}
    ${done.document ? null : html`<${Note} kind="message" error>${m('documentMissing')}<//>`}
    ${done.publish_request ? html`<${Note} kind="hint">${m('publishWaits')}<//>` : null}
    <${Facts} rows=${[
      { k: m('inWorkspace'), v: html`<${Action} small soft href=${page}>${m('openWorkspace')}<//>` },
      ...(done.file ? [{ k: m('theFile'), v: done.file.title }] : []),
      { k: m('credit'), v: html`${done.credit} <${Action} small soft copy=${done.credit} copiedLabel=${t('common.copied')}>${m('copyCredit')}<//>` },
      ...others.map((f, i) => ({ k: i ? '' : m('otherFiles'), v: html`${f.title || f.format} <${Action} small soft disabled=${busy} onClick=${() => onAgain(f.url)}>${m('bringToo')}<//>` })),
    ]} />
    ${busy ? html`<${Note} kind="loading">${m('importing')}<//>` : null}
    ${error ? html`<${Note} kind="message" error>${error}<//>` : null}`;
}
