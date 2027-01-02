/**
 * @file src/data/builtin-skills.data-ownership.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `aimeat-data-ownership` built-in skill: how an AI helps a person own their data
 *   on a node in practice. Take it out, bring it in, see who wrote a record, delete and take back,
 *   let knowledge age out, and leave a group or the node.
 *
 *   WHY IT EXISTS. Ownership is the product (CLAUDE.md, "What this is for"), and the acts that make
 *   it real had no guide anywhere: export, import, bundle, delete and restore, "who wrote this",
 *   leaving a node, and how knowledge goes stale here (docs audit 2026-10-11, gaps 2 and 3).
 *   manage-my-profile-data covers reading, writing, visibility and consent; this covers the rest of
 *   a record's life and points back to it.
 *
 *   WHAT IS TRUE TODAY, AND SAID SO. Most of these acts have a REST route and a page and no MCP tool
 *   (memory export and import, the bundle, the deleted list, the full account export, agent export), and
 *   erasure has a tool that only tells what would happen. The skill tells an AI over MCP to send the
 *   person to the page rather than pretend, and
 *   wish-data-ownership-code-defects-leave-over-mcp-keeps-access-app- asks for the tools.
 *
 *   WHAT IT MUST AGREE WITH. routes/memory/bulk.ts (export, import, bulk, bulk-delete, bundle, copy),
 *   routes/memory/key.ts (delete, restore, the deleted list, TTL on read), services/memory-bin/bin.ts and
 *   memory-bin/sweep.ts (the bin and its window), routes/memory-hands.ts (who wrote it),
 *   routes/owners/export.ts (the account export), routes/owners.ts and services/owner/erasure.ts
 *   (erasure), routes/agents/management.ts (agent export, import, port), services/archive/archive.ts and
 *   routes/organisms/workspace-transfer.ts (archive, organism and workspace export and import),
 *   services/place/row-space.ts (row retention), services/core-jobs/core-jobs.ts (the TTL job).
 * @structure DATA_OWNERSHIP_SKILL_ENTRY
 * @usage import { DATA_OWNERSHIP_SKILL_ENTRY } from './builtin-skills.data-ownership.js';
 * @version-history
 *   2027-01-02 — Section 3: a record of an organism or a workspace answers no `written_by_app`, as another member can have written it.
 *   2027-01-02 — Section 2: an imported entry at `workspace` keeps its record's workspaces, or is stored private.
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-30 — Section 4: what PUBLISH_NOT_ALLOWED on a restore names, a public form and an open share too.
 *   2026-12-29 — Section 4: the owner's notice when an agent deletes what it may not read
 *     (services/classification/unread-delete.ts).
 *   2026-12-29 — A history asks about a sum and an average of a personal column too (security review portion 90, A-4),
 *     and starts again when the product turns from rows to figures (A-1).
 *   2026-12-27 — Paragraphs are wrapped again with no word changed, so SKILL.md is under 500 lines.
 *   2026-12-27 — Section 6: the name also leaves the records that other people's extensions keep
 *     (services/owner/internal/erasure-extension-records.ts; security review portion 84).
 *   2026-12-26 — Section 6: an erasure ends the chat program that runs on the operator's one key once its
 *     turns end, so its copy of the conversations goes then (services/owner/erasure.ts, chat/session.ts).
 *   2026-12-27 — Section 6: a privacy proof keeps the name written in it (security review portion 72, item 7).
 *   2026-12-26 — Section 6: on a node that protects account names an erased name is given to nobody again.
 *   2026-12-26 — Section 4: the gate off and an agent's move out of a team wait for a lead (security review portion 80).
 *   2026-12-26 — A record is opened only to a sharing group its writer owns or is in.
 *   2026-12-26 — Section 6: leaving a group withdraws the undecided sends and payments of the person's
 *     agents (services/team/departed-approvals.ts; security review portion 62).
 *   2026-12-26 — Section 6: erasure deletes the person's Cultivar parts, or retires one another account's app
 *     holds (services/cultivar/erasure.ts; security review portion 71).
 *   2026-12-26 — Section 1: the account export has the person's undecided questions to an organism (security
 *     review portion 59).
 *   2026-12-26 — Sections 4 and 5: archived content takes no space of the memory quota, and an operator
 *     can limit it in MB (quota.memory_archived_mb; Jouni, 2026-12-26).
 *   2026-12-26 — Section 6: the fork records and the gallery listings of an erased person name a pseudonym
 *     (security review portion 60).
 *   2026-12-26 — Section 6: what an erasure takes out of other people's records, and finished work at another server
 *     takes the pseudonym (security review portion 59).
 *   2026-12-25 — Section 6: an expired record is removed for good, not kept in the bin (security review
 *     portion 59, F-20a94978d1).
 *   2026-12-25 — Section 6: the lines on connected accounts are joined, so SKILL.md is 500 lines again.
 *   2026-12-25 — Section 1: the account export has what the person's outside apps stored in their name;
 *     the section on leaving says what an erasure does to connected accounts
 *     (security review, decisions of portions 53 and 54).
 *   2026-12-25 — Section on leaving: connected accounts and scheduled posts do not move with a home (security
 *     review, decisions of portions 53 and 54).
 *   2026-12-24 — Section 6: the send log of somebody else's company names a pseudonym as the sender
 *     (security review, item 51.3).
 *   2026-12-25 — Section 6: the lines of the erasure step are joined, so SKILL.md is 500 lines again.
 *   2026-12-25 — Section 6: what a home move does with stored secrets and with workflows that start by
 *     themselves (services/identity/internal/moved-made.ts; security review portion 53).
 *   2026-12-24 — Section 6: the server deletes the chat program's own copy of the conversations when that
 *     program stops (services/goose/process-store.ts).
 *   2026-12-24 — Section 6: the person deletes the account on the Data Wallet page and confirms it there;
 *     aimeat_account_delete tells what would happen (services/owner/erasure-preview.ts).
 *   2026-12-24 — Section 6: a home account's permission ends with the erasure too.
 *   2026-12-27 — Section 6: so do a team's records in the bin and their earlier versions.
 *   2026-12-24 — Section 6: the records a team keeps name the pseudonym (services/team/erasure.ts),
 *     and so does who wrote down a permission to use AI (services/ai-permission-record/record.ts).
 *   2026-12-24 — Section 6: erasure ends the join of the person's home computers (services/home-link/ops.ts).
 *   2026-12-24 — A suspicion is kept at least as long as the customer card it names (Jouni, 2026-12-24).
 *   2026-12-24 — Section 6: erasure takes the person out of the compliance records
 *     (services/compliance/account-erasure.ts; security review portion 52, F-52535c6294), and the names in
 *     the other compliance documents take the pseudonym.
 *   2026-12-23 — Section 6: finished work keeps the erased name at the other server, and the messages about
 *     publications leave after the deletion is saved, for up to a week (security review portion 47).
 *   2026-12-23 — Section 6: the servers that followed an erased person's publications are told, and keep their
 *     copies marked as ended (services/federation/publications/erased.ts, security review portion 47).
 *   2026-12-23 — Section 6: another server that is down at the erasure is told again until it took it
 *     (services/federation/member-account/notice.ts, security review portion 46).
 *   2026-12-23 — Section 6: what the erasure does to revenue splits and booked shares
 *     (commerce/commerce-erasure.ts, security review portion 43).
 *   2026-12-23 — Section 4: a customer card and a suspicion have a clock each, and an officer's hold keeps
 *     them longer (services/kyc/store.ts, security review portion 44).
 *   2026-12-22 — Section 6: the buyers with a paid month or block left hear of it when their seller is erased
 *     (services/exchange/product-ended.ts; Jouni, 2026-12-22).
 *   2026-12-23 — Section 6: what the erasure does with document signing requests
 *     (services/docsign/erasure.ts; security review portion 51, coherence C1).
 *   2026-12-23 — Section 6: erasure takes the person out of the usage watch and ends its steps on them
 *     (services/usage-watch/erasure.ts; security review portion 49, F-7f5bf55523).
 *   2026-12-23 — Section 6: the node's chat program keeps its own copy of the conversations after an erasure
 *     (services/chat/threads.ts accountChatToolCopy; security review portion 42).
 *   2026-12-22 — Section 6: erasure clears what other people gave the person's agents by name
 *     (services/owner/internal/erasure-shared-records.ts; security review portion 31).
 *   2026-12-23 — Section 6: erasure takes the person out of the Security page's entries and the operator's
 *     notices, and deletes their kept upload (services/incident/erasure.ts; security review portion 45).
 *   2026-12-23 — Section 6: erasure removes the person's shared matters (services/owner/erasure.ts step matters).
 *   2026-12-23 — Section 1: what a data product's rows are (content), a collected history and the search.
 *   2026-12-22 — Which app a data product comes from (origins, data_products), and the field that ties them.
 *   2026-12-22 — Section 6: erasure ends the invitations the person had sent (services/owner/erasure.ts
 *     step sent_invitations; security review portion 37).
 *   2026-12-22 — Section 6: erasure takes the person out of group conversations, contacts and boards
 *     (security review portion 32).
 *   2026-12-22 — A data product can publish figures in place of rows (\`aggregate\`).
 *   2026-12-22 — A data product keeps the columns its readers rely on (SHAPE_CHANGED, consumers, reads).
 *   2026-12-22 — Section 4: the bin holds at most one more quota, and who pushes the oldest out of it.
 *   2026-12-22 — Section 4: a record in the bin takes no room in the memory quota (Jouni, 2026-12-22).
 *   2026-12-21 — Section 6: the sweep after the erasure also takes the person's workflow runs and their logs,
 *     and a run that was worked on when the erasure removed it is not saved again and starts no further step
 *     (workflow-authority/run-store.ts, workflow/internal/dispatch-authority.ts).
 *   2026-12-17 — Section 6: the terms an erased author sold packages on stay with a pseudonym and without the
 *     support addresses (services/packages/sale/package-erasure.ts; secaudit portion 28, F-88fbe66a7a).
 *   2026-12-21 — Section 6: the sweep after the erasure takes what was made before it ended and leaves
 *     what a new holder of the name made since (services/owner/erasure.ts).
 *   2026-12-17 — Section 6: erasure removes the person's limits on remote MCP servers (step mcp_grants).
 *   2026-12-16 — Section 6: erasure removes the person's publications to partners and the publications they
 *     follow (services/owner/erasure.ts step publications).
 *   2026-12-16 — Section 6: erasure removes the outsider mark of a person an invitation brought in from
 *     outside (services/owner/erasure.ts step external_mark).
 *   2026-12-16 — Section 4: a restored workspace document returns to its place in its section
 *     (services/workspace/member-changes.ts refileRestoredDocument).
 *   2026-12-16 — Section 4: a workspace document's comments stay while a copy can come back and go with its
 *     last copy (services/place/document-purge.ts).
 *   2026-12-16 — Section 6: the plan's `outside` also names what the app's data map says has already
 *     left this server (an application on a Microservices Central), and how it is taken off there.
 *   2026-12-15 — Section 6: erasure removes the person's mandate book; the signed mandates stay and answer
 *     withdrawn (services/owner/erasure.ts step mandate_book).
 *   2026-12-15 — Section 6: a failed clean-up step keeps the name reserved until it runs again and
 *     succeeds (services/owner/erasure-pending.ts; F-2eeac82ed3).
 *   2026-12-15 — Section 6: what waits to be sent to another server loses the person's copies and words
 *     (services/federation/work/outbox.ts purgeOutboxFor; federation phase 5.4).
 *   v1.3.23 — 2026-12-15 — Erasure: work with another server, the other server told and the signed steps gone (federation phase 5.3).
 *   v1.3.22 — 2026-12-15 — Section 6: a group the person alone owns goes to the first admin or member with
 *     an active account here (services/owner/internal/erasure-organisms.ts), and a record a session of theirs wrote
 *     during the erasure is deleted after it (services/owner/erasure.ts; F-1d2631d8c2).
 *   v1.3.21 — 2026-12-14 — Section 6: moving with the move key when the old server is gone (4.3).
 *   v1.3.20 — 2026-12-14 — Section 6: moving the home to another server, keeping the account and its
 *     identifier (federation phase 4, 4.2).
 *   v1.3.19 — 2026-12-14 — Section 1: an export that has run its time limit while another waits goes back
 *     to the queue and continues later from where it stopped (services/owner-export/runner.ts).
 *   v1.3.18 — 2026-12-13 — Section 1: an AI's organism or workspace export leaves out a record or row held
 *     from AI readers for its content risk marks and names it under left_out (services/workspace/operations/export.ts,
 *     transfer-rows.ts leaveHeld); one workspace's export reads up to 200 000 records, not 10 000.
 *     Section 4: removing rows needs organism:write beside memory:purge on MCP as on REST
 *     (mcp/workspace-rows.ts).
 *   v1.3.18 — 2026-12-14 — Section 6: erasure forgets the person's persistent identifier and its log (federation
 *     phase 4, step person_log).
 *   v1.3.17 — 2026-12-13 — Section 1: the account export carries every record the erasure removes as the
 *     person's own, names no reporter of a flag, and the queue takes exports in turns by account
 *     (services/owner-export/erasure-map.ts, runner.ts; decisions 4 to 6 of the M4 security review).
 *   v1.3.16 — 2026-12-13 — The rule underneath: a change to a record or file that is public already waits
 *     in one grouped request per agent (services/publish-requests/public-update.ts).
 *   v1.3.16 — 2026-12-13 — Section 6: erasure tells the peer servers that hold the person's member account,
 *     and each erases it (services/federation/member-account/notice.ts; federation phase 2).
 *   v1.3.15 — 2026-12-13 — Section 6: erasure removes the person's own file stores, the sealed key and the
 *     operator's approval (services/owner/erasure.ts step own_file_stores).
 *   v1.3.14 — 2026-12-12 — Section 6: the erasure takes back AI functions shared with the person by name, and their run counts.
 *   v1.3.13 — 2026-12-12 — Section 4: a restore answers OWNER_APPROVES_SITES, PUBLISH_NOT_ALLOWED and WORKFLOW_SPACE
 *     as the write and the workflow routes do (services/memory-bin/bin.ts, review in portions unit M1).
 *   v1.3.12 — 2026-12-12 — Section 2: an import counts the total memory quota, and a refused entry
 *     names quota.memory_mb (routes/memory/bulk.ts, F-c3b15990c3).
 *   v1.3.12 — 2026-12-12 — Section 6: erasure removes the feedback the person gave on other people's apps
 *     and the feedback on their own apps (services/owner/erasure.ts steps app_feedback_given, app_builder_records).
 *   v1.3.12 — 2026-12-15 — Section 6: the plan's `outside`, the data an app keeps outside this server.
 *   v1.3.11 — 2026-12-08 — Section 6: the erasure plan, the per-app choices and the legal records (app space phase 3).
 *   v1.3.10 — 2026-12-08 — Section 6: erasure removes the person's apps' own spaces and the rows the
 *     person added to any app's row space (services/owner/erasure.ts steps app_identities, app_rows).
 *   v1.3.9 — 2026-12-08 — Section 3: a record answers `written_by_app`, the stable id of the app that set
 *     its value (routes/memory/key.ts, services/memory/write.ts).
 *   v1.3.8 — 2026-12-08 — Section 6: erasure removes the person's workflow runs and their logs, which left
 *     memory for their own table, and a Security page entry about a run record of theirs takes the
 *     pseudonym (services/owner/erasure.ts step workflow_runs).
 *   v1.3.7 — 2026-12-06 — Section 6: what a person wrote into a group's workspaces stays with the group at an
 *     erasure and at a departure, the export plan says how much (stays_after_erasure), and they can
 *     delete it first (services/workspace/place-held.ts).
 *   v1.3.6 — 2026-12-06 — Section 4: a delete of something that is not there asks no lead (services/memory-bin/bin.ts,
 *     services/workspace-rows/row-service.ts, services/workspace/records-delete-op.ts).
 *   v1.3.5 — 2026-12-05 — Section 6: leaving an organism ends a person's place in its groups and holds a
 *     workspace workflow's step given to them; erasure removes their name from the organisms' groups and
 *     every directory group (services/owner/erasure.ts step organism_groups).
 *   v1.3.4 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-12-01 — Section 6: erasure also removes the own domains of the person's apps, and the server
 *     deletes their certificates (services/owner/erasure.ts step app_domains).
 *   2026-11-28 — Section 4: unpaid checkout sessions expire, and the person deletes an unfinished one;
 *     a paid or paying one answers SESSION_COMPLETED or SESSION_COMPLETING (commerce/session-record.ts,
 *     services/memory-bin/bin.ts, routes/memory/bulk.ts). Section 2: an imported manifest that newly names
 *     an organism its writer is not in fails (services/knowledge-record/manifest-write.ts; secaudit2026nov26).
 *   2026-11-27 — Section 6: the person's packages stay with a pseudonym as the author, a purchase stays
 *     in the seller's sales under a pseudonym, and their seller list and package subscriptions go
 *     (services/packages/sale/package-erasure.ts, secaudit2026nov26).
 *   2026-12-23 — Section 1: AIMEAT Desktop keeps the export on the person's own computer, allowed once in
 *     the browser (services/backup-computers/ops.ts).
 *   2026-11-26 — Section 1: the account export is a background job of the parts the person chooses, with
 *     the file contents in ZIP files; an AI starts it with aimeat_account_export and never gets the
 *     links (services/owner-export/, routes/owners/exports.ts).
 *   2026-11-26 — Section 4: an operator service's agent deletes and restores as the person only under its
 *     entry's key prefixes; section 6: erasure takes the person's line out of each service's ledger.
 *   2026-11-25 — Section 2: an import or a copy of a knowledge package manifest the package schema
 *     refuses fails with SCHEMA_VALIDATION_FAILED (services/knowledge-record/manifest-write.ts).
 *   2026-11-21 — Section 6: who accepted content risk marks in a workspace gets the pseudonym too.
 *   2026-11-21 — Section 4: a restore of an app tool manifest that binds an action marked `decision: person`
 *     answers PERSON_DECIDES (services/app-tools-record/decision-binding.ts, services/memory-bin/bin.ts).
 *   2026-11-21 — Section 6: the content risk marks of what the person wrote into others' places stay
 *     with the content under a pseudonym (services/content/risk-erasure.ts).
 *   2026-11-20 — Section 6: erasure removes the person's value signals and data counts; a record their
 *     agent made in someone else's namespace keeps its count under a pseudonym (services/value/).
 *   2026-11-19 — Section 6: erasure removes each app as its delete does, and no node log names the
 *     erased person afterwards: the site change log and reviews name a pseudonym, flags on their
 *     content and their appeals go, the activity feed drops their app events (services/owner/erasure.ts).
 *   2026-11-19 — The account export's row names the records it carries since 2026-11-19 (routes/owners/export-records.ts).
 *   2026-11-19 — Section 4: customer due diligence records answer KYC_RETAINED on delete and restore, and the organism delete KYC_RECORDS_RETAINED (services/memory-bin/bin.ts, routes/organisms/crud.ts).
 *   2026-11-15 — An imported agent's trust score is capped on import, not "on the way in".
 *   2026-11-15 — Section 4: an AI's delete in a team waits for a lead while the team's approval gate
 *     is on (services/team-record/action-gate.ts, team setup T7).
 *   2026-11-15 — Section 6: erasure also removes the people registered to the person's apps without an
 *     account and what they kept (services/owner-erasure.ts step app_parties).
 *   2026-11-14 — Section 6: erasure also removes the person's questions in Ask someone who knows and
 *     their choices for being asked (services/owner-erasure.ts step help_questions).
 *   2026-11-14 — Section 6: erasure also removes the person's secret shares and requests and their
 *     browsers' end-to-end keys (services/owner-erasure.ts steps secret_shares, vault_device_keys).
 *   2026-11-12 — Section 6: erasure also removes the requests the person made to join a group or to
 *     get access to an app or a page (services/owner-erasure.ts step join_requests).
 *   2026-11-08 — Sections 4 and 5: archived keys have a limit of their own; an archive past it, and a
 *     restore from the bin of an archived record past it, answer QUOTA_EXCEEDED (secaudit2026nov08b
 *     round 15b, services/memory-ceilings.ts archiveWithinCeiling).
 *   2026-11-08 — Section 2: under a CSM the person may not read, the CSM's lock answers as no lock on a
 *     copy, as on every memory write (secaudit2026nov08b round 15, routes/memory/bulk.ts and copy.ts).
 *   2026-11-08 — Sections 4 and 5: a restore and an unarchive answer QUOTA_EXCEEDED past the memory key
 *     limit or quota (secaudit2026nov08 round 14, services/memory-ceilings.ts flipWithinCeilings).
 *   2026-11-08 — Section 6: erasure closes the still-open access key that made the account
 *     (owner-erasure.ts step code_invitation; secaudit2026nov08 round 14).
 *   2026-11-05 — Section 2: an imported entry at `group` keeps its record's group, or is stored private (routes/memory/bulk.ts).
 *   2026-11-02 — Section 6: erasure removes the person's own MCP servers and their own sign-ins on
 *     shared ones (owner-erasure.ts step mcp_user_credentials).
 *   2026-11-01 — Section 5: a table's freshness and the versions still in use (plan doc-mvwxcas3dom3, D6).
 *   2026-11-01 — Section 1: a data product (aimeat_dataproduct) builds a table from the person's own
 *     material and refreshes it on a schedule (plan doc-mvwxcas3dom3, D9).
 *   2026-11-01 — Section 4: a data package is withdrawn with aimeat_datapackage_withdraw, and with purge
 *     its files are deleted at once (plan doc-mvwxcas3dom3, D0.3).
 *   2026-10-31 — Section 3: an app's write is named as the app in the hands, not as the person
 *     (secaudit2026oct31w2 round 10, services/value/tally-writer.ts, routes/memory/bulk.ts).
 *   2026-10-29 — Section 6: the old portfolio address clears the old page's browser storage the same way
 *     (secaudit2026oct26 round 8c, origin-handed-to-next-name-holder).
 *   2026-10-27 — Section 6: erasure also takes back an accountant role and the beneficiary check, and an
 *     agreement with the operator stays without the account (secaudit2026oct26, owner-erasure.ts
 *     step name_bound_grants).
 *   2026-10-27 — Section 6: an app address that passes to the next holder of an erased name clears the
 *     old app's browser storage on each visitor's first visit (secaudit2026oct26,
 *     routes/origin-owner-cookie.ts).
 *   2026-10-23 — Sections 1 and 6: the account export and an erasure each leave one line in the node's
 *     list of data subject requests (plan doc-mvlftkh9zmc9 C4.3; routes/owners/export.ts,
 *     services/owner-erasure.ts v1.14.0).
 *   2026-10-22 — Section 4: payment holds and beneficiary shares are written only by the payment
 *     routes; the person in person deletes a finished one, and none is restored (secaudit2026oct22,
 *     utils/reserved-keys.ts, services/memory-bin.ts, routes/memory/bulk.ts).
 *   2026-10-21 — Section 4: a delete settles the record's waiting publish requests `outdated`, and an
 *     approval is refused when the record's content changed after the request (secaudit 2026-10,
 *     services/memory-bin.ts, services/publish-decisions/internal/apply-memory.ts).
 *   2026-10-20 — Section 5: a restore passes the visibility rules a write passes, so putting a public
 *     record back can answer PUBLISH_NOT_ALLOWED or LABEL_CAPS_AUDIENCE, or come back at members on a
 *     closed node. Each is named, because an agent that cannot explain the refusal reads it as the
 *     person's mistake (secaudit 2026-10, services/memory-bin.ts).
 *   2026-10-20 — Section 6: erasure takes the person out of every group's member list, and a group
 *     they alone own goes to one of its admins or members; when nobody is left, the operator seats
 *     a new owner. Say both before they erase (secaudit 2026-10, services/owner-erasure.ts v1.12.0).
 *   2026-10-18 — An imported entry wider than its classification allows fails with LABEL_CAPS_AUDIENCE (plan doc-mvdipuyqraas, L3.2).
 *   2026-10-18 — A copy keeps the source's effective classification, its workspace's or organism's when higher (plan doc-mvdipuyqraas, L1.3).
 *   2026-10-18 — The rule underneath: on a node closed to strangers a public write is saved for the signed-in accounts (plan V1.6).
 *   2026-10-18 — Section 2: an imported entry with no visibility gets the node's starting level (plan doc-mvcn6c7e4e5q, V5.1).
 *   2026-10-18 — The same wait for a file made public, an import, a bulk write and a copy
 *     (publish_requests per record; plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-18 — The same wait covers an organism, a board, a skill, a cortex library and a shared
 *     workspace link (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-18 — The rule underneath: a write that makes a record public may wait for the owner
 *     (publish_request; plan doc-mvcn6c7e4e5q, V4.6).
 *   2026-10-16 — Section 4: deleting an organism asks memory:purge of an agent; memory:delete is a
 *     default because what it deletes goes to the bin, and notifications an agent clears go there too
 *     (invariant 8, ruled by the developer on 2026-10-16).
 *   2026-10-16 — Section 5: an archived record refuses an update and a tag or visibility change too, now that PUT /v1/memory/:key writes through the shared write; only a creator or admin, in person or through their own agent, archives (QA audit D2-03, D2-08).
 *   2026-10-15 — The account export lists published apps, AI provenance, connections, agent messages
 *     and apps taken; a restore can answer MORSEL_PRICE_REMOVED (feature-list audit #160, #205).
 *   v1.3.3 — 2026-10-15 — A copy is held to the key's schema lock; the hands come newest first, deletes counted (feature-list audit #50, #51).
 *   2026-10-15 — Section 1: an organism or workspace export carries the row spaces and names a limit
 *     it reached under `truncated` (feature-list audit #68).
 *   v1.3.2 — 2026-10-14 — Section 4: an agent that holds organism:direct deletes, restores and
 *     archives in a closed space directly, and the workspace's structure record is protected when
 *     a change touches a closed space's list (services/place/fenced-space.ts v1.1.0).
 *   v1.3.1 — 2026-10-13 — Section 4: a record space that names extensions takes an agent's delete,
 *     restore, archive and unarchive only through one of them (services/place/fenced-space.ts).
 *   v1.3.0 — 2026-10-12 — Says what owner_scope reaches on delete and restore: another agent's record
 *     of the same person, and the person's own with memory:write-as-owner (services/memory-bin.ts v1.6.0).
 *   v1.2.0 — 2026-10-12 — The batch delete of workspace records goes to the bin and needs memory:delete,
 *     as aimeat_workspace_object_delete does; it is no longer in the list of deletes with no bin.
 *   v1.1.0 — 2026-10-12 — Leaving through aimeat_organism_leave removes the agents and workspace roles
 *     too, and the two tool texts now match their code, so the skill stops naming the differences.
 *   v1.0.0 — 2026-10-12 — Initial (docs audit phase 5a).
 */
