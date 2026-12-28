/**
 * @file src/services/builder/internal/atelier-data-model.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section of the Atelier specification that puts the data model before the code:
 *   what the app's `aimeat-model` block declares, how the kit's list, form and record view take a
 *   kind of it, and what a change of a field answers. With it, the catalogue entries of the three
 *   components that read the model.
 *
 *   WHY. One app was built in three sizes (2026-12-24). In each the builder wrote its own loan row,
 *   its own reading and saving and its own forms, the ready components in use went down as the app
 *   grew, and the data map was written after the publish, from finished code. So the model comes
 *   first, and the components are bound to it instead of being fed by hand.
 *
 *   The block's shape is checked by services/app-model/data-model.ts; the example here is read by it in
 *   test/unit/atelier-data-model-prompt.test.ts, so the two cannot part.
 *   Every example call is read against the example block by the same test.
 * @structure ATELIER_MODEL_EXAMPLE · ATELIER_DATA_MODEL_SECTION · ATELIER_DATA_MODEL_LINE (in "Data, in
 *   short") · ATELIER_RECORD_COMPONENTS (the catalogue's entries)
 * @usage body += ATELIER_DATA_MODEL_SECTION;   // part `components` (atelier-layers.ts)
 * @version-history
 *   v2.0.0 — 2026-12-28 — The section is "The data model in detail", looked up in part `components`; what a builder
 *     needs first (`plural`, "me", an action of the extension with a button) is atelier-model-first.ts.
 *   v1.9.0 — 2026-12-27 — The first publish is refused without the block, and no reason is accepted.
 *   v1.8.0 — 2026-12-27 — ADDITIVE: a new app that keeps data without the block, or a reason, is refused at its second publish.
 *   v1.6.2 — 2026-12-26 — A poll in a `public` kind: one id for everybody, one answer each.
 *   v1.7.0 — 2026-12-26 — Texts in several languages, lines and objects inside a record, several choices, times and
 *     months, places beside the main workspace, a memory key per record, and tools of the app's own extension.
 *   v1.6.1 — 2026-12-26 — `onChange` and `layout` of lineItems in the catalogue.
 *   v1.6.0 — 2026-12-25 — What a large app needs: fields and choices its settings add, a save that is told what
 *     changed, a refusal that asks, files in and out, messages, line items, built filters and dictation.
 *   v1.5.0 — 2026-12-25 — `tools` of a kind: what a chat AI or an agent may do with its records, with no extension.
 *     `default` with its meaning, long lists (`page`), a choice among many and `rowActions`.
 *   v1.4.0 — 2026-12-25 — A team kind in a row table (`rows`), in a space the workspace already has (`space`)
 *     and as the workspace's documents (`documents`), and one the app's server code saves.
 *   v1.3.0 — 2026-12-25 — The chosen record the views share, who wrote a record (`writers`), what an AI proposes
 *     (`proposals`), and which states the components draw by themselves.
 *   v1.2.0 — 2026-12-25 — The conditions and the steps of a kind, and the views that read the block: figures,
 *     charts, filters, the board, the week, the map, the queue and the small parts of one record.
 *   v1.1.0 — 2026-12-25 — `when` of a field.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */

/** The first entry of the catalogue: the whole app. */
export const ATELIER_MODEL_APP_COMPONENT: { id: string; summary: string; example: string } = {
  id: 'modelApp',
  summary: 'THE WHOLE APP FROM ITS DATA MODEL, and where an app that keeps records starts: the frame, the sign-in, the choice of the shared workspace, an overview, a page for each kind (search, filters, list, opened record, form, board) and the people. `pages` changes a page, leaves one out or adds one of your own. Call the components below by themselves for what is inside such a page.',
  example: "AIMEAT.atelier.modelApp({ title: 'Tool Shed', mark: 'box', pages: { fault: { above: function (host, ctx) { drawTips(host); } }, people: false } });",
};

