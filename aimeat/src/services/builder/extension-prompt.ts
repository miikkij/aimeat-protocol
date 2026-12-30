/**
 * @file src/services/builder/extension-prompt.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The canonical "build an AIMEAT server extension" prompt, served from the node so
 *   every consumer gets one non-drifting source of truth: the profile Extensions tab, an agentic
 *   coder over GET /v1/prompts/build-extension, the aimeat-extension-builder skill, llms.txt.
 *
 *   It exists because the browser-side copy it replaces taught a WORKING extension but not a
 *   SELLABLE one. Audited against the live text: zero mentions of `commercial`, of the exchange
 *   flag, of the install route, of `__secretKeys`, of `ctx.files`. Somebody following it built
 *   something that could never reach the market and had nowhere to be installed. Every claim below
 *   is read out of the code that enforces it, cited in the comments, not recalled.
 * @structure buildExtensionPrompt(config, opts) -> { full, body }
 *   - body: the platform core (sandbox contract, manifest, scripts, secrets, files, commerce,
 *     install, verification) — what the Extensions tab fetches and wraps in its own header.
 *   - full: language line + framing + body — what an agent fetches and uses as-is.
 * @usage import { buildExtensionPrompt } from './extension-prompt.js';
 *   const { full, body } = buildExtensionPrompt(config, { lang: 'en', owner: 'alice' });
 * @version-history
 *   2026-12-30 — ADDITIVE: ctx.memory.set names the depth a value may have, and the rule for a key of an
 *     organism (services/extension/internal/organism-key.ts; security review portion 98).
 *   2026-12-29 — The versions rule says a fix is a new patch version and other code under a kept version is
 *     refused 409 VERSION_EXISTS (the text had told builders to keep the version, which the node refuses);
 *     ctx.workspace.index names its answer shape, `index` keyed by space.
 *   2026-12-26 — ADDITIVE: the time limit of ctx.calendar.occurrences (extension/internal/calendar.ts CALENDAR_HOST_LIMITS).
 *   2026-12-25 — A name another account holds is installed as `<account>/<name>`, and whose a plain name is in
 *     an app and in a library. The 409 AMBIGUOUS_NAME the text named is gone.
 *   2026-12-26 — ADDITIVE: ctx.person and the manifest's person_data, for data about one person.
 *   2026-12-25 — ADDITIVE: the permissions ctx.files and ctx.datapackage ask of the app or agent that calls.
 *   2026-12-25 — The example errors start with a code, and ADDITIVE: which code gives which status.
 *   2026-12-25 — ADDITIVE: ctx.workspace.appendRows takes expectedUpdatedAt on a row.
 *   2026-12-23 — ADDITIVE: ctx.datapackage.rows searches by a period and by conditions.
 *   2026-12-21 — ADDITIVE: the manifest example says a leading scripts/ or ./ in `script:` is dropped on
 *     both install routes (services/extension/internal/script-paths.ts).
 *   2026-12-20 — ADDITIVE: ctx.caller.app, and how an action only the extension's own page may take
 *     refuses another app (audit finding F-ba3dfaa0e2).
 *   2026-12-18 — ADDITIVE: ctx.files.write of new bytes for a file that is public already answers
 *     `held: true` with `publishRequest` when the publish gate asks the owner (security review portion 26, FY3).
 *   2026-12-14 — ADDITIVE: ctx.files.write takes `visibility: 'owner'`, readable by the owner's own agents and apps.
 *   2026-12-14 — ADDITIVE: ctx.workspace.createWorkspace and addSpace (manifest `workspace.structure`).
 *   2026-12-12 — `ctx.ai.fn`: an AI function by its id, as the extension's owner (AI functions phase 2).
 *   2026-12-10 — Secrets: one key for every caller stays in the installer's vault (shared_vault_secrets).
 *   2026-12-08 — `ctx.fetch(url, { attest: true })`: the node-signed caller claim
 *     (services/extension/caller-attestation.ts). Additive.
 *   2026-12-01 — ctx.caller.purchases: the paid purchases a call presented, of one product of the
 *     gated app (commerce/product-sale.ts); an update keeps the config the owner set. Additive.
 *   2026-11-21 — `decision: person` on an action: an agent's call waits for the person's approval
 *     (services/extension/internal/person-decision.ts). Additive.
 *   2026-11-15 — Words only (ruled by Jouni): the prompt says "four ways (the columns below)" and "an unattended run", not roads.
 *   2026-11-09 — ADDITIVE: the `ctx.changed({owners})` row.
 *   2026-11-08 — ADDITIVE: ctx.workspace.archiveRecords names the archived memory key limit and its
 *     QUOTA_EXCEEDED (secaudit2026nov08b round 15b).
 *   v1.7.8 — 2026-11-01 — ADDITIVE: ctx.email's body is text, and a `[Label](https://…)` line or a bare
 *     https line becomes a button or a link (services/email-text-links.ts).
 *   v1.7.7 — 2026-10-25 — ADDITIVE: the owner is part of an extension's address too (`owner`,
 *     `full_name`, `<account>%2F<name>`) and every bare address keeps working; with install role operator
 *     only the operator's account installs (owner namespaces wish and lead 128, secaudit2026oct22;
 *     reworded 2026-10-26 when the owner became additive).
 *   v1.7.6 — 2026-10-25 — ADDITIVE: ctx.email takes one recipient per call and draws on the operator's
 *     hourly allowance per account, extensions.email_per_hour (secaudit2026oct22, lead 325).
 *   v1.7.5 — 2026-10-24 — ADDITIVE: `ctx.fetch(url, { responseType: 'base64' })` reads a binary answer
 *     intact (jussil riistakartta, support thread 1ac0a199).
 *   v1.7.4 — 2026-10-22 — ADDITIVE: ctx.files.write and ctx.datapackage.publish say that a public write
 *     by an agent without publish:public waits for the owner and returns `publishRequest` (secaudit
 *     2026-10, v68 and v69).
 *   v1.7.3 — 2026-10-21 — ADDITIVE: a declared host without a port covers every port; `network:` hosts
 *     count as declared for every secret.
 *   v1.7.2 — 2026-10-21 —ADDITIVE: the secrets section tells an author to declare `uses_secrets`, says
 *     which first uses bind by themselves and which ask the owner, and words the instruction to a
 *     person as "store NAME for host X" (secaudit 2026-10, v58 and v59 follow-up).
 *   v1.7.1 — 2026-10-18 —ADDITIVE: the on_done input carries the answer as `result`, and
 *     `ctx.ai.result(job_id)` reads it back. The row said the action could read the answer, and the
 *     sandbox could not reach the owner's namespace it lands in.
 *   v1.7.0 — 2026-10-18 — An action with `public: true` answers a visitor, read-only (the sentence that
 *     said every action needs a signed-in caller became false); ctx.caller.adult and
 *     ctx.caller.subscriptions, and the `subscription.plans` record (Comicland v3 A-7, A-3, A-5).
 *   v1.6.1 — 2026-10-12 — deleteRecords puts records in the bin and needs memory:delete (it said for good, memory:purge).
 *   v1.6.2 — 2026-10-13 — ADDITIVE: ctx.calendar in the ctx table (five rows) and the road table.
 *   v1.6.1 — 2026-10-13 — ADDITIVE: ctx.workspace.readRow in the ctx table, and `timeoutMs` on
 *     ctx.fetch; the three sentences that named the two row calls name the three.
 *   v1.6.0 — 2026-10-11 — Selling section: an action has a money price and a pacing amount
 *     (`tollMorsels`); `commercial.payMorsels` is the deprecated 3.x name of the pacing amount until
 *     4.0.0, and ctx.wallet.consume debits pacing (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-
 *     kaksi-arvoa).
 *   v1.5.11 — 2026-10-09 — ADDITIVE: `ctx.fetch(url, { gunzip: true })` and `limits.fetch_max_mb`,
 *     the extension's own read ceiling up to the node's (wish-tv-opas).
 *   v1.5.10 — 2026-10-09 — ADDITIVE: `network.host_fields`, a host the installer gives per install.
 *   v1.5.9 — 2026-10-09 — ADDITIVE: ctx.workspace.archiveRecords in the ctx table.
 *   v1.5.8 — 2026-10-08 — ADDITIVE: ai.speak may answer sampleRate, channels and sampleFormat, which the
 *     node reports in the speech answer's `audio` block (aiprov plan, A4).
 *   v1.5.7 — 2026-10-08 — ADDITIVE: ctx.workspace.appendRows and readRows (workspace.rows,
 *     objectTypes[].extensions) and `network: { hosts }`; the road table and one sentence that said a
 *     scheduled run never has ctx.workspace now say it has the two row calls.
 *   v1.5.6 — 2026-10-06 — ADDITIVE: ctx.workspace.publishRecords and deleteRecords in the ctx table,
 *     and the rule that a batch goes in one call, never one record per call.
 *   v1.5.5 — 2026-10-05 — ADDITIVE: the manifest's `capabilities:` and what the sandbox does without
 *     them (secaudit 2026-10, PKG-3).
 *   v1.5.4 — 2026-09-28 — ADDITIVE: an extension as an AI provider, provides.ai_provider and the ai.<op> shapes (V6).
 *   v1.5.3 — 2026-09-28 — ADDITIVE: ctx.ai.start takes op, provider, audio_key, language, size (System 2 plan, V5).
 *   v1.5.2 — 2026-09-26 — ADDITIVE: ctx.fetch reads at most 4 MB of one answer and throws
 *     RESPONSE_TOO_LARGE past it (utils/read-capped.ts OUTBOUND_READ_MAX_BYTES; secaudit 2026-09, N3).
 *   v1.5.1 — 2026-09-13 — ADDITIVE: an action always needs a signed-in caller (public_access does
 *     nothing; serve public data through a public key and ?soft=1), and a workflow signal needs
 *     result_to_key to see an action's result. Two appdev pitfalls carried these and the prompt did not.
 *   v1.5.0 — 2026-09-13 — The ctx table rewritten against the contract, the guest object and the
 *     roads, after four appdev pitfalls turned out to be this table being wrong. It gains the members
 *     it never had (memory.getVersioned, datapackage, ai.start, buy, wallet, consent, trust,
 *     caller.scopes, extension), writes memory.set with its options and says an ext: key is PUBLIC
 *     unless each write passes visibility private, and replaces "a scheduled run does not get
 *     ctx.files, check before use" (false since 2026-08-15) with a per-road capability table and the
 *     rule that a failed precondition THROWS, because unattended runs record a normal return as
 *     success. Also: the node does not validate input against the action schema (two lines said it
 *     did), an undefined argument throws, an unset secret is undefined, quote a description with ": ".
 *   v1.4.0 — 2026-09-06 — The secrets section teaches `{{secret:NAME}}` beside the operator's
 *     `type: secret` config: the caller's vault fills the header on the way out, and the script
 *     never holds the value. Additive; the operator path reads as before.
 *   v1.3.0 — 2026-09-05 — ctx.workspace in the ctx table, with the manifest declaration that
 *     makes it exist and the scopes the caller must hold.
 *   v1.2.0 — 2026-09-03 — versionsSection: kept versions, pinned addresses and the dependency map.
 *   v1.1.0 — 2026-07-30 — Beneficiary splitting: how to route part of what you earn to other
 *     accounts, and the `_revenue` key an action returns to name a destination PER CALL. The
 *     capability shipped with no way for an author to discover it, so nobody but its implementer
 *     could have used it.
 *   v1.0.0 — 2026-07-27 — Moved off the Extensions tab into the node and completed with the four
 *     things it never said: the commercial block + exchange listing, the install route, secret
 *     config fields, and binary file I/O.
 */
