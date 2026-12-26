/**
 * @file public/views/appcat/detail-head.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The top of appcat's app detail (features F59–F63, F331): the masthead (the node's
 *   screenshot where the icon would stand, the name, the mono line "{owner} / {file} · {tags}", the
 *   description in the page language, the state chips, the Launch slab, "Open draft" and the hint
 *   under them, the last for the app's owner and builders) and, on the person's own app, the band
 *   with the app's numbers. The toolbar's title (icon, name, ✏️) and the back
 *   link "← Your apps" are the Overlay's own options (detail.js).
 *   Data only: the look is PageHead `thing`, Mark, Loud, Action, Note and NumberBand `fitted`.
 *
 *   As the old page drew them (parity pass): the mono line carries no category (the old page read
 *   it from its server state, which never held one); the chips all look alike, a thin ink frame
 *   around mono words, the legal one in the body face (the old sheet's later .dtl-chip rule overrode
 *   its sun and coral variants, and .lg-chip inherited the body's font), so they carry no tone here
 *   and PageHead `thing` draws that look.
 * @structure useChip(app) · DetailHead({ d }) · DetailBand({ d }) · fmtSize(bytes)
 * @usage html`<${DetailHead} d=${d} /><${DetailBand} d=${d} />`
 * @version-history
 *   v1.8.0 — 2026-12-26 — The state chip of an app only its owner opens says so, in place of "Listed".
 *   v1.7.0 — 2026-12-24 — A chip says who uses the app: n teams, or every team of a unit; an app of an
 *     organisation that no team uses yet says so (team_use).
 *   v1.6.0 — 2026-12-08 — An organism's app: the "Organisation app · <organism>" chip, the wait for a
 *     responsible person, and the line names the responsible person (app space phase 4).
 *   v1.5.0 — 2026-12-02 — The legal chip names what the law still asks of the app (d.compliance): the
 *     matters a law requires, else the recommended ones, and takes the reader to the first section.
 *   v1.4.1 — 2026-11-28 — The state chip ("Listed · v1") is the owner's and the builders' only.
 *   v1.4.0 — 2026-11-28 — Usability review: on somebody else's app the band is gone (its only figure was
 *     the file's size, the largest thing on a visitor's screen) and so is the line on what Open app and
 *     Open draft show, which speaks to the app's builders; the page leads with what the app does and
 *     Open app. Who can open it stays.
 *   v1.3.0 — 2026-10-18 — One sentence under Launch says who can open the app: anyone with the link,
 *     people signed in here, or the members of one shared place (the row's `open_to`, plan
 *     doc-mvcn6c7e4e5q V2.5). The line under it says "everyone sees" only for an app anyone may
 *     open (detail.heroHint*Limited otherwise).
 *   v1.2.0 — 2026-10-12 — The state chip says Community for an own app listed to signed-in members only.
 *   v1.1.0 — 2026-09-27 — Parity pass: the toolbar title and the back link moved to Overlay's options
 *     (DetailTitle goes); no category in the mono line; the chips without tones, as the old page
 *     showed them.
 *   v1.0.0 — 2026-09-27 — Initial: the old catalogue's renderDetailView head (detail.js heroHtml,
 *     bandHtml and the #detail-title line).
 */
