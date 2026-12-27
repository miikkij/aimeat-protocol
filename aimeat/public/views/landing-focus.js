/**
 * @file landing-focus.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The new front page (site.front_page_view `focus`), for a visitor from a company who
 *   has never heard of AIMEAT: what they get in one heading and one text, making an account and
 *   seeing the examples, three examples, a sentence to ask their own AI, and what they need. Under
 *   them the wish field, the film, an AIMEAT of one's own (when this node has a store) and the page
 *   with everything else (/v1/all, landing-all.js).
 *
 *   Built from the shared components with data; the film is the one the classic page shows. What the
 *   wish does is landing-doors.js sendWish, the same as on the classic page, and landing.js moves a
 *   person on after a sign-in under both front pages.
 *
 *   The sentence for one's own AI names the address this page is read at, so it is true on every node.
 * @structure default export FocusFront({ navigate, signedIn })
 * @usage html`<${FocusFront} navigate=${navigate} signedIn=${!!session} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { siteLink, storeHref, storeOpensSoon, storeSoonCode } from '/js/site.js';
import { showLoginModal } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { Section } from '/components/Section.js';
import { Box } from '/components/Box.js';
import { Note } from '/components/Note.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { TextField } from '/components/TextField.js';
import { OwnAimeat } from '/components/OwnAimeat.js';
import { scrollToSection } from '/components/Rail.js';
import { sendWish } from './landing-doors.js';
import { HeroFilm } from './landing-film.js';
import { ExampleCards } from './landing-focus-examples.js';

const EXAMPLES_ID = 'front-examples';

/**
 * The sign-in dialog on its "make an account" side. The auth library loads beside the page, so a
 * press that comes before it is tried again for two seconds.
 */
function openRegister(tries = 8) {
  const opened = showLoginModal({ tab: 'register', onLogin: () => window.dispatchEvent(new Event('aimeat-auth-change')) });
  if (!opened && tries > 0) setTimeout(() => openRegister(tries - 1), 250);
}

/** A wish that came in the address (?wish=) stands in the field, as on the classic page. */
function wishFromUrl() {
  try { return new URLSearchParams(window.location.search).get('wish')?.trim() || ''; }
  catch (err) { swallowed('landing-focus: url wish', err); return ''; }
}

export default function FocusFront({ navigate, signedIn }) {
  const [wish, setWish] = useState(wishFromUrl);
  const examplesAt = siteLink('learn');
  const send = () => sendWish(wish, navigate);
  const ask = t('frontPage.askSentence', { address: window.location.host || 'aimeat.io' });
  return html`
    <${PageFrame}>
      <${PageIntro} title=${t('frontPage.title')} sub=${t('frontPage.lead')} />
      <${Actions}>
        ${signedIn
          ? html`<${Loud} onClick=${() => navigate('/v1/home')}>${t('siteStart.openHome')}<//>`
          : html`<${Loud} onClick=${() => openRegister()}>${t('frontPage.create')}<//>`}
        ${examplesAt
          ? html`<${Action} control href=${examplesAt} newTab>${t('frontPage.seeExamples')}<//>`
          : html`<${Action} control onClick=${() => scrollToSection(EXAMPLES_ID)}>${t('frontPage.seeExamples')}<//>`}
      <//>

      <${Section} id=${EXAMPLES_ID} plain first>
        <${ExampleCards} />
        <${Box} name=${t('frontPage.askTitle')} beside
          doors=${html`<${Action} control copy=${ask}>${t('frontPage.copy')}<//>`}>
          <${Note} kind="lead">${ask}<//>
        <//>
        <${Note}>${t('frontPage.needs')}<//>
      <//>

      <${Section} title=${t('landing2.wishPh')}>
        <${TextField} value=${wish} onInput=${setWish} onEnter=${send} maxLength=${500}
          placeholder=${t('frontPage.wishExample')} ariaLabel=${t('landing2.wishPh')}
          actions=${html`<${Action} control onClick=${send}>${t('frontPage.wishSend')}<//>`} />
        <${Note}>${signedIn ? t('frontPage.wishNoteSignedIn') : t('frontPage.wishNote')}<//>
      <//>

      <${Section} title=${t('frontPage.filmTitle')}>
        <${HeroFilm} />
      <//>

      ${storeHref() ? html`
        <${OwnAimeat} href=${storeHref()} soon=${storeOpensSoon()} code=${storeSoonCode()}
          label=${t('footer.store')} title=${t('frontPage.ownTitle')} text=${t('frontPage.ownText')}
          cta=${t('frontPage.ownCta')} />` : ''}

      <${Section} title=${t('frontPage.allTitle')}>
        <${Note} kind="lead">${t('frontPage.allText')}<//>
        <${Actions}><${Action} control href="/v1/all">${t('frontPage.allOpen')}<//><//>
      <//>
    <//>`;
}
