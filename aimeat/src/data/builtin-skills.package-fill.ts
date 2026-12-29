/**
 * @file src/data/builtin-skills.package-fill.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-package-fill` built-in skill: after a package that brings a shared place and
 *   a workspace is installed, the person's AI asks for their own details and puts them in place of the
 *   example rows the package brought (NextGen 2026-12, feature 11).
 *
 *   The work is in this text. It names no tool of its own: the AI reads the install with
 *   aimeat_package_instances and writes with the workspace row tools every member's AI uses.
 *
 *   It must agree with services/install/set-view.ts (the `sets` answer: places, workspaces, spaces,
 *   example_rows, examples_left, fill, next_step, removal), services/install-set/set-examples.ts (an
 *   example is known by its row id and its content), services/install/set-remove.ts
 *   (clearSetExamples: `clear_examples` removes only rows that are still examples) and the workspace row tools in
 *   tool-catalog/definitions/workspace-spaces.ts.
 * @structure PACKAGE_FILL_SKILL_ENTRY
 * @usage import { PACKAGE_FILL_SKILL_ENTRY } from './builtin-skills.package-fill.js';
 * @version-history
 *   2026-12-30 — metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   2026-12-23 — The names a package gives are in the language of the person's account when it has them.
 *   2026-12-21 — The removal paragraph says that nothing is removed in a place the person no longer
 *     runs, and that a place goes whole only for one of its owners (services/install/set-view.ts
 *     removalOf; security review portion 29, F-6fa0a9aa5c).
 *   v1.0.2 — 2026-12-15 — `fill: none` with nothing written is a place to fill, not one to leave: ask for
 *     the person's details and write them (the next step now says so; ninth walk, 15.12).
 *   v1.0.1 — 2026-12-06 — The permissions: clear_examples takes packages:write, a removal that deletes rows, a
 *     workspace or a place also organism:write and memory:purge (services/install/set-remove.ts DELETE_WORDS).
 *   v1.0.0 — 2026-12-05 — Initial.
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const PACKAGE_FILL_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'aimeat-package-fill',
  visibility: 'public',
  skillMd: `---
name: aimeat-package-fill
description: After a package that brings a shared place and a workspace is installed on an AIMEAT node, replace its example rows with the person's own details by asking them a few questions. Use when the person says "fill in my own details", "replace the examples", "set this package up for my business", or when aimeat_package_install or aimeat_package_instances answers a next_step that names this skill
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Fill an installed package with the person's own details

## Say it this way

"The package made a place of your own and put a few example rows in it, so you can see what belongs
there. I ask you for your own details and put them where the examples are."

Speak in the person's language and use their words. A shared place is what the tools call an
organism; a workspace is one part of it; a space is one list in the workspace.

## 1. Find what there is to fill

\`aimeat_package_instances\` answers \`sets\`: one entry per package of this kind. In each:

- \`places[]\`: each shared place the package made, with \`id\`, \`name\` and \`open_path\` (the address
  on this node that opens it);
- \`places[].workspaces[]\`: each workspace, with \`id\`, \`name\`, \`open_path\` and \`spaces[]\`;
- per space: \`kind\` (rows, records or documents), \`count\`, \`example_rows\` (how many the package
  wrote) and \`examples_left\` (how many are still as the package wrote them);
- \`fill\`: \`examples\` (nothing filled yet), \`partly\`, \`filled\`, \`empty\`, or \`none\` (the package
  brought no examples);
- \`next_step\`: what to do now.

With more than one entry, ask the person which one they mean. With \`fill\` at \`filled\` there is
nothing to replace: say so, and ask what they want to add or change. With \`none\` the package brought
no examples: when \`own_rows\` and \`own_records\` are 0 nothing is written yet, so ask for the person's
details and write them into the spaces (sections 3 and 4, with no examples to replace); otherwise ask
what they want to add or change.

## 2. Read the examples before you ask anything

For each row space with \`examples_left\` above zero:

\`aimeat_workspace_rows_read { organism_id, ws, space }\`

The example rows show the fields and what a good row looks like. \`aimeat_workspace_read { organism_id, ws }\`
gives the workspace's readme, its spaces and the schema each row is held to.

## 3. Ask, one list at a time

- Start with what you already know. Details the person gave earlier in this conversation, or keeps
  in memory or a context (\`aimeat_memory_search\`), are used first and shown to them: "I have your
  address as …, is that still right?" Ask only for what is missing.
- One space at a time, in this order: the details of the business, then what they sell and at what
  price, then the rest.
- Take the answer in any form: a sentence, a pasted price list, the text of their web page.
- Never invent a price, a name, an opening hour or a customer. A field the person does not know
  stays out of the row, when the schema allows it, or you ask again.
- A list the person has nothing for yet (no customers so far): ask whether the examples can go
  with the rest or should stay as a model for later. An example left in place is still counted as
  an example, and the Packages page says how many are left.

## 4. Write the person's rows in place of the examples

One call per space:

\`aimeat_workspace_rows_append { organism_id, ws, space, rows: [{ row_id, body }] }\`

- **A row the person also has** (the one row of business details, a service with the same name):
  write the person's content under the SAME \`row_id\` as the example. That replaces the example's
  content, and the node no longer counts the row as an example.
- **A new row**: give it a \`row_id\` of your own, short, lowercase, with hyphens, made from its name
  ("haircut-short"). Writing the same \`row_id\` again later changes that row instead of adding one.
- **The examples that are left**: when the person's rows are in, take the remaining examples away
  in one call, \`aimeat_package_instance_set { set_id, clear_examples: true }\`. It removes every row
  that is still exactly as the package wrote it, and no other row: a row the person wrote, and an
  example you wrote over, stay. It answers how many went and how many are left. Do not delete
  example rows one by one with \`aimeat_workspace_rows_delete\`: that tool removes any row for good,
  so it takes a permission the person gives separately (\`memory:purge\`), and this call does not
  need it: it takes \`packages:write\`, as every change to an install does.
- A list the person wants to keep as a model for now: write the other lists first, and leave
  \`clear_examples\` until they say the examples can go. It clears every list at once.
- The field names and types are the schema's. \`SCHEMA_VALIDATION_FAILED\` names the row and the
  field that is wrong: correct that field and send the rows again; nothing of a refused call is
  written.
- Personal data of other people (a customer's name, phone or notes) goes in only as the person
  gives it. Tell them once who can read the place: only they, until they invite somebody.

## 5. Check that no example is left

Call \`aimeat_package_instances\` again. After \`clear_examples\`, \`examples_left\` is 0 in every
space and \`fill\` is \`filled\`. If a number is not what you expect, read that space again and say what is
still an example.

## 6. Names and the readme

The place and the workspace carry the package's names, in the language of the person's account when the
package has it. Ask whether to name them after the person's
business, and then: \`aimeat_organism_update { organism_id, name }\` and
\`aimeat_workspace_update { organism_id, ws, name, readme }\`. The readme says in two or three
sentences what the workspace holds now, in the person's language.

## 7. Tell the person what you did

Lead with what they have now: which lists hold their own details and how many rows each, and the
address that opens the place (this node's address followed by \`open_path\`). Then what is still
open: a list left with examples, a detail they did not know. Leave ids and tool names out.

## What the person can count on

- The place is theirs. The package added nobody to it, and nobody else reads it until they invite
  someone.
- Removing the package later takes away what the package brought: its apps, the example rows that
  are still examples, and a workspace or place that then holds nothing of theirs. Every row they
  wrote or changed stays, in the place, which is then theirs alone. In a place the person no longer
  runs (they left it, or are no longer its creator or an admin) nothing is removed, and a place goes
  whole only for one of its owners.
  \`aimeat_package_instance_set { set_id, remove: true, dry_run: true }\` says exactly what would go
  and what would stay; read its \`removal.summary\` to the person before you remove anything. A
  removal that deletes rows, a workspace or a place also needs \`organism:write\` and
  \`memory:purge\`; without them nothing is removed and the answer says so, and the person grants
  them or removes the install on the Packages page. A company's public facts that the package
  brought stay when you may not change companies (\`company:write\`): the answer names each one in
  \`kept_records\` with the reason. Tell the person, who can delete them or give you that permission.
- When a tool refuses, say what it said and what the person can do. Do not work around it.
`,
};
