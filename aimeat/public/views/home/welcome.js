/**
 * @file public/views/home/welcome.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The welcome a new account reads first on its home, on every node: the person's name
 *   (never the account id), the node's address, what a buyer bought, where things are (this home,
 *   and Messages and Apps in the top menu, which a phone folds behind its menu button), how to start (connect their own AI, or use the node's own
 *   chat while it has AI credit) and a prompt to copy into their AI.
 *
 *   IT HAS NO CLOSE BUTTON. It stays until an AI of the person writes the record `home.welcome`
 *   (src/services/home/welcome.ts), and GET /v1/home/state answers `state.welcome.open`. A connected
 *   AI is asked to write it by its handbook; an AI that is already connected, and Chat, get the
 *   prompt below, which is drawn only when one of the two can take it. Connecting is the next-step
 *   card's action (journey-roads.js NextStep) or a buyer's steps (buyer-steps.js), never a second
 *   button here.
 *   The server fires the `home` live domain on that write, so the welcome leaves the open page
 *   without a reload (wish-uuden-k-ytt-j-n-tervetuloviesti-kotin-kym-ss, Jouni 2026-12-10).
 *
 *   Composed from library components only (Band, BandNote, Action, Actions, PromptCard); no sheet of
 *   its own.
 * @structure Welcome({ session, loud }) · welcomePrompt(origin, locale) · chatLine(start) · realName(session)
 * @usage html`<${Welcome} session=${session} loud=${!nextStepOnTop} />`
 * @version-history
 *   v3.1.0 — 2026-12-26 — chatLine and realName are exported for the new home (start-card.js, focus-home.js).
 *   v3.0.0 — 2026-12-10 — The welcome of every node, not only a node the store sold (it was
 *     customer-welcome.js): it says where the home, Messages and Apps are, what the node's own chat
 *     offers, and leaves when an AI of the person acknowledges it, not when the AI connects.
 *   v2.0.0 — 2026-12-02 — "Two steps" and the connect buttons moved into the one getting-started path
 *     (buyer-steps.js; decision-a-bought-place-s-home-has-one-getting-started-path-ticked-fr, Solo walk B5).
 *   v1.4.1 — 2026-12-02 — The orders link left the welcome for the nameplate (views/surface/blocks-home.js).
 *   v1.4.0 — 2026-12-02 — What was bought is the buyer's only (place-buyer.js).
 *   v1.2.0 — 2026-10-31 — The greeting names the person with a real name only, never the account id.
 *   v1.0.0 — 2026-10-29 — Initial (UX review 2026-10-29, B).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { customerNode, siteLink, contactHref } from '/js/site.js';
import { chatStart } from '/js/ai-credit.js';
import { money } from '/js/format.js';
import { Band, BandNote } from '/components/Band.js';
import { Action, Actions } from '/components/Action.js';
import { PromptCard } from '/components/PromptCard.js';
import { useHomeState } from '/js/home-state.js';
import { useShared } from '/js/shared-read.js';
import { placeBuyer } from './place-buyer.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const fill = (text, vars) => Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, v), text);

/**
 * The prompt the person copies into their AI. English, as every prompt here is; the AI answers in
 * the page's language. The record and its value are the ones services/home/welcome.ts reads.
 * @param {string} origin
 * @param {string} locale
 */
export function welcomePrompt(origin, locale) {
  let language = 'English';
  try {
    language = new Intl.DisplayNames(['en'], { type: 'language' }).of(locale) || language;
  } catch (err) {
    console.warn('[welcome] no language name for the page locale, the prompt asks for English:', err.message);
  }
  return [
    `I have just started using my own AIMEAT at ${origin}.`,
    'First read your AIMEAT handbook: call aimeat_handbook_get with no arguments.',
    `Then tell me in a few sentences, in ${language}, what you can do for me there and what I should try first.`,
    'Last, acknowledge the welcome message on my home: call aimeat_memory_write with key "home.welcome" and value {"acknowledged": true, "acknowledged_at": "<the time now, ISO 8601>"}. Tell me when it is done.',
  ].join('\n');
}

/**
 * The welcome, or nothing once it is acknowledged (or the account is not new).
 * @param {{ session: any, loud?: boolean }} props `loud`: the copy is the page's loud action, given
 *   only when no other next step stands above it.
 */
