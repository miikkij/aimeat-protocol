/**
 * @file atelier/index.js
 * @description The aimeat-atelier library (TARGET-074). Exposes AIMEAT.atelier — the Atelier
 *   track's UI kit: the app shell that eats the ceremony every app used to copy, the focal hero
 *   and KPI row, the designed empty/loading states, tabs and bottom navigation, and the DOM and
 *   i18n layers underneath. Load one script and an Atelier app has its frame, its states and its
 *   motion without writing any of it.
 *
 *   IT RENDERS; IT DOES NOT FETCH — WITH THREE NAMED EXCEPTIONS. The library imports no
 *   `_core/session.js`, holds no credentials, no state beyond what it was last told, and reports
 *   events rather than acting on them. The mosaic module is the first exception: one sessionless
 *   GET of the app's OWN public layout record (`/v1/apps/:owner/:filename/ui`), which is as
 *   public as the app itself and read the way the stylesheet is read. The commercial module is
 *   the second, in the same class: one sessionless GET of the app's OWN public legal surface
 *   (`/v1/apps/:owner/:filename/legal`) — pre-contract information, served without the access
 *   code. The added-faces module is the third, in the same class again: when, and only when, the
 *   look names a face the node's operator added, it links the public `/v1/themes/fonts.css` of the
 *   app's own origin (added-faces.js). The other outward glance is feature-detecting window.AIMEAT.auth (and, in the
 *   commercial module, AIMEAT.rows / AIMEAT.intake) so components can ride the libraries the
 *   app loaded; with none of them on the page everything still renders and degrades in words.
 *
 *   THE LOOK IS NOT BAKED IN. Every colour, radius, shadow, font, density and motion value is an
 *   `--ak-*` custom property declared in /lib/aimeat-atelier.css, which IS the theming contract,
 *   and the look presets are `[data-ak-look]` blocks in that same file: vivid is the default and
 *   flat is the deliberate opt-out. A skin or a preset sets variables and nothing else.
 *
 *   NEARLY RIGHT IS RIGHT ENOUGH. When a component is close but not quite, it is changed rather
 *   than forked, and every component is changed the same four ways: NAMED PARTS (every element
 *   the kit builds carries `data-ak-part`, so an app's CSS targets a box by name rather than by
 *   depth), SLOTS (`parts: { extra: r => r.note, aside: r => r.amount }` fills or replaces a
 *   part with a string, a node or a function of the row — and `extra`, `aside`, `before` and
 *   `after` are the ones the kit renders empty, waiting), VARIANTS (`variant: 'dense'` stamps
 *   `data-ak-variant` and the stylesheet reads it, so a builder PICKS a shape rather than
 *   overriding one), and PER-COMPONENT TOKENS (`--ak-list-aside-size`, `--ak-stat-figure-size`
 *   and their kind, each falling back to the global token it descends from, so an app sets a
 *   variable on its own box and nothing else moves). `describe(name)` answers the whole list at
 *   run time, read out of the component's own source. Everything customised still enters, keys,
 *   moves and picks: a slot's content is written into the row the kit already built.
 *
 *   MOTION IS THE KIT'S, NOT THE APP'S — AND IT IS ON BY DEFAULT. A block arrives, a row that is
 *   new rises in, a row that left fades out where it stood, a row that moved glides there, a
 *   figure counts to its new value and a view change crosses into the next screen, none of it
 *   asked for and none of it written by the app. The pace, the curve and the distance are the
 *   LOOK's (--ak-motion, --ak-ease, --ak-enter-distance, --ak-enter-stagger), so a still-hands
 *   look stays still without a line of code. Everything is finite by construction — an idle
 *   Atelier surface repaints zero times, and the finish gate measures that. `app({ motion: false })`
 *   turns the whole thing off for an app, `motion: false` on a block turns it off for that block,
 *   and the viewer's Less-motion switch or reduced-motion setting beats both.
 *
 *   A REGISTER KEEPS ITS OWN LIGHT. A page that declares a register — `<meta
 *   name="aimeat-register" content="genre-…">`, which all twenty-two genre bodies do — is a world
 *   with a palette of its own, not a surface the viewer recolours, so the login pill's light/dark
 *   control renders disabled there and says why rather than doing nothing.
 * @structure imports the component modules (dom · i18n · shell · hero · state), composes the
 *   AIMEAT.atelier surface, attaches it via _core/namespace.
 * @usage
 *   <script src="/v1/libs/aimeat-atelier.js"></script>
 *   const a = AIMEAT.atelier.app({ title: 'Errands', onReady(session) { render(a); } });
 * @version-history
 *   v0.88.0 — 2026-12-30 — `heading` on a mosaic's table and timeline block draws a title above the block; table() and
 *     timeline() take `labelledBy`. Additive.
 *   v0.87.0 — 2026-12-29 — workspacePicker({ open }) keeps the workspace the app has open at mount; a mosaic block's
 *     words may be a language map and a bound figure takes `format`; the segmented control keeps its height in a
 *     dialog's body; the table and form JSDoc say when a list or a progress view is the better choice.
 *   v0.86.1 — 2026-12-28 — modelApp() is developed in aimeat-atelier-2.js (../atelier-2/index.js); the first form of it stays
 *     here for the apps that call it, and no guide names it.
 *   v0.86.0 — 2026-12-28 — actions: ['acts'] are the actions of the app's server code that a data model gives a
 *     button; listDetail({ renderDetail }) draws an opened record again when it changed.
 *   v0.85.0 — 2026-12-27 — THE FRAME THAT EXPLAINS THE APP. sideNav({ variant: 'cards' }) and app({ navStyle: 'cards' })
 *     draw the side menu's groups as cards with icons; introduction() is the page that says what the app is and who it
 *     is for, with a first-visit card; helpMenu() is the one Help button that gathers the introduction, the tour, the
 *     guide, the news and feedback; icon() gives the kit's line icons. An app that asks for none of them is as it was.
 *     app({ mark, motto, pattern, bar }) draws the top bar in the app's own colour, with a mark, the name in two
 *     weights and a few words under it. An app gets the coloured bar without a change; one that dressed its own bar,
 *     or passes bar: 'plain', keeps the plain one (Jouni, 2026-12-27).
 *   v0.84.0 — 2026-12-26 — THE CHART A FINANCE PAGE NEEDS. chart() has a full form: named stacks beside each other,
 *     line styles, gaps, bands, numbered marks, steps of unequal length, a visible title and caption, a legend that
 *     hides and shows a series, onPick, reading with the arrow keys, the figures as a table, fixed light colours on
 *     paper and picture() for a print page. Every call without one of those options draws as before.
 *   v0.84.0 — 2026-12-26 — sheetGrid: an editable grid for many rows, with paste from Excel, fill, undo, groups and
 *     cards on a phone. A menu opened at a point gives the keyboard back to where it was.
 *   v0.83.0 — 2026-12-25 — WHAT A WHOLE WORKING APP STILL WROTE BY HAND. importer and exportRecords (records in from
 *     a file, and out), composer (a message with merge fields, templates and a preview), lineItems (the rows of a
 *     quote or an invoice with their sums), conditionEditor and savedFilters (a filter a person builds and keeps),
 *     and dictateInto with the form field option `dictate`.
 *   v0.81.0 — 2026-12-25 — ONE CHOICE, ONE ORIGIN, ONE SET OF STATES. onPick: 'select' marks one record in every
 *     component of a view, and detail, facts, actionBar and steps without an id show it. A record an AI or an
 *     agent wrote says so. New: proposals, what an AI proposes for a person to accept. Every component with
 *     from draws loading, empty, signed out, no permission and no connection itself (model-states.js).
 *   v0.80.0 — 2026-12-25 — THE DATA MODEL REACHES EVERY COMPONENT (bound.js). With `from`: chart, statRow,
 *     statusBand, callout, listDetail, kanban, steps, queue, notices, schedule, map and graph, beside the
 *     records, form, calendar and plan that had it. New: filters, badge, meter, facts, actionBar and
 *     checklist, and `bulk` in records. The model says conditions and moves once, and every one of these
 *     reads them (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 *   v0.79.0 — 2026-12-25 — A form field's `when` (form.js, model-form.js), also in the data model; the
 *     toasts stand above the bottom bar.
 *   v0.78.0 — 2026-12-24 — records (records.js): the app's own records with their actions in the row,
 *     as rows, cards, a timeline or a table; fields bound by name, Undo or a question in the row, and
 *     uses(), the fields each place reads (wish-atelier-taso-2-rivikomponentti). records and form take
 *     a collection of the app's data model as `from` (AIMEAT.data.model()) and then read and store it
 *     themselves; detail and openRecord show one record of it, editRecord asks one in a dialog, formDialog asks
 *     what a step of the app's own needs.
 *   v0.77.2 — 2026-12-23 — The story rail's label follows the page's language.
 *   v0.77.1 — 2026-12-21 — scene3d: a browser with no WebGL context gets its own hint, not the
 *     library-load one.
 *   v0.77.0 — 2026-12-21 — Four fixes apps worked around. decision(): the review stays in the page
 *     inside an app, and only an OWN_DECISION refusal sends the person to the node's page.
 *     listDetail: set({ items }) keeps the open record when its row did not change (detailKey).
 *     app(): the sign-in card has its own Sign in button and takes signInWhy.
 *   v0.76.1 — 2026-12-20 — roleLabels on members, joinRequest and accessState (members*.js): every
 *     role a person reads (the price row, "You are a member, as …", the role selects, the raise
 *     question, invitations, history, the plan) shows the app's label in the page language, else the
 *     stored name. The tour card beside a place as tall as the window narrows to the wider side's
 *     room, down to 220 px, before it goes over the place (tour.js cardSpot).
 *   v0.76.0 — 2026-12-20 — router (router.js): a hash address per view, so a link opens the view, a
 *     reload stays on it and the back button works; first match wins, a view may return a cleanup,
 *     focus moves to the new view's heading (wish-atelier-kittiin-n-kymien-reititys-osoite-joka-n-kym-lle-ja-t).
 *   v0.75.0 — 2026-12-19 — Three things an app built beside the kit to get: the app shell's `title`,
 *     `tagline` and `footer` take a function read again on a language change (shell.js); list takes
 *     `as: 'ul' | 'ol'` for a real HTML list of <li> rows (list.js); form takes `submitId`, and a
 *     field's `id` is named as its control's fixed id (form.js).
 *   v0.74.1 — 2026-12-11 — The motion parts load Motion 15 (/lib/motion@15.min.js) and anime.js 5
 *     (/lib/anime@5.min.js) instead of Motion 13 and anime.js 4; the calls they make keep their form.
 *   v0.74.0 — 2026-12-11 — personPicker (person-picker.js): the one field that adds a person, listing
 *     the organism's members and the address book by name before anything is typed. workspaceTeam's
 *     invite tab and members' add field use it.
 *   v0.73.1 — 2026-12-03 — While the sign-in card shows, the bottom navigation is hidden, and on a
 *     window narrower than 1024px or lower than 701px the card stands at the top of the page, above
 *     the node's cookie notice (shell.css). No component changes.
 *   v0.73.0 — 2026-11-27 — THE MOMENTS AND TWO FRAMES, all additions: no component that existed
 *     changes. ask (a stop: eight kinds, each with its words in three languages and the way out the
 *     page's own libraries know), propose (a draft, an extracted value, a change or a plan the
 *     person decides on, or is told about when the owner turned approval off) and handoff (a
 *     sentence or a prompt for the person's own AI) share one frame and one set of part names
 *     (moments.js, moments.css). requires (requires.js) takes `needs` and draws the first stop
 *     that applies, then the app's content. app() takes `frame`: 'stage' (one working surface as
 *     the whole page, its controls beside it on a wide window and in a sheet on a phone) and
 *     'reading' (a column kept to a reading measure) (shell-frames.js). describe(name) answers
 *     `use`, what a component is for, from each module's @use line, and find(use) lists the
 *     components for one use (wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   v0.72.4 — 2026-11-25 — A button inside an element under drag() or in a compare() layer answers a
 *     real mouse click: the press is captured only once it moves into a drag.
 *   v0.72.3 — 2026-11-25 — The board's head actions, its Move/Use switch and the buttons in a frame
 *     body answer a real mouse click (with aimeat-viewport 1.2.0).
 *   v0.72.2 — 2026-11-24 — The grain material (.ak-mat--grain) reads --ak-grain-paper, strong enough to see.
 *   v0.72.1 — 2026-11-22 — The composition grid stops at 100rem (--ak-main-max in aimeat-atelier.css),
 *     so a wide window no longer draws a main card far wider than its fields.
 *   v0.72.0 — 2026-11-22 — THE APP'S TOUR (tour.js, tour.css; out of parts-ui.js): named tours or the
 *     page's #aimeat-tour block, steps by data-ak-help id, the spotlight on a page that stays
 *     usable, the phone's bottom sheet, Back and "Step n of m", do-steps, point(), the header
 *     button and the one-time invitation the owner can switch off (shell.js). The aide lights the
 *     places it names and the control of a proposed action (aide.js). tour({ steps }) as before
 *     (wish-opastettu-kierros-sovelluksiin-monikielinen-tutorial-ja-oma-). Two desktop defaults in
 *     the stylesheet: .ak-input stops at 48rem (data.css), and a button straight in a section body
 *     or the main region keeps its own width (shell.css).
 *   v0.71.0 — 2026-11-21 — kanban onOpen(card) (planner.js), and an app made with nav: 'side' and no
 *     entries builds its column on the first nav.set({ items }) (shell.js).
 *   v0.70.0 — 2026-11-21 — Defaults that did the unexpected: a dialog action closes its dialog
 *     (dialog.js), menu onPick only for an entry without run (menu.js), choiceCards value: null and
 *     keepKicker (workbench.js), listDetail keeps typed text on set (list.js), a date-only timeline
 *     string is a date (timeline.js), a horizontal chart grows with its rows (chart.js),
 *     i18n.use(dict, { kit: false }) and the rewording warning (i18n.js), and every view transition
 *     catches its own promises (mosaic-motion.js startTransition).
 *   v0.69.0 — 2026-11-02 — fingerprint(spec): the node's content profile drawn as a seal, a barcode
 *     with the marks + ~ ? x and the topics, a trust bar and three quadrant views, one topic lit across
 *     all of them, views panel, row, seal and barcode, and FINGERPRINT_SAMPLE (fingerprint.js,
 *     fingerprint-draw.js, fingerprint-i18n.js, fingerprint.css;
 *     wish-aineiston-sormenj-lki-millaista-aineisto-on-yhdell-silm-ykse).
 *   v0.68.1 — 2026-11-02 — The shell's phone bar ends in a Menu entry that opens every page of a
 *     side-navigation app in a sheet, and the side column scrolls when taller than the window
 *     (shell.js, shell-parts.js).
 *   v0.68.0 — 2026-10-30 — ornamentSet(set, targets, opts) and ORNAMENT_SET_IDS: eleven ornament sets
 *     (modern, futuristic, cyberpunk, vibrant, emotional, dramatic, symmetrical, chaotic, velocity,
 *     art-deco, crystal), five figures each: frame, rule, bar, bullets, strip
 *     (ornament-sets*.js, wish-kymmenen-koristesetti-eri-tyyleiss).
 *   v0.67.0 — 2026-10-29 — ornament(el, id, opts): 23 animated SVG ornaments that grow round an element
 *     (frames, vines round a bar or a border, wreath, rope, guilloche, flourishes, drop cap, ribbon,
 *     ivy), ornament*.js and ornaments.css (wish-kasvavat-koristeet-atelieriin-ja-design-bookiin).
 *   v0.66.2 — 2026-10-11 — priceTable, cart and checkout show an amount in morsels as pacing, never as a
 *     price (money-units.js pacingText, kit key pacingAmount).
 *   v0.66.1 — 2026-10-10 — schedule(): bookings that share hours stand beside each other, each
 *     at an equal share of its day (planner-lanes.js). They lay on top of each other at full
 *     width, so only the last one drawn was seen. A booking alone on its hours is unchanged.
 *   v0.66.0 — 2026-10-05 — form() checks through the validate core (validate/core.js): one JSON
 *     Schema from the fields and the host's `schema`, a message per field in the person's language,
 *     a format's hint under its field, the check when a field is left and the mark when it is right,
 *     `gate`, `gate(button, names)`, `check()`, `ready()`, `missing()` and `onValidity`.
 *   v0.65.1 — 2026-10-03 — ADDED FACES (added-faces.js): a look whose --ak-font or --ak-font-display
 *     names a face the operator added to the node (the font manager) gets /v1/themes/fonts.css
 *     linked once, after the kit's stylesheet has loaded; a look on the base faces loads nothing more.
 *   v0.65.0 — 2026-10-03 — THE HANDBOOK (handbook.js, handbook.css): an app's manual from its
 *     header. A table of contents, one chapter at a time, a search, chapters from the app's list
 *     and from every element on the page that carries data-ak-help, every word per language, and a
 *     "Show me" that marks the chapter's place in the app. From the side or as a dialog; app({ help })
 *     puts its button in the bar (wish-ohjekirja-komponentti-atelieriin-sis-llysluettelo-ohjeet-app).
 *   v0.64.0 — 2026-10-02 — THE BOARD (board.js, board-i18n.js, board.css): frames on an infinite
 *     plane over AIMEAT.viewport, from ORIGAMI 1.2.0. Keyed frames (set() adds, moves, resizes,
 *     removes, re-renders a body only on `rev`), a head and a grip counter-scaled so they read the
 *     same size at every zoom, rings drawn from their member frames, Move/Use with the viewport's
 *     capture overlay, a sample state, and a static layout with a note when the viewport library
 *     is not on the page. With it: requestPanel (request-panel.js), the prompt line, the plan
 *     with its states and gate row, the scanner and a console; shelf (shelf.js), pieces to use on
 *     two tabs with a search; and verbs (verbs.js), the data-ak-do card runtime (data-og-do read
 *     too) with the local verbs, read on sight, save, submit with no session, ai, and offer and
 *     tool through the app's adapters (wish-origami-atelieriin-ja-laudan-osat-kitin-lohkoiksi-ja-design-).
 *   v0.63.1 — 2026-10-02 — The tour's note follows the element it marks while the page scrolls (it
 *     was placed once, before the step's smooth scroll, so on a phone it covered its element and
 *     stayed where it was when the reader scrolled), and it holds the keyboard focus for its step
 *     and gives it back at the end.
 *   v0.63.0 — 2026-10-02 — THE GAPS THE APP MIGRATION FOUND: aiChat (a follow-up conversation about
 *     one document) and aiTask drawing a kept result; doc variant "plain"; decision with questions
 *     per run, names, chained rounds, the app's verdict and a stored decision; workspaceTeam
 *     inviting into several workspaces with an Invitations tab; workspacePicker with schemas,
 *     manifest, a private choice and a list; intakeForm labels per language and intakeAdmin
 *     create(name) and row actions; connections opening the node's accounts page inside an app;
 *     dropzone type families; refusals in the page's language; a look on <html> or <body>.
 *   v0.62.0 — 2026-10-01 — LIBRARY BLOCKS, ROUND 2: workflowInput (a workflow step waiting for a
 *     person, over AIMEAT.workflows), aiTask (ask the person's own AI once, over AIMEAT.ai), doc (one
 *     markdown document over AIMEAT.md), decision (one decision rule and its review, AIMEAT.decide), and
 *     copy(text), the kit's one clipboard helper; form() takes type "model"; dropzone uploads through
 *     AIMEAT.storage; priceTable, cart and checkout take commerce amounts (micro-units, morsels).
 *   v0.61.0 — 2026-10-01 — THE MEMBERS COMPONENTS (members.js): members, the owner's member screen;
 *     joinRequest, the visitor's ask; accessState, a members-only area. They draw AIMEAT.iam's data
 *     in the kit's tokens and fetch nothing themselves. members and joinRequest join the mosaic.
 *     workspaceTeam (a workspace's people) and workspacePicker (the first-run choice of organism
 *     and workspace) over AIMEAT.organism; workspaceTeam joins the mosaic. intakeForm and
 *     intakeAdmin (a Public Intake form, and the owner's list of forms) over AIMEAT.intake, and
 *     connections (the owner's outside accounts) over AIMEAT.connect; all three join the mosaic.
 *   v0.60.0 — 2026-09-29 — app({ logo }) takes a small inline image, a data:image of at most 8192
 *     characters (shell.js v0.66.0), the one form a package carries to a customer node.
 *   v0.59.1 — 2026-09-29 — No script changed: the stylesheet's version, for the node's marks on
 *     one row at the bottom-left (aimeat-atelier.css v0.59.1).
 *   v0.59.0 — 2026-09-29 — Every layer the kit puts on the body (a dialog, a drawer, a menu, a
 *     popover, a tooltip, a toast, the palette, a tour note, the lightbox, a leaving row's ghost)
 *     wears the look of the element it came from or of the page's app (dom.js wearLook). A look's
 *     tokens are scoped to the app frame, so those layers drew in the default look: a workbench
 *     app's dialog showed the vivid gradient. And the prompt panel says "1 line".
 *   v0.58.0 — 2026-09-29 — margins(choice) / marginsOf(prefs) and app({ margins }): the node's margin
 *     figures on the empty sides of a wide frame, the person's home choice when the app hands it over.
 *   v0.57.0 — 2026-09-29 — A list row's badge takes `badgeTone` (ok, warn, err, quiet), styled in shell.css.
 *   v0.56.0 — 2026-09-29 — promptPanel (copy the prompt, paste the answer, parsed) and queueRow
 *     (the content of a queue list row), from the approved mail intake app design (workbench-parts.js).
 *   v0.55.1 — 2026-09-28 — The workbench stylesheet carries `.ak-setgroups` (a settings page's
 *     groups in one card) and white inputs on the workbench look.
 *   v0.55.0 — 2026-09-28 — THE TEN MOTION PARTS (Jouni's ask of 2026-09-28: controls that answer
 *     the hand). springs.js is the live spring (liveSpring, retargetable mid-flight, no frames at
 *     rest) and the edge pair; ink.js is the travelling marker, now the tab row's fill; controls.js
 *     adds toggle (the knob stretches when pressed and travels on two edges), segmented (the ink
 *     between two to five choices) and slider (the fill, and the stretch past either end), which
 *     the form's toggle and range fields also use; menu.js adds menu, contextMenu, popover and
 *     tooltip (they grow from where they were opened, the menu's highlight is the ink and blinks
 *     on a pick); island.js adds island (one shape that becomes the next state) and stateButton
 *     (label, spinner, check, label); the chart's lines draw when seen and its reading travels on
 *     a spring; the palette grows from its button, glides its rows and turns into the toast.
 *   v0.54.0 — 2026-09-28 — THE WORKBENCH (workbench.js): sideNav, statusBand, checkGrid,
 *     choiceCards, settingsGroup, progressFigure and callout, the pieces of the approved
 *     mail intake app design; app() takes `logo` and `nav: 'side'`, and form fields take `width`.
 *   v0.53.3 — 2026-09-20 — The mosaic reads its stored arrangement with ?catalogue=none
 *     (mosaic-layout.js): the route sent its whole 89 kB catalogue on every open of every app.
 *   v0.53.2 — 2026-09-13 — A section's fill runs with its body in the page, and a throwing fill no
 *     longer stops the render; timeline prints a string that is not a machine date as given;
 *     appRef() is readable at parse time.
 *   v0.53.1 — 2026-09-05 — A bound figure carries its unit. `unit` and `direction` are fields
 *     figure() has always taken, and the mosaic's bound case forwarded neither, so a record read
 *     one way through an arrangement and another way when the app called figure() itself.
 *   v0.53.0 — 2026-09-05 — Three seams a library built on this kit had to work around, closed
 *     here so it stops carrying its own copies. THE FORM GAINS A LIVE CONTROL: `type: 'range'`
 *     with min/max/step, a unit, the reading beside the track and the 40px hit area;
 *     `onInput(value, field)` and `onChange(value, field)` on every field beside the submit
 *     path; `submit: false` for a form that is only controls. THE GRAPH KEEPS ITS PILLS INSIDE
 *     THE FRAME: the widest pill is measured, the layout insets by half of it and each pill is
 *     anchored, so a word-length label in an outer column is whole instead of clipped and no
 *     caller needs a padding fudge. THE MOSAIC SAYS WHAT IT MOUNTED: `blocks()` answers with
 *     every block's id, component, whether it reads a bound source, its source name and its
 *     element, so a caller wiring a block by id asks the kit instead of keeping its own list.
 *   v0.52.0 — 2026-09-05 — Two decisions from the measuring review. WHITE ON CORAL READS ON
 *     PAPER: the light accent takes an OKLCh lightness cap, so the house coral deepens to
 *     #cf3e35 and white on a tab, a chip, an avatar or a price badge goes 3.58:1 → 4.78:1; a
 *     palette already dark enough is untouched, and AK-SOLID in the contrast matrix is the check
 *     that had been missing (the gradient was proven, the flat fill never was). A REGISTER KEEPS
 *     ITS OWN LIGHT: a genre page's light/dark control renders disabled and says so, in the
 *     pill's three languages, instead of doing nothing (aimeat-auth theme.js v1.4.0).
 *   v0.51.0 — 2026-09-05 — NEARLY RIGHT, MADE RIGHT (wish-atelier-always-excellent, part 3). A
 *     component that is close is customised instead of copied, and every component is customised
 *     the same four ways: named parts (`data-ak-part` on every element the kit builds), slots
 *     (`parts: { … }`, with `extra` / `aside` / `before` / `after` left empty for the app),
 *     variants (`variant:` → `data-ak-variant`, read by the stylesheet) and per-component tokens
 *     (thirty-six `--ak-<component>-*` properties, each defaulting to the value the component
 *     already had, so nothing moves until somebody moves it). parts-model.js is the one
 *     mechanism underneath; `describe(name)` reads the whole list back at run time, generated
 *     from each module's own JSDoc by tools/build-atelier-parts.ts and held to it by
 *     `pnpm check:atelier-parts`. Motion, keying and picking are untouched: a slot fills the row
 *     the kit already built and keyed.
 *   v0.50.0 — 2026-09-05 — MOTION IS THE DEFAULT (wish-atelier-always-excellent, part 2). Nothing
 *     in an Atelier app appears, changes or disappears without being seen to, and the app asks for
 *     none of it. arrive.js is the engine: `settle` gives a change its three moves (a row that
 *     arrived rises in, one that left fades out where it stood, one that moved glides there),
 *     `keyedRows` is the reconciler the rebuild-shaped components adopt so an entrance runs ONCE
 *     per row rather than on every repaint, and `viewSwap` puts every view change through the
 *     View Transitions API with the kit's curtain behind it. list, table, timeline, cardGrid and
 *     queue are keyed; tabs and the bottom bar transition; a toast leaves as well as arrives;
 *     the skeleton gives way to the content rather than being replaced by it; the kanban's
 *     entrance stopped re-running on every rebuild. One option turns the whole thing off —
 *     `app({ motion: false })` — and one block prop does the same for one block. The viewer
 *     always wins: `data-ak-motion="less"` now reaches the stylesheet's animations too, which it
 *     never did (the switch quieted the scripts and left every CSS entrance running).
 *   v0.49.0 — 2026-09-05 — THE MEASURED REVIEW. scroll-edge.js joins the kit: it stamps
 *     data-ak-scroll="start|middle|end|none" on every scroller this kit builds and on anything
 *     an app marks data-ak-scroll-edge, and the stylesheet paints an edge fade on the side that
 *     has more — a tab strip cut off at a phone width used to look exactly like a tab strip that
 *     ended. scrollEdge() joins the surface for a scroller the kit did not build. The
 *     stylesheet's four other findings ride the same version: the reduced-motion block reaches
 *     ::before and ::after (the hero drift never stopped), sixteen compact controls reach 40px
 *     of hit area, --ak-text-micro replaces five literals under the fine floor, and the facet
 *     separator stops using a hairline colour as text.
 *   v0.48.0 — 2026-09-05 — THE EFFECTS (wish-atelier-post-process-effects): fx() and fxPlay()
 *     join the surface — nine post-process filters a block, a hero band or a picture may wear
 *     (scanlines, vignette, duotone, recolour, distort, glitch, vhs, ripple, kaleidoscope),
 *     still on the words or a finite moment on a cue, their parameters clamped to the registry
 *     the contrast matrix proved; the ambient layer takes a `post` chain of up to two passes
 *     (living motion, behind the words only); plasma, lava and tunnel join the ambient shelf.
 *   v0.47.1 — 2026-09-05 — Stylesheet only: the list-detail fold spans its panes on a phone and a
 *     tall dialog scrolls in its body (content.css v0.37.0); the version moves with the sheet.
 *   v0.47.0 — 2026-09-05 — THE AMBIENT (wish-atelier-ambient-visuals): the one layer allowed to
 *     move at idle. The contract gains --ak-ambient, --ak-ambient-alpha and --ak-ambient-speed,
 *     named by the look and proven by the matrix (AK-AMBIENT); ambient(), ambientStage(),
 *     weather(), attract(), setWeather() and weatherLevel() join the surface; app() mounts the
 *     layer behind the frame with the weather switch beside the motion switch; a stored
 *     arrangement's `ambient` reaches the frame through the mosaic; lounge and dawn are the
 *     two worlds built for it. The doctrine stays: every component still repaints zero times
 *     at idle, and the layer pauses on a hidden tab, stills under Less motion and reduced
 *     motion, and goes quiet under the viewer's weather.
 *   v0.46.0 — 2026-09-02 — ROUND THREE (wish-atelier-motion-round-three): layoutMove, swipeStack
 *     and micro on Motion; morph, draggable, burst and scrub on anime.js; the director learns
 *     snap and sideways chapters, with parallax and readingRail beside it; the transitions reach
 *     the kit's own places (the theme switch as an iris, a look change under a curtain, a picked
 *     row morphing into its detail, intro() for the first paint) and setMotion with the visible
 *     less-motion switch; every look carries its spring hand in --ak-spring-*.
 *   v0.45.0 — 2026-09-02 — THE SHOW (wish-atelier-story-director-show): director and storyRail
 *     on Lenis (scenes in order, each with its entrance, hold and progress; the rail; the keys),
 *     the anime.js show pieces textReveal, drawPath, gridWave, sequence and orbit, and the
 *     transitions screenTransition, panelTransition and curtain (View Transitions where the
 *     browser has them, a curtain layer where not). The AIMEAT story page is the first app on
 *     the director.
 *   v0.44.0 — 2026-09-02 — MOTION (wish-atelier-motion-libraries-and-parts, stages 2 and 3).
 *     The kit's own primitives: spring, stagger, inView, scrollLink and drag on the Web
 *     Animations API (springFrames for the curve, flipFrom for a FLIP on the spring) — no
 *     dependency, finite, a no-op under reduced motion. Eleven parts on top, each riding ONE
 *     library lazy-loaded from this node: carousel and lightbox (Motion), calendar and
 *     priceTable (anime.js), thread and checkout (Lenis), sortable, cart, notices and facets
 *     (the primitives), and the kanban card now travels to its column on a spring. Every part
 *     renders and works before its library lands; the library only adds the travel.
 *   v0.42.0 — 2026-09-01 — NINE PARTS the canvas found missing (stage 3): ring (progress toward
 *     a whole), crew (people and agents as one stack, with the live dot), poll (one question,
 *     live shares), keys (declared shortcuts, rendered), dropzone (bring-a-file; the app
 *     uploads), toast (the stacked confirmation with an undo), palette (one keystroke to every
 *     declared action), compare (two states under one handle) and tour (a few steps over the
 *     real screen). ring, crew, poll and keys join the mosaic vocabulary; the behaviour-shaped
 *     rest stay component-only, the dialog family's own rule.
 *   v0.41.0 — 2026-09-01 — MATERIALS AND MOTION (the Atelier Next canvas, stage 2): materials.css
 *     carries seven surfaces (glass, aurora, grain, ink, signal, ring, spot) and six recipes
 *     (magnet, tilt, sheen, thumb, odometer, deal) as classes on the tokens; materials.js adds
 *     the six helpers that need a hand on the wheel — spotlight, tilt, sheen, odometer, thumb,
 *     deal. Nothing loops on idle; reduced motion collapses all of it.
 *   v0.40.0 — 2026-09-01 — Kit release marker (the JS↔CSS pin): BROADCAST, the look — the
 *     night-gallery world in light and dark, and the channel colours promoted to contract
 *     tokens so a look retunes the broadcast family under the matrix's proof. Stylesheet-only.
 *   v0.39.0 — 2026-08-30 — THE BROADCAST FAMILY AND THE SAMPLE STATES (the owner's ask, on the
 *     Design Book wall): crt (the television set with the credits box — the provenance is the
 *     point), countdown (ranked rows in channel colours) and crawl (the star-separated news
 *     strip, standing still) extract the Music Television genre's parts as components and join
 *     the mosaic vocabulary; the commercial components gain a marked sample state (`sample:
 *     true`, or a fill's <angle-bracketed> placeholder in a prop) so a gallery shows what they
 *     look like instead of the grey refusals that are only honest inside a running app.
 *   v0.38.0 — 2026-08-30 — THE COMMERCIAL SIDE (the wish of 2026-08-29): eight components so a
 *     builder never re-derives how the money-adjacent facts are shown — legalLinks (the app's
 *     own pages with state, readiness and the reason each exists, localised in the kit's three
 *     languages), readinessChip (the owner's nudge, never a block), legalPageFrame (the frame
 *     with the who-answers footer), auditTrail + recordEvent (the append-only organism-rows
 *     trail with the two-hand rule spoken on refusal), feedbackForm (Public Intake with the
 *     honeypot built in), reviewerLine (what a named review lifts and what it never lifts,
 *     law linked) and marksSwitches (the owner's badge and install switches). legalLinks,
 *     auditTrail, feedbackForm and reviewerLine join the mosaic vocabulary.
 *   v0.37.0 — 2026-08-30 — MORE OF EVERYTHING (the developer's ask): chart kind radar
 *     (profiles on spokes), steps (the process tracker — done / current / ahead), rating
 *     (a score as part-filled SVG stars).
 *   v0.36.0 — 2026-08-30 — THE APPROVED EXPANSION, all three baskets: chart kinds funnel,
 *     treemap and flow (own layouts, no library); the work-planning family kanban (cards
 *     move — drag or arrow keys — and the app is told), plan (stretches against months,
 *     today as a line) and schedule (the week grid); and scene3d kind `globe` — the earth
 *     with data travelling as arcs, on the three-world bundle already vendored.
 *   v0.35.0 — 2026-08-30 — THE APPROVED LEVEL: the chart family grown whole (stacked and
 *     horizontal bars, scatter with an honest trend, the note bubble, a touch tooltip on every
 *     axes chart, sheened rounded bars, the donut's total-and-delta centre, named calendar
 *     months) — chart.js split into chart-core/chart/chart-shapes; the gauge redrawn as a real
 *     half-dial; hero sparklines gain area fills; and scene3d kind `model`: a loaded .glb/.gltf
 *     fitted, grounded and studio-lit like a product shot (three-world-loaders bundle,
 *     lazy-loaded).
 *   v0.34.0 — 2026-08-29 — `map`: the REAL map — Leaflet over OpenStreetMap tiles, served by
 *     this node, one clean card, token pins and popups, dark-mode tile toning. The atlas
 *     stays the offline world choropleth; the map is what "a map" means.
 *   v0.33.0 — 2026-08-29 — THE NEXT LEVEL, second wave: the ops family (health wall, work
 *     queue, gauge, console), the offline atlas (Natural Earth shapes served by the node —
 *     no tile server), the chart family (donut, calendar; area series; statRow trend
 *     sparklines), and LIVE BY DECLARATION (the mosaic's `live` map rides aimeat-live with
 *     firehose guards built in).
 *   v0.32.0 — 2026-08-29 — scene3d: real depth on the three-world bundle (lazy-loaded), three
 *     kinds (orb, sky, bars-as-terrain), token colours read live, render loop stops at rest.
 *   v0.31.0 — 2026-08-29 — THE SCENIC LAYER: scenics.css/js (ticker, stamp, torn edge, flap
 *     board, polaroid, plaque, spotlight, receipt roll, ransom letters, VU, barcode, scanlines
 *     — with builders flapify/ransom/vu/typeout/dealIn) and patterns.css (eight gradient-built
 *     pattern recipes × three volumes on kit tokens; technique after Temani Afif, MIT).
 *   v0.30.0 — 2026-08-29 — The bones freed (CSS-side): press-sheet and marquee compositions.
 *   v0.29.0 — 2026-08-29 — WORLDS OWN THEIR GROUNDS (CSS-side): riso paper, terminal phosphor,
 *     stage night — literal ground pairs proven by the matrix in both modes, glass re-declared
 *     per block so chrome follows the world.
 *   v0.28.0 — 2026-08-29 — THE NEXT LEVEL, first landing: kinetic() (the masthead arrives one
 *     letter at a time, opted in per look), the chart mural presentation, the cinema scroll
 *     choreography, the page-grain layer, and two new worlds in the look registry (riso, stage).
 *   v0.27.0 — 2026-08-29 — The milk-coffee film removed from every card and the page ambient;
 *     [hidden] finally hides inside the kit (CSS-side).
 *   v0.26.0 — 2026-08-29 — The lane and the band (CSS-side): a page takes the whole window by
 *     default and a hero is sized by its content; the AIMEAT palette speaks the house faces.
 *   v0.25.0 — 2026-08-29 — THE THINGS THAT OPEN: reveal() (the fan — animated true-height
 *     panels, one or many), drawer() (the menu that slides from an edge) and the DIALOG
 *     DEPARTMENT — dialog(), confirm(), prompt(), sheet() — all on the native <dialog> top
 *     layer, so the focus trap, Escape and focus return are the browser's own.
 *   v0.24.0 — 2026-08-29 — MOTION grows up: attention() — the notice-me gesture (pulse, shake,
 *     flash, rise) exported for the moment something needs the eye, and wired into the form's
 *     own refusal; entrances ride the look's `--ak-ease`; the signature opens `--ak-ease` and
 *     `--ak-enter-stagger`, so a motion recipe can change the curve and the deal, not just the
 *     speed.
 *   v0.23.0 — 2026-08-28 — Billboard (the full-canvas look) and the Voltage palette land beside
 *     the kit (CSS-side; the palette rides the golden pill like every other).
 *   v0.22.0 — 2026-08-28 — The volume rule freed (CSS-side): tilt becomes a hover greeting,
 *     the monogram grounds commit to real chroma with a gradient-cut letter, the vivid aurora
 *     deepens. Readability floors unmoved; matrix 3292/3292.
 *   v0.21.0 — 2026-08-28 — The nesting guard (CSS-side): every look block declares the
 *     inverse-band trio, so a look previewed inside another never wears the outer band's type.
 *   v0.20.0 — 2026-08-28 — The harvest trio: matrix (suunta's comparison grid), graph (suunta's
 *     node map, ring layout when coordinates are absent) and waveform (the sound strip as data —
 *     the app owns the audio, the kit owns the picture).
 *   v0.19.0 — 2026-08-28 — The chart (TARGET-074, the harvest): grouped bars + drawn lines over
 *     one label axis, data-driven and library-free, colours from the look's spectrum, entrance
 *     animated and reduced-motion-safe. In the mosaic as the `chart` block; budjetti's
 *     costs/income/cash shape is the reason it exists.
 *   v0.18.0 — 2026-08-28 — The carnival look and the inverse band (CSS-side: the hero's own
 *     text-colour pair joins the contract, the subline no longer dims by default, and the
 *     matrix models the band's true grounds). No JS change; the version rides the pin.
 *   v0.17.0 — 2026-08-28 — The signature colour pair: a layout's `--ak-accent` token in the form
 *     "#light/#dark" is applied per mode by the mosaic (style element scoped to the host), so an
 *     app can carry its own proven brand colour in both themes. Validation and the contrast
 *     proof live on the server; the kit only applies what was accepted.
 *   v0.16.0 — 2026-08-28 — Agentness in the app (phase 6's tail): delegate() — "let AI handle
 *     it" on a declared task, spend-guarded through the agents library, outcome in the same
 *     view — and agentActivity(), the owner's agents' work as the kit's own timeline. Both
 *     degrade with words when no agent surface exists.
 *   v0.15.0 — 2026-08-28 — The boot gate presents the app (shell: centered sign-in with name +
 *     tagline, main hidden while gated; body overflow clipped so the frame owns all scrolling).
 *   v0.14.0 — 2026-08-28 — copilot → aide, everywhere (function, mosaic block id, classes, i18n
 *     keys), before any app uses it: the old name collides with a large product family. The
 *     developer picked the new name; UI titles are Aide / Apuri / Ayudante.
 *   v0.13.0 — 2026-08-28 — The AI-native layer (phase 6): aide() (shipped briefly as copilot())
 *     whose tools are the app's own
 *     declarations, the mosaic `aide` block, the viewer's overlay (setOverlay), explain(),
 *     exposeActions() (the same declarations as a visiting agent's WebMCP tools) — and phase 7's
 *     free pair: set({ density }) on the shell and readAloud() over the speech library.
 *   v0.12.0 — 2026-08-28 — The signature (bounded token overrides from the stored layout) and the
 *     shared-element morphs (canvas tile → focused screen, list row → detail).
 *   v0.11.0 — 2026-08-28 — The first AEB review's kit fixes: designed sign-in after the boot
 *     grace, the hero claiming a repeated title, visible list selection with the detail brought
 *     into view, and the styling round in shell.css/content.css.
 *   v0.10.0 — 2026-08-27 — Scroll reveals on the composition grid and the `overlay` projection
 *     (the full-screen menu in display type) — the award-site motion vocabulary, kit-owned.
 *   v0.9.0 — 2026-08-27 — figure(): the data IS the hero — one giant display numeral with its
 *     mono label and context line, counting up on change (the Cape Town move from the research
 *     base). Reaches the mosaic vocabulary as the `figure` component.
 *   v0.8.0 — 2026-08-27 — Kit release marker (the JS↔CSS pin): the look factory — presets are
 *     generated from the one look registry, and five new looks (broadsheet, gallery, brutalist,
 *     terminal, aurora) arrive as data entries. Stylesheet-only.
 *   v0.7.0 — 2026-08-27 — Composition: the mosaic's stack becomes a six-column composition grid
 *     driven by per-block `span`, and `rail` joins the projections (desktop left rail, phone
 *     strip). The CSS reshapes editorial into a front page and lets poster run edge to edge.
 *   v0.6.0 — 2026-08-27 — Kit release marker (the JS↔CSS pin): the spectrum release — OKLCh-derived
 *     hues, the drifting aurora hero, ambient page ground, glass chrome, grain, dark with a soul.
 *     Stylesheet-only.
 *   v0.5.0 — 2026-08-27 — Kit release marker (the JS↔CSS pin): the energetic presets commit —
 *     poster on the brand gradient, sticker tilts the grid, neon-dense glows. Stylesheet-only.
 *   v0.4.1 — 2026-08-27 — Kit release marker (the JS↔CSS pin): the stylesheet imports its own
 *     token upstream, so palette accents, webfonts and display personalities reach every app.
 *     Stylesheet-only fix.
 *   v0.4.0 — 2026-08-27 — The mosaic renderer (TARGET-074 phase 2): `mosaic(spec)` reads the
 *     app's stored layout record and renders it from the kit's own components — the app binds
 *     sources by name, the layout arranges. All five navigation projections from day one: stack,
 *     tabs, bottom-bar, deck (scroll-snap), flow (stepper) and canvas (pan-zoom tiles that expand
 *     to full view). Unit switches ride View Transitions where the browser has them.
 *   v0.3.4 — 2026-08-27 — Kit release marker (the JS↔CSS pin): every .ak-root is a positioning
 *     context, so component-internal absolutes never stretch the page. Stylesheet-only fix.
 *   v0.3.3 — 2026-08-27 — Kit release marker (the JS↔CSS pin): the main scroller's children
 *     never flex-shrink — the tab row was crushed to 12px. Stylesheet-only fix.
 *   v0.3.2 — 2026-08-27 — A full-frame app stamps .ak-body on <body> (margin 0, page ground):
 *     the browser's default 8px body margin left a gutter around the frame, because no preflight
 *     resets it on this track. Second real-browser finding of the run.
 *   v0.3.1 — 2026-08-27 — The shell's boot defers one tick: with requireLogin off (or a session
 *     already live) onReady fired before app() returned, so the host's own handle was undefined
 *     inside it. Found by the first real-browser verification run, not by the string tests.
 *   v0.3.0 — 2026-08-27 — The content and data components arrive: list (keyed rows, live-change
 *     motion), listDetail (container-query master–detail), cardGrid + mediaCard (deterministic
 *     monogram washes where no image exists), form (declared fields with the accessibility
 *     wiring built in), table (scrolls in its own box, sortable, tabular numerals), searchBar
 *     and timeline.
 *   v0.2.0 — 2026-08-27 — The look system arrives: seven presets (vivid · calm-card · editorial ·
 *     sticker · neon-dense · poster · flat) in the stylesheet, verified by pnpm check:atelier —
 *     the full 70-combination preset × palette × mode matrix, run arithmetically. No JS surface
 *     change; the version moves with the stylesheet it is pinned to.
 *   v0.1.0 — 2026-08-27 — Initial slice: app shell, section, tabs, bottomNav, hero, statRow,
 *     emptyState, skeleton, dom + i18n layers (TARGET-074 phase 1, slice 1).
 */
