# Data ownership

What an AIMEAT node promises about a person's data, how the code keeps each promise, and where it does
not yet. For operators deciding whether to run a node for other people, and for implementers building
a compatible one. A person's AI learns the same acts from the built-in skill `aimeat-data-ownership`
(`GET /v1/skills/aimeat-data-ownership?scope=node`); this page is the reference behind it.

Ownership is the product: what a person and their agents write is theirs to read, take out, correct,
let expire and erase. Each section below states one promise, then how it is met, then its limits
today.

## 1. Everything an agent writes belongs to its owner

**Promise.** A person's agents and apps act in the person's name. The person sees everything their
agents and apps hold, and an agent never sees more of its owner than the owner lets it.

**How.** Records sit under an identity: the person's (`alice@node`), an agent's
(`agent#alice@node`) or an app's (`eco:app#alice@node`), and every identity resolves to its owner.
`aimeat/src/services/access-guard.ts` lets an owner read their own agents' and apps' resources
(`own_principal`), in one direction only: an agent reading its owner's records still passes the
visibility and consent checks. An owner in their own session lists, reads and exports across all
their identities (`aimeat/src/routes/memory/key.ts`, `aimeat/src/routes/memory/bulk.ts`). Identity
model: [identity-model.md](coding-guidelines/identity-model.md).

An extension keeps data about a person in that person's own memory, and reads the person's records and
files its manifest names, only after the person, signed in themselves, allowed it. The Data Wallet
page shows what each extension keeps and what it read, and there the person withdraws the permission
or deletes what it keeps (`aimeat/src/services/extension/person-permission.ts`; an agent reads the same
with `aimeat_extension_permissions`).

## 2. A person can take all of it out

**Promise.** A person can download everything the node holds about them, in a form another system can
read, without asking the operator.

**How.**

| Export | Route | What it contains |
|---|---|---|
| Account export | `GET /v1/owners/{name}/export` (`aimeat/src/routes/owners/export.ts`) | the account, profile, memory of the person and every agent, what their outside (ecosystem) apps stored in their name, one entry per app, work given and taken, consents and their audit, stored files as a list, board posts and subscriptions, memberships, disputes, push subscriptions |
| Account export with the file bytes | `POST /v1/owners/{name}/exports` (`aimeat/src/routes/owners/exports.ts`), MCP `aimeat_account_export` | the same content as ZIP files, in the parts the person chooses (memory records, AI provenance records, the code of every app version, the files the node keeps, the files in a store the person connected). The node writes one export at a time in the background and keeps a finished one `AIMEAT_EXPORT_KEEP_DAYS` (7) days; the download links go to the person on the Data Wallet page, never to an agent; a computer the person approved for it in person (AIMEAT Desktop) downloads the export it asked for itself, until the person removes it, changes the password or signs out everywhere (`aimeat/src/services/backup-computers/ops.ts`) |
| Memory export | `GET /v1/memory/export` | records as JSON, optionally one prefix or one agent, in the shape `POST /v1/memory/import` reads back |
| Chosen records and files | `POST /v1/memory/bundle` | one ZIP with the records, the file bytes and a manifest |
| Organisms and workspaces | `GET /v1/organisms/{id}/export`, `GET /v1/organisms/{id}/workspace/export` | a ZIP each, which `POST /v1/organisms/import` and `.../workspace/import` read back as new ones |
| Apps | `GET /v1/apps/backup` | every app and every version as a ZIP |
| One agent | `POST /v1/agents/{gaii}/export` | the agent, its memory and actions, for `POST /v1/agents/import` on another node |

Credentials are never exported: an AI key, a payment key or a token appears as "configured". The
memory and organism exports leave records under an organism's classification behind and list them
under `left_out`, because they follow the group's rules. The account export includes those records and
names them under `classified_organism_content` (ruled 2026-09-30), because a person's right to their
own data is not the group's to withhold.

