/**
 * @file src/services/builder/atelier-data-model.ts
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
 *   The block's shape is checked by services/app/data-model.ts; the example here is read by it in
 *   test/unit/atelier-data-model-prompt.test.ts, so the two cannot part.
 * @structure ATELIER_MODEL_EXAMPLE · ATELIER_DATA_MODEL_SECTION · ATELIER_DATA_MODEL_LINE (in "Data, in
 *   short") · ATELIER_RECORD_COMPONENTS (the catalogue's entries)
 * @usage body += ATELIER_DATA_MODEL_SECTION;   // part `patterns` (atelier-layers.ts)
 * @version-history
 *   v1.1.0 — 2026-12-25 — `when` of a field.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */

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
];

/** The block of the example, which the unit test gives to the node's own check. */
export const ATELIER_MODEL_EXAMPLE = `{ "app": "lent-items",
  "what": "Things the owner has lent to others",
  "usedFor": "The owner sees who has a thing and when it is due back",
  "kinds": {
    "loan": { "label": { "en": "Loan", "fi": "Laina" }, "store": "mine", "title": "thing", "personal": true, "domains": [],
      "why": { "en": "Each person keeps their own loans, so that nobody else sees them", "fi": "Jokainen säilyttää omat lainansa, joten muut eivät näe niitä" },
      "fields": {
        "thing": { "type": "text", "label": { "en": "Thing", "fi": "Tavara" }, "required": true },
        "who": { "type": "text", "label": { "en": "Borrower", "fi": "Lainaaja" }, "required": true },
        "due": { "type": "date", "label": { "en": "Due back", "fi": "Palautuspäivä" } },
        "state": { "type": "choice", "label": { "en": "State", "fi": "Tila" }, "readonly": true,
          "options": { "out": { "en": "Lent", "fi": "Lainassa" }, "back": { "en": "Returned", "fi": "Palautettu" } } }
      } } } }`;