import { h } from 'preact';
import htm from 'htm';
import { PageHead } from '/components/PageHead.js';
import { Mark } from '/components/Mark.js';
import { Loud, Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { NumberBand } from '/components/NumberBand.js';
import { date } from '/js/format.js';
import { x, xn } from '/views/appcat/i18n.js';
import { stateOf, openToOf, openToSentenceKey } from '/views/appcat/model.js';
import { signedInOnly } from '/js/site.js';

const html = htm.bind(h);

/** A byte count in words: '—' for none, then B, KB and MB with one decimal. */
export function fmtSize(bytes) {
  if (!bytes) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

/** The masthead and its side (F60–F62). */
/**
 * The masthead chip for what the law still asks of the app, which takes the reader to the first
 * section: the matters a law requires, else the recommended ones. Until that view is read, the
 * legal pages still to write (F331).
 */
function lawChip(d, legalMissing) {
  const c = d.compliance;
  if (c && (c.must || c.should)) {
    const words = c.must ? xn('compliance.chip', c.must) : xn('compliance.mark.should', c.should);
    return html`<${Mark} key="law" kind="status" tone=${c.must ? 'danger' : 'attention'} onClick=${() => d.scrollTo('compliance')}>■ ${words}<//>`;
  }
  if (c || !legalMissing) return null;
  return html`<${Mark} key="legal" onClick=${() => d.scrollTo('legal')}>■ ${x('legal.chip', { n: legalMissing })}<//>`;
}

/**
 * Whether teams use the app. "Not yet used by a team" is said only of an app made for an organisation: on an app for
 * everybody, that no team here uses it says nothing about it.
 */
function useChip(app) {
  const use = app.team_use;
  if (!use) return null;
  if (use.state === 'none') return app.organism || openToOf(app) === 'organism' ? { key: 'use', label: x('teamUse.none') } : null;
  return { key: 'use', label: use.state === 'everyone' ? x('teamUse.everyone') : xn('teamUse.team', use.teams) };
}

export function DetailHead({ d }) {
  const { app, meta, work } = d;
  const own = d.isOwn ? app : null;
  const lang = d.lang;
  const desc = (meta.descriptions && meta.descriptions[lang]) || meta.description || '';
  const v = d.version ? 'v' + d.version : '';

  // The state as chips (F61): listed with its version, unlisted, the draft, the star, and the legal
  // pages still to write, which takes the reader to them (F331).
  const pending = work.proposal ? 'pending' : work.hasWork ? 'saved' : 'clean';
  const draftWaits = !!(own && own.has_draft) || pending !== 'clean';
  const favRef = d.owner && d.filename ? d.owner + '/' + d.filename : '';
  const missing = d.legal && d.legal.readiness && Array.isArray(d.legal.readiness.missing) ? d.legal.readiness.missing.length : 0;
  // The listing state and the version are the owner's and the builders' facts: a visitor read
  // "Listed · v1", which asks nothing of them.
  const marks = [
    !(d.isOwn || d.isBuilder) ? null
      // An app only its owner opens is in nobody else's list, whatever its listing says.
      : openToOf(app) === 'owner'
        ? (own ? { key: 'state', label: '■ ' + x('manage.openTo.owner') + (v ? ' · ' + v : '') } : null)
      : own && stateOf(own) !== 'listed'
        ? { key: 'state', label: '■ ' + x(stateOf(own) === 'community' ? 'status.community' : 'status.parked') }
        : { key: 'state', label: '■ ' + x('status.published') + (v ? ' · ' + v : '') },
    draftWaits ? { key: 'draft', label: '■ ' + x('detail.draftWaiting') } : null,
    favRef && d.isFavourite(favRef) ? { key: 'fav', label: '★ ' + x('detail.favBadge') } : null,
    lawChip(d, missing),
    // An organism's app (app space phase 4): the organism it belongs to, and a wait for a responsible person.
    app.organism ? { key: 'org', label: x('organismApp.mark', { org: app.organism.name }) } : null,
    app.organism && app.custody === 'organism' ? { key: 'custody', label: x('organismApp.waitsMark') } : null,
    useChip(app),
  ];

  const line = [
    d.owner && d.filename ? (app.organism ? x('organismApp.responsibleLine', { who: d.owner }) + ' · ' + d.filename : d.owner + ' / ' + d.filename) : '',
    meta.tags && meta.tags.length ? meta.tags.join(', ') : '',
  ].filter(Boolean).join(' · ');

  const hasDraft = !!(own && own.has_draft && d.owner && d.filename);
  // Who can open it, in one sentence, under the way to open it (the row's open_to; none for an app
  // from another node, whose row does not say).
  const openKey = openToSentenceKey(app, signedInOnly());
  // The line under it says "everyone sees" only for an app anyone may open: for one that asks for a
  // sign-in or a shared place's membership it names the published version alone.
  const limited = !!openKey && openKey !== 'openTo.anyone';
  const heroKey = (hasDraft ? 'detail.heroHint' : 'detail.heroHintClean') + (limited ? 'Limited' : '');
  const actions = html`
    <${Loud} large onClick=${d.launch}>${x('detail.launch')}<//>
    ${hasDraft ? html`<${Action} title=${x('card.openStagingHint')} onClick=${d.openDraft}>${x('detail.openDraft')}<//>` : null}
    ${openKey ? html`<${Note} kind="hint">${x(openKey)}<//>` : null}
    ${d.isOwn || d.isBuilder ? html`<${Note} kind="hint">${x(heroKey)}<//>` : null}`;

  return html`<${PageHead} thing title=${meta.name} line=${line} desc=${desc} marks=${marks} actions=${actions}
    picture=${{ glyph: meta.icon, src: d.shotUrl }} />`;
}

/**
 * The band with the app's numbers (F63): five for the person's own app. Somebody else's app gets
 * none: the file's size was its only figure, and it stood larger than what the app does.
 */
export function DetailBand({ d }) {
  const own = d.isOwn ? d.app : null;
  if (!own) return null;
  const updated = own.created_at ? date(own.created_at) : '';
  const items = [
    { key: 'opens', n: String(own.downloads || 0), label: x('detail.opens') },
    d.version ? { key: 'versions', n: String(d.version), label: x('detail.versions') } : null,
    own.size ? { key: 'size', n: fmtSize(own.size), label: x('detail.size') } : null,
    updated ? { key: 'updated', n: updated, label: x('detail.updated') } : null,
    { key: 'forks', n: String(own.forks || 0), label: x('detail.forks') },
  ];
  return html`<${NumberBand} fitted items=${items} />`;
}
