/**
 * @file src/services/owner/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Erasing an owner, as ONE operation. This is the whole of `DELETE /v1/owners/:name`
 *   below the HTTP layer: clear the GHII-level data the storage cascade does not reach, then hand off
 *   to `storage.deleteOwner()` for the work, the per-identity cascade and the owner record.
 *
 *   WHY IT LEFT THE ROUTE. It ran as ~90 lines inside the handler, which meant two things. It could
 *   not be reached from any other door — an agent asking to close its owner's account over MCP would
 *   have had to re-implement it — and it had no transaction boundary, because a route cannot own one
 *   sensibly: `storage.transaction()` belongs to whoever owns the whole operation, and that is this
 *   function. GAP-001 has described exactly this since 2026-05-21.
 *
 *   PER-STEP TOLERANCE IS DELIBERATE and unchanged. Each clean-up step keeps its own try/catch: a
 *   subsystem that is broken must not make the account impossible to delete, and what did not clear
 *   is reported back in `deletionLog` rather than hidden. The transaction is for the other failure —
 *   a throw or a crash between steps, which used to leave the account half-erased.
 *
 *   A FAILED STEP KEEPS THE NAME RESERVED. Every clean-up step removes rows stored under the account
 *   name or the GHII it gives, and the next person to register a released name would receive what a
 *   failed step left. So the erasure still finishes for the person, and the name stays reserved until
 *   the failed steps run again and succeed; the operator sees it as an incident on the Security page
 *   and runs it again there (services/owner/erasure-pending.ts, erasure-retry.ts). An erasure with every
 *   step done releases the name at once (Jouni, 2026-12-15; F-2eeac82ed3).
 *
 *   NOT COVERED BY THE ROLLBACK: `evictAgentTelemetry` drops an in-process cache. If the transaction
 *   rolls back, that cache stays dropped; it refills from storage, so the cost is a cold read.
 *
 * @structure eraseOwner(storage, nodeId, name, config) → { agentsDeleted, deletionLog }
 * @usage const { deletionLog } = await eraseOwner(storage, config.nodeId, name, config);
 * @version-history
 *   2027-01-02 — Step app_permissions: what other people let this person's apps do by the app's name ends too
 *     (services/app-rename/ended-permissions.ts).
 *   2027-01-02 — After the commit the account goes on the list of erased ones in the backup folder, so a
 *     restore of a backup from before does not bring it back (node-backup/erased-list.ts).
 *   2026-12-30 — Step secret_shares: another person's share names the pseudonym in its recipients (security
 *     review portion 98).
 *   2026-12-29 — Step matters runs on a node whose id is one word too, whose accounts have shared matters now
 *     (utils/service-namespace.ts; security review portion 90).
 *   2026-12-27 — Step shared_records also takes the name out of the records other people's extensions
 *     keep (internal/erasure-extension-records.ts; security review portion 84).
 *   2026-12-27 — The other parties of the ended contracts are told after the commit (entitlement/erasure.ts).
 *   2026-12-26 — After the step chat_tool_copy the shared-key goose process that answered the account ends once
 *     its turns end, so its folder with the conversations goes (security review U5, decision 6, F-33a6bbc058).
 *   2026-12-26 — Step name_bound_grants also removes the right to open apps to the internet without an
 *     operator (security review portion 72, F-f94ca0f520).
 *   2026-12-26 — The name of a deleted account is kept from the next one when the node protects account
 *     names (account-name.ts retireAccountName), in the same transaction as the cascade.
 *   2026-12-26 — The package_records step counts the withdrawn versions whose names it changes (package-erasure.ts).
 *   2026-12-26 — A turn of the event loop before deleteOwner, as before each step (Jouni, 2026-12-26).
 *   2026-12-26 — What this process keeps of the app each copy was made from is dropped after the erasure
 *     (component-address/app-name-context.ts).
 *   2026-12-26 — The steps device_auth, agent_enrolment_grants and agent_v2_* moved unchanged to
 *     erasure-agent-sign-ins.ts, because the file passed the 800-line limit.
 *   2026-12-26 — Step cultivar_parts: the person's Cultivar parts are deleted, or retired under a pseudonym
 *     when another account's app holds them, so the next holder of the name neither reads nor writes them
 *     (services/cultivar/erasure.ts; security review portion 71, F-4d7b20a80d).
 *   2026-12-26 — The storage cascade gets the account's GHII from here: it read the profiles alone, and an account
 *     whose profile was deleted first has none (security review portion 59, change-prover).
 *   2026-12-26 — Step company_bookings: the bookers' names leave the booking rows of the person's companies
 *     before the records that lead to them go (company-public/retention.ts; security review portion 79, C9).
 *     When the step fails, step service_records leaves those records for the retry.
 *   2026-12-26 — The teams' records are cleared of the hash of the person's address too (security review portion 80).
 *   2026-12-25 — The account's row is held before the first step (holdAccountForErasure), so a write that
 *     gives a right or stores a credential lands before the erasure reads or is refused after it
 *     (security review portion 58, C1 and C2).
 *   2026-12-25 — The providers of the connected accounts are asked to end the node's access, after the commit,
 *     and `accessLeft` names those that did not (connections/end-at-provider.ts). The step connections is
 *     eraseConnectedAccounts in ./erasure-connections.ts (security review, decisions of portions 53 and 54).
 *   2026-12-25 — Step connections also takes the record of which app each removed delegation was bound to
 *     (security review portion 54).
 *   2026-12-24 — The steps after the commit leave what the next holder of the name has: the open
 *     connections close at the commit, and the home computers, the AI jobs and what waits in the outbox go
 *     up to a line (security review, item 51.4b).
 *   2026-12-25 — Step ecosystem_subscriptions: the account's event subscriptions, a record of system@<node>
 *     keyed by the account name (security review portion 54, C5).
 *   2026-12-25 — Step sign_in_records: what the sign-in keeps under the node's own names (F-b5668af62a).
 *   2026-12-24 — The step chat_tool_copy: goose's copy goes when its process ends (goose/process-store.ts); no change here.
 *   2026-12-24 — Step team_records: the teams' own records name the pseudonym (team/erasure.ts).
 *   2026-12-24 — Step service_records also takes the records of an account on a node whose id is a single
 *     word (`svc:alice@localhost`), where the time of a first password is kept (erasure-confirmation.ts).
 *   2026-12-24 — Step person_log also takes the records of the person's home moves (F-dadc799af7).
 *   2026-12-24 — The account's home computers go with it: their peers and the record of who allowed each.
 *   2026-12-24 — Step compliance_docs also takes the person out of the use-case register and the reminder
 *     dates (compliance/account-erasure.ts; security review portion 52, F-52535c6294).
 *   2026-12-24 — The step memberships is leaveOrganismsOf in ./erasure-organisms.ts (the 800-line limit;
 *     the move changed nothing).
 *   2026-12-23 — Step signing_requests: the signing requests the account made that nobody signed go, and
 *     the records that list its requests; a signed request stays (security review portion 51, C1). The
 *     sweep after the commit takes what was written beside it and closes the person's wallet sessions.
 *   2026-12-23 — Step usage_watch: the watch's steps on the person end, and its steps and findings name the
 *     pseudonym (security review portion 49, F-7f5bf55523).
 *   2026-12-23 — Step operator_service_lines also takes the account out of the lines of others, where it
 *     had switched a service off (security review portion 49, F-25962f194e).
 *   2026-12-23 — The step chat_tool_copy names in the log that goose keeps its own copy of the account's
 *     conversations (security review portion 42).
 *   2026-12-23 — The step scheduled_jobs removes the held instruction of each schedule, which the node keeps
 *     under its own namespace (schedule/instruction-hold.ts; security review portion 40, C7). The step is in
 *     erasure-schedules.ts.
 *   2026-12-22 — The step capabilities takes the rows the person's agents made as well, and the step
 *     capability_use removes the person's call log lines and vouches in other people's capabilities
 *     (security review portion 33, F-c9e676a2bc and C3).
 *   2026-12-22 — The step node_agent_records clears what the node's own records say about the person's
 *     agents (erasure-agent-records.ts; security review portion 31, round 10). The step shared_records
 *     clears the records of other people, of apps and of the node that name the person
 *     (erasure-shared-records.ts), living document answers and MCP grants among them.
 *   2026-12-22 — The person's publish requests are deleted by step service_records: their records moved to
 *     the account's service namespace (publish-requests/records.ts). The step classification_queue
 *     removes the person's queue of content that waits for the classifier.
 *   2026-12-23 — keepAnOperator: an operator's erase refuses the last active operator, first in the
 *     transaction (operators.ts keepAnotherOperator; change-prover, security review portion 45).
 *   2026-12-23 — Steps security_incidents and operator_notices: the Security page's incidents and the record
 *     of the operator's notices name the pseudonym, and the person's kept upload is deleted (security
 *     review portion 45, F-d3eeebaa40, F-e1226b940b).
 *   2026-12-23 — Step workflow_runs also takes the person's lines out of the workflow indexes of
 *     system@<node> (workflow/index-erasure.ts): a waiting event started in the next holder's account.
 *   2026-12-23 — Step matters: the shared matters the account started go, and its words and name leave the
 *     ones another person started (services/matters/store.ts).
 *   2026-12-22 — Step sent_invitations: what the account had sent and nobody answered ends with it
 *     (services/invitation/erasure.ts, security review portion 37).
 *   2026-12-22 — The boards the erasure changes are held first in the transaction, and a sweep after the
 *     commit takes the places in group threads and the acceptances written beside it (portion 32).
 *   2026-12-24 — The records kept for the person's apps go through erasure-app-records.ts (800-line limit).
 *   2026-12-23 — The words that wait in the outbox about finished work go as well: the work's codes are read before the
 *     cascade gives its rows a pseudonym (security review portion 47, F-1a18e09b81).
 *   2026-12-23 — The servers that follow the person's publications, and the publishers the person followed,
 *     are told (federation/publications/erased.ts; security review portion 47). What a request
 *     wrote there beside the steps goes in a sweep after the commit (erasure-sweeps.ts), and the messages
 *     wait for that commit.
 *   2026-12-23 — The notice of the erasure is kept for every linked server until it took it
 *     (federation/member-account/notice.ts keepAccountNotices; security review portion 46).
 *   2026-12-23 — The revenue splits and the commerce bookings that name the person: their splits go, they
 *     leave other sellers' splits, and the bookings others keep take the pseudonym (commerce/
 *     commerce-erasure.ts; security review portion 43, F-f6de789c9a, F-a96b89f7f4).
 *   2026-12-22 — The buyers of a deleted seller who had a paid part left are told after the commit, and the
 *     operator gets the list (services/exchange/product-ended.ts; Jouni, 2026-12-22).
 *   2026-12-22 — The sellers' notes of the payments the person made for a subscription go too
 *     (commerce/charge-index.ts; security review portion 34).
 *   2026-12-21 — The install_reservations step frees the install places the account reserved
 *     (quota/install-quotas.ts releaseOwnerReservations), which the storage cascade's cortex delete skipped.
 *   2026-12-21 — A sweep after the commit of the workflow runs and their logs, up to its line
 *     (workflow_runs_after_commit): a run the engine read before step workflow_runs and saved after it
 *     came back under the GHII, and the name's next holder listed it. The save itself no longer writes
 *     such a run (run-store.ts runIsGone). The sweeps after the commit moved to erasure-sweeps.ts
 *     (800-line limit).
 *   2026-12-17 — The package_records step counts the offers it pseudonymises (package-erasure.ts; secaudit
 *     portion 28, F-88fbe66a7a).
 *   2026-12-21 — The sweeps after the commit (counters, memory, mandate book) delete only rows last
 *     written up to a line each reads just before it runs (the holder's account time, or the read's
 *     own time while nobody holds the name): the one read of the holder came before the deletes, so a
 *     person who registered the name in between lost their first records, and the counter sweep never
 *     read the holder.
 *   2026-12-21 — The sweep after the commit also forgets the person's home log: a first homeLogOf in
 *     flight wrote it after step person_log and before the commit, and it outlived the erasure. It
 *     keeps a log of the account that holds the name now (forgetEarlierHomeLog, change-prover run).
 *   2026-12-20 — The sweep after the commit also takes the apps' error records (signals.errors.app), which
 *     a public report can write while the account is erased.
 *   2026-12-16 — step() moved to ./erasure-step.ts (the 800-line limit); the move changed nothing.
 *   2026-12-16 — The step publications removes the person's publications and the publications they follow
 *     (services/federation/publications/store.ts, federation phase E).
 *   2026-12-16 — The write buffers held for the length of the erasure moved to erasure-holds.ts
 *     (holdWriteBuffersForErasure) by pure extraction, when this file passed the 800-line limit.
 *   2026-12-16 — The step external_mark removes the outsider mark (services/account/external.ts), so the
 *     next person who registers the freed name is not an outsider (change-prover run on federation phase D).
 *   2026-12-16 — The step mcp_grants removes the permissions the person wrote for their agents and apps on
 *     remote MCP servers (`mcp-grant` records keyed by the GHII); they stayed, and narrowed the agents of a
 *     later account of the same name (security review portion 21, coherence C4).
 *   2026-12-15 — The step mandate_book removes the person's mandate book (`sys:mandate` book.<ghii>,
 *     services/mandate/book.ts), and the sweep after the commit removes it once more; the erasure had
 *     left it, with the names and texts of the mandates shown to the person (security review). The
 *     mandates the node signed stay, as every statement it signs does.
 *   2026-12-15 — A clean-up step that fails, an app not removed whole, or a sweep after the commit that
 *     fails keeps the account name reserved: the owner record is written again as a reservation in the
 *     same transaction, the steps are recorded, and the Security page gets an incident whose "retry"
 *     runs the erasure of the name again (erasure-pending.ts, erasure-retry.ts). A run on a reserved
 *     name is that retry: it takes the recorded agents and pseudonym, and logs no second request and
 *     tells no peer again (F-2eeac82ed3).
 *   2026-12-15 — The outbox of work between two servers loses the account's copies and words (purgeOutboxFor; federation phase 5.4).
 *   2026-12-15 — After the commit, while no new account holds the name, the memory of the account, its
 *     service namespace and its agents is deleted once more: a write of the account's own live
 *     credentials that committed on another connection during the erasure stayed under the released
 *     GHII (F-1d2631d8c2). removeAccountFromOrganism moved to ./erasure-organisms.ts (the 800-line
 *     limit), where the successor of a sole owner is now the first admin or member with an active
 *     account of this node: a name the lists kept after its account went made the next person to
 *     register it the organism's owner.
 *   2026-12-15 — Open work with another server is told to that server as cancelled after the commit (federation phase 5.3, change-prover run).
 *   2026-12-14 — Taking the erased account off an organism changes its owner, member and admin lists
 *     one name at a time, as they are when each change runs (storage removeOrganismOwnerName,
 *     addOrganismOwnerName, removeOrganismMemberName), so an owner added or a member change made at
 *     the same moment stays. The successor of a sole owner is chosen from the lists as they are then.
 *   2026-12-14 — The person's persistent identifier and its log are forgotten (step person_log, federation
 *     phase 4): a new person under the freed name gets a new identifier.
 *   2026-12-13 — At the end, the peers that may hold the person's member account are told to erase it
 *     too (services/federation/member-account/notice.ts; federation phase 2, decision P1).
 *   2026-12-13 — Step knowledge_reviews also unbinds the operator's reviews of the person's packages
 *     (unbindReviewsOfSubjects): bound by name, they passed to the next holder of the name (M4).
 *   2026-12-13 — Step publish_pending_updates: the new content the person's agents and apps changed on
 *     public items and that waited for the person, held under the node's own identity, goes
 *     (services/publish-requests/public-update-content.ts; finding f-portionm2-public-bytes-replace).
 *   2026-12-13 — Step own_file_stores: the person's own file stores record, with its sealed access key,
 *     and the operator's answer for the account go, so the next holder of the name starts with neither
 *     (review in portions, unit M2).
 *   2026-12-12 — The feedback on this person's apps goes in app_builder_records, and the feedback they
 *     gave on other people's apps in the step app_feedback_given (services/app/feedback.ts).
 *   2026-12-08 — Step app_former_names: the names the person's moved apps had (app space phase 3).
 *   2026-12-08 — Step 1a, before every delete: the apps handed on to the custody account by the
 *     person's choice or because others use them, and the records a law asks to keep held or confirmed
 *     (services/app/transfer/erasure-apps.ts, app space phase 3). eraseOwner takes `opts`.
 *   2026-12-08 — Step app_rows: the rows the person appended to any app's row space (app space phase 2).
 *   2026-12-08 — Step app_identities removes the own space of each app whose id is still there
 *     (services/app-space-record/remove.ts) before the ids go; the apps step removed the published apps' spaces.
 *   2026-12-08 — Step app_identities: the stable ids of the person's apps (storage AppIdentity),
 *     including a never-published draft's, which the apps step cannot list.
 *   2026-12-08 — Step workflow_runs: the person's workflow runs and their run logs, rows of the run table
 *     since the runs left memory (storage/types/workflow-runs.ts); their identity leaves the run move's
 *     record of named keys and its Security page incident (run-table-move.ts forgetRunMoveCasesOf).
 *   2026-12-05 — What the person wrote into shared places stays (step 1b, services/workspace/
 *     place-held.ts): the rows they hold in an organism's key space move to the organism's own
 *     namespace before any delete, with the pseudonym in place of their name. The erasure deleted a
 *     workspace's manifest and registry entry with its creator's account, and the workspace stopped
 *     opening for every member. The step is not tolerant: when it fails, the erasure rolls back.
 *   2026-12-05 — Step organism_groups: the person's name leaves the hand-kept members of the groups of
 *     the organisms they were in and every directory group an SSO connection pushed
 *     (organism/operations/groups-erasure.ts), so the next holder of the name is in none of them.
 *   2026-12-01 — The app_domains step: the addresses of the person's apps (storage AppDomain), their
 *     certificates handed to the server task's removal list.
 *   2026-12-01 — Step app_builder_records also erases the products the person's apps sold once and
 *     the purchases made of them (commerce/product-sale.ts).
 *   2026-11-27 — Step package_records: the person's package sales and purchases take the pseudonym,
 *     their seller list and node subscriptions go (secaudit2026nov26).
 *   2026-11-26 — The person's line leaves every operator service's ledger (step operator_service_lines),
 *     and the operators are told that a covered account is gone.
 *   2026-11-20 — holdValueSignalsForErasure joins the write buffers held for the erasure.
 *   2026-11-20 — holdStandingUseForErasure: the buffer of acts an agent did without asking holds the
 *     account like the other write buffers (services/ai-standing/use.ts).
 *   2026-11-19 — Steps site_change_log, moderation and public_activity: the site change log named the
 *     erased person by the bare account name on their app deletes, which the next holder of the name
 *     would read as theirs. It names the pseudonym the held app addresses take, which the erasure now
 *     draws once; flags on the person's content and their appeals go, their reviews name the
 *     pseudonym; the activity feed drops the person's app events (storage/erased-logs.ts).
 *   2026-11-19 — Step apps removes each app as the owner's delete does (services/app/lifecycle.ts
 *     removeWholeApp, which runs services/app/delete-sweep.ts): other people's grants to the app,
 *     their push devices and AI settings naming it, the internet opening, the scope allowance, the
 *     draft, the dependency edges and the content label stayed. Every app of the account, past the
 *     first 50 the list used to return. Step app_addresses holds the app addresses for nobody. The
 *     design specs, roadmaps and plans go for good, not to the bin. The config is a parameter.
 *   2026-12-13 — After the commit the person's visit month records and app behaviour records are deleted
 *     once more: a counter merge on another process of the same database could write one between the
 *     cascade and the commit (security review M3, F-6ead598f33).
 *   2026-11-14 — The visibility and behaviour counters hold the account for the length of the erasure
 *     (holdVisibilityForErasure, holdBehaviourForErasure): a merge that had read the owner before the
 *     cascade wrote its record back after it (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The agent telemetry buffer holds the account for the length of the erasure
 *     (holdTelemetryForErasure): a flush in progress stored an agent's activity rows after the cascade
 *     (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-12-23 — Step content_names gives the pseudonym to the shared fingerprints and the content settings
 *     of workspaces and organisms that name the person (content/names-erasure.ts; security review
 *     portion 41, F-167fe0c0a3).
 *   2026-11-21 — The content risk queue holds the account for the length of the erasure
 *     (holdContentRiskForErasure), and step content_risk gives the pseudonym to the risk marks of what
 *     the person wrote into other people's places (content/risk-erasure.ts).
 *   2026-11-14 — The content intake queue holds the account for the length of the erasure
 *     (holdContentIntakeForErasure): an inspection in progress stored the facts of the erased person's
 *     file after the cascade (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The write-time classification queue holds the account for the length of the erasure
 *     (holdWriteClassificationForErasure): a waiting write was labelled after the cascade (register
 *     finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The receiver delivery log holds the account for the length of the erasure
 *     (holdReceiverLogsForErasure): a waiting entry wrote the log back into the erased person's service
 *     namespace (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The outside party read log and counters hold the account for the length of the
 *     erasure (holdPartyActivityForErasure): a waiting read entry wrote the month's read log back under
 *     the erased GHII (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The call timings hold the account for the length of the erasure
 *     (holdCallTimingsForErasure): a waiting duration wrote the public timing record back under the
 *     erased GHII (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The agent refusal notes hold the account for the length of the erasure
 *     (holdAgentRefusalsForErasure): a note that had read the agent before the cascade was stored
 *     after it (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The record of the permissions a `*` agent uses holds the account for the length of the
 *     erasure (holdScopeUseForErasure): a write that had read the agent before the cascade stored the
 *     record after it (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The memory write tally holds the account for the length of the erasure
 *     (holdWriteTallyForErasure): a count that waited was stored after the cascade, under the erased
 *     person's name (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The usage call buffer holds the account for the length of the erasure
 *     (holdUsageForErasure): a call that waited was stored after the cascade had deleted the
 *     account's calls (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-14 — The consent audit buffer holds the account for the length of the erasure
 *     (holdConsentAuditForErasure): an entry that waited was stored after the cascade had deleted the
 *     account's audit rows (register finding f-2026-11-13-write-buffers-and-erasure).
 *   2026-11-13 — The cascade runs through removeWithClassificationAudit (services/classification/audit.ts):
 *     a classification audit batch that was being written when the erasure began was stored after
 *     the cascade, with the person's rows and name in it.
 *   2026-11-12 — Step join_requests: every join request the account made is deleted and its name
 *     comes off the requests it decided for others (storage.eraseJoinRequestsOfAccount). An open
 *     request under a released name made its next holder a member on approval.
 *   2026-11-08 — After the transaction the account's live AI jobs are let go in the runner, with nothing
 *     written under the erased identity, and the log names `ai_jobs:<n>` when there were some
 *     (secaudit2026nov08b round 15, runGate:erased-account-runs-as-active).
 *   2026-11-08 — After the commit, the account's open MCP sessions are closed on every process
 *     (accountErased; secaudit2026nov08b round 15, eraseOwner/mcp-sessions-not-closed).
 *   2026-11-08 — After the commit, the account's live tunnel sockets are closed on every process, as
 *     deactivation closes them (secaudit2026nov08b round 15, eraseOwner/tunnel-sockets-not-detached).
 *   2026-11-08 — Step code_invitation: the pending code key that provisioned the account is closed, so
 *     it does not act on the next holder of the name (secaudit2026nov08 round 14).
 *   2026-11-04 — The service_records step erases the person's service namespace (services/service-records.ts),
 *     and the log names it only when it held records (codebase analysis 2026-11-03, item B6).
 *   2026-11-15 — The app_parties step: the people registered to the person's apps without an account,
 *     and what they kept in them (storage AppParty, AppPartyData).
 *   2026-11-14 — The help_questions step: the person's questions, the routes that sent questions to
 *     them and their participant row (Ask someone who knows).
 *   2026-11-14 — The secret_shares and vault_device_keys steps: the person's secret shares and requests,
 *     their place on others', and their browsers' end-to-end keys.
 *   2026-11-02 — The mcp_user_credentials step erases the person's own sign-ins on shared MCP servers.
 *   2026-10-29 — The app_builder_records step erases the app plans too (services/app-plan.ts).
 *   2026-10-27 — The app_builder_records step erases the design specs and roadmaps of the person's apps,
 *     keyed by the reusable app id (secaudit2026oct26, app-builder-records-keyed-by-reusable-name-survive).
 *   2026-10-27 — Step name_bound_grants: the operator's beneficiary approval of the person, the accountant
 *     grants other owners gave them, and the agreements naming their account as the counterparty's
 *     (services/owner/internal/name-bound-grants-erasure.ts, secaudit2026oct26).
 *   2026-10-25 — The scheduled_jobs step deletes every job whose ownerScope is the account, not only
 *     those the person made in person: a job an agent or ecosystem app made carries the maker's
 *     identity as createdBy and survived (secaudit2026oct22).
 *   v1.14.0 — 2026-10-23 — The compliance documents of the person's apps go (step compliance_docs),
 *     and the erasure logs itself as a done data subject request (plan doc-mvlftkh9zmc9, C4.3).
 *   v1.13.0 — 2026-10-22 — The knowledge_links step deletes the person's link rows under the bare
 *     account name too: every link writer stored that form until 2026-10-22, so the step, which asked
 *     for the GHII only, found none (secaudit 2026-10, v79).
 *   v1.12.0 — 2026-10-20 — Organism membership is read under the bare account name as well as the
 *     GHII, and the name goes from every owners/admins/members array; the grants other parties made
 *     TO the account and to each of its agents are cleared (secaudit 2026-10,
 *     eraseOwner:memberships-by-ghii-not-bare-name and agent-delete:gaii-keyed-grants-outlive-agent).
 *   v1.11.0 — 2026-10-16 — Each tolerant step runs in a savepoint, so on PostgreSQL a step the
 *     database rejects no longer aborts the transaction and blocks the erasure (QA audit E6-01).
 *   v1.10.0 — 2026-10-09 — The provider_clients step also deletes the app clients each agent brought
 *     under its own GAII (secrets audit 2026-10-09, F3).
 *   v1.9.0 — 2026-10-09 — Two steps: the account's passkeys, and the extensions the person or their
 *     agents installed. Both survived erasure and passed to the next holder of the released name
 *     (secrets audit 2026-10-09, finding 1.2).
 *   v1.8.0 — 2026-10-05 — The classification audit rows still waiting are written before the cascade,
 *     so the rows where the person read someone else's content take the erasure's pseudonym there
 *     (secaudit 2026-10, STO-1).
 *   v1.7.0 — 2026-10-01 — Exchange contracts and grants the account is a party to, as consumer or as
 *     provider, are revoked (services/entitlement-erasure.ts). Their keys hash the owner GHII, which
 *     a reused name reproduces, so the next holder of the name was authorised on them.
 *   v1.6.0 — 2026-10-01 — App rosters are erased (services/app-member-erasure.ts): the account's own
 *     member rows, requests, visits and blanket development rights on every app, and the whole roster,
 *     carry plan and given blanket rights of the apps it owned. Keyed by the reusable account name, so
 *     the next holder of the name inherited them.
 *   v1.5.0 — 2026-09-30 — The person's classification exceptions (records of system@<node>) are erased.
 *   v1.4.0 — 2026-09-30 — Unflushed classification audit rows of the owner are purged first.
 *   v1.3.0 — 2026-09-26 — Work is settled inside storage.deleteOwner() on both backends, for every
 *     door that deletes an account: open work cancelled, the held morsels back with a ledger line,
 *     finished work kept for the other side under the erasure's pseudonym (secaudit 2026-09: A8-4, N6).
 *   v1.2.0 — 2026-09-16 — Remote MCP servers are erased. Added by hand rather than caught by a
 *     gate: check-storage-parity keys on `ownerGaii` and this table's owner column is `ownerGhii`,
 *     which that gate deliberately does not look at yet.
 *   v1.1.0 — 2026-08-29 — Outside connections and the client registrations a person brought
 *     themselves are erased. Neither backend's cascade touched `Connection`, and that is worse than
 *     a retention miss: the row holds a sealed refresh token for somebody's own mailbox, it is
 *     addressed by the GHII string, ownership is a string comparison, and a deleted username is
 *     released for reuse (owner-cascade.ts) — so registering a freed name would have inherited the
 *     previous person's inbox. The gate that finds missing deletions could not see the table:
 *     check-storage-parity.ts knew six owner column names and `principal` was not one, which is
 *     fixed in the same change.
 *   v1.0.0 — 2026-08-11 — Extracted from routes/owners.ts by pure move, then wrapped in one
 *     storage.transaction() (GAP-001's route half).
 */
