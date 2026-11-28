/**
 * @file glossary.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The glossary page: the AIMEAT vocabulary grouped by area, with a filter box.
 *   Reads /v1/glossary.json, which renders the same registry the markdown and JSON-LD surfaces
 *   render, so the page cannot drift from what an agent is told.
 *   A term a person meets shows its plain sentence in the reader's language first (`plain`, from
 *   ?lang=), and the English technical definition under it for builders. Area titles are the
 *   locale's `glossary.area.<id>`, with the registry's English title as the fallback.
 * @usage routed at /v1/glossary by spa.html
 * @version-history
 *   v1.3.0 — 2026-11-28 — A term in plain words shows no identifier shape (the "ws-…" beside
 *     Workspace) and no example id; a builder's word keeps both. "See also" names each term in the
 *     page language, as its heading does, where it listed the English names.
 *   v1.2.0 — 2026-11-28 — A term is named in the page language (`glossary.name.<id>`) with the English
 *     term in brackets when the two differ. The areas a person meets first come first (their data and
 *     shared places, then work, apps, people and permissions), and inside an area the three
 *     identifiers (GHII, GAII, GEAI) come last. Terms with no plain sentence, which only a builder
 *     needs, are in one closed row at the end, which says their definitions are English.
 *   v1.1.2 — 2026-10-29 — The filter field is kept out of password managers (autocomplete off, data-lpignore, data-1p-ignore, data-bwignore, data-form-type="other"): LastPass wrote the owner's sign-in name into a find field.
 *   v1.1.1 — 2026-10-27 — Its text fields stop at the server's input limits (js/input-limits.js; wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.1.0 — 2026-10-03 — The plain sentence first, in the reader's language, and the technical
 *     definition under it; area titles from the locales; reloads when the language changes.
 *   v1.0.0 — 2026-07-28 — Initial (agent-readability phase 06)
 */
import { h } from 'preact';
import { useState, useEffect, useMemo } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { tOr, getLocale, onLocaleChange } from '/js/i18n.js';
import { INPUT_LIMITS } from '/js/input-limits.js';

const tr = (key, fallback) => tOr(key, fallback);

/** The areas in the order a person meets them; an area the registry adds later goes after these. */
const AREA_ORDER = ['data', 'action', 'extensibility', 'identity', 'economy', 'federation', 'compliance'];
/** The machine identifiers: true terms, but not where a person starts reading. */
const IDENTIFIERS = new Set(['ghii', 'gaii', 'geai']);

const termId = (x) => x.id || x.term.toLowerCase().replace(/\s+/g, '-');
/** The term's name in the page language, or the registry's English term when it has none. */
const nameOf = (x) => tr(`glossary.name.${termId(x)}`, x.term);

/** One term: its name in the page language (English in brackets when it differs) and its definitions. */
function Entry({ x, seeName }) {
  const name = nameOf(x);
  return html`
    <div class="gl-entry" id=${`term-${termId(x)}`}>
      <dt class="gl-term">
        ${name}${name !== x.term ? html` <span class="gl-term-en" lang="en">(${x.term})</span>` : ''}
        ${x.form && !x.plain && html`<code class="gl-form">${x.form}</code>`}
      </dt>
      <dd class="gl-def">
        ${x.plain
          ? html`
            <p class="gl-plain">${x.plain}</p>
            <p class="gl-example gl-technical">${tr('glossary.technical', 'Technical definition')}: <span lang="en">${x.definition}</span></p>`
          : html`<p lang="en">${x.definition}</p>`}
        ${/* The form and the example are an identifier's shape (ws-…), which a builder copies; a
              person reading the plain words has no use for them, so they stand on builders' words. */''}
        ${x.example && !x.plain && html`<p class="gl-example">${tr('glossary.example', 'For example')}: <code>${x.example}</code></p>`}
        ${x.seeAlso?.length > 0 && html`
          <p class="gl-see">${tr('glossary.seeAlso', 'See also')}: ${x.seeAlso.map(seeName).join(', ')}</p>`}
      </dd>
    </div>`;
}

