/**
 * @file src/data/builtin-skills.app-builder-atelier-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-app-builder-atelier-2` built-in skill: a NEW app that keeps records is made from its data
 *   model with Atelier 2. It names the one text to read and the five steps, and holds nothing the specification
 *   says, so the two cannot part. The first Atelier skill (builtin-skills.app-builder-atelier.ts) is for the apps
 *   made with it, pages that keep nothing, and games.
 * @structure APP_BUILDER_ATELIER_2_SKILL_ENTRY
 * @usage import { APP_BUILDER_ATELIER_2_SKILL_ENTRY } from './builtin-skills.app-builder-atelier-2.js';
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import type { BuiltinSkill } from './builtin-skills.js';

export const APP_BUILDER_ATELIER_2_SKILL_ENTRY: BuiltinSkill =
{
    name: 'aimeat-app-builder-atelier-2',
    visibility: 'public',
    skillMd: `---
name: aimeat-app-builder-atelier-2
description: Build a NEW app that keeps records (tasks, projects, bookings, customers, loans, notes, a team's shared work, also together with AIs) from its data model with Atelier 2. A working app is open first and is then made the owner's. Use it before any other builder skill when the app is new and stores something. A game, a page that keeps nothing, and an app already made with the first Atelier use node:aimeat-app-builder-atelier.
license: MIT
metadata:
  audience: agent
  entry_point: "true"
---

# A new app that keeps records: Atelier 2

A new app that keeps records is a data model and one call. The model says what the app keeps, who sees it and the
steps of the work, and \`AIMEAT.atelier.modelApp()\` makes the whole app from it: sign-in, projects with their own
people, a page for each kind of record, steps that two people or two AIs cannot take at once, what waits and what has
happened, invitations, a start text for an AI, a tour, and the tools the person's own AI uses.

**Read one text, then build:** \`aimeat_handbook_get { tier: "build-app-atelier-2" }\`, over HTTP
\`GET /v1/prompts/build-app-atelier-2?format=txt\`. It is short and it is the whole way. Read nothing else before the
app is open; it lists the sections to look things up in later.

1. Copy the working app: template \`shell-records\`.
2. Make its data model the owner's, line by line from what they asked.
3. Publish it, open it and compare it with what they asked.
4. Write code only for what is still missing.
5. Give it its look, and finish.

An app that was made with the first Atelier (it loads \`/v1/libs/aimeat-atelier.js\`) stays with it, and is changed with
\`node:aimeat-app-builder-atelier\`. Move it to Atelier 2 only when its owner asks for that.
`,
};
