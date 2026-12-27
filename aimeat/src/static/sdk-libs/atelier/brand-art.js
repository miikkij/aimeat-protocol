/**
 * @file atelier/brand-art.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The drawings of the app's bar (shell-brand.js): a small mark for the tile before the
 *   name, and a wide pattern for the coloured ground behind it. Each SUBJECT has both, so an app that
 *   says what it is about ('calendar', 'people', 'money') gets a pair that belongs together. The
 *   patterns that show no subject are for an app that named none.
 *
 *   One colour each: a drawing takes the colour of the text around it, and a hollow part takes the
 *   ground's colour, so the same drawing works on every look in light and dark.
 * @structure SUBJECTS · PLAIN_PATTERNS · markArt(name) · patternArt(name) · plainPatternFor(words)
 * @usage  import { markArt, patternArt } from './brand-art.js'; tile.appendChild(markArt('calendar'));
 * @version-history
 *   v0.85.0 — 2026-12-27 — Initial, with the coloured bar.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * One drawn shape: `d` is path data. `w` is a line's width; a shape without it is filled. `hollow` fills
 * a line shape with the ground's colour, so a line behind it stops at its edge. `o` is its opacity.
 * @typedef {{ d: string, w?: number, hollow?: boolean, o?: number }} Shape
 */

/** @param {number} x @param {number} y @param {number} r */
function dot(x, y, r) { return 'M' + (x - r) + ' ' + y + 'a' + r + ' ' + r + ' 0 1 0 ' + 2 * r + ' 0a' + r + ' ' + r + ' 0 1 0 ' + -2 * r + ' 0z'; }

/** @param {number} x @param {number} y @param {number} w @param {number} h @param {number} [r] */
function box(x, y, w, h, r) {
  const c = r || 0;
  if (!c) return 'M' + x + ' ' + y + 'h' + w + 'v' + h + 'h' + -w + 'z';
  const a = 'a' + c + ' ' + c + ' 0 0 1 ';
  return 'M' + (x + c) + ' ' + y + 'h' + (w - 2 * c) + a + c + ' ' + c + 'v' + (h - 2 * c) + a + -c + ' ' + c
    + 'h' + -(w - 2 * c) + a + -c + ' ' + -c + 'v' + -(h - 2 * c) + a + c + ' ' + -c + 'z';
}

/**
 * The same shape drawn for each item, every second one fainter.
 * @template T
 * @param {T[]} items @param {(item: T, i: number) => Shape} draw @returns {Shape[]}
 */
function each(items, draw) {
  return items.map(function (item, i) { return Object.assign({ o: i % 2 ? 0.55 : 1 }, draw(item, i)); });
}

/** @param {Shape[]} some @param {Shape[]} more @returns {Shape[]} */
function both(some, more) { return some.concat(more); }

