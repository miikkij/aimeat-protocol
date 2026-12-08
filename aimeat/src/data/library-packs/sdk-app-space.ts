/**
 * @file sdk-app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-app-space.js, an app's own space: the content every user
 *   of the app shares, owned by the app's owner and kept apart from anyone's personal memory. Its own
 *   file because library-packs/sdk.ts is at the line ceiling; spread into SDK_PACKS beside aimeat-rows.
 * @structure APP_SPACE_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { LibraryPack } from './types.js';

export const APP_SPACE_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-app-space',
    kind: 'sdk',
    category: 'core',
    title: 'App space (the app\'s own content)',
    description: 'Keys and files every user of the app shares, such as pictures, sounds, levels and configuration, owned by the app\'s owner and apart from anyone\'s personal memory',
    url: '/v1/libs/aimeat-app-space.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-auth.js"></script>', '<script src="{{BASE_URL}}/v1/libs/aimeat-app-space.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.appSpace',
    aiDoc: 'THREE PLACES, ONE QUESTION: is this the app\'s own content, the same for every user (art, sounds, levels, templates, a public leaderboard of fixed data, configuration)? It goes in the APP SPACE, AIMEAT.appSpace. Is it one person\'s own data in the app (a save, their settings)? It goes in that person\'s memory, AIMEAT.data. Is it a team\'s records (a company\'s contacts, a project\'s tasks)? It goes in the team\'s organism. Never put a person\'s or a team\'s data in the app space: its audiences are app-wide. READ: await AIMEAT.appSpace.get("levels.one") answers the value or null; AIMEAT.appSpace.list({ prefix, limit, cursor }) one page of keys (no values); AIMEAT.appSpace.fileUrl("art/ship.png") is an address for an <img>, <audio> or fetch; AIMEAT.appSpace.files({ folder }) lists files. WHO READS: each part is what the app\'s data map declares in its app-level `space` field, `{ parts: [{ kind: "keys" | "files", prefix, audience: "public" | "signed-in" | "members" | "builders" }] }`, the longest prefix winning; a part the map does not name is for the builders only, so a game declares its art folder and its level keys public, or players see nothing. A public part reads without a sign-in. WRITE: AIMEAT.appSpace.set(key, value, { expectedVersion }) and AIMEAT.appSpace.upload(path, fileOrBlob) succeed only for the app\'s owner and its collaborators; for a player they throw with err.code FORBIDDEN, so draw no write control for a player. Content is put in place by the owner\'s AI with aimeat_app_space_write and aimeat_app_space_upload, or by an editor page of the app that its builders use. Limits: one value up to the node\'s value size (1 MB by default, large content is a file), one file up to the node\'s file size, the app\'s keys and bytes by the operator\'s app space settings; err.code QUOTA_EXCEEDED names which. A value or a text file holding an API key or a token is refused (SECRET_IN_VALUE): a key never goes in app content. DRAFT AND LIVE: the app\'s preview (its draft origin) works on the draft side by itself, and the live app never sees the draft; the owner or a publisher copies the draft to live with aimeat_app_space_promote. The app needs no scope for its own space beyond the sign-in: reads of public parts need none at all.',
    changelog: [],
    interviewTriggers: ['game assets', 'level data', 'shared content', 'app content', 'sprites', 'sounds', 'music', 'leaderboard data', 'configuration', 'app files', 'templates'],
    sizeEstimate: '~4KB',
    status: 'preview',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptLine: '- aimeat-app-space.js — the app\'s own content every user shares (art, sounds, levels, configuration), owned by the app\'s owner, never anyone\'s personal memory (`AIMEAT.appSpace`)',
  },
];
