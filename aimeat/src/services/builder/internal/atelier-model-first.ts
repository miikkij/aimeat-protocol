/**
 * @file src/services/builder/internal/atelier-model-first.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Part `model` of the Atelier specification: the order of the work for an app that keeps
 *   records, what the platform already does for it, and the words of the data model a builder needs to start.
 *   It is the one part that is read before any code; the details are looked up in part `components`.
 *
 *   WHY. Three builders in a row (2026-12-27) were given the rule "the data model first" and wrote the
 *   pages, the saving and a server extension by hand. The log of the third says why: every part of the
 *   specification said "REQUIRED before any code", so it read about 190 000 characters, its conversation
 *   was summarised several times, and when it wrote the page one sentence on the model was left. It also
 *   wrote its own locking, because nothing said that two people cannot take the same step. So this part
 *   is short, says the order, and says what is already done.
 *
 *   The starting page it names is data/app-templates/shell-records.ts.
 * @structure ATELIER_MODEL_FIRST_TITLE · ATELIER_MODEL_FIRST_SECTION
 * @usage body += ATELIER_MODEL_FIRST_SECTION;   // part `model` (atelier-layers.ts)
 * @version-history
 *   v1.1.0 — 2026-12-28 — What the first trial build missed: many projects, a person's own step, a needed answer,
 *     hours, `leaves`, the right to delete, the draft between publishes.
 *   v1.0.0 — 2026-12-28 — Initial.
 */

/** The heading, which the refusals and the pitfall name. */
export const ATELIER_MODEL_FIRST_TITLE = 'The data model comes before the code';

const PAGES_EXAMPLE = `AIMEAT.atelier.modelApp({
  title: 'Tool Shed', mark: 'box', look: 'clean',
  pages: {
    thing: { list: { sort: 'name' }, board: 'first' },              // change a page: what listDetail(), filters() and kanban() take
    fault: { above: function (host, ctx) { drawTips(host); } },     // add a part of your own above or below
    people: false,                                                  // leave a page out
    report: { label: t('report'), icon: 'chart', draw: function (host, ctx) {   // a page of your own, from the same records
      return AIMEAT.atelier.chart({ target: host, from: ctx.model.fault, by: 'thing' });
    } },
  },
});`;

