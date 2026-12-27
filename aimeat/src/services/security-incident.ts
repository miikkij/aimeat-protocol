/**
 * @file security-incident.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security incident log + quarantine. When an untrusted upload (e.g. a ZIP) fails a
 *   safety check, the handler records an incident (what, who attempted it, when, machine code +
 *   detail) and — if small enough — quarantines the rejected bytes for an operator to inspect,
 *   instead of processing or silently dropping them. Incidents + quarantined blobs are stored as
 *   memory/storage records under a synthetic system owner; operators read + action them on the admin
 *   Security tab. Best-effort: logging must never throw into the request path.
 *
 *   ONE IMPLEMENTATION FOR THE OPERATOR'S READS AND ACTIONS. Listing, finding, resolving and deleting
 *   an incident live here and are called by the HTTP route and by the MCP tool alike, so a chat and
 *   a screen cannot drift apart on what "resolved" means.
 *
 *   AN INCIDENT WITH NAMES TO DECIDE. The move to the full identity and the start step for the
 *   cortexes and ecosystem apps of deleted accounts open one incident for what they could not place
 *   (services/account-name/held-account-names.ts): each held name with its counts and the hook bindings that name
 *   its actions. Such an incident closes when every name is decided, so it cannot be resolved or
 *   deleted while a name is still open (CONFLICT).
 * @structure recordSecurityIncident(storage, config, input) · recordRequiredIncident(storage, config, input) ·
 *   listSecurityIncidents · findSecurityIncident · resolveSecurityIncident · deleteSecurityIncident · readIncidentFile · changeSecurityIncident ·
 *   saveSecurityIncident · undecidedNames · undecidedCases · undecidedMessage · securityIncidentsOfType ·
 *   everySecurityIncident · hasIncidentFromSource · sweepIncidentFiles · SECURITY_INCIDENT_PREFIX /
 *   QUARANTINE_PREFIX
 * @usage import { recordSecurityIncident } from '../services/security-incident.js';
 * @version-history
 *   2026-12-27 -- One notice counts an account's refused uploads after the first three of a day
 *     (incident/more-refused.ts; security review portion 72, item 6).
 *   2026-12-26 -- 'delete' is offered for the rows an earlier account of a name left (Jouni, 2026-12-26).
 *   2026-12-26 -- recordRequiredIncident: throws when the incident could not be written, for the once-only
 *     start steps, which recorded themselves as run with the question lost (security review portion 59).
 *   2026-12-25 -- 'pseudonymise' is offered for names in other people's records too (security review portion 59).
 *   2026-12-23 -- findSecurityIncident asks only for the node id, for services/peer/incidents.ts.
 *   2026-12-23 -- An incident whose account was erased while its file was being stored keeps neither the
 *     file nor the name (change-prover, security review portion 45).
 *   2026-12-23 -- Security review portion 45. The reads ask the store for the node's own records only
 *     (F-8f1793a9b7). The refused upload is kept within bounds (incident/files.ts, F-be8aec3479), goes
 *     when its incident could not be written, keeps its incident when it cannot be deleted, and is
 *     removed daily when no incident names it (F-e48f789b31). An incident is changed on the version that was
 *     read, so a deleted one does not come back (F-e19c5d2fbd). Closing, deleting and downloading are
 *     written to the operator trail with who did it (F-7faba6bc5c).
 *   2026-12-19 -- onSecurityIncidentRecorded: a listener is told of each recorded incident, so the
 *     operators' alerts need no import here (services/notifications/operator-alerts.ts).
 *   2026-12-16 -- The incident reads take the newest 1000 records, not the first 1000 in key order;
 *     findSecurityIncident and securityIncidentsOfType read every record when needed (security review
 *     portion 19).
 *   2026-12-15 -- An entry's action can be 'retry': the erasure of a name an erasure keeps reserved runs
 *     again (services/owner/erasure-retry.ts; F-2eeac82ed3).
 *   v1.15.0 -- 2026-12-08 -- securityIncidentsOfType: the records of one type, for the erasure step that takes
 *     a person's identity out of the run move's incident (services/workflow/run-table-move.ts).
 *   v1.14.0 -- 2026-12-05 -- An entry's action can be 'rebuild': a workspace whose manifest was lost
 *     with its creator's account gets a manifest from its records (services/workspace/operations/lost-workspaces.ts).
 *   v1.13.0 -- 2026-12-05 -- `report` and `status`: a stop of agents and a drill are incident records whose
 *     report says what stopped, how fast and what the log holds (services/agent/stop-report.ts); a dry
 *     run is recorded resolved, because it leaves nothing to decide.
 *   v1.12.0 -- 2026-11-21 -- An entry's action can be 'enforce': a workspace space's writeRole holds for the
 *     members who wrote it before the rule (services/workspace/operations/write-role-hold.ts; ruling 2026-11-21).
 *   v1.11.0 -- 2026-11-15 -- recordSecurityIncident sends an `incident` event to the organisation's
 *     monitoring (services/node-admin/siem-export.ts, team setup T10).
 *   v1.10.0 -- 2026-11-08 -- An entry's action can be 'pseudonymise': a schema lock older than the account
 *     that holds its name takes the erasure pseudonym (services/csm/erased-lock-holders.ts; secaudit2026nov08
 *     round 14b).
 *   v1.9.0 -- 2026-10-29 -- An entry's action can be 'uncount': a platform-fee record is left out of the
 *     dashboard's money fees (commerce/platform-fee-writers.ts; secaudit2026oct26 round 8c).
 *   v1.8.0 -- 2026-10-27 -- An entry's action can be 'app_only': a subdomain address is served only at its
 *     app address (services/subdomain-site-origin-keep.ts; Jouni, 2026-10-27).
 *   v1.7.0 -- 2026-10-27 -- `params`: the values the Security page's own sentence for the incident's type
 *     names, so the page can say it plainly in the reader's language; `detail` stays as it was (Jouni,
 *     2026-10-27, on the subdomain incident).
 *   v1.6.0 -- 2026-10-25 -- An incident can name records the operator acts on one by one (`entries`:
 *     clear or delete, or keep; services/incident/incident-entries.ts). An open entry does not stop a resolve
 *     or a delete (secaudit2026oct22).
 *   v1.5.0 -- 2026-10-18 -- An incident can offer default audience caps (`caps`), one decision each
 *     (classification/default-caps.ts, plan doc-mvdipuyqraas, L5.1). Resolving or deleting it is
 *     refused with CONFLICT while a cap is undecided, as for a held name; the refusal carries its words.
 *   v1.4.0 -- 2026-10-16 -- An incident can name the setting it is about (`setting`: the variable and
 *     the value the node did not accept), for the start-up incident of config-setting-incidents.ts.
 *   v1.3.2 -- 2026-10-01 -- recordSecurityIncident asks only for the node id of the config, the one
 *     field it reads, so a service that holds no whole config records federation peer events too.
 *   v1.3.1 -- 2026-09-27 -- recordSecurityIncident quarantines only a Buffer: a blob of any other type
 *     is recorded without a copy (CodeQL js/type-confusion-through-parameter-tampering).
 *   v1.3.0 -- 2026-09-26 -- An incident names the runs of the records it was made from (`sources`), so
 *     the start step's record joins it once.
 *   v1.2.0 -- 2026-09-26 -- An incident can carry names to decide, the hook bindings that name nothing
 *     and the ledger values nothing ties to a person (the move to the full identity). Resolving or
 *     deleting it is refused with CONFLICT while a name is undecided. recordSecurityIncident says
 *     whether it recorded; saveSecurityIncident writes a changed incident back.
 *   v1.1.0 -- 2026-09-05 -- The operator's reads and actions (list, find, resolve, delete) move in
 *     from routes/admin-security.ts so the aimeat_admin_incident_resolve tool calls the same code;
 *     resolve and delete announce the change.
 *   v1.0.0 -- 2026-06-09 -- Initial: incident log + ZIP quarantine.
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../storage/interface.js';
import type { AimeatConfig } from '../config.js';
import type { HeldAccountName, HeldNameOutcome, HeldNameResolution, UntiedLedgerValue } from '../storage/types/held-names.js';
import { logger } from '../utils/logger.js';
import { emitChange } from './event-bus.js';
import { siemEmit } from './node-admin/siem-export.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import { recordOperatorNodeAct } from './operator/access-audit.js';
import { updateMemoryRecord, UNCHANGED } from './record-cas.js';
import { keepIncidentFile, SECURITY_QUARANTINE_PREFIX, type NotKept } from './incident/files.js';
import { countRefused, ownNoticeToday } from './incident/more-refused.js';
import { pseudonymKey } from './security/pseudonym-key.js';
import { incidentRenamer } from './usage-watch/person-names.js';
import { erasedPartyPseudonym } from '../storage/erased-party.js';
import { localAccountName, ownerGhiiOf } from '../utils/gaii.js';

export { SECURITY_QUARANTINE_PREFIX } from './incident/files.js';

export const SECURITY_INCIDENT_PREFIX = 'security.incident.';
/** How many incidents one listing returns; the count says how many there are in all. */
const LIST_CAP = 200;

