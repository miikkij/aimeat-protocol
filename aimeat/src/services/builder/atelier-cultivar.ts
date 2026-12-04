/**
 * @file src/services/builder/atelier-cultivar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Atelier build specification says about Cultivar, the registry of parts
 *   harvested from apps that settled in real use (services/cultivar/). Three texts, one for each
 *   moment a builder meets a part:
 *
 *   - PLANNING (the proposal, atelier-people.ts): look at the parts before writing a job by hand,
 *     and owe the owner one line about it, as the proposal owes one about the Design Book.
 *   - BUILDING (part `book`, atelier-prompt.ts): a part is copied into the app between two marks
 *     and never loaded from an address, and an app that changes its copy writes the reason.
 *     Code the app writes itself for a job no part does is marked `cultivar:wrote <job> <sentence>`,
 *     with a job name another app already used when it is the same job.
 *   - AFTER THE OWNER SAYS THE APP TURNED OUT WELL (part `book`, and platform section `cultivar`,
 *     atelier-platform.ts): offer the harvest reading in the person's own words, with what it means
 *     for their app, which is that nothing in it changes.
 *
 *   The texts say one thing three times on purpose, each in its place: an app is built as before,
 *   and nothing in it is made into a part while it is being built. A builder that reads only the
 *   planning line must not come away thinking it should design its app as parts.
 *
 *   The steps of the reading itself, of taking a part and of taking an update are in the built-in
 *   skill `aimeat-cultivar` (data/builtin-skills.cultivar.ts); these texts point at it.
 * @structure ATELIER_CULTIVAR_PROPOSAL_LINE · ATELIER_CULTIVAR_SECTION · ATELIER_CULTIVAR_HARVEST_OFFER ·
 *   ATELIER_CULTIVAR_PLATFORM_SECTION · CULTIVAR_HARVEST_OFFER_AFTER_KEEP
 * @usage import { ATELIER_CULTIVAR_SECTION } from './atelier-cultivar.js';
 * @version-history
 *   v1.1.0 — 2026-12-04 — The `cultivar:wrote` mark: the source of the same-job sign.
 *   v1.0.0 — 2026-12-04 — Initial.
 */

/** One bullet of the proposal, after the Design Book's. */
export const ATELIER_CULTIVAR_PROPOSAL_LINE = '- **What you take from Cultivar.** Cultivar holds working parts of app code, each lifted out of an app after it settled in real use, with tests this node runs. '
  + 'Before you write a job by hand, look whether a part does it: `aimeat_cultivar_search { situation: "<the job, in plain English words>" }`, or with nothing for the whole list (part `book`). '
  + 'Read the card\'s "do not use when" line before you count on a part. '
  + 'ON `fine` THIS LINE IS OWED IN EVERY PROPOSAL, in this shape: "From Cultivar I take: <parts, and what each is for here>", or "From Cultivar I take nothing, because <what I looked at and why none fits>". '
  + 'Taking nothing is allowed; taking nothing in silence is not. On `proto` and `plain` look there when the app does a job a person can name, and say what you took. '
  + 'The app itself is built as always: nothing in it is made into a part while it is being built.\n';

/** Its own section of the body, in part `book` (atelier-layers.ts). */
export const ATELIER_CULTIVAR_SECTION = '## Cultivar: a part is copied between two marks\n\n'
  + 'A Cultivar part is a piece of working code another app proved in use: a reader of ZIP files, a film of a time series. '
  + 'It differs from a library in one thing, and every rule here follows from it. A library is loaded from an address, so its next version reaches every app at once. '
  + 'A PART IS COPIED INTO YOUR APP, so the app keeps running the exact text it was tested with, whatever happens to the part later.\n\n'
  + '- **Find and read.** `aimeat_cultivar_search` with the situation in plain English words, then `aimeat_cultivar_get { part }` for the card: what the part is for, WHEN NOT TO USE IT, its entry points, what it needs, and how many of its promises (its tests) held when this node ran them. '
  + 'A showpiece is a striking part for one named situation; in daily use it is in the way, and its card says so.\n'
  + '- **Take.** `aimeat_cultivar_take { part }` answers `copy`: the text to paste into the app\'s script, already between its two marks.\n\n'
  + '```js\n'
  + '/* cultivar:begin zip-read e8da9eadd86d */\n'
  + '...the part\'s code, as taken...\n'
  + '/* cultivar:end zip-read */\n'
  + '```\n\n'
  + '- **Paste it whole, marks included, as the app\'s own code.** Never load a part with a script address, and never move it into a file the app loads: the marks are how the node knows which version the app holds, and a part loaded from an address is a library again.\n'
  + '- **Your own lines go around the part**, outside the marks. That is the way to differ that costs nothing when a newer version comes.\n'
  + '- **When the app has to change the copy itself, change it, and write why** on one line under the first mark: `/* cultivar:changed This app never shows a row for a folder, so zipEntries leaves them out. */`. '
  + 'The publish records the reason. A copy changed without that line is named in the publish answer and refused nothing. Nobody has to take your change, and you take nobody else\'s.\n'
  + '- **A library the card lists under `libs`** is loaded from this node before the part, with an ordinary script line.\n'
  + '- **A newer version** is said in the publish answer (`next_steps.cultivar`) and by `aimeat_cultivar_copies { app }`. Taking it is your judgement and the owner\'s, never automatic; `aimeat_handbook_get { tier: "build-app-atelier/cultivar" }` has the steps.\n'
  + '- **When no part does a job and you write the code yourself, mark that code.** One line above it: `/* cultivar:wrote <job> <one sentence: what this code does> */`, for example `/* cultivar:wrote business-id-check Checks a Finnish business ID and its check digit while the person types it. */`. '
  + 'Name the job after the search: `aimeat_cultivar_search` lists under `written_by_hand` the jobs other apps you can see have marked. When one of them is the same job, use THE SAME NAME, and write your own sentence. When none is, make a short name of lower-case words and hyphens. '
  + 'Two apps with one job name are how the node sees that the same job was written twice, which is the strongest sign that a part is waiting to be made. '
  + 'Mark working code that does a job a person can name (reads a file format, plays a chart as a film, checks an invoice number). Do not mark the look or the layout, and do not mark the small helpers below.\n'
  + '- **What is not a part**: the small helpers every app rewrites (the extension call and its unwrap, an id maker, date words, a toast). Those are the kit\'s, so use the kit\'s.\n\n';