**Limits today.** The account's ZIP export has an MCP tool (`aimeat_account_export`): the person's AI
asks which parts to take and starts it, and the person downloads the files. The apps backup has
`aimeat_app_manage` with the action `backup_export`, which stores the ZIP as a private file of the
person; restoring one is the person's own act. The JSON account export,
the memory export, the bundle and the agent export have no MCP tool, so a person's AI
over MCP sends the person to the Data Wallet or Memory page for those. Organisms export and import
over MCP (`aimeat_organism_export`, `aimeat_organism_import`), and a stored file downloads with
`aimeat_storage_download`. File bytes are in the ZIP export and the bundle, not in the JSON account
export.

**Moving to another node.** A person who has a member account on another node can move their home
there: the person asks on the new node and confirms on the old one, and their records, files, agents and
morsels move within the new node's limits (`aimeat/src/services/identity/`; `aimeat_account_move` shows
the state). Apps, the organisms the person made, stored secrets and connected accounts do not move.
Between nodes that are not linked, it is export there and import here, by hand.

## 3. A delete can be taken back for a while

**Promise.** A record a person deletes by mistake can be brought back, for a window the operator sets
and the person is told.

**How.** `aimeat/src/services/memory-bin/bin.ts` is the one place every delete of a memory record goes
through (`DELETE /v1/memory/{key}`, `aimeat_memory_delete`). It marks the record deleted, records who
deleted it, and answers with `restorable_until`. `POST /v1/memory/{key}/restore` and
`aimeat_memory_restore` put it back; `GET /v1/memory/deleted` lists what is waiting.
`aimeat/src/services/memory-bin/sweep.ts` removes for good what has passed the window, hourly and
once shortly after start. `AIMEAT_MEMORY_DELETE_GRACE_DAYS` sets the window; zero makes a delete final
at once. A workspace document's comments stay while any copy of it is live or can be restored, so a
restore brings them back; the sweep that removes its last copy removes them too
(`aimeat/src/services/place/document-purge.ts`). The delete of a document's last copy takes it
out of its space's section index and keeps where it stood for the same window, so a restore files it
back in that section at the same place (`aimeat/src/services/workspace/member-changes.ts`).

**When the window ends early.** A deleted record takes no room in the memory quota, so the bin has a
bound of its own: records and deleted records together hold at most two quotas. A write past that
removes the oldest deleted records for good first, when the account holder makes it in person or an
agent or app holding `memory:purge` does. Any other write is refused there and the bin stays, because
`memory:delete` promises that each delete can be taken back
(`aimeat/src/services/quota/bin-room.ts`, `aimeat/src/services/quota/room.ts`). A delete is never
refused for it.

**When a restore waits.** An agent's restore that would open something to other people again (a
welcome page anyone can open, a public form) follows the rule its first publication did: where the
owner decides, the node refuses it with `PUBLISH_NOT_ALLOWED` until the owner approves. A record that
a moderator decided against, or that is part of a skill or a package a moderator decided against,
stays in the bin until a moderator changes the decision (`DECIDED_BY_MODERATOR`).

**A delete of what the agent may not read.** The right to delete and the right to read are two
permissions, so an agent can delete a record that its classification hides from it. The delete goes
through, and the owner gets one notice that names the agent, the address and the last day the record
can be restored (`aimeat/src/services/classification/unread-delete.ts`).

**What skips the window, by design:** workspace rows, a whole workspace, deleting an organism and
removing a Design Book part (all four need the `memory:purge` permission, the first three `organism:write`
beside it, and a task of an agent that holds `memory:purge` waits for an OK until the person lets the
agent start such tasks by itself); stored files;
apps; deleting an agent (every record and file under its identity goes with it, and an agent needs
`agent:delete` for it); erasing an account; and a record whose time to live, set when it was
written, has run out. Notifications the person clears in person go at once; an agent or an app that
clears them puts them in the bin.

