/**
 * @file src/services/incident/incident-entries.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's decision on one entry of a Security page incident that names records to
 *   act on (`entries`, services/security-incident.ts IncidentEntry): the entry's offered action
 *   ('clear' or 'delete') or 'keep'. The kind of incident supplies what the action does (an
 *   EntryActor); this file finds the entry, refuses a decision twice, runs the action, records who
 *   decided what and when, and resolves the incident with its last entry.
 *
 *   The route POST /v1/admin/security/incidents/:id/resolve with { name, resolution }, the MCP tool
 *   aimeat_admin_incident_resolve and its CLI twin reach it through services/incident-acts/decisions.ts,
 *   so the three surfaces and the control on the Security page decide alike.
 *
 *   WHO. Operator only: the route asks requireOperator and the MCP tool the operator:admin word before
 *   either calls in. Nothing here is reachable by another principal.
 * @structure EntryActor · decideIncidentEntry(config, storage, input, actor)
 * @usage const r = await decideIncidentEntry(config, storage, { incidentId, name, resolution, by }, clearAnonymousRecord);
 * @version-history
 *   2026-12-23 -- The entry is marked before its action runs and the result is written on the incident as
 *     it is then (services/incident/cases.ts), so one decision runs once and no other decision on the
 *     incident is lost (security review portion 45, F-e19c5d2fbd).
 *   v1.1.0 -- 2026-11-21 -- decideIncidentEntry takes a `keeper` for a kind whose 'keep' changes
 *     something (services/workspace/operations/write-role-hold.ts).
 *   v1.0.0 -- 2026-10-25 -- Initial (secaudit2026oct22: the shared anonymous agent's records, and the
 *     schedules older erasures left behind).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { findSecurityIncident, type IncidentEntry, type SecurityIncidentValue } from '../security-incident.js';
import { claimCase, finishCase, releaseCase } from './cases.js';

/** What an entry's offered action does. Returns one line that says what it did. */
export type EntryActor = (storage: Storage, config: AimeatConfig, entry: IncidentEntry) => Promise<string>;

export type EntryDecision =
  | { ok: true; data: { name: string; resolution: string; entry_done: string; incident_status: string } }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_INPUT' | 'CONFLICT'; message: string };

/**
 * Decide entry `name` of incident `incidentId`: its offered action, or 'keep'. `keeper`, for a kind
 * whose 'keep' must change something to stay true (a workspace space whose members keep writing gets
 * writeRole "member"), runs on 'keep' and says what it did; without it 'keep' changes nothing.
 */
export async function decideIncidentEntry(
  config: AimeatConfig, storage: Storage,
  input: { incidentId: string; name: string; resolution: string; by: { principal: string } },
  actor: EntryActor,
  keeper?: EntryActor,
): Promise<EntryDecision> {
  const rec = await findSecurityIncident(storage, config, input.incidentId);
  if (!rec) return { ok: false, code: 'NOT_FOUND', message: 'Incident not found' };
  const value = rec.value as SecurityIncidentValue;
  const entries = value.entries ?? [];
  const entry = entries.find(e => e.id === input.name);
  if (!entry) {
    return { ok: false, code: 'NOT_FOUND', message: `This incident has no entry "${input.name}". Its entries are: ${entries.map(e => e.id).join(', ') || 'none'}.` };
  }
  if (input.resolution !== entry.action && input.resolution !== 'keep') {
    return { ok: false, code: 'INVALID_INPUT', message: `Entry "${entry.id}" takes "${entry.action}" or "keep".` };
  }
  if (entry.status !== 'open') {
    return { ok: false, code: 'CONFLICT', message: `Entry "${entry.id}" was decided already (${entry.status}${entry.decidedAt ? ` on ${entry.decidedAt.slice(0, 10)}` : ''}).` };
  }
  const claim = await claimCase(storage, rec, 'entries', entry.id, input.by.principal);
  if (claim.state === 'busy') return { ok: false, code: 'CONFLICT', message: claim.message };
  // Decided or gone since it was read: the checks above answer on the incident as it is now.
  if (claim.state === 'changed') return decideIncidentEntry(config, storage, input, actor, keeper);
  let done: string;
  try {
    done = input.resolution !== 'keep' ? await actor(storage, config, entry)
      : keeper ? await keeper(storage, config, entry) : 'kept as it is';
  } catch (err) {
    await releaseCase(storage, rec, 'entries', claim.token);
    throw err;
  }
  const status = await finishCase(storage, rec, 'entries', claim.token, {
    status: input.resolution === 'keep' ? 'kept' : 'done', decidedAt: new Date().toISOString(), decidedBy: input.by.principal, done,
  });
  return { ok: true, data: { name: entry.id, resolution: input.resolution, entry_done: done, incident_status: status } };
}