/** The marks, on a 40 by 40 grid. @type {Record<string, () => Shape[]>} */
const MARKS = {
  pipeline: function () { return [{ d: 'M10 28h7c6 0 4-16 9-16', w: 3.5 }, { d: dot(9, 28, 4.5) }, { d: dot(31, 12, 4), w: 3.2 }]; },
  chart: function () { return [{ d: 'M8 31h24', w: 2.6 }, { d: box(9.5, 21, 5, 6.5, 1) + box(17.5, 15, 5, 12.5, 1) + box(25.5, 9, 5, 18.5, 1) }]; },
  calendar: function () { return [{ d: box(8, 10, 24, 22, 4), w: 3 }, { d: 'M14 6.500v5M26 6.500v5', w: 3 }, { d: box(13, 17, 6, 10, 1.5) + box(21.5, 21, 6, 6, 1.5) }]; },
  home: function () { return [{ d: 'M8 20L20 9l12 11v9a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3z', w: 3 }, { d: 'M14.500 23l4 4 7.500-8', w: 3.2 }]; },
  list: function () { return [{ d: 'M8 13l3 3 5-6M8 26l3 3 5-6', w: 3.2 }, { d: 'M21 13h11M21 27h11', w: 3.2 }]; },
  people: function () { return [{ d: dot(15, 14, 5) + dot(27.5, 15.5, 3.8) }, { d: 'M6 32c0-6 4-9.500 9-9.500s9 3.500 9 9.500z' }, { d: 'M27.500 23c4 0 6.500 3 6.500 8', w: 3.2 }]; },
  money: function () { return [{ d: 'M11 12c0-5 18-5 18 0s-18 5-18 0zM11 12v8c0 5 18 5 18 0v-8M11 20v8c0 5 18 5 18 0v-8', w: 3 }]; },
  chat: function () { return [{ d: 'M11 8h18a4 4 0 0 1 4 4v11a4 4 0 0 1-4 4H19l-7 6v-6h-1a4 4 0 0 1-4-4V12a4 4 0 0 1 4-4z', w: 3 }, { d: 'M14 15h12M14 20.500h7', w: 2.8 }]; },
  book: function () { return [{ d: 'M20 12c-3-3-8-3.500-13-3v20c5-.500 10 0 13 3 3-3 8-3.500 13-3V9c-5-.500-10 0-13 3zM20 12v19', w: 3 }]; },
  map: function () { return [{ d: 'M20 34c-6-7-10-12-10-17a10 10 0 0 1 20 0c0 5-4 10-10 17z', w: 3 }, { d: dot(20, 17, 3.6) }]; },
  box: function () { return [{ d: 'M20 7l12 6.500v13L20 33 8 26.500v-13zM8 13.500l12 6.500 12-6.500M20 20v13', w: 3 }]; },
  mail: function () { return [{ d: box(7, 10, 26, 20, 3.5), w: 3 }, { d: 'M8 13l12 9 12-9', w: 3 }]; },
  health: function () { return [{ d: 'M20 32C11 26 7 21.500 7 16.500 7 12 10.500 9 14 9c2.700 0 4.800 1.400 6 3.700C21.200 10.400 23.300 9 26 9c3.500 0 7 3 7 7.500C33 21.500 29 26 20 32z', w: 3 }, { d: 'M12 20h5l2-4 3 7 2-3h4', w: 2.6 }]; },
  music: function () { return [{ d: 'M15 28V11l15-3v17', w: 3 }, { d: dot(11.5, 28, 4) + dot(26.5, 25, 4) }]; },
  image: function () { return [{ d: box(7, 8, 26, 24, 3.5), w: 3 }, { d: 'M8 28l8-9 6 7 4-4 6 6', w: 3 }, { d: dot(25.5, 15, 2.6) }]; },
  game: function () { return [{ d: box(6, 12, 28, 17, 8), w: 3 }, { d: 'M14 17v7M10.500 20.500h7', w: 3 }, { d: dot(24, 22.5, 1.9) + dot(28, 18.5, 1.9) }]; },
  food: function () { return [{ d: 'M8 17h20v7a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8zM28 19h2a3.500 3.500 0 0 1 0 8h-2', w: 3 }, { d: 'M14 12c0-2 2-2 2-4M21 12c0-2 2-2 2-4', w: 2.6 }]; },
  tools: function () { return [{ d: 'M20 6.500l11.700 6.750v13.500L20 33.500 8.300 26.750v-13.500z', w: 3 }, { d: dot(20, 20, 5), w: 3 }]; },
  nature: function () { return [{ d: 'M9 31C8 17 15 9 32 8c0 16-7 24-20 22', w: 3 }, { d: 'M8 33c3-8 8-13 15-16', w: 3 }]; },
  shield: function () { return [{ d: 'M20 7l11 4v8c0 7-4.500 11.500-11 14.500C13.500 30.500 9 26 9 19v-8z', w: 3 }, { d: 'M14.500 20l4 4 7-8', w: 3.2 }]; },
};

