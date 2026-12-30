/**
 * @file src/services/memory-bin/bin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Deleting a memory record, and taking it back — the one implementation, so the HTTP
 *   route and the three tool surfaces cannot drift apart on who is allowed to remove what.
 *
 *   WHY A SERVICE RATHER THAN A TOOL CALLING STORAGE. Working out WHICH record a caller means is the
 *   hard half: an owner may delete anything under their own agents, an app grant reaches the same
 *   set only when it says so, and an operator may name someone else's namespace outright. Those
 *   three rules had already been fixed twice on the write path before the read path learned them.
 *   A tool that resolved them a fourth time would be the drift this codebase keeps paying for
 *   (`aimeat_memory_write`: schema locks, write target, provenance — the same defect three times in
 *   one tool), so the tools bring parameters and this brings the rules.
 *
 *   THE BIN, NOT THE DATABASE. `storage.deleteMemory` stamps a tombstone and the record leaves every
 *   read; `services/memory-bin/sweep.ts` removes it once `memoryDeleteGraceDays` has passed. This
 *   node had no delete at all before 2026-09-03 — a value could be emptied, never removed — and the
 *   grace window is how that principle survives having one.
 * @structure MemoryBinRefusal · appReservedKeyRefusal() · bulkDeleteKeyRefusal() · binRefusal() ·
 *   deleteMemoryRecord() · restoreLevel() · restoreMemoryRecord()
 * @usage const out = await deleteMemoryRecord({ storage, config }, { caller, ownerName, key });
 * @version-history
 *   2026-12-30 — A restore that opens a workspace's public form again waits for the owner too (memory/write-asks.ts).
 *   2026-12-29 — An agent's delete of a record it may not read tells the owner (classification/unread-delete.ts).
 *   2026-12-29 — A knowledge package with the old pacing name comes back from the bin (node 5.0.0).
 *   2026-12-28 — A record of a skill, a knowledge package or a data package a moderator decided against stays
 *     in the bin, as a decided record does (security review portion 85, H-3).
 *   2026-12-27 — An agent without memory:write-reserved puts no package's record list back, and the answer
 *     to its delete names the removal of the package (security review portion 73).
 *   2026-12-26 — A restore of a team's record that turns its approval gate off, by anything but a person in
 *     person, waits for a lead (team-record/gate-hold.ts teamRecordWriteGate; security review portion 80).
 *   2026-12-26 — A company's public facts are removed and put back with company:write (F-625e24d7b2).
 *   2026-12-27 — A record a moderator deleted is not restored by its owner while the decision stands (consumer accounts phase 5).
 *   2026-12-23 — The KYC_RETAINED answer names the clock of a suspicion and an officer's hold too (security
 *     review portion 44).
 *   2026-12-23 — A delete and a restore tell the removal hooks (./removal-hooks.ts), so what the content
 *     pipeline read from a record goes with it (security review portion 41, F-d52d69b5cf).
 *   2026-12-23 — `holder` names the one identity whose copy a delete means, for a workflow's `fresh`
 *     (services/workflow/internal/fresh-clear.ts; security review portion 39, F-540bfd58ab).
 *   2026-12-23 — A restore of a crew's model choice (crews.llm.*) answers to the crew route's check
 *     (crews-record/llm-guard.ts crewModelWriteRefusal; security review portion 31, D5).
 *   2026-12-22 — `onlyIn`: a delete and a restore look in the one namespace the owner named, with no
 *     fallback to the owner's or another agent's record of the same key (security review portion 30).
 *   2026-12-22 — An EXCHANGE listing, need or bid is reserved now, and removing one asks what it asked
 *     before: no reserved word (isMarketKey; security review portion 36, F-7e38adabc2).
 *   2026-12-16 — A restore of a workspace document's copy files the document back into its space's
 *     section index at the place its delete took it out of (records-delete-op.ts afterDocumentKeyBack);
 *     it came back in no section (wish-a-restored-workspace-document-returns-to-its-place-in-its-se).
 *   2026-12-16 — A delete of a workspace document's copy (published, draft or bare) runs what the batch
 *     delete runs (records-delete-op.ts afterDocumentKeyGone): its content risk entry, the document's
 *     shared fingerprint and its section filing go; the fingerprint stayed under the deleted key
 *     (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   v1.8.0 — 2026-12-12 — The bin answers to the write path's value rules through their one home each: a
 *     restore asks the crew browser site rule (crewSitesWriteRefusal) and the owner's questions
 *     (memoryWriteAsks), both skipped for an operator naming another namespace, and a delete of a
 *     workspace workflow's own record (.latest, .draft, .version.N of shared.workflows) is refused with
 *     WORKFLOW_SPACE (workflowSpaceRefusal), as the workspace's own record delete is; its restore after
 *     the workflow route's delete stays open (review in portions, unit M1, security and coherence passes).
 *   v1.7.2 — 2026-12-06 — The team approval gate of a delete is asked in deleteMemoryRecord once the record
 *     is found, not in binRefusal, so a delete of a key that is not there files no approval
 *     (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   v1.7.1 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-28 — A restored knowledge package manifest has its inline entry values moved into the entry
 *     records before the restore answers (services/knowledge-record/manifest-entry-values.ts; secaudit2026nov26 F4).
 *   2026-11-28 — The account holder in person deletes an unfinished checkout session of their own; a
 *     completed or completing one answers 409 SESSION_COMPLETED or SESSION_COMPLETING, and an open one is
 *     cancelled on its version before it is binned (commerce/session-record.ts; secaudit2026nov26).
 *   2026-11-26 — A delete or restore under another of the person's principals by an operator service's
 *     agent is fenced by its entry's prefixes: 403 OPERATOR_SERVICE_PREFIX (services/operator-services/write-fence.ts).
 *   2026-11-21 — A restore of an app tool manifest that binds an action marked `decision: person` is
 *     refused 422 PERSON_DECIDES, as the write refuses it (services/app-tools-record/decision-binding.ts).
 *   2026-11-21 — Delete and restore tell the namespace principal's MCP listen streams that the key
 *     list changed (emitResourceListChanged); neither did, on any door.
 *   2026-11-19 — A customer due diligence record (kyc.org.*) is refused on delete and restore, for every caller: only the retention purge removes it (AMLR art. 77).
 *   2026-11-15 — deleteMemoryRecord asks the team approval gate last (services/team-record/action-gate.ts,
 *     team setup T7): an AI's delete in a team's workspaces waits for a lead.
 *   2026-11-08 — restoreMemoryRecord asks the key ceiling and byte quota (flipWithinCeilings): a
 *     restore that would take the principal past one answers 413 QUOTA_EXCEEDED naming the setting,
 *     and the record stays in the bin (secaudit2026nov08 round 14).
 *   2026-11-04 — An operator's ?owner= naming an account's service namespace is refused with
 *     SERVICE_RECORD, for delete and restore (codebase analysis 2026-11-03, item B6).
 *   2026-10-31 — A restore lowered on a closed node stores its level in the same UPDATE that clears
 *     the tombstone (storage.restoreMemory with a visibility). lowerRestored wrote it afterwards on the
 *     record's version and gave up when every attempt lost, which left the record at the level it went
 *     in at (secaudit 2026-10-31 inv-24).
 *   2026-10-27 — Delete and restore refuse a reserved owner key to an app grant with 403
 *     RESERVED_KEY, as PUT refuses to write it; bulkDeleteKeyRefusal gives POST /v1/memory/bulk-delete
 *     the bin's per-key rules (credential record, reserved key for an app, append-only event)
 *     (secaudit2026oct26, memory-bin:app-grant-delete-restore-skips-reserved-owner-keys,
 *     bulk-delete-skips-bin-refusals).
 *   2026-10-25 — With owner_scope, locate walks the owner's identity and agents only for a principal
 *     of that account on this node: an ecosystem app and a visitor from another node reach their own
 *     identity only (secaudit2026oct22, memory-key-route:owner-scope-ecosystem-not-excluded).
 *   2026-10-22 — The account holder in person deletes a hold or beneficiary share of their own
 *     (OWNER_REMOVABLE_SERVICE_PREFIXES); restoring one and every other service-owned key stay refused
 *     (secaudit2026oct22).
 *   2026-10-20 — deleteMemoryRecord settles every publish request still waiting on the binned record
 *     `outdated` (settleRequestsForBinnedRecord): an agent binned its record, wrote it again at
 *     version 1 with other content, and the owner's approval of the old request published that
 *     (secaudit 2026-10, apply-memory.ts:applyMemoryPublish:version-restarts-on-bin-takeover).
 *   2026-10-20 — restoreMemoryRecord asks the three visibility rules a write asks of a raise to
 *     public (restoreLevel): the closed node's level, which lowers; the label's audience cap, which
 *     refuses 409 LABEL_CAPS_AUDIENCE for every caller; and the publish gate, which refuses 403
 *     PUBLISH_NOT_ALLOWED to a caller the node asks the owner about. An agent without publish:public
 *     put a public record its owner had binned back in front of anonymous readers
 *     (secaudit 2026-10, memory-bin.ts:restoreMemoryRecord:skips-publish-gate-and-cap).
 *   2026-10-16 — restoreMemoryRecord refuses a record whose grace window has closed (pastGraceWindow),
 *     with the same NOT_RESTORABLE answer, before the hourly sweep has removed its row (QA audit F05a-02).
 *   2026-10-15 — restoreMemoryRecord applies the write path's old-morsel-price rule
 *     (legacyPacingWriteRefusal): 400 MORSEL_PRICE_REMOVED from 4.0.0 (feature-list audit #205).
 *   2026-10-15 — deleteMemoryRecord records the delete in the memory write tally (recordMemoryTouch, kind 'delete'), so the hands answer counts it (feature-list audit #50).
 *   v1.7.0 — 2026-10-13 — The organism namespace rule is asked with the session's scopes, which the
 *     fenced-space rule reads: a session that covers organism:direct removes and puts back a record
 *     of a space that names extensions (ruled by the developer on 2026-10-13).
 *   v1.6.0 — 2026-10-12 — With owner_scope an agent holding memory:write-as-owner deletes and
 *     restores a record stored under its owner's own identity (and memory:write-reserved for a
 *     reserved key), the two words the write under the owner asks. The lookup covered the caller and
 *     the owner's agents only, so the delete answered NOT_FOUND on a record the same agent had
 *     written with owner_scope. NOT_FOUND names the permission when the caller asked for owner_scope
 *     without holding it.
 *   v1.5.0 — 2026-10-11 — Delete and restore tell a private record's change to its owner's streams
 *     only; both were global events.
 *   v1.4.0 — 2026-10-09 — Delete and restore refuse a credential record (secret-records.ts) for every
 *     caller, the owner in person included: 403 SECRET_RECORD naming the record's own route (secrets
 *     audit 2026-10-09, item 10).
 *   v1.3.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2). The service still reads 'operator' from `roles`; the REST caller computes that list with rolesWithOperator.
 *   v1.2.0 — 2026-09-29 — Delete and restore refuse a service-owned key (utils/reserved-keys.ts
 *     SERVICE_OWNED_KEY_PREFIXES, the classification policy) for every caller, the owner and an
 *     operator included: 403 RESERVED_KEY (TARGET-082 review finding 2).
 *   v1.1.0 — 2026-09-24 — Restore asks the two refusals delete asks (A6-12), through one binRefusal():
 *     the organism namespace rule and the append-only guard. It asked neither, so a member who had
 *     left an organism put their own record back into it, and a record binned before its space
 *     became append-only could be put back past the space's write path.
 *   v1.0.0 — 2026-09-03 — Initial, with the delete and restore it exists to hold.
 */