import type { AimeatConfig } from '../../config.js';
import { EXTENSION_FETCH_MAX_BYTES_CEILING, OUTBOUND_READ_MAX_BYTES } from '../../utils/read-capped.js';

/** How much of one answer ctx.fetch reads, in the megabytes the prompt says it in. */
const FETCH_READ_MB = OUTBOUND_READ_MAX_BYTES / (1024 * 1024);
/** The most a manifest's `limits.fetch_max_mb` may raise that to. */
const FETCH_CEILING_MB = EXTENSION_FETCH_MAX_BYTES_CEILING / (1024 * 1024);

export interface ExtensionPromptOpts {
  /** Reply language for the built extension's own copy; the instructions stay English. */
  lang?: string;
  /** The owner the extension will be installed for, so namespaces read concretely. */
  owner?: string;
  /** What the person wants it to do, when the caller already knows. */
  idea?: string;
}

/**
 * The sandbox context. Transcribed from services/extension/ctx-contract.ts (ExtensionCtx), the guest
 * object built in services/extension/runtime.ts (buildSandboxScript), and the roads that decide which
 * optional members exist: routes/extensions/actions.ts, mcp/extensions.ts and
 * services/extension/system-run.ts. test/unit/build-extension-prompt.test.ts runs a script in the
 * sandbox and fails when a member the guest receives is missing from this table.
 */
