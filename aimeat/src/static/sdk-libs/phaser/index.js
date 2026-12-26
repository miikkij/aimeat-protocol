/**
 * @file phaser/index.js
 * @description The aimeat-phaser library (wish-phaser4-design-book-page). Exposes AIMEAT.phaser: the
 *   parts every Phaser 4 game on this node otherwise re-guesses, so a builder gets a good base in
 *   one go and the Atelier kit and Phaser wear the same clothes:
 *
 *     game(spec)              boot a game into an element: fit / resize / fixed scaling, fullscreen
 *                             with the kit's button, resize under an observer, pause on tab hide
 *     theme(el)               the Atelier --ak-* tokens as Phaser colours and fonts
 *     pack / preloadPack      resource packs with a progress bar in the canvas and 404 reporting
 *     textures                generated shapes, tiles and a character with animations (no files)
 *     audio(game)             the bus: master / music / sfx, unlock on a gesture, crossfade, synth
 *     saves(spec)             ONE memory key per player: profile, settings, levels, scores, inventory;
 *                             guest in localStorage until login, then merged; the public leaderboard
 *     controls(scene)         keyboard, gamepad and a touch overlay as one state per frame
 *     hud / toast             score, lives, level, timer on the tokens
 *     menuItems / titleScene / pauseMenu / transition   in-canvas menus with motions, scene moves
 *     platformer / parseMap   an ASCII map becomes a level with arcade physics
 *     settingsPanel           the DOM settings page on Atelier's own form: volumes, fullscreen,
 *                             touch controls, less motion, key bindings, persisted through saves
 *
 *   IT LOADS PHASER FROM THIS NODE, NEVER A CDN (/lib/phaser@4.min.js), reads every colour from
 *   the Atelier tokens on the element it boots into, and reaches the node only through the data
 *   and auth libraries the app itself loaded (window.AIMEAT.data / .auth), so a game runs signed
 *   out as a guest and keeps its saves in the browser until the person signs in.
 * @structure the AIMEAT.phaser surface, assembled from boot.js · assets.js · audio.js · save.js ·
 *   controls.js · hud.js · menus.js · level.js · settings.js
 * @usage
 *   <link rel="stylesheet" href="/lib/aimeat-phaser.css">
 *   <script src="/v1/libs/aimeat-phaser.js"></script>
 *   const P = AIMEAT.phaser;
 *   const h = await P.game({ parent: '#stage', scale: 'fit', fullscreen: 'button', scenes: [play] });
 * @version-history
 *   v1.9.0 — 2026-12-27 — The status, the trophies and the level editor follow the player who is signed in
 *     (saves().onPlayerChange), a net() packet's sender is the one the node names, and link.host() gives
 *     the host's peer id (save.js, status.js, achievements.js, editor.js, net.js).
 *   v1.8.0 — 2026-12-24 — saves() follows the account that is signed in (save.js).
 *   v1.7.1 — 2026-12-23 — The built-in words of the editor, the designers and the game's own controls
 *     follow the page's language (words.js, words-tools.js).
 *   v1.7.0 — 2026-12-19 — The platformer level and the actor report 'jump', once per launch and
 *     with true for a double jump (level.js, sprites-actor.js).
 *   v1.6.0 — 2026-12-08 — saves({ board }) keeps the leaderboard in a row space of the app's own space
 *     (AIMEAT.appSpace.rows): one row per player, the higher best kept by the node, read by a guest too.
 *   v1.5.0 — 2026-12-08 — saves().leaderboard() reads every player's public score (discover()
 *     instead of the caller-only search). net({ visitors: true }) lets players who are not signed
 *     in join a room a signed-in player opened to visitors. A library pack's `data` entries arrive
 *     as the pack's json (aimeat-assets 1.1.0).
 *   v1.4.0 — 2026-11-28 — safeTop(scene) (inset.js): on the kit's stage frame the page bar is
 *     drawn over the play field, and everything the library pins to the top edge stays clear of
 *     it. Sharp drawing also under 'resize'; the remaining generated textures (sprite sheets,
 *     particles, the medal, the world marker, the minimap) are drawn at the screen's density.
 *   v1.3.0 — 2026-11-28 — Sharp drawing: game({ sharp: true }) draws at the device pixels the
 *     screen shows the game in (sharp.js), with the design size still the unit of every scene.
 *     Generated tiles, the character, the HUD heart and the parallax layers follow the screen's
 *     density; on the kit's stage frame the play field is the page.
 *   v1.2.0 — 2026-09-02 — Wave two (wish-phaser-fx-sprites-parallax-worldmap): fx (particle presets
 *     on the theme: weather, bursts, followers), parallax (generated layer stacks, presets, time
 *     of day; the platformer's backdrop takes them), sprites (generated animated sheets,
 *     animations from real strips, the actor with its state machine, sprites from an
 *     aimeat-assets library), worldMap and worldMapScene (the overworld: nodes, paths, walker,
 *     locks, stars, fog).
 *   v1.1.0 — 2026-09-02 — The game programme (wish-aimeat-assets-and-game-programme): juice (shake,
 *     hit-stop, flash, bursts, numbers, combo, slowmo, pop, trail), net (players together over
 *     the realtime pack: inputs and state deltas, host by lowest id), mobile (orientation prompt,
 *     safe area, wake lock, install), fromLibrary (an aimeat-assets library as the pack) and the
 *     levelEditor (rows the platformer plays, saved to the game's key).
 *   v1.0.0 — 2026-09-02 — Initial: boot, theme, packs, textures, audio, saves, controls, hud,
 *     menus, transitions, the platformer and the settings panel.
 */
