/**
 * @file sdk-embed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-embed.js: the host side of the host bridge msc-host/1. A
 *   page frames an application that runs on its own origin and, with the signed-in person's
 *   permission, gives it their name, an identifier of its own, and a small storage area in the
 *   person's own memory. Its own file because library-packs/sdk.ts is near its 800-line limit.
 * @structure EMBED_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.0.2 - 2026-12-25 - aiDoc: how long an answer holds, and what a changed sign-in and destroy() do to
 *     an open question (security review portion 57).
 *   v1.0.1 - 2026-12-15 - aiDoc names skill aimeat-msc-applications for publishing the application and moving an app.
 *   v1.0.0 - 2026-12-15 - Initial.
 */
import type { LibraryPack } from './types.js';

export const EMBED_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-embed',
    kind: 'sdk',
    category: 'core',
    title: 'Frame an application (host bridge)',
    description: 'Frame an application that runs on its own address, and give it, only with the person\'s permission, their name, an identifier of its own and a small storage area in their own memory. The application never gets a key or any other data.',
    url: '/v1/libs/aimeat-embed.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-auth.js"></script>', '<script src="{{BASE_URL}}/v1/libs/aimeat-embed.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.embed',
    aiDoc: 'Use it on a page that frames an application published on its own address (for example a Microservices Central application at https://<name>.aimeat.app) that speaks the host bridge protocol msc-host/1. The application imports its side, connectHost(), from its own origin; this library is the page\'s side. Load aimeat-auth.js first; the app\'s grant needs memory:read and memory:write, because the application\'s storage is a record in the signed-in person\'s own memory.\n'
      + 'THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS: mount(element, { src, title, maker, height }) → { iframe, origin, destroy() }. element is an element or a selector; src must be https (http only for localhost and *.localhost) and is refused otherwise with a thrown Error; title and maker are shown in the permission dialog only as "the application says"; height is the iframe\'s height attribute. The iframe gets sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms", allow="fullscreen; gamepad", referrerpolicy="strict-origin-when-cross-origin" and loading="lazy". destroy() removes the iframe, closes its channel and closes a question that only this frame waited for. grants() → [{ app, granted, grantedAt, items, bytes }]: every application the person has a record for, what it may do (\'identity\', \'data\'), how many items it keeps and their size. revoke(origin, { forget }) → { revoked, forgotten }: takes the permissions back; with forget: true the record goes too, the items and the identifier with it; an open frame of that origin gets the event revoked. version is the library\'s version.\n'
      + 'WHAT THE APPLICATION GETS: hello (no permission needed: the host, its operations, whether someone is signed in, what is allowed), identity → { name, id } (the display name and a random identifier made the first time the person allows the application, the same every time for it and unrelated to the account and to every other application), and data.get / data.set / data.list / data.remove on its own items: at most 20 items, a name of 1 to 64 characters of a-z A-Z 0-9 . _ -, one value at most 256 kB as JSON, all together at most 900 kB. The first request that needs a permission opens a dialog in this page: the verified address first, then what the application asks (for identity it names both the name and the lasting identifier), Allow or Not now. Not now is kept until the page reloads or another person signs in. A person who is not signed in is asked to sign in first, in one dialog for all the application\'s waiting requests; Not now to that is kept until somebody signs in, and requests answer not_signed_in until then. When another person signs in, or the person signs out, an open question closes and the requests that waited for it answer failed or not_signed_in: the application asks again for the person who is there now. Allow and Sign in take no pointer press for the first half second after a dialog opens, so a press meant for the application allows nothing; the keyboard and Not now work at once. The application also gets the event signed-out when the person signs out here.\n'
      + 'WHERE IT IS KEPT: one private memory record per application, key embed.<app host> (embed.powersticks.aimeat.app), value { app, id, granted, grantedAt, items: { <name>: { value, updatedAt } } }, written on its version so two tabs do not lose a write. Read it with AIMEAT.data.get only to show it; change it through this library.\n'
      + 'SECURITY, ALREADY DONE FOR YOU: a message counts only when it comes from the iframe this library made and from the origin of its src; answers go only over the private channel; at most 30 requests a second per frame; an application reaches only its own record.\n'
      + 'PUBLISHING THE APPLICATION ON A CENTRAL, OR MOVING AN APP THERE: skill node:aimeat-msc-applications (the fit check, app.yaml with frameAncestors naming this app\'s origin, the upload and the admin approval, and writing an app\'s old data into the record).\n'
      + 'EXAMPLE: const frame = AIMEAT.embed.mount(document.getElementById(\'game\'), { src: \'https://powersticks.aimeat.app/\', title: \'Powersticks\', height: 560 }); const list = await AIMEAT.embed.grants(); await AIMEAT.embed.revoke(\'https://powersticks.aimeat.app\', { forget: false });',
    changelog: [
      { version: '1.0.0', date: '2026-12-15', summary: 'mount, grants and revoke: the host side of msc-host/1 (hello, identity, data.get, data.set, data.list, data.remove; events revoked and signed-out).' },
    ],
    interviewTriggers: ['embed an app', 'frame an app', 'iframe', 'host page', 'microservices central', 'msc', 'host bridge', 'embed a game'],
    sizeEstimate: '~9KB',
    status: 'preview',
    modelTier: 'needs-doc',
    promptGroup: 'core',
    promptTrack: 'atelier',
    promptLine: '- aimeat-embed.js — frame an application that runs on its own address and give it, only with the person\'s permission, their name, an identifier of its own and a small storage area in their own memory (`AIMEAT.embed`)',
  },
];
