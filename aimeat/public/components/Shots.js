/**
 * @file public/components/Shots.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pictures of pages side by side, each with its caption: a page's screenshot in the
 *   Object box's frame, cut to its top, with a bold caption and a typewriter line under it; where a
 *   page has no picture, a grey place that says so in the picture's stead. Two to a row, one on a
 *   narrow screen. The fastest way to tell a copy from a coincidence is to look at the two pages
 *   (the admin Applications page's copy scan: the original beside the suspected copy). A page passes
 *   the pictures as data; it never writes a class. The look is css/components/shots.css.
 *
 *   Shots({ items }): items = [{ key, src, alt, none, caption, sub }]; a falsy item is left out.
 *   - src: the picture's address (loaded lazily); without it the place shows `none`, the words
 *     that say there is no picture.
 *   - caption: the words under the picture (what it is: "the original"); sub: the typewriter line
 *     under them (whose page it is).
 *
 *   `large` (added for Get apps): each picture whole, not cut, up to 560px tall, a door to itself in a
 *   new tab, loaded through js/session-src.js; an item with `wide` (a computer's screen) takes the
 *   whole row and a phone's picture one place of it, and on a narrow screen each takes the whole row.
 * @structure Shots({ items, large })
 * @usage html`<${Shots} items=${[{ key: 'a', src: a.screenshot_url, none: x('noShot'), caption: x('original'), sub: 'app · alice' }]} />`
 * @version-history
 *   v1.1.0 — 2026-12-04 — `large`: the pictures whole, phone and computer side by side (Get apps' app
 *     page); additive, shots.css .shots--large.
 *   v1.0.0 — 2026-09-27 — Initial: the admin Applications page's picture pair (apps-tab.scan.js Shot,
 *     admin-apps.css .adm-ap-pair, .adm-ap-shot*) as a component with its own sheet (page group G5).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { useSessionSrc } from '/js/session-src.js';

const html = htm.bind(h);

/**
 * One picture of the large row: the whole picture, a door to itself in a new tab; the grey place with
 * `none` while it loads nowhere.
 * @param {{ src?: string, alt?: string, none?: any }} p
 */
function LargePicture({ src, alt = '', none }) {
  const [failed, setFailed] = useState(false);
  // On a signed-in-only node an <img> of the API carries no session, so it is fetched with one.
  const pic = useSessionSrc(src);
  if (!pic.src || failed || pic.failed) return html`<span class="shot-none">${none}</span>`;
  return html`<a class="shot-door" href=${src} target="_blank" rel="noopener">
    <img class="shot-picture" src=${pic.src} alt=${alt} loading="lazy" onError=${() => setFailed(true)} />
  </a>`;
}

/** @param {{ items: Array<{ key?: any, src?: string, alt?: string, none?: any, caption?: any, sub?: any, wide?: boolean }|null|false>, large?: boolean }} props */
export function Shots({ items = [], large }) {
  const list = /** @type {Array<{ key?: any, src?: string, alt?: string, none?: any, caption?: any, sub?: any, wide?: boolean }>} */ ((items || []).filter(Boolean));
  if (large) {
    return html`<div class="shots shots--large">
      ${list.map((s, i) => html`
        <span class=${s.wide ? 'shot shot--wide' : 'shot'} key=${s.key ?? i}>
          <${LargePicture} key=${s.src || ''} src=${s.src} alt=${s.alt} none=${s.none} />
          ${s.caption ? html`<span class="shot-caption">${s.caption}</span>` : null}
        </span>`)}
    </div>`;
  }
  return html`<div class="shots">
    ${list.map((s, i) => html`
      <span class="shot" key=${s.key ?? i}>
        ${s.src
          ? html`<img class="shot-picture" src=${s.src} alt=${s.alt || ''} loading="lazy" />`
          : html`<span class="shot-none">${s.none}</span>`}
        <span class="shot-caption">
          ${s.caption}
          ${s.sub !== undefined && s.sub !== null && s.sub !== '' ? html`<span class="shot-sub">${s.sub}</span>` : null}
        </span>
      </span>`)}
  </div>`;
}

export default Shots;
