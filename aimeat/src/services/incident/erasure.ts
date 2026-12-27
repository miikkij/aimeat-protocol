/**
 * @file src/services/incident/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account in the Security page's incidents (security review portion 45,
 *   F-d3eeebaa40). The incident is the node's record, so it stays with its type, its time and the
 *   operator's decision, and names the erasure's pseudonym where it named the person
 *   (incident-record/person-names.ts has which texts and fields).
 *   The refused upload of the person is their own content: the file is deleted, and the incident keeps
 *   its size and SHA-256. An incident of theirs in the bin is deleted for good.
 *
 *   WHAT KEEPS THE NAME. A case that is still open and acts by the bare name (a held name, a name an
 *   erasure keeps reserved): without it the operator could not decide. The incident of the reserved name
 *   loses it when the erasure finishes every step, which `includeReserved` says, and a held name decided
 *   after its account is gone goes with the decision (forgetDecidedName).
 *
 *   THE START STEPS' RECORDS. A step that runs once per node writes what it did under `system@<node>`
 *   (`migrations.*`, services/once-only-step.ts), and some name the accounts and agents they kept or
 *   found; so does the list of spaces held for the operator's decision. They go the same way here.
 *
 *   Called twice by services/owner/erasure.ts: in its transaction as a step, and after the commit for an
 *   incident recorded meanwhile, up to a line, so the next holder's incidents are not touched.
 *   The answer of that decision is kept a day under a hash of the name, so the same decision sent twice
 *   gets the same answer (decidedNameAnswer).
 * @structure forgetPersonInIncidents (with forgetInStepRecords) · forgetDecidedName · decidedNameAnswer
 * @usage const n = await forgetPersonInIncidents(storage, { nodeId }, { name, ghii }, pseudonym);
 * @version-history
 *   2026-12-25 — dropBinned pages by the last record read (security review portion 59, F-bc9dc1a667).
 *   v1.1.1 — 2026-12-23 — The finding a usage watch incident holds loses the person too (change-prover, security review portion 49).
 *   v1.1.0 — 2026-12-23 — The start steps' records and the held spaces (security review portion 45, round 3).
 *   v1.0.1 — 2026-12-23 — decidedNameAnswer (change-prover, security review portion 45, round 2).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-d3eeebaa40).
 */
import type { Storage } from '../../storage/interface.js';
import { deletedMemoryPages } from '../../storage/memory-pages.js';
import { ERASED_PARTY_PREFIX, erasedPartyPseudonym } from '../../storage/erased-party.js';
import type { HeldNameOutcome, HeldNameResolution } from '../../storage/types/held-names.js';
import { oneTimeStore } from '../ephemeral-claims.js';
import { APP_TOOLS_KEY_MIGRATION_KEY } from '../app/tools-key.js';
import { WRITE_ROLE_HELD_KEY } from '../place/write-role.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import {
  SECURITY_INCIDENT_PREFIX, changeSecurityIncident, everySecurityIncident, findSecurityIncident, securityOwner, type SecurityIncidentValue,
} from '../security-incident.js';
import { incidentRenamer } from '../usage-watch/person-names.js';
import { RESERVED_NAME_TYPE, type renamer } from '../incident-record/person-names.js';

const PAGE = 500;
/** The keys of the once-per-node start steps' records. */
const STEP_PREFIX = 'migrations.';

/** What a decision on a held name did. */
export interface DecidedName { resolution: HeldNameResolution; done: HeldNameOutcome }
const ANSWER_MS = 24 * 60 * 60 * 1000;
const answers = oneTimeStore<DecidedName>('held-name-decided');
const answerId = (incidentId: string, name: string): string => `${incidentId} ${name}`;

export interface ForgetOptions {
  /** Only incidents created at or before this time. */
  line?: string;
  /** Take the name out of the incident of the reserved name too: the erasure finished every step. */
  includeReserved?: boolean;
}

/** Take the person out of every incident. Returns how many incidents changed; throws when one could not. */
export async function forgetPersonInIncidents(
  storage: Storage, config: { nodeId: string }, person: { name: string; ghii: string }, pseudonym: string, opts: ForgetOptions = {},
): Promise<number> {
  const rename = incidentRenamer(person, pseudonym);
  let changed = 0;
  for (const rec of await everySecurityIncident(storage, config)) {
    const value = rec.value as SecurityIncidentValue;
    if (opts.line && value.createdAt > opts.line) continue;
    if (!opts.includeReserved && isReservationOf(value, person.name)) continue;
    const file = value.quarantine_key;
    const theirs = !!file && rename.names(value.actor);
    // The file goes before the line that names it: when the store refuses, the step fails and the next run finds both.
    if (theirs) await storage.deleteStorageFile(rec.ownerGaii, file);
    const written = await changeSecurityIncident(storage, rec, cur => {
      const next = rename.incident(theirs ? { ...cur, quarantine_key: null, file_not_kept: 'erased' } : cur);
      return JSON.stringify(next) === JSON.stringify(cur) ? UNCHANGED : next;
    });
    if (written) changed++;
  }
  return changed + await dropBinned(storage, config, rename, opts) + await forgetInStepRecords(storage, config, rename, opts);
}

