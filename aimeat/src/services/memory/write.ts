/**
 * @file src/services/memory/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing one memory record, once, for every surface that can write one.
 *
 *   WHY THIS FILE EXISTS. `aimeat_memory_write` and `POST /v1/memory` do the same thing, and the same
 *   defect has been fixed inside the MCP one three separate times: schema locks (v1.8.0), the write
 *   target (owner-scope resolution), and the AI provenance stamp (v1.12.0 also had to add the SSE
 *   event). Each fix landed in one place while the other surface kept the old behaviour, and the
 *   August 2026 audit then found two more of the same kind. The rule in CLAUDE.md — one capability,
 *   one implementation, whatever the interface — is what this file is.
 *
 *   WHAT IS SHARED AND WHAT IS NOT. Shared here, because it is the same decision either way: the
 *   scope gate, the schema lock, the optimistic-version check, the shadowing warning, the provenance
 *   stamp, the record shape, and the change event. NOT shared, because it genuinely belongs to one
 *   door: how a request is parsed, how a refusal is rendered, where the write TARGET comes from (the
 *   two resolvers already live together in services/record/write-target.ts), and the HTTP-only
 *   pre-checks a browser request carries — workspace access on `organism.*` keys and the ecosystem
 *   data-area allowlist, which are about who is knocking rather than about the write itself.
 *
 *   The caller passes what it knows; it does not pass a decision. `targetGaii` is the one thing that
 *   looks like a decision and is not: each door resolves it through the shared resolver first,
 *   because MCP has no `req` and REST has no session scopes in the same shape.
 * @structure
 *   - MemoryWriteCaller / MemoryWriteInput / MemoryWriteResult — the contract
 *   - writeMemoryRecord() — the whole sequence, in order, with the gate first
 * @usage
 *   const out = await writeMemoryRecord({ storage, config }, caller, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2027-01-02 — A write at `workspace` that names no workspace is refused, unless the record is there
 *     already (storage/memory-sharing.ts memoryWorkspaceRefusal; Core DATA-06).
 *   2026-12-30 — A key the database cannot index is answered 400 with a sentence (storage/key-index-limit.ts;
 *     security review portion 98).
 *   2026-12-30 — A new record's key is at most INPUT_LIMITS.key characters, and a value nests at most
 *     JSON_MAX_DEPTH levels (security review portion 98).
 *   2026-12-30 — `warnings` names a workspace the record is shared with and the account cannot read
 *     (NOT_IN_WORKSPACE, place/workspace-share-warning.ts).
 *   2026-12-29 — The memory-write event names the writer, and a write with `noTriggers` tells the people who
 *     follow the document (emitMemoryWrittenQuietly).
 *   2026-12-27 — The tags of a request are counted here (`tagLimit`), with the stored record in hand.
 *   2026-12-27 — A package's record list is refused to an agent and an app in every namespace (security
 *     review portion 73).
 *   2026-12-26 — A company's public facts (`company.public.<slug>`) are written with company:write
 *     (services/company/company-facts-key.ts; security review portion 79, F-625e24d7b2).
 *   2026-12-26 — The room of a write is asked with its key (services/quota/room.ts; change-prover).
 *   2026-12-26 — A write of a team's record that turns its approval gate off, by anything but a person in
 *     person, waits for a lead (team-record/gate-hold.ts teamRecordWriteGate; security review portion 80).
 *   2026-12-26 — A record is not bound to a sharing group the writer neither owns nor is in.
 *   2026-12-26 — Storage keeps the flag count and the CORS origins; a flag raised while this write ran was lost (portion 72, C2).
 *   2026-12-26 — The anonymous identity writes a `board.` key from the welcome board's post, which goes
 *     through this writer now (routes/portal-api.ts; security review portion 64, F-6a14dc1661).
 *   2026-12-26 — A lifetime that would delete the record at once is refused (utils/memory-lifetime.ts;
 *     security review U8, C3). An agent's offers with a new signal over SIGNAL_LIMITS are refused, and
 *     `restoring` leaves a limit on new values out for a record a node stored.
 *   2026-12-25 — A write with visibility "workspace" that names no workspace keeps the record's own (C10),
 *     and the write over a deleted record is ./first-write.ts (security review portion 59).
 *   2026-12-25 — The schema check names the namespace it writes to, whose account's own locks govern.
 *   2026-12-25 — An app's automation recipe is told who wrote the key, not only where it landed (security
 *     review portion 54, F-d31214f42f).
 *   2026-12-23 — A write that waits for the owner's answer goes on from the version of a key in the bin, as
 *     every other write does; it started again at version 1 and the history lost the value it replaced
 *     (security review portion 41).
 *   2026-12-23 — A write that waits for the owner's answer stores the level and the values it kept on the
 *     version it read, and is made again when the record changed meanwhile: an owner's change in between
 *     was put back (security review portion 42).
 *   2026-12-23 — An organism key refuses a held item written back without its words (409 CONTENT_HELD), and
 *     the read's `_contentRisk` is not stored (content-risk/risk-echo.ts; security review portion 41).
 *   2026-12-23 — A crew's model choice (crews.llm.*) passes the crew route's check of its key variable
 *     and addresses (crews-record/llm-guard.ts crewModelWriteRefusal; security review portion 31, D5).
 *   2026-12-23 — provenanceOfCopy: a copy carries what its source says about AI, and nothing when the
 *     source says nothing (services/ai/provenance-copy.ts; security review portion 38, C3).
 *   2026-12-23 — declaredProvenanceIdFromNode: a record id the node's own code names is attached as before;
 *     one a request names is judged by services/ai-provenance/provenance-rights.ts (security review portion 38).
 *   2026-12-22 — An AI job's record (`ai.jobs.`) is refused to an agent, an app and a visitor in every
 *     namespace, their own included (security review portion 33, F-c71e16ab30).
 *   2026-12-22 — Near the quota the write and its question are one step, so writes at the same moment do not
 *     each take the last room (services/quota/room.ts; security review portion 34).
 *   2026-12-22 — An EXCHANGE listing, need or bid is refused to an agent and an app (writtenKeyRefusal;
 *     security review portion 36, F-7e38adabc2).
 *   2026-12-15 — The directory refresh on profile.<x>.interests|location falls back to
 *     notifyDirectoryChange (services/catalogue/directory.ts) when the caller passes no onDirectoryChange, so
 *     aimeat_memory_write refreshes it as POST /v1/memory does (portion 15 coherence C1).
 *   2026-12-14 — A change of a public record held for the owner records the writer's app, and
 *     `input.writtenByApp` marks the record with it when the owner's approval writes it; the approval
 *     kept the mark of the value it replaced (F-e3bb6cd709).
 *   2026-12-13 — The memory change event names the written key (event-bus.ts emitRecordChangeAt;
 *     decision 7 of 2026-12-13).
 *   2026-12-13 — A refused provenance declaration answers an agent `details.allow_url`, where its person
 *     allows provenance:write with one press (services/ai-provenance/provenance.ts ProvenanceScopeError).
 *   2026-12-13 — A knowledge package manifest's record is not raised past what the operator's standing
 *     review allows: the manifest check gets the record's visibility before and after the write (security
 *     review 2026-12-13, F-13edda7f8b).
 *   2026-12-13 — Step 5b: new content for a record that is public already, by a caller the publish gate
 *     asks the owner about, is held in the writer's grouped request and the record stays as it is; the
 *     result carries `publishRequest` and `held` (services/publish-requests/public-update.ts; finding
 *     f-portionm2-public-bytes-replace).
 *   2026-12-10 — A write of `home.welcome` tells the writer's owner's home page to read its state
 *     again (services/home/welcome.ts).
 *   2026-12-08 — A write through an app grant marks the record with the app's stable id (writtenByApp).
 *   2026-12-03 — An organism key's write meets the organism's and the workspace's agent policy
 *     (services/place/agent-policy.ts).
 *   2026-11-28 — A knowledge package manifest that newly names an organism its writer is not an active
 *     member of is refused 400 NOT_ORGANISM_MEMBER (F5), and the schema check's exemption for a stored
 *     manifest that fails asks the stored record's tags (F9) (services/knowledge-record/manifest-write.ts;
 *     secaudit2026nov26).
 *   2026-11-26 — Step 1b: outside its own namespace an operator service's agent writes only under its
 *     entry's prefixes, 403 OPERATOR_SERVICE_PREFIX (services/operator-services/write-fence.ts).
 *   2026-11-25 — A knowledge package manifest the manifest schema refuses is refused 422
 *     SCHEMA_VALIDATION_FAILED, as the import refuses it; one already stored that fails stays writable
 *     (services/knowledge-record/manifest-write.ts).
 *   2026-11-21 — An app tool manifest that binds an action marked `decision: person` is refused 422
 *     PERSON_DECIDES (services/app-tools-record/decision-binding.ts).
 *   2026-11-21 — An agent's write into its own namespace under a key prefix an app of its owner keeps in
 *     the owner's memory carries APP_READS_OWNER_NAMESPACE with the owner_scope fix, when no owner copy
 *     shadows it yet (services/data-map-record/declared-key-prefixes.ts). The write itself is unchanged.
 *   2026-11-21 — afterMemoryWrite emits the MCP resource notifications on the event bus when the
 *     caller passed no emitters, so an MCP tool's write reaches its own listen stream as REST did.
 *   2026-11-20 — afterMemoryWrite takes the value's size and declared provenance level and hands them
 *     to recordMemoryTouch, for the value signals (services/value/signal-buffer.ts).
 *   2026-11-13 — misdirectedCrewKey and crewSitesWriteRefusal come from crews-record/def-envelope.ts, not from
 *     crew-def-store.ts, which publishes through this file (structure programme 2026-11, unit 4).
 *   2026-11-13 — memoryContentBytes and isAnonymousGaii are imported from utils/, where they live, and
 *     not through the re-export in routes/memory/shared.ts (structure programme 2026-11, unit 4).
 *   2026-11-09 — An update that names no tags keeps the record's tags (`tags: []` clears them), as
 *     PUT /v1/memory/:key and PATCH already did; POST /v1/memory and aimeat_memory_write had wiped them.
 *   2026-11-09 — A write to a context or ontology key (`context.`, `vocab.ctx.`) is trackable, so the
 *     version it replaces is kept, and the key's history is pruned to its newest HISTORY_KEEP versions
 *     (services/context/history-keys.ts).
 *   2026-11-08 — The schema lock is asked with the writer, so the lock a CSM owns does not govern, name
 *     or describe itself to a writer that CSM's visibility refuses (secaudit2026nov08b round 15).
 *   2026-11-08 — A receiver's write at 'organism:<id>' is checked against the owner it writes for: the
 *     membership check cut the receiver's own identity (receiver:<owner>/<name>@<node>) to an account
 *     no organism has, so a member's receiver was refused with NOT_ORGANISM_MEMBER.
 *   2026-11-05 — A write at 'group' that names no group and finds none on the record is refused with 400
 *     INVALID_INPUT, nothing stored (storage/memory-sharing.ts). A row an older node stored that way
 *     stays writable and the write carries the warning GROUP_NOT_NAMED. A group id naming no group is
 *     refused the same way, unless the record already carries that id.
 *   2026-11-04 — The running workflow engine is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveWorkflowEngine (codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — No guard for a storage without the CAS methods: both are required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — The ceilings take the record this write already read, and the kept totals instead of
 *     a SUM and a COUNT over the writer's rows (codebase analysis 2026-11-03, item C3). The contract's
 *     types moved unchanged to memory-write-types.ts and are exported from here as before.
 *   2026-10-31 — The write tally names an app grant as the app (value/tally-writer.ts; secaudit2026oct31w2 round 10).
 *   2026-10-27 — A `gatePublic` write asks services/memory-write-asks.ts, which adds a mail refinery
 *     definition's destination changed by a writer that may not run it (secaudit2026oct26).
 *   2026-10-27 — A `gatePublic` write of the welcome page's switch (portfolio.config) asks the publish
 *     gate as PUT /v1/portfolio/config does (services/portfolio-memory-gate.ts); shadowWarning moved to
 *     services/memory-write-shadow.ts and is re-exported (secaudit2026oct26).
 *   v1.21.0 — 2026-10-21 — `noTriggers`: an AI job's answer, now written here, starts no Tracked Response, connector
 *     push, workflow trigger, ecosystem push or recipe, as before it was (secaudit 2026-10, ai-jobs/service.ts).
 *   v1.20.0 — 2026-10-18 — A `gatePublic` write that would raise the record past its label's audience
 *     cap is refused with 409 LABEL_CAPS_AUDIENCE before the publish gate (plan doc-mvdipuyqraas, L3.2).
 *   v1.19.0 — 2026-10-18 — On a node that shows its content to signed-in accounts only, a `gatePublic`
 *     write that raises a record to public is stored at 'members' and carries the warning
 *     PUBLIC_IS_SIGNED_IN_HERE, before the publish gate (services/closed-node-level.ts, plan V1.6).
 *   v1.18.1 — 2026-10-18 — The gate's caller, the kept level and the filing moved to
 *     services/memory-publish-gate.ts, which the batch write and the copy call too. No behaviour change.
 *   v1.18.0 — 2026-10-18 — `gatePublic`: a write the generic memory doors make public asks the node's
 *     publish gate. An agent without publish:public (an app grant too, when the gate covers apps)
 *     stores the record at the level it had and gets `publishRequest`, a request the owner approves
 *     (services/publishing/publish-gate.ts, services/publish-requests/; plan doc-mvcn6c7e4e5q, V4.4).
 *   v1.17.0 — 2026-10-17 — visibility 'organism:<id>': refused with 400 NOT_ORGANISM_MEMBER, nothing
 *     written, when the writer's account is not an active member of that organism (plan
 *     doc-mvcn6c7e4e5q, V3.2; services/organism-visibility.ts).
 *   v1.16.0 — 2026-10-16 — PUT /v1/memory/:key writes through here (QA audit D2-03, F05a-03): `valueUnchanged` + `keptProvenanceId` keep the stored provenance on a metadata-only edit, and an overwrite keeps the record's flag count, CORS origin list and version tracking instead of resetting them.
 *   2026-10-16 — A write of an agent's live crew definition that changes its browser site list is
 *     refused unless the owner writes it in person (403 OWNER_APPROVES_SITES, crewSitesWriteRefusal;
 *     QA audit F07b-02).
 *   v1.15.0 — 2026-10-13 — The organism namespace rule is asked with the session's scopes and with
 *     the value being written, for the fenced-space rule: a session that covers organism:direct
 *     writes a record space that names extensions directly, and a write to a workspace's manifest
 *     record that changes a fenced space's list is refused to an agent without that word. An agent
 *     of the workspace's creator stored its own copy of the manifest here, and the newest copy of
 *     the creator's is the one that counts.
 *   v1.14.0 — 2026-10-13 — A knowledge package manifest's sharing.morsel_price is counted as a
 *     deprecated use, and a mismatch with sharing.toll_morsels is refused (TOLL_MORSELS_MISMATCH,
 *     services/morsel/legacy-pacing-write.ts).
 *   v1.13.0 — 2026-10-12 — An app tool manifest or an agent's offers document carrying the old morsel
 *     price is refused with 400 MORSEL_PRICE_REMOVED from 4.0.0 (services/morsel/legacy-pacing-write.ts), as
 *     the dedicated routes already refused it.
 *   v1.12.0 — 2026-10-11 — AGENT_KEY_NOT_A_NAME (400): an `agents.` key whose name segment holds an
 *     identity is refused, because nothing reads a record stored there (utils/agent-key-address.ts).
 *   v1.11.4 — 2026-10-11 — The `memory` change of a record only its owner reads goes to that
 *     owner's streams. It was a global event, and one owner's private write woke every open page.
 *   v1.11.3 — 2026-10-08 — A declaration the caller may not make is answered as a refusal (403
 *     SCOPE_DENIED, nothing written) instead of an exception, now that POST /v1/memory takes a
 *     declaration inline (aiprov E7).
 *   v1.11.2 — 2026-10-08 — The provenance record states the value's medium: text for a string or a document, data otherwise.
 *   v1.11.1 — 2026-10-05 — The provenance declaration is asked of the session's words too (secaudit 2026-10, C3).
 *   v1.11.0 — 2026-09-29 — A landed write is scheduled for write-time classification
 *     (services/classification/classify-on-write.ts, TARGET-082 V3): off the request path, and nothing while
 *     classification is off.
 *   v1.10.0 — 2026-09-27 — An app tool manifest is written under the app's filename
 *     (services/app-tools-key.ts), whichever id the caller named it by; the stored record carries the key.
 *   v1.9.1 — 2026-09-26 — The organism rule names the writer with localAccountName, so a visitor from
 *     another node is never a member under the local namesake's name (secaudit 2026-09, A6-3).
 *   v1.9.0 — 2026-09-24 — RESERVED_KEY for a key only the node writes (`__redirect__`): refused for
 *     every principal and in every namespace, the owner and an agent's own included.
 *   v1.8.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.8.0 — 2026-09-16 — SECRET_RECORD: openrouter.apikey and commerce.psp are refused on every
 *     generic write road. The generic read doors show them redacted, so a value saved back would
 *     overwrite the credential. The commerce tools (pipeline mcp.commerce) still write commerce.psp.
 *   v1.7.0 — 2026-09-13 — UNDECLARED_SPACE is a refusal, decided by the developer on 2026-09-13: a
 *     workspace record whose space the manifest does not declare answers 422 and nothing is written,
 *     no provenance record included. It was a warning on a stored record. The decision and its words
 *     are services/workspace-write-items.ts undeclaredSpaceRefusal(), the same one the MCP workspace
 *     write and the publish paths answer with. An ecosystem app is refused too, without the manifest's
 *     declared spaces, which it may have no right to read.
 *   v1.6.0 — 2026-09-13 — A successful write carries `warnings`, worded here once for every door.
 *     SHADOWED_BY_OWNER_COPY now runs on every write into an agent namespace, keyed on the target:
 *     it ran only on an agent's FIRST write of a key, so an agent that created a key the owner then
 *     saved from an app was shadowed on every later write with no word (appdev pitfall
 *     data/owner-copy-shadows-agent-write). UNDECLARED_SPACE names a workspace record whose space
 *     the manifest does not declare (group-apps/new-space-needs-a-heal-step). afterMemoryWrite()
 *     returns the EXCHANGE projection's report and the write result carries it as `exchange`.
 *   v1.5.0 — 2026-09-08 — A federated session is a scoped principal: no owner bypass on the write
 *     scope. The caller carries `federated` so the gate can tell.
 *   v1.4.0 — 2026-08-28 — A crews.registry.* / crews.runtime.* key is refused unless it lands in the
 *     namespace of the agent it names (services/crew-def-store.ts misdirectedCrewKey). A chat
 *     session writing an agent's definition under its own principal produced a definition the
 *     runtime ran and the Crew tab could not see.
 *   v1.3.0 — 2026-08-11 — Security audit H-2: the owner/operator bypass now excludes agent and
 *     ecosystem sessions, which is what requireScope has always done and what this copy of the rule
 *     had dropped. While POST /v1/auth/token mirrored the owner's roles onto agent tokens, an agent
 *     with no memory scope read as privileged here.
 *   v1.2.0 — 2026-08-11 — afterMemoryWrite(): the nine things a write sets off, which all lived
 *     in the tail of POST /v1/memory. A write through a tool call reached storage and stopped
 *     there, so the record was right and the rest of the node did not know — no Tracked Response,
 *     no automation recipe, no workflow trigger, no ecosystem push, no EXCHANGE projection, no
 *     replication, and an organism document that did not appear on the screen it was written into.
 *     It runs inside writeMemoryRecord, so every door inherits it.
 *   v1.1.0 — 2026-08-11 — The organism namespace rule (services/organism-namespace-access.ts) and
 *     input.authorisingScope, so a capability with its own permission word can come in the front
 *     door instead of writing to storage itself.
 *   v1.0.0 — 2026-08-10 — Initial (August 2026 audit step 3, option B: shared service, gate inside).
 */
