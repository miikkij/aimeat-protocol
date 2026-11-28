/**
 * @file phaser/inset.js
 * @description How much of the play field's top edge lies under the page's bar, in the game's
 *   own units.
 *
 *   ON THE KIT'S STAGE FRAME THE BAR OF A GAME IS DRAWN OVER THE PLAY FIELD (boot.css): it has
 *   no ground of its own, the scene shows through it, and the play field reaches the top of the
 *   window. Whatever a game pins to its top edge (the score, the lives, a boss bar, a minimap)
 *   would then sit under the title and the bar's buttons. safeTop() is the distance to stay
 *   clear by, and every module of this library that pins something to the top edge adds it.
 *
 *   IT IS MEASURED, NOT ASSUMED: the bar's bottom edge against the canvas's top edge, turned
 *   into game units by the canvas's own scale. On a page with no such bar, or where the bar
 *   lies over a letterbox band and not over the picture, the answer is 0 and nothing moves.
 * @structure safeTop(scene) → number
 * @usage
 *   import { safeTop } from './inset.js';
 *   label.setY(pad + safeTop(scene));
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial.
 */

/**
 * @param {any} scene
 * @returns {number} game units from the top edge that the page's bar covers; 0 when none
 */
export function safeTop(scene) {
  const canvas = scene && scene.game ? scene.game.canvas : null;
  if (!canvas || typeof canvas.closest !== 'function' || typeof canvas.getBoundingClientRect !== 'function') return 0;
  const app = canvas.closest('.ak-app--stage');
  const bar = app ? app.querySelector('.ak-app__bar') : null;
  if (!bar) return 0;
  const c = canvas.getBoundingClientRect();
  const b = bar.getBoundingClientRect();
  if (c.height < 1) return 0;
  const over = b.bottom - c.top;
  if (over <= 0) return 0;
  const unit = scene.scale && scene.scale.height ? scene.scale.height / c.height : 1;
  return Math.ceil(over * unit);
}
