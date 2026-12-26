/**
 * @file atelier/dom.js
 * @description The small DOM layer every aimeat-atelier component is built from: element building,
 *   selection, the stylesheet injector, the answer-instantly helpers (`busy`, `guardButtons`), and
 *   the ENTRANCE choreographer (`enter`) that gives Atelier its motion without the app writing any.
 *   Signatures mirror the game kit (game/dom.js) so an author who uses both writes the same code.
 *
 *   NO CSS LIVES HERE. Components never write colours, spacing or typography from JavaScript;
 *   they set class names, and where a value is genuinely dynamic (a fill percentage, a stagger
 *   index) they set a CUSTOM PROPERTY that the stylesheet consumes — so the rule stays in CSS
 *   and only the number comes from JS.
 *
 *   MOTION IS FINITE. `enter()` runs once per mount over at most ENTER_MAX children (the rest
 *   appear instantly), uses transform/opacity only, and collapses to end states under
 *   prefers-reduced-motion. Finished WAAPI animations leave nothing running, so an idle Atelier
 *   surface repaints zero times — the finish gate measures exactly that.
 * @structure el · append · $ · $$ · keepFocus · clear · uid · reducedMotion · setMotion · motionOff ·
 *   setMotionDefaults · resolve · CONTROL_SELECTOR · pressedControl · capturePointer ·
 *   injectStyle · busy · guardButtons · whileBusy · enter · kinetic · countUp · attention · wearLook
 * @usage  import { el, $, injectStyle, enter } from './dom.js';
 *   el('div', { class: 'ak-card', vars: { '--ak-fill': '42%' }, on: { click: fn } }, ['text']);
 *
 *   A PAGE WITHOUT THE APP FRAME PICKS ITS LOOK ON <html> OR <body>. A Classic page that uses kit
 *   blocks has no `.ak-app`; `<html data-ak-look="flat">` (or the same on <body>) gives every block
 *   and every layer the kit puts on the body that look (wearLook), and the stylesheet lets a look
 *   on <html> win over the kit's own :root values (aimeat-atelier.css). Inside an app frame the
 *   frame's own look still wins.
 * @version-history
 *   v0.84.0 — 2026-12-26 — A control that worked gets the keyboard's place back: a disabled one loses it.
 *   2026-12-25 — wearLook writes the look through dataset: the same attribute, and no call that can throw
 *     with the page's text (CodeQL js/xss-through-exception).
 *   v0.81.0 — 2026-12-25 — keepFocus: a part that draws itself again leaves the keyboard on the same item.
 *   v0.72.4 — 2026-11-25 — pressedControl and capturePointer: a part that captures a pointer asks
 *     whether the press landed on a control inside it, and captures that press only once it drags.
 *   v0.65.2 — 2026-10-05 — el and append come from _core/dom.js, shared with the game kit
 *     (secaudit 2026-10, M7).
 *   v0.65.1 — 2026-10-03 — injectStyle arms added-faces.js: once the kit's stylesheet has loaded, a
 *     look that names a face the operator added to the node gets /v1/themes/fonts.css linked once.
 *   v0.62.0 — 2026-10-02 — wearLook reads the page's own look, data-ak-look on <body> or <html>,
 *     after the element the layer came from and the app frame, so a page with kit blocks and no app
 *     frame dresses the members block's confirm dialog, the toasts and the menus in its look
 *     (wish-a-page-with-kit-blocks-but-no-kit-app-frame-cannot-pick-the-). The body or <html> as
 *     `from` counts as no element.
 *   v0.59.0 — 2026-09-29 — wearLook(node, from): a layer the kit appends to the body (a dialog, a
 *     drawer, a menu, a popover, a tooltip, a toast, the palette, a tour note, a leaving row's
 *     ghost) names the look of the element it came from, or of the page's app. A look's tokens
 *     are scoped to the element that carries `data-ak-look`, so a layer on the body drew in the
 *     default look: a workbench app's dialog showed the vivid gradient on its primary button.
 *   v0.50.0 — 2026-09-05 — MOTION IS THE DEFAULT, AND THE OPT-OUT IS ONE ATTRIBUTE.
 *     motionOff(node) is the one question every moving part in this kit asks: the viewer's
 *     answer, or an app's `app({ motion: false })` / a block's `motion: false`, both of which
 *     land as data-ak-motion-defaults="off" written by setMotionDefaults(). enter() asks it too,
 *     and caps the whole entrance at ENTER_SPAN_CAP: a stagger is a beat times an index, and a
 *     look running 70 ms over twelve rows took 770 ms of trickle before this.
 *   v0.46.0 — 2026-09-02 — LESS MOTION IS THE VIEWER'S TO ASK FOR, not only the operating
 *     system's: reducedMotion() now answers true for the root's data-ak-motion="less" as well,
 *     setMotion() writes it and remembers it, and the remembered choice is put back on the root
 *     when this module loads. Every component that already asks reducedMotion() obeys the switch
 *     without a line changing.
 *   v0.3.0 — 2026-08-29 — kinetic(): the headline that arrives one letter at a time on the
 *     look's spring and then behaves — opted in by the look via `--ak-kinetic`, capped at 80
 *     characters, aria-label preserves the word, reduced motion is a no-op.
 *   v0.2.0 — 2026-08-29 — attention(): the NOTICE-ME gesture (pulse / shake / flash / rise),
 *     one finite Web Animation per call, a no-op under reduced motion and honest about it
 *     (returns false), pace and curve from the look. enter() now rides `--ak-ease` too, so a
 *     look's curve shapes its entrance and not only its transitions.
 *   v0.1.0 — 2026-08-27 — Initial (TARGET-074 phase 1, slice 1).
 */