/** The patterns, on a 500 by 72 ground. The right end stays in view on a narrow bar. @type {Record<string, () => Shape[]>} */
const PATTERNS = {
  pipeline: function () {
    return both([{ d: 'M-10 22H120C180 22 200 56 260 56H510', w: 7, o: 0.5 }, { d: 'M-10 56H150C210 56 190 22 250 22H510', w: 7 }],
      [[80, 56], [300, 22], [410, 22], [350, 56], [462, 56]].map(function (p) { return { d: dot(p[0], p[1], 9), w: 6, hollow: true }; }));
  },
  chart: function () { return each([18, 30, 24, 40, 34, 50, 43, 60, 55, 68], function (h, i) { return { d: box(i * 50 + 4, 72 - h, 41, h) }; }); },
  calendar: function () {
    return both([{ d: 'M0 9H500M0 27H500M0 46H500M0 65H500', w: 1.5, o: 0.7 }],
      each([[4, 12, 20], [104, 31, 11], [204, 12, 11], [304, 31, 30], [404, 12, 30]], function (b) { return { d: box(b[0], b[1], 88, b[2], 5) }; }));
  },
  home: function () {
    return each([[0, 37, 118], [126, 25, 128], [264, 42, 96], [370, 29, 126]], function (h) {
      const x = h[0], y = h[1], w = h[2];
      return { d: 'M' + (x + 4) + ' 80V' + (y + 14) + 'L' + (x + w / 2) + ' ' + y + 'L' + (x + w - 4) + ' ' + (y + 14) + 'V80z' };
    }).concat([{ d: dot(312, 18, 10), o: 0.75 }]);
  },
  list: function () {
    /** @type {Shape[]} */ const out = [];
    [[20, 14], [20, 38], [20, 62], [270, 14], [270, 38], [270, 62]].forEach(function (p, i) {
      out.push({ d: 'M' + p[0] + ' ' + p[1] + 'l5 5 9-11', w: 4, o: i % 3 === 2 ? 0.45 : 1 },
        { d: 'M' + (p[0] + 32) + ' ' + p[1] + 'h' + [150, 104, 128, 176, 132, 92][i], w: 7, o: i % 2 ? 0.55 : 0.9 });
    });
    return out;
  },
  people: function () {
    return each([30, 104, 178, 252, 326, 400, 470], function (x, i) {
      const y = i % 2 ? 30 : 22;
      return { d: dot(x, y, 12) + 'M' + (x - 28) + ' 80c0-20 11-' + (62 - y) / 1.6 + ' 28-' + (62 - y) / 1.6 + 's28 14 28 34z' };
    });
  },
  money: function () {
    /** @type {Shape[]} */ const out = [];
    [2, 3, 2, 4, 3, 5].forEach(function (n, i) {
      for (let k = 0; k < n; k++) out.push({ d: box(i * 82 + 8, 60 - k * 14, 66, 10, 5), o: (i + k) % 2 ? 0.55 : 1 });
    });
    return out;
  },
  chat: function () {
    return each([[6, 10, 110], [134, 28, 86], [240, 8, 120], [376, 26, 100]], function (b, i) {
      const x = b[0], y = b[1], w = b[2];
      return { d: box(x, y, w, 30, 9) + (i % 2 ? 'M' + (x + w - 34) + ' ' + (y + 28) + 'h18v13z' : 'M' + (x + 16) + ' ' + (y + 28) + 'h18l-18 13z') };
    });
  },
  book: function () {
    /** @type {Shape[]} */ const out = [{ d: 'M0 70H500', w: 4, o: 0.8 }];
    let x = 6;
    [44, 54, 38, 50, 58, 42, 52, 36, 56, 46, 60, 48, 40, 54, 50].forEach(function (h, i) {
      const w = [24, 32, 20, 28][i % 4];
      out.push({ d: box(x, 68 - h, w, h, 2), o: [1, 0.55, 0.8, 0.45][i % 4] });
      x += w + (i % 5 === 4 ? 26 : 5);
    });
    return out;
  },
  map: function () {
    return both([{ d: 'M-10 50C60 10 110 70 190 40S320 10 380 36 470 60 510 24', w: 6, o: 0.55 },
      { d: 'M-10 20C70 0 120 40 200 14S360 60 510 66', w: 2, o: 0.6 }],
      [[86, 34], [252, 20], [420, 30]].map(function (p) {
        return { d: 'M' + p[0] + ' ' + (p[1] + 24) + 'c-9-10-14-16-14-23a14 14 0 0 1 28 0c0 7-5 13-14 23z' + dot(p[0], p[1], 5).replace(/ 0 1 0 /g, ' 0 1 1 ') };
      }));
  },
  box: function () {
    return each([[4, 40, 56], [64, 40, 70], [138, 40, 48], [82, 12, 60], [250, 40, 66], [320, 40, 54], [270, 12, 72], [404, 40, 80], [414, 12, 48]], function (b) {
      return { d: box(b[0], b[1], b[2], 25, 3) + 'M' + (b[0] + b[2] / 2 - 5) + ' ' + b[1] + 'v10h10v-10z' };
    }).concat([{ d: 'M0 69H500', w: 3, o: 0.7 }]);
  },
  mail: function () {
    return each([[8, 14, 80], [112, 26, 70], [206, 10, 86], [318, 24, 72], [412, 12, 82]], function (m) {
      const x = m[0], y = m[1], w = m[2], h = w * 0.58;
      return { d: box(x, y, w, h, 5) + 'M' + (x + 2) + ' ' + (y + 5) + 'L' + (x + w / 2) + ' ' + (y + h * 0.62) + 'L' + (x + w - 2) + ' ' + (y + 5), w: 4 };
    });
  },
  health: function () { return [{ d: 'M-10 40H60l12-22 18 42 14-30 8 10H210l12-26 20 50 14-34 8 10H362l12-24 20 46 14-32 8 10H510', w: 5 }, { d: 'M-10 58H510', w: 1.5, o: 0.5 }]; },
  music: function () {
    return each([10, 22, 34, 18, 46, 58, 30, 14, 38, 52, 64, 40, 24, 12, 28, 48, 60, 36, 20, 44, 56, 32, 16, 26, 42], function (h, i) { return { d: box(i * 20 + 4, 36 - h / 2, 11, h, 5) }; });
  },
  image: function () {
    return [{ d: 'M-10 80L90 26l60 34 70-44 96 64z', o: 0.55 }, { d: 'M190 80l96-46 54 28 72-46 110 64z' }, { d: dot(300, 16, 9), o: 0.8 }];
  },
  game: function () {
    const s = 24;
    return each([[0, 2], [1, 2], [1, 1], [3, 2], [4, 2], [4, 1], [4, 0], [6, 2], [8, 2], [8, 1], [9, 1], [11, 2], [12, 2], [13, 2], [12, 1], [15, 2], [15, 1], [15, 0], [16, 0], [18, 2], [19, 2], [19, 1]], function (c) {
      return { d: box(c[0] * (s + 1) + 2, c[1] * s + 1, s - 3, s - 3, 4) };
    });
  },
  food: function () {
    return each([[10, 30], [124, 36], [238, 28], [352, 34]], function (c) {
      const x = c[0], y = c[1];
      return { d: 'M' + x + ' ' + y + 'h64v14a22 22 0 0 1-22 22H' + (x + 22) + 'a22 22 0 0 1-22-22zM' + (x + 64) + ' ' + (y + 5) + 'h6a9 9 0 0 1 0 18h-7M' + (x + 22) + ' ' + (y - 8) + 'c0-7 6-7 6-14M' + (x + 42) + ' ' + (y - 8) + 'c0-7 6-7 6-14', w: 5 };
    });
  },
  tools: function () {
    return each([[36, 34, 26], [104, 50, 18], [168, 28, 30], [246, 46, 22], [316, 26, 24], [390, 40, 30], [464, 24, 20]], function (n) {
      const x = n[0], y = n[1], r = n[2], h = r * 0.866;
      return { d: 'M' + (x + r) + ' ' + y + 'l' + -r / 2 + ' ' + h + 'h' + -r + 'l' + -r / 2 + ' ' + -h + 'l' + r / 2 + ' ' + -h + 'h' + r + 'z' + dot(x, y, r * 0.42), w: 5 };
    });
  },
  nature: function () {
    return each([20, 82, 150, 212, 276, 340, 402, 458], function (x, i) {
      const h = [44, 58, 38, 54, 62, 40, 56, 48][i];
      return { d: 'M' + (x + 10) + ' 78c-20-' + h * 0.4 + '-14-' + h * 0.8 + ' 0-' + h + ' 14 ' + h * 0.2 + ' 20 ' + h * 0.6 + ' 0 ' + h + 'z' };
    });
  },
  shield: function () {
    return each([14, 98, 182, 266, 350, 434], function (x, i) {
      const y = i % 2 ? 20 : 8;
      return { d: 'M' + (x + 24) + ' ' + y + 'l24 9v14c0 15-9 23-24 30-15-7-24-15-24-30v-14z', w: 5 };
    });
  },
  waves: function () {
    return [14, 32, 50, 68].map(function (y, i) {
      return { d: 'M-10 ' + y + 'c42-22 86-22 128 0s86 22 128 0 86-22 128 0 86 22 140 0', w: 6 - i, o: 1 - i * 0.18 };
    });
  },
  rings: function () {
    return each([[50, 60, 40], [150, 14, 26], [236, 52, 34], [330, 20, 44], [430, 56, 48]], function (c) { return { d: dot(c[0], c[1], c[2]), w: 6 }; });
  },
  steps: function () { return each([0, 1, 2, 3, 4, 5, 6], function (_, i) { return { d: 'M' + (i * 72) + ' 80l34-80h24l-34 80z' }; }); },
};