function sandboxSection(): string {
  return [
    '## What your code receives',
    '',
    'An action script is an ES module with ONE default export. It runs in a QuickJS sandbox with no',
    'DOM, no Node built-ins, no network except `ctx.fetch`, and no globals you did not create.',
    '',
    '```js',
    'export default async function (ctx, input) {',
    '  // input is the caller\'s JSON body exactly as sent. The node does NOT check it against your',
    '  // action\'s `input` schema, so check what you read and throw when it is wrong.',
    '  if (typeof input.businessId !== \'string\') throw new Error(\'BUSINESS_ID_REQUIRED: businessId is required\');',
    '  return { ok: true };            // your return value becomes the response',
    '}',
    '```',
    '',
    '**Start every refusal with a code**, two or more UPPER_SNAKE words and a colon, as above. The caller then gets the node\'s',
    'code `EXTENSION_REFUSED` with your code in `error.details.reason`, and the code\'s ending sets the',
    'status: `_REQUIRED` or `_INVALID` 400, `_DENIED`, `_FORBIDDEN` or `_NOT_ALLOWED` 403, `NOT_FOUND` 404,',
    '`_CONFLICT`, `_EXPIRED` or `_TAKEN` 409. An error without a code answers 500 `EXTENSION_ERROR`, which tells',
    'the caller that your script is broken.',
    '',
    'Helpers and consts declared ABOVE the export are preserved, so you may structure the file.',
    '',
    'What your code may do beyond its own memory is the manifest\'s top-level',
    '`capabilities: [network, ai, email, payments]`: `network` for `ctx.fetch`, `ai` for `ctx.ai`,',
    '`email` for `ctx.email`, `payments` for `ctx.buy`. The person who installs your extension sees',
    'this list and approves it, and the sandbox gives the code nothing else: without `network`,',
    '`ctx.fetch` throws `CAPABILITY_NOT_DECLARED`, and without the others those members are',
    '`undefined`. A manifest without the field gets the list read from the scripts\' text, so declare',
    'it. Reach these only through `ctx`: the bridge\'s own `__` functions are gone before your code runs.',
    '',
    'The `ctx` object, in full. Some members exist only on some runs; the table after this one says',
    'which.',
    '',
    '| Call | What it does |',
    '|---|---|',
    '| `ctx.memory.get(key)` | Read one key in this extension\'s own `ext:{name}` namespace, private keys included |',
    '| `ctx.memory.getVersioned(key)` | `{value, version}` or null. The version is what `ifVersion` swaps against |',
    '| `ctx.memory.set(key, value, {visibility, ifVersion})` | Write one key there. PUBLIC unless `visibility: \'private\'`, see below. `ifVersion` makes it a compare-and-swap (`0` = only if the key does not exist). Returns `{ok, version}`. A value may be nested at most 200 levels deep. Write an organism\'s records with `ctx.workspace`: a key `organism.<id>.…` here is held to what the caller may write in that organism, and its `meta.` records are refused |',
    '| `ctx.memory.search(prefix)` | `[{key, value}]` for every key under the prefix, private ones included |',
    '| `ctx.memory.delete(key)` | Remove one key; returns whether it existed |',
    '| `ctx.memory.getPublic(namespace, key)` | Read a PUBLIC key in another namespace (another `ext:` one, or an owner\'s), or null |',
    `| \`ctx.fetch(url, {method, headers, body, gunzip, timeoutMs, responseType, attest})\` | The only network access. Returns \`{status, ok, text, headers}\`. Reads at most ${FETCH_READ_MB} MB of one answer (more with \`limits.fetch_max_mb\`, below), and throws \`RESPONSE_TOO_LARGE\` past that. \`gunzip: true\` inflates a gzipped answer (a \`.xml.gz\`, a compressed export) before it is decoded. \`responseType: 'base64'\` returns a binary answer (an image, a map file, a PDF) intact as \`base64\`, with \`text\` empty; any other responseType than \`'text'\` or \`'base64'\` throws. \`timeoutMs\` (100 to 30000) is your own deadline for this one call: past it the call throws \`FETCH_TIMEOUT: …\`, which you catch and go on from. Give one whenever a run calls several addresses, because without it one address that never answers holds the call until the whole run times out. \`attest: true\` proves to your own service who is calling: the node adds the header \`AIMEAT-Caller\`, a claim it signs with the key it publishes at \`/.well-known/aimeat\`, naming the person, the agent that called in their name, this extension, the host and this exact request, valid 60 seconds. You never see the claim and may not write that header yourself; https only. Send it instead of a person header you write, which nothing proves |`,
    '| `ctx.files.read(ref)` | A stored file as `{base64, mime, size, key}`, or null. Read with the CALLER\'s rights: an app or an agent that calls another account\'s extension needs `storage:read` for a file that is not public, and is refused with `SCOPE_DENIED` without it, so an app names `storage:read` in its `aimeat-scopes` |',
    '| `ctx.files.write(key, base64, {mime, visibility})` | Store bytes under `ext/{name}/`, private unless `visibility: \'public\'`, or `\'owner\'` for the owner\'s own agents and apps (an agent names it `<owner@node>/<key>`, as icon_upload\'s storage_key does). Returns `{key, gaii, owner, url, size}`; `owner` is whose storage it was written to. Public meets the node\'s publish gate: run by an agent without the owner\'s publish:public, the file is stored private and `publishRequest` says the owner approves it, after which `url` opens. New bytes for a file that is public already wait the same way: the answer has `held: true` and `publishRequest`, and `url` serves the earlier bytes until the owner approves |',
    '| `ctx.datapackage.publish / validate / inferSchema / open / rows / fail` | AIMEAT Data Packages, built on the node. `publish` THROWS when the quality gate refuses; `validate` looks first without throwing. `rows(ref, resource, { from, to, filter, orderby, select, offset, limit })` searches: a period on the package\'s time column and conditions such as `open gt 10`; an unknown option is refused. A public publish by an agent without the owner\'s publish:public stays at the level the package had and returns `publishRequest` for the owner to approve. `publish` and `fail` need `storage:write` and `memory:write` from the app or agent that calls, and throw `SCOPE_DENIED` without them. An app of another account, and an ecosystem app, open a private package only with `storage:read` |',
    '| `ctx.person.get / getVersioned / set / list / delete` | Your own private space in the memory of the person the action runs for. `set(key, value, {ifVersion})` answers `{ok, version}`. Only with the manifest\'s `person_data.space`, and only after that person allowed it |',
    '| `ctx.person.read(key)` / `readFile(key)` | One memory record or one stored file of that person\'s, which a pattern in `person_data.reads` covers and the person allowed. `read` answers null for a key that does not exist |',
    '| `ctx.person.status()` | `{allowed, allow_url, areas}`: what the person allowed, and the address where they allow the rest. The one call that is never refused |',
    '| `ctx.workspace.index(orgId, ws)` | The CALLER\'s organism workspace: manifest, schemas, titles (no bodies). Answers `{ manifest, index: { <space>: [{ id, title, updated, version, published, has_draft }] }, counts, row_spaces, schemas }`: `index` is a map keyed by space name, never an array, so walk `index[space]` to find an existing id before an upsert |',
    '| `ctx.workspace.get(orgId, ws, ids, {space})` | Full values of those records; `_draftVersion` is what `ifVersion` swaps against |',
    '| `ctx.workspace.write(orgId, ws, space, id, value, {ifVersion})` | A schema-validated DRAFT record, as the caller. `ifVersion: 0` = only if no draft yet |',
    '| `ctx.workspace.writeDoc(orgId, ws, space, {title, markdown}, {id, section})` | A DRAFT document in a document space |',
    '| `ctx.workspace.publish(orgId, ws, namespace, id, {expectedVersion})` | Publish the draft; `.latest` is written under the member |',
    '| `ctx.workspace.publishRecords(orgId, ws, namespace, [{id, value, visibility}], {expectedVersions, createOnly, dryRun})` | Publish up to 1000 records in ONE call. Answers `{published, skipped, failed, results: [{instance, ok, code, violations}]}`, one result per record. `dryRun` writes nothing; `createOnly` refuses an existing id (code `EXISTS`) |',
    '| `ctx.workspace.deleteRecords(orgId, ws, namespace, ids)` | Remove up to 2000 of the caller\'s own records in ONE call. Answers `{deleted: [{id, keys}], failed: [{id, reason}], rows_removed}` |',
    '| `ctx.workspace.archiveRecords(orgId, ws, namespace, ids)` | Archive up to 500 records in ONE call: they leave every read and stay restorable. The caller must be the organism\'s creator or an admin; a token needs `organism:write`. Answers `{archived: [ids], rows}`. Use it so a space that only grows (closed tickets, finished sessions) stays fast to read. Archived records count toward an archived memory key limit of their own (10 000 per identity by default): past it the call throws `QUOTA_EXCEEDED` and archives none of the ids, so delete archived records the space no longer needs |',
    '| `ctx.workspace.appendRows(orgId, ws, space, [{body, rowId, occurredAt}])` | Append up to 500 rows to a ROW space that names this extension (manifest `workspace: { rows: true }`). A repeated `rowId` replaces the stored row, which is how an ingest removes duplicates. To change a row you read, give its `updatedAt` as `expectedUpdatedAt`: it throws `VERSION_CONFLICT` when somebody changed the row meanwhile, so read it again and redo the change. Answers `{written, rowIds, pruned, updatedAt}`. Works on a schedule and a workflow step too |',
    '| `ctx.workspace.readRows(orgId, ws, space, {where, since, until, changedSince, limit, cursor, order})` | One page of such a row space, newest first: `{rows, cursor, indexed}`. `where` takes only the space\'s `indexOn` fields |',
    '| `ctx.workspace.readRow(orgId, ws, space, rowId)` | One row of such a row space by its id, in the shape `readRows` gives a row; `null` when there is no such row. One call, whatever the size of the space: use it whenever you hold the id, and never page through `readRows` to find one |',
    '| `ctx.workspace.createWorkspace(orgId, {name, manifest, objectTypes, kind, purpose, schemas, readme})` | Create a workspace in an organism the CALLER is an active member of, as the caller (manifest `workspace: { structure: true }`). Give `manifest`, or `objectTypes` (with `kind` and `purpose`), and `schemas` to lock each records space; with neither the workspace starts empty. Answers `{created, ws, types, schemas_locked}`; keep `ws`. A token needs `organism:write` |',
    '| `ctx.workspace.addSpace(orgId, ws, spaces, {schemas})` | Add one space `{name, namespace, mode}` or a list of them, as the caller (`workspace.structure`). Answers `{status, added, skipped, suggestion}`: `applied` when the caller manages the workspace, `pending_approval` when they only contribute (its creator approves the suggestion), `unchanged` when every space already exists. A token needs `organism:write` |',
    '| `ctx.calendar.occurrences(events, {from, to, limit})` | Calendar arithmetic, computed on the node with the code the browser library `aimeat-calendar` runs. Your script has no `Intl` and no time-zone data, so never compute a time zone, a daylight-saving change or a recurrence yourself. `events` are in the library\'s Event shape (`id`, `start` and `end` as local `YYYY-MM-DDTHH:mm:ss` or `YYYY-MM-DD` for all-day, `timeZone`, `rrule`, `rdates`, `exdates`, `overrides`, `cancelled`); `from` and `to` are instants (`2026-10-12T00:00:00Z`). Answers each occurrence with `eventId`, `localStart`, `localEnd`, `start` and `end` (instants), `timeZone`, `allDay`, `title`. At most 2000 event series, 5000 occurrences and 10 seconds of working out the repeats in one call; past the time it throws, so ask for a shorter range or fewer events |',
    '| `ctx.calendar.freeSlots(busy, {from, to, minMinutes, windows})` | The free intervals `[{start, end}]` (instants) that the busy ones leave inside the range, or inside `windows` (working hours as instants) when you give them. `busy` takes occurrences as `occurrences` answers them; a `transparent` or `cancelled` one blocks nothing |',
    '| `ctx.calendar.toInstant(local, timeZone)` / `fromInstant(instant, timeZone)` | A zone\'s local time to an instant and back. `toInstant` throws for a local time that does not exist in the zone (the hour a clock skips in spring) |',
    '| `ctx.calendar.normalize(event)` | The event as the library stores it, or a throw saying what is wrong: an end before its start, a local time that does not exist, a date in the wrong form. Call it before you store an event somebody proposed |',
    '| `ctx.calendar.fromICS(text)` / `toICS(events, {name})` | An ICS calendar text to events and back (text of at most 1 MB). Every refusal of `ctx.calendar` is thrown as `CALENDAR: <what is wrong>`: catch it and answer the person in words |',
    '| `ctx.ai.start({prompt, result_key, on_done, model, system_prompt, json, prompt_key, input_keys, result_visibility, op, provider, audio_key, language, size})` | Start a BACKGROUND model call and get `{ok: true, job_id, queue_position}` back at once. `op`: text (default), image (a picture into storage) or transcribe (the audio at `audio_key`). The answer is written to `result_key`; `on_done: {extension, action}` then calls one of this extension\'s own actions. Billed to the extension\'s owner, never to the caller. A full queue answers `{ok: false, code, message}` instead of throwing. The `on_done` action gets `{job_id, state, result_key, result}`: `result` is the answer, or `result_too_large: true` stands in its place when the answer is over 64 kB. `ctx.memory.get(result_key)` does NOT reach it: the answer is in the owner\'s namespace, not this extension\'s |',
    '| `ctx.ai.result(job_id)` | The answer of a job this extension started, at any later time: `{ok: true, job_id, state, result_key, value}`, `value` present once the answer is written (already inside `on_done`). The answer stays private to the owner; never set `result_visibility: \'public\'` to read it. `{ok: false, code}`: AI_JOB_NOT_FOUND (not this extension\'s job), AI_JOB_RESULT_GONE (the record was deleted or written again) |',
    '| `ctx.ai.fn(id, input, {version})` | Run one AI function by its id (`aifn:<owner>/<name>`) and wait for it: `{ok: true, output, function, version, model, cached, cost_usd}`, `output` checked against the function\'s output schema, or `{ok: false, code, message}`. Needs the capability `ai`. Runs as the extension\'s owner, on the owner\'s AI. When this action is itself an AI function\'s body, the call must be one that function lists in its `calls`, and runs the version locked there |',
    '| `ctx.buy(appRef, tool, input)` | Buy one call of another owner\'s app tool, billed to this extension\'s owner. Needs a contract they already hold, else `{ok: false, code: \'NO_CONTRACT\'}` |',
    '| `ctx.wallet.consume(amount, reason)` | Debit morsels of pacing from the CALLER; `{success}`. Throws on an amount that is not positive or is over the node\'s per-call ceiling |',
    '| `ctx.wallet.getBalance()` | The caller\'s morsel balance |',
    '| `ctx.consent.check(gaii, purpose)` | True when that principal holds an active consent with this purpose |',
    '| `ctx.consent.require(gaii, purpose)` | The same, throwing `CONSENT_REQUIRED: purpose` when not |',
    '| `ctx.trust.getScore(gaii)` | An agent\'s trust score; 0 for anything else |',
    '| `ctx.caller` | `{gaii, owner, roles, scopes}` of whoever invoked this action |',
    '| `ctx.caller.scopes` | The scopes the calling credential has. Empty for an owner at their own screen (owners bypass scopes) and on an unattended run, so read `roles` first |',
    '| `ctx.caller.member` | Their standing in the app this extension gates, or null |',
    '| `ctx.caller.isAppOwner` | True when the caller owns that app |',
    '| `ctx.caller.app` | The hosted app the call came from, `owner/file.html`, when an app calls through its app grant (role `app`); the node reads it from the grant, never from the request. Null for the owner in person, an agent, a token, a visitor, a party and a run inside another run |',
    '| `ctx.extension` | `{name, owner}` of THIS extension, from the node\'s own record. An owner-only action compares `ctx.extension.owner` with `ctx.caller.owner` and refuses everyone else |',
    '| `ctx.config` | Your manifest `config:` values, secrets already decrypted. A secret nobody set is `undefined` |',
    '| `ctx.instance` | `{id, config}` when the action runs against a named instance |',
    '| `ctx.log.info/warn/error(msg, data)` | Goes to the node log, not to the caller |',
    '| `ctx.now()` | The run\'s ISO timestamp, FIXED for the whole run |',
    '| `ctx.hash(s)` | FNV-1a 64-bit, 16 hex chars |',
    '| `ctx.notify(message, {title, link, to})` | Notify the caller\'s owner (on an unattended run, the installer). With `to`, another owner, delivered only when they consented. Returns whether it was delivered |',
    '| `ctx.changed({owners})` | Tell the open pages of the named owners (GHIIs of this node; without `owners`, the owner of the caller) that the data this extension serves changed for them. The node sends the live domain `ext:<installer>/<extension name>` to their event streams, with no payload; a page subscribes with `AIMEAT.live.subscribe(["ext:<installer>/<name>"], reload)` and reads again. Call it after a write, so no page polls. Returns how many owners were told; at most 100 a call |',
    '| `ctx.email(to, subject, body)` | Send mail. Allowed to the owner\'s own verified address, or to anyone once that owner has granted this extension an `extension_email` consent. Returns false when it is not allowed or the node has no mail. `to` is one address: for several recipients, call it once per recipient. `body` is plain text and is shown as text; a line that is only `[Label](https://…)` shows as a button, and a line that is only an https address as a link. Past the operator\'s hourly allowance per account (`extensions.email_per_hour`, 200 by default) it throws a message naming that setting |',
    '',
    'Every argument a call needs has to be there. An `undefined` or `null` one makes the call throw',
    '(`ctx.files.write: argument 1 is undefined`) instead of reaching the node as the text "undefined",',
    'so check `input` before you pass it on.',
    '',
    '**An `ext:` key is PUBLIC unless the write says otherwise.** `ctx.memory.set(key, value)` stores a',
    'key that is readable by anyone, with no sign-in, at `GET /v1/memory/ext:{name}/{key}` and through',
    '`AIMEAT.data.getPublic`. Write anything about a person with `{ visibility: \'private\' }`: a member',
    'roster, an applicant\'s note, a per-user summary. Your own `get` and `search` still read a private',
    'key, so it costs the extension nothing; first check that no app or cortex reads that key through',
    '`getPublic`, which answers null for a private key. Two things do not follow on their own:',
    '',
    '- The flag has to be on every write. A later `set` without it stores the key public again.',
    '- Changing the code does not re-secure rows already stored. Rewrite each one once with the flag,',
    '  then read it without a token and expect a refusal.',
    '',
    'To show something to the extension\'s owner and nobody else, keep it private and serve it through',
    'an action that compares `ctx.extension.owner` with `ctx.caller.owner`.',
    '',
    'An action needs a signed-in caller unless it says `public: true` in the manifest; `config.public_access`',
    'does nothing. A public action also answers a visitor with no account (a reader browsing a catalogue):',
    'then `ctx.caller.anonymous` is true, owner, roles and scopes are empty, `ctx.memory.set` and `delete`',
    'throw VISITOR_READ_ONLY, and wallet, files, notify, buy, workspace, ai and email are absent. A public',
    'action takes no price and no `tollMorsels`. To serve data that never changes per caller, you can also',
    'write it with `{ visibility: \'public\' }` and read it from the browser with',
    '`GET /v1/memory/ext:{name}/{key}?soft=1` (null for a key that does not exist yet).',
    'An action that records a person\'s own decision (approve or reject, accept a sale, commit a bid,',
    'open a dispute) says `decision: person` in the manifest. An agent\'s call then runs nothing: it',
    'answers 202 with an approval request the person allows with one press, and the node runs the action',
    'as the person with the input the agent sent. A schedule or workflow step is refused `PERSON_DECIDES`,',
    'and no app tool may bind the action. The person, and an app the person uses, call it as usual.',
    'The node resolves two more facts about a signed-in caller before the run: `ctx.caller.adult`',
    '(`{ verified, method, at }`: a verified adult or not, never a birth date) and `ctx.caller.subscriptions`',
    '(`[{ plan, active_until }]`: the caller\'s running subscriptions to THIS extension\'s plans, which the',
    'extension offers by writing `subscription.plans` = `{ plans: [{ id, title, amount, currency, period_days,',
    'beneficiaries? }] }` in its own memory). Gate adult content and subscribed content on these, never on',
    'something the caller sends.',
    'An extension that gates an app (`config.app`) also gets `ctx.caller.purchases`: the PAID purchases the',
    'call presented, of one product of that app sold once (`[{ purchase, product, refs, uses, valid_until,',
    'test }]`; the app declares products, the buyer needs no account, and `AIMEAT.data.action()` sends the',
    'ids the browser holds). The node read each from its own record, for a visitor too; a refunded, ended or',
    'unknown one is left out. Hand out paid content on',
    '`ctx.caller.purchases.some(p => p.product === "card" && p.refs.includes(input.card))`, never on a',
    'signature, a key or a flag of your own.',
    'A workflow signal reads the OWNER\'s namespace, so it cannot see what an action wrote to',
    '`ext:{name}`: declare `result_to_key` on the extension step, and the engine writes the action\'s',
    'return value there for the signal to read.',
    '',
    '### Which runs get which members',
    '',
    'An action runs in one of four ways (the columns below). A member that way cannot offer is ABSENT, and the guest sees',
    '`undefined`. An unattended run (a schedule, a workflow step, an `on_done` action) has',
    '`ctx.caller.roles` = `[\'operator\']`.',
    '',
    '| Member | A request (`POST /v1/ext/...`) | An agent\'s tool call (`aimeat_extension_invoke`) | A schedule or a workflow step | An `ai.start` job\'s `on_done` action |',
    '|---|---|---|---|---|',
    '| `memory`, `fetch`, `log`, `now`, `hash`, `caller`, `config`, `extension`, `consent`, `trust`, `datapackage`, `calendar` | yes | yes | yes | yes |',
    '| `files` | the caller\'s storage | the agent\'s storage | the installer\'s storage | the installer\'s storage |',
    '| `notify` | reaches the caller\'s owner | reaches the agent\'s owner | reaches the installer | reaches the installer |',
    '| `email` | yes | present, always returns false | yes | yes |',
    '| `wallet.consume`, `wallet.getBalance` | yes | yes | absent | absent |',
    '| `buy` | yes | absent | absent | absent |',
    '| `ai` | when the node runs background jobs | when the node runs background jobs | absent | yes |',
    '| `workspace` | when the manifest declares it | when the manifest declares it | only `appendRows`, `readRows` and `readRow`, with `workspace: { rows: true }` | absent |',
    '| `person` | the caller\'s account, when the manifest declares `person_data` | the same, for the agent\'s owner | the installer\'s own account | the installer\'s own account |',
    '| `instance` | on the instance address | when `instance_id` is passed | when the schedule or step names one | absent |',
    '',
    '**Test the method, not the object, and THROW when it is missing.** `ctx.wallet` is always an',
    'object; on a schedule it is `ctx.wallet.consume` that is undefined, so a guard on `ctx.wallet`',
    'itself never fires. And a schedule, a workflow step and an `on_done` action all record a normal',
    'return as a SUCCESSFUL run, whatever it contains: `return { ok: false }` from a guard is a green run',
    'that did nothing, and nobody is told. A thrown error is a failed run: a schedule records the',
    'message and notifies the owner, and a workflow step goes red or retries.',
    '',
    '```js',
    'if (!ctx.files || !ctx.files.write) throw new Error(\'FILES_NOT_AVAILABLE: ctx.files is not available on this run\');',
    'if (!ctx.config.apiKey) throw new Error(\'API_KEY_NOT_SET: add apiKey in the extension settings\');',
    '```',
    '',
    'On a request or a tool call you may still answer a refusal as data (`{ ok: false, reason }`) when',
    'the caller is meant to read it. In an unattended run, throw.',
    '',
    '**Data about one person** (their city, their preferences, where they stopped) belongs in that',
    'person\'s own memory, not under `ext:{name}`. Declare it at the top level, each with the sentence the',
    'person reads when they are asked:',
    '',
    '```yaml',
    'person_data:',
    '  space: { purpose: "Remembers your city between visits" }',
    '  reads:',
    '    - { kind: memory, pattern: "trip.*", purpose: "Reads the trips you plan with it" }',
    '    - { kind: file, pattern: "receipts/**", purpose: "Reads the receipts you ask it to sum up" }',
    '```',
    '',
    'That gives `ctx.person`. The person allows it once, signed in, on a page of the node; an app, an agent',
    'or your extension cannot. Until then every call but `status()` throws `PERSON_PERMISSION: …` with the',
    'address of that page, and nothing is read or stored. Let it propagate, or give the person the address',
    'in words. They may allow a part, so handle the refusal of each read on its own. In a pattern `*` is one',
    'part and `**` the rest, and both `.` and `/` end a part; one that covers everything is refused at',
    'install. The person is the caller, and in an action somebody bought with `ctx.buy` the buying account:',
    'there `ctx.files.read` refuses a file that is not public, and `ctx.person.readFile` is the way to read',
    'it. When an app or an agent calls, `read` also needs its `memory:read` and `readFile` its',
    '`storage:read`. `ctx.person` is undefined for a visitor. Do not copy what you read into an `ext:` key.',
    '',
    '`ctx.workspace` exists only when your manifest declares it at the top level:',
    '`workspace: { read: true, write: true }` (read alone makes the writers throw PERMISSION). It acts',
    'on the CALLER\'s organism workspace AS THE CALLER, through the same operations',
    'aimeat_workspace_read / _write / _publish perform, so every refusal those make (not a member of',
    'the organism, no contributor grant, an agent token without `memory:write`, a record the locked',
    'schema rejects, an `ifVersion` that no longer matches, the publish gate) reaches your script as a',
    'thrown `CODE: message`. Let it propagate and the caller gets the service\'s status and code; catch',
    'it and answer in your own words. A scheduled run has only the two row calls below. Every call costs one API call. A',
    'record written this way has provenance naming your extension, because a script produced it.',
    '',
    '**Setting up a workspace.** `workspace: { structure: true }` adds `ctx.workspace.createWorkspace` and',
    '`addSpace` (without it they are absent). A setup action calls them instead of answering the chat with',
    'an aimeat_workspace_create or aimeat_workspace_update call to run. They act AS THE CALLER, with the',
    'rules of POST /v1/organisms/{id}/workspaces and POST /v1/organisms/{id}/workspace/spaces: the caller',
    'must be an active member of the organism, a token needs `organism:write`, and a space a contributor',
    'adds waits for the workspace\'s creator (`status: \'pending_approval\'`). Tell the person that, in words.',
    'A stranger who calls a public action creates only what they could create themselves, and a',
    'schedule or a workflow step never has these calls.',
    '',
    '**Rows on a schedule.** `workspace: { rows: true }` gives `ctx.workspace.appendRows`, `readRows` and `readRow`',
    'on a ROW space whose manifest names your extension: `objectTypes[].extensions: [installer/your-extension-name]`,',
    'which an admin of the organism adds. Your installer must be an active member, and the space\'s',
    '`writeRole` applies to them. These calls do not act as the caller, so they work the same on a',
    'request, a schedule and a workflow step, and a row records `ext:<name>` as its writer. On a request,',
    'read `ctx.caller` yourself before you append on someone\'s behalf. Give each row a `rowId` derived',
    'from the source event (`ctx.hash` of its id), so a repeated fetch replaces instead of duplicating.',
    '',
    '**Name the hosts you call.** A top-level `network: { hosts: [api.example.com] }` (with `network` in',
    '`capabilities`) limits `ctx.fetch` to those exact hostnames, and a redirect to any other host is',
    'refused with `Fetch blocked:`. The installer sees the list when they approve the package, so an',
    'extension that names its hosts asks for less trust than one that may reach the whole internet.',
    'When the host differs per install (a customer\'s own server), declare a config field for it and',
    'name it in `network: { host_fields: { SERVER_HOST: required } }` (or `optional`). The package asks',
    'the installer for it before install, its value (one hostname or IPv4 address, optional `:port`)',
    'joins that install\'s list, the approval says "and the host you set in SERVER_HOST", and the owner',
    'changes it later with `aimeat_extension_config_set`, no new version. One bundle serves every buyer.',
    '',
    '**A batch goes in one call, never one record per call.** A run has at most 500 API calls and 5',
    'seconds, and `write` + `publish` cost two calls per record, so 500 records that way cannot finish.',
    '`publishRecords` publishes up to 1000 records in one call and one write, and `deleteRecords`',
    'removes up to 2000 in one call. Each record is decided alone: one that breaks the locked schema',
    'fails with its `violations` and the others are published. Call it with `dryRun: true` first to',
    'show the person what would happen (new, already there, invalid) before anything is written, then',
    'again without it. Keep the ids of what you published (under a batch id in your `ext:` memory) and',
    'an undo is one `deleteRecords` call. `deleteRecords` puts the records in the bin, where each can be',
    'restored for the node\'s grace period: an agent or app token needs `memory:delete` for it,',
    '`memory:write` for the rest. When the organism reviews every publish (its',
    'publish gate is on), `publishRecords` is refused with `GATE_ENABLED`: write drafts for a reviewer.',
    '',
    '**An extension as an AI provider.** Declare `provides: { ai_provider: { ops: [text, embed], models:',
    '[{ id, name, price? }], data_statement, hosts: [api.example.com], auth_header? } }` and one action',
    'per op with the id `ai.<op>` (ai.text, ai.image, ai.speak, ai.transcribe, ai.embed), in the node\'s',
    'fixed shapes: ai.text gets `{ model, messages, maxTokens, temperature }` and answers `{ text,',
    'finishReason, usage: { inputTokens, outputTokens, costUsd? } }`; ai.embed `{ model, input: [texts] }` →',
    '`{ embeddings }`; ai.image `{ model, prompt, size }` → `{ images: [{ data (base64), mimeType }] }`;',
    'ai.transcribe `{ model, audio (base64), mimeType }` → `{ text }`; ai.speak `{ model, text, voice }` →',
    '`{ audio (base64), mimeType, sampleRate?, channels?, sampleFormat? }` (the last three say the PCM',
    'layout: s16le, s16be or f32le). The owner then adds a provider of type `extension` naming it. Run',
    'as a provider, ctx.fetch reaches only the listed hosts and the node adds the owner\'s key there',
    'itself: never read or ask for a key. One run lasts at most the node\'s extension timeout.',
    '',
    '`ctx.notify` without `to` reaches the CALLER\'s owner. Read literally: "notify the owner" means',
    'the owner of whoever just invoked this action, not the owner who installed the extension (only an',
    'unattended run, where nobody invoked it, notifies the installer). So an approval flow cannot use',
    'it to reach the person being approved (at that moment the caller IS the approver, who would only',
    'notify themselves), and a request flow cannot use it to reach the owner (there the caller is the',
    'applicant). `{ to: owner }` reaches another owner only when that owner granted an',
    '`extension_notify` consent naming this extension, and answers false otherwise, so it serves people',
    'who asked to hear from you and nobody else. Telling a person who never agreed is a NODE job: the',
    'node emits it off an event it authorised and whose two parties it verified, which is why approving',
    'a member through an EXCHANGE grant notifies them and an extension cannot.',
    '',
    '`ctx.fetch` returns `text`, never a parsed body. Parse it yourself and handle a non-ok status.',
    'A binary answer read as text is lost, because every byte that is not valid UTF-8 becomes U+FFFD.',
    'Read it with `ctx.fetch(url, { responseType: \'base64\' })`, which returns the bytes as `base64`',
    'under the same ceiling (base64 is a third longer than the bytes it encodes).',
    `It reads at most ${FETCH_READ_MB} MB of one answer. A longer answer makes the call throw`,
    '`RESPONSE_TOO_LARGE: …` and returns none of it, so ask a large source for one page at a time.',
    'A source that has no pages (a national TV guide, a full export) is read under a larger ceiling',
    `the manifest declares: \`limits: { fetch_max_mb: 16 }\`, at most ${FETCH_CEILING_MB}. The number is clamped,`,
    'stored on the record and shown to the installer. A gzipped answer is inflated with',
    '`ctx.fetch(url, { gunzip: true })`; the ceiling counts the bytes as they arrive and again as they',
    'inflate, and an answer that is not gzip comes back as it is, so a 404 page still reads as text.',
    '',
    'GATING AN APP: declare the app in your manifest `config:` as `app: owner/file.html`, and the node',
    'resolves the caller against that app\'s member roster BEFORE your script runs, giving you',
    '`ctx.caller.member` = `{role, level, since, note}` or null, plus `ctx.caller.isAppOwner`. Do NOT',
    'keep your own roster in `ctx.memory`: the roster the node keeps is private, notifies the person',
    'when they are approved or removed, and takes their free access with the role, and none of those',
    'three are things an extension can do for itself. Keep the CAPABILITY vocabulary here (which role',
    'may do what) and read the role from ctx.caller. A role belongs to the PERSON, so a member calling',
    'through their agent resolves to the same row without a second entry.',
    '',
    'ONLY YOUR OWN PAGE: every app the owner allowed `ext:invoke` can call your actions with role `app`,',
    'and `isAppOwner` is true for each of them. An action only your own page may take (approve, send,',
    'pay out) also compares `ctx.caller.app` with `ctx.config.app`, both written `owner/file.html`, and',
    'refuses a role-`app` caller whose app is another: `if (ctx.caller.roles.includes(\'app\') &&',
    'ctx.caller.app !== ctx.config.app) throw new Error(\'OTHER_APP_DENIED: another app called\')`',
    '(a code ending in `_DENIED` answers 403).',
    '',
  ].join('\n');
}