/** The catalogue entries of the components that read the data model, beside `list` and `form`. */
export const ATELIER_RECORD_COMPONENTS: ReadonlyArray<{ id: string; summary: string; example: string }> = [
  {
    id: 'records',
    summary: 'THE APP\'S OWN RECORDS WITH THEIR ACTIONS: a loan and "Returned", a booking and "Cancel". Use it wherever a row has a button, a day that can pass, a person or a picture; `list` is for rows that only open. `from` takes a kind of the data model and then it reads, stores, follows, adds, edits, deletes and undoes by itself. The same call draws `layout: \'rows\' | \'cards\' | \'timeline\' | \'table\'`, and `look` or its tokens change how it looks.',
    example: "AIMEAT.atelier.records({ target: a.main, from: model.loan, where: function (l) { return l.state !== 'back'; }, sort: 'due', add: true, onPick: 'open', fields: { title: 'thing', person: 'who', end: 'due' }, actions: [{ id: 'back', label: 'Returned', set: { state: 'back' } }, 'edit', 'remove'] });",
  },
  {
    id: 'detail',
    summary: 'One record of the data model with every field that has a value, its picture and its actions. `openRecord(model.loan, rec)` is the same in a dialog, and `onPick: \'open\'` of records opens it. `editRecord(model.loan, rec)` opens the form of one record, `editRecord(model.loan, null)` that of a new one. `formDialog({ title, fields, run })` asks what a step of the app\'s own needs and runs it.',
    example: "AIMEAT.atelier.detail({ target: a.main, from: model.loan, id: id, actions: ['edit', 'remove'] });",
  },
  {
    id: 'filters',
    summary: 'Search, filters and order over a kind of the data model. The choices, their counts and the menus come from the fields and the records; what the person picks narrows the shared `view()`, so the rows, the figures, the chart and the board under it change together. Write no filtering of your own.',
    example: "var seen = model.loan.view(); AIMEAT.atelier.filters({ target: a.main, from: seen, fields: ['state', 'who'], conditions: ['late'], sort: ['due', 'thing'] });",
  },
  {
    id: 'checklist',
    summary: 'Things ticked off one by one, with how many are done. A press on the box stores it at once, and a second press takes it back.',
    example: "AIMEAT.atelier.checklist({ target: a.main, from: model.chore, title: 'This week', fields: { done: 'done', sub: 'who' }, sort: 'due', add: true });",
  },
  {
    id: 'meter',
    summary: 'How much of a limit is used, as a bar and in words ("420 € / 500 €"): a budget, places taken, a share done.',
    example: "AIMEAT.atelier.meter({ target: a.main, label: 'Budget', from: model.cost, sum: 'price', of: 5000, limit: true });",
  },
  {
    id: 'badge',
    summary: 'A status in one word with its tone. With `from` and `id` it says what the model says of that record; a badge in a row of `records` is its `state` place and needs no call.',
    example: "AIMEAT.atelier.badge({ target: head, from: model.loan, id: id, show: ['late', 'state'] });",
  },
  {
    id: 'facts',
    summary: 'Names and values under each other: the fields of one record that hold something, or lines of your own as `items`.',
    example: "AIMEAT.atelier.facts({ target: box, from: model.loan, id: id, fields: ['who', 'due'] });",
  },
  {
    id: 'proposals',
    summary: 'What an AI or an agent proposes, for the person to accept, correct or reject, one by one or several at once. Use it whenever an AI reads, extracts, imports or suggests records: `model.loan.propose(list, { by: \'ai\', source: file.name })` stores them apart from every list and sum, and they become records when the person accepts them. It stands on the page only while something waits. The kind says `"writers": ["person", "ai"]`.',
    example: "AIMEAT.atelier.proposals({ target: a.main, from: model.loan });",
  },
  {
    id: 'actionBar',
    summary: 'The buttons of one record in a row, with their question, their waiting, their refusal and Undo.',
    example: "AIMEAT.atelier.actionBar({ target: box, from: model.loan, id: id, actions: ['moves', 'edit', 'remove'] });",
  },
  {
    id: 'importer',
    summary: 'Records in from CSV, Excel, JSON, contact cards or pasted rows: the person joins the columns to the fields, sees what is added, changed, skipped and wrong before anything is stored, and can undo it. `exportRecords({ from: seen, format: \'csv\' })` hands the same records out as CSV, JSON or contact cards.',
    example: "AIMEAT.atelier.importer({ target: a.main, kinds: [{ from: model.person, key: 'email', make: ['company'], aliases: { email: ['E-mail address'] } }] });",
  },
  {
    id: 'savedFilters',
    summary: 'Filters a person builds and keeps ("value over 1000 and no answer in 30 days"), as one menu button beside `filters`; the one in use narrows the shared `view()`. `conditionEditor` is the same rows of conditions alone, for a rule or an automation, with the value as plain JSON.',
    example: "AIMEAT.atelier.savedFilters({ target: a.main, from: seen });",
  },
  {
    id: 'composer',
    summary: 'A message with merge fields, templates, links and a preview for each recipient, which names who lacks a value. `copy` and `mail` are ready actions, and one of your own sends it.',
    example: "AIMEAT.atelier.composer({ target: a.main, recipients: model.person, valuesOf: function (p) { return { name: p.name }; }, merge: [{ name: 'name', label: 'Name' }], templates: model.template, actions: ['copy', { id: 'send', label: 'Send', tone: 'main', run: send }] });",
  },
  {
    id: 'lineItems',
    summary: 'The rows inside one record, saved together: the lines of a quote or an invoice with their sums, the steps of a recipe. A column with `value` is calculated, and `products` fills a row from another kind. `onChange: function (value, row)` of a column answers the other cells it changes, such as the price of the chosen product, and `layout: \'cards\'` draws each row as a block, for a row of many fields.',
    example: "AIMEAT.atelier.lineItems({ target: a.main, items: quote.lines, columns: [{ name: 'what', label: 'What', type: 'text', required: true }, { name: 'n', label: 'Quantity', type: 'number' }, { name: 'price', label: 'Price', type: 'money', currency: 'EUR' }, { name: 'sum', label: 'Total', type: 'money', currency: 'EUR', value: function (r) { return r.n * r.price; } }], onSave: function (rows) { return model.quote.save({ id: quote.id, lines: rows }); } });",
  },
  {
    id: 'sheetGrid',
    summary: 'Many rows that the person edits as in a spreadsheet: a budget, a price list, an inventory. Paste from Excel, copy, fill, Undo, search, headings with sums, and cards on a phone. `from` alone makes a row of each record; `from`, `id` and `list` edit the lines of one record. Each finished change is stored, and a refused row stays marked with the reason.',
    example: "AIMEAT.atelier.sheetGrid({ target: a.main, from: model.item, label: 'Price list', columns: [{ name: 'name', width: 220 }, 'group', { name: 'price', sum: true }], groupBy: 'group', totals: true });",
  },
];

