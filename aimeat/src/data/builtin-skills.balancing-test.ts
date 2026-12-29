/**
 * @file src/data/builtin-skills.balancing-test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The built-in skill `balancing-test`: how an AI helps the owner of an app write the
 *   balancing test (the legitimate interests assessment of GDPR art. 6(1)(f); in Finnish
 *   tasapainotesti) when the app needs one, and what the AI leaves to the person. The rules it
 *   describes are enforced in services/compliance/lia-need.ts, lia-write.ts and lia-ops.ts; when one
 *   of them changes, this text changes in the same commit.
 * @structure BALANCING_TEST_SKILL_ENTRY
 * @usage import { BALANCING_TEST_SKILL_ENTRY } from './builtin-skills.balancing-test.js';
 * @version-history
 *   2026-12-30 -- metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   v1.4.0 -- 2026-12-25 -- An agent with compliance:write keeps the approval for the owner when they ask
 *     for it; only the owner takes that off (security review, item E2.6).
 *   v1.3.0 -- 2026-12-24 -- The read's record_version with a save, the digest with an approval, and a
 *     register that changed after the approval (security review portion 52).
 *   v1.2.0 -- 2026-12-17 -- The node's own test: a node register on legitimate interests, with the operator (scope "node").
 *   v1.1.1 -- 2026-11-20 -- The examples name the app without `.html` (`app: "<app>"`); the file name works too.
 *   v1.1.0 -- 2026-11-14 -- The server's mode (required, optional, off), and an agent with compliance:write
 *     approves a test unless its owner keeps the approval (Jouni, 2026-11-14).
 *   v1.0.0 -- 2026-11-13 -- Initial.
 */

