/**
 * @file public/views/home/customer-welcome.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The welcome a buyer reads first on the node the store made for them: their name
 *   (never the account id), the place's address, what they bought, and small links to support and
 *   settings. What to do first is the getting-started path below it (buyer-steps.js), the one path.
 *
 *   ONLY ON A CUSTOMER'S NODE (site.js customerNode()), AND ONLY UNTIL THEIR AI IS CONNECTED. The
 *   UX review of the first purchase (2026-10-29, B) found a buyer landing on a page that said
 *   nothing about what they had bought or what to do first.
 *
 *   Composed from library components only (Band, BandNote, Action, Actions); it has no sheet of its own.
 * @structure CustomerWelcome({ session, initialized })
 * @usage html`<${CustomerWelcome} session=${session} initialized=${state.initialized} />`
 * @version-history
 *   v2.0.0 — 2026-12-02 — "Two steps" and the connect buttons moved into the one getting-started path
 *     (buyer-steps.js; decision-a-bought-place-s-home-has-one-getting-started-path-ticked-fr, Solo walk B5).
 *   v1.4.1 — 2026-12-02 — The orders link left the welcome for the nameplate, where the buyer has it on
 *     every visit (views/surface/blocks-home.js OrdersLine; Solo walk, B6).
 *   v1.4.0 — 2026-12-02 — What was bought and the orders link are the buyer's only (place-buyer.js): a
 *     person the buyer invited gets the welcome and the steps without them (Solo walk, A1).
 *   v1.3.1 — 2026-11-07 — The lead's fallback follows the new story (docs/AIMEAT-Story.md): connecting multiplies what the AI can do.
 *   v1.3.0 — 2026-11-01 — While the place's own chat answers (ai-credit.js chatWorks), step 2 is open
 *     with a link to the chat, not greyed as waiting for the outside AI.
 *   v1.2.0 — 2026-10-31 — the review of v31 (K26; Jouni) set the greeting "Tervetuloa omaan AIMEATiisi, <nimi>" with a
 *     real name only, never the account id; the address in small type; "oikea kätesi" in place of
 *     "esikuntapäällikkö", and MCP only behind "Mikä tämä on?"; the connect buttons are the one loud
 *     action; step 2 waits greyed until the AI is connected, and its sentence field is gone; step 3
 *     (orders) left the list for a small link at the foot beside support and settings.
 *   v1.1.0 — 2026-10-31 — The first step says what connecting gives, in Jouni's words with MCP
 *     explained, and has one button each for ChatGPT, Claude and Grok that opens the connect guide on
 *     that AI, and one for another AI (v31 K26).
 *   v1.0.0 — 2026-10-29 — Initial (UX review 2026-10-29, B).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { customerNode, siteLink, contactHref } from '/js/site.js';
import { Band, BandNote } from '/components/Band.js';
import { Action, Actions } from '/components/Action.js';
import { placeBuyer } from './place-buyer.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/**
 * The welcome, or nothing: not a customer's node, or the person's AI is already connected.
 * @param {{ session: any, initialized: boolean }} props
 */
export function CustomerWelcome({ session, initialized }) {
  if (!customerNode() || initialized) return null;

  // A real name only: a buyer the store named no one gets the account id as their name, and a machine
  // id in the heading reads as a fault (v31 K26: "KOEUUSI417276" was the big heading).
  const name = realName(session);
  // What was bought is the buyer's: a person the buyer invited gets the same welcome without it
  // (place-buyer.js).
  const buyer = placeBuyer(session);
  const plan = siteLink('purchasePlan');
  const pkg = siteLink('purchasePackage');
  const support = contactHref(tr('profile.landing.supportSubject', 'Help with my AIMEAT')) || '/v1/help';
  const bought = (pkg
    ? tr('home.buyerWelcome.boughtPackage', 'You bought AIMEAT {plan} with the package {package}.')
    : tr('home.buyerWelcome.bought', 'You bought AIMEAT {plan}.')).replace('{plan}', plan).replace('{package}', pkg);

  return html`
    <${Band} title=${name
      ? tr('home.buyerWelcome.titleNamed', 'Welcome to your own AIMEAT, {name}').replace('{name}', name)
      : tr('home.buyerWelcome.titlePlain', 'Welcome to your own AIMEAT')}>
      <${BandNote}>${window.location.host}<//>
      ${buyer && html`<${BandNote}>${bought}<//>`}
      <${Actions}>
        <${Action} small soft href=${support}>${tr('profile.landing.contactSupport', 'Contact support')}<//>
        <${Action} small soft href="/v1/profile">${tr('home.buyerWelcome.settings', 'Settings')}<//>
      <//>
    <//>`;
}

/** The person's own name, or '' when the only name is the account id. */
function realName(session) {
  const display = String(session?.displayName || '').trim();
  return display && display !== session?.owner ? display : '';
}

export default CustomerWelcome;