/** The block of the example, which the unit test gives to the node's own check. */
export const ATELIER_MODEL_EXAMPLE = `{ "app": "lent-items",
  "what": "Things the owner has lent to others",
  "usedFor": "The owner sees who has a thing and when it is due back",
  "kinds": {
    "loan": { "label": { "en": "Loan", "fi": "Laina" }, "store": "mine", "title": "thing", "personal": true, "domains": [],
      "why": { "en": "Each person keeps their own loans, so that nobody else sees them", "fi": "Jokainen säilyttää omat lainansa, joten muut eivät näe niitä" },
      "conditions": { "late": { "label": { "en": "Late", "fi": "Myöhässä" }, "tone": "err", "when": { "state": "out", "due": { "before": "today" } } } },
      "fields": {
        "thing": { "type": "text", "label": { "en": "Thing", "fi": "Tavara" }, "required": true },
        "who": { "type": "text", "label": { "en": "Borrower", "fi": "Lainaaja" }, "required": true },
        "due": { "type": "date", "label": { "en": "Due back", "fi": "Palautuspäivä" } },
        "state": { "type": "choice", "label": { "en": "State", "fi": "Tila" }, "readonly": true,
          "options": { "out": { "en": "Lent", "fi": "Lainassa" }, "back": { "label": { "en": "Returned", "fi": "Palautettu" }, "tone": "ok" } },
          "moves": [{ "id": "back", "label": { "en": "Returned", "fi": "Palautettu" }, "from": "out", "to": "back" }] }
      } } } }`;

