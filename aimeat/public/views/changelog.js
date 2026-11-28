/**
 * @file changelog.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The whole change log as a page (/v1/changelog): every entry of /changelog.json,
 *   newest first, with a month rail, a filter by kind, a search, and an address per entry. The
 *   same file the front page folds into one line (landing-changelog.js), read the same way and
 *   rendered in the showroom's language, so shipping a change and announcing it stay one edit.
 *
 *   NOTHING HERE IS NEW DATA. The page is a reading of a file that already exists; the month
 *   counts, the kind counts and the anchors are all derived from it in the browser. An entry's
 *   address is its date plus its position among that day's entries, which is stable as long as
 *   the file keeps newest-first order within a day, the rule the file header already states.
 * @structure monthKey · monthLabel · entryId · default export Changelog({ navigate })
 * @usage routed at /v1/changelog by spa.html; listed in routes/portal.ts spaRoutes
 * @version-history
 *   v1.2.0 — 2026-11-28 — Opens on "Only the important ones" (all entries when none is marked), with
 *     the month rail built from the entries shown. A month heading is the month's name in the page
 *     language ("Marraskuu 2026"), not a date. The version number, the entry's #address and the
 *     "for machines" JSON box are no longer shown to a person (each entry keeps its id, so the
 *     addresses still work). The kind and reader filters sit in one closed row, under their own
 *     labels. Long words wrap, so nothing is cut at 360 px.
 *   v1.1.2 — 2026-10-29 — The search field is kept out of password managers (autocomplete off, data-lpignore, data-1p-ignore, data-bwignore, data-form-type="other"): LastPass wrote the owner's sign-in name into a find field.
 *   v1.1.1 — 2026-10-27 — Its text fields stop at the server's input limits (js/input-limits.js; wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.1.0 — 2026-10-18 — Each entry shows whom it is for, its one-line summary, a highlight tag and a
 *     fix's impact on use; a second row of chips filters by audience and to the highlights. The
 *     anchor function moved to js/services/news.js (entryAddress), unchanged.
 *   2026-09-13 -- V2: compose showroom actions and asides from shared shape classes.
 *   v1.0.0 — 2026-08-28 — Initial, built to the design canvas "Changelog and Build Story".
 */
import { h } from 'preact';
import { useState, useEffect, useMemo, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale, onLocaleChange } from '/js/i18n.js';
import { pick, fmtDate, KIND_LABEL } from '/views/landing-changelog.js';
import { swallowed } from '/js/swallowed.js';
import { entryAddress, audienceOf, AUDIENCES } from '/js/services/news.js';
import { INPUT_LIMITS } from '/js/input-limits.js';
import { Mark } from '/components/Mark.js';
import { date as fmtCalendarDate } from '/js/format.js';

// t() echoes the key when a translation is missing — fall back to readable English.
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

const KINDS = ['feature', 'fix', 'security', 'notice'];

/** "2026-08-28" → "2026-08", the rail's unit. */
function monthKey(date) { return String(date || '').slice(0, 7); }

/** "2026-08" → "August 2026" / "Elokuu 2026", from the shared formatter with the month spelled out.
 *  fmtDate gives a day ("1.8.2026"), which read as a date under a month heading. The zone is UTC
 *  because the key is a calendar month, not a moment. */
