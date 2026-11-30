/**
 * @file public/components/MenuMark.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The drawn mark of a side menu row: what a row shows when the menu stands as a narrow
 *   column of marks (SettingsFrame's middle width), so every page of the menu stays one press away
 *   while the work area gets the room. A mark is a 16px line drawing in the text colour, the same
 *   pen as the Icon marks (components/Action.js Glyph); a name this file does not draw falls back to
 *   one of those. The words of the row are its tooltip and its name for a screen reader, never the
 *   mark alone.
 * @structure MenuMark({ name }) · hasMenuMark(name)
 * @usage html`<${MenuMark} name="memory" />`
 * @version-history
 *   v1.0.0 — 2026-11-30 — Initial: a mark for every page of the Settings & Controls menu, the way
 *     home, the find and the customer's two links.
 */
import { h } from 'preact';
import htm from 'htm';
import { Glyph } from '/components/Action.js';

const html = htm.bind(h);

/** The marks Glyph does not have. Each is drawn on a 16×16 grid with a 1.6 stroke. */
const MARKS = {
  home: html`<path d="M2.5 7.5 8 3l5.5 4.5v6h-11Z" /><path d="M6.5 13.5V10h3v3.5" />`,
  overview: html`<path d="M2.5 2.5h5v6h-5zM8.5 2.5h5v3h-5zM8.5 7.5h5v6h-5zM2.5 10.5h5v3h-5z" />`,
  compass: html`<circle cx="8" cy="8" r="6" /><path d="M10.6 5.4 9.2 9.2 5.4 10.6 6.8 6.8Z" />`,
  database: html`<ellipse cx="8" cy="4" rx="5" ry="1.8" /><path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4" /><path d="M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8" />`,
  layers: html`<path d="M8 2 14 5 8 8 2 5Z" /><path d="M2 8l6 3 6-3" /><path d="M2 11l6 3 6-3" />`,
  book: html`<path d="M8 4C6.5 3 4.5 2.5 2.5 2.5v10c2 0 4 .5 5.5 1.5 1.5-1 3.5-1.5 5.5-1.5v-10C11.5 2.5 9.5 3 8 4Z" /><path d="M8 4v10" />`,
  board: html`<path d="M2.5 2.5h11v11h-11z" /><path d="M4.5 4.5h3v3h-3z" /><path d="M9.5 5h2M9.5 7h2M4.5 10h7M4.5 11.8h4.5" />`,
  pulse: html`<path d="M1.5 8h3L6 4l3 8 1.5-4h4" />`,
  target: html`<circle cx="8" cy="8" r="6" /><circle cx="8" cy="8" r="3.3" /><circle cx="8" cy="8" r=".8" fill="currentColor" />`,
  send: html`<path d="M14 2 1.8 7l5 2 2 5Z" /><path d="M6.8 9 14 2" />`,
  flow: html`<circle cx="3.5" cy="4" r="1.5" /><circle cx="12.5" cy="12" r="1.5" /><path d="M5 4h4.5a2 2 0 0 1 0 4h-3a2 2 0 0 0 0 4H11" />`,
  bolt: html`<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8Z" />`,
  plug: html`<path d="M5.5 2v3.5M10.5 2v3.5" /><path d="M3.5 5.5h9v2a4.5 4.5 0 0 1-9 0Z" /><path d="M8 12v2.5" />`,
  question: html`<circle cx="8" cy="8" r="6" /><path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.4" /><path d="M8 11.5v.1" />`,
  at: html`<circle cx="8" cy="8" r="2.5" /><path d="M10.5 8v1a2 2 0 0 0 4 0V8a6.5 6.5 0 1 0-2.6 5.2" />`,
  building: html`<path d="M3 14V2.5h7V14" /><path d="M10 6h3v8" /><path d="M1.5 14h13" /><path d="M5 5h2M5 8h2M5 11h2" />`,
  gauge: html`<path d="M2.5 12a5.5 5.5 0 1 1 11 0" /><path d="M8 12l2.6-3.6" /><path d="M2 14h12" />`,
  report: html`<path d="M4 1.8h8v12.4H4Z" /><path d="M6 11V9M8 11V6.5M10 11V8" />`,
  globe: html`<circle cx="8" cy="8" r="6" /><path d="M2 8h12" /><path d="M8 2c-2.2 2-2.2 10 0 12M8 2c2.2 2 2.2 10 0 12" />`,
  bulb: html`<path d="M5.6 10.6a4 4 0 1 1 4.8 0V12H5.6Z" /><path d="M6.2 14.2h3.6" />`,
  puzzle: html`<path d="M3 5h3a1.5 1.5 0 1 1 3 0h3v3a1.5 1.5 0 1 1 0 3v3H3v-3a1.5 1.5 0 1 0 0-3Z" />`,
  books: html`<path d="M2.5 2.5h3v11h-3zM6.5 2.5h3v11h-3z" /><path d="M10.4 3.2l2.8-.7 2.1 10.6-2.8.7Z" />`,
  spark: html`<path d="M8 1.5l1.6 4.9L14.5 8l-4.9 1.6L8 14.5l-1.6-4.9L1.5 8l4.9-1.6Z" />`,
  cap: html`<path d="M1.5 6 8 3l6.5 3L8 9Z" /><path d="M4 7.3v3.2c1 1 2.5 1.5 4 1.5s3-.5 4-1.5V7.3" /><path d="M14.5 6v4" />`,
  case: html`<path d="M2 5h12v8.5H2Z" /><path d="M5.5 5V3h5v2" /><path d="M2 8.5h12" />`,
  chip: html`<path d="M4.5 4.5h7v7h-7z" /><path d="M6.5 6.5h3v3h-3z" /><path d="M6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14" />`,
  sliders: html`<path d="M3 2.5v11M8 2.5v11M13 2.5v11" /><path d="M1.5 5.5h3M6.5 10h3M11.5 7h3" />`,
  checklist: html`<path d="M2.5 4l1.2 1.2L6 3" /><path d="M8 4h5.5" /><path d="M2.5 8.5l1.2 1.2L6 7.5" /><path d="M8 8.5h5.5M8 12.5h5.5M3 12.5h2" />`,
  wallet: html`<path d="M2 4.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H2Z" /><path d="M2 4.5l8.5-2v2" /><path d="M10.5 8h3.5v2.5h-3.5z" />`,
  share: html`<circle cx="4" cy="8" r="1.7" /><circle cx="12" cy="3.8" r="1.7" /><circle cx="12" cy="12.2" r="1.7" /><path d="M5.5 7.2l5-2.6M5.5 8.8l5 2.6" />`,
  idcard: html`<path d="M1.8 3.5h12.4v9H1.8z" /><circle cx="5.5" cy="7" r="1.4" /><path d="M3.5 10.5a2 2 0 0 1 4 0" /><path d="M9.5 6.5h3M9.5 9h3" />`,
  'person-check': html`<circle cx="6" cy="5.5" r="2.5" /><path d="M1.8 13.8a4.3 4.3 0 0 1 8.4 0" /><path d="M10.5 8.5l1.5 1.5 3-3" />`,
  drive: html`<path d="M1.8 9.5 4 3.5h8l2.2 6v3.5H1.8Z" /><path d="M1.8 9.5h12.4" /><path d="M11 11.3h.1" />`,
  vault: html`<path d="M2 2.5h12v10H2Z" /><path d="M3.5 12.5V14M12.5 12.5V14" /><circle cx="8" cy="7.5" r="2.3" /><path d="M8 5.2V4.4M8 10.6v-.8" />`,
  eye: html`<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" /><circle cx="8" cy="8" r="2" />`,
  sign: html`<path d="M2 13.5h12" /><path d="M4 11l7-7 1.5 1.5-7 7H4Z" />`,
  network: html`<circle cx="8" cy="3" r="1.6" /><circle cx="3" cy="13" r="1.6" /><circle cx="13" cy="13" r="1.6" /><path d="M7.3 4.4 3.7 11.6M8.7 4.4l3.6 7.2M4.6 13h6.8" />`,
  server: html`<path d="M2 2.5h12V7H2ZM2 9h12v4.5H2Z" /><path d="M4.5 4.75h.1M4.5 11.25h.1" />`,
  receipt: html`<path d="M3.5 1.8h9v12.4l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1Z" /><path d="M5.5 5h5M5.5 7.5h5M5.5 10h3" />`,
  lifebuoy: html`<circle cx="8" cy="8" r="6" /><circle cx="8" cy="8" r="2.5" /><path d="M3.8 3.8l2.4 2.4M12.2 3.8 9.8 6.2M3.8 12.2l2.4-2.4M12.2 12.2 9.8 9.8" />`,
  wrench: html`<path d="M10.5 2a3 3 0 0 0-2.8 4L2.5 11.2l2.3 2.3L10 8.3a3 3 0 0 0 4-2.8l-1.7 1.7-2-.5-.5-2Z" />`,
};

/** Does this name draw a mark (here or as a Glyph)? A row without one shows its first letter. */
export function hasMenuMark(name) {
  return !!name && Object.prototype.hasOwnProperty.call(MARKS, name);
}

/**
 * One mark. A name this file does not draw is handed to Glyph, which knows the Icon marks (mail,
 * bell, agent, people and the rest).
 * @param {{ name: string }} props
 */
export function MenuMark({ name }) {
  if (!hasMenuMark(name)) return html`<${Glyph} name=${name} />`;
  return html`<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${MARKS[name]}</svg>`;
}

export default MenuMark;