/** The manifest contract, transcribed from services/extension/manifest.ts. */
function manifestSection(owner: string): string {
  return [
    '## The manifest',
    '',
    'One YAML (or JSON) document plus a `scripts` map. Every action names a script that must exist.',
    '',
    '```yaml',
    'metadata:',
    `  name: my-extension           # lowercase, hyphens, unique for ${owner}`,
    '  version: 1.0.0',
    '  description: What this does, in one sentence a buyer would understand',
    `  author: ${owner}`,
    '',
    'config:                        # optional; values arrive as ctx.config',
    '  apiKey:',
    '    type: secret               # encrypted at rest, decrypted only inside the sandbox',
    '    description: The upstream API key',
    '  region:',
    '    type: string',
    '    default: eu',
    '',
    'actions:',
    '  - id: lookup',
    '    method: POST',
    '    path: /lookup',
    '    script: lookup.js          # a key in the scripts map; a leading scripts/ or ./ is dropped on both install routes',
    '    description: Look one thing up',
    '    input:                     # JSON Schema. Published to callers and the market; not enforced',
    '      type: object',
    '      properties:',
    '        businessId: { type: string, description: A Finnish business ID }',
    '      required: [businessId]',
    '    output:',
    '      type: object',
    '      properties:',
    '        name: { type: string }',
    '        found: { type: boolean }',
    '```',
    '',
    'The two schemas are not decoration. An action with an empty `input` or `output` is refused a',
    'market listing (`SCHEMA_REQUIRED`), because a buyer cannot contract for something whose shape',
    'is unstated. They are a promise to the caller, not a check on the caller: the node gives your',
    'script the body as it was sent, so the script checks the fields it reads.',
    '',
    'A description containing `: ` (a colon and a space) must be quoted, or written as a folded block',
    '(`>-`). Unquoted, YAML reads it as a nested map and the install is refused with the line and',
    'column of the colon.',
    '',
  ].join('\n');
}

