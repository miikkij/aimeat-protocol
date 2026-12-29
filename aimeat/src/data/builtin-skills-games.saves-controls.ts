/**
 * @file src/data/builtin-skills-games.saves-controls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two of the seven game skills: `aimeat-phaser-saves` (one memory key per player, the
 *   guest-to-signed-in merge, the version gate and the public board) and
 *   `aimeat-phaser-controls-hud` (keyboard, gamepad and touch as one state, the HUD, the toast and
 *   the settings page).
 *
 *   THE SAVES SKILL CARRIES THE 1000-KEY RULE because that is the mistake this whole shape exists
 *   to prevent: a key per score fills a person's allowance inside a year, and the fix is not a
 *   bigger budget, it is one record.
 * @structure PHASER_SAVES_SKILL · PHASER_CONTROLS_HUD_SKILL
 * @usage import { PHASER_SAVES_SKILL, PHASER_CONTROLS_HUD_SKILL } from './builtin-skills-games.saves-controls.js';
 * @version-history
 *   v1.4.3 -- 2026-12-29 -- aimeat-phaser-controls-hud, the touch overlay: a control of the game's own
 *     used while another finger is down acts on pointerdown (a second finger makes no click). Additive.
 *   v1.4.2 -- 2026-12-27 -- aimeat-phaser-saves: store.onPlayerChange (phaser save.js 1.5.0).
 *   v1.4.1 -- 2026-12-26 -- aimeat-phaser-controls-hud: the node names the sender of a packet, and the
 *     example compares it with link.host() before it applies the host's snapshot.
 *   v1.4.0 -- 2026-12-24 -- aimeat-phaser-saves: the store follows the account by itself (phaser save.js
 *     1.4.0); the instruction to call load() again after a sign-in is gone.
 *   v1.3.3 -- 2026-12-23 -- aimeat-phaser-controls-hud: the settings page is in the page's language.
 *   v1.3.2 -- 2026-12-23 -- aimeat-phaser-controls-hud: the touch buttons are named in the page's language.
 *   v1.3.1 -- 2026-12-09 -- aimeat-phaser-saves: `board` in the spec table, a new game names it, and the
 *     adopt tool leaves the players' saves and scores where they are (app space phase 5).
 *   v1.3.0 -- 2026-12-08 -- aimeat-phaser-saves: saves({ board }) keeps the board in a row space of the
 *     app's own space (phaser save.js 1.3.0).
 *   v1.2.0 -- 2026-12-08 -- aimeat-phaser-saves: the board reads with discover(), never search();
 *     aimeat-phaser-controls-hud: net({ visitors: true }) for players who are not signed in
 *     (phaser save.js 1.2.0, net.js 1.2.0).
 *   v1.1.1 -- 2026-11-28 -- aimeat-phaser-controls-hud: the HUD hangs below the part of the page's
 *     bar that lies over the play field (hud.js v1.1.0, inset.js).
 *   v1.1.0 -- 2026-09-19 -- The content audit of 2026-09-19. Three of the controls skill's gotchas
 *     taught traps that boot.js v1.1.1 and settings.js v1.1.0 had already removed: the gamepad
 *     plugin is on by default now (and the old text told the reader to build the Phaser.Game by
 *     hand), and the panel applies the stored touch and motion choices when it is built. The saves
 *     skill said the guest merge happens on sign-in without saying that nothing re-runs `load()`.
 *     net() is documented here because its payload IS the controls state.
 *   v1.0.0 -- 2026-09-02 -- Initial, written against phaser/save.js, phaser/controls.js,
 *     phaser/hud.js and phaser/settings.js at aimeat-phaser 1.0.0.
 */
import type { BuiltinSkill } from './builtin-skills.js';