/** Appended to the Design Book section that ends with the owner's word (atelier-people.ts ATELIER_MOSAIC_IN_GENRE). */
export const ATELIER_CULTIVAR_HARVEST_OFFER = 'AND WHEN THE OWNER SAYS THE APP TURNED OUT WELL, OFFER ONE MORE THING, once it is recorded: a harvest reading. '
  + 'Say it in their words, for example: "Other apps could use pieces of this one. I can read the app and lift those pieces out as copies, with tests. Nothing in your app changes." '
  + 'The reading is skill `aimeat-cultivar` (`aimeat_skill_get`), and it starts on their yes. '
  + '`aimeat_cultivar_copies { app }` answers the app\'s sign: when it says the app is still growing, say the reading is worth more after some weeks of use, and leave the choice to them.\n\n';

/** What the keep tool's own answer adds, because that answer is read at the moment itself (design-book/service.ts keep). */
export const CULTIVAR_HARVEST_OFFER_AFTER_KEEP = ' THEN OFFER THE OWNER A HARVEST READING, in their own words: other apps could use pieces of this one, you can read the app and lift those pieces out as copies with tests, and nothing in their app changes. '
  + 'On their yes, follow skill aimeat-cultivar (aimeat_skill_get); aimeat_cultivar_copies with this app answers whether it has also been in steady use, and an app only days old is worth reading later.';

/** Platform section `cultivar` (atelier-platform.ts): read when an update is offered, or the owner said the app turned out well. */
export const ATELIER_CULTIVAR_PLATFORM_SECTION = '## Cultivar: a newer version, a changed copy, and the harvest reading\n\n'
  + 'Part `book` says how a part is found and copied. This section is for the three moments after that.\n\n'
  + '### A newer version is offered\n\n'
  + 'The app keeps running its copy; nothing changes until you take the version. The publish answer and `aimeat_cultivar_copies { app }` say that one is offered, how many promises of the version the app took it keeps, and whether it is marked urgent with the reason.\n\n'
  + '1. `aimeat_cultivar_take { part, from: "<the 12 characters in the app\'s opening mark>" }`: `update` says what changed, what the newer version keeps and what it breaks.\n'
  + '2. Put the new text between the marks in a DRAFT of the app (`aimeat_app_draft_seed`, then the draft tools). When the app had changed its copy, make that change again on the new text and keep its reason line; a change that carried over as it was may now be wrong.\n'
  + '3. Run the part\'s promises on the copy: `aimeat_cultivar_try { part, text: "<what stands between the marks>", taken: "<the version just taken>" }`. A promise the copy breaks on purpose is the one its reason line names. Any other failure is fixed first.\n'
  + '4. Run the app\'s own promises on the app: its acceptance criteria and its screens, in a browser, signed in.\n'
  + '5. Publish only when both hold. Tell the owner in one line what the update brought.\n\n'
  + 'An update that is not worth its risk is left alone, and that is a fine answer: say why in one line.\n\n'
  + '### The app\'s sign\n\n'
  + '`aimeat_cultivar_copies { app }` answers `sign`, the node\'s reading of whether the app has a reason for a harvest reading now:\n\n'
  + '- `growing`: nothing to do.\n'
  + '- `settled`: used in at least three of the last four weeks, AND its owner said it turned out well. A reading is offered.\n'
  + '- `part-leaving`: a publish removed a large part of an app in use, or a draft is about to. Read the version that still holds it, before it is forgotten.\n'
  + '- `same-job`: another app of the same owner, or of an organism they share, marked the same job in its own code (`cultivar:wrote`, part `book`). The strongest sign that a part exists.\n\n'
  + 'How many versions an app has is not a sign, and neither is how long it has stood unchanged. Both were measured on 500 versions of eight apps and say nothing about whether an app has settled.\n\n'
  + '### The harvest reading\n\n'
  + 'Offer it when the owner says the app turned out well, or when the sign is on, in their words: other apps could use pieces of this one; you read the app and lift those pieces out as copies with tests; nothing in their app changes. '
  + 'It starts on their yes. The reading, the part card, the promises and the offer are skill `aimeat-cultivar` (`aimeat_skill_get`). '
  + 'A part is found by READING the app: what it is for, which jobs a person can name in it, which of those another app would want. '
  + 'Counting unchanged functions, versions or similar code does not find parts; that was tried and it does not work.\n';
