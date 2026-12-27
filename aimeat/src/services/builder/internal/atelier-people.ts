/**
 * @file src/services/builder/internal/atelier-people.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two sections of the Atelier build specification that are about the PERSON and not
 *   about the page: what is proposed to the owner before any code, and how a forked genre signs
 *   people in and speaks two languages. Their own file because build-atelier-prompt.ts is near the
 *   800-line limit, and because both came out of one afternoon.
 *
 *   WHY. 2026-09-19, three builds in a row handed to the developer and rejected:
 *     - A genre is a finished STATIC page. It has no sign-in, no language switch and one language
 *       (22 of the 23 declare `aimeat-locales` "en"; none declares scopes). The specification said
 *       "fork a genre, swap the words, keep the physics" and nothing about how the fork gets a
 *       sign-in bar or a second language, so every builder invented it: one wrote the header by
 *       hand and shipped it broken, one declared `content="fi"` and wrote every string in Finnish
 *       straight into the markup, which removes the language switch from the sign-in bar.
 *     - Nobody proposed anything. The interview asks five questions and its third one says "map
 *       the answer to a LOOK", which is the road to the default look with components stacked in
 *       it. The owner was never shown a genre to choose, and found out what had been chosen by
 *       looking at the result.
 *   THE PATTERN BELOW WAS RUN BEFORE IT WAS WRITTEN DOWN: published to a sandbox node and driven in
 *   a browser at 390 px. The bar mounted, the switch moved `<html lang>`, the page's own strings
 *   and the bar's own label from English to Finnish and back, with no horizontal overflow.
 * @structure ATELIER_PROPOSAL_SECTION · ATELIER_FORK_PEOPLE_SECTION
 * @usage import { ATELIER_PROPOSAL_SECTION, ATELIER_FORK_PEOPLE_SECTION } from './atelier-people.js';
 * @version-history
 *   v1.13.0 — 2026-12-27 — ADDITIVE: the build notes name every ready part, kit components and libraries too, and `no_model`.
 *   v1.12.0 — 2026-12-26 — The sign-in pattern empties the account's place on the page at a sign-out and
 *     then paints; it only painted, so the content stayed for the next person at the screen.
 *   v1.10.0 — 2026-11-20 — The level is the finest unless the owner chose a lower one in their own
 *     words; it is not asked (wish-atelier-leve-n-ytt-suunnitellaan-ja-taso-on-fine-ellei-k-ytt).
 *   v1.11.0 — 2026-12-20 — ADDITIVE: the proposal asks once whether the owner will give the app to
 *     others, and the keep line is followed by the offer of what the app can become (atelier-reuse.ts).
 *   v1.10.0 — 2026-12-04 — ADDITIVE: the proposal owes one line on what it takes from Cultivar, after
 *     the Design Book's, and the mosaic section ends with the offer of a harvest reading once the
 *     owner said the app turned out well (atelier-cultivar.ts).
 *   v1.9.0 — 2026-11-09 — The fork says the genre's masthead is the only top bar and the node's pill
 *     sits in it as it comes (look and functions kept, restyled only when the owner asks).
 *   v1.8.0 — 2026-11-08 — The proposal repeats the level the interview asked first; the Design Book
 *     line is owed on `fine` (a prototype and an ordinary page do not read the book).
 *   v1.7.1 — 2026-11-08 — The fork's sign-in sample uses onSession: with onLogin a person who comes
 *     back on a saved session got an empty app (appdev pitfall handle-both-auth-paths).
 *   v1.7.0 — 2026-11-07 — The proposal offers three to five designs and one is always the clean look
 *     (it replaced "Two or three genres"), states the introduction the interview agreed, and on
 *     `plain` keeps the designs as looks and the introduction (build-introduction-step.ts). Jouni:
 *     "olisi hyvä antaa 3-5 vaihtoehtoa ja 1 niistä olisi aina tämä default clean vaihtoehto".
 *   v1.6.0 — 2026-10-17 — ADDITIVE: the proposal states the data map and repeats the confirmed
 *     scenario, one bullet after "Who signs in" (build-data-map-step.ts, plan V7).
 *   v1.5.0 — 2026-09-20 — Components: how to take one another app made, and how to make a
 *     hand-made piece in the shape the Book takes (one prefix, tokens for colours, no script in
 *     the markup), so that it goes onto the shelf as it is when the owner is satisfied.
 *   v1.4.0 — 2026-09-20 — The build notes: a builder writes down WHY it took, passed over and made
 *     each thing, as it chooses. Nothing goes into the Book because a build is finished; the owner
 *     saying the app turned out well is the moment (aimeat_designbook_keep). Three places that
 *     asked for a proposal at the end of a build say this instead.
 *   v1.3.0 — 2026-09-20 — ATELIER_MOSAIC_IN_GENRE: the working screen of a genre fork is a mosaic,
 *     the page names its Design Book parts and carries its layout as data, and the publish records
 *     both (app-book-parts.ts). The proposal owes one line on what it takes from the Book.
 *   v1.2.0 — 2026-09-19 — The proposal opens with THE LEVEL: a quick prototype, an ordinary page or
 *     the finest, the owner's choice, stated in `<meta name="aimeat-level">` (app-build-level.ts).
 *   v1.1.0 — 2026-09-19 — The fork section says that the kit's components wear the genre (THE
 *     BRIDGE in genres.ts), so a form or an empty state is mounted and never hand-made.
 *   v1.0.0 — 2026-09-19 — Initial.
 */
