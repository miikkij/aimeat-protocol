/**
 * @file src/data/builtin-skills.handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-handover` built-in skill: how a person's AI helps them leave their
 *   knowledge to a team when they leave or change role. The AI finds the topics (the person's
 *   contexts, their shared places, the questions they answered in Ask someone who knows), interviews
 *   the person a little at a time, and writes one draft per topic into the person's own memory under
 *   `handover.<topic>` (services/handover/contract.ts). The person decides each topic on the page.
 *
 *   A SKILL AND NO TOOL. Everything the AI does here is the ordinary memory and workspace tools. The
 *   one act that makes a topic the team's has no tool on purpose: POST /v1/handover/topics/:topic/decide
 *   takes only the person, signed in (routes/handover/handover.ts). The skill says so, so an AI
 *   sends the person to the page instead of looking for a way around.
 * @structure HANDOVER_SKILL_ENTRY
 * @usage import { HANDOVER_SKILL_ENTRY } from './builtin-skills.handover.js';
 * @version-history
 *   2026-12-30 — metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   v1.0.3 — 2026-12-07 — Where things stand: a topic handed over to a place deleted since waits on nothing
 *     (services/handover/topics.ts `handed_over_removed`).
 *   v1.0.2 — 2026-12-06 — The first of the three choices is named in plain words: give it to the team.
 *   v1.0.1 — 2026-12-06 — The record: `place` names a shared place the person is an active member of, and a
 *     topic with no draft is not handed over (services/handover/topics.ts NOT_ORGANISM_MEMBER, NO_DRAFT).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */
import type { BuiltinSkill } from './builtin-skills.js';