import { loadAddedFaces } from './added-faces.js';
import { el, append } from '../_core/dom.js';

/**
 * The look a layer outside the app frame wears. The kit appends a dialog, a menu, a toast, a drawer
 * or a leaving row's ghost to the BODY, while a look's tokens are scoped to the element that carries
 * `data-ak-look` (the app frame). A layer that already names a look keeps it. Otherwise, in order:
 *   1. the nearest look on the element it came from, when that element is inside the page (an app
 *      frame, a block, or the page itself, whichever is nearest);
 *   2. the page's app frame (`.ak-app[data-ak-look]`);
 *   3. the page's own look, `data-ak-look` on <body>, then on <html>. This is how a page with kit
 *      blocks and no app frame (a Classic page) picks one look for its blocks and their layers.
 * The body and <html> as `from` count as no element: document.activeElement is the body when
 * nothing has focus, and that says nothing about where the layer belongs.
 * @param {HTMLElement} node  the layer
 * @param {Element|null} [from]  the element it came from (an anchor, a leaving row), when there is one
 * @returns {HTMLElement} the same node
 */
export function wearLook(node, from) {
  if (!node || node.hasAttribute('data-ak-look')) return node;
  const page = /** @type {(Element|null)[]} */ ([document.body, document.documentElement]);
  const near = from && page.indexOf(from) === -1 && typeof from.closest === 'function'
    ? from.closest('[data-ak-look]') : null;
  const host = near
    || document.querySelector('.ak-app[data-ak-look]')
    || page.find(function (p) { return !!p && p.hasAttribute('data-ak-look'); });
  const look = host ? host.getAttribute('data-ak-look') : null;
  // The property writes the same attribute. A call that takes the page's own text can throw with that text
  // in its message, and CodeQL then follows the message into every component that shows an error (js/xss-through-exception).
  if (look) node.dataset.akLook = look;
  return node;
}

/** The most children one entrance choreographs; later ones appear instantly (the game-kit lesson:
 *  a fifty-row stagger reads as lag, not delight). */
const ENTER_MAX = 12;

/** The ceiling on the last child's entrance delay, whatever the look's beat: an entrance is over
 *  within half a second or it is not an entrance, it is the page loading slowly in front of you. */
