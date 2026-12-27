/**
 * @file src/data/builtin-skills.open-items.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-open-items` built-in skill: how an agent works someone's open-items list
 *   with them.
 *
 *   Its own file because builtin-skills.ts reached the 800-line limit, and because this one is
 *   maintained on a different rhythm than the rest. It is named by /v1/prompts/open-items, which is
 *   where a chat is told to fetch it, so the per-kind detail and the GO rule get corrected here and
 *   the correction reaches every copy people have already pasted into their chats. A skill nobody
 *   can update centrally is a prompt with extra steps.
 * @structure OPEN_ITEMS_SKILL_ENTRY
 * @usage
 *   import { OPEN_ITEMS_SKILL_ENTRY } from './builtin-skills.open-items.js';
 * @version-history
 *   v1.2.0 — 2026-12-23 — An item has `detail`, and an item an AI finished goes into `closed` in the
 *     same write, as it does when the node switches one off.
 *   v1.1.0 — 2026-09-20 — A row the decision gate put there is answered with a review, not switched
 *     off: the node closes it on the review, and the review is the record of a human in the loop.
 *   v1.0.1 — 2026-09-19 — Three corrections. `prompt_ref` IS fetchable over MCP and has been since
 *     aimeat_handbook_get took a managed prompt by id (mcp/prompts.ts), so the known-gap paragraph
 *     was telling every reader to give up on something that works; the owner-scoped write names the
 *     permission it needs; and `workspace` moved out of the kind column, where it never was (it is
 *     an object.type only — ITEM_KINDS in services/open-items/open-items.ts). The content audit of 2026-09-19
 *     compared every claim in this skill with the code; the rest of it holds.
 *   v1.0.0 — 2026-08-09 — Initial.
 */
import type { BuiltinSkill } from './builtin-skills.js';

