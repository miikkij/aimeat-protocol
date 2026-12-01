/**
 * @file public/js/look-sample.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sets the look, the theme and the title of /look-sample.html from its hash
 *   (#look=<id>&theme=light|dark&title=<words>), which components/LookSample.js writes, and sets them
 *   again when the hash changes: a frame whose address differs only in the hash is not reloaded, so a
 *   theme switch on the parent page reaches the sample only this way. A look id is held to the form
 *   the look registry uses; the title is set as text. The page is laid out at one design width
 *   (look-sample-page.css) and scaled to the frame's width.
 * @version-history
 *   v1.1.0 — 2026-12-01 — Scales the page from its design width to the frame; applies a changed hash
 *     (wish-sovelluksen-rakenne-ulkoasun-yte-n-ytt-ulkoasun-oman-luontee).
 *   v1.0.0 — 2026-10-29 — Initial (wish-sovelluksen-rakenne-ja-tila-sivu-luonnoksesta-asti-josta-voi).
 */
(function () {
  var root = document.documentElement;
  var DESIGN_WIDTH = 480;

  function apply() {
    var p = new URLSearchParams(location.hash.slice(1));
    var look = p.get('look') || '';
    if (/^[a-z0-9][a-z0-9-]{0,40}$/.test(look)) root.setAttribute('data-ak-look', look);
    else root.removeAttribute('data-ak-look');
    root.setAttribute('data-theme', p.get('theme') === 'dark' ? 'dark' : 'light');
    var title = (p.get('title') || '').trim();
    var el = document.getElementById('ls-title');
    if (el) el.textContent = title ? title.slice(0, 40) : 'Aa';
  }

  // A narrow card shows the same page smaller, never a page squeezed into another shape; a sample in a
  // set of four is about 120px wide, so the scale goes down to a fifth.
  function fit() { root.style.zoom = String(Math.max(0.2, Math.min(1.5, innerWidth / DESIGN_WIDTH))); }

  apply();
  fit();
  addEventListener('hashchange', apply);
  addEventListener('resize', fit);
})();