/** The records of the start steps, and the spaces one of them holds, without the person's name. */
async function forgetInStepRecords(storage: Storage, config: { nodeId: string }, rename: ReturnType<typeof renamer>, opts: ForgetOptions): Promise<number> {
  const owner = `system@${config.nodeId}`;
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const held = await storage.getMemory(owner, WRITE_ROLE_HELD_KEY);
  let changed = 0;
  for (const rec of [...await storage.listMemory(owner, { prefix: STEP_PREFIX }), ...(held ? [held] : [])]) {
    // The ids of the held spaces are what a decision finds them by (place/write-role.ts).
    const forget = (v: unknown): unknown => rename.record(v, rec.key !== WRITE_ROLE_HELD_KEY, rec.key === APP_TOOLS_KEY_MIGRATION_KEY);
    const at = (rec.value as { at?: unknown } | null)?.at;
    if ((opts.line && typeof at === 'string' && at > opts.line) || same(forget(rec.value), rec.value)) continue;
    await updateRecord<unknown>(storage, owner, rec.key, v => v, (cur) => {
      const next = forget(cur);
      return cur === undefined || same(next, cur) ? UNCHANGED : next;
    }, { tag: 'migration', tags: stored => stored?.tags ?? [], visibility: stored => stored?.visibility ?? 'private' });
    changed++;
  }
  return changed;
}

/**
 * A held name was decided. When no account holds it now, the case has no more use for it: the incident
 * takes the pseudonym the erasure wrote, or one of its own. Asked after the decision is stored, so an
 * erasure that ends beside it finds a decided case, or this finds the account gone. `decided` answers
 * the same decision for a day more.
 */
export async function forgetDecidedName(
  storage: Storage, config: { nodeId: string }, incidentId: string, name: string, decided: DecidedName,
): Promise<void> {
  if (await storage.getOwner(name)) return;
  const rec = await findSecurityIncident(storage, config, incidentId);
  if (!rec) return;
  await answers.put(answerId(incidentId, name), decided, Date.now() + ANSWER_MS);
  const held = (rec.value as SecurityIncidentValue).names?.find(n => n.name === name)?.holder_ghii;
  const pseudonym = held?.startsWith(ERASED_PARTY_PREFIX) ? held : erasedPartyPseudonym();
  const rename = incidentRenamer({ name, ghii: `${name}@${config.nodeId}` }, pseudonym);
  await changeSecurityIncident(storage, rec, cur => rename.incident(cur));
}

/** What the decision on `name` did, for a day after the incident forgot the name; null otherwise. */
export async function decidedNameAnswer(incidentId: string, name: string): Promise<DecidedName | null> {
  const kept = await answers.get(answerId(incidentId, name));
  return kept && kept.expiresAt > Date.now() ? kept.data : null;
}

/** An incident in the bin that names the person: a restore would bring them back, so it goes for good. */
async function dropBinned(storage: Storage, config: { nodeId: string }, rename: ReturnType<typeof renamer>, opts: ForgetOptions): Promise<number> {
  const owner = securityOwner(config.nodeId);
  const keys: string[] = [];
  for await (const items of deletedMemoryPages(storage, { prefix: SECURITY_INCIDENT_PREFIX, ownerPrefix: owner }, PAGE)) {
    for (const r of items) {
      const value = r.value as SecurityIncidentValue | null;
      if (r.ownerGaii !== owner || !value || (opts.line && value.createdAt > opts.line)) continue;
      if (JSON.stringify(rename.incident(value)) !== JSON.stringify(value)) keys.push(r.key);
    }
  }
  for (const key of keys) await storage.deleteMemorySubtree(owner, key);
  return keys.length;
}

/** Whether this is the incident of the person's own reserved name, still waiting for the retry. */
function isReservationOf(value: SecurityIncidentValue, name: string): boolean {
  return value.type === RESERVED_NAME_TYPE && (value.entries ?? []).some(e => e.status === 'open' && e.id === name);
}