/** Secrets, transcribed from services/extension-record/secrets.ts. */
function secretsSection(): string {
  return [
    '## Secrets, the only safe place for an API key',
    '',
    'A `config:` field declared `type: secret` is encrypted at rest with AES-256-GCM and decrypted',
    'only just before your code runs. Reads of the extension record show a mask, never the value.',
    'A secret with no value (declared without a `default`, or never set) is `undefined` in',
    '`ctx.config`, so test for it and throw rather than sending an empty credential upstream.',
    '',
    '```js',
    'if (!ctx.config.apiKey) throw new Error(\'API_KEY_NOT_SET: add apiKey in the extension settings\');',
    'const res = await ctx.fetch(url, { headers: { Authorization: `Bearer ${ctx.config.apiKey}` } });',
    '```',
    '',
    'Never put a key in the script, in a memory value, or in a returned object. A consumer buying',
    'your action gets its RESULT and never your credential: that asymmetry is what you are selling.',
    '',
    '**When the key belongs to the PERSON calling, not to the operator, name it instead of reading it.**',
    'Every owner has a vault of named secrets, and a header value written as `{{secret:NAME}}` is',
    'filled in by the node as the request goes out: the caller\'s vault first, then a `type: secret` config of',
    'your own by that name, and if neither holds it the call fails before anything is sent, with',
    '`SECRET_UNKNOWN` naming the header and the secret. Your script never sees the value, so it cannot',
    'log it, return it or write it anywhere; a redirect away from the origin you aimed at drops it.',
    '',
    '```js',
    'await ctx.fetch(url, { headers: { Authorization: "Bearer {{secret:OPENWEATHER_KEY}}" } });',
    '```',
    '',
    'So a `config:` secret is for one credential the operator holds for everyone, and `{{secret:NAME}}`',
    'is for each person\'s own: an extension other people run serves each of them with their OWN key',
    'and holds nobody else\'s. Never collect other people\'s keys into your `type: secret` config.',
    '',
    '**When ONE key serves every caller (a company API key colleagues use through the installer\'s',
    'app), keep it in the INSTALLER\'s vault, not in a `config:` secret.** The installer stores it once',
    'with the host it is for and names it for the extension: `aimeat_extension_config_set { name,',
    'shared_vault_secrets: ["MOUSER_KEY"] }`, or the Extensions page. From then on `{{secret:MOUSER_KEY}}`',
    'takes the installer\'s value for every caller who holds no key of that name, only to that host, and',
    'your script still never sees it. Only the installing account sets it, in person or through an',
    'agent holding `secrets:manage`; a key stored without a host is refused. Every caller spends the',
    'installer\'s key, so check who calls (`config.app` and `ctx.caller.member`) before you call out.',
    '',
    'DECLARE each vault secret your scripts name, the hosts they send it to, and why, beside `network`.',
    'The declaration is public with your extension, the way its source is:',
    '',
    '```yaml',
    'uses_secrets:',
    '  - name: OPENWEATHER_KEY',
    '    hosts: [api.openweathermap.org]',
    '    why: "read the weather for your saved places"',
    '```',
    '',
    'A declared host without a port covers every port of that host; with a port, only that port. The',
    'hosts in your `network:` block count as declared for every secret your scripts name.',
    '',
    'A secret stored with an address goes only there. A secret stored without one is bound to the host',
    'of its first allowed use: through the owner\'s own extension, a first use to a DECLARED host binds by',
    'itself, whoever calls (the owner\'s app, their chat agent, a schedule), when the code was written by',
    'the owner or by an agent holding `secrets:manage`. Any other first use (an undeclared host, code an',
    'agent without `secrets:manage` wrote, or an extension another account installed) is refused with',
    '`SECRET_HOST`; the refusal names a page where the owner allows it with one press. An extension',
    'another account installed never sets a secret\'s address, so tell its users to store the key WITH',
    'its host. Write the name and the host in your manifest description and in every error you return,',
    'exactly as they must be stored: "store OPENWEATHER_KEY for host api.openweathermap.org" on the',
    'Access page (Secrets), or through the person\'s own AI with `aimeat_secret_set { name, value, host }`',
    'when the owner has ticked `secrets:manage` for that agent. Nothing on the node reads a stored value',
    'back, so an app or a document can only contain the placeholder, never the key.',
    '',
  ].join('\n');
}