/** One memory key per player: the state, the merge, the version gate, the board. */
export const PHASER_SAVES_SKILL: BuiltinSkill = {
  name: 'aimeat-phaser-saves',
  visibility: 'public',
  skillMd: `---
name: aimeat-phaser-saves
description: "Saving a Phaser game on an AIMEAT node with AIMEAT.phaser.saves(): the whole save file as ONE private memory key, guest play in the browser merged in at sign-in, the version gate for an older file, levels unlocked and starred, the running score, settings, and the public leaderboard through a second key. Includes the 1000-keys-per-person rule that decides this shape. Triggers on: save, savegame, save file, high score, leaderboard, progress, unlock level, stars, inventory, settings persistence, guest, sign in merge, migration, tallennus, pisteet, ennätys, tulostaulu, kenttien avaus, edistyminen, vieras."
license: MIT
metadata:
  audience: agent
---

# Saving a game: one key per player

The whole save file is ONE private memory record and the board row is ONE public one. That is
not a convention, it is the budget: 1024 kB per value and 1000 keys per person, so a key per
score would fill a player's whole allowance inside a year of playing.

\`saves()\` works signed OUT. The file is stored in the browser under \`ak.phaser.<key>\`, every
method behaves the same, nothing throws and nothing asks the player to sign in.

## Quick Start

\`\`\`js
const store = AIMEAT.phaser.saves({ app: 'ridge', version: 1 });
const state = await store.load();

store.levels.unlock('1-2');                 // true the first time
if (store.levels.best('1-1', 4200)) toast('New best');
store.score(50);                            // running total for this session
store.settings({ music: 0.4 });
await store.save();                         // writes collapse into one request

const top = await store.leaderboard({ limit: 10 });
\`\`\`

## Core Concepts

### The spec

| Field | Required | Meaning |
|---|---|---|
| \`app\` | yes | the key prefix, e.g. \`'ridge'\` |
| \`version\` | yes | the shape's version, for the gate below |
| \`key\` | no | the private key. Default \`app + '.save'\` |
| \`defaults\` | no | extra fields a fresh save starts with |
| \`migrate\` | no | \`(old, fromVersion) => newShape\` |
| \`public\` | no | \`(state) => object\`, the subset published to the board |
| \`board\` | no | a row space of the app's own space that holds the board (below); a new game names one |

The public key is always \`app + '.score'\` and is not configurable.

### The state

\`\`\`js
{
  version: 1,
  profile: { name: '' },
  settings: {},
  levels: { '1-1': { unlocked: true, stars: 2, best: 4200 } },
  scores: [4200, 3800],       // the 20 best sessions, highest first
  inventory: {},
  // plus whatever the spec's defaults added
}
\`\`\`

Those six fields are always present: a stored file missing one gets it back on load. Anything
else you put there is kept and never removed.

### The surface

\`load()\` · \`get()\` · \`set(patch)\` · \`save()\` · \`levels\` · \`score\` · \`settings(patch?)\` ·
\`isGuest()\` · \`onChange(fn)\` · \`leaderboard({ limit })\` · \`destroy()\`.

- **\`levels\`**: \`unlock(id)\` returns true when it was closed until now; \`isUnlocked(id)\`;
  \`stars(id)\` reads and \`stars(id, n)\` records a better rating, returning whether it improved;
  \`best(id, score)\` returns whether it beat what was there; \`get(id)\` gives the record or null.
- **\`score(n)\`** adds to the running session total and returns it, raising the all-time
  \`best\` when the total passes it. \`score()\` with no argument just reports.
  **\`score.reset()\`** ends the run: the session total is filed under \`scores\` and the
  accumulator goes back to zero. It returns the score it just filed.
- **\`settings(patch)\`** merges and saves; \`settings()\` returns a COPY, so changing what you
  got back changes nothing.
- **\`onChange(fn)\`** fires on every change, also when another player's file has taken the place of
  the one on the screen, and returns the function that stops listening.

### The guest-to-signed-in merge

When a person signs in, the store loads their file by itself and folds the browser copy into it;
you call \`load()\` once, when the game starts. The node's copy is the base, because that is the one the player has been building on
their other devices; the guest copy only ever RAISES something:

- \`levels\`: \`unlocked\` is a union, \`stars\` and \`best\` take the higher of the two.
- \`best\`: the higher.
- \`scores\`: both lists concatenated, sorted, the top 20 kept.
- \`settings\`, \`inventory\`, \`profile.name\`: the node's copy wins.

The guest copy is then cleared, so the merge happens exactly once.

### Another person at the same browser

When a different account signs in on the page, or the person signs out, the store puts the
progress not yet written aside for the player who made it, takes the new player's file and calls
\`onChange\`. One player's progress is never written to another's file, and what was put aside goes
to the node the next time its player is here. **Draw the menu and the level list again in
\`onChange\`**, because they still show the player before; the running score starts from zero.
\`onPlayerChange((now, left) => { })\` says that the player changed, before the new file is read
(an account name each, \`''\` for a guest): drop there what the game holds of the player who left,
and give the next one the items a new run starts with.

### The version gate

- Same version: used as it is.
- Older: through \`migrate(old, fromVersion)\` when you gave one, then stamped with the new
  version. A \`migrate\` that throws is caught and the stored file is kept untouched.
- **Newer**: kept exactly as it is, with a warning, and NOT downgraded. A build that silently
  rewrites a newer save is how a player loses a season.

### The board

\`leaderboard({ limit })\` reads everyone's \`<app>.score\` records through
\`AIMEAT.data.discover\` (up to 200 of them) and returns rows of
\`{ owner, name, best, level, updated }\`, highest first. Discovery lists other people's public
records, so it needs somebody signed in: a guest, and a page with no memory library, gets an
empty list rather than an error, because a board is decoration and a game is not. Never build a
board on \`AIMEAT.data.search\`: it reads only the caller's own records, so each player would see
their own score alone.

What goes in that public record is \`spec.public(state)\`. The default publishes
\`{ name, best, level, updated }\` and nothing else, so a save is never published wider than it
meant to be.

**The app's own board (better).** Pass \`board: 'scores'\`, load \`aimeat-app-space.js\`, and declare
the row space in the app's data map, in \`space.rows\`:
\`{ name: 'scores', audience: 'public', append: 'users', onePerUser: true, rankBy: 'best', keep: 'higher' }\`.
The public subset is then a row of the app's own board (\`AIMEAT.appSpace.rows('scores')\`) instead
of a record in each player's memory: the app owns the board, the node keeps each player's best, and
\`leaderboard()\` reads it best first also for a guest. A row there carries \`mine\` for the player's
own row and an empty \`owner\`: a reader never learns whose the other rows are. Without the library or
the declaration the store keeps the public key as above.

**A new game names \`board\`.** The public-key board is for the games built before it: they keep
working. The adopt tool (\`aimeat_app_space_adopt\`) moves an older game's files and asset manifest
into its space, never the players' saves or their \`<app>.score\` records, which are each player's
own. Skill \`node:aimeat-app-space\` has the row spaces and the data map's \`space.rows\`.

## Common Patterns

### A named player on the board

\`\`\`js
const store = AIMEAT.phaser.saves({ app: 'ridge', version: 1 });
await store.load();
if (!store.get().profile.name) store.set({ profile: { name: askedName } });
\`\`\`

### Publishing a level with the score

\`state.level\` is not one of the six named fields and the library never sets it. If you want
the board to show which level the best came from, set it yourself, or write your own subset:

\`\`\`js
const store = AIMEAT.phaser.saves({
  app: 'ridge', version: 2,
  public: (s) => ({ name: s.profile.name, best: s.best || 0, level: s.lastLevel || null, updated: new Date().toISOString() }),
});
\`\`\`

### Migrating a shape

\`\`\`js
AIMEAT.phaser.saves({
  app: 'ridge', version: 3,
  migrate(old, from) {
    if (from < 2) old.inventory = { keys: old.keys || 0 };
    return old;
  },
});
\`\`\`

### Ending a run

\`\`\`js
level.on('goal', async () => {
  const finished = store.score.reset();
  store.levels.best(currentLevel, finished);
  await store.save();
  const board = await store.leaderboard({ limit: 5 });
});
\`\`\`

## Events

| Call | Fires |
|---|---|
| \`onChange(fn)\` | on every change to the state, with the live state object |

There is no "saved" event. \`save()\` returns a promise that resolves when the write went out,
and every caller inside the same 300 ms window gets the same promise.

## Gotchas and Common Mistakes

1. **Never write \`AIMEAT.data.set\` for anything a save holds.** One key per score is the
   mistake this module exists to prevent: 1000 keys per person, and a schedule that writes
   \`keys_per_day × 365\` over 1000 has the wrong shape.
2. **\`load()\` before anything else.** \`get()\` before a load returns the empty default and
   your first \`set()\` will then be merged over it, not over the player's real file.
3. **\`get()\` returns the LIVE object.** Read it; change it through \`set()\`, \`settings()\`
   or \`levels.*\` so the change is reported and written.
4. **\`score(n)\` is not \`hud.score(n)\`.** One adds to a total, the other displays a number.
   \`hud.score(store.score())\` is the pairing.
5. **\`score.reset()\` files nothing when the total is zero**, and returns 0.
6. **Writes are debounced by 300 ms.** Call \`save()\` on every pickup if you like; one request
   goes out. But a page that unloads inside that window loses the last burst, so \`await
   store.save()\` at a level end and call \`destroy()\` when you tear the game down: it flushes
   what is pending.
7. **The public row is only rewritten when the subset actually changed.** \`updated\` is left out
   of that comparison on purpose, or every save would publish a new row.
8. **\`leaderboard()\` filters by key.** Discovery matches a key prefix, so \`<app>.scores\` would
   come along with \`<app>.score\`; only the exact key is a board row. Do not widen that yourself.
9. **\`spec.storage\` is reserved.** Only \`'auto'\` is understood and nothing reads it today.
10. **Signed out is not an error state.** \`isGuest()\` tells you; use it to offer a sign-in, not
    to refuse play.
`,
};

