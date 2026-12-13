/**
 * @file public/views/owner-start.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The front page of a node the store sold, until its owner puts a page of their own
 *   there: the place's name (or "Oma AIMEAT"), a sign-in by email link, and, for the buyer, where the
 *   site's content is changed. It replaces the public demo front page (the demo texts, the store's call
 *   to buy, the developer slides) on such a node, because a buyer opening their own address met an
 *   advert for the thing they had just bought (Jouni, v27 P3, 2026-10-31).
 *
 *   WHEN IT SHOWS. landing.js renders it on a customer's node (site.js customerNode(): the store set
 *   site.purchase_plan) while the portal layout is the built-in one. The owner's own page replaces it
 *   in two ways the node already has: an own HTML page (POST /v1/site/template) is served before the
 *   SPA at all, and a saved portal layout (PUT /v1/site/layout/portal, the admin's Front page tab)
 *   makes the layout's source `stored`, and then landing.js renders that layout instead.
 *
 *   THE SIGN-IN IS THE EMAIL LINK. POST /v1/ghii/magic-link answers the same whether the address has
 *   an account or not, so this page says the same either way. The link lands on the Home.
 *
 *   Composed from library components (Band, BandNote, NamedRow, TextField, Action, Loud, Actions);
 *   its own sheet sets only the page width (css/views/owner-start.css).
 * @structure OwnerStart({ navigate })
 * @usage html`<${OwnerStart} navigate=${navigate} />` (landing.js)
 * @version-history
 *   v1.5.0 — 2026-12-13 — Without the place's name the title is a neutral "Oma AIMEAT", with no address:
 *     the server names the place to its members, and to others only when the place is public. The row
 *     about changing this page and its admin address show to the buyer alone (home/place-buyer.js); a
 *     person the buyer invited has no admin rights here (Jouni, 2026-12-13).
 *   v1.4.0 — 2026-12-13 — The title names the place by its own name when the sale set one up (GET
 *     /v1/site/header-nav place_name), and the sign-in line fits anyone with an account here, the
 *     people the buyer invited too.
 *   v1.3.0 — 2026-11-01 — The title reads "Tämä on <osoite> – oma AIMEAT", and signed out the top bar's
 *     sign-in button is hidden while the page's own form shows (Jouni's review, K65-4).
 *   v1.2.0 — 2026-11-01 — The admin address and "visitors see this page" show only to a signed-in
 *     person; a visitor signed out sees the sign-in and nothing about running the site (Jouni, K65-4).
 *   v1.1.0 — 2026-10-31 — The page says what AIMEAT is, what happens after sign-in and how long the
 *     link takes, and that visitors see it until the owner publishes a front page (Jouni's "teach
 *     during use", relayed 2026-10-31 13.58).
 *   v1.0.0 — 2026-10-31 — Initial (Jouni v27 P3).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { Band, BandNote } from '/components/Band.js';
import { NamedRow } from '/components/NamedRow.js';
import { TextField } from '/components/TextField.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { getSession } from '/js/services/auth.js';
import { placeBuyer } from './home/place-buyer.js';

/** True when this browser holds a session for the node. */
function signedIn() {
  try {
    return !!JSON.parse(localStorage.getItem('aimeat_session') || 'null')?.jwt;
  } catch (err) {
    // An unreadable session reads as signed out, which is what it is.
    swallowed('owner-start: session', err);
    return false;
  }
}

export function OwnerStart({ navigate }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState('idle'); // idle | sending | sent | failed
  const [inside, setInside] = useState(signedIn());
  // The place's own name (GET /v1/site/header-nav place_name), when the sale set one up.
  const [place, setPlace] = useState('');

  useEffect(() => {
    let off = false;
    apiGet('/v1/site/header-nav')
      .then((d) => { if (!off && d?.ok && typeof d.data?.place_name === 'string') setPlace(d.data.place_name); })
      .catch((err) => swallowed('owner-start: place name', err));
    return () => { off = true; };
  }, [inside]);

  useEffect(() => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/css/views/owner-start.css';
    document.head.appendChild(css);
    const onAuth = () => setInside(signedIn());
    window.addEventListener('aimeat-auth-change', onAuth);
    return () => { css.remove(); window.removeEventListener('aimeat-auth-change', onAuth); };
  }, []);

  // While the page's own sign-in form shows, the top bar's sign-in button is not drawn beside it.
  useEffect(() => {
    document.documentElement.classList.toggle('owner-start-signin', !inside);
    return () => document.documentElement.classList.remove('owner-start-signin');
  }, [inside]);

  const admin = `${window.location.origin}/v1/admin?tab=portal`;
  // Changing this page is the buyer's: a person the buyer invited has no admin rights here.
  const buyer = inside && placeBuyer(getSession());

  const send = async () => {
    const address = email.trim();
    if (!address || state === 'sending') return;
    setState('sending');
    const r = await apiPost('/v1/ghii/magic-link', { email: address, redirect: '/v1/home' });
    setState(r?.ok ? 'sent' : 'failed');
  };

  return html`
    <div class="owner-start">
      <${Band} title=${place ? t('siteStart.titlePlace', { name: place }) : t('siteStart.title')}>
        <${BandNote}>${t('siteStart.intro')}<//>
        ${inside
          ? html`
            <${BandNote}>${t('siteStart.signedInNote')}<//>
            <${Actions}>
              <${Loud} onClick=${() => navigate?.('/v1/home')}>${t('siteStart.openHome')}<//>
            <//>`
          : html`
            <${BandNote}>${t('siteStart.signInNote')}<//>
            <${NamedRow} stack label=${t('siteStart.signInLabel')}>
              <${TextField}
                label=${t('siteStart.emailField')}
                type="email" autoComplete="email" inputMode="email"
                value=${email} onInput=${setEmail} onEnter=${send}
                disabled=${state === 'sending' || state === 'sent'}
                actions=${html`<${Loud} control onClick=${send} disabled=${state === 'sending' || state === 'sent' || !email.trim()}>${t('siteStart.sendLink')}<//>`} />
            <//>
            ${state === 'sent' && html`<${BandNote}>${t('siteStart.linkSent')}<//>`}
            ${state === 'failed' && html`<${BandNote}>${t('siteStart.linkFailed')}<//>`}
            <${BandNote}>${t('siteStart.next')}<//>`}

        ${buyer && html`
          <${NamedRow} stack label=${t('siteStart.contentLabel')}>
            <p class="owner-start-line">${t('siteStart.contentNote')}</p>
            <${Actions}>
              <${Action} small href=${admin}>${admin}<//>
            <//>
          <//>`}
      <//>
    </div>`;
}

export default OwnerStart;
