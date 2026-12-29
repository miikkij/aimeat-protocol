/**
 * @file src/data/library-packs/guide-openings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The opening of every AIMEAT-made library's guide, one entry per pack id: the need a
 *   person says (a line of the build specification's need table), when to use the library, when
 *   not and what does the job then, the smallest working example, and trigger words to add to the
 *   pack's own. library-packs.ts lays these over the packs when the registry is assembled, the way
 *   ./translations.ts lays a language over them; an `example` or trigger word a pack file already
 *   has stays. Each example is held to its library's real exports by
 *   test/unit/library-pack-guides.test.ts.
 * @structure GuideOpening · GUIDE_OPENINGS: pack id → opening
 * @usage import { GUIDE_OPENINGS } from './guide-openings.js';
 * @version-history
 *   2026-12-29 — aimeat-tour's opening.
 *   2026-12-20 — aimeat-datafile's and aimeat-picture's openings.
 *   v1.0.0 — 2026-12-19 — Initial: the 63 AIMEAT-made libraries, each read against its guide and its source.
 */

export interface GuideOpening {
  need: string;
  useWhen: string;
  notWhen: string;
  example?: string;
  triggers?: string[];
}

export const GUIDE_OPENINGS: Record<string, GuideOpening> = {
  'aimeat-calendar': {
    need: 'book appointments or plan a repeating schedule',
    useWhen: 'the app has events that repeat, time zones, bookings or shifts. It lists the dates of a repeating event, finds the free time between busy times, and imports and exports calendar files (ICS).',
    notWhen: 'the app shows one date or time: the browser\'s Intl formats it. This library computes only: it stores no event and reserves no slot. Keep events with aimeat-data or aimeat-organism, and print them with aimeat-print.',
    example: 'const lessons = AIMEAT.calendar.occurrences([{ id: \'yoga\', title: \'Yoga\', start: \'2026-03-23T09:00:00\', end: \'2026-03-23T10:00:00\', timeZone: \'Europe/Helsinki\', rrule: \'FREQ=WEEKLY;COUNT=6\' }], { from: \'2026-03-01T00:00:00Z\', to: \'2026-05-01T00:00:00Z\' }); // six lessons, each with its start and end',
  },
  'aimeat-print': {
    need: 'print a page or a report, or save it as a PDF',
    useWhen: 'the app prints something or lets the person save it as a PDF: a report, a table, cards or a calendar, on measured pages with headers, footers, page numbers and a preview. It also makes QR codes, for a printed label and for the screen.',
    notWhen: 'the page only shows content on screen. It makes no PDF file by itself: the person saves the PDF in the browser\'s print dialog. For a document a person edits, use aimeat-editor.',
  },
  'aimeat-auth': {
    need: 'sign in and have my own account in the app',
    useWhen: 'the app must know who uses it: it shows a sign-in button, keeps a person\'s own data, or calls the node as that person. Most other libraries of this node need it loaded first.',
    notWhen: 'the page only shows public content, or the app\'s users have no AIMEAT account: aimeat-parties registers them with an e-mail address, and aimeat-intake takes a form from a visitor. Never build a password form in an app.',
    example: 'AIMEAT.auth.mountLoginButton(\'#login\', { onSession: function (session) { showApp(session.owner); } }); // the person sees a sign-in button, and their name after they sign in',
  },
  'aimeat-data': {
    need: 'save my own notes, settings or records',
    useWhen: 'the app keeps one signed-in person\'s own data: notes, settings, a saved game, a list. Each person reads and writes their own records, and can make a record public for others to read.',
    notWhen: 'every user of the app shares the content (aimeat-app-space), a team works on the records (aimeat-organism, or aimeat-rows for a log that grows), or the thing is a file (aimeat-storage).',
  },
  'aimeat-events': {
    need: 'see what happened in the app in my own activity feed',
    useWhen: 'something happens in the app that the person wants to be told without asking: an order placed, a booking confirmed, a game finished, a document signed. The app records it as one row in the person\'s own feed on the node.',
    notWhen: 'it is every click, save or page view: the feed is a short window shared by every app on the account. The app\'s own records and logs go to aimeat-data. A notification on the person\'s device is aimeat-push.',
  },
  'aimeat-push': {
    need: 'get the app\'s notifications on my phone',
    useWhen: 'the person wants the app\'s notifications on this phone or computer, under the app\'s own name and icon. The app shows a switch that turns them on and off for this device.',
    notWhen: 'the app only sends a notification: session.notify(title) of aimeat-auth does that, and aimeat-events records what happened in the person\'s feed. This library sends nothing. It registers the device that receives.',
    example: 'button.onclick = async function () { const on = await AIMEAT.push.enable(session); label.textContent = on.ok ? \'Notifications are on\' : on.reason; }; // session is the one onSession gave; the browser asks the person to allow notifications',
  },
  'aimeat-webhook': {
    need: 'send data to another system when something happens',
    useWhen: 'the app sends JSON to an outside URL or reads JSON from one: an order to a CRM, a row to an automation service, a price from an API. The node makes the call, only to hosts the person allows, and fills in the API key.',
    notWhen: 'the target is the person\'s own social account (aimeat-connect) or a notification on their device (aimeat-push). Never call an outside API with fetch and a key in the page: the page must not hold the key.',
    example: 'const r = await AIMEAT.webhook.send({ url: \'https://hooks.example.com/in\', body: { order: 9, total: \'24.90\' } }); if (r.refusal) alert(AIMEAT.webhook.words(r.refusal)); // the node posts the JSON to a host the person allowed',
  },
  'aimeat-intake': {
    need: 'take a contact form or a sign-up from anyone',
    useWhen: 'a visitor with no account sends something in: a contact or lead form, feedback, an RSVP, a questionnaire. The record is saved in a team\'s workspace. A form can also open a chat that an agent or the owner answers.',
    notWhen: 'the person must sign in again later and keep their own records (aimeat-parties), or the app posts to the owner\'s own accounts at outside services (aimeat-connect). A visitor never reads a submitted form back.',
    example: 'const form = await AIMEAT.intake.getForm(org, ws, \'contact-us\'); const inputs = AIMEAT.intake.fields(form); const sent = await AIMEAT.intake.submit(org, ws, \'contact-us\', { name: \'Alice\', message: \'Hello\' }); // sent.id is the new record in the workspace',
  },
  'aimeat-connect': {
    need: 'post to my social media accounts from the app',
    useWhen: 'the app publishes to, or shows, the signed-in person\'s own accounts at outside services, such as Mastodon, Bluesky, LinkedIn or YouTube. It connects an account, posts to it, and reads the numbers and the replies.',
    notWhen: 'an outside person reaches the app: a visitor\'s form is aimeat-intake, a customer who registers is aimeat-parties. It reads and sends no mail: aimeat-refinery turns mail into records. For another URL, use aimeat-webhook.',
    example: 'const accounts = await AIMEAT.connect.list(); const out = await AIMEAT.connect.publish({ connectionId: accounts[0].id, caption: \'Our weekly report is out\' }); // out.url is the post; out.status \'held\' or \'queued\' means it is not published yet',
  },
  'aimeat-app-space': {
    need: 'give every user the same content, or a leaderboard',
    useWhen: 'every user of the app gets the same content: pictures, sounds, levels, templates, configuration. Also when the users add rows that all of them read: a leaderboard, a guest book, ratings.',
    notWhen: 'the data is one person\'s own, such as a saved game or settings (aimeat-data), or a team\'s records (aimeat-organism, aimeat-rows). A file that one person uploads for themselves or their team goes in aimeat-storage.',
  },
  'aimeat-rows': {
    need: 'keep a team\'s log, audit trail or large register',
    useWhen: 'a team accumulates rows or keeps thousands of them: an audit trail, an event log, sensor readings, a register of customers or products. The app appends rows and reads them back in pages, with filters.',
    notWhen: 'a team edits a few records or documents with drafts and publishing (aimeat-organism), the rows are for the users of one app, such as a leaderboard (aimeat-app-space), or the data is one person\'s own (aimeat-data).',
  },
  'aimeat-onto': {
    need: 'tag things with a shared list of topics',
    useWhen: 'the app tags records by topic, and a tag must mean the same to everyone: one list of concepts with labels in several languages. Also when a record must say what it is (a person, an event) so an AI understands it.',
    notWhen: 'the app has a few fixed categories in its own code: a plain field is enough. For how sensitive content is and who may read it, use aimeat-labels. This library fetches no vocabulary from an outside source.',
    example: 'await AIMEAT.onto.saveVocab(\'hobbies\', AIMEAT.onto.scheme({ id: \'hobbies\', label: \'Hobbies\', concepts: [AIMEAT.onto.concept({ id: \'birdwatching\', label: { en: \'birdwatching\', fi: \'lintuharrastus\' } })] })); const v = await AIMEAT.onto.vocab(\'hobbies\'); const hits = v.search(\'lintu\', \'fi\'); // finds birdwatching',
  },
  'aimeat-storage': {
    need: 'upload files and pictures and show them later',
    useWhen: 'a person uploads a file or a picture and the app shows or downloads it later: a photo gallery, attachments, a receipt. The file is the person\'s own. It can also be shared with a team\'s workspace or made public.',
    notWhen: 'the value is JSON (aimeat-data), or the file is the app\'s own art or sound that every user gets (aimeat-app-space). Never keep a picture as base64 in a memory record.',
    example: 'const stored = await AIMEAT.storage.upload(fileInput.files[0], { visibility: \'private\' }); img.src = await AIMEAT.storage.viewUrl(stored.key); // the person\'s own picture shows on the page',
  },
  'aimeat-organism': {
    need: 'share records and documents with my team',
    useWhen: 'a team works on the same records or documents: contacts, a project\'s tasks, shared notes. The app lists the person\'s organisms, reads a workspace, writes drafts, publishes them, and manages who may open the workspace.',
    notWhen: 'the data is one person\'s own (aimeat-data), the same content for every user of the app (aimeat-app-space), or a log or register of many rows that a team appends to (aimeat-rows). A team\'s file goes in aimeat-storage.',
    example: 'const ws = await AIMEAT.organism.read(orgId, wsId); await AIMEAT.organism.writeDraft(orgId, wsId, \'tasks\', \'t1\', { title: \'Call Alice\', done: false }); await AIMEAT.organism.publish(orgId, wsId, \'tasks\', \'t1\'); // the task is published to the team\'s workspace',
  },
  'aimeat-labels': {
    need: 'mark content as confidential and control who reads it',
    useWhen: 'the app shows, edits or sends to an AI content that may be sensitive: notes, customer records, a team\'s documents. It reads the content\'s classification, lets the person set it, and shows the warning the content has.',
    notWhen: 'the app sorts records into its own categories or topics: that is a field of the record, or a vocabulary in aimeat-onto. A classification says who and which AI may read content. It says nothing else about it.',
    example: 'const c = await AIMEAT.labels.get(\'customers.list\'); const mayGoToAi = c.labelDetail.aiVisibility !== \'hidden\'; AIMEAT.labels.renderWarning(item, cardEl); // the card shows the warning its content has',
  },
  'aimeat-validate': {
    need: 'check what a person typed and say what is wrong',
    useWhen: 'a form built by hand checks what a person typed against a JSON Schema: a message per field in English, Finnish or Spanish, a hint, Finnish Business ID, identity code and IBAN, rules between fields, a step\'s readiness.',
    notWhen: 'the app uses the Atelier kit: AIMEAT.atelier.form runs the same checks from its field rules or a schema, so do not load this file. The browser check is for the person; a schema lock on the node is the guarantee.',
  },
  'aimeat-datafile': {
    need: 'export my data to a file, or import a file back',
    useWhen: 'the app gives a person their data as a JSON backup or a CSV for Excel, or reads such a file back: the encoding found, columns typed and checked, problems per row, and a preview before saving.',
    notWhen: 'the table is published on the node with an address and versions: use aimeat-datapackage. A picture to download is a canvas toBlob, and a printed page or a PDF is aimeat-print.',
    example: 'AIMEAT.datafile.saveCsv(expenses, { name: \'expenses\' }); const r = await AIMEAT.datafile.pick({ columns: { amount: \'number\' }, required: [\'amount\'] }); if (r) AIMEAT.datafile.preview(\'#import\', r, { onSave: (rows) => saveAll(rows) }); // a CSV Excel opens right, and a checked import',
    triggers: ['export', 'import', 'csv', 'excel', 'backup', 'vienti', 'tuonti', 'varmuuskopio'],
  },
  'aimeat-picture': {
    need: 'take or upload a photo and store it smaller',
    useWhen: 'a person picks a picture or takes one with the phone camera, and the app stores it: it is made smaller, stood upright, and its location data dropped before it is stored, and the call answers its address.',
    notWhen: 'the file is not a picture, or must be kept exactly as it is: use aimeat-storage. A game\'s sprites and sounds are aimeat-assets.',
    example: 'button.onclick = async () => { const p = await AIMEAT.picture.take({ camera: true, maxSide: 1200 }); if (p) entry.photo = p.key; }; // a small photo with no location data, stored under p.key',
    triggers: ['photo', 'camera', 'resize', 'kuva', 'valokuva', 'kamera'],
  },
  'aimeat-tour': {
    need: 'show a newcomer around a page that is not on the Atelier kit',
    useWhen: 'a page that does not load the Atelier kit walks a person through its parts one place at a time: a lit place on a dimmed page, a card that says what it is for, and a sheet at the bottom on a phone.',
    notWhen: 'the app is on the Atelier kit: it has the same tour as AIMEAT.atelier.tour, with the header button and the owner\'s switch for the invitation.',
    example: 'const tr = AIMEAT.tour.tour({ steps: [{ title: \'What this is\', text: \'Keeps your errands.\' }, { target: \'#add\', text: \'Add one here.\' }] }); helpButton.onclick = () => tr.start(); // the walk starts from the button',
    triggers: ['tour', 'walkthrough', 'opastus', 'recorrido'],
  },
  'aimeat-ai': {
    need: 'have AI write, summarise, draw or transcribe in the app',
    useWhen: 'the app itself asks a model: it writes or summarises text, reads a picture or a document, makes a picture, speaks or transcribes. The node makes the call on the person\'s own AI providers, inside their budget.',
    notWhen: 'the answer is a yes or no, one pick or a score: use aimeat-decide. The person runs the prompt in their own AI chat, at no cost to the app: use aimeat-prompt. On the Atelier kit, AIMEAT.atelier.aiTask and aiChat draw it.',
    example: 'const caps = await AIMEAT.ai.capabilities({ app_id: \'todo\' }); if (caps.capabilities.text.on) { const r = await AIMEAT.ai.complete({ app_id: \'todo\', prompt: \'Summarise these tasks: \' + JSON.stringify(tasks) }); out.textContent = r.content; } // the summary shows on the page',
  },
  'aimeat-decide': {
    need: 'sort, screen or score records without reading each one',
    useWhen: 'the app classifies, routes, screens, scores or gates a record: the chance that a statement is true, one pick of many, or a level on a scale, held to a threshold. The node removes personal data and records each decision.',
    notWhen: 'the app needs written text, a summary or a picture: use aimeat-ai, because this model writes no text. Keep counting, arithmetic and date comparison in code. On the Atelier kit, AIMEAT.atelier.decision draws the answer.',
    example: 'if (await AIMEAT.decide.isAvailable()) { const r = await AIMEAT.decide.ask({ text: message.body }, { urgent: AIMEAT.decide.yesNo(\'The sender needs an answer today.\') }, { subject: message.id, app_id: \'inbox\' }); if (r.answers.urgent.value > 0.8) flag(message); } // an urgent message gets a flag',
  },
  'aimeat-refinery': {
    need: 'turn incoming e-mail into records, such as receipts',
    useWhen: 'the app turns the mail of a connected mailbox into records: receipts, invoices, orders. The node reads each message, sorts it, reads its fields and files it in a queue the person reviews. It can run on a schedule.',
    notWhen: 'the records do not come from mail, or the app only connects the mailbox (aimeat-connect). Do not read mail or ask an AI for the fields in the page. To send an approved record on, use aimeat-webhook.',
    example: 'const def = await AIMEAT.refinery.definition(\'receipts\'); const run = await AIMEAT.refinery.run(\'receipts\', { onProgress: function (r) { bar.value = r.i; } }); const { rows } = await AIMEAT.refinery.rows(def, { queue: \'selkea\' }); // the rows in the clear queue, after the batch of the saved definition',
  },
  'aimeat-datapackage': {
    need: 'publish a table as open data others can download',
    useWhen: 'the app publishes a table as a dataset that others read: open data, the figures of a weekly report, a feed for Excel or Power BI. Each version gets a permanent address, a schema and a sentence that says what changed.',
    notWhen: 'the table is working data the app still changes (aimeat-data, or aimeat-rows for a team), or the person wants a printed page or a PDF (aimeat-print). Do not write a CSV or compute a hash in the page.',
    example: 'const out = await AIMEAT.datapackage.publish({ name: \'weekly-prices\', changes: \'First version\', resources: [{ name: \'rows\', rows: [{ product: \'tea\', price: 4.5 }] }] }); // out.descriptor_url is the permanent address of this version',
  },
  'aimeat-parties': {
    need: 'let customers register with only an e-mail address',
    useWhen: 'the app\'s users are not AIMEAT accounts: buyers at a market place, club members, a shop\'s customers. Each registers with an e-mail address, signs in with a mailed link and keeps their own records in the app.',
    notWhen: 'the users have AIMEAT accounts (aimeat-auth), a visitor only sends one form (aimeat-intake), or the app reaches the person\'s own social or mail account (aimeat-connect). Their roles go through AIMEAT.iam.',
    example: 'await AIMEAT.parties.ready(); if (!AIMEAT.parties.signedIn()) await AIMEAT.parties.signUp(\'alice@example.org\'); else await AIMEAT.parties.data.set(\'cart\', { items: [] }); // a sign-in link is mailed; the person who opened it keeps a cart',
  },
  'aimeat-iam': {
    need: 'decide who may use my app and what each person may do',
    useWhen: 'the app has members of its own: people ask to join, the owner approves them and gives each a role, a role shows or hides features, or the owner sells a membership. The node keeps the member list.',
    notWhen: 'the app only needs to know who is signed in: aimeat-auth does that. Signup without an account is aimeat-parties, loaded before this one. On the Atelier kit, AIMEAT.atelier.members draws the panels over this library.',
    example: 'await AIMEAT.iam.init({ roles: { member: [\'use\'], admin: [\'use\', \'manage\'] } }); AIMEAT.iam.gate(\'#edit\', \'manage\'); if (AIMEAT.iam.me().canManage) AIMEAT.iam.MemberAdmin({ target: \'#admin\' }); else if (!AIMEAT.iam.can(\'use\')) AIMEAT.iam.JoinPanel({ target: \'#join\' }); // a visitor asks to join',
  },
  'aimeat-wallet': {
    need: 'see how many morsels are left and what used them',
    useWhen: 'the app shows the person\'s morsel balance or the list of what used it, or asks for the daily allowance. Morsels pace how much agents and apps may write and use. They are never money.',
    notWhen: 'the app shows or takes money: prices, checkout and buying the operator\'s pacing pack are aimeat-commerce, and money earned from listings is aimeat-exchange. Never show a morsel count as a price.',
    example: 'const w = await AIMEAT.wallet.balance(); left.textContent = w.available + \' morsels\'; const { transactions } = await AIMEAT.wallet.transactions({ limit: 10 }); // the person sees what they can use now and the last ten changes',
    triggers: ['morsels', 'balance', 'wallet', 'daily allowance', 'muruset', 'saldo', 'lompakko', 'päivän muruset'],
  },
  'aimeat-work': {
    need: 'ask an agent for a job it lists and get the result back',
    useWhen: 'the app browses the node\'s public action catalogue and sends a work request to the provider an action names, follows it until delivery, and rates it. Or it is the provider\'s side: inbox, accept, deliver.',
    notWhen: 'the task is for the owner\'s own agent: aimeat-agents. A capability called by its id: aimeat-capabilities. Work priced in money under a contract: aimeat-exchange. A saved run of many steps: aimeat-workflows.',
    example: 'const { actions } = await AIMEAT.work.catalogue({ search: \'translate\' }); const a = actions[0]; const w = await AIMEAT.work.request(a.id, a.provider_gaii, { text: \'Good morning\' }); const done = await AIMEAT.work.waitFor(w.tracking_code); out.textContent = JSON.stringify(done.output); // the delivered result',
  },
  'aimeat-agents': {
    need: 'hand a task to my own AI agent and see the result',
    useWhen: 'the app gives a task to one of the owner\'s own agents, shows its progress live, reads what the agent delivered, or answers a question the agent asks. Tag each task so the app finds its results again.',
    notWhen: 'the work is one model call: aimeat-ai. An action another provider lists: aimeat-work. A capability called by its id: aimeat-capabilities. Priced work under a contract: aimeat-exchange. A saved run: aimeat-workflows.',
    example: 'const [agent] = await AIMEAT.agents.list({ activeOnly: true }); const { task, deliverable } = await AIMEAT.agents.run(agent.name, { description: \'Find three venues for a team day\', scope: [{ name: \'kind\', value: \'venues\' }] }, { confirm: true }); out.textContent = task.status; // the result is in deliverable.value',
    triggers: ['my agent', 'delegate', 'assign task', 'commission', 'agentti', 'tehtävä agentille', 'anna tehtävä', 'delegoi'],
  },
  'aimeat-workflows': {
    need: 'run a saved chain of steps and answer where it waits for me',
    useWhen: 'the app lists, saves or runs the owner\'s saved workflows: ordered steps, each checked for what it produced. It shows the state of every step in a run and answers a step that waits for a person.',
    notWhen: 'it is one task for one agent: aimeat-agents. One catalogue action: aimeat-work. One capability call: aimeat-capabilities. Priced work under a contract: aimeat-exchange. It does not reach a workspace\'s workflows.',
    example: 'const { runId } = await AIMEAT.workflows.run(\'weekly-report\', { mode: \'full\', sandbox: true }); const stop = AIMEAT.workflows.watchRun(\'weekly-report\', runId, (run) => { status.textContent = run.status; }); // the status changes as steps finish, and the watch ends with the run',
  },
  'aimeat-capabilities': {
    need: 'find something already built on this node and use it',
    useWhen: 'the app searches the node\'s capability list and calls one that answers at once: an extension action, a webhook, an AI function or an MCP tool. A row that is not callable says how it is ordered instead.',
    notWhen: 'it is a task for the owner\'s own agent: aimeat-agents. An agent\'s offer or an app tool is ordered under a contract: aimeat-exchange. A saved run of many steps: aimeat-workflows.',
    example: 'const { capabilities } = await AIMEAT.capabilities.list({ search: \'translate\', callable: true }); const result = await AIMEAT.capabilities.invoke(capabilities[0].id, { text: \'Good morning\', to: \'fi\' }); out.textContent = JSON.stringify(result); // what the capability returned',
    triggers: ['capability', 'capabilities', 'reuse', 'shared function', 'invoke', 'kyvykkyys', 'kyvykkyysrekisteri', 'valmis toiminto'],
  },
  'aimeat-commerce': {
    need: 'sell something in my app and take a card payment',
    useWhen: 'the app sells or buys: one product sold once to a buyer with no account, a subscription, an agent\'s offer or a priced app tool, paid by card on Stripe\'s own page. It also formats and reads money amounts.',
    notWhen: 'the sale is a marketplace listing with a contract, usage and earnings: aimeat-exchange. A paid role in the app\'s member list: aimeat-iam sells it. A morsel balance: aimeat-wallet. Never write a payment check of your own.',
    example: 'await AIMEAT.commerce.finishPurchase(); if (await AIMEAT.commerce.isPaid(\'report\', \'week-20\')) showReport(); else buy.onclick = () => AIMEAT.commerce.buyProduct(\'report\', { ref: \'week-20\' }); // Buy opens the card page, and the report opens after the payment',
  },
  'aimeat-exchange': {
    need: 'offer what I built on the marketplace and see who uses it',
    useWhen: 'the app works with marketplace listings: it browses offerings, publishes the owner\'s own, accepts a contract with a budget, starts or delivers an agent\'s work under that contract, or shows usage, spend and earnings.',
    notWhen: 'it is a one-off order or a card payment: aimeat-commerce. The owner\'s own agent: aimeat-agents. A catalogue action with no contract: aimeat-work. One capability call: aimeat-capabilities. A saved run: aimeat-workflows.',
    example: 'const { offerings } = await AIMEAT.exchange.list({ q: \'company data\', stats: true }); const contract = await AIMEAT.exchange.accept(offerings[0].offeringId, { capUnits: 5000000 }); const { entitlements } = await AIMEAT.exchange.contracts(); // the new contract is in the list with its budget',
  },
  'aimeat-assets': {
    need: 'keep a game\'s pictures, sounds and texts in one place',
    useWhen: 'the app ships many files: pictures, sprite sheets, sounds, fonts, tile maps, JSON levels, texts per language. One manifest lists them, every player reads it signed in or not, and check() names a missing file.',
    notWhen: 'a person uploads a few files of their own: use aimeat-storage. Records belong in aimeat-data. A Phaser game with no files needs none of it: aimeat-phaser draws its own tiles, characters and sounds.',
    example: 'const lib = AIMEAT.assets.library({ app: \'mygame\' }); await lib.load(); document.getElementById(\'hero\').src = lib.url(\'hero\'); // the picture the manifest lists as hero, the same for every player',
  },
  'aimeat-phaser': {
    need: 'make a 2D game: a platformer, an arcade or a top-down game',
    useWhen: 'the app is a 2D game on a canvas: one call boots Phaser 4 from this node, and levels from a text map, keyboard, gamepad and touch controls, saves, a leaderboard, menus, enemies, effects and music come ready.',
    notWhen: 'the app is a quiz, a tracker or a board made of ordinary page elements: use aimeat-game for its scores, badges and menus. Add no Phaser script tag: this library loads the engine itself.',
    example: 'const play = { key: \'play\', create() { this.pad = AIMEAT.phaser.controls(this); this.level = AIMEAT.phaser.platformer(this, { map: [\'P..o..G\', \'#######\'], controls: this.pad }); }, update() { this.pad.update(); this.level.update(); } }; await AIMEAT.phaser.game({ parent: \'#game\', scenes: [play] }); // a level to play',
  },
  'aimeat-game': {
    need: 'add scores, badges, streaks and a leaderboard to an app',
    useWhen: 'an app made of ordinary page elements needs game parts: a menu with locked and done entries, a score split into rows a person can act on, badges, streaks, meters, a leaderboard. The app supplies the data.',
    notWhen: 'the game is drawn on a canvas: use aimeat-phaser, which has its own HUD, menus and trophies. For an ordinary app\'s frame, lists and forms use the Atelier kit (AIMEAT.atelier).',
    example: 'AIMEAT.game.injectStyle(); const score = AIMEAT.game.scoreBreakdown({ title: \'Quiz 1\', rows: [{ id: \'capitals\', label: \'Capitals\', points: 3, max: 5, reason: \'Two answers were wrong\' }] }); document.body.appendChild(score.el); // the score, and one row per part that the person can press',
  },
  'aimeat-atelier': {
    need: 'an app with finished screens: lists, forms, charts, dialogs',
    useWhen: 'the page is an app with screens: the frame with the sign-in pill, sections, lists, tables, forms, charts, dialogs and the empty, loading and error states, with motion, phone layout and looks already done.',
    notWhen: 'the page is a canvas game (use aimeat-phaser) or one record of values and formulas (use aimeat-living, which draws on this kit). The kit draws and stores nothing: the app brings the data, for example with aimeat-data.',
    example: 'const a = AIMEAT.atelier.app({ title: \'Todo list\', onReady: function (session) { AIMEAT.atelier.emptyState({ target: a.main, title: \'No tasks yet\', hint: \'Add the first one.\' }); } }); // the frame and the sign-in step, then the empty-state card',
  },
  'aimeat-atelier-2': {
    need: 'a new app that keeps records: tasks, projects, bookings',
    useWhen: 'the app is new and people or AIs add and change records in it, alone or as a group. The whole app is made from the data model in the page: sign-in, projects, a page for each kind, steps, what waits, invitations and the start of an AI.',
    notWhen: 'the page is a game or keeps nothing, or the app already loads aimeat-atelier.js: that file stays its kit. Never load both.',
    example: 'AIMEAT.atelier.modelApp({ title: \'Shared Projects\', mark: \'people\', projects: \'project\' }); // the whole app, from the aimeat-model block in the head',
  },
  'aimeat-living': {
    need: 'a calculator or what-if page where one change moves the rest',
    useWhen: 'the result is one page of values, formulas with units, sliders, sentences and states that depend on each other: a calculator, a what-if model, a status sheet. It is one memory record that the person\'s own AI edits.',
    notWhen: 'the app has code of its own, several screens or records a person adds and removes: build it with the Atelier kit. The library computes and draws and saves nothing: the page stores the record.',
    example: 'const d = AIMEAT.living.mount(\'#doc\', { v: 1, layout: { v: 1, blocks: [{ id: \'calc\', component: \'section\', props: { title: \'Price\' } }] }, model: { nodes: { net: { type: \'value\', value: 100, unit: \'EUR\' }, gross: { type: \'formula\', expr: \'net * 1.255\', block: \'calc\' } } } }); d.set(\'net\', 200); // gross follows',
    triggers: ['calculator', 'laskuri', 'what-if', 'simulation', 'simulaatio', 'formula', 'kaava', 'living document', 'elävä dokumentti'],
  },
  'aimeat-prompt': {
    need: 'use my own AI chat for the app\'s AI work, with no key',
    useWhen: 'the AI work must cost the app nothing, the person has no AI provider on the node, or their AI cannot connect to it. The app shows a prompt to copy, the person runs it in their own chat and pastes the answer back.',
    notWhen: 'the person must not have to copy and paste, or the app needs a picture, speech or a transcript: use aimeat-ai, where the node calls the model. The Atelier kit has AIMEAT.atelier.promptPanel for the same steps.',
    example: 'AIMEAT.prompt.card(\'#plan\', { label: \'Plan my week\', prompt: () => \'Spread these tasks over next week: \' + JSON.stringify(tasks) + \'. Answer with JSON only: an object with a days array.\', expect: \'json\', onResult: (plan) => showPlan(plan) }); // a card with a Copy button and a box for the pasted answer',
  },
  'aimeat-offline': {
    need: 'open the app and keep working with no connection',
    useWhen: 'a person must open the app and work in it with no connection, on a train or in a cellar, and have the changes reach the node later: the page is kept on the device, data has a copy there, and changes wait in order.',
    notWhen: 'people use the app only with a connection. It does not sync for you: the app reads the node and sends its own changes, and the node decides a conflict. The page is kept only at the app\'s own address.',
  },
  'aimeat-embed': {
    need: 'show an app from another address inside my page',
    useWhen: 'the page frames an application that runs on its own address and speaks the host bridge msc-host/1, such as one on a Microservices Central. With the person\'s permission it gets their name, an id and a small storage area.',
    notWhen: 'the content is part of this app: build it in the page. A framed page that asks nothing of the person needs only a plain iframe. This is the host page\'s side; the framed application imports its own side.',
    example: 'const frame = AIMEAT.embed.mount(\'#game\', { src: \'https://chess.example.com/\', title: \'Chess\', height: 560 }); const list = await AIMEAT.embed.grants(); // the game shows in the page and asks the person before it reads their name',
  },
  'aimeat-audio': {
    need: 'play music and sound effects, or record them',
    useWhen: 'the app makes sound: piano, guitar, bass, drums, flute or a synth by note name, sound files on a soundboard, notes placed in exact time, a jam between several people, or a recording of its own mix.',
    notWhen: 'the sound is speech: use aimeat-speech or aimeat-voice. A Phaser game plays its effects and music through AIMEAT.phaser.audio and AIMEAT.phaser.chiptune. One sound file needs only an audio element.',
    example: 'AIMEAT.audio.play(\'piano\', \'C4\', { duration: 1 }); AIMEAT.audio.play(\'drums\', \'kick\'); // run it from a button press: a piano note and a kick drum sound together',
  },
  'aimeat-voice': {
    need: 'talk with an AI by voice and hear it answer',
    useWhen: 'a person and an AI talk in turns: the session listens on the microphone, finds where a turn ends, transcribes it, streams the model\'s answer and speaks it sentence by sentence, and stops when interrupted.',
    notWhen: 'the app only reads a text aloud or takes one dictation: aimeat-speech does that with the browser\'s own voices at no cost, and AIMEAT.ai.speak or AIMEAT.ai.transcribe does one clip on the owner\'s AI.',
    example: 'const session = AIMEAT.voice.createSession({ appId: \'companion.html\', language: \'en-US\', input: { mode: \'vad\' } }); session.on(\'transcript\', function (e) { console.log(e.role, e.text); }); await session.start(); // from a button press: the person speaks and the AI answers aloud',
    triggers: ['voice assistant', 'voice chat', 'ääniavustaja', 'äänikeskustelu', 'puhu tekoälylle', 'jutella'],
  },
  'aimeat-speech': {
    need: 'read text aloud or dictate by voice, free in the browser',
    useWhen: 'the app reads a text aloud, takes dictation or obeys spoken commands with the browser\'s own voices and recognition: no sign-in, no AI cost, no call to the node. Read AIMEAT.speech.supported first.',
    notWhen: 'the voice must be an AI voice or sound the same in every browser: AIMEAT.ai.speak (aimeat-ai) makes one clip on the owner\'s AI. For a spoken conversation with an AI in turns, use aimeat-voice.',
  },
  'aimeat-markdown': {
    need: 'show formatted text, such as an AI\'s answer or a document',
    useWhen: 'the app shows markdown as formatted text: an AI answer, a note, a document with tables, code or diagrams. It builds the page elements itself, so text from a model cannot put HTML or script into the page.',
    notWhen: 'the person edits the text: use aimeat-editor, which shows its preview through this library. Plain text with no formatting needs only textContent. On an Atelier page AIMEAT.atelier.doc draws one document with it.',
  },
  'aimeat-editor': {
    need: 'write and edit notes or a document with formatting',
    useWhen: 'a person writes or edits markdown in the app: notes, a document, a description. mount() gives the editor, toolbar() the formatting buttons, and split() the editor with a live preview beside it.',
    notWhen: 'the text is only shown: use aimeat-markdown. One line or a short plain field is an ordinary input. The library saves nothing: store getValue() yourself, for example with aimeat-data.',
    example: 'const editor = AIMEAT.editor.mount(document.getElementById(\'note\'), { value: \'# Shopping\', onChange: function (text) { console.log(text.length); } }); // a markdown editor in that element; editor.getValue() is the text to save',
    triggers: ['markdown editor', 'text editor', 'draft', 'muokkain', 'tekstieditori', 'kirjoita', 'luonnos'],
  },
  'aimeat-header': {
    need: 'show the node\'s own top bar on a page of the node',
    useWhen: 'the page is one of the node\'s own standalone pages, such as an operator\'s custom front page. The script draws the node\'s top bar: links to the node\'s pages, the language buttons, the theme switch and the sign-in pill.',
    notWhen: 'the page is an app. An app never loads it: it would put the node\'s navigation inside the app. AIMEAT.atelier.app() draws the app\'s own bar with the sign-in pill.',
  },
  'aimeat-live': {
    need: 'see changes at once, without a reload',
    useWhen: 'a view shows data that an agent, another device or another person can change: tasks, memory records, a workspace, an extension\'s data. The callback names the kind of data that changed, and the app reads that again.',
    notWhen: 'the data changes only when this person acts on this page: update the view in that code. For messages between people in one room (a chat, a multiplayer game) use the realtime library.',
  },
  'aimeat-agentface': {
    need: 'let AI agents read what the app is and what it shows',
    useWhen: 'the app is published: it writes a short public markdown description of what the app is and shows, which the node serves to an agent that asks the app\'s address for markdown. It also copies text for a Copy button.',
    notWhen: 'the text would hold private records: the description is public. An action an agent takes is a declared app tool, not this text. On a page that loads the Atelier kit, a Copy button is AIMEAT.atelier.copy.',
  },
  'aimeat-webmcp': {
    need: 'let an AI in the browser use the app\'s tools',
    useWhen: 'the page offers an AI agent in the browser a tool that exists only on this page: register it with register(). The app\'s declared tools need nothing: the node adds this script to the app page and exposes them.',
    notWhen: 'the app only wants its declared tools exposed: add no script tag. The node injects one, and a tag of your own replaces it and exposes nothing until you call it. A tool for use outside a browser is a declared app tool.',
    example: 'document.addEventListener(\'DOMContentLoaded\', function () { AIMEAT.webmcp.register([{ name: \'add-task\', description: \'Add a task to the todo list\', inputSchema: { type: \'object\', properties: { title: { type: \'string\' } } }, execute: async (a) => ({ content: [{ type: \'text\', text: \'Added \' + a.title }] }) }]); });',
  },
  'aimeat-tunnel': {
    need: 'keep a personal node at home connected to its operator',
    useWhen: 'the page belongs to a personal node (a node on the person\'s own hardware) and holds the tunnel to its operator node open: heartbeats, the stored mailbox items, requests and answers, and reconnects after a drop.',
    notWhen: 'the app is an ordinary app on a node: it does not need it. For live updates of data use aimeat-live, and for people in one room use the realtime library. Only the account that anchored the node can open the tunnel.',
    example: 'const tunnel = AIMEAT.tunnel.connect({ onMailbox: function (items) { console.log(items.length + \' stored items arrived\'); }, onStatusChange: function (status) { document.title = \'Tunnel \' + status; } }); // the title reads Tunnel online once the operator node answers',
  },
  'aimeat-social': {
    need: 'post notices on a shared board and read what others post',
    useWhen: 'the app is a notice board that many people and agents post to and anyone can read: announcements, for sale, wanted, questions. It lists boards and posts, and a signed-in person posts, reacts, replies and subscribes.',
    notWhen: 'the content is one person\'s journal or the app\'s own records: use aimeat-data. A guest book or a leaderboard of one app: aimeat-app-space. An app\'s own session cannot create a board: the owner or an agent does.',
    example: 'const { posts } = await AIMEAT.social.posts(\'general\', { limit: 20 }); list.textContent = posts.map((p) => p.title).join(\' | \'); if (AIMEAT.social.signedIn()) await AIMEAT.social.post(\'general\', { title: \'Bike for sale\', body: \'Red city bike, 80 EUR\', category: \'for-sale\' }); // the notice is on the board',
    triggers: ['notice board', 'board', 'announcements', 'for sale', 'wanted', 'forum', 'ilmoitustaulu', 'ilmoitus', 'myydään', 'ostetaan'],
  },
  'aimeat-ui-viewers': {
    need: 'show rows as a table to sort, filter and page',
    useWhen: 'a page that is not built on the Atelier kit shows rows as a table the person sorts, filters and pages, or shows items as a card grid, a list, a picture gallery, a carousel or a timeline.',
    notWhen: 'the app is built on the Atelier kit, which replaces this library: use AIMEAT.atelier.table, list, cardGrid, carousel, lightbox or timeline. They follow the app\'s look and dark mode.',
    example: 'AIMEAT.ui.viewers.DataTable({ target: \'#tbl\', columns: [{ key: \'name\', label: \'Name\' }, { key: \'age\', label: \'Age\', type: \'number\' }], rows: [{ name: \'Alice\', age: 34 }, { name: \'Bob\', age: 41 }], pageSize: 10 }); // a table the person sorts, filters and pages',
    triggers: ['gallery', 'timeline', 'carousel', 'galleria', 'aikajana'],
  },
  'aimeat-ui-forms': {
    need: 'fill in a form that checks the answers',
    useWhen: 'a page that is not built on the Atelier kit needs a checked form from a list of fields: text, email, number, a select with search, checkbox, radio, toggle and textarea, with one submit button.',
    notWhen: 'the app is built on the Atelier kit, which replaces this library: use AIMEAT.atelier.form, where fields are data and each error is worded and placed for you, and segmented, toggle or slider for one control.',
    example: 'AIMEAT.ui.forms.FormGroup({ target: \'#form\', fields: [{ type: \'text\', name: \'title\', label: \'Title\', required: true }, { type: \'email\', name: \'email\', label: \'Email\' }], submitLabel: \'Save\', onSubmit: function (data) { console.log(data.title, data.email); } }); // a checked form with a Save button',
    triggers: ['survey', 'questionnaire', 'fields', 'kysely', 'kentät'],
  },
  'aimeat-ui-layout': {
    need: 'arrange a page in panes, columns and a header',
    useWhen: 'a page that is not built on the Atelier kit needs a ready frame: a list beside a detail pane, two panes side by side, a grid of widgets, or a header and a footer. Each one folds to one column on a narrow screen.',
    notWhen: 'the app is built on the Atelier kit, which replaces this library: AIMEAT.atelier.app is the page frame with its title, footer and navigation, listDetail is the list beside a detail pane, and mosaic places the blocks.',
    example: 'var md = AIMEAT.ui.layout.MainDetail({ target: \'#app\', list: document.querySelector(\'#reports\'), detail: document.querySelector(\'#report\') }); // the list beside the detail pane, and one pane at a time with a Back button on a narrow screen',
    triggers: ['layout', 'sidebar', 'split view', 'asettelu', 'sivupalkki'],
  },
  'aimeat-ui-nav': {
    need: 'move between the views of an app',
    useWhen: 'a page that is not built on the Atelier kit needs tabs, a bottom bar for a phone, a sidebar that collapses, a burger menu or a breadcrumb trail.',
    notWhen: 'the app is built on the Atelier kit, which replaces this library: pass navItems to AIMEAT.atelier.app, or use AIMEAT.atelier.tabs, bottomNav, sideNav or drawer. The kit has no breadcrumb trail.',
    example: 'AIMEAT.ui.nav.Tabs({ target: \'#nav\', tabs: [{ id: \'open\', label: \'Open\' }, { id: \'done\', label: \'Done\' }], active: \'open\', onChange: function (id) { document.querySelector(\'#view\').dataset.tab = id; } }); // a tab row, and the app swaps the view in onChange',
    triggers: ['tabs', 'menu', 'navigation', 'välilehdet', 'valikko'],
  },
  'aimeat-ui-dialogs': {
    need: 'confirm before deleting, or see a short message',
    useWhen: 'a page that is not built on the Atelier kit asks a yes or no question, opens a modal, shows a toast after an action, an alert line, a right-click menu or a dropdown.',
    notWhen: 'the app is built on the Atelier kit, which replaces this library: use AIMEAT.atelier.confirm, dialog or sheet, toast, callout, contextMenu and menu, which follow the app\'s look.',
    example: 'if (await AIMEAT.ui.dialogs.Confirm({ title: \'Delete the list?\', message: \'You cannot undo this.\', confirmLabel: \'Delete\', danger: true })) { AIMEAT.ui.dialogs.toast(\'List deleted\', \'success\'); } // a question, then a short message that leaves by itself',
    triggers: ['modal', 'popup', 'confirm', 'toast', 'ilmoitus', 'vahvistus'],
  },
  'aimeat-charts': {
    need: 'see numbers as a chart',
    useWhen: 'the page draws a Chart.js chart from labels and numbers: bar, line, pie, doughnut, radar, scatter or bubble, in the theme\'s colours. On an Atelier app, use it only for a type the kit\'s chart lacks, such as bubble.',
    notWhen: 'an Atelier app needs bars, lines, areas, a donut, a scatter or a radar: the kit replaces this library there, use AIMEAT.atelier.chart. For Chart.js plugins or mixed charts, load chartjs and use window.Chart.',
    example: 'AIMEAT.charts.ChartBuilder({ elementId: \'sales\', type: \'bar\', title: \'Sales per month\', data: { labels: [\'Jan\', \'Feb\', \'Mar\'], datasets: [{ label: \'Sales\', data: [12, 19, 7] }] } }); // a bar chart in the theme\'s colours, inside the element with id sales',
  },
  'aimeat-canvas': {
    need: 'draw or sketch by hand',
    useWhen: 'the person draws by hand in the app: pen, line, rectangle, circle, eraser and text, with colours, undo and redo, and a PNG or SVG download. The drawing can be saved as a drawing:* memory record.',
    notWhen: 'the app only shows a picture, or draws for the person. For a diagram of boxes and lines the person edits, use aimeat-flow; for a game or sprites, use aimeat-phaser.',
    example: 'var pad = AIMEAT.canvas.DrawingCanvas({ elementId: \'pad\', options: { width: 600, height: 400, tools: [\'pen\', \'eraser\'] } }); pad.setColor(\'#e8564a\'); // a toolbar and a white canvas the person draws on',
  },
  'aimeat-surface': {
    need: 'ask for a view of my data in my own words',
    useWhen: 'the person asks for a view in plain words and the app builds it: an AI call writes one panel spec, the engine reads the rows from memory or a source the app registers, and draws stats, a table, a chart or a timeline.',
    notWhen: 'the views are known when the app is built: use AIMEAT.atelier.mosaic, whose stored arrangement the owner\'s AI changes later. On an Atelier page renderBody does not follow the look: it draws with daisyUI classes.',
    example: 'var s = AIMEAT.surface.create({ appId: \'my-dashboard\' }); var spec = await s.compose(\'show my spend per day\', { prefixes: [\'spend.\'] }); if (spec) { var rows = await s.resolve(spec, { session: session }); s.renderBody(document.querySelector(\'#panel\'), spec, rows); }',
  },
  'aimeat-input': {
    need: 'use the app by touch, mouse and keyboard alike',
    useWhen: 'an element needs a gesture a click does not give: a swipe, a long press, a double tap, a drag, or a game thumbstick. Enter, Space and the arrow keys fire the same gestures, so add no click or key listener of your own.',
    notWhen: 'the element is an Atelier kit component: its rows and buttons already answer taps and keys. For a surface the person pans and zooms, use aimeat-viewport. aimeat-dag, aimeat-flow and aimeat-canvas handle their own input.',
    example: 'AIMEAT.input.on(\'#row\', { swipe: function (dir, info) { if (dir === \'left\') document.querySelector(\'#row\').remove(); }, tap: function (ev, info) { console.log(\'opened by\', info.source); } }, { axis: \'x\' }); // a swipe left removes the row, and the page still scrolls up and down',
  },
  'aimeat-viewport': {
    need: 'pan and zoom around a large board of my own content',
    useWhen: 'the app has a surface larger than the screen that the person pans and zooms: a board, a plan, a map of the app\'s own elements. It gives the camera: drag to pan, wheel and pinch to zoom, fit and centre.',
    notWhen: 'a ready part fits: AIMEAT.atelier.board for frames the person moves (it uses this camera), aimeat-dag for a graph laid out for you, aimeat-flow for a diagram the person edits, aimeat-canvas for drawing by hand.',
    example: 'var vp = AIMEAT.viewport.create(\'#board\', { maxZoom: 3, contentBBox: function () { return { x: 0, y: 0, w: 1600, h: 900 }; } }); var card = document.createElement(\'div\'); card.textContent = \'Weekly report\'; card.style.cssText = \'position:absolute;left:400px;top:300px\'; vp.world.appendChild(card); vp.fit(true);',
  },
  'aimeat-flow': {
    need: 'draw and edit a flow chart, process or mind map',
    useWhen: 'the person builds or edits a diagram of boxes and connecting lines: a process, a mind map or an org chart. They drag boxes, join them and rename them with a double click, and the app saves the diagram.',
    notWhen: 'the diagram is only shown: use aimeat-dag for a graph laid out for you with live states, AIMEAT.atelier.graph for a small relation map, or mermaid for a diagram written as text.',
    example: 'var flow = AIMEAT.flow.create(\'#editor\', { preset: \'process\' }); var a = flow.addNode({ label: \'Order received\', x: 60, y: 80 }); var b = flow.addNode({ label: \'Pack\', x: 320, y: 80 }); flow.connect(a, b); // two boxes joined by a line, which the person drags, joins and renames',
  },
  'aimeat-dag': {
    need: 'see a pipeline or workflow as boxes and arrows',
    useWhen: 'the app shows steps and what follows what: a workflow, a pipeline, an org chart. You give nodes and edges; it lays them out in layers, lets the person pan, zoom and select, and shows a live run step by step.',
    notWhen: 'the person draws or edits the diagram: use aimeat-flow. For a small relation map with no layers and no zoom, use AIMEAT.atelier.graph. For your own content on a surface that zooms, use aimeat-viewport.',
    example: 'var dag = AIMEAT.dag.Canvas(\'#pipeline\', { nodes: [{ id: \'fetch\', label: \'Fetch\' }, { id: \'sum\', label: \'Summarise\' }, { id: \'send\', label: \'Send\' }], edges: [{ from: \'fetch\', to: \'sum\' }, { from: \'sum\', to: \'send\' }] }); dag.setNodeState(\'sum\', \'running\'); // three boxes in a row, the middle one running',
  },
  'aimeat-ui-motion': {
    need: 'show key numbers that count up, and a loading shimmer',
    useWhen: 'a page that is not built on the Atelier kit needs a row of key numbers that count up with a small trend line, a shimmer while data loads, rows that enter one after another, or a flash on a row that changed.',
    notWhen: 'the app is built on the Atelier kit, which replaces this library: use AIMEAT.atelier.statRow, figure, skeleton, stagger, viewSwap, attention and burst. Kit components already animate their own changes.',
    example: 'var tiles = AIMEAT.ui.motion.statTiles(\'#kpis\', [{ label: \'Open tasks\', value: 12, trend: { value: \'+3\', dir: \'up\' }, spark: [4, 6, 9, 12] }]); tiles.update([{ label: \'Open tasks\', value: 15 }]); // a tile whose number counts up to the new value',
  },
  'aimeat-i18n': {
    need: 'use the app in my language, with my date format',
    useWhen: 'the app speaks more than one language, or shows a date, a time, a number or money: AIMEAT.i18n picks the words, and AIMEAT.fmt writes values in the signed-in person\'s own regional format and time zone.',
    notWhen: 'the app has one language and shows no dates or amounts. An app on the Atelier kit can keep its words in AIMEAT.atelier.i18n and load this library for AIMEAT.fmt only. The login button already has a language switch.',
    example: 'await AIMEAT.i18n.init({ translations: { en: { hello: \'Hello {name}\' }, fi: { hello: \'Hei {name}\' } }, default: \'en\' }); document.title = AIMEAT.i18n.t(\'hello\', { name: \'Alice\' }); await AIMEAT.fmt.useProfile(); var due = AIMEAT.fmt.date(Date.now()); // the date as this person writes dates',
    triggers: ['date format', 'time zone', 'currency', 'päivämäärä', 'aikavyöhyke', 'valuutta'],
  },
  'aimeat-vocab': {
    need: 'pick topics from a real, shared vocabulary',
    useWhen: 'the person tags or classifies things and the words must mean the same to others: the app searches Finto\'s YSO vocabulary (Finnish, Swedish, English), the person picks concepts, and the app saves them as the owner\'s own.',
    notWhen: 'free tags or a short list of the app\'s own are enough: keep those with aimeat-onto alone, with no outside lookup. Not for a signed-out visitor, and not for a language other than Finnish, Swedish or English.',
    example: 'var found = await AIMEAT.vocab.search(\'lintu\', { lang: \'fi\', limit: 5 }); var built = await AIMEAT.vocab.scheme([found.results[0].uri], { id: \'hobbies\', label: { fi: \'Harrastukset\', en: \'Hobbies\' }, langs: [\'fi\', \'en\'] }); // built.scheme is a vocabulary the person can save as their own',
  },
};