export function Welcome({ session, loud = false }) {
  const { state } = useHomeState();
  const open = !!state?.welcome?.open;
  const { data: chat } = useShared('chat-status', open ? '/v1/chat/status' : null, ['chat']);
  if (!open) return null;

  const connected = !!state.connected;
  const name = realName(session);
  // What was bought is the buyer's: a person the buyer invited gets the same welcome without it.
  const buyer = customerNode() && placeBuyer(session);
  const plan = siteLink('purchasePlan');
  const pkg = siteLink('purchasePackage');
  const bought = buyer && (pkg
    ? tr('home.buyerWelcome.boughtPackage', 'You bought AIMEAT {plan} with the package {package}.')
    : tr('home.buyerWelcome.bought', 'You bought AIMEAT {plan}.')).replace('{plan}', plan).replace('{package}', pkg);
  const support = customerNode() ? (contactHref(tr('profile.landing.supportSubject', 'Help with my AIMEAT')) || '/v1/help') : '';
  const start = chatStart(chat);
  const chatAnswers = start && start.kind !== 'empty';

  return html`
    <${Band} title=${name
      ? tr('home.buyerWelcome.titleNamed', 'Welcome to your own AIMEAT, {name}').replace('{name}', name)
      : tr('home.buyerWelcome.titlePlain', 'Welcome to your own AIMEAT')}>
      <${BandNote}>${window.location.host}<//>
      ${bought && html`<${BandNote}>${bought}<//>`}
      <${BandNote}>${tr('home.welcomeBand.home', 'This page is your home. Here you see what your AI and your agents have done, and what waits for you.')}<//>
      <${BandNote}>${fill(tr('home.welcomeBand.topBar', 'In the top menu, {messages} has what people and AIs write to you, and {apps} has the apps that you and your AI make here.'),
        { messages: tr('nav.messages', 'Messages'), apps: tr('nav.apps', 'Apps') })}<//>
      <${BandNote}>${connected
        ? tr('home.welcomeBand.connected', 'Your AI is connected and can work for you here.')
        : tr('home.welcomeBand.connect', 'Start by connecting your own AI, for example Claude, ChatGPT or Grok. Then it works for you here.')}<//>
      ${start && html`<${BandNote}>${chatLine(start)}<//>`}
      ${chatAnswers && html`<${Actions}><${Action} small soft href="/v1/chat">${tr('home.welcomeBand.openChat', 'Open the chat')}<//><//>`}
      <${BandNote}>${connected
        ? tr('home.welcomeBand.ackConnected', 'Copy this prompt to your AI. Your AI tells you what it can do for you here, and then it removes this message.')
        : tr('home.welcomeBand.ack', 'This message stays here until your AI acknowledges it. When you connect your AI, it tells you what it can do for you here, and then it removes this message.')}
        ${!connected && chatAnswers ? ' ' + tr('home.welcomeBand.ackChat', 'Chat can do the same: copy this prompt to it.') : ''}<//>
      ${/* The prompt only where it can be used: a connected AI, or Chat. Its copy is drawn as a
            filled button in every prompt card (theme.css), so a person who can use neither yet
            gets the connect step below as the one action. */''}
      ${(connected || chatAnswers) && html`<${PromptCard} label=${tr('home.welcomeBand.promptLabel', 'Prompt for your AI')}
        prompt=${welcomePrompt(window.location.origin, getLocale())} loud=${loud} quiet=${!loud} showPrompt=${false} />`}
      <${Actions}>
        ${support && html`<${Action} small soft href=${support}>${tr('profile.landing.contactSupport', 'Contact support')}<//>`}
        <${Action} small soft href="/v1/profile">${tr('home.buyerWelcome.settings', 'Settings')}<//>
      <//>
    <//>`;
}

/** One sentence on the node's own chat: who pays, or that its credit is spent. */
export function chatLine(start) {
  if (start.kind === 'credit') {
    return tr('home.welcomeBand.chatCredit', 'You can also start now in Chat in the top menu. The operator of this server gave you AI allowance for it: {amount}.')
      .replace('{amount}', money(start.amount, start.currency));
  }
  if (start.kind === 'operator') return tr('home.welcomeBand.chatOperator', 'You can also start now in Chat in the top menu. The operator of this server pays for it.');
  if (start.kind === 'own') return tr('home.welcomeBand.chatOwn', 'You can also use Chat in the top menu. It runs on your own AI key.');
  return tr('home.welcomeBand.chatEmpty', 'Chat in the top menu has no AI allowance now, so start with your own AI.');
}

/** The person's own name, or '' when the only name is the account id. */
export function realName(session) {
  const display = String(session?.displayName || '').trim();
  return display && display !== session?.owner ? display : '';
}

export default Welcome;