export default function Glossary() {
  const [terms, setTerms] = useState([]);
  const [areas, setAreas] = useState([]);
  const [q, setQ] = useState('');
  const [failed, setFailed] = useState(false);
  const [lang, setLang] = useState(getLocale());

  useEffect(() => onLocaleChange((l) => setLang(l)), []);

  useEffect(() => {
    let live = true;
    fetch(`/v1/glossary.json?lang=${encodeURIComponent(lang)}`)
      .then((r) => r.json())
      .then((body) => {
        if (!live) return;
        setTerms(body?.data?.terms ?? []);
        setAreas(body?.data?.areas ?? []);
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [lang]);

  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => (
    needle
      ? terms.filter((x) => x.term.toLowerCase().includes(needle)
        || nameOf(x).toLowerCase().includes(needle)
        || x.definition.toLowerCase().includes(needle)
        || (x.plain ?? '').toLowerCase().includes(needle)
        || (x.aka ?? []).some((a) => a.toLowerCase().includes(needle)))
      : terms
  ), [terms, needle]);

  // An address to a builder's term (#term-namespace) opens the closed row it sits in.
  useEffect(() => {
    if (terms.length === 0 || !window.location.hash) return;
    const el = document.getElementById(window.location.hash.slice(1));
    const row = el?.closest('details');
    if (row) row.open = true;
    el?.scrollIntoView({ block: 'start' });
  }, [terms]);

  // "See also" names a term by its English name; the page says it in the page language, as the
  // term's own heading does.
  const byTerm = useMemo(() => new Map(terms.map((x) => [x.term.toLowerCase(), x])), [terms]);
  const seeName = (term) => { const x = byTerm.get(String(term).toLowerCase()); return x ? nameOf(x) : term; };

  const rank = (id) => { const i = AREA_ORDER.indexOf(id); return i < 0 ? AREA_ORDER.length : i; };
  const orderedAreas = [...areas].sort((a, b) => rank(a.id) - rank(b.id));
  // A term with no plain sentence is a builder's word; they wait in one closed row at the end.
  const builderOnly = orderedAreas.flatMap((area) => shown.filter((x) => x.area === area.id && !x.plain));

  return html`
    <div class="gl-page">
      <h1 class="gl-title">${tr('glossary.title', 'Glossary')}</h1>
      <p class="gl-lede">${tr('glossary.lede', 'The words AIMEAT uses, each one first in plain words and then defined exactly.')}</p>

      <input class="gl-filter" type="search" maxLength=${INPUT_LIMITS.line} value=${q}
        autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other"
        placeholder=${tr('glossary.filter', 'Filter terms')}
        aria-label=${tr('glossary.filter', 'Filter terms')}
        onInput=${(e) => setQ(e.target.value)} />

      ${failed && html`<p class="gl-empty">${tr('glossary.failed', 'The glossary could not be loaded.')}</p>`}
      ${!failed && terms.length === 0 && html`<p class="gl-empty">${tr('glossary.loading', 'Loading…')}</p>`}
      ${!failed && terms.length > 0 && shown.length === 0 && html`
        <p class="gl-empty">${tr('glossary.noMatch', 'No term matches that.')}</p>`}

      ${orderedAreas.map((area) => {
        const inArea = shown.filter((x) => x.area === area.id && x.plain)
          .sort((a, b) => Number(IDENTIFIERS.has(termId(a))) - Number(IDENTIFIERS.has(termId(b))));
        if (inArea.length === 0) return null;
        return html`
          <section key=${area.id} class="gl-area">
            <h2 class="gl-area-title">${tr(`glossary.area.${area.id}`, area.label || area.title)}</h2>
            <dl class="gl-list">
              ${inArea.map((x) => html`<${Entry} key=${x.term} x=${x} seeName=${seeName} />`)}
            </dl>
          </section>
        `;
      })}

      ${builderOnly.length > 0 && html`
        <details class="gl-area gl-builders" open=${!!needle}>
          <summary class="gl-area-title gl-builders-row">${tr('glossary.builderTitle', 'Words for people who build on AIMEAT')} · ${builderOnly.length}</summary>
          <p class="gl-lede">${tr('glossary.builderLead', 'You need these when you build apps or connect programs. Their definitions are in English.')}</p>
          <dl class="gl-list">
            ${builderOnly.map((x) => html`<${Entry} key=${x.term} x=${x} seeName=${seeName} />`)}
          </dl>
        </details>`}

      <p class="gl-machine">
        ${tr('glossary.machineReadable', 'Machine-readable')}:
        <a href=${`/v1/glossary.json?lang=${encodeURIComponent(lang)}`}>JSON</a> · <a href=${`/v1/glossary.md?lang=${encodeURIComponent(lang)}`}>Markdown</a>
      </p>
    </div>
  `;
}
