# The data map: `aimeat.datamap/2`

Status: current, checked against the code on 2027-01-02. Every node serves this file at
`GET /v1/specs/datamap.md`.

A data map says what an app is, what it is used for, where its data actually lives, and why there.
It is written for an AI that opens an app it does not know: it reads the map and knows how the
app's data is arranged without reading the source. Without it, a new feature's data goes wherever is
easiest to reach. The second audience is an auditor, whose columns are the retention and the
personal-data marks.

The map's main use is to put what the app is **meant to be** beside where its data **actually is**.
An app meant for a group whose records sit in one person's private memory shows the contradiction
in two lines, without anyone opening the source.

## Where it lives and how it is read and written

- One map per app, stored beside the app as its own record (the memory key `apps.<app id>.datamap`),
  never inside the app's HTML.
- Read: `GET /v1/datamap/apps/{owner}/{filename}`, or the MCP tool `aimeat_datamap_get`. A public
  app's map is readable by anyone; the finding (`gap`) is shown to the owner only.
- A read also answers `person_answer`: where the data is stored, who sees it, what leaves, and what
  happens when the person ends the permission, in plain sentences in the reader's language.
  `GET /v1/datamap/connected` gives the same for every app the account gave a permission to; it is for
  the owner, or an agent with `consent:manage`.
- Write: `PUT /v1/datamap/apps/{owner}/{filename}` (scope `memory:write`), or `aimeat_datamap_set`.
  The owner and the owner's agents may write it; an app's own grant may not. **A write replaces the
  whole map**: read it first, change what you need, and send all of it back. A body without
  `"spec": "aimeat.datamap/2"` is refused. An outside app writes its own map only, and for that `ai:use` is enough. A `space` field that
  opens a part of the app's own space to more people also needs `app:write` or `memory:write-as-owner`: an agent without them stores
  the rest of the map, `space` stays as it was, and `space_kept` in the answer says so.
- An AI that reads another account's map gets `content_risk` and `content_risk_warning` with it, as with
  any record of another account; a map that its setting holds is answered as null.
- The rows of `reads` that name a package that is not public go only to the owner, and to their agent or
  app with `storage:read`. Every other reader gets the public ones and `reads_not_public`, the number of
  the others. A writer that was not shown them does not delete them: they stay in the stored map.
  A package made from the app, and the package catalogue, name the public ones only.
  The stored record of a map with `reads` is private, so read such a map at the address above. So is the
  record of an app that is parked, behind an access code, opened to some people only or hidden by the
  operator, and closing an open app makes its record private: only those who may open the app read its map.
- The build specification has the same rules for an AI that builds an app:
  `aimeat_handbook_get { tier: "build-app-atelier/data-map" }` or
  `GET /v1/prompts/build-app-atelier/sections/data-map`.

## The document

```
{ "spec": "aimeat.datamap/2",
  "what": "...", "usedFor": "...", "form": "group", "arrangement": "...",
  "machinery": [], "leaves": [],
  "held": [ ...one row per key family... ],
  "elsewhere": [],
  "source": "declared", "at": "<ISO 8601>" }
```

### The app level

