# Upgrading a node

How a node moves from one version to the next, what runs by itself, and what to check afterwards. A
node on 4.x reads [From 4.x to 5.0.0](#from-4x-to-500): what 5.0.0 refuses, and what else changed. A
node still on 3.x reads [From 3.x to 4.0.0](#from-3x-to-400) as well.

## Find out what is available

- An operator sees a notice in the page header when a newer version is published. An operator's AI
  reads the same with
  `aimeat_admin_node_update` (`GET /v1/admin/node-update`): the running version, the newest one, what
  is new, how this node seems to be installed, and a ready prompt with the steps for that install.
- The node asks `https://aimeat.io` when it starts and once a day. `AIMEAT_UPDATE_CHECK=false` turns the
  check off, `AIMEAT_UPDATE_CHECK_NODE` names another AIMEAT server, and `AIMEAT_UPDATE_CHECK_SOURCE` a
  package mirror. The check says how the node is set up and which AIMEAT tools are used
  ([what it tells](#what-else-changes-in-500)); `AIMEAT_UPDATE_CHECK_REPORT=off` sends nothing.
- What changed is on the node's own changelog page (`/v1/changelog`, read from
  `aimeat/public/changelog.json`). [CHANGELOG.md](../../CHANGELOG.md) holds the releases up to 3.15.0
  only.

## Notice before a removal

Something that a client or a script uses is removed only after an earlier release announced it, and at
least 60 days after that release came out. Until then the old form works, answers over HTTP with the
`Deprecation` and `X-AIMEAT-Removed-In` headers, and is counted in `deprecated_use_by_type` of
`GET /v1/stats`. The section of the announcing release below names the old form, the new one and the
release that refuses the old one. A security fix may remove something at once, and its change log entry
says so. So what 5.1.0 announces for 5.2.0 is refused at the earliest 60 days after 5.1.0 came out.

## The update

An update is a stop, an install and a start. Every database change the version brings runs by itself
at start, in order, each once; nobody runs a script by hand. A change that fails is undone and stops
the start with the file named, and the database stays as it was before that change. The nightly test
`test/upgrade-from-release.ts` starts each new build on a database the previous release wrote, on
SQLite and on PostgreSQL.

1. **Back up** the node: `aimeat backup`, or **Make a backup** on the admin Maintenance page ([backup and restore](backup-and-restore.md)).
2. **Tell the people who use the node** when it will be down, if it matters to them.
3. **Install the new version the same way the node was installed:**
   - npm: `npm install -g aimeat@<version>`, or `npx aimeat@<version> start`;
   - from source: `git pull`, `pnpm install`, `pnpm build` in `aimeat/`;
   - Docker: `git pull`, then `docker compose up --build -d` with the same compose file as before;
   - the desktop app updates itself.
4. **Start it the same way as before**, with the same `.env`. `aimeat init` is for a new node only;
   running it on an existing one writes a new configuration. `aimeat update` copies a newer package's
   asset files into the working folder and skips any file you changed; the node also does this at
   start.
5. **Check:**
   - `curl -s https://<your node>/v1/build` shows the new version and a fresh start time;
   - `GET /v1/health` reads `status: healthy`;
   - the admin Security page (or `aimeat_admin_security_overview`) lists no new incident. A database
     change that cannot place some data on evidence leaves that data as it was and opens one incident
     there, with a decision per case (`aimeat_admin_incident_resolve`). On a node that moves from 3.x,
     the one expected incident is the first start as 4.0.x, which records the permission words it gave existing agents and apps (see
     [What else changes in 4.0.0](#what-else-changes-in-400)).

**Going back.** Restore the backup you took in step 1 and start the old version. An older version
does not undo the database changes a newer one made, so going back without that backup is not
supported. One case opens content: a version up to 4.9.0 does not know the app access `owner` and
serves such an app to anyone with its address.

## From 5.0.x to 5.1.0

### Names that 5.1.0 takes and 5.2.0 refuses

A morsel is pacing and never a price. The last API names that called a pacing amount a cost or a price
have new names. 5.1.0 takes both: a request with an old name works, gets the `Deprecation` headers
and is counted in `deprecated_use_by_type` of `GET /v1/stats`, and an answer carries the old name
beside the new one. From 5.2.0 a request with an old name gets 400 `MORSEL_PRICE_REMOVED`, and no
answer carries one.

| Old name | Use instead | Where | Counted as |
|---|---|---|---|
| `post_cost` (`postCost`) | `toll_morsels` | a board's `rules` | `board_post_cost` |
| `post_cost_per_kb` | `toll_morsels_per_kb` | a board's effective rules, in answers only | |
| `max_cost` | `max_toll_morsels` | a board post | `board_post_max_cost` |
| `new_price_per_call` on a free contract | `new_toll_morsels` | an EXCHANGE proposal. On a contract for money `new_price_per_call` stays | `exchange_proposal_pacing_price` |
| `list_price_per_call` on a free grant | `list_toll_morsels` | `GET /v1/exchange/grants` | |
| the error code `PRICE_CHANGED` for a changed pacing amount | `PACING_CHANGED` | a board post, and work asked of another server | |

A post that names its limit `max_toll_morsels` gets `PACING_CHANGED` from 5.1.0 on. The other codes
`PRICE_CHANGED` are about money (checkout, membership, packages) and do not change.

The public tool listing of an app (`GET /v1/apps/{owner}/{filename}/webmcp`) states the pacing of a free
listing in `toll_morsels` only. It no longer carries `base_price` with morsels in it.

### What else changes in 5.1.0

- **A memory record can be shared with a workspace.** A memory write takes the visibility `workspace` with
  `workspace_refs`, one or more `<organism id>/<workspace id>`, as a file upload does. A write that names no
  workspace is refused with 400 `INVALID_INPUT`, unless the record is at that level already. No stored
  record changes.
- **The shipped systemd unit writes the log as JSON.** `aimeat/deploy/aimeat.service` sets
  `NODE_ENV=production`. The unit you installed does not change until you copy the new one. After
  that, a script that reads the text form of the log must read JSON.
- **Stored listings and contracts.** A record of a free listing, contract or grant holds its pacing
  amount in a field of its own, and its price field is 0. The node moves the older records once, in the
  background after the start. What a call takes does not change. During a deploy without a gap the
  older process reads 0 pacing from a moved record: for that time it takes no pacing from a call, and
  it refuses a new contract on a free listing. Money listings and contracts are not touched.
- **The node states Core 2027-02.** `protocol_version` in discovery is `2027-02`, and a peer on 2026-11,
  2026-12 or 2027-01 is still accepted. The edition corrects ten requirements and adds none, and no message between
  nodes changes ([what changed](../AIMEAT-Core-2027-02.md#04-what-changed-from-2027-01)).
- **Discovery lists the open requirements exactly.** `profile_gaps` in `GET /.well-known/aimeat` names every
  requirement of AIMEAT Core that the node is known not to meet in full. The reasons are in "Open requirements" of the
  [conformance evidence](../AIMEAT-Core-2027-02-evidence.md#open-requirements). A node that runs with
  `AIMEAT_MCP_ENFORCE_SCOPES=false` also lists MCP-09, because its MCP surface does not check permission words.
- **With the consent layer off, visibility still decides who reads.** On a node with `AIMEAT_CONSENT_ENABLED=false`,
  a record or a file now opens to the readers its visibility names, for example the owner's other agents or the members
  of a group. Before, such a node answered these readers as if the record did not exist. A consent opens nothing while
  the layer is off, as before. Refused reads are kept in the consent audit on such a node too, and the nightly job
  `core:consent-audit-prune` now runs there and deletes the rows past `AIMEAT_CONSENT_AUDIT_RETENTION_DAYS`. A node
  with the consent layer on, which is the default, does not change.
- **The permission words are published.** `openapi.yaml` lists every permission word of the node, and which wider word
  covers which narrower one, in `x-aimeat-scopes`.
- **A skill a caller may not read answers 404.** A skill of the node's library that is not public answered
  403 to a caller who is not signed in. It now answers 404 `NOT_FOUND`, as a name that does not exist does.
- **A repeated request runs once across processes and restarts.** A `POST` or `PUT` with an
  `Idempotency-Key` from a caller with an account is remembered in the database for 24 hours. Before, each
  process remembered its own, and a restart forgot them. During a deploy without a gap the older process
  does not read the new record.
- **More answers say when to try again.** Every 429 `RATE_LIMITED` carries `Retry-After`.
- **Deprecated operations say so.** Six operations that the API description marks as deprecated now answer
  with the `Deprecation` header and a `Link` to the operation to use. They work as before, and no
  release that removes them is decided: `GET /v1/auth/challenge`, `GET /v1/prompts/{tier}`,
  `GET /v1/admin/backup`, `POST /v1/admin/restore`, `PUT /v1/finance/reminders/settings`, and
  `POST /v1/admin/setup/token`, which already answers 410.
- **What an app wrote names the app.** A stored file, a board post, a comment and a workspace row get the
  app's id when an app writes them under its grant, as a memory record already did. Older ones name none.
- **The list of public records asks the classification.** `GET /v1/memory/discover` leaves out a record
  that its classification hides from the reader. This needs classification to be on.
- **An AI provider can take its key in the `api-key` header.** Set `auth.header` to `api-key` in the
  record of an `openai-compatible` or `local` provider. A record without it works as before.

### Answers that move into the response envelope in 5.1.0

Some endpoints answered a flat JSON object of their own. From 5.1.0 they answer in the response
envelope, as every other endpoint of the node does: what you asked for is in `data`, and a refusal is in
`error` with `code`, `message` and `details`. The old fields stay at the top level in 5.1.0, beside the
envelope, with the `Deprecation` headers, and 5.2.0 removes them. Some fields could not stay, because the envelope uses the same name.
A program of yours that reads one of them needs a change before the update:

| Endpoint | Field | Before 5.1.0 | From 5.1.0 |
|---|---|---|---|
| `PUT /v1/upload/{token}`, `POST /v1/upload/{token}/complete`, a refusal | `error` | the code, for example `"TOKEN_USED"` | an object. The code is `error.code` |
| `GET /v1/build` | `version` | the software version of the node | `v1`, the version of the envelope. The software version is `data.version` |
| `PUT /v1/upload/{token}` for an extension or a cortex | `version` | the version of the uploaded extension or cortex | `v1`. The uploaded version is `data.version` |
| `POST /v1/admin/setup/auth`, `POST /v1/admin/setup/register`, a refusal | `error` | a sentence | an object. The sentence is `error.message` |

A deploy script that compares `version` of `GET /v1/build` is the most common case. A script that must
read nodes before and after the update reads `data.version` first and `version` when there is no `data`.
The other fields of `GET /v1/build` (`commit`, `state`, `build`, `started_at`, `seeds`) are at the top
level in 5.1.0 also. `GET /v1/libs` has the same change, and all its old fields stay in 5.1.0. An app
that uploads with `AIMEAT.storage.upload` needs no change: the node serves that library, and it reads
the new form.

## From 4.x to 5.0.0

This section is for a node on 4.x. It covers everything after 4.9.0, the last 4.x release.

### What 5.0.0 refuses

| Old form | Use instead | In 4.x | From 5.0.0 |
|---|---|---|---|
| The consent reaches `private` and `dmz` (`POST /v1/consent`, `aimeat_consent_grant`) | `local`, which means the same: the recipient reads on this node | accepted with the Deprecation headers and stored as `local` | 400 `INVALID_INPUT`, and the message says `local`; the MCP tool refuses it by its input schema, which names the three words |
| A knowledge package's `sharing.morsel_price` (`POST /v1/knowledge/import`, and a manifest written as memory under `packages/{id}/manifest`) | `sharing.toll_morsels` | accepted with the Deprecation headers; the import stored it as `toll_morsels` | 400 `MORSEL_PRICE_REMOVED` |
| A capability's `cost.morsels` (`POST` and `PUT /v1/capabilities`) | `cost.toll_morsels` | the same | 400 `MORSEL_PRICE_REMOVED` |
| An agent with `commerce:sell` and no buying permission that places a hold (a reservation of the buyer's money), or releases one for the buyer (`POST /v1/commerce/holds`, `POST /v1/commerce/holds/{id}/release`) | give the agent `commerce:buy` | allowed | 403 `SCOPE_DENIED`. The seller's own agent still releases a hold with `commerce:sell` |
| Publishing a network's rules without naming what is published (`POST /v1/federation/networks/{id}/publish` with no body, `aimeat_federation_network` `publish_rules` with no `digest`) | read `GET /v1/federation/networks/{id}/publish/preview` (`preview_rules`), then publish with its `digest` | published what the rows said at that moment | 400 `DIGEST_REQUIRED` |

Before the update, read `deprecated_use_by_type` in `GET /v1/stats`. A 4.x node counts there, since its
last start, the uses of the first three rows: `consent_reach_alias`, `knowledge_morsel_price` and
`capability_cost_morsels`. A client that a count names needs the new form. No 4.x release counted or
announced the last two rows, so check them yourself: which of your agents place holds, and which
script publishes the rules of a network.

Stored data needs no change. A consent, a knowledge package or a capability stored under an old name
is read under the new one.

### What else changes in 5.0.0

**The version check asks aimeat.io, at start and once a day, and says which AIMEAT runs here.** Until 4.9.0
the node asked the npm registry when an operator opened a page, and sent nothing about itself. The check
now sends three things:

- With every check, how the node is set up: its version, mode, type, security profile, database kind,
  federation role, installation method, operating system and Node.js major version. Of a version text of
  your own (`5.0.0-yourname.2`) only the three numbers go out, and that there is a pre-release part.
- Once a day, that this is the node's first report of the day, and of the week, of the month or ever
  when it is (`first`), and the version it ran at its last report when that was another one
  (`updated_from`).
- Once a day, what the node is used for: size classes of the accounts and agents, which optional features
  are on, and which of AIMEAT's own tools were called and which failed (size classes).

It sends no name, address, node id, installation id, setting text, app or extension name, or
content (`aimeat/src/services/node/install-report.ts` is the whole list). aimeat.io adds the report to
daily counts and stores neither the report nor the IP address with them. The operator reads the last
report word for word in `aimeat_admin_node_update`, and in the update notice when there is one.

To change it: `AIMEAT_UPDATE_CHECK_REPORT=basic` sends the first two and never the third, `off` sends
nothing, and `AIMEAT_UPDATE_CHECK=false` makes no request. A node behind a mirror
(`AIMEAT_UPDATE_CHECK_SOURCE`) tells nobody anything. A level the node does not know (`false`, `none`)
runs as `off`, unlike other settings, which start on their default. When `AIMEAT_UPDATE_CHECK_SOURCE` or
`AIMEAT_UPDATE_CHECK_NODE` starts with a value that is no `http` or `https` address, the check asks
without it and tells nobody anything. When `AIMEAT_UPDATE_CHECK` itself starts with a value that is neither
true nor false (`disabled`, `none`), the check asks and tells nobody anything; write `false` to stop it. The
Security page lists such a value until it is corrected.

**An app no longer signs people in with a form of its own.** Sign-in and registration requests from an
app's own address are refused with 403 `APP_ORIGIN_SIGN_IN`, so an app never holds a person's whole
account session. An app calls `AIMEAT.auth.signIn()`, which opens the node's own sign-in window. For
a node whose apps still have their own form, `AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE=false` allows those
requests and logs each one while the apps are changed.

**A person can connect the AIMEAT on their own computer to their account.** This is on by default. The
computer opens the connection, and the person allows it in the browser. `AIMEAT_HOME_COMPUTERS_ENABLED=false`
turns it off, and `AIMEAT_HOME_COMPUTERS_MAX_PER_ACCOUNT` (50) limits how many one account may connect.

**A called extension keeps to its caller's permissions.** Since 2026-12-25 an extension gives an app, an
agent, an ecosystem app or an access token no more than the direct routes do: `ctx.files.read` of a
file that is not public and `ctx.datapackage.open` and `rows` of a private package ask `storage:read`,
and `ctx.datapackage.publish` and `fail` ask `storage:write` and `memory:write`
(`aimeat/src/services/extension/internal/caller-scope-ask.ts`). On its first start with this rule the node gives
those words once to what used such an extension before it
(`aimeat/src/services/scope-keep/caller-scope-keep.ts`):

- a published app whose code, or a cortex library it loads, calls the extension by its name, or that
  the usage records show calling it;
- an agent, an ecosystem app or an access token that the usage records show calling it. The records
  name the extension of a REST call since 2026-11-01, and of every call of another account's extension
  over REST and MCP. For a call of the caller's own account over MCP, and for one made before the
  records began, the node takes the extensions of the caller's own account;
- an AI function whose body is an action of such an extension (`aimeat/src/services/ai-functions/caller-words-keep.ts`).
  One that runs in its owner's name (`runAs` owner) gets the words itself, on each stored version. One
  that runs as its caller needs the caller's own words, so each agent, ecosystem app or access token
  recorded as having run it gets them. The records are the function's trace (its newest 200 runs of the
  last 30 days) and the usage records.

Each owner sees one line about it on the home page, and the operator sees one incident on the Security
page. A word its owner removed is not given back, and nothing made later gets a word. That includes a new version of an AI
function: its author names `storage:write` and `memory:write` in `runAs.ownerScopes`. An app whose code
puts the extension's name together at run time, and that nobody used before the update, is not found: its
author names the words in `aimeat-scopes`.

**Changed behaviour: an action bought with `ctx.buy` does not use the buying account's private files.**
The first start keeps nothing here (Jouni, 2026-12-25). The buying account is the account that installed
the buying extension, never the person who uses the app. A bought action runs with no permission of that
account (`aimeat/src/services/extension/internal/purchase.ts`), so since 2026-12-25 its `ctx.files.read` is refused
for a file of the buying account that is not public, and its `ctx.datapackage.publish` and `fail` are
refused in that account. Change the buying extension: it reads the file itself, in a run that its own
account started (the owner, their agent or a schedule), and passes the content in the `input` of the
purchase. The bought action returns its result, and the buying extension publishes the package.

**A bought action reads the buyer's private files only with the buyer's permission.** In a run that
`ctx.buy` started, `ctx.files.read` refuses the buying account's file that is not public. The seller's
extension declares such files in `person_data` and reads them with `ctx.person.readFile` once the buying
account allows it, or the buying extension reads the file itself and passes its content in the input.

**A schema lock of an ordinary account governs that account's own records.** On the same start each such
lock moves to the account that set it (`aimeat/src/services/schema-lock/move-to-accounts.ts`). A second
account whose installed cortex shared the lock gets the same lock on its own records. An operator who
removes or reads one account's lock names the account (`?account=`). One account holds at most 5000
such locks. An account that has more when its locks move keeps that number as its limit, so its cortexes
and packages update as before (`aimeat/src/services/schema-lock/limit.ts`). A refusal at the limit is 413
`QUOTA_EXCEEDED`, and its message names the number of that account.

**A private thing answers a stranger as a missing one.** A private organism, workspace, board, skill,
group or package, and an unlisted app behind an access code, answers a caller who has no relation to it
with 404 `NOT_FOUND`. In 4.x many of these answers were 403, so a client that reads 403 as "it exists,
ask for access" now gets 404.

**An organism made from the project template no longer holds an agent's acts by itself.** In 4.x the
template wrote an AI rule that nobody had chosen: an agent's deleting, sending, paying and changes of the
structure waited for a person. The first start of 5.0.0 removes exactly that rule
(`aimeat/src/services/workspace/operations/template-policy-drop.ts`), and in a place with no AI rules nothing
waits. Rules that somebody saved stay as they are. Who wants these acts to wait sets the AI rules of the
organism in its settings, or asks their AI to do it (`aimeat_organism_update`, field `agent_policy`, for
example `{ "level": "L3", "always_ask": ["delete", "send", "pay", "structure"] }`).

**The built-in privacy notice says more.** It now covers error reports of published apps, what brought
visitors to an app, the text of posts to your own accounts, stopped ZIP archives and one more necessary
cookie, and it exists in Spanish too. If your node shows this notice, read it, and set
`AIMEAT_OPERATOR_POLICY_UPDATED` and `AIMEAT_OPERATOR_POLICY_VERSION` to match. The notice promises 30 days'
notice of a material change, and you decide whether this is one.

**A narrowed `AIMEAT_MAX_AGENT_SCOPES` also holds agents that the node makes.** An agent from an approved
proposal and the basic agents get no permission above it. The proposal names what was left out
(`SCOPES_ABOVE_SERVER_LIMIT`). The default, `*`, changes nothing.

**A share of a data package without a named version no longer opens every earlier version.** The outside
party reads the version the share was made on and every later one. An earlier version that holds more, for
example a table or a column that was removed since, answers 403 `VERSION_NOT_SHARED`.

**An app's token reaches the feedback of its own app only.** In 4.x it could list and remove the feedback of
all the owner's apps.

**A schedule set to run once that misses its time is turned off**, and its owner gets a notice. This happens
when the node was down at that time.

**A package composed in 4.x can still name private data packages** in the data map of its apps. The
catalogue does not show those names. Compose the package again to remove them from the package too.

**Removing a computer ends the keys of the agents on it.** In 4.x the computer left the list and the keys on
its disk stayed valid. From 5.0.0 they stop working at once
(`aimeat/src/services/agents/remove-computer.ts`). The agents and their data stay. When the person removes
the computer, its agents get new keys from the next computer that connects. When an AI removes it, the
person moves each agent to another one. An older agent that cannot be given a key signs in again. A computer
that was removed in 4.x is no longer in the list, so this does not reach its keys: if it was sold or lost,
move the agents that ran on it to another computer, which ends their old keys, or delete them.

**One workspace holds at most 500 active spaces.** Archived spaces are not counted. A workspace that has more
keeps them all, and only a new space is refused with `QUOTA_EXCEEDED`. The operator changes the number with
`AIMEAT_WORKSPACE_ACTIVE_SPACES_MAX`.

**The node keeps the newest 50 versions of each app and deletes the older ones for good.** 4.x kept every
version. The first removal comes with the next publish of the app or with the daily job at 04:23, whichever is
first, and a removed version cannot be restored. The live version, the first one, the one kept for the Design
Book and every version somebody bought with a single licence always stay. To keep every version, set
`AIMEAT_APP_VERSION_KEEP=0` before the first start of 5.0.0; any other number is how many are kept.

**Deleted data is kept up to a limit.** A deleted record can still be restored for the days that the node
keeps it. When a write takes the live and the deleted records of one account together past twice the memory
quota, the oldest deleted ones go for good (`aimeat/src/services/quota/bin-room.ts`). The deleted keys of an
app's own space are held to that space's limits, and those of all apps of one owner or one organism together
to `AIMEAT_APP_SPACE_OWNER_QUOTA_MB` or `AIMEAT_APP_SPACE_ORGANISM_QUOTA_MB`.

**The node's mail needs a sender with an address.** If `AIMEAT_SMTP_FROM` holds no valid e-mail address, for
example only `AIMEAT`, every mail now fails with `EENVELOPE: Invalid sender`, and the admin Email page shows
it. A 4.x node sent such mail without a sender. The form is `AIMEAT <noreply@example.org>`. An extension that
sends mail to a malformed address, such as `alice@example.com Alice`, is refused with `INVALID_INPUT`.

**SAML sign-in checks which identity provider sent the answer.** The issuer in the answer must be the same as
the identity provider identifier (entity ID) stored for the connection. A 4.x node did not compare them, so a
connection with a wrong identifier worked, and in 5.0.0 its people are refused with `SAML_WRONG_ISSUER`. This
can happen when the metadata document held several entities, because 4.x stored the identifier of the first one.
The admin Security page then has an entry with the identifier received and the one stored. If the one received
is the organisation's own, import its metadata again: Organisation sign-in page, the connection, step 2. Before
the update you can compare the identifier on that page with the one in the identity provider's console. OIDC
sign-in (Entra ID, Google) is not affected.

**An app with 500 open feedback items refuses a new one** with 409 `FEEDBACK_FULL`. In 4.x the list grew
past its limit.

**Some built-in skills are no longer in the skill list of an MCP client**, because a client shows a limited
number of them. The handbook and the search still find them, and `aimeat_skill_get` still reads them.

## From 3.x to 4.0.0

This section is for a node that still runs 3.x. A node already on 4.x has made these changes.

### What 4.0.0 removes

Each item below was deprecated in 3.x and still works on a 3.x node, so a node and its clients can
move off it before the upgrade. Most of them have a setting that turns the old way off on 3.x: turn it
off on a test node first, watch the refusals, and fix the clients that hit them.

From 4.0.0 each one is refused whatever the configuration says: a setting that kept it on has no
effect, and the Config page refuses the value that would keep it on. On a 3.x node, every use answers
with `Deprecation: true`, `X-AIMEAT-Removed-In: 4.0.0` and, where there is one, a `Link` to the way
that replaces it (`rel="successor-version"`). `GET /v1/stats` counts each use under
`deprecated_use_by_type` (`ws_query_token` and `mcp_oauth_legacy` keep their own counters), and the
node log names each kind once a day. When a count stays at zero, nothing on that node still uses it.

| What goes | Setting on 3.x | From 4.0.0, a client gets | What to change first |
|---|---|---|---|
| **Owner-key sign-in**: `POST /v1/auth/token` with an owner name and a signature made with the account's private key | `AIMEAT_OWNER_KEY_LOGIN` (on by default in 3.x) | 410 `OWNER_KEY_LOGIN_OFF`, naming `POST /v1/ghii/login` | people sign in with a password or a passkey; scripts use a personal access token or device authorization. A client that registers people without a password must give them one |
| **A session token in a WebSocket address** (`?token=` on `/v1/realtime/ws`, `/v1/connect/tunnel`, `/v1/personal/tunnel`). A proxy writes addresses to its access log, so that log held live tokens | `AIMEAT_WS_QUERY_TOKEN` (on by default in 3.x) | 401 `WS_QUERY_TOKEN_DISABLED` | clients take a single-use ticket from `POST /v1/ws/ticket` and connect with `?ticket=`, or send an `Authorization` header |
| **Federation messages without a delivery proof** (no audience) | `AIMEAT_FEDERATION_AUDIENCE_REQUIRED` (required by default from 3.27.0; a peer that once sent a proof is always held to it) | 401 `AUDIENCE_REQUIRED` | every peer runs a version that sends the proof. `aimeat_admin_federation` names peers that are versions behind |
| **An optional relay claim**: `AIMEAT_FEDERATION_RELAY_CLAIM=optional`, and a peer's own `relay_claim: optional` | `AIMEAT_FEDERATION_RELAY_CLAIM` (required by default since 3.20.0) | 403 `RELAY_CLAIM_REQUIRED` for a relayed request without a signed claim | relaying peers send `x-relay-claim` and `x-relay-signature`. The federation overview lists peers that are not ready; set each with `aimeat_admin_federation_relay_claim_set` once it signs |
| **The old morsel price fields**: `price.morsels`, `price_morsels`, `base_morsels`, `payMorsels`, `priceMorsels`, `budget_unit: morsels`, `clear_morsels`, `pricing.base_morsels`, `commercial.payMorsels`. A morsel paces use; it is not a price | none: the node refuses them by itself when it runs 4.0.0 | 400 `MORSEL_PRICE_REMOVED`, naming `toll_morsels` | write the pacing amount as `toll_morsels` (`tollMorsels`, `clear_toll`, `pricing.toll_morsels`) and a money price as a money price. Responses in 3.x include the old field as a copy marked `deprecated`; stop reading it |
| **`costCapMorsels` in a workflow definition** (accepted and ignored in 3.x, with a warning) | none | 400 `WORKFLOW_INVALID` on a save that sets it (over MCP: "Validation failed") | set `maxCostUsd` |
| **The AI settings routes from before providers**: `/v1/openrouter/settings`, `/v1/openrouter/models`, `/v1/openrouter/test`. `/v1/ai/settings` stays: it holds the daily AI budget, the per-app caps and the app allowlist | `AIMEAT_AI_LEGACY_SETTINGS_ROUTES` (on by default in 3.x). The setting does not exist in 4.x: a value left in the environment or stored on the Config page is ignored | 410, naming `/v1/ai/providers` | the connection and its key: `/v1/ai/providers/{id}` and `/v1/ai/providers/{id}/key`; a test: `POST /v1/ai/providers/{id}/test`; models: `/v1/ai/models`; "is AI on": `/v1/ai/available`; the voice recorder's limit: `limits` in `GET /v1/ai/settings` |
| **A fixed TURN user name and password** for voice and video relay | `AIMEAT_TURN_USERNAME`, `AIMEAT_TURN_CREDENTIAL` (used only when `AIMEAT_TURN_SECRET` is not set) | the fixed pair is no longer served: the TURN entry has only the address | set `AIMEAT_TURN_SECRET` (the coturn shared secret); the node then gives each client a credential that expires (`AIMEAT_TURN_TTL_SECONDS`) |
| **The MCP OAuth flow without PKCE, or with a resource that names another server** | none | 400 `invalid_request` or `invalid_target` | the AI client sends PKCE (S256), as current clients do; a client that sends no `resource` gets a token for the node's MCP endpoint and is not refused |
| **An MCP OAuth access token on a REST route.** The token an AI gets from `POST /v1/mcp/token` names the node's MCP endpoint as its audience, and RFC 8707 says it is for that endpoint only. Counted as `mcp_token_on_rest` | none: the node refuses it by itself when it runs 4.0.0 | 401 `INVALID_TOKEN` with `WWW-Authenticate: Bearer error="invalid_token"`. The MCP endpoints (`/v1/mcp`, `/mcp`, `/v2/mcp/<role>`) keep taking it, and so do the node's own MCP tools that reach REST routes for the session (`aimeat_invoke`, `aimeat_capabilities_invoke`, `aimeat_app_tool_invoke`) | a script or app that calls REST routes uses an agent token from device authorization or a personal access token, and keeps the MCP token for the MCP endpoint. The node log names the route and the agent once a day |

A constant in the code holds the version of a removal where a refusal or a response names that
version. The other removals have no constant:

| Constant | File |
|---|---|
| `OWNER_KEY_LOGIN_REMOVED_IN`, `WS_QUERY_TOKEN_REMOVED_IN` | `aimeat/src/config/security.ts` |
| `RELAY_CLAIM_OPTIONAL_REMOVED_IN` | `aimeat/src/services/federation/relay-claim-policy.ts` |
| `MORSEL_PRICE_FIELDS_REMOVED_IN` | `aimeat/src/config/pacing.ts` |
| `AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN` | `aimeat/src/config-ai-models.ts` |

### What else changes in 4.0.0

These are not removals, but each takes effect from 4.0.0.

| What changes | From 4.0.0 | Before 4.0.0 | In the code |
|---|---|---|---|
| **A consent made without a reach** | it is `local`: the recipient reads on this node, and nothing is replicated because of it | it is `federation`. `local` is accepted already, and `private` and `dmz` are stored and answered as `local` (with the Deprecation headers; 5.0.0 refuses them) | `DEFAULT_CONSENT_REACH` (`aimeat/src/utils/consent-reach.ts`) |
| **A plain-http peer address on a public node** | refused with 400 `PEER_HTTPS_REQUIRED`; a local node keeps plain http | taken, with the Deprecation headers | none; `peerUrlRefusal` (`aimeat/src/services/peer/url-policy.ts`) |
| **`AIMEAT_AI_PROVENANCE=false` on a public node** | has no effect; the start-up check says it was refused. A local node keeps the switch | switches recording off, and the start-up check says it stops working in 4.0.0 | `aiProvenanceFromEnv` (`aimeat/src/config/ai-label.ts`) |
| **Discovery** (`/.well-known/aimeat`, `GET /` `this_node`) | states `protocol_version` (the Core edition: `2027-02` from 5.1.0, `2027-01` in 5.0.0 and 5.0.1, `2026-12` from 4.6.0 to 4.9.0) and the Core profiles the node claims | leaves both out | `coreDiscoveryFields` (`aimeat/src/services/node-docs/core-discovery.ts`) |
| **The REST routes that asked no scope word** (70 of them: organism membership and invitations, task creation for another agent and the v2 task roster, schedules, extension actions and instances, cortex reads, knowledge package writes, installs, appeals, checkout completion and a few more; `x-aimeat-scope` in `openapi.yaml` names each one's word) | an agent, an app or an ecosystem app without the word is refused with 403 `SCOPE_DENIED`. The owner in person needs no word, and an agent acting on its own record (its own tasks, offers and reports) needs none either | the call is allowed, answers with the Deprecation headers, and is counted per word in `GET /v1/stats` (`deprecated_use_by_type`, `rest_scope_missing:<word>`). The same holds for their MCP twins (`aimeat_workspace_list`, `aimeat_organism_invitations`, `aimeat_organism_invitation_respond`, `aimeat_skill_list`, `aimeat_package_instances`, `aimeat_v2_task_list`, `aimeat_v2_task_get`), and for `ext:invoke` on `aimeat_app_tool_invoke`, which runs the app tool's extension action and asks `exchange:write` on every release | none; the refusal is `requireRestScope` (`aimeat/src/auth/rest-scope-gate.ts`) |
| **The owner's agent list** (`GET /v1/agents`, `GET /v1/agents/v2/basic-agents`, `GET /v1/agents/v2/migrate`, and the MCP tools `aimeat_agents_list` and `aimeat_agent_basics_get`) | an agent, an app or an ecosystem app without `agent:read` is refused with 403 `SCOPE_DENIED` | allowed with the Deprecation headers and counted under `rest_scope_missing:agent:read` | none; the same `requireRestScope` |

**Existing agents and apps keep their access by themselves.** On its first start as 4.0.x, the node
gives every agent and approved ecosystem app that existed before that start each word the 4.0.0 gates
check and it does not hold (`aimeat/src/services/app/rest-scope-keep-working-migration.ts`, once per
node). What an agent could do on 3.x it can still do on 4.0.x, with its next token, and nobody goes
through the agents by hand. The node removes nothing, and leaves an agent or app holding `*` (or a
covering wildcard such as `task:*`) as it is. Anonymous mode's shared agent is the one exception: its
words are fixed, and the start takes back the two words earlier versions gave it.

The same start reads the code of every published app (`aimeat/src/services/app/scope-needs.ts`). An
app whose code calls one of these routes (an extension action, `AIMEAT.webhook`, the agent list,
an organism's workspaces, a schedule and the rest) while its `aimeat-scopes` meta tag, or the default
set when it has none, does not name the word keeps that word
(`aimeat/src/services/app/scope-allowance.ts`): it counts as declared, every live grant of the app
gets it, and the next sign-in asks for it. Nobody edits the apps. The app's change log in the App
Catalog says which line of code needs each word.

Each owner sees one line on the home page's activity feed for their agents and one for their apps,
naming them and the words. An agent is narrowed in Profile → Agents or with
`aimeat_agent_scope_narrow`; an app's kept word is removed with `aimeat_app_manage`
`scope_allowance_remove` (or `DELETE /v1/apps/{owner}/{filename}/scope-allowance`). A word removed
after the start stays removed, and a republished app keeps its words until its owner removes them or
the app declares them itself. The operator sees one incident on the Security page with the counts per
word for agents and for apps, which is expected after this upgrade and is resolved once read.

**An app that shows workspace images needs `storage:read`.** Since node 4.0.3 (QA audit S3-03,
2026-10-16), `GET /v1/pub/{gaii}/{key}` asks `storage:read` of a signed-in app, agent or ecosystem app
for a file that is not public, such as an image in a workspace document. An app on the default set
already has the word. An app whose own `aimeat-scopes` leaves it out gets 403 `SCOPE_DENIED` on every
such image, and nothing else on the page shows it: the images stay empty until someone opens a
document that has one. A node that moved to 4.0.x before that check existed did not give the word to
any app, so on a later start the node gives `storage:read` once to every published app whose code
reads `/v1/pub` (a string that starts with the path, or the path written escaped in a regex) and does
not ask for it (`aimeat/src/services/app/storage-read-keep-migration.ts`). It is kept like the words
above: one feed line per owner, one incident for the operator, and the owner removes it the same
way. Agents and ecosystem apps on such a node do not get it by themselves; give it to an agent in its
settings when it reads workspace files. The fix in the app itself is to name `storage:read` in
`aimeat-scopes`.

**An app published after the start keeps nothing.** Its publish answer includes a warning in
`app_hints` (pitfall `undeclared-scope-words`) for each word its code needs and its `aimeat-scopes`
does not name, with the line that needs it. Until the author adds the word, a signed-in visitor of that
app gets 403 `SCOPE_DENIED` on that call.

A peer row stored with a plain-http address before 4.0.0 is not rewritten: on a public node the key
exchange refuses it from 4.0.0. Change its address to `https://` before the upgrade.

Already removed before 4.0.0, and listed here because old guides still mention them: micro-memory
routes, the one-time-key write routes, the Ed25519 owner key returned by registration as the way to
sign in (see the first row), MongoDB and Prisma storage. The
[feature list](../AIMEAT-Feature-List.md) has a section on what was removed and what replaced it.

## Protocol versions

The versions of outside protocols the node declares (MCP, A2A, OAuth metadata and others) are kept in
`aimeat/security/protocol-versions.json`. A new node version can raise a declared version; a client
that pins an older one should read that file in the release it upgrades to.

AIMEAT Core itself is the `aimeat-core` row there: the edition the node is written to (`2027-02`,
[AIMEAT Core 2027-02](../AIMEAT-Core-2027-02.md)), held to `x-aimeat-protocol` in `openapi.yaml`. Core is normative since node 4.0.0, and a node
from that release states its edition in discovery as `protocol_version` and the earlier editions whose
peers it hears as `protocol_versions_accepted`. A new edition needs no step from the operator. `openapi.yaml` `info.version` and the MCP `serverInfo.version` are the
node's own version.