**The rule behind it** (security DNA invariant 8, ruled by Jouni on 2026-10-16): moving a record to
the bin may be a default permission, so every agent holds `memory:delete`; a permanent purge and
deleting an organism are explicit and separately consented, so `memory:purge` is in no default.

Workspace records go through the window on both interfaces: `aimeat_workspace_object_delete` and its
REST twin, `POST /v1/organisms/{id}/workspace/records/delete`, put them in the bin and ask
`memory:delete` (Jouni's ruling of 2026-10-12).

## 4. Every record can say who wrote it

**Promise.** A person can see which of their identities wrote or deleted a record, and whether a
model wrote it.

**How.** Each write through the person's own saves, their agents' memory tools, workspace writes,
extensions and scheduled jobs is counted per writer (`aimeat/src/services/value/write-tally-buffer.ts`),
and `GET /v1/memory/{key}/hands` (`aimeat_memory_hands`) answers with each writer, how many writes and
deletes, and when. A write by a model gets an AI provenance record (`aimeat/src/routes/ai-provenance.ts`),
returned with the record and readable at `GET /v1/provenance/{id}`; a non-human writer that declares
nothing is recorded as model-written. See [AI transparency](ai-transparency.md).

**Limits today.** The count covers writes since it was introduced (2026-08-24) and not the node's own
writes; the answer says so under `not_covered`. A flat memory key keeps earlier values only when it was
written as trackable; workspace records keep versions (`AIMEAT_WS_MAX_VERSIONS`).

## 5. Knowledge can age out

**Promise.** What stops mattering can expire, be archived, or be trimmed, so the store does not grow
for ever with knowledge that no longer applies.

**How.**

- **Expiry on a record:** `ttl_hours` on a write. Reads hide an expired record. Every five minutes the
  `memory-ttl-cleanup` job deletes every expired record of every owner for good, in one statement
  (`storage.deleteExpiredMemory`, called from `aimeat/src/services/core-jobs/core-jobs.ts`); the bin's window does
  not apply, because the writer set the expiry. A read by key that meets an expired record before the
  job does moves it to the bin, and the next run of the job removes it from there too.
- **Archive:** `POST /v1/organisms/{id}/archive` and `/unarchive` (`aimeat_organism_archive`) at four
  levels (organism, workspace, space, record). Archived content is read-only and leaves overviews,
  lists and search, and stays readable by key (`aimeat/src/services/archive/archive.ts`).
- **Row retention:** a workspace row space declares `retention: { maxRows, maxDays }` in its manifest,
  and older rows go as new ones are appended (`aimeat/src/services/place/row-space.ts`). Under
  `maxRows` a row's age is when it happened; a row dated in the future counts by when it was last written.
- **Logs the node keeps about people:** the consent audit (`AIMEAT_CONSENT_AUDIT_RETENTION_DAYS`), the
  execution log (`AIMEAT_EXECUTION_LOG_RETENTION_DAYS`), decision records (`AIMEAT_DECIDE_RETENTION_DAYS`),
  the classification audit, and visit statistics are pruned by scheduled jobs. Board posts expire.

**Limits today.** Nothing marks a record as stale short of expiring it; that judgement is left to the
person and their AI.

## 6. A person can leave

**Promise.** A person can leave a group, and can erase their account and everything under it.

**How.** `POST /v1/organisms/{id}/leave` ends the membership, takes the person's agents off the group
and withdraws the workspace roles given to them; the person's records in the group stay with the group.
`DELETE /v1/owners/{name}` (`aimeat/src/services/owner/erasure.ts`) erases the account in one
transaction: the person's and every agent's records and files, consents, memberships, sessions, keys,
schedules, connections, attached servers, apps and extensions. It is immediate; there is no window.

The person does it on the Data Wallet page, section "Delete my account". The page first says what goes,
what happens to each app, which organisms get a new owner and what stays, and it offers the data export
(`GET /v1/owners/{name}/erasure`, `aimeat/src/services/owner/erasure-preview.ts`). The person then
confirms with the password, and also with a two-step code or a backup code when two-step sign-in is on.
An account that has no password signs in again, at most 10 minutes before the deletion, and so does an
account whose home is on another server, through that server. The server
asks for the confirmation on the route itself, and a session cannot make its own: turning on two-step
sign-in never replaces the password, and a first password counts only after a new sign-in
(`aimeat/src/services/owner/erasure-confirmation.ts`). In chat, the MCP tool `aimeat_account_delete`
answers the same facts and the page's address; it deletes nothing, because no AI confirms this for the
person. The operator can erase an account on the person's behalf, and that writes the operator-access
trail (`aimeat/src/services/operator-record/access-audit.ts`).

Apps are the exception to "erased with the account" when other people use them. Before anything is
deleted, each app is handed on or deleted by the person's choice per app, or by the default: an app
that someone else opened signed in within 90 days, or that holds a grant, a roster membership or a
registration, goes to an operator account in custody (`AIMEAT_APP_CUSTODY_ACCOUNT`; empty, or the
name of an account that is not an active operator, means the oldest active operator account); the rest
are deleted. The person may also name an account on this server to give an app to,
which takes it when it accepts. An app bound to an organism goes to the organism's oldest owner
instead. While an app is in custody its paid calls, sales and AI use are refused (423
`APP_IN_CUSTODY`) until it is given to someone. `aimeat_owner_erasure_plan` answers, before the
person decides, what the erasure would do to each app and why (`aimeat/src/services/owner/erasure.ts`,
`aimeat/src/services/app/transfer/`).

[Data stores](data-stores.md) lists every table and every reserved memory key with what the erasure does to it.

What stays, under a pseudonym (`erased:<hash>`), because it is someone else's record too: finished work
and disputes with their logs, the outputs a new delivery replaced included (the other party's evidence), other people's ledger lines and receipts, AI provenance
records, write counts inside other people's records, and the classification labels the person set and the approvals they asked for or decided. The task this node made from a work request the
person sent takes the pseudonym in its description too, open or finished; what somebody wrote in it stays.
The send log of a company of somebody else keeps the mails the person sent in its name, with the pseudonym
in place of the sender. A privacy proof the person made stays public at its address, with the name they wrote
in it (`aimeat/src/services/privacy-proof/proof.ts`); the page says so beside the name field, and so does the
page where the account is deleted. What the person wrote into the workspaces of an organism stays with the
organism, with "former member" in place of the name (`aimeat/src/services/workspace/place-held.ts`); the page
says how much that is, so the person can delete it first. The username becomes free, except on a node that
protects account names (`AIMEAT_PROTECT_ACCOUNT_NAMES`, on in consumer mode): there nobody gets it again. A name
also stays reserved while a failed step of the erasure waits for its retry
(`aimeat/src/services/owner/erasure-pending.ts`). Finished work with a
person or agent of another node is on that node too: this node asks it, with a signed request that does not
name the person, to use the pseudonym there as well, for seven days or until it confirms
(`aimeat/src/services/federation/work/forget-party.ts`).

A document signing request that the person or their agents made is erased when nobody signed it,
also when that agent was removed earlier, and an EU wallet signature the person had started is closed. One that
somebody signed stays unchanged, with the names in it, because it is the evidence of the people who signed
(`aimeat/src/services/docsign/erasure.ts`). A signature or a request that arrives after the erasure is
refused, and nothing of it stays. The account export lists these requests under `signing_requests`. A
request the person has deleted waits in the bin until its window ends: the export leaves it out, and the
erasure removes it from the bin.

The MCP tool `aimeat_organism_leave` does the same as the route (`leaveOrganism()` in
`aimeat/src/services/organism/lifecycle.ts`).

## 7. Secrets stay secret

**Promise.** A credential a person gives the node is used for them and never shown again, to anyone.

**How.** Stored secrets (AI provider keys, vault entries, two-step sign-in secrets, attached MCP
server tokens, payment provider settings) are encrypted with `AIMEAT_ENCRYPTION_KEY`, and no export
or API answer contains them. The operator's backup of the whole node holds them encrypted, and the
node's keys beside them, so whoever has that file and its password has the secrets. Attaching an MCP server with a token, for one, is refused on a
node with no encryption key (503 `NO_ENCRYPTION_KEY`) rather than stored in plain text.

## 8. The operator is accountable

**Promise.** An operator can help, and what they do in a person's account is recorded.

**How.** An operator's read or delete of another person's records writes the operator-access trail
(`aimeat/src/services/operator-record/access-audit.ts`). Data classification, when the operator turns it
on, adds levels that decide what an AI may read and what may leave a group, with its own audit
([data classification](data-classification.md)).

**The operator's backup.** A backup of the node ([backup and restore](operations/backup-and-restore.md))
holds everything, including what people deleted until the bin's window passed and what they deleted
after the backup was taken. A restore brings that back. An account that was erased after the backup stays
erased: the restore erases it again before the node answers anybody, with the person's own choice for each
app (`aimeat/src/services/owner/erasure-after-restore.ts`). Only the operator, with a command on the server
itself, can bring such an account back, for an erasure that was a mistake. Access that ended after the backup was made, such
as a revoked token, a withdrawn consent or a removed passkey, stays ended when the restore runs on the
same server.

**Moderation.** By default the content of an account the operator closes stays where it was, and the
owner can put back content a moderator hid. With `AIMEAT_HIDE_CLOSED_CONTENT` a closed account's content
is gone from every public list and address until the account opens again, and with `AIMEAT_BINDING_DECISIONS` a
moderator's decision needs a reason and holds until an operator or a moderator undoes it
(`aimeat/src/config/moderation.ts`). Consumer mode turns both on. The owner reads the reason and can
appeal.

## Settings an operator decides

| Setting | Decides |
|---|---|
| `AIMEAT_MEMORY_DELETE_GRACE_DAYS` | how long a deleted record can be taken back |
| `AIMEAT_MEMORY_MAX_KEYS`, `AIMEAT_MEMORY_MAX_VALUE_SIZE_KB`, `AIMEAT_MEMORY_QUOTA_MB` | how much one identity may store; with `AIMEAT_QUOTA_PER_ACCOUNT` the person and their agents share one quota. The operator can give one account limits of its own, larger or smaller, and a smaller one deletes nothing (`aimeat_admin_account_limits_set`, `aimeat/src/services/quota-record/own-limits.ts`) |
| `AIMEAT_STRUCTURE_LOCK_MAX_KB`, `AIMEAT_STRUCTURE_LOCKS_MAX_PER_ORGANISM`, `AIMEAT_STRUCTURE_LOCKS_QUOTA_MB` | how much room the structure locks of one account and of one organism take |
| `AIMEAT_WORKSPACE_ACTIVE_SPACES_MAX` | how many active spaces one workspace may hold; archived ones are not counted, and a workspace over the limit keeps all of its spaces |
| `AIMEAT_WS_MAX_VERSIONS` | how many earlier versions a workspace record keeps |
| `AIMEAT_WS_ROWS_MAX_PER_WORKSPACE`, `AIMEAT_WS_ROWS_QUOTA_MB`, `AIMEAT_WS_ROWS_MAX_ROW_KB` | workspace row limits |
| `AIMEAT_CONSENT_ENABLED`, `AIMEAT_CONSENT_AUDIT_RETENTION_DAYS` | consent enforcement, and how long its audit is kept |
| `AIMEAT_EXECUTION_LOG_RETENTION_DAYS`, `AIMEAT_DECIDE_RETENTION_DAYS` | how long execution logs and decision records are kept |
| `AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS` | how long a stored compliance report is kept; an erased account's name in it is replaced with a pseudonym at once |
| `AIMEAT_AGENT_PORTING_FEE` | the pacing cost of moving an agent to another node |

Values and defaults: [configuration reference](b-config.md) and `aimeat/.env.example`.
