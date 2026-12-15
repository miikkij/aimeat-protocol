/**
 * @file src/data/builtin-skills.msc-applications.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-msc-applications` built-in skill: how an AI publishes an application on a
 *   Microservices Central's own address and shows it inside an app on this node through the host
 *   bridge msc-host/1, or moves an existing app there. Its own file because builtin-skills.ts is at its
 *   line ceiling. Every claim about this node is read from services/appdev/microservices.ts, the
 *   embed library (src/static/sdk-libs/embed/, library-packs/sdk-embed.ts) and utils/app-csp.ts; every
 *   claim about a Central is read from its own msc_guide (applications part) as of 2026-12-15, and the
 *   skill sends the AI to that guide for the Central's details, which the Central owns.
 * @structure MSC_APPLICATIONS_SKILL_ENTRY
 * @usage import { MSC_APPLICATIONS_SKILL_ENTRY } from './builtin-skills.msc-applications.js';
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (wish-msc-sovellukset-aimeatin-ohjeisiin-k-sikirja-skillit-ja-tiet).
 */
import type { BuiltinSkill } from './builtin-skills.js';

export const MSC_APPLICATIONS_SKILL_ENTRY: BuiltinSkill = {
    name: 'aimeat-msc-applications',
    visibility: 'public',
    skillMd: `---
name: aimeat-msc-applications
description: How to publish an application on a Microservices Central's own address (https://<name>.<its application domain>) and show it inside an app on this AIMEAT node, where it gets the person's name and a small storage area of its own only with their permission; or move an existing app there. Use when the person has an application made elsewhere (in an AI chat, a game engine, a Vite or React build) to put online, wants an application shown inside one of their apps, asks what Microservices Central or aimeat.app is, or an app has outgrown a single file.
license: MIT
metadata:
  audience: agent
---

# An application on a Central, shown in an app here

A **Microservices Central** runs small services and also publishes whole **applications**: a release
package of static files (HTML, JavaScript, CSS, pictures, fonts, WebAssembly) served as it is on an
address of its own, with no key, and listed on the Central's application domain. An application may
have a **backend**: one service on the same Central that its \`/api/\` path reaches.

An app on this node can **show** such an application inside itself with the library \`aimeat-embed\`.
With the person's permission, asked once per application, the application gets three things and
nothing else: the person's display name, an identifier that is the same every time for this
application and different for every other one, and a small storage area in the person's own memory.
It never gets a key, a token or any other data. The protocol is \`msc-host/1\`.

Two working examples, one of each half, are worth reading before you build:

- the application: https://bridge-demo.aimeat.app/ (imports \`/_msc/host.js\`, calls \`connectHost()\`);
- the app on this node that shows it: https://msc-embed-demo.apps.aimeat.io/ (calls \`AIMEAT.embed.mount\`).

## 0. Is a Central there at all

Read \`aimeat_appdev_overview\` and its \`microservices\` part.

- \`microservices.central\` is **null**: this node offers no Central and the person has named none.
  Say so in one sentence and offer nothing more: the operator can name one for everybody
  (setting \`AIMEAT_MSC_CENTRAL_URL\`), or the person gets access to one and notes it in the memory
  record \`microservices.central\`. Never publish the application somewhere else instead.
- A Central is named: \`microservices.applications\` is there. Connect to the Central's MCP as
  \`microservices.next\` says (a device code the person approves; nobody copies a key), then call
  \`msc_guide\` and \`msc_whoami\` there. \`msc_whoami\` answers \`apps: true\` only when that Central
  publishes applications and the person's key may use them. Without it, a service is all you can offer.

The Central's own \`msc_guide\` is the source for everything on its side: the package, \`app.yaml\`,
the limits, the upload and the approval. Follow it where it differs from this skill.

## 1. Check the fit, and wait for the person's yes

Tell the person what you found and what you recommend, before you move or publish anything:

- **Static files or a backend.** The Central runs none of the application's code on the server: no
  npm install, no server rendering. Work that needs a server goes into a service named as \`backend\`.
- **What it keeps, and where.** The storage through the bridge is at most 20 items, 256 kB each as
  JSON, 900 kB together, in one private record of the person's memory. More than that needs another
  store: say which.
- **What an AIMEAT app uses today**, when you move one. The bridge gives only \`hello\`, \`identity\`
  and \`data.get\` / \`data.set\` / \`data.list\` / \`data.remove\`. AI calls, extensions, the person's
  other records, organisms, payments: list each one, and keep it in the host app on this node, which
  keeps every library it has.
- **The page rules on the Central**: scripts, styles and fonts only from the application's own
  origin (bundle every library), fetch only to its own origin and its \`/api/\`, no WebSocket, no
  camera or microphone. Everything in the package is public: no key, no token, no \`.env\`, no
  \`VITE_*\` secret, no source map unless the source may be public.

## 2. The application

1. Build it to a folder of plain files with \`index.html\` at its root.
2. \`app.yaml\` beside it: \`msc_template_get { template: "static-app" }\` gives it with every field
   explained. Write \`name\` (it becomes the address), \`version\`, \`title\`, \`description\`,
   \`personalData\` in words (what it keeps about the people who use it; "none" when nothing), the true
   \`provenance\` (which AI made it, the source repository, the commit, how it was built), \`backend\`
   only when it has one, and \`frameAncestors\` with the origin of the app on this node that will show
   it, such as \`https://my-host.apps.aimeat.io\`. A page whose origin is not listed cannot show it.
3. The application's side of the bridge: \`import { connectHost } from '/_msc/host.js'\` (the Central
   serves it on every application's origin; do not bundle it, and mark it external in a Vite build).
   \`const host = await connectHost({ ask: ['identity', 'data'], timeoutMs: 5000 })\`, then
   \`host.identity()\` answers \`{ name, id }\`, and \`host.data.set(name, value)\`, \`get\`, \`list\`,
   \`remove\`; \`host.on('revoked' | 'signed-out', fn)\`. \`connectHost\` answers null when no host
   frames it, and the person may say no: **the application must work without a host.**
4. Pack the folder's contents, not the folder (\`tar -czf app.tar.gz -C dist .\`).

## 3. Publish it on the Central

- \`msc_app_upload { name, archive_base64 }\` for a package of at most 1 MB, otherwise
  \`msc_app_upload_url { name }\` and POST the file to the address it gives. The key must be an admin
  or a publisher key of that Central. A refused package names what to fix.
- \`msc_app_publish { name }\`. The **first publication**, and any later version that changes
  \`backend\`, \`frameAncestors\` or \`personalData\`, waits for an admin of the Central (state
  "waiting"): tell the person it waits and why. Other versions go public at once.
- \`msc_app_get { name }\` shows its versions and state; \`msc_app_rollback\` brings the version before
  back. Ask before \`msc_app_unpublish\` or \`msc_app_delete\`.

## 4. The app on this node that shows it

Build or change it as any app here (skill \`node:aimeat-app-builder-atelier\`). It loads
\`aimeat-auth.js\` and then \`aimeat-embed.js\`, asks the grant \`memory:read\` and \`memory:write\`
(the storage is a record of the person's own memory), signs the person in, and shows the application:

\`\`\`js
const frame = AIMEAT.embed.mount(document.getElementById('app'), {
  src: 'https://<name>.<the Central\\'s application domain>/', title: '<title>', height: 600,
});
\`\`\`

The first request that needs permission opens a dialog in this page with the application's checked
address. Give the person a place in the app where they see what the application keeps and take the
permission back: \`AIMEAT.embed.grants()\` and \`AIMEAT.embed.revoke(origin, { forget })\`. The library's
own description (\`aimeat_appdev_overview\`, library pack \`aimeat-embed\`) has every call and limit.

## 5. Moving an app's data

When an app here becomes an application on the Central, its data stays where it is until the person
says yes. With the yes, write it once into the application's record, in the shape the library reads:

\`aimeat_memory_write { key: "embed.<application host>", owner_scope: true, visibility: "private", value: { app: "https://<application host>", id: "<a new random UUID>", granted: [], grantedAt: "", items: { "<name>": { value, updatedAt } } } }\`

\`owner_scope: true\` puts it in the person's own memory, where the app here reads it; without it the
record is written to your own agent memory and the application never sees it. \`granted\` stays empty: the permission is the person's to give in the dialog, and the items are
there when they allow it. Item names are 1 to 64 of a-z A-Z 0-9 . _ - and the limits above hold.
Keep the old record until the person has checked the new one, then ask before you delete it.

## Done when

- The application's address opens on its own and works with no host.
- The app here shows it; the first request asks permission once, the application shows the person's
  name after Allow, and what it saves is there after a reload.
- \`aimeat_memory_read { key: "embed.<application host>", owner_scope: true }\` shows the record,
  private to the person.
- The browser console of both pages has no errors.

Report to the person in their language: both addresses, what moved, what stayed in the app here and
why, what waits for an admin, and what you did not test.
`,
};