export const securityOwner = (nodeId: string) => `security-system@${nodeId}`;

/** What a listener of onSecurityIncidentRecorded is told: names and codes, never the detail or the blob. */
export interface IncidentOpened { id: string; type: string; code: string; actor: string; source: string; status: string }
// process-local: each process tells its own listeners of the incidents it recorded.
const openedListeners = new Set<(i: IncidentOpened) => void>();

/**
 * Be told of every incident this process records, as it is recorded (the operator alerts listen:
 * services/notifications/operator-alert-sources.ts). `status` is `resolved` for a record that leaves
 * nothing to decide, such as a dry run. Answers the detach.
 */
export function onSecurityIncidentRecorded(listener: (i: IncidentOpened) => void): () => void {
  openedListeners.add(listener);
  return () => { openedListeners.delete(listener); };
}

/** A hook binding an incident names. `gate`: the moment decides whether the thing happens. */
export interface IncidentBinding {
  hook: string;
  ref: string;
  gate: boolean;
}

/** Who acts on an incident: the operator's account, and the exact principal (the operator in person, or their agent). */
export interface IncidentActor { operatorGhii: string; principal: string }

/**
 * A decision on one case that is being carried out now (services/incident/cases.ts). The case keeps
 * its status `open` meanwhile; `token` is how the decision finds its case again to write the result.
 */