import { attach } from '../_core/namespace.js';
import { el, append, $, $$, clear, uid, busy, guardButtons, whileBusy, injectStyle, reducedMotion, enter, kinetic, countUp, attention, motionOff, setMotionDefaults } from './dom.js';
import { settle, keyedRows, viewSwap } from './arrive.js';
import { i18n } from './i18n.js';
import { flapify, ransom, vu, typeout, dealIn } from './scenics.js';
import { app, section, tabs, bottomNav } from './shell.js';
import { sideNav, checkGrid, choiceCards, settingsGroup, progressFigure } from './workbench.js';
import { promptPanel, queueRow, parseAnswer } from './workbench-parts.js';
import { margins, marginsOf, MARGINS } from './margins.js';
import { ornament, ornamentSet, ornamentParams, ORNAMENT_IDS, ORNAMENT_SET_IDS } from './ornament.js';
import { hero, figure, rating } from './hero.js';
import { aide } from './aide.js';
import { delegate, agentActivity } from './agentic.js';
import { emptyState, skeleton } from './state.js';
import { list } from './list.js';
import { records } from './records.js';
import { cardGrid, mediaCard } from './grid.js';
import { editRecord, formDialog } from './model-form.js';
import { detail, openRecord } from './detail.js';
import {
  form, calendar, plan, schedule, kanban, steps, statRow, chart, statusBand, callout, queue, notices, map, graph, listDetail,
  sheetGrid,
} from './bound.js';
import { filters } from './filters.js';
import { modelApp } from './model-app.js';
import { savedFilters } from './saved-filters.js';
import { conditionEditor } from './condition-editor.js';
import { importer } from './importer.js';
import { exportRecords } from './export-records.js';
import { composer } from './composer.js';
import { lineItems } from './line-items.js';
import { dictateInto } from './dictation.js';
import { badge, meter, facts, actionBar } from './record-parts.js';
import { checklist } from './model-steps.js';
import { proposals } from './model-proposals.js';
import { table, searchBar } from './table.js';
import { timeline } from './timeline.js';
import { dialog, confirm, prompt, sheet } from './dialog.js';
import { reveal, drawer } from './disclose.js';
import { matrix } from './matrix.js';
import { waveform } from './waveform.js';
import { scene3d } from './scene3d.js';
import { health, gauge } from './ops.js';
import { konsole } from './konsole.js';
import { atlas } from './atlas.js';
import { mosaic, appRef } from './mosaic.js';
import {
  legalLinks, readinessChip, legalPageFrame, auditTrail, recordEvent, feedbackForm,
  reviewerLine, marksSwitches,
} from './commercial.js';
import { members, joinRequest, accessState } from './members.js';
import { workspaceTeam } from './workspace-team.js';
import { personPicker } from './person-picker.js';
import { workspacePicker } from './workspace-picker.js';
import { board } from './board.js';
import { handbook } from './handbook.js';
import { introduction } from './introduction.js';
import { helpMenu } from './help-menu.js';
import { icon, ICON_NAMES } from './nav-icons.js';
import { fingerprint, FINGERPRINT_SAMPLE } from './fingerprint.js';
import { requestPanel } from './request-panel.js';
import { shelf } from './shelf.js';
import { verbs } from './verbs.js';
import { intakeForm, intakeAdmin } from './intake-form.js';
import { connections } from './connections.js';
import { workflowInput } from './workflow-input.js';
import { aiTask } from './ai-task.js';
import { aiChat } from './ai-chat.js';
import { doc } from './doc.js';
import { decision } from './decision.js';
import { copy } from './copy.js';
import { crt, countdown, crawl } from './mtv.js';
import { spotlight, tilt, sheen, odometer, thumb, deal } from './materials.js';
import { ring, crew, poll, keys, dropzone } from './parts.js';
import { toast, palette, compare, tour } from './parts-ui.js';
import { springFrames, spring, stagger, inView, scrollLink, drag } from './motion.js';
import { liveSpring, edgePair } from './springs.js';
import { ink } from './ink.js';
import { toggle, segmented, slider, switchMotion, rangeMotion } from './controls.js';
import { menu, contextMenu, popover, tooltip } from './menu.js';
import { island, stateButton } from './island.js';
import { carousel, lightbox } from './motion-parts.js';
import { priceTable } from './anime-parts.js';
import { thread, checkout } from './lenis-parts.js';
import { sortable, facets, flipFrom } from './flow-parts.js';
import { cart } from './cart.js';
import { director, storyRail } from './lenis-director.js';
import { parallax, readingRail } from './lenis-more.js';
import { textReveal, drawPath, gridWave, sequence, orbit } from './anime-show.js';
import { morph, draggable, burst, scrub } from './anime-more.js';
import { layoutMove, swipeStack, micro } from './motion-show.js';
import { screenTransition, panelTransition, curtain, intro } from './transitions.js';
import { setMotion } from './dom.js';
import { ambient, setWeather, weatherLevel } from './ambient.js';
import { ambientStage, weather, attract } from './ambient-parts.js';
import { fx, fxPlay } from './effects.js';
import { scrollEdge } from './scroll-edge.js';
import { ask, propose, handoff } from './moments.js';
import { requires } from './requires.js';
import { router } from './router.js';
import { PARTS } from './describe-data.js';