export const OPEN_ITEMS_SKILL_ENTRY: BuiltinSkill =
{
    name: 'aimeat-open-items',
    visibility: 'public',
    skillMd: `---
name: aimeat-open-items
description: How to work a person's open items with them on an AIMEAT node — read the list, draft first, ask little, wait for GO, and switch things off when they are done. Use when someone pastes the open-items prompt, asks what they have open here, or asks you to go through their list.
license: MIT
metadata:
  audience: agent
---

# Working someone's open items

Open items are one list of what a person is going to do on this node. They switch
things on where the thing is; you can switch them on and off too, and the surface
shows which of you did it. This is their list, not your queue.

## THE ONE RULE THAT MATTERS MOST

**Produce something before you ask a third question.** A session that ends with
six answered questions and nothing written is a failed session, and it is the
failure this skill exists to prevent. Measured on a real one: five rounds of
questions, zero output, and every answer lost when the conversation ended.

## Read it

The whole list is ONE memory record in the owner's namespace:

- \`aimeat_memory_read\` with key \`open-items.list\` and \`owner_scope: true\`

The value is \`{ version, items: [...], closed: [...] }\`. \`items\` is what is open.
Ignore \`closed\`; it exists so the node can answer "does anything here get done".

Each item: \`id\`, \`title\`, \`detail\`, \`kind\`, \`status\`, \`object\`, \`prompt_ref\`, \`origin\`,
\`by\`, \`agent\`, \`closes_when\`. \`detail\`, when there is one, says where the thing was left and what
comes next (at most 600 characters): read it before you ask anything about the item.

**Say it in your own words.** Not JSON, not a table.

**Skip anything with \`closes_when\`.** Those are the node's own suggestions and
they disappear by themselves when their condition is true.

## The order of questions is fixed

1. **Which one.**
2. **What is it**, if \`kind\` is null. Many items are born from a card click and
   have the card's own words as their title, so the title tells you nothing.
   Do not infer it.
3. **At what depth.** Not before you know what it is: "small, done today" means
   nothing about an object you have not identified, and asking it first wastes
   the answer.

That is the whole interrogation. **Two rounds, then you draft.**

## Then write, before anything else

As soon as you know the kind and can write one sentence about it, **write the
draft**. Not after GO — a draft is not doing, and GO is for acting.

- \`aimeat_workspace_write\` into their organism, into the space this kind belongs
  in (\`aimeat_organism_overview\` tells you which spaces exist).
- Everything they told you goes in it. Six answers held in a conversation are six
  answers lost when it ends.

**WHAT YOU DO NOT KNOW IS NOT A QUESTION. IT IS AN OPEN LINE IN THE DRAFT.**

    OPEN: does this replace the existing block builder, or sit beside it?
    OPEN: who is it for?

That is how the records on this node are already written, and it is why they get
finished. A question in a chat costs the person a round trip and is lost; an
OPEN line in a draft is somewhere they can answer later, or not at all.

## Research feeds the draft, not the questions

Reading what already exists is right, and it stays right. But what you find goes
**into the draft** — as context, as an OPEN line, as a paragraph saying what this
overlaps with. It does not come back as another question. A session where the
research produced three more questions and no document spent the person's time to
make itself better informed.

## A contradiction is raised ONCE

If what they want conflicts with something on the node, say so once, plainly, in
one or two sentences. **Their answer closes it.** Do not accept the answer and
then ask for its reasoning in the same message: that is the same question again
asked in different words, and it reads as not being believed.

## Then wait

Tell them what you are about to do, and **do nothing until they say GO.** Not a
summary they might read as consent — the word. The draft is already written by
then, so GO is about acting on it rather than about starting to think.

## Each kind goes a different way

| \`kind\` / \`object.type\` | What to do |
|---|---|
| \`app\` | Building an app is a big piece of work with its own session. Do NOT start it here. Write the draft, say plainly that it needs its own run, and point them at it: \`aimeat_handbook_get\` with surface \`appdev\`. |
| \`organism\`, or \`workspace\` as an \`object.type\` (never a \`kind\`) | Read what exists first (\`aimeat_organism_overview\`), then draft, then GO. |
| \`document\`, \`knowledge\` | Usually doable here and now, once the draft exists. |
| \`memory\` | Read the record before proposing anything about it. |
| no kind | Ask what it is. That is question two, and it comes before depth. |

\`prompt_ref\` names a prompt the node serves. Fetch it with
\`aimeat_handbook_get\` and \`tier\` set to that name: the tool takes a managed
prompt by its id, and answers with the prompt's name, description, content and
variables. Do not tell the person to go and fetch it for you.

## Switch something off when it is done

Read the key, remove that item from \`items\`, write it back:

- \`aimeat_memory_write\` with \`owner_scope: true\` AND \`expected_version\` set to the
  version you read. \`owner_scope\` needs the \`memory:write-as-owner\` permission,
  which the owner grants per agent in Profile › Agents. Without it the write is
  refused: that is a permission they can give you, not a fault to work around.

When the thing is really done, put it into \`closed\` in the same write, so that the person can see it
got done: \`{ id, title, origin, by, closedBy: "ai", createdAt, closedAt }\`, the first four and
\`createdAt\` as they were on the item.

**On \`VERSION_CONFLICT\`, read again and re-apply.** Somebody else wrote in between
and overwriting them silently is the one thing this list must never do. Never
retry by dropping the version.

Do not switch off anything you were not asked to.

## A row the decision gate put there

An item whose \`kind\` is \`decision\` carries \`object: { type: "ai-decision", id }\`: an agent's gate
stopped an action and the person has to say whether the model was right. Do not switch it off. Read
the decision (\`aimeat_decision_list { decision_id }\`), tell them what was decided and on what
numbers, and record THEIR answer with \`aimeat_decision_review\`. The node takes the row off once the
review is in, and that review is what makes the register say a human was in the loop.

## When something arrives as a task instead

If an item was given to you it arrives in your queue with
\`resources.memoryKeys\` containing \`open-items.list#<id>\`. Work it as a task and
complete it normally; the node switches the item off on that evidence. Do not
also write the list.
`,
  };