const ENTER_SPAN_CAP = 500;

/** The mark an app or a block wears when it wants the kit's default motion to stand down. */
const DEFAULTS_ATTR = 'data-ak-motion-defaults';

let seq = 0;

/** The element builder, shared with the game kit. */
export { el, append };

/**
 * First match, like `document.querySelector` but rooted where you say.
 * @param {string} sel
 * @param {ParentNode} [root]
 * @returns {HTMLElement|null}
 */
export function $(sel, root) {
  return /** @type {HTMLElement|null} */ ((root || document).querySelector(sel));
}

/**
 * Draws a part again and gives the keyboard back to the item that had it. Without this a press on an
 * item that is then drawn as chosen leaves the focus on the page. Items name themselves with `data-ak-key`.
 * @param {Element} root
 * @param {() => void} run
 */
export function keepFocus(root, run) {
  const at = document.activeElement;
  const mine = at && root.contains(at) ? at.closest('[data-ak-key]') : null;
  const key = mine && mine.getAttribute('data-ak-key');
  run();
  if (!key || (mine && mine.isConnected)) return;
  const again = $$('[data-ak-key]', root).find(function (n) { return n.getAttribute('data-ak-key') === key; });
  if (again) again.focus({ preventScroll: true });
}

/**
 * Every match, as a real array.
 * @param {string} sel
 * @param {ParentNode} [root]
 * @returns {HTMLElement[]}
 */
export function $$(sel, root) {
  return Array.prototype.slice.call((root || document).querySelectorAll(sel));
}

/**
 * Empty a node (children only — the node itself stays).
 * @param {Node} node
 * @returns {Node} the same node
 */
export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/**
 * A unique id for aria wiring.
 * @param {string} [prefix]
 * @returns {string}
 */
export function uid(prefix) {
  seq += 1;
  return (prefix || 'ak') + '-' + seq;
}

/** Where the viewer's own motion choice is remembered, and the mark it leaves on the root. */
const MOTION_KEY = 'ak.motion';
const MOTION_ATTR = 'data-ak-motion';

/**
 * Does the viewer ask for less motion? Two voices, and either one is enough: the operating
 * system's own setting, and the kit's switch (data-ak-motion="less" on the root, written by
 * setMotion). Animated components check this and jump to the end state, so the switch reaches
 * every one of them without any of them knowing it exists.
 * @returns {boolean}
 */
export function reducedMotion() {
  if (typeof document !== 'undefined' && document.documentElement
    && document.documentElement.getAttribute(MOTION_ATTR) === 'less') return true;
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Put the motion decision in the viewer's hands: 'less' marks the root so every component here
 * takes its still path, 'auto' hands the decision back to the operating system. The choice is
 * remembered for this origin and announced on the window as 'ak-motion', so a second control (or
 * an app that keeps its own answer) can follow it.
 * @param {'auto'|'less'} mode
 * @returns {'auto'|'less'}  the mode now in force
 */
export function setMotion(mode) {
  const next = mode === 'less' ? 'less' : 'auto';
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute(MOTION_ATTR, next);
  }
  try { localStorage.setItem(MOTION_KEY, next); } catch { /* storage blocked, this page still obeys */ }
  try {
    window.dispatchEvent(new CustomEvent('ak-motion', { detail: { motion: next } }));
  } catch { /* no window to tell */ }
  return next;
}

/**
 * Should this element move at all? Three voices answer, and any one of them is enough to stand
 * the motion down: the viewer (the operating system's setting or the bar's Less-motion switch),
 * the APP (`app({ motion: false })`), and the BLOCK (`motion: false` on a mosaic block) — the last
 * two both leaving the same mark, so a part asks one question rather than three.
 *
 * Every default move in the kit runs through here, which is why an app turns the whole thing off
 * with one option and a single block opts out without touching the app.
 * @param {Element|null|undefined} node
 * @returns {boolean}
 */