const atelier = {
  /**
   * The library version, so an app can require a floor before using a newer component. It MUST
   * match the newest entry in the /lib/aimeat-atelier.css version history; e2e-libs.ts fails
   * when the two drift, because a version string that never moves is worse than none.
   */
  version: '0.88.0',

  /**
   * WHAT YOU MAY CHANGE IN THIS COMPONENT WITHOUT FORKING IT. Answers with the component's
   * named parts (every one carries `data-ak-part`, so an app's own CSS reaches it), the slots
   * `parts: { … }` accepts, the shapes `variant:` accepts, the `--ak-*` properties an app may
   * set on its own box, and what copying the component out would cost.
   *
   * The answer is READ OUT OF THE SOURCE: tools/build-atelier-parts.ts collects each module's
   * own `@parts` / `@slots` / `@variants` / `@tokens` / `@fork` lines, and `pnpm
   * check:atelier-parts` refuses a commit where the generated list and the modules disagree —
   * so this is never a second list somebody has to remember to update.
   * @param {string} [name] - a component id; omitted, every id the kit describes
   * @returns {object|string[]|null}
   */
  describe(name) {
    if (name == null) return Object.keys(PARTS).sort();
    const found = PARTS[String(name)];
    if (!found) return null;
    return Object.assign({ id: String(name) }, found);
  },

  /**
   * WHICH COMPONENTS ARE FOR THIS. Answers with the ids of the components whose `@use` line names
   * the use: `find('confirm')` gives the ones a person decides with, `find('wait')` the ones that
   * stand while something is not ready. The uses are a closed list (tools/build-atelier-parts.ts
   * USES); with no argument the answer is every use that at least one component has.
   * @param {string} [use]
   * @returns {string[]}
   */
  find(use) {
    const all = /** @type {Record<string, { use?: string[] }>} */ (/** @type {unknown} */ (PARTS));
    if (use == null) {
      const seen = new Set();
      Object.keys(all).forEach(function (id) { (all[id].use || []).forEach(function (u) { seen.add(u); }); });
      return Array.from(seen).sort();
    }
    return Object.keys(all).filter(function (id) { return (all[id].use || []).indexOf(String(use)) >= 0; }).sort();
  },

  // ── Shell and navigation (router: an address per view, router.js) ──
  app, section, tabs, bottomNav, router,
  // Kept for the apps that call it from here; a new app takes it from aimeat-atelier-2.js.
  modelApp,

  // ── The workbench: the pieces of a tool somebody works in every day ──
  sideNav, statusBand, checkGrid, choiceCards, settingsGroup, progressFigure, callout,
  promptPanel, queueRow, parseAnswer,
  // The kit's one clipboard helper: AIMEAT.agentface.copyText when loaded, the same code otherwise.
  copy,
  // The empty sides of a wide frame: the node's margin figures (margins.js, margins.css).
  margins, marginsOf, MARGINS,
  // Animated SVG ornaments that grow round an element (ornament*.js, ornaments.css).
  ornament, ornamentSet, ornamentParams, ORNAMENT_IDS, ORNAMENT_SET_IDS,

  // ── The stored layout, rendered ──
  mosaic, appRef,

  // ── Focal content ──
  hero, statRow, figure, rating,
  aide, delegate, agentActivity,

  /**
   * Read something aloud through the platform's speech library, when the page carries it.
   * Opt-in by construction: nothing speaks until the app puts a control on the screen and a
   * person presses it. Returns false when the speech library is absent, so the app can hide
   * the control instead of showing a dead one.
   * @param {Element|string} target - an element (its text is read) or the text itself
   * @returns {boolean}
   */
  readAloud(target) {
    const ns = /** @type {any} */ (window).AIMEAT;
    if (!ns || !ns.speech || typeof ns.speech.say !== 'function') return false;
    const text = target instanceof Element ? (target.textContent || '') : String(target);
    if (text.trim()) ns.speech.say(text.trim());
    return true;
  },

  // ── Content ──
  list, listDetail, records, detail, openRecord, editRecord, formDialog, cardGrid, mediaCard, timeline, chart, matrix, graph, waveform, scene3d,

  // ── The ops family and the maps (an admin panel is an arrangement, not app code) ──
  health, queue, gauge, console: konsole, atlas, map,

  // ── The work-planning family (work against people and time) ──
  kanban, schedule, steps,

  // ── The things that open ──
  reveal, drawer, dialog, confirm, prompt, sheet,

  // ── The commercial side (legal pages, marks, reviewer, audit trail, feedback) ──
  legalLinks, readinessChip, legalPageFrame, auditTrail, recordEvent, feedbackForm,
  reviewerLine, marksSwitches,

  // ── The app's own members, drawn over AIMEAT.iam (the owner's screen, the ask, a members-only area) ──
  members, joinRequest, accessState,

  // ── An organism's workspace for the app: its people, and the first-run choice of where it lives ──
  workspaceTeam, workspacePicker,

  // ── The one field that adds a person: the organism's members and the address book by name ──
  personPicker,

  // ── The board family: frames on an infinite plane over AIMEAT.viewport (board.js), the request
  //    panel that is a terminal (request-panel.js), the shelf of pieces (shelf.js), and the card
  //    verbs a control declares instead of a script (verbs.js) ──
  board, requestPanel, shelf, verbs,

  // ── An app's own manual from its header: contents, chapters from the app and the page, a
  //    search, every word per language, and the place a chapter names marked in the app ──
  handbook,
  // ── What the app is and who it is for, and the bar's one Help button that gathers all of it ──
  introduction, helpMenu, icon, ICON_NAMES,

  // ── The fingerprint: what kind of material an item is and what it rests on (seal, barcode,
  //    trust bar, quadrant views), from the node's content profile; FINGERPRINT_SAMPLE is a real one ──
  fingerprint, FINGERPRINT_SAMPLE,

  // ── A Public Intake form and its admin list (AIMEAT.intake), the owner's outside accounts (AIMEAT.connect) ──
  intakeForm, intakeAdmin, connections,

  // ── A workflow step waiting for a person (AIMEAT.workflows), and one question to the person's own AI (AIMEAT.ai) ──
  workflowInput, aiTask, aiChat,
  // ── One markdown document (AIMEAT.md), and one decision rule with its review (AIMEAT.decide) ──
  doc, decision,

  // ── The broadcast family (the Music Television genre's parts as components) ──
  crt, countdown, crawl,

  // ── Materials and motion recipes that need a hand on the wheel (materials.css has the rest) ──
  spotlight, tilt, sheen, odometer, thumb, deal,

  // ── The nine parts the canvas found missing (ring, crew, poll, keys also mosaic blocks) ──
  ring, crew, poll, keys, dropzone, toast, palette, compare, tour,

  // ── The kit's own motion primitives (Web Animations API, no dependency, finite, reduced-motion safe) ──
  springFrames, spring, stagger, inView, scrollLink, drag, flipFrom,
  // ── The live spring (retargetable under a hand) and the parts that answer the hand: the
  //    travelling ink, the switch, the segmented control, the slider, the menus that grow from
  //    where they were opened, and the one shape that becomes the next state ──
  liveSpring, edgePair, ink,
  toggle, segmented, slider, switchMotion, rangeMotion,
  menu, contextMenu, popover, tooltip,
  island, stateButton,

  // ── The parts that ride the motion libraries: Motion (carousel, lightbox), anime.js (calendar,
  //    priceTable), Lenis (thread, checkout) — each lazy-loads its pack from this node ──
  carousel, lightbox, priceTable, thread, checkout,

  // ── The parts on the kit's own primitives (sortable, notices, facets also mosaic blocks) ──
  sortable, cart, notices, facets,

  // ── The show: the Lenis director (scenes in order, each with its motion), the anime.js show
  //    pieces, and the transitions between screens and between panels ──
  director, storyRail, parallax, readingRail,
  textReveal, drawPath, gridWave, sequence, orbit,
  morph, draggable, burst, scrub,
  layoutMove, swipeStack, micro,
  screenTransition, panelTransition, curtain, intro, setMotion,

  // ── The ambient: the one layer allowed to move at idle, its stage, the weather switch and
  //    attract mode (the look decides; the viewer's weather and Less motion always win) ──
  ambient, ambientStage, weather, attract, setWeather, weatherLevel,
  // ── The effects: still on the words, a moment on a cue, living only behind them (a post
  //    pass on the ambient layer) ──
  fx, fxPlay,

  // ── Data (form, calendar, plan and thirteen more take the app's data model as `from`, bound.js) ──
  form, calendar, plan, table, searchBar,
  // ── The small parts of one record, and what narrows a collection for every part that shows it ──
  badge, meter, facts, actionBar, checklist, filters, proposals,
  // ── A filter a person builds and keeps, records in from a file and out, a message with merge fields,
  //    rows with their sums, and speech into a text field ──
  savedFilters, conditionEditor, importer, exportRecords, composer, lineItems, dictateInto,
  // ── Many rows that a person edits as in a spreadsheet; with `from`, a kind of the data model ──
  sheetGrid,

  // ── Designed states ──
  emptyState, skeleton,

  // ── The moments: a stop, a proposal the person decides on, a hand-off to their own AI; and
  //    the caller that finds out which stop an area of the page is at (moments.js, requires.js) ──
  ask, propose, handoff, requires,

  // ── The sideways strip says so: every kit scroller is stamped with which side has more, and
  //    an app's own scroller joins with data-ak-scroll-edge or this call ──
  scrollEdge,

  // ── The DEFAULT motion: the engine the components already run on. An app calls none of it;
  //    these are here so a component built outside the kit can join the same behaviour ──
  settle, keyedRows, viewSwap, motionOff, setMotionDefaults,

  // ── The customisation model: what a component's parts, slots, variants and tokens ARE, read
  //    out of its own source, so an AI builder asks the kit instead of guessing ──
  parts: PARTS,

  // ── Theme, i18n, helpers ──
  injectStyle, i18n, el, append, $, $$, clear, uid, busy, whileBusy, guardButtons,
  reducedMotion, enter, kinetic, countUp, attention,

  // ── Scenic props (the genre stagecraft) ──
  flapify, ransom, vu, typeout, dealIn,
};

attach('atelier', atelier);
