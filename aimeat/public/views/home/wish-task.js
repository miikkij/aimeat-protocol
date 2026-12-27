/**
 * @file public/views/home/wish-task.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The wish a person typed on the front page, as the first task on their home. It shows
 *   only while a wish waits in this tab (js/wish-rail.js), which happens when the chat could not take
 *   it: on a node whose chat cannot answer, the front page sends a signed-in person with a wish here
 *   instead of to the chat (decided 2026-11-28, Jouni).
 *
 *   The card is the home's one next step while a wish waits, with one loud action: before the AI is
 *   connected, connecting it (the same place as the getting-started path, journey-steps.js); after,
 *   copying the message. The message is the one the new entry (/v1/goal-start) composes from what a
 *   person wants (composeMessage), so the AI first names the capabilities it needs and starts only
 *   when the person says so. Nothing is made from the wish here: it is shown, and the person copies
 *   the message or removes the wish, with the control beside the wish itself.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure useWaitingWish() · WishTask({ connected, journey })
 * @usage html`<${WishTask} connected=${connected} journey=${journey} />`   // views/home.js
 * @version-history
 *   v1.2.0 — 2026-12-26 — `startsBelow`: over the new home's start card, which connects the AI, the
 *     card points to it and has no connect button of its own.
 *   v1.1.0 — 2026-11-28 — Usability review of the new person's home: one next step with one loud
 *     action (connect, then copy the message) in place of a two-step list whose first step repeated its
 *     own heading as a link and ended in an arrow that was no link; "Remove the wish" stands beside the
 *     quoted wish (it read as removing the account where it stood); useWaitingWish() lets the home keep
 *     the journey's next step out of the way while the wish waits.
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { readWish, clearWish } from '/js/wish-rail.js';
import { Band, BandNote } from '/components/Band.js';
import { NamedValue } from '/components/NamedValue.js';
import { Loud, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { PromptCard } from '/components/PromptCard.js';
import { composeMessage } from '/views/goal-start.js';
import { stepHref } from '/js/journey-steps.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
/** sessionStorage, or null where the browser refuses it. */
const tabStore = () => { try { return window.sessionStorage; } catch (err) { swallowed('home: wish storage', err); return null; } };
/** Said on the window when the wish is removed, so every reader on the page follows. */
const WISH_EVENT = 'aimeat-wish-change';

/**
 * The wish waiting in this tab and the way to remove it, kept in step across the page's readers.
 * @returns {[string, () => void]}
 */
export function useWaitingWish() {
  const [wish, setWish] = useState(() => readWish(tabStore()));
  useEffect(() => {
    const follow = () => setWish(readWish(tabStore()));
    window.addEventListener(WISH_EVENT, follow);
    return () => window.removeEventListener(WISH_EVENT, follow);
  }, []);
  const remove = () => {
    clearWish(tabStore());
    setWish('');
    window.dispatchEvent(new CustomEvent(WISH_EVENT));
  };
  return [wish, remove];
}

/**
 * The waiting wish and its one next step, or nothing when no wish waits.
 * `startsBelow`: the page's start card under it connects the AI, so this card points there and draws
 * no connect button of its own.
 * @param {{ connected: boolean, journey?: any, startsBelow?: boolean }} props
 */
export function WishTask({ connected, journey, startsBelow = false }) {
  const [wish, remove] = useWaitingWish();
  if (!wish) return null;
  // The same test the new entry uses: with a profile, the message tells the AI to read it.
  const profile = journey?.profile ?? null;
  const hasProfile = !!profile && Object.values(profile).some((v) => typeof v === 'string' && v.trim());

  return html`
    <${Band} title=${tr('home.wishTask.title', 'What you want done')}>
      <${NamedValue} label=${tr('home.wishTask.wrote', 'Text of the wish')} value=${'"' + wish + '"'}
        renameLabel=${tr('home.wishTask.removeWish', 'Remove the wish')} onRename=${remove} />
      <${BandNote}>${tr('home.wishTask.lead', 'You wrote this on the front page. Your own AI does it for you: nothing starts until you give it the message below.')}<//>
      ${connected
        ? html`
          <${Note} kind="hint">${tr('home.wishTask.giveLine', 'Copy the message and paste it into the chat of your connected AI.')}<//>
          <${PromptCard} loud label=${t('goalStart.messageLabel')} prompt=${composeMessage('solo', wish, '', hasProfile)} />
          <${Note} kind="hint">${t('goalStart.after')}<//>`
        : startsBelow ? html`<${Note} kind="hint">${t('homeStart.wishBelow')}<//>`
        : html`
          <${Note} kind="hint">${tr('home.wishTask.connectFirst', 'First connect the AI you already use. Then this card gives you the message for it.')}<//>
          <${Actions}><${Loud} href=${stepHref('connect')}>${t('common.connectAiCta')}<//><//>`}
    <//>`;
}

export default WishTask;