import { setImmediate as breathe } from 'node:timers/promises';
import type { Storage } from '../../storage/interface.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { leaveOrganismsOf } from './internal/erasure-organisms.js';
import { logger } from '../../utils/logger.js';
import { erasedPartyPseudonym } from '../../storage/erased-party.js';
import { acrossWorkOf, openOf, tellAcrossCancelled } from '../federation/work/cancel.js';
import { purgeOutboxFor } from '../federation/work/outbox.js';
import { evictAgentTelemetry } from '../activity/telemetry-buffer.js';
import { removeWithClassificationAudit, flushClassificationAudit } from '../classification/audit.js';
import { holdWriteBuffersForErasure } from './internal/erasure-holds.js';
import { eraseContentNamesOf } from '../content/names-erasure.js';
import { eraseContentRiskOf } from '../content/risk-erasure.js';
import { purgeExceptions } from '../classification/exceptions.js';
import { forgetQueueOf } from '../classification-run/queue-record.js';
import { eraseAppMembership } from '../app/member-erasure.js';
import { handAppsOnBeforeErasure, type LegalConsent } from '../app/transfer/erasure-apps.js';
import type { ErasureChoice } from '../app/transfer/erasure-plan.js';
import { holdAppLabelsOfErasedAccount } from '../subdomain/held-app-labels.js';
import { erasePublicActivityOf } from '../activity/public-activity.js';
import type { AimeatConfig } from '../../config.js';
import { eraseCommerceNames, tellSplitProviders, type SplitLeft } from '../../commerce/commerce-erasure.js';
import { endPermissionsOfAppsOf } from '../app-rename/ended-permissions.js';
import { eraseAppBuilderRecordsOf, eraseAppIdentitiesOf, eraseWholeAppsOf } from './internal/erasure-app-records.js';
import { eraseCultivarOf } from '../cultivar/erasure.js';
import { eraseFeedbackGivenBy } from '../app/feedback.js';
import { revokeEntitlementsOfAccount, tellOtherParties } from '../entitlement/erasure.js';
import { listEntitlementsByProvider, type MeteredEntitlement } from '../metered/entitlements.js';
import { owedByErasedSeller, tellErasedSellersBuyers } from '../exchange/product-ended.js';
import { erasePackageRecordsOf } from '../packages/sale/package-erasure.js';
import { uninstallExtension } from '../extension/lifecycle.js';
import { releaseOwnerReservations } from '../quota/install-quotas.js';
import { endInvitationsSentBy } from '../invitation/erasure.js';
import { logErasure } from './internal/erasure-log.js';
import { eraseAccountFromCompliance } from '../compliance/account-erasure.js';
import { eraseNameBoundGrants } from './internal/name-bound-grants-erasure.js';
import { hasServiceNamespace, SERVICE_NAMESPACE_PREFIX } from '../../utils/service-namespace.js';
import { eraseBook as eraseMandateBook } from '../mandate/book.js';
import { eraseUnsignedRequestsOf } from '../docsign/erasure.js';
import { nodeContext } from '../node/context.js';
import { noteErasedAccount } from '../node-backup/erased-list.js';
import { homeLinksOf } from '../home-link-record/registry.js';
import { emitChange } from '../event-bus.js';
import { eraseFromMatters } from '../matters/store.js';
import { removeDomainsOfOwner } from '../app-domains/remove-all.js';
import { forgetPerson } from '../operator-services-record/ledger.js';
import { eraseSubscriptionsOf } from '../ecosystem/events.js';
import { announceOperatorServices } from '../operator-services-record/events.js';
import { forgetAccountInGroups } from '../organism/operations/groups-erasure.js';
import { departingIdentities, movePlaceContent, scrubPlaceWriter } from '../workspace/place-held.js';
import { forgetRunMoveCasesOf } from '../workflow/run-table-move.js';
import { forgetWorkflowIndexLinesOf } from '../workflow/index-erasure.js';
import { eraseCapabilitiesOf, eraseCapabilityUseOf } from './internal/erasure-capabilities.js';
import { eraseSchedulesOf } from './internal/erasure-schedules.js';
import { accountChatToolCopy } from '../chat/threads.js';
import { retireSharedChatProcess } from '../chat/session.js';
import { eraseOwnerFileStores } from '../file-store/owner-file-store.js';
import { dropHeldContentOfOwner } from '../publish-requests/public-update-content.js';
import { keepAccountNotices } from '../federation/member-account/notice.js';
import { forgetHomeLog, forgetRemoteLog } from '../identity-record/person-store.js';
import { forgetMoves } from '../identity-record/move-store.js';
import { forgetExternalMark } from '../account/external.js';
import { forgetKeyCredentials } from './key-credentials.js';
import { forgetSignInAttempts } from '../sign-in/password-check.js';
import { erasePublicationsOf } from '../federation/publications/store.js';
import { keepErasureNotices } from '../federation/publications/erased.js';
import { removeMcpGrantsOfOwner } from '../mcp-client/grants.js';
import { forgetPendingErasure, readPendingErasure, reportReservedName, reserveErasedName } from './erasure-pending.js';
import { forgetAgentsInNodeRecords } from './internal/erasure-agent-records.js';
import { forgetAccountInSharedRecords } from './internal/erasure-shared-records.js';
import { closeOpenConnections, eraseConnectedAccounts } from './internal/erasure-connections.js';
import { accountsToEnd, endAtProviders, type AccessLeft } from '../connections/end-at-provider.js';
import { settleBookingsOfOwner } from '../company-public/retention.js';
import { step } from './internal/erasure-step.js';
import { eraseAgentSignInsOf } from './internal/erasure-agent-sign-ins.js';
import { lineAfterCommit, sweepAfterCommit } from './internal/erasure-sweeps.js';
import { forgetPersonInIncidents } from '../incident/erasure.js';
import { forgetPersonInTeams } from '../team/erasure.js';
import { forgetNoticesTo } from '../operator/notify-owner.js';
import { forgetPersonInWatch } from '../usage-watch/erasure.js';
import { keepAnotherOperator } from '../operators.js';
import { readyToRetireNames, retireAccountName } from '../account-name/account-name.js';
import { forgetForkSources } from '../component-address/app-name-context.js';