/** Binary I/O, transcribed from ExtensionCtx.files. */
function filesSection(): string {
  return [
    '## Files, when text is not enough',
    '',
    '`ctx.fetch` gives you text, or base64 with `responseType: \'base64\'`. For bytes that are already',
    'stored on the node (a PDF, an image, a spreadsheet), and for bytes you produce, use the file surface:',
    '',
    '```js',
    'const f = await ctx.files.read(ref);            // { base64, mime, size, key } or null',
    'const saved = await ctx.files.write("out/report.pdf", b64, { mime: "application/pdf" });',
    'return { url: saved.url };                       // hand back the address, not the bytes',
    '```',
    '',
    'Return a reference rather than a payload whenever you can. A megabyte of base64 in a response',
    'is a megabyte through the sandbox boundary, and the caller usually wants a link anyway.',
    '',
  ].join('\n');
}

/** Commerce, transcribed from manifest.ts validateActionPricing + exchange-projection desiredFromExtActions,
 *  plus beneficiary splitting from commerce/beneficiary-{split,designation}.ts. */
function commerceSection(url: string): string {
  return [
    '## Selling it: the block that turns an action into a product',
    '',
    'This is the part most extensions are missing, and without it nothing you build can ever appear',
    'on the market. An action has two values, both in the manifest: an optional money price, and a',
    'pacing amount in morsels per call. Morsels pace how fast an action is used; a morsel is never a',
    'price, so describe it as "2 morsels of pacing per call". Each call debits the pacing amount from',
    'the caller\'s owner: part burns and the rest is credited to you.',
    '',
    '```yaml',
    '  - id: lookup',
    '    # ... method, path, script, input, output as above',
    '    tollMorsels: 2             # the pacing amount: whole morsels per call, 0-100, charged on a money contract too',
    '    commercial:',
    '      payMoney:                # optional money price; leave it out and the call is free',
    '        amount: 50000          # 6-decimal MICRO-units. 50000 = 0.05 EUR. 1 EUR = 1000000',
    '        currency: EUR          # EUR or USD',
    '      exchange: true           # list it on the open market',
    '      usageTerms:',
    '        derivatives: true',
    '        resale: false',
    '        attribution: true',
    '```',
    '',
    'Rules the node enforces, so get them right the first time:',
    '',
    '- At least ONE of the two values: a `payMoney` price or a `tollMorsels` pacing amount. An action',
    '  with neither is not contractable.',
    '- `commercial.payMorsels` is the 3.x name of the pacing amount. It is read as `tollMorsels` until',
    '  4.0.0; write `tollMorsels`.',
    '- `payMoney.amount` is an integer in micro-units and must be positive. Writing `0.05` is a',
    '  five-cent price expressed as zero, and it will be rejected.',
    '- `exchange: true` is what LISTS it. Priced or paced but unflagged means callable under a contract',
    '  you arrange yourself, and invisible on the market.',
    '- A flagged action still needs both schemas and a money price or a pacing amount, or the',
    '  projection skips it and says why (`SCHEMA_REQUIRED`, `NOT_PRICED`).',
    '- A contract is metered in money when the action has a money price; the pacing amount applies',
    '  to every call beside it.',
    '',
    'You do not call a listing endpoint. The manifest IS the listing: write the price, and the',
    'market follows on the next write. Change the price later and the same card updates rather',
    'than a rival one appearing.',
    '',
    '## Sharing what you earn with somebody else',
    '',
    'Sometimes the money you take for a call is not all yours to keep. A lookup service owes the',
    'party it looked up; a dataset owes whoever maintains it. You can route part of YOUR cut to',
    'other accounts, and the buyer is not charged a cent more for it: the share comes out of what',
    'you earned, after the platform fee, never out of their price.',
    '',
    'Declare it once, as the owner, against the coordinate you sell at:',
    '',
    '```bash',
    `curl -X POST ${url}/v1/commerce/beneficiary-splits \\`,
    '  -H "Authorization: Bearer $TOKEN" -H \'Content-Type: application/json\' \\',
    '  -d \'{ "ext": "my-ext", "action": "lookup", "pool_percent": 70, "dynamic": true,',
    '        "beneficiaries": [{ "ghii": "alice@node-id", "weight": 3, "note": "data steward" }] }\'',
    '```',
    '',
    '`pool_percent` is how much of your cut leaves you. `weight` divides that pool: two rows at',
    'weight 1 split it evenly, 3 and 1 split it 75/25.',
    '',
    'That covers a standing arrangement. When WHO deserves a share depends on what the call was',
    'about, set `dynamic: true` and name the destinations from inside the action itself, by putting',
    'a `_revenue` key on what you return:',
    '',
    '```javascript',
    'export default async function (ctx, input) {',
    '  const company = await lookUp(input.businessId);',
    '  return {',
    '    company,',
    '    // Stripped by the node before the buyer sees this. They asked about a company, not about',
    '    // who you share your margin with.',
    '    _revenue: { beneficiaries: [{ ghii: company.ownerGhii, weight: 1 }] },',
    '  };',
    '}',
    '```',
    '',
    'What that key can and cannot do, because the limits are the reason it is allowed at all:',
    '',
    '- It names DESTINATIONS only. There is no way to put an amount, a percent or a currency in it.',
    '  The pool size stays your server-held declaration, so an action can redirect a share you',
    '  already committed and can never enlarge its own payout.',
    '- It is ignored unless the declaration says `dynamic: true`.',
    '- A call that names nobody simply leaves your whole cut with you. The share was never anyone',
    '  else\'s until somebody was named for it.',
    '- A malformed entry is dropped, not fatal. A bookkeeping typo must not deny a buyer the answer',
    '  they already paid for.',
    '',
    'Shares ACCRUE on every settled call and are visible to the beneficiary immediately',
    `(\`GET ${url}/v1/commerce/beneficiary/earnings\`). PAYING one out is a separate, gated act: the`,
    'node refuses until an operator has recorded that the beneficiary may be paid. Accruing to an',
    'unverified account is fine and useful; paying it is how a self-declared claimant would collect',
    'on somebody else\'s identity, so it does not happen by itself.',
    '',
  ].join('\n');
}

