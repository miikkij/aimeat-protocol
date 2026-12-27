/**
 * @file public/views/appcat/app-card.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One app as a result card of the new view: its picture, its name, what it does in the
 *   reader's language, who it is for when the app says it, and Open, Share and Make your own. The
 *   Apps page and the create dialog draw the same card. A press on the name opens the app's own page.
 *
 *   Make your own takes the shortest way the app allows: a copy on the server where its owner allows
 *   copying (the copy dialog), and otherwise the prompt that asks the person's own AI to build one,
 *   with the app and the person's sentence in it. The person's own app has Change in its place.
 * @structure makeOwn(sa, need) · AppCard({ sa, need })
 * @usage html`<${CardGrid} cols="one">${rows.map((sa) => html`<${AppCard} key=${appRef(sa)} sa=${sa} need=${q} />`)}<//>`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new Apps view; Jouni, 2026-12-26).
 */
import { h } from 'preact';
import htm from 'htm';
import { Action, Loud } from '/components/Action.js';
import { Card } from '/components/Card.js';
import { x } from '/views/appcat/i18n.js';
import { appDesc, appIcon, appName } from '/views/appcat/model.js';
import { openApp } from '/views/appcat/rows.js';
import { isOwn, openDetail } from '/views/appcat/store.js';
import { closeDialog, openDialog } from '/views/appcat/dialogs/host.js';
import { appUrl, isOperator } from '/views/appcat/dialogs/app-io.js';
import { audienceOf } from './app-needs.js';

const html = htm.bind(h);

/**
 * Start an app of the person's own from this one.
 * @param {any} sa a listing row
 * @param {string} [need] what the person wrote they need
 */
export function makeOwn(sa, need = '') {
  if (sa.forkable) {
    openDialog('fork', { owner: sa.owner, filename: sa.filename, version: sa.version_number || 0, needsCode: !!sa.protected && !isOperator() });
    return;
  }
  const like = x('focus.likeThis', { name: appName(sa), url: location.origin + appUrl(sa.owner, sa.filename) });
  openDialog('generate', { mode: 'new', skipReady: true, description: [need.trim(), like].filter(Boolean).join('\n') });
}

/** Open the app's own page; a dialog the card stands in closes first. */
const details = (sa) => { closeDialog(); openDetail(sa); };

/**
 * @param {{ sa: any, need?: string }} props `need`: what the person wrote, carried into Make your own
 */
export function AppCard({ sa, need = '' }) {
  const audience = audienceOf(sa);
  return html`<${Card} tone="framed" clamp
    picture=${{ src: sa.has_screenshot ? sa.screenshot_url || '' : '', alt: '', glyph: appIcon(sa), beside: true }}
    name=${html`<${Action} tone="inline" title=${x('focus.details')} onClick=${() => details(sa)}>${appName(sa)}<//>`}
    text=${appDesc(sa)} meta=${audience ? x('focus.audience.' + audience) : null}
    doors=${html`
      <${Loud} control onClick=${() => openApp(sa)}>${x('card.open')}<//>
      <${Action} control onClick=${() => openDialog('share', { app: sa })}>${x('focus.share.word')}<//>
      ${isOwn(sa)
        ? html`<${Action} control onClick=${() => details(sa)}>${x('focus.change')}<//>`
        : html`<${Action} control onClick=${() => makeOwn(sa, need)}>${x('focus.makeOwn')}<//>`}`} />`;
}

export default AppCard;