export const ATELIER_MODEL_FIRST_SECTION = `## ${ATELIER_MODEL_FIRST_TITLE}\n\n`
  + 'An app that keeps records is a data model and ONE call. The model says what the app keeps, who sees it and the steps of the work; `AIMEAT.atelier.modelApp()` makes the app from it. You write code only for what is left. '
  + 'When your conversation is summarised, keep this order:\n\n'
  + '1. **Copy the starting page**: `aimeat_app_draft_seed { filename, template: "shell-records" }`, or save `GET /v1/app-templates/shell-records?format=raw` as your file. It is a whole working app.\n'
  + '2. **Replace its kinds with the owner\'s**, in the `aimeat-model` block: the fields, the steps, the named states, the tools. Go through the owner\'s order line by line and give each line a place in the block.\n'
  + '3. **Publish it and open it in a browser** before you write anything more. Compare it with the order, line by line. From then on look at each change as a draft: `aimeat_app_draft_save` answers a `preview_url`, and the published app stays as it is until you are ready.\n'
  + '4. **Write only what is missing**, as an entry of `pages`. First look up whether a component does it (part `components`).\n'
  + '5. **Then give it its look** (level `fine`): the app\'s own colours are the kit\'s tokens in its `<style>` (`--ak-accent` first). Then finish (part `libraries`, "Finishing"): an update of a published app needs its design record, its skill and its AI description.\n\n'
  + 'Read the other parts of this specification when a step needs them, not before step 3. A new app that keeps data is not published without the block, and an app whose model is only read (every field `readonly`, no `moves`) is refused too.\n\n'

  + '**What you get, and therefore never write:**\n\n'
  + '- The frame with its navigation, the sign-in, the language and the light; an overview with figures, what the signed-in person has begun and what is late; a page for each kind with search, filters, the list, the opened record, its form, and a board when the kind has steps; the people of the workspace; an address for every page and record.\n'
  + '- **A place the group shares.** With `"store": "team"` the first person makes the workspace, every member of the group finds the same one and may write, and a person who joined later asks for access with one press. \n'
  + '- **Many projects, lists or teams in one app** are a kind too: a `project` kind, and on the task a `ref` to it. The page of a project then shows its tasks, and every list filters by project. A workspace of its own for each is right only when different people may see each; the person then changes between them on the People page. Write no list of groups and no switch yourself.\n'
  + '- **Two people cannot take the same step.** Before a step is stored, the record is read again and the write holds only if nothing changed: the first one gets the task, the other one is told who was first, and nothing is overwritten. This holds for people, for AIs and between them. Write no lock, no reservation and no server code for it, and do not read the library to check it.\n'
  + '- **Who did it**: `"me"` in `set` and in `when` is the signed-in person, or the AI agent that calls the tool. `"set": { "maker": "me" }` on the step that takes a task, `"when": { "maker": "me" }` on the steps only that one may take, and `"set": { "maker": null }` on the step that lets it go.\n'
  + '- **What is asked on the way**: `"ask": ["done", "left"]` on a step asks those fields before it, so work that is left unfinished says what was done and what remains. `{ "name": "left", "required": true }` in the list must be answered.\n'
  + '- **A step that belongs to a person** (approve, accept, close) says `"by": "person"`: no AI tool takes it, and a save by an AI cannot jump over it.\n'
  + '- **The person\'s own AI and agents**: `"tools": ["list", "save", "move"]` on a kind makes its app tools, with the same steps and the same checks. `"writers": ["person", "ai", "agent"]` keeps who wrote each record.\n'
  + '- Changes of others at once, Undo, a deletion that asks first, a lost connection, and the loading, empty and refused states, in every language of the app. The data map is written at the first publish.\n\n'

  + '**Server code of your own is needed for three things only:** a secret or an outside service; work that happens when nobody has the app open; and a rule that a member of the group must not be able to break even on purpose, or records that some members must not see. '
  + 'Name which of the three it is in the build notes. The extension then does that one thing, as an action the model names, and the rest stays in the model: '
  + '`"tools": ["list", "save", { "name": "send_order", "action": "ext:tool-shed:send", "label": "Send the order", "description": "Sends the order to the shop.", "input": { "type": "object", "properties": { "loan": { "type": "string" } } }, "given": { "loan": "id" } }]`. '
  + 'The `label` makes its button on the record and its form; `given` says what the page fills in by itself (`id`, `organism`, `workspace` or a field), and `when` when it is offered.\n\n'

  + '**The words of the block**, enough to start; `shell-records` shows them in use:\n\n'
  + '- A kind: `label`, `plural` (the name of its page), `store`, `title` (the field that names a record), `why` (one sentence for the owner on who sees it), `personal` and `domains`, `fields`, `conditions`, `tools`, `writers`. Give every text in each language of the app.\n'
  + '- `store`: `mine` (each person their own), `team` (the group shares one set), `public` (everybody reads, each changes their own), `app` (your extension keeps them).\n'
  + '- A field: `type` (`text`, `longtext`, `markdown`, `number`, `money`, `date`, `datetime`, `yesno`, `choice`, `person`, `picture`, `email`, `url`, `phone`, `list`, `ref` with `to`), `label`, `required`, `default`, and `readonly` ONLY for what a step or the server sets.\n'
  + '- The steps of the work stand on the `choice` that holds the state: `"moves": [{ "id", "label", "from", "to", "ask", "set", "when", "by" }]`. A `person` field takes `"me"`, a `date` field `"today"` and a `datetime` field `"now"`, in `set` and in `default`. An option may be `{ "label", "tone", "off" }`.\n'
  + '- A state with a name (late, waiting for an answer) is a condition: `"late": { "label": "Late", "tone": "err", "when": { "due": { "before": "today" }, "state": ["out"] } }`. With the tone `err` or `warn` it is on the overview and a filter. Days are counted from `today` (`today+7`) and moments from `now` (`"begun": { "before": "now-4h" }`, with `m`, `h` or `d`).\n'
  + '- `leaves`, beside `kinds`: what the app sends to another service, such as an AI model, one row each `{ "what", "to", "recallable" }`; `[]` when nothing leaves. It becomes part of the data map that people read.\n'
  + '- The page asks for the rights it uses in `aimeat-scopes`: `memory:read memory:write`, for a group also `memory:delete` (Delete, and turning a proposal down) and `organism:read organism:write organism:invite`, and `organism:rows` when a kind has `"rows": true` (hundreds of records and more).\n\n'

  + '**What is special in your app** goes in `pages`:\n\n'
  + '```js\n' + PAGES_EXAMPLE + '\n```\n\n'
  + '`ctx` is `{ model, app, open(page, id), page, id }`. A rule between records is `ctx.model.<kind>.rule(...)`. Your own button takes a step with `ctx.model.<kind>.step(id, \'take\', values)`, which checks what the ready button checks; never write the state yourself. Everything `app()` takes works here too (`look`, `mark`, `motto`, `introduction`, `signInWhy`). '
  + 'Reference: `aimeat_handbook_get { tier: "build-app-atelier/kit-modelApp" }`; the model and the components in detail: part `components`.\n\n'
  + 'A page that keeps nothing, a game, or a front whose job is to look like something has no model and starts as "The Atelier track" says.\n\n';
