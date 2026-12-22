/**
 * @file public/components/DataMap.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's data map (spec aimeat.datamap/2) read in full: what the app is and what it is
 *   used for, how its data is arranged and in which places, one row per thing it holds (the key, what
 *   it holds, where, the facts, and why it is there), what it leans on, what leaves the house, what is
 *   unresolved or not ours, and what is still missing from the map. The rows come in the order a
 *   reader needs them (the only copy of something first, then anything about a person, the rows
 *   nobody explained above the explained ones), and a row nobody explained carries the coral bar. A
 *   map that contradicts itself opens with the contradiction. The vocabulary is
 *   components/data-map/model.js: a word the map carries that this build does not know is printed as
 *   written, never dropped.
 *
 *   A page passes the map and a word reader and never a class; the look is
 *   css/components/data-map.css (the old app catalogue's .dtl-dm-* in app-catalog-poster.css).
 *
 *   DataMap({ map, findings, say, loading })
 *   - map: the `data_map` of GET /v1/datamap/apps/{owner}/{file}, or null.
 *   - findings: [{ code, message, entries? }], the owner's "still missing from this map": said in the
 *     reader's language from the code, with the rows it is about (model.js findingWords).
 *   - say(key): the words for a `dataMap.*` key (a page passes its own reader, so its words come from
 *     its own table; the node's `t` by default).
 *   - loading: the map has not answered yet.
 *   - regulatedAi: the read's `regulated_ai`, { <domain>: { mode, in_force } }, or null. A row whose
 *     `domains` name regulated data shows them, and with this, what an outside AI model gets of them
 *     (the mode and one sentence on what it means, plan doc-mwnnp9xz9814).
 *   - owner: the app owner's account name, so a data package of theirs opens its page.
 *   - products: the read's `data_products`, the data products made from the app; each has `consumers`,
 *     its readers, only when the reader is the owner.
 *   - readsNotPublic: the read's `reads_not_public`, how many packages it reads that are not named.
 * @structure DataMap(props) · dataMapState(map)
 * @usage html`<${DataMap} map=${m} findings=${f} regulatedAi=${r} owner=${o} products=${p} say=${(k) => x(k)} />`
 * @version-history
 *   v1.6.0 — 2026-12-22 — A finding is said in the reader's language; it was the node's English sentence.
 *   v1.5.0 — 2026-12-22 — The data products made from the app, with their readers for the owner; the
 *     packages it reads open their pages, one entry per package with the table each row names.
 *   v1.4.0 — 2026-12-22 — The data products the app reads (`reads`), with the columns it uses.
 *   v1.3.0 — 2026-11-22 — A `leaves` entry written as a plain sentence shows that sentence, and
 *     "cannot be recalled" shows only for `recallable: false` (it showed for every entry that left the
 *     field out). An `elsewhere` row with an unknown status, or without where and controlledBy, shows
 *     what it says instead of a raw locale key and empty labels.
 *   v1.2.0 — 2026-11-21 — A held row shows its regulated data domains and, from the read's
 *     `regulated_ai`, the mode an outside AI model gets of them and whether it is in force yet.
 *   v1.1.0 — 2026-10-18 — "Who it invites": the app invites people into organisms and an invitation
 *     can create an account, from the machinery word `invites-people` or the `invites` statement
 *     (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien). model.js is untouched, so
 *     the app catalogue's byte copy stays the same.
 *   v1.0.0 — 2026-09-27 — Initial: the old app catalogue's data map (js/data-map.js panelHtml) as a
 *     Preact component over the shared vocabulary (appcat detail builder B).
 */
import { h } from 'preact';
import htm from 'htm';
import { t, tOr } from '/js/i18n.js';
import { Action } from '/components/Action.js';
import { labelKeyFor, orderRows, contradictionOf, placesOf, stateOf, findingWords, DATA_MAP_SPEC } from '/components/data-map/model.js';

const html = htm.bind(h);

/** The four states a map can be in: missing, unfinished, stated, contradicted. */
export function dataMapState(map) { return stateOf(map); }

/** An axis value in the reader's words, or the raw word when this build does not know it. */
function labelOf(say, axis, value) {
  const key = labelKeyFor(axis, value);
  return key ? say(key) : String(value || '');
}

/** The modes from the most open to the strictest, as data/compliance-domains.ts orders them. */
const AI_MODES = ['notify', 'protect', 'drop', 'local', 'block'];

/**
 * What an outside AI model gets of a row's regulated data, from the read's `regulated_ai`. The reader
 * applies one mode to all of an app's data once a register names the app (the strictest of its
 * domains), so a mode in force holds for every row; until then the row shows the operator's
 * strictest mode of its own domains, marked as not in force yet. Null for a row with no domain.
 */