export const ATELIER_DATA_MODEL_SECTION = '## The data model in detail: look up what you need\n\n'
  + 'Part `model` says what to start from. This is the whole of the block and of the components that read it, for the moment you need one of them. The components below read the block, '
  + 'so they fetch, store, check, label and follow the records without any code of yours, and the node writes the app\'s data map from it at the first publish.\n\n'
  + '```html\n<script type="application/json" id="aimeat-model">\n' + ATELIER_MODEL_EXAMPLE + '\n</script>\n```\n\n'
  + '- **A kind is one sort of record**, and the answers of the data map questions decide its `store`: `mine` (each person their own), '
  + '`team` (one set in a workspace the members share; load aimeat-organism.js, and `AIMEAT.atelier.workspacePicker(Object.assign({ target: box }, model.workspace()))` lets the person choose or make the workspace), '
  + '`public` (everybody reads all, each person changes their own; in a poll all save under one id, such as `poll1`: one answer each, and `_givenId` holds that id) or `app` (your own extension keeps the records, because a member must not be able to break a rule even on purpose; two people pressing the same step need no extension). `why` is one sentence on that choice; the owner reads it on the app\'s page, so write it in every language of the app.\n'
  + '- **What a group already has in a workspace, and what it gathers in large numbers**, is a `team` kind too, and the components, the rules and the figures are the same for all of it:\n'
  + '  - `"rows": true` keeps the records in a row table: customers, deals, activities, readings, a log, anything that may pass some hundreds of records. The table is read once and after that only what changed. Without `rows` each record keeps its earlier versions, which suits the few that people write with care. '
  + '`"rows": { "by": ["state", "who"], "at": "day", "days": 90 }` also names at most three fields that an agent can search by, the date field that says when a record happened, and how many last days the app reads. Load aimeat-rows.js and add `organism:rows` to `aimeat-scopes`.\n'
  + '  - `"documents": true` is the workspace\'s documents, which people also write in AIMEAT Pages: a kind with the fields `title` (`text`) and `markdown` (`markdown`), and others of your own. A `markdown` field is asked as a long text and drawn as headings, lists and links (load aimeat-markdown.js).\n'
  + '  - `"space": "crm.rows.contact"` is the name or namespace of a space the workspace already has, so two apps can show the same records. Give the fields the names the stored records have; money they keep as `{ "minor": 2400000, "currency": "EUR" }` is a `money` field with `"minor": true`, and you read and give plain numbers. A row table that another app made opens to this one when an admin of the organism adds `owner/file.html` to the `apps` of that space in the workspace\'s manifest.\n'
  + '  - **People read it in the workspace, and your extension decides what may be saved**: `AIMEAT.data.model({ stores: { deal: { save: function (rec, isNew) { return call(\'save\', { deal: rec }); }, remove: function (rec) { return call(\'remove\', { id: rec.id }); } } } })`. Its refusals stand at their fields as with `"store": "app"`.\n'
  + '- **More than one group of readers needs more than one workspace**: `"places": { "adults": { "label": "The adults", "kind": "family-adults" } }` in the block and `"place": "adults"` in the `team` kind. `"choose": true` lets the person pick it, `"many": true` reads every workspace of the kind together. While `model.places.adults.state` is not `ready`, the kind is empty and refuses a save; `model.workspace(\'adults\')` is for `workspacePicker`.\n'
  + '- **`"key": "budget.plans.<id>"` on a `mine` kind** is one memory record per thing, and a save over one that changed is refused. Deleting needs `memory:delete`.\n'
  + '- **Before the press**: `await model.event.mayWrite()` and `model.event.mayRemove(rec)` say what this person may do in the workspace.\n'
  + '- **A field has a type**, and the type decides its control, its format and its check: `text`, `longtext`, `markdown`, `number`, `money` (with `currency`), `date`, `datetime`, `yesno`, `choice` (with `options`), '
  + '`person`, `picture` (load aimeat-storage.js), `email`, `url`, `phone`, `list`, `ref` (with `to`, another kind; it is shown by that record\'s name and asked as a choice of them). `required` and `readonly` (only code or an action sets it) are the two flags. '
  + '**A field that applies only sometimes** says `"when": { "state": "back" }`: the value of another field, a list of values, or `true` for filled in. The forms then show it only while that holds, ask it only then even when it is `required`, and store it empty otherwise, so write no code that shows and hides fields. '
  + 'Every record has an `id`; do not declare one. A label is one text, or one per language.\n'
  + '- **A text in several languages is one field**: `"name": { "type": "text", "label": "Name", "languages": ["fi", "en"] }`. The page\'s language is shown, searched and asked first.\n'
  + '- **What belongs to one record alone is inside it**: `lines` is a list, `"events": { "type": "lines", "label": "Events", "title": "title", "fields": { … } }`, and `object` one group of values (`\'cash.amount\'` names one of them). Rows that are listed or counted by themselves are a kind of their own.\n'
  + '- **Several values and times**: `"many": true` on a choice keeps a list, `"numbers": true` numbers. There are `time`, `month` and `monthday`; `localtime` is a day and time on the clock of the `zone` field it names (`"zone": "tz"`), or a day while the `yesno` field in `"allDay"` is on (`"dayAfter": true` for an end stored as the next day).\n'
  + '- **A state that has a name** (late, waiting, full) is said once, in the kind: `"conditions": { "late": { "label": "Late", "tone": "err", "when": { "state": "out", "due": { "before": "today" } } } }`. Every component then takes it by that name: `where: \'late\'`, `where: \'!late\'` for the others, `state: [\'late\', \'state\']` for a badge that shows the first that applies, a filter, a figure, a notice. In `when` a field has a value, a list of values, `true` or `false` for filled in or empty, `{ "before": "today" }` or `after` a day (`today`, `today+7`, `now`, `now-4h`, a date), `under`, `over`, `min` or `max` a number or `{ "field": "limit" }` of the same record, or `{ "not": "back" }`. One that reads another kind is code: `model.item.condition(\'lent\', { label: t(\'lent\'), when: function (i) { return isLent(i); } })`.\n'
  + '- **The steps of a choice** stand beside its options: `"moves": [{ "id": "back", "label": "Returned", "from": "out", "to": "back", "ask": ["note"], "set": { "returned": "today" } }]`. The action `\'moves\'` is then the right buttons on every record, the board lets a card go only there, and the stages follow. `ask` names fields asked on the way, `set` stores what else the step changes, `tone` is `main`, `quiet` or `danger`, `"by": "person"` keeps the step from the AI tools, and `{ "name": "note", "required": true }` in `ask` must be answered. Page code takes a step with `model.loan.step(id, \'back\', { note: text })`. An option may be `{ "label": "Cancelled", "tone": "quiet", "off": true }`: `tone` (`ok`, `warn`, `err`, `accent`, `quiet`) colours it everywhere, and `off` marks an end outside the way.\n'
  + '- **What a new record holds when nobody says otherwise** is the field\'s `"default"`: `"state": { "type": "choice", "default": "out", … }`, `"default": "today"` for a date. Forms, code and tools all follow it, so give it to every required `readonly` field.\n'
  + '- **`personal`** says whether the records are about people, and `domains` which regulated area they are in (`employment`, `health`, `children`, or `[]`).\n\n'
  + '**The page then has almost no code:**\n\n'
  + '```js\nvar model = AIMEAT.data.model();\n'
  + 'AIMEAT.atelier.records({ target: open, from: model.loan, where: function (l) { return l.state !== \'back\'; }, sort: \'due\',\n'
  + '  add: { values: { state: \'out\' } }, onPick: \'open\', fields: { title: \'thing\', person: \'who\', end: \'due\' },\n'
  + '  actions: [{ id: \'back\', label: t(\'returned\'), set: { state: \'back\' } }, \'edit\', \'remove\'] });\n```\n\n'
  + 'That is the list with its days counted, the form that adds and changes a loan, the record view, the deletion that asks first, Undo, the loading, empty, failed and signed-out states, and live updates (load aimeat-live.js). '
  + '`AIMEAT.atelier.form({ target: box, from: model.loan, fields: [\'thing\', \'due\'] })` puts the form on the page instead of in a dialog.\n\n'
  + '**Every other view reads the same block.** Give a component `from` and name fields; write no counting, summing, grouping, filtering, sorting or drawing again of your own:\n'
  + '\n'
  + '```js\n'
  + 'var seen = model.loan.view();      // one narrowed set, shared by all that take it\n'
  + 'AIMEAT.atelier.filters({ target: top, from: seen, fields: [\'state\', \'who\'], conditions: [\'late\'], sort: [\'due\', \'thing\'] });\n'
  + 'AIMEAT.atelier.statRow({ target: top, from: seen, tiles: [{ where: \'late\' }, { label: t(\'out\'), where: { state: \'out\' }, of: true }] });\n'
  + 'AIMEAT.atelier.chart({ target: top, title: t(\'byPerson\'), from: seen, by: \'who\', split: \'state\' });\n'
  + 'AIMEAT.atelier.queue({ target: now, from: model.loan, where: \'late\', actions: [\'moves\'], onPick: \'open\' });\n'
  + 'AIMEAT.atelier.kanban({ target: board, from: seen, by: \'state\', fields: { sub: \'who\', badge: \'late\' }, add: true });\n'
  + '```\n'
  + '\n'
  + '- **How it stands**: `statRow` tiles count the records of `where`, or take `sum`, `avg`, `least` or `most` of a field, `of` a limit, and `over: \'day\'` for this month against the last one (`rise: \'bad\'` when growth is bad news, as with costs); a tile may have a `from` of its own. `chart` groups `by` a field, by time with `step: \'month\'` and `last: 6`, in series with `split` or `series`; `kind` is `bar`, `line`, `area`, `donut`, `funnel`, `treemap`, `calendar` or `scatter`. For a budget or a forecast `chart` also takes `series` from several kinds, stacks, `marks` of events, `caption` and `table: true`. `statusBand` says it in a sentence, `callout` stands only while a record meets its `where`, `meter` is a share of a limit.\n'
  + '- **What waits for the person**: `queue` and `notices` take one kind or a list, `from: [{ from: model.loan, where: \'late\', actions: [\'moves\'] }, …]`.\n'
  + '- **One record**: `listDetail` puts the list and the opened record side by side, with `related: [{ from: model.loan, by: \'item\', title: t(\'loans\') }]` for the records that point at it; `detail`, `facts`, `badge`, `actionBar` and `steps` (where it is on its way) take `from` and `id`.\n'
  + '- **What the person chooses is shared too**: give the views one `view()` and `onPick: \'select\'`, and a press in the rows, the map, the calendar, the week, the board or the diagram marks the same record in all of them. A `detail`, `facts`, `actionBar` or `steps` with `from: seen` and no `id` shows the chosen one, and `listDetail` opens it. In code it is `seen.selected` and `seen.select(rec)`.\n'
  + '- **Many at once**: `bulk: true` on `records` lets the person choose several and act on all of them. `layout: \'table\'` is the table, and `rowActions: [\'back\']` names the few actions a narrow row shows; the opened record has all. `checklist` ticks off a `yesno` field.\n'
  + '- **Long lists need no paging of yours**: the first 100 records are drawn (30 cards of a column) with a button for the next ones, and `page: 50` or `page: false` changes that. Counts, filters and "choose all" read every record. A `ref` with more than 40 choices is found by typing.\n'
  + '- **Time and place**: `schedule` is the week by the hour, and with `by: \'room\'` a row for each room; `map` pins the records that hold `lat` and `lon` as numbers, and `add` places a new one with a press; `graph` draws the records and the refs between them, and a kind that only connects two others is `{ from: model.loan, between: [\'item\', \'who\'] }`.\n'
  + '- **In code of your own** the same answers are `model.loan.amount({ where: \'late\' })`, `model.loan.tally({ by: \'day\', step: \'month\', sum: \'price\' }).groups` and `model.loan.sign(rec)` (the word and the tone of a record). The section `kit-<name>` of this specification has every option of each.\n'
  + '\n'
  + '**When an AI or an agent writes records, the kind says so**: `"writers": ["person", "ai"]` (`person`, `ai`, `agent`). Each record then keeps who wrote it, from what source and who checked it; the rows of an AI and the opened record show it, and the action `\'check\'` marks one as checked. Declare no field for any of that.\n\n'
  + '```js\n'
  + 'await model.loan.propose(answer.loans, { by: \'ai\', source: file.name });   // what the AI read from a file, a message or a page\n'
  + 'AIMEAT.atelier.proposals({ target: top, from: model.loan });                // accept, correct, reject; gone when nothing waits\n'
  + '```\n\n'
  + '- **A proposal is in no list and no sum** until the person accepts it. One with the `id` of a record proposes a change of it, and the person sees what stands now and what would stand. Give the AI the field names and the choices of the kind; `propose` reads names of choices and of other records, amounts and days as the fields store them, leaves out what no field can hold and says so in the console. A missing required field is asked at the acceptance.\n'
  + '- **An AI\'s result that needs no check** is saved with its writer: `model.loan.save(rec, { by: \'ai\', source: \'…\' })`.\n'
  + '- **An agent that writes the records itself** puts `"origin": { "by": "agent", "who": "<its name>", "at": "<ISO time>", "source": "<from what>", "proposed": true }` beside the fields; without `proposed` it is a record at once. With `"store": "app"` your extension stores `origin` as it came and gives it back with each record.\n\n'
  + '**What a chat AI or an agent may do with the records, the kind says too**: `"tools": ["list", "save", "move", "remove", "propose"]`, or those of them that the person wants. '
  + 'Each becomes an app tool at every publish, named `loan_list`, `loan_save` and so on, with its fields, choices, steps and conditions taken from the block. Write no extension and no tool manifest for them, and name them in the bound skill. '
  + 'Give a kind that people keep up `list`, `save` and `move`; `propose` needs `writers` with `ai` or `agent`; leave `remove` out when a deletion is the person\'s own act.\n\n'
  + '- **A tool uses the rights of the one who calls it.** An agent reads and changes a person\'s private records only after that person has allowed it, and the refusal gives the address where they do. When the kind has `writers` and they name neither `agent` nor `ai`, an agent cannot change anything.\n'
  + '- **A `rule()` or a `condition()` in the page\'s code does not run for a tool.** `required`, `when`, `options`, `moves` and the block\'s own `conditions` do. A rule that must hold for everybody needs an extension (`"store": "app"`), and then the tools are its actions (platform section `app-tools`).\n'
  + '- **An action of the app\'s own extension is a tool beside those words**: `{ "name": "book", "action": "ext:calendar-booking:book", "description": "Books a free time.", "input": { "type": "object", "properties": { … } } }`, with the bare name of the extension.\n\n'
  + '**Write no state of your own.** Every component with `from` says that it loads, that there is nothing, that the person must sign in, that they have no permission, that there is no connection or that the reading failed, each in the language of the page. When the connection goes, the records stay on the page and one line says when they were read; a save without a connection says so at its button.\n\n'
  + '- **With `onPick: \'open\'` a row shows only the actions of your own**, and the opened record has all of them, `edit` and `remove` too.\n'
  + '- **Compose before you make.** One kind is usually several calls with a `where` each (open, returned, mine). For a summary, read `model.loan.items({ where, sort })` and draw again in `model.loan.on(function () { … })`; `model.loan.text(rec, \'due\')` is a field as a person reads it, `model.loan.save({ id: id, due: day })` changes one field and `model.loan.remove(id)` deletes. '
  + 'A date field takes `\'today\'` and a datetime field `\'now\'`, in `set`, in `values` and in `save`; `model.today()` is the day to compare with (`l.due < model.today()`), and everything is drawn again when a new day begins. '
  + 'Until `model.loan.state` is `ready` there is nothing to count, so say so in place of a zero. '
  + 'Any other component of the kit takes those same records as its `items` or `rows`.\n'
  + '- **A rule between records is stated once**, and every form, action and Undo obeys it, also against what another device has just stored. Never write a form or a save of your own for it:\n\n'
  + '```js\nmodel.loan.rule(function (l, by) {          // answers what is wrong, or nothing; by.before is the stored record, by.others the rest\n'
  + '  if (l.start && l.due && l.due < l.start) return { field: \'due\', message: t(\'endFirst\') };\n'
  + '  var taken = by.overlap({ same: \'item\', from: \'start\', to: \'due\', where: function (x) { return x.state !== \'back\'; } });\n'
  + '  if (taken) return { field: \'start\', message: t(\'takenBy\', { who: model.loan.text(taken, \'who\') }) };\n});\n```\n\n'
  + '  `overlap` finds the other record that holds the same thing at the same time (a double booking); a missing end is open, and `from` and `to` take a function too. The message stands at that field of the form, or on the row whose action broke the rule. A kind has one rule.\n'
  + '- **A `ref` is shown by the other record\'s name wherever you name the field**, a `title` too, so never copy that name into the record. Its form field is a choice with a button that makes a new one; in `fields` it also takes `where`: `[{ name: \'item\', where: isHome }, \'who\', \'due\']`. '
  + 'The records that point at one record are the other kind with a `where`: `records({ target: box, from: model.loan, where: function (l) { return l.item === id; }, variant: \'dense\' })`, for a history or what one person has. `remove` is offered only for a record that nothing points at, so a history keeps its names.\n'
  + '- **A place of your own that reads another kind** (where a thing is, from its loans) is a function in `fields`, with that kind in `with`: `records({ from: model.item, with: [model.loan], fields: { title: \'name\', state: whereIs } })`. '
  + 'A state that means something good or bad says so: `state: { show: whereIs, tone: function (i) { return isLate(i) ? \'err\' : isHome(i) ? \'ok\' : \'warn\'; } }` (`ok`, `warn`, `err`, `quiet`).\n'
  + '- **Days on a calendar**: `AIMEAT.atelier.calendar({ target: box, from: model.loan, fields: { title: \'item\', person: \'who\', start: \'start\', end: endOf }, tone: toneOf })` draws each record on every day it lasts, and a pressed day opens what is on it; '
  + '`AIMEAT.atelier.plan({ target: box, from: model.loan, by: \'item\', start: first, end: last })` draws a line per thing.\n'
  + '- **Records your extension keeps** (`"store": "app"`): `AIMEAT.data.model({ load: function () { return call(\'state\'); }, save: function (kind, rec, isNew) { return call(\'save\', { kind: kind, rec: rec }); }, live: \'ext:owner/name\' })`. '
  + '`load` answers `{ loan: [...], thing: [...] }`, one list per kind, once for all of them; what else it answers (who the person is, a count of notices) is `model.loaded`. What the server puts on a record beside its fields (`can: { answer: true }`, `mine`, a name it looked up) stays on it for your `when`, `where`, `fields` functions and code, so keep no copy of the answer. `refusals: { DAYS_TAKEN: { field: \'start\', message: t(\'daysTaken\') } }` gives the server\'s refusal codes the app\'s own words, and each stands at its field; `pictures: { visibility: \'members\' }` says who may see a stored picture. An action whose rule the server decides has `run: function (rec) { … }` in place of `set`. Everything is read again after a save and an action, so call no `reload()`.\n'
  + '- **An action that asks something first** takes `fields`, the model\'s own names or a field of its own with `label` and `type`: `{ id: \'agree\', label: t(\'agree\'), fields: [{ name: \'message\', label: t(\'message\'), type: \'longtext\' }], run: function (rec, values) { return call(\'agree\', { id: rec.id, message: values.message }); } }`. '
  + 'With `set` in place of `run` the answers are stored with it. `title`, `text` (a line above the form) and `fields` take a function of the record too. '
  + '**Write what can be done with a record as one such list**, each with its `when`, and give that list to the rows and to the record\'s own page: `records({ from: model.loan, actions: steps })` and `detail({ target: box, from: model.loan, id: id, actions: steps })`.\n'
  + '- **A button that stands on no row** (ask for these days, add a thing with what the server must decide) asks with `AIMEAT.atelier.formDialog({ title: t(\'askTitle\'), text: item.name, from: model.loan, fields: [...], submitLabel: t(\'ask\'), done: t(\'asked\'), run: function (values) { return call(\'ask\', values); } })`. '
  + 'Put no dialog of your own around `form`. Without a record at hand it works without `from` too, and it answers a promise: what `run` gave, or null when the person closed it.\n'
  + '- **What a form of a kind asks is stated once**, beside its rule: `model.loan.form([\'item\', \'who\', { name: \'start\', to: \'due\', min: \'today\', taken: function (l, values) { return l.item === values.item && l.state !== \'back\'; } }])`. Every form that adds or changes a loan then asks that; without it a form asks every field that is not `readonly`. The third field there is two dates as one choice of days: it draws the month with the days of those records struck through, and two presses choose the first and the last day. Without a model it is a field of the type `days`.\n'
  + '- **Make a component of your own when none of these fits the job**, and say in the build notes which one you tried and what it could not do. How it looks is not a reason: change `layout`, a token, a `look` or a slot. A component of your own still takes its records from `model.<kind>`.\n\n'
  + '**A large app needs no code of its own for these either:**\n\n'
  + '- **Fields and choices that the app\'s settings give** (pipeline stages, a team\'s own fields): the choice says `"options": "app"` in the block, and `model.deal.extend({ options: { stage: { a: { label: \'Offer\', when: { line: \'new\' } } } }, fields: { region: { type: \'text\', label: \'Region\', in: \'custom\' } } })` adds them while the app runs. `when` of an option offers it only with those values, `in` is the object of the record that holds the field, and `moves` go the same way: a step with a new id is added, one with the id of a step of the block replaces it. A later call leaves the choices it does not name, and its `fields` must hold every field you add.\n'
  + '- **A text put together from other fields**, such as a name from its two parts, is `"of": ["first", "last"]`, with `"or": "email"` for when they are empty.\n'
  + '- **A `save` of your own is told what changed**: `save(rec, isNew, about)`, where `about.patch` holds the changed fields, `about.before` the stored record and `about.move` the step of a choice, so each step can call its own server action. A refusal that needs more says `refusals: { FIELDS_MISSING: function (e) { return { message: t(\'fillThese\'), ask: e.fields }; } }`, and the person is asked those fields and the save goes on. `stores: { note: { complete: function (rec, before) { return { changedBy: me }; } } }` adds what goes with every change and leaves the saving to the workspace; `list` gives the records from a copy you keep on the device.\n'
  + '- **A row table where another app marks deleted rows** names that field: `"rows": { "gone": "deletedAt" }`. Many saves in a loop go inside `model.deal.together(function () { … })`, and the page is drawn once.\n'
  + '- **Events with hours, repeats or a time zone**: `schedule({ target: box, zone, kinds: [{ from: model.event, onPick: open, onMove: true }] })` is the week and `calendar({ target: box, zone, kinds })` the month. Repeats, the clock change, dragging and the list on a phone are in them: write none of that.\n'
  + '- **Records in and out of files** are `importer` and `exportRecords`, a written message with templates is `composer`, the rows of a quote are `lineItems`, many rows edited as in a spreadsheet are `sheetGrid`, and a filter the person builds is `savedFilters`. A long text field takes `dictate: true` in a form, for speaking in place of typing.\n'
  + '- **In an opened record**, `related` also takes `match: function (other, rec) { … }` for records with no `ref`, and `draw: function (host, rec) { … }` for a part of your own.\n\n'
  + '**These parts have no look of their own.** They wear the page they stand in: on the level `fine` fork the genre first, as this document begins, set its `--ak-*` bridge, and draw them inside its page. A ready part is no reason to propose or settle for the shell\'s plain look.\n\n'
  + '**When a field changes, change the block first.** Every draft write answers `data_model`: the changes, the components and code lines each one reaches (`reaches`), and `problems` such as a place that asks for a field the kind no longer has. '
  + 'Fix those lines, then go on. A field with a new name says `"was": "<old name>"` and keeps the stored values. A text that becomes a kind of its own is `"type": "ref", "to": "item", "was": "thing"` with `model.loan.link(\'item\', { category: \'other\' })` at the start: every old name gets its record, names that differ only in capitals or spaces share one, and nothing is asked of the person. '
  + 'A published app without the block works as before; give it one when you next change its data, with the names its records already have.\n\n';

/** The pointer in "Data, in short", which every build reads. */
export const ATELIER_DATA_MODEL_LINE = '**First the data model.** Declare what the app keeps in the `aimeat-model` block before you write a screen (part `model`, "The data model comes before the code"): '
  + '`AIMEAT.data.model()` then reads, stores and follows the records, `records`, `form` and `detail` draw them from it, and the publish writes the data map. Write reading and saving by hand only for what the block cannot say, as below. A NEW APP THAT KEEPS DATA IS NOT PUBLISHED WITHOUT THE BLOCK, not even the first time, and no written reason changes that. The records of your own extension are kinds too (`stores`), and so is one saved value.\n\n';
