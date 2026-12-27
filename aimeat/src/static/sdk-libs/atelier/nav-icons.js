/**
 * @file atelier/nav-icons.js
 * @description The small line icons of the app's frame: the side navigation's entries, the help
 *   menu and the introduction. One drawing style (24 by 24, a 2 px line in the text's own colour),
 *   so a menu with icons reads as one set. An app names an icon ('home'), or gives its own path data
 *   ('M4 11l8-7 8 7') or a node.
 *
 *   An icon is decoration beside words and is hidden from a screen reader. It never stands alone:
 *   a control that shows only the icon carries its name in aria-label.
 * @structure ICON_NAMES · icon(which, size?)
 * @usage  import { icon } from './nav-icons.js'; host.appendChild(icon('home'));
 * @version-history
 *   v0.85.0 — 2026-12-27 — Initial, with the side navigation's cards, the help menu and the introduction.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** @type {Record<string, string>} */
const PATHS = {
  home: 'M4 11l8-7 8 7M6 10v10h12V10',
  overview: 'M4 19V9M10 19V5M16 19v-7M21 19H3',
  message: 'M5 5h14v11H9l-4 4z',
  question: 'M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2M12 17.5v.1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  plan: 'M4 6h10M4 12h16M4 18h7',
  publish: 'M12 15V4M8 8l4-4 4 4M5 14v6h14v-6',
  download: 'M12 4v11M8 11l4 4 4-4M5 16v4h14v-4',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  folder: 'M3 7h7l2 2h9v10H3z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6v.1M4.5 12v.1M4.5 18v.1',
  tasks: 'M4 7l2 2 3-4M4 16l2 2 3-4M12 7h8M12 16h8',
  person: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4 20c1-4 4-5 8-5s7 1 8 5',
  people: 'M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M2.5 19c.8-3 3-4 6.500-4s5.700 1 6.500 4M16 5.500a3 3 0 0 1 0 6M18 15c2 .5 3 1.700 3.500 4',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  money: 'M3 7h18v10H3zM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5M6 12v.1M18 12v.1',
  cart: 'M3 5h3l2 10h10l2-7H7M9 19.500v.1M17 19.500v.1',
  box: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  chart: 'M4 4v16h16M8 15l3-4 3 2 5-6',
  map: 'M12 21c4-5 6-8 6-11a6 6 0 0 0-12 0c0 3 2 6 6 11M12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  search: 'M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13M15.500 15.500L20 20',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  star: 'M12 4l2.500 5 5.500.8-4 3.900.9 5.500-4.900-2.600-4.900 2.600.9-5.500-4-3.900 5.500-.8z',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  tool: 'M14 6a4 4 0 0 1 5-1l-3 3 1 2 2 1 3-3a4 4 0 0 1-6 4l-7 8-3-3 8-7a4 4 0 0 1 0-4',
  picture: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9v.1',
  ai: 'M6 8h12v10H6zM12 8V4M3 12v3M21 12v3M9.500 12v.1M14.500 12v.1M9.500 15h5',
  info: 'M12 11v6M12 7.500v.1M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  tour: 'M4 4h7v7H4zM15 6h5v14H6v-5',
  book: 'M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2zM9 8h6M9 12h6',
  news: 'M12 4v3M5 7l2 2M19 7l-2 2M7 20l5-10 5 10zM9 16h6',
  feedback: 'M4 5h16v11H10l-5 4v-4H4z',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  cross: 'M6 6l12 12M18 6L6 18',
  back: 'M16 5l-7 7 7 7',
};

/** The names an app may use. */
export const ICON_NAMES = Object.keys(PATHS);

/**
 * One icon as a node, or null when nothing was asked for or the name is not known (said once in the
 * console, because a menu entry without its icon is easy to miss).
 * @param {string|Node|null|undefined} which a name of ICON_NAMES, path data that starts with M, or a node
 * @param {number} [size] the side in px (20)
 * @returns {Node|null}
 */
export function icon(which, size) {
  if (!which) return null;
  if (typeof which === 'object') return which;
  const path = PATHS[which] || (/^[Mm]\s*-?[\d.]/.test(which) ? which : '');
  if (!path) {
    console.warn('aimeat-atelier: no icon named "' + which + '"; the names are ' + ICON_NAMES.join(', '));
    return null;
  }
  const px = String(size || 20);
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = { class: 'ak-icon', viewBox: '0 0 24 24', width: px, height: px, fill: 'none', stroke: 'currentColor',
    'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
  for (const k of Object.keys(attrs)) svg.setAttribute(k, attrs[k]);
  const line = document.createElementNS(SVG_NS, 'path');
  line.setAttribute('d', path);
  svg.appendChild(line);
  return svg;
}
