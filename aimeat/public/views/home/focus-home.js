/**
 * @file public/views/home/focus-home.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The new view of the home, for an account whose `view.active` is `focus` (GET
 *   /v1/home/state; src/services/home-record/view.ts). The current view (index.js) is unchanged beside it,
 *   and both read the same data.
 *
 *   TWO PAGES. A new person gets the starting page: a greeting, one card with two steps
 *   (start-card.js), and what waits for them when something does. Everyone else gets the home,
 *   which keeps the current home's look: the nameplate, numbered sections that close and move, and the
 *   contents rail (index.js). What differs is the order it starts with (focusLayout), the finished work
 *   with what each result says (away-results.js), and one suggestion after those sections. The layout is
 *   the operator's, so a section they added or took away is the same in both views.
 *
 *   WHEN THE STARTING PAGE SHOWS (`isStarting`): the profile is not made, and either no AI is
 *   connected or the account is new, and the person has not gone past it (`startSkipped` in their
 *   home.prefs). A person who went past it gets it back from the suggestion on the home.
 * @structure isStarting(state, prefs) · FocusStart · FocusHome
 * @usage html`<${FocusHome} state=${state} journey=${journey} prefs=${prefs} … />` (index.js)
 * @version-history
 *   2026-12-29 — The starting page gives "Waiting for you" the page's toast (security review portion 90).
 *   v1.0.0 — 2026-12-26 — Initial (the new view, first batch).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { useShared } from '/js/shared-read.js';
import { FOCUS_FIRST, focusLayout } from './home-order.js';
import { PageIntro } from '/components/PageIntro.js';
import { Box } from '/components/Box.js';
import { Action, Actions } from '/components/Action.js';
import { WaitingBand } from '/views/shared/waiting-band.js';
import { WAITING_DOMAINS, waitingKey, waitingPath } from '/js/waiting-data.js';
import NewsBand from '/views/home/news-band.js';
import { AccountEmailLine } from '../shared/account-email.js';
import { BuildWithYou } from './build-with-you.js';
import { MadeForYouOffer } from './made-for-you.js';
import { StartCard } from './start-card.js';
import { WishTask } from './wish-task.js';
import { realName, welcomePrompt } from './welcome.js';

/** Whether this account still sees the two starting steps. */
export function isStarting(state, prefs) {
  if (!state || state.mat?.done || prefs?.startSkipped) return false;
  return !state.connected || !!state.welcome?.newAccount;
}

/** What waits for a person who is starting: nothing while nothing waits, and the start card has the loud action. */
function Waiting({ navigate, showToast }) {
  const { data } = useShared(waitingKey(), waitingPath(), WAITING_DOMAINS);
  if (!data || !(Number(data.total) > 0 || Number(data.by_kind?.unread) > 0)) return null;
  return html`<${WaitingBand} data=${data} navigate=${navigate} showToast=${showToast} stacked quiet />`;
}

/** The starting page of a new person. */
export function FocusStart({ session, state, journey, navigate, showToast, openSettings, writePrefs }) {
  const name = realName(session);
  return html`
    <${PageIntro} title=${name ? t('homeStart.welcomeNamed', { name }) : t('homeStart.welcome')} sub=${t('homeStart.welcomeSub')} />
    <${WishTask} connected=${!!state.connected} journey=${journey} startsBelow />
    <${StartCard} state=${state} journey=${journey} />
    <${Waiting} navigate=${navigate} showToast=${showToast} />
    <${Actions} apart>
      <${Action} control onClick=${openSettings}>${t('home.settings.open')}<//>
      <${Action} control onClick=${() => writePrefs({ startSkipped: true })}>${t('homeStart.skip')}<//>
    <//>
    <${AccountEmailLine} />`;
}

/**
 * One suggestion, the first of these that applies: the starting steps when the person went past them
 * (their message also acknowledges the welcome), the welcome their AI has not acknowledged. The open
 * stages of getting started have their own section on the page, so they are not repeated here.
 */
function NextSuggestion({ state, prefs, writePrefs }) {
  if (isStarting(state, { ...prefs, startSkipped: false })) {
    return html`<${Box} beside name=${t('homeFocus.next', { what: t('homeStart.title') })}
      doors=${html`<${Action} control onClick=${() => writePrefs({ startSkipped: false })}>${t('homeFocus.open')}<//>`}>
      ${t('homeStart.lead')}
    <//>`;
  }
  if (state.welcome?.open && state.connected) {
    return html`<${Box} beside name=${t('homeFocus.welcomeTitle')}
      doors=${html`<${Action} control copy=${welcomePrompt(window.location.origin, getLocale())} copiedLabel=${t('common.copied')}>${t('homeStart.copyMessage')}<//>`}>
      ${t('homeFocus.welcomeLine')}
    <//>`;
  }
  return null;
}

/**
 * The home of a person who is past the starting steps. `Renderer` is SurfaceRenderer, handed in by the
 * page (../home.js), because views/surface/ draws blocks of this folder.
 */
export function FocusHome({ Renderer, session, state, journey, prefs, writePrefs, surface, ctx, fold, visit, navigate }) {
  return html`
    <${WishTask} connected=${!!state.connected} journey=${journey} />
    <${Renderer}
      layout=${focusLayout(surface.layout)}
      freeform=${surface.freeform}
      freeformProvenance=${surface.freeformProvenance}
      ctx=${{ ...ctx, focusView: true }}
      locale=${getLocale()}
      placeholders=${true}
      lead=${html`
        <${NextSuggestion} key="next" state=${state} prefs=${prefs} writePrefs=${writePrefs} />
        <${MadeForYouOffer} key="made" visit=${visit} />`}
      leadAfter=${FOCUS_FIRST}
      fold=${fold} />
    <${BuildWithYou} />
    <${NewsBand} key="news" session=${session} navigate=${navigate} />`;
}

export default FocusHome;