/** Input as one state, the HUD, the toast and the DOM settings page. */
export const PHASER_CONTROLS_HUD_SKILL: BuiltinSkill = {
  name: 'aimeat-phaser-controls-hud',
  visibility: 'public',
  // The learned appdev pitfall the touch overlay section says (services/appdev/internal/pitfall-covers.ts).
  coversPitfalls: [{ at: 'node:aimeat-phaser-controls-hud#the-touch-overlay', pitfalls: ['games/second-finger-makes-no-click'] }],
  skillMd: `---
name: aimeat-phaser-controls-hud
description: "Input and the heads-up display for a Phaser 4 game on an AIMEAT node: AIMEAT.phaser.controls() folds keyboard, gamepad and an on-screen touch pad into one state per frame with press edges and rebinding; hud() and toast() draw score, lives, level, timer and a passing message on the page's own colours; settingsPanel() is the DOM settings page; net() puts that same input state on the wire so two people play one game. Triggers on: input, controls, keyboard, arrow keys, WASD, gamepad, joystick, touch controls, virtual joystick, rebind, key bindings, HUD, score display, lives, timer, toast, settings page, multiplayer, two players, room, näppäimet, ohjaimet, peliohjain, kosketusohjaus, näppäinasetukset, pistenäyttö, asetukset, moninpeli, kaksinpeli."
license: MIT
metadata:
  audience: agent
---

# One input state, and what shows on top of the game

## Quick Start

\`\`\`js
function create() {
  this.c = AIMEAT.phaser.controls(this, { touch: 'auto' });
  this.hud = AIMEAT.phaser.hud(this, { lives: 3, level: 'Ridge 1-1' });
  this.c.on('pause', () => AIMEAT.phaser.pauseMenu(this, { controls: this.c }));
}
function update() {
  this.c.update();                       // read the frame FIRST
  if (this.c.left) player.x -= 3;
  if (this.c.justPressed('jump')) jump();
  player.x += this.c.axis.x * 3;          // the analog version of the same thing
}
AIMEAT.phaser.toast(this, 'Checkpoint reached', { tone: 'ok' });
\`\`\`

## Core Concepts

### The seven actions

\`left\` \`right\` \`up\` \`down\` \`jump\` \`action\` \`pause\`, plus \`axis: { x, y }\` running
-1 to 1. Whatever the player is holding, a scene reads \`c.left\` and never asks which device
said so.

The default scheme, as Phaser key names:

| Action | Keys |
|---|---|
| left | \`LEFT\`, \`A\` |
| right | \`RIGHT\`, \`D\` |
| up | \`UP\`, \`W\` |
| down | \`DOWN\`, \`S\` |
| jump | \`SPACE\`, \`UP\`, \`W\` |
| action | \`X\`, \`K\`, \`ENTER\` |
| pause | \`ESC\`, \`P\` |

### The options

| Option | Default | Meaning |
|---|---|---|
| \`keyboard\` | true | read the keys at all |
| \`wasd\` | true | keep the letter keys in the scheme; false drops W, A, S and D from every action |
| \`gamepad\` | true | read a connected pad; see the gotcha below |
| \`touch\` | \`'auto'\` | \`'auto'\` shows the overlay on a coarse pointer, \`true\` always, \`false\` never |
| \`scheme\` | the table above | \`{ jump: ['SPACE', 'Z'] }\` replaces just that action |
| \`touchTarget\` | the canvas's parent | where the overlay mounts |
| \`deadZone\` | 0.2 | stick travel that counts as nothing |

### The surface

\`update()\` · \`justPressed(name)\` · \`on(name, fn)\` · \`rebind(name, keys)\` · \`bindings()\` ·
\`showTouch(on)\` · \`vibrate(ms)\` · \`destroy()\`.

\`update()\` is the whole contract: it reads the keyboard, the pad and the overlay, folds them
into the state, and works out which actions were pressed on THIS frame. The booleans are a
snapshot, so read them after the call and never before it.

\`justPressed(name)\` and the \`on(name, fn)\` handlers are exactly one frame wide, and both
depend on \`update()\` having run.

\`vibrate(ms)\` returns whether anything happened, so pair a buzz with something visible rather
than relying on it.

### The touch overlay

A stick pad on the left and two round buttons (Jump, Act) on the right, named in the
page's language (en, fi, es), mounted over the canvas as ordinary DOM and styled by the library's stylesheet on the page's own colours. Only
the parts themselves take pointer events, so a tap between them still reaches the game, and
each part sets \`touch-action: none\` so dragging the stick never scrolls the page behind it.

**A control of your own that is used while another finger is down acts on \`pointerdown\`.** A
browser makes a click only from the first finger on the screen: with a thumb on the stick, a
button that waits for \`click\` (or \`AIMEAT.input.tappable\`) never fires. Listen to \`pointerdown\`
(and \`pointerup\` or \`pointercancel\` for a held button, with \`setPointerCapture\`), call
\`preventDefault\` there, and give the element \`touch-action: none\`. Keep \`click\` for menus.

Whether it SHOWS is a stylesheet question: the module writes \`data-ak-touch="auto|on|off"\`
and the media query answers \`auto\`, so a device that changes its pointer mid-session needs
nothing re-run.

A quick tap that arrives and leaves between two frames is latched and still counts for exactly
one frame, never for two.

### hud(scene, opts)

Score top left in the display face, lives under it as drawn hearts, level and clock top right.
Everything follows the camera at \`setScrollFactor(0)\` and a high depth, so it stays put while
the level scrolls under it. On the kit's stage frame the page's bar is drawn over the play
field, and the figures hang below the part of it that covers the top edge
(\`AIMEAT.phaser.safeTop(scene)\`, read again on every resize).

| Option | Meaning |
|---|---|
| \`score\` \`lives\` \`level\` \`time\` | starting values |
| \`depth\` | default 900 |
| \`pad\` | the inset, default 14 |
| \`themeFrom\` | the element whose colours style it |

Methods: \`score(v)\` · \`lives(n)\` · \`level(text)\` · \`time(seconds)\` (shown as \`m:ss\`) ·
\`message(text, ms)\` · \`set({ score, lives, level })\` · \`destroy()\`.

A figure that CHANGES gets one short scale pop and stops. Nothing animates while the game sits
still.

### toast(scene, text, opts)

One line up the middle: it arrives, holds, rises and fades away, removing itself.
\`{ ms, y, depth, rise, tone, themeFrom }\`, where \`tone\` is \`'ok'\`, \`'warn'\` or \`'err'\` and
decides the pill's edge colour. Returns the container, in case you want it gone sooner.

### settingsPanel(spec)

The settings page as DOM beside the canvas, on the Atelier kit's own form when the page has
the kit and on the same class names when it does not.

\`\`\`js
const panel = AIMEAT.phaser.settingsPanel({
  target: '#settings',
  audio: bus, controls: c, saves: store, game: h,
  sections: ['audio', 'display', 'controls', 'motion'],   // the default, and the order
});
panel.refresh();   // re-read every control from the game
panel.destroy();
\`\`\`

Sound (three sliders and a mute), Display (fullscreen), Controls (the on-screen pad switch and
a rebind row per action), Motion (less motion), plus Reset to defaults. Every change takes effect
immediately and is written through \`saves.settings()\`; there is no Save button, because a
volume slider you have to confirm is a slider that lies to you. Its words and the key names are in
the page's language (en, fi, es); the stored binding keeps Phaser's key name.

Rebinding arms a ONE-SHOT key listener: the next key is taken, the listener is gone whatever
happens, and Escape leaves the binding as it was. A rebind REPLACES the whole list for that
action, because the person pressed one key and expects that key to be the answer.

## The second player: net(spec)

\`AIMEAT.phaser.net()\` puts the state above on the wire, over the node's own realtime rooms. It
belongs in this skill because its payload IS the controls state: what is sent is "this player is
holding left and jump", and each peer runs its own copy of the game on those inputs.

\`\`\`html
<script src="/lib/realtime.js"></script>
\`\`\`

\`\`\`js
const link = AIMEAT.phaser.net({
  room: 'ridge-1', app: 'ridge', name: 'Ada',
  onPeer: (peer, joined) => list(peer.id, peer.name, joined),
  onInput: (peerId, i) => { remote[peerId] = i; },
  onState: (peerId, s) => { if (peerId === link.host()) applyHostSnapshot(s); },
});
const { id, room, isHost } = await link.connect();
// in update(): c.update(); link.sendInput({ l: c.left, r: c.right, j: c.jump });
if (link.isHost()) link.sendState(world, { every: 100 });
\`\`\`

| Field | Meaning |
|---|---|
| \`room\` | the room's NAME; peers asking for the same name in the same app join the same room |
| \`app\` | the app type the room is filed under, so two different games never share a room |
| \`name\` | what this player is called. Default \`'player'\` |
| \`rate\` | milliseconds between input packets. Default 30 |
| \`onPeer\` | \`(peer, joined) => void\`, where \`peer\` is \`{ id, name }\` |
| \`onInput\` \`onState\` \`onMessage\` | \`(peerId, payload) => void\` |
| \`onClose\` | \`({ code, reason }) => void\` |

Handle: \`connect()\` (resolves \`{ id, room, isHost }\`) · \`leave()\` · \`peers()\` (rows of
\`{ id, name, latency }\`) · \`sendInput(input)\` · \`sendState(state, { every })\` ·
\`send(msg)\` · \`host()\` (the host's peer id) · \`isHost()\` · \`id()\` · \`destroy()\`. The three
senders return whether a packet went out now.

**It sends input and state, never frames.** \`sendInput()\` goes out at most once per \`rate\`
and only when the input CHANGED, so a player holding right for ten seconds costs one packet; a
change that arrives inside the window is held and sent as the window closes, so the last input of
a press never goes missing. \`sendState()\` has its own slower window, 100 ms by default, and is
the HOST's snapshot of the shared world.

**The host is the lowest peer id present.** Every peer sorts the same list the same way and
reaches the same answer with no election traffic, and the next id up takes over when the host
leaves. **The node names the sender**: the \`peerId\` a handler gets is the connection the packet
came from, so nobody sends in another player's name. What the packet says is still only the
sender's word, and every peer may call \`sendState()\`, so compare \`peerId\` with \`link.host()\`
before you apply a snapshot of the shared world. Leave the comparison out only in a game where each
player publishes their own part of it, and then apply a state to that player's part alone.

**Players who are not signed in.** \`net({ ..., visitors: true })\` lets them play. A signed-in
player's \`connect()\` makes the room open to visitors (where the node's operator allows visitor
rooms: \`GET /v1/realtime/rooms\` answers \`visitor_rooms\`), and a player with no session joins
that room. A visitor never makes a room, so somebody signed in opens it first; a visitor who
arrives earlier is told so in words. Peers that joined as visitors carry \`visitor: true\`; treat
what they send as untrusted input, which is what the host is for anyway.

\`connect()\` rejects with a sentence naming the fix when \`/lib/realtime.js\` is not on the page,
when nobody is signed in and the link was not made with \`visitors: true\`, when a visitor finds no
room open to visitors, or when \`room\` or \`app\` is missing.

## Events

| Call | Fires |
|---|---|
| \`c.on('jump', fn)\` | on the press edge, during \`c.update()\` |
| \`scene.scale.on('resize', …)\` | the HUD already listens and re-lays out its right-hand column |

## Gotchas and Common Mistakes

1. **The gamepad plugin is on unless you turn it off.** \`AIMEAT.phaser.game()\` sets
   \`input: { gamepad: true }\` in the Phaser config, because \`controls()\` is what reads it;
   pass \`gamepad: false\` to \`game()\` when you do not want it. A \`Phaser.Game\` you built
   yourself still needs that key by hand, and without it \`scene.input.gamepad\` is undefined and
   \`controls()\` runs on keyboard and touch alone with no error.
2. **A Phaser 4 gamepad axis is an OBJECT, not a number.** \`pad.axes[0].getValue()\` is the
   reading; \`pad.axes[0]\` used as a number is \`NaN\`. \`pad.leftStick\` is the shortcut where
   it exists, and the library tries it first.
3. **Read after \`update()\`, once per frame.** Calling \`update()\` twice in a frame loses the
   press edges: the second call sees the same button already held and reports no press.
4. **\`justPressed\` needs \`update()\`.** A handler that checks it from a timer or a pointer
   callback reads last frame's answer.
5. **Rebinding to a key name Phaser does not know is dropped with a warning**, and the action
   is then unbound. The names are Phaser's own: \`SPACE\`, \`ENTER\`, \`ESC\`, \`LEFT\`, \`ONE\`.
   Digits are spelled out.
6. **\`showTouch(on)\` only SETS.** Nothing reads the overlay's state back, which is why the
   settings panel remembers its own answer for that switch. Do not treat it as a getter.
7. **\`controls().destroy()\` gives the keys back.** Two live controls handles on one scene both
   add the same keys and the first \`destroy()\` removes them from under the second.
8. **\`hud.time()\` takes SECONDS, not milliseconds**, and formats them as \`m:ss\`.
9. **The HUD is per scene.** Restarting the scene destroys it; build it in \`create()\`.
10. **Register nothing on a \`net\` link after \`connect()\`.** The room dispatches 'joined' the
    moment the socket answers, so a handler added later misses the message that says who you
    are. Every handler is a field on the spec for exactly this reason.
`,
};