/** The subjects an app may name: each has a mark and a pattern. */
export const SUBJECTS = Object.keys(MARKS);

/** The patterns without a subject. */
export const PLAIN_PATTERNS = ['waves', 'rings', 'steps'];

/**
 * @param {string} viewBox @param {Shape[]} shapes @returns {SVGElement}
 */
function draw(viewBox, shapes) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const frame = { viewBox: viewBox, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
  for (const k of Object.keys(frame)) svg.setAttribute(k, frame[k]);
  shapes.forEach(function (s) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', s.d);
    if (s.w) { p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', String(s.w)); } else p.setAttribute('fill', 'currentColor');
    if (s.hollow) p.setAttribute('class', 'ak-app__art-hollow');
    if (s.o && s.o !== 1) p.setAttribute('opacity', String(s.o));
    svg.appendChild(p);
  });
  return svg;
}

/** A subject's mark, or null for a name this file does not have. @param {string} name @returns {SVGElement|null} */
export function markArt(name) { return Object.prototype.hasOwnProperty.call(MARKS, name) ? draw('0 0 40 40', MARKS[name]()) : null; }

/** A pattern, or null for a name this file does not have. @param {string} name @returns {SVGElement|null} */
export function patternArt(name) { return Object.prototype.hasOwnProperty.call(PATTERNS, name) ? draw('0 0 500 72', PATTERNS[name]()) : null; }

/**
 * The pattern of an app that named no subject: one of the plain ones, always the same for the same name.
 * @param {string} words the app's name @returns {string}
 */
export function plainPatternFor(words) {
  let sum = 0;
  for (let i = 0; i < words.length; i++) sum = (sum * 31 + words.charCodeAt(i)) % 9973;
  return PLAIN_PATTERNS[sum % PLAIN_PATTERNS.length];
}
