/**
 * @file atelier/events-drag.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Moving and stretching a drawn event with the mouse, with a finger and with the keyboard. The three end in
 *   the same call, so what one can do the others can.
 *
 *     mouse      drag the event; its lower edge stretches it
 *     finger     press and hold, then drag; a press that slides at once scrolls the page as before
 *     keyboard   Space picks the event up, the arrows move it, Shift with an arrow changes the end, Enter saves,
 *                Escape puts it back; leaving the event puts it back too
 *
 *   The listeners stand on the root and find the event by `data-ak-event`, so a drawing made again needs no new ones.
 *   While something is held the drawing is not made again: `held()` says so and `free()` is called after.
 * @structure mover(root, hooks) → { held, destroy }
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { capturePointer } from './dom.js';

/** A mouse that moves less than this has pressed, not dragged. */
const SLACK = 4;
/** A finger that moves more than this before the hold is scrolling. */
const SLIDE = 10;
const HOLD_MS = 350;
const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

/**
 * @param {HTMLElement} root
 * @param {{
 *   item: (node: HTMLElement) => any,
 *   can: (item: any, how: 'move'|'resize') => boolean,
 *   grab: (item: any, how: 'move'|'resize', ev: PointerEvent) => (ev: PointerEvent) => any,
 *   step: (item: any, next: any, key: string, how: 'move'|'resize') => any,
 *   show: (item: any, next: any, how: 'move'|'resize') => void,
 *   hide: () => void,
 *   drop: (item: any, next: any, how: 'move'|'resize') => void,
 *   said: (item: any, next: any, state: 'held'|'back') => void,
 *   free: () => void,
 * }} hooks  `grab` answers a function from the pointer to the new place, `step` the place after one key
 */
