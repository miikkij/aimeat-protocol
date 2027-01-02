/**
 * @file run-e2e-ci.ts
 * @description Cross-platform E2E test runner with automatic server lifecycle and backend cleanup.
 * @structure Suite list, the reconciliation that holds it against the directory, argument parsing,
 *   per-suite execution, and summary reporting. The node under test -- its environment, its
 *   lifecycle and its database -- lives in run-e2e-server.ts.
 * @usage
 *   node --import tsx test/run-e2e-ci.ts
 *   node --import tsx test/run-e2e-ci.ts --test=e2e-mcp
 *   node --import tsx test/run-e2e-ci.ts --guards
 *   node --import tsx test/run-e2e-ci.ts --tests-file=<path>   (one suite name a line)
 *   node --import tsx test/run-e2e-ci.ts --guards --production-settings   (the guard tier's lane)
 *   node --import tsx test/run-e2e-ci.ts --purpose --production-settings  (the purpose tier, same lane)
 * @version-history
 *   2027-01-02 -- Add e2e-app-owner-open-browser.ts: an app only its owner opens keeps its link and its session.
 *   2027-01-02 -- e2e-email.ts (disabled since 2026-06-14) and pg-kysely-memory.ts (run by nothing) are removed;
 *                 e2e-email-delivery.ts and the storage contract tests hold what they asked.
 *   2026-12-31 -- Add e2e-site-mirror.ts: a mirror proves which node it is before it gets the members' pages.
 *   2026-12-30 -- Add e2e-workspace-active-spaces.ts: the operator's limit of active spaces in one workspace, on every surface.
 *   2026-12-30 -- Add e2e-memory-count-newest.ts: the count of a key prefix with its newest change, moved out of e2e-memory-full.ts.
 *   2026-12-29 -- Add e2e-extension-email-grant-update.ts: an update that removes the email grant asks or warns on every path.
 *   2026-12-29 -- Add e2e-pitfall-round-answers.ts: the answers the pitfall registry round added (G1 to G3).
 *   2026-12-29 -- Add e2e-intake-form-define.ts: an agent defines a public intake form over MCP and the CLI, and defines it again.
 *   2026-12-29 -- Add e2e-storage-write-as-owner.ts: an agent stores a file under its owner's name with storage:write-as-owner.
 *   2026-12-29 -- Add e2e-connector-remove.ts: removing a computer ends the keys of its agents (consumer accounts phase 8).
 *   2026-12-29 -- Add e2e-workspace-follow.ts: a person follows a workspace document and the server tells them when it changes.
 *   2026-12-27 -- Add e2e-removed-app-offers.ts: an app removed with its package offers no tool to others, and one published under the name gives them back.
 *   2026-12-26 -- Add e2e-cortex-memory-ceilings.ts: a cortex activation and a redeploy answer to the memory limits, 413 QUOTA_EXCEEDED (security review portion 71, Q3; U5 decision 17).
 *   2026-12-26 -- Add e2e-offers-record-version.ts: the offers document is written on the version its writer read, on REST and in the CLI handler (security review U7, decision 5, F-2052f2dd7e).
 *   2026-12-26 -- Add e2e-realtime-anonymous-upgrade-count.ts: a realtime upgrade with no credential in anonymous mode is counted per address (security review portion 74, F-6deb2f4833).
 *   2026-12-26 -- Add e2e-cli-dispatch-route-decides.ts: the CLI dispatch handlers leave the storage key and the company fields to the route.
 *   2026-12-29 -- Add e2e-hosted-computers.ts: a computer the operator runs for an account, from the order to its end (consumer accounts phase 9).
 *   2026-12-29 -- Add e2e-account-restore-limits.ts: what a restore of one account never undoes (consumer accounts phase 7).
 *   2026-12-29 -- Add e2e-account-restore.ts: one account back from a backup, the others unchanged (consumer accounts phase 7).
 *   2026-12-27 -- Add e2e-shop-account-calls.ts: each call of a program that sells accounts is sent twice (consumer accounts phase 7).
 *   2026-12-27 -- Add e2e-own-limits.ts: the limits an operator gives one account (consumer accounts phase 6).
 *   2026-12-27 -- Add e2e-account-limits.ts: the message limits and the shared quota of one account (consumer accounts phase 5).
 *   2026-12-27 -- Add e2e-content-review.ts: a report without an account, and a moderator who opens and decides one piece of content (consumer accounts phase 5).
 *   2026-12-27 -- Add e2e-moderation-decisions.ts: a moderator's act needs a reason, is told, can be appealed and holds (consumer accounts phase 5).
 *   2026-12-27 -- Add e2e-closed-account.ts and its three areas: what a closed account made public is gone, and back when it opens.
 *   2026-12-26 -- Add e2e-consumer-mode.ts: a new account on a consumer node publishes nothing by accident.
 *   2026-12-26 -- check-stranger-questions.ts is on NOT_SUITES: it is a check that reads the stranger helpers.
 *   2026-12-26 -- A local run on SQLite says that the PostgreSQL run comes first (Jouni, 2026-12-26).
 *   2026-12-26 -- Add e2e-extension-source-answer.ts: the source of a large extension is read whole, one answer at a time.
 *   2026-12-26 -- Add e2e-stranger-lists.ts: no list, search or tool shows a stranger another account's closed things.
 *   2026-12-26 -- Add e2e-stranger-work.ts, -market.ts, -money.ts, -network.ts and -personal.ts: the same for every other kind of thing.
 *   2026-12-25 -- Add e2e-stranger-answers.ts: a closed thing and a made-up one give a stranger the same answer.
 *   2026-12-25 -- Add e2e-cortex-parts-visibility.ts: what an activated cortex makes takes the visibility of the cortex.
 *   2026-12-25 -- Add e2e-install-limits.ts: one account cannot use up the node's places for cortexes.
 *   2026-12-25 -- Add e2e-schema-lock-list.ts: the list of locks answers a signed-in caller, without the locks of strangers.
 *   2026-12-26 -- Add e2e-ext-person-space.ts: an extension's own space in a person's memory, and the person's permission.
 *   2026-12-25 -- Add e2e-schema-lock-own-account.ts: a structure lock holds the account that set it and no other.
 *   2026-12-25 -- Add e2e-ext-caller-scopes-keep.ts: the callers of an extension from before the update keep its use.
 *   2026-12-25 -- Add e2e-ext-caller-scopes.ts: an extension reads files and publishes packages with its caller's permissions.
 *   2026-12-25 -- e2e-msm-ownership.ts joins the list (not the guard tier): the next account of an erased name does
 *     not delete its MSM integrations (security review portion 60, C3).
 *   2026-12-25 -- Add e2e-agent-acts-alone-work.ts: an agent does the owner's acts on the account's work alone (security review, items E1.1 to E1.7).
 *   2026-12-25 -- e2e-app-catalogue-reads.ts joins the list (not the guard tier): the tag search, the page and the
 *     store lists of the app catalogue (security review portion 60).
 *   2026-12-25 -- A green suite is recorded with the change it ran on, so pnpm ready does not run it again.
 *   2026-12-25 -- Add e2e-agent-acts-alone-account.ts: an agent does the owner's acts on the account alone (security review, items E2.1 to E2.7).
 *   2026-12-24 -- Add e2e-operator-profile.ts: an operator clears a person's profile content and never deletes the profile of an account that exists (security review, item 45.1).
 *   2026-12-24 -- Add e2e-push-signout.ts and e2e-realtime-participants.ts: a device after the sign-out, and what
 *     the maker of a realtime room decides about its participants (security review, items 32.1, 32.3 and 32.4).
 *   2026-12-24 -- Add e2e-agent-acts-alone.ts: an agent that holds the permission for an act does it alone (security review, items 50.5 and 32.6).
 *   2026-12-24 -- Add e2e-operator-service-reads.ts: what an operator service's agent read is in the person's own feed (security review, item 49.5).
 *   2026-12-24 -- Add e2e-mail-sending-block.ts: a block of mail sending covers every way an account sends mail out (security review, item 49.4).
 *   2026-12-24 -- Add e2e-config-ranges-and-limits.ts: settings outside their range on the Security overview, and the limits that follow the global one (security review, items 45.3 and 50.2).
 *   2026-12-24 -- e2e-purpose-reuse.ts joins the list (not the guard tier) and PURPOSE_SUITES: an agent finds material others offer and uses it on its own.
 *   2026-12-24 -- Add e2e-reuse-nodes.ts: content reuse between two real nodes, from the person's leave to the maker's count.
 *   2026-12-24 -- e2e-reuse.ts joins the list (not the guard tier): content reuse, one newsletter from a search to its source list.
 *   2026-12-25 -- Add e2e-compliance-report-retention.ts: how long a stored compliance report is kept, and an erased account in one (security review, item 52.3).
 *   2026-12-24 -- Add e2e-app-data-model.ts: the data map made from an app's data model, and what a changed field reaches.
 *   2026-12-24 -- Add e2e-refusals-teams.ts: the refusal of each team route and of the permission to use AI.
 *   2026-12-24 -- Add e2e-ai-permission.ts: which AI may have an organism's material, on REST, MCP and the CLI.
 *   2026-12-24 -- Add e2e-team-tools.ts: the apps a team uses, and one taken into use for every team of a unit.
 *   2026-12-24 -- Add e2e-team-handovers.ts: work goes from one team to another, comes back and is taken.
 *   2026-12-24 -- Add e2e-team-unit.ts: a team belongs to a unit.
 *   2026-12-24 -- Add e2e-compliance-integrity.ts: the compliance records keep what somebody stored, on REST, MCP and the CLI (security review portion 52).
 *   2026-12-23 -- Add e2e-docsign-requests.ts (signing requests of several accounts, their limit and account deletion) and e2e-classified-copies.ts (a copy keeps its label; the hash lookup), on REST and MCP (security review portion 51).
 *   2026-12-23 -- Add e2e-docsign-trust-path.ts: what a signature must rest on before it is called valid, on REST and MCP (security review portion 51).
 *   2026-12-23 -- Add e2e-docsign-changes.ts: what a PDF shows differently after a signature, on REST and MCP (security review portion 51).
 *   2026-12-23 -- Add e2e-schedule-edit-checks.ts: an edit of a schedule is checked as a new one is.
 *   2026-12-23 -- Add e2e-workflow-authority.ts: whose permission `fresh` takes, and what a review answer marks.
 *   2026-12-23 -- Add e2e-provenance-statement-rights.ts: who may state how content was made, and who reads it.
 *   2026-12-22 -- Add e2e-ai-use-reach.ts: what ai:use alone lets an app and an agent read and replace.
 *   2026-12-22 -- Add e2e-capability-reader-view.ts: what the capability registry answers somebody who does not own an entry.
 *   2026-12-24 -- Add e2e-table-file.ts: a stored Excel or CSV file is read whole or refused with its size.
 *   2026-12-25 -- Add e2e-archived-record-publish.ts: a publish does not write over an archived record (security review portion 59, C1).
 *   2026-12-24 -- Add e2e-workspace-published-over-bare.ts: a publish wins over a record from before versions, in every reader and in a workflow's question.
 *   2026-12-23 -- Add e2e-admin-acts-recorded.ts: an operator's acts on the admin routes are in the trail, on REST, MCP and the CLI (security review portion 45).
 *   2026-12-23 -- Add e2e-operator-bounds.ts: what bounds a restore by the operator's agent, an operator's erase and the operator role (security review portion 45).
 *   2026-12-23 -- Every vitest-*.ts in test/ is vitest's setup and no suite: two new ones were on no list.
 *   2026-12-23 -- Add e2e-compliance-report-mail.ts: the compliance report by email, its list and the reader's stop link.
 *   2026-12-23 -- Add e2e-learned-rules.ts: a correction one AI got, as a rule every AI of the person reads after a yes.
 *   2026-12-23 -- Add e2e-past-chats.ts: what a person left unfinished in earlier conversations, from the chosen conversations to their open items.
 *   2026-12-23 -- Add e2e-matters-work.ts: work one person hands to another, sent, returned and taken forward.
 *   2026-12-23 -- Add e2e-matters.ts: two people settle one thing, each through their own AI, to one agreement.
 *   2026-12-22 -- Add e2e-row-labels.ts: a row's classification label holds whatever its row space is called.
 *   2026-12-22 -- Add e2e-dataproduct-links.ts: which app a data product comes from, who reads it, and who is told.
 *   2026-12-22 -- Add e2e-customer-mail-rules.ts: what a mail to a customer keeps (the unsubscribe, the invoice permission, the reply address, the tracking image) (security review portion 37).
 *   2026-12-23 -- Add e2e-federation-join-requests.ts and e2e-federation-publication-holders.ts: a server that asks to join, and what a publication's holders and followers can do to each other (security review portion 47).
 *   2026-12-23 -- Add e2e-genesis-intake.ts and e2e-federation-peer-intake.ts: what another federation's and a linked node's data become here (security review portion 48).
 *   2026-12-23 -- Add e2e-dsp-limits.ts: what a data space participant cannot do to an owner or to the others (security review portion 48).
 *   2026-12-23 -- Add e2e-federation-network-choices.ts: what the person who runs a network of servers chooses (security review portion 47).
 *   2026-12-23 -- Add e2e-disputes-rules.ts: the parties of a work dispute over REST, MCP and CLI (security review portion 43).
 *   2026-12-23 -- Add e2e-beneficiary-money-safety.ts: revenue shares, payouts and grants when something ends (security review portion 43).
 *   2026-12-22 -- Add e2e-ext-time-limit.ts: an extension action ends at its time limit and never stops the node from answering.
 *   2026-12-22 -- Add e2e-invitation-limits.ts: the limits on an invitation's code mails, wrong codes and notices, and a blocked inviter (security review portion 37).
 *   2026-12-22 -- Add e2e-invitation-rights.ts: an emailed invitation after a block, after its inviter lost the right, and at one use (security review portion 37).
 *   2026-12-22 -- e2e-federation-join.ts joins the list: an operator joins another node over MCP and REST, between two real nodes.
 *   2026-12-22 -- Add e2e-app-package-scope.ts: an app's permission for one data package opens that one only.
 *   2026-12-23 -- Add e2e-dataproduct-history.ts: a data product collects a state per day, and its readers search a period.
 *   2026-12-22 -- Add e2e-dataproduct-figures.ts: a data product of figures gives its readers no rows.
 *   2026-12-22 -- Add e2e-dataproduct-contract.ts: a data product's shape changes only when somebody accepts it.
 *   2026-12-22 -- Add e2e-dataproduct-extension-audience.ts: what an extension action read decides the product's audience.
 *   2026-12-22 -- Add e2e-memory-agent-target.ts: an owner acts on one named agent's record (security review portion 30).
 *   2026-12-22 -- Add e2e-checkout-money.ts: a checkout charges for what the buyer gets (security review portion 34).
 *   2026-12-22 -- Add e2e-quota-full.ts, e2e-seller-deactivated.ts and e2e-redirect-app-deleted.ts
 *     (the decisions of 2026-12-22 on security review portion 30).
 *   2026-12-22 -- Add e2e-app-shared-host.ts: sign-in and draft link of an app with no address of its own.
 *   2026-12-22 -- Add e2e-party-access-ends.ts: where an outside party's access ends (security review portion 30).
 *   2026-12-22 -- Add e2e-realtime-room-rules.ts: a room's fields, closing and peers, and an open stream's rights (security review portion 32).
 *   2027-01-02 -- Add e2e-memory-workspace-visibility.ts (Core DATA-06).
 *   2026-12-22 -- Add e2e-board-bounds.ts and e2e-board-readers.ts: what a board holds, who reads and keeps it (security review portion 32).
 *   2026-12-22 -- Add e2e-notice-permissions.ts: what a notice shows, closes and costs (security review portion 32).
 *   2026-12-23 -- Add e2e-ai-app-list.ts, e2e-company-smtp-host.ts, e2e-crew-model-write-check.ts and
 *     e2e-agent-dm-new-agent.ts (security review portion 31).
 *   2026-12-22 -- Add e2e-ai-key-hosts.ts: where a stored AI key goes, a removed agent's key, a late proposal.
 *   2026-12-21 -- Add e2e-operator-anchor.ts: the operator makes a person's anchor and moves their agent onto a key (port 28993).
 *   2026-12-21 -- Add e2e-extension-script-paths.ts: one manifest through both install routes, a named refusal's status.
 *   2026-12-20 -- Add e2e-app-version-retention.ts: apps.version_keep, the publish that removes old versions;
 *     and e2e-company-smtp-entra.ts: a company's mail server signed in with an Entra app registration.
 *   2026-12-20 -- vitest-machine-lock.ts is on NOT_SUITES: a file on no list stopped every shard of the
 *     nightly before its first suite.
 *   2026-12-20 -- e2e-app-msc-roles.ts joins the list (not the guard tier): an app's roles in Central
 *     services, given by its owner and organism managers, carried in the caller claim Central receives.
 *   2026-12-20 -- e2e-crew-runtime.ts joins the list (not the guard tier): an agent no crew runtime runs
 *     is refused CREW_RUNTIME_ABSENT and offered no crew definition.
 *   2026-12-20 -- e2e-app-errors.ts joins the list (not the guard tier): an app's uncaught page errors,
 *     counted for its owner, read on REST, MCP and the CLI handler, refused to another owner.
 *   2026-12-18 -- e2e-oauth-resource-metadata.ts joins the list (not the guard tier): every MCP address's
 *     401 names its own protected-resource document; tests 35b and 35c of e2e-mcp.ts moved there.
 *   2026-12-18 -- e2e-extension-unattended-acts-for.ts joins the list (not the guard tier): an agent's
 *     unattended extension run reads as the agent (security review portion 27, coherence review C2).
 *   2026-12-18 -- e2e-apps-backup-access.ts joins the list (not the guard tier): a restore keeps who may
 *     open an app while its owner may set it (security review portion 27).
 *   2026-12-17 -- e2e-extension-rows-installer-reader.ts joins the list (not the guard tier): the owner's
 *     'installer' choice reaches an extension's unattended row reads (security review portion 26, fix
 *     agent FY2).
 *   2026-12-17 -- e2e-schema-pattern-safety.ts and e2e-serve-marks-placed.ts join the list (not the guard
 *     tier): a schema's pattern cannot hold the node, and marker text in an app does not turn the node's
 *     marks off (security review portion 25, fix agent FY1).
 *   2026-12-17 -- e2e-app-transfer-offer-binding.ts joins the list (not the guard tier): an accept names the
 *     offer it read, a repeated offer tells nobody again, the offer limit, a private name clash is not
 *     named to the offerer (security review portion 25, fix agent FY2).
 *   2026-12-17 -- e2e-app-organism-reads.ts joins the list (not the guard tier): the app list names a
 *     private organism only to who may see it, and the organism's wall names only the teams the reader
 *     shares with an author (security review portion 24, fix agent FY2).
 *   2026-12-17 -- e2e-app-exposure-paths.ts joins the list (not the guard tier): a republish that removes
 *     the access code, a backup restored as a new app and a fork under a label's cap take the exposure
 *     a publish takes (security review portion 24, fix agent FY1).
 *   2026-12-17 -- e2e-app-owner-acts.ts joins the list (not the guard tier): a builder's update and the
 *     owner-only items, a bound skill's default level, the removal of a criterion (security review
 *     portion 24, fix agent FYD).
 *   2026-12-16 -- e2e-app-services-gates.ts joins the list (not the guard tier): owner versus builder on
 *     feedback and criteria, and the app's audience on its config, data map, detail and skills list
 *     (security review portion 23, fix agent FY2).
 *   2026-12-16 -- e2e-app-audience-gates.ts joins the list (not the guard tier): an app's roadmap, feedback,
 *     workspace links, listing, WebMCP listing and bundled agent follow its hide and its audience
 *     (security review portion 23, the decisions of 2026-12-17).
 *   2026-12-16 -- e2e-app-code-guesses.ts, e2e-app-hidden-sale.ts and e2e-app-lineage-nodes.ts join the list
 *     (not the guard tier): an app's access code is counted per caller and per app on every route that
 *     compares it, an app the operator hid opens no new sale, and a lineage names only the forks the
 *     reader may open (security review portion 22).
 *   2026-12-16 -- e2e-app-side-read-gates.ts joins the list (not the guard tier): the routes that describe
 *     one app (screenshot, icon, forks, lineage, roadmap, feedback, config, raw download) answer what
 *     the app's own read answers for the caller (security review portion 22).
 *   2026-12-16 -- e2e-app-move.ts joins the list (not the guard tier): an app moved to another of its
 *     owner's apps forwards its address, on a self-spawned node with the app origin on.
 *   2026-12-16 -- e2e-operator-app-delete-mcp.ts joins the list (not the guard tier): the operator's agent
 *     deletes another account's app through aimeat_app_delete with owner.
 *   2026-12-16 -- e2e-a2a-task-fence.ts joins the list (not the guard tier): the A2A methods that answer a
 *     task ask the task rules (security review portion 21).
 *   2026-12-16 -- e2e-compliance-usecase-patch.ts joins the list (not the guard tier): one use case of the
 *     AI Act register changed, added from the draft or removed, and an app's delete taking its entry.
 *   2026-12-16 -- e2e-a2a-task-reads.ts and e2e-agent-reads-decided.ts join the list (not the guard tier): the
 *     A2A task reads ask the classic task rule, an agent reads its owner's group DM copies only with
 *     messages:read-as-owner, a sibling reads a task's detail by the list's rule, and a stopped agent's DM
 *     inbox holds what arrived while it was stopped (security review portion 20, decisions of 2026-12-16).
 *   2026-12-16 -- e2e-agent-work-reads.ts joins the list (not the guard tier): who reads an agent's v2
 *     turns and a delivery target by its id over A2A, and what a stopped agent's own reads hold back
 *     (security review portion 19).
 *   2026-12-16 -- e2e-agent-push-registrant.ts and e2e-agent-import-trust.ts join the list (not the guard
 *     tier): a rekey or a migration ends only the delivery targets the old credential registered, and an
 *     imported agent's trust score is capped at 50 (security review portion 19).
 *   2026-12-16 -- e2e-paywall-locked-input.ts and e2e-pub-filename.ts join the list (not the guard tier),
 *     beside the suites their steps would have grown past the line baseline (money-audit, storage-visibility).
 *   2026-12-16 -- Types follow the current code (check:test-types back to its baseline).
 *   2026-12-16 -- e2e-agent-holder-change.ts and e2e-agent-key-change.ts join the list (not the guard tier): a
 *     move, a migration, a rekey, a device takeover and the end of an approval end the old holder's
 *     credentials, card and delivery targets, and the new holder works at once (security review portion 18).
 *   2026-12-16 -- e2e-mcp-a1d-twin-shapes.ts joins the list (not the guard tier): data map, beneficiary and
 *     organism repair tools answer as their REST twins (security review portion 17, coherence remarks 8, 18, 19, 21).
 *   2026-12-16 -- e2e-mcp-exchange-twins.ts joins the list (not the guard tier): the EXCHANGE and wallet
 *     tools answer what their REST twins answer (security review portion 17, coherence C1 to C6).
 *   2026-12-16 -- e2e-mcp-a1d-limits.ts joins the list (not the guard tier): company and docsign tools count
 *     in their REST route's limit over MCP too (security review portion 17).
 *   2026-12-16 -- e2e-connect-tunnel-anonymous.ts and e2e-connect-tunnel-subscribe-limits.ts join the list
 *     (not the guard tier): the connector tunnel refuses the shared anonymous token, and one identity's
 *     record subscriptions are bounded (security review portion 21).
 *   2026-12-16 -- e2e-anonymous-shared-agent-self.ts, e2e-agent-routes-account-bound.ts and
 *     e2e-agent-reads-own-rules.ts join the list (not the guard tier): the top-level agent routes of
 *     security review portion 20.
 *   2026-12-16 -- e2e-anonymous-shared-agent-writes.ts joins the list (not the guard tier): the shared
 *     anonymous agent's skill links and crew are not changed by one visitor (security review portion 16).
 *   2026-12-16 -- e2e-mcp-appdev-limits.ts joins the list (not the guard tier): a template proposal and a
 *     proof count in their route's limit over MCP too (security review portion 16, coherence C1).
 *   2026-12-16 -- e2e-mcp-caller-kind.ts and e2e-mcp-cortex-operator.ts join the list (not the guard
 *     tier): who opens an MCP session, and the operator's agent on another person's cortex (security
 *     review, portion 16).
 *   2026-12-15 -- e2e-mcp-workspace-twins.ts joins the list (not the guard tier): a workspace act through an
 *     MCP tool and its REST twin (security review M16, portion 15).
 *   2026-12-15 -- e2e-organism-delete-tools.ts joins the list (not the guard tier): aimeat_organism_delete
 *     and aimeat_workspace_delete on three surfaces.
 *   2026-12-15 -- e2e-agent-connector-move-stream.ts and e2e-mcp-proxy-flatten-chain.ts join the list (not the guard
 *     tier): the tests coherence C4 and C3 added to e2e-agent-connectors.ts and e2e-mcp-proxy.ts, which stay under
 *     their line baselines.
 *   2026-12-15 -- e2e-invite-email-preview.ts joins the list (not the guard tier): the preview of an email
 *     invitation (ninth walk).
 *   2026-12-15 -- e2e-https-sign-in.ts joins the list (not the guard tier): a sign-in over plain http on an
 *     https node is refused, and the proxy, loopback and http-node sign-ins keep working (security audit lead u008).
 *   2026-12-15 -- e2e-app-silent-session.ts joins the list (not the guard tier), beside e2e-app-silent.ts,
 *     whose app sign-in steps it took so that suite stays under its line baseline (F-231e46f9b2).
 *   2026-12-15 -- e2e-cli-handlers.ts joins the list (not the guard tier): five CLI handlers answer as their node MCP tool.
 *   2026-12-15 -- e2e-cli-routes.ts joins the list (not the guard tier): four CLI handlers answer as their node MCP
 *     tools through shared routes.
 *   2026-12-14 -- e2e-tool-coverage-skills.ts and e2e-tool-coverage-agents.ts join the list (not the guard tier):
 *     aimeat_skill_unlink and aimeat_agent_mode_set run to their result and read back (stub scan batch B).
 *   2026-12-14 -- e2e-tool-coverage-admin.ts joins the list (not the guard tier): operator tools run to their
 *     result and read back (stub scan batch A).
 *   2026-12-16 -- e2e-federation-publications.ts joins the list (not the guard tier): a publication network (federation phase E).
 *   2026-12-16 -- e2e-federation-calls-only-relay.ts joins the list (not the guard tier): the password relay refuses a calls-only node's person (federation phase D).
 *   2026-12-16 -- e2e-federation-outsiders.ts joins the list (not the guard tier): outsiders on a company node (federation phase D).
 *   2026-12-16 -- e2e-federation-network-reach.ts joins the list (not the guard tier): network visibility, the directory and the open role (federation phase C.2 to C.4).
 *   2026-12-16 -- e2e-federation-own-nodes.ts joins the list (not the guard tier): a person's own nodes with no approval (federation phase C.1).
 *   2026-12-16 -- e2e-federation-use-across.ts joins the list (not the guard tier): capabilities, offerings and paced app tools through the home (federation phase A).
 *   2026-12-16 -- e2e-archived-count-scale.ts joins the list (not the guard tier): the archive read and the archived count list every archived record past 5000 active rows.
 *   2026-12-15 -- e2e-archived-count.ts joins the list (not the guard tier): the overviews' archived count equals what aimeat_workspace_read archived:'only' lists.
 *   2026-12-15 -- e2e-federation-anchors.ts joins the list (not the guard tier): anchors that vouch for networks (federation phase 5.5).
 *   2026-12-15 -- e2e-federation-work-settle.ts joins the list (not the guard tier): the daily settlement, the dispute across two servers, the outbox and a person's limit (federation phase 5.4).
 *   2026-12-15 -- e2e-federation-work-across.ts joins the list (not the guard tier): work asked of an agent of another server, through the hub (federation phase 5.3).
 *   2026-12-15 -- e2e-federation-hub-message-across.ts joins the list (not the guard tier): a message between members of two networks under an agreement, through both hubs (federation phase 5.2).
 *   2026-12-15 -- e2e-federation-hub-message.ts joins the list (not the guard tier): a message through the hub between members with no direct link (federation phase 5.1).
 *   2026-12-14 -- e2e-federation-network-handover.ts joins the list (not the guard tier): one network handed over to its partner (federation phase 4, 4.5).
 *   2026-12-14 -- e2e-federation-network-agreement.ts joins the list (not the guard tier): two networks under one agreement (federation phase 4, 4.4).
 *   2026-12-14 -- e2e-webmcp-probe-browser.ts joins the list (not the guard tier): the WebMCP bridge on an
 *     app page of a signed-in-only node asks its listing once, with the session, in Chromium.
 *   2026-12-14 -- e2e-federation-key-move.ts joins the list (not the guard tier): a move with the move key, the old home stopped (federation phase 4, 4.3).
 *   2026-12-14 -- e2e-federation-home-move.ts joins the list (not the guard tier): a home move between four
 *     node processes (federation phase 4, 4.2).
 *   2026-12-14 -- e2e-federation-network-hubs.ts joins the list (not the guard tier): two hubs with networks
 *     of one id and members of both (federation phase 4, findings L1 to L4).
 *   2026-12-14 -- e2e-extension-workspace-create.ts joins the list (not the guard tier): an extension creates
 *     a workspace and adds a space as its caller (manifest workspace.structure).
 *   2026-12-14 -- e2e-chat-library-calls.ts joins the list (not the guard tier): a library's guide through
 *     aimeat_invoke, and the answer to a guess at the library's file.
 *   2026-12-14 -- e2e-federation-journey.ts joins the list (not the guard tier): federation phases 1 to 3
 *     between three node processes with databases of their own.
 *   2026-12-13 -- e2e-federation-member-act.ts joins the list (not the guard tier): a forwarded tool call
 *     between two real nodes (federation phase 3).
 *   2026-12-13 -- e2e-organism-member-kinds.ts joins the list (not the guard tier): what the organism read routes
 *     and the access request list answer per kind of caller (coherence review 2026-12-13).
 *   2026-12-13 -- e2e-federation-member-account.ts joins the list (not the guard tier): a member account of a
 *     person of another node, and the home's account notices (federation phase 2).
 *   2026-12-13 -- e2e-federation-network.ts joins the list (not the guard tier): a hub, codes with a role and
 *     members that connect by themselves, three real nodes (federation phase 1).
 *   2026-12-13 -- e2e-access-token-approvals.ts joins the list (not the guard tier): Phase 11 and 11b of e2e-access-tokens.ts, moved out (security review M3).
 *   2026-12-13 -- e2e-ai-functions-federation.ts joins the list (not the guard tier): AI functions phase 5, a function on another node, two nodes of its own.
 *   2026-12-13 -- e2e-ai-functions-sale.ts joins the list (not the guard tier): AI functions phase 5, selling, its own node.
 *   2026-12-13 -- e2e-federated-sign-in-at-home.ts joins the list (not the guard tier): a federated sign-in
 *     in which the password stays at home (decision 2026-12-13, P5).
 *   2026-12-13 -- e2e-publish-gate-updates.ts joins the list (not the guard tier): a change to an item that is
 *     public already waits in one grouped request per agent while the publish gate asks that agent.
 *   2026-12-13 -- e2e-storage-upload-limits.ts joins the list (not the guard tier): stored file uploads keep
 *     their ceilings under load (review in portions, unit M2).
 *   2026-12-12 -- e2e-ai-functions-pack.ts joins the list (not the guard tier): AI functions phase 5, its own node.
 *   2026-12-12 -- e2e-ai-functions-guard.ts joins the list (not the guard tier): AI functions phase 4, its own node.
 *   2026-12-12 -- e2e-ai-functions-share.ts joins the list (not the guard tier): AI functions phase 3, its own node.
 *   2026-12-12 -- e2e-ai-functions-compose.ts joins the list (not the guard tier): AI functions phase 2, its own node.
 *   2026-12-12 -- e2e-memory-bin-rules.ts joins the list (not the guard tier): the memory bin answers to the
 *     write path's rules (review in portions, unit M1).
 *   2026-12-12 -- e2e-help-limits.ts joins the list (not the guard tier): Ask someone who knows keeps its
 *     limits per asker, per month's record and per reward, and an agent's thread reply follows the AI level.
 *   2026-12-12 -- e2e-guess-limits.ts joins the list (not the guard tier): wrong share passwords and pickup
 *     codes slow their target without locking out the right one, and a comment batch and an access
 *     request are bounded (unit review 2026-12-10, round 9).
 *   2026-12-12 -- e2e-publish-approval-binding.ts joins the list (not the guard tier): a held workspace
 *     publish publishes the approved draft, and a batch checks each record against its own lock and
 *     names the draft's author to the content risk read (unit review 2026-12-10).
 *   2026-12-12 -- e2e-publish-gate-copy-roster.ts joins the list (not the guard tier): a memory copy of
 *     the welcome page's switch and a public member list ask the publish gate, and a create with a
 *     public member list meets the label's cap (unit review 2026-12-10).
 *   2026-12-11 -- e2e-package-place-purchase.ts joins the list (not the guard tier): a place buys a paid
 *     package from Get apps at the store's selling node (app catalogue B5).
 *   2026-12-11 -- e2e-realtime-echat-signin.ts joins the list (not the guard tier): encrypted chat for a
 *     signed-in account while anonymous chat is off.
 *   2026-12-11 -- e2e-intake-visitor-links.ts joins the list (not the guard tier): a public form's visitor
 *     cannot open the form owner's files, and a form whose owner may no longer write stores in the
 *     organism's name (unit review 2026-12-10).
 *   2026-12-09 -- e2e-app-space-live-export.ts joins the list (not the guard tier): a key's and a file's live
 *     event, and the app spaces in the data export.
 *   2026-12-09 -- e2e-app-space-adopt.ts joins the list (not the guard tier): the adopt tool's plan, copy and release.
 *   2026-12-08 -- e2e-app-space-overview.ts joins the list (not the guard tier): an app space part by part, the organisations' apps.
 *   2026-12-08 -- e2e-app-organism.ts joins the list (not the guard tier): an organism's app.
 *   2026-12-08 -- e2e-app-transfer.ts joins the list (not the guard tier): moving an app, custody, legal records.
 *   2026-12-08 -- e2e-app-space-rows.ts joins the list (not the guard tier): the row spaces of an app space.
 *   2026-12-08 -- e2e-app-space.ts joins the list (not the guard tier): an app's own space, principal by
 *     principal, on both sides, with promote, the key limit and the delete.
 *   2026-12-08 -- e2e-app-identity.ts joins the list (not the guard tier): an app's stable id at publish,
 *     kept by a new version, gone with the app.
 *   2026-12-09 -- e2e-workflow-integrity.ts joins the list (not the guard tier): the integrity check, the graph and the
 *     health's metrics (workflow pipelines plan, L6).
 *   2026-12-09 -- e2e-workflow-subflows.ts joins the list (not the guard tier): sub-workflow steps (workflow pipelines plan, L5).
 *   2026-12-08 -- e2e-workflow-cost-guards.ts joins the list (not the guard tier): the cost guards on a workflow's paid
 *     loops and fan-outs (workflow pipelines plan, L4b). Fake model on 28915.
 *   2026-12-08 -- e2e-workflow-fanout.ts joins the list (not the guard tier): workflow joins and fan-out over a list
 *     (workflow pipelines plan, L4). Fake model on 28813.
 *   2026-12-08 -- e2e-workflow-loops.ts joins the list (not the guard tier): workflow loops (for, while, the limit
 *     question, nesting, a workspace workflow's loop, a restart mid-loop). Fake model on 28641, own node on 28642.
 *   2026-12-08 -- e2e-workflow-run-log.ts joins the list (not the guard tier): a workflow run's log, its export
 *     and refusals, failure reasons, a retry's feedback and the agent's reported model. Fake model on 28783.
 *   2026-12-08 -- e2e-workflow-run-table.ts joins the list (not the guard tier): workflow runs in their own table,
 *     a restart, the move of the memory-held runs at start and its Security page incident. Its own node on 28521.
 *   2026-12-08 -- e2e-app-publish-game-content.ts joins the list (not the guard tier): the inline
 *     content and bare-engine publish warnings, and the signed-out read of a public asset manifest.
 *   2026-12-06 -- e2e-nextgen-route-refusals.ts joins the list (not the guard tier): the refusal of each
 *     route the NextGen 2026-12 work added that no suite refused.
 *   2026-12-06 -- e2e-settings-menu-browser.ts joins the list (not the guard tier): the menu navigation rule
 *     in Chromium; a machine with no Chromium build skips it.
 *   2026-12-05 -- e2e-company-public.ts and e2e-booking.ts join the list (not the guard tier): a company's
 *     public facts and appointment booking, each on its own node (NextGen 2026-12 #7).
 *   2026-12-05 -- e2e-mcp-ema.ts joins the list (not the guard tier): an identity provider's assertion
 *     exchanged for an MCP token (NextGen 2026-12 #13).
 *   2026-12-05 -- e2e-workflows-mcp-tools.ts joins the list (not the guard tier): the workflow tools over the node
 *     MCP, moved out of e2e-workflows.ts.
 *   2026-12-05 -- e2e-sandbox-demos.ts joins the list (not the guard tier): every demo `pnpm sandbox --demo`
 *     runs, run here twice, so a demo cannot go stale.
 *   2026-12-05 -- e2e-organism-directory-groups.ts joins the list (not the guard tier): an organism's groups follow
 *     the groups an identity provider's directory pushes over SCIM.
 *   2026-12-05 -- e2e-workflows-team.ts joins the list (not the guard tier): a workspace workflow is drafted by a
 *     member, published by a manager, and each step is done by the member it names.
 *   2026-12-06 -- Nine NextGen 2026-12 suites join the list (not the guard tier): the value report's
 *     data routes, the e-invoice send approval and payment reminders, net income in bookkeeping, the
 *     answer test, the sales feeds, quote to payment, place package sets, the calendar writing
 *     connection and the company register checks.
 *   2026-12-23 -- e2e-finance-company-books.ts joins the list (not the guard tier): own books for every company.
 *   2026-12-23 -- e2e-finance-voucher-mcp.ts joins the list (not the guard tier): a receipt booked from chat.
 *   2026-12-05 -- e2e-finance-mcp.ts and e2e-einvoice-operator.ts join the list (not the guard tier):
 *     bookkeeping from chat, and the e-invoice operator adapters (NextGen 2026-12 #5).
 *   2026-12-03 -- e2e-package-dry-run.ts joins the list (not the guard tier): the content checks on the
 *     package writes and their dry run (aimeat-apps RELEASE.md V1).
 *   2026-12-02 -- e2e-app-compliance.ts joins the list (not the guard tier): what the law still asks of an owner's apps.
 *   2026-12-03 -- e2e-designbook-grown-genre.ts joins the list (not the guard tier): a grown genre's
 *     list row and part read say why its preview is empty (wish-design-book-kortti-n-ytt-syyn-eik-virheviesti-kun-esikatselu).
 *   2026-12-02 -- e2e-password-reset-email.ts joins the list (not the guard tier): the password reset
 *     takes the account's verified email as the sign-in does, on its own node with mail on (28614).
 *   2026-12-02 -- e2e-shell.ts joins the list (not the guard tier): GET /v1/shell, the header's reads in one answer.
 *   2026-12-01 -- e2e-app-domains.ts joins the list (not the guard tier): an app on its own domain.
 *   2026-11-28 -- e2e-signup-optional-email.ts joins the list (not the guard tier): an optional email
 *     at sign-up on the runner's server, which keeps the email gate off.
 *   2026-11-28 -- e2e-ai-transparency-pool.ts, e2e-anonymous-build-request.ts, e2e-app-silent-rollback.ts,
 *     e2e-commerce-session-removal.ts and e2e-knowledge-package-rules.ts join the list (not the guard
 *     tier), each beside the suite its steps moved from so that suite stays under its line baseline
 *     (secaudit2026nov26).
 *   2026-12-04 -- Add e2e-cultivar.ts: the Cultivar part registry.
 *   2026-11-28 -- The suitePort blocks start at 30100 (test/helpers/free-port.ts v2.1.0). Comment only.
 *   2026-11-26 -- e2e-stray-agent-faces.ts joins the list (not the guard tier): the copies of an app's agent
 *     face in visitors' memory are one Security page incident, once, on its own node on 28591.
 *   2026-12-25 -- Add e2e-connections-waiting.ts: a post held for the owner of a connected account (security
 *     review, decisions of portions 53 and 54).
 *   2026-12-25 -- Add e2e-connections-guards.ts: the edges of the outbound connections (security review portion 54).
 *   2026-12-24 -- Add e2e-home-folders.ts: a folder shared from a person's own computer.
 *   2026-12-24 -- Add e2e-home-account.ts and e2e-home-account-third-server.ts: a home account connected to the
 *     person's account on the internet.
 *   2026-12-24 -- Add e2e-home-computer.ts: a home computer joins an AIMEAT on the internet.
 *   2026-12-24 -- Add e2e-account-delete.ts: a person deletes their own account.
 *   2026-12-23 -- Add e2e-backup-computers.ts: a computer the person approved to back up their account.
 *   2026-11-26 -- Add e2e-owner-export-job.ts: the data export as a background job of chosen parts.
 *   2026-11-26 -- Add e2e-operator-service-phase2.ts: operator services' audience, required, private read and per-account switch.
 *   2026-11-26 -- Add e2e-operator-service-agents.ts: operator services (agents.operator_services).
 *   2026-11-26 -- Add e2e-evals.ts: stored eval sets scored per revision.
 *   2026-11-26 -- Add e2e-trail-recorded.ts: the node's own record of an agent's calls.
 *   2026-11-28 -- e2e-app-scenarios.ts and e2e-app-playtest.ts are gone with the node's playtest.
 *   2026-11-26 -- Add e2e-app-scenarios.ts: the builder's playtest scenarios, signed in, at every size.
 *   2026-11-26 -- Add e2e-app-freshness.ts: what beside the app is behind it.
 *   2026-11-26 -- Add e2e-app-criteria.ts: the acceptance criteria inside the design spec, held at publish.
 *   2026-11-26 -- Add e2e-app-rollback.ts: POST .../rollback and the change-failure count.
 *   2026-11-26 -- Add e2e-app-publish-generated-code.ts: a key in the page refuses the publish, and
 *     values written into HTML unescaped warn.
 *   2026-11-25 -- e2e-home-waiting.ts joins the list (not the guard tier): GET /v1/home/waiting and aimeat_home_waiting.
 *   2026-11-23 -- `--workers` reads the last value given, so a caller of a package script can add its
 *     own after the script's (pnpm ready names the lanes its machine carries). `--stop-on-lost-lane`:
 *     a lane that cannot restart its node ends the run (test/run-e2e-lane.ts LaneOptions.stop).
 *   2026-11-24 -- e2e-workspace-read-bounded.ts joins the list (not the guard tier): a workspace of
 *     1100 records read over MCP inside the size of one tool answer.
 *   2026-11-23 -- e2e-file-open-link.ts joins the list (not the guard tier): a file link opened in a new
 *     tab with no session goes to /v1/file-open.
 *   2026-11-21 -- e2e-workspace-write-role.ts joins the list (not the guard tier): a record space's
 *     writeRole holds on every write path, on memory and row spaces alike (ruling 2026-11-21).
 *   2026-11-21 -- e2e-workspace-read-ambiguous.ts joins the list (not the guard tier): an id two spaces
 *     hold, read without a space, names both in `ambiguous`.
 *   2026-11-21 -- e2e-no-silent-drops.ts joins the list (not the guard tier): ignored_fields on a task and a
 *     workspace create, and a strict lock's refusal that names the lock.
 *   2026-11-21 -- e2e-feature-flag-off.ts joins the list (not the guard tier): a switched-off feature's
 *     router answers 503 FEATURE_DISABLED with its setting (flagged-mount.ts).
 *   2026-11-21 -- e2e-skill-bound-public.ts joins the list (not the guard tier): a bound skill is public by default.
 *   2026-11-21 -- e2e-ext-person-decision.ts joins the list (not the guard tier): actions marked `decision: person`.
 *   2026-11-21 -- e2e-regulated-ai-modes.ts joins the list (not the guard tier): a regulated data domain's
 *     mode for an outside AI model (feature audit item 1.3).
 *   2026-11-20 -- e2e-organism-app-wall.ts joins the list (not the guard tier): the organism's app wall and the new entry.
 *   2026-11-20 -- e2e-ai-standing.ts joins the list (not the guard tier): the owner's "Allow always" setting
 *     (wish-ai-toimii-itsen-isesti-omistajan-asetuksella-salli-aina-ja-k).
 *   2026-11-19 -- `--retry-red`: a red suite runs once more, alone; one that passes alone is read as timing and printed with the [e2e-flaky] mark (test/run-e2e-retry.ts). pnpm ready's sweep passes it, the nightly does not.
 *   2026-12-20 -- test/e2e-extension-caller-app.ts joins ALL_SUITES (not the guard tier): ctx.caller.app, the app an app grant's call came from.
 *   2026-12-17 -- test/e2e-usage-watch.ts and test/e2e-usage-watch-export.ts join ALL_SUITES (not the guard tier): the usage watch's simulated attacks, investigation and export.
 *   2026-12-15 -- test/e2e-memory-read-back-as-owner.ts joins ALL_SUITES (not the guard tier): an agent reads back the person's memory it wrote, or is told it lacks memory:read-as-owner.
 *   2026-12-05 -- test/e2e-workspace-survives-erasure.ts joins ALL_SUITES (not the guard tier): a workspace and its content after the writer's erasure or departure.
 *   2026-12-23 -- test/e2e-usage-watch-limited.ts joins ALL_SUITES (not the guard tier): what a person keeps while a step of the usage watch holds (security review portion 49).
 *   2026-12-23 -- test/e2e-incident-operator-trail.ts joins ALL_SUITES (not the guard tier): incidents, notices and event targets in the operator trail (security review portion 45).
 *   2026-12-19 -- test/e2e-event-targets.ts joins ALL_SUITES (not the guard tier): the node's event targets and the operator alerts.
 *   2026-12-06 -- NextGen 2026-12 E2E coverage joins ALL_SUITES (not the guard tier): e2e-privacy-proof,
 *     e2e-ai-act-status, e2e-agent-mandate, e2e-siem-agent-events, e2e-handover,
 *     e2e-visibility-answer-test and e2e-agent-stop-all.
 *   2026-12-05 -- test/e2e-approvals-export.ts joins ALL_SUITES (not the guard tier): the approvals export on three reaches.
 *   2026-12-05 -- test/e2e-value-owner-report.ts joins ALL_SUITES (not the guard tier): the time saved in the person's value report.
 *   2026-11-20 -- test/e2e-value-signals.ts joins ALL_SUITES (value signals, phase 2).
 *   2026-11-19 -- test/e2e-owner-erasure-logs.ts joins ALL_SUITES (feature audit 2026-11-19, part 2 of agent G).
 *   2026-11-19 -- test/e2e-calibrator-mcp.ts joins ALL_SUITES (feature audit 2026-11-19, 4.4 item 5).
 *   2026-11-19 -- test/e2e-living-author-mcp.ts joins ALL_SUITES (feature audit 2026-11-19, 4.4 item 5).
 *   2026-11-19 -- test/e2e-site-template-mcp.ts joins ALL_SUITES (feature audit 2026-11-19, 4.4 item 5).
 *   2026-11-19 -- test/e2e-live-page-events.ts joins ALL_SUITES (feature audit 2026-11-19, 4.6).
 *   2026-11-19 -- test/e2e-oidc-link-domains.ts joins ALL_SUITES (feature audit 2026-11-19, 4.5 item 3).
 *   2026-11-19 -- test/e2e-connector-command-approval.ts joins ALL_SUITES (feature audit 2026-11-19, 4.5 item 4).
 *   2026-12-01 -- test/e2e-app-product-sale.ts and test/e2e-extension-owner-config.ts join ALL_SUITES (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 *   2026-11-27 -- test/e2e-app-membership-sale.ts joins ALL_SUITES (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   2026-11-19 -- test/e2e-subscription-renewal.ts joins ALL_SUITES (feature audit 2026-11-19, 4.5 item 5).
 *   2026-11-19 -- test/e2e-trust-score.ts joins ALL_SUITES (feature audit 2026-11-19, 4.5 item 6).
 *   2026-11-19 -- test/e2e-mcp-workspace-server.ts joins ALL_SUITES (feature audit 2026-11-19, 4.5 item 2).
 *   2026-12-05 -- test/e2e-mcp-gateway-egress.ts joins ALL_SUITES (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 *   2026-12-05 -- test/e2e-ai-tools-inventory.ts joins ALL_SUITES (wish-varjoagenttien-kartoitus).
 *   2026-11-19 -- test/e2e-mcp-grant-limits.ts joins ALL_SUITES (feature audit 2026-11-19, 4.5 item 1).
 *   2026-11-19 -- test/e2e-organism-approvals-mcp.ts joins ALL_SUITES (feature audit 2026-11-19, 4.4 item 1).
 *   2026-11-19 -- test/e2e-moderation-mcp.ts joins ALL_SUITES (feature audit 2026-11-19, 4.4 item 3).
 *   2026-11-19 -- test/e2e-ecosystem-apps-mcp.ts joins ALL_SUITES (feature audit 2026-11-19, 4.4 item 2).
 *   2026-11-19 -- test/e2e-owner-export-records.ts joins ALL_SUITES (feature audit 2026-11-19, item 4.2).
 *   2026-11-19 -- test/e2e-app-task-start.ts joins ALL_SUITES (feature audit 2026-11-19, item 2.1).
 *   2026-11-19 -- e2e-ai-settings-trail.ts joins the list (not the guard tier): an agent's confirmed change to the routing, the model rules, the roles or the image rules writes an account event naming the agent (feature audit 2026-11-19, 2.3).
 *   2026-11-19 -- e2e-security-txt.ts joins the list (not the guard tier): /.well-known/security.txt answers 404 until the operator sets a contact, then RFC 9116 lines; an invalid contact is refused (feature audit 2026-11-19, 4.7).
 *   2026-11-19 -- e2e-owner-erasure-apps.ts joins the list (not the guard tier): erasing an account that owns apps removes what deleting each app removes, and another owner's app keeps everything (feature audit 2026-11-19, agent F part 1).
 *   2026-11-19 -- e2e-hook-when-missing.ts joins the list (not the guard tier): a blocking hook whose action is missing lets the event through and tells the operators once a day, or refuses it when set to (feature audit 2026-11-19, 2.4).
 *   2026-11-19 -- e2e-app-delete-sweep.ts joins the list (not the guard tier): a deleted app leaves nothing in a store the delete removes, and the owner's other app keeps everything (feature audit 2026-11-19, 4.3).
 *   2026-11-19 -- e2e-data-wallet-agent-consents.ts joins the list (not the guard tier): the Data Wallet lists and revokes the consents the person's agents gave (feature audit 2026-11-19, 1.4).
 *   2026-11-19 -- e2e-app-source-access.ts joins the list (not the guard tier): every route that hands an app's source to another person asks the app's audience (feature audit 2026-11-19, 1.1 and 1.2).
 *   2026-11-15 -- test/e2e-federation-peer-proofs.ts joins ALL_SUITES (audit 2026-11 M130, L056).
 *   2026-11-15 -- e2e-app-icon-upload.ts joins the list (not the guard tier): aimeat_app_manage icon_upload and the install block.
 *   2026-11-15 -- The plan moves to test/run-e2e-plan.ts (E2E report of 2026-11-15, section 4):
 *     lanes are balanced by measured time (test/e2e-suite-times.json) instead of putting every suite
 *     with a port of its own into lane 0, which had made lane 0 the run's critical path; suites that
 *     write a common port stay in one lane, and the machine-wide port locks (scripts/lib/e2e-ports.ts)
 *     keep two lanes off one port whatever the plan says. `--shard=i/N` runs one of N equal shares of
 *     the suites (the nightly runs four per backend). `--preboot` boots the next suite's node on a
 *     second port and database while the current suite runs. RUNNER_NODE_FREE suites get no runner
 *     node. `--results-out=<file>` writes every result as JSON for the job that merges the shards, and
 *     AIMEAT_E2E_NO_ANNOTATIONS leaves the GitHub annotations to that job. e2e-llm-proxy is deleted.
 *     run-e2e-plan.ts is on NOT_SUITES, so the summary no longer reports it as a file that ran nowhere.
 *   2026-12-10 -- e2e-compliance-assessments.ts joins the list (not the guard tier): the transfer impact, anonymisation and fundamental rights assessments.
 *   2026-11-14 -- e2e-mcp-admin-usage-reports.ts joins the list (not the guard tier): aimeat_admin_usage reads the node usage reports GET /v1/admin/usage/summary reads.
 *   2026-11-14 -- e2e-help.ts joins the list (not the guard tier): Ask someone who knows.
 *   2026-11-14 -- e2e-secret-shares.ts joins the list (not the guard tier): secret shares and secret requests (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 *   2026-11-29 -- e2e-app-join.ts joins the list (not the guard tier): an app joins its person into an organism its maker owns or administers, with organism:join, and takes them out again.
 *   2026-11-14 -- e2e-consent-read-as-owner.ts joins the list (not the guard tier): an agent sees its own consents, and the account's with consent:read-as-owner, on the route, the tool and the resource.
 *   2026-11-14 -- e2e-generic-approval-publish.ts joins the list (not the guard tier): action "publish" on POST /v1/organisms/:id/approvals beside the checks POST /v1/organisms/:id/publish asks.
 *   2026-11-13 -- e2e-compliance-lia.ts joins the list (not the guard tier): the balancing test of an app whose register rests on legitimate interests.
 *   2026-11-13 -- e2e-tool-route-parity.ts joins the list (not the guard tier): seven places where an MCP tool and its REST route answered one caller differently (structure programme 2026-11, unit 7).
 *   2026-11-13 -- e2e-agent-field-adds.ts joins the list (not the guard tier): an MCP tool takes the fields its REST route takes, and refuses through the tool what the route refuses.
 *   2026-11-13 -- e2e-capability-update-fields.ts joins the list (not the guard tier): PUT /v1/capabilities/{id} takes the fields a capability's writer may set and no other key, on both backends, and the webhook policy reads the normalised source.
 *   2026-11-12 -- e2e-owner-ai-removal.ts joins the list (not the guard tier): the person's own AI removes an agent it registered, another agent's task and a skill.
 *   2026-11-12 -- e2e-app-access-request.ts joins the list (not the guard tier), and e2e-purpose-access-request.ts joins PURPOSE_SUITES: three consecutive 2/2 runs alone on each backend in the production-settings lane, and both tests red with the use disabled in source.
 *   2026-11-11 -- A Postgres run drops the lane and own-node databases it made at its end (scripts/lib/e2e-databases.ts).
 *   2026-11-10 -- e2e-live-catchup.ts joins the list (not the guard tier): a reopened live stream gets the domains that changed while it was away, and only its owner's.
 *   2026-11-10 -- e2e-query-budget.ts joins GUARD_SUITES (145 → 146), Jouni's decision: three consecutive 6/6 runs alone on each backend in the production-settings lane.
 *   2026-11-10 -- e2e-memory-tab-summary.ts joins the list (not the guard tier): the Memory page's summary says what the full answer gives, and a key space's pages reach every key once.
 *   2026-11-08 -- e2e-package-file-label-reads.ts joins the list (not the guard tier): the reads of a data package's stored files ask the labels the version keeps, as GET /v1/pub does (secaudit2026nov08b round 15b).
 *   2026-11-08 -- e2e-datapackage-label-sources.ts joins the list (not the guard tier): a data package version keeps the labels of every item it was copied from (secaudit2026nov08b round 15).
 *   2026-11-08 -- e2e-intake-form-owner.ts joins the list (not the guard tier): a public intake form writes its submissions as the identity that stored its config, not as an account the config value names (secaudit2026nov08b round 15).
 *   2026-11-08 -- e2e-workspace-reserved-parts.ts joins the list (not the guard tier): the node-reserved parts of a workspace are no space of any manifest, and the MCP access tools name the creator the REST gate names (secaudit2026nov08 round 14).
 *   2026-11-08 -- e2e-schema-lock-holders.ts joins the list (not the guard tier): a CSM's lock belongs to its registering account, a wildcard lock does not outrank another account's deeper lock, a package's cortex asks the lock rule, and an erased account's locks do not pass to the next holder of the name (secaudit2026nov08 round 14).
 *   2026-11-08 -- e2e-csm-ownership.ts joins the list (not the guard tier): only the registering account's own receivers block a CSM delete, a package CSM takes the installer's prefix, the next account of an erased name has no CSM rights, a private CSM's schema-lock row is not public (secaudit2026nov08 round 14).
 *   2026-11-08 -- e2e-receivers-lifecycle.ts joins the list (not the guard tier): the operator's start keeps the owner's pause, a deactivated account's receiver and party keys wait, a removed maker's receivers are named (secaudit2026nov08 round 14).
 *   2026-11-07 -- e2e-csm.ts joins the list (not the guard tier): a new CSM's name gets the owner's prefix, its visibility filters every read, PUT keeps versions and refuses a stale one, the draft stores nothing, an agent needs csm:write (developer ruling 2026-11-07).
 *   2026-11-07 -- e2e-receivers.ts joins the list (not the guard tier): receivers, the address and key an outside program writes into one place of an owner's data with (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 *   2026-11-07 -- e2e-rows-schema.ts joins the list (not the guard tier): a row space's JSON Schema binds every writer, and only the creator or an admin changes it (developer ruling 2026-11-07).
 *   2026-11-06 -- e2e-search-visibility.ts joins the list (not the guard tier): noindex on scripts and stylesheets on every host family, content tags, the app body and /index.html (TARGET-090, 089, 091).
 *   2026-11-05 -- e2e-verb-parity-unified.ts joins the list (not the guard tier): a contact's card, a group member's permissions and a task's deletion admit the callers the other verb of the same path admits (codebase analysis 2026-11-03, decision 13a of 2026-11-05).
 *   2026-11-05 -- e2e-place-agent-default-at-approval.ts joins the list (not the guard tier): a store place's default is given at approval and when the plan is set, and a mint adds nothing (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-05 -- e2e-single-process-lease.ts joins the list (not the guard tier): with one process per node, the default, a process of a new name takes the previous process's @activate run and queued AI jobs at once (codebase analysis 2026-11-03, decision 6a of 2026-11-05).
 *   2026-11-05 -- e2e-key-reencrypt.ts joins the list (not the guard tier): replacing the data key with a second key and the re-encrypt job, over REST and MCP (codebase analysis 2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-04 -- e2e-two-process-leases.ts joins the list (not the guard tier): two processes of one node on one database run an AI job once, a sweep once per round, and take a killed process's jobs over (codebase analysis 2026-11-03, item HA 2.5-2.7).
 *   2026-11-04 -- e2e-two-process-bus.ts joins the list (not the guard tier): two processes of one node on one PostgreSQL database share the event bus (codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   2026-11-04 -- e2e-app-versions-access.ts joins the list (not the guard tier): an app's version list answers what the app's read answers for that caller, and carries no content (codebase analysis 2026-11-03, item A1).
 *   2026-11-02 -- e2e-dsp-agreements.ts joins the list (not the guard tier): what a Dataspace agreement grants and books, and the process room (secaudit2026nov02d round 13).
 *   2026-11-02 -- e2e-ai-ecosystem-caller.ts joins the list (not the guard tier): an ecosystem app's AI calls, on its own node (:29397) (secaudit2026nov02d round 13).
 *   2026-11-02 -- e2e-dataproduct-records-audience.ts joins the list (not the guard tier): a data product's records source allows the audience its workspace admits (secaudit2026nov02d round 13).
 *   2026-11-02 -- e2e-datapackage-catalogue-forgery.ts joins the list (not the guard tier): the public data package catalogues trust only the service's manifest and audience record (secaudit2026nov02d round 13).
 *   2026-11-02 -- e2e-shared-data-library.ts joins the list (not the guard tier): the library by reach, the shared data view, the operator's list (WP11).
 *   2026-11-02 -- e2e-files-connections.ts joins the list (not the guard tier): a connected SharePoint on an own node (:28285).
 *   2026-11-01 -- e2e-iam-parties.ts joins the list (not the guard tier): a person registered to an app as a member AIMEAT.iam reads (WP9d).
 *   2026-11-01 -- e2e-datapackage-pointer-forgery.ts joins the list (not the guard tier): the withdrawal, a share, a data product source, the EXCHANGE sale and the Dataspace catalogue decide on the service's record, not latest.json (WP9e).
 *   2026-11-01 -- e2e-dataproduct-canvas.ts and e2e-data-share-visitor.ts join the list (not the guard tier): the canvas capabilities WP9c built (plan doc-mvwxcas3dom3, D9, D3).
 *   2026-11-01 -- e2e-company-page-key.ts joins the list (not the guard tier): the bytes a company's address serves change only for a caller that may change the company page, on every upload route (secaudit2026oct31w2 round 11).
 *   2026-11-01 -- e2e-package-compose-holder.ts joins the list (not the guard tier): compose packages only a cortex the composer holds (secaudit2026oct31w2 round 11).
 *   2026-11-01 -- e2e-dsp.ts joins the list (not the guard tier): the Dataspace Protocol provider (plan doc-mvwxcas3dom3, D8).
 *   2026-11-01 -- e2e-party-invite.ts joins the list (not the guard tier): the one-time share link and the engine reads as a party (WP9b).
 *   2026-11-01 -- e2e-app-parties.ts joins the list (not the guard tier): an app's users as outside parties (plan doc-mvwxcas3dom3, D4).
 *   2026-11-01 -- e2e-exchange-datapackage.ts joins the list (not the guard tier): a data package on EXCHANGE (plan doc-mvwxcas3dom3, D5).
 *   2026-11-01 -- e2e-data-lifecycle.ts and e2e-data-intermediation.ts join the list (not the guard tier):
 *     the data package lifecycle and the data intermediation setting (plan doc-mvwxcas3dom3, D6, D7).
 *   2026-11-01 -- e2e-party.ts and e2e-data-share.ts join the list (not the guard tier): outside parties and the named shares to them (plan doc-mvwxcas3dom3, D2, D3).
 *   2026-11-01 -- e2e-dataproduct.ts joins the list (not the guard tier): data products, six source kinds, three combine modes, audience, preview, schedule (plan doc-mvwxcas3dom3, D9).
 *   2026-11-01 -- e2e-datapackage-discovery.ts joins the list (not the guard tier): data packages in discovery, the DCAT feed, the dataset sitemap, schema.org, the MCP resource and the personal-data guard (plan doc-mvwxcas3dom3, D1).
 *   2026-11-01 -- e2e-datapackage-audience-fixes.ts joins the list (not the guard tier): the ODPS sheet tells the real access, a package is withdrawn, an organism package opens through /v1/pub (plan doc-mvwxcas3dom3, D0.1, D0.3, D0.4).
 *   2026-10-31 -- e2e-ai-gen-rules.ts joins the list (not the guard tier): the generation rules for AI pictures.
 *   2026-10-31 -- e2e-owner-load-limits.ts and e2e-workspace-dotted-id.ts join the list (not the guard
 *     tier): one owner's share of the scheduler and the realtime rooms, and a dotted record id that made
 *     a workspace index unreadable (secaudit2026oct31w2 round 10).
 *   2026-10-31 -- e2e-datapackage-trusted-reads.ts joins the list (not the guard tier): what a data package
 *     read trusts (secaudit2026oct31w2 round 10, W2-14, W2-15, W2-20).
 *   2026-11-22 -- e2e-app-tour.ts joins the list (not the guard tier): an app's guided tour at publish and
 *     the owner's switch for its invitation in the served page.
 *   2026-10-31 -- e2e-app-screenshot-access.ts joins the list (not the guard tier): an access-limited app's screenshot follows who may open it, and the owner's screenshot_public (secaudit2026oct31w2 round 10, W2-12).
 *   2026-10-31 -- e2e-flag-counting.ts joins the list (not the guard tier): a board hide counts one person once, a memory flag hides only on review or the threshold (secaudit2026oct31w2 round 10, W2-8 and W2-9).
 *   2026-10-31 -- e2e-ai-openrouter-region.ts joins the list (not the guard tier): its own node on 28494,
 *     where an OpenRouter call on the node's key is processed (eu, us, any).
 *   2026-10-31 -- e2e-connector-programs.ts joins the list (not the guard tier): the programs a computer
 *     may start for its agents, and the owner's decision on them.
 *   2026-10-31 -- e2e-package-account-sale.ts joins the list (not the guard tier): an author sells their own package to another account (wish-tekij-myy-oman-pakettinsa-toiselle-k-ytt-j-lle-samassa-solmu).
 *   2026-10-31 -- e2e-portfolio-read-hold.ts joins the list (not the guard tier): its own node on 28461 with the portfolio origin on (audit H-9).
 *   2026-10-30 -- e2e-designbook-kits.ts joins the list (not the guard tier): style kits (wish-omat-tyylipohjat-yrityksen-ja-k-ytt-j-n-jaettavissa).
 *   2026-10-29 -- e2e-designbook-ornaments.ts joins the list (not the guard tier): the ornament kind and the kit's ornaments (wish-kasvavat-koristeet-atelieriin-ja-design-bookiin).
 *   2026-10-29 -- e2e-app-structure.ts joins the list (not the guard tier): the app's structure and plan from the first moment of building (wish-sovelluksen-rakenne-ja-tila-sivu-luonnoksesta-asti-josta-voi).
 *   2026-10-29 -- e2e-agent-scope-add.ts joins the list (not the guard tier): agent:permissions-add (wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin).
 *   2026-10-28 -- The round-8 suites' fixed ports follow main's move to 28000-29999 (down 12000).
 *   2026-10-27 -- e2e-federation-peer-bounds.ts joins the list (not the guard tier): one signed settlement credits once, an unknown identity is asked of the peers once, a deactivated account is not acted for, an invite replaces a held peer only when it names it, introductions are stored bounded, no peer under the node's own id, and a replica's life is this node's clock, in port blocks 30300 and 30400 (secaudit2026oct26).
 *   2026-10-27 -- e2e-admin-restore-trail.ts joins the list (not the guard tier): POST /v1/admin/restore writes the operator trail and bounds the clearance an operator's agent restores (secaudit2026oct26).
 *   2026-10-27 -- e2e-anonymous-mode-switch.ts joins the list (not the guard tier): anonymous mode switched off through the config endpoint ends minting, injection and the minted tokens at once (secaudit2026oct26).
 *   2026-10-27 -- e2e-refinery-definition-ask.ts joins the list (not the guard tier): a mail refinery definition's mailbox, workspace and keepText changed by an app or an agent that may not run it wait for the owner's one-press answer (secaudit2026oct26).
 *   2026-10-27 -- e2e-portfolio-memory-gate.ts joins the list (not the guard tier): the welcome page's switch written through POST, PATCH or the bulk memory door asks the publish gate as PUT /v1/portfolio/config does (secaudit2026oct26).
 *   2026-10-27 -- e2e-service-namespace-lists.ts joins the list (not the guard tier): beneficiary splits, metered contracts, grants and their history, and the operator's money platform fees take only the service's own records (secaudit2026oct26).
 *   2026-10-27 -- e2e-memory-door-parity.ts joins the list (not the guard tier): bulk-delete and the bin routes ask the bin's per-key rules, and an owner_scope PUT or PATCH neither relabels nor echoes a record the caller reads as absent (secaudit2026oct26).
 *   2026-10-27 -- e2e-own-reach-oct26.ts joins the list (not the guard tier): round 8 of secaudit2026oct26, group memory-b.
 *   2026-10-27 -- e2e-anonymous-member-reads.ts joins the list (not the guard tier): the shared anonymous credential reads no app listed to members over MCP, as over REST (secaudit2026oct26).
 *   2026-10-26 -- e2e-capability-visibility-word.ts joins the list (not the guard tier): POST and PUT /v1/capabilities store only a visibility word the node knows (secaudit2026oct22).
 *   2026-10-26 -- e2e-capability-reach.ts joins the list (not the guard tier): a draft capability is reached by id only by its owner, the owner's agents and the operator (secaudit2026oct22).
 *   2026-12-30 -- e2e-garbage-in joins ALL_SUITES (security review portion 98).
 *   2026-12-30 -- e2e-garbage-in-mcp joins ALL_SUITES (security review portion 98).
 *   2026-10-27 -- e2e-input-validation joins ALL_SUITES (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-27 -- Every suite's fixed ports moved from 40000-41999 to 28000-29999 (down 12000), out of the
 *     range the claims board hands out: a board claim is not a runner, so the port locks never saw it,
 *     and a session holding 40672 refused e2e-secrets with EADDRINUSE. fixedPorts and listeningPorts
 *     read the new band; scripts/check-suite-ports.ts refuses a fixed suite port outside it.
 *   2026-10-25 -- e2e-ext-operator-limits.ts joins the list (not the guard tier): the operator's limits on extension load, each refusal naming its setting (secaudit2026oct22, round 7).
 *   2026-10-25 -- e2e-sse-revocation.ts joins the list (not the guard tier): a live event stream ends when its credential is revoked (secaudit2026oct22).
 *   2026-12-04 -- e2e-realtime-visitor-rooms.ts joins the list (not the guard tier): a realtime room its creator opened to visitors who are not signed in (wish-reaaliaikahuoneen-luoja-saa-avata-huoneen-kirjautumattomille).
 *   2026-10-25 -- e2e-realtime-signed-in-only.ts joins the list (not the guard tier): the realtime upgrade on a signed-in-only node admits its own accounts only (secaudit2026oct22).
 *   2026-10-25 -- e2e-admin-backup-reader.ts joins the list (not the guard tier): the classification reader and the export trail on GET /v1/admin/backup (secaudit2026oct22).
 *   2026-10-25 -- e2e-admin-operator-trail.ts joins the list (not the guard tier): the operator trail on the identity and scheduler routes (secaudit2026oct22).
 *   2026-10-25 -- e2e-mcp-warn-only-scopes.ts joins the list (not the guard tier): a node with AIMEAT_MCP_ENFORCE_SCOPES=false keeps the words no wildcard carries on the node MCP surface, on its own node on 28991 (secaudit2026oct22).
 *   2026-10-25 -- e2e-anonymous-records-incident.ts joins the list (not the guard tier): what the shared anonymous agent wrote outside its namespace is one Security page incident, once, on its own node on 28458 (secaudit2026oct22).
 *   2026-10-25 -- e2e-goals.ts joins the list (not the guard tier): agent goals (session cc-jouni-goals).
 *   2026-10-31 -- e2e-file-store-direct.ts joins the list (not the guard tier): a large file straight to the S3 store and back.
 *   2026-10-30 -- e2e-file-store-named.ts joins the list (not the guard tier): several file stores, one default each, and the writer's choice.
 *   2026-10-29 -- e2e-file-store.ts joins the list (not the guard tier): stored files in an S3 store, the node's and a person's own.
 *   2026-10-25 -- e2e-app-internet-opening.ts joins the list (not the guard tier): one app and its forms opened to the internet on a closed node.
 *   2026-10-24 -- e2e-federated-members-reads.ts joins the list (not the guard tier): a visitor from another node reads 'members' content on no read path without a consent, and local accounts read it as before (secaudit2026oct22).
 *   2026-10-24 -- e2e-cortex-board-ownership.ts joins the list (not the guard tier): a cortex activation answers 409 for a board id another account holds, and a deactivation deletes only the installing account's boards (secaudit2026oct22).
 *   2026-10-24 -- e2e-capability-extension-ref.ts joins the list (not the guard tier): an extension-backed capability's ref names an extension and an action, and invoke resolves both before its loopback request (secaudit2026oct22).
 *   2026-10-24 -- e2e-compliance-agreements.ts joins the list (not the guard tier): data processing agreements (plan doc-mvmr4i2wdk0p).
 *   2026-10-23 -- e2e-compliance-records.ts and e2e-classification-packs.ts join the list (not the guard tier): the records of processing and the documents beside them, and the TL and NATO label packs (plan doc-mvlftkh9zmc9).
 *   2026-10-22 -- e2e-federation-peer-consent.ts joins the list (not the guard tier) and PURPOSE_SUITES: a linked peer acts for a person here only with that person's sign-in consent, and list-home, push-home, list-remote and a peer's own replication keep working, on two in-process nodes in port blocks 30700 and 30800 (secaudit 2026-10 wave 3, v70, v71; the developer's ruling of 2026-10-22).
 *   2026-10-22 -- e2e-account-events-task-keep.ts joins the list (not the guard tier): an app grant made before the update keeps a task's title and reason in the event record, on its own node on 28987 (secaudit 2026-10, v89).
 *   2026-10-22 -- e2e-workflow-organism-writes.ts and e2e-unattended-publish-gate.ts join the list (not the guard tier): a workflow step's answer to an organism key meets the organism rule, and an extension's or a workflow's public file or package meets the publish gate, the latter on its own node on 28949 (secaudit 2026-10, r66, v68, v69).
 *   2026-10-22 -- e2e-workspace-row-revisions.ts joins the list (not the guard tier): a row replaced by another writer family is kept as a revision the delete authority lists and restores (secaudit 2026-10, v80).
 *   2026-10-22 -- e2e-knowledge-link-owner.ts joins the list (not the guard tier): a knowledge link row belongs to the namespace of its source package, and owner erasure takes the person's rows (secaudit 2026-10, v78, v79).
 *   2026-10-22 -- e2e-memory-hands-readers.ts and e2e-account-events-readers.ts join the list (not the guard tier): the readers of the hands on a key and of a task's title in the event record (secaudit 2026-10, v88, v89).
 *   2026-10-21 -- PURPOSE_SUITES and --purpose: the purpose tier, eleven suites that prove what AIMEAT
 *     is for still works, five of them new (test/e2e-purpose-*.ts); pnpm gate runs it with the guard
 *     tier, and a skipped test in it is red as in the guard tier (docs/pitfalls.md §126).
 *   2026-12-15 -- e2e-mcp-message-reads.ts joins the list (not the guard tier): an agent's MCP reads and
 *     writes give what their REST twins give (F-93689d5dd5; coherence C1 and C3 of portion 15).
 *   2026-11-21 -- e2e-content-risk.ts joins the list (not the guard tier): the content risk marks on the
 *     runner's server (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 *   2026-10-21 -- e2e-content-class.ts joins the list (not the guard tier): content classes on their
 *     own node on 28451, against the sandbox's decision and completion stand-ins.
 *   2026-10-20 -- e2e-mcp-modern.ts joins the list (not the guard tier): MCP 2026-07-28 on the
 *     shared node (MCP SDK v2 migration step 5).
 *   2026-10-20 -- e2e-workspace-transfer-gates.ts joins the list (not the guard tier): a workspace
 *     backup is not a way round the write rules on a restore, the ecosystem read data-areas on an
 *     export, or the credential mask, on its own node with the publish gate on, port 28496
 *     (secaudit 2026-10).
 *   2026-10-20 -- e2e-catalogue-classification.ts joins the list (not the guard tier): the public
 *     knowledge catalogue and the single read of the same manifest answer the same, on its own node
 *     with classification on, port 28495 (secaudit 2026-10).
 *   2026-10-19 -- e2e-agent-avatar.ts joins the list (not the guard tier): an agent's own picture at agent.avatar.
 *   2026-10-18 -- e2e-exposure-conflicts.ts joins the list (not the guard tier): the conflicts in what others can see (plan doc-mvdipuyqraas, L4.1).
 *   2026-10-18 -- e2e-classification-defaults.ts joins the list (not the guard tier): the default audience caps a new node takes and a running node is offered (plan doc-mvdipuyqraas, L5). Its own node on 28492.
 *   2026-10-18 -- e2e-classification-clearance.ts joins the list (not the guard tier): an agent's clearance (plan doc-mvdipuyqraas, L2).
 *   2026-10-18 -- e2e-classification-audience-cap.ts joins the list (not the guard tier): a label's audience cap (plan doc-mvdipuyqraas, L3).
 *   2026-10-18 -- e2e-classification-containers.ts joins the list (not the guard tier): the classification of containers and the effective label (plan doc-mvdipuyqraas, L1).
 *   2026-10-20 -- e2e-secret-canary-sweep.ts and e2e-concurrency.ts join GUARD_SUITES (143 → 145),
 *     measured alone three times on each backend in the production-settings lane (QA audit S10-10).
 *   2026-10-18 -- e2e-ext-hardening.ts and e2e-exchange-projection.ts join GUARD_SUITES (141 → 143),
 *     measured alone three times on SQLite in the production-settings lane, and on Postgres by the
 *     nightly sweep (no Postgres on the promoting machine). Both were red in the nightly sweep since
 *     da1fc12cc, whose paywall rule their assertions predated; a payment refusal now stops a push
 *     (wish wish-y-ajon-maksun-ohitus-oikea-vika-vai-vanhentunut-testi).
 *   2026-10-18 -- e2e-closed-node-levels.ts joins the list (not the guard tier): a public write on a node closed to strangers lands at the signed-in level, and the new-app feed.
 *   2026-10-20 -- e2e-consent-publish-gate.ts joins the list (not the guard tier): a consent whose
 *     recipient is `*` meets the publish gate, on a node that has it on (secaudit 2026-10).
 *   2026-10-22 -- e2e-publish-request-content-swap.ts joins the list (not the guard tier): a skill or
 *     cortex publish request publishes only the content it was filed for, on its own node with the
 *     publish gate on, port 28954 (secaudit 2026-10).
 *   2026-10-20 -- e2e-publish-request-bin-takeover.ts joins the list (not the guard tier): a memory
 *     publish request publishes only the content it was filed for, across a bin and a re-create, on
 *     its own node with the publish gate on, port 28482 (secaudit 2026-10).
 *   2026-10-20 -- e2e-public-feed-exposure.ts joins the list (not the guard tier): what reaches the
 *     anonymous activity feed, and the publish gate in front of a restore, on its own node with the
 *     publish gate on, port 28497 (secaudit 2026-10).
 *   2026-10-18 -- e2e-page-access.ts joins the list (not the guard tier): who may open a welcome page and a company front page (V3.10).
 *   2026-10-18 -- e2e-content-defaults.ts joins the list (not the guard tier): the node's starting levels for content.
 *   2026-10-18 -- e2e-publish-gate-files.ts joins the list (not the guard tier): the publish gate on stored files and on memory bulk, import and copy.
 *   2026-10-18 -- e2e-publish-gate-packages.ts joins the list (not the guard tier): the publish gate on packages, knowledge packages and data packages.
 *   2026-10-18 -- e2e-publish-gate-shared.ts joins the list (not the guard tier): the publish gate on organisms, boards, skills, cortex libraries and workspace shares.
 *   2026-10-18 -- e2e-publish-gate-apps.ts joins the list (not the guard tier): the publish gate on apps, the welcome page and a company's front page.
 *   2026-10-18 -- e2e-publish-gate.ts joins the list (not the guard tier): who may make a memory record public without the owner.
 *   2026-10-17 -- e2e-exposure-report.ts joins the list (not the guard tier): what of a person someone outside can read.
 *   2026-10-17 -- e2e-audience-packages.ts joins the list: members and organism:<id> on the three package kinds.
 *   2026-10-17 -- e2e-audience-boards-skills.ts joins the list: a board and a skill at organism:<id> (plan doc-mvcn6c7e4e5q, V3.5 and V3.9).
 *   2026-10-17 -- e2e-audience-memory-files.ts joins the list (not the guard tier): visibility
 *     'organism:<id>' on memory records and stored files (plan doc-mvcn6c7e4e5q, V3.2 + V3.3).
 *   2026-10-16 -- e2e-ai-label-shares.ts joins the list (not the guard tier): the AI label of what a workspace share serves.
 *   2026-10-16 -- In GitHub Actions a red run writes its red suites as check-run annotations and a job
 *     summary (scripts/lib/e2e-github-report.ts), which a reader without a GitHub sign-in can read; the
 *     job log they were only in is served to signed-in readers only.
 *   2026-10-16 -- e2e-config-setting-fallback.ts joins the list (not the guard tier): a node started with
 *     a setting it does not accept runs the default and shows a Security page incident, on its own node
 *     on 28484 (Jouni, decision 2026-10-16).
 *   2026-10-16 -- e2e-html-pages.ts joins the list (not the guard tier): HTML pages in workspaces and their page host.
 *   2026-10-16 -- e2e-contract.ts joins the list (not the guard tier): selected operations answer what
 *     openapi.yaml declares, field by field (QA audit D3-01).
 *   2026-10-16 -- e2e-mcp-rest-parity.ts joins the list (not the guard tier): one call on the node
 *     MCP tool and on its REST route answers the same (QA audit D2-05, D2-06, D2-08, F12b-01).
 *   2026-10-16 -- The summary has a Skipped column, and a suite that ran no test, skipped itself in the
 *     guard tier, hit its per-suite time limit or lost its node is red with its own note; a lane whose
 *     node cannot be restarted reports its suites NOT RUN and the summary is still printed; the node's
 *     output of a red suite is kept and its tail printed. The lane loop moved to run-e2e-lane.ts and
 *     the verdicts to scripts/lib/e2e-results.ts (QA audit P1-04, P1-06, P1-07, P1-09, F7b-01).
 *   2026-10-16 -- e2e-schema-lock-rule.ts joins the list (not the guard tier): who may lock which key
 *     pattern, one-row deletes, and a cortex activation asking the same rule (QA audit S2-04, F05a-01, S7-01).
 *   2026-10-16 -- e2e-recorded-events.ts joins the list (not the guard tier): the traces of refusals answered
 *     inside a route, a password change, a setting change and operator acts on an account (QA audit W23).
 *   2026-10-16 -- e2e-federation-peer-limits.ts joins the list and GUARD_SUITES (140 → 141), measured
 *     alone three times on each backend: a member peer's replicate namespaces, broadcast sender, key
 *     exchange roster, signed service summary and resolve, and the package repository doors refusing
 *     unsigned, misaddressed and repeated requests, on its own node on 28393 (QA audit S6-02, S6-03,
 *     S6-04, S6-09, S10-02).
 *   2026-10-16 -- e2e-setup-code.ts joins the list (not the guard tier): the one-time setup code on a node
 *     with a public base URL and none on a loopback node, its own nodes on 28533 to 28536 (Jouni, 2026-10-16).
 *   2026-10-16 -- e2e-production-posture.ts joins the list (not the guard tier): a node on the public
 *     profile with production settings, its own node on 28479 (QA audit P7-05).
 *   2026-10-16 -- --production-settings: every suite's node runs with the settings a production node
 *     runs (test/run-e2e-production-lane.ts); `pnpm test:e2e:guards:*` pass it. run-e2e-production-lane.ts
 *     is in NOT_SUITES (QA audit P1-01, P1-08, P7-03, P7-05, F03a-02, S1-08, F7d).
 *   2026-10-14 -- e2e-home-ideas.ts joins the list (not the guard tier): the ideas the home offers,
 *     in three languages, and an operator's broken edit.
 *   2026-10-13 -- e2e-workspace-fenced-space.ts joins the list (not the guard tier): a record space
 *     that names extensions refuses an agent's direct write on every code path and takes it through
 *     a named extension.
 *   2026-10-13 -- e2e-app-scope-allowance.ts joins the list (not the guard tier): a published app that
 *     worked on a 3.x node keeps the scope words its code needs, on its own node on 28478.
 *   2026-10-16 -- e2e-production-size.ts joins the list (not the guard tier): the size-dependent reads
 *     past their old windows (QA audit W31). A suite line `⏭ SKIPPED: <what> — <why>` is counted as
 *     skipped: the summary shows a Skipped column, a suite that ran nothing but skips gets "-" and
 *     SKIPPED instead of a tick, and the total names the skipped count. A skip was a tick beside
 *     0/0, which read as passed (QA audit W30: the Stripe test-mode run without a key, and
 *     e2e-backup-restore's PostgreSQL half without pg_dump).
 *   2026-10-13 -- e2e-rest-scope-keep-working.ts joins the list (not the guard tier): an agent that
 *     worked on a 3.x node keeps the scope words 4.0.0 started to check, across boots of its own node
 *     on 28477 (ruling decision-4-0-x-olemassa-olevat-agentit-saavat-rest-porttien-uudet-san).
 *   2026-10-13 -- --tests-file=<path> skips a line starting with #, so test/version-aware-suites.txt (the
 *     nightly 4.0.0 run's list) carries its own explanation.
 *   2026-10-12 -- --tests-file=<path> takes the suite names from a file, one a line, for a list too long
 *     for a Windows command line (pnpm gate after a change to 404 suites).
 *   2026-10-12 -- e2e-mcp-token-rest.ts joins the list (not the guard tier): an MCP OAuth token on a
 *     REST route of a 3.x node is counted with the Deprecation headers, and the three MCP tools that
 *     reach REST over loopback count nothing.
 *   2026-10-12 -- e2e-rest-scope-gates.ts joins the list (not the guard tier): the REST routes that asked
 *     no scope word, on a 3.x node, are allowed with the Deprecation headers and counted per word.
 *   2026-10-12 -- e2e-app-community.ts joins the list (not the guard tier): an app listed to the
 *     community is seen by signed-in members and their agents, never by the anonymous catalogue.
 *   2026-10-11 -- e2e-bundled-extensions.ts joins the list (not the guard tier): the four extensions
 *     in docs/extensions installed and run action by action; the marketplace paces, never prices.
 *   2026-10-11 -- e2e-pacing-two-values.ts joins the list (not the guard tier): an offer has a money
 *     price and a pacing amount, and a morsel is never a price.
 *   2026-10-11 -- e2e-model-suite.ts joins the list (not the guard tier): the suite
 *     docs/coding-guidelines/testing-requirements.md names as the model, signed in with a password.
 *   2026-10-15 -- e2e-connections-social.ts joins the list (not the guard tier): Facebook, Instagram
 *     and Reddit publishing, X long form, and reading the replies to a published item.
 *   2026-10-11 -- e2e-test-money-guard.ts joins the list (not the guard tier): a node others can reach
 *     never registers the test-only money handler.
 *   2026-10-11 -- e2e-record-spec-pointers.ts joins the list (not the guard tier): every `spec` a
 *     self-describing record carries opens from the node.
 *   2026-10-11 -- Two sessions can run at once. A lane's port is computed from the runner's own
 *     port, where it used to be the first free one from 40500 (two guard tiers took 40501 the same
 *     afternoon), and a suite's own ports are taken under a lock every runner on the machine
 *     honours, so a second session waits for the suite and does not collide (scripts/lib/e2e-ports.ts).
 *   2026-10-11 -- e2e-agent-stop.ts joins the list (not the guard tier): the owner stops an agent
 *     and starts it again.
 *   2026-10-10 -- e2e-agent-connectors.ts joins the list (not the guard tier): connectors as named,
 *     remembered machines, and an agent ordered to one.
 *   2026-10-09 -- e2e-secret-canary-sweep.ts joins the list (not the guard tier): every contract GET
 *     route and read-only MCP tool searched for planted secrets, as six principals.
 *   2026-10-09 -- e2e-docsign.ts joins the list: document signing and signature validation.
 *   2026-10-09 -- e2e-extension-fetch-gunzip.ts joins the list (not the guard tier yet): ctx.fetch with
 *     gunzip under a manifest's limits.fetch_max_mb (wish-tv-opas).
 *   2026-10-09 -- e2e-secret-canaries.ts joins the list (not the guard tier yet): a stored credential
 *     searched for in every listed read route (secrets audit 2026-10-09).
 *   2026-10-09 -- e2e-admin-setup-closed.ts joins the list (not the guard tier): setup/register answers
 *     410 once an operator exists, on a node started with the shipped setting (secrets audit 2026-10-09, 1.4).
 *   2026-10-18 -- e2e-app-news.ts joins the list: the app-info mark, the app's news, the draft notice
 *     and the app's live stream (a visitor hears versions, a builder the draft).
 *   2026-10-09 -- e2e-app-ai-use.ts joins the list: the "Use with your AI" mark and its guide page.
 *   2026-10-09 -- e2e-workspace-read-scale.ts joins the list: the workspace read timed at production size.
 *   2026-10-08 -- e2e-storage-file-provenance.ts joins the list: a stored file carries its AI-provenance record.
 *   2026-10-08 -- e2e-ai-provenance-rest-declare.ts joins the list: the REST message, board and task
 *     routes take an ai_provenance declaration (aiprov D5).
 *   2026-10-08 -- e2e-ai-provenance-content.ts joins the list: AI provenance on the content surfaces
 *            (aiprov workstream E).
 *   2026-10-08 -- e2e-extension-rows.ts joins the list (ctx.workspace.appendRows on a row space that
 *     names the extension, also on a schedule; manifest network.hosts).
 *   2026-10-08 -- e2e-behaviour.ts joins the list: on-page behaviour and the fixing agent's draft.
 *   2026-12-26 -- e2e-app-model-tools-kinds.ts joins the list: the tools of kinds with a key, parts, places and an extension.
 *   2026-12-25 -- e2e-app-model-tools.ts joins the list: the app tools made from an app's data model.
 *   2026-10-08 -- e2e-agent-checkout.ts joins the list: the product feeds for AI shopping agents.
 *   2026-10-08 -- e2e-ai-visibility.ts joins the list: channels, AI fetches, discovery files and
 *     purchases counted per owner with nothing that identifies a visitor at rest.
 *   2026-10-22 -- e2e-app-tool-invoke-scope.ts joins the list: the app-tool invoke asks exchange:write
 *     of an agent or ecosystem app on the apex and the app origin (secaudit 2026-10, v72).
 *   2026-10-06 -- e2e-app-tool-free-mcp.ts joins the list: unpriced calls agree with REST while
 *     private manifests, scoped actions and paid capabilities remain protected.
 *   v1.78.0 -- 2026-10-06 -- e2e-extension-workspace-batch.ts joins the list (ctx.workspace.publishRecords
 *            and deleteRecords: 500 records in one action under the default limits).
 *   v1.77.0 -- 2026-10-03 -- e2e-theme-fonts.ts joins the list (the font manager).
 *   v1.76.0 -- 2026-10-02 -- e2e-app-design-spec.ts joins the list.
 *   v1.75.0 -- 2026-10-02 -- e2e-task-start.ts joins the list.
 *   v1.74.0 -- 2026-10-02 -- e2e-package-withdraw.ts joins the list (package sale design, phase 5).
 *   v1.73.0 -- 2026-10-02 -- e2e-package-sets.ts joins the list (package sale design, phase 4).
 *   v1.72.0 -- 2026-10-02 -- e2e-package-sale.ts joins the list (package sale design, phase 3).
 *   v1.71.0 -- 2026-10-02 -- e2e-package-consent.ts joins the list (package sale design, phase 2).
 *   v1.70.0 -- 2026-10-02 -- e2e-package-guards.ts joins the list (package sale design, phase 1).
 *   v1.69.0 -- 2026-09-30 -- e2e-classification.ts joins GUARD_SUITES (139 → 140), measured alone on
 *            a freshly deleted database, three consecutive 55-of-55 runs on both backends.
 *   v1.68.0 -- 2026-09-30 -- e2e-node-update.ts joins the suites (not the guard tier): the npm version
 *            check behind the operator's header notice, against a stub registry.
 *   v1.67.0 -- 2026-09-29 -- e2e-classification.ts joins the suites (not the guard tier): content
 *            classification's four-path parity, the node switch and the explorer (TARGET-082).
 *   v1.66.0 -- 2026-09-26 -- The node starts per suite with that suite's anonymous-mode setting
 *            (ANONYMOUS_OFF_SUITES in run-e2e-server.ts: the credential suites run with it off, as
 *            production does). The suite header, the lane line and the summary print the setting.
 *   v1.65.0 -- 2026-09-29 -- e2e-refinery.ts joins the suites (not the guard tier): the mail refinery on
 *            its own node on 28449, against the sandbox's test mailbox and its model stand-ins.
 *   v1.64.0 -- 2026-09-28 -- e2e-ai-roles.ts joins the suites (not the guard tier): AI roles on its own node on 28444.
 *   v1.63.0 -- 2026-09-28 -- e2e-ai-model-policy.ts joins the suites (not the guard tier): the model
 *            policy of the System 2 plan, V2.
 *   v1.62.0 -- 2026-09-26 -- federation-messages.ts joins GUARD_SUITES (138 → 139), measured alone on
 *            a fresh database, three identical green runs on both backends.
 *   v1.61.0 -- 2026-09-26 -- 41 suites that carry the September 2026 security fixes join
 *            GUARD_SUITES (97 → 138), each measured alone on a fresh database, three identical green
 *            runs on both backends.
 *   v1.60.0 -- 2026-09-26 -- Add e2e-federated-visitor-names.ts to ALL_SUITES: a visitor from another
 *            node keeps its own name wherever code turns an identity into an account name (secaudit
 *            2026-09, F-1 as a class and a0ecb62eafb3).
 *   v1.60.0 -- 2026-09-26 -- Add e2e-held-account-names.ts to ALL_SUITES: the move to the full
 *            identity on data it cannot place, the one incident it opens and the operator's two
 *            decisions over REST and MCP, across three boots of its own node on 28452. Not in the
 *            guard tier.
 *   v1.59.0 -- 2026-09-26 -- Add e2e-app-frame.ts to ALL_SUITES: apps on a node several people share
 *            with no app origin run in an isolated frame (audit A7-1). It boots a node of its own on
 *            28266, with the app origin off, so it starts with one owner and adds the second itself.
 *   v1.58.0 -- 2026-09-25 -- Add e2e-workspace-member-changes.ts to ALL_SUITES: a plain member adds a
 *            space and changes sections under the workspace's rule, and the decision on a member's
 *            suggestion (REST and MCP). Not in the guard tier.
 *   v1.57.0 -- 2026-09-25 -- Add e2e-operator-admin-migration.ts to ALL_SUITES: the once-per-node
 *            migration that gives the operator's full-access agents operator:admin, across three
 *            boots of its own node on 28447. Not in the guard tier.
 *   v1.56.0 -- 2026-09-26 -- Add e2e-mail-read-consent.ts to ALL_SUITES: reading mail for the apps
 *            granted before connections:read-through, with the owner's one-tap door. Not in the
 *            guard tier.
 *   v1.55.0 -- 2026-09-25 -- Add e2e-package-install-requests.ts to ALL_SUITES: an agent's install
 *            that needs words it lacks becomes a request the owner answers. Not in the guard tier.
 *   v1.54.1 -- 2026-09-25 -- The port STOP message no longer says nothing is written down above
 *            28650 (suites name 28665, 28672, 28701, 28702 and 28961); it names the grep that
 *            answers the question and the cross-session trap.
 *   v1.54.0 -- 2026-09-24 -- Add e2e-themes.ts to ALL_SUITES: Themes & Styles (a theme, a style,
 *            component CSS, warnings, the operator-only writes). Not in the guard tier.
 *   v1.53.1 -- 2026-09-13 -- Add e2e-memory-discover.ts to ALL_SUITES: the cross-user public read a
 *            shared feed is built on (AIMEAT.data.discover), with two accounts. Not in the guard tier.
 *   v1.53.0 -- 2026-09-13 -- Add e2e-inbox-organize.ts to ALL_SUITES: the Messages list's sections,
 *            archive and rules, and messages:organize-as-owner. Not in the guard tier.
 *   v1.52.0 -- 2026-09-13 -- Add e2e-ai-provider-allowlist.ts to ALL_SUITES: the operator's provider
 *            allowlist on the model picker and on the settings write, each proved against a node
 *            booted with a list. Own node on 28420, so it lands in lane 0. Not in the guard tier.
 *   v1.51.0 -- 2026-09-12 -- Add e2e-dm-read-as-owner.ts to ALL_SUITES: the four owner-mailbox reads
 *            for an app on messages:read and an agent on messages:read-as-owner. Not in the guard tier.
 *   v1.50.0 -- 2026-09-12 -- Add e2e-display-prefs.ts to ALL_SUITES: language, format and time zone
 *            are three independent settings, and the suite's job is that setting one never moves
 *            another. Not in the guard tier yet.
 *   v1.49.0 -- 2026-09-12 -- Add e2e-admin-federation-page.ts to ALL_SUITES: the peer added and
 *            never switched on, which was in no count on the one screen that could fix it, and a
 *            peering request this node SENT being read as one arriving.
 *   v1.48.0 -- 2026-09-12 -- Add e2e-admin-realtime-page.ts to ALL_SUITES: the overview the Realtime
 *            page reads, and the switched-off answer that used to be a 503 the dashboard could not
 *            tell from a quiet node. Not in the guard tier yet.
 *   v1.47.0 -- 2026-09-12 -- Add e2e-admin-knowledge-page.ts to ALL_SUITES: the count that was
 *            returned and never read, and the privileged import that wrote past its own schema.
 *   v1.46.0 -- 2026-09-12 -- Add e2e-admin-work-page.ts to ALL_SUITES: the shape of a row in
 *            GET /v1/admin/work, which was only ever asserted on an empty node, and the escrow
 *            inside its cost object. Not in the guard tier yet.
 *   v1.45.0 -- 2026-09-12 -- Add e2e-admin-organisms-page.ts to ALL_SUITES: GET /v1/admin/organisms,
 *            which is new, and the repair behind it. Not in the guard tier yet.
 *   v1.44.0 -- 2026-09-12 -- Add e2e-admin-sso-page.ts to ALL_SUITES: a connection can be complete
 *            and reach nobody. Not in the guard tier yet.
 *   v1.43.0 -- 2026-09-12 -- Add e2e-admin-owners-page.ts to ALL_SUITES: the field set the Owners
 *            page counts every figure and filter from, and the two writes that move it. Not in the
 *            guard tier yet.
 *   v1.42.0 -- 2026-09-12 -- Add e2e-admin-usage-page.ts to ALL_SUITES: whose money each figure is,
 *            and the key this node cannot meter. Not in the guard tier yet.
 *   v1.41.0 -- 2026-09-12 -- Add e2e-admin-stats-page.ts to ALL_SUITES: the twin of e2e-metrics,
 *            asserting that GET /v1/stats counts requests at all. Not in the guard tier yet.
 *   v1.40.0 -- 2026-09-12 -- Add e2e-admin-hooks-page.ts to ALL_SUITES: the Hooks page's read, the
 *            binding the page could not make before, and the refusals. Not in the guard tier yet.
 *   v1.39.0 -- 2026-09-11 -- Add e2e-admin-discovery-page.ts to ALL_SUITES: the Discovery page's
 *            doors, the whole-site instant update's plan, and the send refused without a key.
 *            Not in the guard tier yet; it earns that with three identical green runs.
 *   v1.38.0 -- 2026-09-09 -- The 28 tranche-2 suites join GUARD_SUITES (68 → 96), each measured
 *            alone on a fresh database, three identical green runs on both backends.
 *   v1.37.0 -- 2026-09-08 -- Coverage tranche 2: 28 suites for the doors the sweep never drove
 *            (appeals, owner export, setup and verification, account and membership doors, the MCP
 *            surfaces, extensions, memory, prompts, mailbox push, the people directory, genesis
 *            federation, settlements and sync, core jobs, the AI provider stub, admin, IAM,
 *            packages, publish upstreams, federated sessions). Fixed-port ones are named on their
 *            lines. None in the guard tier yet: each earns that with three identical green runs
 *            alone on both backends.
 *   v1.36.0 -- 2026-09-08 -- Add e2e-ontology.ts: the core ontology served at the namespace our own
 *            responses cite, and the two write doors that used to store an annotation naming a
 *            vocabulary nobody defined. No fixed port, no receiver; 19 assertions, five of them
 *            refusals. Not in the guard tier yet — it earns that with three identical green runs
 *            alone on both backends, which it has not had time to accumulate.
 *   v1.35.0 -- 2026-09-07 -- Guard publishing permission across all three HTTP doors.
 *   v1.34.0 -- 2026-09-06 -- Add e2e-secrets.ts: the owner's write-only credential vault, and the
 *            resolution of {{secret:NAME}} inside ctx.fetch. It binds 28672 for a real receiver, so
 *            it is a fixed-port suite and lands in lane 0 beside e2e-living-hooks; what arrives at
 *            that receiver is the only proof that the node substituted the right owner's value, and
 *            what a probe extension answers with is the only proof the sandbox never held it.
 *   v1.33.0 -- 2026-09-06 -- Add e2e-living-hooks.ts: the two doors a living document uses to talk
 *            to the world (living-hooks, shipped with the node). It binds 28665 for a real receiver,
 *            so it is a fixed-port suite and lands in lane 0; the body that arrives there is what
 *            proves a send, and the call count is what proves the ten-second cache.
 *   v1.33.0 -- 2026-09-08 -- Seven suites from the coverage work, each for code the sweep had never
 *            executed: e2e-email-delivery (the email service, own node + SMTP sink), e2e-realtime-rooms
 *            (the realtime WebSocket), e2e-personal-tunnel (the personal tunnel WebSocket),
 *            e2e-memory-federation-remote (list-remote and pull-remote), e2e-connect-cli (every
 *            connect subcommand but serve, and the other CLI entry points), e2e-chat-agent (a node
 *            with a fake ACP agent: goose-acp, chat-session, file-text), e2e-mail-connections (the
 *            Gmail and Graph providers, in-process with fetch replaced). Five of them boot a node of
 *            their own and so sit in lane 0.
 *   v1.32.0 -- 2026-09-06 -- The runner REFUSES to start on a port a suite in this run writes down.
 *            It had computed that answer since fixedPorts() existed and never said it, and the
 *            silence cost two sessions in one day: a throwaway node on 28262 turned e2e-app-origin
 *            red for everybody with 44 assertions that read like a regression, and the session that
 *            had READ that incident then claimed 40272, which three suites write down. A suite on a
 *            fixed port checks only that SOMETHING answers there, so the collision is invisible from
 *            inside it. Also: two new suites in ALL_SUITES from the packages work.
 *   v1.31.0 -- 2026-09-05 -- Add e2e-ai-jobs.ts (written 2026-08-31 on branch feat/ai-jobs, merged
 *            today): background model calls with a handle. It owns its server, because every refusal
 *            it measures is a boot-time number, and it follows the runner's backend so what it proves
 *            it proves on both.
 *   v1.30.0 -- 2026-09-05 -- Add e2e-extension-workspace.ts, in ALL_SUITES and in the guard tier:
 *            ctx.workspace, a sandboxed script acting on a workspace as its caller. Seven of its
 *            assertions are refusals (membership, scope, the manifest flag, schema, version, budget,
 *            the unattended road), which is the tier's question.
 *   v1.29.0 -- 2026-09-05 -- Parallel lanes: `--workers=N` (or AIMEAT_E2E_WORKERS) runs N nodes at
 *            once, each on its own port and database, every suite still on an empty node. Suites
 *            that bind a port of their own stay in lane 0. The summary says where the wall clock
 *            went: suites versus restarts, and the mean restart. Measured before: 285 suites, 38
 *            minutes, 20 of them restarts. Also registers e2e-admin-security-page.ts (the Security
 *            page in the poster face, another session's suite, carried here by agreement).
 *   v1.28.0 -- 2026-09-03 -- Add e2e-federation-relay-claim.ts, in ALL_SUITES and in the guard tier:
 *            eleven of its seventeen assertions are a refusal, and the capability it proves did not
 *            exist before (a receiving node could not refuse a relay). It spawns its own node on
 *            28293 with its own sqlite file, so it neither needs nor disturbs the shared server
 *            (28291 is e2e-sealed-config's).
 *   v1.27.0 -- 2026-09-02 -- Add e2e-workspace-doc-edit.ts: in-place document edits, the byte-identity
 *            of everything they do not touch, and two concurrent appends both surviving.
 *   v1.26.0 -- 2026-09-02 -- Add e2e-app-playtest.ts: the game playtest bench through the audit door.
 *   v1.25.0 -- 2026-08-29 -- Add e2e-app-rows.ts: an app on an organism row space, the two-hand rule.
 *   v1.24.0 -- 2026-08-29 -- Add e2e-app-legal.ts: the app's own legal pages and its audit log.
 *   v1.23.0 -- 2026-08-29 -- Add e2e-app-marks.ts: the badge and install switches and the named reviewer.
 *   v1.22.0 -- 2026-08-27 -- Add e2e-mcp-install.ts: the downloadable MCP config file per client,
 *            the name sanitizing on its query, and the promise that every install shortcut the
 *            tool table advertises actually resolves.
 *   v1.21.0 -- 2026-08-21 -- Add e2e-static-hardening.ts to ALL_SUITES and the guard tier: the node
 *            refuses any dotfile path (.env, .env~, .git/) with a 403 before every static handler,
 *            so a leftover secrets backup cannot be read even without the apex nginx dotfile deny.
 *   v1.20.0 -- 2026-08-17 -- Add e2e-living-pulse.ts (the due-scan on the meta projection).
 *   v1.19.0 -- 2026-08-17 -- Add e2e-auth-refusals.ts (the refusal log's operator surface),
 *            with AIMEAT_AUTH_LOG_PATH pinned to a test-local file in run-e2e-server.
 *   v1.17.0 -- 2026-08-15 -- GUARD_SUITES and --guards: the tier CI blocks on. Both E2E steps in
 *            .github/workflows/ci.yml were `continue-on-error: true`, so no red suite has ever
 *            stopped a merge and every improvement to this directory was optional. The full sweep
 *            stays advisory -- two hours, and §18's cleanup race makes it occasionally wrong -- and
 *            fourteen suites that assert a refusal or an isolation boundary block instead. 407
 *            assertions, both backends, measured before it was wired up.
 *   v1.16.0 -- 2026-08-14 -- Add e2e-capability-webhook-update.ts, and stop the list drifting from
 *            the directory it describes. The list cannot notice its own gaps, so the runner now
 *            reads test/ and compares: a suite file on no list is fatal on a full run and a warning
 *            on a filtered one, and every non-suite file in test/ is named in NOT_SUITES with the
 *            reason it is out. Registering the file once fixes today; reconciling fixes the class,
 *            and this list has now been found short twice (2026-08-10, 2026-08-14).
 *   v1.15.0 -- 2026-08-14 -- Add e2e-organism-scope-gate.ts (August 2026 audit: organism:write on the
 *            three organism write doors, plus the boot migration that keeps an existing agent from
 *            losing the capability).
 *   v1.15.0 -- 2026-08-18 -- Add e2e-sealed-config.ts (settings the node's host set and its
 *            operator cannot move). It owns its server because sealing is a boot-time decision,
 *            and it follows the runner's backend rather than hardcoding sqlite like the other
 *            four self-spawning suites, so what it proves it proves on both.
 *   v1.14.0 -- 2026-08-14 -- Fix the instrument, in the three ways the August 2026 audit measured.
 *            (1) The database is emptied before the FIRST suite, not only between suites: the clean
 *            sat under `if (i > 0 …)`, so a solo run started on whatever the last run left, and
 *            three audit conclusions came out backwards. (2) Between suites the runner now waits
 *            for the old server to have EXITED and for its port to be free, bounded and fatal,
 *            instead of sleeping one second and hoping; when that second was short the file delete
 *            failed or the next suite talked to a server still up on the old data, which reads as
 *            hundreds of unrelated 403s. (3) Every variable that changes behaviour is pinned, each
 *            suite process is handed the same pins as the server, and any key the developer's own
 *            aimeat/.env still gets to decide is printed by name. Lifecycle, environment and
 *            cleanup moved to run-e2e-server.ts by pure extraction: this file was at 789 lines
 *            against a cap of 800, and the fixes needed room.
 *   v1.13.0 -- 2026-08-14 -- Add e2e-capability-trust-guard.ts (August 2026 audit NEW-2: the fields
 *            of a capability record that only the node may write).
 *   v1.12.0 -- 2026-08-12 -- Pin AIMEAT_AI_COP_SECTIONS / _SIGNED_ON on the shared server. The server
 *            fills any unset key from ./aimeat/.env, so the developer's own Code of Practice signature
 *            reached the test node while the test process could not see it, and e2e-ai-provenance
 *            failed on the backend whose .env.test.* file lacked the pair. Same class as the
 *            AIMEAT_SMTP_HOST pin below.
 *   v1.0.0 -- 2026-05-28 -- Add redacted MongoDB cleanup error details.
 *   v1.0.1 -- 2026-06-14 -- Disable e2e-email suite (no SMTP credentials to send mail).
 *   v1.1.0 -- 2026-07-01 -- Pin AIMEAT_SECRETARY_ENABLED=true on the shared server (feature is off by
 *            default in prod) so the secretary/specialist/organism-template suites keep exercising it;
 *            add e2e-secretary-disabled.ts (self-spawns a flag-off server) for the hidden-by-default path.
 *   v1.2.0 -- 2026-07-10 -- Remove the deleted Secretary/Specialists/use-case-Template suites
 *            (e2e-secretary, e2e-secretary-disabled, e2e-specialists, e2e-organism-templates,
 *            e2e-b2b-sales-hub-template) and the AIMEAT_SECRETARY_ENABLED env pin.
 *   v1.3.0 -- 2026-07-19 -- Add e2e-appdev-pitfalls.ts (AppDev Knowledge Base Phase 1).
 *   v1.4.0 -- 2026-07-26 -- Add e2e-agent-file-handoff.ts (giving an agent a file: owner-visibility
 *            read via /v1/pub, DM attachment refs, task attachments).
 *   v1.5.0 -- 2026-07-29 -- --test= resolution: exact suite name wins over substring, and an
 *            ambiguous substring exits non-zero instead of silently picking the first match
 *            (--test=security ran e2e-zip-security and never ran e2e-security).
 *   v1.7.0 -- 2026-08-07 -- Add e2e-remake-funnel.ts (remake phase 0: onboarding.track separation)
 *            e2e-remake-home.ts (remake phases 2-3: the welcome mat gate) and
 *            e2e-registration-invites.ts (remake phase 4b: the agent door).
 *   v1.11.0 -- 2026-08-11 -- Add e2e-account-security-gate.ts: the doors that decide who can sign in
 *            as the person (password, recovery address, TOTP, identity proof, account delete and
 *            export), probed with an agent JWT, an app-grant token and a second owner. None of them
 *            carried a role gate before the August 2026 audit, and all of them key off the owner
 *            name that every one of those tokens carries.
 *   v1.10.0 -- 2026-08-11 -- Add e2e-group-sharing.ts: the half of sharing groups that e2e-sharing-groups
 *            never touched. That suite manages a group in 17 assertions and never reads a record with
 *            one, which is how the sharing itself stayed broken on both backends under a green run.
 *   v1.9.0 -- 2026-08-11 -- Add e2e-app-publish-gate.ts (the build-spec token + the publish-time
 *            artifact check: what refuses a publish, and what merely warns).
 *   v1.8.0 -- 2026-08-10 -- Register the three suites that were in no runner at all: cortex-e2e.ts,
 *            e2e-profile-tabs.ts and e2e-audio-speech.ts. Between them 160 assertions had been
 *            executing nowhere, in one case for a month, and each was a handful of stale
 *            expectations away from green. Nothing here was "disabled": there is one list, and a
 *            file that is not on it is silent rather than skipped, which is why nobody noticed.
 *            e2e-email.ts stays out, with its documented reason below.
 *   v1.6.0 -- 2026-07-30 -- A suite that never RAN no longer renders as a tick. One with a syntax
 *            error exits non-zero having reported nothing, so `failed` was 0 and the row printed
 *            "OK 0 0 0" -- which reads as "nothing to test here" rather than "this never compiled".
 *            The overall exit code was already correct; the human-readable report was not, and the
 *            report is what anyone actually reads. Now marked "!  DID NOT RUN (exit N)" with a
 *            count under the totals.
 *   v1.12.0 -- 2026-10-08 -- Add e2e-ai-provenance-served.ts: the disclosure decided when a record
 *            is served, and the label's words by medium.
 *   v1.13.0 -- 2026-11-05 -- Add e2e-memory-group-binding.ts: a group record names its group on every
 *            memory write route.
 */

import { execSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { platform } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ensureDatabase,
    laneTarget,
    pinnedEnv,
    reportEnvLeaks,
    resolveTarget,
    type RunnerTarget,
} from './run-e2e-server.js';
import { PRODUCTION_LANE_ENV, PRODUCTION_LANE_EXCEPTIONS } from './run-e2e-production-lane.js';
import { holdBasePort, lanePortFor } from '../scripts/lib/e2e-ports.js';
import { classify, formatHeader, formatRow } from '../scripts/lib/e2e-results.js';
import { githubAnnotations, githubSummary } from '../scripts/lib/e2e-github-report.js';
import { runLane, type SuiteResult } from './run-e2e-lane.js';
import { retryRed } from './run-e2e-retry.js';
import { checkRunnerNodeFree, parseShard, planLanesBalanced, shardOf } from './run-e2e-plan.js';
import { laneWeight, needsRunnerNode, suiteSeconds } from '../scripts/lib/e2e-suite-times.js';
import { flakyLine, writeRunResults } from '../scripts/lib/e2e-run-results.js';
import { greenRecordHere, recordGreenSuites } from '../scripts/lib/suite-green.js';
import { clearNodeLogs, nodeLogDir } from './helpers/runner-node-log.js';
import { adminUrlOf, dropDatabases, listE2eDatabases, liveBases, runDatabasesOf } from '../scripts/lib/e2e-databases.js';

/** The worktree this run belongs to, and who it is for the port lock's record: the session, or the worktree's name when it has none. */
const RUN_WORKTREE = fileURLToPath(new URL('../..', import.meta.url));
const RUN_SESSION = process.env.AIMEAT_SESSION || basename(RUN_WORKTREE);


const ALL_SUITES = [
    'test/api-full.ts',
    'test/e2e-admin-features.ts',
    // The operator doors the sweep never wrote through: admin-extensions (installs, scaffold,
    // scripts, actions), the admin-features writes, admin-monitoring, admin.ts setup doors,
    // knowledge admin. e2e-admin-features keeps the refusals and reads.
    'test/e2e-admin-doors.ts',
    'test/e2e-admin-doors-2.ts',
    // The four bundled extensions (docs/extensions) installed and RUN, action by action.
    'test/e2e-bundled-extensions.ts',
    // The admin password creates the first operator only (secrets audit 2026-10-09, 1.4). Runs with
    // AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR=false (ADMIN_SETUP_CLOSED_SUITES).
    'test/e2e-admin-setup-closed.ts',
    // Secret canaries: a stored credential searched for in every listed read route, as the owner and
    // as an agent (secrets audit 2026-10-09).
    'test/e2e-secret-canaries.ts',
    // The sweep: a planted value in every secret store, searched for in every contract GET route and
    // every read-only MCP tool, as six principals (secrets audit 2026-10-09).
    'test/e2e-secret-canary-sweep.ts',
    // The operator's memory doors — the listing, the cross-owner content search, one record, and
    // the bin. This surface had no test at all until 2026-09-12, and it is the one an operator
    // deletes anybody's data through.
    'test/e2e-admin-memory-page.ts',
    'test/e2e-refusals-admin.ts',
    'test/e2e-refusals-admin-2.ts',
    'test/e2e-refusals-admin-3.ts',
    'test/e2e-agent-activity.ts',
    'test/e2e-agent-capabilities.ts',
    'test/e2e-anonymous.ts',
    // The minted anonymous token reads and sends no build request and reads no account trail (secaudit2026nov26).
    'test/e2e-anonymous-build-request.ts',
    // The shared anonymous credential and an app listed to members: MCP answers as REST (secaudit2026oct26).
    'test/e2e-anonymous-member-reads.ts',
    'test/e2e-auth-lib.ts',
    'test/e2e-account-security-gate.ts',
    'test/e2e-totp-lifecycle.ts',
    'test/e2e-passkeys.ts',
    'test/e2e-docsign.ts',
    'test/e2e-auth-tarpit.ts',
    'test/e2e-oauth-login.ts',
    'test/e2e-session-refresh.ts',
    // On an https node a sign-in over plain http is refused; through a proxy that says https, from the
    // node's own machine and on an http node it works as before (security audit lead u008).
    'test/e2e-https-sign-in.ts',
    'test/e2e-access-tokens.ts',
    'test/e2e-access-token-approvals.ts',   // what a token's session approves ends with the token (security review M3)
    // The owner's secrets vault. Starts a real receiver on 127.0.0.1:28672 (E2E_SECRETS_PORT),
    // reachable because the runner pins AIMEAT_ALLOW_PRIVATE_EGRESS — so the header that arrives is
    // the header the node actually built, which is the only way to prove the resolution at all.
    'test/e2e-secrets.ts',
    // Whose vault an extension may read, and who may make the first use that binds a secret's host
    // (secaudit 2026-10, v58 and v59). Its receiver is on 127.0.0.1:28674 (E2E_SECRETS_AUTHORITY_PORT).
    'test/e2e-secrets-authority.ts',
    // The old uses of a vault secret work again (declared uses_secrets), the holes stay closed, and the
    // owner allows a refused first use with one press. Receiver on 127.0.0.1:28675 (E2E_SECRETS_APPROVALS_PORT).
    'test/e2e-secrets-approvals.ts',
    // An installer's own vault secret that their extension uses for everyone who calls it. Receiver on
    // 127.0.0.1:28676 (E2E_SHARED_SECRET_PORT).
    'test/e2e-extension-shared-secret.ts',
    'test/e2e-apps.ts',
    // An app listed to the community: signed-in members and their agents see it, the anonymous
    // catalogue does not.
    'test/e2e-app-community.ts',
    'test/e2e-app-agent-deploy.ts',
    'test/e2e-app-draft.ts',
    // A publish that names no display version reads the page's aimeat-app-version meta, and a label
    // carried over changed bytes is said in app_hints.
    'test/e2e-app-version-label.ts',
    'test/e2e-app-draft-edit.ts',
    'test/e2e-app-screenshot-capture.ts',
    'test/e2e-app-publish-gate.ts',
    // A key in the page refuses the publish; values written into HTML unescaped warn (2026-11-26).
    'test/e2e-app-publish-generated-code.ts',
    // The answers of the pitfall registry round: the action call path 404, the public-key install warning,
    // three page-code hints and the test-mode re-registration note (2026-12-29).
    'test/e2e-pitfall-round-answers.ts',
    // A game's content inside its page and the bare Phaser engine warn; a public manifest is read signed out (2026-12-08).
    'test/e2e-app-publish-game-content.ts',
    // An app's stable id: given at publish, kept by a version, gone with the app (2026-12-08).
    'test/e2e-app-identity.ts',
    // An app's own space, principal by principal: who reads and writes each side, promote, the limits (2026-12-08).
    'test/e2e-app-space.ts',
    // The draft side of an app space: a token of the draft origin works on it, one of the app's own
    // origin on live. Its own node on 28546, with app origins on (2026-12-08).
    'test/e2e-app-space-draft.ts',
    // The row spaces of an app space: who appends and reads, one row per person, the limits, the live
    // stream, the row tools, and the erasure that removes a person's rows (2026-12-08).
    'test/e2e-app-space-rows.ts',
    // What a person sees of an app space part by part, its last read, the operator's figures, and the
    // organisations' apps (app space phase 4, 2026-12-08).
    'test/e2e-app-space-overview.ts',
    // An app's content moved into its space from personal storage: plan, copy, release (app space phase 5, 2026-12-09).
    'test/e2e-app-space-adopt.ts',
    // What an app space keeps closed and counts: an app the operator hid, list cursors, people's rows at the
    // quota, one row id under a race, what an agent adopts and releases (security review portion 30, 2026-12-22).
    'test/e2e-app-space-closed.ts',
    // Past a memory or file quota a write that adds is refused on every surface, and nobody pays (2026-12-22).
    'test/e2e-quota-full.ts',
    // A key's and a file's live event for the readers of that part, and the app spaces in the owner's
    // data export (app space phase 5, 2026-12-09).
    'test/e2e-app-space-live-export.ts',
    // Moving an app to another owner, the erasure's choices, operator custody and the legal records (2026-12-08).
    'test/e2e-app-transfer.ts',
    // The offer a recipient accepts is the one they read; offers are limited and not repeated (2026-12-17).
    'test/e2e-app-transfer-offer-binding.ts',
    // An organism's app: binding, the organism's rights, custody and the organism's ceiling (2026-12-08).
    'test/e2e-app-organism.ts',
    // An app's roles in Central services, carried in the signed caller claim (2026-12-20).
    'test/e2e-app-msc-roles.ts',
    // An earlier version back in one call, and the change-failure count (2026-11-26).
    'test/e2e-app-rollback.ts',
    // How many published versions of an app are kept: apps.version_keep and the publish (2026-12-20).
    'test/e2e-app-version-retention.ts',
    // A company's own mail server signed in with an Entra app registration (2026-12-20).
    'test/e2e-company-smtp-entra.ts',
    // The password of a company's mail server is not kept for another host (2026-12-23).
    'test/e2e-company-smtp-host.ts',
    // One manifest through both extension install routes, and a named refusal's status (2026-12-21).
    'test/e2e-extension-script-paths.ts',
    // The acceptance criteria inside the design spec, held at publish on the finest level (2026-11-26).
    'test/e2e-app-criteria.ts',
    // One answer to what beside an app has fallen behind it (2026-11-26).
    'test/e2e-app-freshness.ts',
    // The node's own record of what an agent did: the trail per actor, summed, in the agent's activity (2026-11-26).
    'test/e2e-trail-recorded.ts',
    // Stored eval sets: a skill scored with and without its text, against the version before (2026-11-26).
    'test/e2e-evals.ts',
    // Cultivar: parts harvested from settled apps, their versions by hash, promises the node runs, copies in apps (2026-12-04).
    'test/e2e-cultivar.ts',
    // The data export as a background job: chosen parts, ZIP files, links for the person only (2026-11-26).
    'test/e2e-owner-export-job.ts',
    'test/e2e-backup-computers.ts',
    // A person deletes their own account: what the preview says, the confirmation, no membership left (2026-12-24).
    'test/e2e-account-delete.ts',
    // A person's own computer joins through a connection it opens itself: two real nodes (2026-12-24).
    'test/e2e-home-computer.ts',
    // The account on that computer connected to the person's account on the internet (2026-12-24).
    'test/e2e-home-account.ts',
    // A folder on a home computer shared with the people of the AIMEAT it joined: two real nodes (2026-12-24).
    'test/e2e-home-folders.ts',
    // A home computer's call goes no further than that account's node: four real nodes (2026-12-24).
    'test/e2e-home-account-third-server.ts',
    // An aimeat-scopes word no app grant can hold refuses the publish (2026-11-21).
    'test/e2e-app-publish-scope-words.ts',
    'test/e2e-app-ai-path.ts',
    'test/e2e-app-publish-scopes.ts',
    'test/e2e-app-ui.ts',
    'test/e2e-designbook.ts',
    'test/e2e-ui-components.ts',
    'test/e2e-themes.ts',
    'test/e2e-theme-fonts.ts',
    'test/e2e-app-fork.ts',
    // Every route that hands an app's source to another person asks the app's audience (feature audit 2026-11-19, 1.1 and 1.2).
    'test/e2e-app-source-access.ts',
    'test/e2e-app-marks.ts',
    'test/e2e-app-ai-use.ts',
    'test/e2e-app-news.ts',
    'test/e2e-app-legal.ts',
    'test/e2e-app-rows.ts',
    'test/e2e-app-store-license.ts',
    // The catalogue's tag search over apps without tags, its page bounds, and the store lists (2026-12-25).
    'test/e2e-app-catalogue-reads.ts',
    'test/e2e-catalogue-identity.ts',
    'test/e2e-app-protect.ts',
    'test/e2e-app-descriptions.ts',
    'test/e2e-app-copyscan.ts',
    'test/e2e-apps-moderation.ts',
    // Self-spawns its own server with the app-origin flag ON (the shared server keeps it
    // OFF), so it owns its lifecycle rather than running against BASE_URL.
    'test/e2e-app-origin.ts',
    // Self-spawns its own server with the portfolio-origin flag ON (same pattern).
    'test/e2e-portfolio-origin.ts',
    // Self-spawns its own node with both origins provisioned: noindex on scripts and stylesheets on
    // every host family, content tags, the app body, the description rule and /index.html.
    'test/e2e-search-visibility.ts',
    // Self-spawns its own node set to signed-in content access, with both origins provisioned.
    'test/e2e-content-access-gate.ts',
    // Self-spawns its own signed-in-only node: what a signed-in browser sends without a credential.
    'test/e2e-content-access-browser.ts',
    // Boots its own node (block 31400) and drives Chromium: the menu navigation rule.
    'test/e2e-settings-menu-browser.ts',
    // Boots its own signed-in-only node with app origins (block 30700) and drives Chromium: the WebMCP probe.
    'test/e2e-webmcp-probe-browser.ts',
    // Boots its own open node with app origins (block 31400) and drives Chromium: an app only its owner opens.
    'test/e2e-app-owner-open-browser.ts',
    // Self-spawns its own signed-in-only node: one app and its forms opened to the internet, watched.
    'test/e2e-app-internet-opening.ts',
    // Self-spawns its own node (block 32600) with the DNS stand-in: an app on its own domain.
    'test/e2e-app-domains.ts',
    // Self-spawns its own node on the same block: who holds a domain, and what its removal leaves behind.
    'test/e2e-app-domains-holder.ts',
    // Self-spawns its own node on the same block: an operator's redirect stays when its app is deleted, and the operator is told (2026-12-22).
    'test/e2e-redirect-app-deleted.ts',
    // What the law still asks of an owner's apps: one app, the owner's list, the MCP action.
    'test/e2e-app-compliance.ts',
    // Self-spawns its own node (block 30500) with its file bytes in an S3 store inside the test
    // process (block 30900): the node's store, a person's own, the approval rule and the sweep.
    'test/e2e-file-store.ts',
    // Self-spawns its own node (block 30600) with several stores in an S3 service inside the test
    // process (block 30900): named node stores, a person's several own, and the writer's choice.
    'test/e2e-file-store-named.ts',
    // Self-spawns its own node (block 30500) and an S3 service (block 30900), as e2e-file-store does:
    // a large file straight to the store and back through presigned addresses.
    'test/e2e-file-store-direct.ts',
    // Self-spawns its own node with the app origin and strict new-app defaults.
    'test/e2e-app-access.ts',
    // Self-spawns its own node with the app, portfolio and company origins and the publish gate on.
    'test/e2e-page-access.ts',
    // Self-spawns its own node with the publish gate on: a consent to everyone meets the same gate.
    'test/e2e-consent-publish-gate.ts',
    // Self-spawns its own node with the publish gate on, port 28496: a workspace backup is not a way
    // round the write rules on a restore, the read rules on an export, or the credential mask.
    'test/e2e-workspace-transfer-gates.ts',
    // Self-spawns its own node with the publish gate on and anonymous mode, port 28497: what reaches
    // the public activity feed (a share that opens nothing, a task's private title) and what a
    // restore puts back.
    'test/e2e-public-feed-exposure.ts',
    // Self-spawns its own node with the publish gate on and anonymous mode, port 28482: a memory
    // publish request publishes only the content it was filed for, across a bin and a re-create.
    'test/e2e-publish-request-bin-takeover.ts',
    // Self-spawns its own node with the publish gate on and anonymous mode, port 28954: a skill or
    // cortex publish request publishes only the content it was filed for, across a delete, a
    // same-version redeploy and an install again.
    'test/e2e-publish-request-content-swap.ts',
    'test/e2e-app-grants.ts',
    'test/e2e-app-grants-tasks.ts',
    'test/e2e-app-members.ts',
    'test/e2e-extension-caller-app.ts',
    'test/e2e-extension-source-answer.ts',
    'test/e2e-members-only-payments.ts',
    'test/e2e-commerce-own-tools.ts',
    'test/e2e-app-tool-money-prices.ts',
    'test/e2e-app-dev-grant.ts',
    'test/e2e-app-roadmap.ts',
    'test/e2e-app-feedback.ts',
    // The CLI dispatch handlers run as themselves leave the decision to the route: a storage key under
    // `upload/` and a company change stored between a read and a write (security review portion 75).
    'test/e2e-cli-dispatch-route-decides.ts',
    'test/e2e-app-design-spec.ts',
    'test/e2e-app-structure.ts',
    'test/e2e-app-data-model.ts',
    'test/e2e-app-delete-sweep.ts',
    'test/e2e-owner-erasure-apps.ts',
    'test/e2e-security-txt.ts',
    'test/e2e-ai-settings-trail.ts',
    'test/e2e-app-silent.ts',
    // Self-spawns on suitePort(30300): a rollback through another author's app grant asks again at the
    // silent sign-in; the owner's own rollback stays silent (secaudit2026nov26).
    'test/e2e-app-silent-rollback.ts',
    // Self-spawns on suitePort(31300): an app's sign-in leaves the browser's session on the node in
    // place (F-231e46f9b2).
    'test/e2e-app-silent-session.ts',
    // Self-spawns with the app origin ON (28577): an app whose own address the operator switched off signs
    // a person in and opens its draft on the shared app host (security review portion 30).
    'test/e2e-app-shared-host.ts',
    // Self-spawns with the portfolio origin ON (28461): the owner's welcome page reads their memory only
    // when its writer may read memory or the owner allowed it (audit H-9).
    'test/e2e-portfolio-read-hold.ts',
    // Self-spawns with the app origin OFF on a fresh database: one owner first, then a second, which
    // is the moment every app moves into the isolated frame (audit A7-1).
    'test/e2e-app-frame.ts',
    // Self-spawns with the app-origin flag ON: it needs a real app-grant token to prove the
    // SSE change domains are scope-gated (an app must not learn what it has no scope for).
    'test/e2e-sse.ts',
    'test/e2e-apps-backup.ts',
    // A backup records who may open an app, and a restore keeps it while the owner may set it.
    'test/e2e-apps-backup-access.ts',
    'test/e2e-board-access.ts',
    'test/e2e-board-ttl.ts',
    // What one person puts on a board and what one read of it answers; who reads a board, who keeps it
    // and whom a new post is told to (security review portion 32).
    'test/e2e-board-bounds.ts',
    'test/e2e-board-readers.ts',
    // A record at visibility `workspace`, on every surface that writes one: who reads it and what is refused.
    'test/e2e-memory-workspace-visibility.ts',
    'test/e2e-calibrator.ts',
    'test/e2e-concurrency.ts',
    // Two requests at once on the money paths, on an own in-process node (28296) whose card handlers
    // are stand-ins: password lock, EXCHANGE delivery, UCP idempotency and completion, renewal.
    'test/e2e-money-path-races.ts',
    // Two writers of one record at once on the commerce books, the UCP checkout, the package sales
    // catalogue and the AI settings record, on an own in-process node (28473) with a stand-in platform.
    'test/e2e-atomic-money.ts',
    // Two writes of one permission record at the same moment, on an own in-process node (28419):
    // the first operation is held after its read while the second runs (atomic-write round, G2).
    'test/e2e-atomic-access.ts',
    // Two writers of one record at once on the workspace registry, the chat archive, the signing
    // indexes, crews, settings and content records, on an own in-process node (28563).
    'test/e2e-atomic-content-b.ts',
    // Starts a REAL OAuth provider on a fixed loopback port (agreed with the server env above) that
    // rotates its refresh token, so the concurrency assertions test the guard rather than a stub.
    'test/e2e-connections.ts',
    // Boots its own node on :28286 with its own SQLite file and answers Google, Microsoft, Mastodon,
    // LinkedIn, X and Bluesky inside the process: the mail providers address their upstreams with
    // module constants, so replacing globalThis.fetch is the only seam there is.
    'test/e2e-mail-connections.ts',
    // A connected SharePoint on its own node (:28285), Graph answered in process: browse, a file as
    // text and kept, uploads, folders and list rows, the token-free download and every refusal.
    'test/e2e-files-connections.ts',
    // The one-time notice to owners whose apps held connections:use beside a readable mailbox, the
    // owner's own door that adds connections:read-through to one grant, and the word surviving a
    // refresh until the owner takes it away. Reaches the runner's database to run the migration.
    'test/e2e-mail-read-consent.ts',
    // A node of its own on 28312 with real VAPID keys, an SMTP sink on 28313 and an HTTPS push
    // receiver: services/notifications/push.ts, services/personal-node/mailbox-notification.ts and both notification sweeps are
    // dead code on the shared server, which pins the VAPID pair empty. Lane 0, two fixed ports.
    'test/e2e-mailbox-push.ts',
    // The three publish recipes and five metrics readers against the same fake upstreams, on an
    // own in-process node (28317): Mastodon's transcode poll, YouTube's resumable chunks, Bluesky.
    'test/e2e-publish-upstreams.ts',
    // Facebook Page, Instagram, Reddit, X articles and threads, and the replies reader on every
    // network, against fake upstreams on an own in-process node (28327). Not in the guard tier.
    'test/e2e-connections-social.ts',
    // What a delegation gives, a post whose answer was lost, whose answer finishes a round, risk marks on
    // outside words, the attachment key rule and the operator's switch: own in-process node (28329).
    'test/e2e-connections-guards.ts',
    // A post held for the owner of a connected account: read, published or refused by the person or an
    // agent of theirs, and by nobody else. Own in-process node (28331).
    'test/e2e-connections-waiting.ts',
    'test/e2e-disputes.ts',
    // The operator's list of disputes that wait for a ruling, and a ruling over MCP.
    'test/e2e-disputes-operator.ts',
    // The parties of a dispute over REST, MCP and CLI: a person and their agent's work, offers by number, pages (2026-12-23).
    'test/e2e-disputes-rules.ts',
    // A work item's input and a delivery's output are JSON objects on every REST route; an old row
    // with a string input still reads back, and the work-to-task bridge makes one field of it.
    'test/e2e-work-object.ts',
    // A person accepts, declines, starts, delivers and rates in person for their own agent's work.
    'test/e2e-work-owner-acts.ts',
    // Self-spawns its own server with AIMEAT_EMAIL_CONFIRMATION_REQUIRED=true (the shared server keeps
    // it OFF) to exercise the login email-gate + /v1/ghii/login/attach-email recovery flow. No SMTP needed.
    'test/e2e-login-attach-email.ts',
    // An optional email at sign-up without the gate (2026-11-28): the verification it starts, sign-in
    // before the code, the refusals that make no account, and the served dialog's field and words.
    'test/e2e-signup-optional-email.ts',
    // The operator's sign-in policy (required two-step sign-in, password sign-in off) on a node of its
    // own (28455): the suite changes both settings on the running node.
    'test/e2e-sign-in-policy.ts',
    'test/e2e-extensions.ts',
    'test/e2e-ext-paywall.ts',
    // A public extension action answers a caller without an account, read-only (Comicland v3 A-7).
    'test/e2e-ext-visitor-actions.ts',
    // An action marked `decision: person`: an agent's call waits for the person's one-press approval,
    // no app tool binds it, a schedule is refused (incident mwqdmtk8).
    'test/e2e-ext-person-decision.ts',
    // The operator's limits on extension load, set from the admin config: each refusal names its
    // setting, and the designed use keeps working under it (secaudit2026oct22, round 7).
    'test/e2e-ext-operator-limits.ts',
    // limits.timeout_ms ends an action inside one long engine call, and the node answers others meanwhile.
    'test/e2e-ext-time-limit.ts',
    // Subscriptions to an extension's plans and the card page route's refusals (Comicland v3 A-5, A-4).
    'test/e2e-subscriptions.ts',
    // AI provenance written into an exported file, as a marked copy (Comicland v3 A-8).
    'test/e2e-provenance-embed.ts',
    'test/e2e-ext-files.ts',
    // An extension's own space in a person's memory, and what the person allows it to read (ctx.person).
    'test/e2e-ext-person-space.ts',
    // An extension reads files and publishes packages with the calling app's or agent's permissions.
    'test/e2e-ext-caller-scopes.ts',
    // ctx.workspace: an extension acting on its CALLER's organism workspace, as the caller, through
    // the same functions the MCP tools run. One happy path and seven refusals, each a door.
    'test/e2e-extension-workspace.ts',
    // Its batch: 500 records published in one action and removed in one, under the default limits.
    'test/e2e-extension-workspace-batch.ts',
    // Its structure calls: createWorkspace and addSpace as the caller (manifest workspace.structure).
    'test/e2e-extension-workspace-create.ts',
    // Its row calls: a row space that names the extension, on a call and on a schedule, and the
    // hosts a manifest names as the only ones ctx.fetch reaches (aimeat-soc core).
    'test/e2e-extension-rows.ts',
    // The owner's "read as installer" choice reaches the unattended row reads (F-c96b4c4bc2).
    'test/e2e-extension-rows-installer-reader.ts',
    // An extension run an agent starts with nobody present (its schedule) reads as that agent, as its
    // direct call does (coherence review C2).
    'test/e2e-extension-unattended-acts-for.ts',
    // ctx.calendar: the calendar library's computation as host calls, the only way a sandbox with
    // no time-zone data expands a recurrence or converts a zone.
    'test/e2e-extension-calendar.ts',
    // ctx.fetch with gunzip, under the ceiling a manifest declares (limits.fetch_max_mb): a 6 MB
    // guide read whole, the 4 MB default and a gzip bomb refused by name, a bad limit refused at install.
    'test/e2e-extension-fetch-gunzip.ts',
    // ctx.fetch with responseType: 'base64': a binary map file read byte for byte, an unknown
    // responseType refused by name, the ceiling the same as for text.
    'test/e2e-extension-fetch-base64.ts',
    // The same capability on the road that did not have it: an extension on a clock, writing bytes
    // into the INSTALLER's namespace so a scheduled producer and a hand-run one land at one address.
    'test/e2e-scheduled-ext-files.ts',
    // The presigned ZIP route writes an extension as every install route does (schedules registered
    // on activate and replaced on an update), and ?full=true answers a manifest that installs again.
    'test/e2e-extension-zip-lifecycle.ts',
    // An update that removes the operator's grant to email any address asks the operators or warns the
    // operator who updated, on PUT, MCP and the ZIP route (2026-12-29).
    'test/e2e-extension-email-grant-update.ts',
    // TARGET-063 slice 1 end to end: a package produced by a run with nobody present, read by a
    // program with no session, and read back by an agent that is never told the columns.
    'test/e2e-datapackage-slice1.ts',
    // The OData v4 feed: the three documents a native connector fetches, the query subset, and
    // above all the refusals — an ignored query option returns the wrong rows and looks like data.
    'test/e2e-datapackage-odata.ts',
    // A scheduled package is promised in its schedule's own time zone, not in the server's.
    'test/e2e-datapackage-schedule-zone.ts',
    // The gates the August 2026 audit added around extensions: what a manifest may declare,
    // and who may read an action's source. Each test names the thing that used to be possible.
    'test/e2e-ext-hardening.ts',
    // Two owners, two MCP sessions, and owner B trying every door that was open until
    // 2026-08-11. Every one of those gates passed the existing suites on its first run, which is
    // the finding rather than the reassurance: nothing had ever asked.
    'test/e2e-mcp-cross-owner.ts',
    // The organism namespace rule, which lived in an Express middleware the MCP write path could
    // not call — so the consent layer, the meta.* admin rule and the member.* self-write rule held
    // on the browser and not on the agent.
    'test/e2e-mcp-organism-namespace.ts',
    // Which of its members' agents an organism admits: the refusal on REST, MCP and the key namespace,
    // who may change the list and the setting, and the member list naming only the admitted.
    'test/e2e-organism-agent-access.ts',
    'test/e2e-cross-owner-roster.ts',       // the member list names the agents that may write past an app's rules
    // The MCP task lifecycle, which nothing exercised — which is why five differences from the REST
    // routes survived every green run.
    'test/e2e-mcp-agent-tasks.ts',
    'test/e2e-mcp-crew.ts',
    // Running a schedule NOW from the surface that creates them. Creating a 07:00 job over MCP has
    // always worked; proving it works could only be done over HTTP, so nobody did.
    'test/e2e-mcp-schedule-trigger.ts',
    // Where an agent's HOST manages it: a sibling may report the address (that is the whole point),
    // and the scheme check, because the stored value becomes a link in the owner's own session.
    'test/e2e-agent-console-url.ts',
    // Deleting an agent has to end its sessions. Nothing asked until this suite, and the answer was
    // no: the record went and every 90-day credential it held kept authenticating.
    'test/e2e-agent-token-revocation.ts',
    // A fleet concierge ending the agents it created, and the three conditions that let it — each
    // one proven load-bearing on its own, because two of them are individually far too wide.
    'test/e2e-agent-delete-by-sibling.ts',
    // Agent v2: the key-and-card identity and the one button it exists to make work. Opens a REAL
    // tunnel socket, because the whole point of the enrolment path is that the daemon is ALREADY
    // connected — a mock would prove the handler and not the thing. Carries the cross-owner,
    // scope-escalation, replay, forged-card and grant-reuse refusals.
    'test/e2e-agent-v2.ts',
    // The owner's connectors as named, remembered machines: listed, renamed and forgotten, a proposal
    // that names one, and an agent that waits for the machine it was ordered to. Opens real tunnels.
    'test/e2e-agent-connectors.ts',
    // Removing a computer ends the keys of its agents, for the owner, for an agent and over MCP.
    'test/e2e-connector-remove.ts',
    // Whether a crew runtime runs an agent: the list, the Crew tab's read and the crew calls, on a
    // computer that says crew_def, one that says nothing, and none. Opens real tunnels.
    'test/e2e-crew-runtime.ts',
    // An agent's model choice written through a memory path passes the crew route's check (2026-12-23).
    'test/e2e-crew-model-write-check.ts',
    // A move ends the agent's open MCP stream, and the key the connector made connects again
    // (coherence C4). Opens real tunnels.
    'test/e2e-agent-connector-move-stream.ts',
    // A move, a migration, a rekey, a device takeover and the end of an approval end the old holder's
    // credentials, published card and delivery targets; the new holder works at once. Opens real tunnels.
    'test/e2e-agent-holder-change.ts',
    'test/e2e-agent-key-change.ts',
    // A rekey or a migration ends the delivery targets the old credential registered and keeps the
    // owner's and the other agents'; the new holder's target works at once. Opens a real tunnel.
    'test/e2e-agent-push-registrant.ts',
    'test/e2e-agent-import-trust.ts',      // an imported agent starts with a trust score of at most 50
    'test/e2e-agent-propose-mcp.ts',       // an agent proposed over MCP: refused to the agent and another owner, created by the owner's approval
    'test/e2e-proposal-def-check.ts',      // a proposed definition checked by a connected crew runtime: refused in its words, or marked unchecked
    'test/e2e-proposal-scope-check.ts',    // a proposed agent's permissions counted by the connected crew runtime's crew.menu, or marked uncounted
    // The programs a computer may start for its agents: reported by each agent, asked of the owner,
    // allowed and stopped on REST and MCP, and the decision delivered over the tunnel. Opens real tunnels.
    'test/e2e-connector-programs.ts',
    // What an agent's work is tied to: the apps whose data map names it, the workspace its finished
    // work is shared with, the first run a new agent gets, and the build instructions about one agent.
    'test/e2e-agent-ties.ts',
    // The account's overview (GET /v1/overview, aimeat_overview): every lane, an agent's writes into
    // a workspace and its line, focus and limit, and the refusals (another owner, no agent:read, no
    // organism:read for workspace names).
    'test/e2e-overview.ts',
    // What waits for the person (GET /v1/home/waiting, aimeat_home_waiting): every kind at zero on a
    // fresh account, the items with their links after another owner writes and invites, approving
    // through the item's own link, the limit, and the refusals (another owner, no credential, no
    // memory:read, the kinds an agent's words do not cover).
    'test/e2e-home-waiting.ts',
    // Agent v2 V2: the two primitives (discover + invoke) and, as much of the suite as the feature
    // itself, the proof that the old door is unchanged — the same call refused by scope directly is
    // refused through invoke, and nothing reachable before stopped being reachable.
    'test/e2e-agent-v2-primitives.ts',
    // A REST route as a node capability: found with discover, run with invoke, and every call made
    // twice (REST and invoke) so the pair must give the same status and code, for the owner-only route,
    // the missing permission word, another owner's agent and a body the route does not take.
    'test/e2e-invoke-routes.ts',
    // A chat reads a library's guide through invoke, every call with its arguments, and a guess at the
    // library's file or a /v1/libs path is answered with the capability that returns the guide.
    'test/e2e-chat-library-calls.ts',
    // Agent v2 V4: the turn between two principals, and the delivery target that reaches one
    // which is not connected. Starts a REAL loopback listener and reads what actually left the
    // node: the envelope, the echoed token, the Authorization header. Half the suite asserts
    // that the five message kinds which already existed answer exactly what they answered.
    'test/e2e-agent-v2-messaging.ts',
    // Agent v2 V5: the task handle, in MCP's task shape. Reads every A2A state off a real task,
    // including the three recovered from what sits beside the status, and RUNS the race the
    // conditional update exists for: a worker completing while the caller cancels.
    'test/e2e-agent-v2-tasks.ts',
    // Who reads an agent's work: v2 turns by party and permission word, a delivery target by its id
    // over A2A; and a stopped agent's own reads of its waiting work.
    'test/e2e-agent-work-reads.ts',
    // The REST routes that asked no scope word until 4.0.0, on a 3.x node: a call without the word
    // is allowed, carries the Deprecation headers and is counted per word; an agent's own record needs
    // no word (auth/rest-scope-gate.ts). The 4.0.0 refusal is in test/unit/rest-scope-gates.test.ts.
    'test/e2e-rest-scope-gates.ts',
    // Agent v2 V6a: this node's agents answering A2A. Speaks real JSON-RPC at the real door,
    // and asserts the crossings rather than the round trips — work made over A2A is in the V5
    // roster, work made over REST reads over A2A. Also measures the per-method scope gate the
    // route-scope exemption for this door promises.
    'test/e2e-agent-v2-a2a.ts',
    // The A2A task reads ask task:read and the classic task rule, and a task's history holds the
    // turns the caller may read (decision of 2026-12-16).
    'test/e2e-a2a-task-reads.ts',
    // The A2A methods that answer a task ask the task rules: message/send with a taskId, a task
    // stream after its credential ends, a stopped agent's own history (security review portion 21).
    'test/e2e-a2a-task-fence.ts',
    // An agent reads its owner's group DM copies with messages:read-as-owner, a sibling reads a task's
    // detail by the list's rule, and a stopped agent's DM inbox holds what arrived while it was stopped.
    'test/e2e-agent-reads-decided.ts',
    // Agent v2 V6b: an AIMEAT agent presented to a code editor over ACP. The editor in the
    // suite is the SDK's own client on the other end of an in-memory stream pair, so what is
    // expected of our side is decided by the protocol rather than by us; everything below
    // session/prompt is the real node and a real task settled by a real worker.
    'test/e2e-agent-v2-acp.ts',
    // Agent v2 V6d: a front end watching an agent work, over AG-UI. Reads the event STREAM and
    // drives the task from the other side while it is open, because a test that waited for the
    // response to finish would pass on a door that sent everything at the end.
    'test/e2e-agent-v2-agui.ts',
    // Does an open page hear about work an agent does? 21 of the 31 writing tool files emitted no
    // SSE change domain at all, so the write landed and the screen stayed as it was.
    'test/e2e-mcp-sse-parity.ts',
    // Self-spawns its own node with AIMEAT_PACING_TOLL_DEFAULT set: the feature IS the node-wide
    // default, so it cannot be proven on the shared server.
    'test/e2e-pacing.ts',
    'test/e2e-test-money-guard.ts',
    'test/e2e-pacing-two-values.ts',
    'test/e2e-exchange.ts',
    'test/e2e-exchange-projection.ts',
    // Which copy of a need or an offering counts when another account stores one under the same id.
    'test/e2e-exchange-copies.ts',
    // Whose product a listing opens, the refund of a paid month, and an agent's daily limit on a contract.
    'test/e2e-exchange-contract-money.ts',
    // A contract from its acceptance to its end: what a new price ends, who hears it, a team's lead, open tasks.
    'test/e2e-exchange-contract-life.ts',
    // What a buyer paid for and what the seller owes: a signed price, a withdrawn table, an outside party, a task.
    'test/e2e-exchange-paid-rights.ts',
    // The market's limits and pages, the price a buyer read, grants, notices, and what a delisted offering shows.
    'test/e2e-exchange-market-bounds.ts',
    // The MCP half of EXCHANGE (act-on-exchange tools). It existed unregistered, so nothing was
    // guarding the metered app-tool call an MCP client makes — which is how a stale session token
    // silently broke every one of them.
    'test/e2e-exchange-mcp.ts',
    // The second rake: revenue a provider shares with third parties, out of their own cut.
    'test/e2e-beneficiary-split.ts',
    // Limits of a split, a payout at the wrong moment, a right from two apps, an erased beneficiary.
    'test/e2e-beneficiary-money-safety.ts',
    // The agent surface for the same thing: the REST routes shipped without one.
    'test/e2e-mcp-beneficiary.ts',
    // The operator's agent over MCP against the REST twins: the beneficiary approval's trail and
    // verifiedBy, and the operator's agent list row (portion 17).
    'test/e2e-mcp-operator-twins.ts',
    'test/e2e-extension-secrets.ts',
    // The refusal arms of the same doors: instance create/list/detail/PATCH/DELETE, the ext:
    // namespace cleanup a deleted instance takes with it, and the crud.ts lifecycle 404s.
    'test/e2e-extension-doors.ts',
    'test/e2e-iam-extension.ts',
    // The extension defineAppIam generates when the app id carries an owner: the three scripts,
    // the ladder, the empty arms, through aimeat_iam_define over MCP (its only door).
    'test/e2e-iam-generated-extension.ts',
    'test/e2e-upsert.ts',
    'test/e2e-federation.ts',
    // A peer lists only its own providers' actions in a catalogue sync, and a peer key is an Ed25519
    // public key at registration, update, key exchange and introduction (audit 2026-11 M130, L056).
    'test/e2e-federation-peer-proofs.ts',
    // Cross-federation "genesis": peering CRUD, signed catalogue ingest, the aggregated
    // cross-catalogue and its filters, cross-genesis memory read both ways, subscriptions and the
    // sync service. Boots its OWN in-process node on 28321 with its own SQLite file, and serves the
    // other federation on loopback — a genesis peer is a second federation, not a second node.
    'test/e2e-genesis-federation.ts',
    // What a genesis peer's catalogue and memory become here, and what goes to it: one hop, a maximum,
    // the home rule on both sides of a memory read, the off switch, the end of a peering (2026-12-23).
    'test/e2e-genesis-intake.ts',
    // What a linked node's actions, replicas, broadcasts, receipts and relayed requests become here,
    // and what the end of the link takes with it (2026-12-23).
    'test/e2e-federation-peer-intake.ts',
    // A server asks to join and the operator decides on REST, MCP and the CLI: both keys are shown before
    // a held server is replaced, and a removed one waits for the operator (2026-12-23).
    'test/e2e-federation-join-requests.ts',
    // Settlements, routing, cross-node templates and the four sync services. It boots TWO in-process
    // nodes on 28322-28323 (plus a fake peer on an ephemeral loopback port), so it needs neither the
    // runner's server nor its port, and it is the only suite that turns packageFederationEnabled on.
    'test/e2e-federation-settlements-sync.ts',
    // The two federated memory routes a HOME user drives, against a peer the suite serves itself on
    // loopback: the signed inventory request, the pulled record, and every refusal on both doors.
    'test/e2e-memory-federation-remote.ts',
    // The federated half: a session minted by POST /v1/ghii/login with name@otherNode, against a
    // home node the suite serves on loopback. pull, push-home, list-home, and what the login refuses.
    'test/e2e-federated-session.ts',
    'test/e2e-presence.ts',
    'test/e2e-federation-visiting.ts',
    'test/e2e-federation-contact-link.ts',
    // What an admitted member peer still may not do (replicate namespaces, broadcast sender, key
    // exchange roster, signed service summary, resolve), and the package repository doors' refusals.
    'test/e2e-federation-peer-limits.ts',
    'test/federation-support.ts',
    // The support link made from the settings at start: linked, refused for another key, waiting on an
    // invite made for another node, the buyer's switch-off kept over a restart, absent without settings.
    'test/federation-support-upstream.ts',
    'test/e2e-federation-policy.ts',
    'test/e2e-federation-relay-claim.ts',
    'test/e2e-federation-nodeinfo.ts',
    'test/e2e-federation-book.ts',
    'test/federation-mesh.ts',
    'test/federation-multinode.ts',
    'test/federation-messages.ts',
    'test/e2e-memory-full.ts',
    // ?count=true&newest=true: the newest change beside the count, which the live library's keyPrefix reads.
    'test/e2e-memory-count-newest.ts',
    // The batch and per-key memory doors the happy paths never reach: the ?agent refusal arms on
    // bulk/export/import/bulk-delete, discover and copy, TTL expiry on read, the anonymous
    // namespace refusals, the 413 and 422 arms, the CORS inheritance ladder and the bin listing.
    'test/e2e-memory-doors.ts',
    // The side doors answer what the main doors answer: bulk-delete and the bin routes ask the bin's
    // per-key rules, and an owner_scope PUT or PATCH neither relabels nor echoes a record the caller
    // reads as absent (secaudit2026oct26, round 8).
    'test/e2e-memory-door-parity.ts',
    // A service that lists a key prefix across the node takes only its own namespace: beneficiary
    // splits, metered contracts and grants, the operator's money platform fees (secaudit2026oct26).
    'test/e2e-service-namespace-lists.ts',
    // The welcome page's switch written through a memory door asks the publish gate as
    // PUT /v1/portfolio/config does (secaudit2026oct26).
    'test/e2e-portfolio-memory-gate.ts',
    // The memory bin answers to the write path's rules: a crew site list, the welcome page switch and a
    // workspace workflow's record (review in portions, unit M1).
    'test/e2e-memory-bin-rules.ts',
    // `?agent=` on PUT, DELETE and restore of /v1/memory/:key: the owner changes one named agent's
    // record, never their own record of the same key (security review portion 30).
    'test/e2e-memory-agent-target.ts',
    // Stored file uploads keep their ceilings under load: parallel chunks, the chunk index and a raw
    // body over the per-file ceiling (review in portions, unit M2).
    'test/e2e-storage-upload-limits.ts',
    // An agent replaces its owner's file under the owner's name only with storage:write-as-owner, on
    // the node MCP, POST /v1/storage and the CLI handler; another owner's agent cannot.
    'test/e2e-storage-write-as-owner.ts',
    // A memory copy of the welcome page's switch and a public member list ask the publish gate, and
    // a create with a public member list meets the label's cap (unit review 2026-12-10).
    'test/e2e-publish-gate-copy-roster.ts',
    // A held workspace publish publishes the draft that was approved, and a batch checks each record
    // against its own lock and names the draft's author to the content risk read (unit review 2026-12-10).
    'test/e2e-publish-approval-binding.ts',
    // Where a mail refinery reads and files mail waits for the owner when an app or an agent that may
    // not run it changes it (secaudit2026oct26).
    'test/e2e-refinery-definition-ask.ts',
    // Who sees the hands on a key, and who reads a task's title in the event record (secaudit 2026-10, v88, v89).
    'test/e2e-memory-hands-readers.ts',
    'test/e2e-account-events-readers.ts',
    'test/e2e-memory-batch-provenance.ts',
    // AI provenance on the content surfaces (aiprov workstream E, 2026-10-08): memory, workspace
    // shares, the Design Book, knowledge, skills, site passages and comments.
    'test/e2e-ai-provenance-content.ts',
    // The workspace read at production size (2026-10-09): 800 agent-written records and 2000 app
    // rows, timed. A per-record cost passes every functional suite and only shows at this size.
    'test/e2e-workspace-read-scale.ts',
    // HTML pages in workspaces (2026-10-16): a page in a strict space, its version window, sharing it
    // with its end date (REST and the MCP tool), the page host's holder, page and files and every
    // refusal, a member's frame and an outsider's 404, and a shared Markdown page's pictures.
    'test/e2e-html-pages.ts',
    // The AI label of what a workspace share serves (2026-10-16): decided as public on an open share,
    // in the share's reads, the member read, the page host and the compliance counts; not public
    // behind a password.
    'test/e2e-ai-label-shares.ts',
    // The reads whose answer depends on how much a node holds, past each old window (QA audit W31,
    // 2026-10-16): the workspace export, the money totals, the cross-owner listing, owners and agents.
    'test/e2e-production-size.ts',
    // The node backup of docs/operations/backup-and-restore.md, taken and restored on a node of its
    // own (QA audit P6-06): SQLite's online backup and the stopped copy, or pg_dump and pg_restore.
    'test/e2e-backup-restore.ts',
    // The backup of the whole server: made, downloaded, put back by a node that restarts itself, and
    // carried to a new machine from the command line (services/node-backup/).
    'test/e2e-node-backup.ts',
    'test/e2e-node-backup-doors.ts',
    // A card sale settled on Stripe test mode (QA audit W30). Skipped, and counted as skipped, without
    // STRIPE_TEST_SECRET_KEY; the nightly job stripe-testmode passes the repository secret.
    'test/e2e-stripe-testmode.ts',
    // Work and settlement between two real nodes, with no stand-in on either end (QA audit W30):
    // settlement lands, cross-node work is refused honestly, and the three outbound senders are
    // accepted by a real receiver.
    'test/e2e-federation-two-real-nodes.ts',
    // A federated sign-in in which the password stays at home, between two real nodes: the home node
    // signs an attestation for the visited node alone, the visited node takes it once, and the
    // password relay is closed with a peer on 4.7.0 or newer (decision 2026-12-13, P5).
    'test/e2e-federated-sign-in-at-home.ts',
    'test/e2e-federation-network.ts',
    // A person of another node gets a member account here through their home, and its erasure,
    // closing and opening follow the home's notices (federation phase 2, P1 and P2).
    'test/e2e-federation-member-account.ts',
    // A person's AI on their home node works in an organism on another node through a forwarded tool
    // call (federation phase 3, plan doc-mxm3wlczgwvg).
    'test/e2e-federation-member-act.ts',
    // Federation phases 1 to 3 as one journey between three real nodes, each its own process and
    // database: network, member account, forwarded calls, the hub's view, erasure and withdrawal.
    'test/e2e-federation-journey.ts',
    // Two hubs running networks of one id and two members of both: the hub's key in the code, a
    // membership named by its hub, fresh revocations, and a link two networks make (federation
    // phase 4, findings L1 to L4).
    'test/e2e-federation-network-hubs.ts',
    // A person moves their home between four real nodes, each its own process (federation phase 4, 4.2).
    'test/e2e-federation-home-move.ts',
    // A person moves their home with their move key, the old home stopped (federation phase 4, 4.3).
    'test/e2e-federation-key-move.ts',
    // Two networks trust each other through a network agreement, five real nodes (federation phase 4, 4.4).
    'test/e2e-federation-network-agreement.ts',
    // One network handed over to its partner, four real nodes (federation phase 4, 4.5).
    'test/e2e-federation-network-handover.ts',
    // The choices of the person who runs a network: a handover that asks first, a removal that names the networks, a
    // withdrawal that lasts, and rules published by the digest of their preview, four real nodes (portion 47).
    'test/e2e-federation-network-choices.ts',
    'test/e2e-federation-hub-message.ts',
    // A message between members of two networks under an agreement, through both hubs, six real nodes (federation phase 5.2).
    'test/e2e-federation-hub-message-across.ts',
    'test/e2e-federation-work-across.ts',
    'test/e2e-federation-work-settle.ts',
    'test/e2e-federation-anchors.ts',
    // All use across servers: capabilities, offerings and paced app tools through the home (federation phase A).
    'test/e2e-federation-use-across.ts',
    'test/e2e-federation-own-nodes.ts',
    'test/e2e-federation-network-reach.ts',
    'test/e2e-federation-outsiders.ts',
    'test/e2e-federation-calls-only-relay.ts',
    'test/e2e-federation-publications.ts',
    // What the holders of a publication's credentials can take from its publisher, and which notices
    // reach a follower: a long stream, the ML-DSA-65 key, revocations, replays, erasures (2026-12-23).
    'test/e2e-federation-publication-holders.ts',
    // An operator joins another node: signed with the node key, naming its target, at the tier chosen.
    'test/e2e-federation-join.ts',
    // A direct-message attachment crosses to another node, and to another person on one node, as the
    // file that was sent and as nothing else (secaudit 2026-10 wave 3, v81 and v82).
    'test/e2e-federation-dm-attachment-grant.ts',
    // The post-quantum half between two real nodes: each publishes its ML-DSA-65 key, a real heartbeat
    // pins the sender's key, and after that a request without that signature, or with another key's,
    // is refused (2026-12-03).
    'test/e2e-pqc-federation.ts',
    // A v2 agent's token exchange with the post-quantum half: Ed25519 alone works until the agent's
    // ML-DSA-65 key is pinned, and after that it is refused, as is another key's (2026-12-03).
    'test/e2e-pqc-agent-keys.ts',
    // A mark on one direct message, on one node and across two real ones: the designed uses, the
    // agent's wake-up, and the refusals, a forged mark from a peer among them (2026-10-26).
    'test/e2e-message-reactions.ts',
    // A linked peer lists or writes a person's records here only with that person's sign-in consent,
    // and list-home, push-home and list-remote keep working, on two real nodes (secaudit 2026-10
    // wave 3, v70 and v71).
    'test/e2e-federation-peer-consent.ts',
    // What a linked or introducing node can do here, bounded: one settlement credit per tracking code,
    // one peer lookup per unknown identity, no acting for a deactivated account, invites bound to a
    // node, bounded introductions, no peer under the own node id, replicas on this node's clock
    // (secaudit2026oct26).
    'test/e2e-federation-peer-bounds.ts',
    // The remote MCP proxy: attach against a real upstream MCP server this suite starts
    // itself, the tool cache, calling, the cross-owner 404 and the scope split. Here and
    // not only in the unit suites because those run on SQLite alone, and this is what
    // EXECUTES the Postgres half of the store.
    'test/e2e-mcp-proxy.ts',
    'test/e2e-mcp-proxy-update.ts',         // an agent holding mcp:manage switches a server off over MCP and the next call is refused
    'test/e2e-mcp-proxy-flatten-chain.ts',  // a flattened tool answers through the node's tool chain, its refusal with the next step (coherence C3)
    'test/e2e-hello-mcp.ts',
    'test/e2e-device-token-grace.ts',
    'test/e2e-agent-reapproval.ts',
    // The OpenHands and Dify enrolment scripts keep the agent's key and prove a reconnect is the
    // agent coming back, so the owner sees no takeover warning for a return they set up themselves.
    'test/e2e-device-return-clients.ts',
    // The account doors nothing drove: the GHII register/login validators, and the whole agent
    // lifecycle surface (export, import, rekey, port, scopes, federate, delete, CORS) plus both
    // registration doors. Most of its assertions are refusals.
    'test/e2e-account-doors.ts',
    // What the agent ASKED FOR reaching the person who approves it — and not reaching the
    // unauthenticated door, and not rewriting a grant already made.
    'test/e2e-device-auth-requested-scopes.ts',
    // A refusal of an agent is kept: on the owner's agent list, on its open tasks, for the agent
    // itself, closed by the grant and removed with the agent.
    'test/e2e-agent-refusals.ts',
    // An agent's refusal hands its person one address; Allow there works in the same conversation.
    'test/e2e-agent-permission-ask.ts',
    // A person's contexts reach every AI they connect that can read memory, and nobody else's.
    'test/e2e-context-index.ts',
    // A context's earlier versions are kept and restorable, and a machine check says what no longer stands.
    'test/e2e-context-trust.ts',
    // A partial write from an AI changes only what it names, on every data shape, and breaks nothing.
    'test/e2e-memory-patch-mcp.ts',
    'test/e2e-agent-health.ts',
    'test/e2e-open-items.ts',
    // The header's reads in one answer, each the answer of its own route.
    'test/e2e-shell.ts',
    'test/e2e-app-access-code.ts',
    'test/e2e-onboarding-funnel.ts',
    'test/e2e-remake-funnel.ts',
    'test/e2e-remake-home.ts',
    // The seven stages of the person's path, and their own words written by their AI.
    'test/e2e-home-journey.ts',
    // A new account's welcome, open until an AI of the person acknowledges it.
    'test/e2e-home-welcome.ts',
    // The agent the MCP consent page makes saves as the person and says how a text was made.
    'test/e2e-chat-connector-scopes.ts',
    // Refused saving as the person or saying how a text was made: the one-press allow address, then the same call works.
    'test/e2e-allow-as-you-words.ts',
    // The organism starting shapes on REST and MCP, and the project template through the workspace route.
    'test/e2e-organism-shapes.ts',
    // A package's "what you get" sheet, its questions for an installer, and its agents as proposals.
    'test/e2e-package-sheet.ts',
    'test/e2e-agent-purchase-limit.ts',
    // One operator check on REST and MCP, and the operator trail (secaudit 2026-10, C2).
    'test/e2e-operator-override.ts',
    // The operator trail on the identity and scheduler routes (secaudit2026oct22).
    'test/e2e-admin-operator-trail.ts',
    // Every other act on the admin routes is in the trail, and a wrong schedule change or setting is refused before the write (security review portion 45).
    'test/e2e-admin-acts-recorded.ts',
    // GET /v1/admin/backup: the classification reader for the operator's agent, and the export trail.
    'test/e2e-admin-backup-reader.ts',
    // POST /v1/admin/restore: the operator trail in each person's feed and the clearance bound for the operator's agent (secaudit2026oct26).
    'test/e2e-admin-restore-trail.ts',
    // What bounds the operator's own acts: a restore by their agent, the erase of an account, their own profile, the public pages (security review portion 45).
    'test/e2e-operator-bounds.ts',
    // What an operator does with a person's public profile: its content is cleared, its row stays while the account exists (security review, item 45.1).
    'test/e2e-operator-profile.ts',
    // The realtime upgrade on a node set to signed-in content access admits its own accounts only.
    'test/e2e-realtime-signed-in-only.ts',
    // A room its creator opened to visitors admits a connection with no credential, and nothing else does.
    'test/e2e-realtime-visitor-rooms.ts',
    // The fields of a room, who closes it and sees its peers, the account behind it, and what an open
    // stream hears after a right is taken away (security review portion 32).
    'test/e2e-realtime-room-rules.ts',
    // The account beside a participant's chosen name, and removing a participant (security review, items 32.3 and 32.4).
    'test/e2e-realtime-participants.ts',
    // A live event stream ends when the credential that opened it is revoked.
    'test/e2e-sse-revocation.ts',
    'test/e2e-app-format-md.ts',
    // The account's own record, and the mount-order collision that made its window unreadable.
    'test/e2e-account-events.ts',
    'test/e2e-operator-welcome.ts',
    'test/e2e-registration-invites.ts',
    'test/e2e-login-by-email.ts',
    // A code key's first sign-in replaces the key whichever way in, and a key acts only on its own
    // account (secaudit2026nov08 round 14).
    'test/e2e-code-key-first-sign-in.ts',
    'test/e2e-owner-usage.ts',
    'test/e2e-owner-home.ts',
    // One export, every section of it: the Article 15 and 20 door read against fixtures built first.
    'test/e2e-owner-export.ts',
    // The export's records beyond memory: threads, companies, bookkeeping, outbound mail, agent tasks.
    'test/e2e-owner-export-records.ts',
    // The setup wizard and the verification doors: spawns nodes of its own on 28320
    // (E2E_SETUP_SECOND_PORT). Lane 0 in the coverage runner.
    'test/e2e-setup-and-verification.ts',
    // A node whose port is taken exits and says why, instead of announcing a start (own port 28433).
    'test/e2e-boot-port-in-use.ts',
    // The moderation appeal end to end: the four target arms, the queue, the review, every refusal.
    'test/e2e-appeals.ts',
    // BR-04: deactivation ends every credential family, now; each assertion is a refusal.
    'test/e2e-owner-deactivation.ts',
    // BR-04 again, on the two email doors: they used to re-key the owner and THEN refuse. Runs its
    // own node with a real SMTP sink, because the secret these paths turn on arrives only by mail.
    'test/e2e-magic-link-refusal.ts',
    // The emailed link returns to the place it was asked from: a path, or one of the node's own app
    // origins, and a foreign address lands on the front page. Own node on 28030 with a real SMTP
    // sink and app origins on.
    'test/e2e-magic-link-return.ts',
    // The email service, which no other suite executes: every .env.test.* leaves AIMEAT_SMTP_HOST
    // unset. Runs its own node on 28294 with a real SMTP sink and drives all eight send methods.
    'test/e2e-email-delivery.ts',
    // The node's own mail through Microsoft Graph as one mailbox: own node on 28303 with no SMTP,
    // a fake Entra ID and a fake Graph; the token, its renewal, and a 403 told apart from a refused credential.
    'test/e2e-email-graph.ts',
    // The password reset takes a username, the full identity or the verified email, as the sign-in
    // does. Own node on 28614 with a real SMTP sink, so "no mail went out" is measured.
    'test/e2e-password-reset-email.ts',
    // An emailed invitation is accepted with a code to the invited address, not a password. Own node
    // on 28636 with a real SMTP sink, because the code arrives only by mail.
    'test/e2e-invite-code.ts',
    // How many code mails, wrong codes and notices an invitation may cause, and to whom. Own node on 28638
    // with a real SMTP sink, because the mails are what is counted.
    'test/e2e-invitation-limits.ts',
    // What a mail to a customer keeps: the unsubscribe, the invoice permission, the reply address and the
    // tracking image. Own node on 28640 with a real SMTP sink, because the mail that arrives is checked.
    'test/e2e-customer-mail-rules.ts',
    // BR-04: SAML organisation sign-in over live HTTP — doors, discovery, invite/disable refusals.
    'test/e2e-saml-login.ts',
    // BR-04: SCIM provisioning — the directory's lifecycle, and every isolation boundary as a refusal.
    'test/e2e-scim-users.ts',
    'test/e2e-ai-jobs.ts',
    // Two processes of one node on one database: a queued AI job runs once, a sweep runs once per
    // round, and a killed process's jobs are taken over after its lease runs out (codebase analysis
    // 2026-11-03, HA 2.5-2.7). Own nodes on 28861 and 28862, the provider stub on 28863.
    'test/e2e-two-process-leases.ts',
    // Replacing the data key: one node started with one key, with a second key current, and with the
    // first key removed, over one database; the re-encrypt job over REST and MCP (codebase analysis
    // 2026-11-03, decision 4a of 2026-11-05). Own node on 29620.
    'test/e2e-key-reencrypt.ts',
    // One process per node, the default: a process of a new name (a container with a new hostname)
    // takes the previous process's @activate run and queued AI jobs at once (codebase analysis
    // 2026-11-03, decision 6a of 2026-11-05). Own nodes on 28871 and 28872, the provider stub on 28873.
    'test/e2e-single-process-lease.ts',
    // What a model may be handed of the owner's data, by whom (secaudit 2026-10, r49, v74, v75). Own node on 28963.
    'test/e2e-ai-input-reach.ts',
    // What ai:use alone lets an app and an agent read and replace: stored files, a picture's key, a job's
    // result key, a stored job, the agent's cap (security review portion 33). Own node on block 30100.
    'test/e2e-ai-use-reach.ts',
    // A scheduled AI job reads what its maker may read, and a schedule stored before that rule keeps
    // reading as before until it is changed (secaudit 2026-10 wave 3, r49). In-process node on block 31700.
    'test/e2e-schedule-ai-input-reach.ts',
    // A sibling's new instruction to another agent's ai schedule waits for the owner's one press when the
    // schedule reads with more reach than the editor has (secaudit2026oct26). In-process node on block 31900.
    'test/e2e-schedule-sibling-instruction.ts',
    // An edit of a schedule is read and checked as a new one is, for its owner, an agent over MCP and the operator
    // (security review portion 40).
    'test/e2e-schedule-edit-checks.ts',
    // A group message attachment is delivered as the version that was sent or not at all (secaudit
    // 2026-10 wave 3, v82). In-process node on block 31800.
    'test/e2e-group-attachment-version.ts',
    // The AI paths BEHIND the gate. Spawns its own node on 28314 with a scriptable OpenAI-compatible
    // provider on 28315, because every other AI suite stops at the door for want of one.
    'test/e2e-ai-provider-stub.ts',
    // AI functions, phase 1: a versioned prompt with input and output schemas, run as its caller on
    // the caller's AI. Its own node on 28456 and the provider stub on 28457.
    'test/e2e-ai-functions.ts',
    // AI functions, phase 2: a workflow step, a workflow or extension body, the lock and the update
    // plan, ctx.ai.fn and a schedule. Its own node on 28470 and the provider stub on 28471.
    'test/e2e-ai-functions-compose.ts',
    // AI functions, phase 3: payers, the openness levels, the floor, grants and bindings, the quota and
    // running in the owner's name. Its own node on 28474 and the provider stub on 28475.
    'test/e2e-ai-functions-share.ts',
    // AI functions, phase 4: the data map declared and computed, the findings, the outside-content
    // check, breaking changes and the AI Act mark. Its own node on 28476 and the provider stub on 28480.
    'test/e2e-ai-functions-guard.ts',
    // AI functions, phase 5: the node's function pack, the `function` package component, the operator's
    // review of node-wide sharing and a vouch. Its own node on 28485 and the provider stub on 28490.
    'test/e2e-ai-functions-pack.ts',
    // AI functions, phase 5: a function sold per run on the EXCHANGE, the contract drawn and given back.
    // Its own node on 28001 and the provider stub on 28002.
    'test/e2e-ai-functions-sale.ts',
    // AI functions, phase 5: a function on another node, run there through the attached peer. Two nodes
    // booted in process on 28003 and 28004, and the provider stub on 28005.
    'test/e2e-ai-functions-federation.ts',
    // The decision provider (TARGET-080): its own node on 28436 and a TypeSafe stand-in on an
    // ephemeral port, so what the scrubber let out is read from the bytes that arrived.
    'test/e2e-ai-decide.ts',
    'test/e2e-ai-decide-answers.ts',           // an answer that lacks something: no certainty holds at ask, an unusable one is metered
    'test/e2e-ai-decide-apps.ts',              // what an app names before it is served: an outside app its data map, a hosted app memory:read
    'test/e2e-ai-decide-decline.ts',           // a rule proposal declined: refused to the agent and another owner, no rule after it
    'test/e2e-ai-decide-register.ts',          // who reviews and who sees a decision, cached names, a run's size, a key bound to its host
    // The mail refinery: its own node on 28449, the sandbox's test mailbox in process with its
    // decision and completion stand-ins on an ephemeral port, so each queue a message lands in is
    // the pipeline's doing. Follows the runner's backend.
    'test/e2e-refinery.ts',
    // Content classes: its own node on 28451, the sandbox's decision and completion stand-ins on an
    // ephemeral port answering the content class prompts, so the class an item lands in is the
    // pipeline's doing. Follows the runner's backend.
    'test/e2e-content-class.ts',
    // The content risk marks: intake, shared write and read, the layers, the hold and its release, on
    // the runner's server (rules only, no model).
    'test/e2e-content-risk.ts',
    'test/e2e-content-risk-reads.ts',          // every read of a workspace's words asks the hold (portion 41, C2 and C3)
    'test/e2e-content-access.ts',              // who gets the facts, the marked items and a correction; what a removal takes (portion 41)
    // The model policy (System 2, V2): its own node on 28438 with a recommended list set the way an
    // operator sets it, and the OpenAI-compatible stub on an ephemeral port, so the model the node
    // sent is read from what arrived. Follows the runner's backend.
    'test/e2e-ai-model-policy.ts',
    // AI providers and routing (System 2, V3): its own node on 28439 with the fixed provider types
    // pointed at one stub (each at its own path) and a node key, so which provider a request reached,
    // with which key, is read from what arrived. Follows the runner's backend.
    'test/e2e-ai-providers.ts',
    // Where a stored AI key goes after its provider's address changes, a removed agent's key, and a
    // proposal older than the owner's own change: two stub providers, one per address.
    'test/e2e-ai-key-hosts.ts',
    // The apps that may use the owner's AI, changed by an agent over REST, MCP and the CLI (2026-12-23).
    'test/e2e-ai-app-list.ts',
    // What a call on the node's key costs the account's allowance (secaudit2026oct26): its own node on
    // 28465 with a node key and the stub as the node's OpenRouter. Follows the runner's backend.
    'test/e2e-ai-node-key-metering.ts',
    // Where an OpenRouter call on the node's key is processed (eu, us, any): its own node on 28494 with
    // the stub standing in for the three addresses at three paths. Follows the runner's backend.
    'test/e2e-ai-openrouter-region.ts',
    // The chat's AI (Jouni, 2026-11-07): its own node on 28501 with a chat agent path and a node key,
    // the operator made through the admin setup route: the chat's states, its own model and key, and
    // the operator's allowed models and lock. Follows the runner's backend.
    'test/e2e-chat-ai-settings.ts',
    // The model catalogue (System 2, V4): its own node on 28440 whose catalogue sources point at a
    // local stub serving the sample files, so a refresh, a source that fails, a retirement and a
    // catalogue price are read from what the node wrote. Follows the runner's backend.
    'test/e2e-ai-catalog.ts',
    // Capabilities for apps and agents (System 2, V5): its own node on 28441 with the fixed types on
    // the stub and the catalogue sources on a second stub, so every reason a capability is off can
    // be made to happen; and embeddings on its own node on 28442. Both follow the runner's backend.
    'test/e2e-ai-capabilities.ts',
    'test/e2e-ai-embed.ts',
    // An extension as an AI provider (System 2, V6): its own node on 28443 and a recording service on
    // this machine, so where the owner's key went, and where it did not, is read from what arrived.
    'test/e2e-ai-extension-provider.ts',
    // AI roles (wish-tekoalyn-roolit): its own node on 28444 with the fixed types on the stub, so which
    // model and fine-tuning a role's call sent, and that an unbound app role sent nothing, is read from
    // what arrived. Follows the runner's backend.
    'test/e2e-ai-roles.ts',
    // The operator's provider allowlist, on the two doors that were outside it. Spawns its own node
    // on 28420 with AIMEAT_AI_PROVIDER_ALLOWLIST set, because the list is read from the environment
    // at boot: on a node with no list every host is allowed and there is nothing to prove.
    'test/e2e-ai-provider-allowlist.ts',
    'test/e2e-ai-usage-history.ts',
    'test/e2e-ai-provenance.ts',
    // 25 calls at once to GET /v1/ai-transparency/mine all answer, and its scope word holds (secaudit2026nov26).
    'test/e2e-ai-transparency-pool.ts',
    'test/e2e-ai-provenance-surfaces.ts',
    'test/e2e-ai-provenance-agent-plane.ts',
    // The REST bodies an agent writes messages, posts and task completions through take the same
    // declaration the MCP tools take, refuse it without provenance:write, and leave no orphan record.
    'test/e2e-ai-provenance-rest-declare.ts',
    // Spawns the real `aimeat connect serve --http` daemon: the CONNECTOR's two tool surfaces
    // (MCP + shell-callable) are separate code from src/mcp/, and they carried no provenance at all.
    'test/e2e-ai-provenance-connector.ts',
    // Every publish door, because for a while the answer to "did the declaration survive?" depended
    // on which one you came through — and three of the four said no, in silence.
    'test/e2e-app-publish-provenance-doors.ts',
    'test/e2e-app-ai-posture.ts',
    // Where a published app says it puts what, the draft the node makes when it says nothing, and
    // the check that reports the difference — asserting at every door that it WARNS and never blocks.
    'test/e2e-data-map.ts',
    // Content classification (TARGET-082): what an AI sees of a hidden, a warning and an allowed item
    // on REST, the node MCP, the connector daemon (spawned, as e2e-ai-provenance-connector does) and
    // an extension; the node switch and its audit rows; the explorer; the denials.
    'test/e2e-classification.ts',
    // The classification of an organism, a workspace, a board and an app, and the effective label of
    // what they hold: the label route, the reader, the federation exit, the refusals (plan doc-mvdipuyqraas, L1).
    'test/e2e-classification-containers.ts',
    // An agent's clearance: what ranks above it is hidden on every read, and who may set it (plan doc-mvdipuyqraas, L2).
    'test/e2e-classification-clearance.ts',
    // agent:permissions-add: an agent adds the permissions it holds to another of the owner's agents,
    // and the owner reads each addition on the feed and in the bell (services/agent/scope-add.ts).
    'test/e2e-agent-scope-add.ts',
    // An agent that holds the permission for an act does it alone: node settings, the node's MCP
    // servers, the start after a stop, classification, permissions, help questions and boards.
    'test/e2e-agent-acts-alone.ts',
    // The owner's acts on the account by an agent that holds the permission: secrets, outside apps,
    // purchase limits, balancing tests and invitations.
    'test/e2e-agent-acts-alone-account.ts',
    // The owner's acts on the account's work by an agent that holds the permission: another agent's
    // identities, directives, capability test and tasks, a proposed goal and a structure lock.
    'test/e2e-agent-acts-alone-work.ts',
    // "Allow always": the owner gives a permission to every one of their AIs, the agents' lists follow,
    // and each act without asking is a line on the owner's feed (services/ai-standing/).
    'test/e2e-ai-standing.ts',
    // An organism's own app wall (GET /v1/organisms/:id/apps, aimeat_organism_apps) and the new entry
    // (/v1/goal-start with skill aimeat-goal-recipes).
    'test/e2e-organism-app-wall.ts',
    // An agent's own picture at agent.avatar: the list and profile field, the picture address, what is
    // refused, who may set it, the onboarding step and the Design Book templates.
    'test/e2e-agent-avatar.ts',
    // The Design Book's ornament kind and the kit's ornaments: the seeded figures, their previews,
    // what a proposal may carry, the adopt line, and the kit bundle and catalogue.
    'test/e2e-designbook-ornaments.ts',
    // The Design Book's style kits: a kit inside its reach and refused outside it, an organism's
    // default and who chooses it, the kit in force, and the two MCP tools.
    'test/e2e-designbook-kits.ts',
    // A genre grown out of an app: the list row and the part read say why its preview is empty.
    'test/e2e-designbook-grown-genre.ts',
    // A label's audience cap: the refusal at every kind of place that sets who may read, the owner's
    // override with a reason, the publish request held to it again, a rise that lowers (plan doc-mvdipuyqraas, L3).
    'test/e2e-classification-audience-cap.ts',
    // The records of processing, data domains, requests, breaches, frameworks and processors of the
    // node, an organism and an app, over REST and MCP, and their refusals (plan doc-mvlftkh9zmc9).
    'test/e2e-compliance-records.ts',
    // What an AI model outside the server gets of a regulated data domain: notify, protect, local and
    // block, an exception that opens local and is marked exceptional on block (feature audit item 1.3).
    'test/e2e-regulated-ai-modes.ts',
    // Data processing agreements: the draft from the node's data, the Commission's text word for word,
    // signing in the AIMEAT app, a returned PDF and scan, an announced change, end and deletion, and
    // who may do what (plan doc-mvmr4i2wdk0p).
    'test/e2e-compliance-agreements.ts',
    // The balancing test of an app (legitimate interests): the rule, the draft filled from the app, an
    // agent's draft approved by the owner in person, the files, the trial mark, and who may do what.
    'test/e2e-compliance-lia.ts',
    // The transfer impact assessment, the anonymisation assessment and the fundamental rights section
    // of a DPIA: the gaps each one closes, who may write them, REST and MCP.
    'test/e2e-compliance-assessments.ts',
    // Agent goals: open work two agents race for, the chain and its limit, a reaction, a person's step,
    // asking a result again, pause, and the refusals (session cc-jouni-goals).
    'test/e2e-goals.ts',
    // "Build it with you": the place's one build request, the operator's relay with the admin password,
    // the queue's public status, the place's trail, and the once-per-code notice (Jouni, 1.11 16.22).
    'test/e2e-build-with-you.ts',
    // A store place sends that request itself, with the person's own account on the builders' node,
    // through the MCP server they attached (aimeat-commercial-1c, crew54).
    'test/e2e-build-with-you-send.ts',
    'test/e2e-place-agent-scopes.ts',
    // The store place's default given at approval and when the plan is set; a mint adds nothing
    // (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
    'test/e2e-place-agent-default-at-approval.ts',
    // The TL and NATO label packs: switching, the markings they recognise, and content that only a
    // model on this machine reads (plan doc-mvlftkh9zmc9, C3).
    'test/e2e-classification-packs.ts',
    // The app catalogue: catalogue fields on a package, the repository the settings name (the test node
    // itself) and a free install from it (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn).
    'test/e2e-package-catalogue.ts',
    // The content checks on the package writes and their dry run (aimeat-apps RELEASE.md V1).
    'test/e2e-package-dry-run.ts',
    // Owns its node on 28492 and boots one database three times: a new node takes the default audience
    // caps, the same database made a pre-cap node is offered them on the Security page and takes each
    // on the operator's decision, with no content level changed (plan doc-mvdipuyqraas, L5).
    'test/e2e-classification-defaults.ts',
    // Owns its node on 28495 with AIMEAT_CLASSIFICATION=all: the public knowledge catalogue and the
    // single read of the same manifest answer the same once the listing has the classification reader.
    'test/e2e-catalogue-classification.ts',
    'test/e2e-notifications.ts',
    // What a notice quotes of a message, who closes it, one sender's limit on REST and MCP, and who
    // registers a device.
    'test/e2e-notice-permissions.ts',
    'test/e2e-hooks.ts',
    'test/e2e-hook-when-missing.ts',
    'test/e2e-knowledge.ts',
    // Import, clone and export of a knowledge package follow the memory rules (secaudit2026nov26 F2 to F9).
    'test/e2e-knowledge-package-rules.ts',
    // A link row belongs to the namespace of its source package; owner erasure takes the person's rows (secaudit 2026-10, v78, v79).
    'test/e2e-knowledge-link-owner.ts',
    'test/e2e-libs.ts',
    'test/e2e-library-packs.ts',
    // Starts a real receiver on 127.0.0.1:28665 (E2E_LIVING_HOOKS_PORT), reachable because the
    // runner pins AIMEAT_ALLOW_PRIVATE_EGRESS, so the body that arrives is the body that was sent.
    'test/e2e-living-hooks.ts',
    'test/e2e-appdev-pitfalls.ts',
    'test/e2e-appdev-overview.ts',
    'test/e2e-dependency-map.ts',
    'test/e2e-component-versions.ts',
    // Extension and cortex names live in the owner's namespace (secaudit2026oct22 leads 589, 2827).
    'test/e2e-component-namespaces.ts',
    // One name held by the platform and by two accounts, with the setting at shared and at own.
    'test/e2e-own-and-platform-names.ts',
    'test/e2e-appdev-flow.ts',
    'test/e2e-mcp.ts',
    'test/e2e-mcp-scopes.ts',
    // Operator tools run to their result and read back: mint, two-step reset, search status (stub scan 2026-12-14).
    'test/e2e-tool-coverage-admin.ts',
    // Skill link tools run to their result and read back on the links route and the library (stub scan 2026-12-14).
    'test/e2e-tool-coverage-skills.ts',
    // Agent tools run to their result and read back on the agent read and list (stub scan 2026-12-14).
    'test/e2e-tool-coverage-agents.ts',
    // Owns its server on 28447 and boots it three times on one database: the operator:admin
    // migration runs at boot and records that it ran, so only a restart proves it runs once.
    'test/e2e-operator-admin-migration.ts',
    // Owns its server on 28452 and boots it three times on one database: the move to the full
    // identity runs when the store opens, and what it cannot place becomes one incident.
    'test/e2e-held-account-names.ts',
    // Owns its server on 28458 and boots it three times on one database: what the shared anonymous
    // agent wrote outside its namespace becomes one Security page incident, once (secaudit2026oct22).
    'test/e2e-anonymous-records-incident.ts',
    // Owns its server on 28591 and boots it three times on one database: the copies of an app's agent
    // face in the memory of accounts that do not own the app become one Security page incident, once.
    'test/e2e-stray-agent-faces.ts',
    // Owns its server on 28477 and boots one database as 3.27.0, then twice as 4.0.0: the agents that
    // worked on 3.x keep the scope words 4.0.0 started to check, once, and only those agents.
    'test/e2e-rest-scope-keep-working.ts',
    // A node started as a production deployment starts it: public profile, the three modes off,
    // the shipped limits and scopes. Its own node on 28479, on the run's backend (QA audit P7-05).
    'test/e2e-production-posture.ts',
    // Owns its node on 28484 and boots it three times on one database: a setting the node does not
    // accept runs its default and opens a Security page incident, which the corrected start closes.
    'test/e2e-config-setting-fallback.ts',
    // Owns its node on 28547 and starts it twice on one database: a stored value outside its range is
    // used and shown on the Security overview, and the "default: global" limits follow the global one.
    'test/e2e-config-ranges-and-limits.ts',
    // Four nodes of its own on 28533, 28535 and 28536 (public base URL) and 28534 (loopback): every path
    // that makes an operator asks for the one-time code the start log prints only on a public base
    // URL (Jouni, 2026-10-16).
    'test/e2e-setup-code.ts',
    // Owns its server on 28478, the same three boots for a published app: an app that calls a gated
    // route its aimeat-scopes does not name keeps the word, and a new app gets a publish warning.
    'test/e2e-app-scope-allowance.ts',
    'test/e2e-mcp-v2.ts',
    // MCP 2026-07-28 beside the 2025 sessions on the same URLs: stateless requests, the header and
    // envelope refusals, and the listen stream's change notifications.
    'test/e2e-mcp-modern.ts',
    // The MCP Tasks extension on that path: a task handle, tasks/get, update and cancel, and the refusals.
    'test/e2e-mcp-tasks.ts',
    // The MCP Skills extension on that path: skills/list, skills/get and resources/read of skill://,
    // per caller, in pages at production size, and the refusals.
    'test/e2e-mcp-skills.ts',
    // URL-mode elicitation of the allow address for a missing permission, on both eras, and the refusals.
    'test/e2e-mcp-elicitation.ts',
    // Self-spawns its own server with the app origin ON (the shared one pins it OFF), the same
    // way e2e-app-origin does: an app's public address only exists when that flag is set.
    'test/e2e-mcp-orientation.ts',
    // Self-spawns a node with the app origin ON: an app moved to another forwards its own address.
    'test/e2e-app-move.ts',
    // Spawns its own servers: the operator switch is a config flag, so proving it takes a node
    // started with the feature off.
    'test/e2e-proactive-mode.ts',
    'test/e2e-mcp-boards.ts',
    'test/e2e-mcp-extensions.ts',
    'test/e2e-mcp-rest-parity.ts',
    'test/e2e-mcp-knowledge.ts',
    // An agent creates a knowledge package over MCP (aimeat_knowledge_create), and what it is refused.
    'test/e2e-knowledge-create-mcp.ts',
    // A knowledge package entry over REST (POST /v1/knowledge/:id/entries), and a manifest written as
    // plain memory checked against the import's schema.
    'test/e2e-knowledge-entry-rest.ts',
    'test/e2e-mcp-appdev-pitfalls.ts',
    'test/e2e-app-template-proposals.ts',
    'test/e2e-appdev-proofs.ts',
    'test/e2e-mcp-organisms.ts',
    'test/e2e-mcp-workspaces.ts',
    'test/e2e-workspace-record-files.ts',
    'test/e2e-organism-workspace-access.ts',
    'test/e2e-organism-provision.ts',
    // organism:write on the three organism WRITE doors. They used requireRoleOrScope('agent', …),
    // whose role path runs before it reads a scope, so the word bound the MCP tool surface and let
    // the same agent create organisms over HTTP. Includes the boot migration that keeps an existing
    // agent from losing the capability, run against the real backend.
    'test/e2e-organism-scope-gate.ts',
    // The trap an admin is left in when ownership moves, and the operator break-glass that is the
    // only way out of it. Four refusals guard the door, including an operator's own '*' agent.
    'test/e2e-organism-owner-repair.ts',
    'test/e2e-intake.ts',
    // A form writes its submissions as the identity that stored its config, never as an account
    // the config value names.
    'test/e2e-intake-form-owner.ts',
    // A visitor's link does not open the form owner's files; a form whose owner may no longer write
    // stores in the organism's name; an archived workspace's form takes nothing.
    'test/e2e-intake-visitor-links.ts',
    // A conversation through an intake form: a visitor's token opens one conversation and no
    // other, and the node's caps refuse before a write.
    'test/e2e-intake-thread.ts',
    // An agent defines a public form with aimeat_intake_form_define, and defines it again when the
    // page gains a field.
    'test/e2e-intake-form-define.ts',
    'test/e2e-organism-workspace-engagements.ts',
    'test/e2e-write-guards.ts',
    'test/e2e-wallet-page.ts',
    'test/e2e-data-wallet-page.ts',
    // The Data Wallet lists and revokes the consents the person's agents gave (feature audit 2026-11-19, 1.4).
    'test/e2e-data-wallet-agent-consents.ts',
    'test/e2e-memory-tab-summary.ts',
    'test/e2e-query-budget.ts',
    'test/e2e-live-catchup.ts',
    'test/e2e-model-suite.ts',
    'test/e2e-access-page.ts',
    'test/e2e-invitations.ts',
    // What an emailed invitation still opens after a block, after its inviter lost the right, and at one use.
    'test/e2e-invitation-rights.ts',
    'test/e2e-invite-email-preview.ts',       // dry_run of an email invitation: what would be sent, nothing stored
    'test/e2e-invite-grants.ts',
    'test/e2e-workspace-grant-invite.ts',     // a workspace role granted to an account outside the organism invites it
    'test/e2e-contact-picker.ts',
    'test/e2e-contacts.ts',
    'test/e2e-contacts-invite-accept.ts',   // a contact invitation accepted: the account is made and the inviter's card becomes it
    'test/e2e-colleagues.ts',              // a company server: everyone on it sees each other (members see each other)
    'test/e2e-operator-service-agents.ts',  // an operator service gets every person's agent without a press, and each person turns it off
    'test/e2e-operator-service-phase2.ts',  // its audience, a required agent only the operator removes, the private read, the per-account switch
    'test/e2e-operator-service-reads.ts',   // what a service's agent read of a person's entries is in the person's own feed
    'test/e2e-cross-owner-dm.ts',           // a co-member of a closed organism is past the first-contact gate
    // Too long, a control character, NUL and a broken character are refused with the field named, on REST and MCP.
    'test/e2e-input-validation.ts',
    // Chinese, emoji, wrong types and huge values to every operation; what is kept is read back unchanged.
    'test/e2e-garbage-in.ts',
    'test/e2e-garbage-in-mcp.ts',
    // The answers of selected operations against openapi.yaml: status, schema, no undeclared field.
    'test/e2e-contract.ts',
    'test/e2e-agent-offers.ts',
    // The offers document is written on the version read: a stale PUT is 409, the CLI handler retries (F-2052f2dd7e).
    'test/e2e-offers-record-version.ts',
    'test/e2e-commerce.ts',
    // The buyer removes an unfinished checkout session, a completed one is kept, a line input is bounded (secaudit2026nov26).
    'test/e2e-commerce-session-removal.ts',
    // A checkout charges for what the buyer gets: one call per line, a part that fails, a deactivated seller (security review portion 34, 2026-12-22).
    'test/e2e-checkout-money.ts',
    'test/e2e-commerce-holds.ts',
    // The seller's books beside Stripe's reports, who places and ends a hold, the feed in pages, and an
    // app's checkout on ACP and UCP (security review portion 34).
    'test/e2e-commerce-books-holds.ts',
    'test/e2e-compliance-report.ts',
    'test/e2e-attestations.ts',
    'test/e2e-finance.ts',
    'test/e2e-finance-per-company.ts',
    // Bookkeeping from chat (aimeat_finance_invoice, aimeat_finance_report), and the e-invoice operator
    // adapters on a node of the suite's own: no operator, and Maventa against a fake server.
    'test/e2e-finance-mcp.ts',
    // A receipt booked from chat (aimeat_finance_voucher): dry run, booking, picture, reversal, reports.
    'test/e2e-finance-voucher-mcp.ts',
    // Every company's own books, with no organism behind it: journal, numbers, year, reports, exports.
    'test/e2e-finance-company-books.ts',
    'test/e2e-einvoice-operator.ts',
    // NextGen 2026-12: the send approval, a company's own e-invoice account, Peppol from chat and the
    // payment reminders job; income booked net of VAT; quotes to payment with the acceptance link.
    'test/e2e-finance-send-approval.ts',
    'test/e2e-finance-net-income.ts',
    // The books of a business: the draft that was shown, one delivery, credit notes, whose books, a year
    // opened again, a sum for each currency and the exports (security review portion 44).
    'test/e2e-finance-books-held.ts',
    'test/e2e-quote-to-payment.ts',
    // NextGen 2026-12: the value report's data routes, the answer test, the sales feeds for buying
    // agents, place package sets, the calendar writing connection, the company register checks.
    'test/e2e-value-report-data.ts',
    'test/e2e-visibility-answer-test.ts',
    'test/e2e-agent-checkout-feeds.ts',
    'test/e2e-package-workspace-component.ts',
    'test/e2e-calendar-write-connection.ts',
    // The refusal of each route the NextGen 2026-12 work added that no suite refused yet.
    'test/e2e-nextgen-route-refusals.ts',
    'test/e2e-refusals-agents.ts',
    'test/e2e-refusals-agents-2.ts',
    // The refusals of the company, finance, commerce, exchange, ledger, outbound and work routes no suite refused yet.
    'test/e2e-refusals-commerce.ts',
    'test/e2e-refusals-commerce-2.ts',
    'test/e2e-refusals-commerce-3.ts',
    'test/e2e-refusals-ai.ts',
    'test/e2e-refusals-ai-2.ts',
    'test/e2e-refusals-ai-3.ts',
    // The refusal of the federation operator routes, the organism, the account and the agent checkout routes no suite refused yet.
    'test/e2e-refusals-account.ts',
    'test/e2e-refusals-checkout.ts',
    'test/e2e-refusals-federation.ts',
    'test/e2e-refusals-organisms.ts',
    'test/e2e-refusals-teams.ts',
    'test/e2e-company-verification.ts',
    'test/e2e-outbound.ts',
    'test/e2e-signals.ts',
    'test/e2e-ai-visibility.ts',
    'test/e2e-agent-checkout.ts',
    'test/e2e-behaviour.ts',
    'test/e2e-app-visitors.ts',
    'test/e2e-app-errors.ts',
    'test/e2e-outbound-organism-sender.ts',
    'test/e2e-companies.ts',
    // The bytes a company's address serves change only for a caller that may change the company page,
    // on every upload route, with the owner's one-press answer for an app (secaudit2026oct31w2 round 11).
    'test/e2e-company-page-key.ts',
    'test/e2e-money-audit.ts',
    // A direct extension call settled on an app-tool contract runs with that product's lockedInput (paywall.ts 3.5).
    'test/e2e-paywall-locked-input.ts',
    'test/e2e-x402.ts',
    'test/e2e-x402-testnet.ts',
    'test/e2e-organism-membership.ts',
    // The refusals on the same routes, and the handlers the suite above never reaches: the
    // members_hidden arm, review, promote/demote, unban, transfer, the additive owner pair with its
    // last-owner refusal, the shared invitation gate, direct add, and agent attach/detach.
    'test/e2e-organism-membership-doors.ts',
    // A person an app refuses asks the organism's owners for access: the request, the decision, the
    // organism's switch, and the same over MCP.
    'test/e2e-app-access-request.ts',
    // An app joins its person into an organism its maker runs, with organism:join, and takes them out.
    'test/e2e-app-join.ts',
    // Secret shares and secret requests: deposit, pickup by person, organism, code or allowed agent,
    // sealed and vault, retention, revoke, the code lockout, device keys.
    'test/e2e-secret-shares.ts',
    // Guessing limits that slow a guesser and never lock the rightful user out (share password, pickup
    // code), and the bounds on a comment batch and a workspace access request (unit review 2026-12-10).
    'test/e2e-guess-limits.ts',
    // A workspace act through an MCP tool and its REST twin: the access request's notice and cut, the
    // workspace-writes limit counted on both, and a workflow record's key checked as built (M16).
    'test/e2e-mcp-workspace-twins.ts',
    // An MCP session keeps its caller's kind: an ecosystem app's and a hosted app's token are refused over
    // MCP what their REST twins refuse them, and the owner's agent keeps its uses (security review, portion 16).
    'test/e2e-mcp-caller-kind.ts',
    // The operator's agent holding operator:admin manages another person's cortex over MCP as over REST
    // (security review, portion 16, C3).
    'test/e2e-mcp-cortex-operator.ts',
    // A template proposal and an acceleration proof count in one limit of 30 a minute on REST and over
    // MCP (security review portion 16, coherence C1).
    'test/e2e-mcp-appdev-limits.ts',
    // One anonymous visitor changes no skill link and no crew of the shared anonymous agent, on REST and
    // over MCP (security review portion 16, F-24dce49ac7 and Remark 13).
    'test/e2e-anonymous-shared-agent-writes.ts',
    // The shared anonymous agent is not "the agent itself" on its own message, telemetry, onboarding and
    // task routes, REST and MCP (security review portion 20, F-f52e89ead2, coherence C2).
    'test/e2e-anonymous-shared-agent-self.ts',
    // The decline, the PATCH webhook, the rating, the deduplicated create and /v1/agents/me stay within
    // the caller's account and the task's own agent (security review portion 20).
    'test/e2e-agent-routes-account-bound.ts',
    // The consolidated inbox and Messages overview carry content risk marks, a stopped agent's own
    // activity log holds its waiting tasks back, and v2 task reads ask the classic rule (portion 20).
    'test/e2e-agent-reads-own-rules.ts',
    // The 401 of /v1/mcp, /mcp and every /v2/mcp/<role> names that address's own protected-resource
    // document, whose resource is the address (RFC 9728); tests 35b and 35c of e2e-mcp.ts moved here.
    'test/e2e-oauth-resource-metadata.ts',
    // A company create, a signatory proposal, a statement and a signature validation or lookup count in
    // their REST route's limit over MCP too (security review portion 17).
    'test/e2e-mcp-a1d-limits.ts',
    // The EXCHANGE and wallet tools of the node MCP answer what their REST twins answer: one service each
    // for the browse, the detail, the acceptance, the delivery, the metered app-tool call and the
    // transaction rows (security review portion 17, coherence C1 to C6).
    'test/e2e-mcp-exchange-twins.ts',
    // The data map, beneficiary and organism repair tools of the node MCP answer as their REST twins:
    // the refusal's code, the split view, an approval only under an owner GHII, and the `organisms`
    // event after a repair (security review portion 17, coherence remarks 8, 18, 19, 21).
    'test/e2e-mcp-a1d-twin-shapes.ts',
    // Ask someone who knows: a question to the helper whose topics match, the AI's draft and its own
    // answer, solved with thanks and morsels once, the kept answer found, a pass, the shared list,
    // the operator's report, and the feature switched off.
    'test/e2e-help.ts',
    // Its limits: one member's questions a day, the month's topics without a helper, an agent's message
    // in the helper's name, and rewards for questions solved at the same moment (unit review 2026-12-10).
    'test/e2e-help-limits.ts',
    // A shared matter: two people settle one thing, each through their own AI, over MCP, the CLI handler
    // and REST, to one agreement each keeps; and who may not read, act, agree or start one.
    'test/e2e-matters.ts',
    // Work handed over as a shared matter: the sender sees it first and says what it rests on, the
    // receiver takes it forward or returns it with a reason, and the team sees counts without names.
    'test/e2e-matters-work.ts',
    // Past conversations: the person's AI reads the ones they chose, writes what was left unfinished on
    // their open items, and reads nothing once they are deleted; who may not read or write them.
    'test/e2e-past-chats.ts',
    // Rules for a person's AIs: a correction becomes a rule after their yes and reaches every AI of
    // theirs on connecting; who may not approve, read or forge one.
    'test/e2e-learned-rules.ts',
    'test/e2e-organism-member-visibility.ts',
    // A board and a skill at organism:<id>: the members read, an outsider and anonymous do not.
    'test/e2e-audience-boards-skills.ts',
    // members and organism:<id> on knowledge packages, packages and data packages (plan V3.6 to V3.8).
    'test/e2e-audience-packages.ts',
    // The ODPS sheet tells the real access, a package is withdrawn, an organism package opens through /v1/pub (plan doc-mvwxcas3dom3, D0).
    'test/e2e-datapackage-audience-fixes.ts',
    // Data packages are findable: discover type dataset, DCAT feed, sitemap, schema.org, MCP resource, personal-data guard (plan doc-mvwxcas3dom3, D1).
    'test/e2e-datapackage-discovery.ts',
    'test/e2e-reuse.ts',
    'test/e2e-reuse-nodes.ts',
    'test/e2e-purpose-reuse.ts',
    // Data products: a definition builds a package version from six kinds of material (plan doc-mvwxcas3dom3, D9).
    'test/e2e-dataproduct.ts',
    // A stored Excel or CSV file is read whole or refused with its size.
    'test/e2e-table-file.ts',
    // The canvas capabilities WP9a lacked: a run when a source changes, the AI description draft, the column descriptions from the source (WP9c).
    'test/e2e-dataproduct-canvas.ts',
    // A records source allows the audience its workspace admits, not the whole organism (secaudit2026nov02d round 13).
    'test/e2e-dataproduct-records-audience.ts',
    // An extension source allows the audience of what its action read, not always public.
    'test/e2e-dataproduct-extension-audience.ts',
    // What a data product promises its readers stays until somebody accepts a change: the shape check, who reads it, the notice after a failed change run.
    'test/e2e-dataproduct-contract.ts',
    // Which app a data product comes from and who reads it, told to each reader as far as it may know.
    'test/e2e-dataproduct-links.ts',
    'test/e2e-dataproduct-figures.ts',
    'test/e2e-dataproduct-history.ts',
    // An app's permission for one data package opens that package and nothing else.
    'test/e2e-app-package-scope.ts',
    // An app removed with its package offers no tool to others: its list is closed and its listing ends.
    'test/e2e-removed-app-offers.ts',
    // A data package version keeps the labels of every item it was copied from: records, another package, a memory record, an extension run's reads (secaudit2026nov08b round 15).
    'test/e2e-datapackage-label-sources.ts',
    // The other reads of a package's stored files ask the labels the version keeps, as GET /v1/pub does (secaudit2026nov08b round 15b).
    'test/e2e-package-file-label-reads.ts',
    // Outside parties: made, stopped, deleted, never a node session, never a members or organism reader (plan doc-mvwxcas3dom3, D2).
    'test/e2e-party.ts',
    // Receivers: an outside program writes into exactly one place of an owner's data with its own key; the shape, the target, the key, the lifecycle, the verbs, the permissions and the node setting.
    'test/e2e-receivers.ts',
    // A receiver and an outside party when people change: the operator's start keeps the owner's pause, a deactivated account's keys wait, a removed maker's receivers are named (secaudit2026nov08 round 14).
    'test/e2e-receivers-lifecycle.ts',
    // Named shares: a party reads one package over the reads, OData, the CSV and /v1/pub; terms, pins, expiry, revoke (plan doc-mvwxcas3dom3, D3).
    'test/e2e-data-share.ts',
    // A named share to a person on another AIMEAT node: exactly that visitor reads, a namesake never (WP9c).
    'test/e2e-data-share-visitor.ts',
    // Shared data in one place: the library by reach, the owner's shared data view, the operator's list (WP11).
    'test/e2e-shared-data-library.ts',
    // The lifecycle: freshness against the promise, one stale notice per spell, versions in use, retention spares a pin, live events (plan doc-mvwxcas3dom3, D6).
    'test/e2e-data-lifecycle.ts',
    // Data intermediation: the setting's four modes, the notification record, section 12's findings and Article 12 rows (plan doc-mvwxcas3dom3, D7).
    'test/e2e-data-intermediation.ts',
    // Anti-money-laundering: the setting's four modes, an obliged entity's declaration, section 13's findings and obligations (services/aml/).
    'test/e2e-aml-mode.ts',
    'test/e2e-kyc.ts',
    // A data package sold on EXCHANGE: the projection, the metered feed, the outside buyer, deliversData, ODPS, the intermediation gate (plan doc-mvwxcas3dom3, D5).
    'test/e2e-exchange-datapackage.ts',
    // A paid contract waits while its seller's account is deactivated, uncharged on every surface; what the seller opened for free goes on (2026-12-22).
    'test/e2e-seller-deactivated.ts',
    // An app's own users as outside parties: the setting, signup by mail, data isolation, the roster (plan doc-mvwxcas3dom3, D4). Runs its own node with mail on.
    'test/e2e-app-parties.ts',
    // Where a party's access ends: shared collections, a hidden app, the two stops, one key, a short download address (security review portion 30). Its own node with mail on (28574).
    'test/e2e-party-access-ends.ts',
    // A company's public facts with no sign-in: JSON, Markdown, llms.txt, the A2A card and its interface, the switch (NextGen 2026-12 #7). Runs its own node (28905).
    'test/e2e-company-public.ts',
    // Appointment booking with no account: free times, the mailed link, the row, overlap at write time, limits (NextGen 2026-12 #7). Runs its own node with mail on (28907).
    'test/e2e-booking.ts',
    // The compliance report by email: the operator's list, the test report, the MCP tool, the reader's stop link. Runs its own node with mail on (28911).
    'test/e2e-compliance-report-mail.ts',
    // A person registered to an app as a member AIMEAT.iam reads: members/me and the app's IAM extension with the app's sign-in, every refusal, stop and resume (WP9d). Runs its own node with mail on (28572).
    'test/e2e-iam-parties.ts',
    // CSMs: the owner prefix, visibility on every read, versions with a stale-version refusal, the draft, csm:write (developer ruling 2026-11-07).
    'test/e2e-csm.ts',
    // Who controls a CSM and who reads its schema-lock row: ruling 2 on deletion, a package CSM's prefix, the next account of an erased name, a private CSM's lock row (secaudit2026nov08 round 14).
    'test/e2e-csm-ownership.ts',
    // Who deletes an MSM integration: its registering account and the operator, not the next account of an erased name (security review portion 60, C3).
    'test/e2e-msm-ownership.ts',
    // The one-time share link: the mail, preview, redeem once with a new key, the refusals, and DuckDB and pandas reading as a party (WP9b). Runs its own node with mail on (28566).
    'test/e2e-party-invite.ts',
    // The Eclipse Dataspace Protocol provider: version, catalog, negotiation with approval and autoAgree, pull transfer, termination (plan doc-mvwxcas3dom3, D8).
    'test/e2e-dsp.ts',
    // What a Dataspace agreement grants (the offer's version pin and audience) and books (one sale, once made), stacked agreements, the process room (secaudit2026nov02d round 13).
    'test/e2e-dsp-agreements.ts',
    // What a participant cannot do to an owner or to the others: used tokens, a transfer before FINALIZED, one host's places, a stopped participant, the waiting list after a failed message (security review portion 48).
    'test/e2e-dsp-limits.ts',
    // What of a person someone outside can read, and how to close each (plan doc-mvcn6c7e4e5q, V6.3).
    'test/e2e-exposure-report.ts',
    // The conflicts in that report: each item's effective classification and cap, conflicts first,
    // the owner's exception, the node-wide count, lowering, the refusals (plan doc-mvdipuyqraas, L4.1).
    'test/e2e-exposure-conflicts.ts',
    // Who may make something public without the owner, and the request the others file (plan doc-mvcn6c7e4e5q, V4.5).
    'test/e2e-publish-gate.ts',
    // The same gate on stored files and on memory bulk, import and copy (plan doc-mvcn6c7e4e5q, V4).
    'test/e2e-publish-gate-files.ts',
    // A change to a record or file that is public already, grouped per agent (finding f-portionm2-public-bytes-replace).
    'test/e2e-publish-gate-updates.ts',
    // The same gate on packages, knowledge packages and data packages (plan doc-mvcn6c7e4e5q, V4).
    'test/e2e-publish-gate-packages.ts',
    // What a data package read trusts: the audience the service wrote, the classification reader, and
    // the OData cache header by the package's audience (secaudit2026oct31w2 round 10).
    'test/e2e-datapackage-trusted-reads.ts',
    // The rest of the package reads decide on the service's record too: the withdrawal, a share, a data
    // product source, the EXCHANGE sale terms and the Dataspace catalogue (WP9e).
    'test/e2e-datapackage-pointer-forgery.ts',
    // The public catalogues list a data package from the service's manifest and audience record, not
    // from any memory record shaped like a manifest (secaudit2026nov02d round 13).
    'test/e2e-datapackage-catalogue-forgery.ts',
    'test/e2e-publish-gate-shared.ts',
    // The same gate on apps (listing, open_to, access code, first publish, fork), the welcome page and a company's front page (V4).
    'test/e2e-publish-gate-apps.ts',
    // The level content gets when its writer names none, set by the operator (plan doc-mvcn6c7e4e5q, V5).
    'test/e2e-content-defaults.ts',
    // A node closed to strangers stores a public write at the signed-in level; the feed announces an app only while it is public (plan doc-mvcn6c7e4e5q, V1.6).
    'test/e2e-closed-node-levels.ts',
    'test/e2e-anonymous-identity-leaks.ts',
    // Anonymous mode switched off and on through the config endpoint takes effect at once (secaudit2026oct26).
    'test/e2e-anonymous-mode-switch.ts',
    // A realtime upgrade with no credential in anonymous mode is counted per address (security review portion 74).
    'test/e2e-realtime-anonymous-upgrade-count.ts',
    'test/e2e-organism-search.ts',
    'test/e2e-organism-dangling-refs.ts',
    // What the organism read routes and the access request list answer per kind of caller (coherence review 2026-12-13).
    'test/e2e-organism-member-kinds.ts',
    'test/e2e-librarian.ts',
    'test/e2e-discover.ts',
    // The cross-user public read a shared feed is built on, proven with two accounts.
    'test/e2e-memory-discover.ts',
    // The people directory: consent gate, the semantic record, radius and keyword search.
    'test/e2e-directory-index.ts',
    'test/e2e-agent-readiness.ts',
    // The ARD manifest: one document naming the MCP server, the API, the offered agents and the public skills.
    'test/e2e-ard-manifest.ts',
    // What a search engine is told not to index: machine documents, signed-in views, the sitemap.
    'test/e2e-seo-noindex.ts',
    'test/e2e-transparency-page.ts',
    'test/e2e-notebook-plan.ts',
    'test/e2e-organism-overview.ts',
    'test/e2e-organism-structure.ts',
    'test/e2e-organism-decision-cap.ts',
    'test/e2e-admin-storage-stats.ts',
    'test/e2e-metrics.ts',
    'test/e2e-auth-refusals.ts',
    // Events that used to leave no trace: refusals answered inside a route, a password change, an
    // operator's setting change, the operator role and an account turned off and on (QA audit W23).
    'test/e2e-recorded-events.ts',
    'test/e2e-admin-security-page.ts',
    'test/e2e-admin-cors-page.ts',
    // The Discovery page's doors: the status with the key check and the notice log, the plan of a
    // whole-site instant update, and the send refused by name on a node with no key.
    'test/e2e-admin-discovery-page.ts',
    // The Hooks page's doors: which moments decide, binding one to a published action, the
    // reference nothing is published under, and clearing.
    'test/e2e-admin-hooks-page.ts',
    // The Portal page's reads: the facts its first section states, the parts with the words under
    // their names, the save that makes the page the operator's own, and every refusal for a member.
    'test/e2e-admin-portal-page.ts',
    // The one read the Work page is folded from: the shape of a row, which nothing has ever held,
    // and the escrow inside cost that "morsels held" sums.
    'test/e2e-admin-work-page.ts',
    'test/e2e-work-delivery-metadata.ts',  // the provider's delivery metadata is stored and read by the requester
    // The one read the Realtime page is folded from: all eight counters, the documents living per
    // room rather than under a key nothing sends, and the switched-off answer on a node of its own.
    'test/e2e-admin-realtime-page.ts',
    // A router behind a feature flag on a node with the feature off: 503 FEATURE_DISABLED with the
    // setting's name, not 404 (flagged-mount.ts), on a node of its own booted in process.
    'test/e2e-feature-flag-off.ts',
    // Three routes that dropped part of a request and answered success now name it: a task's unknown
    // field, a workspace schemaRef that locked nothing, a strict lock closing an open schema.
    'test/e2e-no-silent-drops.ts',
    // A batch read of an id two spaces hold names both spaces in `ambiguous` (tool-ops readWorkspaceOp).
    'test/e2e-workspace-read-ambiguous.ts',
    // A published record is what every reader answers over one written before versions.
    'test/e2e-workspace-published-over-bare.ts',
    // aimeat_workspace_read at production size answers inside one tool answer: the index in pages,
    // a batch-open up to the budget with the rest in `not_opened` (services/workspace/internal/read-page.ts).
    'test/e2e-workspace-read-bounded.ts',
    // The new-version check behind the operator's header notice: against a stub registry, the
    // diff of the change logs, the registry failing, and the switch that stops the requests.
    'test/e2e-node-update.ts',
    // The one read the Owners page is folded from: the field set every figure, chip and filter is
    // counted from, and the two lifecycle writes moving the two fields the page draws.
    'test/e2e-admin-owners-page.ts',
    // The listing the Organism ownership page is built on, which did not exist: its shape, its
    // refusals, and the repair that moves the owner list the page folds "stuck" out of.
    'test/e2e-admin-organisms-page.ts',
    // The System Prompts page: who owns a prompt, the round trip a version number cannot describe
    // (edit, take the current version, and the number rises while the text goes back), and what a
    // group take does besides replacing text.
    'test/e2e-admin-prompts-page.ts',
    // The Applications page: the four states a listing must separate, taking an app off the wall
    // and back with the reason kept, the narrow search-engine block beside it, and the refusals.
    'test/e2e-admin-apps-page.ts',
    // The Cortex extensions page: the dependant count the whole page is arranged by, the pieces one
    // cortex put here, and the promise that a switch-off leaves the files and the written data.
    'test/e2e-admin-cortex-page.ts',
    // A third-party library the operator adds to the running node: its script, stylesheet and
    // WebAssembly module served as their kinds, the node's shelf in the pack index, a new version
    // beside the kept one, and the refusals (another owner, the size ceiling, other bytes).
    'test/e2e-cortex-node-library.ts',
    // The MSM page: where each manifest points and what it offers, which is what the page groups
    // by, and the auth variable the operator is shown and the public answer is not.
    'test/e2e-admin-msm-page.ts',
    // The numbers behind the Statistics page: that requests_total is counted at all (its middleware
    // was written and never mounted), that a scope refusal is counted, and that a period reading is
    // a different reading from the node's whole life.
    'test/e2e-admin-stats-page.ts',
    // The Usage page's read: that every figure says whose money it is, that the chat agent's key is
    // reported as NOT metered here, and that a half-stated period is refused rather than completed.
    'test/e2e-admin-usage-page.ts',
    // The Organisation sign-in page's read: that a connection can be complete and still reach
    // nobody, because the node-wide switch is off and both public doors answer 503.
    'test/e2e-admin-sso-page.ts',
    // The Knowledge page's read: that the count survives the paging, and that the OPERATOR's import
    // now passes the same schema the agent's always did.
    'test/e2e-admin-knowledge-page.ts',
    // The Federation page's read: that a peer approved and never switched on is in a count, that
    // the sign-in answer says how many peers it can actually reach, and that the version baseline
    // spans the federation rather than the direct peers.
    'test/e2e-admin-federation-page.ts',
    // The three settings that must stay independent: which words, how a date is written, and which
    // clock. `locale` already meant the language AND picked the language of a person's email, so
    // the whole point of the other two is that setting one does not move the others.
    'test/e2e-display-prefs.ts',
    'test/e2e-living-pulse.ts',
    // Every core scheduled job fired through the operator's trigger door, on a node of its own
    // (28310) with an SMTP sink, short windows and the flags the seeding keys on. Lane 0.
    'test/e2e-core-jobs.ts',
    'test/e2e-registration-mode.ts',
    'test/e2e-mcp-session-expiry.ts',
    'test/e2e-mcp-session-authority.ts',
    'test/e2e-usage-telemetry.ts',
    'test/e2e-organism-delete-cascade.ts',
    'test/e2e-organism-bulk-delete.ts',
    'test/e2e-organism-delete-tools.ts',
    'test/e2e-organism-bulk-publish.ts',
    'test/e2e-organism-bulk-app-origin.ts',
    'test/e2e-organism-comments.ts',
    'test/e2e-organism-batch.ts',
    'test/e2e-organism-archive.ts',
    // A publish of an archived record is refused, and the record keeps its first text.
    'test/e2e-archived-record-publish.ts',
    // The archived count of the organism and workspace overviews equals what the archive read lists.
    'test/e2e-archived-count.ts',
    // The same, past one read window of 5000 active rows.
    'test/e2e-archived-count-scale.ts',
    'test/e2e-workspace-export-import.ts',
    'test/e2e-zip-security.ts',
    'test/e2e-static-hardening.ts',
    'test/e2e-record-spec-pointers.ts',
    'test/e2e-surface-layout.ts',
    // Two real nodes: the members' pages reach a mirror only while the origin knows it as a peer.
    'test/e2e-site-mirror.ts',
    'test/e2e-workspace-activity.ts',
    'test/e2e-workspace-update.ts',
    'test/e2e-workspace-active-spaces.ts',
    'test/e2e-workspace-kpi.ts',
    'test/e2e-workspace-revert.ts',
    'test/e2e-workspace-publish-guard.ts',
    'test/e2e-workspace-retention.ts',
    'test/e2e-workspace-backing-gate.ts',
    // A record space that names extensions takes an agent's write only through one of them: every
    // direct write, publish, reopen, delete and archive of an agent refused, the named extension let in.
    'test/e2e-workspace-fenced-space.ts',
    // A record space's writeRole holds on every write path: owner = the workspace's creator or an
    // organism admin, admin = an organism admin, on memory and row spaces alike (ruling 2026-11-21).
    'test/e2e-workspace-write-role.ts',
    // A record id with a dot lists under its whole id and no longer makes the index unreadable (secaudit2026oct31w2).
    'test/e2e-workspace-dotted-id.ts',
    // The node-reserved parts of a workspace (share, access requests, fingerprints) are no space of any
    // manifest, and the MCP access tools name the creator the REST gate names (secaudit2026nov08 round 14).
    'test/e2e-workspace-reserved-parts.ts',
    'test/e2e-workspace-rows.ts',
    // A row space's JSON Schema binds every writer: owner, member, agent over REST and MCP, app (ruling 2026-11-07).
    'test/e2e-rows-schema.ts',
    // A row replaced by another writer family is kept as a revision the delete authority restores (secaudit 2026-10, v80).
    'test/e2e-workspace-row-revisions.ts',
    // A row's label holds whatever its space is called: a slash, a rename, the space's own label (2026-12-22).
    'test/e2e-row-labels.ts',
    'test/e2e-workspace-doc-edit.ts',
    'test/e2e-workspace-member-changes.ts',
    'test/e2e-workspace-follow.ts',
    'test/e2e-workspace-public-sharing.ts',
    'test/e2e-workspace-public-records.ts',
    // The same public read as an ICS feed a calendar program subscribes to, and the feed key that
    // opens it (and nothing else) for a share that asks for a password or an account.
    'test/e2e-calendar-feed.ts',
    'test/e2e-workspace-member-records.ts',
    'test/e2e-signage-agent-faced.ts',
    'test/e2e-mcp-catalogue.ts',
    'test/e2e-mcp-memory-extended.ts',
    'test/e2e-mcp-wallet-extended.ts',
    'test/e2e-mcp-companies.ts',
    'test/e2e-mcp-packages.ts',
    // The MCP tools nobody had ever called, each seeded through its green REST twin and asserted
    // against the same record: exchange (ten tools), groups and shares (seven), onboarding (five),
    // the package tools (six) with the task list/todo/fail tools.
    'test/e2e-mcp-exchange.ts',
    'test/e2e-mcp-groups-shares.ts',
    'test/e2e-mcp-onboarding.ts',
    'test/e2e-mcp-packages-tools.ts',
    // A tool published over MCP lands under the app filename, so both catalogues show it.
    'test/e2e-app-tools-key.ts',
    // An app named without `.html` is the same app on a REST path, a REST body, the MCP tool reads
    // and calls, and the owner's PATCH and DELETE (services/app-record/app-ref.ts).
    'test/e2e-app-ref-bare-name.ts',
    'test/e2e-app-tool-free-mcp.ts',
    // The app tools a data model gives: list, save, move, remove and propose on the caller's own rights
    // (services/app-model-tools/), on REST, the node MCP and the CLI.
    'test/e2e-app-model-tools.ts',
    // The same tools for a kind with a memory record per record, fields with parts, a workspace beside the
    // main one, and an action of the app's own extension.
    'test/e2e-app-model-tools-kinds.ts',
    // The app-tool invoke asks exchange:write of an agent or ecosystem app, as its MCP twin (secaudit 2026-10, v72).
    'test/e2e-app-tool-invoke-scope.ts',
    // A schema's pattern runs under a time limit and a backtracking one is refused where it is
    // written; marker text in an app does not turn the node's serve marks off (portion 25, FY1).
    'test/e2e-schema-pattern-safety.ts',
    'test/e2e-serve-marks-placed.ts',
    // An MCP OAuth token on REST routes: counted with Deprecation on 3.x, and the three MCP tools
    // that reach REST over loopback carry the node's pass, so they count nothing.
    'test/e2e-mcp-token-rest.ts',
    // One tool for an app's settings and reads, each action on its own permission word.
    'test/e2e-app-manage.ts',
    // The same sweep, three files further: the core doors nobody had called (the work lifecycle,
    // the memory owner-scope branches, both resource templates), the DM and data-package tools,
    // and the extension and app tools with their refusal arms.
    'test/e2e-mcp-core-doors.ts',
    'test/e2e-mcp-dm-datapackage.ts',
    'test/e2e-mcp-extensions-apps.ts',
    'test/e2e-mcp-consent.ts',
    'test/e2e-mcp-chat-instances.ts',
    'test/e2e-mcp-flags.ts',
    'test/e2e-mcp-commerce.ts',
    'test/e2e-mcp-prompts.ts',
    'test/e2e-mcp-install.ts',
    'test/e2e-packages.ts',
    'test/e2e-package-compose.ts',
    // Compose packages only the composer's own cortexes; another account's is named in expects.
    'test/e2e-package-compose-holder.ts',
    // A managed install: the package owns the code and layout, the owner keeps the settings, an
    // update replaces everything, and a fork gives the code back and ends the updates.
    'test/e2e-package-managed.ts',
    // App config: what an app declares it needs, filled by a package install (app and extension parts,
    // a secret included), changed by its owner, and kept over an update.
    'test/e2e-app-config.ts',
    // The msm and memory component types through compose, install, status, and uninstall: the arms
    // of component-registrar no package in the sweep had ever carried.
    'test/e2e-package-components.ts',
    // An agent's install that needs words it lacks becomes a request the owner (or an agent of theirs
    // holding the words) answers: the door, the MCP twin, expiry, decline, and the reserved prefix.
    'test/e2e-package-install-requests.ts',
    // A package does not take over what belongs to somebody else: the installer's own records, another
    // person's structure lock, another author's gallery listing; and compose names a cortex's extensions.
    'test/e2e-package-guards.ts',
    // The owner decides what a package with code may do: the summary on the dry run, a request when an
    // agent lacks packages:install-code, the recorded approval, and an update that adds to it.
    'test/e2e-package-consent.ts',
    'test/e2e-federation-packages.ts',
    // A package repository and a customer node: a private package served only on an entitlement,
    // the update check that applies a newer version, and the end of updates.
    'test/e2e-package-repository.ts',
    // AIMEAT groups: a repository and two receiving AIMEATs; a private package distributed to a group,
    // seen in Get apps, installed and updated; a removed AIMEAT keeps its install and takes nothing newer.
    'test/e2e-package-distribution.ts',
    // skills:write: a key that writes skills without opening all memory; memory:write still covers it.
    'test/e2e-skills-write-scope.ts',
    // The access token's ready choices: a release key publishes packages and skills and makes them
    // public, and is refused memory and installs; packages:write still covers packages:publish.
    'test/e2e-access-token-presets.ts',
    // An install set applied to a customer node: a bundle from a repository, the owner, the members
    // (an account now or an email invitation), the organism, the config, and the crew agent.
    'test/e2e-install-sets.ts',
    // A node in consumer mode: accounts made of e-mail addresses alone, new content closed until its
    // owner opens it, and a deleted account's name given to nobody else.
    'test/e2e-consumer-mode.ts',
    // The content of a closed account, by area (consumer accounts phase 5).
    'test/e2e-moderation-decisions.ts',
    'test/e2e-content-review.ts',
    'test/e2e-closed-account.ts',
    'test/e2e-closed-account-places.ts',
    'test/e2e-closed-account-files.ts',
    'test/e2e-closed-account-market.ts',
    // The limits of one account: new people in a day, one message until accepted, one quota for the
    // person and their agents (consumer accounts phase 5).
    'test/e2e-account-limits.ts',
    'test/e2e-own-limits.ts',
    'test/e2e-shop-account-calls.ts',
    // A computer the operator runs for one account: ordered, connected with the real connector, its key
    // replaced, ended (consumer accounts phase 9). Starts its own node, port 28756.
    'test/e2e-hosted-computers.ts',
    // One account's content back from a backup of the whole server while it runs (consumer accounts phase 7).
    'test/e2e-account-restore.ts',
    'test/e2e-account-restore-limits.ts',
    // The install set records the owner's grant for each app it installs and lands the welcome link on
    // an app, which then signs in with no click; sign-in and registration from an app are refused.
    'test/e2e-install-set-grants.ts',
    // A package sold through a selling node's own checkout: the author's offer, the seller's price, a
    // claim code, a grant with the terms, renewal by hand and automatic, a refund, approval requests.
    'test/e2e-package-sale.ts',
    // A place buys a paid package from Get apps at the store's selling node: the seller's price and details,
    // the grant on the repository, the install, a refused grant refunded, renewals and the end of updates.
    'test/e2e-package-place-purchase.ts',
    // An author selling their own package to another account of this node: the price, the listing, the
    // purchase through the checkout, the reads it opens, the agent's limit, the refund and the end of the sale.
    'test/e2e-package-account-sale.ts',
    // The set composer: the workspace an app declares, one package per app and an install bundle, a
    // quiet mistake refused, and the buyer installing the set with each app told where its workspace is.
    'test/e2e-package-sets.ts',
    // Withdrawing a bad version: the copy's extension off, its owner told once, the version served no more.
    'test/e2e-package-withdraw.ts',
    // A peer a package path registers: only on the node's own card, packages-only, no sign-in and no
    // messages through it, a sale that waits for a node that is down, and the operator's release.
    'test/e2e-peer-registration-proof.ts',
    'test/e2e-businesslauncher.ts',
    'test/e2e-company-brain.ts',
    'test/e2e-personal-node.ts',
    // The personal tunnel itself, over a real WebSocket: welcome, mailbox sync and ack, heartbeat,
    // replacement, graceful disconnect. Its last phase self-spawns a node on 28299 with a ten-second
    // heartbeat to reach the degraded and timeout branches, so it is a fixed-port suite (lane 0).
    'test/e2e-personal-tunnel.ts',
    'test/e2e-connect-tunnel.ts',
    'test/e2e-connect-tunnel-multiplex.ts',
    'test/e2e-connect-tunnel-delivery.ts',
    // The shared anonymous token holds no tunnel, at the upgrade or on an attach (portion 21).
    'test/e2e-connect-tunnel-anonymous.ts',
    // The record subscriptions of one tunnel identity are bounded in number and length (portion 21).
    'test/e2e-connect-tunnel-subscribe-limits.ts',
    // A task starts on its own or waits for the owner's OK: the agent's setting and the task's word,
    // the notice with a Start button, the owner's own AI starting on their word, and the floor.
    'test/e2e-task-start.ts',
    // An app's start of a task that waited for the owner in person: the trail entry, the notice,
    // and the agent's setting that makes such a task wait also when an app starts it.
    'test/e2e-app-task-start.ts',
    // The outside apps connected to an account, listed and removed from the chat
    // (aimeat_ecosystem_app_list, _revoke) and over REST by the owner's agent with account:security.
    'test/e2e-ecosystem-apps-mcp.ts',
    // The moderation review from the chat: the operator's flag list and decision, an appeal, and the
    // appeals an organism's creator decides through their own agent.
    'test/e2e-moderation-mcp.ts',
    // An organism's approval requests from the chat: filed by an agent, read in the inbox.
    'test/e2e-organism-approvals-mcp.ts',
    // The node's own front page per language from the chat (aimeat_site_template), served at once
    // because the tool and the routes share one SiteService and its cache.
    'test/e2e-site-template-mcp.ts',
    // A document template designed from the chat (aimeat_living_author), planned and capped as the
    // agent that asked, against a loopback provider.
    'test/e2e-living-author-mcp.ts',
    // The owner's Prompt Calibrator from the chat (aimeat_calibrator): the agent works on the owner's
    // projects with memory:read-as-owner and memory:write-as-owner, and is refused without them.
    'test/e2e-calibrator-mcp.ts',
    // After an account erasure no log names the person: the site change log, the public activity
    // feed and moderation; another person's lines are unchanged.
    'test/e2e-owner-erasure-logs.ts',
    // A workspace and what was written into it stay when the writer's account is erased or the
    // writer leaves; the released name gains nothing; the operator's finder of lost workspaces.
    'test/e2e-workspace-survives-erasure.ts',
    // An MCP grant's end date and call ceiling on a real far side: the date refuses, the ceiling
    // counts the agent's own ok calls from the usage stream (feature audit 2026-11-19, 4.5).
    'test/e2e-mcp-grant-limits.ts',
    // The node as an MCP gateway: an AI's arguments pass the classification before they are sent, the
    // usage row carries keyed digests, and registry-only stops servers outside the operator's list.
    'test/e2e-mcp-gateway-egress.ts',
    // MCP Enterprise-Managed Authorization: an identity provider's assertion becomes an MCP token,
    // every refusal of the assertion, the group's permission set as the most, and the token cut-off.
    'test/e2e-mcp-ema.ts',
    // An MCP server bound to one workspace: the workspace creator, the group's owners and admins and
    // a contributor call it, a viewer only sees it, a plain member neither (feature audit 2026-11-19, 4.5).
    'test/e2e-mcp-workspace-server.ts',
    // The trust score rules on the stored score: the three-requester ceiling of 40, the first-week
    // ceiling of 65, and a declined request and a lost dispute counted (feature audit 2026-11-19, 4.5).
    'test/e2e-trust-score.ts',
    // A subscription renews on its kept card once per period, a raised price waits for the buyer's
    // yes, a declined card tells the buyer once (in-process node, feature audit 2026-11-19, 4.5).
    'test/e2e-subscription-renewal.ts',
    'test/e2e-app-membership-sale.ts',
    // What a membership or plan purchase may do: another person's role, a full role, a closed seller, a
    // hidden app's plan, a refund and a test payment (security review portion 34).
    'test/e2e-membership-purchase-safety.ts',
    'test/e2e-app-product-sale.ts',
    'test/e2e-extension-owner-config.ts',
    // The real connector daemon on a folder that brings its own runner: held until the owner allows
    // it on the node, run after, stopped again (feature audit 2026-11-19, 4.5).
    'test/e2e-connector-command-approval.ts',
    // Casdoor and Entra sign-in through a real OIDC provider over HTTPS on a node of its own: the
    // link domains admit and refuse an address by its domain (feature audit 2026-11-19, 4.5).
    'test/e2e-oidc-link-domains.ts',
    // The live events four pages read on instead of a timer: `node-totals` on a visitor's stream,
    // `boards`, `crew-try` to its owner only, and `agents` on a device request (feature audit 2026-11-19, 4.6).
    'test/e2e-live-page-events.ts',
    // The owner stops an agent and starts it again: new work waits and nobody can start it, a
    // scheduled run is skipped, the runtime is not woken, and a start releases what waited.
    'test/e2e-agent-stop.ts',
    // The person's own AI clears away what it set up: it reads and removes another agent's task,
    // removes an agent it registered, and removes a skill; a schedule whose agent is gone fails.
    'test/e2e-owner-ai-removal.ts',
    'test/e2e-connect-tunnel-records.ts',
    'test/e2e-agent-crew.ts',
    'test/e2e-connect-serve-loopback.ts',
    'test/e2e-cli-dispatch-reads.ts',        // the CLI handlers run as themselves against the node; each write read back by the owner
    'test/e2e-cli-tool-parity.ts',           // seven CLI tools that lost a field now do what their node MCP tool does
    'test/e2e-cli-routes.ts',                // AI jobs, app space file read, knowledge entries, app search status: CLI as the node MCP, over shared routes
    'test/e2e-cli-mcp-parity.ts',            // every CLI tool against its node MCP twin: both do it or both refuse it
    'test/e2e-cli-handlers.ts',              // five CLI handlers that answered otherwise than their node MCP tool now answer alike
    // The real daemon says why an agent left it: deleted on the node is recorded and survives a
    // restart, a deactivated account is not, and a recreated agent is not reported.
    'test/e2e-connect-departed.ts',
    // The real daemon says what woke an agent: kinds, live or backlog, new; a reconnect's unread
    // message wakes it once more, reported as not new (cut through a relay, three times).
    'test/e2e-connect-wake-report.ts',
    // A connector's anchor made by `aimeat connect anchor`, the daemon started with it alone, and an
    // approved agent taken on through it; work for it refused. Spawns the real connector.
    'test/e2e-connector-anchor.ts',
    // Self-spawns its own node with AIMEAT_AGENT_OPERATOR_ANCHORS=true, port 28993 (E2E_OPERATOR_ANCHOR_PORT):
    // the operator makes a person's anchor and moves their agent onto a key, with the real connector.
    'test/e2e-operator-anchor.ts',
    // The real daemon on a loopback address that is not the node's base URL (a hosted node's crew):
    // the basic-agents button and an approved proposal both enrol through it.
    'test/e2e-connect-enrol-loopback.ts',
    // A key agent refused its credential at the connector's start (the per-IP mint limit) rejoins the
    // tunnel by itself, and the limit is a node setting. About two and a half minutes: the rejoin waits a minute.
    'test/e2e-connect-mint-limit.ts',
    // An agent the button made finishes its first task with the crew runtime's own node calls:
    // the tags call needs agent:write, and a run with any refused call ends as refused.
    'test/e2e-basic-agents-first-task.ts',
    // Every `aimeat connect` subcommand but serve, plus config, config export/import, validate,
    // skill install and the screenshot worker's dry run, each spawned as the real binary against
    // the shared node. Eight to ten minutes, nearly all of it tsx cold-starting fifty-five children.
    'test/e2e-connect-cli.ts',
    'test/e2e-phase0.ts',
    // The semantic layer: the core ontology served at the namespace our own responses cite, and the
    // two doors that used to store an annotation naming a vocabulary nobody defined.
    'test/e2e-ontology.ts',
    // Who may set a schema lock on which pattern; a delete or a cortex deactivation removes only its own row.
    'test/e2e-schema-lock-rule.ts',
    // Who holds a lock: a CSM's, a wildcard over a deeper lock, a package's cortex, an erased account's.
    'test/e2e-schema-lock-holders.ts',
    // An ordinary account's lock holds that account's own records and no other account's (Core 6.6).
    'test/e2e-schema-lock-own-account.ts',
    // A closed thing and a made-up one give a stranger the same answer, over REST and MCP.
    'test/e2e-stranger-answers.ts',
    // The same question for the other kinds of things, one suite for each area (test/helpers/stranger/).
    'test/e2e-stranger-work.ts',
    'test/e2e-stranger-market.ts',
    'test/e2e-stranger-money.ts',
    'test/e2e-stranger-network.ts',
    'test/e2e-stranger-personal.ts',
    // Every list, search and tool that names nothing, with alice's closed things in the node.
    'test/e2e-stranger-lists.ts',
    'test/e2e-schema-lock-list.ts',
    // How many cortexes and extensions one account and one node hold (services/quota/install-quotas.ts).
    'test/e2e-install-limits.ts',
    'test/e2e-projects.ts',
    'test/e2e-portal.ts',
    'test/e2e-header-nav.ts',
    // Every API call the profile tabs make, 111 assertions of it. Registered in no runner since it
    // was written, which is also why 13 `assert(status < 500)` lines survived inside it.
    'test/e2e-profile-tabs.ts',
    'test/e2e-security.ts',
    'test/e2e-idempotency.ts',
    // Owns its server, twice: sealing is decided at boot from the environment, so it cannot be
    // switched on against the shared node here. It follows THIS runner's backend rather than
    // hardcoding sqlite, so the both-backends claim is real.
    'test/e2e-sealed-config.ts',
    'test/e2e-memory-namespaces.ts',
    // An agent reads back the person's memory it wrote, or is told which permission it lacks (seventh chat walk).
    'test/e2e-memory-read-back-as-owner.ts',
    // An agent's write under an app's key prefix names the owner_scope fix; a bound skill is told at publish.
    'test/e2e-app-prefix-owner-scope.ts',
    // A new skill bound to an app, published with no visibility, is public; an explicit one wins.
    'test/e2e-skill-bound-public.ts',
    // An app grant with contract:spend opens, reads, changes and completes a checkout (routes/commerce.ts).
    'test/e2e-app-checkout-scope.ts',
    // An app without the spend permission sells its own subscription; another app's plan is refused.
    'test/e2e-app-subscription-checkout.ts',
    'test/e2e-presigned-meta.ts',
    'test/e2e-memory-file-presigned.ts',
    'test/e2e-storage-visibility.ts',
    // GET /v1/pub ?filename= names the saved file (routes/storage-files.ts).
    'test/e2e-pub-filename.ts',
    // A file link opened in a new tab (no session) goes to /v1/file-open (middleware/file-open-redirect.ts).
    'test/e2e-file-open-link.ts',
    // Visibility 'organism:<id>' on memory records and stored files: members read, others refused.
    'test/e2e-audience-memory-files.ts',
    'test/e2e-subdomains.ts',
    'test/e2e-capabilities.ts',
    // The other side of the capability record: the fields the NODE writes about it. PUT merged the
    // whole body, so an owner could award themselves the operator's review.
    'test/e2e-capability-trust-guard.ts',
    // Updating the webhook a capability is invoked through, which is the field that decides where a
    // paying caller's payload is delivered.
    'test/e2e-capability-webhook-update.ts',
    // The ref of an extension-backed capability names an extension and an action, and invoke resolves
    // both before its loopback request (secaudit2026oct22).
    'test/e2e-capability-extension-ref.ts',
    // PUT /v1/capabilities/{id} takes the fields a capability's writer may set and no other key, and
    // the webhook policy reads the normalised source.
    'test/e2e-capability-update-fields.ts',
    // An MCP tool takes the fields its REST route takes, and refuses through the tool what the route
    // refuses (structure programme 2026-11, unit 3b).
    'test/e2e-agent-field-adds.ts',
    // An MCP tool and its REST route give one caller one answer: approvals, discovery, the roster, the
    // organism list, the file list, the sharing groups and an attached agent's role.
    'test/e2e-tool-route-parity.ts',
    // Whose consents a caller sees: an agent its own, an agent holding consent:read-as-owner the
    // account's, on GET /v1/consent, aimeat_consent_list and the consent-record resource alike.
    'test/e2e-consent-read-as-owner.ts',
    // Action "publish" on the generic approval route: what the publish route refuses, and the
    // designed use of the publish route and of the approval it files.
    'test/e2e-generic-approval-publish.ts',
    // A draft is reached by id only by its owner, the owner's agents and the operator (secaudit2026oct22).
    'test/e2e-capability-reach.ts',
    // What the registry answers somebody who does not own an entry, and the entry's life with its account.
    'test/e2e-capability-reader-view.ts',
    // Round 8, group memory-b: the side routes answer what the main route answers (secaudit2026oct26).
    'test/e2e-own-reach-oct26.ts',
    // A capability write stores only a visibility word the node knows (secaudit2026oct22).
    'test/e2e-capability-visibility-word.ts',
    'test/e2e-upload.ts',
    'test/cortex-ui-e2e.ts',
    // The cortex CORE suite, as opposed to cortex-ui above. Left out on 2026-07-10 over "2
    // pre-existing unrelated fails" and never picked back up, so 43 assertions about install,
    // lifecycle, schemas, prompts and cross-owner refusal ran nowhere for a month. One of those
    // two fails was real: a schema key_pattern of the form `chart:*` matched nothing, so every
    // schema a cortex pack declared validated nothing.
    'test/cortex-e2e.ts',
    // A cortex activation takes only a board its own account holds, and its deactivation deletes only
    // those (secaudit2026oct22).
    'test/e2e-cortex-board-ownership.ts',
    'test/e2e-cortex-parts-visibility.ts',
    // A cortex activation and a redeploy answer to the memory limits (security review portion 71, Q3).
    'test/e2e-cortex-memory-ceilings.ts',
    'test/openrouter.ts',
    // The audio/speech served libs and their sample files — also registered nowhere until now.
    'test/e2e-audio-speech.ts',
    'test/e2e-ai-transcribe.ts',
    'test/e2e-voice.ts',
    // A stored file carries its AI-provenance record: speech made public in place, uploads that
    // attach a record on REST, presigned and MCP, and the refusals (2026-10-08).
    'test/e2e-storage-file-provenance.ts',
    'test/e2e-ai-image.ts',
    // A record's disclosure decided for the item as it is served, and its words by medium.
    'test/e2e-ai-provenance-served.ts',
    // Who may state how content was made, and who reads the statement: the person, an app, an agent.
    'test/e2e-provenance-statement-rights.ts',
    'test/e2e-chat.ts',
    // The other half of e2e-chat: a node that HAS an agent. Runs its own nodes (from 28020)
    // with a fake ACP peer as goose, because AIMEAT_GOOSE_BIN is process-wide configuration.
    'test/e2e-chat-agent.ts',
    // One turn per conversation, Stop, a conversation deleted while it is answered, and the limits of the
    // chat, on a node of its own (28505) with the same stand-in and low limits (portion 42).
    'test/e2e-chat-turn-limits.ts',
    // Which key paid, road by road (the chat, a node AI call, an agent through /v1/llm, an agent's
    // own key, the shared chat key), read from the Authorization header a stand-in provider got.
    // Runs two nodes of its own (28350 and 28351) and the stand-in on 28352.
    'test/e2e-own-key-roads.ts',
    // e2e-llm-proxy was deleted on 2026-11-15: e2e-ai-provider-stub and e2e-own-key-roads prove the
    // same gate more deeply, and its two cases nothing else held moved into e2e-ai-provider-stub 1b.
    'test/e2e-message-transcript.ts',
    'test/ai.ts',
    'test/e2e-sharing-groups.ts',
    // The other half of the same feature: e2e-sharing-groups proves a group can be MANAGED,
    // this proves it grants a cross-owner read (and that removing a member takes it away).
    'test/e2e-group-sharing.ts',
    // A group record names its group, on every route that writes a memory record.
    'test/e2e-memory-group-binding.ts',
    // Sharing a KEY SPACE rather than one record at a time: a pattern covers keys written later,
    // one record can be in several shares, and both sides can see what was given.
    'test/e2e-key-space-shares.ts',
    'test/e2e-agent-tasks.ts',
    // The agent that ordered a task reads it and its events over REST, as aimeat_task_get lets it.
    'test/e2e-agent-task-orderer-read.ts',
    'test/e2e-agent-file-handoff.ts',
    'test/e2e-agent-schedules.ts',
    // One owner's share of the scheduler and the realtime rooms, each limit an operator setting (secaudit2026oct31w2).
    'test/e2e-owner-load-limits.ts',
    'test/e2e-agent-quality.ts',
    'test/e2e-agent-directives.ts',
    'test/e2e-agent-messages.ts',
    'test/e2e-messages.ts',
    'test/e2e-agent-dm.ts',
    // An agent that has the name of a removed one reads only its own direct messages (portion 31, D6).
    'test/e2e-agent-dm-new-agent.ts',
    'test/e2e-dm-send-as-owner.ts',
    // Group chat: open, invite, join, members, leave (wish-ryhm-keskustelu-viestit-puolelle).
    'test/e2e-group-chat.ts',
    'test/e2e-dm-delete-as-owner.ts',
    'test/e2e-dm-read-as-owner.ts',
    // An agent's MCP reads and writes as their REST twins: content risk on the owner's mailbox, a
    // stopped agent's own reads, the after-write effects of a value write (portion 15, 2026-12-15).
    'test/e2e-mcp-message-reads.ts',
    'test/e2e-inbox-organize.ts',
    'test/e2e-federated-namesake.ts',
    'test/e2e-federated-members-reads.ts',
    'test/e2e-federated-visitor-names.ts',
    'test/e2e-interactive-messages.ts',
    'test/e2e-broadcast.ts',
    'test/e2e-chat-capabilities.ts',
    'test/e2e-members.ts',
    'test/e2e-tracked-response.ts',
    'test/e2e-attachment-sweep.ts',
    'test/e2e-agent-services.ts',
    'test/e2e-prompt-modules.ts',
    // The prompt doors nothing had fetched: build-cortex, organism-setup, ai-instructions and the
    // organism instruction block, every query arm.
    'test/e2e-prompt-doors.ts',
    // The prompt arms beside them: the per-role surface handbook, the offerings page, the tier1
    // 301, draft-offer, the ?format=txt doors, the anonymous share text and the openclaw tier.
    'test/e2e-prompt-arms.ts',
    // The ideas the home offers: the seeded list in three languages, and an operator's broken edit.
    'test/e2e-home-ideas.ts',
    'test/e2e-integration-kit.ts',
    'test/e2e-inbox-cursor.ts',
    'test/e2e-unfurl.ts',
    'test/e2e-agent-telemetry.ts',
    'test/e2e-ledger.ts',
    'test/e2e-ledger-admin.ts',
    'test/e2e-agent-webhook.ts',
    'test/e2e-agent-skill-bundle.ts',
    'test/e2e-skills.ts',
    'test/e2e-agent-onboarding.ts',
    'test/e2e-agent-connect-email.ts',
    'test/e2e-agent-runtime-source.ts',
    'test/e2e-memory-bin.ts',
    'test/e2e-agent-me-and-discovery.ts',
    'test/e2e-ecosystem-app-foundation.ts',
    'test/e2e-ecosystem-automation.ts',
    'test/e2e-ecosystem-automation-recipe.ts',
    'test/e2e-ecosystem-events.ts',
    'test/e2e-ecosystem-capabilities.ts',
    'test/e2e-ecosystem-validation.ts',
    // An outside app's approval grants a word outside every wildcard only when the owner names it,
    // and its notification names the app as its sender (secaudit2026nov08 round 14).
    'test/e2e-ecosystem-own-tick-sender.ts',
    'test/e2e-agent-governance.ts',
    'test/e2e-workflows.ts',
    'test/e2e-workflows-human.ts',
    // A second start while a run is in flight SAYS it started nothing (skipped:true, the running
    // run's id, no feed row), and a definition marked `parallel` runs twice at once.
    'test/e2e-workflow-parallel.ts',
    // What an event hands the run it starts (event_* variables), the workspace.rows event with its
    // membership check, and `coalesce`: events during a run start exactly one more run when it ends.
    'test/e2e-workflow-events.ts',
    // The step kind a workflow was missing: an extension action, run on this node with no agent
    // online and no model in the path, gated by the same success_signal as every other step.
    'test/e2e-workflow-extension-step.ts',
    // `fresh` over a record no step writes asks the delete permissions of who saves and who starts, and a
    // review answer marks only the content that was asked about (security review portion 39).
    'test/e2e-workflow-authority.ts',
    // A workflow step's answer to an organism key meets the organism namespace rule (secaudit 2026-10, r66).
    'test/e2e-workflow-organism-writes.ts',
    // A workspace workflow: drafted by a member, published by a manager, each step done by the member it names.
    'test/e2e-workflows-team.ts',
    // A workspace workflow and the organism's groups over the node MCP, each read back by the member who needs it.
    'test/e2e-workflows-team-mcp.ts',
    // The member who published a workspace workflow leaves: their copy runs and shows nothing, a manager
    // publishes again; a publish names the draft it read; a question goes to those who read the workspace.
    'test/e2e-workflows-team-holder.ts',
    // The record a question is about, a paused timer after a save, the activity rows of an agent's MCP calls,
    // and a sub-workflow of a workspace the saver does not read.
    'test/e2e-workflows-save-rights.ts',
    // The daily limit a member may put on their consent to a step: a full day waits, and only the member sets it.
    'test/e2e-workflows-daily-limit.ts',
    // The workflow tools over the node MCP answer as their REST routes do; a read-only agent changes nothing.
    'test/e2e-workflows-mcp-tools.ts',
    // Owns its node on 28521 and boots one database three times: a run is a row of the run table and
    // survives a restart, a run an older node kept in memory moves at start, and a key that is no run
    // is one Security page incident (workflow pipelines plan, L1).
    'test/e2e-workflow-run-table.ts',
    // A run's log (ajokirja) for a personal and a workspace workflow, its export and its refusals, why a
    // step failed, the retry's feedback, the reported model and the workspace rule that requires it
    // (workflow pipelines plan, L2). Its fake model endpoint on 28783.
    'test/e2e-workflow-run-log.ts',
    // Loops over a block of steps: for and while, the limit question and its three answers, nested loops,
    // a round's feedback, a workspace workflow's loop and a restart mid-loop (workflow pipelines plan, L3).
    // Its fake model endpoint on 28641 and its own node on 28642.
    'test/e2e-workflow-loops.ts',
    // Joins over predecessors (any, count, rest cancel, JOIN_UNREACHABLE) and fan-out over a list: an agent
    // step's branches, an empty list, LIST_TOO_LONG, an ai step's branches, a fan-out inside a loop and a
    // workspace workflow's fan-out (workflow pipelines plan, L4). Its fake model endpoint on 28813.
    'test/e2e-workflow-fanout.ts',
    // The cost guards on paid loops and fan-outs: the cap required, the confirmed price past 20 runs, 80 %, the
    // pause at the cap, no progress, an agent loop's tasks and reported cost (workflow pipelines plan, L4b). Fake model on 28915.
    'test/e2e-workflow-cost-guards.ts',
    // Sub-workflow steps: the bound version, the contract diff and CONTRACT_BROKEN, compare and fork, a cycle and a sixth
    // level refused, a workspace child in another workspace, the cancel and the cost cap over the tree, a restart while a
    // parent waits (workflow pipelines plan, L5). Fake model on 28931, its own node on 28932.
    'test/e2e-workflow-subflows.ts',
    // The integrity check and graph (loose ends, CHILD_OUTPUT_MISSING, read authority, Mermaid) and the health's metrics
    // from the run log (rounds, first-pass rate of a while loop sent back) (workflow pipelines plan, L6). No port of its own.
    'test/e2e-workflow-integrity.ts',
    // An organism's groups follow the groups an identity provider's directory pushes over SCIM, in three modes.
    'test/e2e-organism-directory-groups.ts',
    // The sandbox demos (pnpm sandbox --demo) run against this node twice: what each promises, and nothing added the second time.
    'test/e2e-sandbox-demos.ts',
    // Self-spawns its own node with the publish gate on, port 28949 (E2E_UNATTENDED_GATE_PORT): an
    // extension's files and data packages, and a workflow's datapackage step, meet the publish gate
    // (secaudit 2026-10, v68, v69).
    'test/e2e-unattended-publish-gate.ts',
    // Self-spawns its own node twice on one database, port 28987 (E2E_TASK_KEEP_PORT): an app grant
    // made before the update keeps a task's title and reason in the event record (secaudit 2026-10, v89).
    'test/e2e-account-events-task-keep.ts',
    // Self-spawns its own node twice on one database, port 28995 (E2E_EXT_CALLER_KEEP_PORT): the apps,
    // agents, ecosystem apps and access tokens that called an extension before the update keep its use.
    'test/e2e-ext-caller-scopes-keep.ts',
    // Self-spawns its own node with AIMEAT_MCP_ENFORCE_SCOPES=false, port 28991 (E2E_MCP_WARN_ONLY_PORT):
    // warn-only keeps the words no wildcard carries on the node MCP surface (secaudit2026oct22).
    'test/e2e-mcp-warn-only-scopes.ts',
    // The realtime rooms and the WebSocket at /v1/realtime/ws: every route, every message type and
    // every refusal on the upgrade. Nothing had ever opened that socket.
    'test/e2e-realtime-rooms.ts',
    // A room socket closes once its session is signed out (auth/socket-credential-watch.ts).
    'test/e2e-realtime-signout.ts',
    // A browser stops being a push device when the person signs out in it (security review, item 32.1).
    'test/e2e-push-signout.ts',
    // Encrypted chat for an account of the node, with anonymous chat off: the ticket path and the mode
    // the /v1/echat page names.
    'test/e2e-realtime-echat-signin.ts',
    'test/e2e-public-activity.ts',
    'test/e2e-public-totals.ts',
    'test/e2e-cortex-upload-ownership.ts',
    // QA audit 2026-10, W27: every MCP tool no E2E suite called gets a call and a refusal, through
    // the node MCP endpoint with an agent that holds exactly the scopes the case needs
    // (test/helpers/mcp-session.ts). scripts/check-mcp-test-calls.ts holds the count.
    'test/e2e-mcp-organism-admin-tools.ts',
    // Teams: setup with a dry run, leads, invitations, status and the team lines (services/team/).
    'test/e2e-team-setup.ts',
    'test/e2e-team-changes.ts',
    'test/e2e-team-governance.ts',
    // A member's work reaches the team (proposals only they see), and the message that starts a team.
    'test/e2e-team-work.ts',
    // A team belongs to a unit: its blockers go up, the unit's decisions come down.
    'test/e2e-team-unit.ts',
    'test/e2e-team-handovers.ts',
    'test/e2e-team-tools.ts',
    // The permission to use AI on an organism's material, followed when an AI reads.
    'test/e2e-ai-permission.ts',
    // Which copy of an organism's record counts: the team record, the onboarding record, the README,
    // the registry; a role change keeps what was set; side routes of a workspace a member may not read.
    'test/e2e-organism-meta-copies.ts',
    // The inventory of AI tools: what tried to connect, the operator's list of approved programs, the
    // onboarding answers as sums, the CSV import and the invitation (services/ai-tools-inventory/).
    'test/e2e-ai-tools-inventory.ts',
    // The AI rules of an organism and a workspace: an agent's act waits for a person by the level, a
    // workspace only tightens, the node's floor holds (services/place/agent-policy.ts).
    'test/e2e-agent-policy.ts',
    // What an approval says to its approver: the title, the place, what changed and the requester's
    // note (services/organism/operations/approval-context.ts).
    'test/e2e-approval-context.ts',
    'test/e2e-value-signals.ts',
    // The time the person's value report counts as saved: goal baselines and default minutes per kind.
    'test/e2e-value-owner-report.ts',
    // The approvals export: who approved or declined what, on three reaches, with a signed checksum.
    'test/e2e-approvals-export.ts',
    // The privacy proof: an account's facts of where its data was, the node-signed proof and its
    // public address, the refusals (NextGen 2026-12 #2). Runs its own node with a fake AI provider (29115).
    'test/e2e-privacy-proof.ts',
    // The AI Act status: a company's and the node's rows of obligation, evidence and gap, a person's
    // own AI onboarding, every refusal (NextGen 2026-12 #3).
    'test/e2e-ai-act-status.ts',
    // Agent mandates: made in person, prepared by an agent, shown, checked in public, withdrawn, and
    // every refusal (NextGen 2026-12 #4).
    'test/e2e-agent-mandate.ts',
    // Agents in an organisation's security tools: the SIEM kinds agent and stop on a syslog receiver
    // (29117), and the read-only SCIM agent list fenced to each connection (NextGen 2026-12 #14).
    'test/e2e-siem-agent-events.ts',
    // The node's event targets and the operator alerts: a webhook and a syslog receiver of the suite's
    // own, the queue across a receiver's pause, the kind ops, and REST, MCP and the CLI handler.
    'test/e2e-event-targets.ts',
    // What an operator does with a security incident, a notice and an event target is in the operator's
    // log with the exact principal, and the person's erasure takes them out of the incident.
    'test/e2e-incident-operator-trail.ts',
    // The usage watch on a node of its own: a simulated attack of each of the twelve kinds gives its
    // finding, harmless traffic does not, and the operator investigates on REST, MCP and the CLI.
    'test/e2e-usage-watch.ts',
    // The usage watch's findings out through the security export: the four formats on syslog, the
    // signed webhook, the part export off, and a broken receiver recorded as a finding.
    'test/e2e-usage-watch-export.ts',
    // The usage watch's steps on simulated attacks: a network blocked and slowed, an account limited
    // to reading after approval, an agent stopped, an outside tool's request, and every one lifted.
    'test/e2e-usage-watch-steps.ts',
    // What a person keeps while a step holds: reading on REST and MCP alike, the export, the erasure of
    // the account, and the sign-in from a blocked network.
    'test/e2e-usage-watch-limited.ts',
    // A block of mail sending holds every way an account sends mail out, and nothing the node sends a
    // person about their own account.
    'test/e2e-mail-sending-block.ts',
    // A leaving person's handover: topics, the decision in person, the team's documents, the
    // operator's counts and the topics it cannot open (NextGen 2026-12 #18).
    'test/e2e-handover.ts',
    // Stop all, its dry run and its drill on the own, place and node reaches, and who may start
    // agents again (NextGen 2026-12 #20).
    'test/e2e-agent-stop-all.ts',
    'test/e2e-mcp-workspace-content-tools.ts',
    'test/e2e-mcp-memory-misc-tools.ts',
    // An answer with another account's text carries the notice, and parses as before.
    'test/e2e-others-text.ts',
    'test/e2e-agent-presence-choice.ts',
    'test/e2e-mcp-operator-site-tools.ts',
    'test/e2e-mcp-compliance-tools.ts',
    // One use case changed, added (from the draft or as a new one) or removed on REST, the node MCP and the CLI handler,
    // and an app's delete taking its entry with it.
    'test/e2e-compliance-usecase-patch.ts',
    // The compliance records keep what somebody stored: the version of a whole write, who sent an answer,
    // what the node logged or a person confirmed, on REST, the node MCP and the CLI handler.
    'test/e2e-compliance-integrity.ts',
    // How long a stored compliance report is kept, who changes the time, and an erased account's name in one.
    'test/e2e-compliance-report-retention.ts',
    // The operator's agent deletes another account's app over MCP and the CLI handler.
    'test/e2e-operator-app-delete-mcp.ts',
    'test/e2e-mcp-admin-tools.ts',
    // aimeat_admin_usage takes the report parameters GET /v1/admin/usage/summary takes, on the node
    // MCP endpoint and the CLI dispatch; with none it still answers the AI-cost page.
    'test/e2e-mcp-admin-usage-reports.ts',
    'test/e2e-mcp-ai-tools.ts',
    // Reference pictures and a mask on the image AI: what OpenRouter, the OpenAI type and an
    // OpenAI-compatible server receive, and the refusals that send nothing (Comicland v3 A-1, A-2).
    'test/e2e-ai-image-references.ts',
    // The generation rules (people only in an artistic style): node, owner, exception, the owner's
    // one-picture bypass, an agent's refused bypass, and the rules in every picture's record.
    'test/e2e-ai-gen-rules.ts',
    // An ecosystem app's AI calls: the owner's app under the owner's rules, paid by the owner
    // (secaudit2026nov02d round 13).
    'test/e2e-ai-ecosystem-caller.ts',
    'test/e2e-mcp-mail-connection-tools.ts',
    'test/e2e-mcp-proxy-tools.ts',
    'test/e2e-mcp-owner-only-parity.ts',
    // The writing verbs of one path admit the same callers, the looser deciding (decision 13a).
    'test/e2e-verb-parity-unified.ts',
    'test/e2e-mcp-agent-self-tools.ts',
    'test/e2e-mcp-v2-tools.ts',
    'test/e2e-mcp-crew-schedule-tools.ts',
    'test/e2e-mcp-package-tools.ts',
    // QA audit 2026-10, W29: the refusals and rows chapters 3.2 and 3.4 of the audit found untested.
    'test/e2e-oauth-consent-refusals.ts',
    // Claude Code could not sign in to aimeat.io: a loopback redirect on a run-time port (RFC 8252 §7.3).
    'test/e2e-mcp-oauth-loopback.ts',
    'test/e2e-session-forgery.ts',
    'test/e2e-scope-ceiling.ts',
    'test/e2e-flag-review.ts',
    // What a flag changes for readers: one person and their agents count once toward a board hide, and
    // a memory record leaves discovery only on review or the threshold (secaudit2026oct31w2 round 10).
    'test/e2e-flag-counting.ts',
    // The screenshot of an app that opens for fewer people follows who may open it, unless its owner
    // shows it to everyone (secaudit2026oct31w2 round 10, W2-12).
    'test/e2e-app-screenshot-access.ts',
    // An app's guided tour: publish reads and checks its aimeat-tour block, and the owner's switch for
    // the one-time invitation reaches the served page (wish-opastettu-kierros-sovelluksiin-monikielinen-tutorial-ja-oma-).
    'test/e2e-app-tour.ts',
    // An agent sets its owner's app icon over MCP from a file it stored, and marks answers who can
    // install the app (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti).
    'test/e2e-app-icon-upload.ts',
    // An app's version list answers what the app's read answers for that caller, and carries no
    // content (codebase analysis 2026-11-03, item A1).
    'test/e2e-app-versions-access.ts',
    // The routes that describe one app answer what the app's read answers for that caller
    // (security review portion 22).
    'test/e2e-app-side-read-gates.ts',
    // An app's roadmap, feedback, workspace links, listing, WebMCP listing and bundled agent follow
    // its hide and its audience (security review portion 23, the decisions of 2026-12-17).
    'test/e2e-app-audience-gates.ts',
    // A builder's answer names the builder and counts against a send limit, a builder keeps open
    // criteria, and the config, data map, detail and skills list follow the app's audience (security
    // review portion 23).
    'test/e2e-app-services-gates.ts',
    // A builder's update is not refused for what only the owner writes, a bound skill takes the app's
    // audience, and removing a criterion is the owner's act (security review portion 24, decisions a, d, e).
    'test/e2e-app-owner-acts.ts',
    // One exposure decision on every path that stores an app: a republish that removes the code, a
    // backup restored as a new app, a fork under a label's cap (security review portion 24, fix agent FY1).
    'test/e2e-app-exposure-paths.ts',
    // What a reader learns of an organism through apps: the app list names a private organism to its
    // members only, and the wall names the teams the reader shares (security review portion 24, FY2).
    'test/e2e-app-organism-reads.ts',
    // An app's access code cannot be guessed, and a hidden app sells nothing new (security review
    // portion 22, F-b23b94a075, F-8caf6a103a).
    'test/e2e-app-code-guesses.ts',
    'test/e2e-app-hidden-sale.ts',
    // A lineage tree and a forks list name only the forks the reader may open (portion 22, F-8436852617).
    'test/e2e-app-lineage-nodes.ts',
    'test/e2e-maintenance-access.ts',
    // A maintenance stop made by the CLI (another process) reaches the running node (codebase analysis 2026-11-03, A8).
    'test/e2e-maintenance-cli.ts',
    // The only operator, without phone and backup codes, gets back in with `aimeat totp-reset` on the server.
    'test/e2e-totp-reset-cli.ts',
    // A node started with what `aimeat init` writes for an organisation: usable, and closed to outsiders.
    'test/e2e-init-organisation.ts',
    // The liveness and readiness probes, and /v1/health as before (codebase analysis 2026-11-03, HA stage 1).
    'test/e2e-health-probes.ts',
    // GET /v1/build says when the boot seeding has settled, and the runner waits for it before the
    // first test, so a suite never races a seeder (the seeding bullet of docs/pitfalls.md §19, now deleted).
    'test/e2e-boot-seeds-settled.ts',
    // A stop drains first: a request in flight finishes, readiness 503, live streams end, exit 0 (HA stage 1).
    'test/e2e-graceful-shutdown.ts',
    // Two processes started together on one empty PostgreSQL database both boot (the boot lock; HA stage 1).
    'test/e2e-boot-lock.ts',
    // Two processes of one node on one PostgreSQL database: the event bus over LISTEN/NOTIFY carries a
    // write, a peer removal and a setting to the other process, and a write starts its work once (HA stage 2).
    'test/e2e-two-process-bus.ts',
    'test/e2e-package-update-widening.ts',
    // A package names another in expects.packages and uses its extension copy: one copy per product (package-dependencies.ts).
    'test/e2e-package-dependencies.ts',
    'test/e2e-memory-bin-purge.ts',
    'test/e2e-docsign-caller-refusals.ts',
    'test/e2e-refusals-apps.ts',
    'test/e2e-refusals-apps-2.ts',
    'test/e2e-refusals-apps-3.ts',
    'test/e2e-docsign-validation.ts',
    'test/e2e-docsign-changes.ts',
    'test/e2e-docsign-trust-path.ts',
    'test/e2e-docsign-requests.ts',
    'test/e2e-classified-copies.ts',
    // The purpose suites (PURPOSE_SUITES below): a designed use of AIMEAT, end to end, named in each title.
    'test/e2e-purpose-shared-extensions.ts',
    'test/e2e-purpose-owner-reach.ts',
    'test/e2e-purpose-visitors.ts',
    'test/e2e-purpose-update-keeps.ts',
    'test/e2e-purpose-agent-work.ts',
    'test/e2e-purpose-access-request.ts',
];

/**
 * THE GUARD TIER — the suites CI runs after every push, and that a red CI run on main names.
 *
 * Both E2E steps in .github/workflows/ci.yml carried `continue-on-error: true` from the day they were
 * added, so a red sweep has never blocked anything: the whole suite was advisory, and improving it
 * was volunteer work. Removing that flag from the full sweep is not the fix — it takes about two
 * hours, the runner's own database-cleanup race can hand one suite the previous one's data
 * (docs/pitfalls.md §18), and a gate that is slow and occasionally wrong gets switched off again
 * within a week.
 *
 * So a small tier blocks instead. Membership is one question: does a failure here mean a principal
 * can reach money, an identity, or another account's data that they must not? Everything below either
 * asserts a refusal or asserts an isolation boundary. Measured 2026-08-15 on both backends: 407
 * assertions, under a minute — cheap enough that nobody has a reason to skip it.
 *
 * A suite named here that is not in ALL_SUITES exits 1 rather than running fewer tests quietly, which
 * is what a rename would otherwise do. Adding to this list is welcome; removing from it is a decision
 * to stop guarding something, and the reason belongs in the commit that does it.
 *
 * THE TWO THAT WERE HELD BACK ARE IN. e2e-money-audit and e2e-zip-security were kept out on
 * 2026-08-15 because their result depended on what had run before them: both need an operator, and
 * both get one by registering the first owner on the node, which routes/ghii/register-login.ts
 * promotes only while no operator exists yet.
 *
 * That was not the flake it looked like. e2e-money-audit boots a node of its OWN, and nothing pinned
 * AIMEAT_SQLITE_PATH, whose default in config.ts is `./data/aimeat.db` — so on the sqlite backend
 * that node never touched the test database at all. It ran against the DEVELOPER'S working node:
 * 242 owners measured in that file, 241 of them from past runs of this one suite, and the seed
 * account of its first ever run still holding the operator role, which is why every run after that
 * one failed the same 18 assertions. run-e2e-server.ts pins the path now and the suite takes a
 * private file of its own; both suites are green repeatedly on both backends.
 */
const GUARD_SUITES = [
    'test/e2e-app-publish-scopes.ts',       // app:write on all three publish doors; 3 isolated green runs per backend
    'test/e2e-account-security-gate.ts',    // the doors back INTO the account: password, recovery, 2FA, deletion
    'test/e2e-organism-scope-gate.ts',      // organism:write means the same thing on the HTTP door and the tool surface
    'test/e2e-write-guards.ts',             // which principal may write into which namespace
    'test/e2e-security.ts',                 // the cross-cutting refusals: auth, injection, traversal, rate limits
    'test/e2e-mcp-cross-owner.ts',          // one owner's agent reaching another owner's data through MCP
    'test/e2e-app-grants.ts',               // the scope fence around an app grant, the one principal requireScope stops
    'test/e2e-agent-token-revocation.ts',   // revoking a credential actually ends it
    'test/e2e-memory-namespaces.ts',        // owner, ext: and eco: namespaces stay apart
    'test/e2e-anonymous-identity-leaks.ts', // what an unauthenticated caller can learn about who exists here
    'test/e2e-mcp-scopes.ts',               // the tool surface is filtered by the words the owner ticked
    'test/e2e-board-access.ts',             // reading, posting and replying on a board you were not let into
    'test/e2e-storage-visibility.ts',       // private, shared and public files, and who may fetch which
    'test/e2e-money-audit.ts',              // no path mints, double-spends or bills the wrong account
    'test/e2e-zip-security.ts',             // an uploaded archive cannot write outside where it was unpacked
    'test/e2e-federation-contact-link.ts',  // a contact link carries messages and refuses every other door
    'test/e2e-federation-peer-limits.ts',   // a member peer's limits, and the package repository doors' refusals (QA audit 2026-10-16)
    'test/e2e-federation-relay-claim.ts',   // a receiving node refuses a relay from a peer it demoted
    'test/e2e-static-hardening.ts',         // a dotfile (.env, .env~, .git/) is refused before any static handler
    'test/e2e-owner-deactivation.ts',       // deactivating an account ends every credential family, now (BR-04)
    'test/e2e-saml-login.ts',               // the organisation sign-in doors: who signs in, and every refusal (BR-04)
    'test/e2e-scim-users.ts',               // a directory drives accounts; connection isolation and the operator fence (BR-04)
    // ── Promoted 2026-09-04, each one earned by §18: alone, on a freshly deleted database, three
    // consecutive identical green runs on BOTH backends. The tier's question is unchanged — does a
    // failure here mean a principal can reach money, an identity, or another account's data that
    // they must not? Everything below answers yes.
    'test/e2e-app-members.ts',              // who is approved into an app, and who is handed free access to what its owner sells
    'test/e2e-invitations.ts',              // an invitation is a capability: the email binding, and who may spend it
    'test/e2e-invite-grants.ts',            // what an accepted invitation actually grants, and what it must not
    'test/e2e-registration-mode.ts',        // open, invite-only, closed: which road into this node is open right now
    'test/e2e-access-tokens.ts',            // a PAT is a credential the human minted; its scopes, its ceiling, its end
    'test/e2e-auth-lib.ts',                 // the sign-in library itself: what a wrong credential gets
    'test/e2e-auth-tarpit.ts',              // repeated failures slow down instead of answering faster
    'test/e2e-knowledge.ts',                // the operator's moderation record, and whose packages a caller may read
    'test/e2e-app-store-license.ts',        // buying spends the human's morsels; who may, and what a licence follows
    'test/e2e-commerce.ts',                 // the checkout rail: who pays, how much, and who is refused
    'test/e2e-exchange.ts',                 // what a seller sells, what a contract entitles, and what it does not
    'test/e2e-beneficiary-split.ts',        // where the money goes after a sale, and who may change that
    'test/e2e-finance.ts',                  // the ledger a person reads about their own money
    'test/e2e-mcp-commerce.ts',             // the same money doors over MCP, which is a different surface with the same rules
    'test/e2e-mcp-beneficiary.ts',          // …and the payout half of it
    'test/e2e-catalogue-identity.ts',       // a published action carries the RESOLVED identity, never the raw sub
    'test/e2e-app-origin.ts',               // an app's own subdomain is a security boundary, not a convenience
    'test/e2e-app-fork.ts',                 // forking someone else's app: what comes with it and what must not
    'test/e2e-subdomains.ts',               // which host serves what, and what a wrong host must not reach
    'test/e2e-contacts.ts',                 // who may see that a person exists here, and who they know
    'test/e2e-key-space-shares.ts',         // a share is a key-prefix grant; its edges are the whole of it
    'test/e2e-organism-membership.ts',      // membership decides every organism read; joining, leaving and being removed
    'test/e2e-workspace-public-sharing.ts', // what "public" means for a workspace, one object at a time
    'test/e2e-mcp-workspaces.ts',           // the same workspace fences over MCP
    'test/e2e-mcp-organism-namespace.ts',   // an organism's namespace stays its own on the tool surface
    'test/e2e-mcp-knowledge.ts',            // knowledge packages over MCP, including whose a caller may reach
    'test/e2e-mcp-extensions.ts',           // installing and invoking an extension through the tool surface
    'test/e2e-mcp-agent-tasks.ts',          // an agent's tasks are its own; the tool surface must agree
    'test/e2e-agent-tasks.ts',              // …and the HTTP door that says the same thing
    'test/e2e-agent-v2.ts',                 // the Agent v2 identity: enrolment, run mode, and what each is allowed
    'test/e2e-agent-v2-tasks.ts',           // v2 task lifecycle across principals
    'test/e2e-agent-v2-a2a.ts',             // an agent on ANOTHER node, and what a cross-node caller may do here
    'test/e2e-workflows-human.ts',          // a parked question waits for a person; who may answer it
    'test/e2e-iam-extension.ts',            // the permission model an app runs on, and the admin surface behind it
    'test/e2e-skills.ts',                   // a published skill is readable by design; what stays private is the point
    'test/e2e-designbook.ts',               // proposing and adopting shared design decisions across owners
    'test/e2e-packages.ts',                 // a package crosses an owner boundary; every edge of that crossing
    'test/e2e-companies.ts',                // a company record and who may speak for it
    'test/e2e-connections.ts',              // an outside account connected to this one: tokens, scopes and revocation
    'test/e2e-compliance-report.ts',        // the report reaches every account, so the word for it is outside the wildcard
    'test/e2e-admin-features.ts',           // the operator surface, and every non-operator refused at it
    'test/e2e-ai-provenance.ts',            // what a record claims about who wrote something
    'test/e2e-ai-provenance-agent-plane.ts',// …as an agent sees it
    'test/e2e-ai-provenance-surfaces.ts',   // one record read four ways, and the identical 404 that hides the rest
    'test/e2e-extension-workspace.ts',      // a sandboxed script reaching a workspace as its caller: membership, scope, schema, version, budget
    // Earned 2026-09-06 the way the rule says: alone, on a freshly deleted database, three
    // consecutive 31-of-31 runs on BOTH backends, counts identical. Twenty-one of its assertions
    // are a refusal or an isolation boundary, and the tier's question is answered yes: this
    // extension makes the node call an outside address and carry the owner's credential while doing
    // it, so its allowlist, its scope gate, its per-owner separation and its secret handling are
    // exactly what must not regress.
    'test/e2e-living-hooks.ts',             // where the node may call out, on whose word, with whose secret
    // Earned 2026-09-06 the way the rule says: alone, on a freshly deleted database, three
    // consecutive 33-of-33 runs on BOTH backends, counts identical. Twenty-four of its assertions
    // are a refusal or an isolation boundary, and the tier's question is answered yes twice over —
    // a row here is a live credential to somebody else's service, so its scope gate, its per-owner
    // separation and the promise that no surface reads a value back are the whole of it. The
    // resolution half is the other half: the node carries the owner's key out through a sandboxed
    // script that must never be able to see it.
    'test/e2e-secrets.ts',                  // the owner's vault: what is stored, who may touch it, and who never sees it
    // Coverage tranche 2, promoted 2026-09-09 the way the rule says: each alone, on a freshly deleted
    // database, three consecutive green runs on BOTH backends, per-suite counts identical between
    // them (168 runs, zero flakes). They are the suites that found 22 defects on their first day,
    // most of them an identity compared in the wrong alphabet or a guard that could not fire, and
    // about a third of their assertions are refusals or isolation boundaries. The own-node ones
    // (mailbox-push 28312-28313, setup-and-verification 28320, genesis-federation 28321,
    // settlements-sync 28322-28323, publish-upstreams 28317) sit in lane 0 like their siblings.
    'test/e2e-account-doors.ts',            // the GHII register/login validators and the whole agent lifecycle surface
    'test/e2e-admin-doors.ts',              // the operator doors: who may open them and what each refuses
    'test/e2e-admin-doors-2.ts',            // roles grant/revoke with live roles, the last-operator guard, setup/token
    'test/e2e-ai-provider-stub.ts',         // the AI provider road with a fake upstream: key handling, modality, refusals
    'test/e2e-appeals.ts',                  // a flag is raised, its owner appeals, the organism admin reviews; every refusal
    'test/e2e-core-jobs.ts',                // the scheduled jobs an operator can trigger, and who cannot
    'test/e2e-directory-index.ts',          // the people directory: consent gate, radius and keyword search
    'test/e2e-extension-doors.ts',          // extension instances, secrets masked, cross-owner 403s and 404s
    'test/e2e-federated-session.ts',        // a visitor from another node: scope, attestation, push-home signature
    'test/e2e-federation-settlements-sync.ts', // signed settlements, routing, cross-node templates, the sync services
    'test/e2e-genesis-federation.ts',       // peering, signed catalogue ingest, cross-genesis reads, subscriptions
    'test/e2e-iam-generated-extension.ts',  // the generated IAM gate: what the matrix admits and refuses
    'test/e2e-mailbox-push.ts',             // web push and mail notifications on an own node: endpoints, prune, quiet hours
    'test/e2e-mcp-core-doors.ts',           // the work lifecycle, memory owner-scope branches, both resource templates
    'test/e2e-mcp-dm-datapackage.ts',       // the DM tools with their refusal arms, and the data-package pair
    'test/e2e-mcp-exchange.ts',             // offerings, needs, bids and contracts on the tool surface
    'test/e2e-mcp-extensions-apps.ts',      // extension and app tools: refusal arms, presigned roads, drafts
    'test/e2e-mcp-groups-shares.ts',        // sharing groups: who is in, who may read, the refusal codes
    'test/e2e-mcp-onboarding.ts',           // the onboarding ladder an agent climbs, one confirmation at a time
    'test/e2e-mcp-packages-tools.ts',       // package tools and the tool catalogue on the MCP surface
    'test/e2e-mcp-proxy.ts',                // the remote MCP proxy: attach, list, call, the fences, off and gone
    'test/e2e-memory-doors.ts',             // bulk, export, import, bulk-delete, discover, copy, TTL, CORS, the bin
    'test/e2e-organism-membership-doors.ts', // members hidden, review, promote/demote, transfer, owners, invitations
    'test/e2e-owner-export.ts',             // one export, every section, and who may ask for it
    'test/e2e-package-components.ts',       // msm and memory components: register, fetch, delete, the parse ladder
    'test/e2e-prompt-arms.ts',              // the prompt doors' arms: surfaces, redirects, text format, tiers
    'test/e2e-prompt-doors.ts',             // the prompt doors: what is public, what needs a token, what is refused
    'test/e2e-publish-upstreams.ts',        // the publish recipes against fake upstreams on an own node
    'test/e2e-setup-and-verification.ts',   // the setup wizard on fresh nodes, and the verification doors
    // The suites that carry the September 2026 security fixes, promoted 2026-09-26 the way the rule
    // says: each alone, on a freshly deleted database, three consecutive green runs on BOTH backends,
    // per-suite counts identical between them (41 suites, 1055 assertions a run, 252 runs). Each holds
    // a refusal or an isolation boundary those fixes added (secaudit 2026-09); until now only the
    // nightly sweep ran them. e2e-federated-namesake failed one run in six on its GET sweep, which read
    // /v1/health's own uptime tick as a difference between callers; the sweep leaves those figures out
    // now, and the suite then earned its three runs on each backend. The own-node ones (ai-decide
    // 28436, app-frame 28266, app-silent 28264, connect-serve-loopback 28412, mail-connections 28286,
    // operator-admin-migration 28447, personal-tunnel 28299, sealed-config 28291) sit in lane 0.
    'test/e2e-admin-federation-page.ts',    // the operator's federation read, and every non-operator refused at it
    'test/e2e-admin-hooks-page.ts',         // what a gate is bound to; a bare action id is bound as the one it names
    'test/e2e-admin-knowledge-page.ts',     // the operator's knowledge read, and a door held to its own schema
    'test/e2e-admin-memory-page.ts',        // the operator's doors into anybody's memory, and the owner told of each read
    'test/e2e-admin-security-page.ts',      // the Security page's read and incident actions, the operator's alone
    'test/e2e-ai-decide.ts',                // the decision provider: which records a run may read, and who reviews
    'test/e2e-ai-provenance-connector.ts',  // a declaration through the connector reaches the node, or the caller is told
    'test/e2e-app-access-code.ts',          // a code-protected app: who gets in without the code, and who never does
    'test/e2e-app-dev-grant.ts',            // who besides the owner may build an app, and every refusal around it
    'test/e2e-app-frame.ts',                // an app on a shared node without an app origin runs in an isolated frame
    'test/e2e-app-grants-tasks.ts',         // an app grant drives its own owner's agents, and nothing more
    'test/e2e-app-legal.ts',                // an app's legal pages run sandboxed, and only its owner writes them
    'test/e2e-app-marks.ts',                // an owner's marks and reviewer, and what the served bytes carry
    'test/e2e-app-publish-provenance-doors.ts', // one provenance answer, whichever door publishes
    'test/e2e-app-roadmap.ts',              // the roadmap and its publish gate; the owner's views stay the owner's
    'test/e2e-app-rows.ts',                 // an app reaching an organism row space needs both hands
    'test/e2e-app-silent.ts',               // the silent app sign-in: only the owner's own app gets a grant
    'test/e2e-app-visitors.ts',             // an app's visitors as counts, never names
    'test/e2e-apps.ts',                     // the app version lifecycle, and publishing into another owner's bucket
    'test/e2e-broadcast.ts',                // one sender's messages and broadcasts share one limit
    'test/e2e-component-versions.ts',       // a kept version is an address; other code under it is refused
    'test/e2e-connect-serve-loopback.ts',   // the connector's loopback daemon admits only who holds its secret
    'test/e2e-cortex-upload-ownership.ts',  // a cortex upload writes only its uploader's own libs
    'test/e2e-data-map.ts',                 // an app's data map; the owner's own findings stay the owner's
    'test/e2e-federated-namesake.ts',       // a visitor named like a local account reaches nothing of hers
    'test/e2e-mail-connections.ts',         // a connected mailbox: its tokens, its aliases and the two send doors
    'test/e2e-mail-read-consent.ts',        // reading a connected mailbox takes its own word, which the owner gives
    'test/e2e-memory-federation-remote.ts', // the home user's remote list and pull, and nobody else's
    'test/e2e-notifications.ts',            // a notification reaches only its own owner; the node writes its buttons
    'test/e2e-operator-admin-migration.ts', // operator:admin goes to the operator's full-access agents alone, once
    'test/e2e-organism-workspace-access.ts', // a workspace's content only after its creator approves, on every door
    'test/e2e-outbound.ts',                 // the outbound door: contacts, the policied send, no account link to an app
    'test/e2e-package-install-requests.ts', // an agent's package install becomes a request its owner answers
    'test/e2e-passkeys.ts',                 // a passkey is the account holder's own, and every refusal on the way
    'test/e2e-personal-tunnel.ts',          // the personal tunnel: which token may upgrade, and whose node it serves
    'test/e2e-sealed-config.ts',            // the settings the node's starter sealed stay read-only to every operator
    'test/e2e-themes.ts',                   // a theme and its CSS: who may change them, and what they reach
    'test/e2e-upsert.ts',                   // a redeploy in place keeps the version it deploys
    'test/e2e-workflows.ts',                // a run's spending limit, and the local session the workflow doors take
    'test/e2e-workspace-member-changes.ts', // a plain member changes a workspace only under its rule
    'test/e2e-workspace-rows.ts',           // row spaces: the manifest gate, and who may append and read
    // Promoted the way the rule says: alone, on a freshly deleted database, three consecutive 16-of-16
    // runs on BOTH backends. The identity work keeps touching the paths it drives (a message to a person
    // on another node, the first-contact gate there, a block, a message to an agent there), and nothing
    // ran it on a push, only the nightly sweep. It boots its own nodes on 28270, 28271 and 28405, in
    // one process, so it sits in lane 0.
    'test/federation-messages.ts',          // a message crosses to the right mailbox on the other node; a stranger is held
    // Earned 2026-09-30 the way the rule says: alone, on a freshly deleted database, three
    // consecutive 55-of-55 runs on BOTH backends, counts identical. About twenty of its assertions
    // are a refusal or an isolation boundary: what an AI may read and send out on four paths,
    // another owner's labels, policy, audit and exceptions, the operator's word on the switch, and
    // what an export keeps behind (TARGET-082).
    'test/e2e-classification.ts',           // who may see, change and send out classified content
    // Joined 2026-10-18. SQLite: alone, on a freshly deleted database, three consecutive 20/20 and 46/46
    // runs in the production-settings lane. Postgres: the machine that promoted them had no Postgres, so
    // the evidence is the nightly sweep (19/19 and 46/46 on 2026-10-17, and on 2026-10-18 the same single
    // stale assertion as on SQLite and nothing else); CI's guard run is the first local-equivalent one.
    // Both went red in the nightly sweep only after da1fc12cc changed the paywall rule and left their
    // assertions on the old one, because neither ran on a push (wish
    // wish-y-ajon-maksun-ohitus-oikea-vika-vai-vanhentunut-testi).
    'test/e2e-ext-hardening.ts',            // a pass minted for one product excuses neither price nor pacing on another
    'test/e2e-exchange-projection.ts',      // the raw extension route onto a sold capability is the same product, at its price
    // QA audit S10-10, earned 2026-10-20 the way the rule says: each alone, on a freshly deleted
    // database, in the production-settings lane, three consecutive identical green runs on BOTH
    // backends (canary sweep 9/9 x6, concurrency 35/35 with the same 3 reasoned skips x6). Both were
    // red on that lane first: the concurrency suite's agents held no scope list and so got the
    // shipped default, and the canary sweep met the production rate limiter, whose 429 bodies had
    // been passing its leak check unread. The suites now name their agents' scopes and wait out a 429.
    'test/e2e-secret-canary-sweep.ts',      // no read route or read-only MCP tool hands a planted secret to anyone
    'test/e2e-concurrency.ts',              // parallel spending, work and posting never double-spend or lose a write
    // Joined 2026-11-10 on Jouni's word ("Kyselytesti guard-tasolle"), the one suite here that is not a
    // refusal or an isolation boundary: it proves no first-load request runs a statement per agent,
    // which is what stalls a heavy account on PostgreSQL. Earned the usual way, alone in the
    // production-settings lane, three consecutive 6-of-6 runs on BOTH backends.
    'test/e2e-query-budget.ts',             // no first-load request reads once per agent (3 vs 80 agents)
];

/**
 * THE PURPOSE TIER: the suites that prove what AIMEAT is FOR still works. `--purpose` runs them, on
 * the guard tier's production-settings lane.
 *
 * WHY A SECOND TIER. The guard tier asks one question, "is a hole closed?", and every suite in it
 * asserts a refusal. The October 2026 audit's second wave fixed 21 holes and in the same change
 * removed more than a dozen designed uses (bring your own key through a shared extension, the owner's
 * agents reading the owner's packages, the App Catalog popups in anonymous mode, old app-made
 * schedules), with both tiers green, because no suite that the gate ran asserted the use. This tier
 * asks the other question: does the use still work? (docs/pitfalls.md §126, security DNA invariant 20,
 * .claude/skills/security-audit/AIMEAT-PURPOSE.md.)
 *
 * WHAT BELONGS HERE. A suite whose tests each name one designed use in plain words and fail when the
 * use is removed, proved once by disabling the use in source and seeing red. A new designed
 * capability adds its purpose test here in the change that ships it. A suite already in GUARD_SUITES
 * is not listed again (the gate runs both tiers, and a suite in both would run twice); the guard
 * suites that also prove a use are named in docs/coding-guidelines/testing-requirements.md (Rule 1c).
 * A suite joins the way a guard suite does: alone, on a freshly deleted database, in the
 * production-settings lane, three consecutive identical green runs on BOTH backends. A skipped test
 * here is red, as in the guard tier: a purpose test that did not run proved nothing.
 */
const PURPOSE_SUITES = [
    // Written for the tier (wish wish-tarkoitustestit-e2e-sarjat-jotka-varmistavat-aimeatin-suunni), 2026-10-21.
    'test/e2e-purpose-shared-extensions.ts', // another account calls an extension, pays its way, and brings its own key; the author never sees it
    'test/e2e-purpose-owner-reach.ts',       // the owner's agents and apps read and write the owner's data, never less than a stranger's agent
    'test/e2e-purpose-visitors.ts',          // visitors without registration, and anonymous mode on a node of its own
    'test/e2e-purpose-update-keeps.ts',      // a published app that reads data packages keeps working after the update's keep step
    'test/e2e-purpose-agent-work.ts',        // an agent's schedule, workflow and delegated task do their work
    'test/e2e-purpose-access-request.ts',    // a person an app refuses asks for access; the owner approves from the notification, or the owner's AI over MCP
    'test/e2e-purpose-reuse.ts',             // an agent finds data and content others offer, takes it, buys inside the person's permission, and asks for what is missing
    // Existing suites chosen because they prove a designed use end to end, each green on this lane.
    'test/e2e-secrets-approvals.ts',         // the owner's apps, chat AI and unattended runs make a key's first use; one press for another account's extension; old code keeps its first use (23 to 25)
    'test/e2e-scheduled-ext-files.ts',       // a schedule's extension writes the owner's file; one press re-allows a refused agent; an app schedule made before the update keeps firing (23b to 23d)
    'test/e2e-ext-visitor-actions.ts',       // a reader without an account runs a public extension action
    'test/e2e-workflow-extension-step.ts',   // a workflow's extension step runs with no agent online; an agent's run finishes (13c); a run started before the update finishes (13e)
    'test/e2e-app-scope-allowance.ts',       // a published app keeps working across 3.x to 4.0 without its author republishing it
    'test/e2e-rest-scope-keep-working.ts',   // the agents and ecosystem apps that existed at 4.0 keep their routes
    'test/e2e-federation-peer-consent.ts',   // a person signed in on a peer lists their records at home and saves one home; a peer's own people replicate (secaudit 2026-10 wave 3)
];

// Every other .ts file in test/, with the reason it is not a suite. The reason is the point: someone
// reading this a year from now needs to tell a file that was judged and left out from one nobody
// ever noticed, and the list above cannot make that distinction on its own.
// A file named vitest-*.ts is vitest's own setup, loaded by vitest.config.ts: VITEST_SETUP, below.
const NOT_SUITES = new Map<string, string>([
    ['run-e2e-ci.ts', 'this runner'],
    ['run-e2e-server.ts', "the runner's server lifecycle, environment pins and database cleanup: imported, never spawned"],
    ['run-e2e-lane.ts', "the runner's lane loop (restart, run one suite under its time limit, read its result): imported, never spawned"],
    ['run-e2e-retry.ts', "the runner's --retry-red (a red suite run once more, alone): imported, never spawned"],
    ['run-e2e-plan.ts', "the runner's lane plan (which suites need a node, measured weights, port groups, shards): imported, never spawned"],
    ['run-e2e-production-lane.ts','the production-settings lane: the settings and the per-suite exceptions, imported by run-e2e-server.ts'],
    ['run-browser-paths.ts', 'the runner of the browser paths (test/browser/); it starts a node of its own, and the nightly job browser-paths runs it (pnpm test:browser)'],
    ['check-stranger-questions.ts', 'pnpm check:stranger-questions: a check that starts no node; it is here because it reads the kinds in test/helpers/stranger/'],
    ['manual-dm-helper.ts', 'manual helper for browser verification: it needs a person watching the Inbox tab, and it writes to whichever node DM_BASE names'],
    ['upgrade-from-release.ts', 'installs the previous release in a second dependency tree before it starts any node; the nightly job upgrade-from-release runs it on both backends (pnpm test:upgrade)'],
]);

/** The unit runner's setup files. By name: a new one that was on no list stopped every nightly shard (2026-12-20). */
const VITEST_SETUP = /^vitest-.*\.ts$/;

// Filled by reconcileSuiteList so the summary can repeat the finding. A warning printed before a
// two-hour run has scrolled well out of sight by the time anyone reads the result.
let unregistered: string[] = [];

/**
 * Hold ALL_SUITES against the directory it claims to describe.
 *
 * A suite on no list does not report as skipped. It produces no row, no assertion count and no exit
 * code, so the run looks complete and the file looks fine. Six suites were in that state on
 * 2026-08-10, one of them for a month and several assertions away from green, and every one was
 * found by reading the directory rather than the list. A list cannot notice its own gaps, so the
 * check has to come from the other side.
 *
 * Drift is fatal on a full run and a warning on a filtered one. Only a full run claims to have
 * tested everything, and an unregistered file is exactly what makes that claim false; a run of one
 * named suite claims nothing else, so it says its piece and continues, which also keeps a
 * half-written file from blocking every other run in the tree. AIMEAT_E2E_ALLOW_UNREGISTERED=1
 * downgrades the fatal case for whoever needs the sweep while a new suite is still being written.
 *
 * The reverse drift, registered with no file, is reported and not fatal. It is already loud: the
 * suite exits non-zero having reported nothing, which the summary prints as DID NOT RUN and which
 * fails the run. Registering a suite slightly before it lands is the safer order of the two, because
 * late is visible and absent is not.
 *
 * This runs here rather than in a pre-commit check because the runner is the file that owns the
 * list. A check script would catch drift earlier, at commit time, and is worth adding whenever
 * scripts/ is being touched anyway.
 */
function reconcileSuiteList(filtered: boolean): void {
    const testDir = fileURLToPath(new URL('.', import.meta.url));
    const onDisk = readdirSync(testDir).filter(f => f.endsWith('.ts'));
    const registered = new Set(ALL_SUITES.map(s => basename(s)));

    for (const suite of ALL_SUITES) {
        if (!onDisk.includes(basename(suite))) {
            console.warn(`Registered suite has no file yet: ${suite}. It reports DID NOT RUN until the file lands.`);
        }
    }

    unregistered = onDisk.filter(f => !registered.has(f) && !NOT_SUITES.has(f) && !VITEST_SETUP.test(f)).sort();
    if (unregistered.length === 0) return;

    console.error(`\n${unregistered.length} file(s) in test/ are on no list, so they run nowhere:`);
    for (const f of unregistered) console.error(`  test/${f}`);
    console.error('Put each one in ALL_SUITES, or in NOT_SUITES with the reason it is not a suite.');

    if (filtered || process.env.AIMEAT_E2E_ALLOW_UNREGISTERED === '1') {
        console.error('Continuing: this run does not claim to have covered everything.\n');
        return;
    }
    process.exit(1);
}

// Before anything reads the pins: the lane decides what every suite's node is started with.
if (process.argv.includes('--production-settings')) process.env[PRODUCTION_LANE_ENV] = '1';
// No node of a run asks aimeat.io for a new version or is counted there: a node a suite starts itself
// inherits this. Port 9 answers nothing. e2e-node-update sets its own.
process.env.AIMEAT_UPDATE_CHECK_NODE ??= 'http://127.0.0.1:9';
const TARGET = resolveTarget();
const BASE_URL = TARGET.baseUrl;

/**
 * GUARD_SUITES, held against ALL_SUITES first. A guard suite that has been renamed or deleted must
 * be re-pointed here; without this it would reach parseArgs as an unknown name, and the gate would
 * quietly guard one thing less than the list says it does.
 */
function guardSuites(): string[] {
    const known = new Set(ALL_SUITES);
    const missing = GUARD_SUITES.filter(s => !known.has(s));
    if (missing.length > 0) {
        console.error(`\nGUARD_SUITES names ${missing.length} suite(s) that ALL_SUITES does not:`);
        for (const s of missing) console.error(`  ${s}`);
        console.error('Re-point the entry, or take it out deliberately and say why in the commit.\n');
        process.exit(1);
    }
    console.log(`\nGuard tier: ${GUARD_SUITES.length} suites CI runs on every push. A failure here is a hole, not a flake.`);
    return [...GUARD_SUITES];
}

/**
 * PURPOSE_SUITES, held against ALL_SUITES and against GUARD_SUITES. A name ALL_SUITES does not know
 * would run nothing; a name the guard tier also lists would run twice in one gate.
 */
function purposeSuites(): string[] {
    const known = new Set(ALL_SUITES);
    const guards = new Set(GUARD_SUITES);
    const missing = PURPOSE_SUITES.filter(s => !known.has(s));
    const doubled = PURPOSE_SUITES.filter(s => guards.has(s));
    if (missing.length > 0 || doubled.length > 0) {
        for (const s of missing) console.error(`PURPOSE_SUITES names a suite ALL_SUITES does not: ${s}`);
        for (const s of doubled) console.error(`PURPOSE_SUITES names a guard suite, which the gate already runs: ${s}`);
        console.error('Re-point the entry, or take it out deliberately and say why in the commit.\n');
        process.exit(1);
    }
    console.log(`\nPurpose tier: ${PURPOSE_SUITES.length} suites that prove what AIMEAT is for still works. A failure here is a designed use gone.`);
    return [...PURPOSE_SUITES];
}

// ── Parse CLI args ──
/** Every argument the runner reads; one that ends in = carries a value. */
const FLAGS = ['--all', '--guards', '--purpose', '--test=', '--tests-file=', '--workers=', '--shard=', '--results-out=', '--production-settings', '--preboot', '--stop-on-lost-lane', '--retry-red'];

function parseArgs(): string[] {
    const args = process.argv.slice(2);
    // An argument nobody reads left no suite chosen, which means all of them: `--tests=a,b` started the
    // whole sweep (2026-12-25).
    const unknown = args.filter(a => a !== '--' && !FLAGS.some(f => f.endsWith('=') ? a.startsWith(f) : a === f));
    if (unknown.length > 0) {
        console.error(`Unknown argument: ${unknown.join(' ')}\nThe runner reads: ${FLAGS.join(' ')}`);
        process.exit(1);
    }
    if (args.includes('--guards')) return guardSuites();
    if (args.includes('--purpose')) return purposeSuites();
    const tests: string[] = [];
    // `--tests-file=<path>`: one suite name a line, read as if each were a `--test=`. test:e2e:reach passes
    // the suites a change reaches this way when there are too many for one command line: Windows
    // refuses a command line past 32767 characters, and 404 `--test=` arguments are about 13000
    // more ("The command line is too long", 2026-10-12).
    const names: string[] = [];
    for (const arg of args) {
        if (arg.startsWith('--test=')) names.push(arg.slice(7));
        else if (arg.startsWith('--tests-file=')) {
            // A line starting with # is a comment (test/version-aware-suites.txt explains itself).
            names.push(...readFileSync(arg.slice('--tests-file='.length), 'utf-8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')));
        }
    }
    if (names.length === 0 && args.some(a => a.startsWith('--tests-file='))) {
        console.error('The file of --tests-file= names no suite.');
        process.exit(1);
    }
    // --all is default behavior (run everything)
    for (const name of names) {
        {
            // Exact match wins over substring. Without this ordering `--test=security`
            // matched `e2e-zip-security` (first in ALL_SUITES) and `e2e-security` never
            // ran — silently, exit code 0. An ambiguous substring is an error, not a
            // first-match guess, for the same reason.
            const exact = ALL_SUITES.find(s =>
                basename(s, '.ts') === name || basename(s, '.ts') === `e2e-${name}`
            );
            const fuzzy = ALL_SUITES.filter(s => s.includes(name));
            if (!exact && fuzzy.length > 1) {
                console.error(`Ambiguous test filter "${name}" matches ${fuzzy.length} suites: ${fuzzy.map(s => basename(s, '.ts')).join(', ')}`);
                console.error('Spell the suite out, e.g. --test=e2e-security');
                process.exit(1);
            }
            const match = exact ?? fuzzy[0];
            if (!match) {
                console.error(`Unknown test suite: ${name}`);
                console.error(`Available: ${ALL_SUITES.map(s => basename(s, '.ts')).join(', ')}`);
                process.exit(1);
            }
            tests.push(match);
        }
    }
    return tests.length > 0 ? tests : ALL_SUITES;
}

// ── Parallel lanes ──
//
// One run, several nodes. `--workers=N` (or AIMEAT_E2E_WORKERS) splits the suites over N lanes,
// each with its own server, its own port and its own database, so every suite still starts on an
// empty node and the tier's promise ("alone, on a freshly deleted database") is unchanged; what
// changes is that four of those nodes live at once. Measured before this existed (2026-09-05): 285
// suites took 38 minutes of which 17.5 were the suites and 20 the restarts between them, and 241
// of the 285 finish in under five seconds each — the restart was most of what a suite cost.
//
// Lane 0 keeps the base port. Until 2026-11-15 it also took every suite that binds a port of its own
// (a second node, a mesh, the fake connection provider on 28388), and so ran 34 of the run's 76 suite
// minutes on SQLite while the other lanes waited. Those ports are taken under the machine-wide lock
// now (scripts/lib/e2e-ports.ts), so the plan balances the lanes by measured time instead
// (test/run-e2e-plan.ts). A lane's suite output is buffered and printed when the suite ends, whole;
// with one lane it streams as before.

function parseWorkers(): number {
    // The last one given: `pnpm test:e2e:sqlite --workers=12` adds its flag after the script's own.
    const arg = process.argv.filter(a => a.startsWith('--workers=')).at(-1);
    const raw = arg ? arg.slice('--workers='.length) : (process.env.AIMEAT_E2E_WORKERS ?? '1');
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 16) {
        console.error(`--workers must be a whole number from 1 to 16, got "${raw}"`);
        process.exit(1);
    }
    // A server somebody else started is one server.
    return TARGET.external ? 1 : n;
}

/**
 * Which suites write down the port THIS run was given, and would therefore talk to our server
 * instead of the one they think they started.
 *
 * WHY THIS EXISTS. fixedPorts() below excludes TARGET.port on purpose, and for a good reason — the
 * comment there explains it — but the consequence was that the runner computed the collision and
 * said nothing about it. It has now cost two sessions in one day: a throwaway node on 28262 turned
 * e2e-app-origin red for everybody (incident 2026-09-05-port-40262-app-origin, 44 failed
 * assertions that read exactly like a regression), and a session that had READ that incident then
 * claimed 40272, which three other suites write down.
 *
 * A suite that boots its own server on a fixed port checks only that something ANSWERS there. It
 * cannot tell our node from its own, so every assertion after that runs against the wrong database
 * and the output is garbage that looks like broken code. The knowledge to prevent it was already in
 * this file; only the sentence was missing.
 */
function portClashes(suites: string[], port: string): string[] {
    const n = Number(port);
    if (!Number.isFinite(n)) return [];
    // MENTIONING THE DEFAULT IS NOT CLAIMING IT. Fifty-nine suites carry
    // `process.env.E2E_BASE ?? 'http://localhost:40251'`, which is the runner's own default read as
    // a fallback, not a server they start. Same for the dev server's 40050. fixedPorts() below
    // excludes exactly these two numbers for exactly this reason, and the first version of this
    // guard did not — so a plain `pnpm test:e2e` on the default port stopped with "40251 belongs to
    // 59 suites" and took CI's two guard tiers down with it. A guard that fires on the normal case
    // is worse than no guard: it teaches people to ignore it.
    if (n === 40251 || n === 40050) return [];
    const out: string[] = [];
    for (const suite of suites) {
        let src: string;
        try { src = readFileSync(suite, 'utf-8'); } catch { continue; }
        if ([...src.matchAll(/\b(40[0-9]{3})\b/g)].some(m => Number(m[1]) === n)) out.push(suite);
    }
    return out;
}

/** Every port number a suite has written down, base port excluded: what no lane may be given. */
function fixedPorts(suites: string[]): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (const suite of suites) {
        let src: string;
        try { src = readFileSync(suite, 'utf-8'); } catch { continue; }
        // 40251 is the runner's own default and 40050 the dev server's: a suite mentioning either
        // has not claimed a port of its own. Excluding only TARGET.port was wrong the moment a
        // caller overrode it — with AIMEAT_PORT=40512 every suite that so much as names 40251
        // counted as pinned, all 65 landed in lane 0, and a four-lane run silently became one
        // (measured 2026-09-05: "Suites: 65", one lane, 611 s instead of about 300).
        // The band suites write their own ports in, 28000-29999 (scripts/check-suite-ports.ts
        // holds it). It read 40000-40999 until 2026-10-27, when the suites left the board's range.
        const ports = [...src.matchAll(/\b(2[89][0-9]{3})\b/g)].map(m => Number(m[1]))
            .filter(p => p !== Number(TARGET.port) && p !== 40050 && p !== 40251);
        if (ports.length > 0) out.set(suite, [...new Set(ports)]);
    }
    return out;
}

/**
 * Every port something on THIS MACHINE is listening on. Read once, synchronously, before the lanes
 * are planned.
 *
 * `taken` used to know only this run's own reservations, so two sessions running --workers=4 both
 * took 40501-40503 and trampled each other. The symptom is the worst kind: the guard tier fails in
 * nine suites with no common thread, one of them 0/0 DID NOT RUN, and both sessions go looking in
 * their own diff. Measured 2026-09-07, and the same night one session read 45 failures that were
 * entirely leftover servers and 2351/0 once the ports were cleared.
 *
 * Best-effort by design: if netstat or lsof is not there, this returns nothing and the behaviour is
 * exactly what it was. A port that is free now and taken a second later is still possible — this
 * closes the case where it was ALREADY taken when we chose it, which is the one that keeps happening.
 */
function listeningPorts(): Set<number> {
    const found = new Set<number>();
    try {
        const cmd = platform() === 'win32'
            ? 'netstat -ano -p TCP | findstr LISTENING'
            : 'lsof -nP -iTCP -sTCP:LISTEN';
        const out = execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 10_000 });
        for (const m of out.matchAll(/[:.](\d{4,5})\b/g)) {
            const n = Number(m[1]);
            // 20000-27999 is where a session's own lane ports are computed (scripts/lib/e2e-ports.ts),
            // 28000-29999 where suites write their own fixed ports, and 30100-32699 the suitePort
            // blocks (test/helpers/free-port.ts). Until 2026-10-27 the fixed ports were 40000-41999.
            if (n >= 20000 && n < 32700) found.add(n);
        }
    } catch {
        // No netstat, no lsof, or it answered nothing. Say so rather than pretending to know.
        console.log('  (could not read the machine\'s listening ports; lane ports are chosen blind)');
    }
    return found;
}

/**
 * A lane's own port, COMPUTED from the port the runner was given (scripts/lib/e2e-ports.ts).
 *
 * Until 2026-10-11 this took the first port from 40500 upward that nothing was listening on when
 * the run began. A lane restarts its server between suites, so in each of those gaps the number
 * read as free to another session's runner: two guard tiers took 40501 the same afternoon and each
 * one's suites reached the other's server. The board already gives two live sessions different
 * base ports, so a port computed from the base port is a session's own with no look at the
 * machine and no gap.
 *
 * Something listening on it now is therefore this session's own leftover from a run that was
 * killed, and the run stops and says how to clear it, where the old code moved to the next number.
 */
function lanePort(lane: number, taken: Set<number>): string {
    const p = lanePortFor(Number(TARGET.port), lane);
    if (taken.has(p)) {
        throw new Error(`Port ${p} is lane ${lane}'s own port for a runner on ${TARGET.port}, and something listens on it: a server an earlier run of this session left behind. `
            + `Clear it with \`AIMEAT_PORT=${TARGET.port} pnpm exec tsx scripts/kill-test-servers.ts\`, then run again.`);
    }
    taken.add(p);
    return String(p);
}

/**
 * Whether the next suite's node is booted while the current suite runs (`--preboot`, or
 * AIMEAT_E2E_PREBOOT=1). Each lane then holds two ports and two databases and alternates between
 * them; a suite still gets a node started for it alone on a database emptied for it alone. Two
 * slots per lane use two of the session's sixteen lane ports, so at most eight lanes.
 *
 * OFF BY DEFAULT, BY MEASUREMENT. On 2026-11-15 the guard tier ran with it on a 14-thread laptop
 * and two suites went red on the load alone (e2e-auth-tarpit's first wrong password took 361 ms
 * against its limit, e2e-connect-serve-loopback's daemon missed its 30 s start), both green without
 * it. A machine with cores to spare may turn it on; nothing in the repository does.
 */
function parsePreboot(workers: number): boolean {
    const on = process.argv.includes('--preboot') || process.env.AIMEAT_E2E_PREBOOT === '1';
    if (on && workers > 8) {
        console.error('--preboot gives each lane two ports, and a session has sixteen: use --workers=8 or fewer.');
        process.exit(1);
    }
    return on && !TARGET.external;
}

/** The node start a lane pays in front of a suite, in seconds, measured in the nightly of 2026-11-14. */
const RESTART_SECONDS: Record<string, number> = { sqlite: 6.4, 'postgres-kysely': 8.6 };


// ── Main ──
async function main() {
    let suites = parseArgs();
    // parseArgs hands back the ALL_SUITES array itself when no --test was given, so identity is the
    // exact test for "this is the full sweep". If that ever becomes a copy, the check degrades to a
    // warning rather than to a false pass.
    reconcileSuiteList(suites !== ALL_SUITES);
    // The change these suites run on; compared at the end, since a file can be edited meanwhile.
    const ranOn = TARGET.external ? null : greenRecordHere(process.cwd());
    console.log(`\n${'='.repeat(50)}`);
    console.log(`  AIMEAT E2E Test Runner`);
    console.log(`  Server: ${TARGET.external ? BASE_URL + ' (external)' : `auto-start on :${TARGET.port}`}`);
    console.log(`  Storage: ${TARGET.dbType}${TARGET.dbType === 'sqlite' ? ` (${TARGET.dbPath})` : ''}`);
    // Many suites' own headers still name .env.test.sqlite, so the run itself says which backend counts.
    if (TARGET.dbType === 'sqlite' && !TARGET.external && !process.env.CI && existsSync('.env.test.postgres-kysely')) {
        console.log('  ! PostgreSQL comes first: SQLite alone proves nothing for production. Same command with --env-file=.env.test.postgres-kysely');
    }
    if (process.env[PRODUCTION_LANE_ENV] === '1') {
        const kept = suites.filter(s => PRODUCTION_LANE_EXCEPTIONS[basename(s, '.ts')]).length;
        console.log(`  Settings: production (test, dev and anonymous mode off, shipped agent scopes, admin setup closed, production rate limits); ${kept} suite(s) keep a relaxed setting`);
    }
    // Before anything boots: is another run already on this port? A worktree that has not claimed a
    // port gets a hash of its name, and two names can hash alike; so can two runs of one worktree
    // be started at once. Either way the two would share a server and empty one database under
    // each other. This run holds the port until it ends (scripts/lib/e2e-ports.ts).
    if (!TARGET.external) {
        try {
            const release = holdBasePort(Number(TARGET.port), { session: RUN_SESSION, worktree: RUN_WORKTREE });
            process.on('exit', release);
        } catch (e) {
            console.error(`\n${'='.repeat(50)}\n  STOP: ${(e as Error).message}\n${'='.repeat(50)}\n`);
            process.exit(1);
        }
    }
    // Then: does a suite in this run write down the port we were given? If it
    // does, that suite will find OUR server answering and never notice it is the wrong one.
    if (!TARGET.external) {
        const clashes = portClashes(suites, TARGET.port);
        if (clashes.length > 0) {
            console.error(`\n${'='.repeat(50)}`);
            console.error(`  STOP: port ${TARGET.port} belongs to ${clashes.length} suite(s) in this run`);
            console.error(`${'='.repeat(50)}`);
            for (const s of clashes) console.error(`    ${s}`);
            console.error(`
  Each of those boots its own server on ${TARGET.port} and checks only that SOMETHING answers
  there. With this runner on the same number they would talk to our node instead, against our
  database, and every assertion after that is noise that reads like broken code.

  Give the runner a port no suite writes down:  AIMEAT_PORT=<port> pnpm ...
  28600-28649 is pnpm sandbox, and a runner's lanes are computed into 20000-27999. Any other port is
  clear only when no test file names it: grep -lE "\\b<port>\\b" test/*.ts finds nothing.
  A suite in ANOTHER session's run cannot see your port either.
`);
            process.exit(1);
        }
    }

    const workers = parseWorkers();
    const preboot = parsePreboot(workers);
    const allPinned = fixedPorts(suites);
    // A suite on RUNNER_NODE_FREE whose source now reads the runner's node would be pointed at a
    // port nothing listens on and fail with noise; stop before that and name it.
    const wrongFree = checkRunnerNodeFree(suites);
    if (wrongFree.length > 0) {
        console.error(`\n  STOP: RUNNER_NODE_FREE (scripts/lib/e2e-suite-times.ts) lists ${wrongFree.length} suite(s) whose source reads the runner's node: ${wrongFree.join(', ')}.`);
        console.error('  Take them off the list, or take the E2E_BASE (or the helper that reads it) out of the suite.\n');
        process.exit(1);
    }
    const restart = RESTART_SECONDS[TARGET.dbType] ?? 7;
    // With preboot a suite costs its lane the longer of its own time and the next node's start.
    const weight = (name: string): number => preboot
        ? Math.max(suiteSeconds(name, TARGET.dbType), needsRunnerNode(name) ? restart : 0.5)
        : laneWeight(name, TARGET.dbType, restart);
    const shard = parseShard(process.argv);
    if (shard) {
        const before = suites.length;
        suites = shardOf(suites, shard, allPinned, weight);
        console.log(`  Shard ${shard.index + 1} of ${shard.count}: ${suites.length} of ${before} suites`);
    }
    const pinned = new Map([...allPinned].filter(([s]) => suites.includes(s)));
    const lanes = planLanesBalanced(suites, workers, pinned, weight);
    const free = suites.filter(s => !needsRunnerNode(basename(s, '.ts'))).length;
    console.log(`  Suites: ${suites.length}${lanes.length > 1 ? ` over ${lanes.length} lanes (${lanes.map(l => l.length).join(' + ')}, balanced by measured time)` : ''}${free ? `; ${free} start no runner node` : ''}${preboot ? '; the next node boots while a suite runs' : ''}`);
    console.log(`${'='.repeat(50)}\n`);

    reportEnvLeaks(pinnedEnv(TARGET));

    // Lane 0 is the base target. Every other lane gets a port no suite has written down and a
    // database of its own, created first for Postgres. With preboot, lane k's second slot is lane
    // number workers + k of the session's lane ports.
    const taken = new Set<number>([Number(TARGET.port), ...[...allPinned.values()].flat(), ...listeningPorts()]);
    const slotsFor = (k: number): RunnerTarget[] => {
        const first = k === 0 ? TARGET : laneTarget(TARGET, k, lanePort(k, taken));
        if (!preboot) return [first];
        const j = lanes.length + k;
        return [first, laneTarget(TARGET, j, lanePort(j, taken))];
    };
    let targets = lanes.map((_, k) => slotsFor(k));
    const wall0 = Date.now();
    let results: SuiteResult[] = [];
    try {
        if (!TARGET.external) {
            try {
                for (const t of targets.flat()) if (t !== TARGET) await ensureDatabase(TARGET, t);
            } catch (e) {
                // A role without CREATEDB (the developer's local appuser, as opposed to CI's
                // superuser) cannot have lane databases. One lane on the base database is still a
                // correct run, only slower, so that is what happens, said out loud.
                console.warn(`\n⚠ ${(e as Error).message}\n  Falling back to one lane.\n`);
                lanes.splice(0, lanes.length, suites);
                targets = [[TARGET]];
            }
        }
        if (!TARGET.external) clearNodeLogs(TARGET.dbType);
        // allSettled, not all: a lane that dies must not leave the others' servers running. A lane
        // reports its own restart failures as NOT RUN rows; one that still rejects (a fault in the
        // runner itself) has its suites reported NOT RUN here, and the summary is printed for every
        // lane either way (QA audit P1-09).
        // A purpose suite is held to the guard tier's verdict: a skipped test in it is red.
        const guards = new Set([...GUARD_SUITES, ...PURPOSE_SUITES].map(g => basename(g, '.ts')));
        // `--stop-on-lost-lane` (test:e2e:reach): a lane that cannot restart its node stops the
        // run (LaneOptions.stop in run-e2e-lane.ts). The retry below runs one suite alone and gets none.
        const stop = process.argv.includes('--stop-on-lost-lane') ? {} : undefined;
        const laneOpts = { session: RUN_SESSION, isGuard: (n: string) => guards.has(n), needsNode: needsRunnerNode };
        const settled = await Promise.allSettled(lanes.map((s, k) => runLane(k, targets[k], s, lanes.length === 1, { ...laneOpts, stop })));
        results = settled.flatMap((s, k): SuiteResult[] => {
            if (s.status === 'fulfilled') return s.value;
            const reason = `lane ${k} failed: ${(s.reason as Error).message.split('\n')[0]}`;
            console.error(`Lane failed: ${(s.reason as Error).message}`);
            return lanes[k].map(suite => ({ name: basename(suite, '.ts'), passed: 0, failed: 0, skipped: 0, total: 0, time: '0.00s', exitCode: 1, lane: k, cycleMs: 0, anonymous: '-', notRun: reason }));
        });
        // `--retry-red` (test:e2e:reach, never the nightly): a red suite runs once more, alone on
        // lane 0's node, and one that passes alone is read as timing and named (test/run-e2e-retry.ts).
        if (process.argv.includes('--retry-red') && !TARGET.external) {
            results = await retryRed(results, suites, r => classify(r, { guard: guards.has(r.name) }), targets[0], laneOpts);
        }
    } catch (e) {
        console.error(`Runner failed: ${(e as Error).message}`);
        process.exit(1);
    }
    // Reported in the order the suites were asked for, whichever lane ran them.
    const order = new Map(suites.map((s, i) => [basename(s, '.ts'), i]));
    results.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
    const guardNames = new Set([...GUARD_SUITES, ...PURPOSE_SUITES].map(g => basename(g, '.ts')));
    const verdicts = new Map(results.map(r => [r.name, classify(r, { guard: guardNames.has(r.name) })]));
    const anyFailed = [...verdicts.values()].some(v => v.red);
    const wallMs = Date.now() - wall0;

    // Summary
    console.log(`\n${'='.repeat(50)}`);
    console.log('  SUMMARY');
    console.log(`${'='.repeat(50)}`);
    console.log('');
    // A suite that never RAN is not a suite that passed, and neither is one that ran no test, skipped
    // itself, hit its time limit or lost its node: each has its own mark and note (scripts/lib/
    // e2e-results.ts, QA audit P1-04, P1-06, P1-09, F7b-01). Skipped tests have their own column.
    console.log(formatHeader(lanes.length > 1));
    console.log('-'.repeat(90));
    for (const r of results) console.log(formatRow(r.name, r, verdicts.get(r.name)!, lanes.length > 1));

    const totalPassed = results.reduce((s, r) => s + r.passed, 0);
    const totalFailed = results.reduce((s, r) => s + r.failed, 0);
    const totalSkipped = results.reduce((s, r) => s + r.skipped, 0);
    const totalTests = results.reduce((s, r) => s + r.total, 0);
    console.log('-'.repeat(90));
    console.log(`  Total: ${totalPassed} passed, ${totalFailed} failed, ${totalSkipped} skipped out of ${totalTests}`);
    // Where the wall clock went: the suites themselves, and the restarts between them. The second
    // number is the runner's own cost, and it is what --workers divides.
    const suiteMs = results.reduce((s, r) => s + parseFloat(r.time) * 1000, 0);
    const cycles = results.filter(r => r.cycleMs > 0);
    const cycleMs = cycles.reduce((s, r) => s + r.cycleMs, 0);
    console.log(`  Wall ${(wallMs / 1000).toFixed(0)}s over ${lanes.length} lane${lanes.length === 1 ? '' : 's'}: suites ${(suiteMs / 1000).toFixed(0)}s, restarts ${(cycleMs / 1000).toFixed(0)}s across ${cycles.length}${cycles.length ? ` (${(cycleMs / cycles.length / 1000).toFixed(1)}s each)` : ''}`);
    const count = (status: string) => [...verdicts.values()].filter(v => v.status === status).length;
    const kinds: Array<[string, string]> = [
        ['did-not-run', 'DID NOT RUN: they exited non-zero without reporting a single test'],
        ['empty', 'reported NO TEST: they exited 0 having run nothing'],
        ['skipped', 'SKIPPED themselves whole (their reason is in their output)'],
        ['timed-out', 'TIMED OUT and were ended at their time limit'],
        ['node-died', 'lost their node: it exited while the suite ran'],
        ['not-run', 'were NOT RUN: their lane could not restart its node'],
    ];
    for (const [status, text] of kinds) if (count(status) > 0) console.log(`  ${count(status)} suite(s) ${text}.`);
    if (anyFailed && !TARGET.external) console.log(`  The node's output for each red suite is kept in ${nodeLogDir()}.`);
    for (const r of results) if (r.flaky) console.log(`  ${flakyLine(TARGET.dbType, r.name, r.flaky)}`);
    // Repeated from the start of the run, because the summary is the part anyone reads.
    if (unregistered.length > 0) {
        console.log(`  ${unregistered.length} file(s) in test/ are on no list and ran nowhere: ${unregistered.join(', ')}`);
    }
    // `--results-out=<file>`: every suite's result and verdict as JSON, for the job that merges a
    // sharded sweep (scripts/e2e-merge-shards.ts) and for the suite-time table.
    const resultsOut = process.argv.find(a => a.startsWith('--results-out='))?.slice('--results-out='.length);
    if (resultsOut) {
        writeRunResults(resultsOut, {
            dbType: TARGET.dbType, shard: shard ? `${shard.index + 1}/${shard.count}` : null, wallMs,
            suites: results.map(r => ({ ...r, red: verdicts.get(r.name)!.red, note: verdicts.get(r.name)!.note })),
        });
    }
    // A green suite is not run again by test:e2e:reach on the same code (scripts/lib/suite-green.ts). One that
    // skipped a test proved less than it could, so it is not recorded.
    if (ranOn && greenRecordHere(process.cwd())?.key === ranOn.key) {
        recordGreenSuites(ranOn.stateDir, ranOn.key, TARGET.dbType === 'sqlite' ? 'sqlite' : 'postgres',
            results.filter(r => !verdicts.get(r.name)!.red && r.passed > 0 && r.skipped === 0).map(r => r.name));
    }
    // A shard of the nightly leaves the annotations to the job that merges the shards.
    if (process.env.GITHUB_ACTIONS === 'true' && process.env.AIMEAT_E2E_NO_ANNOTATIONS !== '1') {
        const red = results.filter(r => verdicts.get(r.name)!.red)
            .map(r => ({ name: r.name, passed: r.passed, total: r.total, note: verdicts.get(r.name)!.note, failures: r.failures ?? [] }));
        for (const line of githubAnnotations(red, TARGET.dbType)) console.log(line);
        const summaryFile = process.env.GITHUB_STEP_SUMMARY;
        if (summaryFile) appendFileSync(summaryFile, githubSummary(red, TARGET.dbType, { passed: totalPassed, failed: totalFailed, total: totalTests }));
    }

    // The lane and own-node databases this run made go now; the base stays for the next run of this
    // worktree. Nothing dropped them before, and 2143 had piled up on one server by 2026-11-11
    // (scripts/lib/e2e-databases.ts). Without a worktree list nothing is dropped.
    if (!TARGET.external && TARGET.dbType === 'postgres-kysely' && TARGET.dbUrl) {
        try {
            const base = new URL(TARGET.dbUrl).pathname.replace(/^\//, '');
            const live = liveBases(process.cwd());
            if (live) {
                const admin = adminUrlOf(TARGET.dbUrl);
                const { dropped, failed } = await dropDatabases(admin, runDatabasesOf(base, await listE2eDatabases(admin), live));
                if (dropped.length > 0) console.log(`  Dropped ${dropped.length} lane and own-node database(s) this run made.`);
                for (const f of failed) console.warn(`  Could not drop ${f.name}: ${f.reason}`);
            }
        } catch (e) {
            console.warn(`  The run's lane databases were not dropped: ${(e as Error).message}`);
        }
    }

    process.exit(anyFailed ? 1 : 0);
}

main();