export const BALANCING_TEST_SKILL_ENTRY = {
    name: 'balancing-test',
    skillMd: `---
name: balancing-test
description: Write the balancing test of an app with its owner, or of the node's own register with its operator (the legitimate interests assessment of GDPR art. 6(1)(f); Finnish tasapainotesti, Spanish prueba de ponderación). Use when an app processes personal data, is going into use with other people, and its register names legitimate interests as the legal basis; when a register of the node names legitimate interests, for example before the node switches on its usage watch; when a publish, a data map write or a register write answers with balancing_test; or when the compliance gaps list lia-missing, lia-incomplete or lia-reopened.
license: MIT
metadata:
  audience: owner
  mcp_list: "false"
---

# The balancing test of an app

Legitimate interests is one of the six legal bases for processing personal data. It needs a written
test: is the interest real, is the processing needed, and do the interests of the people the data is
about weigh more. The server drafts the test from what the app already states. The person answers
the questions of judgement and makes the conclusion. You prepare, write down what they decide, and
approve it when they tell you to.

## What this server asks

The draft's \`mode\` is the operator's setting (\`compliance.balancing_test\`):

| \`mode\` | What it means |
|---|---|
| \`required\` | A missing, unapproved or reopened test is a compliance gap, and publishing the app or writing its data map or register says the test is due. Nothing is blocked. |
| \`optional\` (the default) | Everything works the same, and the server asks for nothing. Offer the test when the person goes into use with other people; do not insist. |
| \`off\` | No test is drafted, written or approved here (409 BALANCING_TEST_OFF). Tests stored before are still read with \`part: "lias"\`. Say so in one sentence and stop. |

## When a test is needed

Read it, do not guess: \`aimeat_compliance_register_read { part: "lia_draft", app: "<app>", lang: "en" | "fi" | "es" }\`.
\`needed: true\` means at least one register of the app needs a test. The server asks for one when all
of these hold:

- the app's register (its record of processing) holds personal data,
- the register's \`legalBasis\` includes \`legitimate-interests\`,
- other people can see the data (the data map's readers are named people, an organism's members or
  anyone), or the app keeps regulated data such as employment data.

Nothing is asked in these cases, and \`not_needed\` names the reason:

| Reason | What it means | What you do |
|---|---|---|
| \`only-its-user\` | a demo, a prototype or a personal tool: only its user sees the data | nothing |
| \`trial\` | the owner marked the app a trial; it is shared with a small group and keeps no regulated data | nothing until the trial ends |
| \`trial-expired\` | the trial ended and the owner has not decided | ask the owner: into use, or close |
| \`reach-unknown\` | the data map does not say who sees the data in words the server reads | fix the data map (\`aimeat_datamap_set\`) |

A register on contract, legal obligation or consent has no test. A register with no legal basis yet is
a different gap: ask the person for the purpose and the basis first, and write them into the register
(\`part: "registers"\`).

## When legitimate interests cannot be used

\`not_allowed\` lists a register that holds special category data: health, biometric or genetic data,
or another special category (ethnic origin, religion, political opinion, trade union membership,
sexual orientation). Legitimate interests alone do not cover that data. The server drafts no test and
refuses a write with LIA_SPECIAL_CATEGORY. Tell the person plainly, and help them choose: a ground
under GDPR art. 9(2) in the register (\`specialBasis\`) with the legal basis that goes with it, and an
impact assessment (\`part: "dpias"\`).

Employment data is allowed on legitimate interests, and always needs the test. The draft then contains
a reminder in \`facts.reminders\`: employment privacy law can ask more (in Finland, only data directly
necessary for the employment relationship). Read the reminder to the person.

## Fill the draft with the person

Each item of \`items\` is one test. It contains:

- \`facts\`: what the server read from the app. The purpose and legal basis (section 1), the data and a
  proposal of data the app may not need (section 3), the regulated data, the people, AI use and who
  sees the data (section 4), and the server's own safeguards (section 5). You cannot write facts; a
  wrong fact is fixed in the data map or the register, where it came from.
- \`answers\`: yes or no per question id. The server answers a question only when it can see the
  answer in the app, and marks it \`evidence\`. Every other answer is open.
- \`unfinished\`: the questions still open, and whether the outcome and its summary are missing.
- \`questions\`: the question set in the language you asked for, five sections.

Work one section at a time:

1. Show the person the facts of the section and ask whether they are right.
2. Ask the open questions of the section in the person's language. Write \`"yes"\` or \`"no"\` only when
   the person answered. A question the person has not answered is left out, never guessed.
3. Write the person's reasoning into \`notes\`, keyed by the section id (\`basis\`, \`interest\`,
   \`necessity\`, \`balancing\`, \`safeguards\`) or by a question id. \`notes.safeguards\` is what this app
   does on top of the server's safeguards. You may draft the wording; the person confirms it.
4. Ask for the outcome last: \`{ "result": "suitable" | "not-suitable", "summary": "..." }\`. The
   result is the person's decision. Offer a summary of what they said; do not offer a result.

Save as often as you like:

\`\`\`
aimeat_compliance_register_write {
  part: "lias", app: "<app>",
  value: { items: [{ id, registerId, language, answers, notes, outcome }] }
}
\`\`\`

A save stores a draft whatever you send. The server writes the facts again from the app and marks
every answer and note you wrote as \`ai\`; what the person writes on the app's page is marked \`human\`.
The record keeps both, so a reader of the test sees what a model drafted. A write replaces the whole
document: send every test of the app you want to keep, with the read's \`record_version\` beside
\`items\`. When somebody saved in between, the server answers VERSION_CONFLICT and stores nothing: read
again and put your change into that.

## Approval

When \`unfinished\` is empty and the person says the test is right, approve it:

\`\`\`
aimeat_compliance_register_write { part: "lias", app: "<app>", item_id: "<test id>", set: { "status": "approved" } }
\`\`\`

With the permission \`compliance:write\` you approve it at once, and the record names you as an AI
agent acting for the owner, so every reader of the test and its files sees that an agent approved
it. Approve only what the person decided. Add the \`digest\` of the test they read to \`set\`: a test
changed since is then refused with LIA_CHANGED, and you show them the new text first. When the answer
has \`facts_changed\`, tell the person which facts are different from the last save.

The owner can keep the approval of a test for themselves (\`ownerApproves: true\` on the test, set on
the app's page or with \`set: { "ownerApproves": true }\`). When they ask you to, you set it too, with
\`compliance:write\`; only the owner, signed in, takes it off again. Then the same approval call approves nothing: it files a question to the owner and answers with
\`approval_request\`. Tell the owner in one sentence that the test waits for them, and give them the
address in the answer. They allow it signed in themselves; another agent cannot. You hear the answer
as a message. A test edited after you asked is not approved by the old question: ask again.

An approved test records who approved it and whether a person, an agent or an app did, who asked
when the owner allowed an agent's question, and a review date twelve months on (\`review_months\` in
\`set\` changes it).

## After approval

- **Files.** The read \`part: "lias"\` gives each test's \`documents.pdf\` and \`documents.xlsx\`
  addresses (GET with the owner's session). The owner also downloads both on the app's page.
- **Privacy notice.** The people the data is about are told which interest the processing rests on.
  Offer to add the outcome's summary to the app's privacy notice
  (\`aimeat_app_manage { action: "legal", filename, kind: "privacy", format: "markdown", content }\`),
  and show the owner the text first.
- **Open again.** \`standing.state\` is \`reopened\` when more people can see the data than at approval,
  or the app keeps new regulated data. The approval is kept; the owner reads the test against the
  change and approves again.
- **The register changed.** \`standing.registerChanged\` (gap \`lia-register-changed\`) says that the
  purpose, the data, the people, the recipients or the retention in the register are not what they
  were at approval. The test stays approved: show the owner the change and ask whether it still holds.
- **Not suitable.** A test approved with \`not-suitable\` means legitimate interests do not cover the
  processing: the register needs another basis, or the processing stops. Where the server requires
  the test it stays a gap until one of the two happens.
- **Privacy contact.** An organism can name a member who hears when a test of an app shared with it is
  approved: \`aimeat_compliance_register_write { part: "contact", scope: "organism", organism_id, value: { "privacyContact": "<account name>", "notifyApprovedLia": true } }\`,
  written by the organism's creator or an admin.

## A trial

An app that a small group tries, to find the shape of a solution, is marked a trial:
\`aimeat_compliance_register_write { part: "trial", app, value: { "days": 60, "note": "..." } }\` (1 to 180
days, 60 when you send none). While it runs, a shared app with no regulated data is asked no test. A
trial does not cover an app anyone can open, or regulated data. When the trial ends the owner is
asked whether the app goes into use. It does not go into use by itself: \`value: { "end": true }\` says
it does, and the test is asked from then on. To close the app instead, the owner removes it.

## The node's own test

The node keeps registers of its own (\`part: "registers"\`, \`scope: "node"\`): its accounts, its sign-in
log, and for example a usage watch that watches callers for attacks. A personal node register whose
\`legalBasis\` includes \`legitimate-interests\` needs a balancing test too, written with the operator of
the node. A node that switches on its usage watch writes this test before it does. No reach is read and
no trial exempts it: the register is about the node's own people.

Only the operator works with it, signed in, or through their agent that holds \`compliance:read\` and
\`compliance:write\`. Anyone else gets 403. The steps are the same as for an app, with \`scope: "node"\` in
place of \`app\`:

1. \`aimeat_compliance_register_read { part: "lia_draft", scope: "node", lang }\`: one item per such
   register. The \`facts\` come from the register (purpose, basis, data, people, \`recipients\`,
   \`retention\`), from whether the node serves its privacy notice, and from the node's safeguards. There
   is no data map, so no minimisation proposal, no AI use and no reach. If a fact is wrong, fix the node
   register, where it came from.
2. Ask the operator the open questions, section by section, as above. \`notes.safeguards\` is what is
   done in this processing on top of the server's general safeguards.
3. Save: \`aimeat_compliance_register_write { part: "lias", scope: "node", value: { items: [...] } }\`.
   \`registerId\` names the node register. A save is a draft, and your answers are marked \`ai\`.
4. Approve when the operator says the test is right:
   \`aimeat_compliance_register_write { part: "lias", scope: "node", item_id, set: { "status": "approved" } }\`.
   It is approved at once, and the record names you as an agent acting for the operator. A node test
   has no \`ownerApproves\`.

The stored tests are \`part: "lias"\` with \`scope: "node"\`; each has its PDF and Excel addresses with
\`scope=node\`. Where the operator requires the test, the node's gaps
(\`part: "gaps"\`, \`scope: "node"\`) list a node register missing its test, a draft, a test open again
because the register holds new regulated data, a negative test and an overdue review.

## What you never do

- Answer a question of judgement for the person, pick the outcome, or approve a test the person has
  not said is right.
- Tell the person the processing is lawful. The test orders the thinking; it is not legal advice.
- Start a test for a demo because the app keeps personal data. Read \`needed\` first.
`,
};