export interface OwnerErasureResult {
  agentsDeleted: number;
  deletionLog: string[];
  /** The clean-up steps that failed, when there were some: the name stays reserved (erasure-pending.ts). */
  nameReservedFor?: string[];
  /** The connected accounts whose access the node could not end at the provider (connections/end-at-provider.ts). */
  accessLeft: AccessLeft[];
}

/**
 * Erase an owner: everything the storage cascade cannot see, then the cascade itself, in one
 * transaction. Returns what was cleared so the caller can report it.
 */
export async function eraseOwner(
  storage: Storage, nodeId: string, name: string, config: AimeatConfig,
  /**
   * What happens to each app (delete, leave to the operator, give to a named account; the default
   * follows its other users), and the person's confirmation when `apps.legal_records` asks for one
   * (services/app/transfer/erasure-apps.ts).
   */
  opts: { apps?: Record<string, ErasureChoice>; legalConsent?: LegalConsent | null; /** An operator erases this account. */ keepAnOperator?: boolean } = {},
): Promise<OwnerErasureResult> {
  const liveAgents = await loadOwnerAgents(storage, name);
  // A name an earlier erasure keeps reserved (erasure-pending.ts): this run is its retry. The agents that
  // erasure recorded are gone from storage, and rows keyed by their GAIIs are what is still to find.
  const pending = await readPendingErasure(storage, nodeId, name);
  const agents: Array<{ gaii: string }> = [...liveAgents, ...(pending?.agents ?? []).filter(g => !liveAgents.some(a => a.gaii === g)).map(gaii => ({ gaii }))];
  const ghii = `${name}@${nodeId}`;
  const deletionLog: string[] = [];
  // The clean-up steps that failed: any one keeps the name reserved (F-2eeac82ed3).
  const failed: string[] = [];
  // The messages to other servers about the account's publications and follows, sent after the commit.
  const heldNotices: string[] = [];
  // Read before the account goes: a member account of another node's person is not announced (notice.ts).
  const holder = await storage.getOwner(name);
  const managedBy = holder?.managedBy ?? null;
  const { createdAt: accountMadeAt = null, emailHash = null } = (await storage.getGHII(ghii)) ?? {};
  // One pseudonym for the held app addresses and the logs that name the person, so they name one party.
  const logPseudonym = pending?.pseudonym || erasedPartyPseudonym();
  // The other people of the person's shared matters: their open pages are told after the commit.
  let matterPeople: string[] = [];
  // Open work with another server, read before the cascade cancels it here: the other server is told
  // after the commit (federation phase 5.3).
  const acrossWork = await acrossWorkOf(storage, [ghii, ...agents.map(a => a.gaii)]);
  const acrossOpen = openOf(acrossWork);
  // The accounts connected elsewhere, the outside apps' among them: their providers are told at the end.
  const accounts = await accountsToEnd({ storage, config }, [ghii, ...agents.map(a => a.gaii), ...(await storage.getEcosystemAppsByOwner(name)).map(a => a.geai)]);
  // What the account's buyers had paid for and not used, read before the contracts and the parties go.
  const owedToBuyers = await owedByErasedSeller(storage, ghii, await listEntitlementsByProvider(storage, ghii));
  // The sellers whose revenue split the person leaves, told after the commit.
  let splitsLeft: SplitLeft[] = [];
  // The contracts the erasure ended: the other party of each is told after the commit.
  let contractsEnded: MeteredEntitlement[] = [];
  await readyToRetireNames(storage, config);
  const cascade = (): Promise<void> => storage.transaction(async () => {
    // A second run after a lost deadlock starts from nothing: the first was rolled back whole.
    deletionLog.length = 0;
    failed.length = 0;
    if (opts.keepAnOperator) await keepAnotherOperator(storage, name);
    // 0. The account itself, before the first step reads a row of it: a write that gives a right or
    // stores a credential for the account (account/late-write.ts) is stored before this line and found
    // below, or waits for the commit and is refused. deleteOwner takes the same row again, which is too
    // late for the tables the steps clear.
    await storage.holdAccountForErasure(name);
    // An agent made since the list above was read belongs to the account too, and no new one can be now.
    for (const a of await storage.getAgentsByOwner(name)) if (!agents.some(x => x.gaii === a.gaii)) agents.push({ gaii: a.gaii });
    // Every board a step below changes, held in one order before anything else is written: a removed
    // agent or another erasure that shares a board waits, or is waited for, and neither ends with an error.
    await storage.holdBoardsOfAccount(name, [ghii, `ghii:${ghii}`, ...agents.map(a => a.gaii)]);

    // 1. The agents' cached telemetry. Their work is settled inside storage.deleteOwner(), on every
    // door that deletes an account: open work is cancelled and the requester's held morsels go back
    // with a ledger line, for the person's own identity as well as their agents', and finished work
    // stays for the other side under the erasure's pseudonym.
    for (const agent of agents) evictAgentTelemetry(agent.gaii);

    // 1a. The apps, before anything is deleted (app space phase 3): an app the person left to the
    // operator or gave to someone, or that others use and no choice was made for, goes to the custody
    // account; of the apps the erasure deletes, the records a law asks to keep go to the legal hold, or
    // the person's confirmation that they took the duty on is required (apps.legal_records). NOT a
    // tolerant step: a refusal here stops the whole erasure before it deleted anything.
    deletionLog.push(...await handAppsOnBeforeErasure({ storage, config }, {
      name, ghii, pseudonym: logPseudonym, choices: opts.apps, consent: opts.legalConsent ?? null, by: ghii,
    }));

    // 1a2. The bookings of the person's companies, in workspaces that can live on: only the contact
    // records lead to the rows with the bookers' names, so they stay for the retry when this fails. Before
    // 1b, which takes the person's own name out of what is written here.
    await step('company_bookings', async () => {
      const n = (await settleBookingsOfOwner({ storage, config }, ghii)).contacts;
      return n ? `company_bookings:${n}` : null;
    }, deletionLog, storage, failed);

    // 1b. What the person wrote into shared places stays there. Every row they hold in an organism's
    // key space (`organism.<id>.…`: a workspace's manifest and registry entry, documents, records,
    // comments) moves to the organism's own namespace, their name inside it becomes the pseudonym,
    // and the workspace role grants they held as a workspace's creator are filed under the organism
    // (services/workspace/place-held.ts). Before every delete below, which goes by the holder.
    // NOT a tolerant step, on purpose: when the move fails, the deletes that follow would take the
    // other members' workspace with the account, so the whole erasure stops and rolls back, and the
    // account is still there to erase again.
    const departing = await departingIdentities(storage, nodeId, name);
    const memberOf = new Set<string>();
    for (const spelling of [name, ghii]) {
      for (const m of await storage.listMembershipsByGhii(spelling)) memberOf.add(m.organismId);
    }
    const kept = await movePlaceContent({ storage, config }, departing, { organismIds: [...memberOf], pseudonym: logPseudonym });
    const renamed = await scrubPlaceWriter({ storage, config }, departing, logPseudonym);
    if (kept.rows || kept.workspaces || kept.files || renamed) {
      deletionLog.push(`place_content_kept:${kept.rows + renamed},place_workspaces_kept:${kept.workspaces},place_files_kept:${kept.files}`);
    }

    // 1c. The revenue splits and the commerce bookings that name the person (commerce/commerce-erasure.ts):
    // their splits go, they leave other sellers' splits, and the shares booked to them move to the
    // pseudonym before the person's memory is deleted. NOT a tolerant step either: a share is the seller's
    // booking too, and a failed move would let the next step delete it.
    const commerce = await eraseCommerceNames(storage, ghii, logPseudonym);
    splitsLeft = commerce.left;
    if (commerce.splits || commerce.left.length || commerce.records) {
      deletionLog.push(`revenue_splits:${commerce.splits},revenue_splits_left:${commerce.left.length},commerce_records_kept:${commerce.records}`);
    }

    // 2. GHII-level data the per-identity cascade does not reach.
    // First the new content the person's agents and apps changed on public items, held under the node's
    // own identity until the person decided (publish-requests/public-update-content.ts). Read from the
    // person's requests, which step service_records below deletes.
    await step('publish_pending_updates', async () => {
      const n = await dropHeldContentOfOwner({ storage, config: { nodeId } }, ghii);
      return n > 0 ? `publish_pending_updates:${n}` : null;
    }, deletionLog, storage, failed);
    // goose keeps its own copy of the conversations until its process ends (services/chat/threads.ts).
    await step('chat_tool_copy', () => accountChatToolCopy(storage, ghii), deletionLog, storage, failed);
    // The shared-key process that answered this account ends after its last turn, and its folder with it.
    retireSharedChatProcess(ghii);
    await step('ghii_memory', async () => { await storage.deleteAllMemory(ghii); return 'ghii_memory'; }, deletionLog, storage, failed);
    // Shared matters, before the next step deletes the records that name them: what the person started
    // goes, and in one another person started their words and name are taken out.
    await step('matters', async () => {
      if (!hasServiceNamespace(ghii)) return null;
      matterPeople = await eraseFromMatters(storage, ghii);
      return matterPeople.length ? `matters:${matterPeople.length}` : null;
    }, deletionLog, storage, failed);
    // The records this node's services keep for the person in their service namespace
    // (services/service-records.ts). Named in the log only when there were some.
    await step('service_records', async () => {
      // The records that lead to what is left stay: to the matters for the run after the commit, which then
      // removes this namespace (erasure-sweeps.ts), to the booking rows for the retry of the erasure.
      if (failed.includes('matters') || failed.includes('company_bookings')) return null;
      // By the prefix: serviceNamespaceOf throws for an identity it does not know as an account, and an
      // erasure has to end whatever the node's id is.
      const removed = await storage.deleteAllMemory(`${SERVICE_NAMESPACE_PREFIX}${ghii}`);
      return removed ? `service_records:${removed}` : null;
    }, deletionLog, storage, failed);
    // The person's mandate book, under the reserved namespace `sys:mandate` that the per-identity
    // cascade never sees: their mandates and the ones other people's agents showed them, with names
    // and texts. The mandates the node signed stay, as every statement it signs does (attestation.ts),
    // and with no book entry they answer withdrawn or expired, never in force (mandate/check.ts).
    await step('mandate_book', async () => {
      const removed = await eraseMandateBook(storage, ghii);
      return removed ? 'mandate_book' : null;
    }, deletionLog, storage, failed);
    // The signing requests the person or their agents made, under the reserved namespace `sys:docsign`:
    // those nobody signed go, with the names and addresses in them. A signed one is the evidence of
    // everyone who signed it and stays (docsign/erasure.ts).
    await step('signing_requests', async () => {
      const r = await eraseUnsignedRequestsOf({ storage, config }, ghii, [ghii, ...agents.map(a => a.gaii)]);
      return r.removed || r.kept ? `signing_requests:${r.removed},signed_requests_kept:${r.kept}` : null;
    }, deletionLog, storage, failed);
    // The person's persistent identifier and its log (federation phase 4): a new person under the freed
    // name gets a new identifier, so the former person's member accounts elsewhere never open for them.
    await step('person_log', async () => {
      // A member account keeps a copy of its person's log, a local account its own home log.
      const copyId = (await storage.getGHII(ghii))?.externalIdentities?.person;
      const copy = copyId ? await forgetRemoteLog(storage, copyId) : false;
      // The records of a home move name the person, their homes and their agents; read before the log goes.
      const moves = await forgetMoves(storage, ghii);
      return (await forgetHomeLog(storage, ghii)) || copy || moves ? 'person_log' : null;
    }, deletionLog, storage, failed);
    // The person's classification exceptions are records of system@<node>, keyed by their GHII.
    await step('classification_exceptions', async () => {
      await purgeExceptions(storage, nodeId, { owner: ghii });
      return 'classification_exceptions';
    }, deletionLog, storage, failed);
    // The queue of their content that waits for the classifier, a record of system@<node> named by their GHII.
    await step('classification_queue', async () => (await forgetQueueOf(storage, nodeId, ghii) ? 'classification_queue' : null),
      deletionLog, storage, failed);
    // What the node's own records say about the person's agents, which are named by the account.
    await step('node_agent_records', async () => {
      const n = await forgetAgentsInNodeRecords({ storage, config }, name, logPseudonym);
      return n ? `node_agent_records:${n}` : null;
    }, deletionLog, storage, failed);
    // App roles, node lists and other people's grants that name the person or an agent of theirs.
    await step('shared_records', async () => {
      const n = await forgetAccountInSharedRecords({ storage, config }, name, logPseudonym);
      return n ? `shared_records:${n}` : null;
    }, deletionLog, storage, failed);
    // The content risk marks of what they wrote into other people's places name them as the writer:
    // those entries get the pseudonym. Before the memberships go, which say where to look.
    await step('content_risk', async () => {
      const n = await eraseContentRiskOf(storage, nodeId, name, [name, ghii, ...agents.map(a => a.gaii)], logPseudonym);
      return n ? `content_risk:${n}` : null;
    }, deletionLog, storage, failed);
    // The shared fingerprints and the content settings of workspaces and organisms name who made them.
    await step('content_names', async () => {
      const n = await eraseContentNamesOf(storage, nodeId, ghii, logPseudonym);
      return n ? `content_names:${n}` : null;
    }, deletionLog, storage, failed);

    // The person's line in every operator service's ledger, records of system@<node> keyed by their
    // account name (services/operator-services-record/ledger.ts): the next holder of the name starts with none.
    // An erased operator who switched a service off for others takes the pseudonym in those lines.
    await step('operator_service_lines', async () => {
      const n = await forgetPerson(storage, nodeId, name, logPseudonym);
      return n ? `operator_service_lines:${n}` : null;
    }, deletionLog, storage, failed);
    // What the person's ecosystem apps are told about, a record of system@<node> keyed by the account name.
    await step('ecosystem_subscriptions', async () => (await eraseSubscriptionsOf(storage, nodeId, name) ? 'ecosystem_subscriptions' : null), deletionLog, storage, failed);

    await step('consents', async () => {
      const consents = await storage.listConsents(ghii, {});
      for (const c of consents) await storage.deleteConsent(c.id);
      return consents.length ? `consents:${consents.length}` : null;
    }, deletionLog, storage, failed);

    // The person's name in the groups of the organisms they were in and in every directory group a
    // connection pushed (services/organism/operations/groups-erasure.ts), before the memberships that find the
    // organisms go: the next holder of the name is in none of those groups.
    await step('organism_groups', async () => {
      const ids = new Set([...await storage.listMembershipsByGhii(ghii), ...await storage.listMembershipsByGhii(name)].map(m => m.organismId));
      for (const spelling of [name, ghii]) for (const o of await storage.listOrganisms({ member: spelling })) ids.add(o.id);
      const n = await forgetAccountInGroups(storage, nodeId, name, ids);
      return n ? `organism_groups:${n}` : null;
    }, deletionLog, storage, failed);

    // The person's memberships and their name on every roster, by both spellings (erasure-organisms.ts).
    await step('memberships', () => leaveOrganismsOf(storage, name, ghii), deletionLog, storage, failed);

    // Join requests. A request names its person by the account name, as a membership row does, so a
    // request left open would make the next holder of the released name a member the moment an
    // owner approved it. Every request this account made goes, open or decided, with its message;
    // its name comes off the requests it decided for other people, which stay as theirs.
    await step('join_requests', async () => {
      const n = await storage.eraseJoinRequestsOfAccount([name, ghii]);
      return n ? `join_requests:${n}` : null;
    }, deletionLog, storage, failed);

    // Grants other parties made TO this account, which no owner column can find: a consent whose
    // recipient is this person (`alice@node`, and the `ghii:alice@node` form a workspace-role grant
    // uses), a sharing group that holds them as a member, a board that lists them. The agents go
    // below, each with its own sweep, because a grant can name the exact GAII.
    await step('grants_to_account', async () => {
      let n = 0;
      for (const identity of [ghii, `ghii:${ghii}`]) {
        const c = await storage.clearGrantsToIdentity(identity);
        n += c.consents + c.organisms + c.boards + c.sharingGroups + c.registrations;
      }
      return n ? `grants_to_account:${n}` : null;
    }, deletionLog, storage, failed);

    // The same sweep per agent. storage.deleteAgent runs it, but the account deletion below takes
    // the agents through deleteOwner's cascade instead, which never calls that method.
    await step('grants_to_agents', async () => {
      let n = 0;
      for (const agent of agents) {
        const c = await storage.clearGrantsToIdentity(agent.gaii);
        n += c.consents + c.organisms + c.boards + c.sharingGroups + c.registrations;
      }
      return n ? `grants_to_agents:${n}` : null;
    }, deletionLog, storage, failed);

    await step('sessions', async () => { await storage.revokeAllSessions(name); return 'sessions'; }, deletionLog, storage, failed);

    await step('capabilities', () => eraseCapabilitiesOf(storage, ghii), deletionLog, storage, failed);
    await step('capability_use', () => eraseCapabilityUseOf(storage, ghii), deletionLog, storage, failed);

    await step('scheduled_jobs', () => eraseSchedulesOf(storage, nodeId, name, ghii), deletionLog, storage, failed);

    // Approvals of a device, enrolment grants, and the agents' v2 messages, delivery targets and tasks.
    await eraseAgentSignInsOf(storage, name, deletionLog, failed);

    await step('connections', () => eraseConnectedAccounts(storage, config.nodeId, [ghii, ...agents.map(a => a.gaii)]), deletionLog, storage, failed);

    // Remote MCP servers. Same argument as connections, and it has to be made separately because
    // check-storage-parity cannot see this table: its owner column is `ownerGhii`, which is
    // deliberately outside that gate's OWNER_COLUMNS list (see the note there — eighteen tables
    // are waiting on one triage). So nothing automated would have caught a miss here. Each row
    // holds a sealed credential to somebody's issue tracker or wiki, addressed by the GHII string.
    // Only the owner's own servers go: a node-wide server has a NULL ownerGhii and belongs to the
    // operator, and an organism's belongs to the organism, so neither is this person's to erase.
    await step('mcp_servers', async () => {
      const n = await storage.deleteMcpServersByOwner(ghii);
      return n ? `mcp_servers:${n}` : null;
    }, deletionLog, storage, failed);

    // The person's own file stores: the record with the sealed access key, and the operator's
    // answer. Both are keyed by the account name, which erasure releases for reuse. An answer the
    // person gave others as an operator stays with them and names the pseudonym.
    await step('own_file_stores', async () => {
      const n = await eraseOwnerFileStores({ storage, config }, name, logPseudonym);
      return n ? `own_file_stores:${n}` : null;
    }, deletionLog, storage, failed);

    // This person's own sign-ins on shared servers (auth per-user-oauth). The server stays, because
    // it is the node's or the organism's; the token to this person's account at the far side goes.
    await step('mcp_user_credentials', async () => {
      const n = await storage.deleteMcpUserCredentialsByOwner(ghii);
      return n ? `mcp_user_credentials:${n}` : null;
    }, deletionLog, storage, failed);

    // The person's grants on remote MCP servers, and only theirs (mcp-client/grants.ts removeMcpGrantsOfOwner; C4).
    await step('mcp_grants', async () => { const n = await removeMcpGrantsOfOwner(storage, ghii); return n ? `mcp_grants:${n}` : null; }, deletionLog, storage, failed);

    // The secret shares and requests this person made, with their content, events and named people,
    // and this person's place as a recipient or depositor on others' shares. A copy someone already
    // picked up is theirs and stays where they put it. What the person did on others' shares names the
    // pseudonym (storage/erased-account-records.ts, in deleteOwner).
    await step('secret_shares', async () => {
      const n = await storage.deleteSecretSharesByOwner(ghii, logPseudonym);
      return n ? `secret_shares:${n}` : null;
    }, deletionLog, storage, failed);

    // Ask someone who knows: the questions this person asked and where they were sent, the questions
    // sent to this person, and their choices (topics, status, what their AI may do). The direct
    // messages those questions travelled in are erased with the rest of the person's messages.
    await step('help_questions', async () => {
      const n = await storage.deleteHelpDataByOwner(ghii);
      return n ? `help_questions:${n}` : null;
    }, deletionLog, storage, failed);

    // The public keys of this person's browsers for end-to-end shares.
    await step('vault_device_keys', async () => {
      const n = await storage.deleteVaultDeviceKeysByOwner(ghii);
      return n ? `vault_device_keys:${n}` : null;
    }, deletionLog, storage, failed);

    // The client registrations a person brought themselves (their own Entra app, their own X app),
    // and those each of their agents brought under its own GAII. They carry a client secret, so the
    // same argument applies. The agents' were missed until 2026-10-09 (secrets audit 2026-10-09, F3).
    await step('provider_clients', async () => {
      let n = 0;
      for (const principal of [ghii, ...agents.map(a => a.gaii)]) {
        const clients = await storage.listPrincipalProviderClients(principal);
        for (const c of clients) await storage.deletePrincipalProviderClient(c.provider, principal);
        n += clients.length;
      }
      return n ? `provider_clients:${n}` : null;
    }, deletionLog, storage, failed);

    // Each app goes the way the owner's own delete removes it (services/app/lifecycle.ts
    // removeWholeApp): every version in every bucket, and everything the app alone used, including
    // the stores outside this person's namespace that the cascade never sees: other people's grants
    // to the app, their push devices on its origin and their AI settings that name it, the internet
    // opening, the scope allowance, the content label. One app that fails is logged and the next one
    // runs, each in its own savepoint. The list is read again until it is empty, because it comes a
    // page at a time and a delete moves the page.
    await step('apps', async () => {
      const n = await eraseWholeAppsOf(storage, config, { ownerName: name, ownerGhii: ghii }, failed);
      return n ? `apps:${n}` : null;
    }, deletionLog, storage, failed);

    // The stable ids of this person's apps (storage AppIdentity). The apps step took the id of every
    // published app; a draft never published has an id and no app row, so the list above never names it.
    await step('app_identities', () => eraseAppIdentitiesOf(storage, ghii), deletionLog, storage, failed);

    // What other people let this person's apps do, by the app's name: a shared channel, adding members to an
    // organism, a remote MCP server, a company's page (services/app-rename/ended-permissions.ts).
    await step('app_permissions', async () => { const n = await endPermissionsOfAppsOf(storage, nodeId, name); return n ? `app_permissions:${n}` : null; }, deletionLog, storage, failed);

    // The rows this person appended to any app's row space, in their own name or through their agents
    // and the apps they used (storage/types/app-rows.ts): the author is always the person's GHII.
    // The names this person's apps had before they moved to someone else (storage AppFormerName): the
    // rows name this person, and a buyer's access to a moved app no longer needs them once the seller
    // the purchase names is gone.
    await step('app_former_names', async () => {
      const n = await storage.deleteAppFormerNamesOf(ghii);
      return n ? `app_former_names:${n}` : null;
    }, deletionLog, storage, failed);

    await step('app_rows', async () => {
      const n = await storage.deleteAppRowsByAuthor(ghii);
      return n ? `app_rows:${n}` : null;
    }, deletionLog, storage, failed);

    // The held addresses of those apps: held for nobody, so the next holder of the released name does
    // not get an erased person's app origin back (services/subdomain/held-app-labels.ts).
    await step('app_addresses', async () => {
      const n = await holdAppLabelsOfErasedAccount(storage, name, logPseudonym);
      return n ? `app_addresses:${n}` : null;
    }, deletionLog, storage, failed);

    // The node's logs that name the person, under the pseudonym the held addresses took
    // (storage/erased-logs.ts): the site change log keeps its lines and names the pseudonym; the
    // flags on the person's own content go with their appeals, and so do the person's appeals,
    // while a review the person made names the pseudonym; the public activity feed drops the events
    // about the person's apps and names the pseudonym where an event that stays named them.
    // Bell notifications in other people's inboxes are kept: each is the recipient's own copy of a
    // message they received, as the other side's direct messages are, and expires within 90 days
    // (services/notify.ts).
    const identities = [name, ghii, ...agents.map(a => a.gaii)];    await step('site_change_log', async () => {
      const n = await storage.pseudonymiseSiteChangeLog(name, identities, logPseudonym);
      return n ? `site_change_log:${n}` : null;
    }, deletionLog, storage, failed);
    await step('moderation', async () => {
      const r = await storage.eraseModerationParty(identities, logPseudonym);
      const n = r.flagsRemoved + r.appealsRemoved + r.reviewsRenamed;
      return n ? `moderation:${n}` : null;
    }, deletionLog, storage, failed);
    await step('public_activity', async () => {
      const r = await erasePublicActivityOf(storage, config, name, logPseudonym);
      return r.removed + r.renamed ? `public_activity:${r.removed + r.renamed}` : null;
    }, deletionLog, storage, failed);

    // The people who registered to this person's apps without an account, and what they kept in
    // them: rows keyed by the app owner's GHII (storage AppParty, AppPartyData). Their signup
    // settings were memory records under the GHII and went with ghii_memory.
    await step('app_parties', async () => {
      const n = await storage.deleteAppPartiesByOwner(ghii);
      return n ? `app_parties:${n}` : null;
    }, deletionLog, storage, failed);

    // The person's workflow runs and their run logs: rows keyed by the GHII that holds them (storage
    // WorkflowRun, WorkflowRunEvent). A run not moved from memory yet went with ghii_memory.
    await step('workflow_runs', async () => {
      const n = await storage.deleteWorkflowRunsByOwner(ghii);
      // The run move's record of named keys and its Security page incident name the person by their
      // GHII: their lines go, their entries take the erasure's pseudonym and the open ones close.
      const cases = await forgetRunMoveCasesOf(storage, config, ghii, logPseudonym);
      const lines = await forgetWorkflowIndexLinesOf(storage, nodeId, ghii);
      return n || cases || lines ? `workflow_runs:${n}${cases ? `,run_move_cases:${cases}` : ''}${lines ? `,workflow_index_lines:${lines}` : ''}` : null;
    }, deletionLog, storage, failed);
    // The Security page's incidents and their kept files, and the record of the operator's notices: both
    // are the node's own, so they stay, under the pseudonym (services/incident/erasure.ts). After
    // workflow_runs, which finds the entries it closes by the person's GHII.
    await step('security_incidents', async () => {
      const n = await forgetPersonInIncidents(storage, config, { name, ghii }, logPseudonym);
      return n ? `security_incidents:${n}` : null;
    }, deletionLog, storage, failed);
    await step('operator_notices', async () => {
      const n = await forgetNoticesTo(storage, nodeId, name, logPseudonym);
      return n ? `operator_notices:${n}` : null;
    }, deletionLog, storage, failed);
    // The usage watch's steps and findings: the node's own too, and a step on the person ends.
    await step('usage_watch', async () => {
      const n = await forgetPersonInWatch(storage, nodeId, { name, ghii }, logPseudonym);
      return n ? `usage_watch:${n}` : null;
    }, deletionLog, storage, failed);

    // The teams' own records name who asked, decided and took work (services/team/erasure.ts).
    await step('team_records', async () => {
      const n = await forgetPersonInTeams(storage, config, { name, ghii, emailHash }, logPseudonym, { memberOf, config });
      return n ? `team_records:${n}` : null;
    }, deletionLog, storage, failed);

    // The addresses of the person's apps (storage AppDomain, services/app-domains/). Each app's own
    // sweep above removes its addresses; this takes any left by an app whose record was already gone,
    // and hands every certificate to the server task's removal list.
    await step('app_domains', async () => {
      const n = await removeDomainsOfOwner({ storage, config }, name);
      return n ? `app_domains:${n}` : null;
    }, deletionLog, storage, failed);

    // The compliance records that name this person: their apps' documents, the use-case register's
    // entries and the dates of reminders (compliance/account-erasure.ts). They are records of
    // system@<node>, which the cascade does not reach, and the name is released for reuse.
    await step('compliance_docs', async () => eraseAccountFromCompliance(storage, nodeId, { name, ghii }, logPseudonym),
      deletionLog, storage, failed);

    // App rosters, right after the apps: the roster of an app goes with the app. The records live in
    // platform namespaces keyed by the bare account name, which the cascade never sees and which is
    // released for reuse, so a surviving row hands the next holder of the name the previous person's
    // memberships, development rights, requests and visits. Reads the app id from each record, so it
    // does not depend on the apps step above having succeeded.
    await step('app_membership', async () => {
      const c = await eraseAppMembership(storage, name);
      const n = c.members + c.requests + c.visits + c.plans + c.blanketGrants + c.invites;
      return n ? `app_membership:${n}` : null;
    }, deletionLog, storage, failed);

    // The design specs and roadmaps of this person's apps: records in platform namespaces keyed by the
    // app id `<name>/<filename>`, which the cascade never sees and the next holder of the name reuses
    // (secaudit2026oct26, owner-erasure:app-builder-records-keyed-by-reusable-name-survive).
    await step('app_builder_records', async () => { const n = await eraseAppBuilderRecordsOf(storage, name, ghii); return n ? `app_builder_records:${n}` : null; }, deletionLog, storage, failed);

    // The person's Cultivar parts: kept under `system@`, keyed by the part name and holding the GHII,
    // which the next holder of the name would match (security review portion 71, F-4d7b20a80d).
    await step('cultivar_parts', () => eraseCultivarOf(storage, nodeId, ghii), deletionLog, storage, failed);

    // The feedback this person gave on other people's apps: their words, kept in each app's record,
    // which the cascade never sees. The Messages threads go with the person's mailbox.
    // The outsider mark is keyed by the account name, which a new person can take (account/external.ts).
    await step('external_mark', async () => (await forgetExternalMark(storage, name)) ? 'external_mark' : null, deletionLog, storage, failed);

    // A person's publications to partners and the ones they follow (federation phase E): kept under the
    // node's own namespace, keyed by the account name. The other servers are told by the outbox job.
    await step('publication_notices', async () => { const n = await keepErasureNotices(storage, name, { held: heldNotices }); return n ? `publication_notices:${n}` : null; }, deletionLog, storage, failed);
    await step('publications',async () => { const n = await erasePublicationsOf(storage, name); return n ? `publications:${n}` : null; }, deletionLog, storage, failed);

    await step('app_feedback_given', async () => {
      const n = await eraseFeedbackGivenBy(storage, ghii);
      return n ? `app_feedback_given:${n}` : null;
    }, deletionLog, storage, failed);

    // Exchange contracts and grants (services/entitlement/erasure.ts). Keyed by a hash of the
    // consumer's owner GHII, which a new holder of the name gets back unchanged, so an active record
    // authorises them; on the provider side it bills to or is carried by them. Revoked, not deleted:
    // the other party's spend and earnings history stays readable.
    await step('entitlements', async () => {
      const c = await revokeEntitlementsOfAccount(storage, name, nodeId);
      contractsEnded = c.ended;
      const n = c.asConsumer + c.asProvider;
      return n ? `entitlements:${n}` : null;
    }, deletionLog, storage, failed);

    // The package sale records that name the person by the released name: their sales and purchases
    // take the pseudonym, their seller list and node subscriptions go (services/packages/sale/
    // package-erasure.ts). The package rows' author column is in the storage rule list (secaudit2026nov26).
    await step('package_records', async () => {
      const c = await erasePackageRecordsOf(storage, { name, identities: [ghii, ...agents.map(a => a.gaii)] }, logPseudonym);
      const n = c.sales + c.purchases + c.sellerLists + c.subscriptions + c.holders + c.requests + c.offers + c.payments + c.withdrawals;
      return n ? `package_records:${n}` : null;
    }, deletionLog, storage, failed);

    // The operator's beneficiary approval, the accountant grants other owners gave the person, the right to open
    // apps without an operator, and the agreements naming the account as the counterparty's: kept by others,
    // keyed by the released name (services/owner/internal/name-bound-grants-erasure.ts, secaudit2026oct26).
    await step('name_bound_grants', async () => {
      const c = await eraseNameBoundGrants({ storage, config }, name);
      const n = c.approvals + c.accountantLists + c.agreements + c.functions + c.signatories + c.openers;
      return n ? `name_bound_grants:${n}` : null;
    }, deletionLog, storage, failed);

    // The code key that provisioned this account, while it is still pending. It names the account by
    // its bare name, which is released for reuse, so a pending key would list, cancel and rotate the
    // password of the next holder of the name. Closed, not deleted: the organism's list of keys is its
    // history (secaudit2026nov08 round 14). The key routes also ask whether the account holding the
    // name is the one the key made (key-credentials.ts accountMadeBy), for keys an older erasure left.
    await step('code_invitation', async () => {
      const inv = await storage.getCodeInvitationByProvisionedOwner(name);
      if (!inv || inv.status !== 'pending') return null;
      await storage.updateInvitation(inv.id, { status: 'cancelled' });
      return 'code_invitation';
    }, deletionLog, storage, failed);

    // The invitations this account had sent and nobody answered (services/invitation/erasure.ts).
    await step('sent_invitations', async () => {
      const n = await endInvitationsSentBy(storage, nodeId, name);
      return n ? `sent_invitations:${n}` : null;
    }, deletionLog, storage, failed);

    // Passkeys. The row is found by credential id and names the account by its bare name, which is
    // released for reuse, so a surviving row signed the previous holder's device in to the next
    // holder's account (secrets audit 2026-10-09, finding 1.2).
    await step('passkeys', async () => {
      const n = await storage.deletePasskeysByOwner(name);
      return n ? `passkeys:${n}` : null;
    }, deletionLog, storage, failed);
    // The sign-in records the node keeps under names of its own, one per address: a code key's sealed
    // first password and agent keys, and the wrong passwords and codes counted (F-b5668af62a).
    await step('sign_in_records', async () => {
      const n = await forgetKeyCredentials(storage, ghii) + await forgetSignInAttempts(storage, ghii);
      return n ? `sign_in_records:${n}` : null;
    }, deletionLog, storage, failed);

    // Extensions this person or their agents installed. The installer is who may upload new code to
    // an extension, and its stored secrets are carried across an update, so a surviving row made the
    // next holder of the name the installer of the previous person's extension, keys included.
    // uninstallExtension takes the extension's memory, its instances' memory and its schedules too.
    await step('extensions', async () => {
      const installers = new Set([ghii, name, ...agents.map(a => a.gaii)]);
      const mine = (await storage.listExtensions({ lean: true })).filter(e => installers.has(e.installedBy));
      for (const e of mine) await uninstallExtension({ storage }, e.name);
      return mine.length ? `extensions:${mine.length}` : null;
    }, deletionLog, storage, failed);

    // The install places this account reserved (quota/install-quotas.ts): the storage cascade deletes its
    // cortexes without the uninstall that frees one, and a name reused after the erasure must not
    // meet the previous holder's reservations.
    await step('install_reservations', async () => {
      await releaseOwnerReservations(storage, name);
      return null;
    }, deletionLog, storage, failed);

    await step('ext_instances', async () => {
      // Some instances record the bare owner name as createdBy rather than the GHII.
      const count = await storage.deleteExtensionInstancesByOwner(ghii);
      const count2 = await storage.deleteExtensionInstancesByOwner(name);
      return count + count2 ? `ext_instances:${count + count2}` : null;
    }, deletionLog, storage, failed);

    await step('knowledge_links', async () => {
      // The links this person contributed. Written with the GHII since 2026-10-22; a row written
      // before carries the bare account name, the form every link writer stored until then (secaudit
      // 2026-10, v79). The links of their packages go with the per-identity cascade (ownerGaii).
      const count = await storage.deleteLinksByContributor(ghii);
      const count2 = await storage.deleteLinksByContributor(name);
      return count + count2 ? `knowledge_links:${count + count2}` : null;
    }, deletionLog, storage, failed);

    await step('knowledge_reviews', async () => {
      const count = await storage.deleteReviewsByOperator(ghii);
      // The operator's reviews OF this person's packages stay for the operator, bound to no account:
      // bound by name, they would pass to the next holder of the released name (security review M4).
      const unbound = await storage.unbindReviewsOfSubjects([ghii, ...agents.map(a => a.gaii)]);
      return count + unbound ? `knowledge_reviews:${count}${unbound ? `,unbound:${unbound}` : ''}` : null;
    }, deletionLog, storage, failed);

    // 3. The per-identity cascade, agents, GHIIs and the owner record.
    await breathe(); // The longest single call; other requests get a turn before it (erasure-step.ts).
    await storage.deleteOwner(name, ghii);
    await retireAccountName(storage, config, name);
    // 3a. A step that failed left rows under the name: the erasure finishes for the person, and the name
    // stays reserved until the steps run again and succeed (erasure-pending.ts; Jouni, 2026-12-15).
    if (failed.length) {
      await reserveErasedName(storage, nodeId, { name, agents: agents.map(a => a.gaii), pseudonym: logPseudonym, steps: [...new Set(failed)], at: new Date().toISOString() });
    } else if (pending) {
      await forgetPendingErasure(storage, nodeId, name);
    }
  }, { againOnDeadlock: true });
  // The write buffers that take a row on a request and write it later hold the account for the length
  // of the erasure: its waiting rows are dropped, a write in progress answers first so the cascade
  // reaches it, and no new row of the account is kept until the cascade has run. A row that waited
  // was stored after the cascade and brought the erased person back into the table (register finding
  // f-2026-11-13-write-buffers-and-erasure). When the erasure fails, the dropped rows stay dropped.
  const account = { name, ghii };
  const releases: Array<() => void> = [];
  try {
    await holdWriteBuffersForErasure(account, storage, releases);
    // The cascade deletes the classification audit rows of the person's content and renames the person
    // where they were the reader of someone else's. A row that waits in memory, or is being written
    // while the cascade runs, would be stored after it and bring the erased person back into the log
    // (TARGET-082 review), so the cascade is ordered against the audit's writes: the person's waiting
    // rows are dropped before it and after it, and no write runs beside it.
    await removeWithClassificationAudit({ owner: ghii }, async () => {
      // What stays waiting is other people's content, some of it read by this person: written now, so
      // the cascade gives those rows the erasure's pseudonym as it does the stored ones (secaudit
      // 2026-10, STO-1). Written after the cascade, they would carry the name.
      await flushClassificationAudit();
      await cascade();
      closeOpenConnections(nodeId, name);
    });
  } finally {
    for (const release of releases) release();
  }
  // A restore of a backup from before finds the account here when this database is lost (node-backup/erased-list.ts).
  if (holder && !pending) noteErasedAccount(config, name, holder.createdAt, opts.apps);
  // Whether step 3a reserved the name in the transaction; a sweep below that fails reserves it after.
  const reservedInCascade = failed.length > 0;
  // What was written beside the cascade goes once more, now that the commit is done (erasure-sweeps.ts).
  await sweepAfterCommit(storage, { nodeId, name, ghii, agents, heldNotices, pseudonym: logPseudonym }, { failed, deletionLog }, config);
  forgetForkSources(); // Copies of the account's apps name the pseudonym now (component-address/app-name-context.ts).
  // A sweep after the commit that failed leaves rows under the GHII the name gives: the name is reserved
  // now, unless someone registered it in between, which the reservation cannot undo.
  if (failed.length && !reservedInCascade) {
    await reserveErasedName(storage, nodeId, { name, agents: agents.map(a => a.gaii), pseudonym: logPseudonym, steps: [...new Set(failed)], at: new Date().toISOString() })
      .catch(err => logger.warn('owner-erasure: the name was not reserved after a failed sweep', { name, error: String(err) }));
  }
  const left = await readPendingErasure(storage, nodeId, name)
    .catch(err => { logger.warn('owner-erasure: the record of the reserved name was not read; no incident', { name, error: String(err) }); return null; });
  if (failed.length && left) await reportReservedName(storage, config, left);

  //    What waits in the outbox for another server loses the account's copies and words (outbox.ts), after the
  //    commit and before any other server is waited for: the outbox job runs meanwhile. By name only up to the line.
  await purgeOutboxFor(storage, [ghii, ...agents.map(a => a.gaii)], acrossWork.map(w => w.trackingCode), await lineAfterCommit(storage, name));
  //    The other server of each open work item with one is told it is cancelled, after the commit:
  //    a home returns the requester's escrow there, a provider's server cancels its row.
  await tellAcrossCancelled({ storage, config }, acrossOpen, 'The account was erased.');
  for (const person of new Set(matterPeople)) emitChange('matters', person);
  //    The buyers of what the account sold, once their contracts have ended (a retry does it otherwise).
  if (!failed.includes('entitlements')) {
    await tellOtherParties(storage, contractsEnded, name, nodeId);
    await tellErasedSellersBuyers({ storage, config }, logPseudonym, owedToBuyers);
  }
  await tellSplitProviders(storage, splitsLeft);

  // 4. The person's home computers: their peers go, with the record that names the account beside each.
  //    What a failure leaves is ended at the next start (services/home-link/ops.ts settleHomePeers). Up to
  //    the line, as each sweep above: somebody may hold the name by now, and theirs stay.
  const computersLine = await lineAfterCommit(storage, name);
  if (computersLine) {
    try {
      await homeLinksOf(nodeId)?.forgetAccount(ghii, computersLine);
    } catch (err) {
      logger.warn('eraseOwner: a home computer of the erased account was not removed; the next start removes it', { owner: name, error: String(err) });
    }
  }
  //    An account the operator services covered is gone (services/operator-services-record/events.ts).
  await announceOperatorServices(storage, config);

  // The account's AI jobs live in the runner of this process, beside their stored records, and a job
  // that waited for a deactivated account or sat in the queue would otherwise run now, pay, and write
  // its record, its answer and its day log under the erased identity again. After the transaction, so
  // a rolled-back erasure keeps its jobs (services/ai-jobs/service.ts dropAccountJobs; secaudit2026nov08b
  // round 15, runGate:erased-account-runs-as-active). A job started after the line is the next holder's.
  const aiJobs = nodeContext().aiJobs;
  const jobsLine = aiJobs ? await lineAfterCommit(storage, name) : null;
  if (aiJobs && jobsLine) {
    const n = await aiJobs.dropAccountJobs(ghii, jobsLine)
      .catch(err => { logger.warn('owner-erasure: the account\'s AI jobs were not let go', { name, error: String(err) }); return 0; });
    if (n) deletionLog.push(`ai_jobs:${n}`);
  }

  // A retry of a reserved name's erasure (erasure-pending.ts) logs nothing again and tells no peer
  // again: the first run did both.
  if (!pending) {
    await logErasure(storage, nodeId, name);
    // The peers that may hold this person's member account erase it too (federation phase 2). The notices
    // are kept here first, so a peer that is away now is told later; the sending itself is not awaited:
    // an erasure here never waits on another node.
    await keepAccountNotices(nodeId, name, 'erased', managedBy, accountMadeAt);
  }

  const accessLeft = await endAtProviders(accounts);
  return { agentsDeleted: liveAgents.length, deletionLog, accessLeft, ...(failed.length ? { nameReservedFor: [...new Set(failed)] } : {}) };
}
