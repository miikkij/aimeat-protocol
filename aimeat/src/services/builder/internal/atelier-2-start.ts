/**
 * @file src/services/builder/internal/atelier-2-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Part `start` of the Atelier 2 specification: the only text a builder reads before the app is
 *   open. It gives the order of the work, what the platform already does, the words of the data model, when
 *   server code is needed, and how the app is finished.
 *
 *   WHY IT IS SHORT. Three builders in a row (2026-12-27) read about a million characters before their own code,
 *   had their conversation summarised several times, and then wrote pages, saving and a server extension by hand.
 *   Every part of the first specification said "REQUIRED before any code". Here one part does, and the rest is
 *   looked up when a step needs it. test/unit/atelier-2-prompt.test.ts holds the size.
 *
 *   The starting page it names is data/app-templates/shell-records.ts.
 * @structure ATELIER_2_START
 * @usage ATELIER_2_START.replaceAll(SLOT, token)   // atelier-2-prompt.ts
 * @version-history
 *   v1.1.0 — 2026-12-28 — What a person decided only a person opens again and the earlier decision stays, a step may
 *     wait for one named person, and finished records have a list of their own.
 *   v1.0.0 — 2026-12-28 — Initial, from the data model part that stood in the first specification for a day.
 */

const PAGES_EXAMPLE = `AIMEAT.atelier.modelApp({
  title: 'Shared Projects', mark: 'people', projects: 'project',
  pages: {
    task: { board: 'first', list: { sort: 'due' } },                 // change a page: what kanban(), listDetail() and filters() take
    rule: { above: function (host, ctx) { drawHowTo(host); } },      // add a part of your own above or below
    people: false,                                                   // leave a page out
    report: { label: { en: 'Report', fi: 'Raportti' }, icon: 'chart', draw: function (host, ctx) {   // a page of your own, from the same records
      return AIMEAT.atelier.chart({ target: host, from: ctx.model.task, by: 'maker' });
    } },
  },
});`;

