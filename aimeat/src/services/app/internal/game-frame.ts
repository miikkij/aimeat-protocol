/**
 * @file src/services/app/internal/game-frame.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a publish says about a GAME whose play field is not the page, and about a
 *   Phaser game that loads the bare engine without the node's Phaser base.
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
 *   (/v1/libs/aimeat-phaser.js) or the engine itself (/lib/phaser@<major>.min.js); it is told when
 *   no `frame: 'stage'` is in it. A fork of a Design Book genre is left alone: a game genre is a
 *   designed page of its own, with its stage in it. A game on another engine (aimeat-three, a
 *   canvas of its own) is not read: nothing in its bytes says whether its scene fills the window.
 *
 *   THE BARE ENGINE IS A SECOND WARNING. A page that loads /lib/phaser@<major>.min.js and not the
 *   base writes its own scaling, saves, sound bus, settings page, transitions and dialogue, and
 *   each later request becomes more code of its own. On 2026-12-08 a published story game built
 *   that way kept its saves in one browser key after the owner had decided on account saves, and
 *   the two checks that read such pages were both quiet: this file read only pages with the base,
 *   and the hand-rolled audio rule did not match an aliased AudioContext constructor (appdev
 *   pitfall games/phaser-game-without-aimeat-phaser). The engine stays allowed: the warning names
 *   what the base already does and asks the builder to tell the owner which module it replaces.
 * @structure gameFrameFindings(html) → AppArtifactFinding[]
 * @usage const hints = gameFrameFindings(html);   // services/app/publish.ts, with the other hints
 * @version-history
 *   2026-12-16 — The script and meta tags are read in one pass (utils/html-tag-scan.ts): the
 *     `<script\b[^>]*…` patterns were quadratic on a page of unclosed openers (secaudit 2026-12,
 *     portion 23, C1).
 *   v1.1.0 — 2026-12-08 — A page that loads the bare Phaser engine without the base is a game too
 *     (the stage-frame warning reads it), and it is told that the base exists (pitfall
 *     game-without-phaser-base; wish-julkaisu-varoittaa-phaser-pelist-ilman-aimeat-phaseria).
 *   v1.0.0 — 2026-11-28 — Initial (wish-atelier-peliss-pelin-kym-on-koko-sivu-ei-verkkosivu-jonka-si).
 */
import type { AppArtifactFinding } from '../../app-record/artifact-finding.js';
import { metaMatchAfterName, tagAttributes } from '../../../utils/html-tag-scan.js';

const PITFALL = 'game-in-a-page';
const BARE_ENGINE_PITFALL = 'game-without-phaser-base';

/** A `<script>` tag's attribute text loads the Phaser base the node serves. */
const LOADS_PHASER = /\bsrc\s*=\s*["'][^"']*\/v1\/libs\/aimeat-phaser\.js/i;
/** A `<script>` tag's attribute text loads the vendored engine itself (/lib/phaser@4.min.js, the deprecated @3 file). */
const LOADS_ENGINE = /\bsrc\s*=\s*["'][^"']*\/lib\/phaser@\d+(?:\.min)?\.js/i;
/** The page names the kit's stage frame in an app() spec. */
const STAGE_FRAME = /\bframe\s*:\s*["']stage["']/;
/** The register's value, read after the name in its meta tag. */
const REGISTER_CONTENT = /content\s*=\s*["']([^"']*)["']/i;

export function gameFrameFindings(html: string): AppArtifactFinding[] {
  // The script tags are read in one pass (utils/html-tag-scan.ts) and each tag is tested on its own:
  // `<script\b[^>]*…` over the whole page ran from every `<script` to the end of a page that closed
  // none of them, which a 1 MB page took 43 s to answer (secaudit 2026-12, portion 23, C1).
  const scripts = tagAttributes(html, 'script');
  const base = scripts.some(attrs => LOADS_PHASER.test(attrs));
  const engine = !base && scripts.some(attrs => LOADS_ENGINE.test(attrs));
  if (!base && !engine) return [];
  if (/^genre-/.test(metaMatchAfterName(html.slice(0, 8192), 'aimeat-register', REGISTER_CONTENT)?.[1]?.trim() ?? '')) return [];
  const out: AppArtifactFinding[] = [];
  if (engine) out.push(bareEngineFinding());
  if (!STAGE_FRAME.test(html)) out.push(pageFrameFinding());
  return out;
}

function bareEngineFinding(): AppArtifactFinding {
  return {
    pitfall: BARE_ENGINE_PITFALL,
    severity: 'warn',
    message: 'This is a Phaser game on the bare engine (`/lib/phaser@….min.js`) without the node\'s Phaser base. '
      + 'Load `/v1/libs/aimeat-phaser.js` instead, which loads the engine for you, and start from the game shell '
      + '(`aimeat_app_template_get { id: "shell-phaser-game" }`, skill `node:aimeat-phaser`). The base already does what a game '
      + 'otherwise writes by hand: `game({ sharp: true })` scales sharp text and pixel art to the screen, `saves()` keeps one save per '
      + 'player and moves a guest save into the account at sign-in, `audio()` and `settingsPanel()` give master, music and effects '
      + 'volumes, `transition()`, `dialogue()`, `cutscene()`, `worldmap()`, `pauseMenu()`, `hud()` and `controls()` the rest, and '
      + '`preloadPack()` loads art and data from files instead of the page. If one module does not fit, replace that module and '
      + 'tell the owner which one and why.',
    url: `/v1/appdev/pitfalls/${BARE_ENGINE_PITFALL}`,
  };
}

function pageFrameFinding(): AppArtifactFinding {
  return {
    pitfall: PITFALL,
    severity: 'warn',
    message: 'This is a Phaser game, and its play field is not the page: the app() call names no `frame: \'stage\'`, '
      + 'so the canvas is one block in a scrolling page column. In a game the play field fills the whole window under the bar '
      + '(`AIMEAT.atelier.app({ …, frame: \'stage\' })`, as the game shell does), and everything a player needs while playing is drawn '
      + 'over it, inside the game: the HUD, the menus, the dialogue, the touch controls. Take out the heading row, the caption row, '
      + 'the row of HTML buttons and the footer beside the canvas. Tell the owner when you leave it as a page on purpose.',
    url: `/v1/appdev/pitfalls/${PITFALL}`,
  };
}
