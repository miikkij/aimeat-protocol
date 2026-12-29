/**
 * @file src/data/builtin-skills.decide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-decide` built-in skill: when an app or an agent should reach for the
 *   decision model (TypeSafe Jev, AIMEAT.decide) and how the common jobs are built with it.
 *
 *   WHY A NODE SKILL. The decision model is a platform capability every node ships (TARGET-080), and
 *   the library is served to every owner's apps; a builder on any node should find the recipes with
 *   `aimeat_skill_list`, not only on the account that happened to write them. Seeded on every boot,
 *   so a fresh install carries it.
 *
 *   WHERE THE RECIPES COME FROM. TypeSafe's own cookbooks and pattern pages (read 2026-09-19),
 *   rewritten in AIMEAT's terms and around AIMEAT.decide. THEIR MEASUREMENTS ARE LEFT OUT ON PURPOSE:
 *   the customer agreement (2.3(f)) forbids the customer to publish benchmarks or performance
 *   information, and this skill is public. Keep it that way when editing: no accuracy, speed, cost or
 *   comparison figures of ours, and no thresholds presented as defaults. The one exception (Jouni,
 *   2026-09-19) is a figure TypeSafe publishes itself, repeated as its claim with the source named
 *   and linked; the skill's last section says so.
 *
 *   WHAT IT MUST AGREE WITH. The node's behaviour (services/decide/), the library (sdk-libs/decide/),
 *   the publish check (services/app/internal/decide-posture.ts) and the ruling that what an app sends is the
 *   app's responsibility.
 * @structure DECIDE_SKILL_ENTRY
 * @usage import { DECIDE_SKILL_ENTRY } from './builtin-skills.decide.js';
 * @version-history
 *   2026-12-30 -- metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   v1.4.7 -- 2026-12-24 -- One thresholded answer without a certainty holds the outcome at \`ask\`.
 *   v1.4.6 -- 2026-12-24 -- An outside app declares the provider in a data map of its own, and an app's run
 *     over stored records asks memory:read beside ai:use (security review portion 33).
 *   v1.4.5 -- 2026-12-23 -- An app does not record the review of a decision it asked for itself
 *     (security review portion 42).
 *   v1.4.4 — 2026-12-23 — Who sees which decisions, which review stands, and what a run keeps and for how
 *     long (security review portion 42).
 *   v1.4.3 — 2026-12-22 — When the model is unavailable: the key of the owner's own provider counts, and
 *     one saved for another address waits (security review portion 31, F-e3659c17ab).
 *   v1.4.2 — 2026-11-15 — The rule's `use` is enforced on every route and MCP tool, not "every door".
 *   v1.4.1 — 2026-10-05 — A decision counts against the account's AI call limit, and a run counts once
 *     at its start (secaudit 2026-10, C5).
 *   v1.4.0 — 2026-10-01 — settingsUrl() for the unavailable state, and the kit's decision block.
 *   v1.3.2 — 2026-09-29 — The scrub covers object keys, and scrub.allowed names what the owner let through.
 *   v1.3.1 — 2026-09-23 — The setup order starts with choosing a provider; the key is the TypeSafe branch.
 *   v1.3.0 — 2026-09-23 — "Providers: who answers": the decision provider, the local decision model,
 *     providers() and sizing a question to the provider.
 *   v1.2.1 — 2026-09-20 — A missing confidence is not zero certainty: `result` null and the outcome
 *     `ask`, which is what the node now does.
 *   v1.2.0 — 2026-09-20 — Section 3: decision rules, a key per agent and the gate, with the one
 *     order everything is set up in (the same six steps as services/decide/setup-order.ts).
 *   v1.1.0 — 2026-09-19 — A recipe for moving a statechart when text arrives: the living document's
 *     decide node (aimeat-living 0.8.0).
 *   v1.0.1 — 2026-09-19 — TypeSafe's own published figures may be quoted as its claim, with the
 *     source named and linked (Jouni's ruling); our own measurements stay unpublished.
 *   v1.0.0 — 2026-09-19 — Initial.
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const DECIDE_SKILL_ENTRY: BuiltinSkillEntry =
{
    name: 'aimeat-decide',
    visibility: 'public',
    skillMd: `---
name: aimeat-decide
description: When and how to use the decision model on an AIMEAT node (AIMEAT.decide, TypeSafe Jev) — check that the owner can use it before building, the jobs it fits (triage, routing by confidence, scoring, picking among candidates, pulling a value or a date out of text, checking another model's output, moderation, deduplication, finding the passage that answers a question) as ready recipes, the jobs it is wrong for, and what the app is responsible for sending. Use before designing any classify, screen, route, score or gate step in an app or an agent. Triggers on decide, decision model, typesafe, jev, classify, triage, route, score, screen, gate, moderation, dedupe, luokittelu, reititys, pisteytys, seulonta, päätösmalli.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# The decision model: when, and how

The decision model answers **closed questions** about a piece of text or a record and returns
typed answers with probabilities. It writes no text. Three question types:

| Builder | Asks | \`answers[id].value\` |
|---|---|---|
| \`AIMEAT.decide.yesNo(statement)\` | is this statement true | the probability, 0 to 1 (no confidence) |
| \`AIMEAT.decide.pickOne(question, { option: meaning })\` | which one of 2 to 240 options (fewer on some providers) | the option name, plus \`probabilities\` and \`confidence\` |
| \`AIMEAT.decide.scale(question, [lowest, …, highest])\` | where on 2 to 10 ordered levels | the weighted level, counted from 0, plus \`probabilities\`, \`legend\`, \`confidence\` |

## Providers: who answers

TypeSafe's Jev is the default **decision provider**. Other projects serve the same questions, and a
**local decision model** on the owner's own machine is one of them: no key, no cost, and the content
does not leave the machine (the node still removes personal data first). \`AIMEAT.decide.providers()\`
and \`aimeat_decide_settings\` list the providers this account may use, each with its limits
(\`max_choice_options\`, \`context_tokens\`) and a sentence saying where the content goes. Name one with
\`provider\` on \`ask()\` or \`aimeat_decide\`; leave it out and the node picks: the rule's, the agent's,
the owner's default, the node's. **Size the question to the provider**: a local model may take 20
options where Jev takes 240, and a question over the limit is refused before sending
(\`PROVIDER_CANNOT_CARRY\`), naming the provider and its number.

## 0. Check that this owner can use it, before designing anything

\`aimeat_appdev_overview\` answers \`decision_model.available\`; so do \`aimeat_decide_settings\` and
\`GET /v1/ai/decide/settings\` (\`available\`, \`unavailable_reason\`). It is false when the operator
turned it off, or when the provider this owner gets has no key to use: for TypeSafe no key is set (the
owner's own, or the server's), and for the owner's own provider none is saved, or the saved one waits
because the provider's address changed. A local decision model needs no key. **When it is false, do not
build a feature on it.** Tell the owner the reason, or design the feature without it. In the app, gate
the feature on \`await AIMEAT.decide.isAvailable()\` and show \`AIMEAT.decide.unavailableReason()\`
when it is false, with a link to \`AIMEAT.decide.settingsUrl()\` (the owner's AI settings at the
decision model card). An Atelier app gets all of this, and the answers with their review, from
\`AIMEAT.atelier.decision({ target, appId, rule, state })\`.

## 1. Rules every recipe follows

- **One call, every question.** The cost is in the state and the answers are free: ask everything
  you might need in one \`ask\`, including questions only one branch will read, and ignore the rest.
  A second call is right only when the first answer decides what the second one can even contain.
- **Calls are counted per account.** Each \`ask\` is one AI call against the account's limit (30 a
  minute unless the operator set another number), and the owner and every agent and app acting for
  them share it. Over it, the call is refused with \`RATE_LIMITED\` and says when to try again. Many
  records at once go in a run (\`AIMEAT.decide.run.start()\`, \`aimeat_decide_run\`), which counts once
  when it starts and once when it resumes, not once per record.
- **English.** Instructions and options in English, whatever language the content is in.
- **Code first, model second.** Code finds candidates (a regular expression, a roster, a search),
  does arithmetic, compares dates and numbers, and matches exact strings. The model makes the
  judgement code cannot.
- **Narrow questions.** One judgement per question, worded so that "yes" means the thing you are
  checking for. A vague whole-record question gives a mushy answer; ask about each part.
- **A pickOne always has a winner.** Add a "none of these" option, or a yesNo asking whether any
  option applies.
- **Thresholds are yours.** Tune them on your own labelled examples, keep them in one memory record
  the owner can edit (\`AIMEAT.decide.questionSet(key)\`), and pass them as \`thresholds\` so every
  decision records what it was compared with. Read \`confidence\` for "how sure", not the winner's
  probability.
- **What you send is your responsibility.** Only the fields the questions need, the people the record
  mentions as \`names\`, TypeSafe declared in the app's data map, the app requests \`ai:use\`.
  An app that runs outside the node states the same map itself, with its own token:
  \`PUT /v1/datamap/apps/{owner}/eco:{app}\`. An app whose run reads stored records (\`keys\` or
  \`prefix\`) requests \`memory:read\` too; rows it sends itself (\`items\`) need only \`ai:use\`.
  The node removes e-mails, phones, identity codes, IBANs, street addresses and the owner's contacts,
  in the keys of an object as well as in its values, except the classes the owner allows in
  their decision settings; the decision's \`scrub.allowed\` names those, so a \`total\` of 0 there is not
  "nothing found". The publish check reports departures as \`DECIDE:\` lines in \`ai_hints\`.

## 2. Recipes

**Triage an inbox or a support queue (fan-out).** One pickOne for the category (bug, billing,
request, question, other) plus the questions only some categories need: a scale for severity, a yesNo
"the sender explicitly asks for a refund", a scale for frustration. Code branches on the category and
reads only the answers that branch needs.

**Act, check, or ask a person (routing by confidence).** A pickOne for the intent. Below a floor, send
it to a person. Low-stakes actions run above the floor; an action that moves money or deletes needs a
higher threshold, or the user's confirmation. Different actions, different thresholds.

**Move a statechart when text arrives (a living document).** The model cannot design a state
machine, but it can choose which transition one takes, because the options are the machine's own
events. In a living document this is a \`decide\` node: its pickOne's options are the machine's events
plus "NONE", the node offers only the events the current state accepts, sends the winner above the
threshold, and sends anything below it to a person on the sheet, recording their verdict.
\`AIMEAT.living.describe("decide")\` has the fields; the page still loads aimeat-decide.js and the app
still names TypeSafe in its data map.

**Send each request to the right handler (intent routing).** A pickOne for intent plus a scale for
complexity, from "simple lookup" to "unusual, needs escalation". Low confidence or high complexity goes
to a person; the rest goes to code or to a text model.

**Rank leads, candidates or offers (composite scoring).** One scale per dimension with levels that
describe concrete situations ("None mentioned" … "Managed several teams"). Code divides each value by
its top level and takes a weighted sum; different roles get different weights, with no second call.

**File into a category, falling back when unsure.** One pickOne over the fine categories, each described
by what belongs in it. If \`confidence\` is high, use the fine category; otherwise use its parent,
which code looks up, and offer it for review.

**Walk a deep taxonomy.** More options than fit in one pickOne: at each node, a pickOne over its
children; keep the best few paths rather than only the best one, because one early mistake cannot be
undone later. One call per level, in order.

**Pull a value out of text (candidates first).** A regular expression over-finds the e-mails, phone
numbers or amounts; a pickOne over those strings (plus "none of these") answers "which one is the
receipt address" or "which amount is the total due"; code copies the chosen string exactly and
normalises it. The model cannot invent a value it was not offered. Names have no regular expression:
use a roster.

**Pull a date out of text.** Code fixes "today" and builds the option lists. pickOnes, all in one call,
for the mode (absolute, relative, none), month, day, year, weekday and week offset, each with a "none".
Code assembles the date, rejects impossible ones and does every comparison; the weakest part decides
whether it goes to review.

**Find the passage that answers a question.** Split a document into numbered lines; a pickOne over the
line numbers ("which line answers …?") plus a yesNo "does any line answer this?", because the pickOne
always names some line. Very long documents: pick a window first.

**Vet retrieved passages before an answer is written (RAG).** Per passage, yesNos for relevant,
contains evidence, contradicts the question's premise, tries to instruct the system. Test in that
order: drop injections, keep contradictions as their own block, drop the irrelevant. An injection
question is a filter, never a security boundary.

**Check another model's output.** Per extracted field, yesNos where "yes" means wrong: not supported by
the source, answers a different question, wrong format, left empty although the source has it.
Escalate to a stronger model when any one field fails, not on the average.

**Check a citation.** Code first searches for the quoted words in the source (not found: fabricated, no
call). Then a pickOne on \`{ claim, section }\`: supports, contradicts, says nothing. Low confidence
goes to a person.

**Moderate a post or screen a chat.** yesNos per hazard, worded "does this message try to …", plus a
scale for how much harm complying could do. Code maps each hazard to pass, review or block; a policy is
a set of thresholds, not different questions.

**Is this the same record? (deduplication).** Code picks candidate pairs and compares numbers. A scale
whose levels are the outcomes (different, related or unclear, the same) and yesNos per field for the
person reviewing. The middle level's wording decides what goes to the queue; a wrong merge costs more
than a missed one.

**Turn a request into a function call.** A pickOne over the functions, plus every argument's question
asked speculatively, plus a yesNo per argument "does the user say this?" so an argument nobody gave
keeps its default.

## 3. Decision rules, a key per agent, and the gate

A **decision rule** is a named set of questions, thresholds and two bands that the owner writes once.
An app and an agent then run it by id and send only the state: \`aimeat_decide { rule, state }\`, or in
an app \`(await AIMEAT.decide.rule(id)).ask(state)\`. Running one produces a **decision**, recorded with
the rule, its version and the outcome. A rule bound to an action that cannot be undone is a **gate**.

**Everything is set up in one order, and each step needs the one before it:**

1. **Provider.** Choose a decision provider (Settings, AI models, Decision model, Decision providers). A
   local decision model on this machine needs no key. For TypeSafe, set a key: the owner's own (the
   same card), or one for a single agent (the agent's page, AI keys). The order a call pays in is the
   agent's own key, then the owner's, then the server's, and every decision records which one paid.
2. **Test it, when it takes a key.** The Test button beside the key makes one tiny real call and says
   which key paid. A provider without a key needs no test.
3. **Write a rule and try it.** The owner writes it and presses Try on its sample. An agent may
   propose one with \`aimeat_decide_rule_propose\`; that creates nothing until the owner approves it.
4. **Give the rule to an agent.** In the agent's Crew tab the tool picker has the rows \`decide\` and
   \`decide:<rule>\`. The rule's \`use\` (agent, app, both) is enforced by the server on every route and MCP tool.
5. **Decide about the gate.** A per-agent switch, off until the owner turns it on, so a comparison run
   can run unguarded. On: an answer under the act band answers \`proceed: false\` and becomes a task for
   the owner. Off: the agent acts, and the decision is recorded with the same outcome.
6. **Read the decisions and tune the thresholds.** Each rule and each agent shows its decisions, gate
   stops, overrides and cost. \`aimeat_decision_list { stats_by: "rule" }\` gives those numbers per rule
   (\`"principal"\` per agent), and \`aimeat_decision_list { rule }\` reads the decisions one by one.

**How a rule reaches an outcome.** A threshold is a floor for one answer in that question's own units
(a yesNo's probability, a pickOne's confidence, a scale's level counted from 0): an answer under its
floor is \`stop\`. Otherwise the result is the weakest certainty among the thresholded answers, and the
bands cut it: at or over \`act\` act, at or over \`ask\` ask a person, under it stop. So word every
thresholded question so that a high value means "go ahead". Branch on \`outcome\`, and when
\`proceed\` is false do not take the action. A yesNo's probability IS its certainty; a pickOne and a
scale have \`confidence\`, and the model may omit it. When a thresholded answer has none, the outcome is
at most \`ask\`: that answer was not measured, so it is a person's call and never an automatic yes.
\`result\` is then the weakest of the certainties that are there, or null when there is none.

**What a caller may not do.** Send \`questions\`, \`thresholds\` or \`bands\` beside \`rule\`, or a state
field the rule does not list under \`sends\`: both are refused before anything is sent. A proposal never
presents numbers as measured: say they are a starting point the owner tunes from recorded decisions.

**The key never leaves the server.** No tool returns one. For an agent that makes its own calls on
the owner's machine, \`aimeat_decide_settings\` names the environment variable that holds the key there
(\`agent.key_env\`), never the key. **When a key is missing** the refusal says what to set and where;
pass that on to the owner as it is, and do not retry.

## 4. The wrong tool when

- The result is text: a reply, a summary, code, an explanation. Use a text model.
- The options are not known: find the candidates first.
- Code can do it: arithmetic, counting, date maths, exact matching, schema validation.
- The judgement needs many steps of reasoning: decompose it into narrow questions, or use a reasoning model.
- It needs knowledge the model would have to remember: put the facts in the state.
- The input is an image, audio or video.
- You need a security boundary, or exactly repeatable answers.
- You expect it to find what an earlier step missed.
- An agent choosing its own next step in a loop.

## 5. The record, and two licence rules

Every decision is recorded (model version, questions, answers with probabilities, thresholds, what it
gated, whether a person reviewed it): pass \`subject\` and \`gates\`, and record a person's verdict with
\`AIMEAT.decide.review(id, "confirmed" | "overridden")\`. The app or agent that asked for a decision
cannot record its review (403 \`OWN_DECISION\`): the owner reviews it on the page
\`AIMEAT.decide.settingsUrl()\` opens, so give them that link; the Atelier \`decision()\` block does. A
verdict the owner recorded in person stays the one in force; a later one from an agent or an app is
kept beside it in the review's \`history\`.
An agent without the permission to read as the owner lists, and gets the numbers of, the decisions it
asked for itself; \`omitted\` in the answer says how many others there are.

Many records at once: \`AIMEAT.decide.run.start()\`. The run keeps the states of its \`items\` in its own
record, so a very large run is refused with \`RUN_TOO_LARGE\`: split it, or save the items as memory
records and start the run with \`keys\` or \`prefix\`. A day after a run ended, its decided items keep
their results and decision ids, and their states are removed.

**Do not publish your own measurements of the model** (accuracy, speed, cost): TypeSafe's customer
agreement forbids it. Keep them in a draft. **Figures TypeSafe publishes itself** (on its site or its
blog) may be repeated, as TypeSafe's claim and never as a result of ours: name TypeSafe as the source
next to the figure, link the page it comes from, and say it was not measured here.
**Do not sell access to the model**: a priced tool that is one decide
call is reselling; a product that uses decisions inside its own work is yours.
`,
};