/** Install + activate, transcribed from routes/extensions/crud.ts. */
function installSection(url: string): string {
  return [
    '## Installing it',
    '',
    'A finished extension is not installed until you post it. Two ways, same result:',
    '',
    '```bash',
    `# inline, fine for a small one`,
    `curl -X POST ${url}/v1/extensions \\`,
    `  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \\`,
    `  -d '{"manifest":"<yaml>","scripts":{"lookup.js":"export default async function(ctx,input){...}"}}'`,
    '',
    '# presigned, for anything with real code in it: mint a URL, then PUT a zip',
    `curl -X POST ${url}/v1/extensions \\`,
    `  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \\`,
    `  -d '{"mode":"presigned","name":"my-extension"}'`,
    '# -> { upload_url }, then PUT a zip with manifest.yaml at the root and scripts/ beside it',
    '```',
    '',
    `Then activate it: \`POST ${url}/v1/extensions/{name}/activate\`. An installed extension that is`,
    'never activated runs nothing.',
    '',
    'Updating: `PUT /v1/extensions/{name}` replaces in place and keeps the name. It also keeps the',
    'config the owner set with `PATCH /v1/extensions/{name}/config` and names those fields in',
    '`config_kept`; a field nobody set takes the new manifest\'s value.',
    '',
    '**Its owner is part of its address too.** The install answer gives `name` (your `metadata.name`), your',
    '`owner` account and `full_name` (`<account>/<name>`). Every address keeps working with the name:',
    '`POST /v1/ext/{name}/{actionId}`, `ext:<name>` memory, consents. The full name is the exact address:',
    '`POST /v1/ext/{name}/{actionId}` with `{name}` written `<account>%2F<name>`, or',
    '`AIMEAT.data.action(\'<account>/<name>\', id)`.',
    '',
    'When another account already holds the name, yours is installed as `<account>/<name>`, and `warnings` in',
    'the answer says so. An app its owner publishes after that means the owner\'s own extension by the plain',
    'name, for every visitor; an app published before goes on reaching what it reached until its author writes',
    'the full name. Always write the full name in a cortex library, because a call does not say which library',
    'it came from.',
    '',
    '**Who may install.** The owner role, or a principal holding `ext:write`. With',
    '`AIMEAT_EXT_INSTALL_ROLE=operator` only the operator\'s account installs, its agents included. An app running on its',
    'own origin under an app grant CANNOT: `ext:write` is deliberately outside the grantable scope',
    'vocabulary, because an extension is persistent server-side code that outlives the grant that',
    'created it. So an app may write you this manifest, but a human or an authorised agent installs it.',
    '',
  ].join('\n');
}

