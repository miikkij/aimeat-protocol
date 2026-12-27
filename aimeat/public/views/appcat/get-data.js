/**
 * @file public/views/appcat/get-data.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two parts of an entry's page in Get apps, read from the data maps of its apps (and, for a
 *   package that installs others, of theirs) (Jouni's review of the Apps view, 4.12.2026):
 *   - What it keeps, for a person: the catalogue's `stores` in the page's language when the entry has
 *     it, with the per-row list closed under it (KeepsSection); the per-row list is, per app, each thing it keeps, where, whose it is, who reads it, how
 *     long it is kept and whether it is about a person; then what goes elsewhere and what is not ours.
 *     A map's `what`, `arrangement` and `machinery` are builder text (data-map-types.ts), so the whole
 *     map stands only in the closed part "For builders" (components/DataMap.js).
 *   - Your data and the law: personal data yes, no or not stated; who is responsible; what goes to an
 *     outside service and to whom; AI use and whether the maker answered the EU AI Act questions; the
 *     app's legal pages (the catalogue's `legal`: privacy notice, terms and the rest, as links); who
 *     publishes it; the terms of sale. An item the catalogue does not
 *     carry says "Not stated", plainly.
 *   Data only: List, Facts, FactLine, Label, Note and DataMap draw it; no class here.
 * @structure appsWithMaps(e, entries) · KeepsSection({ e, apps }) · KeepsPart({ apps }) · BuildersPart({ apps }) · dataFacts(apps) · LawPart({ e, apps, host })
 * @usage const apps = appsWithMaps(e, entries); html`<${KeepsPart} apps=${apps} />`
 * @version-history
 *   v1.1.1 — 2026-12-23 — An app of a bundled package is named in the page's language (js/services/seeded-text.js).
 *   v1.1.0 — 2026-12-11 — dataFacts(apps): what the maps say about personal data, outside services and AI,
 *     read by LawPart and by the specifications (get-specs.js); LawPart's facts are unchanged.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { FoldButton } from '/components/FoldButton.js';
import { t } from '/js/i18n.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { DataMap } from '/components/DataMap.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { labelKeyFor, orderRows, DATA_MAP_SPEC } from '/components/data-map/model.js';
import { x } from '/views/profile/packages/frame.js';
import { packagePart } from '/js/services/seeded-text.js';
import { appsOf, pick } from '/views/profile/packages/get-state.js';

const html = htm.bind(h);
const LEGAL_KINDS = ['privacy', 'terms', 'imprint', 'accessibility', 'support'];

/** A word of the data map's vocabulary in the reader's words, or the word as written. */
const word = (axis, value) => { const key = labelKeyFor(axis, value); return key ? t(key) : String(value || ''); };
const mapOf = (p) => (p.app?.datamap && p.app.datamap.spec === DATA_MAP_SPEC && p.app.datamap.source !== 'none' ? p.app.datamap : null);

/** The apps of an entry and of the packages it installs, each with its name and its map (or null). */
export function appsWithMaps(e, entries) {
  const inside = (e.includes ?? []).map((g) => entries.find((o) => o.group_id === g)).filter(Boolean);
  return [e, ...inside].flatMap((o) => appsOf(o).map((p) => ({ id: p.id, name: packagePart(o.group_id, p.id, p.app.name || p.label) || p.id, map: mapOf(p) })));
}

/** One thing an app keeps, as a person reads it: what it is, then where, whose, who reads it, how long. */
function KeptRow({ r }) {
  // Each word with its question, since "a person" or "until deleted" alone does not say what it answers.
  const facts = [['where', r.where], ['owner', r.owner], ['readers', r.readers], ['kept', r.keptFor]]
    .filter(([, v]) => v).map(([axis, v]) => `${x('cat.data.' + axis)}: ${word(axis, v)}`).join(' · ');
  return html`<${Row}>
    <${Name} note=${r.personalData === 'yes' ? t('dataMap.personal.yes') : undefined}>${r.holds || r.what}<//>
    <${Desc}>${facts}<//>
    <${Doors} />
  <//>`;
}