function rowAiMode(domains, regulatedAi) {
  if (!domains.length || !regulatedAi) return null;
  const inForce = Object.values(regulatedAi).find((m) => m && m.in_force);
  if (inForce) return { mode: inForce.mode, inForce: true };
  const modes = domains.map((d) => regulatedAi[d]?.mode).filter((m) => AI_MODES.includes(m));
  if (!modes.length) return null;
  return { mode: modes.reduce((a, b) => (AI_MODES.indexOf(b) > AI_MODES.indexOf(a) ? b : a)), inForce: false };
}

/** A row's regulated data domains and, when the read says it, what an outside AI model gets of them. */
function Regulated({ domains, regulatedAi, say }) {
  const words = domains.map((d) => tOr(`admin.compliance.records.domain.${d}`, d)).join(', ');
  const ai = rowAiMode(domains, regulatedAi);
  return html`<div class="data-map-regulated" data-mode=${ai ? ai.mode : null}>
    <div><b>${say('dataMap.regulated.label')}</b> ${words}</div>
    ${ai ? html`<div><b>${say('dataMap.regulated.aiLabel')}</b> ${say('dataMap.regulated.name.' + ai.mode)}. ${say('dataMap.regulated.means.' + ai.mode)}${ai.inForce ? null : html` <span class="data-map-regulated-pending">${say('dataMap.regulated.notInForce')}</span>`}</div>` : null}
  </div>`;
}

function HeldRow({ row, say, regulatedAi }) {
  const why = String(row.why || '').trim();
  const domains = Array.isArray(row.domains) ? row.domains.filter((d) => typeof d === 'string' && d) : [];
  const facts = [labelOf(say, 'kind', row.kind), labelOf(say, 'use', row.usedFor), labelOf(say, 'readers', row.readers),
    labelOf(say, 'loss', row.lossRisk), labelOf(say, 'kept', row.keptFor)].join(' · ');
  return html`<div class=${why ? 'data-map-row' : 'data-map-row data-map-row--unexplained'}>
    <div class="data-map-head">
      <span class="data-map-key">${row.what}</span>
      <span class="data-map-holds">${row.holds || ''}</span>
      <span class="data-map-where">${labelOf(say, 'where', row.where)}${row.whereExactly ? html` <span class="data-map-exact">${row.whereExactly}</span>` : null}</span>
    </div>
    <div class="data-map-facts">${facts}${row.personalData === 'yes' ? html` · <span class="data-map-personal">${say('dataMap.personal.yes')}</span>` : null}</div>
    ${domains.length ? html`<${Regulated} domains=${domains} regulatedAi=${regulatedAi} say=${say} />` : null}
    <div class=${why ? 'data-map-why' : 'data-map-why data-map-why--missing'}>${why || say('dataMap.row.noWhy')}</div>
  </div>`;
}

/** The states an `elsewhere` row may name; the node's ELSEWHERE_STATUSES (data-map-types.ts). */
const ELSEWHERE_STATUSES = ['work-in-progress', 'copy-of-anothers-record', 'already-left', 'account-in-a-foreign-system'];

/**
 * What the map says about a row that is not ours. A row that leaves a field out shows what it does
 * say, with no label for the missing part: the node's check names the gap to the app's maker.
 */
function ElsewhereRow({ row, say }) {
  const status = ELSEWHERE_STATUSES.includes(row.status) ? say('dataMap.elsewhere.' + row.status) : '';
  const facts = [
    row.where ? `${say('dataMap.elsewhere.whereLabel')} ${row.where}` : '',
    row.controlledBy ? `${say('dataMap.elsewhere.controlledByLabel')} ${row.controlledBy}` : '',
  ].filter(Boolean).join(' · ');
  const note = row.deletion || row.why || '';
  return html`<div class="data-map-row">
    <div class="data-map-head">
      <span class="data-map-key">${row.what}</span>
      <span class="data-map-holds">${status}</span>
    </div>
    ${facts ? html`<div class="data-map-facts">${facts}</div>` : null}
    ${note ? html`<div class="data-map-why">${note}</div>` : null}
  </div>`;
}

/**
 * One thing the app sends out. A map may write it as a plain sentence, and then the sentence is the
 * whole answer. "Cannot be recalled" shows only when the map says so (`recallable: false`).
 */
