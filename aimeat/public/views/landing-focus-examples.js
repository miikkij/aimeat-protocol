/**
 * @file landing-focus-examples.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three examples of the new front page: an application each, with what it does for
 *   a company. The code runs on every node and the applications do not, so a card has its link only
 *   when this node has the application; without it the card is an example in words.
 *
 *   WHICH APPLICATIONS THIS NODE HAS. The public app list answers first (landing-v2-cards.js
 *   appsPresent, one read shared with the prompt cards). An application can be open to everyone and
 *   left out of that list, so a missing one is asked for by its own address, and only on a node where
 *   the list has another example of the same publisher: every other node would only answer 404.
 *
 *   No pictures: one of the three has no screenshot, and two pictures beside an empty place read as
 *   a page that is not finished.
 * @structure EXAMPLES · openableExamples() · ExampleCards()
 * @usage html`<${ExampleCards} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { Card, CardGrid } from '/components/Card.js';
import { Action } from '/components/Action.js';
import { appsPresent } from './landing-v2-cards.js';

/** `app` is owner/filename; the words are frontPage.<id>Title and frontPage.<id>Text. */
export const EXAMPLES = [
  { id: 'together', name: 'Lifecycle Central', app: 'happydude500001/lifecycle-central.html' },
  { id: 'inbox', name: 'Inbox Sorter', app: 'happydude500001/postinjalostamo.html' },
  { id: 'committee', name: 'Agent Committee', app: 'happydude500001/the-committee.html' },
];

const pathOf = (app) => `/v1/apps/${app.split('/').map(encodeURIComponent).join('/')}`;
const ownerOf = (app) => app.split('/')[0];

/** The examples a visitor can open on this node, as owner/filename. */
export async function openableExamples() {
  const listed = await appsPresent(EXAMPLES.map((e) => e.app));
  const open = new Set(EXAMPLES.map((e) => e.app).filter((app) => listed.has(app)));
  const publishers = new Set([...open].map(ownerOf));
  await Promise.all(EXAMPLES.filter((e) => !open.has(e.app) && publishers.has(ownerOf(e.app)))
    .map((e) => apiGet(`${pathOf(e.app)}/versions`)
      .then(() => { open.add(e.app); })
      // Not on this node, or not open to this reader: the card stays without a link.
      .catch((err) => console.warn('[front page] example not openable here:', e.app, err.message))));
  return open;
}

export function ExampleCards() {
  const [open, setOpen] = useState(/** @type {Set<string>} */ (new Set()));
  useEffect(() => {
    let alive = true;
    openableExamples().then((found) => { if (alive) setOpen(found); });
    return () => { alive = false; };
  }, []);
  return html`
    <${CardGrid} cols="three">
      ${EXAMPLES.map((e) => html`
        <${Card} key=${e.id} tone="framed" kicker=${e.name}
          name=${t(`frontPage.${e.id}Title`)} text=${t(`frontPage.${e.id}Text`)}
          doors=${open.has(e.app) ? html`
            <${Action} small href=${`${pathOf(e.app)}?mode=inline`} newTab
              ariaLabel=${`${t('frontPage.openApp')} ${e.name}`}>${t('frontPage.openApp')}<//>` : null} />`)}
    <//>`;
}