export function motionOff(node) {
  if (reducedMotion()) return true;
  if (!node || typeof (/** @type {any} */ (node).closest) !== 'function') return false;
  const marked = /** @type {Element|null} */ (node.closest('[' + DEFAULTS_ATTR + ']'));
  return !!marked && marked.getAttribute(DEFAULTS_ATTR) === 'off';
}

/**
 * Say whether the kit's default motion applies inside this element and everything under it. The
 * mark is an attribute rather than a flag in a closure, so the stylesheet stands down with it and
 * a component built later inside the same box reads the same answer.
 * @param {Element|null} node
 * @param {boolean} on
 * @returns {void}
 */
export function setMotionDefaults(node, on) {
  if (!node) return;
  if (on === false) node.setAttribute(DEFAULTS_ATTR, 'off');
  else node.removeAttribute(DEFAULTS_ATTR);
}

/** Whether the remembered choice has already been put back, so the restore runs exactly once. */
let motionRestored = false;

/**
 * Carry the remembered choice onto the root. Called from this module's own scope, which every
 * part of the kit imports, so the decision is in force before the first component draws rather
 * than from whenever the first control happens to mount.
 * @returns {void}
 */
function restoreMotion() {
  if (motionRestored || typeof document === 'undefined' || !document.documentElement) return;
  motionRestored = true;
  try {
    const saved = localStorage.getItem(MOTION_KEY);
    if (saved === 'less' || saved === 'auto') document.documentElement.setAttribute(MOTION_ATTR, saved);
  } catch { /* storage blocked, the operating system's setting still decides */ }
}
restoreMotion();

/**
 * Resolve a target that may be a selector, an element, or nothing.
 * @param {string|Element|null|undefined} target
 * @param {Element} [fallback]
 * @returns {Element}
 */
export function resolve(target, fallback) {
  if (!target) return fallback || document.body;
  if (typeof target === 'string') return $(target) || fallback || document.body;
  return target;
}

/**
 * What a press may land on that answers a click of its own. The same list as aimeat-viewport's
 * CONTROL (public/cortex-bundled/aimeat-viewport.js); test/unit/pointer-capture-controls.test.ts
 * holds the copies equal.
 */
export const CONTROL_SELECTOR = 'button, a[href], input, select, textarea, label, summary, [contenteditable]:not([contenteditable="false"]), ' +
  '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"]';

/**
 * Whether a press on `target` landed on a control INSIDE `root` (never `root` itself, never one
 * around it). The browser sends a captured pointer's click to the capturing element, so a part
 * that captures such a press at pointerdown takes the click away from the control: the part
 * captures it only once the press moves into a drag.
 * @param {EventTarget|null} target
 * @param {Element} root
 * @returns {boolean}
 */
export function pressedControl(target, root) {
  const t = /** @type {Element|null} */ (target);
  const hit = t && typeof t.closest === 'function' ? t.closest(CONTROL_SELECTOR) : null;
  return !!hit && hit !== root && root.contains(hit);
}

/**
 * Capture a pointer on `node`, best-effort: a synthetic pointer (tests, automation) or one already
 * released has no active pointer, and setPointerCapture throws NotFoundError.
 * @param {Element} node
 * @param {number} pointerId
 */
export function capturePointer(node, pointerId) {
  try { node.setPointerCapture(pointerId); } catch (err) {
    // The drag still runs; without capture it follows the pointer only while it is over the node.
    console.debug('[aimeat-atelier] the pointer could not be captured:', err);
  }
}

/**
 * Add the kit's stylesheet, and optionally the host's own overriding CSS.
 *
 * The `<link>` goes FIRST in `<head>` so anything the host already wrote outranks it; `extraCss`
 * is the HOST's css and is appended LAST so it outranks both. Calling this twice is a no-op for
 * the link and replaces the extra style block.
 *
 * @param {{ href?: string, extraCss?: string }} [opts]
 * @returns {{ link: HTMLLinkElement, style: HTMLStyleElement|null }}
 */
