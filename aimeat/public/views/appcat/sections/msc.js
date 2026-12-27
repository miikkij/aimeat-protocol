/**
 * @file public/views/appcat/sections/msc.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Microservices Central": the applications this app shows from a
 *   Microservices Central (each on an address of its own, through the served library aimeat-embed),
 *   with the private memory record that keeps each one's storage for the person, and the backend
 *   services on the Central the app calls. Read from the app's data map, GET
 *   /v1/datamap/apps/{owner}/{file}, the same read sections/datamap.js makes: a held row whose `what`
 *   is `embed.<application host>` is an application the app shows, and a held row with `where:
 *   "external-service"` whose `whereExactly` is `<central>/s/<service>` is a backend service
 *   (services/appdev/internal/microservices.ts names both rows to the builder). An outside service at any
 *   other address is not a Central's and stays out of this section.
 *
 *   HIDING. The listing row carries only whether a map exists (spec_check / data_map.missing), not the
 *   map, and the shell's `meta.show(d)` is synchronous. So `show` starts one read per app (by its
 *   ref) and answers false until the read is back; the answer is kept in the catalogue's store
 *   (store.js setState, key `msc`), whose change draws the detail again, and `show` then answers true
 *   only when the map has an application or a backend service. An app without either, or whose map
 *   could not be read, shows no section at all. A data map write emits the change domain `apps`
 *   (services/compliance/data-map-access.ts), and on it the map of the open detail is read again.
 *
 *   The app's owner also reads one line with the way to their own permissions for these
 *   applications: the Data wallet's section "Applications you allowed" (dw-embed).
 * @structure meta · mscOf(map) · MscSection({ d })
 * @usage const mod = await import('./sections/msc.js'); html`<${mod.default} d=${d} />`
 * @version-history
 *   v1.0.1 — 2026-12-26 — An application's link opens the site its text names (security review portion 81).
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action } from '/components/Action.js';
import { Space } from '/components/Layout.js';
import { HelpLabel } from '/components/HelpTip.js';
import { swallowed } from '/js/swallowed.js';
import { apiGet } from '/js/api.js';
import { parseUrl } from '/js/parse-url.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { getCatalog, setState, appRef } from '/views/appcat/store.js';
import { x } from '/views/appcat/i18n.js';

const html = htm.bind(h);

/** The key prefix of an application's record in the person's memory (embed/rules.js KEY_PREFIX). */
const EMBED_PREFIX = 'embed.';
/** A backend service's address on a Central: `https://<central>/s/<service>`. */
const SERVICE_ADDRESS = /^https:\/\/[^/\s]+\/s\/[^/\s]+/;
/** The Data wallet's section that lists the applications a person allowed. */
const WALLET_LINK = '/v1/profile?tab=dataWallet&section=dw-embed';
const NONE = Object.freeze({ shown: [], services: [] });

const isHttps = (s) => typeof s === 'string' && /^https:\/\/[^/\s]+/.test(s);

/**
 * The link of an application on a stated host: its text always names the site it opens. The app's
 * author writes both the host and `whereExactly`, so an address on another site is not used, and a
 * host that reads as an address of another site is shown as that site.
 */
function siteOf(host, whereExactly) {
  const stated = parseUrl(`https://${host}/`);
  if (!stated) return { host, address: '' };
  const exact = isHttps(whereExactly) && parseUrl(whereExactly)?.hostname === stated.hostname;
  return stated.host === host.toLowerCase()
    ? { host, address: exact ? whereExactly : `https://${host}/` }
    : { host: stated.host, address: `https://${stated.host}/` };
}

/**
 * The applications an app shows from a Central and the backend services it calls there, from its
 * data map's held rows. Pure.
 * @param {any} map the data map (data-map-types.ts DataMap), or null
 * @returns {{ shown: Array<{ host: string, address: string, what: string, holds: string }>, services: Array<{ address: string, what: string, holds: string }> }}
 */
