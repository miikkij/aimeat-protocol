# 17 Exit plan

> Checked against AIMEAT node 5.0.1 (commit 1b4e9f30f) on 2027-01-02. Maintained with the code: see the README for how.

This page is for the system owner and the DPO of the adopting organisation. It answers three exit questions before you go live: how people and the organisation get their data out and in which formats, how a node is shut down and its data destroyed, and how you keep running and developing AIMEAT yourselves if the project or its maintainer stops. Every route and tool named here was checked in the code.

## Three kinds of exit

| Exit | Requirements | Section |
|---|---|---|
| Stop using AIMEAT and move the data to another system | Per-person and per-group exports, plus the database in a standard format | [Data export](#data-export-and-portability) |
| Close the node | A shutdown sequence and the destruction of every copy | [Shutting down](#shutting-down-a-node), [Data destruction](#data-destruction) |
| Keep running without the maintainer | The licence, the source and your own build | [Independence](#independence-from-the-maintainer-and-any-vendor) |
| Continue the development yourselves | A fork, your own team, and the rules, checks and tests the repository contains | [Continue it yourselves](#continue-it-yourselves) |

## Data export and portability

### What each person can take out

| Export | Interface | Format | Contents | Source |
|---|---|---|---|---|
| Account export (GDPR Articles 15 and 20) | `GET /v1/owners/:name/export`, own signed-in session or the operator | JSON | The account, profile, memory records of the person and every agent, work given and taken, consents and their audit, stored files as a list (metadata, not bytes), board posts and subscriptions, memberships, disputes, AI provenance records, connections (never the credential), and every other store the account erasure deletes as the person's own, such as their apps' specs and roadmaps, exchange contracts, package sales and purchases, MCP server entries, extension instances and usage history (`aimeat/src/services/owner-export/erasure-map.ts` lists each erasure step's section or why it stays out). Organism records the person or their agents hold are included and named under `classified_organism_content` | `aimeat/src/routes/owners/export.ts`, `aimeat/src/services/owner-export/` |
| Account export with the file bytes | `POST /v1/owners/:name/exports`, own signed-in session or the operator; over MCP `aimeat_account_export` | ZIP files | The same content with the file contents, in the parts the person chooses (memory records, AI provenance records, the code of every app version, the files the node keeps, the files in a store the person connected). Written in the background, one export at a time on the node, the waiting ones taken in turns by account, and kept `AIMEAT_EXPORT_KEEP_DAYS` (7) days in `AIMEAT_EXPORT_DIR`. The download links go to the person or the operator in person, never to an agent; a computer the person approved for it in person (AIMEAT Desktop) downloads the export it asked for itself, until the person removes it, changes the password or signs out everywhere | `aimeat/src/routes/owners/exports.ts`, `aimeat/src/services/owner-export/` |
| Memory export | `GET /v1/memory/export` | JSON, in the shape `POST /v1/memory/import` reads | Records, optionally one key prefix or one agent. Records under an organism's classification are left out and listed under `left_out` | `aimeat/src/routes/memory/bulk.ts` |
| Chosen records and files | `POST /v1/memory/bundle` | ZIP with the records, the file bytes and a `manifest.json` | What the person picks; items they do not own are skipped and listed | `aimeat/src/routes/memory/bulk.ts` |
| One file | `aimeat_storage_download` | The file's bytes | One stored file | `aimeat/src/tool-catalog/definitions/discovery-work-boards.ts` |
| Apps | `GET /v1/apps/backup` | ZIP | Every app and every version | `aimeat/src/routes/apps-backup.ts` |
| One agent | `POST /v1/agents/:gaii/export` | JSON, for `POST /v1/agents/import` on another node | The agent, its memory and actions | `aimeat/src/routes/agents/management.ts` |

Credentials never leave in an export: an AI key, a payment key or a token appears as configured, not as a value ([Data ownership](../data-ownership.md#2-a-person-can-take-all-of-it-out)).

### What a group can take out

An organism is a group with members; a workspace is a shared space inside it.

| Export | Interface | Format | Contents | Source |
|---|---|---|---|---|
| Whole organism | `GET /v1/organisms/:id/export`, or `aimeat_organism_export` over MCP | ZIP (base64 over MCP) | Settings and every workspace the exporting member can read: records, documents, images, row spaces and the permission to use AI on them. Classification labels are counted, not exported. Reports `truncated` at a limit (200 000 memory records, or the most rows a workspace may hold) and `left_out` for what classification kept back. The MCP answer is size-capped; a large organism is downloaded over REST or the UI | `aimeat/src/routes/organisms/workspace-transfer.ts`, `aimeat/src/tool-catalog/definitions/organisms-workspaces-apps.ts` |
| One workspace | `GET /v1/organisms/:id/workspace/export` | ZIP | One workspace | `aimeat/src/routes/organisms/workspace-transfer.ts` |
| Import elsewhere | `POST /v1/organisms/import`, or `aimeat_organism_import` | Reads the export ZIP | A new organism on the target node, with ids remapped and the permission to use AI as it was. Membership, the board and the classification labels are not restored | `aimeat/src/tool-catalog/definitions/organisms-workspaces-apps.ts` |
| Data package resource | `aimeat_datapackage_export` | A permanent CSV address with the Table Schema (default) and the OData feed address, or CSV or JSON rows inline (up to 5000 per call). The CSV keeps every value as published, so a spreadsheet program that opens it may run a cell that starts with =, +, - or @ as a formula; a spreadsheet opens the OData feed (`/v1/odata/<owner>/<name>`) instead | One resource of a data package, pinnable to a content hash (`pkg:<owner>/<name>@sha256:<hash>`) | `aimeat/src/tool-catalog/definitions/discovery-work-boards.ts` |

### What the organisation takes out as a whole

| Source of truth | Format | Notes | Source |
|---|---|---|---|
| The database | PostgreSQL dump or the SQLite file | Holds everything, including stored file bytes when the file store is the database. The schema is plain SQL in the repository, so the data stays readable with standard database tools without AIMEAT | [Backup and restore](../operations/backup-and-restore.md), `aimeat/src/storage/providers/postgres-kysely/migrations/0001_base_schema.sql` |
| The file store, when it is S3 or Azure Blob | Objects under the prefix `aimeat/<node id>/files` (or `AIMEAT_FILE_STORE_PREFIX`) | The database rows name each object | `aimeat/.env.example`, `aimeat/src/services/file-store/file-store-sweep.ts` |
| Backup of the node | `aimeat backup`, or the admin Maintenance page | One file with the database, the stored files, the node key and the settings. It restores on any machine that runs AIMEAT with the same database kind; for a move to another system use the database itself | [Backup and restore](../operations/backup-and-restore.md) |
| Admin JSON export | `GET /v1/admin/backup` | Partial: accounts, agents, actions, boards and each agent's memory. Not an exit format on its own | [Backup and restore](../operations/backup-and-restore.md#what-is-not-a-backup) |

### Moving the whole node

| Move | How | What to know |
|---|---|---|
| To another server, provider or data centre | Make the last backup when the old server no longer takes changes. On the new machine install AIMEAT, set a database of the same kind, run `aimeat restore <file>` before the first start, start the node and point the DNS name to it ([A new machine](../operations/backup-and-restore.md#the-backup-one-file-with-the-whole-node)) | It is the same node: the same node id, address, accounts, agents' tokens and stored secrets. Do not run the old server beside it. The project tests the backup and the restore on a new machine on both databases (`aimeat/test/e2e-node-backup.ts`) |
| Into another AIMEAT node that already has people | There is no such move. A restore replaces the content of the node it runs on, and nothing merges two nodes | Move it in parts: each person moves their own home between linked nodes or exports and imports their own data, and each organism owner exports and imports the organism (tables above and Limits below). Accounts, organism memberships and apps do not come along as a whole. Plan it per person and per organism |

The node id is fixed for the node's life, and every identity on the node names it. An organisation that takes a node over from a partner therefore takes it as it is, with its id, and can change its operator, its settings and its server.

## Shutting down a node

| Step | Action | Source |
|---|---|---|
| 1. Announce | Tell the people on the node the date, and ask each person and each organism owner to take their exports (tables above). A finished ZIP export is removed after `AIMEAT_EXPORT_KEEP_DAYS`, so people download it before the freeze | [Data ownership](../data-ownership.md) |
| 2. Final backup | `aimeat backup`, or the database, `.env` and node key together, kept for the period your retention policy needs and no longer | [Backup and restore](../operations/backup-and-restore.md) |
| 3. Freeze | Turn on maintenance mode (`POST /v1/admin/maintenance`) only after the exports in step 1 are done. In maintenance mode the node answers 503 `MAINTENANCE_MODE` to every caller that is not an operator, exports included; only static files, `/v1/build`, `/v1/auth/*` and `/v1/ghii/login` stay open | `aimeat/src/routes/admin/maintenance.ts`, `aimeat/src/server-bootstrap/middleware-guards.ts` |
| 4. Remove peers | Remove each federation peer, so peers stop sending to the node | `aimeat_admin_federation_peer_remove`, [Running federation](../operations/federation.md) |
| 5. Revoke outside registrations | Delete the node's app registrations at Microsoft Entra ID and Google, the outside-account clients (`AIMEAT_CONNECT_<PROVIDER>_CLIENT_ID`), the SMTP account, the AI provider keys (`AIMEAT_OPENROUTER_INSTANCE_KEY` and others) and the file store access keys, at each provider | [Organisation node sign-in](../organisation-node-sign-in.md), [Connecting an outside account](../connecting-an-outside-account.md) |
| 6. Stop the process | `systemctl disable --now aimeat`, or stop and remove the containers | `aimeat/deploy/aimeat.service` |
| 7. Remove names | DNS records and certificates of the node, app, portfolio, company and page hosts | [Production deployment](../operations/production-deployment.md#names-and-certificates) |
| 8. Destroy the data | The table below | |

Once the node key and the process are gone, every token the node issued to people, agents and MCP clients stops working, because the node signed them and nothing else can check them ([Backup and restore](../operations/backup-and-restore.md#what-a-node-is)).

## Data destruction

| Copy | Location | Deletion | Source |
|---|---|---|---|
| Database | PostgreSQL database in `DATABASE_URL`, or the SQLite file in `AIMEAT_SQLITE_PATH` with its `-wal` and `-shm` files | Drop the database or delete the files, then the volume or disk by your media policy | [Backup and restore](../operations/backup-and-restore.md#what-a-node-is) |
| File store objects | The S3 bucket or Azure container prefix | Delete the prefix, and the bucket if the node had it alone | `aimeat/.env.example` |
| People's own storage | Buckets that people connected themselves (`AIMEAT_OWNER_FILE_STORES`) | They belong to those people; tell them | `aimeat/src/services/file-store/owner-file-store.ts` |
| Node key | `~/.aimeat/nodes/<node id>/node-key.json`, or `AIMEAT_NODE_KEY_PATH`; a sealed copy is in the database | Delete the file; the database copy goes with the database | [Backup and restore](../operations/backup-and-restore.md#what-a-node-is) |
| Secrets | `.env` or the process manager's environment: `AIMEAT_ENCRYPTION_KEY`, `AIMEAT_ENCRYPTION_KEY_1` and `AIMEAT_ENCRYPTION_KEY_CURRENT` where a second data key was set, `AIMEAT_TOTP_ENCRYPTION_KEY`, `AIMEAT_KEY_PASSPHRASE`, provider keys | Delete. Without the data keys (`AIMEAT_ENCRYPTION_KEY` and `AIMEAT_ENCRYPTION_KEY_1`, or `AIMEAT_TOTP_ENCRYPTION_KEY` where the first was never set), nobody can read the encrypted secrets in any remaining copy | [Backup and restore](../operations/backup-and-restore.md#what-a-node-is) |
| Backups | Wherever your backups go | Delete each copy when its retention ends. A backup holds what people deleted or erased after it was taken | [Data ownership](../data-ownership.md#8-the-operator-is-accountable) |
| Logs | The node log (journald with the systemd unit, the container log with Docker), the refusal log file (`AIMEAT_AUTH_LOG_PATH`) with its one older generation, the proxy's access log, and what was sent to a SIEM. What personal data each holds, and for how long, is in [10 Logging and monitoring](10-logging-monitoring.md#personal-data-in-the-logs) | Delete the two refusal log files with the server; delete the others by your log retention policy | `aimeat/deploy/aimeat.service`, [10 Logging and monitoring](10-logging-monitoring.md) |
| Federation peers | Records replicated to peers under a federation consent | The node sends a signed retraction (`POST /v1/federation/retract`) for a record that is deleted, made non-public, loses its federation consent or belongs to an erased account. The node keeps the record of what it sent in memory only, so it can miss a retraction that falls across a restart. A receiving AIMEAT node then drops the copy by itself, 168 hours after it last received it; a node that is closed sends nothing again, so its copies end within that time. A peer run by another operator decides itself whether it deletes, and a node that is already gone sends nothing | `aimeat/src/services/memory/replication.ts` |
| AI providers | Prompts and answers that the node or people's AI clients sent | Under each provider's own retention terms, outside the node | [06 AI and models](06-ai-and-models.md) |

### Erasing one account while the node runs

`DELETE /v1/owners/:name` erases an account in one transaction: the person's and every agent's records and files, consents, memberships, sessions, keys, schedules, connections, attached servers, apps and extensions. It is immediate, with no grace window. What other people also hold (finished work, disputes, their ledger lines and receipts, AI provenance records, the structure locks the person or their agents set on keys other accounts write, the send log of another person's company they sent mail for) stays under a pseudonym `erased:<hash>`, so whoever registers the released name next holds none of it. A document signing request that somebody signed stays unchanged, with the names in it, as the signers' evidence; one nobody signed is erased ([Data ownership](../data-ownership.md#6-a-person-can-leave), `aimeat/src/services/owner/erasure.ts`).

The person's apps are handed on before anything is deleted, by the person's choice per app or by the default: an app others use (a signed-in open by someone else in 90 days, a live grant, a roster membership or a registration) goes to an operator account in custody (`AIMEAT_APP_CUSTODY_ACCOUNT`; empty, or naming an account that is not an active operator: the oldest active operator account), and the rest are deleted. An app offered to a named account waits for its acceptance (`AIMEAT_APP_TRANSFER_OFFER_DAYS`, 14), and an app bound to an organism goes to the organism's oldest owner. While `moderation.binding_decisions` is on, an app a moderator decided against is given to nobody the person names: it is deleted, or goes to the operator when the person chose that. While in custody an app's paid calls, sales and AI use are refused (423 `APP_IN_CUSTODY`) until an operator gives it to someone. `aimeat_owner_erasure_plan` shows the person, before they decide, what the erasure would do to each app ([05 Data protection](05-data-protection.md), `aimeat/src/services/app/transfer/`). A structure lock of an account erased before 2026-11-08 gets the same pseudonym once, at the first start of a node that has this rule, when no account of that name exists; a lock older than the account that holds its name now is left as it is and named on the Security page for the operator to decide (`aimeat/src/services/csm/erased-lock-holders.ts`).

| Item | Outcome | Source |
|---|---|---|
| File bytes in S3 or Azure Blob | Removed by the next daily file store sweep, which deletes objects older than a day that no row names | `aimeat/src/services/file-store/file-store-sweep.ts` |
| A single deleted record | Goes to a bin and can be restored for `AIMEAT_MEMORY_DELETE_GRACE_DAYS` (7 in the example file); an hourly sweep then removes it for good, and a workspace document's comments with its last copy. Zero makes a delete final. When deleted records take more than one memory quota, the oldest go before their time as the person goes on writing | [Data ownership](../data-ownership.md#3-a-delete-can-be-taken-back-for-a-while) |
| Backups | Still hold the erased account until they expire | [Data ownership](../data-ownership.md#8-the-operator-is-accountable) |
| Finished work with a person or agent of another node | This node's row gets the pseudonym at once. The node then asks the other node, for seven days, to do the same on its own row, and the operator sees on the Federation page which node did not confirm. A node that is closed asks nothing: erase the accounts, and let the requests be confirmed, before you close it | `aimeat/src/services/federation/work/forget-party.ts` |
| Data an app keeps on an outside service or another node, or has already sent out (an application's files published on a Microservices Central, an account in another system) | Not reached by the erasure: the node does not read or delete data on such a service (it contacts a Microservices Central only for an app's extension calls and a service's roles). The erasure plan names it per app, read from the app's own data map (`outside`: the held rows on an outside service or another node, and the `elsewhere` rows that have left), so the person deletes it there first | `aimeat/src/services/app/transfer/erasure-plan.ts` |

## Independence from the maintainer and any vendor

| Question | Answer | Source |
|---|---|---|
| Licence | MIT: use, change, fork and redistribute, also internally, with the notice kept | `LICENSE` |
| Licence keys or activation | None for the node itself. By default it calls two services the project runs: `aimeat.io` for a newer version (`AIMEAT_UPDATE_CHECK`) and `repository.aimeat.io` for the package catalogue (`AIMEAT_PACKAGE_REPOSITORY_URL`). It also refreshes its model catalogue (`AIMEAT_AI_CATALOG_REFRESH`). You can turn all three off, and the node works without them | `aimeat/src/config/update-check.ts`, `aimeat/src/services/ai/catalog/internal/sources.ts` |
| Hosted services the node needs | None. The project's demo node is not needed to run your node; AI providers, identity providers and SMTP are ones you choose | [02 Architecture](02-architecture.md) |
| Building it yourself | `pnpm install` and `pnpm build` in the aimeat folder, or `aimeat/Dockerfile`; the repository's own checks run locally with `pnpm check:fast` | [Upgrading](../operations/upgrading.md#the-update), `aimeat/scripts/check-fast.ts` |
| Third-party components | Listed in `THIRD-PARTY-NOTICES.md` and in the SBOM (`pnpm sbom`) | `aimeat/scripts/gen-sbom.ts` |
| Data formats | JSON, ZIP, CSV with Frictionless Table Schema, and a standard PostgreSQL or SQLite database | sections above |
| AI vendor lock-in | The node talks to five provider types, any OpenAI-compatible address and local model servers; people bring their own AI clients over MCP | `aimeat/src/services/ai-record/types.ts`, [06 AI and models](06-ai-and-models.md) |
| What a fork does not get | The `aimeat` name on npm, the MCP registry entry (`server.json`) and the maintainer's security fixes. A fork publishes under its own names and backports fixes itself | `server.json`, `.github/SECURITY.md` |

## Continue it yourselves

The MIT licence is there so that anyone can continue the software: an organisation can take it in, fork it and develop it with its own team, of any size, for its own use or for others (`LICENSE`). The repository is set up so that a new team starts from the same point as the current one, with the same rules and the same checks.

| Resource | Location | Source |
|---|---|---|
| The design rules and the working rules | The project instructions, and the rules that load per area of code (backend, security, MCP tool surfaces, frontend, tests, gates) | `CLAUDE.md`, `.claude/rules/` |
| Coding guidelines | Coding guidelines: architecture, security invariants, storage, testing, identity model, file headers | `docs/coding-guidelines/` |
| Known pitfalls | One catalogue, by symptom | `docs/pitfalls.md` |
| The checks a change must pass | On the developer's own machine: the read-only checks (`pnpm check:fast`), the unit tests nearest to the change (`pnpm test:changed`) and the E2E suites it reaches (`pnpm test:e2e:reach --run`). CI runs every unit test and the guard tier on both databases on every push. The list of read-only checks is in one registry | `aimeat/scripts/check-fast.ts`, `aimeat/scripts/test-changed.ts`, `aimeat/scripts/e2e-reach.ts`, `aimeat/scripts/lib/check-registry.mjs`, `.github/workflows/ci.yml` |
| The hooks | Lint and type checks before a commit, a boot check before a push, a commit message check | `.githooks/pre-commit`, `.githooks/pre-push`, `.githooks/commit-msg` |
| The tests | E2E suites run on both databases, PostgreSQL and SQLite, the security guard tier (`pnpm test:e2e:guards:postgres-kysely`), and the unit tests | `aimeat/test/`, [testing requirements](../coding-guidelines/testing-requirements.md), [verification matrix](../security/verification-matrix.md) |
| CI | The same checks and CodeQL on every push, dependency review on pull requests, and a scheduled vulnerability scan | `.github/workflows/ci.yml`, `.github/workflows/codeql.yml`, `.github/workflows/dependency-review.yml`, `.github/workflows/vulnerability-scan.yml` |
| The contract | The API contract and the protocol specification | `openapi.yaml`, `docs/AIMEAT-Core-2027-01.md` |
| The record of what each page of this package claims | The pages are tied to the code they describe, and the check names the page when that code changes | `aimeat/security/it-adoption-reviews.json`, `aimeat/scripts/check-it-adoption.ts` |

The steps:

1. Fork the repository at a release tag, or at the commit `GET /v1/build` reports for the node you run.
2. Install and run the checks once on your own machine (`pnpm install` and `pnpm check:fast` in the `aimeat` folder), so the team knows the starting point is green.
3. Choose the names a fork publishes under (npm package, MCP registry entry) and where security reports go; change `.github/SECURITY.md` to name your own contact.
4. Follow the upstream repository while it is maintained, and take its security fixes into the fork ([12 Updates and releases](12-updates-releases.md)).

## Limits

- The JSON account export lists stored files but does not include their bytes; the bytes come out through the ZIP export (`POST /v1/owners/:name/exports`), the bundle (`POST /v1/memory/bundle`) or one file at a time (`aimeat_storage_download`).
- The ZIP export is written to the disk of the process that ran it (`AIMEAT_EXPORT_DIR`); with several node processes the folder must be shared between them ([16 Known limitations](16-known-limitations.md)).
- No AI erases an account: `aimeat_account_delete` says what would happen and gives the page, and the person confirms it on the Data Wallet page or asks the operator ([Data ownership](../data-ownership.md#6-a-person-can-leave)). `aimeat_owner_erasure_plan` shows what would happen to the person's apps.
- The JSON account export and the memory export have no MCP tool; the ZIP account export (`aimeat_account_export`), organism exports and data package exports do.
- A person who has a member account on another AIMEAT node can move their home there: they ask on the new node and confirm on the old one, in person, and their records, files, agents and morsels move within the new node's limits. Apps, the organisms the person made, stored secrets and connected accounts do not move (`aimeat/src/services/identity/`, [Data ownership](../data-ownership.md)). Between nodes that are not linked, moving is an export from the old node and an import to the new one, by hand. An organism import does not restore membership or the board.
- The node's own backup restores into AIMEAT; the format another system reads is the database itself.
- Records already replicated to federation peers are retracted by request. After a node restart a retraction can be missed until the peer's own lifetime for such copies ends (168 hours after the copy last arrived there; `aimeat/src/services/memory/replication.ts`, `aimeat/src/services/federation/replica-life.ts`, `aimeat/src/services/federation-sync/cache-cleanup.ts`). A peer under another operator decides whether it deletes, and a closed node sends no retraction.
- Backups keep erased and deleted data until they expire; the node cannot reach them.
- The organism export over MCP is size-capped; large organisms need the REST or UI download.

## Open questions

None.