export function mover(root, hooks) {
  /** @type {{ item: any, node: HTMLElement, how: 'move'|'resize', next: any, keys: boolean, stretched?: boolean }|null} */
  let held = null;
  /** @type {{ node: HTMLElement, how: 'move'|'resize', x: number, y: number, id: number, ev: PointerEvent, timer: any, touch: boolean }|null} */
  let pressed = null;
  /** @type {((ev: PointerEvent) => any)|null} */
  let place = null;
  let quietTill = 0;

  const nodeOf = (/** @type {any} */ target) => /** @type {HTMLElement|null} */ (target && target.closest ? target.closest('[data-ak-event]') : null);

  function take(/** @type {HTMLElement} */ node, /** @type {'move'|'resize'} */ how, /** @type {boolean} */ keys) {
    const item = hooks.item(node);
    if (!item || !hooks.can(item, how)) return false;
    held = { item: item, node: node, how: how, next: null, keys: keys };
    node.setAttribute('data-ak-held', '');
    return true;
  }

  /** End it: `keep` saves the new place. @param {boolean} keep */
  function end(keep) {
    const h = held;
    held = null; place = null;
    letGo();
    if (!h) return;
    h.node.removeAttribute('data-ak-held');
    hooks.hide();
    if (keep && h.next) hooks.drop(h.item, h.next, h.stretched ? 'resize' : h.how);
    else if (h.keys) hooks.said(h.item, null, 'back');
    hooks.free();
  }

  function letGo() { if (pressed) clearTimeout(pressed.timer); pressed = null; }

  function start(/** @type {PointerEvent} */ ev) {
    if (!pressed) return;
    const p = pressed;
    if (!take(p.node, p.how, false)) { letGo(); return; }
    clearTimeout(p.timer);
    capturePointer(root, p.id);
    place = hooks.grab(/** @type {any} */ (held).item, p.how, p.ev);
    follow(ev);
  }

  function follow(/** @type {PointerEvent} */ ev) {
    if (!held || !place) return;
    const next = place(ev);
    if (next) { held.next = next; hooks.show(held.item, next, held.how); }
  }

  const onDown = function (/** @type {PointerEvent} */ ev) {
    if (held && held.keys) end(false);
    if (ev.button !== 0 || pressed || held) return;
    const node = nodeOf(ev.target);
    if (!node) return;
    const item = hooks.item(node);
    const edge = !!(/** @type {Element} */ (ev.target)).closest('[data-ak-grip]');
    const how = edge && item && hooks.can(item, 'resize') ? 'resize' : 'move';
    if (!item || !hooks.can(item, how)) return;
    const touch = ev.pointerType !== 'mouse';
    pressed = { node: node, how: how, x: ev.clientX, y: ev.clientY, id: ev.pointerId, ev: ev, touch: touch, timer: touch ? setTimeout(function () { start(ev); }, HOLD_MS) : null };
  };
  const onMove = function (/** @type {PointerEvent} */ ev) {
    if (held && !held.keys) { follow(ev); return; }
    if (!pressed || ev.pointerId !== pressed.id) return;
    const far = Math.hypot(ev.clientX - pressed.x, ev.clientY - pressed.y);
    if (pressed.touch) { if (far > SLIDE) letGo(); } else if (far > SLACK) start(ev);
  };
  const onUp = function (/** @type {PointerEvent} */ ev) {
    if (held && !held.keys) {
      follow(ev);
      // The browser still sends the click of this press, and a drag is not a press on the event.
      quietTill = Date.now() + 400;
      end(true);
      return;
    }
    if (pressed && ev.pointerId === pressed.id) letGo();
  };
  const onCancel = function () { if (held && !held.keys) end(false); else letGo(); };
  const onClick = function (/** @type {MouseEvent} */ ev) {
    if (Date.now() > quietTill) return;
    quietTill = 0;
    ev.stopPropagation(); ev.preventDefault();
  };
  /** Not passive: while an event is held the page does not scroll under it. */
  const onTouch = function (/** @type {TouchEvent} */ ev) { if (held && ev.cancelable) ev.preventDefault(); };
  const onMenu = function (/** @type {Event} */ ev) { if ((held && !held.keys) || (pressed && pressed.touch)) ev.preventDefault(); };

  const onKey = function (/** @type {KeyboardEvent} */ ev) {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (!held) {
      const node = nodeOf(ev.target);
      if (ev.key !== ' ' || !node) return;
      const item = hooks.item(node);
      const how = item && hooks.can(item, 'move') ? 'move' : 'resize';
      if (!take(node, how, true)) return;
      ev.preventDefault();
      hooks.said(item, null, 'held');
      return;
    }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(false); return; }
    if (!held.keys) return;
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); end(true); return; }
    if (ARROWS.indexOf(ev.key) < 0) return;
    ev.preventDefault(); ev.stopPropagation();
    const how = ev.shiftKey || !hooks.can(held.item, 'move') ? 'resize' : 'move';
    if (!hooks.can(held.item, how)) return;
    const next = hooks.step(held.item, held.next, ev.key, how);
    if (!next) return;
    held.next = next;
    // Moved and then stretched is a new start and a new end, which the app saves as a stretch.
    if (how === 'resize') held.stretched = true;
    hooks.show(held.item, next, how);
    hooks.said(held.item, next, 'held');
  };
  /** Firefox clicks a button at the key's release, whatever its press did. */
  const onKeyUp = function (/** @type {KeyboardEvent} */ ev) { if (ev.key === ' ' && held && held.keys) ev.preventDefault(); };
  const onLeave = function (/** @type {FocusEvent} */ ev) { if (held && held.keys && nodeOf(ev.target) === held.node) end(false); };

  /** @type {[string, any, any?][]} */
  const all = [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onCancel], ['click', onClick, true],
    ['touchmove', onTouch, { passive: false }], ['contextmenu', onMenu], ['keydown', onKey], ['keyup', onKeyUp], ['focusout', onLeave]];
  all.forEach(function (l) { root.addEventListener(l[0], l[1], l[2]); });
  return {
    /** Whether an event is held now. */
    held: function () { return !!held; },
    destroy: function () { letGo(); held = null; all.forEach(function (l) { root.removeEventListener(l[0], l[1], l[2]); }); },
  };
}
