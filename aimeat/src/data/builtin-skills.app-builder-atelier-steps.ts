/**
 * @file src/data/builtin-skills.app-builder-atelier-steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three steps of the Atelier build skill whole, each served as a platform section of the
 *   build specification and read when the work reaches it: `interview` (what to ask and to propose),
 *   `own-pages` (the ready part for each job, for a page the data model does not make) and
 *   `build-notes` (what the app writes down, and what follows when its owner is happy).
 *
 *   WHY. The skill is the first text a builder reads, and it had grown to 54 000 characters: its own
 *   three rules that decide how the app is built were a few lines in it, and a builder whose
 *   conversation had been summarised no longer had them. The text is moved here word for word; the
 *   skill keeps the rule of each step and says when to read the rest.
 * @structure INTERVIEW_STEP_SECTION · OWN_PAGES_SECTION · BUILD_NOTES_SECTION
 * @usage import { OWN_PAGES_SECTION } from './builtin-skills.app-builder-atelier-steps.js';
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial: moved out of builtin-skills.app-builder-atelier.ts.
 */
import { DISPLAY_NAME_GUIDANCE } from '../services/app/new-app-name.js';

/** Step 1 of the skill, whole. */
export const INTERVIEW_STEP_SECTION = `## The interview, step 1 of the build, whole
**Interview** — THE LEVEL IS THE FINEST unless the owner chose a quick prototype or an
ordinary page in their own words ("just quick", "plain is enough"); do not ask it, say it in
the proposal. Then ask what the app does,
who uses it, how it should FEEL (this picks the look preset), which languages, what it must not
do. **The level decides the rest of this step.** On \`proto\`: ask what it does, who uses it and
the languages, draw no layouts, no introduction, the data map only for shared data, and read the
specification's part \`start\` only; then a one-line proposal and build. On
\`plain\`: no introduction unless they ask, and parts \`genre\` and \`book\` stay unread. On the
finest, or with no answer, all of it.
**WHEN THE PERSON HAS ALREADY ANSWERED AND TOLD YOU TO DECIDE**, ask nothing and draw no layouts: write the plan once with \`structure_set\`, your own choices each \`"state": "done"\`, and build.
**WHO THE APP IS FOR IS SETTLED FIRST, EVEN THEN.** Your first sentence says who opens the app (only the owner, a named group, or anyone) and whose each kind of data is (each person's own, one set the group shares, or public), as you read the order. When the order does not say who uses the app, ask that one question and wait: an app for one person and an app a group shares keep their data in different places, and changing it later means moving the data.
**THE NAME IS THE ADDRESS, CHOSEN ONCE.** A new app's filename without .html becomes its address (<name>.apps.<host>) and the prefix of its memory keys, and it never changes after the first publish. Make it plain English words that say what the app does, never a coined brand word, lowercase and joined by hyphens: a-z, 0-9 and -, 2 to 63 characters, no hyphen at either end (\`team-calendar.html\`, \`competitor-watch.html\`; never \`app1\`, \`test\`, \`new-app\` or words in another language). ${DISPLAY_NAME_GUIDANCE} The node refuses any other filename for a new app with APP_NAME_INVALID and a \`suggested\` name, at the plan, the draft, the fork and the publish. **START THE STRUCTURE PAGE BEFORE THE FIRST QUESTION** on a new app: pick a filename, call
\`aimeat_app_manage\` \`{ action: "structure_set", filename, name, purpose, proposals }\` and put
\`page_url\` from the answer in your first message. Unless the level is \`proto\`,
\`proposals.layout\` is two or three layouts you drew for THIS app, each with a sketch (the field's description has the shape); the page
shows them first and the node's presets after. There the person sees the steps and picks
a layout and a look by seeing them (the looks, the layouts and the Design Book genres), so the
look question points to the page; it is optional, and "you decide" is an answer. The page shows
the steps, so leave them out of the chat and ask there only what needs words. Read
\`{ action: "structure" }\` before you propose: a choice with \`"state": "waiting"\` is theirs,
and the genre links below are for a person who would rather choose in the chat.
**THEN THE DATA MAP, AND A YES.** Three more questions, as the specification's interview asks
them: who opens the app (just them, their organisation, anyone), whose each kind of data is
(personal, shared by the team, public), and who may change the shared data. Then write back a
two- or three-sentence scenario from their own idea with named people ("when Tessa adds a
candidate, Maija sees them at once in the same list") and build only after they say yes. Team
data goes to ONE organism workspace (\`workspacePicker\`, \`AIMEAT.organism\`), never into each
person's \`AIMEAT.data\`: that gives every person an empty copy. Who opens it is the app's
\`open_to\` setting (\`aimeat_app_manage\` action \`settings\`). The app's OWN content, the same for every user (pictures, sounds, templates, configuration, a public board), goes in the app's own space (\`aimeat-app-space.js\`, the \`aimeat_app_space_*\` tools), never in the owner's \`AIMEAT.data\` or storage; a team's data never goes there. Skill \`node:aimeat-app-space\`.
**THEN THE INTRODUCTION.** Ask whether the app opens with an introduction for a new user (what
it is, who it is for, how it is used, how to start with their own AI through prompts they copy,
and what it is good for), at which scope (none, short, or a view of its own), and whether it has
diagrams or pictures. Recommend a full one for a tool others will learn, none for a page that
sells or announces, such as a landing page. The specification's part \`libraries\` says how it
is built.
**PROPOSE, THEN WAIT.** Before any code, show the owner what you are about to build and let
them choose. FIRST THE LEVEL: the finest, unless they chose a lower one; say which you build
and that the lower two are theirs to pick: **a quick prototype**
(a working draft to try one idea, the kit as it comes, no styling), **an ordinary page** (a
ready layout and look from the Design Book, tidy and not distinctive), or **the finest** (a
forked genre, the Book's proven parts, components of its own). All three are Atelier, in two
languages, with the data on their node, so a prototype is raised later without starting over.
The page states it: \`<meta name="aimeat-level" content="proto|plain|fine">\`; a page that
states none is held to the finest. On proto and plain no genre is forked and nothing is styled
by hand; never pick a lower level silently because it is less work. On plain and the finest,
offer THREE TO FIVE DESIGNS by name, each with a sentence on why it fits this app and what the
first screen looks like in it, and ONE OF THEM IS ALWAYS THE CLEAN LOOK (\`app({ look: 'clean' })\`:
grey surfaces, system fonts, thin hairlines, one accent; the style kit \`kit-clean\` gives it one
blue where the node has it; on the finest it names \`custom:clean\` as its register). The others
are genres on the finest and looks on plain (look at their own Atelier apps first,
\`aimeat_app_list\`). Then the languages, which are English and Finnish unless they say
otherwise; who signs in; the introduction or none; a GUIDED TOUR or none (ask, build it only on a yes); the first screen in a sentence; and the
BUILD STYLE: AI-accelerated (the default), a quick trial or a presentation, recommended from
what the app is for (the specification's "How the person's own AI uses the app"; no extra
questions). Say which design you would take. The language you are talking in is not the app's language list, and one
language is the owner's decision. If they said "just build it", still name the design and the
languages in one line so they can stop you.
**Fixed colours or following their theme** is part of that choice, and both are right: a
fixed genre is a finished object that looks the same at noon and at night, a following page
changes with the person's light/dark and palette. The specification's part \`genre\` says which
each genre is and gives an address to LOOK at each; send the links, or recommend one and say
why. A fixed genre can be made to follow by moving its colours to the theme's \`--ak-*\` tokens,
shown in both modes beside the original before the owner decides.
`;

