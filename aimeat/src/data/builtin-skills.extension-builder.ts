/**
 * @file src/data/builtin-skills.extension-builder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-extension-builder` built-in skill: how an AI builds, installs, prices and
 *   verifies a sandboxed server extension. The full `ctx` table and manifest reference stay in the
 *   node's served build prompt (GET /v1/prompts/build-extension, services/builder/extension-prompt.ts);
 *   this skill is the path through it and the rules a builder gets wrong.
 *
 *   WHY A BUILT-IN. Until 2026-10-11 the skill existed only as an operator-published copy on
 *   aimeat.io (1.0.0, 2026-07-27), so every other node had none, and its selling section still
 *   priced an action in morsels. The AI-facing half of docs/manuals/service-extensions-manual.md
 *   (writing scripts, the ctx rules, instances, schedules, best practice) moved here in the same
 *   change, corrected: top-level helpers are kept (services/extension/runtime.ts transformScript,
 *   since 2026-07-18), an update is PUT /v1/extensions/{name} in place, `instance_scope` on a
 *   manifest schedule does not exist, there is no /v1/federation/capabilities route, and a morsel
 *   is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). A
 *   skill ships with every installation and seeds by hash (services/skill/seeds.ts).
 *
 *   WHAT IT MUST AGREE WITH. services/builder/extension-prompt.ts (the canonical table it points
 *   to), services/extension-record/ctx-contract.ts (ctx members), services/extension/manifest.ts (manifest
 *   validation, tollMorsels, commercial, the 4.0.0 refusal of payMorsels), routes/extensions/
 *   paywall.ts and pacing.ts (who pays what per call), routes/extensions/crud.ts and instances.ts
 *   (install, PUT redeploy, instances), services/extension/schedules.ts (schedule fields),
 *   services/schedule/write.ts (instance_id on POST /v1/schedules), config.ts (the limits and
 *   AIMEAT_EXT_INSTALL_ROLE).
 * @structure EXTENSION_BUILDER_SKILL_ENTRY
 * @usage import { EXTENSION_BUILDER_SKILL_ENTRY } from './builtin-skills.extension-builder.js';
 * @version-history
 *   2026-12-30 — Section 3: which malformed manifest fields a refused install names together, and which one at a time.
 *   2026-12-29 — Section 2, step 7: changed code takes a new version (409 VERSION_EXISTS), and an update
 *     removes the operator's email permission and says so (services/extension/email-policy-ask.ts).
 *   2026-12-29 — Section 4: an action's answer stays small (a summary, lists in pages with their total),
 *     and each action script carries only the helpers it uses. Section 7: a manifest schedule runs for
 *     the installer; a reminder for each user is a calendar event. Section 8: an action that hands out
 *     something paid carries its own money price. coversPitfalls names the learned pitfalls the
 *     sections say. Additive.
 *   2026-12-26 — Section 2: who reads the config values the owner set (services/extension/config-shown.ts).
 *   2026-12-25 — A call waits its turn on a full run pool; the install limit is the one per account (100).
 *   2026-12-26 — Section 2 is two lines shorter, so the skill stays under 500 lines; no rule changed.
 *   2026-12-25 — Section 2: a name another account holds is installed as `<account>/<name>`, and whose a
 *     plain name is in an app and in a library; the 409 AMBIGUOUS_NAME it named is gone.
 *   2026-12-26 — Section 3: person_data and ctx.person, an extension's space in a person's memory and the
 *     reads the person allows. Its bullet and the one before it are one line each, for the 500-line limit.
 *   2026-12-25 — Section 9: the permissions ctx.files and ctx.datapackage ask of the app or agent that calls.
 *   2026-12-25 — commercial.payMorsels is named as refused.
 *   2026-12-25 — A named refusal's status: QUOTA_EXCEEDED answers 413.
 *   2026-12-25 — An agent holding secrets:manage changes a secret's address and answers an extension's question,
 *     except one its own call or its own extension asked (security review, items E2.1 and E2.2).
 *   2026-12-23 — What a manifest schedule's cron, time zone and input must be (security review portion 40).
 *   2026-12-23 — The node contacts a Central only for an app (an extension's calls, a service's roles); the skill said it never connects.
 *   2026-12-21 — A named refusal's status: _CLOSED, _EXPIRED, _TAKEN and ALREADY_ answer 409, _NOT_YOURS,
 *     _NOT_OWNER and _NOT_ALLOWED 403 (services/extension-access/script-refusal.ts).
 *   2026-12-20 — Section 11: a person's roles in the service, given per app with aimeat_app_msc_roles
 *     and carried in the signed claim (services/app/msc-roles/).
 *   2026-12-20 — Section 4: ctx.caller.app, and how an action only the extension's own page may take
 *     refuses another app of the same owner (audit finding F-ba3dfaa0e2).
 *   2026-12-18 — Section 4: an action an app tool sells refuses a visitor (401) and an app's registered
 *     person (PARTY_CANNOT_PAY). Section 10: a person signed in from another node installs nothing here.
 *     Read against crud.ts (lean list, the one install rule) and instances.ts (the manager's reading of
 *     a bare name, the PATCH that writes on the row it read): neither changes a sentence of the skill
 *     (security review portion 27).
 *   2026-12-18 — Section 7: the activate answer names a manifest schedule left out at
 *     schedules.max_per_owner (SCHEDULE_LIMIT warning). Read against crud.ts and schedules.ts.
 *   2026-12-18 — Sections 4, 7 and 10: the ctx.log line budget and size, SEARCH_TOO_LARGE, the schedule
 *     limits a manifest schedule meets, and the action count and stored code ceiling (security review portion 26).
 *   2026-12-17 — The commercial block may hold a free trial (trial: calls, perDay), federation phase A.6.
 *   2026-12-16 — Section 8: one action sold as several app tools; a direct call settles one held tool
 *     and runs with its lockedInput (services/extension-access/paywall.ts 3.5).
 *   2026-12-15 — Section 11: msc_service_list before a new service (microservices.look_first).
 *   2026-12-15 — Section 11: a whole application on a Central's own address is skill aimeat-msc-applications.
 *   2026-12-14 — Section 9: ctx.files.write's visibilities, 'owner' among them, and how an agent names such a file.
 *   2026-12-14 — Section 3: `workspace.structure`, createWorkspace and addSpace as the caller.
 *   2026-12-12 — Section 11: on a Central with people, the access request carries the person's email
 *     and becomes an invitation, and the AI gets its key with a device code the person approves.
 *   2026-12-10 — Section 9: one key for every caller, the installer's own vault secret named with
 *     shared_vault_secrets (services/extension/shared-vault-secrets.ts).
 *   2026-12-08 — Section 11: the extension calls the service with `attest: true`, the node-signed
 *     caller claim (services/extension/caller-attestation.ts), instead of an `x-person` header the
 *     script writes, which nothing proves.
 *   2026-12-08 — Section 11: data volume is measured against the row spaces too, which
 *     aimeat_appdev_overview's `microservices.stores_first` names with the node's limits.
 *   2026-11-21 — Section 3: a refused install names every manifest problem at once. Section 5: a run's
 *     ctx call count, ctx.memory included.
 *   2026-11-21 — Section 4: `decision: person` on an action that records a person's own decision; an
 *     agent's call waits for the person's one-press approval (services/extension/internal/person-decision.ts).
 *   2026-11-15 — A write lands in the owner's namespace "however the code was started", not "on every road".
 *   2026-11-09 — Section 5: an extension signals a change to named owners' pages with ctx.changed;
 *     the line said an extension had no way to reach an app.
 *   2026-11-08 — "Name a refusal" says EXTENSION_REFUSED with the script's code as `reason`
 *     (instruction audit re-check, round 2).
 *   2026-11-08 — "Name a refusal": a script's `CODE: …` error reaches the caller with its code and a
 *     4xx where the code is the caller's doing (services/extension-access/script-refusal.ts).
 *   2026-11-07 — Section 11: when an extension is not enough, a service on a Microservices Central
 *     (services/appdev/internal/microservices.ts names which): the criteria, the access request, the keys per
 *     scope, the extension that calls the service, and the data map row. Section 5 points to it.
 *   2026-11-01 — Section 4: an extension that gates an app answers the people registered to it
 *     without an account, with ctx.caller.party (WP9d).
 *   2026-11-01 — Section 8: `commercial.deliversData`, and the node's proposal from the output schema (plan D5.5).
 *   2026-10-30 — Section 9: a file linked from a workspace record opens to the members; ctx.files.read
 *     answers visibility and workspaceRef.
 *   2026-10-29 — Section 10: with install role operator a package's extensions wait switched off for an
 *     operator's one press (409 AWAITING_OPERATOR on activate), and names starting with aimeat- answer
 *     409 NAME_RESERVED (secaudit2026oct26 round 8c). Read against crud.ts's activate and install changes.
 *   2026-10-25 — Section 2: the owner is part of the address too (`owner`, `full_name`), every bare
 *     address keeps working, and when the full name is needed (owner namespaces wish, secaudit2026oct22;
 *     reworded 2026-10-26 when the owner became additive).
 *   2026-10-25 — Section 10: with AIMEAT_EXT_INSTALL_ROLE=operator only the operator's account writes
 *     extension code, its agents included; another account's agent holding ext:write is refused
 *     (Jouni, 2026-10-25, secaudit2026oct22 lead 128).
 *   2026-10-25 — Section 9: the owner's "Ask me before my secret is sent to a new address for the first
 *     time" decides whether an agent's code and host field ask first; off, they use the owner's rights
 *     (secaudit2026oct22). Read against crud.ts's emailPolicy change: the skill names no emailPolicy rule.
 *   2026-10-25 — Section 9: a host field value counts as declared only when the owner in person or a
 *     secrets:manage principal set it (secaudit2026oct22).
 *   2026-10-24 — The ctx rules: a binary answer is read with `responseType: 'base64'` (jussil riistakartta).
 *   2026-10-21 — Section 9: code installed before the rules keeps the old first use until it is written
 *     again; through living-hooks only the operator's list binds by itself (Jouni, 2026-10-21).
 *   2026-10-21 — Section 9: a declared host without a port covers every port; `network:` hosts count as
 *     declared; only the owner signed in changes an address a secret already has.
 *   2026-10-21 — Section 9: declare `uses_secrets`; a first use to a declared host binds by itself for
 *     a trusted code writer; every refused first use names the owner's one-press allow page; tell users
 *     to store a key "for host X" (secaudit 2026-10, v58 and v59 follow-up).
 *   2026-10-25 — A call past the operator's run slots answers 503 EXTENSION_RUNS_BUSY with Retry-After
 *     (secaudit2026oct22, lead 817).
 *   2026-11-01 — ctx.email's body: a `[Label](https://…)` line is a button and a bare https line a link
 *     (services/email-text-links.ts).
 *   2026-10-25 — ctx.email takes one recipient per call, within the account's hourly allowance
 *     (extensions.email_per_hour; secaudit2026oct22, lead 325).
 *   2026-10-25 — The operator's limits on one namespace's data and on the copies of one extension
 *     (extensions.namespace_max_mb, extensions.max_instances; secaudit2026oct22, lead 750).
 *   2026-10-21 — Section 9, v58 as Jouni amended it: `{{secret:NAME}}` reads the caller's own vault
 *     for every extension the caller runs (bring your own key), a secret with a host goes only there,
 *     and a secret with no host is never bound through another account's extension.
 *   2026-10-21 — Section 7:an `extension` schedule asks ext:invoke and its maker at each fire.
 *     Section 9: `{{secret:NAME}}` reads the caller's vault only for an extension the caller's account
 *     installed, and who may make a vault secret's first use (secaudit 2026-10, v58 and v59,
 *     services/extension-secret-authority.ts, services/schedule-gate.ts).
 *   2026-10-20 — An unattended ctx.files.read can be narrower than the attended one, because the owner
 *     chooses whose reach it uses per extension (Jouni, 2026-10-20).
 *   2026-10-18 — How an extension reads the answer of its ctx.ai.start job: input.result, ctx.ai.result.
 *   2026-10-18 — A `public: true` action answers a visitor, read-only; ctx.caller.adult and
 *     ctx.caller.subscriptions (Comicland v3 A-7, A-3, A-5).
 *   2026-10-16 — A run ends at a wall-clock limit, waiting included (QA audit S7-02).
 *   v2.1.0 — 2026-10-12 — Instances: calling an action asks ext:invoke, reading the instances ext:invoke or
 *     ext:write (the REST scope gates of 4.0.0, auth/rest-scope-gate.ts).
 *   v2.0.0 — 2026-10-11 — Built in, extended with the AI half of the service-extensions manual,
 *     and selling rewritten to a money price plus a pacing amount (docs audit phase 2).
 */
