/**
 * @file src/data/builtin-skills-games.sounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The game skill `aimeat-game-sounds`: where the sound effects and the music of a
 *   game come from, which licences let its owner publish them, how a found file is prepared,
 *   uploaded and played, and where its author is named.
 *
 *   IT IS A SKILL OF ITS OWN because the question is not how the audio bus works (that is
 *   `aimeat-phaser-audio-juice`) but whether the owner may publish the file at all. A builder
 *   that answers the first and skips the second ships a game with somebody else's track in it.
 *
 *   THE CALLS IN IT ARE THE LIBRARY'S OWN: the synth voices are the keys of VOICES in
 *   phaser/audio.js, the tune styles are chiptune.js's, the pack's audio pair and
 *   AIMEAT.assets.upload() are as phaser/assets.js and assets/upload.js have them. The outside
 *   sources are named with the licence each states for itself, and the skill says to read the
 *   licence on the file's own page, because that page and not this text is the licence.
 * @structure GAME_SOUNDS_SKILL
 * @usage import { GAME_SOUNDS_SKILL } from './builtin-skills-games.sounds.js';
 * @version-history
 *   2026-12-30 -- metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   v1.0.1 -- 2026-12-09 -- Upload and play: the files go to the app's own space when the page loads
 *     aimeat-app-space.js (aimeat-assets upload.js 1.3.0, app space phase 5).
 *   v1.0.0 -- 2026-11-28 -- Initial: a game invests in its sound, and the node helps a builder
 *     find audio its owner may publish (Jouni, 2026-11-28).
 */
import type { BuiltinSkill } from './builtin-skills.js';

