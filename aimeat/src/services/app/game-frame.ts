/**
 * @file src/services/app/game-frame.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a publish says about a GAME whose play field is not the page.
 *
 *   The game shell (data/app-templates/game-shell.ts) boots its page with the kit's stage frame:
 *   the canvas fills the whole window under the bar, and the HUD, the menus and the controls are
 *   drawn over it. On 2026-11-28 two games built from the shell by one builder kept the default
 *   page frame and added to it: an app bar, a second title row, the canvas in a bordered box in a
 *   1150 px column, a caption row, a row of HTML buttons and the platform's mark row. Each part
 *   was allowed, and together they read as a web page with a game in it. Nothing said so: the
 *   structure page called the layout chosen, and the plan's own note said the play field fills
 *   the screen.
 *
 *   A WARNING, read from the page's bytes. A game here is a page that loads the Phaser base
 *   (/v1/libs/aimeat-phaser.js); it is told when no `frame: 'stage'` is in it. A fork of a Design
 *   Book genre is left alone: a game genre is a designed page of its own, with its stage in it.
 *   A game on another engine (aimeat-three, a canvas of its own) is not read: nothing in its bytes
 *   says whether its scene fills the window.
 * @structure gameFrameFindings(html) → AppArtifactFinding[]
 * @usage const hints = gameFrameFindings(html);   // services/app/publish.ts, with the other hints
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial (wish-atelier-peliss-pelin-kym-on-koko-sivu-ei-verkkosivu-jonka-si).
 */
import type { AppArtifactFinding } from './artifact-lint.js';

const PITFALL = 'game-in-a-page';

/** The page loads the Phaser base the node serves. */
const LOADS_PHASER = /<script\b[^>]*\bsrc\s*=\s*["'][^"']*\/v1\/libs\/aimeat-phaser\.js/i;
/** The page names the kit's stage frame in an app() spec. */
const STAGE_FRAME = /\bframe\s*:\s*["']stage["']/;
/** The register a page declares in its head. */
const REGISTER = /<meta\b[^>]*name\s*=\s*["']aimeat-register["'][^>]*content\s*=\s*["']([^"']*)["']/i;

export function gameFrameFindings(html: string): AppArtifactFinding[] {
  if (!LOADS_PHASER.test(html)) return [];
  if (STAGE_FRAME.test(html)) return [];
  if (/^genre-/.test(REGISTER.exec(html.slice(0, 8192))?.[1]?.trim() ?? '')) return [];
  return [{
    pitfall: PITFALL,
    severity: 'warn',
    message: 'This is a game on the Phaser base, and its play field is not the page: the app() call names no `frame: \'stage\'`, '
      + 'so the canvas is one block in a scrolling page column. In a game the play field fills the whole window under the bar '
      + '(`AIMEAT.atelier.app({ …, frame: \'stage\' })`, as the game shell does), and everything a player needs while playing is drawn '
      + 'over it, inside the game: the HUD, the menus, the dialogue, the touch controls. Take out the heading row, the caption row, '
      + 'the row of HTML buttons and the footer beside the canvas. Tell the owner when you leave it as a page on purpose.',
    url: `/v1/appdev/pitfalls/${PITFALL}`,
  }];
}