/**
 * Versions and the dependency map. Every install and update keeps a version; an app pins the one
 * it was built against in the address; the map, read from the served bytes, says who uses what.
 */
function versionsSection(url: string): string {
  return [
    '## Versions, pinning and who uses what',
    '',
    'Every install and `PUT` keeps a snapshot under the manifest\'s `metadata.version`. The bare address',
    '`POST /v1/ext/{name}/{actionId}` runs the latest; `POST /v1/ext/{name}@{version}/{actionId}` runs that',
    'kept version\'s code with the live settings. An app or a cortex built against one version keeps',
    `running it after the extension changes. \`GET ${url}/v1/extensions/{name}/versions\` lists them.`,
    '',
    'The rule: a kept version never changes its code. A fix is a new patch version (1.2.0 becomes 1.2.1);',
    'other code uploaded under a version already kept is refused with 409 VERSION_EXISTS. A fix that',
    'changes no input or output keeps callers working on the bare address; a change that would break a',
    'caller is a NEW minor or major version, and the caller decides when to upgrade. When you write',
    'code that calls an extension, pin the version you tested against (`@1.2.0`) unless the owner asks',
    'for the latest.',
    '',
    `Before building, read \`GET ${url}/v1/dependencies\`: which extensions and cortexes exist here and`,
    'who uses them (the map is read from the served source at publish and install, never written by',
    'hand). Reuse what exists; extend it with a new version rather than a copy. `GET /v1/extensions`',
    'returns the same as `used_by` on every row, and `GET /v1/apps` returns `requires` on every app.',
    '',
  ].join('\n');
}

/** The finish line, in the same spirit as the app prompt's "before you call it done". */
function verifySection(url: string): string {
  return [
    '## Before you call it done',
    '',
    '1. **Invoke it for real.** `POST /v1/ext/{name}/{actionId}` with a body that matches your input',
    '   schema, and read what comes back. A manifest that validates is not an action that works.',
    '2. **Make it fail.** Send a missing required field and a bad upstream response. An action that',
    '   returns `undefined` on an error path is one a buyer cannot tell from an empty answer.',
    '3. **Check the listing** if you priced it: `GET /v1/exchange/offerings?q={name}`. If it is not',
    `   there, run \`POST ${url}/v1/exchange/reconcile\` with \`{"dry_run":true,"ext":"{name}"}\` and`,
    '   read the `skipped` reason. It always says why.',
    '4. **Say what it does in the description.** It is the text a buyer reads before paying, and it',
    '   is the only thing standing between your work and someone scrolling past it.',
    '',
  ].join('\n');
}

/**
 * Build the canonical extension prompt.
 * `body` is the platform core the Extensions tab wraps; `full` is what an agent uses unchanged.
 */
export function buildExtensionPrompt(
  config: AimeatConfig,
  opts: ExtensionPromptOpts = {},
): { full: string; body: string } {
  const url = config.baseUrl || 'https://aimeat.io';
  const owner = opts.owner || 'your-account';
  const lang = opts.lang || 'en';

  const body = [
    '# Build an AIMEAT server extension',
    '',
    'A server extension is sandboxed code that runs ON the node, in the owner\'s name, reachable as',
    'an HTTP action. It is how a capability becomes something other people can call, and price.',
    '',
    `Node: ${url}`,
    `Owner: ${owner}`,
    '',
    sandboxSection(),
    manifestSection(owner),
    secretsSection(),
    filesSection(),
    commerceSection(url),
    installSection(url),
    versionsSection(url),
    verifySection(url),
  ].join('\n');

  const full = [
    lang && lang !== 'en'
      ? `Write the extension's own user-facing text in ${lang}. These instructions stay in English.`
      : '',
    opts.idea ? `What it should do: ${opts.idea}\n` : '',
    body,
  ].filter(Boolean).join('\n');

  return { full, body };
}
