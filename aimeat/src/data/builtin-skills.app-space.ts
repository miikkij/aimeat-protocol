/**
 * @file src/data/builtin-skills.app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-app-space` built-in skill: what an app's own space is for, what goes in
 *   it and what never does, its three surfaces, who reads each part, the live and draft sides, the
 *   row spaces, the limits, and the adopt flow that moves an older app's content into the space.
 *
 *   Written against the code of app space phases 1 to 5: services/app-space/ (adopt.ts and
 *   adopt-sources.ts for the move), tool-catalog/definitions/app-space.ts, routes/apps/app-space.ts,
 *   static/sdk-libs/app-space/ and the data map's `space` field (docs/specs/datamap.md). The rule of
 *   what goes where is the design spec's §14.1 (Development doc-mxeh7z642pg1).
 * @structure APP_SPACE_SKILL_ENTRY
 * @usage import { APP_SPACE_SKILL_ENTRY } from './builtin-skills.app-space.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   v1.3.4 — 2026-12-29 — coversPitfalls names the learned pitfalls the skill says. The text is unchanged.
 *   v1.3.3 — 2026-12-29 — What is kept of deleted keys, and when the oldest go (security review portion 92).
 *   v1.3.2 — 2026-12-26 — What a refusal says about an unlisted app behind a code.
 *   v1.3.1 — 2026-12-26 — The space of an app only its owner opens.
 *   v1.3.0 — 2026-12-22 — What an agent needs for the adopt tool, a copy known by its content, a space
 *     of an app the operator hid (security review portion 30), and that a full space refuses a write that
 *     adds, whoever writes (Jouni, 2026-12-22).
 *   v1.2.0 — 2026-12-14 — A file address answers byte ranges (routes/apps/app-space.ts).
 *   v1.1.0 — 2026-12-13 — The upload address: the REST route, its hour, and the right asked again when
 *     the bytes arrive (services/upload/principal.ts).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import type { BuiltinSkill } from './builtin-skills.js';

export const APP_SPACE_SKILL_ENTRY: BuiltinSkill =
{
    name: 'aimeat-app-space',
    visibility: 'public',
    // The learned appdev pitfalls the skill says (services/appdev/internal/pitfall-covers.ts).
    coversPitfalls: [{
        at: 'node:aimeat-app-space#what-goes-in-it-and-what-never-does',
        pitfalls: ['data/shared-content-in-publisher-memory', 'data/team-data-in-app-space'],
    }],
    skillMd: `---
name: aimeat-app-space
description: An app's own space on an AIMEAT node, for whoever builds or runs an app. What goes in it (the app's own content every user shares) and what never does (a person's own data, a team's data), the MCP tools, REST and AIMEAT.appSpace, who reads each part, the live and draft sides, row spaces for leaderboards and guest books, the limits, and moving an older app's files and asset manifest into the space with aimeat_app_space_adopt. Use when an app needs shared content, a public board, or when its content sits in the owner's personal memory or storage.
license: MIT
metadata:
  audience: agent
---

# An app's own space

What the owner gets: one place for everything every user of the app shares (pictures,
sounds, fonts, levels, templates, configuration, a public board). It belongs to the app's
owner, its collaborators work in it, it has its own limits far above a person's, it moves with
the app when the app changes hands, and it is kept apart from the owner's personal memory and
files. An app built before the space can move its content in, and the owner decides each step.

## What goes in it, and what never does

Ask one question: is this the app's own content, the same for everyone who uses the app?

| Data | Where |
|---|---|
| The app's art, sounds, game data, templates, configuration, its public board | the app space |
| A person's own data in the app (a save, settings) | that person's memory (\`AIMEAT.data\`) |
| A team's records (a company's contacts, deals, tasks, documents) | the team's organism workspace |

**A team's data NEVER goes in the app space.** Its audiences are app-wide and have no team
inside them, so a CRM that kept companies' contacts there would show one company's customers
to another. Nothing refuses it for you: the node cannot tell. Keep a team's data in its
organism (\`AIMEAT.organism\`, \`workspacePicker\`), as the app-builder skills say.

## Three surfaces, one space

Every call names the app by its stable id, \`stable_id\` in the answer of \`aimeat_app_get\`
(\`app_\` and a UUIDv7). It never changes.

- **MCP** (for you, in the chat): \`aimeat_app_space_write\` (a key, one JSON value),
  \`aimeat_app_space_upload\` (a file: \`content\` for text up to 1 kB, else PUT the bytes to the
  \`upload_url\` it answers, within the hour and with no sign-in header; when the bytes arrive the
  node asks again whether you still write that side, and an agent whether it still holds
  \`app:write\`), \`aimeat_app_space_list\`, \`aimeat_app_space_read\`,
  \`aimeat_app_space_delete\`, \`aimeat_app_space_promote\`, \`aimeat_app_space_usage\`, the row tools
  \`aimeat_app_space_rows_append\`, \`aimeat_app_space_rows_read\`, \`aimeat_app_space_rows_delete\`,
  and \`aimeat_app_space_adopt\` (below).
- **REST**: \`/v1/apps/{appId}/space/keys/{key}\`, \`/space/files/{path}\`, \`/space/upload-url\`,
  \`/space/rows/{name}\`,
  \`/space/promote\`, \`/space/usage\`, \`/space/overview\`, \`/space/adopt\`. A file address answers byte
  ranges, so an \`<audio>\` or \`<video>\` element plays and seeks a sound or a film straight from it.
- **In the app's page**: \`aimeat-app-space.js\` after \`aimeat-auth.js\` gives \`AIMEAT.appSpace\`
  (\`get\`, \`set\`, \`remove\`, \`list\`, \`fileUrl\`, \`upload\`, \`files\`, \`removeFile\`, \`usage\`,
  \`rows(name)\`), and \`AIMEAT.appSpace.onChange(fn, { kind, prefix })\` hears a key or a file
  change through \`AIMEAT.live\`, never a timer. \`aimeat-assets.js\` keeps its manifest and files
  here when the page loads this library; \`aimeat-phaser\` keeps a board here with
  \`saves({ board })\`.

## Who reads and who writes

**Readers, part by part.** The app's data map says who reads each part, in its \`space\` field:
\`parts: [{ kind: "keys" | "files", prefix, audience, holds }]\`, where \`audience\` is \`public\`
(anyone, signed out too), \`signed-in\`, \`members\` (the app's roster) or \`builders\`. The longest
matching prefix decides, and a part no entry names is for the builders only. So nothing reaches a
player until you declare it: read the map with \`aimeat_datamap_get\`, add the part, and write the
WHOLE map back with \`aimeat_datamap_set\` (it replaces, it does not merge).

**Writers.** The owner, the owner's agents (\`app:write\`) and the collaborators by their level:
a drafter writes the draft side only (refused \`DRAFT_ONLY\` on live), a publisher or a full
collaborator writes both and promotes. The app's code writes keys and files only when the signed-in
person is one of these. Users never write keys or files; they add rows.

**The operator** may read any part for moderation, and every such read is in the app's audit log,
which the owner reads (\`aimeat_app_manage\` action \`audit\`). While the operator has hidden an app, its
space answers the owner, the owner's agents and the operator; everybody else gets \`APP_NOT_FOUND\`.
The same holds for an app only its owner opens (\`open_to: "owner"\`), its \`public\` parts included,
and a caller who is not signed in gets \`SIGN_IN_REQUIRED\` there. An unlisted app behind an access
code answers a refused caller who has no relation to it with \`APP_NOT_FOUND\`, or \`AUTH_REQUIRED\` without a session.

## Live and draft

Each space has a live side, which the published app reads, and a draft side, which only the
app's builders see; on the app's preview \`AIMEAT.appSpace\` reads and writes the draft side. Change
content with \`side: "draft"\`, look at it through the preview
(\`aimeat_app_manage\` action \`preview_link\`), then \`aimeat_app_space_promote\` copies the
keys under \`prefix\`, the files under \`folder\` or everything to live. Promote overwrites and adds,
never deletes, and is written in the audit log. One call copies 500 items; \`more: true\` means call
again with the same scope, and it goes on with the rest (\`unchanged\` counts what live already held).

## Rows: what users add in their own name

A leaderboard, a guest book or ratings are a row space, declared in the data map's
\`space.rows\`: \`{ name, audience, append: "users" | "members" | "builders", onePerUser, rankBy,
keep: "higher" | "lower" | "latest", indexOn, schema, maxRows, whenFull, perMinute }\`. The app
appends and reads with \`AIMEAT.appSpace.rows(name)\` (\`append\`, \`top\`, \`list\`, \`remove\`,
\`onChange\`). A reader sees \`mine\` on their own row and never whose the others are. You moderate
with \`aimeat_app_space_rows_read\` and \`aimeat_app_space_rows_delete\`. Erasing a person's account
removes every row they wrote.

## Limits

Operator settings, these by default: 2 GB and 10 000 keys per app (both sides together), 10 GB
for all app spaces of one owner, or of one organism for an organism's apps; one value holds the
node's value limit (1024 kB by default) and one file the node's file limit. When a space
is full, a write that adds to it is refused (\`QUOTA_EXCEEDED\`), whoever writes: nothing is stored and
nobody pays, and the owner removes content or asks the operator for more room. A write that adds
nothing, a smaller replacement and a delete always pass. Past the key limit a new key is refused, so
fold small keys into one record. A row space holds 100 000 rows and takes 30 rows a minute
per person, a replaced and a removed row counted too. A value or a text file holding an API key or a token is refused (\`SECRET_IN_VALUE\`). \`aimeat_app_space_usage\`
answers the use against every limit; with \`by_part: true\` and \`side\` it answers the space part by
part with who reads each part, which is what to show the person.

A deleted key gives its room back at once, also in a full space, and a deleted file is gone for good. The node
keeps a deleted key for some days, 7 by default, and its operator can put it back. On each side it keeps at
most as much of what was deleted as the space itself may hold, and for all the owner's apps together (or the
organism's) at most what those apps may hold together; past that the oldest deleted keys go for good
before their days are over, whoever deleted them and in whichever of those apps, and \`older_removed\` in the
delete's answer says how many went. \`deleted\` in \`aimeat_app_space_usage\` says what this app keeps now.
Tell the person before you delete many large keys: the ones they deleted earlier may go with it, also in
another of their apps.

A fork starts with an empty space. A transfer to another owner takes the space with it. Deleting
the app deletes the space.

## Moving an older app in: aimeat_app_space_adopt

An app built before the space keeps its files in someone's public storage (\`/v1/pub/<owner>/<key>\`
addresses in its page) and its aimeat-assets manifest in the owner's memory (\`<app>.assets\`). App
Catalog's Application data section tells the owner how much is still outside. The adopt tool
moves that content, in this order, and every step after the plan waits for the person.

1. **\`plan\`** reads and writes nothing. It answers each source: where it is, the target folder,
   the files and bytes, the audience the folder gets (\`public\` when every file was public, else
   \`builders\`), the page addresses that would change, \`not_taken\` (another person's storage, which
   never moves, and the owner's own files you may not read, with the reason) and \`missing\` (an address that names no file).
2. **Show the plan to the person** in their words: how many files, how much, where they go, who
   will read them. Copy when their request or your task covers that, otherwise ask first. \`sources\` with the plan's \`from.prefix\` values takes
   only some of them.
3. **\`copy\`** copies the files into the LIVE side (a file already there with the same content is
   skipped), declares each folder in the data map's \`space.parts\`, copies the manifest to the space
   key \`assets\` with its addresses rewritten, records what it copied in the space key
   \`adopt.sources\`, and writes a DRAFT of the page in which only the old addresses are replaced;
   a page that loads aimeat-assets also gets \`aimeat-app-space.js\` before it, because the manifest
   is now stored in the space. It never publishes. \`more: true\` means call \`copy\` again; \`stopped\` names the file a refusal
   stopped at (a quota, a secret). When the app already has a draft, the tool leaves it and answers
   the replacements for you to make (\`aimeat_app_draft_replace\`).
4. **Check the draft, then preview it.** Open the draft (\`aimeat_app_manage\` action
   \`preview_link\`), check that every picture, sound and data file loads, and give the person the link.
5. **Publish** the draft (\`aimeat_app_draft_publish\`) when the person says so.
6. **\`release\`**, only on the person's word, deletes the originals. It deletes only the files the
   copy recorded whose live copy has the same content, keeps the rest in \`kept\` with the reason, and
   is refused \`STILL_NAMED\` while the PUBLISHED page still names a source. It also removes the old
   \`<app>.assets\` key once the space holds its copy and the published page reads it (it loads
   \`aimeat-app-space.js\`, or no aimeat-assets at all).

The tool moves only the owner's own storage and the storage of the owner's own agents, and only
the owner and the owner's agents with \`app:write\` run it. An agent also needs \`memory:write\` to copy
and \`storage:write\` to release, and it moves the files it may read where they are: public ones, and
with \`storage:read\` those the owner lets it read (visibility \`owner\`, a consent, or
\`memory:read-as-owner\`). The owner in person moves every file. It moves files and the asset manifest;
other keys the app keeps in the owner's memory, and each player's own saves and scores, stay where
they are. \`copy\` and \`release\` are written in the app's audit log as \`space.adopt\` and
\`space.adopt_release\`.

## Gotchas

1. **A part not declared is for the builders.** Players see empty art until the data map names the
   folder and the key \`public\`. \`aimeat-assets\` \`save()\` answers \`declare\` with the parts still
   missing.
2. **\`aimeat_datamap_set\` replaces the whole map.** Read it first and send it back with your
   change, or you erase the rest of the map.
3. **On the preview, \`AIMEAT.appSpace\` works on the draft side by itself**, and so does
   \`aimeat-assets\` through it. A file address written into the page
   (\`/v1/apps/{appId}/space/files/...\`) reads the live side. Content on draft reaches players only
   after you promote it.
4. **The app id is not the file name.** Pass \`stable_id\`; a file name is refused \`APP_NOT_FOUND\`.
`,
};
