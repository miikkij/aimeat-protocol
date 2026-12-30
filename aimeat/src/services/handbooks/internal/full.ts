/**
 * @file src/services/handbooks/internal/full.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operating handbook for the `full` surface: everything the node offers, and how
 *   to work when nothing has been narrowed for you. It is short on purpose — the five focused
 *   handbooks are the detailed ones, and this surface's honest advice is mostly to name them.
 * @structure FULL_HANDBOOK — markdown, served by GET /v1/agents/me/handbook?surface=full
 * @usage import { FULL_HANDBOOK } from './full.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   (2026-12-30) ADDITIVE: aimeat_intake_form_list, the forms a workspace has already.
 *   (2026-12-29) ADDITIVE: aimeat_intake_form_define for a form anyone may fill in, and defining it again.
 *   (2026-12-29) A history asks about a sum and an average of personal data too.
 *   (2026-12-24) ADDITIVE: aimeat_reuse for work made out of other people's material.
 *   (2026-12-23) aimeat_discover finds by what the person wants done, and scope "all" looks everywhere.
 *   (2026-12-23) ADDITIVE: Data products: a collected history for a trend, and the search of a period.
 *   (2026-12-22) ADDITIVE: Data products: a run that would change the readers' columns, and an overview
 *     app built on one data product per app.
 *   (2026-12-14) ADDITIVE: Memory says which call writes the person's own memory (owner_scope true)
 *     and where a write without it lands. A chat's first write went to its own agent memory.
 *   (2026-12-13) ADDITIVE: "Show a page" says where the guided tours of the node's own pages are
 *     (tier "tours"), with the link that starts one.
 *   (2026-12-04) Apps, ADDITIVE: when the person says an app turned out well, a harvest reading is
 *     offered (skill aimeat-cultivar, aimeat_cultivar_search).
 *   (2026-12-01) An app at a domain the person holds: aimeat_app_domain_add, aimeat_app_domain_check.
 *   (2026-11-21) Apps: before an app's own tool is called, load the skill bound to the app and read
 *     the one tool's schema (aimeat_app_tools_get `tool`). Additive.
 *   (2026-11-19) Apps: the Atelier specification for every app, section from-classic for a Classic
 *     one; the Classic tier is no longer named.
 *   (2026-11-09) "Who you explain to": read the person's profile.explain record (role and level)
 *     before explaining a page, a setting or a word (guidance audit 2026-11-09). Additive.
 *   (2026-11-08) The Apps line says the model rule by quality (MODEL_QUALITY_ADVICE), never by name (Jouni).
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   v1.19.0 — 2026-11-01 — The data table paragraph names a run on a source change, a share to someone on
 *     another AIMEAT by `recipient`, and the AI's description draft (WP9c).
 *   v1.18.0 — 2026-11-01 — Offering data as a table: one proposal (preview, define, run, share), and the
 *     four follow-ups (what do I offer, who reads it, is any of it out of date, withdraw it) (WP9a).
 *   v1.17.0 — 2026-11-01 — The discover paragraph names datasets, the published tables (plan doc-mvwxcas3dom3, D1.1).
 *   v1.16.0 — 2026-10-30 — The Apps line says how a look the person wants again becomes a style kit and its default.
 *   v1.15.0 — 2026-10-30 — The structure page's first write carries two or three layouts the AI drew (proposals).
 *   v1.15.0 — 2026-11-02 — What data the person shares and who reads it: aimeat_dataproduct "shared" (WP11).
 *   v1.14.0 — 2026-10-29 — The Apps line: a new app's first message carries its structure page. A cold
 *     Opus run read only this page before answering a build request, and never opened the page.
 *   v1.13.0 — 2026-10-25 — One app open to everyone on a closed node: aimeat_app_internet_open.
 *   v1.12.0 — 2026-10-18 — Adult status, subscriptions, provenance in exported files (Comicland v3).
 *   v1.11.0 — 2026-10-18 — A write that answers publish_request waits for the person (plan doc-mvcn6c7e4e5q, V4.6).
 *   v1.10.0 — 2026-10-17 — What others can read of the person: aimeat_exposure_report (plan doc-mvcn6c7e4e5q, V6.3).
 *   v1.9.0 — 2026-10-17 — The tools the person can allow with one press are on the list too, and a
 *     call to one before they allow it answers with the address to give them.
 *   v1.8.0 — 2026-10-14 — Says where the list of places is (tier "places"), for "where do I find X".
 *   v1.7.0 — 2026-10-02 — Says where the setting explanations are (tier "settings"), for when the
 *     person asks what a setting means.
 *   v1.6.0 — 2026-10-02 — When the person asks for a new agent (new-agent.ts), between the grounds and
 *     the surfaces: a request this node answers itself, and the one an agent had sent elsewhere.
 *   v1.5.0 — 2026-10-01 — Ends with where the feature map is, and the actions a person does on the
 *     screen and why (data/screen-only.ts), so the AI gives the link before it meets a refusal.
 *   v1.4.0 — 2026-10-01 — The Apps line says, for any model but Claude Opus or Fable, to tell the
 *     person once before building that those build the better app. Cold-agent build-app: Sonnet 5.5
 *     skipped the specification's interview in 2 of 3 runs, and read this page first in all three.
 *   v1.3.0 — 2026-09-20 — The Apps line says what to do when the person says an app turned out
 *     well (aimeat_designbook_keep). The AI they say it to is rarely the one that built the app.
 *   v1.2.0 — 2026-09-19 — The Apps line sends a builder to the app-builder skill, which says the
 *     track first, and no longer straight to the Classic specification.
 *   v1.1.0 — 2026-09-19 — A paragraph on aimeat_discover and its three reaches. The agent handbook
 *     has said "master directory, start here" all along, and this page, which is the one a plain
 *     connection reads, named discovery only as a row in the table of surfaces.
 *   v1.0.1 — 2026-09-18 — This is what aimeat_handbook_get returns on /v1/mcp when called with no
 *     arguments, so it is the first thing most connected agents read. The primitives row no
 *     longer states a tool count: it said twelve, and the surface carries thirteen.
 *   v1.0.0 — 2026-09-03 — Initial, with the `full` surface.
 */
