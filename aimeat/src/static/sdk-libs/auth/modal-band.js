/**
 * @file auth/modal-band.js
 * @description The vertical band at the left of the sign-in dialog that names the server a person
 *   signs in to: DEMO on a demo server, STORE on the store, the organisation's name on its own server.
 *   The operator sets the word and the colour (auth.sign_in_band, auth.sign_in_band_color, carried in
 *   the auth prelude as SIGN_IN_BAND); with no word there is no band and the dialog is drawn as before.
 *
 *   The letters stand one under the other, upright, one line each, and their size follows the band's
 *   height: the band is a size container and the word's font size is the height divided by the
 *   number of letters, held under the band's width. A long name gets smaller letters, a short one large ones.
 *   On a phone the band lies across the top of the dialog with the word on one line.
 *
 *   The three colours are fixed values and not page tokens: the band says which server this is, so an
 *   app's palette must not repaint it. Each pair passes the 3:1 contrast large text needs.
 * @structure bandOpenHtml(anim) · bandCloseHtml() · bandCss() · bandLetters(text)
 * @usage import { bandOpenHtml, bandCloseHtml, bandCss } from './modal-band.js';
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { SIGN_IN_BAND } from './config.js';
import { escHtml } from './theme.js';

var ink = 'var(--aimeat-ink)';
var wordmark = "var(--font-wordmark,'Archivo Black','Archivo',system-ui,sans-serif)";

/** The band's colour pairs: background, letters. */
var COLORS = {
  black: ['#1A1A2E', '#FFFFFF'],
  red: ['#B91C1C', '#FFB52E'],
  blue: ['#1D4ED8', '#FFFFFF'],
};

/** How many letters the word stands as, a space included: each takes one step of the band's height. */
export function bandLetters(text) {
  return Math.max(1, Array.from(String(text || '')).length);
}

/** The frame that holds the band beside the dialog, and the band itself; '' when the node set no band. */
export function bandOpenHtml(anim) {
  if (!SIGN_IN_BAND) return '';
  // One line per letter: a line is exactly the line height, so the size rule holds for any font. Set as
  // vertical text, a letter's step is the font's own vertical advance (1.35 em in Archivo Black), and a
  // five-letter word ran out of the band. A screen reader reads the label, not the letters one by one.
  var letters = Array.from(SIGN_IN_BAND.text).map(function (ch) {
    return '<span>' + (ch === ' ' ? '&nbsp;' : escHtml(ch)) + '</span>';
  }).join('');
  return '<div class="aimeat-frame' + (anim ? ' aimeat-in' : '') + '">'
    + '<div class="aimeat-band aimeat-band--' + SIGN_IN_BAND.color + '" role="note" aria-label="' + escHtml(SIGN_IN_BAND.text) + '">'
    + '<span class="aimeat-band-word" aria-hidden="true">' + letters + '</span></div>';
}

/** Closes the frame bandOpenHtml opened. */
export function bandCloseHtml() {
  return SIGN_IN_BAND ? '</div>' : '';
}

/** The band's rules, with the letter count of this node's word; '' when the node set no band. */
export function bandCss() {
  if (!SIGN_IN_BAND) return '';
  var css = [
    // The frame carries the dialog's place on the page and its entrance; the dialog inside it neither.
    '.aimeat-frame{--aimeat-band-w:128px;--aimeat-band-n:' + bandLetters(SIGN_IN_BAND.text) + ';display:flex;align-items:stretch;',
      'margin:auto;width:100%;max-width:calc(420px + var(--aimeat-band-w));box-sizing:border-box}',
    '.aimeat-frame.aimeat-in{animation:aimeatModalIn .3s ease}',
    '.aimeat-frame .aimeat-dlg{margin:0;flex:1 1 auto;min-width:0;max-width:420px}',
    '.aimeat-frame .aimeat-dlg.aimeat-in{animation:none}',
    // The band shares the dialog's ink frame on three sides; its right edge is the dialog's left one.
    '.aimeat-band{flex:0 0 var(--aimeat-band-w);box-sizing:border-box;border:3px solid ' + ink + ';border-right:0;',
      'container-type:size;display:flex;align-items:center;justify-content:center;overflow:hidden}',
    // Upright letters one under the other, one line each. The first size is for a browser without
    // container units.
    '.aimeat-band-word{display:flex;flex-direction:column;align-items:center;white-space:nowrap;text-transform:uppercase;',
      'font-family:' + wordmark + ';font-weight:400;line-height:1;letter-spacing:0;font-size:48px;',
      'font-size:min(calc(92cqh / var(--aimeat-band-n)), 80cqw)}',
    '.aimeat-band-word span{display:block}',
  ];
  Object.keys(COLORS).forEach(function (c) {
    css.push('.aimeat-band--' + c + '{background:' + COLORS[c][0] + ';color:' + COLORS[c][1] + '}');
  });
  // A phone: the band lies across the top of the dialog, the word on one line.
  css.push('@media (max-width:560px){.aimeat-frame{flex-direction:column;max-width:420px}',
    '.aimeat-band{flex:0 0 auto;height:56px;border-right:3px solid ' + ink + ';border-bottom:0;container-type:inline-size}',
    // A letter and its gap take about one em across, so a long name gets smaller letters here too.
    '.aimeat-band-word{flex-direction:row;gap:.14em;font-size:30px;font-size:min(30px, calc(100cqw / var(--aimeat-band-n)))}}');
  return css.join('');
}