| Field | Type | What it says |
|---|---|---|
| `spec` | `"aimeat.datamap/2"` | The format. Required. |
| `what` | string | What the app is, in a person's words. One paragraph. |
| `usedFor` | string | What it is used for, and what someone achieves with it. |
| `form` | one of the forms below | What the app is meant to be. |
| `arrangement` | string | Where the data actually is, as prose. |
| `machinery` | list | What the app relies on (values below; an unknown name is kept as written). |
| `leaves` | list of `{ what, to, recallable }` | What the app sends out: `what` it sends, `to` where, and `recallable`, whether it can be recalled. Sent mail cannot. |
| `reads` | list of `{ package, owner?, resource?, fields?, what? }`, optional | The data packages the app reads. `package` is the package's name, `owner` the account that publishes it (left out for the app owner's own), `resource` the table when the package has several, `fields` the columns the app depends on, and `what` what it uses them for. The owner of the package sees from it which of their own apps a change of the columns would reach (`GET /v1/dataproducts/{name}` `consumers`); an entry without `fields` counts as reading every column. It grants nothing: what the app may read is decided by its permissions. |
| `invites` | `{ does, into }`, optional | The app invites people into organisms, and an invitation can create a new account. `does` lists what it does (values below; an unknown one is kept as written), `into` names which organisms in the app's own words. |
| `registers` | `{ who, keeps }`, optional | The app lets people with no account here register to it with an e-mail address, and they become outside parties of the app's owner. `who` says who registers, in the app's own words ("buyers and sellers of the market"); `keeps` lists what the app keeps of each ("e-mail address", "listings"). The owner is the controller of that data, so the records of processing list it. |
| `space` | `{ parts?: [{ kind, prefix, audience, holds? }], rows?: [{ name, ... }] }`, optional | Who reads each part of the app's own space on its live side (the content every user of the app shares, `/v1/apps/{appId}/space`). `kind` is `keys` or `files`, `prefix` a key prefix (`levels.`) or a file folder (`art/`), `audience` one of `public` (anyone, also signed out), `signed-in` (an account of this node), `members` (the app's roster) or `builders` (the owner, the collaborators and the owner's agents). The longest prefix that matches decides; a part no entry names is for the builders. At most 100 parts; a malformed field refuses the write with the reason. The draft side is read by the builders only. The adopt tool (`aimeat_app_space_adopt` `copy`, `POST /v1/apps/{appId}/space/adopt`) writes parts itself: one `files` part per folder it copied, with `audience` `public` when every file of the source was public and `builders` otherwise, and the `keys` part `assets` with `audience` `public` when it copied the aimeat-assets manifest. It replaces a part of the same kind and prefix, keeps every other field of the map, and writes no `holds`; for an app with no map yet it writes one with only `space` filled in and `form` `unstated`. `rows` declares the row spaces the app's users append to in their own name (`/v1/apps/{appId}/space/rows/{name}`), at most 20: `name` (lowercase letters, digits, `_`, `-`), `audience` (who reads, as for a part; default `builders`), `append` (`users` anyone signed in, `members`, or `builders`, the default), `own` (what an author does to their own row: `edit`, `delete` the default, `none`), `onePerUser` (one row per person; an append replaces it), `rankBy` (a number field a reader orders by) and `keep` (`latest`, or `higher` / `lower` with onePerUser and rankBy), `indexOn` (up to 3 fields a reader filters by), `maxRows` and `whenFull` (`refuse` or `drop-oldest`), `perMinute` (per person), `schema` (a JSON Schema every row's body meets), `holds`. |
| `aiAct` | `{ answers, notes? }`, optional | For an app that uses AI: the maker's answers to the node's EU AI Act questions. `answers` maps a question id to `true`, `false` or an option value; `notes` maps a question id to one or two sentences saying why. `GET /v1/datamap/apps/{owner}/{filename}` (and `aimeat_datamap_get`) lists the questions under `ai_act`. The node's administrator approves the answers in the register, where they are marked as the maker's. |
| `held` | list of rows | The key families the app keeps (section below). |
| `elsewhere` | list of `{ what, status, where, controlledBy, deletion }` | What is not ours or not resolved: `status` is `work-in-progress`, `copy-of-anothers-record`, `already-left` or `account-in-a-foreign-system`; `where` names the real one, `controlledBy` who decides about it, `deletion` what deleting our side does. |
| `source` | `"declared"` or `"none"` | Who wrote it. The node writes `declared` for every stated map; `none` means there is no map. |
| `fromModel` | `true`, optional | The publish made this map from the app's data model, the `aimeat-model` block of its page (`src/services/data-map/data-map-from-model.ts`). The sentences are the ones the builder wrote in the block; what the block does not say is `unstated`. For a page made with Atelier 2 the publish adds what it reads from the page: a `held` row for the time of the person's last visit, and a `leaves` entry for the text a person copies to an AI without a connection. The next publish makes it again from the block. A map written with `aimeat_datamap_set` or `PUT` has no such mark, and no publish changes it. |
| `leavesTold` | `true`, optional | Beside `fromModel`: the data model said what leaves the app, so an empty `leaves` means that nothing does. |
| `at` | ISO 8601 | When it was written. |

`what` and `usedFor` are the two fields that get dropped, and the two that matter most. With the
per-row `why`, they cannot be derived from the code: whoever built the app writes them once. A
guessed value is worse than a blank, because it sits where the answer belongs and reads like one.
The node never guesses a map: an app that states nothing has a map that says there is none.

**`form`**: `one-person`, `private`, `shared-with-named`, `group`, `organism-workspace`,
`public-service`, `static`, `mixed`, `unstated`. `unstated` is an answer, never a default the node
invents.

**`machinery`**: `iam-and-roles`, `workflows`, `extensions`, `cortex`, `ai-generation`,
`scheduling`, `connections-and-publish`, `payments`, `federation`, `invites-people`,
`registers-parties`.

**An app that invites people says so.** An app whose `<meta name="aimeat-scopes">` asks for
`organism:invite` can invite people into the organisms its user belongs to, and an invitation can
create a new account (an email invitation the person accepts, or an invitation code an organism
owner makes). That is allowed: sometimes it is the app's job. The map states it with the machinery
word `invites-people`, the `invites` statement, or both. **`invites.does`**:
`sends-email-invitations`, `mints-access-codes`, `creates-accounts`, `grants-workspace-access`,
`manages-members`. An app that asks for the scope and states neither has the finding
`DATAMAP_INVITES_UNSTATED`.

**An app that registers people says so.** When the node lets people without an account register to
apps (`AIMEAT_PARTY_SELF_REGISTRATION`) and an app opens its signup, the people who register become
outside parties of the app's owner, and the owner holds their e-mail addresses and what they keep in
the app. The map states it with the machinery word `registers-parties`, the app-level `registers`
statement `{ "who": "buyers and sellers of the market", "keeps": ["e-mail address", "listings"] }`,
or both. An app whose signup is open and that states neither has the finding
`DATAMAP_REGISTERS_UNSTATED`, and the records of processing list the registrations either way.

### A row: one key family

One row per key family or record type, never one per key: `news.<date>.*`, not 300 rows.

| Field | Required | What it says |
|---|---|---|
| `what` | yes | The key family or record type. |
| `holds` | yes | In the app's own words, one short line: "people and leads". |
| `kind` | yes | What kind of data it is. |
| `usedFor` | yes | What the row is there for. |
| `where` | yes | Where it actually lives. |
| `whereExactly` | no | The address when the location alone is not one: an organism and workspace, a bucket. |
| `owner` | yes | Who owns it. |
| `readers` | yes | Who reads it. |
| `writers` | yes | Who writes it: a list. |
| `shape` | yes | The record's shape. |
| `keptFor` | yes | How long it is kept. |
| `lossRisk` | yes | What losing it would cost. |
| `personalData` | yes | `yes`, `no` or `unstated`. Silence is not a considered "no". |
| `why` | yes | One sentence: why here and not elsewhere. Empty means nobody has said; never invented. |
| `isA` | no | What the records are as a semantic type: `schema:Person`, `aimeat:Task`, or a full IRI. `GET /v1/ns` lists the node's own. A family that is nothing standard leaves it out. |
| `classification` | no | The classification label the app expects for this family by default, such as `luottamuksellinen`. A statement for comparison; it labels nothing. |
| `agent` | no | The local name of one of the owner's agents whose work this row reads. It ties the app to that agent on both pages; it grants nothing. |
| `madeFor` | no | With `agent`: true when the app was built for that agent's work. |
| `domains` | no, but asked for every row with personal data | The regulated data domains the family's personal data falls in, by id: `health`, `special-category`, `biometric-genetic`, `children`, `criminal`, `employment`, `payment-financial`, `public-authority`, `defence-classified`, `export-controlled`, `privileged-trade-secret`. `[]` is a considered "none of these"; leaving the field out is silence. `GET /v1/compliance/catalog` lists them with the laws each one brings. |
| `publishable` | no | `true` when the family may be published as a data package: a data product reads it as material (an `app` source of `/v1/dataproducts`). Absent or `false` is not offered. When two rows cover a key (`crm.*` and `crm.people.*`), the closer one decides if it says `publishable` or marks its data personal: a personal `crm.people.*` without `publishable: true` stays out of a publishable `crm.*`. A statement, not a permission: the product decides who reads the package, and a row that also marks its data personal keeps every column out of a public package until the owner confirms. |

**Why the domain is on the row.** The domain decides what follows the data: the lowest
classification its container may have, whether an impact assessment is owed, whether an outside
model may read it, and which area of the EU AI Act's Annex III an AI use of it falls under. CVs,
competence ratings and staffing decisions are `employment`; an app that uses AI on them is a
candidate for the high-risk class (Annex III point 4), and the register draft proposes exactly that.
Written on the row, the domain reaches the app's record of processing and its AI Act entry without
anyone typing it twice.

The values, every list open at the point of use (an unknown value is kept as written, not coerced):

| Axis | Values |
|---|---|
| `where` | `nowhere`, `browser-only`, `owner-memory-private`, `owner-memory-public`, `someone-elses-memory`, `organism-workspace`, `organism-rows`, `organism-shared`, `organism-meta`, `extension-namespace`, `cortex`, `file-storage`, `app-published-record`, `another-node`, `external-service`, `app-space` |
| `kind` | `settings`, `user-written`, `ai-generated`, `register`, `event-log`, `index`, `computed-or-cache`, `fetched-copy`, `foreign-identifier`, `snapshot`, `metrics`, `preferences`, `draft`, `outgoing-message`, `file`, `link-between-things`, `permissions`, `secret` |
| `usedFor` | `app-cannot-run-without`, `user-returns-to-read`, `shown-as-a-list`, `search-and-filter`, `calculation-and-reporting`, `app-resumes-where-it-left`, `to-share-with-others`, `to-send-out`, `evidence-of-what-happened`, `speed-only`, `context-for-an-ai`, `backwards-compatibility` |
| `owner` | `person`, `organism`, `extension`, `ecosystem-app`, `someone-else`, `external-controller`, `nobody` |
| `readers` | `owner-only`, `owner-and-their-agents`, `named-people`, `organism-members`, `anyone`, `the-app-itself`, `a-recipient-elsewhere` |
| `writers` | `person-in-the-ui`, `the-app-for-the-person`, `an-agent`, `a-schedule-unattended`, `an-extension-server-side`, `install-seed`, `a-foreign-system` |
| `shape` | `one-record`, `one-per-thing`, `collection-under-one-key`, `rolled-up-per-period`, `index-plus-bodies`, `files`, `no-record` |
| `keptFor` | `until-deleted`, `ttl`, `rolling-window`, `version-capped`, `append-only`, `session-only` |
| `lossRisk` | `only-copy`, `recoverable-from-source`, `recomputable`, `user-can-rewrite`, `may-vanish` |

**A workspace and its row store are different answers.** `organism-rows` is appended to rather than
edited, keeps no version history, and is counted against the organism's quota rather than the
writer's. It is the right home for a stream that keeps coming (received mail, notifications,
measurements). The test: **if `keys_per_day × 365` exceeds 1000, the shape is wrong**, and the rows
belong in the row store.

## What the node does with it

The node never invents a map; it reads the stated one, folds it into one line for a list, and names
what is missing. The findings, worst first: `DATAMAP_MISSING`, `DATAMAP_NO_PURPOSE`,
`DATAMAP_NO_ARRANGEMENT`, `DATAMAP_FORM_UNSTATED`, `DATAMAP_FORM_CONTRADICTED`,
`DATAMAP_ROW_NO_WHY`, `DATAMAP_NO_ROWS`, `DATAMAP_INVITES_UNSTATED`, `DATAMAP_REGISTERS_UNSTATED`, `DATAMAP_ROW_BAD_AGENT`, `DATAMAP_ROW_BAD_PUBLISHABLE`,
`DATAMAP_ROW_BAD_VALUE`, `DATAMAP_LEAVES_INCOMPLETE`, `DATAMAP_ELSEWHERE_INCOMPLETE`, `DATAMAP_READS_INCOMPLETE`, `DATAMAP_READS_UNSTATED`,
`DATAMAP_ROW_BAD_CLASSIFICATION`, `DATAMAP_ROW_BAD_DOMAIN`, `DATAMAP_PERSONAL_NO_DOMAIN`, `DATAMAP_AI_ACT_UNANSWERED`. The node reads the app's declared scopes for the invites finding,
and an app with no map that asks for `organism:invite` has it beside `DATAMAP_MISSING`.
`DATAMAP_AI_ACT_UNANSWERED` means that the map says the app uses AI (a model in its machinery, or
something sent to an AI service) and `aiAct.answers` is empty.
`DATAMAP_ROW_BAD_VALUE` names a held row's value outside the vocabulary above, field by field.
`DATAMAP_LEAVES_INCOMPLETE` names a `leaves` entry that is not `{ what, to, recallable }`, a plain
sentence included, and `DATAMAP_ELSEWHERE_INCOMPLETE` an `elsewhere` entry without a known `status`,
`where`, `controlledBy` and `deletion`. `DATAMAP_READS_INCOMPLETE` names a `reads` entry without
`package`, or whose `fields` is not a list of names. The page shows such an entry as written.
`DATAMAP_READS_UNSTATED` names a data package the app asks to read (`datapackage:read:<name>` in its
declared scopes) that `reads` leaves out.
A finding never refuses a map. The owner sees it; everyone else reads the map without it.

`PUT /v1/datamap/apps/{owner}/{filename}` answers with the stored map, its stamp and the findings.
When the node requires a balancing test (`AIMEAT_COMPLIANCE_BALANCING_TEST=required`) and the app now
needs one that is not approved, the answer also includes `balancing_test`: its state, the registers
that need it, what to tell the person, and the address where it is written.

`PUT /v1/datamap/apps/{owner}/{filename}/agents/{agent}` (body `{ made_for?, holds? }`) states, as
one row of the map, that the app shows that agent's work; `DELETE` on the same path takes the tie
away and leaves the agent, its work and the app as they are. Both need `memory:write`, and the
agent's page and the app's page list the tie from the map.

The app's own list entry has a summary (`spec`, `form`, `summary`, `heldRows`,
`rowsWithoutWhy`, `missing`, `docKey`, `at`), so a list of apps shows where each one's data is
without reading every map.

## An extension's secrets are on the extension, not in this map

A data map describes an app. Where an extension sends a person's vault secret is declared on the
extension itself, in its manifest's `uses_secrets: [{ name, hosts, why }]`, and read publicly with
it: `GET /v1/extensions/{name}` and the MCP tool `aimeat_extension_get` answer `uses_secrets`. An AI
reading an app whose data leaves through such an extension states it in the app's map as a row of
kind `secret`, `where: external-service`, owner `person`, and in `leaves`, and names the extension
and its declared hosts there; the declaration on the extension is the source for both.

## Versions

`/2` replaced `/1` on 2026-08-25: `/1` described key families and their compliance columns and never
said what the app was for. Optional fields added since (`organism-rows`, `classification`, `agent`,
`madeFor`, `invites`, the machinery word `invites-people`, the row's `domains`, `registers`, the
machinery word `registers-parties` and `reads`) are additive and keep the format at `/2`; a map contains its own `spec` so a newer node can
read an older map.