import { valueBytes } from '../value/signal-buffer.js';
import type { MemoryRecord, AiProvenanceRecordRow } from '../../storage/interface.js';
import { schemaUrlOf, validateMemoryWrite } from '../schema-validator.js';
import { writerAudienceAuth } from '../csm/readers.js';
import { memoryCeilings } from './ceilings.js';
import { heldWhenMeasured, memoryRoom, writeInRoom } from '../quota/room.js';
import { checkMemoryQuotaAlarm } from '../quota/alarm.js';
import { isKeyArchived } from '../archive-record/state.js';
import { provenanceForWrite, provenanceDeclarationRefusal, storeHeldProvenance } from '../ai-provenance/provenance.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { JSON_MAX_DEPTH, deeperThan } from '../../utils/json-depth.js';
import { mediaKindOfValue } from '../../models/ai-provenance-schemas.js';
import { memoryContentBytes } from '../../utils/memory-content.js';
import { isAnonymousGaii } from '../../utils/visibility-words.js';
import { emitChange, emitRecordChangeAt } from '../event-bus.js';
import { WELCOME_KEY } from '../home/welcome.js';
import { enqueueMemoryReplication } from './replication.js';
import { emitResourceUpdated, emitResourceListChanged } from '../resource-events.js';
import { emitMemoryWritten, emitMemoryWrittenQuietly } from '../event-bus.js';
import { reconcileAfterSourceWrite } from '../exchange/projection.js';
import { nodeContext } from '../node/context.js';
import { emitEcosystemMemoryWrite } from '../ecosystem/events.js';
import { runAutomationRecipesForWrite } from '../ecosystem/automation.js';
import { logger } from '../../utils/logger.js';
import { notifyDirectoryChange } from '../catalogue/directory.js';
import { recordMemoryTouch } from '../value/write-tally-buffer.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { misdirectedCrewKey, crewSitesWriteRefusal } from '../crews-record/def-envelope.js';
import { crewModelWriteRefusal } from '../crews-record/llm-guard.js';
import { parseGAII, isForeignPrincipal, localAccountName } from '../../utils/gaii.js';
import { undeclaredSpaceForKey } from '../place/undeclared-space.js';
import { odpsWriteRefusal } from '../exchange/odps-write.js';
import { offerSignalsRefusal } from '../../utils/signal-limits.js';
import { legacyPacingWriteRefusal } from '../morsel/legacy-pacing-write.js';
import { knowledgeManifestWriteRefusal, knowledgeManifestAudienceRefusal } from '../knowledge-record/manifest-write.js';
import { isSecretRecordKey, secretRecordWriteRefusal } from '../secret/records.js';
import { appMayWriteKey, isReservedInEveryNamespace, reservedKeyRefusalText, writtenKeyRefusal } from '../../utils/reserved-keys.js';
import { companyFactsWriteRefusal } from '../company/company-facts-key.js';
import { agentKeyRefusal } from '../../utils/agent-key-address.js';
import { scopeIsCovered, WRITE_RESERVED_SCOPE } from '../../utils/scope-coverage.js';
import { canonicalAppToolsKey } from '../app-record/tools-key.js';
import { classifyAfterWrite } from '../classification/classify-on-write.js';
import { organismVisibilityRefusal } from '../place/visibility.js';
import { workspaceShareWarning } from '../place/workspace-share-warning.js';
import { teamRecordWriteGate } from '../team-record/gate-hold.js';
import { isNamedGroup, memoryGroupRefusal, memoryWorkspaceRefusal, unknownGroupRefusal } from '../../storage/memory-sharing.js';
import { groupKnownTo } from '../sharing-groups/reach.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import type { PublishAsk, publishRequestedBody } from '../publish-requests/ask.js';
import { memoryWriterAsk, keptMemoryLevel, fileMemoryPublishRequest, memoryCapRefusal } from '../memory-gate/publish-gate.js';
import { holdMemoryUpdate, memoryContentChanges } from '../publish-requests/public-update.js';
import { memoryTarget } from '../classification/label-rows.js';
import { closedNodeLevel, type ClosedNodeWarning } from '../closed-node-level.js';
import { continueOrCreate } from './first-write.js';
import { shadowWarning, appPrefixWarning } from './internal/write-shadow.js';
import { appPrefixOfKey } from '../data-map-record/declared-key-prefixes.js';
import { memoryWriteAsks, fileMemoryWriteAsks } from './write-asks.js';
import { tallyWriterOf } from '../value/tally-writer.js';
import { keepsHistory, HISTORY_KEEP } from '../context/history-keys.js';
import { decisionToolRefusal } from '../app-tools-record/decision-binding.js';
import { operatorServiceWriteRefusal } from '../operator-services/write-fence.js';
import { stableIdOfAppRef } from '../app-record/app-space-identity.js';
import { heldEchoRefusal, withoutRiskMark } from '../content-risk/risk-echo.js';
import { lifetimeRefusal } from '../../utils/memory-lifetime.js';
import { batchTags } from '../../utils/memory-tags.js';
import { isKeyTooLongForIndex, KEY_TOO_LONG } from '../../storage/key-index-limit.js';
import type {
    MemoryWriteFanout, MemoryWriteCaller, MemoryWriteInput, MemoryWriteWarning, AfterMemoryWriteReport, MemoryWriteResult,
    ExchangeReconcileReport,
} from './write-types.js';
export { shadowWarning };
// The contract moved to memory-write-types.ts unchanged; every name is still exported from here.
export type {
    MemoryWriteFanout, MemoryWriteCaller, MemoryWriteInput, ExchangeReconcileReport, MemoryWriteWarning,
    AfterMemoryWriteReport, MemoryWriteResult,
} from './write-types.js';