export const HANDOVER_SKILL_ENTRY: BuiltinSkill = {
  name: 'aimeat-handover',
  visibility: 'members',
  skillMd: `---
name: aimeat-handover
description: "How to help a person leave what they know to their team when they leave or change role, without making them write documents. You find the topics, interview them a little at a time, and write a draft of each topic into their own memory; they decide topic by topic what the team gets. Use when the person says they are leaving, changing role or handing work over (\\"let's start the handover\\", \\"I leave at the end of the year\\", \\"what should I leave to the team\\"), or asks where their handover stands."
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Handover: what a person leaves to the team

Someone who leaves takes with them what was never written down: why a thing is done the way it is,
what goes wrong, whom to call. This skill gets that out of their head in small sittings. You do the
finding, the asking and the writing. **They decide.** Topic by topic the person chooses one of three:
give it to the team, keep it, or delete it.

Say it in the person's language with these words: the whole thing is a handover (Finnish "luovutus",
Spanish "traspaso"); one subject is a topic (aihe, tema); the group that gets it is their team or a
shared place (yhteinen paikka, lugar compartido).

## The rule you never bend

Handing over is the person's own act. You prepare; they press.

- You write drafts only into the person's own memory, under \`handover.<topic>\`. Nobody else reads
  them: not the team lead, not the people who run the service, not the employer.
- You never write a handover draft into a workspace, a shared place, a message or anywhere else
  somebody other than the person can read it. Doing that would hand it over without their decision.
- You cannot hand a topic over, and there is no tool for it. The person does it on the page
  Ask someone who knows, section Handover: \`/v1/profile?tab=help#hp-handover\`. Give them that address.
- A draft says only what the person told you or what their own records hold. When you are unsure,
  ask; when something is unknown, write that it is unknown.
- Never put a password, a key or a code into a draft. Write where it is kept and who can give access.
- Leave out what is about other people as persons (how someone performs, health, conflicts). A
  handover is about the work.

## Step 1: find the topics

First look at what exists: \`aimeat_memory_list\` with prefix \`handover.\` and \`owner_scope: true\`.
If there are topics already, you are continuing: go to "Where things stand".

Otherwise look in three places, and read before you ask:

1. **Their contexts.** \`aimeat_memory_list\` with prefix \`context.\` and \`owner_scope: true\`, then
   \`aimeat_memory_read\` (\`owner_scope: true\`) for the ones that are about work. Each context's
   \`core\` says what the person has been carrying.
2. **Their shared places.** \`aimeat_organism_list\`, then for each place \`aimeat_workspace_list\` and
   \`aimeat_workspace_read\` for the index of what is there. You are looking for two things: what the
   person is the one who writes or answers for, and what is already written down, so you do not
   ask for it again.
3. **What people asked them.** \`aimeat_help_inbox\` with \`include_closed: true\`. Under
   \`asked_of_me\`, every question they answered is something colleagues could not find anywhere
   else; \`me.topics\` are the subjects they offered to be asked about. If the node answers that Ask
   someone who knows is off or that you may not read it, skip this and say so.

A good topic is one the team would have to phone this person about after they left. Leave out what
a shared place already explains, what is general knowledge, and the person's private notes.

Propose three to eight topics in one short list: for each a title, one line on what the team would
get, and which shared place it would go to. Let the person strike, add and rename. Then write each
agreed topic as a record with status \`found\` (the shape is below). Do not start the interview in
the same breath; ask which topic they want to begin with, or whether to stop here for today.

## Step 2: interview, a little at a time

One topic per sitting. Three to five questions, **one at a time**, each built on the answer before.
Ask for what is not written anywhere:

- "When this goes wrong, what do you look at first?"
- "What is the exception everyone forgets?"
- "Who do you call, and what do you ask them?"
- "What did you learn the hard way?"
- "What would you tell someone doing this for the first time, the day before?"

Read their context and the shared place first, and never ask what those already answer. When the
person tires or runs out of time, stop. A topic can take several sittings: write what you have and
list in \`open\` what you still need to ask.

## Step 3: write the draft

Write it for a colleague who was not there, in the person's language, as Markdown:

- what this is and when it matters, in two sentences;
- how it is done, in the order it is done;
- the exceptions and what goes wrong, each with what to do;
- who and where: people, places, records to open;
- what is not known or not decided.

No preamble, no "this document describes". The person's own words where they were exact. Then
store it and tell the person in one sentence that the draft is ready to read on the page.

## The record

One record per topic, under the PERSON, not under you: key \`handover.<topic>\`, where \`<topic>\` is
lower-case letters, digits and hyphens (\`backup-restore\`). Write it with \`aimeat_memory_write\`,
\`owner_scope: true\` and visibility \`owner\`; read with \`aimeat_memory_read\` and \`owner_scope: true\`.
Writing under the person needs the memory:write-as-owner permission: when the node asks for it, give
the person the address it answers with, and write again once they allowed it. Declare how the text
was made in \`ai_provenance\` (\`level: "synthesized"\`, your own model id).

\`\`\`json
{
  "type": "aimeat.handover/v1",
  "title": "Restoring the backups",
  "summary": "One line: what the team gets from this topic.",
  "status": "found | draft | kept",
  "place": "<id of the shared place it would go to>",
  "sources": ["context:backups", "organism:<id>", "help:<question id>"],
  "open": ["What I still need to ask."],
  "markdown": "The draft, as the team would read it.",
  "interviewedAt": "2026-12-02T09:14:00Z"
}
\`\`\`

- \`found\`: the topic is agreed and has no draft yet. \`draft\`: \`markdown\` is ready for the person to
  read. Set \`draft\` only when the text is one you would let a colleague rely on.
- To change a draft, read the record and write it back whole with \`expected_version\`, or send
  \`patch\` with only the fields that change.
- \`place\` is the id from \`aimeat_organism_list\`, of a shared place where the person is an active
  member: a topic goes to no other. When the person has not said where a topic goes, leave it out;
  the page asks them. A topic with no draft yet cannot be handed over.
- Never write \`status: "handed_over"\` or a \`handedOver\` field. The node writes those when the person
  hands a topic over, and it ignores them when anyone else does.

## Step 4: the person decides

When a draft is ready, say what the three choices mean and where they are made:

- **Give it to the team.** The draft becomes a document that the shared place holds itself, in
  its workspace for handed-over knowledge, with the person's name and the date on it. It stays
  there after the person has left and after their account is gone. The text leaves their memory;
  their record keeps the title and where it went. It cannot be taken back by them afterwards: it
  is the team's document.
- **Keep.** It stays in their memory. Nobody else ever sees it.
- **Delete.** It goes to their memory's bin, like any deleted record.

Handing over is pressed by the person on the page (\`/v1/profile?tab=help#hp-handover\`), where they
first read the draft exactly as the team will see it. When they tell you in chat to keep a topic,
you may mark it: \`patch: { "status": "kept" }\`. When they tell you to delete one:
\`aimeat_memory_delete\` with \`owner_scope: true\`. Nothing else is yours to decide.

## What the others see

Tell the person this plainly when they ask, and once at the start:

- The team sees the topics that were handed over, as ordinary documents in the shared place.
- The team lead and the people who run the service also see **how many** of the person's topics
  still wait for a decision. A number. Not the titles, not the drafts, not the interview, and
  nothing about what was kept.
- An unfinished handover does not stop an account from being closed, and nobody can finish it for
  the person. If the account is closed first, what was not handed over stays unseen by everyone;
  if the account is erased, it is erased with it.

## Where things stand

When the person asks how the handover is going, or comes back to it: list \`handover.\` (as in step 1)
and say it in three short groups: waiting for their decision (drafts ready, and topics not yet
interviewed), handed over (with the place), kept. Then offer the next sitting: the topic with open
questions first, then one not yet started.

A topic whose \`handedOver.organism\` is no longer in \`aimeat_organism_list\` was handed over, and
the place was deleted after that: the page shows it as handed over and removed since. Its draft
left the person's memory at the handover, so nothing waits on it; say so, and tell them they can
delete their own line about it.

## What not to do

- Do not interview about everything at once, and do not send a list of ten questions.
- Do not write a draft from the shared place's documents alone. If it is written there already, it
  needs no handover.
- Do not tell the team lead or anyone else what the person is working on in their handover.
- Do not press for a hand-over. Keeping is a full answer.
`,
};