export function mscOf(map) {
  const held = map && Array.isArray(map.held) ? map.held : [];
  const shown = [];
  const services = [];
  for (const row of held) {
    if (!row || typeof row !== 'object' || typeof row.what !== 'string') continue;
    const holds = typeof row.holds === 'string' ? row.holds : '';
    if (row.what.startsWith(EMBED_PREFIX)) {
      const host = row.what.slice(EMBED_PREFIX.length).trim();
      if (!host) continue;
      shown.push({ ...siteOf(host, row.whereExactly), what: row.what, holds });
    } else if (row.where === 'external-service' && typeof row.whereExactly === 'string' && SERVICE_ADDRESS.test(row.whereExactly)) {
      services.push({ address: row.whereExactly, what: row.what, holds });
    }
  }
  return { shown, services };
}

/* ── The read, one per app, kept in the catalogue's store ──────────────────────────────────────── */

const reading = new Set();
/** The app `show` last asked about, so a change event reads the open detail's map again. */
let asked = null;
let listening = false;

function keep(ref, value) {
  setState({ msc: { ...(getCatalog().msc || {}), [ref]: value } });
}

/** Read one app's map; the reader's session goes with it, as in sections/datamap.js. */
function readMsc(owner, filename, ref) {
  if (reading.has(ref)) return;
  reading.add(ref);
  // apiGet carries the session on a signed-in-only node too, and throws on a refusal (docs/pitfalls.md §124).
  apiGet('/v1/datamap/apps/' + encodeURIComponent(owner) + '/' + encodeURIComponent(filename))
    .then((json) => keep(ref, json && json.ok === true ? mscOf(json.data && json.data.data_map) : NONE))
    .catch((err) => { swallowed('appcat msc: read', err); keep(ref, NONE); })
    .finally(() => reading.delete(ref));
}

/** On a change of apps, the map of the detail that is open now is read again; nothing else is. */
function listen() {
  if (listening) return;
  listening = true;
  onLiveUpdate(['apps'], () => {
    const open = getCatalog().detail;
    if (asked && open && appRef(open) === asked.ref) readMsc(asked.owner, asked.filename, asked.ref);
  });
}

export const meta = {
  id: 'msc', title: 'msc.title',
  show: (d) => {
    if (!d || !d.app || !d.owner || !d.filename || !d.ref) return false;
    asked = { owner: d.owner, filename: d.filename, ref: d.ref };
    listen();
    const got = (getCatalog().msc || {})[d.ref];
    if (got === undefined) { readMsc(d.owner, d.filename, d.ref); return false; }
    return got.shown.length + got.services.length > 0;
  },
};

/**
 * The lead line, then the help word on a line of its own: a HelpLabel lays itself out as a row, so
 * inside a sentence it broke the sentence and, in Finnish, the case ending off the name.
 */
function Lead() {
  const term = x('msc.term');
  return html`
    <${Note} kind="lead" chapter>${x('msc.lead')}<//>
    <${Space} below="part"><${HelpLabel} term="concept.microservicesCentral" label=${term}>${term}<//><//>`;
}

export default function MscSection({ d }) {
  const got = (getCatalog().msc || {})[d.ref];
  if (!got) return null;
  return html`
    <${Lead} />
    ${got.shown.length ? html`
      <${Space} below="part">
        <${SubHeading} level=${3}>${x('msc.shownTitle')}<//>
        <${Facts} wide rows=${got.shown.map((a) => ({
          key: a.what,
          k: a.address ? html`<${Action} tone="link" href=${a.address} newTab>${a.host}<//>` : a.host,
          v: a.holds || x('msc.storage'),
          sub: x('msc.record', { key: a.what }),
        }))} />
      <//>` : null}
    ${got.services.length ? html`
      <${Space} below="part">
        <${SubHeading} level=${3}>${x('msc.servicesTitle')}<//>
        <${Facts} wide rows=${got.services.map((s) => ({ key: s.address, k: s.holds || s.what, v: s.address, mono: true }))} />
      <//>` : null}
    ${d.isOwn && got.shown.length ? html`
      <${Note} kind="quiet">${x('msc.yours')} <${Action} tone="link" href=${WALLET_LINK}>${x('msc.yoursLink')}<//><//>` : null}`;
}