/** How many times a write that keeps values of the stored record reads it again when it changed meanwhile. */
const KEPT_VALUES_ATTEMPTS = 4;

/**
 * Write one memory record (writeOnVersionRead has the sequence).
 *
 * A write that waits for the owner's answer stores the level or the values the record had, so it is
 * stored on the version it read: another write in between would be put back by it. A caller that named
 * no version then gets the whole sequence again, on what is stored now, and 409 VERSION_CONFLICT only
 * when the record changed at every attempt.
 */
export async function writeMemoryRecord(
    deps: MemoryWriteFanout,
    caller: MemoryWriteCaller,
    requested: MemoryWriteInput,
): Promise<MemoryWriteResult> {
    // A key has a length (INPUT_LIMITS.key), asked before anything reads the key. A record stored under a
    // longer one before the limit keeps its writes.
    if (requested.key.length > INPUT_LIMITS.key && !await deps.storage.getMemory(caller.targetGaii, requested.key)) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `A memory key is at most ${INPUT_LIMITS.key} characters; this one has ${requested.key.length}.` };
    }
    // A value has a depth (utils/json-depth.ts), asked before anything walks it. A record stored deeper than
    // that before the limit keeps its writes, and what a node stored is restored as it was.
    if (!requested.restoring && !requested.valueUnchanged && deeperThan(requested.value)
        && !deeperThan((await deps.storage.getMemory(caller.targetGaii, requested.key))?.value)) {
        return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `A memory value may be nested at most ${JSON_MAX_DEPTH} levels deep.` };
    }
    for (let attempt = 1; ; attempt++) {
        const out = await writeOnVersionRead(deps, caller, requested).catch((err: unknown): MemoryWriteResult => {
            if (isKeyTooLongForIndex(err)) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: KEY_TOO_LONG };
            throw err;
        });
        if (out.ok || out.code !== 'VERSION_CONFLICT' || requested.expectedVersion !== undefined || attempt === KEPT_VALUES_ATTEMPTS) return out;
    }
}