export interface IncidentDeciding { token: string; by: string; at: string }

/** One name of an incident the move to the full identity opened, with the decision once made. */
export interface IncidentHeldName extends HeldAccountName {
  deciding?: IncidentDeciding;
  /** The hook bindings that name one of this name's actions by the bare name. */
  bindings: IncidentBinding[];
  status: 'open' | HeldNameResolution;
  resolvedAt?: string;
  /** What the decision did. */
  done?: HeldNameOutcome;
}

export interface SecurityIncidentInput {
  /** Category, e.g. 'zip_import'. */
  type: string;
  /** Machine code, e.g. the ZipSecurityError code. */
  code: string;
  /** Identity that attempted the action. */
  actorGhii: string;
  actorName?: string;
  /** Human-readable detail. */
  detail: string;
  /** Where it happened, e.g. 'workspace_import' | 'organism_import'. */
  source?: string;
  /** The rejected payload to quarantine (optional, capped). */
  blob?: Buffer;
  /** Names to decide, bindings that name nothing, values left as they are (the move to the full identity). */
  names?: IncidentHeldName[];
  bindingsLeft?: IncidentBinding[];
  untied?: UntiedLedgerValue[];
  /** When the move that opened it ran, so a start never opens it twice. */
  moveAt?: string;
  /** The runs of the records it was made from (`<key>@<at>`), so a start never takes one twice. */
  sources?: string[];
  /** The setting the incident is about: its variable and the value the node did not accept. */
  setting?: IncidentSetting;
  /** Default audience caps offered to the operator, one decision each (classification/default-caps.ts). */
  caps?: IncidentCapOffer[];
  /** Records the operator may act on one by one (services/incident/incident-entries.ts). */
  entries?: IncidentEntry[];
  /** The values the Security page's own sentence for this type names (`incidents.detail.<type>`), so the page says it in the reader's language. */
  params?: Record<string, string>;
  /** The report of a stop of agents or a drill (services/agent/stop-report.ts). */
  report?: Record<string, unknown>;
  /** 'resolved' for a record that leaves nothing to decide (a dry run). Default 'open'. */
  status?: 'open' | 'resolved';
}

/**
 * One record an incident names that the operator may act on (services/incident/incident-entries.ts): the
 * offered `action` ('clear' sets the named field back, 'delete' removes the record, 'app_only' serves a
 * subdomain address only at its app address) or 'keep'. Unlike
 * a held name or an offered cap, an open entry does not stop the incident from being resolved or
 * deleted: resolving it keeps every entry still open as it is. The incident resolves itself when the
 * last entry is decided.
 */
