/**
 * @file src/services/incident-acts/decisions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's decision on one case of a Security page incident, whatever kind of case
 *   it is: a held account name (held-account-names.ts resolveHeldName, "holder" or "previous") or an
 *   offered default audience cap (classification/default-caps.ts decideDefaultCap, "apply" or
 *   "keep"), or a record an incident names to act on (incident-entries.ts: "clear", "delete" or "app_only" as
 *   the entry offers, or "keep"; the shared anonymous agent's records, the schedules older account
 *   erasures left, the subdomain addresses the start step could not classify, and the copies of an
 *   app's agent face in the memory of accounts that do not own the app). The route POST /v1/admin/security/incidents/:id/resolve, the MCP tool
 *   aimeat_admin_incident_resolve and its CLI twin all call decideIncidentCase(), so they decide alike.
 * @structure IncidentCaseResult · decideIncidentCase()
 * @usage const r = await decideIncidentCase(config, storage, { incidentId, name, resolution, by });
 * @version-history
 *   2026-12-28 -- And of the incident of app sign-ins that got permissions at an update: 'clear' takes them
 *     off that sign-in (services/scope-keep/caller-scope-repair.ts; security review portion 86).
 *   2026-12-26 -- And of the incident of rows an older account erasure left under a name: 'delete' settles
 *     them as an erasure does (services/owner/rows-left-once.ts; Jouni, 2026-12-26).
 *   2026-12-25 -- And of the incident of names in other people's records older than the account that has
 *     the name: 'pseudonymise' settles them as an erasure does (services/owner/names-left-once.ts;
 *     security review portion 59).
 *   2026-12-23 -- A decision is written to the operator trail with who made it, for the route, the MCP tool
 *     and its CLI twin alike (security review portion 45, F-7faba6bc5c).
 *   2026-12-22 -- And of the incident of group members whose name was an earlier account's: 'delete'
 *     takes the account out of that group (services/conversation/erased-members.ts; F-6630317ae2).
 *   2026-12-15 -- And of the incident of a name an erasure keeps reserved: 'retry' runs the erasure of
 *     the name again (services/owner/erasure-retry.ts; F-2eeac82ed3).
 *   v1.11.0 -- 2026-12-08 -- And of the incident of workflow run keys the move to the run table left in
 *     memory: 'delete' moves the key to its account's bin (services/workflow/run-table-move.ts).
 *   v1.10.0 -- 2026-12-05 -- And of the incident of workspaces whose manifest was lost with their
 *     creator's account: 'rebuild' (services/workspace/operations/lost-workspaces.ts).
 *   v1.9.0 -- 2026-11-26 -- And of the incident of agent face copies in the memory of accounts that do
 *     not own the app: 'delete' moves the copies still stray to their accounts' bins
 *     (services/app/stray-agent-faces.ts; owner ruling 2026-11-26).
 *   v1.8.0 -- 2026-11-21 -- And of the incident of workspace spaces members wrote before their writeRole
 *     held: 'enforce' applies it, 'keep' sets the writeRole to "member" (services/workspace/operations/write-role-hold.ts).
 *   v1.7.0 -- 2026-11-08 -- And of the incident of schema locks older than the account that holds their
 *     name: 'pseudonymise' gives the lock the erasure pseudonym (services/csm/erased-lock-holders.ts;
 *     secaudit2026nov08 round 14b).
 *   v1.6.0 -- 2026-10-29 -- And of the platform-fee incident: 'uncount' leaves a record out of the
 *     dashboard's money fees (commerce/platform-fee-writers.ts; secaudit2026oct26 round 8c).
 *   v1.5.0 -- 2026-10-27 -- And of the subdomain incident: 'app_only' serves the address only at its app
 *     address (services/subdomain-site-origin-keep.ts; Jouni, 2026-10-27).
 *   v1.4.0 -- 2026-10-27 -- The capability incident is gone: the step sets an unknown word to private and
 *     tells the owner (services/capability-visibility-words.ts; developer decision 2026-10-27).
 *   v1.3.0 -- 2026-10-26 -- And of the incident that names the capabilities with an unknown visibility
 *     word: 'clear' sets the word to private (services/capability-visibility-words.ts; secaudit2026oct22).
 *   v1.2.0 -- 2026-10-25 -- And of the incident that names the schedules older erasures left
 *     (services/incident/erasure-leftover-schedules.ts; secaudit2026oct22).
 *   v1.1.0 -- 2026-10-25 -- The entries of the anonymous-records incident are decided here too
 *     (services/incident/incident-entries.ts; secaudit2026oct22).
 *   v1.0.0 — 2026-10-18 — Initial: the dispatch moved out of the route and the MCP tool when the
 *     offered default caps became a second kind of case (plan doc-mvdipuyqraas, L5.1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { findSecurityIncident } from '../security-incident.js';
import { resolveHeldName } from '../account-name/held-account-names.js';
import { DEFAULT_CAPS_INCIDENT_TYPE, decideDefaultCap } from '../classification/default-caps.js';
import { decideIncidentEntry } from '../incident/incident-entries.js';
import { ANONYMOUS_RECORDS_INCIDENT_TYPE, clearAnonymousRecord } from '../incident/anonymous-principal-records.js';
import { ERASURE_LEFTOVER_INCIDENT_TYPE, deleteLeftoverSchedule } from '../incident/erasure-leftover-schedules.js';
import { SUBDOMAIN_SITE_ORIGIN_INCIDENT_TYPE, serveAtAppAddressOnly } from '../subdomain/site-origin-keep.js';
import { PLATFORM_FEE_INCIDENT_TYPE, uncountPlatformFeeRecord } from '../../commerce/platform-fee-writers.js';
import { ERASED_LOCK_INCIDENT_TYPE, pseudonymiseLockEntry } from '../csm/erased-lock-holders.js';
import { ERASED_GROUP_MEMBERS_INCIDENT_TYPE, removeReusedMember } from '../conversation/erased-members.js';
import { WRITE_ROLE_INCIDENT_TYPE, enforceHeldSpace, letMembersWriteHeldSpace } from '../workspace/operations/write-role-hold.js';
import { STRAY_AGENT_FACES_INCIDENT_TYPE, deleteStrayAgentFaceCopies } from '../app/stray-agent-faces.js';
import { LOST_WORKSPACES_INCIDENT_TYPE, rebuildLostWorkspace } from '../workspace/operations/lost-workspaces.js';
import { RUN_MOVE_INCIDENT_TYPE, deleteLeftRunRecord } from '../workflow/run-table-move.js';
import { ERASURE_NAME_INCIDENT_TYPE } from '../owner/erasure-pending.js';
import { retryReservedName } from '../owner/erasure-retry.js';
import { NAMES_LEFT_INCIDENT_TYPE, settleOlderNameEntry } from '../owner/names-left-once.js';
import { ROWS_LEFT_INCIDENT_TYPE, settleRowsEntry } from '../owner/rows-left-once.js';
import { CALLER_SCOPE_REPAIR_INCIDENT_TYPE, takeWordsOffGrant } from '../scope-keep/caller-scope-repair.js';
import { recordOperatorNodeAct } from '../operator-record/access-audit.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

export type IncidentCaseResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_INPUT' | 'CONFLICT'; message: string };

interface CaseDecision { incidentId: string; name: string; resolution: string; by: { principal: string; kind: 'human' | 'ai' } }

/**
 * Decide one case (`name`) of incident `incidentId`, and write the decision to the operator trail:
 * the incident, its type and the answer. The case's name stays out, because it can be a person's.
 */