/** Step 3 (d) and (e) of the skill, whole. */
export const OWN_PAGES_SECTION = `## A page of your own, and the look: the ready part for each job
For a page of your own, compose: \`AIMEAT.data.model()\` reads, stores and follows the records, and \`records\`, \`form\` and \`detail\` take a kind as \`from\`, so the list with its buttons, the forms, the record view, Undo and the empty states need no code of yours. The figures and charts (\`statRow\`, \`chart\`, \`meter\`), \`filters\`, the board (\`kanban\`), \`steps\`, \`checklist\`, \`listDetail\`, what waits (\`queue\`, \`notices\`), the week (\`schedule\`), \`map\`, \`graph\` and the grid for many rows (\`sheetGrid\`) take the same \`from\` and follow the same records. A component of your own comes only when none of these can do the job, never for a look, and it takes its records from the same model. Each draft write answers \`data_model\`: what a changed field reaches and what to fix. A kind's \`tools\` (\`list\`, \`save\`, \`move\`, \`remove\`, \`propose\`) gives the person's AI and agents app tools for its records with no extension. Then the look: on the level \`fine\` (and on a page that states no level) an app from \`shell-records\`
commits to a look of its own (\`look\`, \`mark\`, colours, type; register \`custom:<name>\`) or puts its pages inside a genre, and a page that tells or shows something starts from a GENRE, never
from the bare shell; a \`proto\` or \`plain\` page skips
the genre and the register. A signed-out visitor sees only the sign-in card and its Sign in button (\`signInWhy\`
says why the app needs an account): an app used without signing in passes \`requireLogin: false\` to \`app()\`. On \`fine\`: pick the register the page belongs
in from \`GET /v1/designbook?kind=genre\`, fork it from \`GET /v1/app-templates/genre-<id>\`,
and keep its \`<meta name="aimeat-register">\` line (or name your own register with
\`custom:<name>\`); the publish refuses an Atelier app that names none. Then compose screens
from the catalogue in the spec (hero, list, listDetail, cardGrid, mediaCard, form, table,
statRow, figure, searchBar, timeline, tabs, and the designed \`emptyState\` and \`skeleton\`
rather than a bare string or a grey box, and for a tool someone works in every day the
workbench pieces: sideNav through \`app({ nav: 'side' })\` (on a phone the column becomes a
bottom bar of the ungrouped or \`bottom: true\` entries, ending in a Menu sheet with every page,
so build no More page of your own), statusBand, checkGrid,
choiceCards, settingsGroup, progressFigure, callout, promptPanel for the person's own AI (copy
the prompt, paste the answer) and queueRow as a queue list's row part, and for anything a person presses, the
controls that answer it: toggle, segmented, slider, menu, contextMenu, popover, tooltip,
stateButton, and island for showing an agent's work where the person is looking) where the
page needs them; the \`section\`
component is the ONLY place your own raw markup goes. **In a genre fork the genre IS the
look.** Do not put a look preset and a stack of components in its place: that is the default
page every app looks like, a genre's name in the head does not change what it is, and it is
what gets sent back. Keep the genre's composition, its type and its motion rules, and let the
components serve it where the page needs a live part. A look preset is for a screen that has
no genre of its own, such as a settings page: one look via \`app({ look })\` —
vivid unless the owner asked for something else; flat only on request. The look brings its
own ambient, the one layer allowed to move at idle: leave it unless the owner asked for
weather, then name a preset with \`app({ ambient })\` (the spec lists the nine). An EFFECT
is a field on a block of the stored arrangement (\`effect: { id, params? }\`) or
\`AIMEAT.atelier.fx(el, { id })\` in your code: still on the words, a moment on a cue with
\`fxPlay\`, and living motion only as \`ambient.post\` behind the words (the spec lists the
nine, where each lands, and the knobs).
**One top bar.** On a genre fork the genre's masthead is the only top bar, and the node's pill
is always in it as it comes: its look and its functions stay, restyled only when the owner
asks. No header or sign-in control of your own; the work goes into the app, not the bar.
**The working screen is a MOSAIC inside the genre.** The genre is the frame; the part of the
page that is this app (the list, the numbers, the form, the history) is
\`AIMEAT.atelier.mosaic({ target: '#work', sources, fallback })\` mounted into one element of
the genre page, with no app shell. This is what lets the Design Book reach a genre fork at
all: adopting a layout or a fill writes the app's STORED ARRANGEMENT, only a mosaic draws
one, and a genre page without a mosaic ignores every part the Book holds. Take the
\`fallback\` from a Book fill (\`aimeat_designbook_get\`), its <placeholders> replaced and its
\`look\` line out, included in the page as data:
\`<script type="application/json" id="aimeat-layout">\`, with the parts it came from named in
\`<meta name="aimeat-book-parts" content="leiska-work-queue">\`. THE PUBLISH DOES THE REST,
with nothing to call afterwards: it counts each named part as used, and on the first publish
it stores that layout as the app's arrangement, so the owner's AI rearranges the screen later
without a republish. The specification's part \`patterns\` has the pattern. Hand-made stays what the genre itself is made of: its masthead, a figure only
this page has, a game board.
**One genre is built on the shell: \`genre-workbench\`.** An intake, review or admin tool is
pages rather than one poster, so that genre IS \`app({ look: 'workbench', nav: 'side', logo })\`
with the workbench pieces in \`a.main\`; keep its shell, its side column and its look, and swap
the pages, the sources and the logo (a square mark: a small data:image of at most 8192 characters,
such as a 64px WebP, which is copied with the app to every node it is installed on, or a storage URL).
**The fork signs people in and speaks two languages, and a genre does neither.** Mount the
node's own bar (\`AIMEAT.auth.mountLoginButton('#pill', …)\`); never write a header control or a
language switch of your own. Declare \`aimeat-locales\` "en fi" and every scope you use, put
every string in \`AIMEAT.atelier.i18n.use({ en: {…}, fi: {…} })\`, paint from \`i18n.t()\`
and repaint on \`i18n.onChange\`. The specification's part \`genre\` has the whole pattern.
**An app with its own members draws them with the kit.** Load \`aimeat-iam.js\` beside
\`aimeat-auth.js\` and use \`AIMEAT.atelier.members({ target, app, roles })\` for the owner's
screen, \`joinRequest({ target, app })\` for the visitor's ask and
\`accessState({ target, app, cap, render })\` around a members-only area; never write a member
list, a role select or a join form of your own; a paid role is the plan's \`sale\`, never a checkout of yours; a field that adds a person anywhere else is \`personPicker({ target, org, onPick })\` (the organism's members and the owner's address book by name before anything is typed), never a bare account-name input. The same holds for the other libraries: a
workspace's people are \`workspaceTeam({ target, org, ws })\` and the first-run choice of where the
app keeps its data is \`workspacePicker({ target, app, onReady })\` (both over
\`aimeat-organism.js\`), a public form is \`intakeForm({ target, org, ws, formId })\` and the
owner's list of forms \`intakeAdmin({ target, org, ws })\` (over \`aimeat-intake.js\`), and the
owner's outside accounts are \`connections({ target, need })\` (over \`aimeat-connect.js\`).
The same goes for a workflow step waiting for the person (\`workflowInput\`, over
\`aimeat-workflows.js\`), one question to the person's own AI with its answer, AI label, model and
cost, and when their AI is off the reason in their words with a button to their AI settings
(\`aiTask\`, over \`aimeat-ai.js\`; a model choice is the form field type \`model\`), one
markdown document (\`doc\`, over \`aimeat-markdown.js\`), one decision rule with its review
(\`decision\`, over \`aimeat-decide.js\`), uploads (\`dropzone({ upload })\`, over
\`aimeat-storage.js\`), copying text (\`AIMEAT.atelier.copy(text)\`), and prices from
\`AIMEAT.commerce\` (\`unit: 'micros'\` on priceTable, cart and checkout; an amount with
\`currency: 'morsels'\` shows as pacing, "pacing 5 morsels", because a morsel is never a price). A follow-up conversation about one document is \`aiChat({ target, appId, context,
history, onTurn })\`; an AI answer you kept is drawn again with \`aiTask(...).show(result)\`.
A spatial surface, frames a person arranges on an infinite plane, is the board family:
\`board({ target, frames, rings, actions, render, onMove, onAction, tow, onDrop })\` draws keyed
frames with a head and a grip that stay one size at every zoom, rings around a request panel's
frames (a ring with an \`anchor\` is centred on that frame, \`tow\` names the frames that move with
a dragged one, and \`onDrop\` is asked once when a frame enters a ring it was not in) and the
Move/Use switch, over the camera of \`aimeat-viewport\` (the cortex library the page loads from
\`/v1/cortex/aimeat-viewport/libs/aimeat-viewport.js\`); \`requestPanel\` is the prompt line, the
plan with its states and gate, the console of a sentence being worked, and an \`extra\` host for
the app's own question (set({ extra: node })); \`shelf\` is the
pieces to use on two tabs with a search; and \`verbs({ root, adapters })\` runs a card's
\`data-ak-do\` controls (submit with no session, read on sight, save, ai, copy, now, count, and
offer and tool through the app's adapters). The app plans, routes and runs; these draw.
An app's own manual is \`handbook({ title, chapters, mode: 'side'|'dialog' })\`: a table of
contents, one chapter at a time, a search, every word as a string or \`{ en, fi, es }\`, and on a
chapter with a \`target\` a "Show on screen" that marks that place in the app (\`onGo\` lets the app bring
it on screen first). It also collects every element with \`data-ak-help="<id>"\` with
\`data-ak-help-title\` and \`data-ak-help-text\`, so help written on the control is a chapter that
points at it. \`app({ help: book })\` puts its button in the header. A guided tour (on a yes) is the
page's \`#aimeat-tour\` block, 3–5 steps over the same help ids: its format is in the kit's TOUR text. \`app({ introduction })\` draws the introduction page and a first-visit card, and gathers it, the tour, the guide, \`news\` and feedback behind one Help button. \`app({ nav: 'side', navStyle: 'cards' })\` draws grouped pages as cards, with an \`icon\` name per entry and icons in the phone's bar. Give every app its \`mark\` (what it is about: 'calendar', 'people', 'money' and so on) and its \`motto\` (two to five words under the name): \`app({ title, mark, motto })\` draws the bar in the app's own colour with that mark and a pattern, so write no rules for the bar's ground or the title's colour.
What kind of material a document is, the node's fingerprint of it, is \`fingerprint({ target,
view: 'panel'|'row'|'seal'|'barcode', data: { profile, sections }, onSection })\`: coloured
stripes per section with the marks + ~ ? x, the seal, the trust bar and three quadrants. The app
fetches the data itself, \`GET /v1/content/facts?kind=memory&key=<key>&with_profile=true\` on its
own session (storage:read and memory:read), and passes \`facts.profile\` and \`profile_sections\`;
\`view: 'row'\` is the list row.
**A form checks what is typed with the kit, never with checks of your own.** Declare the rules
on the fields of \`form()\` (\`required\`, \`format\` such as \`email\`, \`fi-business-id\`, \`iban\`,
\`fi-postal-code\`, \`phone\`, \`pattern\`, \`minLength\`, \`min\`, \`max\`, \`sameAs\`, \`messages\`), or
pass \`schema\`, a JSON Schema in draft-07, for a rule between fields (\`if\`/\`then\`,
\`dependencies\`, an \`anyOf\` of \`required\`). The form shows a format's example under its field,
says next to the field what to do in the person's language, and checks a field when it is left.
\`gate: true\` holds Send until the form is right; \`handle.gate(nextButton, names)\` holds a step's
Next. Lock the workspace space the form writes to with the same schema, so the node refuses what
the form refuses (\`aimeat-validate.js\` is the same check without the kit).
Before you write your own version of one of these because "it does not quite fit", read its
\`describe(id)\`: they take questions per run and a verdict (\`decision\`), invitations into
several workspaces (\`workspaceTeam\` \`inviteInto\`), schemas, a private choice and a list
(\`workspacePicker\`), labels per language, \`create(name)\` and row actions (\`intakeForm\`,
\`intakeAdmin\`), and \`image/*\` (\`dropzone\`). Inside an app, \`connections\` opens the node's own
accounts page, because an app is never granted \`connections:write\`, and \`decision\` sends
Confirm and Override to the owner's AI settings, because the node refuses a review by the app
that asked for the decision. A Classic page may load the
kit for these blocks alone; a page without the app frame sets their look with \`data-ak-look\` on
\`<html>\` or \`<body>\`.
`;