export function injectStyle(opts) {
  const o = opts || {};
  const head = document.head || document.getElementsByTagName('head')[0];
  let link = /** @type {HTMLLinkElement|null} */ (document.getElementById('ak-style'));
  if (!link) {
    link = document.createElement('link');
    link.id = 'ak-style';
    link.rel = 'stylesheet';
    link.href = o.href || '/lib/aimeat-atelier.css';
    head.insertBefore(link, head.firstChild);
  }
  // A look that names a face the operator added to the node gets that face's sheet, once.
  loadAddedFaces(link);
  let style = /** @type {HTMLStyleElement|null} */ (document.getElementById('ak-style-extra'));
  if (o.extraCss) {
    if (!style) {
      style = document.createElement('style');
      style.id = 'ak-style-extra';
      head.appendChild(style);
    }
    style.textContent = o.extraCss;
  }
  return { link: link, style: style };
}

/** Elements currently marked busy, with the function that ends it. */
const busyMap = new WeakMap();

/**
 * Mark a control as working. It answers instantly (spinner + aria-busy) and refuses further
 * clicks until the returned release is called. Calling it twice on one element is a no-op.
 * @param {Element|null} node
 * @returns {() => void}  release
 */
export function busy(node) {
  if (!node) return function () { /* nothing to release */ };
  const known = busyMap.get(node);
  if (known) return known;
  node.classList.add('ak-busy');
  node.setAttribute('aria-busy', 'true');
  const wasDisabled = /** @type {HTMLButtonElement} */ (node).disabled;
  const hadFocus = document.activeElement === node;
  if ('disabled' in node) /** @type {HTMLButtonElement} */ (node).disabled = true;
  const release = function () {
    busyMap.delete(node);
    node.classList.remove('ak-busy');
    node.removeAttribute('aria-busy');
    if ('disabled' in node) /** @type {HTMLButtonElement} */ (node).disabled = !!wasDisabled;
    // Only when nothing else took the focus meanwhile.
    const at = document.activeElement;
    if (hadFocus && !wasDisabled && node.isConnected && (!at || at === document.body)) /** @type {HTMLElement} */ (node).focus({ preventScroll: true });
  };
  busyMap.set(node, release);
  return release;
}

/**
 * Guard every button under a root against double-fire. One listener, capture phase: the first
 * click marks the button busy, a repeat inside the window is swallowed before any handler sees
 * it, and the mark clears when the handler's promise settles or after `ms`.
 *
 * A handler that returns a promise is awaited (return it from your onClick and the spinner lasts
 * exactly as long as the work). Opt one control out with `data-ak-noguard`.
 *
 * @param {string|Element} [target]  Root to delegate from (default: the document).
 * @param {{ ms?: number }} [opts]   Fallback window when no promise is returned (default 700ms).
 * @returns {() => void}  stop guarding
 */
export function guardButtons(target, opts) {
  const root = resolve(/** @type {any} */ (target), document.body) || document.body;
  const ms = (opts && opts.ms) || 700;
  /** @param {Event} ev */
  const onClick = function (ev) {
    const start = /** @type {Element|null} */ (ev.target);
    if (!start || !start.closest) return;
    const btn = start.closest('button, [role="button"], .ak-btn');
    if (!btn || btn.hasAttribute('data-ak-noguard')) return;
    if (busyMap.has(btn)) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
    const release = busy(btn);
    setTimeout(release, ms);
  };
  root.addEventListener('click', onClick, true);
  return function () { root.removeEventListener('click', onClick, true); };
}

/**
 * Hold a control busy for exactly as long as a promise takes. The pairing for an async onClick.
 * @param {Element|null} node
 * @param {Promise<any>|any} work
 * @returns {Promise<any>}
 */
export function whileBusy(node, work) {
  const release = busy(node);
  return Promise.resolve(work).then(
    function (v) { release(); return v; },
    function (e) { release(); throw e; },
  );
}