export interface IncidentEntry {
  /** The entry's id within the incident: what the operator names as `name`. */
  id: string;
  /** What kind of record it is, e.g. 'agent_webhook' or 'schedule'. */
  kind: string;
  /** Where it is: the field, the memory or storage key, or the schedule id. */
  where: string;
  /** What it is, in one line (English, for the log and an AI). */
  what: string;
  /** The values the Security page puts into its own sentence for `kind`, in the reader's language. */
  params?: Record<string, string | number>;
  /** The action offered besides 'keep'. 'delete' also settles the rows an earlier account of a name left, as
   *  an erasure does (services/owner/rows-left-once.ts); 'app_only' serves a subdomain address only at its app address;
   *  'uncount' leaves a platform-fee record out of the dashboard's money fees (commerce/platform-fee-writers.ts);
   *  'pseudonymise' gives a schema lock the erasure pseudonym, so no account holds it (services/csm/erased-lock-holders.ts),
   *  and takes an earlier account's name out of other people's records (services/owner/names-left-once.ts);
   *  'enforce' applies a workspace space's writeRole to the members who wrote it (services/workspace/operations/write-role-hold.ts);
   *  'retry' runs the erasure of a name an erasure keeps reserved again (services/owner/erasure-retry.ts). */
  action: 'clear' | 'delete' | 'app_only' | 'uncount' | 'pseudonymise' | 'enforce' | 'rebuild' | 'retry';
  status: 'open' | 'done' | 'kept';
  deciding?: IncidentDeciding;
  decidedAt?: string;
  decidedBy?: string;
  /** What the decision did, in one line. */
  done?: string;
}

/**
 * One default audience cap an incident offers (plan doc-mvdipuyqraas, L5.1): the label, the cap, and
 * the operator's decision once made. 'apply' puts the cap on the label, 'keep' leaves the label as it is.
 */
export interface IncidentCapOffer {
  /** The label's id. */
  label: string;
  /** The label's English name, for the page. */
  name: string;
  /** The cap offered: the widest audience content with this label may be given. */
  max_audience: string;
  status: 'open' | 'apply' | 'keep';
  deciding?: IncidentDeciding;
  decidedAt?: string;
  decidedBy?: string;
  /** What the decision did: the cap put on, the label kept, the label had a cap of its own, or the label is gone. */
  done?: 'applied' | 'kept' | 'own-cap' | 'no-label';
}

/** A setting an incident is about. */
export interface IncidentSetting {
  variable: string;
  value: string;
}

/** One incident as stored and as served to the operator. */
export interface SecurityIncidentValue {
  id: string;
  type: string;
  code: string;
  actor: string;
  actor_name: string;
  detail: string;
  source: string;
  quarantine_key: string | null;
  size_bytes: number;
  /** The refused upload's SHA-256, whether or not the file was kept. */
  sha256?: string;
  /** Why the refused upload was not kept (services/incident/files.ts), or that it was erased. */
  file_not_kept?: NotKept;
  status: string;
  createdAt: string;
  resolvedAt?: string;
  /** The principal who closed it; absent when the node closed it, and when its last case did. */
  resolvedBy?: string;
  /** Names the operator decides one by one; the incident closes with the last. */
  names?: IncidentHeldName[];
  /** Hook bindings that name nothing now. A gate among them lets everything pass until it is bound again. */
  bindings_left?: IncidentBinding[];
  /** Values in other people's ledgers that no account holds and nothing ties to a person, left as they are. */
  untied?: UntiedLedgerValue[];
  /** When the move to the full identity that opened this incident ran. */
  move_at?: string;
  /** The runs of the records this incident was made from (`<key>@<at>`): the move's and the start step's. */
  sources?: string[];
  /** The setting this incident is about, with the value the node did not accept. */
  setting?: IncidentSetting;
  /** Default audience caps offered to the operator, decided one by one; the incident closes with the last. */
  caps?: IncidentCapOffer[];
  /** Records the operator may clear, delete or keep one by one; the incident resolves with the last. */
  entries?: IncidentEntry[];
  /** The values the page's own sentence for this type names; `detail` stays the full English text. */
  params?: Record<string, string>;
  /** The report of a stop of agents or a drill: what stopped, how fast, what the log holds. */
  report?: Record<string, unknown>;
}

export type IncidentRecord = Awaited<ReturnType<Storage['listAllMemory']>>['items'][number];