function monthLabel(key) {
  try {
    const d = new Date(key + '-01T12:00:00Z');
    if (isNaN(d.getTime())) return key;
    const s = fmtCalendarDate(d, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  } catch (err) { swallowed('changelog: monthLabel', err); return key; }
}

/** The address of an entry: its date, then its position among that day's entries. The home's news
 *  band links to the same addresses, so both read it from one function. */
const entryId = entryAddress;

/** Whom an entry is for, in the words the home's news band uses. */
const WHO = {
  user: () => tr('news.who.user', 'You'),
  agent: () => tr('news.who.agent', 'Your AI and agents'),
  operator: () => tr('news.who.operator', 'Operator'),
  developer: () => tr('news.who.developer', 'App builders'),
};

export default function Changelog({ navigate }) {
  const [entries, setEntries] = useState(null);
  const [kind, setKind] = useState('all');
  const [who, setWho] = useState('all');
  // The page opens on the important ones; the whole log is one press away.
  const [onlyHighlights, setOnlyHighlights] = useState(true);
  const [q, setQ] = useState('');
  // The entries carry their own translations, so a language switch re-renders them.
  const [lang, setLang] = useState(getLocale());
  useEffect(() => onLocaleChange(() => setLang(getLocale())), []);

  useEffect(() => {
    // window.__B is the server's "?v=BUILD_ID" cache-buster, the same rule the front page's fold uses.
    fetch('/changelog.json' + (window.__B || ''))
      .then(r => (r.ok ? r.json() : null))
      .then(j => setEntries(Array.isArray(j?.entries) ? j.entries : []))
      .catch(err => { swallowed('changelog: load', err); setEntries([]); });
  }, []);

  // Once the list is in, an address in the URL (#2026-08-28) scrolls to its entry. An entry that is
  // not among the important ones opens the whole log first, once.
  const hashDone = useRef(false);
  useEffect(() => {
    if (hashDone.current || !entries?.length || !window.location.hash) return;
    const id = window.location.hash.slice(1);
    const el = document.getElementById(id);
    if (el) { hashDone.current = true; el.scrollIntoView({ block: 'start' }); return; }
    if (onlyHighlights && entries.some((_, i) => entryId(entries, i) === id)) setOnlyHighlights(false);
    else hashDone.current = true;
  }, [entries, onlyHighlights]);

  const all = useMemo(() => entries || [], [entries]);
  const ids = useMemo(() => all.map((_, i) => entryId(all, i)), [all]);
  const counts = useMemo(() => {
    const c = { all: all.length };
    for (const k of KINDS) c[k] = all.filter(e => (e.kind || 'notice') === k).length;
    return c;
  }, [all]);
  const whoCounts = useMemo(() => {
    const c = {};
    for (const a of AUDIENCES) c[a] = all.filter(e => audienceOf(e).includes(a)).length;
    c.highlights = all.filter(e => e.highlight === true).length;
    return c;
  }, [all]);
  // A log with nothing marked important shows everything rather than an empty page.
  const highlightsOnly = onlyHighlights && (whoCounts.highlights || 0) > 0;

  const ql = q.trim().toLowerCase();
  const shown = all
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => kind === 'all' || (e.kind || 'notice') === kind)
    .filter(({ e }) => who === 'all' || audienceOf(e).includes(who))
    .filter(({ e }) => !highlightsOnly || e.highlight === true)
    .filter(({ e }) => !ql || [pick(e.title, lang), pick(e.summary, lang), pick(e.body, lang)].some(s => s.toLowerCase().includes(ql)));

  // The rail lists the months of the entries on screen, so every month in it scrolls somewhere.
  const months = (() => {
    const m = new Map();
    for (const { e } of shown) { const k = monthKey(e.date); m.set(k, (m.get(k) || 0) + 1); }
    return [...m.entries()];
  })();

  // The month headings are drawn where a month begins in the SHOWN list, so a filter never
  // leaves an empty heading behind.
  let lastMonth = '';

  return html`
    <div class="ld chg">
      <section class="chg-head">
        <span class="ld-sh-kicker">${tr('changelog.kicker', 'Built with itself, every day')}</span>
        <h1 class="chg-title">${tr('changelog.title', 'What shipped here')}</h1>
        <p class="ld-sh-position">${tr('changelog.position', 'Newest first. Every entry says what a person gets, not what the code does.')}</p>
        <p class="chg-lead">${tr('changelog.lead', 'The same list the front page folds into one line. The agents you can adopt here are the ones building the platform, and this is what that produced, day by day.')}</p>
      </section>

      <div class="chg-bar">
        <div class="chg-chips" role="group" aria-label=${tr('changelog.onlyHighlights', 'Only the important ones')}>
          <button type="button" class=${`chg-chip ${highlightsOnly ? 'is-on' : ''}`} aria-pressed=${highlightsOnly}
            disabled=${!(whoCounts.highlights > 0)} onClick=${() => setOnlyHighlights(true)}>
            ${tr('changelog.onlyHighlights', 'Only the important ones')} · ${whoCounts.highlights || 0}
          </button>
          <button type="button" class=${`chg-chip ${!highlightsOnly ? 'is-on' : ''}`} aria-pressed=${!highlightsOnly} onClick=${() => setOnlyHighlights(false)}>
            ${tr('changelog.all', 'All')} · ${counts.all}
          </button>
        </div>
        <input class="chg-search" type="search" maxLength=${INPUT_LIMITS.line} value=${q}
          autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" onInput=${(e) => setQ(e.target.value)}
          placeholder=${tr('changelog.searchPh', 'Search the log…')} aria-label=${tr('changelog.searchPh', 'Search the log')} />
        <details class="chg-more">
          <summary class="chg-more-row">${tr('changelog.moreFilters', 'Filter by kind or reader')}</summary>
          <div class="chg-more-body">
            <span class="chg-group-label">${tr('changelog.kindLabel', 'Kind of change')}</span>
            <div class="chg-chips" role="group" aria-label=${tr('changelog.kindLabel', 'Kind of change')}>
              <button type="button" class=${`chg-chip ${kind === 'all' ? 'is-on' : ''}`} aria-pressed=${kind === 'all'} onClick=${() => setKind('all')}>
                ${tr('changelog.all', 'All')}
              </button>
              ${KINDS.map(k => html`
                <button type="button" key=${k} class=${`chg-chip ${kind === k ? 'is-on' : ''}`} aria-pressed=${kind === k} onClick=${() => setKind(k)}>
                  ${KIND_LABEL[k]()} · ${counts[k] || 0}
                </button>`)}
            </div>
            <span class="chg-group-label">${tr('changelog.whoLabel', 'For whom')}</span>
            <div class="chg-chips" role="group" aria-label=${tr('changelog.whoLabel', 'For whom')}>
              <button type="button" class=${`chg-chip ${who === 'all' ? 'is-on' : ''}`} aria-pressed=${who === 'all'} onClick=${() => setWho('all')}>
                ${tr('changelog.everyone', 'Everyone')}
              </button>
              ${AUDIENCES.map(a => html`
                <button type="button" key=${a} class=${`chg-chip ${who === a ? 'is-on' : ''}`} aria-pressed=${who === a} onClick=${() => setWho(a)}>
                  ${WHO[a]()} · ${whoCounts[a] || 0}
                </button>`)}
            </div>
          </div>
        </details>
      </div>

      <div class="chg-body">
        <aside class="chg-rail">
          <span class="chg-rail-label">${tr('changelog.byMonth', 'By month')}</span>
          ${months.map(([k, n]) => html`
            <a key=${k} class="chg-rail-month" href=${'#m-' + k}
              onClick=${(e) => { e.preventDefault(); document.getElementById('m-' + k)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }}>
              ${monthLabel(k)} · ${n}
            </a>`)}
        </aside>

        <div class="chg-list">
          ${entries === null ? html`<p class="chg-empty">${tr('changelog.loading', 'Reading the log…')}</p>` : ''}
          ${entries !== null && shown.length === 0 ? html`<p class="chg-empty">${all.length === 0
            ? tr('changelog.none', 'Nothing has been announced here yet.')
            : tr('changelog.noMatch', 'No entry matches.')}</p>` : ''}
          ${shown.map(({ e, i }) => {
            const mk = monthKey(e.date);
            const heading = mk !== lastMonth;
            lastMonth = mk;
            const id = ids[i];
            const k = e.kind || 'notice';
            return html`
              ${heading ? html`<h2 class="chg-month" id=${'m-' + mk}>${monthLabel(mk)}</h2>` : ''}
              <article class=${'chg-entry' + (e.highlight === true ? ' is-highlight' : '')} id=${id} key=${id}>
                <div class="chg-meta">
                  <span class="chg-date">${fmtDate(e.date, lang)}</span>
                  ${e.highlight === true ? html`<${Mark} tone="sun">${tr('news.highlights', 'Important')}<//>` : ''}
                  <span class=${'chg-kind chg-kind-' + k}>${(KIND_LABEL[k] || KIND_LABEL.notice)()}</span>
                  <span class="chg-who">${tr('news.for', 'For: {who}').replace('{who}', audienceOf(e).map(a => WHO[a]()).join(', '))}</span>
                </div>
                <h3 class="chg-entry-title">${pick(e.title, lang)}</h3>
                ${pick(e.summary, lang) ? html`<p class="chg-entry-summary">${pick(e.summary, lang)}</p>` : ''}
                ${pick(e.impact, lang) ? html`<p class="chg-entry-impact"><b>${tr('changelog.impact', 'For you:')}</b>${' '}${pick(e.impact, lang)}</p>` : ''}
                ${pick(e.body, lang) ? html`<p class="chg-entry-body">${pick(e.body, lang)}</p>` : ''}
              </article>`;
          })}
        </div>
      </div>

      <section class="chg-close">
        <p>
          <span class="chg-close-label">${tr('changelog.closeLabel', 'Why it improves this fast:')}</span>
          ${' '}
          ${tr('changelog.closeText', 'AIMEAT is built with AIMEAT, every day. The agents you can adopt are the same ones building the platform, and we run into the rough edges before you do.')}
          ${' '}
          <a href="/v1/portal" onClick=${(e) => { e.preventDefault(); navigate('/v1/portal'); }}>${tr('changelog.back', 'Back to the front page →')}</a>
        </p>
      </section>
    </div>`;
}