import { attach } from '../_core/namespace.js';
import { ensurePhaser, theme, game } from './boot.js';
import { safeTop } from './inset.js';
import { pack, preloadPack, fromLibrary, textures } from './assets.js';
import { audio } from './audio.js';
import { chiptune } from './chiptune.js';
import { juice } from './juice.js';
import { net } from './net.js';
import { mobile } from './mobile.js';
import { levelEditor } from './editor.js';
import { fx } from './fx.js';
import { parallax } from './parallax.js';
import { dayNight } from './daynight.js';
import { spriteSheet, animations, actor, spriteFromLibrary } from './sprites.js';
import { worldMap, worldMapScene } from './worldmap.js';
import { tileWorld, minimap } from './tileworld.js';
import { status } from './status.js';
import { achievements, trophyRoom } from './achievements.js';
import { dialogue } from './dialogue.js';
import { cutscene } from './cutscene.js';
import { fxDesigner, parallaxDesigner } from './designer.js';
import { boss } from './boss.js';
import { brain, behaviours, pathfind } from './ai.js';
import { saves } from './save.js';
import { controls } from './controls.js';
import { hud, toast } from './hud.js';
import { menuItems, titleScene, pauseMenu, transition } from './menus.js';
import { platformer, parseMap } from './level.js';
import { settingsPanel } from './settings.js';

const phaser = {
  /**
   * The library version. It MUST match the newest entry in /lib/aimeat-phaser.css's version
   * history; e2e-libs.ts fails when the two drift.
   */
  version: '1.9.0',

  // ── Boot and the look, and how far the page's bar reaches over the play field ──
  ensurePhaser, theme, game, safeTop,

  // ── Assets (a pack by hand, or an aimeat-assets library through fromLibrary) ──
  pack, preloadPack, fromLibrary, textures,

  // ── Sound: the bus, and a tune generated on it ──
  audio, chiptune,

  // ── Feel, players together, phones ──
  juice, net, mobile,

  // ── The DOM panels: the level editor, and the two designers that tune fx and parallax live ──
  levelEditor, fxDesigner, parallaxDesigner,

  // ── Effects, backdrops, sprites and the overworld ──
  fx, parallax, dayNight, spriteSheet, animations, actor, spriteFromLibrary, worldMap, worldMapScene,
  tileWorld, minimap,

  // ── The player's status, trophies, talk ──
  status, achievements, trophyRoom, dialogue, cutscene,

  // ── Enemies that think, and the boss fight ──
  brain, behaviours, pathfind, boss,

  // ── Saves, controls, HUD ──
  saves, controls, hud, toast,

  // ── Menus and scene moves ──
  menuItems, titleScene, pauseMenu, transition,

  // ── Levels ──
  platformer, parseMap,

  // ── The settings page (DOM, on the Atelier kit when present) ──
  settingsPanel,
};

attach('phaser', phaser);