import type { PitfallCover } from './appdev-pitfall-types.js';

/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public'; coversPitfalls?: readonly PitfallCover[] };

export const EXTENSION_BUILDER_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'aimeat-extension-builder',
  visibility: 'public',
  // The learned appdev pitfalls the sections say (services/appdev/internal/pitfall-covers.ts).
  coversPitfalls: [
    {
      at: 'node:aimeat-extension-builder#4',
      pitfalls: ['data/extension-memory-1000-keys-fold-and-shard', 'ext/app-tool-answer-grows-with-data', 'ext/shared-helper-per-action-bloats-extension'],
    },
    { at: 'node:aimeat-extension-builder#7', pitfalls: ['ext/extension-schedule-installer-only'] },
    { at: 'node:aimeat-extension-builder#8', pitfalls: ['ext/paid-action-needs-its-own-price'] },
  ],
  skillMd: `---
name: aimeat-extension-builder
description: Build, install, price and verify a sandboxed server extension on an AIMEAT node over MCP (the aimeat_extension_* tools) or REST. The path for any "make an extension", "call an outside API from the node", "run this on the node on a schedule" or "sell this capability" request. Covers fetching the canonical build spec, the manifest essentials, the script rules builders get wrong, what an extension cannot do, instances, schedules, secrets, the money price and the pacing amount, who may install, how to prove it works, and when the work belongs in a service on a Microservices Central instead. Use whenever a capability must run server-side, hold a secret, or be sold.
license: MIT
metadata:
  audience: agent
---

# Building AIMEAT server extensions

An **extension** is sandboxed code that runs **on the node**, one script per action, reachable as
\`POST /v1/ext/{name}/{action}\`. It is the answer when something cannot run in a browser: an
outside call that needs a credential, work that must run when no tab is open, data only the node
should compute, or a capability you intend to **sell**. An app never calls an extension directly:
the app calls a cortex method, and the cortex calls the extension.

## 1. Fetch the canonical spec first

The node serves the authoritative specification, the one source for the \`ctx\` table (which run
gets which member), the manifest, secrets, files, selling and installing. Fetch it before you write
anything, every time; it changes:

\`\`\`
GET /v1/prompts/build-extension          the spec
GET /v1/app-grants/scopes                what an app grant may hold (ext:write is not there)
GET /v1/exchange/offerings?q=<name>      whether somebody already sells this
\`\`\`

**Research before building.** \`aimeat_appdev_overview\` lists the person's apps and extensions in one
call, \`aimeat_extension_list\` what is installed, and the offerings what is for sale. When the work is
"fetch something every morning", load \`node:aimeat-recurring-work\` first: one of the person's agents
may already do it.

## 2. Workflow

1. **Fetch the spec** (section 1).
2. **Write the manifest and the scripts**: one YAML document and a map of script path to source.
3. **Install**: \`aimeat_extension_install\` with \`manifest\` and \`scripts\` (omit both to get an
   \`upload_url\` for a ZIP with \`manifest.yaml\` at the root; use that for anything with real code
   in it). REST: \`POST /v1/extensions\` with \`{ manifest, scripts }\`.
4. **Activate**: \`aimeat_extension_activate\` (REST \`POST /v1/extensions/{name}/activate\`). An
   uploaded extension installs inactive and runs nothing until then. Activation registers its
   schedules and runs the \`@activate\` ones.
5. **Set its secrets**: \`aimeat_extension_config_set\` for a \`type: secret\` config field.
6. **Invoke it for real**: \`aimeat_extension_invoke\` with \`extension_name\`, \`action_id\`, \`input\`
   (and \`instance_id\` for an instance). Then make it fail once on purpose.
7. **Update in place**: \`aimeat_extension_install\` with \`update: true\`, or
   \`PUT /v1/extensions/{name}\`. It replaces the manifest and scripts and keeps the \`ext:{name}\`
   memory, the instances and the activation. Never DELETE and reinstall to update: that loses them. **Changed code takes a new \`metadata.version\`**, a fix too (1.2.0 becomes 1.2.1): other code under a version already kept answers 409 \`VERSION_EXISTS\`.
   An update also keeps the config the owner set (\`aimeat_extension_config_set\`), secrets included,
   and names the fields in \`config_kept\`; a field nobody set takes the new manifest's value. A value the owner set
   is shown to the owner and the operator only, so a page other people open gets it from an action, never from the extension's detail. One value is not kept: \`emailPolicy: unrestricted\`, the operator's permission to email any address, belongs to the code it was given to. An update removes it, unless an operator updates with a manifest that names it, and the answer says so: \`approval_request\` (the operators are asked about the new code), or a line in \`warnings\` when an operator updates.

**The owner is part of the address too.** The install answer gives \`name\` (the \`metadata.name\`),
\`owner\` (the installing account) and \`full_name\` (\`<account>/<name>\`), the exact address:
\`/v1/ext/<account>%2F<name>/{action}\` or \`AIMEAT.data.action('<account>/<name>', id)\`. The plain name works
too. A name another account holds or has removed is installed as \`<account>/<name>\`, and \`warnings\` says so:
an app published later means yours by the plain name; an older app or a browser library writes the full name.

## 3. Manifest essentials

- \`metadata\` holds \`name\`, \`version\`, \`description\` and \`author\`; all four are required. A refused
  install names every missing or malformed field of \`metadata\` and the actions together, so fix them all before the next try; a wrong \`limits\`, \`required_apis\` or \`federation\` is named one field at a time.
- Every action needs \`id\`, \`method\`, \`path\` and \`script\`, and declares \`input\` and \`output\`
  schemas: a buyer contracts against them, and an action without both is not listed for sale.
- \`capabilities: [network, ai, email, payments]\` at the top level: what the scripts may do beyond
  their own memory. Without \`network\`, \`ctx.fetch\` throws \`CAPABILITY_NOT_DECLARED\`; without the
  others, \`ctx.ai\`, \`ctx.email\` and \`ctx.buy\` are \`undefined\`. \`network: { hosts: [api.example.com] }\`
  limits \`ctx.fetch\` to those hosts. \`ctx.email(to, subject, body)\` takes one address per call
  (several recipients: one call each), and one account's extensions send at most
  \`extensions.email_per_hour\` (200 by default) in an hour; past it the call throws naming it.
  The body is plain text and shows as text: a line that is only \`[Label](https://…)\` becomes a
  button, and a line that is only an https address a link.
- \`workspace: { read: true, write: true }\` gives \`ctx.workspace\`, which acts on the caller's
  organism workspace as the caller.
- \`workspace: { structure: true }\` adds \`ctx.workspace.createWorkspace(orgId, { name, objectTypes, kind, purpose, schemas })\` and \`ctx.workspace.addSpace(orgId, wsId, spaces)\`, also as the caller: a setup action makes the workspace itself instead of handing the chat a create or update call to run. The caller must be a member of the organism and a token needs \`organism:write\`. A space a contributor adds answers \`status: 'pending_approval'\` until the workspace's creator approves it.
- \`person_data: { space: { purpose }, reads: [{ kind: memory | file, pattern, purpose }] }\` gives \`ctx.person\`: a private space of the extension's own in the memory of the person it runs for (\`get\`, \`getVersioned\`, \`set\`, \`list\`, \`delete\`), and \`read(key)\` and \`readFile(key)\` for what a pattern covers. Keep anything about one person there, not under \`ext:{name}\`. The person allows it, signed in; no app and no agent can. Before that a call throws \`PERSON_PERMISSION\` with an address: give the person that address and say in words what the extension wants to keep or read, then call again. \`aimeat_extension_permissions\` lists what the person's extensions may use and what they used. In an action somebody bought, the person is the buying account, and \`ctx.person.readFile\` is the only way to a file of theirs that is not public.
- Write it in YAML **block style**. A flow mapping with a comma inside a value breaks the value and
  the install fails; quote a description that contains \`: \`.
- \`federation.advertise\` is stored with the extension and read by nothing yet.

## 4. Script rules builders get wrong

- One \`export default async function (ctx, input)\` per file. **Helpers declared above it are kept**
  (top-level \`const\` and \`function\` work). There is no DOM, no Node built-in, no timer and no
  network except \`ctx.fetch\`.
- **The node does not check \`input\` against the action's schema.** Check every field you read and
  throw when it is wrong.
- **Name a refusal, so the caller can act on it:** \`throw new Error('ORDER_NOT_FOUND: no order
  1234')\`. An error that starts with an UPPER_SNAKE code and a colon reaches the caller as the
  node's code EXTENSION_REFUSED, with your code in \`error.details.reason\` and in the message. Your
  code sets the status: CONFLICT, _CLOSED, _EXPIRED, _TAKEN or ALREADY_ 409; NOT_FOUND 404; FORBIDDEN,
  DENIED, READ_ONLY, _NOT_YOURS, _NOT_OWNER or _NOT_ALLOWED 403; INVALID or _REQUIRED 400; QUOTA_EXCEEDED 413; else 500. Any other error is
  EXTENSION_ERROR 500, the shape of a fault. The response code is always the node's, so a caller
  who reads it knows the node answered, and a caller who reads \`reason\` knows your script did.
- **On a schedule, a workflow step or an \`on_done\` callback, a normal return is a success** whatever
  it contains, so a failed precondition must \`throw\`.
- \`ctx.ai.start\` writes its answer into the owner's namespace, which \`ctx.memory.get\` does not reach.
  The \`on_done\` action gets it as \`input.result\` (\`input.result_too_large: true\` past 64 kB), and
  \`ctx.ai.result(job_id)\` reads it at any later time. Never make the answer public to read it.
- An \`undefined\` or \`null\` argument to a \`ctx\` call throws, naming the method.
- \`ctx.fetch(url, opts)\` answers \`{ status, ok, text, headers }\`. \`text\` is the body as a string:
  \`JSON.parse(res.text)\`; there is no \`json()\`. It reads at most 4 MB of one answer. A binary
  answer (an image, a map file) needs \`{ responseType: 'base64' }\`, which returns the bytes as
  \`res.base64\`; read as text, every byte that is not valid UTF-8 is lost.
- \`ctx.log\` is \`{ info, warn, error }\`, not a function. Log calls cost no API call. A run writes at
  most as many lines as its host calls (500 by default); past that one line says so and the rest are
  dropped, and the run goes on. A message is cut at 2000 characters, and data longer than 4000
  characters as JSON is logged as its length.
- \`ctx.memory\` is the extension's own namespace, \`ext:{name}\`. **A key is public unless the write
  passes \`{ visibility: 'private' }\`**: pass it on every write that holds personal data. Write one
  key per period or per collection, never one per item: the namespace holds 1000 keys by default.
  An operator may also limit the data one namespace holds (\`extensions.namespace_max_mb\`, no limit
  by default): past it a new key is refused with a message naming the setting, and updating an
  existing key still works, so fold new data into the keys you have.
- \`ctx.now()\` is the run's start time, fixed for the run; \`ctx.hash(s)\` is the FNV-1a hash an app
  can compute the same way.
- A run has 500 host calls and 5 seconds by default (\`AIMEAT_EXT_MAX_API_CALLS\`,
  \`AIMEAT_EXT_TIMEOUT_MS\`, which counts the script's own running time). The whole run, waiting on
  host calls included, ends at twelve times that limit, at least one minute, so a run that awaits
  something that never answers fails instead of hanging. A call to an action while the node already
  runs as many as its operator allows (\`extensions.run_slots\`, 64; \`extensions.run_slots_per_account\`,
  16) is answered 503 \`EXTENSION_RUNS_BUSY\` with \`Retry-After\`: an app or agent retries after it.
  When it is the node's number that is full, the call first waits its turn for up to ten seconds.
  \`ctx.memory.search(prefix)\` returns values too, so do not read each key
  again. A search whose records hold more than the sandbox's memory (64 MB by default) is refused
  with \`SEARCH_TOO_LARGE\`: search a narrower prefix. Many workspace records go through
  \`ctx.workspace.publishRecords\` in one call.
- The sandbox starts fresh for each call. All state is stored in memory.
- **Keep an answer the size of a summary.** An AI reads it, and an answer that grows with the data stops fitting its client: answer the counts first, give a list only when asked, in pages (\`limit\` with a small default, the total, where the next page starts), with a filter so one row is one call. **Each action script carries only the helpers it uses:** a shared helper file put into every action is stored once per action, and the node takes an install request of at most 5 MB by default.
- Check the caller in the script: \`ctx.caller.roles\` (an owner in person has \`['owner']\` and no
  scopes, an unattended run has \`['operator']\`), \`ctx.caller.scopes\` (what an agent's or app's
  credential holds). The node also resolves \`ctx.caller.adult\` (\`{ verified, method, at }\`, never a
  birth date) and \`ctx.caller.subscriptions\` (the caller's running subscriptions to this
  extension's plans): gate adult and subscribed content on these, never on the input.
- An extension that gates an app (\`config.app\`) also gets \`ctx.caller.purchases\`: the paid
  purchases the call presented, of one product of that app sold once to a buyer with no account
  (\`[{ purchase, product, refs }]\`; the owner declares products with \`aimeat_app_manage\` action
  \`products_set\`, and \`AIMEAT.data.action()\` sends the ids the browser holds). Set for a visitor
  too. Hand out paid content on it; never write a payment check or a signature of your own.
- An action needs a signed-in caller unless the manifest says \`public: true\` on it. A public action
  also answers a visitor with no account, read-only: \`ctx.caller.anonymous\` is true, memory writes
  throw VISITOR_READ_ONLY, and the capabilities that act for a person are absent. It takes no price
  and no \`tollMorsels\`. Use it for what a stranger may read: a catalogue, a free episode. An action
  an app tool sells (a money price or a pacing amount on the tool) asks a visitor to sign in (401) and
  refuses a person registered to the app (403 \`PARTY_CANNOT_PAY\`), as for a priced action: neither
  has an account to pay from.
- An action that records a person's own decision (approve or reject a post, accept a sale, commit a
  bid, open a dispute) says \`decision: person\` in the manifest. The person signed in, and an app
  the person uses, call it as usual. An agent's or an ecosystem app's call does not run it: the node
  answers 202 with an approval request (\`status: awaiting_owner\`, \`approve_url\`), the person allows
  it with one press, signed in themselves, and the node then runs it as theirs with exactly the input
  the agent sent. A schedule, a workflow step and any other run with nobody present are refused
  \`PERSON_DECIDES\`, and an app tool manifest that binds the action is refused at the write. So give
  the AI actions that prepare a draft and read the status, and keep the decision in the app's own
  control. Any other value of \`decision\` is refused at install.
- An extension that gates an app (\`config.app\`) also answers the people registered to that app
  without an account (aimeat-parties), when they call it with the app's sign-in: \`ctx.caller.party\`
  names the person (\`ref\`, \`name\`, \`displayName\`, \`app\`), \`gaii\` and \`owner\` are their identity
  \`party:<owner>/ap-…@<node>\`, \`ctx.caller.member\` is their row on the app's roster, and
  \`isAppOwner\` is false. Memory writes work; the capabilities that act for an account are absent,
  and a priced action refuses them. Decide on \`ctx.caller.member.role\` as for everybody else.
- Every app the owner allowed \`ext:invoke\` can call an action with role \`app\`, and \`isAppOwner\`
  is true for each of them. \`ctx.caller.app\` names the app the call came from, \`owner/file.html\`,
  read by the node from the app grant, never from the request; it is null for every caller that is
  not an app (the owner in person, an agent, a token, a visitor, a party, a run inside another run).
  An action only the extension's own page may take (approve a reply, send, pay out) compares it with
  \`ctx.config.app\`, both written \`owner/file.html\`, and refuses another app:
  \`if (ctx.caller.roles.includes('app') && ctx.caller.app !== ctx.config.app) throw new Error('OTHER_APP_DENIED: another app called')\`
  (a code ending in \`_DENIED\` answers 403).

## 5. What an extension cannot do

- **Act on the node in the caller's name.** There is no \`ctx.api\` and no \`ctx.task\`, and
  \`ctx.fetch\` sends no session. An agent's task is created by the cortex in the person's session
  (\`POST /v1/agents/{name}/tasks\`); work the extension leaves for an agent goes into a workspace
  record with \`ctx.workspace\` (skill \`aimeat-workspace-contracts\`).
- **Push data to an app.** An extension sends a signal, never the data: \`ctx.changed({ owners })\`
  tells the open pages of the named owners (GHIIs of this node; without \`owners\`, the owner of the
  caller) that the extension's data changed for them. The node sends the live domain
  \`ext:<installer>/<extension name>\` to their event streams, the app subscribes to it with
  \`AIMEAT.live.subscribe\` and reads again through an action. Call it after a write, so no page
  polls. \`ctx.notify(message, opts)\` sends a notification to a person; it is not an app channel.
- **Take a payment in morsels.** \`ctx.wallet.consume\` burns the caller's morsels and credits nobody.
  A morsel paces use and is never a price, a fee or a currency, so a script never charges a price
  with it. Pacing and money are declared on the action (section 8), and the node charges them.
- **Read another namespace's private data.** \`ctx.memory.getPublic(namespace, key)\` reads only
  public keys. Translations and settings are the person's data: the cortex reads them from the
  owner namespace, and nothing copies them into \`ext:\`.
- **Run long, stay up, or load what the sandbox cannot.** One run has a CPU time and a memory limit
  and a number of ctx calls (\`limits.max_api_calls\`, each \`ctx.memory\` call counted), nothing stays
  running between runs, and only JavaScript loads. Work that needs more belongs in a
  service of its own: section 11.

## 6. Instances

With \`instances: { supported: true, config_per_instance: { ... } }\`, one installation serves several
independent copies. Create one with \`POST /v1/extensions/{name}/instances\` \`{ id, config }\` (the
installer or the operator). Call it at \`POST /v1/ext/{name}/{instanceId}/{action}\`. Calling an
action asks \`ext:invoke\` of an agent or an app, and reading the instances asks \`ext:invoke\` or
\`ext:write\` (node 4.0.0 refuses a call without that scope; before that it works and says it is
deprecated), so an app that calls an extension through its cortex declares \`ext:invoke\`. Each instance
has its own namespace, \`ext:{name}.{instanceId}\`, and the script reads \`ctx.instance.config\`. A
\`type: secret\` field in the instance config is encrypted per instance: bring-your-own-key per tenant.
An operator may limit the copies one extension has (\`extensions.max_instances\`, no limit by
default); past it the create answers 409 \`LIMIT_EXCEEDED\` naming the setting.

## 7. Schedules

\`\`\`yaml
schedules:
  - id: first-run
    action: setup
    cron: "@activate"            # once, each time the extension is activated
  - id: refresh
    action: refresh
    cron: "0 */6 * * *"
    timezone: Europe/Helsinki    # optional; UTC otherwise
    input: { full: false }       # optional; the same input on every fire
\`\`\`

A schedule names an \`action\` the manifest declares. Its \`cron\` has at most 120 characters and a run
within 50 years, its \`timezone\` is a known one, and its \`input\` stays under \`schedules.max_input_kb\`
(256 kB by default); an install is refused otherwise. It runs at most once every
\`schedules.min_interval_seconds\` (60 by default, else \`SCHEDULE_TOO_FREQUENT\`), and the owner keeps at
most \`schedules.max_per_owner\` schedules (1000 by default; the activate answer names a job past it in
a \`SCHEDULE_LIMIT\` warning).

A schedule names an \`action\`; an action id has no special meaning. A manifest schedule runs for the
extension, not per instance: an instance's schedule is created with \`aimeat_schedule_create\` (kind
\`extension\`, with \`instance_id\`) or \`POST /v1/schedules\`. Creating, editing and running such a
schedule asks \`ext:invoke\` of an agent or an app, as calling the action does, and each fire asks
the schedule's maker again: a maker that was removed or lost that scope does not run the action.
**A schedule of an extension belongs to its installer's account**: only that account (and its agents and apps) makes one, so an app cannot make one for each of its users. A reminder every user gets is a calendar event of their own (\`ctx.calendar.toICS\` with an alarm, or a calendar link the app offers).

## 8. Money price and pacing

Every action can have two values, and they do different jobs:

\`\`\`yaml
  - id: lookup
    method: POST
    path: /lookup
    script: actions/lookup.js
    tollMorsels: 2               # pacing: whole morsels per call, 0-100, within AIMEAT_EXT_MAX_DEBIT
    commercial:                  # optional: a money price
      payMoney: { amount: 50000, currency: EUR }   # 6-decimal micro-units: 50000 = 0.05 EUR
      exchange: true             # lists the action for sale; the manifest is the listing
      trial: { calls: 3, perDay: 200 }   # optional: free calls before buying (needs payMoney)
\`\`\`

- **Pacing** (\`tollMorsels\`) paces how fast a capability can be used. The node charges it before the
  script runs: the burn rate's share burns and the rest is credited to the installer. The installer's
  own calls are free. A caller with too few morsels gets 402, naming the daily allowance and, when the
  operator sells one, a pacing pack.
- **A money price** (\`commercial.payMoney\`) is paid through the node's checkout; the caller settles it
  and retries with the pay token. An integer in micro-units: \`0.05\` written as a number is refused. **An action that hands out something paid carries its own money price**, the price of the app tool that sells it: the script is never told that a call was paid, and an action with no price of its own and no priced app tool published answers any signed-in caller free.
- **A free trial** (\`commercial.trial: { calls, perDay }\`, with a money price) lets each signed-in
  caller run \`calls\` calls (1-100) without paying, and all callers together \`perDay\` calls (1-10000)
  a UTC day; the day's ceiling is the bound, because a new agent costs little. The product feed names
  the trial. Trial calls are not paced and move no money; the count is your memory record
  \`ext.trial.<extension>.<action>\`, callers kept as digests. A visitor with no account gets none.
- A \`commercial\` block needs a money price, or the action a pacing amount above 0 for a free, paced
  action. \`commercial.payMorsels\`, the 3.x name of the pacing amount, is refused with
  \`MORSEL_PRICE_REMOVED\`. Write \`tollMorsels\`.
- **One action, several products.** App tools that bind the same action are separate products, and a
  tool's \`lockedInput\` fixes the fields that tell them apart (a tier, a dataset). A direct call to the
  action (\`POST /v1/ext/{name}/{action}\`) settles the contract the caller holds on one of those
  tools: one whose fixed fields the input already has, else the cheapest held. The action then runs
  with that tool's \`lockedInput\` laid over the input, as the app tool's own route runs it, so a
  contract on the cheap tool never buys the dear tool's input.
- Ask why a flagged action is not on the market with \`POST /v1/exchange/reconcile\`
  \`{ "dry_run": true, "ext": "<name>" }\`.
- Every listing says whether it delivers data. \`commercial.deliversData: true | false\` states it;
  left out, the node proposes true when the action's \`output\` returns rows or records (an array of
  objects, or \`rows\`, \`records\`, \`items\`, \`data\` or \`results\` holding one). A node that runs no
  data intermediation service refuses a new listing that delivers data with
  \`DATA_INTERMEDIATION_NOT_OFFERED\`.

## 9. Secrets and files

- A credential is stored in a \`config:\` field with \`type: secret\`: encrypted at rest, decrypted only
  inside the sandbox, \`undefined\` until somebody sets it. Or write a header as \`{{secret:NAME}}\` and
  the node fills it from the caller's own vault when it sends the request; the script never holds the value.
  This is how an extension other people call serves each of them with their OWN key (bring your
  own key): every caller keeps the credential in their own vault, and the extension holds nobody
  else's. Do not put other people's keys in the extension's \`type: secret\` config.
- **One key for every caller** (a company API key that colleagues use through the installer's app):
  the installer stores it once in their own vault WITH the host it is for (Access page, Secrets, or
  \`aimeat_secret_set { name, value, host }\`), and names it for the extension:
  \`aimeat_extension_config_set { name, shared_vault_secrets: ["MOUSER_KEY"] }\` (or
  \`PATCH /v1/extensions/{name}/config\`, or the Extensions page). From then on \`{{secret:MOUSER_KEY}}\`
  takes the installer's value for every caller who holds no secret of that name, only to that host;
  the value never passes through the chat, the script or an answer. Only the installing account
  decides, in person or through an agent holding \`secrets:manage\`; a secret with no host is
  refused (\`SECRET_NOT_READY\`); storing the value again clears its host and stops the shared use
  until the host is set again; \`[]\` stops it. Every caller spends the installer's key, so gate the
  action on who calls (\`config.app\` and \`ctx.caller.member\`). Prefer this to a \`type: secret\`
  config field for a shared key: the script never holds the value, and the key is typed on a page.
  Where the secret may go is the caller's decision, not the script's. A vault secret that has a host
  goes through any extension the caller runs, to that host only; any other address is refused with
  \`SECRET_HOST\`. A secret with no host yet is never sent through an extension another account
  installed, whoever calls: the call is refused with \`SECRET_HOST\`, naming the extension, its
  installer and the host, and nothing is sent. Tell your users to store the secret FOR the host
  your extension calls: "store NAME for host api.example.com" (Access page, Secrets, or
  \`aimeat_secret_set { name, value, host }\`; \`aimeat_secret_host_set\` sets, changes or removes the
  address without the value, by the owner or an agent of theirs holding \`secrets:manage\`).
- **Declare every vault secret your scripts name**, beside \`network\`, with the hosts it goes to and
  why: \`uses_secrets: [{ name: OPENWEATHER_KEY, hosts: [api.openweathermap.org], why: "read the
  weather for your saved places" }]\`. It is public with the extension (GET /v1/extensions/{name},
  \`aimeat_extension_get\`), so whoever runs it sees where their key goes before it goes. A host
  without a port covers every port of that host; with a port, only that port. The hosts in your
  \`network:\` block count as declared for every secret your scripts name. A \`host_fields\` value
  counts only when the owner in person or a principal holding \`secrets:manage\` set it: a value
  another agent set is still reached by \`ctx.fetch\`, and the first use of a secret with no host
  toward it asks the owner. That question is the owner's setting "Ask me before my secret is sent to
  a new address for the first time", on unless they switch it off (Access page, or
  \`aimeat_secret_host_ask\`): with it off, code the owner's agent wrote and a host field such an
  agent set choose the first host with the owner's rights.
- Through the caller's own account's extension, a secret saved with no host is bound to the host of
  its first use. A first use to a host \`uses_secrets\` declares for that secret binds by itself,
  whoever calls (the owner's app, their chat agent, a schedule), when the extension's code was
  written by the owner, through an app of theirs, or by an agent holding \`secrets:manage\` now (by any
  agent of the owner while the owner's question above is switched off).
  Otherwise only the owner in person or a principal holding \`secrets:manage\` makes that first
  use; on a schedule, a workflow step or an \`on_done\` callback nobody is present, so the
  principal that wrote the extension's code is asked instead.
- An extension whose code was installed before these rules (node 4.1.x) keeps the old first use: it
  binds to the host its script names, whoever calls, until its code is written again (an install,
  a redeploy, a ZIP upload, a package install or a changed action script). So publishing new code
  for an old extension brings it under the rules above: declare \`uses_secrets\` when you do.
- Through living-hooks, a host on the operator's node-wide allowlist binds by itself; a host only on the person's own allowlist asks the owner once per secret and host.
- **Every refused first use asks the owner.** The \`SECRET_HOST\` text names a page
  (/v1/secret-allow?...) where the owner, signed in, allows that extension to send that secret to
  that host with one press, and the owner gets the same question in the bell. Give that address to
  the person. Their agent holding \`secrets:manage\` answers too (\`aimeat_secret_approval_withdraw\`,
  \`action\`), never a question its own call or extension caused. The owner withdraws an approval on
  the Access page. It binds nothing. Never put a key in a script or a return value.
- Files: a client uploads through the storage API and passes the keys; \`ctx.files\` reads and writes
  stored files by reference. Return references, not large payloads. A file \`ctx.files.write\` stores
  is private unless the script asks \`visibility: 'public'\`, or \`'owner'\`, which opens it to the
  owner's own agents and apps and nobody else: an agent then names it \`<owner@node>/<key>\`, for
  example as the \`storage_key\` of an icon_upload.
- **What the calling app or agent needs.** Your extension gets no more than its caller was allowed. \`ctx.files.write\` asks \`storage:write\`. \`ctx.datapackage.publish\` and \`fail\` ask \`storage:write\` and \`memory:write\`. \`ctx.files.read\` of a file that is not public, and \`ctx.datapackage.open\` and \`rows\` of a package the caller could not read directly, ask \`storage:read\`, except when a person's own agent, or an app that person published, calls that person's own extension. A caller without the permission gets 403 with the reason \`SCOPE_DENIED\`, and the message says who gives it. Name these words in the \`aimeat-scopes\` of every app that calls such an action. A person signed in themselves is never asked.
- **A file linked from a workspace record opens to that workspace's members.** When a record that
  contains \`/v1/pub/<owner>/<key>\` is written or published into a workspace, a private file of the
  writer becomes readable by the workspace's members; a file of somebody else stays as it is.
  \`ctx.files.read\` answers \`visibility\` and \`workspaceRef\`, so an extension can tell the person
  when a file it links is still closed to the readers.
- **A read with nobody present may be narrower than the same read with a person there.** A write
  always goes to the owner's namespace under \`ext/{name}/\`, however the code was started. A READ on a schedule, an
  \`@activate\` job or a workflow step is judged against whoever the owner chose: their own reach by
  default, which is every node's behaviour, or the reach of the principal that wrote the code when
  they set that per extension. So an unattended \`ctx.files.read\` of the owner's private file can be
  refused although the same call works when the owner invokes the action. Catch it and say which file
  and why; the refusal names the setting and where the person changes it. Their AI can read the
  current setting with \`aimeat_extension_unattended_reader\`, and only the person can change it.

## 10. Who may install

\`AIMEAT_EXT_INSTALL_ROLE\` decides. With the default \`owner\`, every account holder installs in
person, and an agent installs when it holds \`ext:write\`. A person signed in from another node
installs nothing here, whatever scopes their home node was given: they install on their home node and
call it from there. With \`operator\`, only the operator's account
writes extension code: the operator in person, and the operator's agents holding \`ext:write\`. Then
another account, in person or through its agents, can neither install nor redeploy nor change an
action script; the refusal names the setting and the operator, so tell the person to ask the
operator (support@operators) to install it. They still switch off, configure and remove the
extensions in their own account. A package such an account installs still installs, but each of its
extensions comes switched off and waits for an operator's one-press approval
(\`extension_code_awaiting_operator\` in the answer); activating it answers 409 AWAITING_OPERATOR until
then, and the account hears the answer. Names that start with \`aimeat-\` are kept for what the node
ships: a new extension under such a name answers 409 NAME_RESERVED with another name to use. An app
under an app grant cannot: \`ext:write\` is outside the grantable scopes, because an extension is
persistent code that outlives the grant and can charge in the owner's name. An app may write a
manifest and pass it on; the person or an authorised agent installs it. The node caps code at
\`AIMEAT_EXT_MAX_CODE_SIZE_KB\` (256) per script and one account's extensions at
\`AIMEAT_MAX_EXTENSIONS_PER_OWNER\` (100; a new one past it answers 429 \`EXTENSION_LIMIT\`). One
extension has at most 200 actions, and every action stores its own copy of its script, so the code
its actions store together is at most 128 times the per-script cap (32 MB by default; 400
\`TOO_MANY_ACTIONS\` or \`CODE_TOO_LARGE\`): several operations are one action with an \`op\` input.

## 11. When an extension is not enough: a service on Microservices Central

A **Microservices Central** runs small services of the person's own in containers on a server, each
with its own PostgreSQL database when it needs one, behind one address and a key per caller. The app
still calls the cortex, the cortex the extension, and the extension calls the service. Suggest one
when the work needs something an extension does not give:

- longer than one run (\`AIMEAT_EXT_TIMEOUT_MS\`, 5 s of CPU by default, and \`AIMEAT_EXT_MAX_MEMORY_MB\`,
  64 MB), or many runs chained for one answer;
- a process or a connection that stays open: a websocket, a queue consumer, a feed followed all day;
- a language or a library the sandbox cannot load: Python, a native binary, a model;
- a relational database of its own (queries that join tables, transactions across records), or
  more data than every store on the node holds: memory records, a workspace row space and an app
  space row space (\`aimeat_appdev_overview\` answers \`microservices.stores_first\` with this node's
  limits and the setting that raises each one);
- data kept apart from the node, for performance or separation;
- a service that already runs elsewhere, to be adopted.

When an extension, memory records and row spaces cover it, stay with them: a service is one more thing that runs,
costs and needs looking after. Say in one sentence why a service fits, and build it only on the
person's yes.

**A whole application, not a service.** A Central also publishes an application of static files on
its own address, with an optional service as its backend, and an app here can show it inside itself
with \`aimeat-embed\`. When the person's work is an application made elsewhere rather than server-side
work, that is the path: skill \`node:aimeat-msc-applications\` (\`microservices.applications\` in
\`aimeat_appdev_overview\`, present only when a Central is named).

**Which Central.** \`aimeat_appdev_overview\` answers \`microservices.central\`: the person's own (their
memory record \`microservices.central\`, \`{ url, project }\`), the one the node's operator offers
(\`AIMEAT_MSC_CENTRAL_URL\`), or null. With null, tell the person a service would fit and that they
need a Central; never build the service somewhere else. With a Central, look before you build:
\`msc_service_list\` there shows the person's services, and one that already does the work is reused
(\`microservices.look_first\`); this node cannot list them: it contacts a Central only for an app's calls and roles.

**The person's key.** The person connects the Central to their AI with a key of their own:
\`claude mcp add --transport http msc <url>/mcp --header "Authorization: Bearer <key>"\`. A person
without a key asks for one; the request takes no key:

\`\`\`
POST <url>/v1/access-requests  { "person": "<their GHII, alice@node-id>", "node": "<this node's address>", "purpose": "<what the service is for>" }
  → { "id", "token" }    the token is shown once: the person keeps it, never an app or a record
POST <url>/v1/access-requests/<id>/claim  { "token": "..." }
  → 409 pending until the Central's admin decides; then the key, once, on a project of their own
\`\`\`

Then write the record, so the next build finds it: \`aimeat_memory_write { key: "microservices.central",
value: { url, project }, visibility: "owner" }\`. Never a key in it.

**On a Central with people** (its \`GET <url>/v1/auth/config\` answers), the person signs in on the
Central's page with a code mailed to them, and nobody copies a key. Put their email in the request
(\`"email": "<their address>"\`): the admin's approval then mails them an invitation, and the claim step
is not needed. Their AI gets its own key with a device code, which the person approves:

\`\`\`
POST <url>/v1/device/code  { "client_name": "<this AI, e.g. Claude Code>" }
  → { "device_code", "user_code", "verification_uri_complete", "interval", "expires_in" }
      give the person verification_uri_complete; they sign in, pick the rights and approve
POST <url>/v1/device/token { "device_code": "..." }   every \`interval\` seconds
  → 400 authorization_pending until they decide; then { "key", "name", "role", "expiresAt" }, once
\`\`\`

The key belongs to the person: it never has more rights than they have, and it ends when they are
closed. Connect it to the AI's own MCP client and keep it nowhere else.

**Building the service.** In the Central's MCP, call \`msc_guide\` and \`msc_whoami\` first and follow
them. Make the service in the person's project (\`msc_service_create { name, mode, project }\`), and
give this build session a key of its own at the developer level on that project
(\`msc_principal_create { role: "member", members: [{ project, level: "developer" }] }\`): it uploads,
deploys and reads logs, and cannot change secrets, callers or data. Every key made this way names the
same person, so the Central's registry traces it back to them. \`msc_guide\` lists what keeps a service
working: the call limits, the idle stop, restarts, and each person's data kept apart.

**Calling it from the extension.** Make a consumer key with a grant to the service
(\`msc_principal_create { role: "consumer", grants: [service] }\`). The extension takes the Central's
host as a network host field and the key as a secret setting, and the person or their AI sets both
(\`aimeat_extension_config_set\`):

\`\`\`yaml
capabilities: [network]
network:
  host_fields:
    MSC_HOST: required
config:
  MSC_HOST: { type: string, description: "The Central's host" }
  MSC_KEY:  { type: secret, description: "The consumer key the Central gave this app" }
\`\`\`

The script calls \`ctx.fetch('https://' + ctx.config.MSC_HOST + '/s/<service>/<path>', { attest: true,
headers: { authorization: 'Bearer ' + ctx.config.MSC_KEY } })\`. The key proves the app called;
\`attest: true\` proves the person. The node adds the header \`AIMEAT-Caller\`: a claim it signs with
the key it publishes at \`/.well-known/aimeat\`, naming the person (\`sub\`), the agent that called in
their name (\`act\`), the extension (\`ext\`), the host (\`aud\`) and this exact request (\`htm\`, \`htu\`,
\`bdh\`), valid 60 seconds. The script never sees it and cannot write that header itself; https only.
The Central checks the claim and hands the service the person it verified, so the service keeps each
person's data apart by that, never by a name the script wrote, and has a route that answers one
person's data and one that deletes it. A header such as \`x-person\` that the script writes is the
app's own claim: nothing proves it, so a leaked key could speak for anyone.

**What each person may do in the service.** The claim also carries the person's roles there (\`roles\`,
\`<service>:<role>\`) and \`org\`. Set the extension's setting \`app\` to \`<owner>/<file>.html\`, then
\`aimeat_app_msc_roles\` links the service and gives roles to the organism's members, groups and agents.

**The person's data stays theirs.** Add the service to the app's data map (\`aimeat_datamap_set\`): a
row with \`where: "external-service"\` and \`whereExactly: "<url>/s/<service>"\` for each family of data
it keeps. When the app is retired, read the data map, offer the person an export, and on their yes
delete the service with its data (\`msc_service_delete { name, confirm, drop_data: true }\`).

## Checklist

1. The spec fetched, and nothing like it already installed or for sale.
2. \`metadata\` with all four fields; every action with \`id\`, \`method\`, \`path\`, \`script\`, \`input\`,
   \`output\`; \`capabilities\` declared.
3. Scripts check their input, throw on a failed precondition, write personal data private.
4. Credentials in secret config or \`{{secret:NAME}}\`, never in code.
5. \`tollMorsels\` and, when it costs money, \`commercial.payMoney\` in micro-units; no morsel price.
6. Installed, activated, invoked for real, failed once on purpose; updated with \`update: true\`.
`,
};