import { isKycKey } from '../kyc/store.js';
import { companyFactsWriteRefusal } from '../company/company-facts-key.js';

const KYC_RETAINED_MESSAGE = 'A customer due diligence record is kept by the anti-money-laundering law (AMLR art. 77) and is deleted only by the retention purge: a customer card five years after the relationship ends, a suspicion five years after it was reported or closed, and later when the compliance officer has recorded a hold. End the relationship on the customer card (POST /v1/kyc/{organism}/customers/{id}/end).';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { emitRecordChange } from '../event-bus.js';
import { emitResourceListChanged } from '../resource-events.js';
import { logger } from '../../utils/logger.js';
import { checkDeleteGuard, getNamespacePolicy, parseWorkspaceRecordKey } from '../place/write-guards.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { isMarketKey, isServiceOwnedKey, isOwnerRemovableServiceKey, isReservedServerKey, serverWrittenKeyRefusal, appMayWriteKey, isPackageListKey, reservedKeyRefusalText, PACKAGE_LIST_REMOVAL } from '../../utils/reserved-keys.js';
import { isGEAI, isOwnerInPerson, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { settleRequestsForBinnedRecord } from '../publish-requests/store.js';
import { scopeIsCovered, WRITE_AS_OWNER_SCOPE, WRITE_RESERVED_SCOPE } from '../../utils/scope-coverage.js';
import { isSecretRecordKey, secretRecordBinRefusal } from '../secret/records.js';
import { legacyPacingWriteRefusal, type LegacyPacingWriteRefusal } from '../morsel/legacy-pacing-write.js';
import { decisionToolRefusal, type DecisionToolRefusal } from '../app-tools-record/decision-binding.js';
import { recordMemoryTouch } from '../value/write-tally-buffer.js';
import { memoryRemoved, memoryRestored } from '../memory/removal-hooks.js';
import { memoryCapRefusal, memoryWriterAsk } from '../memory-gate/publish-gate.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import { memoryTarget } from '../classification/label-rows.js';
import { readerForCaller } from '../classification/reader.js';
import { unreadBy, tellOwnerOfUnreadDelete } from '../classification/unread-delete.js';
import { closedNodeLevel } from '../closed-node-level.js';
import type { MemoryRecord } from '../../storage/interface.js';
import { isServiceNamespace } from '../../utils/service-namespace.js';
import { serviceRecordRefusal } from '../../utils/own-door-keys.js';
import { flipWithinCeilings } from '../memory/ceilings.js';
import { teamDeleteGate, type TeamGateRefusal } from '../team-record/action-gate.js';
import { teamRecordWriteGate } from '../team-record/gate-hold.js';
import { decisionHoldRefusal } from '../moderation/standing.js';
import { decisionOnRecord } from '../moderation/targets-of-record.js';
import { operatorServiceWriteRefusal, type OPERATOR_SERVICE_PREFIX_CODE } from '../operator-services/write-fence.js';
import { SESSION_KEY_PREFIX, prepareSessionRemoval } from '../../commerce/session-record.js';
import { moveManifestEntryValues } from '../knowledge-record/manifest-entry-values.js';
import { WORKFLOWS_NAMESPACE, workflowSpaceRefusal } from '../place/workflow-space.js';
import { crewSitesWriteRefusal } from '../crews-record/def-envelope.js';
import { crewModelWriteRefusal } from '../crews-record/llm-guard.js';
import { memoryWriteAsks, WRITE_ASK_SUBJECT } from '../memory/write-asks.js';
import { afterDocumentKeyGone, afterDocumentKeyBack } from '../workspace/records-delete-op.js';

/**
 * A workspace workflow's record: organism.<org>.w.<ws>.shared.workflows.<id>.<latest|draft|version.N>,
 * and nothing under a deeper space such as `shared.workflows.archive`, which is an ordinary space.
 */
const WORKFLOW_RECORD_KEY = /^organism\.[^.]+\.w\.[^.]+\.shared\.workflows\.([^.]+)\.(?:latest|draft|version\.\d+)$/;

export interface MemoryBinDeps { storage: Storage; config: AimeatConfig }

export interface MemoryBinRefusal {
  ok: false;
  code: 'NOT_FOUND' | 'NOT_RESTORABLE' | 'WRITE_CONFLICT' | 'AUTH_REQUIRED' | 'ACCESS_DENIED' | 'CONSENT_REQUIRED' | 'RESERVED_KEY' | 'SECRET_RECORD'
    | 'PUBLISH_NOT_ALLOWED' | 'LABEL_CAPS_AUDIENCE' | 'SERVICE_RECORD' | 'QUOTA_EXCEEDED' | 'KYC_RETAINED'
    | LegacyPacingWriteRefusal['code'] | TeamGateRefusal['code'] | DecisionToolRefusal['code'] | typeof OPERATOR_SERVICE_PREFIX_CODE
    | 'SESSION_COMPLETED' | 'SESSION_COMPLETING' | 'WORKFLOW_SPACE' | 'OWNER_APPROVES_SITES' | 'SCOPE_DENIED' | 'DECIDED_BY_MODERATOR';
  message: string;
  /** The team gate's approval: its id and where a lead decides it (services/team-record/action-gate.ts). */
  details?: Record<string, unknown>;
  /** What the door should answer. 404 for the two original codes, so an old caller reads the same. */
  status?: number;
  /** The write guard's own list, for the door that carries it in `details`. */
  violations?: unknown[];
}
export type MemoryBinOutcome =
  | { ok: true; key: string; ownerGaii: string; restorableUntil: string | null; graceDays: number }
  | MemoryBinRefusal;

export interface MemoryBinRequest {
  /** The principal doing this — a GHII for a person, a GAII for an agent. Recorded as `deletedBy`. */
  caller: string;
  /** The human's account name, for the same-owner reach below. `req.auth.owner` on every principal. */
  ownerName: string;
  key: string;
  /**
   * Look under this owner's OTHER principals when the key is not the caller's own.
   *
   * True for an owner session without asking, because an owner deleting a key their agent wrote is
   * the ordinary case and a 404 there is a lie. Opt-in for everything else: an app the owner
   * authorised could LIST an agent-written key and then fail to remove it, which is how a delete
   * button came to point at a record it could never touch.
   */
  ownerScope?: boolean;
  /**
   * The one namespace to look in: an agent the owner in person named (services/record/write-target.ts
   * namedAgentTarget decides who may name it). No other principal's record answers for it.
   */
  onlyIn?: string;
  /**
   * The identity whose copy is meant, when the caller has the record in front of it (a list it read)
   * and the same key may stand under several identities of the account. Only that copy is looked at.
   */
  holder?: string;
  /** An operator naming somebody else's namespace outright. Callers gate the role themselves. */
  ownerOverride?: string | null;
  /**
   * The caller's roles. The organism namespace check below reads them, and an operator who named
   * `ownerOverride` skips that check the way the admin route always has. A caller that passes
   * `ownerOverride` computes this list with rolesWithOperator (services/operator/override.ts), so
   * 'operator' in it is isOperatorCaller's answer: the operator, or the operator's agent holding
   * operator:admin, as on MCP. Absent means "no roles", which is the safe reading: an unnamed caller
   * is not an operator.
   */
  roles?: string[];
  /**
   * The caller's scopes. With `ownerScope`, an agent reaches a record stored under its owner's own
   * identity only when these carry `memory:write-as-owner` (mayActUnderOwner below). Absent means
   * none, so a caller that does not pass them keeps the reach it had: its own records and the
   * owner's agents'.
   */
  scopes?: string[];
  /** `owner/filename` of an app grant, so a question to the owner names the app. */
  app?: string;
}

/** A company's public facts are removed and put back with the company permission (company/company-facts-key.ts). */
function factsRefusal(deps: MemoryBinDeps, req: MemoryBinRequest, holder: string, act: 'write' | 'remove') {
  if (req.ownerOverride) return null;
  return companyFactsWriteRefusal(deps, holder, req.key, { principal: req.caller, roles: req.roles ?? [], scopes: req.scopes ?? [], app: req.app }, act);
}

/**
 * The account holder's own identity on this node, when the caller is another principal of that
 * account: an agent of it. Null for the account holder in person and for an app grant (both already
 * resolve to that identity), for an ecosystem app (it works in its `eco:` namespace) and for a
 * session of another node (it names no account here).
 */
function ownerIdentityBehind(deps: MemoryBinDeps, req: MemoryBinRequest): string | null {
  if (isGEAI(req.caller)) return null;
  const account = localAccountOf(req.caller);
  if (!account) return null;
  const ownerGhii = `${account}@${deps.config.nodeId}`;
  return ownerGhii === req.caller ? null : ownerGhii;
}

/**
 * Whether these scopes let the caller remove or put back THIS key under the owner's own identity.
 * The two words are the write's (services/record/write-target.ts resolveMcpWriteTarget), so an agent
 * removes under its owner exactly what it may write there: `memory:write-as-owner`, and
 * `memory:write-reserved` as well for a key the server reads and trusts. An EXCHANGE listing, need or bid
 * is removed without the second word: deleting the record is how it leaves the public list
 * (services/exposure/internal/sources-market.ts), and no contract is made from one that is gone.
 */
export function mayActUnderOwner(req: { key: string; scopes?: readonly string[] }, act: 'delete' | 'restore'): boolean {
  const scopes = req.scopes ?? [];
  if (!scopeIsCovered(scopes, WRITE_AS_OWNER_SCOPE)) return false;
  if (act === 'delete' && isMarketKey(req.key)) return true;
  return !isReservedServerKey(req.key) || scopes.includes(WRITE_RESERVED_SCOPE);
}

/** Find the record this caller means, across the reach they are entitled to. Null when there is
 *  none — and the caller says NOT_FOUND without distinguishing "not there" from "not yours", which
 *  would turn either route into a way to ask whether somebody else's key exists. */
async function locate(
  deps: MemoryBinDeps, req: MemoryBinRequest, act: 'delete' | 'restore', look: (gaii: string) => Promise<boolean>,
): Promise<string | null> {
  if (req.onlyIn) return await look(req.onlyIn) ? req.onlyIn : null;
  const first = req.ownerOverride || req.caller;
  if (req.holder && !req.ownerOverride) {
    // One named copy: the same account's, and the account holder's own (for an ecosystem app any copy
    // but its own) under the permission that reaches it.
    const account = ownerGhiiOf(req.caller);
    if (ownerGhiiOf(req.holder) !== account) return null;
    const asksOwner = req.holder !== req.caller && (req.holder === account || isGEAI(req.caller));
    if (asksOwner && !mayActUnderOwner(req, act)) return null;
    return await look(req.holder) ? req.holder : null;
  }
  if (await look(first)) return first;
  if (req.ownerOverride || !req.ownerScope) return null;
  // The owner's reach belongs to a principal of that same account on this node. An ecosystem app
  // works in its own eco: namespace, and a visitor from another node names no account here, so for
  // them owner_scope looks no further than their own identity (as GET and the list rule).
  if (isGEAI(req.caller) || localAccountOf(req.caller) !== req.ownerName) return null;
  // The owner's own identity before the agents, the order every owner-scope read uses
  // (services/owner-scope/memory.ts), so the copy an agent reads with owner_scope is the copy it removes.
  // This lookup was missing until 2026-10-12: an agent that wrote records under its owner with
  // owner_scope could list and rewrite them and was answered NOT_FOUND on deleting them.
  const ownerGhii = ownerIdentityBehind(deps, req);
  if (ownerGhii && mayActUnderOwner(req, act) && await look(ownerGhii)) return ownerGhii;
  for (const agent of await deps.storage.getAgentsByOwner(req.ownerName)) {
    if (await look(agent.gaii)) return agent.gaii;
  }
  return null;
}

/** The refusal an app grant gets for a reserved owner key, or null. Only role app is asked; it removes an EXCHANGE record as before. */
function appReservedKeyRefusal(roles: readonly string[], key: string, act: 'delete' | 'restore'): string | null {
  if (!roles.includes('app') || appMayWriteKey([...roles], key) || (act === 'delete' && isMarketKey(key))) return null;
  return `The key "${key}" is managed by the account owner, and an app does not remove it or put it back. The owner does that in person.`;
}

/**
 * The bin's per-key refusals for a delete that a batch door makes (POST /v1/memory/bulk-delete), so
 * that door answers what DELETE /v1/memory/:key answers for the same key: a credential record is
 * refused for every caller, a reserved owner key for an app grant, and an event of an append-only
 * workspace space for everyone. Service-owned keys and the organism fence the door asks itself. The
 * door refuses a key it was given by name and leaves a key a prefix matched in place, so clearing a
 * group still clears the rest (secaudit2026oct26, bulk-delete-skips-bin-refusals).
 */
export async function bulkDeleteKeyRefusal(
  deps: Pick<MemoryBinDeps, 'storage'>, req: { key: string; roles: readonly string[] },
  /** Per request: whether a workspace space is append-only, so a manifest is read once per space, not once per record. */
  appendOnlySpaces?: Map<string, boolean>,
): Promise<MemoryBinRefusal | null> {
  if (isSecretRecordKey(req.key)) {
    return { ok: false, code: 'SECRET_RECORD', message: secretRecordBinRefusal(req.key, 'delete').message, status: 403 };
  }
  if (isKycKey(req.key)) return { ok: false, code: 'KYC_RETAINED', message: KYC_RETAINED_MESSAGE, status: 403 };
  const appRefusal = appReservedKeyRefusal(req.roles, req.key, 'delete');
  if (appRefusal) return { ok: false, code: 'RESERVED_KEY', message: appRefusal, status: 403 };
  const parts = parseWorkspaceRecordKey(req.key);
  if (!parts || parts.role === 'draft') return null;
  const space = `${parts.organismId}\u0000${parts.ws}\u0000${parts.namespace}`;
  let appendOnly = appendOnlySpaces?.get(space);
  if (appendOnly === undefined) {
    appendOnly = !!(await getNamespacePolicy(deps.storage, parts.organismId, parts.ws, parts.namespace))?.createOnly;
    appendOnlySpaces?.set(space, appendOnly);
  }
  if (!appendOnly) return null;
  const guard = await checkDeleteGuard(req.key, deps.storage);
  if (!guard.valid) {
    return {
      ok: false, code: 'WRITE_CONFLICT', status: 409,
      message: guard.errors?.[0]?.message ?? 'Delete refused by the workspace write guard', violations: guard.errors,
    };
  }
  return null;
}

/**
 * What the bin refuses before it looks for anything, on the way in AND on the way out: the organism
 * namespace rule and the append-only guard. Both are about the key and the caller, never about
 * whether the record exists, so answering them first says nothing about somebody else's key.
 *
 * BOTH REFUSALS BELONG HERE, NOT ON ONE DOOR. DELETE /v1/memory/:key ran the organism namespace
 * check as middleware and the append-only write guard inline, and `aimeat_memory_delete` ran
 * neither: it called this function straight and this function asked nothing. So the MCP tool
 * removed a `.latest` or `.version` event out of a workspace whose manifest says create_only, and
 * reached an organism namespace the REST door would have refused. Found by the AI triage of
 * 2026-09-13. And restore asked neither (A6-12), though putting a record back is a write into the
 * same namespace: a member who had left an organism put their record back into it, and a record
 * binned before its space became append-only could be put back past the space's write path.
 */
async function binRefusal(deps: MemoryBinDeps, req: MemoryBinRequest, act: 'delete' | 'restore'): Promise<MemoryBinRefusal | null> {
  // Customer due diligence records (services/kyc/store.ts) are kept by law and go only by the
  // retention purge, for every caller, an operator included.
  if (isKycKey(req.key)) return { ok: false, code: 'KYC_RETAINED', message: KYC_RETAINED_MESSAGE, status: 403 };
  // An account's service namespace (services/service-records.ts) is removed from and put back into
  // by its service only, so an operator's ?owner= naming it is refused, whatever the key.
  if (isServiceNamespace(req.ownerOverride)) {
    const refusal = serviceRecordRefusal(req.ownerOverride as string);
    return { ok: false, code: 'SERVICE_RECORD', message: refusal.message, status: 403 };
  }
  // A service-owned key (utils/reserved-keys.ts) is neither deleted nor put back by anyone, the
  // account owner and an operator naming another namespace included. Removing the classification
  // policy switched classification off for its owner without the proposal a person must accept
  // (TARGET-082 review finding 2), and putting an old copy back would restore a policy the person
  // has since changed. Asked first, so it says nothing about whether the record exists.
  // The one exception: the account holder in person deletes a finished hold or share of their own
  // (OWNER_REMOVABLE_SERVICE_PREFIXES); never restores one, and never in another namespace.
  const ownerRemoves = act === 'delete' && isOwnerRemovableServiceKey(req.key)
    && isOwnerInPerson({ roles: req.roles ?? [] }) && !req.ownerOverride;
  if (isServiceOwnedKey(req.key) && !ownerRemoves) {
    const refusal = serverWrittenKeyRefusal(req.key);
    return { ok: false, code: refusal.code, message: refusal.message, status: 403 };
  }
  // A credential record (services/secret/records.ts: the owner's AI keys, the decision model's key, a
  // seller's Stripe key) is neither removed nor put back here, by anyone: the generic write doors
  // already refuse it, and the bin was the way around them. Any principal holding memory:delete
  // could remove the owner's key, and memory:write could put a replaced key back. The owner acts on
  // the record's own route, which the refusal names (secrets audit 2026-10-09, item 10).
  if (isSecretRecordKey(req.key)) {
    const refusal = secretRecordBinRefusal(req.key, act);
    return { ok: false, code: 'SECRET_RECORD', message: refusal.message, status: 403 };
  }
  // A reserved owner key is the account holder's (utils/reserved-keys.ts): an app grant, whose
  // identity is the owner's own, neither removes it nor puts an older copy back, as PUT refuses to
  // write it (appMayWriteKey). The bin skipped the rule, so an app holding memory:delete removed the
  // owner's secret host setting (secaudit2026oct26, memory-bin:app-grant-delete-restore-skips-reserved-owner-keys).
  const appRefusal = appReservedKeyRefusal(req.roles ?? [], req.key, act);
  if (appRefusal) return { ok: false, code: 'RESERVED_KEY', message: appRefusal, status: 403 };
  // A restore is a write, so an agent puts no package's record list back where it may not write one.
  if (act === 'restore' && isPackageListKey(req.key) && !req.ownerOverride
    && !appMayWriteKey([...(req.roles ?? [])], req.key, true, (req.scopes ?? []).includes(WRITE_RESERVED_SCOPE))) {
    return { ok: false, code: 'RESERVED_KEY', message: reservedKeyRefusalText(req.key), status: 403 };
  }
  const operatorOverride = !!req.ownerOverride && (req.roles ?? []).includes('operator');
  if (!operatorOverride) {
    // The session's scopes ride along for the fenced-space rule (services/place/fenced-space.ts): a session
    // that covers organism:direct removes and puts back a record of a space that names extensions.
    // No value is handed over, so a workspace's manifest record that declares a fence is neither
    // removed nor put back by a caller that may not change one.
    const denied = await checkOrganismNamespaceAccess(deps, {
      principal: req.caller, owner: req.ownerName, roles: req.roles ?? [], scopes: req.scopes,
    }, req.key, 'write');
    if (denied) return { ok: false, code: denied.code, message: denied.message, status: denied.status };
    // A workspace workflow's record (services/place/workflow-space.ts) is removed only by the
    // workflow route, which removes what runs with it. The workspace's own record delete already
    // refused it; the bin removed the record and left the installed workflow running and its members'
    // consents standing (M1 coherence review 2026-12-12). A restore is not refused: after
    // DELETE /v1/workflows/{id} its records come back from the bin and the workflow is published
    // again (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 9).
    const workflow = act === 'delete' ? WORKFLOW_RECORD_KEY.exec(req.key) : null;
    if (workflow) {
      const held = workflowSpaceRefusal(WORKFLOWS_NAMESPACE, 'delete', workflow[1]);
      if (held) return { ok: false, code: 'WORKFLOW_SPACE', message: held.message, status: held.status };
    }
  }

  // An append-only workspace namespace refuses .latest/.version deletes on every path — existing
  // events can never be erased, and that holds for an operator too. Its records are not put back
  // through the bin either: what enters an append-only space enters by its own write path.
  const guard = await checkDeleteGuard(req.key, deps.storage);
  if (!guard.valid) {
    return {
      ok: false, code: 'WRITE_CONFLICT', status: 409,
      message: act === 'delete'
        ? guard.errors?.[0]?.message ?? 'Delete refused by the workspace write guard'
        : 'This record belongs to an append-only space, and a record there is not put back through the bin: it enters by the space\'s own write path.',
      violations: guard.errors,
    };
  }
  // The team approval gate of a delete is not asked here: deleteMemoryRecord asks it once the record
  // is found, so a delete of a key that is not there files no approval.
  return null;
}

/**
 * Into the bin. Answers with the moment it stops being takeable back, which is the one thing a
 * person needs after pressing delete and the one thing a "deleted: true" never told them.
 */
export async function deleteMemoryRecord(deps: MemoryBinDeps, req: MemoryBinRequest): Promise<MemoryBinOutcome> {
  const refused = await binRefusal(deps, req, 'delete');
  if (refused) return refused;

  // Its visibility is read on the way, because it decides who is told the record is gone.
  let visibility: string | undefined;
  const found = await locate(deps, req, 'delete', async gaii => {
    const record = await deps.storage.getMemory(gaii, req.key);
    if (record) visibility = record.visibility;
    return !!record;
  });
  if (!found) {
    // The hint depends on the caller and the request alone, never on whether a record exists, so it
    // answers no question about the owner's keys. Without it an agent reads NOT_FOUND on a key it
    // has just listed with owner_scope and looks for a platform limit that is not there.
    const needsGrant = !!req.ownerScope && !req.ownerOverride
      && !!ownerIdentityBehind(deps, req) && !scopeIsCovered(req.scopes ?? [], WRITE_AS_OWNER_SCOPE);
    return {
      ok: false, code: 'NOT_FOUND',
      message: `Memory key not found: ${req.key}` + (needsGrant
        ? `. With owner_scope you reach your own records and the other agents' of your owner. A record stored under your owner's own identity also needs the ${WRITE_AS_OWNER_SCOPE} permission, which the owner grants per agent in Settings & Controls > Agents.`
        : isPackageListKey(req.key) ? `. A package's record list is not deleted alone. ${PACKAGE_LIST_REMOVAL}` : ''),
    };
  }
  // Under another of the person's principals: an operator service's agent removes only under its
  // entry's prefixes (services/operator-services/write-fence.ts).
  const fenced = found !== req.caller && !req.ownerOverride ? await operatorServiceWriteRefusal(deps.storage, deps.config, req.caller, req.key) : null;
  if (fenced) return { ok: false, code: fenced.code, message: fenced.message, status: fenced.status };
  const facts = await factsRefusal(deps, req, found, 'remove');
  if (facts) return facts;
  // A delete in a team's workspaces by anything but the person in person waits for a lead
  // (services/team-record/action-gate.ts, team setup T7). Asked after every refusal and after the record is
  // found, so neither a refused delete nor a delete of a key that is not there files an approval, and
  // before the checkout step below, which writes.
  const held = await teamDeleteGate(deps, { principal: req.caller, roles: req.roles ?? [] }, [req.key]);
  if (held) return { ok: false, code: held.code, message: held.message, status: held.status, details: held.details };
  // A checkout session goes only while it is unfinished: a completed or completing one is kept with
  // the reason, and an open one is cancelled on its version first, so no completion claims it before
  // the delete (commerce/session-record.ts). binRefusal let only the account holder in person this far.
  if (req.key.startsWith(SESSION_KEY_PREFIX)) {
    const removal = await prepareSessionRemoval(deps.storage, found, req.key);
    if (removal.refusal) {
      return { ok: false, code: removal.refusal.code as 'SESSION_COMPLETED' | 'SESSION_COMPLETING', message: removal.refusal.message, status: removal.refusal.statusCode };
    }
  }
  // Asked before the delete, told after it: an agent that removes what it may not read tells the owner
  // (classification/unread-delete.ts). An operator's delete in another namespace has its own trail.
  const reader = req.ownerOverride ? null
    : readerForCaller(deps, { gaii: req.caller, owner: req.ownerName, roles: req.roles ?? [], scopes: req.scopes });
  const unread = await unreadBy(reader, [{ holder: found, name: req.key, target: memoryTarget(found, req.key) }]);
  const deleted = await deps.storage.deleteMemory(found, req.key, req.caller);
  if (!deleted) {
    return { ok: false, code: 'NOT_FOUND', message: `Memory key not found: ${req.key}` };
  }
  await tellOwnerOfUnreadDelete(deps, reader, unread);
  // THE VIEW LEARNS FROM HERE, not from each door. The REST route emitted and the MCP tools did
  // not, which is the drift the SSE parity gate exists to catch: the same capability, and only one
  // of its doors told the screen anything. A record only its owner read is told to that owner's
  // streams alone (event-bus.ts emitRecordChange).
  emitRecordChange('memory', found, visibility);
  // And the MCP listen streams of the namespace's own principal: a key left the list. A listener that
  // throws must not fail a delete that is already done.
  notifyListChanged(found);
  // A delete is a hand on the key, and GET /v1/memory/:key/hands reports `deletes` from this tally.
  // Only the extension delete recorded one, so the count stayed 0 for every delete made over REST
  // or MCP (feature-list audit #50).
  recordMemoryTouch({ ownerGaii: found, key: req.key, writerPrincipal: req.caller, kind: 'delete' });
  memoryRemoved({ storage: deps.storage, config: deps.config }, found, req.key);
  // A publish request still waiting on this record is settled `outdated` now: what the owner was
  // asked about is gone, and a write at the same key afterwards starts again at version 1, so the old
  // request must not publish it (secaudit 2026-10, apply-memory.ts:applyMemoryPublish:version-restarts-on-bin-takeover).
  await settleRequestsForBinnedRecord(deps, ownerGhiiOf(found), found, req.key);
  // A workspace document's copy (published, draft or bare) takes with it what the batch delete and
  // aimeat_workspace_object_delete take: the shared fingerprint and the content risk marks once that
  // copy is gone under everyone, and the section filing once no copy is left
  // (services/workspace/records-delete-op.ts afterRecordsGone). Never throws.
  await afterDocumentKeyGone(deps, { principal: req.caller, owner: req.ownerName, roles: req.roles ?? [], scopes: req.scopes }, req.key);
  const graceDays = deps.config.memoryDeleteGraceDays;
  return {
    ok: true, key: req.key, ownerGaii: found, graceDays,
    restorableUntil: graceDays > 0 ? new Date(Date.now() + graceDays * 86_400_000).toISOString() : null,
  };
}

/**
 * The level a binned record may come back at, or the refusal to answer with.
 *
 * A RESTORE IS A WRITE, and this is the half that was missing. The bin is invisible to getMemory, so
 * writing the same content at the same key counts as a raise from nothing to the level the record
 * held, and the write path asks three things of such a raise (services/memory/write.ts): the closed
 * node's level, the label's audience cap, and the publish gate. The restore asked none of them, so an
 * agent holding memory:write put a public record its owner had binned back in front of anonymous
 * readers, which the same agent's write of that content would have had held for the owner to approve
 * (secaudit 2026-10, memory-bin.ts:restoreMemoryRecord:skips-publish-gate-and-cap).
 *
 * Each rule keeps the answer it gives on a write. The closed node LOWERS: on a node that serves its
 * content to signed-in accounts only, a public record comes back for members, with no refusal, so the
 * owner's restore still works. The label's cap REFUSES, for every caller and the owner in person
 * included, because what it holds is the label and not the caller. The publish gate REFUSES the
 * callers it asks the owner about, rather than putting the record back private: the two bin doors
 * answer `restored: true` and nothing more, so a record put back at a level nobody asked for would be
 * reported as the restore that was wanted. The record stays in the bin for the rest of its grace
 * window, and the message says the two ways on: the owner puts it back in person, or the agent writes
 * the content again, which files a request the owner approves.
 */
async function restoreLevel(
  deps: MemoryBinDeps, req: MemoryBinRequest, found: string, visibility: string | undefined,
): Promise<{ level: MemoryRecord['visibility'] | undefined } | MemoryBinRefusal> {
  const level = visibility as MemoryRecord['visibility'] | undefined;
  if (!level) return { level };
  // The closed node first, as on a write: a record lowered to the signed-in level is no longer a
  // raise to public, so the gate below is not asked about it.
  const closed = closedNodeLevel(deps.config, level, 'members' as const);
  const to = closed.level;
  const capped = await memoryCapRefusal(deps, { principal: req.caller, roles: req.roles ?? [] },
    [memoryTarget(found, req.key)], to, null, 'memory restore');
  if (capped) return { ok: false, code: 'LABEL_CAPS_AUDIENCE', message: capped.message, status: capped.status };
  // An operator naming another namespace skips the gate, as it skips the organism namespace rule in
  // binRefusal: there is no owner session of that account here to ask, and the operator is the node.
  const operatorOverride = !!req.ownerOverride && (req.roles ?? []).includes('operator');
  if (!operatorOverride && isRaiseToPublic(undefined, to)) {
    const ask = memoryWriterAsk(deps, {
      principal: req.caller, targetGaii: found, roles: req.roles ?? [], scopes: req.scopes ?? [],
    });
    if (ask.kind === 'refused') return { ok: false, code: 'PUBLISH_NOT_ALLOWED', message: ask.message, status: ask.status };
    if (ask.kind === 'ask') {
      return {
        ok: false, code: 'PUBLISH_NOT_ALLOWED', status: 403,
        message: `Putting "${req.key}" back makes it public again, and that is the account holder's decision or needs the publish:public permission. `
          + 'It stays in the bin until its grace window ends. Ask your owner to put it back, or write the content again, '
          + 'which files a request they can approve.',
      };
    }
  }
  return { level: to };
}

/**
 * Has the grace window of a record deleted at `deletedAt` closed? A grace of 0 is an immediate,
 * final delete, so the window is closed at once. An unreadable date or grace leaves the record
 * restorable: the sweep, not this check, is what removes rows.
 */
export function pastGraceWindow(deletedAt: string | null | undefined, graceDays: number, now = Date.now()): boolean {
  const at = deletedAt ? Date.parse(deletedAt) : NaN;
  if (!Number.isFinite(at) || !Number.isFinite(graceDays)) return false;
  return now >= at + Math.max(0, graceDays) * 86_400_000;
}

/**
 * Out of the bin.
 *
 * ONE REFUSAL FOR THREE CAUSES, said as the one thing a person can act on: it was never deleted, it
 * was never theirs, or the window closed and it is genuinely gone. Telling the first two apart would
 * answer a question nobody is entitled to ask, and the third is the only one that changes what they
 * do next — so the sentence names it.
 */
export async function restoreMemoryRecord(deps: MemoryBinDeps, req: MemoryBinRequest): Promise<MemoryBinOutcome> {
  // The same two refusals as the delete, asked before the bin is even read (binRefusal says why).
  const refused = await binRefusal(deps, req, 'restore');
  if (refused) return refused;

  // The bin is invisible to getMemory by design, so "is it in there" is a bin read, not a key read.
  let visibility: string | undefined;
  let binned: unknown;
  const inBin = async (gaii: string) => {
    const record = (await deps.storage.listDeletedMemory(gaii)).find(r => r.key === req.key);
    // Past the grace window the record is gone for good, whether or not the hourly sweep has
    // removed its row yet: the delete answer promised "restorable until", not "until the timer runs".
    if (record && pastGraceWindow(record.deletedAt, deps.config.memoryDeleteGraceDays)) return false;
    if (record) { visibility = record.visibility; binned = record.value; }
    return !!record;
  };
  const found = await locate(deps, req, 'restore', inBin);
  // Under another of the person's principals: an operator service's agent puts back only under its
  // entry's prefixes (services/operator-services/write-fence.ts).
  const fenced = found && found !== req.caller && !req.ownerOverride ? await operatorServiceWriteRefusal(deps.storage, deps.config, req.caller, req.key) : null;
  if (fenced) return { ok: false, code: fenced.code, message: fenced.message, status: fenced.status };
  const facts = found ? await factsRefusal(deps, req, found, 'write') : null;
  if (facts) return facts;
  // A restore writes the record back, so it answers to the write path's rule on the old morsel
  // price: a tool manifest or an offers document deleted with `price.morsels` in it stays in the
  // bin from 4.0.0, as the same document is refused on POST, PUT and PATCH (feature-list audit #205).
  // A knowledge package comes back: every read answers its old pacing name as the new one.
  let level: MemoryRecord['visibility'] | undefined;
  if (found) {
    const legacy = legacyPacingWriteRefusal(req.key, binned, { restoring: true });
    if (legacy) return { ok: false, code: legacy.code, message: legacy.message, status: legacy.status };
    // What a moderator deleted stays in the bin until a moderator changes the decision: one against the record,
    // or against the skill or the package it is a part of (moderation/targets-of-record.ts).
    // The operator's own restore goes on, and the admin route withdraws the decision after it.
    const decidedAgainst = req.ownerOverride && (req.roles ?? []).includes('operator')
      ? null : await decisionOnRecord(deps.storage, deps.config, { ownerGaii: found, key: req.key });
    if (decidedAgainst) return decisionHoldRefusal(decidedAgainst);
    // A tool manifest that binds an action marked `decision: person` stays in the bin, as the write refuses it.
    const decision = await decisionToolRefusal(deps.storage, found, req.key, binned);
    if (decision) return { ok: false, code: decision.code, message: decision.message, status: decision.status };
    // A crew's model choice comes back only when the crew route would take it.
    const model = await crewModelWriteRefusal(deps.storage, req.key, found, binned);
    if (model) return { ok: false, ...model };
    // The write path's value rules that a restore answers to as well, asked through their one home
    // each, so the bin is no way around them (M1 review 2026-12-12). An agent's live crew definition
    // comes back with its browser site list only from the owner in person (crews-record/def-envelope.ts): the
    // list goes from none to the binned one, which an agent's write of it is refused.
    // An operator naming another namespace is not asked either rule: there is no owner session of that
    // account here to ask, as restoreLevel's publish gate and binRefusal's organism rule say.
    const operatorRestore = !!req.ownerOverride && (req.roles ?? []).includes('operator');
    const sites = operatorRestore ? null : await crewSitesWriteRefusal(deps.storage, req.key, found, binned, { roles: req.roles ?? [] });
    if (sites) return { ok: false, code: 'OWNER_APPROVES_SITES', message: sites, status: 403 };
    // The owner's one-press questions (write-asks.ts): a welcome page switched on for anyone, or a mail
    // refinery's new destination, by a caller the owner is asked about. A write stores the rest and
    // files the question; the bin answers `restored` or nothing, so the record stays in the bin and the
    // message names the two ways on, as restoreLevel's publish refusal does.
    if (!operatorRestore) {
      const asks = await memoryWriteAsks(deps, { principal: req.caller, targetGaii: found, roles: req.roles ?? [], scopes: req.scopes ?? [] }, req.key, binned);
      if ('refused' in asks) return { ok: false, code: 'PUBLISH_NOT_ALLOWED', message: asks.refused.message, status: asks.refused.status };
      if (asks.asks.length) {
        return {
          ok: false, code: 'PUBLISH_NOT_ALLOWED', status: 403,
          message: `Putting "${req.key}" back changes something your owner approves (${asks.asks.map(a => WRITE_ASK_SUBJECT[a.kind]).join(', ')}). `
            + 'It stays in the bin until its grace window ends. Ask your owner to put it back, or write the content again, which files a request they can approve.',
        };
      }
    }
    // Refuse before you write: the level the record would come back at is decided, and refused,
    // before the tombstone is cleared (restoreLevel says what each rule answers and why).
    const decided = await restoreLevel(deps, req, found, visibility);
    if ('ok' in decided) return decided;
    level = decided.level;
    // A copy of a team's record with its approval gate off comes back as a write of it would land.
    const gateOff = operatorRestore ? null : await teamRecordWriteGate(deps, { principal: req.caller, roles: req.roles ?? [] }, { target: found, key: req.key, value: binned });
    if (gateOff) return { ok: false, code: gateOff.code, message: gateOff.message, status: gateOff.status, details: gateOff.details };
  }
  // A level other than the one the record went in at (the closed node's lowering in restoreLevel)
  // is stored by the same UPDATE that clears the tombstone, so the record is never readable at the
  // level it went in at (secaudit 2026-10-31 inv-24).
  const lowered = level && level !== visibility ? level : undefined;
  // A restored key counts toward its principal's key ceiling again, so the restore asks it as a write
  // does, and the record stays in the bin when it would pass it (secaudit2026nov08 round 14).
  let restored = false;
  if (found) {
    const owner = found;
    const kept = await flipWithinCeilings(deps, [owner], () => deps.storage.restoreMemory(owner, req.key, lowered),
      { act: `Putting "${req.key}" back`, stays: 'It stays in the bin until its grace window ends.' });
    if (!kept.ok) return { ok: false, code: kept.refusal.code, message: kept.refusal.message, status: kept.refusal.status };
    restored = kept.value;
  }
  if (!found || !restored) {
    return {
      ok: false, code: 'NOT_RESTORABLE',
      message: 'There is nothing of that name waiting to be put back. Either it was never deleted, or it has already been removed for good.',
    };
  }
  // A knowledge package manifest binned before 2026-11-28 can still carry inline entry values on its
  // lines, which the once-only step could not reach in the bin. They go into the entry records before
  // the restore answers (services/knowledge-record/manifest-entry-values.ts; secaudit2026nov26 F4).
  if (/^packages\/[^/]+\/manifest$/.test(req.key)) {
    await moveManifestEntryValues(deps.storage, found, req.key)
      .catch(err => logger.error('memory bin: the restored manifest kept its inline entry values', { key: req.key, error: String(err) }));
  }
  // A workspace document's copy goes back into its space's section index at the place its delete took
  // it out of (records-delete-op.ts afterDocumentKeyBack); the restore brought back the row only, in
  // no section. Its shared fingerprint is not put back: the next inspection makes it. Never throws.
  await afterDocumentKeyBack(deps, { principal: req.caller, owner: req.ownerName, roles: req.roles ?? [], scopes: req.scopes }, req.key);
  emitRecordChange('memory', found, level ?? visibility);
  notifyListChanged(found);
  memoryRestored({ storage: deps.storage, config: deps.config }, found, req.key);
  return { ok: true, key: req.key, ownerGaii: found, restorableUntil: null, graceDays: deps.config.memoryDeleteGraceDays };
}

/** The MCP listen streams of `principal` hear that its key list changed; a listener's failure is logged, never thrown. */
function notifyListChanged(principal: string): void {
  try { emitResourceListChanged(principal); } catch (err) { logger.warn('memory bin: an MCP change notification failed, the change stands', { error: String(err) }); }
}
