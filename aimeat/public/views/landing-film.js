/**
 * @file landing-film.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The product film on the front page: 40 seconds of the real product (Get apps, an
 *   installed business package, an app with its own data, an agent your AI proposes and you approve,
 *   who sees what, an app your AI builds, shared places). It replaced the showroom picture in the
 *   hero, so the first thing a visitor sees moving is the product itself (Jouni, 2026-12-13).
 *
 *   THE SOUND IS OFF UNTIL THE VISITOR TURNS IT ON. The film has music; the element starts muted and
 *   does not play on its own, and its own controls carry the play button and the sound.
 *
 *   THE MUSIC IS CC BY 4.0, so the credit stands under the film wherever it is shown: "Machinery of
 *   the Stars" by Scott Buckley (www.scottbuckley.com.au). The film and its poster are served from
 *   /img/frontdemo/, so a node shows it with nothing to configure.
 * @structure HeroFilm
 * @usage import { HeroFilm } from '/views/landing-film.js';
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: the film aimeat.io shows on its own front page, in place of the
 *     ribbon-cutting picture in both heroes (Hero2 and ShowroomHero).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';

// t() echoes the key when a translation is missing — fall back to readable English.
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/** The product film with its music credit. Muted, with the browser's own controls. */
export function HeroFilm() {
  return html`
    <figure class="ld-sh-film">
      <video class="ld-sh-picture-img ld-sh-film-video" src="/img/frontdemo/productfilm-720.mp4"
        poster="/img/frontdemo/productfilm-poster-720.jpg" width="720" height="720"
        controls muted playsinline preload="metadata"
        aria-label=${tr('landing.filmLabel', 'AIMEAT product film, 40 seconds')}></video>
      <figcaption class="ld-sh-film-credit">
        ${tr('landing.filmCredit', 'Music: Machinery of the Stars by Scott Buckley, CC BY 4.0.')}
        ${' '}<a href="https://www.scottbuckley.com.au/" target="_blank" rel="noopener">www.scottbuckley.com.au</a>
      </figcaption>
    </figure>`;
}