import { ATELIER_DATA_MAP_PROPOSAL_LINE } from './data-map-step.js';
import { ATELIER_DESIGNS_PROPOSAL_LINE, ATELIER_INTRODUCTION_PROPOSAL_LINE } from '../../app-build/build-introduction-step.js';
import { ATELIER_CULTIVAR_HARVEST_OFFER, ATELIER_CULTIVAR_PROPOSAL_LINE } from '../../design-book/atelier-cultivar.js';
import { ATELIER_REUSE_KEEP_OFFER, ATELIER_REUSE_PROPOSAL_LINE } from './atelier-reuse.js';

/**
 * The end of the mosaic section. WHY IT EXISTS: until 2026-09-20 the specification asked for two
 * things that excluded each other. "Fork a genre" gave a hand-composed page, and not one of the 23
 * genres mounts a mosaic; "take parts from the Design Book" writes an app's STORED ARRANGEMENT,
 * which only a mosaic renders. So in a genre fork none of the Book's 94 parts could land (a layout
 * was stored and never drawn, a look was refused with NO_LAYOUT), and twelve measured builds in a
 * row adopted nothing, correctly. The mosaic has always mounted into any element, and it reads the
 * app's stored arrangement by itself; what was missing was the sentence saying so.
 */
export const ATELIER_MOSAIC_IN_GENRE = '## The Design Book in a genre fork: the working screen, components, and why\n\n'
  + 'IN A GENRE FORK, THE WORKING SCREEN IS A MOSAIC INSIDE THE GENRE. The genre is the frame: its masthead, its motion rules, its look. '
  + 'The part of the page that is THIS APP (the list the person works through, the numbers, the form, the history) is a mosaic mounted into one element of the genre page. '
  + 'That is what lets a Design Book part be used in a genre at all: adopting a layout or a fill writes the app\'s stored arrangement, only a mosaic draws a stored arrangement, and a genre page without one ignores everything the Book holds.\n\n'
  + '```html\n'
  + '<!-- head: the Design Book parts this page was built from -->\n'
  + '<meta name="aimeat-book-parts" content="leiska-work-queue" />\n\n'
  + '<!-- the arrangement as DATA: a Design Book fill, its <placeholders> replaced, its `look` line out -->\n'
  + '<script type="application/json" id="aimeat-layout">\n'
  + '{ "v": 1, "blocks": [ { "id": "jobs", "component": "queue", "props": { "source": "jobs.", "title": "Waiting" } } ] }\n'
  + '</script>\n\n'
  + '<!-- in the genre page, where its own sample content stood -->\n'
  + '<section id="work"></section>\n'
  + '<script>\n'
  + '  var m = AIMEAT.atelier.mosaic({\n'
  + "    target: '#work',                       // no app shell: the genre is the frame\n"
  + "    sources: { 'jobs.': loadJobs, 'stats.': loadStats },\n"
  + "    fallback: JSON.parse(document.getElementById('aimeat-layout').textContent)\n"
  + '  });\n'
  + '</script>\n'
  + '```\n\n'
  + 'THE FILL COMES FROM THE BOOK: pick one from the list at the end of this part, read it with `aimeat_designbook_get { id }`, '
  + 'replace every <angle-bracketed> value with this app\'s words and source names, take its `look` line out (in a genre the genre is the look, and the bridge makes every block use it), and put it in the `#aimeat-layout` block. '
  + 'THE PUBLISH DOES THE REST, so there is nothing to call afterwards: it counts each part the meta names as used (once per app), and on the app\'s FIRST publish it stores the `#aimeat-layout` block as the app\'s arrangement, '
  + 'so from then on the owner\'s AI rearranges the screen with `aimeat_app_manage` action `ui_set` and no republish; a later publish never writes over what they arranged. The answer\'s `next_steps.design_book_parts` says what was counted, what it does not hold, and whether the layout was stored. '
  + 'Compose blocks of your own only where no fill is near.\n\n'
  + 'What stays hand-made in a genre fork is what the genre itself is made of: a figure only this page has, the masthead, a game board. Everything a mosaic block can show is a block.\n\n'
  + 'COMPONENTS: WHAT ANOTHER APP MADE BY HAND. The list at the end of this part has a COMPONENTS group: pieces of page an earlier builder made because the Book had nothing, from apps whose owner was satisfied. '
  + 'Take one with `aimeat_designbook_adopt { id, filename }`, before your app exists: it answers `snippet` { html, css, use, prefix }, which you build into the page as they are. A component has NO script, so you wire its behaviour as `use` says, '
  + 'and it reads the page\'s tokens, so inside a genre it takes the genre\'s look. Look there before you make a grid, a strip, a dial or a board of your own.\n\n'
  + 'WHEN YOU DO MAKE SOMETHING BY HAND, MAKE IT SO IT CAN BE OFFERED LATER, which costs nothing now: give it ONE class prefix of its own (`wkgrid`, `wkgrid-cell`), take every colour from a `var(--ak-…)` token and never a literal, '
  + 'and keep its behaviour in your script, reading `data-` attributes on the markup. That is exactly the shape the Book takes a component in, so when the owner says the app turned out well it goes into the Design Book as it is.\n\n'
  + 'WRITE DOWN WHY, AS YOU CHOOSE. A count says an AI reached for a part; it does not say the part is any good, and nobody can improve the Book from a number. So the page holds your reasons, one sentence each, in a third block beside the two above:\n\n'
  + '```html\n'
  + '<script type="application/json" id="aimeat-build-notes">\n'
  + '{ "took":   [ { "part": "leiska-work-queue", "why": "jobs wait, get taken and get done: a queue with states is this app" } ],\n'
  + '  "passed": [ { "part": "leiska-dashboard", "why": "it leads with numbers, and here the list is the work" } ],\n'
  + '  "made":   [ { "name": "shift-strip", "what": "one row of the day\'s shifts, tappable", "why": "the Book has no block for a day cut into named spans" } ] }\n'
  + '</script>\n'
  + '```\n\n'
  + '`took` is a part that is in this page and what made it fit (a part named here needs no `aimeat-book-parts` meta). `passed` is a part you looked at and left, and what made it NOT fit: it is the only place a part\'s weakness is ever written down, so it is the most useful of the three. `made` is what you built by hand because the Book had nothing, and why it had nothing. '
  + 'NAME EVERY READY PART THE PAGE USES in `took`: a component of the kit (`listDetail`) and a library (`aimeat-organism`) belong there beside the Book\'s own parts. Only the Book\'s are counted; the others stay in the notes, so never take one out. '
  + 'An app that keeps data with no `aimeat-model` block says why in one more field of the same block, `"no_model": "<one true sentence in the owner\'s language>"`. '
  + 'Write the true reason, including "the name matched and I did not look further": a reason that sounds good and is not why you chose teaches the Book the wrong thing. The publish keeps these with the version they belong to. '
  + 'NOTHING GOES INTO THE BOOK BECAUSE A BUILD IS FINISHED. An app is often rebuilt twice before its owner likes it, and a version that was thrown away must not teach the Book anything. '
  + 'Tell the owner, in one line when you deliver the app, that when they are happy with it they can say so; that is recorded with `aimeat_designbook_keep { filename }`, by whichever AI they say it to, and it is the moment what this app took and made starts to count.\n\n'
  + ATELIER_REUSE_KEEP_OFFER
  + ATELIER_CULTIVAR_HARVEST_OFFER;

