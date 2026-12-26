/**
 * @file phaser/editor-cells.js
 * @description How the level editor (editor.js) draws one mark: the theme token of each kind, the
 *   colour an app's own legend entry asks for, and the shape itself. The shapes are the ones level.js
 *   generates its stand-in textures from, so the palette, the grid and the running game agree.
 * @structure ROLE · AS_LETTER · colourOf(mark, paint) · letterOn(…) · drawCell(ctx, mark, paint, px, py, size)
 * @usage  Internal to the library: editor.js imports drawCell from here.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: moved out of editor.js unchanged (the 800-line rule).
 */

/** An entry of the legend as the editor keeps it. @typedef {{ char: string, kind: string, label: string, colour?: string }} Mark */

/** Which theme token draws each kind. The seven platformer kinds mirror level.js's own TINT_ROLE,
 *  so a level looks in the editor the way it looks in play. */
const ROLE = {
  ground: 'line', brick: 'inkDim', spike: 'err', coin: 'warn',
  enemy: 'accent', spawn: 'ch1', goal: 'ok', empty: 'surface',
};

/** Kinds drawn as their own mark rather than as a shape. */
const AS_LETTER = { spawn: true, goal: true };

/**
 * The colour one mark is drawn in. An app may name a KIND ('coin') or a token ('ch2', 'accent'),
 * and either resolves through the same theme, so no colour is ever written into a game.
 * @param {Mark} mark @param {Record<string, string>} paint  theme.css()'s token → colour map
 * @returns {string}
 */
function colourOf(mark, paint) {
  const named = mark && mark.colour;
  if (named && ROLE[named] && paint[ROLE[named]]) return paint[ROLE[named]];
  if (named && paint[named]) return paint[named];
  return paint[ROLE[mark ? mark.kind : 'empty']] || paint.ink;
}

/** One character centred in a cell, in whatever colour the caller has set. @returns {void} */
function letterOn(ctx, text, font, px, py, size) {
  ctx.font = Math.round(size * 0.72) + 'px ' + font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, px + size / 2, py + size * 0.54);
}

/**
 * Paint one mark into a 2D context: the same shapes level.js generates its stand-in textures from,
 * so the palette, the grid and the running game agree. A kind this module has no shape for is a
 * filled square wearing its own mark, which is what level.js assumes of an app's own legend entry.
 * @param {CanvasRenderingContext2D} ctx @param {Mark|null} mark
 * @param {Record<string, string>} paint @param {number} px @param {number} py @param {number} size
 * @returns {void}
 */
export function drawCell(ctx, mark, paint, px, py, size) {
  ctx.fillStyle = paint.surface;
  ctx.fillRect(px, py, size, size);
  const kind = mark ? mark.kind : 'empty';
  if (!mark || kind === 'empty') return;
  const mid = size / 2;
  ctx.fillStyle = colourOf(mark, paint);
  if (kind === 'coin') {
    ctx.beginPath();
    ctx.arc(px + mid, py + mid, Math.max(2, size * 0.3), 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'spike') {
    ctx.beginPath();
    ctx.moveTo(px, py + size);
    ctx.lineTo(px + mid, py + size * 0.2);
    ctx.lineTo(px + size, py + size);
    ctx.fill();
  } else if (AS_LETTER[kind]) {
    letterOn(ctx, mark.char, paint.fontMono, px, py, size);
  } else {
    ctx.fillRect(px, py, size, size);
    ctx.fillStyle = paint.surface;
    if (kind === 'brick') {
      ctx.fillRect(px, py + mid - size * 0.04, size, size * 0.08);
      ctx.fillRect(px + mid - size * 0.04, py, size * 0.08, mid);
      ctx.fillRect(px + size * 0.21, py + mid, size * 0.08, mid);
    } else if (kind === 'enemy') {
      const r = Math.max(1, size * 0.09);
      ctx.beginPath();
      ctx.arc(px + size * 0.34, py + size * 0.4, r, 0, Math.PI * 2);
      ctx.arc(px + size * 0.66, py + size * 0.4, r, 0, Math.PI * 2);
      ctx.fill();
    } else if (!ROLE[kind]) {
      letterOn(ctx, mark.char, paint.fontMono, px, py, size);
    }
  }
}