export async function recordSecurityIncident(
  storage: Storage,
  config: Pick<AimeatConfig, 'nodeId'>,
  input: SecurityIncidentInput,
): Promise<{ id: string; quarantined: boolean; recorded: boolean }> {
  const newId = randomUUID();
  const now = new Date().toISOString();
  const owner = securityOwner(config.nodeId);

  // The callers take the blob from a request body, which a client can send as a string or an array.
  // Only a Buffer is evidence to keep; anything else is recorded without a quarantined copy.
  const blob = Buffer.isBuffer(input.blob) && !Array.isArray(input.blob) ? input.blob : undefined;

  // Read before the file is stored, which can take long enough for the account to be erased meanwhile.
  const person = localPersonOf(input.actorGhii, config.nodeId);
  const heldSince = person ? await accountSince(storage, person) : null;
  const file = blob && blob.length > 0 ? await keepIncidentFile(storage, owner, newId, input.actorGhii, blob) : null;
  let quarantineKey = file?.key ?? null;

  // The first refused uploads of an account in a day have a notice each, and so has one whose file is
  // kept; one notice counts the rest (incident/more-refused.ts; Jouni, 2026-12-27).
  const uploader = ownerGhiiOf(input.actorGhii);
  const day = file ? await ownNoticeToday(uploader) : null;
  const more = file && !file.key && day && !day.own
    ? await countRefused(storage, {
      serverKey: () => pseudonymKey(storage, config.nodeId), owner, prefix: SECURITY_INCIDENT_PREFIX, person: uploader, since: heldSince ?? '', dayStart: day.dayStart,
      type: input.type, code: input.code, source: input.source ?? '', size: blob?.length ?? 0, file,
    })
    : null;
  const id = more?.id ?? newId;

  let recorded = false;
  let actor = input.actorGhii;
  const key = more?.key ?? `${SECURITY_INCIDENT_PREFIX}${now}.${id.slice(0, 8)}`;
  try {
    if (!more) await storage.setMemory({
      key,
      ownerGaii: owner,
      value: {
        id, type: input.type, code: input.code,
        actor: input.actorGhii, actor_name: input.actorName ?? '',
        detail: input.detail, source: input.source ?? '',
        quarantine_key: quarantineKey, size_bytes: blob?.length ?? 0,
        ...(file ? { sha256: file.sha256 } : {}), ...(file?.notKept ? { file_not_kept: file.notKept } : {}),
        status: input.status ?? 'open', createdAt: now,
        ...(input.status === 'resolved' ? { resolvedAt: now } : {}),
        ...(input.report ? { report: input.report } : {}),
        ...(input.names ? { names: input.names } : {}),
        ...(input.bindingsLeft ? { bindings_left: input.bindingsLeft } : {}),
        ...(input.untied ? { untied: input.untied } : {}),
        ...(input.moveAt ? { move_at: input.moveAt } : {}),
        ...(input.sources ? { sources: input.sources } : {}),
        ...(input.setting ? { setting: input.setting } : {}),
        ...(input.caps ? { caps: input.caps } : {}),
        ...(input.entries ? { entries: input.entries } : {}),
        ...(input.params ? { params: input.params } : {}),
      },
      visibility: 'private', tags: ['security'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    recorded = true;
  } catch (err) { logger.warn('recordSecurityIncident: incident logging is best-effort — must not fail the request', { error: String(err) }); }
  if (!recorded && quarantineKey) {
    // Nothing names the file, so nothing could show or delete it (F-e48f789b31); sweepIncidentFiles takes one left here.
    await storage.deleteStorageFile(owner, quarantineKey)
      .catch((err: unknown) => logger.warn('recordSecurityIncident: the file of an incident that was not written stays until the daily clean-up', { error: String(err) }));
    quarantineKey = null;
  }
  // An account that could not be read (undefined) is not one that is gone.
  const since = recorded && person && heldSince ? await accountSince(storage, person) : undefined;
  if (person && since !== undefined && since !== heldSince) {
    // The account went while the file was being stored, after the erasure's last look at the incidents.
    const pseudonym = erasedPartyPseudonym();
    const rename = incidentRenamer({ name: person, ghii: `${person}@${config.nodeId}` }, pseudonym);
    try {
      if (quarantineKey) await storage.deleteStorageFile(owner, quarantineKey);
      await changeSecurityIncident(storage, { ownerGaii: owner, key }, cur =>
        rename.incident(quarantineKey ? { ...cur, quarantine_key: null, file_not_kept: 'erased' } : cur));
      quarantineKey = null;
    } catch (err) { logger.warn('recordSecurityIncident: an incident still names an account erased meanwhile', { id, error: String(err) }); }
    actor = pseudonym;
  }
  // To the organisation's monitoring as it opens (services/node-admin/siem-export.ts, T10): the category, the
  // code, who and where, and whether evidence was kept. The detail stays on the Security page.
  siemEmit('incident', { id, type: input.type, code: input.code, actor, source: input.source ?? '', quarantined: quarantineKey !== null });
  // The operators are told of a notice once, not of each upload it counts.
  if (recorded && more?.made !== false) {
    const opened: IncidentOpened = { id, type: input.type, code: input.code, actor, source: input.source ?? '', status: input.status ?? 'open' };
    for (const l of openedListeners) {
      try { l(opened); } catch (err) { logger.warn('recordSecurityIncident: a listener threw', { error: String(err) }); }
    }
  }

  return { id, quarantined: quarantineKey !== null, recorded };
}

/**
 * recordSecurityIncident for a caller whose work is not done without the incident: it throws when the
 * incident could not be written. A once-only start step uses it before it records itself as run
 * (services/once-only-step.ts), so the next start finds the same rows and names them.
 */
export async function recordRequiredIncident(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, input: SecurityIncidentInput,
): Promise<{ id: string; quarantined: boolean }> {
  const { recorded, ...made } = await recordSecurityIncident(storage, config, input);
  if (!recorded) throw new Error(`The incident ${input.code} could not be written to the Security page.`);
  return made;
}

/** The account name of this node an identity belongs to, or null: a person's own, their agent's or their app's. */
function localPersonOf(identity: string, nodeId: string): string | null {
  const ghii = ownerGhiiOf(identity);
  return ghii.endsWith(`@${nodeId}`) ? localAccountName(ghii) : null;
}

/** When the account that holds `name` was registered, null when nobody holds it, undefined when it could not be read. */
async function accountSince(storage: Storage, name: string): Promise<string | null | undefined> {
  try {
    return (await storage.getOwner(name))?.createdAt ?? null;
  } catch (err) {
    logger.debug('recordSecurityIncident: the account of an incident was not read', { error: String(err) });
    return undefined;
  }
}

/** How many incident records one window read takes, newest first. */
const WINDOW = 1000;

/**
 * The incident records under the system owner, newest first: the newest WINDOW of them, or with
 * `every` all of them, read in pages. The window was the first 1000 in key order, and a key starts
 * with the time it was written, so on a node holding more the newest incidents were the ones left
 * out: the list did not show them and a stop's report could not be closed (security review portion
 * 19, lead's note to F-e92eec9eec).
 *
 * The owner is part of the query: the prefix is not reserved, so a person's own entries under it would
 * fill the window before the filter below ran (F-8f1793a9b7). The filter stays, because the query's
 * owner is a prefix.
 */
async function incidentRecords(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, every = false): Promise<IncidentRecord[]> {
  const owner = securityOwner(config.nodeId);
  const { items } = every
    ? await listAllMemoryPages(storage, { prefix: SECURITY_INCIDENT_PREFIX, ownerPrefix: owner })
    : await storage.listAllMemory({ prefix: SECURITY_INCIDENT_PREFIX, ownerPrefix: owner, limit: WINDOW, newestFirst: true });
  return items
    .filter(r => r.ownerGaii === owner && (r.value as SecurityIncidentValue | undefined)?.id)
    .sort((a, b) => ((b.value as SecurityIncidentValue).createdAt || '').localeCompare((a.value as SecurityIncidentValue).createdAt || ''));
}

/** The operator's list: the newest LIST_CAP incidents, how many are open, how many exist in all. */
export async function listSecurityIncidents(storage: Storage, config: AimeatConfig): Promise<{ items: SecurityIncidentValue[]; open: number; total: number }> {
  const all = (await incidentRecords(storage, config)).map(r => r.value as SecurityIncidentValue);
  return { items: all.slice(0, LIST_CAP), open: all.filter(i => i.status === 'open').length, total: all.length };
}

export async function findSecurityIncident(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, id: string): Promise<IncidentRecord | null> {
  const byId = (r: IncidentRecord) => (r.value as SecurityIncidentValue).id === id;
  // The newest window first, where nearly every lookup lands; every record when it is older.
  return (await incidentRecords(storage, config)).find(byId) ?? (await incidentRecords(storage, config, true)).find(byId) ?? null;
}

/**
 * Every incident record of one type, newest first, for a step that rewrites its own incidents (the
 * erasure of a person named in one: services/workflow/run-table-move.ts forgetRunMoveCasesOf). Read here,
 * under the system owner, so no caller reads the incident prefix itself.
 */
export async function securityIncidentsOfType(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, type: string): Promise<IncidentRecord[]> {
  return (await everySecurityIncident(storage, config)).filter(r => (r.value as SecurityIncidentValue).type === type);
}

/** Every incident record, whatever its type and age (services/incident/erasure.ts). */
export async function everySecurityIncident(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<IncidentRecord[]> {
  return incidentRecords(storage, config, true);
}

/** Whether an incident was made from `source` already, so a start step opens one per source and never two. */
export async function hasIncidentFromSource(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, source: string): Promise<boolean> {
  return (await everySecurityIncident(storage, config)).some(r => ((r.value as SecurityIncidentValue).sources ?? []).includes(source));
}

/** The names of an incident that are not decided yet. */
export function undecidedNames(value: SecurityIncidentValue): string[] {
  return (value.names ?? []).filter(n => n.status === 'open').map(n => n.name);
}

/** Every case of an incident that is not decided yet: its held names and its offered caps. */
export function undecidedCases(value: SecurityIncidentValue): string[] {
  return [...undecidedNames(value), ...(value.caps ?? []).filter(c => c.status === 'open').map(c => c.label)];
}

/** Why an incident with cases to decide is neither closed nor deleted yet, in the words of its kind. */
export function undecidedMessage(value: SecurityIncidentValue): string {
  if ((value.caps ?? []).some(c => c.status === 'open')) {
    return 'This incident closes when every offered cap in it is decided. Decide each one with "name" (the classification id) and "resolution" ("apply" or "keep").';
  }
  return 'This incident closes when every name in it is decided. Decide each one with "name" and "resolution" ("holder" or "previous").';
}

/**
 * Change an incident as it is stored now, on the version that was read: a concurrent change of
 * another part of it is kept, and an incident deleted meanwhile stays deleted (F-e19c5d2fbd).
 * `change` may run more than once. Answers the incident as written, or null when nothing was: the
 * incident is gone, or `change` answered UNCHANGED.
 */
export async function changeSecurityIncident(
  storage: Storage, rec: Pick<IncidentRecord, 'ownerGaii' | 'key'>,
  change: (cur: SecurityIncidentValue) => SecurityIncidentValue | typeof UNCHANGED,
): Promise<SecurityIncidentValue | null> {
  const written = await updateMemoryRecord(storage, rec.ownerGaii, rec.key, stored => {
    if (!stored) return UNCHANGED;
    const next = change(stored.value as SecurityIncidentValue);
    return next === UNCHANGED ? UNCHANGED : { value: next };
  });
  if (!written) return null;
  emitChange('security');
  return written.value as SecurityIncidentValue;
}

/**
 * Write a whole changed incident back over the one the caller read, for a start step that builds it
 * from what it read. An incident deleted meanwhile stays deleted. One that somebody else changed
 * meanwhile is not written over: this throws, and the caller reads again. A caller that changes a part
 * of an incident uses changeSecurityIncident.
 */
export async function saveSecurityIncident(storage: Storage, rec: IncidentRecord, value: SecurityIncidentValue): Promise<void> {
  const now = new Date().toISOString();
  const wrote = await storage.setMemoryIfVersion({
    key: rec.key, ownerGaii: rec.ownerGaii, value,
    visibility: rec.visibility, tags: rec.tags, ttlHours: rec.ttlHours, version: rec.version + 1, createdAt: rec.createdAt, updatedAt: now,
  }, rec.version);
  if (!wrote) {
    if (await storage.getMemory(rec.ownerGaii, rec.key)) throw new Error(`Incident ${value.id} was changed by somebody else meanwhile; read it again`);
    return;
  }
  emitChange('security');
}

type IncidentRefusal = { ok: false; code: 'NOT_FOUND' | 'CONFLICT' | 'FILE_NOT_DELETED'; message?: string };

/** One line in the operator trail for an act on an incident: what it was, never its detail or its person. */
function noteAct(by: IncidentActor | undefined, action: string, value: SecurityIncidentValue, more: Record<string, string> = {}): void {
  if (!by) return;
  recordOperatorNodeAct({
    operatorGhii: by.operatorGhii, actorGaii: by.principal, area: 'incident', action,
    meta: { incident: value.id, type: value.type, code: value.code, ...more },
  });
}

/**
 * Mark an incident resolved. The quarantined bytes stay until the incident is deleted. An incident
 * with names to decide closes when the last one is decided, so it is refused while one is open. An
 * incident resolved before keeps when it was and by whom. `by` is the operator who asked; without it
 * the node closed its own incident, and no line is written.
 */
export async function resolveSecurityIncident(storage: Storage, config: AimeatConfig, id: string, by?: IncidentActor): Promise<{ ok: true; resolvedAt: string } | IncidentRefusal> {
  const rec = await findSecurityIncident(storage, config, id);
  if (!rec) return { ok: false, code: 'NOT_FOUND' };
  let seen = null as SecurityIncidentValue | null;
  const now = new Date().toISOString();
  const written = await changeSecurityIncident(storage, rec, cur => {
    seen = cur;
    if (undecidedCases(cur).length > 0 || cur.status === 'resolved') return UNCHANGED;
    return { ...cur, status: 'resolved', resolvedAt: now, ...(by ? { resolvedBy: by.principal } : {}) };
  });
  if (written) {
    noteAct(by, 'resolve', written);
    return { ok: true, resolvedAt: now };
  }
  const value = seen as SecurityIncidentValue | null;
  if (!value) return { ok: false, code: 'NOT_FOUND' };
  if (undecidedCases(value).length > 0) return { ok: false, code: 'CONFLICT', message: undecidedMessage(value) };
  return { ok: true, resolvedAt: value.resolvedAt ?? now };
}

/**
 * Remove an incident together with its quarantined file. An incident with names to decide is kept
 * while one is open, so its record of them is not lost. The file goes first: when the store does not
 * delete it, the incident stays, because it is the only thing that names the file, and the operator is
 * told to try again (FILE_NOT_DELETED, F-e48f789b31).
 */
export async function deleteSecurityIncident(storage: Storage, config: AimeatConfig, id: string, by?: IncidentActor): Promise<{ ok: true } | IncidentRefusal> {
  const rec = await findSecurityIncident(storage, config, id);
  if (!rec) return { ok: false, code: 'NOT_FOUND' };
  const value = rec.value as SecurityIncidentValue;
  if (undecidedCases(value).length > 0) return { ok: false, code: 'CONFLICT', message: undecidedMessage(value) };
  const qk = value.quarantine_key;
  if (qk) {
    try { await storage.deleteStorageFile(rec.ownerGaii, qk); } catch (err) {
      logger.warn('deleteSecurityIncident: the kept file could not be deleted, so the incident stays', { id, error: String(err) });
      return { ok: false, code: 'FILE_NOT_DELETED', message: 'The file kept with this incident could not be deleted, so the incident is still here. Check the file store and delete the incident again.' };
    }
  }
  await storage.deleteMemory(rec.ownerGaii, rec.key);
  emitChange('security');
  noteAct(by, 'delete', value, { file: qk ? 'deleted' : 'none' });
  return { ok: true };
}

/** The refused upload kept with an incident, for an operator who downloads it, with a line in the trail. */
export async function readIncidentFile(storage: Storage, config: AimeatConfig, id: string, by: IncidentActor): Promise<{ ok: true; data: Buffer } | { ok: false; code: 'NOT_FOUND'; message: string }> {
  const rec = await findSecurityIncident(storage, config, id);
  const value = rec?.value as SecurityIncidentValue | undefined;
  if (!rec || !value?.quarantine_key) return { ok: false, code: 'NOT_FOUND', message: 'No quarantined payload for this incident' };
  const file = await storage.getStorageFile(rec.ownerGaii, value.quarantine_key);
  if (!file) return { ok: false, code: 'NOT_FOUND', message: 'Quarantined payload not found' };
  noteAct(by, 'download', value, { sha256: value.sha256 ?? '' });
  return { ok: true, data: file.data };
}

/** A file younger than this may belong to an incident that is being written now. */
const UNNAMED_FILE_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Remove the kept files that no incident names: a process that stopped between the file and the
 * incident left one, and nothing else could show or delete it (F-e48f789b31). Run daily.
 */
export async function sweepIncidentFiles(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, now = Date.now()): Promise<number> {
  const owner = securityOwner(config.nodeId);
  const old: string[] = [];
  for (let after: string | undefined; ;) {
    const page = await storage.listStorageFilesPage(owner, { prefix: SECURITY_QUARANTINE_PREFIX, limit: WINDOW, after });
    old.push(...page.filter(f => now - Date.parse(f.createdAt) > UNNAMED_FILE_AGE_MS).map(f => f.key));
    if (page.length < WINDOW) break;
    after = page[page.length - 1]!.key;
  }
  if (!old.length) return 0;
  const named = new Set((await everySecurityIncident(storage, config)).map(r => (r.value as SecurityIncidentValue).quarantine_key));
  let removed = 0;
  for (const key of old) if (!named.has(key) && await storage.deleteStorageFile(owner, key)) removed++;
  return removed;
}
