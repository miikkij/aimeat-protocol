/**
 * @file src/data/app-templates/game-shell.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The GAME shell template body: the Atelier shell with a Phaser 4 game inside it,
 *   built on the served aimeat-phaser base (/v1/libs/aimeat-phaser.js). A builder forks this and
 *   gets a title screen, a playable level from an ASCII map, a pause menu, a settings page, a save
 *   record and a public leaderboard already wired together, so the work left is the map, the words
 *   and the look rather than the plumbing.
 *
 *   IT LIVES IN ITS OWN FILE rather than in shells.ts because the body is long: the four classic
 *   shells are twenty lines of head plus a boot, this one is a whole small game, and shells.ts is
 *   already at 332 lines against the 800-line cap.
 *
 *   THE COMMENTS IN THE BODY ARE THE PRODUCT. Each one says either REPLACE (the map, the world's
 *   words, the colours) or KEEP (the physics: audio only after a gesture, one save key per player,
 *   no CDN, generated textures unless a pack is declared). A builder who reads nothing else still
 *   ships a game that behaves.
 * @structure SHELL_PHASER_GAME
 * @usage  import { SHELL_PHASER_GAME } from './app-templates/game-shell.js';
 * @version-history
 *   v1.3.0 — 2026-11-28 — The game is drawn sharp (the screen's own pixels, not a stretched
 *     picture), its tiles are 45 so twelve rows fill the 540 view, the first level is 44 columns
 *     and scrolls, and the title and each level have generated music.
 *   v1.2.0 — 2026-11-28 — The shell uses the kit's stage frame: the play field fills the window
 *     under the bar, the footer line is gone and the controls hint is the small line in the title
 *     screen's corner. Two games built from the shell by one builder read as a web page with a game in it
 *     (a column, heading and caption rows, a row of HTML buttons), beside a game whose scene is
 *     the page (Jouni, 2026-11-28).
 *   v1.1.1 — 2026-11-15 — The title screen's comment names three menu items, not three doors.
 *   v1.1.0 — 2026-09-05 — The register meta `custom:game`: a game's screen is the canvas, so the
 *     shell commits to its own register rather than a Design Book genre, and passes the gate.
 *   v1.0.0 — 2026-09-02 — Initial: the shell-phaser-game template (Atelier shell + aimeat-phaser).
 */

// ── The GAME shell (Atelier track) ───────────────────────────────────
// Atelier's app shell carries the bar, the sign-in pill and the designed states; aimeat-phaser
// carries everything a Phaser game otherwise re-guesses. The app between them is the map, the
// words and the look. {{app}} is the memory namespace, replaced when the template is forked.