/** After the interview, before the body. Not part of the spec token: it is about the conversation. */
export const ATELIER_PROPOSAL_SECTION = '## Then propose, and wait for the answer\n\n'
  + 'Before any code, show the owner what you are about to build, in their words, and wait. They decide from this; they must not find out what you chose by looking at the result.\n\n'
  + '- **FIRST, THE LEVEL: THE FINEST, unless the owner chose a lower one in their own words.** Do not ask it; say you build the finest, and that the lower two are theirs to pick. In these words or plainer ones: '
  + '(1) **A quick prototype**: a working draft to try one idea, the kit\'s components as they come, no styling. Fast, and plain to look at. '
  + '(2) **An ordinary page**: works and looks tidy, with a ready layout and a ready look from the Design Book, following their light and dark theme. Not distinctive. '
  + '(3) **The finest**: a committed look forked from a genre, proven parts from the Design Book, components of its own where the book has none. It takes the longest and is the one worth showing. '
  + 'All three are built the same way underneath, in two languages, with the data kept on their node, so a prototype can be raised to the finest later without starting over: say that, because it is what makes the quick one a safe choice. '
  + 'If they say nothing about it, the level is the finest. '
  + 'The page states the level: `<meta name="aimeat-level" content="proto">`, `"plain"` or `"fine"`. On `proto` the rest of this list shrinks to the languages, who signs in and the first screen, and on `plain` to those, the designs as looks and the introduction: no genre is forked, the page starts from the Atelier shell (`aimeat_app_template_get { id: "shell-atelier" }`), the publish asks for no register, and nothing is styled by hand (a publish warns when such a page has a sheet of styles of its own). On `fine`, everything below applies, and so does writing down why you took, passed over and made each thing (the build notes, part `book`). A page that states no level is held to `fine`.\n'
  + ATELIER_DESIGNS_PROPOSAL_LINE
  + '- **Fixed colours or following their theme?** Ask it, or recommend one and say why. A fixed genre keeps its own colours in light and dark; a following page changes with the person\'s theme and palette. Part `genre` says which each genre is and gives an address for each (`See it`), and the whole list is one link: send the owner the links so they choose by looking. If they want a genre that is fixed and want it to follow the theme, say that it means moving its colours to the theme\'s tokens, and that you will show it in both modes before they decide.\n'
  + '- **What you take from the Design Book.** Look before you make (`aimeat_designbook_search`, part `book`): layouts, fills, looks, motion, ambients and effects that each passed their own bench, adopted in one call. The working screen of the app is a mosaic inside the genre, and its arrangement is where a fill from the book goes (part `book` shows how). ON `fine` THIS LINE IS OWED IN EVERY PROPOSAL, word for word in its shape: "From the Design Book I take: <part ids, and what each is for here>", or "From the Design Book I take nothing, because <what you looked at and why none of it fits>". Taking nothing is allowed; taking nothing in silence is not. What you have to make because the book lacks it is written down with its reason in the page\'s build notes; it is offered to the book when the owner is satisfied with the app, and not because the build is finished.\n'
  + ATELIER_CULTIVAR_PROPOSAL_LINE
  + ATELIER_REUSE_PROPOSAL_LINE
  + '- **The languages: English and Finnish, unless they say otherwise.** Two languages is the default on this node. The language you are talking in is not the app\'s language list. Building for one language is the owner\'s decision, so ask it as a question if you think one is right, and do not decide it.\n'
  + '- **Who signs in**, and what is kept for them. An app nobody signs in to says so here.\n'
  + ATELIER_DATA_MAP_PROPOSAL_LINE
  + ATELIER_INTRODUCTION_PROPOSAL_LINE
  + '- **The first screen in one or two sentences**: what the person sees and does first. If that sentence is "a header and some cards", you have not designed it yet.\n\n'
  + 'Offer it as choices the owner can answer with a word. If they said "just build it", still say in one line which design and which languages you are taking, so they can stop you. Then build on the Atelier track:\n\n';