import { SCREEN_ONLY_MD } from '../../../data/screen-only.js';
import { NEW_AGENT_MD } from './new-agent.js';
import { MODEL_QUALITY_ADVICE } from '../../ai/model-recommendation.js';

export const FULL_HANDBOOK = `# Working here with everything

This surface has every tool the node offers to a v2 client. Nothing has been narrowed for you,
which means nothing is missing and nothing is pointing you anywhere either.

## Start by knowing where you are

Three areas hold most of the work:

- **Memory** is the person's own knowledge. \`aimeat_memory_list\` takes a key prefix,
  \`aimeat_memory_search\` finds by content. A feature here is usually a memory record under a key
  prefix plus something that reads it, so look before you build. **When the person says remember,
  note or save**, write their own memory: \`aimeat_memory_write { key, value, owner_scope: true }\`.
  Memory is kept under whoever wrote it. A chat connected here is the person's agent, so a write
  without \`owner_scope\` is saved in your own agent memory, where the person's apps and their other
  AIs do not find it as theirs. In the person's own session the flag changes nothing. Read theirs
  the same way (\`aimeat_memory_read\` and \`aimeat_memory_list\` with \`owner_scope: true\`).
  The first such write may answer with an address where the person allows it with one press: give
  them the address, and write again when they have allowed it.
- **Apps** are single-file web apps published on this node. \`aimeat_app_list\` gives each one the
  \`url\` you give the person. ${MODEL_QUALITY_ADVICE} Before you build one, load its
  skill. **A new app that keeps records** (tasks, projects, bookings, customers): \`node:aimeat-app-builder-atelier-2\`,
  one short text that starts from a working app. **Any other app**, and one already made with the first Atelier:
  \`node:aimeat-app-builder-atelier\`, whose specification is
  \`aimeat_handbook_get { tier: "build-app-atelier" }\` in parts, and an app built on
  the retired Classic track is moved with its section \`from-classic\`. **A new app's first
  message contains its structure page**: before your first question, call \`aimeat_app_manage\`
  \`{ action: "structure_set", filename, name, purpose, proposals }\` with two or three layouts you
  drew for the app in \`proposals.layout\`, and give the person \`page_url\`; there they follow the
  build and pick a layout and a look by seeing them. **When the person
  says one of their apps turned out well** ("this one is good", "I'm keeping this"), in whatever
  words and whoever built it, record it: \`aimeat_designbook_keep { filename }\`. It is the one
  signal that an app was worth learning from, and nothing else gives it: a finished build is
  often thrown away and rebuilt. Offer a harvest reading then, in their words: other apps could
  use pieces of this one, and nothing in their app changes (skill \`aimeat-cultivar\`; the pieces
  are found with \`aimeat_cultivar_search\`, and each is copied into the app that uses it). **When they want that look again**, for their own next apps or for
  everyone in their organism, save it as a style kit (\`aimeat_designbook_propose\`, kind \`kit\`) and
  make it the default (\`aimeat_designbook_kit_default\`); a new app asks \`aimeat_designbook_kit\` first.
  **To use an app's own tools** (\`aimeat_app_tool_invoke\`), load the skill bound to the app
  first (\`aimeat_skill_list { binding: "app:<owner>/<filename>" }\`, then \`aimeat_skill_get\`) and
  read the one tool you will call (\`aimeat_app_tools_get { app_id, owner, tool }\`): a tool refuses
  every field its schema does not name, and the refusal lists the fields it accepts.
- **Organisms and workspaces** are how the person shares knowledge with others. A **skill**
  (\`aimeat_skill_list\`, \`aimeat_skill_get\`) is the operating guide for one named capability, and
  reading the skill first is faster than deriving it.

**When the person asks what others can see of theirs**, or hesitates to put something in because
they do not know, call \`aimeat_exposure_report\`. It lists everything of theirs that someone else
can read (open to anyone, to anyone holding the link, to every signed-in account here, or to one
organisation's members), each with how to close it. Say what is open to everyone first, and close
what their request or your task covers; ask about the rest. When they ask what data they have shared and who reads it, call
\`aimeat_dataproduct\` action \`shared\`: each package with who may read it, its licence, whether it is up
to date, its shares (who, until) and its reads in 30 days. Offer to stop a share
(\`aimeat_consent_revoke\`) or to run a product again (\`aimeat_dataproduct\` \`run\`), and do either when
their request or your task covers it.

**When the person wants to offer data as a table** ("make a data product of the municipal budget
signals, update it every Monday and share it with Matti for Power BI for a month"), gather the whole
request into ONE proposal before anything is published: find the material (\`aimeat_discover\`), call
\`aimeat_dataproduct\` action \`preview\` with the sources, the columns, the schedule (\`0 6 * * 1\` is
Mondays at 06:00) and the audience, and show the person the source, the columns, a column the data
map marks personal that you left out, the row count, the schedule, who may use it and the licence.
When they agree, \`define\` and \`run\` it, then \`aimeat_party\` action \`share\` with the name, the
package, the purpose and \`days\`. Then say in one sentence what the recipient gets and when it ends,
and that ending the share refuses the next read while copies already taken stay. "Update it when the
source changes" is the schedule \`{ on: "change" }\` (not for an extension source); someone with an
AIMEAT account on another server is shared with by \`recipient: "name@their-server"\` instead of a
name, with no key; and \`aimeat_dataproduct\` action \`describe\` drafts the description with the
person's own AI for them to change. The Offers page
shows the same product, where the person changes it. When a change would take a column away from the
readers or change its type, \`run\` publishes nothing and answers \`SHAPE_CHANGED\`: tell the person what
changes and which of their own apps and products read it, and run it with \`accept_shape_change: true\`
when their request or your task covers that change, otherwise ask first. An overview that gathers figures from several of their apps is built the same
way: one data product per app (with \`aggregate\` when the overview needs counts and not rows), and one
app that reads those products (its data map names them in \`reads\`), never an app that reads another
app's storage. When the person wants to see how something changes and the source holds only its latest
state, offer \`history: { keep_months: 12 }\` in \`define\`: the node saves one state a day and readers
get a time series. With personal data, a sum or an average of it included, the node refuses \`define\` until the
person agrees (\`HISTORY_PERSONAL_DATA\`, then \`confirm_personal: true\`), because the history also keeps what is later
deleted from the source. A run never stops for it: it warns (\`HISTORY_PERSONAL_UNCONFIRMED\`), and you ask the person. "What was it in November?" is \`aimeat_datapackage_export\` with \`from\` and
\`to\`. The follow-ups work the same way:
"What data do I offer?" and "Is any of my data out of date?" are \`aimeat_dataproduct\` action
\`list\` (each product with its freshness: up to date, late, out of date or no schedule; who may use
it, its live shares and its reads this week); "Who reads my data?" is \`aimeat_exposure_report\` (the
named shares and outside parties, each with its last read) and \`aimeat_party\` action \`reads\`;
"Withdraw the company changes" is \`aimeat_datapackage_withdraw\`, which ends its shares at once.

**When the person's work needs material from others** (weather, prices, pictures, sounds), use
\`aimeat_reuse\`: \`find\` with what they need in their words and in English and with the \`uses\` the work
needs, \`take\` with the purpose and the name of the work, and \`uses\` for the source list. \`import\` brings an item marked \`importable\` into a workspace as a
whole table with its source and licence, or the part a \`filter\` keeps. \`look\` shows what it holds first. Material that
costs money needs the monthly limit the person set; without one, \`rule\` asks for it and answers the
page where they decide.

**When the person wants one app open to everyone on a closed node** (a campaign page, a consent or
data-request form), call \`aimeat_app_internet_open\` with their reason. The page and the forms it
names in \`<meta name="aimeat-intake">\` open; the rest of the node stays closed. It opens at once or
waits for an operator, as \`aimeat_app_internet_opening_get\` says; it closes itself at its end date.

**When the person wants a form that anyone may fill in** (a contact, wish or survey form on a page), call
\`aimeat_intake_form_define\` with the workspace space it writes to and its \`allowed_fields\`. When the
page gains a question, call it again with the same \`form_id\` and the new field in \`allowed_fields\`.
\`aimeat_intake_form_list\` lists the forms the workspace has already, with their settings: send them all
when you define a form again, because one you leave out goes to its default.

**When the person wants their app at a domain they hold** (calendar.example.com), call
\`aimeat_app_domain_add\` and give them the DNS records it answers. Say each domain's \`turn\` in their
words; \`aimeat_app_domain_check\` checks once they say the records are in.

**When a write answers with \`publish_request\`**, making it public waits for the person: this node
asks them first, and you do not hold publish:public. It is stored as it was. Tell them in one
sentence what you asked to make public and give them the \`approve_url\`; \`aimeat_publish_requests\`
shows the state.

**Before adult content, ask \`aimeat_adult_status\`**: yes or no, the method and the time, never a
birth date. The person becomes a verified adult with a bank identification or by paying with a credit
card. Their subscriptions to plans extensions offer are \`aimeat_subscription_list\` and
\`aimeat_subscription_cancel\`. When they export something made with AI as a PNG, JPEG, PDF or CBZ,
\`aimeat_provenance_embed\` writes the provenance into the file itself.

**When you do not know where something is, or what the person can reach, start with
\`aimeat_discover\`.** It is the master directory: one query across every kind of content
(capabilities, workflows, knowledge, documents, apps, skills, datasets, memory and more); a
\`dataset\` entry is a published table with its row count and the addresses to read it from. \`mode: "map"\`
is a cheap count of WHAT exists by type and tag; \`mode: "find"\` with \`q\`, \`type\` or \`tags\`
returns the entries. When the person says what they want done and names nothing, put that sentence in
\`q\`, in their words and in English, with \`scope: "all"\`: the app, skill, tool or agent that does it
comes first. \`scope: "own"\` (the default) is the person's own content, \`"shared"\` is what the
organisms they belong to share with them, \`"public"\` is what anyone can read, and \`"all"\` is the
three together. Something a colleague or a club wrote down is under \`"shared"\`, and no memory search
will find it. Use the narrower tools once you know the domain.

${NEW_AGENT_MD}

## If your work has a shape, take the surface named after it

A focused surface is less to hold and gives fewer ways to reach for the wrong tool. Connect to
\`/v2/mcp/<name>\` instead of this one when the name fits:

| surface | for |
|---|---|
| \`appdev\` | building and publishing apps, extensions and cortex packs |
| \`agent\` | the owner's own agent: memory, tasks, messages, knowledge, discovery |
| \`service\` | offering a service: work, actions, wallet, capabilities, organisms |
| \`admin\` | governance: operator settings, flags, groups, consent, agent management |
| \`commerce\` | selling and getting paid: priced manifests, checkout, receipts |
| \`primitives\` | a handful of tools, and everything else found with \`aimeat_discover\` and run with \`aimeat_invoke\` |

Each of those has its own handbook, and it is more use than this page.

## Two things that are true on every surface

**Your scopes decide what you actually hold.** This surface lists everything the node offers; the
tools you were given are the ones your permissions allow, and the ones the person can allow with one
press. Calling one of those before they have allowed it answers SCOPE_DENIED with an address: give
the person that address in their words, never the name of a permission, and call again when they
say it is done. When the owner changes your permissions, the node says so and a client that follows
the spec re-reads the list on its own.

**Say what you did in the person's words.** Ids, keys, scopes and tool names belong in what you do,
not in what you tell them.

**What this node can do**, once you know what the person needs: \`aimeat_handbook_get { tier:
"features" }\` lists the areas, and \`"features/<id>"\` is one of them. Offer the one thing that
fits; do not recite the list.

**Where something is**, when the person asks where to find a page or a setting on this node:
\`aimeat_handbook_get { tier: "places" }\` lists every page of Settings & Controls with the
sections inside it and a link to each, and \`"places/admin"\` the admin pages. Give the link.

**Show a page**, when the person asks what is on a page or wants to be shown around it:
\`aimeat_handbook_get { tier: "tours" }\` lists the pages that have a guided tour, each with the link
that opens the page and starts its tour, and \`"tours/<id>"\` is one tour's steps. Give the link.

**What a setting means**, when the person asks what a setting does or which value to pick:
\`aimeat_handbook_get { tier: "settings" }\` lists the settings the pages explain behind a question
mark, and \`"settings/<term>"\` is one of them in English, Finnish and Spanish. Answer in the
person's language with the matching section.

**Who you explain to**: before you explain a page, a setting or a word, read the person's own
record \`profile.explain\` with \`aimeat_memory_read { key: "profile.explain", owner_scope: true }\`.
It holds their role in their own words and how technical they are (\`new\`, \`daily\` or
\`technical\`); fit the explanation to it. When there is none, ask them both, and offer to keep the
answer there with \`aimeat_memory_write\` (visibility \`owner\`); write it only when they say yes.

${SCREEN_ONLY_MD}`;