export const SHELL_PHASER_GAME = `<!DOCTYPE html>
<!-- AIMEAT App Manifest
name: {{app}}
version: 1.0.0
description: {{one-line description, REQUIRED for publishing}}
entry: index.html
-->
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />
  <meta name="aimeat-app" content="{{app}}.html" />
  <meta name="aimeat-track" content="atelier" />
  <meta name="aimeat-register" content="custom:game" />
  <meta name="aimeat-scopes" content="memory:read memory:write" />
  <meta name="aimeat-locales" content="en" />
  <title>{{Game Title}}</title>
  <!-- The kit first, then the game's own frame and controls: both read the same --ak-* tokens,
       so the canvas wears whatever look, palette and light/dark mode the page is wearing. -->
  <link href="/lib/aimeat-atelier.css" rel="stylesheet" type="text/css" />
  <link href="/lib/aimeat-phaser.css" rel="stylesheet" type="text/css" />
  <style>
    /* REPLACE: the bar is part of the game. Give its title the game's own lettering: a face, a
       colour, a shadow, an emblem before it. Everything else in the bar stays the kit's. */
    .ak-app__title {
      color: var(--ak-accent);
      text-transform: uppercase;
      text-shadow: 2px 2px 0 var(--ak-ink);
    }
  </style>
  <script src="/lib/aimeat-boot.js"></script>
</head>
<body>
  <script src="/v1/libs/aimeat-auth.js"></script>
  <script src="/v1/libs/aimeat-data.js"></script>
  <script src="/v1/libs/aimeat-atelier.js"></script>
  <!-- KEEP: this loads the engine itself from THIS node on first use. Never link a CDN: a game
       that fetches phaser from the internet stops working on a private node, and the node's own
       copy is the version everything else here was proven against. -->
  <script src="/v1/libs/aimeat-phaser.js"></script>
  <script>
    var K = AIMEAT.atelier;
    var P = AIMEAT.phaser;

    /* ─────────────────────────────────────────────────────────────────────────────────────
       REPLACE: the world's words. Everything a player reads is in these five lines.
       ───────────────────────────────────────────────────────────────────────────────────── */
    var APP = '{{app}}';                       // the memory namespace; the save is {{app}}.save
    var TITLE = 'RIDGE RUN';
    var SUB = 'a night on the ridge';
    var HINT = 'Arrows or WASD to move, Space to jump, Escape to pause.';   // shown on the title screen's bottom edge
    var LOOK = 'broadcast';                    // vivid | poster | terminal | stage | riso | ...

    /* KEEP: THE LEVEL FILLS THE VIEW. The game is 960 by 540 units and a map is twelve rows, so a
       tile is 45: the ground sits on the bottom edge, the sky reaches the top, and a map wider
       than 21 columns scrolls. A level smaller than the view is a picture in a corner of an
       empty screen. Change the two together: rows times TILE is the view's height. */
    var TILE = 45;

    /* ─────────────────────────────────────────────────────────────────────────────────────
       REPLACE: the levels. One ASCII map per level, and the map IS the level format: twelve
       lines of text you can read, diff and edit without a tool.
         #  ground      =  brick        ^  spike       o  coin
         E  enemy       P  spawn        G  goal        .  nothing
       Any extra mark you name in a legend becomes a solid tile of its own kind.
       ───────────────────────────────────────────────────────────────────────────────────── */
    var LEVELS = [
      {
        name: 'The ridge',
        /* KEEP THE FIRST LEVEL OPEN: one clear way along the ground from P to G, with each hazard
           jumped in the open and two rows of air under every platform. The platforms above are a
           second way and hold the extra coins. A first level whose visible way ran into the enemy,
           with a one-row gap under the last platform, read as impossible. */
        map: [
          '............................................',
          '............................................',
          '......o..................o..................',
          '.....===................====.........o......',
          '...........o.......................=====....',
          '..........====.......o......................',
          '..o.................====.........o..........',
          '.===...........................====.........',
          '............................................',
          'P.....o...E.....^^.....o....E.....^^^....G..',
          '############################################',
          '############################################',
        ],
      },
      {
        name: 'The quarry',
        map: [
          '..........................',
          '.....o....o....o..........',
          '....===..===..===.........',
          '..........................',
          '..o...............o.......',
          '.===.....E......====......',
          '.........=====............',
          '......o..............o....',
          '....====....^^^.....===...',
          'P..........======......G..',
          '#######.......############',
          '#######.......############',
        ],
      },
    ];

    /* ─────────────────────────────────────────────────────────────────────────────────────
       KEEP: ONE memory key per player. Not one per score and not one per level. The node
       allows a thousand keys per person, so a key per run fills a player's whole allowance
       inside a year of playing. This single record holds the profile, the settings, every
       level's unlock and best, and the recent scores. It works signed out, keeping the file
       in this browser, and merges that guest file into the person's own memory once, the
       first time they sign in.
       ───────────────────────────────────────────────────────────────────────────────────── */
    var store = P.saves({
      app: APP,
      version: 1,
      defaults: { levels: { l0: { unlocked: true } } },
    });

    var handle = null;   // the booted game
    var bus = null;      // the sound bus
    var tune = null;     // the music playing now
    var wanted = null;   // the music asked for before the bus existed
    var pad = null;      // the live scene's control state, for the settings page
    var at = 0;          // which level is being played

    /* The shell: the bar with the sign-in pill, the light/dark and less-motion controls, and
       the designed loading / empty / error states. KEEP requireLogin false: that is what makes
       this a game rather than a form. It plays immediately, asks for nothing, and the save
       follows the person into their own memory whenever they decide to sign in.

       KEEP frame 'stage': THE PLAY FIELD IS THE PAGE. It fills the whole window under the bar
       and never scrolls, and everything a player needs while playing is drawn OVER it, inside
       the game: the HUD, the menus, the dialogue, the touch controls. Do not put a heading
       row, a caption row, a row of buttons or a footer beside the canvas, and do not hold the
       game to a column: that is a web page with a game in it, and it does not feel like one. */
    var a = K.app({
      title: TITLE,
      tagline: SUB,
      look: LOOK,
      requireLogin: false,
      frame: 'stage',
      onReady: function () { boot(); },
    });

    var started = false;
    function boot() {
      // onReady runs again when someone signs in mid-game: that second load is the merge.
      if (started) { store.load(); return; }
      started = true;
      a.status('loading', { title: 'Loading' });
      store.load().then(startGame, function (err) {
        a.status('error', {
          title: 'The game could not start',
          hint: String((err && err.message) || err),
          onRetry: function () { started = false; boot(); },
        });
      });
    }

    /* KEEP: A GAME HAS MUSIC, AND IT COSTS NO FILE. P.chiptune writes a tune from a style and a
       seed, so the title and every level have their own, and the same seed is the same tune on
       every visit. It plays through the bus, so the Settings sliders and the mute reach it, and
       it waits by itself until the browser allows sound.
       REPLACE the styles and seeds, or play a real track instead: declare it in a pack and call
       bus.playMusic('theme', { loop: true, fade: 600 }). Use only music you may publish (your
       own, CC0, or CC BY with the author named in the app's About text). */
    function music(style, seed) {
      wanted = { style: style, seed: seed };
      if (!bus) return;
      var old = tune;
      if (old) { old.stop(400); setTimeout(function () { old.destroy(); }, 700); }
      tune = P.chiptune(bus, { style: style, seed: seed });
      tune.play();
    }

    function startGame() {
      a.status('none');

      /* The title screen is a SCENE CONFIG, so it goes into the scenes array like any other
         scene and nothing is built until Phaser starts it. Three menu items: play, change the
         settings, look at the board. An item with a scene name moves there; an item with an
         onPick runs your code. */
      var title = P.titleScene({
        key: 'title',
        title: TITLE,
        sub: SUB,
        motion: 'stagger',        // stagger | slide | zoom | typewriter
        titleMotion: 'kinetic',   // drop | kinetic | typewriter
        backdrop: 'stars',        // grid | stars | none
        version: HINT,            // the small line on the title screen's bottom edge: how to play
        onCreate: function () { music('title', 3); },
        items: [
          { label: 'Play', scene: 'play' },
          { label: 'Settings', onPick: function () { openSettings(); } },
          { label: 'Leaderboard', onPick: function () { openBoard(); } },
        ],
      });

      P.game({
        parent: a.main,
        width: 960,
        height: 540,
        scale: 'fit',            // KEEP: the design size, whole, inside the stage, which is the window under the bar
        /* KEEP sharp: the game is DRAWN at the size the screen shows it, in the screen's own
           pixels, so text and shapes have clean edges in any window and on any display. Your
           code does not change: 960 by 540 stays the unit, and you lay out from this.scale.width
           and this.scale.height. Without it the 960 by 540 picture is stretched to the window,
           and every edge goes soft or jagged.
           Pixel art instead? Add pixelArt: true and it stays blocky with even pixels. */
        sharp: true,
        fullscreen: 'button',    // KEEP: the kit's button in the frame's corner; Escape leaves
        pauseOnHide: true,       // KEEP: the loop sleeps while the tab is hidden
        physics: 'arcade',
        gravity: { y: 1260 },
        scenes: [title, { key: 'play', create: createPlay }],
      }).then(function (h) {
        handle = h;
        bus = P.audio(h.game);
        bus.apply(store.settings());
        if (wanted) music(wanted.style, wanted.seed);
        /* KEEP: a browser makes no sound until a person has clicked, tapped or typed, and a bus
           that queues everything up for later plays it all at once when the lock lifts. So the
           unlock happens on the first real gesture and never before. */
        var unlock = function () { if (bus) bus.unlock(); };
        h.frame.addEventListener('pointerdown', unlock, { once: true });
        window.addEventListener('keydown', unlock, { once: true });
      }, function (err) {
        a.status('error', { title: 'The game could not start', hint: String((err && err.message) || err) });
      });
    }

    /* The play scene. Everything in here is the example level: replace the body, keep the shape. */
    function createPlay() {
      var scene = this;
      var level = LEVELS[at];

      /* KEEP: the art is GENERATED, so the game runs with no files at all and the page carries
         no base64. When you have real art, declare a pack instead and delete these two lines:
           var art = P.pack({ id: 'art', base: BASE, images: { sky: 'sky.png' } });   // BASE: the public folder your files are in
           preload: function () { P.preloadPack(this, art); }
         A data: URI is refused by the pack on purpose: it is paid for on every load, forever. */
      /* REPLACE: the tile colours. They are read from the look, so the world changes with it; a
         number in place of true gives a kind its own colour. */
      var look = P.theme(scene.game.canvas);
      P.textures.tiles(scene, {
        size: TILE,
        kinds: { ground: look.inkDim, brick: true, spike: true, coin: true, goal: true, enemy: look.ch1 },
      });
      P.textures.character(scene, { key: 'hero', width: TILE, height: Math.round(TILE * 1.25) });

      pad = P.controls(scene, { touch: 'auto', gamepad: true });
      var hud = P.hud(scene, { lives: 3 });
      hud.level(level.name);
      hud.score(0);
      music('level', at + 1);   // each level its own tune

      var score = 0;
      var lvl = P.platformer(scene, {
        map: level.map,
        tile: TILE,
        controls: pad,
        camera: 'follow',
        /* REPLACE: the world behind the level. A generated backdrop in layers that move at
           different speeds: hills | night | city | sea | forest | desert | cave, at day | dusk |
           night, and a seed that redraws it. No file is loaded. */
        parallaxBackdrop: { preset: 'hills', time: 'day', seed: 4 },
        gravity: 1260,
        player: { speed: 310, jump: 620 },   // REPLACE: how your character feels (a jump clears three tiles)
      });
      // The level's own ground is the ground, so the backdrop's strip of earth is taken out.
      if (lvl.backdrop) lvl.backdrop.set({ layers: { ground: false } });

      lvl.on('coin', function (n) {
        score = n * 10;
        hud.score(score);
        if (bus) bus.synth('coin');   // the coin sound: a synth voice, no file to ship
      });
      lvl.on('die', function () { if (bus) bus.synth('hit'); });
      lvl.on('goal', function () {
        if (bus) bus.synth('win');
        // KEEP: the best per level goes into the one save record, written once, at the goal.
        var improved = store.levels.best('l' + at, score);
        store.levels.unlock('l' + (at + 1));
        store.score(score);
        store.save();
        P.toast(scene, improved ? 'New best: ' + score : 'Finished: ' + score);
        scene.time.delayedCall(900, function () {
          at = (at + 1) % LEVELS.length;
          P.transition(scene, 'play', { kind: 'wipe' });
        });
      });

      // The pause menu opens over the running scene. Escape and the pad's pause both reach it.
      pad.on('pause', function () {
        P.pauseMenu(scene, {
          controls: pad,
          onSettings: function () { openSettings(); },
          onQuit: function () { P.transition(scene, 'title', { kind: 'iris', colour: 'accent' }); },
        });
      });

      scene.events.on('update', function () { pad.update(); lvl.update(); });
    }

    /* KEEP: a side panel is a DOM dialog and the game still hears the keyboard behind it, because
       Phaser listens on the window rather than on the canvas. So the game's keys are switched off
       while a panel is open and back on when it closes. Sleeping the whole loop instead looks
       like it works and is not: the keys pressed while it slept are delivered in a burst on the
       wake, and the menu behind the panel acts on every one of them. */
    function holdKeys(on) {
      var kb = handle && handle.game && handle.game.input ? handle.game.input.keyboard : null;
      if (kb) kb.enabled = !on;
    }

    /* KEEP: a panel opened from an in-canvas menu opens on the NEXT tick, never inside the key
       press that asked for it. A modal dialog focuses its first control, and the browser then
       hands that same Enter to it as a click: the panel opened and shut in two frames, which
       looks exactly like a menu item that does nothing. */
    function openPanel(spec) {
      var d = K.drawer(spec);
      holdKeys(true);
      setTimeout(function () { d.open(); }, 0);
      return d;
    }

    /* The settings page is DOM in a side panel, not another in-canvas menu: a slider, a switch
       and a rebind button are controls the browser and every assistive technology already
       understand. There is no Save button because every change lands at once, on the bus and in
       the save record, under the same field names the bus reports. */
    function openSettings() {
      var panel = null;
      var d = openPanel({
        side: 'right',
        title: 'Settings',
        body: function (host) {
          panel = P.settingsPanel({ target: host, audio: bus, controls: pad, saves: store, game: handle });
        },
        onClose: function () {
          if (panel) panel.destroy();
          holdKeys(false);
          d.destroy();
        },
      });
    }

    /* The board reads every player's public score record. The save itself stays private: only
       the small subset the store publishes (name, best, level) is ever readable by anyone else. */
    function openBoard() {
      var d = openPanel({
        side: 'right',
        title: 'Leaderboard',
        body: function (host) {
          host.appendChild(K.el('p', { class: 'ak-section__hint' }, store.isGuest()
            ? 'You are playing as a guest, so this browser is keeping your best. Sign in from the bar and it moves into your own memory, and your name joins the board.'
            : 'Your best is on the board.'));
          var rows = K.list({ target: host, items: [], empty: { title: 'Nobody on the board yet' } });
          store.leaderboard({ limit: 10 }).then(function (top) {
            rows.set({ items: (top || []).map(function (r, i) {
              return { id: String(i), title: r.name || r.owner || 'Player', meta: String(r.best) };
            }) });
          }, function () { /* a board nobody can read is an empty board, never a broken screen */ });
        },
        onClose: function () {
          holdKeys(false);
          d.destroy();
        },
      });
    }
  </script>
</body>
</html>`;