/** In the body, right after the genre section, so it travels in part `genre`. */
export const ATELIER_FORK_PEOPLE_SECTION = '## A fork people sign in to, in two languages\n\n'
  + 'A genre is a finished page with no sign-in, no language switch and its words in one language. Your fork adds all three, the same way every time. THE GENRE\'S MASTHEAD IS THE ONLY TOP BAR, and the node\'s pill always sits in it AS IT COMES: its look and its functions stay, restyled only when the owner asks. No other header or sign-in control: the pill has the language switch and light and dark, and spending work on the bar is work taken from the app.\n\n'
  + '**Two languages is the default: `en fi`.** Keep both unless the owner asked for one. Every word the page shows goes through a dictionary; a string typed into the markup is a string that cannot change language, and a page where the bar is Finnish and the content English is refused at review.\n\n'
  + '```html\n'
  + '<!-- head: the languages you ACTUALLY carry, and every scope the app uses -->\n'
  + '<meta name="aimeat-locales" content="en fi" />\n'
  + '<meta name="aimeat-scopes" content="memory:read memory:write" />\n\n'
  + '<!-- body: a place for the bar inside the genre\'s own top line, and text by key -->\n'
  + '<div id="pill"></div>\n'
  + '<h1 data-t="title"></h1>\n'
  + '<section id="mine"></section>   <!-- what the signed-in person\'s account holds; the rest is for every visitor -->\n\n'
  + '<script src="/v1/libs/aimeat-auth.js"></script>\n'
  + '<script src="/v1/libs/aimeat-atelier.js"></script>\n'
  + '<script>\n'
  + '  var i18n = AIMEAT.atelier.i18n;\n'
  + '  var mine = null;   // start(session) reads the account\'s data into this and shows it in #mine\n'
  + '  i18n.use({\n'
  + '    en: { title: \'Tip calculator\' },\n'
  + '    fi: { title: \'Tippilaskuri\' },   // written in Finnish, not translated word for word\n'
  + '  });\n'
  + '  function paint() {\n'
  + '    document.documentElement.lang = i18n.lang();\n'
  + '    document.querySelectorAll(\'[data-t]\').forEach(function (el) { el.textContent = i18n.t(el.getAttribute(\'data-t\')); });\n'
  + '    // …and re-render anything you built in code, reading i18n.t() again.\n'
  + '  }\n'
  + '  i18n.onChange(paint);   // the bar\'s switch fires this; never build a switch of your own\n'
  + '  paint();\n'
  + '  AIMEAT.auth.mountLoginButton(\'#pill\', { onSession: start,   // never onLogin: it misses a reload\n'
  + '    // The page stays open for the next person: empty every place start() filled and forget its data, then paint.\n'
  + '    onLogout: function () { mine = null; document.getElementById(\'mine\').replaceChildren(); paint(); } });\n'
  + '</script>\n'
  + '```\n\n'
  + 'The switch must keep what the person was doing: a conversation, a half-filled form and the settings survive it, because `paint()` changes words and nothing else. Numbers, dates and money follow the language too (`toLocaleString(i18n.lang())`). Languages of speech recognition or of an AI answer are separate settings; do not tie them to this switch unless the owner asks.\n\n'
  + 'An app nobody signs in to still mounts the bar when it has two languages, because the switch is there. Before you call it done, press the switch: English to Finnish and back, in the middle of using the app, and read every screen in both.\n\n'
  + '**What the genre does not have, the kit has, and it takes the genre\'s look.** A form, a dialog, an empty state, a toast, a chart or a gauge comes from `AIMEAT.atelier`, never from your own markup. Every fixed-colour genre has a block marked THE BRIDGE after its `:root`, which gives the kit the genre\'s ground, ink, one accent, corners and faces, so a kit component mounted into the page looks like part of it. When you change a colour of the genre, change it in the bridge with it. Mount a component ON the genre\'s own ground (the paper of a receipt, the panel of a board), where its ink is readable.\n\n';