/** Sound effects and music a game may publish: sources, licences, preparing, credits. */
export const GAME_SOUNDS_SKILL: BuiltinSkill = {
  name: 'aimeat-game-sounds',
  visibility: 'public',
  skillMd: `---
name: aimeat-game-sounds
description: "Where a game's sound effects and music come from and whether its owner may publish them: sound with no file (the synth voices and generated tunes of aimeat-phaser), recorded audio from sources that state a licence (CC0, CC BY), which licences to refuse, how to prepare, upload and play a file, and where the author is named. Triggers on: sound effects, music, soundtrack, audio files, free sounds, Creative Commons, CC0, CC BY, licence, attribution, credits, royalty-free, äänet, ääniefektit, musiikki, taustamusiikki, lisenssi, tekijätiedot, vapaat äänet."
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Sound for a game: what to use, and whether you may

A game has sound from its first version: something on the title screen, something per level,
and a sound on every action the player takes. This skill is about where that sound comes
from. How the bus plays it is \`node:aimeat-phaser-audio-juice\`.

## Quick Start: three steps, in this order

1. **List the cues before you look for anything.** One line each: the moment, and whether it
   is an effect or music. A platformer's list is short: select, jump, coin, hit, win, lose,
   title music, level music.
2. **Fill the list with sound that needs no file.** It is free of any licence question and
   it is there in one line:

\`\`\`js
bus.synth('coin');   // the voices: beep, select, jump, coin, hit, win
const tune = AIMEAT.phaser.chiptune(bus, { style: 'level', seed: 7 });   // title, level, boss, shop, win, lose
tune.play();         // waits by itself until the browser allows sound
\`\`\`

3. **Go to recorded audio only for what the list still lacks** (a voice, a real instrument,
   an ambience), and only with a licence you have read. The rest of this page is that step.

## Core Concepts

### Which licences the owner may publish under

| The file's page says | Use it? | What it asks |
|---|---|---|
| CC0, public domain | yes | nothing. Naming the author is still good manners |
| CC BY (any version) | yes | name the author, the title, the source address and the licence, and say if you changed it |
| CC BY-SA | ask the owner | the same credit, and your changed version of the audio stays under the same licence |
| CC BY-NC, any "non-commercial" | no | an app with a price, a company's app or an app with adverts is commercial use |
| CC BY-ND, any "no derivatives" | no | trimming, looping or converting the file is a derivative |
| "royalty-free", "free download", no licence named | not until you have read the terms | these words are not a licence. Find the terms; when there are none, leave the file |
| a track from a game, a film, a streaming service or a video | never | it is somebody's, whatever a site that hosts it says |
| the owner's own recording, or audio they bought a licence for | yes | the owner says so, in their own words |

Read the licence **on the page of the file itself**. A site's front page says what most of
its files carry, not what this one does.

### Where to look

Each of these states its licence per file or for the whole site. Check it again on the day
you take the file: sites change their terms.

| Source | What it has | The licence it states |
|---|---|---|
| kenney.nl | effect packs made for games (interface, impacts, digital, RPG) | CC0 for its assets |
| opengameart.org | effects and music made for games | per file; filter the search to CC0 and CC BY |
| freesound.org | recordings and effects, very wide | per file: CC0, CC BY or CC BY-NC. Refuse the NC ones |
| incompetech.com | instrumental music by one composer | CC BY: the credit is required |
| freemusicarchive.org | music by many artists | per track; many are NC or ND, so read each |
| pixabay.com (music, sound effects) | music and effects | the site's own licence, not a Creative Commons one. Read it before use |

A search engine result, a video site and a "free sound" page with no licence text are not
sources.

### Keep the record while you download

For every file, before you do anything else with it, write down:

\`\`\`
key      coin
title    Coin pickup 3
author   <the name as the page gives it>
source   <the address of the file's own page>
licence  CC BY 4.0
taken    2026-11-28
changed  trimmed to 0.4 s, converted to ogg and mp3
\`\`\`

This record is what the credit is written from, and what the owner shows when somebody asks.
A file with no record is a file you cannot publish.

### Prepare the file

- An effect is short: cut the silence at both ends, keep it under about a second and under
  about 100 kB, one channel is enough.
- Music that loops is cut on a bar line so the join cannot be heard; 96 to 128 kbit/s is
  plenty for a game.
- Even the levels out: a coin that is twice as loud as a jump is a fault the player hears at
  once. The bus has one effects level for all of them.
- Give each sound two files, an .ogg and an .mp3. Between them every browser plays it.

### Upload and play

The files are the app's own: in the app's own space when the page loads \`aimeat-app-space.js\`
(then \`upload()\` stores them at \`assets/audio/...\` there, and the data map declares the folder
\`assets/\` public; skill \`node:aimeat-app-space\`), else in the owner's storage. Never a link to the
source site: it can remove the file, and the game then has no sound.

\`\`\`js
// once, signed in as the owner (load aimeat-app-space.js, or aimeat-storage.js, and aimeat-assets.js)
const put = await AIMEAT.assets.upload(file, { app: 'mygame', kind: 'audio', visibility: 'public' });
// → { key, url, bytes }: url is the address anybody can read the file from

// in the game: base is the folder those addresses share, and a pair is ONE sound in two formats
const art = AIMEAT.phaser.pack({ id: 'sound', base: BASE,
  audio: { coin: ['coin.ogg', 'coin.mp3'], theme: ['theme.ogg', 'theme.mp3'] } });
// preload(): AIMEAT.phaser.preloadPack(this, art);
bus.play('coin');
bus.playMusic('theme', { loop: true, fade: 600 });
\`\`\`

A file larger than about 1 kB goes through the node's upload address, not through a tool
argument: \`node:aimeat-phaser-assets\` has the asset manager, its manifest and the check
that lists files that did not arrive.

### Name the authors where a player can read it

Two places, both:

1. **In the game:** a Credits item in the title menu (or the pause menu) that lists, per
   sound: title, author, licence, source.
2. **In the app's text for people:** \`aimeat_app_manage { action: "settings", filename, about }\`.
   Add a short "Sound and music" paragraph with the same lines.

For CC BY this is the condition of the licence, not a courtesy: a game without the credit is
using the file without permission.

## Gotchas

1. **"Royalty-free" is a price, not a permission.** It says no fee per use. It does not say
   you may publish, change or pass the file on.
2. **Non-commercial is the trap in every search.** Half of what a search finds is NC. An app
   on a node that sells anything, or a company's own app, is commercial use.
3. **A cover of a known song is still that song.** The recording may be CC BY; the
   composition is not. Leave it.
4. **Sound a model generated is the owner's to publish only when the service's terms say
   so,** and a player is told it was generated (the build specification's section
   \`ai-disclosure\`). Ask the owner which service made it.
5. **Do not ship sound nobody chose.** When you cannot find a licensed file for a cue, use a
   synth voice or a generated tune and say so in the handover. A wrong file is worse than a
   simple one.
6. **The owner decides, and you say what you used.** The handover lists every recorded file
   with its record, so the owner can remove one before the game is public.
`,
};