export const ATELIER_DATA_MODEL_SECTION = '## The data model comes before the code\n\n'
  + 'Write down what the app keeps BEFORE you write a screen, as one block in the page\'s head. The components below read it, '
  + 'so they fetch, store, check, label and follow the records without any code of yours, and the node writes the app\'s data map from it at the first publish.\n\n'
  + '```html\n<script type="application/json" id="aimeat-model">\n' + ATELIER_MODEL_EXAMPLE + '\n</script>\n```\n\n'
  + '- **A kind is one sort of record**, and the answers of the data map questions decide its `store`: `mine` (each person their own), '
  + '`team` (one set in a workspace the members share; load aimeat-organism.js, and `AIMEAT.atelier.workspacePicker(Object.assign({ target: box }, model.workspace()))` lets the person choose or make the workspace), '
  + '`public` (everybody reads all, each person changes their own) or `app` (your own extension keeps the records, because a rule must hold for everyone). `why` is one sentence on that choice; the owner reads it on the app\'s page, so write it in every language of the app.\n'
  + '- **A field has a type**, and the type decides its control, its format and its check: `text`, `longtext`, `number`, `money` (with `currency`), `date`, `datetime`, `yesno`, `choice` (with `options`), '
  + '`person`, `picture` (load aimeat-storage.js), `email`, `url`, `phone`, `list`, `ref` (with `to`, another kind; it is shown by that record\'s name and asked as a choice of them). `required` and `readonly` (only code or an action sets it) are the two flags. '
  + '**A field that applies only sometimes** says `"when": { "state": "back" }`: the value of another field, a list of values, or `true` for filled in. The forms then show it only while that holds, ask it only then even when it is `required`, and store it empty otherwise, so write no code that shows and hides fields. '
  + 'Every record has an `id`; do not declare one. A label is one text, or one per language.\n'
  + '- **`personal`** says whether the records are about people, and `domains` which regulated area they are in (`employment`, `health`, `children`, or `[]`).\n\n'
  + '**The page then has almost no code:**\n\n'
  + '```js\nvar model = AIMEAT.data.model();\n'
  + 'AIMEAT.atelier.records({ target: open, from: model.loan, where: function (l) { return l.state !== \'back\'; }, sort: \'due\',\n'
  + '  add: { values: { state: \'out\' } }, onPick: \'open\', fields: { title: \'thing\', person: \'who\', end: \'due\' },\n'
  + '  actions: [{ id: \'back\', label: t(\'returned\'), set: { state: \'back\' } }, \'edit\', \'remove\'] });\n```\n\n'
  + 'That is the list with its days counted, the form that adds and changes a loan, the record view, the deletion that asks first, Undo, the loading, empty, failed and signed-out states, and live updates (load aimeat-live.js). '
  + '`AIMEAT.atelier.form({ target: box, from: model.loan, fields: [\'thing\', \'due\'] })` puts the form on the page instead of in a dialog.\n\n'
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
  + 'The dialog, the button, the refusal at the field and the closing are there; with `set` in place of `run` the answers are stored with it. `title`, `text` (a line above the form) and `fields` take a function of the record too. '
  + '**Write what can be done with a record as one such list**, each with its `when`, and give that list to the rows and to the record\'s own page: `records({ from: model.loan, actions: steps })` and `detail({ target: box, from: model.loan, id: id, actions: steps })`.\n'
  + '- **A button that stands on no row** (ask for these days, add a thing with what the server must decide) asks with `AIMEAT.atelier.formDialog({ title: t(\'askTitle\'), text: item.name, from: model.loan, fields: [...], submitLabel: t(\'ask\'), done: t(\'asked\'), run: function (values) { return call(\'ask\', values); } })`. '
  + 'The dialog, the refusal at its field, the reading again, the closing and the word that it is done are there; put no dialog of your own around `form`. Without a record at hand it works without `from` too, and it answers a promise: what `run` gave, or null when the person closed it.\n'
  + '- **What a form of a kind asks is stated once**, beside its rule: `model.loan.form([\'item\', \'who\', { name: \'start\', to: \'due\', min: \'today\', taken: function (l, values) { return l.item === values.item && l.state !== \'back\'; } }])`. Every form that adds or changes a loan then asks that; without it a form asks every field that is not `readonly`. The third field there is two dates as one choice of days: it draws the month with the days of those records struck through, and two presses choose the first and the last day. '
  + 'Without a model it is `form({ fields: [{ name: \'days\', type: \'days\', label: …, taken: [{ from, to }] }] })`, whose value is `2026-12-27/2026-12-29`.\n'
  + '- **Make a component of your own when none of these fits the job**, and say in the build notes which one you tried and what it could not do. How it looks is not a reason: change `layout`, a token, a `look` or a slot. A component of your own still takes its records from `model.<kind>`.\n\n'
  + '**These parts have no look of their own.** They wear the page they stand in: on the level `fine` fork the genre first, as this document begins, set its `--ak-*` bridge, and draw them inside its page. A ready part is no reason to propose or settle for the shell\'s plain look.\n\n'
  + '**When a field changes, change the block first.** Every draft write answers `data_model`: the changes, the components and code lines each one reaches (`reaches`), and `problems` such as a place that asks for a field the kind no longer has. '
  + 'Fix those lines, then go on. A field with a new name says `"was": "<old name>"` and keeps the stored values. A text that becomes a kind of its own is `"type": "ref", "to": "item", "was": "thing"` with `model.loan.link(\'item\', { category: \'other\' })` at the start: every old name gets its record, names that differ only in capitals or spaces share one, no `rule` is asked, and nothing is asked of the person, so write no joining or copying of your own. The person sees the same on the app\'s structure page. '
  + 'A published app without the block works as before; give it one when you next change its data, with the names its records already have.\n\n';

/** The pointer in "Data, in short", which every build reads. */
export const ATELIER_DATA_MODEL_LINE = '**First the data model.** Declare what the app keeps in the `aimeat-model` block before you write a screen (part `patterns`, "The data model comes before the code"): '
  + '`AIMEAT.data.model()` then reads, stores and follows the records, `records`, `form` and `detail` draw them from it, and the publish writes the data map. Write reading and saving by hand only for what the block cannot say, as below.\n\n';
