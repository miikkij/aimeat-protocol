/**
 * @file public/views/home/wish-task.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The wish a person typed on the front page, as the first task on their home. It shows
 *   only while a wish waits in this tab (js/wish-rail.js), which happens when the chat could not take
 *   it: on a node whose chat cannot answer, the front page sends a signed-in person with a wish here
 *   instead of to the chat (decided 2026-11-28, Jouni).
 *
 *   Two steps, the ones the home already has for any task: connect your own AI (the same step and
 *   place as the getting-started path, journey-steps.js), then give it the message. The message is
 *   the one the new entry (/v1/goal-start) composes from what a person wants (composeMessage), so the
 *   AI first names the capabilities it needs and starts only when the person says so. Nothing is made
 *   from the wish here: it is shown, and the person copies the message or removes the wish.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure WishTask({ connected, journey })
 * @usage html`<${WishTask} connected=${connected} journey=${journey} />`   // views/home/index.js
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { readWish, clearWish } from '/js/wish-rail.js';
import { Band, BandNote } from '/components/Band.js';
import { NamedRow } from '/components/NamedRow.js';
import { IndexList, IndexStep } from '/components/NumberedIndex.js';
import { Action, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { PromptCard } from '/components/PromptCard.js';
import { composeMessage } from '/views/goal-start.js';
import { stepHref } from './journey-steps.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
/** sessionStorage, or null where the browser refuses it. */
const tabStore = () => { try { return window.sessionStorage; } catch (err) { swallowed('home: wish storage', err); return null; } };

/**
 * The waiting wish and its two steps, or nothing when no wish waits.
 * @param {{ connected: boolean, journey?: any }} props
 */
export function WishTask({ connected, journey }) {
  const [wish, setWish] = useState(() => readWish(tabStore()));
  if (!wish) return null;
  // The same test the new entry uses: with a profile, the message tells the AI to read it.
  const profile = journey?.profile ?? null;
  const hasProfile = !!profile && Object.values(profile).some((v) => typeof v === 'string' && v.trim());
  const remove = () => { clearWish(tabStore()); setWish(''); };

  return html`
    <${Band} title=${tr('home.wishTask.title', 'What you want done')}>
      <${Note} kind="quiet">"${wish}"<//>
      <${BandNote}>${tr('home.wishTask.lead', 'You wrote this on the front page. Your own AI does it for you: nothing starts until you give it the message below.')}<//>
      <${NamedRow} stack label=${tr('home.buyerWelcome.stepsLabel', 'Two steps')}>
        <${IndexList} steps>
          <${IndexStep} line=${connected ? tr('home.wishTask.connected', 'Your AI is connected.') : t('homeJourney.stepConnectDesc')}>
            ${t('homeJourney.stepConnect')}
            ${!connected && html`<${Actions}><${Action} small href=${stepHref('connect')}>${t('homeJourney.stepConnect')} →<//><//>`}
          <//>
          ${connected
            ? html`<${IndexStep} line=${tr('home.wishTask.giveLine', 'Copy the message and paste it into the chat of your connected AI.')}>
                ${tr('home.wishTask.give', 'Give it to your AI')}
                <${PromptCard} label=${t('goalStart.messageLabel')} prompt=${composeMessage('solo', wish, '', hasProfile)} />
                <${Note} kind="hint">${t('goalStart.after')}<//>
              <//>`
            : html`<${IndexStep} locked line=${tr('home.buyerWelcome.step2Waits', 'This opens when your AI is connected.')}>
                ${tr('home.wishTask.give', 'Give it to your AI')}
              <//>`}
        <//>
      <//>
      <${Actions}><${Action} small soft onClick=${remove}>${tr('home.wishTask.remove', 'Remove this')}<//><//>
    <//>`;
}

export default WishTask;