/**
 * One memory write, once. The order matters and is the same order the REST route has always used:
 * refuse before validating, validate before reading, read before deciding the version, and stamp
 * provenance last so it describes what is actually being stored.
 */
async function writeOnVersionRead(
    deps: MemoryWriteFanout,
    caller: MemoryWriteCaller,
    requested: MemoryWriteInput,
): Promise<MemoryWriteResult> {
    const { storage, config } = deps;

    // 0. An app's tool manifest lives under the app's filename (services/app/tools-key.ts). A manifest
    //    written as `apps.nuotta.tools` for the app nuotta.html was sold on the market and shown in no
    //    catalogue. Decided here, before anything reads the key, so every door writes the same one.
    // `let`: the publish gate (step 3a) may store the record at the level it had instead of public.
    let input: MemoryWriteInput = {
        ...requested, key: await canonicalAppToolsKey(storage, caller.targetGaii, requested.key),
    };

    // 1. The gate, inside. REST had this in middleware and MCP had it in a lookup table, which is
    //    two places to forget it and the reason the audit could find surfaces that had neither.
    //    Owner and operator pass on the role, exactly as requireScope lets them. And, exactly as
    //    requireScope does, an agent or ecosystem session does NOT, whatever else its role list says.
    //    That second half was missing (audit H-2): POST /v1/auth/token used to copy the owner's
    //    owner/operator roles onto every agent JWT, so a session holding no memory scope at all
    //    arrived here reading as privileged and skipped the check. Writing the exclusion out rather
    //    than trusting the mint means the next surface that assembles a role list cannot reopen it.
    //    A FEDERATED session is scoped the same way: its owner role is a courtesy of the mint and its
    //    scope list is the receiving node's grant (2026-09-08, e2e-federated-session: a visitor with
    //    memory:read wrote memory here).
    const scopedPrincipal = caller.roles.includes('agent') || caller.roles.includes('ecosystem')
        || isForeignPrincipal(caller);
    const privileged = !scopedPrincipal
        && (caller.roles.includes('owner') || caller.roles.includes('operator'));
    const needed = input.authorisingScope ?? 'memory:write';
    if (!privileged && !scopeIsCovered(caller.scopes, needed)) {
        return {
            ok: false, status: 403, code: 'SCOPE_DENIED',
            message: `Writing this needs the "${needed}" permission, which this session does not have.`,
        };
    }

    // 1b. Outside its own namespace (as the person, or into another of the person's principals), an
    //     agent an operator service made writes only under its entry's prefixes. Here, in the one writer,
    //     so every door that writes through it is fenced (services/operator-services/write-fence.ts).
    if (caller.targetGaii !== caller.principal) {
        const fenced = await operatorServiceWriteRefusal(storage, config, caller.principal, input.key);
        if (fenced) return { ok: false, status: fenced.status, code: fenced.code, message: fenced.message };
    }

    // 1a. A record that holds a credential is written only by the door that owns it. The generic
    //     doors show it with the credential replaced (services/secret/records.ts), so a value read
    //     there and saved back would overwrite the key. The commerce tools are that owning door for
    //     commerce.psp and seal what they write.
    if (isSecretRecordKey(input.key) && input.pipeline !== 'mcp.commerce') {
        const refusal = secretRecordWriteRefusal(input.key);
        return { ok: false, status: 403, code: 'SECRET_RECORD', message: refusal.message };
    }
    // A key the node writes itself (utils/reserved-keys.ts SERVER_WRITTEN_KEYS) is refused here for
    // every principal, the owner included, and in every namespace: the server reads it wherever it
    // is, so an agent writing into its own is the same act as an app writing into the owner's. An
    // EXCHANGE listing, need or bid is refused to an agent and an app, in its own namespace too.
    const written = writtenKeyRefusal(input.key, caller);
    if (written) return { ok: false, status: 403, code: written.code, message: written.message };
    // A company's public facts answer to the company permission (services/company/company-facts-key.ts).
    const facts = await companyFactsWriteRefusal({ storage, config }, caller.targetGaii, input.key, caller);
    if (facts) return facts;
    // An AI job's record, which the node runs the job from: refused to an agent, an app and a visitor in
    // every namespace. The surfaces that resolve a target ask it too; a write into the caller's own
    // namespace over MCP meets it here.
    // A package's record list, which the installer writes, is refused the same way.
    if (isReservedInEveryNamespace(input.key) && !appMayWriteKey(isForeignPrincipal(caller) ? ['agent'] : [...caller.roles], input.key,
        caller.targetGaii !== caller.principal, caller.scopes.includes(WRITE_RESERVED_SCOPE))) {
        return { ok: false, status: 403, code: 'RESERVED_KEY', message: reservedKeyRefusalText(input.key) };
    }
    // A key under `agents.` names the agent by its name. One that carries the identity there is
    // stored where nothing reads it (utils/agent-key-address.ts), so it is refused before it lands.
    const misaddressed = agentKeyRefusal(input.key);
    if (misaddressed) return { ok: false, status: 400, code: misaddressed.code, message: misaddressed.message };

    // 1b. An anonymous identity writes under anonymous.* and nowhere else. The HTTP route has said
    //     so since the anonymous mode existed; the MCP path had no such fence. One route names an
    //     exception: the welcome board's post (routes/portal-api.ts), for its own `board.` keys.
    const welcomeBoardPost = input.pipeline === 'portal.try-memory' && input.key.startsWith('board.');
    if (isAnonymousGaii(caller.principal) && !input.key.startsWith('anonymous.') && !welcomeBoardPost) {
        return {
            ok: false, status: 403, code: 'ACCESS_DENIED',
            message: 'Anonymous agents can only write to keys prefixed with "anonymous."',
        };
    }
    // 1b'. A record made visible to one organism names an organism the writer's account is an active
    //      member of, decided by services/audience.ts through services/place/visibility.ts.
    //      A receiver writes for its owner, and its identity (receiver:<owner>/<name>@<node>, built by the
    //      server from the verified key) names no account, so the check reads the owner it writes for:
    //      the namespace the record lands in, which services/place/visibility.ts accepts as the writer.
    const writesForOwner = caller.roles.includes('receiver') && caller.principal.startsWith('receiver:');
    const audienceRefusal = await organismVisibilityRefusal(storage, input.visibility, {
        identity: writesForOwner ? caller.targetGaii : caller.principal, federated: isForeignPrincipal(caller),
    });
    if (audienceRefusal) return { ok: false, ...audienceRefusal };

    // 1c. An organism.* key belongs to a shared space, and who may write one is decided by
    //     services/place/namespace-access.ts — the whole rule, not a floor under it. This used to
    //     check only membership, because the rest of it lived in an Express middleware the MCP path
    //     could not call. What that cost: a member holding a VIEWER grant wrote another member's
    //     workspace content, any active member rewrote the meta.* workspace registry that every
    //     access decision reads, and one member overwrote another's private member namespace.
    if (input.key.startsWith('organism.')) {
        // The member is named by localAccountName: a principal of another node keeps its whole name,
        // which is on no roll here, as the read and delete doors already pass it. It is never taken
        // for the local account that shares its local part.
        const ownerName = localAccountName(caller.principal);
        // The session's scopes and the value ride along for the fenced-space rule
        // (services/place/fenced-space.ts): a session that covers organism:direct writes a record space
        // that names extensions directly, and a write to a workspace's manifest record is compared
        // with the manifest that counts, so a change to a fenced space's list is refused to a
        // caller that may not make it.
        const refusal = await checkOrganismNamespaceAccess({ storage, config }, {
            principal: caller.principal, owner: ownerName, roles: caller.roles, scopes: caller.scopes,
        }, input.key, 'write', { after: input.value }, { act: 'auto' });
        if (refusal) return { ok: false, ...refusal };
        // An item held from this writer, written back as the read gave it: without its words
        // (services/content-risk/risk-echo.ts). A visibility or tag edit sends no value.
        if (!input.valueUnchanged) {
            const echo = await heldEchoRefusal({ storage, config }, { principal: caller.principal, roles: caller.app ? [...caller.roles, 'app'] : caller.roles }, [input]);
            if (echo) return { ok: false, status: echo.status, code: echo.code, message: echo.message, details: echo.details };
        }
        input = { ...input, value: withoutRiskMark(input.value) };
    }
    // 1d. A crew definition (crews.registry.<agent>, crews.runtime.<agent>) belongs in the namespace
    //     of the agent it names. Any door can be asked to write it somewhere else — a chat session
    //     is an agent principal with its own name — and the result is a definition the runtime runs
    //     and the Crew tab cannot see. The rule and its message live with the key contract.
    const misdirected = misdirectedCrewKey(input.key, caller.targetGaii, input.visibility);
    if (misdirected) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: misdirected };
    }
    // 1e. The live crew definition's browser site list is the owner's to change, in person, on this
    //     door as on the crew routes: an agent could otherwise widen its own list with a plain memory
    //     write (QA audit F07b-02).
    const sitesRefusal = await crewSitesWriteRefusal(storage, input.key, caller.targetGaii, input.value, caller);
    if (sitesRefusal) {
        return { ok: false, status: 403, code: 'OWNER_APPROVES_SITES', message: sitesRefusal };
    }
    // 1f. A crew's model choice names where the owner's provider key is sent: the crew route's own check.
    const modelRefusal = await crewModelWriteRefusal(storage, input.key, caller.targetGaii, input.value);
    if (modelRefusal) return { ok: false, ...modelRefusal };
    // 2. Schema locks apply on EVERY write surface. MCP used to call setMemory directly, so a write
    //    that REST answered with 422 sailed through there.
    //    A CSM's own lock does not govern a writer that CSM's visibility refuses (round 15).
    const validation = await validateMemoryWrite(input.key, input.value, storage, undefined,
        writerAudienceAuth(caller.principal, caller.targetGaii, caller.federated), caller.targetGaii);
    if (!validation.valid) {
        return {
            ok: false, status: 422, code: 'SCHEMA_VALIDATION_FAILED',
            message: 'Value does not match the schema for this key',
            details: {
                key: input.key,
                violations: validation.errors,
                ...schemaUrlOf(validation),
            },
        };
    }

    const existing = await storage.getMemory(caller.targetGaii, input.key);

    // Defence in depth: getMemory is already scoped by GAII, so this can only fire if the target
    // resolution ever hands back a namespace the caller does not own.
    if (existing && existing.ownerGaii !== caller.targetGaii) {
        return {
            ok: false, status: 403, code: 'ACCESS_DENIED',
            message: 'You can only modify your own memory records',
        };
    }

    // Archived is read-only, and it means it. An archived record, or one inside an archived
    // workspace or organism, refuses the write. The MCP tool never checked either, so archiving —
    // which is how an owner says "this is finished, stop changing it" — held on one surface only.
    if (existing?.archived) {
        return {
            ok: false, status: 409, code: 'ARCHIVED',
            message: 'This record is archived (read-only). Unarchive it before writing.',
        };
    }
    // A lifetime that would delete the record at once is refused before anything is asked or stored.
    const badLifetime = lifetimeRefusal(input.ttlHours, existing, { restoring: input.restoring });
    if (badLifetime) return { ok: false, ...badLifetime };
    const counted = input.tagLimit ? batchTags(input.tags, existing?.tags) : null;
    if (counted && 'refused' in counted) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: counted.refused };
    if (counted && Array.isArray(input.tags)) input = { ...input, tags: counted.tags };

    // 3a. The publish gate (plan doc-mvcn6c7e4e5q, V4.4). A write that makes the record public, by a
    //     caller the node asks the owner about (an agent without publish:public; an app grant too when
    //     the gate covers apps), stores the record at the level it had (a new one: private) and files
    //     a request after the write. Keeping a public record public asks nothing.
    //     Before it, the closed node (plan V1.6): on a node that shows its content to its signed-in
    //     accounts only, a raise to public is stored at 'members' and the answer says so, so the
    //     gate below no longer sees a raise and files no request.
    let closedNode: ClosedNodeWarning | null = null;
    if (input.gatePublic) {
        const closed = closedNodeLevel(config, input.visibility, 'members' as const, { from: existing?.visibility });
        if (closed.warning) { input = { ...input, visibility: closed.level, groupId: undefined, workspaceRef: undefined }; closedNode = closed.warning; }
    }
    // A group record names its group, or finds one on the record it replaces (storage/memory-sharing.ts).
    // Asked of the level the record will have, before anything is stored.
    const noGroup = memoryGroupRefusal(input.visibility, input.groupId, existing);
    if (noGroup) return { ok: false, ...noGroup };
    const unknownGroup = await unknownGroupRefusal(storage, input.visibility, input.groupId, groupKnownTo(caller.principal, caller.targetGaii), existing?.groupId);
    if (unknownGroup) return { ok: false, ...unknownGroup };
    const noWorkspace = memoryWorkspaceRefusal(input.visibility, input.workspaceRef, existing);
    if (noWorkspace) return { ok: false, ...noWorkspace };
    // The label's audience cap (plan doc-mvdipuyqraas, L3.2), before the publish gate: refused, nothing stored.
    const capped = input.gatePublic ? await memoryCapRefusal({ storage, config }, caller, [memoryTarget(caller.targetGaii, input.key)], input.visibility, existing?.visibility, input.pipeline) : null;
    if (capped) return capped;
    let publishAsk: Extract<PublishAsk, { kind: 'ask' }> | null = null;
    if (input.gatePublic && isRaiseToPublic(existing?.visibility, input.visibility)) {
        // The writer's caller object, from the facts every door hands this service.
        const ask = memoryWriterAsk({ storage, config }, caller);
        if (ask.kind === 'refused') return { ok: false, status: ask.status, code: 'PUBLISH_NOT_ALLOWED', message: ask.message };
        if (ask.kind === 'ask') {
            publishAsk = ask;
            input = { ...input, ...keptMemoryLevel(existing) };
        }
    }
    // 3b. The owner's other questions (services/memory/write-asks.ts; secaudit2026oct26): the welcome
    //     page's switch and a mail refinery's destination store all but the change asked about.
    const asks = input.gatePublic ? await memoryWriteAsks({ storage, config }, caller, input.key, input.value) : null;
    if (asks && 'refused' in asks) return { ok: false, status: asks.refused.status, code: 'PUBLISH_NOT_ALLOWED', message: asks.refused.message };
    if (asks?.asks.length) input = { ...input, value: asks.value };
    // The kept level and values are those of the version read above, so they are stored on that version:
    // an owner's change made since then is never put back. `existing` is read before the questions read
    // the record, so its version is never newer than what they kept.
    const onVersion = input.expectedVersion ?? (publishAsk || asks?.asks.length ? existing?.version ?? 0 : undefined);
    if (input.key.startsWith('organism.')) {
        const guard = await isKeyArchived(storage, input.key);
        if (guard.archived) {
            return {
                ok: false, status: 409, code: 'ARCHIVED',
                message: `This ${guard.level} is archived (read-only). Unarchive it before writing.`,
            };
        }
        // A workspace record whose space the workspace manifest does not declare is refused, and
        // nothing below runs: no quota alarm, no provenance record, no write (the developer's
        // decision, 2026-09-13). A workspace read builds its spaces from the manifest, so such a
        // record was stored, answered as a success and listed by nothing. Only
        // `organism.{id}.w.{ws}.{namespace}.{id}.draft|latest|version.N` keys pay the manifest read.
        // After the archive guard, so an archived workspace is told it is archived. An ecosystem
        // app may hold a write area without the read area the manifest needs, so it is refused
        // without being shown what the manifest declares (services/ecosystem-record/access.ts).
        const undeclared = await undeclaredSpaceForKey(storage, input.key, {
            audience: caller.roles.includes('ecosystem') ? 'writer' : 'member',
        });
        if (undeclared) {
            return { ok: false, status: undeclared.status, code: undeclared.code, message: undeclared.message, details: undeclared.details };
        }
    }

    // An EXCHANGE listing source (an app-tool manifest, an agent's offers document) whose CHANGED text
    // would publish an ODPS document past a schema cap is refused here, before the ceilings and the
    // write (the developer's decision, 2026-09-13). Compared with the stored record, so text already
    // stored keeps publishing. Any other key returns null at once.
    const odpsRefusal = odpsWriteRefusal(input.key, input.value, existing?.value, { restoring: input.restoring });
    if (odpsRefusal) return odpsRefusal;
    // An agent's offers with a signal larger than a new one may be (utils/signal-limits.ts).
    const largeSignal = input.restoring ? null : offerSignalsRefusal(input.key, input.value, existing?.value);
    if (largeSignal) return largeSignal;
    // The same two sources carrying the old morsel price, on a node at 4.0.0 or later.
    const legacyPacing = legacyPacingWriteRefusal(input.key, input.value);
    if (legacyPacing) return legacyPacing;
    // A knowledge package manifest the import would refuse (services/knowledge-record/manifest-write.ts).
    // An update that names no tags keeps the stored ones, so those are what identify the record.
    // The stored record's own tags say whether it was a manifest (secaudit2026nov26 F9).
    const badManifest = knowledgeManifestWriteRefusal(input.key, input.value, input.tags ?? existing?.tags, existing?.value, existing?.tags);
    if (badManifest) return badManifest;
    // And one that names an organism its writer is not in, as the import refuses it (secaudit2026nov26 F5).
    // The writer is the one step 1b' reads.
    const manifestWriter = writesForOwner ? caller.targetGaii : caller.principal;
    const badAudience = await knowledgeManifestAudienceRefusal(storage, input.key, input.value, input.tags ?? existing?.tags,
        { sub: manifestWriter, owner: localAccountName(manifestWriter), federated: isForeignPrincipal(caller) }, existing?.value, existing?.tags,
        // The record's own visibility, which an operator's restrict holds too (security review 2026-12-13, F-13edda7f8b).
        { after: input.visibility, before: existing?.visibility });
    if (badAudience) return badAudience;
    // An app tool manifest that binds an action its extension marks as the person's own decision
    // (services/app-tools-record/decision-binding.ts). Any other key answers null without a read.
    const decisionTool = await decisionToolRefusal(storage, caller.targetGaii, input.key, input.value);
    if (decisionTool) return decisionTool;

    // The three memory ceilings — value size, key count, byte budget — from the one place that
    // holds them (services/memory/ceilings.ts). A single write is a set of one; the workspace batch
    // path passes its whole set to the same function, which is what stops fifty small records each
    // passing on their own while the batch lands over the byte line.
    // The record read above is handed in, so the ceilings do not read it a second time (item C3).
    const measuredAt = performance.now();
    const ceiling = await memoryCeilings({ storage, config }, caller.targetGaii, [{ key: input.key, value: input.value }], new Map([[input.key, existing]]));
    if (!ceiling.ok) {
        return { ok: false, status: ceiling.refusal.status, code: ceiling.refusal.code, message: ceiling.refusal.message };
    }

    // 3. The optimistic lock is compared against the record in the TARGET namespace, which is why it
    //    comes after the target is resolved and not before.
    if (input.expectedVersion !== undefined) {
        const current = existing?.version ?? 0;
        if (input.expectedVersion !== current) {
            return {
                ok: false, status: 409, code: 'VERSION_CONFLICT',
                message: `Key "${input.key}" is at version ${current}, and this write expected ${input.expectedVersion}. Read it again and retry.`,
                details: { key: input.key, currentVersion: current, expectedVersion: input.expectedVersion },
            };
        }
    }
    // 3c. A team's record that would turn its approval gate off: a lead approves it first, as the team
    //     tool's change. After every other refusal, because this one files the approval.
    const gateOff = await teamRecordWriteGate({ storage, config }, { principal: caller.principal, roles: caller.app ? [...caller.roles, 'app'] : caller.roles },
        { target: caller.targetGaii, key: input.key, value: input.value, ttlHours: input.ttlHours });
    if (gateOff) return { ok: false, status: gateOff.status, code: gateOff.code as 'TEAM_APPROVAL_REQUIRED' | 'TEAM_APPROVAL_DECLINED', message: gateOff.message, details: gateOff.details };

    // 4. Is the owner already holding this key while this copy lands in an agent namespace? Silently
    //    succeeding here is how "I saved it" turns into "the app never showed it".
    //
    //    On EVERY write into an agent namespace, not only the first. This used to run only when the
    //    agent had no copy yet, so the documented sequence went silent at the step that mattered:
    //    the agent creates the key, the owner saves it from the app, and every later agent write is
    //    shadowed with no word. It also read the caller rather than the target, and the HTTP door
    //    switched it off with a comment saying there was no owner copy to shadow, which is false
    //    for an agent. The TARGET decides: an agent namespace is checked, an owner GHII parses to null.
    //
    //    The answer names a record in the OWNER's namespace, which is a read, so it is given only to a
    //    caller that could read it there: the owner, or a session holding memory:read (an agent reads
    //    owner scope with that word). An ecosystem app never broadens to owner scope, so its namespace
    //    (a GEAI, which parseGAII refuses) is not checked, or this would tell it which owner keys exist.
    let shadowedBy: string | null = null;
    const targetAgent = input.ownerScoped ? null : parseGAII(caller.targetGaii);
    if (targetAgent && (privileged || scopeIsCovered(caller.scopes, 'memory:read'))) {
        const ownerCopy = await storage.getMemory(`${targetAgent.owner}@${config.nodeId}`, input.key);
        if (ownerCopy) shadowedBy = ownerCopy.ownerGaii;
    }

    // 5. Provenance names WHO WROTE it, not whose namespace it lands in. A declaration the caller
    //    may not make is a refusal, asked before anything is built or written.
    const declarationRefusal = await provenanceDeclarationRefusal(storage, {
        principal: caller.principal, declaredId: input.declaredProvenanceId, declaredIdFromNode: input.declaredProvenanceIdFromNode,
        declared: input.declaredProvenance, ...(input.declaredProvenanceId ? { content: memoryContentBytes(input.value) } : {}),
        enabled: config.aiProvenance, scopes: caller.scopes, baseUrl: config.baseUrl,
    });
    if (declarationRefusal) {
        return {
            ok: false, status: 403, code: 'SCOPE_DENIED', message: declarationRefusal.message,
            ...(declarationRefusal.allowUrl ? { details: { allow_url: declarationRefusal.allowUrl, one_press: true } } : {}),
        };
    }
    const held: AiProvenanceRecordRow[] = [];
    // A metadata-only edit keeps the statement the stored bytes already have, unless the caller
    // attaches another one.
    const keepsProvenance = input.valueUnchanged && !input.declaredProvenanceId && !input.declaredProvenance;
    const aiProvenanceId = input.provenanceOfCopy ? input.provenanceOfCopy.id
        : keepsProvenance ? input.keptProvenanceId : await provenanceForWrite(storage, {
        principal: caller.principal,
        scopes: caller.scopes,
        content: memoryContentBytes(input.value),
        declaredId: input.declaredProvenanceId,
        declaredIdFromNode: input.declaredProvenanceIdFromNode,
        declared: input.declaredProvenance,
        pipeline: input.pipeline,
        mediaKind: mediaKindOfValue(input.value),
        surface: { visibility: input.visibility, humanAudience: true },
        labelPolicy: config.aiLabelPublic,
        nodeId: config.nodeId,
        baseUrl: config.baseUrl,
        enabled: config.aiProvenance,
        held,
    });

    // 5b. New content for a record that is public already, by a caller the publish gate asks the owner
    //     about (services/publish-requests/public-update.ts): every check above has run, and in place of
    //     the write the content is held in the writer's grouped request. The public record stays as it
    //     is until the owner approves. A caller the gate allows writes below as before.
    if (input.gatePublic && existing?.visibility === 'public' && input.visibility === 'public'
        && memoryContentChanges(existing, input.value, input.tags)) {
        const ask = memoryWriterAsk({ storage, config }, caller, { quiet: true });
        if (ask.kind === 'ask') {
            await storeHeldProvenance(storage, held);
            const out = await holdMemoryUpdate({ storage, config }, ask.requester, existing, {
                value: input.value, tags: Array.isArray(input.tags) ? input.tags : existing.tags,
                ttlHours: input.ttlHours ?? null, ...(aiProvenanceId ? { aiProvenanceId } : {}),
                // The app that wrote these bytes marks the record when the owner approves them.
                writtenByApp: await stableIdOfAppRef(storage, config.nodeId, caller.app),
            });
            if (!out.ok) return { ok: false, status: out.status, code: out.code, message: out.message };
            const heldWarnings: MemoryWriteWarning[] = [];
            if (asks && !('refused' in asks) && asks.asks.length) heldWarnings.push(...(await fileMemoryWriteAsks({ storage, config }, asks.asks)).warnings);
            return { ok: true, record: existing, shadowedBy: null, warnings: heldWarnings, publishRequest: out.publishRequest, held: true };
        }
    }

    const now = new Date().toISOString();
    // The app whose grant made this write, by its stable id, so a person can see, export and delete
    // what one app wrote in their memory. Write-through: a write that no app made carries none; an
    // edit of the metadata alone keeps the mark of the app that wrote the value.
    // Bytes another writer made (an approved held change) carry that writer's mark (input.writtenByApp).
    const writtenByApp = input.writtenByApp !== undefined ? input.writtenByApp
        : input.valueUnchanged
        ? existing?.writtenByApp ?? null
        : await stableIdOfAppRef(storage, config.nodeId, caller.app);
    // A rewrite of a record shared with a workspace that names no workspace keeps the ones it has, as
    // PUT and PATCH do: without them the record stays "workspace" and nobody but its owner reads it.
    // The write of a knowledge package entry hands on the level alone (knowledge/package-entry.ts).
    const workspaceRef = input.workspaceRef
        || (existing?.visibility === 'workspace' && existing.workspaceRef ? existing.workspaceRef : input.workspaceRef);
    const prepared: MemoryRecord = {
        key: input.key,
        ownerGaii: caller.targetGaii,
        value: input.value,
        ...(aiProvenanceId ? { aiProvenanceId } : {}),
        ...(writtenByApp ? { writtenByApp } : {}),
        visibility: input.visibility,
        ...(input.visibility === 'group' && isNamedGroup(input.groupId) ? { groupId: input.groupId } : {}),
        ...(input.visibility === 'workspace' && workspaceRef !== undefined ? { workspaceRef } : {}),
        // Tags left out keep the record's tags, as PUT and PATCH have; `[]` clears them. Before
        // 2026-11-09 a whole rewrite without tags wiped them, so an AI that rewrote a context lost
        // the tags the person groups it by.
        tags: Array.isArray(input.tags) ? input.tags : (existing?.tags ?? []),
        ttlHours: input.ttlHours ?? null,
        version: existing ? existing.version + 1 : 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        // The key's flag count and its CORS origins are not named here: storage keeps the row's own as it
        // is when it is written, with a flag raised after the read above (setMemory).
        ...(existing?.trackable !== undefined ? { trackable: existing.trackable } : {}),
        // A context and its ontology keep the version each write replaces (context/history-keys.ts).
        ...(keepsHistory(input.key) ? { trackable: true } : {}),
    };
    // Asked once more as it is written when the namespace is nearly full (services/quota/room.ts).
    const room = memoryRoom({ storage, config }, caller.targetGaii, ceiling.measured.addedBytes, caller, heldWhenMeasured(ceiling.measured, measuredAt), [input.key]);
    const stored = await writeInRoom({ storage, config }, room, () => storage.transaction(async () => {
        let landed: MemoryRecord | null;
        if (onVersion === undefined) {
            landed = await storage.setMemory(prepared);
        } else if (onVersion === 0) {
            // A caller that named version 0 asked for a new record, so a deleted record's history goes.
            // One that named none goes on from a record in the bin (./first-write.ts).
            landed = input.expectedVersion === undefined
                ? await continueOrCreate(storage, prepared)
                : await storage.createMemoryIfAbsent(prepared);
            // The key was taken and no read shows a record: the other writer's record is gone again. The
            // caller named no version and nothing is there to put back: write over it.
            if (!landed && input.expectedVersion === undefined && !(await storage.getMemory(caller.targetGaii, input.key))) {
                landed = await storage.setMemory(prepared);
            }
        } else {
            landed = await storage.setMemoryIfVersion(prepared, onVersion);
        }
        if (landed) await storeHeldProvenance(storage, held);
        return landed;
    }));
    // Warn the owner at 80% and 95%, while reshaping is still cheap. Both numbers came back from the
    // check, so this costs no extra query, and it is fire-and-forget: a warning must never fail the
    // write it is warning about. After the write, because the warning is a record that takes room too.
    void checkMemoryQuotaAlarm(config, storage, caller.targetGaii, ceiling.measured);
    if (!stored.ok) return { ok: false, status: 413, code: 'QUOTA_EXCEEDED', message: stored.reason };
    const record = stored.value;
    if (!record) {
        const current = (await storage.getMemory(caller.targetGaii, input.key))?.version ?? 0;
        return {
            ok: false, status: 409, code: 'VERSION_CONFLICT',
            message: `Key "${input.key}" is at version ${current}, and this write ${input.expectedVersion === undefined ? 'was checked against' : 'expected'} ${onVersion}. Read it again and retry.`,
            details: { key: input.key, currentVersion: current, expectedVersion: onVersion },
        };
    }

    // 6. The live update. A write over MCP used to reach storage with nobody hearing about it, so an
    //    app watching its owner's memory saw the agent's work only after a reload. A record only
    //    its owner reads is told to that owner's streams; one other people read, or one that was
    //    theirs to read until this write, is told to everybody (event-bus.ts emitRecordChange).
    //    It names the key, so the package scans stay cached unless it is under packages/ (decision 7).
    emitRecordChangeAt([input.key], 'memory', caller.targetGaii, input.visibility, ...(existing ? [existing.visibility] : []));

    // 5a. A key that keeps history keeps only its newest HISTORY_KEEP earlier versions.
    if (existing && keepsHistory(input.key)) {
        await storage.pruneMemoryHistory(caller.targetGaii, input.key, HISTORY_KEEP)
            .catch(err => logger.warn('writeMemoryRecord: history prune failed', { key: input.key, error: String(err) }));
    }

    // 6a. Write-time classification (TARGET-082 V3). Scheduled, never awaited, and nothing at all
    //     while classification is off (services/classification/classify-on-write.ts).
    classifyAfterWrite(deps, caller.targetGaii, input.key, input.value);

    // 7. And everything else the write sets off. It is part of WRITING, not part of the door, so it
    //    runs here rather than in each caller's tail — which is where it used to live, on one door
    //    only. A caller that cannot offer an optional piece (a node with no peers has no replication
    //    queue; a tool call has no HTTP response) simply omits it, and the rest still happens.
    const after = await afterMemoryWrite(deps, caller.targetGaii, input.key, !!existing, tallyWriterOf(caller, config.nodeId, caller.app), input.noTriggers, {
        // The value signals (services/value/signal-buffer.ts) tell a correction's size from these
        // bytes, and a refinement from the declared level.
        bytes: valueBytes(input.value),
        level: input.declaredProvenance?.level,
    });

    const warnings: MemoryWriteWarning[] = [];
    if (shadowedBy) warnings.push(shadowWarning(input.key, caller.targetGaii, shadowedBy));
    // 7a. The same agent-namespace write, under a key prefix one of the owner's apps keeps in the
    //     owner's memory, before any owner copy exists: the warning names the fix now rather than
    //     after the app has saved its own copy. Read by the same callers the shadow check answers.
    else if (targetAgent && (privileged || scopeIsCovered(caller.scopes, 'memory:read'))) {
        const hit = await appPrefixOfKey(storage, `${targetAgent.owner}@${config.nodeId}`, input.key).catch((err: unknown) => {
            logger.warn('writeMemoryRecord: app key prefixes not read', { key: input.key, error: String(err) });
            return null;
        });
        if (hit) warnings.push(appPrefixWarning(input.key, caller.targetGaii, hit));
    }
    if (closedNode) warnings.push({ ...closedNode });
    // Past the refusal above, group with no group and none on the record is a row an older node stored.
    if (input.visibility === 'group' && !isNamedGroup(input.groupId) && !existing?.groupId) {
        warnings.push({
            code: 'GROUP_NOT_NAMED',
            message: 'This record is at visibility "group" with no group, so it opens to nobody but its owner. '
                + 'Send group_id to share it, or visibility "private" to keep it to yourself.',
        });
    }
    const notInWorkspace = await workspaceShareWarning(deps, caller.targetGaii, record, existing);
    if (notInWorkspace) warnings.push({ ...notInWorkspace });

    // 8. The request the publish gate asked for (step 3a), now that the record it names exists.
    let publishRequest: ReturnType<typeof publishRequestedBody> | undefined;
    if (publishAsk) {
        const filed = await fileMemoryPublishRequest({ storage, config }, publishAsk.requester, record);
        if (filed.ok) publishRequest = filed.publishRequest;
        else warnings.push(filed.warning);
    }
    if (asks && !('refused' in asks) && asks.asks.length) {
        const filed = await fileMemoryWriteAsks({ storage, config }, asks.asks);
        publishRequest ??= filed.publishRequest; warnings.push(...filed.warnings);
    }

    return {
        ok: true, record, shadowedBy, warnings,
        ...(after.exchange !== undefined ? { exchange: after.exchange } : {}),
        ...(publishRequest ? { publishRequest } : {}),
    };
}



