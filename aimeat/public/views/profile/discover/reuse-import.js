/**
 * @file public/views/profile/discover/reuse-import.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settings, Discover, Data and content: a found item brought into a project. ProjectPick
 *   chooses the shared place and the workspace, and ImportedPanel says what came of it and where it is.
 *   The place chosen stays for the next item (the view holds it), because one piece of work takes several.
 *   A table with more rows than the node reads is brought in part: the refusal holds the table's columns
 *   and their values, and PartPick lets the person choose the rows with them.
 * @structure errWords(err) · usePlaces() · useBring(onDone) · ProjectPick({ project, onChange, places }) ·
 *   PartPick({ part, disabled, onBring, children }) · ImportedPanel({ done, state, onAgain })
 * @usage <${ProjectPick} places=${places} project=${project} onChange=${setProject} />
 * @version-history
 *   v1.2.0 — 2026-12-24 — ProjectPick's `hint`: a file of a folder is not always a table.
 *   v1.1.0 — 2026-12-24 — PartPick and useBring: a part of a large table. errWords moved here.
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
import { Fields, FormActions } from '/components/Field.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Hint } from '/components/Hint.js';
import { Action, Loud } from '/components/Action.js';

const m = (key, vars) => t('discover.material.' + key, vars);
const OTHERS_SHOWN = 8;
const CONDITIONS = 4;

/** A refusal in the page's language, else the node's own words. */
export function errWords(err) {
  const key = `discover.material.err.${err?.code}`;
  const facts = err?.response?.error?.details || {};
  const words = err?.code ? t(key, { rows: num(facts.rows), max: num(facts.max_rows ?? facts.max_mb) }) : key;
  return words !== key ? words : err?.message || m('err.other');
}

/** One import at a time. `part` stands once a table was too large: what it holds, to choose rows by. */
export function useBring(onDone) {
  const [state, setState] = useState({ busy: false, error: '', part: null });
  const bring = async (ask) => {
    setState((s) => ({ ...s, busy: true, error: '' }));
    try {
      const got = await reuse.importMaterial(ask);
      setState({ busy: false, error: '', part: null });
      onDone({ ...got, organism_id: ask.organism_id, ws: ask.ws, ask });
    } catch (err) {
      const { table, file } = err?.response?.error?.details || {};
      setState((s) => ({ busy: false, error: errWords(err), part: table ? { table, file: file?.url || ask.file || '' } : s.part }));
    }
  };
  return { ...state, bring };
}

/** The person's shared places, null until they are read. */
export function usePlaces() {
  const [places, setPlaces] = useState(null);
  useEffect(() => { reuse.myPlaces().then(setPlaces); }, []);
  return places;
}

export function ProjectPick({ project, onChange, places, hint }) {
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
    <${Hint}>${hint || m('importHint')}<//>`;
}

const isNumber = (c) => c?.type === 'integer' || c?.type === 'number';
/** One condition in the row filter's words: a number as it is, a text in quotes. */
const clause = (c, op, value) => (op === 'has'
  ? `contains(tolower(${c.name}),'${value.trim().toLowerCase().replace(/'/g, "''")}')`
  : `${c.name} ${op} ${isNumber(c) ? value.trim().replace(',', '.') : `'${value.trim().replace(/'/g, "''")}'`}`);
/** A text with more values than the table names: a person knows a part of it ("Tampere" of "Tampere/Tammerfors"). */
const isOpenText = (c) => c?.type === 'string' && !c.values?.length;
const EMPTY = { column: '', op: 'eq', value: '' };

/** The rows to bring, chosen by the columns and values the table holds. */
export function PartPick({ part, disabled, onBring, children }) {
  const [rows, setRows] = useState([EMPTY]);
  const columns = part.table.columns;
  const of = (name) => columns.find((c) => c.name === name);
  const set = (i, patch) => setRows((all) => all.map((r, at) => (at === i ? { ...r, ...patch } : r)));
  const full = rows.filter((r) => r.column && r.value.trim());
  const bring = () => onBring({ ...(part.file ? { file: part.file } : {}), filter: full.map((r) => clause(of(r.column), r.op, r.value)).join(' and ') });
  return html`
    <${Note} kind="lead">${m('partLead', { rows: num(part.table.rows) })}<//>
    ${rows.map((r, i) => {
      const c = of(r.column);
      const hint = c?.from !== undefined ? m('partRange', { from: c.from, to: c.to }) : c?.examples?.length ? m('partExample', { list: c.examples.slice(0, 4).join(', ') }) : undefined;
      return html`
        <${Fields} key=${i} cols=${3}>
          <${Select} label=${m('partColumn')} value=${r.column} placeholder=${m('pick')} options=${columns.map((x) => x.name)} onChange=${(v) => set(i, { ...EMPTY, op: isOpenText(of(v)) ? 'has' : 'eq', column: v })} />
          <${Select} label=${m('partOp')} value=${r.op} disabled=${!c || !!c.values?.length} options=${[...(isOpenText(c) ? [['has', m('partHas')]] : []), ['eq', m('partIs')], ['ge', m('partFrom')], ['le', m('partTo')]]} onChange=${(v) => set(i, { op: v })} />
          ${c?.values?.length
            ? html`<${Select} label=${m('partValue')} value=${r.value} placeholder=${m('pick')} options=${c.values} onChange=${(v) => set(i, { value: v })} />`
            : html`<${TextField} label=${m('partValue')} value=${r.value} disabled=${!c} maxLength=${200} hint=${hint} onInput=${(v) => set(i, { value: v })} />`}
        <//>`;
    })}
    <${FormActions}>
      <${Loud} control disabled=${disabled || !full.length} onClick=${bring}>${m('partBring')}<//>
      ${rows.length < CONDITIONS ? html`<${Action} small disabled=${disabled} onClick=${() => setRows([...rows, EMPTY])}>${m('partAdd')}<//>` : null}
      ${rows.length > 1 ? html`<${Action} small disabled=${disabled} onClick=${() => setRows(rows.slice(0, -1))}>${m('partDrop')}<//>` : null}
      ${children}
    <//>`;
}

export function ImportedPanel({ done, onAgain, state: { busy, error, part } }) {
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
      ...others.map((f, i) => ({ k: i ? '' : m('otherFiles'), v: html`${f.title || f.format} <${Action} small soft disabled=${busy} onClick=${() => onAgain({ file: f.url })}>${m('bringToo')}<//>` })),
    ]} />
    ${busy ? html`<${Note} kind="loading">${m('importing')}<//>` : null}
    ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
    ${part ? html`<${PartPick} key=${part.file} part=${part} disabled=${busy} onBring=${onAgain} />` : null}`;
}
