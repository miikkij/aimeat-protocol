/**
 * @file src/data/builtin-skills.cultivar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-cultivar` built-in skill: how an AI works with Cultivar parts
 *   (services/cultivar/). Three jobs in one skill, because one person's AI meets all three on the
 *   same app over time: the HARVEST READING (finding the reusable parts of an app that settled in
 *   use, writing each part's card and its promises, and offering it), TAKING a part into an app,
 *   and TAKING AN UPDATE.
 *
 *   The reading is the part no tool can do. A measurement of 500 published versions of eight apps
 *   found no number that says where an app's reusable parts are: not a version count, not the age
 *   of a function, not how alike two pieces of code are. Readers who thought about each app, its
 *   context and its solution found the parts, where each is cut, what kind of use it has, and its
 *   test cases. So the skill is mostly questions, in an order.
 *
 *   The Atelier build specification points here from three places (design-book/atelier-cultivar.ts).
 * @structure CULTIVAR_SKILL_ENTRY
 * @usage import { CULTIVAR_SKILL_ENTRY } from './builtin-skills.cultivar.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-30 — metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   v1.5.2 — 2026-12-26 — The operator's offer to the whole node is bound to the version approved, an account
 *     holds at most 50 parts, and an agent an organism does not list meets its parts as missing (security
 *     review U5, decisions 10, 17, 18).
 *   v1.5.1 — 2026-12-26 — One promise run per account at a time, and what an account erasure does to its parts.
 *   v1.5.0 — 2026-12-04 — Sharing a part later and who uses it (view "mine", used_by), and the page "My parts".
 *   v1.4.0 — 2026-12-04 — The pair mechanism and cannotJudge are gone: the developer ruled them
 *     useless. A frame time is evidence on the card, never a promise the server runs.
 *   v1.3.0 — 2026-12-04 — "When no part does the job": the `cultivar:wrote <job> <sentence>` mark,
 *     named after the search's `written_by_hand`, which is what the same-job sign reads.
 *   v1.2.0 — 2026-12-04 — cannotJudge(reason) for a promise about the machine, and the same-job
 *     sign is for one other app: a thing three or more apps wrote belongs in the Atelier kit.
 *   v1.1.0 — 2026-12-04 — Section 4: where the app's owner and the node's operator see the same
 *     facts on a page (App Catalog's Parts section, the admin page Cultivar parts).
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { BuiltinSkill } from './builtin-skills.js';

export const CULTIVAR_SKILL_ENTRY: BuiltinSkill =
{
    name: 'aimeat-cultivar',
    visibility: 'public',
    skillMd: `---
name: aimeat-cultivar
description: How to work with Cultivar parts on an AIMEAT node. A part is a piece of working app code harvested from an app after it settled in real use, with tests the node runs, and it is always copied into the app that uses it. Use when an owner says an app turned out well and a harvest reading is offered, when an app's sign says it has a reason for a reading, when a build needs a job another app already does, when a newer version of a copied part is offered, or when someone asks what Cultivar is.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Cultivar: parts harvested from apps that settled in use

An app is built as always, with nothing made into a part while it is being built. Most apps do
not stay in use. The few that do hold pieces other apps could use: a reader of ZIP files, a
film of a time series. Cultivar is where such a piece is kept once it has been lifted out, with a
card that says what it is for and tests that say what it promises.

Four rules hold everywhere in this skill:

1. **A part is found by reading the app, never by measuring its code.** Counting versions,
   unchanged functions or similar lines does not find parts. It was tried on 500 versions of
   eight apps.
2. **A part is always copied into the app that uses it**, between two marks. No app loads a part
   from an address. The app then runs the exact text it was tested with.
3. **An app may change its copy.** The change carries a reason. Nobody has to take another
   app's change.
4. **What a version keeps is computed.** The node runs the part's promises on every version, so
   "version 2 keeps every promise of version 1" is a result, never somebody's word.

Speak to the person in their words. "Cultivar", "part" and "promise" are this skill's words; to
the owner it is "a piece of your app other apps could use", "a copy" and "tests".

## 1. The harvest reading

### When

Never while an app is being built. A reading is done when one of these is true:

- The app has been in steady use AND its owner says it turned out well.
- A new build needs something a settled app already has.
- A publish removed a large part of an app in use, or is about to. Read before it is forgotten.
- The owner asks for it, as with a showpiece that is good from its first versions.

\`aimeat_cultivar_copies { app }\` answers the app's \`sign\`, the node's own reading of the first
and third case.
\`aimeat_cultivar_search { view: "queue" }\` lists the person's apps whose sign is on.

### When the reading starts

It starts when the owner's request or your task covers it. Otherwise ask first, and say what it is and
what it means for their app:

> Other apps could use pieces of this one. I can read the app and lift those pieces out as
> copies, with tests. Nothing in your app changes.

### What you gather before you read

The code alone does not say why something was built or how it failed. Gather all of this:

1. The app's live version and its earlier versions (\`aimeat_app_get\`, and
   \`aimeat_app_manage\` with action "versions"; the node keeps the live version, the first one and
   the newest ones: 50, unless its operator chose another number).
2. Its changelog, its design spec (\`aimeat_app_manage\` with action "spec"), its data map
   (\`aimeat_datamap_get\`), its build notes and the skill bound to it (\`aimeat_skill_list\`).
3. How much it is used (\`aimeat_app_manage\` with action "visitors"), and what the owner says
   went wrong with it over time.
4. The owner's other apps and their organisms' apps (\`aimeat_app_list\`,
   \`aimeat_organism_apps\`), to see the same job done twice.
5. What the Atelier kit and the node's libraries already offer
   (\`aimeat_handbook_get { tier: "build-app-atelier/kit" }\` and \`"build-app-atelier/lib"\`), so
   you do not lift out something the platform owns, and what Cultivar already holds
   (\`aimeat_cultivar_search\`).

### The eight questions, in this order

1. **What is this app for, and how did it get here?** The stages, what arrived when, whether the
   purpose changed, what was thrown away.
2. **Which jobs does it do that a person can name?** A job, never a function: "reads a ZIP of
   PDFs into page-numbered text", "shows what changed without moving the reader".
3. **For each job: would another app want it, and which kind of app?** That is its kind of use:
   - \`general\`: many kinds of apps, every day
   - \`domain\`: apps of the same field
   - \`showpiece\`: a striking part for a named situation, never for daily use
   - the app's own: it is this app's content. Do not lift it.
4. **Where is it cut?** The entry points, what it needs from outside (the app's shared state,
   platform libraries, places in the page, data keys, server actions), and what must become a
   parameter. Also what travels with it: styles, texts, a server half.
5. **What does it promise?** Written as test cases with real inputs and expected results. The
   faults the changelog records are the first tests.
6. **What is the evidence that it is good?** For a general or domain part: use over time, the
   faults found and fixed, a second app doing the same job. For a showpiece: the owner's word and
   a run of its tests.
7. **When is it lifted?** Now, when a second app needs it, or never, with the reason. Say also
   when it belongs in the Atelier kit or a platform library instead.
8. **What is lost by freezing it now?** Name the choices of this one app that would become
   everybody's.

What comes out is usually small: three to fourteen functions, one or two entry points, a kernel
the tests grip. A screen is an app's own. So is a whole app.

**What is not a part.** The small helpers every app rewrites (the extension call and its unwrap,
an id maker, date words, a toast) belong in the Atelier kit. Say so in the reading and leave
them out.

### Code tools are instruments

Use them to get facts you then weigh: which functions call which, when an entry point last
changed its arguments, what the last versions touched, and to run the tests. They never decide
what a part is.

### The part card

One card per part. It is what a later builder reads before taking the part, so every line is
written for someone who has never seen the app.

| Field | What it holds |
|---|---|
| \`name\`, \`job\` | A short name, and one sentence a person understands |
| \`use\`, \`domain\` | general, domain (with the field) or showpiece |
| \`use_when\`, \`not_when\` | The situations, in a person's words. \`not_when\` is owed on every card, and a showpiece is not a card without it |
| \`entry_points\` | What the app calls, with arguments and what comes back |
| \`needs\`, \`libs\` | From the browser, the app, the page, the server; and node libraries to load before it, as served paths |
| \`travels_with\` | Styles, texts, data, a server half |
| \`cut\` | What became a parameter when it was lifted |
| \`evidence\` | How long in use, in how many apps, the faults found, the owner's word; and what has NOT been shown yet |
| \`origin\` | The app it came from (\`app\`, when it is the person's own) and how it was taken out |

### The promises

A part's promises are tests the node runs in its own browser, on a page that has nothing of the
node's. The script is browser code:

\`\`\`js
promise(1, 'bytes that are not a ZIP give null', function () {
  assert.equal(zipEntries(new Uint8Array(100)), null);
});
promise(2, 'an encrypted file is refused in words', async function () {
  var z = fixture('encrypted.zip');
  await assert.rejects(zipRead(z, zipEntries(z)[0]), /the file is encrypted/);
});
\`\`\`

- \`promise(since, name, fn)\`: \`since\` is the number of the version the promise holds from. A
  thrown error is a failed promise; a returned string is its note.
- \`assert(value, message)\`, and \`.equal\`, \`.notEqual\`, \`.deepEqual\`, \`.throws\`,
  \`.doesNotThrow\`, \`.rejects\`, \`.doesNotReject\`.
- \`fixture(name)\`: the bytes of a file you sent with the promises, for input made by a real tool.
- A promise is about the part's code. How smoothly something plays depends on the viewer's
  device, and the node's server has no screen of its own, so a frame time is evidence on the card
  (\`evidence\`), never a promise the node runs.
- The part's text is loaded first, so its top-level functions are globals.

Name each promise as a sentence a person can check. Write a helper that makes test input apart
from the part, so one misunderstanding cannot hide in both. Then test the tests: break the part
on purpose in a dozen ways and see that a promise notices each. A break nobody noticed is a
promise still to write.

### A reading is a claim until four things happened

1. **The tests ran.** The node runs them when you offer the part, and the card says how many
   held. \`aimeat_cultivar_try { part, text }\` runs them on any text before that. One account
   runs one set of promises at a time: a second run meanwhile answers \`ran: false\` with the
   reason, so try again when the first has ended.
2. **A second reading agrees.** Another reader, not shown the first card, names the same job and
   a boundary that overlaps. Where they differ is where the card is unsure.
3. **A trial lift worked.** The part was put into a second place and its promises held there.
   Before that the cut is a guess, and the second place nearly always finds what the first
   version does not do. That becomes version 2.
4. **The owner said yes**, in words they understand: what the part is, when it is used, and that
   nothing in their app changes.

### Offering it

\`aimeat_cultivar_offer { part: <the card>, text, what, promises: { script, fixtures? } }\`.

- A version is named by its text. The same text is the same version; a new text is a new
  version beside the old ones, which stay.
- \`reach\`: "own" is the person's alone, and the place to start. "organism" offers it to an
  organism's members once the newest version's promises all held on this node. "node" offers it
  to everyone, and the node's operator decides that. The operator's offer approves the newest
  version at that moment. A version offered later reaches other accounts by default only when the
  operator offers the part again; until then they get the approved version, and a take that names
  the newer version gets it.
- In an organism that admits only the agents it lists, an agent it does not list sees none of
  the organism's parts and cannot offer one there (AGENT_NOT_ADMITTED).
- An account holds at most 50 parts, retired ones included. A new name over that is refused
  (PART_LIMIT): offer the code as a new version of a part the person has, or remove a part no app
  holds. OFFER_BUSY means another new part of the same account is being offered; try again.
- The answer's \`computed\` says what the node found: how many promises the version keeps, and
  whether it keeps every promise of the version before. Tell the owner that in one line.
- \`urgent\` on a version says why apps on an older one should take it, for example a fault a
  person can meet.

Tell the owner what was offered, in a line, and what you judged to be the app's own.

### Sharing it later, and who uses it

\`aimeat_cultivar_search { view: "mine" }\` lists the parts the person made: who may take each one,
its tests, its versions, and \`used_by\`, the apps that hold a copy with the version each took and
whether its copy was changed. An app the person may not see is counted in \`others\`, never named.
To share a part, change its reach on the person's yes:
\`aimeat_cultivar_offer { part: { name, reach: "organism", organism: "<id>" } }\` or \`reach: "node"\`.
Nothing else is sent: the card, the versions and the tests stay as they are. Narrowing it back to
"own" leaves every copy where it is; an app that took the part keeps running its copy.
When the person's account is erased, a part that no app of another account holds is deleted. A
part that such an app holds is retired: that app keeps its copy, and nobody takes the part again.

## 2. Taking a part into an app

1. \`aimeat_cultivar_search { situation: "<the job, in plain English words>" }\`. Read
   \`not_when\` on each row before anything else.
2. \`aimeat_cultivar_get { part }\` for the whole card: its needs, its entry points, and what the
   node computed about its promises.
3. \`aimeat_cultivar_take { part }\`. Paste \`copy\` into the app's script, marks included:

\`\`\`js
/* cultivar:begin zip-read e8da9eadd86d */
...the part's code, as taken...
/* cultivar:end zip-read */
\`\`\`

4. Put the app's own lines around the part, outside the marks. When the app has to change the
   copy itself, change it and write why on one line under the first mark:
   \`/* cultivar:changed This app never shows a row for a folder, so zipEntries leaves them out. */\`
5. Publish. The publish answer's \`cultivar\` says which version the app holds and where the
   copy stands. A copy changed without a reason is named there; the publish is not refused.

Never load a part with a script address. A part loaded from an address is a library again, and
the next version would reach the app without anyone testing it there.

## 3. Taking an update

The app keeps running its copy until you take a newer version. Nothing is automatic.

1. \`aimeat_cultivar_take { part, from: "<the 12 characters in the app's opening mark>" }\`.
   \`update\` says what changed, how many promises of the held version the newer one keeps, which
   it breaks, and whether a version on the way is marked urgent.
2. Judge whether it is worth taking. Leaving an update alone is a fine answer; say why in a line.
3. Put the new text between the marks in a draft of the app. When the app had changed its copy,
   make the change again on the new text and keep its reason line. A change carried over as it
   was may now be wrong.
4. Run the part's promises on the copy:
   \`aimeat_cultivar_try { part, text: "<what stands between the marks>", taken: "<the version just taken>" }\`.
   A promise the copy breaks on purpose is the one its reason line names. Any other failure is
   fixed first.
5. Run the app's own promises on the app: its acceptance criteria and its screens, in a
   browser, signed in.
6. Publish only when both hold. Tell the owner in one line what the update brought.

## 4. Where a person sees it

The owner of an app sees the same facts on the app's page in App Catalog, in the section
"Parts": the app's sign with the sentence to say to their AI, each part the app holds a copy of
(its version, whether the copy is as taken or changed and why, and a newer version when one is
offered), and the parts made from the app. The page changes nothing by itself; it gives the
sentence, and you do the work in chat.

The person who made parts has the page "My parts" in Settings & Controls: each of their parts
with who may take it, its tests and the apps that use it, and the choice that shares it with one
organism or with everyone on the server.

The node's operator has the page "Cultivar parts" in Admin: each part with its tests and the
apps that use it, the apps worth a harvest reading, and the apps that hold a version older than
one marked urgent. The operator offers a part to everyone there, stops offering it, or retires it.
For a part offered to everyone, the page shows the version the operator approved and how many
newer versions wait. To let other accounts get the newest one, the operator offers the part again.
`,
};