/**
 * Choreograph one entrance over an element's direct children: fade-rise, staggered, finite.
 * The preset drives distance and pace through `--ak-enter-distance` / `--ak-enter-stagger` /
 * `--ak-motion` on the element; this function only reads them, so a skin changes the feel
 * without a line of JavaScript changing.
 *
 * Runs once; children past ENTER_MAX appear instantly; reduced motion appears instantly; and the
 * LAST child's delay never passes ENTER_SPAN_CAP, so a slow look's beat cannot turn an entrance
 * into a page that seems to be loading in front of the reader.
 * @param {Element|null} root
 * @param {{ max?: number }} [opts]
 * @returns {void}
 */
export function enter(root, opts) {
  if (!root || motionOff(root) || typeof root.animate !== 'function') return;
  const cs = getComputedStyle(root);
  const dist = parseFloat(cs.getPropertyValue('--ak-enter-distance')) || 0;
  const step = parseFloat(cs.getPropertyValue('--ak-enter-stagger')) || 0;
  const span = parseFloat(cs.getPropertyValue('--ak-motion')) || 200;
  if (dist === 0 && step === 0) return;
  const max = (opts && opts.max) || ENTER_MAX;
  const kids = Array.prototype.slice.call(root.children, 0, max);
  // The CURVE is the look's too: `--ak-ease` shapes every entrance (a springy overshoot and a
  // crisp snap are different hands), with the house curve as the floor.
  const ease = (cs.getPropertyValue('--ak-ease') || '').trim() || 'cubic-bezier(0.2, 0.7, 0.3, 1)';
  for (let i = 0; i < kids.length; i++) {
    kids[i].animate(
      [
        { opacity: 0, transform: 'translateY(' + dist + 'px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: span, delay: Math.min(i * step, ENTER_SPAN_CAP), easing: ease, fill: 'backwards' },
    );
  }
}

/**
 * NOTICE ME — one finite attention gesture on one element, for the moment something needs the
 * eye: a refused field shakes, a fresh row pulses, a primary action flashes its ring, a saved
 * card rises. Every gesture is a one-shot Web Animation (two beats at most, no CSS class, no
 * idle repaint); reduced motion is a no-op. Returns whether anything ran, so an app can pair
 * the gesture with words instead of relying on it.
 * @param {Element|string|null} target
 * @param {'pulse'|'shake'|'flash'|'rise'} [kind]
 * @returns {boolean}
 */
export function attention(target, kind) {
  const node = typeof target === 'string' ? document.querySelector(target) : target;
  if (!node || reducedMotion() || typeof node.animate !== 'function') return false;
  const cs = getComputedStyle(node);
  const span = (parseFloat(cs.getPropertyValue('--ak-motion')) || 200) * 1.6;
  // The ring colour comes from the theme or from the element's own ink — never a literal: a
  // hardcoded hex in the kit's JavaScript is exactly what check:libs refuses, and rightly.
  const accent = (cs.getPropertyValue('--ak-accent') || '').trim() || cs.color;
  const gesture = kind || 'pulse';
  if (gesture === 'shake') {
    node.animate([
      { transform: 'translateX(0)' }, { transform: 'translateX(-7px)' }, { transform: 'translateX(7px)' },
      { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(0)' },
    ], { duration: span, easing: 'ease-in-out' });
    return true;
  }
  if (gesture === 'flash') {
    node.animate([
      { boxShadow: '0 0 0 0 ' + accent },
      { boxShadow: '0 0 0 12px transparent' },
    ], { duration: span, iterations: 2, easing: 'ease-out' });
    return true;
  }
  if (gesture === 'rise') {
    node.animate([
      { transform: 'translateY(0) scale(1)' },
      { transform: 'translateY(-8px) scale(1.02)', offset: 0.45 },
      { transform: 'translateY(0) scale(1)' },
    ], { duration: span, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
    return true;
  }
  node.animate([
    { transform: 'scale(1)' },
    { transform: 'scale(1.06)', offset: 0.5 },
    { transform: 'scale(1)' },
  ], { duration: span / 2, iterations: 2, easing: 'ease-in-out' });
  return true;
}

/**
 * KINETIC TYPE — a headline arrives one letter at a time and then behaves. The element's text is
 * split into per-letter (or per-word) spans, each thrown in on the look's spring; after the run
 * the spans are inert text and nothing animates again. The original text stays in the element as
 * one visually hidden copy beside the hidden letters, so a screen reader hears one word, not
 * thirty letters. Finite by
 * construction, a no-op under reduced motion, and refuses long text — one kinetic headline per
 * screen is the rule, and 80 characters is where a headline stops being one.
 * @param {Element|string|null} target
 * @param {{ mode?: 'letters'|'words' }} [opts]  Omitted: the look decides via `--ak-kinetic`.
 * @returns {boolean} whether anything ran
 */
export function kinetic(target, opts) {
  const node = typeof target === 'string' ? document.querySelector(target) : target;
  if (!node || reducedMotion() || typeof node.animate !== 'function') return false;
  if (node.getAttribute('data-ak-kinetic') === 'done') return false;
  const cs = getComputedStyle(node);
  const mode = ((opts && opts.mode) || cs.getPropertyValue('--ak-kinetic') || '').trim();
  if (mode !== 'letters' && mode !== 'words') return false;
  const text = node.textContent || '';
  if (!text.trim() || text.length > 80) return false;
  const span = (parseFloat(cs.getPropertyValue('--ak-motion')) || 200) * 1.8;
  const ease = (cs.getPropertyValue('--ak-ease') || '').trim() || 'cubic-bezier(0.34, 1.56, 0.64, 1)';
  const pieces = mode === 'words' ? text.split(/(\s+)/) : Array.from(text);
  node.setAttribute('data-ak-kinetic', 'done');
  clear(node);
  // The words a screen reader hears, as one hidden copy of the text beside the hidden letters. Not
  // aria-label: on an element with no role (a span inside a heading) it is not allowed, and a
  // reader may skip it (axe aria-prohibited-attr, measured on the pressdrop genre 2026-12-20).
  const said = el('span', {}, text);
  said.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0';
  node.appendChild(said);
  let i = 0;
  for (const piece of pieces) {
    const s = el('span', { 'aria-hidden': 'true' }, piece);
    s.style.display = 'inline-block';
    s.style.whiteSpace = 'pre';
    node.appendChild(s);
    if (!piece.trim()) continue;
    // Each glyph gets its own small throw: depth and twist vary by index so the line lands like
    // a hand of cards, not like a curtain. Everything is transform/opacity and runs once.
    const drop = 22 + (i % 3) * 8;
    const twist = (i % 2 ? 1 : -1) * (3 + (i % 3));
    s.animate(
      [
        { opacity: 0, transform: 'translateY(' + drop + 'px) rotate(' + twist + 'deg)' },
        { opacity: 1, transform: 'translateY(0) rotate(0deg)' },
      ],
      { duration: span, delay: 34 * i, easing: ease, fill: 'backwards' },
    );
    i++;
  }
  return true;
}

/**
 * Count a number up inside an element — the state-change motion for figures. Finite (one run),
 * respects reduced motion (jumps straight to the end), formats through the caller so locales
 * stay the caller's business.
 * @param {Element|null} node
 * @param {number} from
 * @param {number} to
 * @param {{ ms?: number, format?: (n: number) => string }} [opts]
 * @returns {void}
 */
export function countUp(node, from, to, opts) {
  if (!node) return;
  const fmt = (opts && opts.format) || function (n) { return String(Math.round(n)); };
  if (reducedMotion() || from === to || typeof requestAnimationFrame !== 'function') {
    node.textContent = fmt(to);
    return;
  }
  const span = (opts && opts.ms) || 600;
  const t0 = performance.now();
  const tick = function (now) {
    const p = Math.min(1, (now - t0) / span);
    const eased = 1 - (1 - p) * (1 - p);
    node.textContent = fmt(from + (to - from) * eased);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