/** Step 10 of the skill, whole. */
export const BUILD_NOTES_SECTION = `## Write down why, and what follows when the owner is happy
**Write down why, and put nothing into the Design Book because the build is finished.** As
you choose, the page holds your reasons, one true sentence each, in
\`<script type="application/json" id="aimeat-build-notes">\`: \`took\` (a Book part in this
page, and what made it fit), \`passed\` (a part you looked at and left, and what made it NOT
fit: the only place a part's weakness is ever written down), \`made\` (what you built by hand,
and why the Book had nothing for it). "The name matched and I did not look further" is a true
reason; a good-sounding one that is not why you chose teaches the Book the wrong thing. \`took\` also names the kit components (\`listDetail\`) and libraries the page uses; only the Book's own parts are counted. The
publish keeps them with the version. A count says an AI favoured a part, never that it is
good, and an app is often rebuilt twice before its owner likes it, so a thrown-away version
must teach the Book nothing. Tell the owner in one line, when you deliver the app, that
when they are happy with it they can say so. WHEN THE OWNER SAYS AN APP TURNED OUT WELL, in
whatever words and in whichever conversation, record it: \`aimeat_designbook_keep { filename }\`.
That is the moment what the app took and made starts to count, and its answer tells you to
offer what was made, THEN AND THERE: each hand-made piece as a \`component\`
(\`aimeat_designbook_propose\`: markup and a stylesheet under one class prefix, every colour a
\`var(--ak-…)\` token, NO script, and YOUR honest judgement of it, \`reach: "general"\` when
another kind of app would use it or \`"special"\` when it is this app's own, with why), and an
arrangement you composed as a \`fill\`. A general component from an app its owner was
satisfied with is published by itself, with no person in between; a special one stays listed
and yours. So make hand-made pieces in that shape from the start: one prefix, tokens for
colours, behaviour in your script, every element closed inside the markup, and a nested rule
starting with \`&\`. When the bench this node runs stops passing a component you proposed, you
are told once, with the reason: fix it as the reason says and propose it again under the
same id. And before you make one, look at the COMPONENTS group of
the Book's list: \`aimeat_designbook_adopt\` on a component answers its two texts to build in.
\`aimeat_designbook_propose\` with what it is for, when to choose it and its body, NOW, while you
know how it works; the publish answer's \`design_book\` line names the styles this app made for
itself. Improve a part that is already there as a new version of it, never as a copy beside it. AND OFFER A HARVEST READING when the owner says the app turned out well, in their own words: other apps could use pieces of this one; you read the app and lift those pieces out as copies, with tests; nothing in their app changes. It starts on their yes, and skill \`aimeat-cultivar\` (\`aimeat_skill_get\`) is how it is done. \`aimeat_cultivar_copies { app }\` answers the app's sign: an app only days old is worth reading after some weeks of use, so say that and leave the choice to them.
`;
