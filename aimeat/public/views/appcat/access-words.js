/**
 * @file public/views/appcat/access-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who can open an app now, in one or two sentences, for the app's own page and the Share
 *   dialog of the new view. Every word comes from fields the listing row carries, in the order the
 *   server decides them (services/app/access.ts, read-gate.ts):
 *   - `operator_hidden`: the operator took the app away, and only its owner and the operators open it.
 *   - `open_to`: anyone with the link (the default), people signed in here, or the members of one
 *     shared place. On a server that shows its content to signed-in people only, an app open to anyone
 *     asks for a sign-in too, unless it was opened to the internet (`open_to_internet`).
 *   - `protected`: an access code is asked as well; the owner passes without it.
 *   - `listing`: it decides which lists show the app, never who may open it, so an unlisted app still
 *     opens for whoever has the link. No state keeps an app for its owner alone.
 * @structure accessKeys(app, nodeSignedIn) · accessText(app, places) · placeName(app, places) · usePlaces(on)
 * @usage
 *   import { accessText, usePlaces } from './access-words.js';
 *   const places = usePlaces(!!openToPlace(app));
 *   html`<${Note} kind="lead">${accessText(app, places)}<//>`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new Apps view).
 */
import { useEffect, useState } from 'preact/hooks';
import { apiGet } from '/js/api.js';
import { getSession } from '/js/services/auth.js';
import { signedInOnly } from '/js/site.js';
import { swallowed } from '/js/swallowed.js';
import { x } from '/views/appcat/i18n.js';
import { openToPlace, openToSentenceKey, stateOf } from '/views/appcat/model.js';

/**
 * The sentences that hold for a row, as locale keys under `appcat.`. Empty when the row does not say
 * who may open it (an app of another server).
 * @param {any} app a listing row
 * @param {boolean} nodeSignedIn whether this server shows its content to signed-in people only
 * @returns {string[]}
 */
export function accessKeys(app, nodeSignedIn) {
  if (app?.operator_hidden) return ['focus.access.hidden'];
  const open = openToSentenceKey(app, nodeSignedIn);
  if (!open) return [];
  const keys = [open];
  if (app.protected) keys.push('focus.access.code');
  // The members of a shared place find the app on that place's own list, so the listing adds nothing.
  if (open !== 'openTo.organism' && stateOf(app) === 'unlisted') keys.push('focus.access.unlisted');
  return keys;
}

/** The name of the one shared place an app is open to, '' when it is not known or there is none. */
export function placeName(app, places) {
  const id = openToPlace(app);
  if (!id) return '';
  if (app.organism && app.organism.id === id && app.organism.name) return app.organism.name;
  return ((places || []).find((o) => o.id === id) || {}).name || '';
}

/** Who can open the app now, as text. */
export function accessText(app, places) {
  const place = placeName(app, places);
  return accessKeys(app, signedInOnly())
    .map((key) => (key === 'openTo.organism' && place ? x('openTo.organismNamed', { place }) : x(key)))
    .join(' ');
}

/** The shared places the signed-in person belongs to, read once while `on`; [] until read or refused. */
export function usePlaces(on) {
  const [places, setPlaces] = useState(/** @type {any[]} */ ([]));
  const owner = getSession()?.owner || '';
  useEffect(() => {
    if (!on || !owner) return undefined;
    let live = true;
    apiGet('/v1/organisms?member=' + encodeURIComponent(owner)).then(
      (json) => { if (live) setPlaces(json?.data?.organisms || []); },
      // Without the name the sentence says "one shared place", which is as true.
      (err) => swallowed('appcat: the shared places of the access sentence', err),
    );
    return () => { live = false; };
  }, [on, owner]);
  return places;
}