/** `{{TOKEN}}` and `{{IDS}}` are filled in by atelier-2-prompt.ts. */
export const ATELIER_2_START = `# Build an app that keeps records: Atelier 2

A new app that keeps records is **a data model and one call**. The model says what the app keeps, who sees it and the steps of the work. \`AIMEAT.atelier.modelApp()\` makes the whole app from it. You write code only for what is left, and that is usually little.

This is the whole text you read before the app is open. The rest is looked up when a step needs it. If your conversation is summarised, keep the five steps below.

## The order of the work

1. **Copy the working app**: \`aimeat_app_draft_seed { filename, template: "shell-records" }\`, or save \`GET /v1/app-templates/shell-records?format=raw\` as your file. It is a complete app for a group's projects: many projects, people and AIs in the same one, tasks, questions, rules. The app has one English name, the same in every language; its motto and everything else is in each language.
2. **Make its data model the owner's.** Go through what the owner asked, line by line, and give each line a place in the \`aimeat-model\` block: a kind, a field, a step, a named state, a tool. Keep what fits, change what does not, and take out the rest. An app without projects leaves out \`projects\` and the kind it names.
3. **Publish it and open it** before you write anything more: \`aimeat_app_publish\` with \`spec_token: {{TOKEN}}\`. Look at every page, also at 390 pixels, and compare it with what the owner asked, line by line. From then on look at each change as a draft: \`aimeat_app_draft_save\` answers a \`preview_url\`, and the published app stays as it is until you are ready.
4. **Write only what is still missing**, as an entry of \`pages\`. First look up whether a component does it: \`aimeat_handbook_get { tier: "build-app-atelier-2/kit" }\`.
5. **Give it its look, and finish**: "The look" and "Finishing" below.

In your first message give the owner the page of the build: \`aimeat_app_manage { action: "structure_set", filename, name, purpose }\` answers \`page_url\`, where they follow the work and pick a look by seeing it. Go on without waiting for them.

Ask the owner only what you cannot decide from their words, in one message, and go on with your best choice when they do not answer. Do not stop to have the data model approved: the owner judges an open app, not a plan.

Do not copy another app on this node as your start. Most of them were made before this way existed, by hand.

## What you get, and therefore never write

- **The frame**: a coloured bar with the app's mark, name and motto (at most 35 characters in each language, or a tablet cuts it), the side menu in groups, sign-in, languages, light and dark, a Help button with an introduction and a tour of the pages, and an address for every page and record. The introduction and the tour come from the model (\`what\`, \`usedFor\`, \`why\`); give \`introduction\` or \`tour\` to write your own.
- **The pages**: an overview with figures, what waits for the person and what has happened since they were last here; a page for each kind with search, filters, the open and the finished ones in their own lists, the opened record, its form, and a board when the kind has steps.
- **Many projects** (\`projects: 'project'\`): a page of all projects with what waits in each, invitations, and "New project". Each project is one group of people with its own records, and an outsider sees nothing of it. The kind it names has one record in each project, which says what the project is. Teams, trips, customers or houses are projects too when each has its own people. Without \`projects\` the group has one shared place.
- **The people**: the page People invites, removes and shows roles, and names the AIs that have worked here.
- **The start of an AI**: the page "Start an AI" gives the text for CLAUDE.md, AGENTS.md, an AI chat, and an AI that cannot connect, with the way to bring its answer back. It is made from the model, so write no such page or text.
- **Two cannot take the same step.** Before a step is stored the record is read again, and the write holds only if nothing changed: the first one gets the task, the other is told who was first, and nothing is overwritten. This holds for people, for AIs and between them. Write no lock, no reservation and no server code for it.
- **The person's own AI and agents** use the app through \`tools\`, with the same steps and the same checks.
- Changes of others at once, Undo, a deletion that asks first, a lost connection, and the loading, empty and refused states, in every language of the app. The data map is written at the first publish.

## The data model

- **The app**: \`app\` (its short name), \`what\` (what it is, one or two sentences) and \`usedFor\` (what a person gets done with it), in each language. The introduction and the start text of an AI say them.
- **A kind** is one sort of record: \`label\`, \`plural\` (the name of its page), \`store\`, \`title\` (the field that names a record), \`why\` (one sentence for the owner on who sees it), \`personal\` and \`domains\`, \`fields\`, \`conditions\`, \`tools\`, \`writers\`. Give every text in each language of the app.
- **\`store\`**: \`team\` (the group shares one set), \`mine\` (each person their own), \`public\` (everybody reads, each changes their own), \`app\` (your extension keeps them).
- **A field**: \`type\` (\`text\`, \`longtext\`, \`markdown\`, \`number\`, \`money\`, \`date\`, \`datetime\`, \`yesno\`, \`choice\`, \`person\`, \`picture\`, \`email\`, \`url\`, \`phone\`, \`list\`, \`ref\` with \`to\`), \`label\`, \`required\`, \`default\`, and \`readonly\` ONLY for what a step or the server sets.
- **The steps of the work** stand on the \`choice\` that holds the state: \`"moves": [{ "id", "label", "from", "to", "ask", "set", "when", "by", "tone" }]\`.
  - \`"set": { "maker": "me" }\` on the step that takes a task, \`"when": { "maker": "me" }\` on the steps only that one may take, \`"set": { "maker": null }\` on the step that lets it go. \`"me"\` is the signed-in person, or the AI that calls the tool. A \`date\` field takes \`"today"\` and a \`datetime\` field \`"now"\`.
  - \`"ask": ["done", "left"]\` asks those fields on the way, so work left unfinished says what was done and what remains. \`{ "name": "left", "required": true }\` must be answered.
  - \`"by": "person"\` keeps a step from every AI (approve, decide, accept). Such a step is under "Waits for you" on the overview and on the page of all projects; one with the tone \`quiet\` or \`danger\` is only a possibility and waits for nobody.
  - **The step back out of a person's decision or approval is \`"by": "person"\` too** (open again, ask again). Without it an AI can undo what a person decided.
  - \`"for": "asked"\` on such a step names a \`person\` field: it then waits only for that person, and for everybody while the field is empty. Add the field when the owner's people ask each other. It refuses nobody.
- **An earlier decision stays readable** with a \`lines\` field that copies what a step writes over: \`"earlier": { "type": "lines", "readonly": true, "keeps": ["answer", "decider"], "fields": { "answer": …, "decider": … } }\`. \`shell-records\` has one for decisions and one for approvals. Whoever reads the record reads the earlier texts too, and they go away only with the record: keep no field there that a person may have to take back.
- **Finished records get a list of their own**, with the same search and filters, when their state has the tone \`quiet\` or \`off\`. Give that tone to every state where the work is over.
- **A state with a name** is a condition: \`"late": { "label": "Late", "tone": "err", "when": { "due": { "before": "today" }, "state": ["open", "doing"] } }\`. With the tone \`err\` or \`warn\` it is on the overview and a filter. Days are counted from \`today\` (\`today+7\`), moments from \`now\` (\`now-4h\`). A maker who has gone quiet is one too: \`shell-records\` asks at \`take\` when the next word comes, and lets another go on after that.
- **\`tools\`** of a kind: \`list\`, \`save\`, \`move\`, \`remove\`, \`propose\`. Give what people and AIs both keep up \`list\`, \`save\` and \`move\`. A kind that AIs may only suggest changes to (rules, decisions of a person) has \`list\` and \`propose\`: what they propose waits for a person.
- **\`writers\`**: \`["person", "ai", "agent"]\` on every kind an AI writes to; each record then keeps who wrote and changed it, and the overview tells what happened.
- **\`leaves\`**, beside \`kinds\`: what the app sends to another service, one row each \`{ "what", "to", "recallable" }\`. The text a person copies from "Start an AI" is added to the app's data map by itself.
- The page asks for the rights it uses in \`aimeat-scopes\`: for a group \`memory:read memory:write memory:delete organism:read organism:write organism:invite\`, for each person's own \`memory:*\` words alone, and \`organism:rows\` with \`"rows": true\` (hundreds of records and more).

More on each, and what is rarer (texts in several languages, lines inside a record, places, row tables, imports): \`build-app-atelier-2/details\`.

## Server code: only for three things

You need an extension of your own only for: a secret or an outside service; work that happens when nobody has the app open; and a rule that a member of the group must not be able to break even on purpose, or records some members must not see. Taking a task once, approving, steps, who did what and proposals are NOT among them: the model does them.

When it is one of the three, name which one in the build notes. The extension does that one thing as an action the model names, and the rest stays in the model:
\`"tools": ["list", "save", { "name": "send_order", "action": "ext:tool-shed:send", "label": "Send the order", "description": "Sends the order to the shop.", "input": { "type": "object", "properties": { "loan": { "type": "string" } } }, "given": { "loan": "id" } }]\`. The \`label\` makes its button and form on the record.

## What is special in your app

\`\`\`js
${PAGES_EXAMPLE}
\`\`\`

\`ctx\` is \`{ model, app, open(page, id), page, id }\`. A drawing function answers a handle with \`destroy()\`. A rule between records is \`ctx.model.<kind>.rule(...)\`. Your own button takes a step with \`ctx.model.<kind>.step(id, 'take', values)\`, which checks what the ready button checks; never write the state yourself. The pages the kit makes itself are \`projects\`, \`overview\`, \`ai\` and \`people\`, and \`pages\` changes them too (\`overview: { tiles, waits, above, below }\`). Reference: \`build-app-atelier-2/kit-modelApp\`.

Load only libraries this node serves (\`build-app-atelier-2/libraries\` lists them), and read one before you call it: \`build-app-atelier-2/lib-<name>\`.

## The look

The bar, the mark, the cards of the menu and the tour are the kit's, and they stay. The app's own look is its colours, its type and its shapes: set the kit's tokens in the page's \`<style>\` (\`--ak-accent\`, \`--ak-accent-2\`, \`--ak-bg\`, \`--ak-surface\`, \`--ak-ink\`, \`--ak-font-display\`, \`--ak-radius\`), for light and for dark, or take a ready one with \`look\`. Choose them from what the app is about and who uses it, not from this node's own colours. On the level \`fine\` read \`build-app-atelier-2/look\` first, and name the look in \`aimeat-register\`; when the owner cares how it looks, offer them two or three in words and let them choose while the app already works.

## Finishing

- Look at every page at 390, 700 and 1280 pixels, in light and dark, and in each language. Try each step with a second person when the app is for a group.
- Publish with \`aimeat_app_publish\` and \`spec_token: {{TOKEN}}\`. The answer names what is missing; correct it and publish again.
- An update of a published app also needs its build notes (\`build-app-atelier-2/build-notes\`), its skill bound to the app, and its description for an AI.
- Tell the owner the address, what works, and what you left out. Say it also when something they asked can be passed on purpose, such as an AI that writes past the app's steps with the general workspace tools.

## The other sections

\`aimeat_handbook_get { tier: "build-app-atelier-2/<id>" }\`, over HTTP \`GET /v1/prompts/build-app-atelier-2/sections/<id>?format=txt\`. Read one when a step needs it:

{{IDS}}
`;