/** The shape of a BuiltinSkill, named here rather than imported so this file closes no import cycle
 *  with builtin-skills.ts, which imports it; the compiler checks the two agree where it is listed. */
type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const DATA_OWNERSHIP_SKILL_ENTRY: BuiltinSkillEntry = {
  name: 'aimeat-data-ownership',
  visibility: 'public',
  skillMd: `---
name: aimeat-data-ownership
description: How a person owns their data on an AIMEAT node in practice, and how their knowledge ages. Taking it out (a memory export, a ZIP of chosen records and files, the full account export, an organism or workspace export, an agent export), bringing it in, seeing who wrote a record (a person, which agent, an app, a scheduled job, and whether a model wrote it), deleting and taking back within the restore window, what is deleted at once and cannot come back, letting knowledge go stale on purpose (an expiry on a record, archiving, row retention), and leaving a group or the node. Use when a person says "export my data", "download everything", "who wrote this", "undo that delete", "clean up old notes", "forget this after a month", "I want to leave", or "delete my account".
license: MIT
metadata:
  audience: agent
---

# Your data, from start to end

**What the person gets.** What they and their agents write here is theirs: they can take all of it out in a
form another system can read, see which of their agents or apps wrote any record, take back a delete within
a window, decide that some knowledge should expire by itself, and leave with their data. This skill is how
you do each of those for them, and what to say when something cannot be done from chat.

Reading, writing, visibility and sharing are in the skill \`manage-my-profile-data\`. Organisms and
workspaces are in \`aimeat-organisms\`.

**Chat or page.** Several of these acts have no MCP tool today and work only from the person's own signed-in
session. When you are connected over MCP and the act below names a page, give the person that address and
say in one sentence what they will find there. Never ask for their password to do it for them.

## 1. Take it out

| What | How | Who |
|---|---|---|
| Everything they own: profile, memory of their own and of every agent, what their outside apps stored in their name (app by app, removed apps included), work, consents and their history, files (as a list, not the bytes), memberships, disputes, published apps (as a list with their versions), AI provenance records, outside-account connections (never their credentials), messages with their agents, apps they took, their message threads and contacts, companies (never a mail password), invoices, receipts, fiscal years, outbound contacts and mail, their agents' tasks with events, schedules, capabilities, installed packages, help questions, sharing groups, decision results and account events, and every other record that deleting the account removes as theirs: their apps' design specs, roadmaps, plans, products and what people bought of them, the feedback on their apps and the feedback they gave, their place on app rosters, their apps' compliance documents and addresses, their own file stores, their requests to join organisms, the questions they or their agents asked an organism that nobody has decided, their MCP server entries, the extensions they installed and their instances, their exchange contracts, package sales and purchases, knowledge links and reviews, agent messaging turns and tasks, usage history, the rows they wrote in other people's apps, the flags on their content and agents with their appeals, and what the node keeps about their records and agents (earlier versions of records, who wrote to them, data and AI use counts, classification labels and who read them, boards, actions, agent instructions and activity, publish history, ecosystem apps, cortexes, OAuth consents) | the Data Wallet page, \`/v1/profile?tab=dataWallet\`, or \`aimeat_account_export\`: the parts the person chooses, with their sizes shown first, as ZIP files written in the background (\`POST /v1/owners/{name}/exports\`); one JSON answer without the file contents is \`GET /v1/owners/{name}/export\` | the person; their AI may start it and read its state, and the download links go to the person only |
| The same export, kept on their own computer with one press | AIMEAT Desktop, its page Online copy. The person allows the computer once in the browser; it can then only make and download this account's export. The Data Wallet page lists the allowed computers and removes them; you read the list with \`aimeat_account_export\`, action "computers" | the person, signed in, allows and removes a computer; an AI cannot |
| Memory as one JSON file, optionally one key prefix or one agent | the Memory page, \`/v1/profile?tab=memory\`, backup section (\`GET /v1/memory/export\`) | the person; an agent exports its own records |
| Chosen records and files as one ZIP | the Memory page, select and download (\`POST /v1/memory/bundle\`) | the person |
| An organism, or one workspace in it, as a ZIP | \`aimeat_organism_export\`, \`aimeat_workspace_transfer\` with \`direction: "export"\` | a member; a workspace needs its creator or an organism admin |
| Their apps, every version | \`GET /v1/apps/backup\` (a ZIP) | the person |
| One file | \`aimeat_storage_download\` (a time-limited address) | the owner of the file |
| A published data package | \`aimeat_datapackage_export\` (CSV, JSON or an address) | anyone who may read it |
| A table built from their own material, again and again | \`aimeat_dataproduct\` (a data product, below) | the person; an agent with storage:write and memory:write |
| One agent, to run it elsewhere | \`POST /v1/agents/{gaii}/export\` | the person |

**A data product turns material into a table that refreshes itself.** When the person wants a table out of
what they already have ("make a data product of the municipal budget signals, update it on Mondays"), use
\`aimeat_dataproduct\`. Find the material first (\`aimeat_discover\`, \`aimeat_workspace_read\`), then \`action:
"define"\` with \`sources\` (a workspace records space, an app's data its data map marks publishable, one
record, an extension action, a stored CSV or Excel file, or another data package), \`combine\` (tables, union,
or a join on a column), \`columns\`, \`filter\` and \`schedule: { cron: "0 6 * * 1" }\`. Then \`action: "preview"\`
and tell the person what the first rows look like and who will read the table, before \`action: "run"\`
publishes it. The table is private unless the person chooses otherwise, and it can never be wider than its
narrowest source: a private record or an organisation's workspace refuses public. A column the data map
marks personal stays out unless the person names it, and a public table with it waits for their yes
(\`confirm_personal_public\`). Each version names its sources; the same rows make no new version; a source
that fails leaves the previous version and the run says which source failed. \`action: "delete"\` removes the
product and its schedule and keeps the package.

**A data product can publish figures in place of rows.** When the person wants numbers (an overview, a
dashboard, "how many a week"), give \`define\` an \`aggregate\`: \`{ by: ["component"], measures:
[{ name: "open", fn: "count", where: { column: "status", op: "eq", value: "open" } }] }\`. The figures
are count, sum, avg, min, max and count_distinct; \`by\` takes a column, or \`{ column, part }\` with
part day, week or month in the summary's \`timezone\`. A list of summaries makes a table of each. The
readers then get the figures and never the rows. The audience rule is still the sources' own, because
a count over a few private rows can name one of them.

**A data product says what its rows are, and can collect a history.** \`content: { kind, time_column }\`:
\`current\` is the latest state, \`time_series\` has values from several days, and in \`events\` each row is
one event; the last two name the date column that says when. When the source holds only its latest
state and the person wants to see how it changes, give \`define\` \`history: { keep_months: 12 }\`: the
node saves one state a day (a later run of the day replaces it), keeps it for that many months, and
readers get a time series with the day in \`history.column\`. A history starts on the day it is turned
on; earlier days cannot be added. It also keeps what is later deleted from the source, so with a
personal column the node answers \`HISTORY_PERSONAL_DATA\` until the person agrees and you send
\`confirm_personal: true\`; an app cannot agree for itself. Its sum, average, lowest or highest value is asked about too, a count is not. The agreement is for that column of that source
and that many months: another one, or a longer time, is asked again. A run never stops for this: when a
column became personal after the product was made, the run publishes and answers the warning
\`HISTORY_PERSONAL_UNCONFIRMED\`. Ask the person then, and define it again with \`confirm_personal: true\` when they agree. The history opens to no wider
audience than its days were read under, also when the source is opened later. While a history is
collected at most ten versions are kept, because each version holds the whole history. When the product turns from rows to figures (\`aggregate\`), its history starts again, and the days collected before stay in the earlier versions; the preview says so in \`warnings\`, so tell the person before the run.

**Read the days and the rows you need, not the whole table.** \`aimeat_datapackage_export\` takes
\`from\` and \`to\` (YYYY-MM-DD, both included, on the time column), \`filter\` ("severity eq 'high' and
open gt 10", contains(name,'x')), \`orderby\` ("date desc") and \`limit\`; \`total\` counts every row that
passes. An unknown option or column is refused, never ignored.

**A data product keeps the columns its readers rely on.** A new column is published. A run that would
take a table or a column away, or change a column's type, publishes nothing: it answers
\`SHAPE_CHANGED\` with what changes and which of the person's own apps and products read it, readers
get the previous version, and a run after a source change also tells the person in the bell. Say in
their words what changed. When it is a mistake, correct the source. When it is meant and nothing
reads what goes away, run it once with \`accept_shape_change: true\` after they agree. When something
reads it, define the new shape as a second product beside this one, move the readers to it, and
delete the old one when \`action: "get"\` lists no \`consumers\` for it. An app gets on that list by the
\`reads\` of its data map (\`aimeat_datamap_set\`): the package, the columns it uses and what for.

**Which app a data product comes from, and what is made from an app.** \`action: "get"\` and
\`"list"\` answer \`origins\` beside \`consumers\`, and \`aimeat_datamap_get\` answers \`data_products\` for
an app. The node works both out from the products' sources, so nobody writes them down. For an app
that keeps its data in a workspace, its data map row must hold the organism id and the workspace id
in \`whereExactly\`; without them the product is not tied to the app. When the person expects a link
that is missing, read the app's map and correct that field.

What an export leaves out, and why:

- **Credentials** (AI keys, payment keys, tokens) are written as "configured", never the secret. The
  person sets them again on the new system.
- **Files** are in the account export's ZIP files when the person chooses them; the files in a storage
  they connected themselves are left out unless chosen, because they hold those already. The JSON
  answer lists files without their contents. The node writes one export at a time and takes the
  waiting ones in turns by account, keeps the ZIP files for a week, and refuses an export that does
  not fit its disk before it starts. A large export that has run for a while (15 minutes unless the
  operator set another time) while another export waits goes back to the queue and later continues
  from where it stopped. Its state shows waiting in the queue again; that is no failure.
- **Other people stay out.** A flag on the person's content or agent comes with its reason, never
  with who filed it. A row someone else wrote in a place the person keeps (an app space, a roadmap
  wish, an edit of their app's spec) is there without its author; a counterparty (who bought, who
  wrote to them, who holds the other side of a contract) is named, as in any record of a deal.
- **The account export is logged** as an answered access request in the node's list of data subject
  requests (the account name and when), so the people who run the node can show it was answered.
  Nothing of the content goes there.
- **Records under an organism's classification** are left behind by the memory export and the
  organism export and listed under \`left_out\`: they belong to the group's rules, not to one member.
  The account export includes them and names them, because the law gives a person their own records.
- **Held content stays behind for an AI.** When an AI exports an organism or a workspace, a record or row
  that is held from AI readers for its content risk marks is left out of the bundle and listed under
  \`left_out\`, unless the AI's own person wrote it. A person who exports signed in themselves gets it.
- **A very large workspace**: one workspace's export reads at most 200 000 records, and at most as many
  rows as a workspace may hold. When it reaches a limit, the answer lists it under \`truncated\`; tell
  the person the backup is not whole. The rows of a workspace's row spaces are in the export and come
  back with the import.

## 2. Bring it in

- **Memory:** the Memory page's import (\`POST /v1/memory/import\`) takes the export file. Choose what happens
  when a key already exists: \`skip\` (the default), \`overwrite\`, or \`rename\` (the incoming record gets a new
  key). The answer counts created, updated, skipped and failed, with the reason for each failure. The
  person's limits on keys, value size and total memory apply: an entry past the total fails with a reason
  that names the operator's setting (\`quota.memory_mb\`), so a backup larger than the quota needs a larger
  one first. An entry with no visibility gets the level this node gives a new entry: private unless the
  operator chose otherwise. An entry whose classification limits who may see it more narrowly than its
  visibility fails with \`LABEL_CAPS_AUDIENCE\`. An import names no group and no workspace, so an
  entry at \`group\` or \`workspace\` keeps those its record already has, and with none it is stored private
  with its data kept. Share it afterwards with \`PUT /v1/memory/{key}\`, the visibility and \`group_id\`, a group the
  writer owns or is in, or \`workspace_refs\`. A knowledge package manifest that
  the package schema refuses fails with \`SCHEMA_VALIDATION_FAILED\`, unless the record already there fails it too, and one that newly shares an entry with an organism the writer is not a member
  of fails as well. For the export of an account on another server, send \`content_only: true\`: old settings,
  waiting AI jobs, publish requests, notifications and sealed secrets are left out and counted in
  \`left_out\`, so nothing starts again on the new server.
- **An organism or a workspace:** \`aimeat_organism_import\` or \`aimeat_workspace_transfer\` with
  \`direction: "import"\`. Both create a NEW organism or workspace; members and the board are not
  restored. A ZIP that fails the safety checks is refused and kept aside for the operator.
- **An agent:** \`POST /v1/agents/import\` with the agent export. The agent gets new keys, and a high
  trust score is capped on import, so a moved agent earns the rest again on its new node.
- **One public record of someone else**, copied into the person's own records: \`POST /v1/memory/copy\` (an
  agent's call). It keeps the source's classification and never lowers it; for a record of a workspace or an
  organism that is the higher of its own and the workspace's or organism's classification. A schema lock on
  the key holds for the copy too: a value that does not match is refused (422), and so is a knowledge
  package manifest that the package schema refuses. Under the keys of a data description (CSM) the person
  may not read, its lock answers as no lock, as on every memory write.

## 3. Who wrote this

- \`aimeat_memory_hands\` with \`key\`: who wrote and deleted that record, how many times and when, newest first,
  across the person and all their agents and apps: what they saved themselves, what their agents
  saved, workspace writes, extensions and scheduled jobs. An app the person signed in to is named as the
  app (\`eco:<app>#<person>@<node>\`), not as the person, from 2026-10-31. The answer's \`not_covered\` says what it
  cannot see: writes from before counting started, and writes the node makes on its own behalf.
  An agent without \`memory:read-as-owner\` sees who wrote only on records it may read; the answer's
  \`note\` then says so.
- **Which app set the value:** reading one record (\`GET /v1/memory/{key}\`) answers \`written_by_app\`, the
  stable id (\`app_<uuidv7>\`) of the app whose write set the value it holds now, or null when a person
  or an agent wrote it, or an app did before 2026-12-08. A write of only tags or visibility keeps it. A shared
  place's record has no such field: another member can have written it. \`aimeat_app_get\` has the id as \`stable_id\`.
- **Whether a model wrote it:** a record written by an AI has an AI provenance record; reading the
  record returns it under \`meta.provenance\`, and \`GET /v1/provenance/{id}\` shows the level (original,
  assisted, synthesized, ai-generated), the model and how much a person was involved. When you write
  for the person, declare it (\`ai_provenance\` on the write); the skill \`ai-transparency\` says how.
- **Earlier versions:** a workspace record keeps its earlier versions, readable on its history. A flat
  memory key keeps its history only when it was written as trackable.

## 4. Delete, and take it back

- \`aimeat_memory_delete\` moves a record to the bin, and so do \`aimeat_workspace_object_delete\` and
  the batch delete of workspace records (all three need \`memory:delete\`). The answer says until when it can come back
  (\`restorable_until\`): tell the person that date. The operator sets the window; zero means a delete
  is final at once. A record in the bin takes no room in the memory quota, so a person whose memory is
  full makes room by removing what is no longer needed. When the bin holds more than one more quota, the
  oldest in it go before that date as the person writes on; your own writes do that only with
  \`memory:purge\`, and are refused there without it. A workspace document's comments stay while any copy of it can come back, return
  with a restore, and go when its last copy leaves the bin. A restored document also returns to its
  place in its section. When an agent deletes what a classification or an AI rule hides from it, the owner
  gets a notice with the address and the last day of a restore: put it back when they ask. The person
  sees all of it on the Memory page, under Deleted: a row opens to what it holds and restores there too.
- \`aimeat_memory_restore\` with \`preview: true\` restores nothing and answers what the deleted record holds:
  use it when the person wants to know what it is before they decide. It needs \`memory:read\` too.
- \`aimeat_memory_restore\` with the same \`key\` puts it back, while the window is open. It needs
  \`memory:write\`. \`NOT_RESTORABLE\` means it was never deleted, is not theirs, or the window closed.
  \`MORSEL_PRICE_REMOVED\` means the record is an app tool manifest or an offers document that still holds the
  old morsel price: it stays in the bin, and the person writes it again with the pacing amount
  (\`tollMorsels\`) instead. \`PERSON_DECIDES\` means the record is an app tool manifest with a tool bound to an
  extension action that is the person's own decision (\`decision: person\`): it stays in the bin, as a write
  of it is refused, and the person writes it again without that tool. \`QUOTA_EXCEEDED\` means putting it back
  would take its holder past the node's memory key limit or memory quota, the same limits a write answers
  to, or, for a record that was archived when it was deleted, past the archived memory key limit or the
  archived memory quota: it stays in the bin, and the message names the setting. Fold small records into
  one, remove what is no longer needed, or ask the operator to raise the limit. \`OWNER_APPROVES_SITES\` means
  it is an agent's crew definition with a browser site list, which only the person puts back, signed in
  themselves. \`PUBLISH_NOT_ALLOWED\` on a restore means putting it back would open something the person
  approves (the welcome page for anyone, a mail refinery's destination, a public form of a workspace, a workspace
  share anyone with the link reads): ask them to put it back, or write it again, which files their request.
  \`WORKFLOW_SPACE\` on a delete means it is a workspace workflow's record: delete it with the workflow tools, which
  stop what runs with it. Its records come back from the bin afterwards, and publishing the workflow again starts it.
- Payment holds and beneficiary shares (\`commerce.hold.\`, \`commerce.hold-in.\`, \`commerce.benefit.\`) are
  written only by the payment routes. The person, signed in themselves, may delete one of theirs to clear a
  finished hold away; an agent may not, and a deleted one does not come back from the bin (\`RESERVED_KEY\`).
- Checkout sessions (\`commerce.session.\`) go away on their own a day after they expire when they
  were never paid. An unfinished one (open, cancelled or expired) can be removed at once: by the
  person, signed in themselves, with a memory delete or a bulk delete, or by an agent holding
  \`commerce:buy\` with \`aimeat_checkout_delete\`. A paid one is the purchase record and answers 409
  \`SESSION_COMPLETED\`, one being paid \`SESSION_COMPLETING\`, and a bulk delete by prefix leaves both in place.
- An obliged organism's customer due diligence records (customer cards and suspicions, keys \`kyc.org.*\` of
  the server) are kept by the anti-money-laundering law: a delete or a restore of one answers \`KYC_RETAINED\`
  for everyone, the operator included, and deleting the organism answers \`KYC_RECORDS_RETAINED\` while it
  keeps any. A card goes on its own five years after the relationship ends (\`aimeat_kyc_customer\` action
  \`end\`), longer while the compliance officer's recorded hold lasts. A suspicion goes five years after it
  was reported or closed, and never before the card it names; archive the organism meanwhile.
- An agent an outside service set up for everyone (\`set_by_operator\` on its row) deletes and restores
  a record as the person only under the key prefixes the operator named for that service; anywhere else
  it answers 403 \`OPERATOR_SERVICE_PREFIX\`, which names the prefixes.
- A record that went into the bin PUBLIC comes back out through the same visibility rules a write passes, so
  putting it back can be refused where deleting it was not. \`PUBLISH_NOT_ALLOWED\` means this node asks the
  person before anything of theirs goes public and you are not one of the principals it lets decide: the
  record stays in the bin for the rest of its window, and the two options left are the person restoring it
  themselves or you writing the content again, which files a request they approve. \`LABEL_CAPS_AUDIENCE\`
  means its classification label does not allow that audience, and that one refuses the person too. On a
  node closed to strangers a public record comes back at \`members\` instead of public, with no refusal. Say
  which of these happened; none of them is a mistake the person made.
- Deleting a record that waits for the person's approval to go public ends that request: it is
  settled \`outdated\`, the one who asked is told, and a restore does not bring it back. To make the
  record public after that, write it again as public; for an agent without \`publish:public\` that
  files a new request. An approval publishes only the content the request was made for: when the
  record's value changed after the request, the approval is refused and nothing goes public.
- Both act on your own records. With \`owner_scope: true\` they also reach a record another agent of
  the same person wrote, and a record stored under the person's own identity when you hold
  \`memory:write-as-owner\` (the permission a write with \`owner_scope\` needs). A \`NOT_FOUND\` that
  names that permission means the person grants it on your card in Settings & Controls > Agents.
- \`GET /v1/memory/deleted\` lists everything waiting in the bin with its last day. No MCP tool reads it
  today.
- An hourly sweep removes for good what has passed its window.

**Deleted at once, with no bin.** Say this before you do it, and ask the person to confirm in words:

- workspace rows (\`aimeat_workspace_rows_delete\`) and a whole workspace: these need
  \`memory:purge\`, and rows need \`organism:write\` beside it;
- a stored file (\`aimeat_storage_delete\`);
- a data package withdrawn with \`purge: true\` (\`aimeat_datapackage_withdraw\`): every stored version
  goes. Without \`purge\` a withdrawal stops every read of the package and takes it out of the
  catalogue, the files stay, and publishing a version again brings the package back;
- an app (\`aimeat_app_delete\`: the app and its versions are removed; only an apps backup taken
  earlier brings it back);
- an agent: deleting it removes every record and file under its identity at once, except the person's
  welcome page when that page is the agent's file: it stays as it is, under the person's account;
- an organism (its creator deletes it; an agent needs \`memory:purge\` beside \`organism:write\`);
- the whole account (section 6).

\`memory:delete\` is in every agent's default permissions because everything it deletes goes to the
bin. Anything that cannot come back asks \`memory:purge\`, which the person grants separately.
Notifications you clear for the person also go to the bin.

Some records refuse a delete: records a service owns, records that hold a credential, and spaces a
workspace keeps append-only. The refusal says which. One more refusal is about WHO asks, not about
the record: a workspace space that an app closed to agents (its structure names the app's
extension on that space) takes a delete, a restore, an archive and an unarchive from an agent only
through the app's own tool. You get \`ACCESS_DENIED\`, and the message names the extension whose
action to call. The person in person can always do it themselves, and so can an agent whose
owner gave it the permission \`organism:direct\` (full access covers it). The record that holds
such a workspace's structure is protected the same way: only the person in person, or an agent
with that permission, changes or deletes it when the change touches the list of a closed space.

A delete in a team's workspaces (a record, rows, a whole workspace or the team itself) that you ask for
waits for one of the team's leads while the team's approval gate is on, which it is by default. You get
\`TEAM_APPROVAL_REQUIRED\` with the approval's id and where a lead decides it, and nothing is deleted. Tell
the person; after a lead approves, make the same call again with the same input, and it runs.
\`TEAM_APPROVAL_DECLINED\` means a lead said no. The person who deletes it themselves is never held. A delete
of something that is not there is answered as not found, or with nothing to delete, and no lead is asked.

Two more of your acts wait for a lead the same way: turning the team's approval gate off, with
\`aimeat_team_setup\` or with a write of the team record itself, and moving an agent that works for the team
to a workplace outside it (\`aimeat_agent_workplace_set\`). The move happens when the lead approves, with no
new call. Both wait in an archived team too, and so does a delete of the whole team or of its team record.
The person who does any of these themselves is never held.

## 5. How knowledge goes stale here

A store that never forgets fills with what stopped mattering. The node gives the person four ways to
let knowledge age, and you should offer them, not wait to be asked:

- **An expiry on a record.** Write it with \`ttl_hours\` (\`aimeat_memory_write\`) and it stops being
  readable that many hours after it was first written, then is removed for good with its earlier
  versions: the bin does not hold it. Offer it for anything that is only true for a while: a status, a
  draft, a "this week" note, a cache of something fetched.
- **Archiving.** \`aimeat_organism_archive\` with \`action: "archive"\` and a \`level\` (organism,
  workspace, space or one record) makes it read-only and takes it out of overviews, lists and search,
  while it stays readable by key. Read-only holds on every write: a write, an update of a version
  (what the Memory page and an app's update use) and a tag or visibility change all answer
  \`ARCHIVED\` until it is unarchived. Archived keys leave the memory key limit, so archiving frees room,
  and count toward an archived memory key limit of their own: an archive that would take the person or
  one of their agents past it answers \`QUOTA_EXCEEDED\` naming the setting, and nothing is archived.
  Archived content takes no space of the memory quota either; an operator can set a limit in MB for it (none by default), with the same answer past it.
  Delete archived content that is no longer needed (bringing it back and deleting it are never refused by that limit), or ask the operator to raise it. \`action: "unarchive"\` brings it back as it was, unless that would
  take someone past the memory key limit or memory quota: then nothing comes back and the answer is
  \`QUOTA_EXCEEDED\`, naming the setting. Only the
  organism's creator or an admin archives or brings back, in person or through one of their own
  agents; an agent attached to the organism is refused whoever its owner is, on REST and over MCP alike. Use it for a
  finished project, not for something wrong; wrong things are deleted.
- **Row retention.** A workspace row space can keep only the newest rows or only the last days
  (\`retention: { maxRows, maxDays }\` in the workspace's manifest); older rows go as new ones arrive.
  Right for logs, readings and event streams.
- **A table says whether it is up to date.** \`GET /v1/datapackages/{owner}/{name}\` and the
  dataset entries of \`aimeat_discover\` include \`freshness\`: fresh, late, stale (three promised
  updates missed) or unscheduled (nothing promised, never called fresh), against the data product's
  schedule or the producer's. When the person asks "is any of my data out of date?", answer per table
  with the state and its reason; a stale one also sent them one notification. The versions list
  (\`GET /v1/datapackages/{owner}/{name}/versions\`) tells the person which versions a named share
  pins, which an outside party read in the last 30 days, and which the retention policy removes next;
  a version a share pins is never removed. Offer to withdraw a table nobody reads and nobody updates.
- **Cleaning up with the person.** When you list a person's records and see old drafts, keys nobody
  has read for months, or a place whose readme no longer says what is current, name them and ask.
  Delete with their yes, and tell them the restore date.

## 6. Leave

- **A group:** \`aimeat_organism_leave\`. Their records in it stay with the group, and the creator
  cannot leave (they transfer ownership first, \`POST /v1/organisms/{id}/transfer\`). Leaving also
  removes the person's agents from the group and the workspace roles given to them, and withdraws what
  those agents asked there (to send, to pay or to move out) and nobody decided, from the tool and from the organism page alike. They stop counting in the named sets of members inside it
  (such as "Finance supervisors", \`aimeat_organism_groups\`), and a step of a workspace workflow given
  to them waits until the workflow gives it to another member.
- **Their home, keeping the account.** A person may move their account to another AIMEAT server
  and keep their identifier, so the groups they belong to on other servers still find them. On the
  new server, where they have a member account, they ask to move there; their old server shows the
  request on their Access page and they confirm or refuse it there, signed in themselves. Their
  records, files, their agents with the same keys and their morsels move, within the new server's
  limits; their apps and the groups they made stay on the old server, where the account becomes a member account they reach through
  the new one. Every token and session of the account on the old server ends. When they say on the
  new server that everything arrived, the old one removes its copy, and otherwise 30 days after the
  confirmation; what the new server did not take stays on the old one. Stored secrets, such as an AI key, do not move: they store them again. Connected accounts and scheduled posts do not move either: \`left\` in the state counts them, they still work on the old server and the person removes them there. A workflow that starts by itself does not start on the new server until they save it there; the old server runs it until they say everything arrived, so they save it after that. A move key (only they hold it) makes a move need the key as well, and with it they move when the old server is gone or refuses: on the new server, in person, with the key and the account export they took earlier (aimeat_account_move action with_key takes the export's person_log.home and agents); their AI then brings the records back with POST /v1/memory/import and the files with aimeat_storage_upload. Their AI reads the
  state with \`aimeat_account_move\` action \`status\` and gives them the page for the rest; it
  starts, confirms and refuses nothing itself.
- **The node.** First the account export (section 1), the apps backup, and an export of each organism
  they want to keep. Then erasure, which the person does themselves on the Data Wallet page, section
  "Delete my account". Call \`aimeat_account_delete\` first: it deletes nothing and answers what goes,
  what happens to each app, which groups get a new owner, what stays, whether they have an export, and the page's address.
  Tell them all of it before you give the address. On the page they confirm with their password, and a two-step code
  or a backup code when two-step sign-in is on; an account with no password signs in again first, and so does one
  whose first password was set after the sign-in. Never ask for a password or a code in the chat. The route is \`DELETE /v1/owners/{name}\` with
  \`password\`, and \`totp_code\` or \`backup_code\`, in the body.
  \`aimeat_owner_erasure_plan\` (GET /v1/me/erasure-plan) says per app whether the erasure deletes it or
  leaves it to the operator, and why, and tries another choice. The person chooses per app on the page (in the body
  \`apps\`): "delete", "operator" or { "give": "<account>" }, where the account must exist here; an app others use and nobody chose for goes to an operator account in custody, and the rest is
  deleted. A plan row's \`outside\` lists the data the app's data map keeps on an outside service (a
  Microservices Central) or another node, and the data the map says has already left (\`where\`
  "elsewhere": an application published on a Central, an account in another system, with who decides
  there and what deleting does): the erasure does not reach it, so offer the person to delete it there
  first (for a Central service, \`msc_service_delete\` with \`drop_data: true\`; for an application,
  \`msc_app_unpublish\` or \`msc_app_delete\`).
  The records a law asks to keep of the deleted apps are held here, or, when the operator's
  setting asks it, the erasure needs \`legal_records_consent\` { exported: true, accepts_duty: true }.
  **It is immediate and has no window.** It removes the
  account, every agent, all their memory and files, their workflow runs with each run's log, consents, memberships, the requests they made
  to join a group or to get access to an app or a page, schedules, connections,
  their own file stores with the node's sealed key to them and the operator's approval for them (the
  objects already in their own bucket stay there, in their bucket), their own MCP servers and their own sign-ins on servers the node or a group shares, the secret shares
  and requests they made (a secret someone already picked up stays with that person) and their browsers'
  keys for end-to-end secrets, the questions they asked others here and their choices for being asked
  (a question someone else asked them goes from their side too, and an answer they gave stays there without their name), and apps, with the people who
  registered to those apps without an account and everything those people kept in them. Each app
  goes the way its own delete goes, so what only that app used goes with it: the permissions other
  people gave the app, the devices that took its notifications, the AI settings of other people
  that name it, its own domains, whose certificates the server deletes, and its own space with
  everything its users added there. The rows the person added to other people's apps (a score on a
  leaderboard, a guest book entry) go too, whoever's app it was, and so does the feedback they gave
  on other people's apps; the feedback others gave on their apps goes with their apps. No log of the node names them after the erasure: the lines of the site change log
  about their app deletes and forks, the fork records and their gallery listings name a pseudonym instead of their name, flags on their content
  and their appeals go, a review they made names the pseudonym, and the public activity feed drops
  the events about their apps. A Security page entry about a workflow run record of theirs names the pseudonym and is closed.
  Every other Security page entry that names them, and the node's record of the notices its operator sent
  them, names the pseudonym too, and a refused upload of theirs that was kept with an entry is deleted.
  What the usage watch recorded about them names the pseudonym, and a limit it held on their account ends
  with the account. In the records of a team (who decided, sent, took or returned work, which apps the team uses, who wrote down a permission to use AI on its material) their name becomes the pseudonym, in deleted records and earlier versions too, and what was done and when stays. The counts of what their AI made and what happened to it, and of what
  data of theirs passed through, go too; where an agent of theirs made a record in someone else's
  namespace or a group's workspace, that record's count stays with a pseudonym as its maker. The
  content risk marks of what they wrote into someone else's place (a message, a post, a comment, a
  workspace document) stay with the content, naming a pseudonym as the writer (and as who accepted
  marks in a workspace they ran), and contain none of its words. Their line in each outside service's
  list of the accounts it covers goes too, so no service the operator switched on keeps their name. A notification in another person's inbox stays, as that person's own
  copy, and expires within 90 days. When a group's access key made the account and that key is still open, the erasure closes it, so it can never act on someone who takes the name later. It also takes their name out of every group's list of owners, admins and members, out of the named sets of members inside those groups and out of every directory group an identity provider sent to the node, so the next holder of the name is in none of them, and takes
  back what other people granted to them and to their agents, an accountant role a client gave them,
  the use of other people's AI functions shared with them by name and their run counts on those
  functions, another person's OK for their agent to run AI in a living document, the grants other people
  wrote for them on MCP servers, and the operator's check that they may be paid as a beneficiary included.
  They and their agents leave every group conversation in Messages, and one they managed gets another
  member as its manager. The revenue splits they declared go, and they leave the splits of other sellers,
  each of whom is told that someone left a split. What stays, under a
  pseudonym: the sales, fees and revenue shares already booked, so a share that was not paid yet can
  no longer be paid to them (tell them to collect it first); finished work and disputes (the other party has a right to them), other people's ledger
  lines and receipts, and AI provenance records. A privacy proof they made stays public at its address, with
  the name they wrote in it: say so before they write a name there. Work with a person or agent of another server is
  treated the same way on this server, and the other server is told that the open items ended; the
  signed record of each work item's steps, which names the person and holds what was asked, goes from
  here, and so do the copies and the words they wrote (a rating's comment, a dispute's reason) in what
  still waits to be sent to that server. Finished work stays in the other server's own records, and this
  server asks it, for up to seven days, to put the pseudonym there too. A server that does not confirm keeps the name: say so before they
  erase, and that they can ask that server's operator. Their packages stay for the people and nodes that
  got or bought them, with a pseudonym as the author, so nobody can publish a new version of one or
  change who may pull it. The home computers they joined to this node (the AIMEATs on their own computers) are
  disconnected and removed, with the permission an account on them had to use this one, and what is on those
  computers stays there, notes read from here included; a purchase they made stays in the
  seller's sales under a pseudonym. A buyer
  who paid them on EXCHANGE for a month or a block of calls that is not used up is told what was left,
  without the deleted name, and the operator gets one message that lists those buyers. Their
  list of the nodes that sell their packages and their package subscriptions, with the saved
  payment reference, go. The terms they sold their packages on stay for the sales made on them, with
  a pseudonym as the author and without the support addresses they gave. A mail they sent in the name of somebody else's company stays in that company's send log, with a pseudonym as the sender. A document signing request
  they or their agents made goes when nobody signed it; one that somebody signed stays as it is, with
  the names in it, because it is the signers' evidence. A data processing agreement the operator made with
  them stays as the operator's record, without their account. The compliance documents of their apps go. An
  entry about their use of AI in the operator's register of AI uses stays, with a pseudonym in place of
  their name and its title. The compliance documents of the server and of organisms stay as well, with
  the pseudonym where they said who changed, answered, approved or confirmed something, so a place they
  had confirmed waits for somebody else's confirmation; in the reports the operator keeps, the pseudonym takes the place of their name. One line stays in the node's list of data subject requests too: the
  account name and when the erasure was done, as the proof that it was. When they used this node's own
  chat, the program that answers in it keeps a copy of those conversations in a temporary folder on the
  server while it runs. The erasure does not wait for that: its answer says so in \`note\`, and the
  server deletes the folder when that program stops. On one AI key for everybody, the program that answers
  them all stops when its running turns end; a person's own program stops some time after the last chat
  message or when the server restarts. When they signed in on other AIMEAT servers through this one and
  got an account of their own there (a member account), this server tells those servers, and each erases that account as it erases its own; a server that
  is down at that moment is told again until it has taken the message, or until the operator here
  removes the link to it. Their persistent identifier
  and its log go too, so whoever takes the name next gets a new identifier and never opens those
  member accounts. Their list of mandates goes too, with the mandates other people's agents showed
  them; the mandates the node signed for their agents stay as signed statements, and their check
  answers withdrawn, never in force. When an invitation brought them in from outside the company, the
  record of their stay (its end and the organisms it was for) goes too, so whoever takes the name next
  is not an outsider. The invitations they had sent and nobody had accepted open nothing any more, to an
  organism or to a contact. Their publications to partners go too, with their change streams, the feedback
  partners sent and who acknowledged what, and so do the publications they followed on other servers; a
  partner's credential then finds no publication. The partners' servers that asked for notices are told:
  a copy a partner keeps there stays theirs, marked as ended, and the publishers they followed are
  asked to stop sending notices. These messages leave only when the deletion is saved, and a server
  that does not answer is tried again for up to seven days. Their limits on what their agents may call on remote MCP servers go too. They and their agents leave every group conversation and its invitations, also when somebody added them while the erasure ran,
  and people who had accepted them as a contact are asked again before the next holder of the name can write to them. Their marks leave other people's messages and posts, and other people's saved contacts keep the address without the link to the account. Classification labels they set and approvals they asked for or decided name the pseudonym; an approval request of theirs that nobody decided goes. In what an extension of somebody else keeps (orders, scores) their name becomes the pseudonym; a role given to them there and an offer they made go. The shared matters they started go whole, also for the other person; from
  one another person started, their words and their name are taken out and the matter ends. An agreement both had
  approved stays in the other person's own memory, as a message that person received does. Work that another person had drafted for them and not sent stays that person's own draft, without their name in the matter. Their posts on boards go, with the replies others wrote under them. The Cultivar parts they offered go too; a part that an app of another account holds is retired instead, names no account, and that app keeps its copy. A record that a session of theirs wrote while the erasure ran goes too: after the
  erasure the node deletes once more every record in their memory and their agents' memory, and every workflow run of theirs with its log, that was saved
  before the erasure ended, and leaves alone what someone who took the name since then made. A workflow run that was being worked on when the erasure removed it is not saved again and starts no further step. Their name becomes free for
  someone else, unless the operator protects account names (\`registration.protect_names\`, on in consumer mode): then nobody gets it again, the person included, and \`stays.other\` names it as \`name_reserved\`. Say so before they erase. When one of the erasure's clean-up steps fails, their account is erased all the same,
  and their name stays reserved until the step runs again and succeeds, so nobody who registers it gets
  what the step left; the operator runs it again from the Security page. If that person later publishes an app at one of their old app addresses, or a
  portfolio at their old portfolio address, a visitor's browser clears what the old page stored there
  on its first visit, so the new page never sees it. The accounts they and their agents and outside apps had connected elsewhere are disconnected, and the node asks each service to end the access. The answer's \`provider_access_left\` names those that did not: the person removes this server in that service's own settings.
- **A group they alone own** cannot be left without an owner, and an erasure cannot ask. It goes to
  the first admin, or else to the first member, who has an active account on this node, and that
  person becomes its creator. A name whose account is gone, a deactivated account, an agent and a
  person from another node are passed over. When nobody at all is left, nobody holds it and the people who run the node appoint a new owner. Tell the person
  which groups this will happen to before they erase, and say they can transfer a group first
  (\`POST /v1/organisms/{id}/transfer\`) if they want to choose who gets it.
- **What they wrote into a group's workspaces stays with the group.** A document, a record or a comment in a
  workspace of a group, and a workspace they made there, belong to the group. An erasure keeps them, and the
  group shows "former member" in place of their name; the same holds when they leave a group. Before they
  erase, read \`aimeat_account_export\` with action "plan": \`stays_after_erasure.places\` lists each group with
  how many workspaces, documents, records and comments stay. Tell them the numbers, and that they can delete
  the ones they want gone first (\`aimeat_workspace_object_delete\`, or the workspace page). A picture or a
  file that such a document or record shows stays with it, as the group's file, open to the same people as
  before; a file of theirs that nothing in a group references is erased. A record in their own memory that
  they only made visible to a group is theirs and goes with the account.
- **Moving to another AIMEAT node.** There is no one-step move today: export here, import there
  (memory, organisms, apps, agents), connect their AI to the new node, and then erase here.

## The rule underneath

Remove or expose data when the person's request or your task covers it; otherwise say what will happen,
whether it can be undone and until when, and ask first. After it: say what was done and how to undo it.

Making something public can wait for the person even after their yes in the chat: when this node
asks the owner first, a change of yours that makes a record, a file, an organism, a board, a skill,
a cortex library or a shared workspace link public answers with \`publish_request\` unless they gave
you publish:public; an import or a bulk write lists one per record under \`publish_requests\`, and a
copy made public answers the same way. It is stored as it was. Give them the \`approve_url\` from the
answer; they approve on their Notifications page.

The same holds when you change a record or a file that is public already: the public version stays,
and your change waits in ONE request with all your other changes to public items (kind
\`public-update\`, \`item_count\` says how many). Each change you make joins it; writing the same key
again replaces your earlier change. Tell the person once how many public items you want to update and
give them the \`approve_url\`: one press approves or declines them all. Reading the key meanwhile gives
you the public version and \`pending_publish_request\`, so your change is not lost. An item someone
else changed in between is left out on approval and named in the answer; write it again if it still
needs it. A change that makes an item less open never waits.

On a node that shows its content to its signed-in accounts only, nothing new becomes public: a
record, a file, a skill, a package, a knowledge package, a data package or a workspace link asked
as public is saved for the signed-in accounts, and the answer's \`warnings\` say so
(PUBLIC_IS_SIGNED_IN_HERE). Tell the person who can read it now: everyone signed in to this node.
`,
};