/** What each app keeps, in plain words. */
export function KeepsPart({ apps }) {
  return html`${apps.map((a) => html`
    <${Label} block key=${'l:' + a.id}>${a.name}<//>
    ${!a.map ? html`<${Note} key=${'n:' + a.id} kind="quiet">${x('cat.data.none', { app: a.name })}<//>` : html`
      <${List} key=${'k:' + a.id} cols="name-desc-doors" dense>
        ${orderRows(a.map.held || []).map((r, i) => html`<${KeptRow} key=${r.what || i} r=${r} />`)}
      <//>
      <${Facts} key=${'f:' + a.id} wide rows=${[
        (a.map.leaves || []).length && {
          k: t('dataMap.leavesLabel'),
          v: a.map.leaves.map((l, i) => html`<${FactLine} key=${i}>${typeof l === 'string' ? l : `${l.what || ''}${l.to ? ` → ${l.to}` : ''}`}<//>`),
        },
        (a.map.elsewhere || []).length && {
          k: t('dataMap.elsewhereLabel'),
          v: a.map.elsewhere.map((r, i) => html`<${FactLine} key=${i} sub=${[r.where, r.controlledBy].filter(Boolean).join(' · ')}>${r.what}<//>`),
        },
      ]} />`}`)}`;
}

/**
 * What it keeps, as the section shows it: the catalogue's `stores` first, in the page's language, with
 * the per-row list closed under it; without `stores`, the per-row list alone.
 */
export function KeepsSection({ e, apps }) {
  const [open, setOpen] = useState(false);
  const told = pick(e.catalog?.stores);
  if (!told) return html`<${KeepsPart} apps=${apps} />`;
  return html`
    <p>${told}</p>
    ${apps.length ? html`
      <${FoldButton} expanded=${open} onClick=${() => setOpen(!open)}>${open ? x('cat.data.hideRows') : x('cat.data.showRows')}<//>
      ${open ? html`<${KeepsPart} apps=${apps} />` : null}` : null}`;
}

/** The maps in full, for whoever builds on the app: closed until opened. */
export function BuildersPart({ apps }) {
  return html`${apps.map((a) => html`
    <${Label} block key=${'l:' + a.id}>${a.name}<//>
    <${DataMap} key=${'m:' + a.id} map=${a.map} say=${t} />`)}`;
}

/** Whether any map says a thing; null when no app has a map. */
const anyMap = (apps, test) => (apps.some((a) => a.map) ? apps.some((a) => a.map && test(a.map)) : null);
const usesAi = (m) => (m.machinery || []).some((w) => typeof w === 'string' && /^ai(-|$)/.test(w));

/**
 * What the apps' data maps say, once, for the law part and the specifications: the personal data they
 * keep, whether every map says none, what goes to an outside service, whether any map says so at all,
 * and AI use (null where no app has a map, which reads "Not stated").
 */
export function dataFacts(apps) {
  return {
    personal: apps.flatMap((a) => (a.map?.held || []).filter((r) => r.personalData === 'yes').map((r) => r.holds || r.what)),
    allNo: !!apps.length && apps.every((a) => a.map && (a.map.held || []).every((r) => r.personalData === 'no')),
    leaves: apps.flatMap((a) => (a.map?.leaves || []).map((l) => (typeof l === 'string' ? l : `${l.what || ''}${l.to ? ` → ${l.to}` : ''}`))),
    leavesStated: anyMap(apps, () => true),
    ai: anyMap(apps, usesAi),
  };
}

/** Your data and the law: what the catalogue says, and "Not stated" where it says nothing. */
export function LawPart({ e, apps, host }) {
  const none = x('cat.law.notStated');
  const { personal, allNo, leaves, leavesStated, ai } = dataFacts(apps);
  const aiAct = apps.some((a) => a.map && usesAi(a.map) && a.map.aiAct && Object.keys(a.map.aiAct.answers || {}).length);
  const author = String(e.group_id).split('::')[1] || '';
  return html`
    <${Note} kind="quiet">${x('cat.law.lead')}<//>
    <${Facts} wide rows=${[
      { k: x('cat.law.personalK'), v: personal.length ? x('cat.law.personalYes', { list: [...new Set(personal)].join(', ') }) : allNo ? x('cat.law.personalNo') : none },
      { k: x('cat.law.controllerK'), v: x('cat.law.controller') },
      {
        k: x('cat.law.leavesK'),
        v: leaves.length ? leaves.map((l, i) => html`<${FactLine} key=${i}>${l}<//>`) : leavesStated ? x('cat.law.leavesNone') : none,
      },
      { k: x('cat.law.aiK'), v: ai === null ? none : ai ? x('cat.law.aiYes') : x('cat.law.aiNo'), sub: ai ? x(aiAct ? 'cat.law.aiActYes' : 'cat.law.aiActNo') : undefined },
      {
        k: x('cat.law.pagesK'),
        v: (e.catalog?.legal ?? []).length
          ? e.catalog.legal.map((p, i) => html`<${FactLine} key=${i}><${Action} tone="link" href=${p.url} newTab>${LEGAL_KINDS.includes(p.kind) ? x('cat.legal.' + p.kind) : p.kind}<//><//>`)
          : none,
      },
      { k: x('cat.law.publisherK'), v: author ? x('cat.law.publisher', { author, host }) : none },
      { k: x('cat.law.termsK'), v: e.price ? none : x('cat.law.termsFree') },
    ]} />`;
}