function Leave({ entry, say }) {
  if (typeof entry === 'string') return entry;
  const what = entry && typeof entry.what === 'string' ? entry.what : '';
  const to = entry && typeof entry.to === 'string' ? entry.to : '';
  return html`${what}${to ? ` → ${to}` : null}${entry && entry.recallable === false ? html` <span class="data-map-norecall">${say('dataMap.leaves.noRecall')}</span>` : null}`;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const enc = encodeURIComponent;

/** The page of one data package, which answers as its reader. None for an account on another AIMEAT. */
const datasetHref = (owner, name) => (owner && !owner.includes('@') ? `/v1/dataset/${enc(owner)}/${enc(name)}` : undefined);

/** A name that opens its page when it has one. */
const Linked = ({ href, children }) => (href ? html`<${Action} tone="link" href=${href}>${children}<//>` : html`<span class="data-map-key">${children}</span>`);

/** The map's `reads` with the rows of one package together, in the map's order; an unreadable row stands alone. */
function packagesRead(reads) {
  const out = new Map();
  reads.forEach((entry, i) => {
    const name = str(entry?.package);
    const id = name ? `${str(entry.owner)}/${name}` : `row ${i}`;
    if (!out.has(id)) out.set(id, { id, name, owner: str(entry?.owner), rows: [] });
    out.get(id).rows.push(entry);
  });
  return [...out.values()];
}

/** What one `reads` row says after the package's name: the table, its columns and what for. */
function readWords(entry) {
  if (!entry || typeof entry !== 'object') return String(entry ?? '');
  const fields = Array.isArray(entry.fields) ? entry.fields.filter((f) => typeof f === 'string').join(', ') : '';
  return [[str(entry.resource), fields].filter(Boolean).join(': '), str(entry.what)].filter(Boolean).join(' · ');
}

/** One data package the app reads: its name (with the account, when it is another's) and each table it uses. */
function PackageRead({ pkg, owner }) {
  if (!pkg.name) return readWords(pkg.rows[0]);
  const words = pkg.rows.map(readWords).filter(Boolean);
  const name = html`<${Linked} href=${datasetHref(pkg.owner || owner, pkg.name)}>${[pkg.owner, pkg.name].filter(Boolean).join('/')}<//>`;
  if (words.length < 2) return html`${name}${words.length ? ` · ${words[0]}` : null}`;
  return html`${name}<ul class="data-map-bullets">${words.map((w, i) => html`<li key=${i}>${w}</li>`)}</ul>`;
}

/** An app or a data product of the owner's that reads one of theirs, each once and with its page. */
function readersOf(consumers) {
  const out = new Map();
  for (const c of consumers) {
    out.set(`${c.kind}:${c.ref}`, {
      name: c.title || c.ref.slice(c.ref.indexOf('/') + 1),
      href: c.kind === 'app' ? `/v1/appcat?app=${enc(c.ref)}` : `/v1/profile?tab=sharedData&product=${enc(c.ref)}`,
    });
  }
  return [...out.values()];
}

/**
 * One data product made from the app's data. The answer has `consumers` only for the owner, and then
 * the name opens the owner's own page of it and its readers are named; anybody else gets the public page.
 */
function MadeProduct({ product, owner, say }) {
  const mine = Array.isArray(product.consumers);
  const readers = mine ? readersOf(product.consumers) : [];
  return html`
    <${Linked} href=${mine ? `/v1/profile?tab=sharedData&product=${enc(product.name)}` : datasetHref(owner, product.name)}>${product.title || product.name}<//>
    ${product.visibility ? null : ` · ${say('dataMap.products.notPublished')}`}
    ${mine ? html`<div>${readers.length
      ? html`${say('dataMap.products.readBy')} ${readers.map((r, i) => html`${i ? ', ' : ''}<${Linked} key=${r.href} href=${r.href}>${r.name}<//>`)}`
      : say('dataMap.products.noReaders')}</div>` : null}`;
}

const Part = ({ children }) => html`<h4 class="data-map-part">${children}</h4>`;

/** The acts an `invites` statement may name, each with its own words; an unknown act prints as written. */
const INVITE_ACTS = ['sends-email-invitations', 'mints-access-codes', 'creates-accounts', 'grants-workspace-access', 'manages-members'];

/**
 * The app invites people into organisms, and an invitation can create a new account: the machinery
 * word `invites-people` or the `invites` statement (Jouni, 2026-10-18). Null when the map says neither.
 */
function Invites({ map, say }) {
  const inv = map.invites && typeof map.invites === 'object' ? map.invites : null;
  const does = Array.isArray(inv?.does) ? inv.does.filter((d) => typeof d === 'string' && d) : [];
  const into = typeof inv?.into === 'string' ? inv.into.trim() : '';
  const word = Array.isArray(map.machinery) && map.machinery.includes('invites-people');
  if (!word && !does.length && !into) return null;
  return html`
    <${Part}>${say('dataMap.invitesLabel')}<//>
    <p class="data-map-text">${say('dataMap.invites.lead')}</p>
    ${does.length ? html`<ul class="data-map-bullets">${does.map((d) => html`<li key=${d}>${INVITE_ACTS.includes(d) ? say('dataMap.invites.' + d) : d}</li>`)}</ul>` : null}
    ${into ? html`<p class="data-map-fact"><b>${say('dataMap.invites.intoLabel')}</b> ${into}</p>` : null}`;
}

/**
 * @param {{ map?: any, findings?: Array<{ code: string, message: string, entries?: string[] }>, say?: (key: string) => string, loading?: boolean, regulatedAi?: Record<string, { mode: string, in_force: boolean }> | null, owner?: string, products?: Array<any>, readsNotPublic?: number }} props
 */
export function DataMap({ map, findings = [], say = t, loading, regulatedAi = null, owner = '', products = [], readsNotPublic = 0 }) {
  if (loading) return html`<div class="data-map"><p class="data-map-text">${say('common.loading')}</p></div>`;
  const found = (findings || []).length
    ? html`<${Part}>${say('dataMap.findingsLabel')}<//><ul class="data-map-bullets">${findings.map((f, i) => html`<li key=${i}>${findingWords(say, f)}</li>`)}</ul>`
    : null;
  if (!map || map.spec !== DATA_MAP_SPEC || map.source === 'none') {
    return html`<div class="data-map" data-state="missing"><p class="data-map-text">${say('dataMap.panel.missing')}</p>${found}</div>`;
  }
  const contradiction = contradictionOf(map);
  const places = placesOf(map);
  const rows = orderRows(map.held || []);
  const reads = packagesRead(Array.isArray(map.reads) ? map.reads : []);
  const made = Array.isArray(products) ? products : [];
  return html`<div class="data-map" data-state=${stateOf(map)}>
    ${contradiction ? html`<p class="data-map-contradiction">${say(contradiction)}</p>` : null}
    <p class="data-map-what">${map.what || say('dataMap.panel.noWhat')}</p>
    <p class="data-map-fact"><b>${say('dataMap.usedForLabel')}</b> ${map.usedFor || say('dataMap.panel.noUsedFor')}</p>
    <p class="data-map-fact"><b>${say('dataMap.formLabel')}</b> ${labelOf(say, 'form', map.form)}</p>
    <${Part}>${say('dataMap.arrangementLabel')}<//>
    <p class="data-map-text">${map.arrangement || say('dataMap.panel.noArrangement')}</p>
    ${places.length ? html`<ul class="data-map-places">${places.map((p) => html`<li key=${p.where}>${labelOf(say, 'where', p.where)} · ${p.n}</li>`)}</ul>` : null}
    ${rows.length ? html`<${Part}>${say('dataMap.rowsLabel')}<//>${rows.map((r, i) => html`<${HeldRow} key=${r.what || i} row=${r} say=${say} regulatedAi=${regulatedAi} />`)}` : null}
    ${(map.machinery || []).length ? html`<${Part}>${say('dataMap.machineryLabel')}<//><p class="data-map-text">${map.machinery.join(' · ')}</p>` : null}
    <${Invites} map=${map} say=${say} />
    ${reads.length || readsNotPublic ? html`<${Part}>${say('dataMap.readsLabel')}<//><ul class="data-map-bullets">
      ${reads.map((p) => html`<li key=${p.id}><${PackageRead} pkg=${p} owner=${owner} /></li>`)}
      ${readsNotPublic ? html`<li key="not-public">${say('dataMap.reads.notPublic')} ${readsNotPublic}</li>` : null}
    </ul>` : null}
    ${made.length ? html`<${Part}>${say('dataMap.productsLabel')}<//><ul class="data-map-bullets">${made.map((p) => html`<li key=${p.name}><${MadeProduct} product=${p} owner=${owner} say=${say} /></li>`)}</ul>` : null}
    ${(map.leaves || []).length ? html`<${Part}>${say('dataMap.leavesLabel')}<//><ul class="data-map-bullets">${map.leaves.map((l, i) => html`<li key=${i}><${Leave} entry=${l} say=${say} /></li>`)}</ul>` : null}
    ${(map.elsewhere || []).length ? html`<${Part}>${say('dataMap.elsewhereLabel')}<//>${map.elsewhere.map((r, i) => html`<${ElsewhereRow} key=${i} row=${r} say=${say} />`)}` : null}
    ${found}
  </div>`;
}

export default DataMap;