export async function decideIncidentCase(config: AimeatConfig, storage: Storage, input: CaseDecision): Promise<IncidentCaseResult> {
  const rec = await findSecurityIncident(storage, config, input.incidentId);
  const type = (rec?.value as { type?: unknown } | undefined)?.type;
  const r = await decideByType(config, storage, input, type);
  if (r.ok) {
    recordOperatorNodeAct({
      operatorGhii: ownerGhiiOf(input.by.principal), actorGaii: input.by.principal, area: 'incident', action: 'decide',
      meta: { incident: input.incidentId, type: String(type), resolution: input.resolution, status: String(r.data.incident_status) },
    });
  }
  return r;
}

async function decideByType(config: AimeatConfig, storage: Storage, input: CaseDecision, type: unknown): Promise<IncidentCaseResult> {
  // An incident that names records to act on: the kind supplies what its action does.
  const actor = type === ANONYMOUS_RECORDS_INCIDENT_TYPE ? clearAnonymousRecord
    : type === ERASURE_LEFTOVER_INCIDENT_TYPE ? deleteLeftoverSchedule
    : type === SUBDOMAIN_SITE_ORIGIN_INCIDENT_TYPE ? serveAtAppAddressOnly
    : type === PLATFORM_FEE_INCIDENT_TYPE ? uncountPlatformFeeRecord
    : type === ERASED_LOCK_INCIDENT_TYPE ? pseudonymiseLockEntry
    : type === ERASED_GROUP_MEMBERS_INCIDENT_TYPE ? removeReusedMember
    : type === STRAY_AGENT_FACES_INCIDENT_TYPE ? deleteStrayAgentFaceCopies
    : type === LOST_WORKSPACES_INCIDENT_TYPE ? rebuildLostWorkspace
    : type === RUN_MOVE_INCIDENT_TYPE ? deleteLeftRunRecord
    : type === NAMES_LEFT_INCIDENT_TYPE ? settleOlderNameEntry
    : type === ROWS_LEFT_INCIDENT_TYPE ? settleRowsEntry
    : type === CALLER_SCOPE_REPAIR_INCIDENT_TYPE ? takeWordsOffGrant
    : type === ERASURE_NAME_INCIDENT_TYPE ? retryReservedName : null;
  if (actor) return decideIncidentEntry(config, storage, input, actor);
  // A workspace space members wrote before its writeRole held: 'enforce' applies it, 'keep' sets the
  // writeRole to "member" so the members keep writing (services/workspace/operations/write-role-hold.ts).
  if (type === WRITE_ROLE_INCIDENT_TYPE) return decideIncidentEntry(config, storage, input, enforceHeldSpace, letMembersWriteHeldSpace);
  if (type === DEFAULT_CAPS_INCIDENT_TYPE) {
    const r = await decideDefaultCap(config, storage, input);
    if (!r.ok) return r;
    return {
      ok: true,
      data: { name: r.name, resolution: r.resolution, label_name: r.label_name, max_audience: r.max_audience, outcome: r.outcome, incident_status: r.incident_status },
    };
  }
  const r = await resolveHeldName(config, storage, { incidentId: input.incidentId, name: input.name, resolution: input.resolution, by: input.by });
  if (!r.ok) return r;
  return {
    ok: true,
    data: { name: r.name, resolution: r.resolution, done: r.done, bindings_moved: r.bindings_moved, incident_status: r.incident_status },
  };
}