/**
 * Everything a memory write sets off, for every door.
 *
 * WHY IT IS HERE. All of it lived in the tail of POST /v1/memory, so a write made through a tool
 * call reached storage and stopped there. The record was correct and the rest of the node did not
 * know: a Tracked Response watching the key never evaluated, an enabled automation recipe never
 * materialised its task, an event-triggered workflow never started, a connected ecosystem app was
 * never pushed the write, the EXCHANGE listing did not follow a reprice, an organism workspace
 * document did not appear on the screen it was written into, and a federated peer waited for the
 * next scheduled sync instead of getting the record now.
 *
 * Every one of those fires for a person's browser write and, until 2026-08-11, stayed silent for the
 * identical write by that person's own agent. The whole promise of the platform is that those two
 * are the same act.
 *
 * Best-effort and isolated throughout: none of it may fail a write that already happened.
 *
 * It returns what one of those steps has to tell the writer: the EXCHANGE projection's report, so a
 * tool that was priced and flagged but skipped from the listing can say why instead of looking
 * identical to one that listed. A caller that has no use for it ignores the return.
 */
export async function afterMemoryWrite(
    deps: MemoryWriteFanout,
    gaii: string,
    key: string,
    existed: boolean,
    /**
     * WHO wrote it, which is not the namespace it lands in: an agent writing into its owner's store
     * is the owner's `gaii` and the agent's hand, and telling those two apart is the whole point of
     * the tally. Optional only so a caller that genuinely cannot name a principal — a node-internal
     * write — records nothing rather than a placeholder, which would be worse than silence.
     */
    writerPrincipal?: string,
    noTriggers?: boolean,
    /** The value's size and declared provenance level, for the value signals. Optional: a caller
     *  that does not know them still records the write. */
    written?: { bytes?: number; level?: string },
): Promise<AfterMemoryWriteReport> {
    const { storage, config } = deps;

    // Who has had their hands on this key. Synchronous, unawaited by contract, and the first sighting
    // of a (key, principal) pair is written straight through — see write-tally-buffer.ts.
    if (writerPrincipal) recordMemoryTouch({ ownerGaii: gaii, key, writerPrincipal, kind: 'write', ...written });

    // Event-driven replication: the scheduled sync would pick the record up later, so a failure
    // here costs latency rather than the record.
    if (deps.peers) {
        enqueueMemoryReplication(gaii, key, config, storage, deps.peers as Map<string, never>).catch(err => {
            logger.warn('memory write: replication enqueue failed, leaving it to the scheduled sync', { key, error: String(err) });
        });
    }

    // The MCP change notification, from every caller of this service: the REST route handed the two
    // emitters in and the MCP tools did not, so an agent's own new key never reached its own
    // listen stream. The bus is the default; a caller may still pass its own (a test does). Who
    // hears it is decided per stream by the stream's principal (mcp/modern-endpoint.ts, core.ts).
    // A listener that throws (a session that went away) must not fail a write that is already stored,
    // which is how every route guards the same call.
    try {
        (deps.emitResourceUpdated ?? emitResourceUpdated)(gaii, `aimeat://memory/${encodeURIComponent(key)}`);
        if (!existed) (deps.emitResourceListChanged ?? emitResourceListChanged)(gaii);
    } catch (err) {
        logger.warn('memory write: an MCP change notification failed, the write stands', { key, error: String(err) });
    }

    // The directory refreshes on the two profile keys it indexes. A caller with no handle of its own
    // (an MCP tool) reaches the node's directory through notifyDirectoryChange, as the consent writer
    // does (services/consent/write.ts), so no surface can leave the refresh out (coherence C1).
    if (/^profile\.[^.]+\.(interests|location)$/.test(key)) (deps.onDirectoryChange ?? notifyDirectoryChange)();

    deps.stats?.increment('memory_writes');

    // Memory Contracts: a write to a watched key fires Tracked Response evaluation. The subscriber
    // gates on the track registry, so a write nobody watches does no work.
    if (noTriggers) emitMemoryWrittenQuietly(gaii, key, writerPrincipal);
    else emitMemoryWritten(gaii, key, existed ? 'updated' : 'created', writerPrincipal);

    // An app-tool manifest / agent offers doc IS the source of truth for its EXCHANGE listing —
    // reprice a tool and the market follows, with no separate listing step. Its report is carried out
    // as `unknown` and narrowed by type only, so this compiles whether the projection returns a
    // report or nothing: the shape is exchange-projection.ts's to decide.
    const exchangeReport: unknown = await reconcileAfterSourceWrite(storage, gaii, key);

    // Organism content lives under organism.{id}.*; the organism views listen on 'organisms' only,
    // rather than on the global 'memory' firehose of every agent's every write.
    if (key.startsWith('organism.')) emitChange('organisms');
    // The new account's welcome (services/home/welcome.ts) leaves the open home page the moment an
    // AI of the person acknowledges it: the home state listens on 'home', and only the writer's
    // owner hears it.
    if (key === WELCOME_KEY) emitChange('home', gaii);

    // A write to an owner key may start a workflow. The engine matches the owner-GHII namespace, so
    // an agent-namespace write does not fire owner-keyed triggers.
    if (!noTriggers) nodeContext().workflow?.onMemoryWrite(gaii, key)
        .catch(e => logger.error('workflow event trigger (memory.write) failed', { key, error: String(e) }));

    // Push memory.write to any subscribed ecosystem app of this owner.
    if (!noTriggers) emitEcosystemMemoryWrite(storage, config, gaii, key)
        .catch(e => logger.error('ecosystem outbound (memory.write) failed', { key, error: String(e) }));

    // When a connected app publishes on a key matching an enabled recipe's glob, materialise an
    // agent task for each configured agent.
    if (!noTriggers) runAutomationRecipesForWrite(storage, config, gaii, key, writerPrincipal)
        .catch(e => logger.error('ecosystem automation recipe trigger failed', { key, error: String(e) }));

    // Activation: the third way an account first produces something durable is its AGENT writing
    // through the connection. Owner-session and onboarding-marker writes are excluded — the first is
    // the person's own hand, the second is the funnel measuring itself.
    if (deps.fromAgent && deps.ownerName && !key.startsWith('onboarding.')) {
        void import('../onboarding/funnel.js')
            .then(m => m.recordActivation(storage, config, deps.ownerName!, 'agent'))
            .catch(e => logger.warn('memory write: activation marker is best-effort', { error: String(e) }));
    }

    return exchangeReport == null ? {} : { exchange: exchangeReport as ExchangeReconcileReport };
}
