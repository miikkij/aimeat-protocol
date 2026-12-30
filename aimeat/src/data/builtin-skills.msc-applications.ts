/**
 * @file src/data/builtin-skills.msc-applications.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-msc-applications` built-in skill: how an AI publishes an application on a
 *   Microservices Central's own address and shows it inside an app on this node through the host
 *   bridge msc-host/1, or moves an existing app there. Its own file because builtin-skills.ts is at its
 *   line ceiling. Every claim about this node is read from services/appdev/internal/microservices.ts, the
 *   embed library (src/static/sdk-libs/embed/, library-packs/sdk-embed.ts) and utils/app-csp.ts; every
 *   claim about a Central is read from its own msc_guide (applications part) as of 2026-12-15, and the
 *   skill sends the AI to that guide for the Central's details, which the Central owns.
 * @structure MSC_APPLICATIONS_SKILL_ENTRY
 * @usage import { MSC_APPLICATIONS_SKILL_ENTRY } from './builtin-skills.msc-applications.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   v1.3.0 — 2026-12-27 — Environments: copies of an application and its backend beside prod, offered
 *     once people use it, as the Central's guide (topic environments) has them at aimeat-microservices
 *     0d56757 (wish-msc-environments-dev-test-staging-and-prod-release-plan-rele).
 *   v1.2.1 — 2026-12-23 — The node contacts the Central only for an app (its extension's calls, a
 *     service's roles); the skill said it never connects.
 *   v1.2.0 — 2026-12-15 — Look at what the Central already holds before building; the data map rows
 *     that tie the app to the application; the person's view of their permissions and retiring
 *     (wish-msc-n-kyy-aimeatissa-tietokarttarivi-sovellussivun-osio-ja-l).
 *   v1.1.0 — 2026-12-15 — Another AI's connection to the Central (through the person's node, or its own
 *     client with OAuth or a device code), and three prompts a person gives another AI, with the node's
 *     and the Central's addresses as placeholders (wish-aimeat-msc-applications-skilliin-kehotteet-toiselle-teko-lyl).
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

**Look at what is already there.** This node contacts the Central only for an app (its extension's
calls and a service's roles), so it cannot list what the person has there. Before you build anything, call \`msc_app_list\` and \`msc_service_list\` on the
Central: update an application the person already has rather than publishing a second one under
another name, and reuse a service that already does the work.

The Central's own \`msc_guide\` is the source for everything on its side: the package, \`app.yaml\`,
the limits, the upload and the approval. Follow it where it differs from this skill.

## 1. Check the fit

Move and publish what the person's request or your task covers, and tell them what you found. When the
fit differs from what they asked for, say so with what you recommend, and ask first:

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

**Record the link in the app's data map** (\`aimeat_datamap_set\`), so the app's App Catalog page
shows which application it shows and which services it uses, and the person sees it without asking:

- one row for the application's storage: \`what: "embed.<application host>"\`,
  \`where: "owner-memory-private"\`, \`whereExactly: "https://<application host>/"\`, \`owner: "person"\`,
  \`readers: "owner-only"\`, \`writers: ["the-app-for-the-person"]\`, \`shape: "one-record"\`, and the
  other fields as the data really is;
- one row per backend service: \`where: "external-service"\`,
  \`whereExactly: "<the Central>/s/<service>"\`, for each family of data the service keeps.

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

## The permissions the person gave, and retiring

- **The person's view.** Their Data wallet page lists every application they allowed, what each
  keeps, and takes a permission back. From a chat: \`aimeat_memory_list\` with the prefix \`embed.\` and
  \`owner_scope: true\` lists the records; to take a permission back, write the record again on its
  version with \`granted: []\` (the items stay); to forget the application, delete the record. Do either when their request or your task covers it, otherwise ask first.
- **Retiring.** When the app here is deleted or stops showing the application, ask the person
  whether the application should stay public on the Central (\`msc_app_unpublish\` takes it off,
  \`msc_app_delete\` removes it), and whether its record \`embed.<application host>\` goes too. The
  Central and this node do not tell each other: nothing goes by itself.

## Changing an application people already use: environments

Once people use the application, a change must not break it for them. A Central can run copies of
an application and of its backend service beside prod: **dev**, **test** and, when the person wants
it, **staging**. Each copy has its own address (\`https://<name>--<env>.<the Central's application
domain>/\`, a service \`<the Central>/s/<service>.<env>/\`), its own data and its own secrets, and one
version moves from copy to copy unchanged until it reaches prod.

- **Offer it only when people already use it**, and build it only on the person's yes. Before you
  offer, call \`msc_service_get\` on the backend: \`hasUsers\` and its \`users.rule\` say whether it has
  users; say the reason in the person's words.
- **It costs little by default.** dev and test sleep and wake for the first call; each copy's
  running mode is the person's choice: always on, on a schedule, or on demand.
- **Prod's data reaches a copy only masked.** A new copy starts empty or with the version's own
  seed data. A masked copy of prod needs the service's masking declaration in \`service.yaml\`;
  without it the Central refuses the copy.
- **A copy is for the people of the application only.** It opens with a single-use link
  (\`msc_app_env_link\`): open it at once in the person's browser, never paste it into a chat or a
  page. A copy cannot be shown inside an app on this node: the app here shows prod, and the person
  opens a copy in its own browser tab.
- **Moving a version on and back**: \`msc_env_deploy\` to dev, \`msc_promote\` from copy to copy, an
  approval before prod when the person's release settings ask for it, \`msc_env_rollback\` with the
  reason. Release notes are drafted when a version reaches prod; write them with
  \`msc_release_note_set\` in the person's languages. The application's own address shows them at
  \`/_msc/releases\`, which an app here may link as "what's new".

Every step and limit is in the Central's own guide: \`msc_guide { topic: "environments" }\`.

## Another AI's connection to the Central

Another AI (Codex, an agent of the person on this node, another Claude) needs its own way to the
Central before it can follow this skill. Two ways, the first preferred for agents on this node:

- **Through the person's node.** The person attaches the Central once as an MCP server of their own
  (skill \`node:aimeat-mcp-servers\`: \`aimeat_mcp_attach { name: "msc", url: "<the Central>/mcp",
  auth: "oauth" }\`, then \`aimeat_mcp_authorize\` and the person signs in at the Central). From then
  on every agent of theirs calls its tools with \`aimeat_mcp_call { server: "msc", tool, arguments }\`
  and needs no key of its own. Every such call acts as the person on the Central, so propose a grant
  (\`aimeat_mcp_grant_set\`) that leaves out the delete, block and approval tools for an agent that
  should not use them.
- **Directly from the AI's own client.** Add the MCP server \`<the Central>/mcp\`; a Central signs the
  person in with MCP OAuth in the browser. In Codex: \`codex mcp add msc --url <the Central>/mcp\`,
  then \`codex mcp login msc\`. A client that cannot sign in that way asks for a key with a device
  code: \`POST <the Central>/v1/device/code { "client_name": "<the AI and its machine>" }\`, give the
  person \`verification_uri_complete\` to approve, poll \`POST <the Central>/v1/device/token
  { "device_code" }\` every \`interval\` seconds, and keep the key in the client's secret store or an
  environment variable (in Codex \`--bearer-token-env-var\`), never in a chat, a file or a repository.

Either way, the AI then calls \`msc_whoami\` and \`msc_guide\` and goes on only when \`apps: true\`.

## Prompts to give another AI

The person copies one of these into the other AI. Before you give one, fill in \`<this node>\` with the
address of this node and \`<the Central>\` with \`microservices.central.url\` from
\`aimeat_appdev_overview\`.

**Connect the Central to my AIMEAT** (for an AI that holds \`mcp:manage\`, or for the person):

\`\`\`text
Connect Microservices Central (<the Central>/mcp) to my AIMEAT at <this node>, so my agents can use it
through one connection. Read skill node:aimeat-mcp-servers first (aimeat_skill_get) and follow it.
1. aimeat_mcp_list: if a server named msc is there, go to step 4.
2. aimeat_mcp_attach { name: "msc", url: "<the Central>/mcp", auth: "oauth",
   title: "Microservices Central" }. Without the permission mcp:manage, tell me exactly what you
   would attach, and I do it on my MCP page.
3. aimeat_mcp_authorize { server: "msc" } answers an address. Give it to me; I sign in at the Central.
   Then aimeat_mcp_tools { server: "msc", refresh: true }.
4. aimeat_mcp_call { server: "msc", tool: "msc_whoami", arguments: {} }: tell me who the Central says
   I am and whether it answers apps: true.
5. Every call through it acts as me. Propose a grant for each agent that should do less, and set it
   only on my yes.
\`\`\`

**Connect yourself to the Central** (for an AI with its own MCP client, such as Codex):

\`\`\`text
Connect yourself to Microservices Central at <the Central>/mcp, so you can publish my applications
there. Read skill aimeat-msc-applications on <this node> first, part "Another AI's connection to the
Central" (public: <this node>/v1/skills/aimeat-msc-applications). Add the server with MCP sign-in
(OAuth) and let me sign in in the browser; if your client cannot, use the device code it describes
and keep the key in your secret store or an environment variable, never in this chat or a file.
Then call msc_whoami and tell me who the Central says I am and whether it answers apps: true.
\`\`\`

**Publish an application and show it in my app** (after either of the two above):

\`\`\`text
Publish an application on Microservices Central and show it in an app of mine on AIMEAT.
- The application: <where it is: a folder, a repository, or an app of mine on AIMEAT>
- Its name on the Central: <a-z, 0-9 and -, 3 to 40 characters>
- The app that shows it: <a new app's name, or an existing app of mine>
Read skill aimeat-msc-applications on <this node> first (aimeat_skill_get
{ ref: "node:aimeat-msc-applications" }, or <this node>/v1/skills/aimeat-msc-applications) and follow
it step by step; where this prompt and the skill differ, the skill wins, and on the Central's side its
own msc_guide wins. Reach the Central through my AIMEAT (aimeat_mcp_call, server msc) or your own
connection to it. The fit check ends with a report to me and waits for my yes. Nothing secret goes
into the package. Tell me when the first publication waits for an admin. Ask me before you
unpublish, delete, or move data. Report in my language: both addresses, what moved, what stayed in
the app and why, what waits for an admin, and what you did not test.
\`\`\`
`,
};
