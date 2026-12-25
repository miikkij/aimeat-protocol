/**
 * @file atelier/graph-view.js
 * @description Closer, farther and to the side in a drawn graph. The buttons work on every device, two
 *   fingers and Ctrl with the wheel do the same, and a drawing that is closer than whole is moved by hand.
 *
 *   The page keeps its own scrolling: the wheel alone and one finger on a drawing that is shown whole
 *   scroll the page as before.
 * @structure graphView(root) → { hold(svg, width, height) }
 * @usage const hand = graphView(root); hand.hold(svgNode, 720, 420);
 * @version-history
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, capturePointer } from './dom.js';
import { tb } from './model-i18n.js';

/** How close it goes, against the whole drawing, and one press of a button. */
const CLOSEST = 8;
const STEP = 1.5;
/** How far a press may travel and still be a press. */
const STILL_PX = 5;

/** @param {HTMLElement} root  the figure the drawing stands in */
export function graphView(root) {
  /** @type {any} */
  let node = null;
  let W = 1;
  let H = 1;
  /** What is seen: the middle in shares of the drawing, so it stays over new data, and how close. */
  let near = 1;
  let mid = { x: 0.5, y: 0.5 };
  /** @type {Map<number, { x: number, y: number }>} */
  const hands = new Map();
  let travelled = 0;

  const button = function (/** @type {string} */ word, /** @type {string} */ mark, /** @type {() => void} */ run) {
    return el('button', { type: 'button', class: 'ak-graph__zoom', 'aria-label': word, title: word, 'data-ak-noguard': true, on: { click: run } }, mark);
  };
  const tools = el('div', { class: 'ak-graph__tools' }, [
    button(tb('zoomIn'), '+', function () { to(near * STEP); }),
    button(tb('zoomOut'), '−', function () { to(near / STEP); }),
    button(tb('zoomAll'), '⤢', function () { mid = { x: 0.5, y: 0.5 }; to(1); }),
  ]);

  function show() {
    if (!node) return;
    const half = 0.5 / near;
    mid = { x: Math.min(Math.max(mid.x, half), 1 - half), y: Math.min(Math.max(mid.y, half), 1 - half) };
    node.setAttribute('viewBox', [(mid.x - half) * W, (mid.y - half) * H, W / near, H / near].map(function (n) { return n.toFixed(1); }).join(' '));
    // Shown whole, one finger scrolls the page; closer than that it moves the drawing.
    node.style.touchAction = near > 1.01 ? 'none' : 'pan-y';
    node.style.cursor = near > 1.01 ? 'grab' : '';
  }

  /** @param {number} next @param {{ x: number, y: number }} [at]  the place that stays under the hand, in shares of what is seen */
  function to(next, at) {
    const was = near;
    near = Math.min(Math.max(next, 1), CLOSEST);
    if (at) {
      mid.x += (at.x - 0.5) * (1 / was - 1 / near);
      mid.y += (at.y - 0.5) * (1 / was - 1 / near);
    }
    show();
  }
  const share = function (/** @type {number} */ x, /** @type {number} */ y) { const b = node.getBoundingClientRect(); return { x: (x - b.left) / Math.max(b.width, 1), y: (y - b.top) / Math.max(b.height, 1) }; };
  const gap = function () { const [a, b] = Array.from(hands.values()); return Math.hypot(a.x - b.x, a.y - b.y); };

  function onDown(/** @type {PointerEvent} */ ev) {
    hands.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (hands.size === 1) travelled = 0;
  }
  function onMove(/** @type {PointerEvent} */ ev) {
    const was = hands.get(ev.pointerId);
    if (!was) return;
    const before = hands.size === 2 ? gap() : 0;
    const dx = ev.clientX - was.x;
    const dy = ev.clientY - was.y;
    hands.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (hands.size === 2) {
      const [a, b] = Array.from(hands.values());
      if (before > 0) to(near * gap() / before, share((a.x + b.x) / 2, (a.y + b.y) / 2));
      travelled = STILL_PX + 1;
      return;
    }
    travelled += Math.abs(dx) + Math.abs(dy);
    if (near <= 1.01 || travelled <= STILL_PX) return;
    capturePointer(node, ev.pointerId);
    const b = node.getBoundingClientRect();
    mid.x -= dx / Math.max(b.width, 1) / near;
    mid.y -= dy / Math.max(b.height, 1) / near;
    show();
  }
  function onUp(/** @type {PointerEvent} */ ev) { hands.delete(ev.pointerId); }

  return {
    /** Take a newly drawn picture under the same view. @param {any} svg @param {number} width @param {number} height */
    hold(svg, width, height) {
      node = svg;
      W = width;
      H = height;
      hands.clear();
      svg.addEventListener('pointerdown', onDown);
      svg.addEventListener('pointermove', onMove);
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (n) { svg.addEventListener(n, onUp); });
      // A press that moved the drawing opens nothing.
      svg.addEventListener('click', function (/** @type {Event} */ ev) { if (travelled > STILL_PX && near > 1.01) { ev.stopPropagation(); ev.preventDefault(); } }, true);
      svg.addEventListener('wheel', function (/** @type {WheelEvent} */ ev) {
        if (!ev.ctrlKey && !ev.metaKey) return;
        ev.preventDefault();
        to(near * Math.exp(-ev.deltaY / 300), share(ev.clientX, ev.clientY));
      }, { passive: false });
      root.appendChild(tools);
      show();
    },
  };
}
