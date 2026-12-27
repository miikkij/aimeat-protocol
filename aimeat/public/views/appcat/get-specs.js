/**
 * @file public/views/appcat/get-specs.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The specifications of an entry in Get apps, at a glance: what it is and what it holds,
 *   its version, where it runs and where its data goes, its languages, what it needs, AI use, personal
 *   data, outside services, who it is for and its price
 *   (wish-sovelluksen-k-ytt-notto-ohje-ja-speksit-luettelon-sivulle). The node puts them together from
 *   what it already knows about the entry, so the author writes nothing and they follow every version:
 *   the parts, the catalogue fields, the screenshots' forms and the apps' data maps (get-data.js
 *   dataFacts, the same reading the law part makes). What no source says reads "Not stated".
 *   Data only: Facts draws it; no class here.
 * @structure specRows(e, apps, entries) · SpecsPart({ e, apps, entries })
 * @usage html`<${SpecsPart} e=${e} apps=${appsWithMaps(e, entries)} entries=${entries} />`
 * @version-history
 *   2026-12-20 -- The languages row is languagesRow (get-state.js): a set's languages are the ones its packages
 *     share, and a line says when the reader's language is not among them.
 *   v1.0.0 — 2026-12-11 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { Facts } from '/components/Facts.js';
import { x, partWord, partCounts } from '/views/profile/packages/frame.js';
import { versionWhen, languagesRow } from '/views/profile/packages/get-state.js';
import { dataFacts } from '/views/appcat/get-data.js';

const html = htm.bind(h);
const AUDIENCES = ['person', 'team', 'node'];
const KINDS = ['ai', 'own-ai', 'mail', 'api-key', 'oauth', 'service'];

/** Where it runs, from the forms of its screenshots: a phone, a computer, or both. */
function runsWord(e) {
  const forms = new Set((e.catalog?.screenshots ?? []).map((s) => s.form));
  const key = forms.has('phone') && forms.has('desktop') ? 'both' : forms.has('phone') ? 'phone' : forms.has('desktop') ? 'desktop' : 'browser';
  return x('cat.spec.runs.' + key);
}

/** The rows, in their order; a row no source can fill says "Not stated". */
export function specRows(e, apps, entries = []) {
  const c = e.catalog || {};
  const none = x('cat.law.notStated');
  const { personal, allNo, leaves, leavesStated, ai } = dataFacts(apps);
  const counts = partCounts(e.parts ?? []).filter(([type]) => !(e.places?.length && type === 'memory'));
  // One app with its supporting parts (a skill, a translation) reads as an app; more apps, or packages
  // it installs, read as a package.
  const oneApp = !(e.includes ?? []).length && counts.some(([type, n]) => type === 'app' && n === 1);
  const holds = [
    ...counts.map(([type, n]) => `${partWord(type)}: ${n}`),
    (e.includes ?? []).length ? x('cat.spec.installsN', { n: e.includes.length }) : '',
  ].filter(Boolean).join(' · ');
  const kinds = [...new Set((c.requires ?? []).map((r) => r.kind))].map((k) => (KINDS.includes(k) ? x('cat.kind.' + k) : k));
  return [
    { k: x('cat.spec.kindK'), v: oneApp ? x('cat.spec.app') : x('cat.spec.package'), sub: holds || undefined },
    { k: x('cat.versionK'), v: versionWhen(e.version) },
    { k: x('cat.spec.runsK'), v: runsWord(e) },
    { k: x('cat.spec.dataK'), v: x('cat.spec.dataHere') },
    languagesRow(e, entries, none),
    { k: x('cat.needsK'), v: kinds.length || (e.uses ?? []).length ? [...kinds, ...((e.uses ?? []).length ? [x('cat.spec.usesN', { n: e.uses.length })] : [])].join(', ') : x('cat.needsNothing') },
    // The maps say whether the app itself calls AI on this AIMEAT; the person's own AI is a need above.
    { k: x('cat.spec.aiK'), v: ai === null ? none : ai ? x('cat.spec.yes') : x('cat.spec.no') },
    { k: x('cat.law.personalK'), v: personal.length ? x('cat.spec.yes') : allNo ? x('cat.spec.no') : none },
    { k: x('cat.spec.outsideK'), v: leaves.length ? x('cat.spec.outsideN', { n: leaves.length, section: x('cat.sec.law') }) : leavesStated ? x('cat.spec.no') : none },
    { k: x('cat.forK'), v: (c.audience ?? []).length ? c.audience.map((a) => (AUDIENCES.includes(a) ? x('cat.audience.' + a) : a)).join(' · ') : none },
    // Paid or free only; the price itself is in "Price and version", where a seller's offer to this
    // AIMEAT (place_sale) replaces the repository's own price.
    { k: x('cat.priceK'), v: e.price || e.account_sale || e.place_sale ? x('cat.paid') : x('cat.free') },
  ];
}

/** The specifications as one block of facts. */
export function SpecsPart({ e, apps, entries }) {
  return html`<${Facts} wide rows=${specRows(e, apps, entries)} />`;
}
