/**
 * @file src/services/owner/rows-left-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Once per node, after it answers requests: the rows that account erasures of earlier
 *   versions left under the account's name are settled (Jouni, 2026-12-26).
 *
 *   WHY. What an erasure reaches has grown with the versions: messages, invoices, contacts, app drafts,
 *   gallery listings, the seller in a buyer's usage rows and events, the source of a copied app. An
 *   account erased before a place was added left its rows there, and a name is released for reuse, so the
 *   next account of the name reads them as its own.
 *
 *   ONE LIST AND ONE ERASURE. The step reads the places of the erasure's own list (storage/rows-left.ts)
 *   and cleans a name with the erasure itself (erasure.ts), as the retry of an erasure whose steps had
 *   failed: the name is reserved first, so nobody registers it while the rows go.
 *
 *   POSITIVE EVIDENCE ONLY.
 *   - Cleaned: a name that no account holds, that this node logged as erased, and none of whose rows is
 *     newer than that erasure.
 *   - Asked: rows under a name nobody holds without that evidence, and rows older than the account that
 *     holds their name now. They stay, and one incident on the Security page lists each such name with
 *     'delete' or 'keep'.
 *   - Left: everything else. An account that a backup brought back holds its name, and its rows are not
 *     older than it. A name whose older rows the operator already gave to its holder is not asked again.
 *
 *   Every place is one read of its own, so requests run between two of them. A step that throws leaves
 *   no finished record, and the next start does the rest. The record keeps counts, never a name.
 * @structure ROWS_LEFT_KEY · ROWS_LEFT_INCIDENT_TYPE · settleRowsLeftOnce(storage, config) · settleRowsEntry()
 * @usage queueAfterListen('rows of erased accounts', () => settleRowsLeftOnce(storage, config));
 * @version-history
 *   2027-01-02 — ROUNDS: the places added to the erasure's list since the first version are read once on a
 *     node that ran the step before, and a name the operator kept or has open here is not asked about again.
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { setImmediate as breathe } from 'node:timers/promises';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { erasedPartyPseudonym } from '../../storage/erased-party.js';
import { LEFT_ROW_PARTS, PARTS_OF_2027_01, needsNames, type LeftRowPart, type LeftRows } from '../../storage/rows-left.js';
import { validateOwnerName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { parseRecordedTime } from '../../utils/recorded-time.js';
import { loggedErasures } from '../compliance/logged-erasures.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { HELD_NAMES_INCIDENT_TYPE } from '../account-name/held-account-names.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { recordRequiredIncident, securityIncidentsOfType, type IncidentEntry, type SecurityIncidentValue } from '../security-incident.js';
import { eraseOwner } from './erasure.js';
import { ERASURE_PENDING_PREFIX, readPendingErasure, reportReservedName, reserveErasedName } from './erasure-pending.js';
import { isErasureReservation } from '../account/erasure-reservation.js';
import { NAMES_LEFT_INCIDENT_TYPE } from './names-left-once.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const ROWS_LEFT_KEY = 'migrations.2026-12-26.rows-of-erased-accounts';

/** The same for the places added since (storage/rows-left.ts PARTS_OF_2027_01). */
export const ROWS_LEFT_KEY_2027_01 = 'migrations.2027-01-02.rows-of-erased-accounts';

/**
 * Each round runs once per node. The first reads every place, so a node that never ran the step asks about a
 * name once, with all it has; the later one is for a node whose first round did not know the added places.
 */
const ROUNDS: ReadonlyArray<{ key: string; parts: readonly LeftRowPart[] }> = [
  { key: ROWS_LEFT_KEY, parts: LEFT_ROW_PARTS },
  { key: ROWS_LEFT_KEY_2027_01, parts: LEFT_ROW_PARTS.filter(p => PARTS_OF_2027_01.has(p.id)) },
];

/** The incident's type, which services/incident-acts/decisions.ts dispatches on. */
export const ROWS_LEFT_INCIDENT_TYPE = 'erased_account_rows';

/** The step named in a reservation this file makes, so a run that was interrupted is found and finished. */
const EARLIER_ROWS = 'rows_of_an_earlier_erasure';

export interface RowsLeftResult {
  /** Names cleaned as an erasure cleans them. */
  cleaned: number;
  /** Names whose clean-up failed a step: they stay reserved, each with its own incident. */
  reserved: number;
  /** Names the operator decides, now on the Security page. */
  asked: number;
}

/** What one name has in each place, by the place's id. */
type Found = Map<string, LeftRows>;

/** The rows of one place, every page of it. */
async function readPart(storage: Storage, nodeId: string, part: LeftRowPart, names: string[] | null, before: string | null): Promise<Map<string, LeftRows>> {
  const out = new Map<string, LeftRows>();
  for (let after: string | null = null; ;) {
    const page = await storage.countLeftRows({ nodeId, part: part.id, names, before, after });
    for (const r of page.rows) {
      const had = out.get(r.name);
      out.set(r.name, had ? {
        name: r.name, rows: had.rows + r.rows,
        oldest: [had.oldest, r.oldest].filter(t => t !== null).sort()[0] ?? null,
        newest: [had.newest, r.newest].filter(t => t !== null).sort().at(-1) ?? null,
      } : r);
    }
    // Requests and timers run between two reads; on SQLite a read holds the thread.
    await breathe();
    if (!page.next) return out;
    after = page.next;
  }
}

/** Every place, read once. The places a bare name stands in are read for the names known by then. */
async function findRows(storage: Storage, nodeId: string, parts: readonly LeftRowPart[], erased: Iterable<string>): Promise<Map<string, Found>> {
  const found = new Map<string, Found>();
  const known = new Set(erased);
  for (const part of parts) {
    const names = needsNames(part) ? [...known] : null;
    if (names && !names.length) continue;
    for (const [name, rows] of await readPart(storage, nodeId, part, names, null)) {
      known.add(name);
      const places = found.get(name) ?? new Map<string, LeftRows>();
      found.set(name, places.set(part.id, rows));
    }
  }
  return found;
}

/** What one name has in every place there is. */
async function everyPlaceOf(storage: Storage, nodeId: string, name: string): Promise<Found> {
  const out: Found = new Map();
  for (const part of LEFT_ROW_PARTS) {
    const rows = (await readPart(storage, nodeId, part, [name], null)).get(name);
    if (rows) out.set(part.id, rows);
  }
  return out;
}

/** Since when an account holds the name (ISO), null when nobody does, and 'unclear' for half an account. */
async function holderSince(storage: Storage, nodeId: string, name: string): Promise<string | null | 'unclear'> {
  const owner = await storage.getOwner(name);
  const profile = await storage.getGHII(`${name}@${nodeId}`) ?? await storage.getGHIIByOwner(name);
  if (!owner && !profile) return null;
  // An owner record without a profile is an erasure's reservation, or an account being made.
  if (!owner || !profile) return 'unclear';
  const since = Math.min(Date.parse(owner.createdAt), Date.parse(profile.createdAt));
  return Number.isFinite(since) ? new Date(since).toISOString() : 'unclear';
}

/**
 * Whether the operator has answered for the older rows of a name, or has the question open. `since` is when its
 * account was registered, null when nobody holds the name.
 */
async function namesAnswered(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<(name: string, since: string | null) => boolean> {
  const open = new Set<string>(), kept = new Set<string>();
  const given = new Set<string>();
  const add = (name: unknown, at: number): void => { if (typeof name === 'string' && Number.isFinite(at)) given.add(`${name}@${new Date(at).toISOString()}`); };
  for (const r of await securityIncidentsOfType(storage, config, HELD_NAMES_INCIDENT_TYPE)) {
    for (const n of (r.value as SecurityIncidentValue).names ?? []) if (n.status === 'holder') add(n.name, parseRecordedTime(n.holder_since));
  }
  for (const r of await securityIncidentsOfType(storage, config, NAMES_LEFT_INCIDENT_TYPE)) {
    for (const e of (r.value as SecurityIncidentValue).entries ?? []) if (e.status === 'kept') add(e.params?.account, Date.parse(String(e.params?.registered ?? '')));
  }
  // This step's own questions: 'delete' on an open one settles every place of the name, and 'keep' was the answer for all of them.
  for (const r of await securityIncidentsOfType(storage, config, ROWS_LEFT_INCIDENT_TYPE)) {
    for (const e of (r.value as SecurityIncidentValue).entries ?? []) {
      const name = String(e.params?.account ?? '');
      if (e.status === 'open') open.add(name);
      if (e.status === 'kept') kept.add(`${name}@${String(e.params?.registered ?? '')}`);
    }
  }
  return (name, since) => open.has(name) || kept.has(`${name}@${since ?? ''}`) || (since !== null && given.has(`${name}@${since}`));
}

/** Rows by their word, for the operator: "messages: 3, invoices: 1". */
function wordsOf(places: Found): { rows: number; parts: string } {
  const byWord = new Map<string, number>();
  for (const part of LEFT_ROW_PARTS) {
    const n = places.get(part.id)?.rows ?? 0;
    if (n) byWord.set(part.word, (byWord.get(part.word) ?? 0) + n);
  }
  return { rows: [...byWord.values()].reduce((a, b) => a + b, 0), parts: [...byWord].map(([word, n]) => `${word}: ${n}`).join(', ') };
}

function entryOf(nodeId: string, name: string, places: Found, registered: string | null): IncidentEntry {
  const { rows, parts } = wordsOf(places);
  const account = `${name}@${nodeId}`;
  return {
    // `<group>/<account>`, the form an erasure of that account replaces (services/incident-record/person-names.ts).
    id: `rows/${name}`, kind: registered ? 'rows_older_than_account' : 'rows_without_account', where: account, action: 'delete', status: 'open',
    what: registered
      ? `${rows} record(s) are stored as ${account}'s and are older than the account, which was registered on ${registered}: ${parts}`
      : `${rows} record(s) are stored as ${account}'s, and no account has the name: ${parts}`,
    params: { account: name, ...(registered ? { registered } : {}), rows, parts, pseudonym: erasedPartyPseudonym() },
  };
}

async function askOperator(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, entries: IncidentEntry[]): Promise<void> {
  await recordRequiredIncident(storage, config, {
    type: ROWS_LEFT_INCIDENT_TYPE,
    code: 'ROWS_OF_EARLIER_ACCOUNTS',
    actorGhii: `system@${config.nodeId}`,
    actorName: 'node',
    source: 'boot',
    detail: `${entries.length} account name(s) have records that may be left from an earlier account of the same name: an earlier version did not remove them when that account was deleted. `
      + 'Either an account has the name now and the records are older than it, or no account has the name and nothing shows how it ended. Nothing was changed. '
      + 'Decide each one: "delete" (they are an earlier account\'s: they are removed or lose the name as in an account deletion, and nothing the current account wrote changes) '
      + 'or "keep" (they stay as they are), on the Security page, or with POST /v1/admin/security/incidents/{id}/resolve '
      + '{ "name": "<entry id>", "resolution": "delete" | "keep" }.',
    params: { count: String(entries.length) },
    entries,
  });
  logger.warn(`${entries.length} account name(s) have records of an earlier account; see the Security page`);
}

/** Run the erasure of a name this file reserved. False when a step failed and the name stays reserved. */
async function finishReserved(storage: Storage, config: AimeatConfig, name: string): Promise<boolean> {
  try {
    await eraseOwner(storage, config.nodeId, name, config);
  } catch (err) {
    logger.error('The rows of an earlier erasure were not removed; the name stays reserved', { error: String(err) });
    const left = await readPendingErasure(storage, config.nodeId, name);
    if (left) await reportReservedName(storage, config, left);
    return false;
  }
  // A failed step has reserved the name again and reported it (erasure.ts step 3a).
  return !(await storage.getOwner(name));
}

/**
 * Clean a name nobody holds, as the retry of an unfinished erasure. Null when somebody has registered it
 * by now: then nothing was changed.
 */
async function cleanFreeName(storage: Storage, config: AimeatConfig, name: string, pseudonym: string): Promise<boolean | null> {
  try {
    await reserve(storage, config.nodeId, name, pseudonym);
  } catch (err) {
    // The insert of the reservation answers a name that is taken with an error.
    const holder = await storage.getOwner(name);
    if (holder && !isErasureReservation(holder)) return null;
    throw err;
  }
  return finishReserved(storage, config, name);
}

const reserve = (storage: Storage, nodeId: string, name: string, pseudonym: string): Promise<void> =>
  storage.transaction(() => reserveErasedName(storage, nodeId, { name, agents: [], pseudonym, steps: [EARLIER_ROWS], at: new Date().toISOString() }));

/** Settle the rows older erasures left. Null when every round ran before or runs in another process. */
export async function settleRowsLeftOnce(storage: Storage, config: AimeatConfig): Promise<RowsLeftResult | null> {
  const ran: RowsLeftResult[] = [];
  for (const round of ROUNDS) {
    const r = await settleRound(storage, config, round);
    if (r) ran.push(r);
  }
  const sum = (of: keyof RowsLeftResult): number => ran.reduce((n, r) => n + r[of], 0);
  return ran.length ? { cleaned: sum('cleaned'), reserved: sum('reserved'), asked: sum('asked') } : null;
}

async function settleRound(storage: Storage, config: AimeatConfig, round: (typeof ROUNDS)[number]): Promise<RowsLeftResult | null> {
  const { nodeId } = config;
  const claim = await claimOnceOnlyStep(storage, `system@${nodeId}`, round.key);
  if (!claim) return null;
  try {
    const out: RowsLeftResult = { cleaned: 0, reserved: 0, asked: 0 };
    const clean = (done: boolean | null): void => { if (done !== null) out[done ? 'cleaned' : 'reserved']++; };
    // A run that stopped between the reservation and the end of the erasure.
    for (const rec of await storage.listMemory(`system@${nodeId}`, { prefix: ERASURE_PENDING_PREFIX })) {
      const p = rec.value as { name?: unknown; steps?: unknown } | null;
      if (typeof p?.name === 'string' && Array.isArray(p.steps) && p.steps.includes(EARLIER_ROWS) && isErasureReservation(await storage.getOwner(p.name))) {
        clean(await finishReserved(storage, config, p.name));
      }
    }

    // The latest erasure of each name.
    const erased = new Map((await loggedErasures(storage, nodeId)).map(e => [e.name, e.at] as const));
    const found = await findRows(storage, nodeId, round.parts, erased.keys());
    const answered = await namesAnswered(storage, config);
    const entries: IncidentEntry[] = [];
    for (const [name, places] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
      // On SQLite every storage call answers without a turn of the event loop, so the names would run as one.
      await breathe();
      const since = await holderSince(storage, nodeId, name);
      if (since === 'unclear') continue;
      // Before the log is asked: the operator's answer and an open question are for every place of the name.
      if (answered(name, since)) continue;
      if (since === null) {
        const at = Date.parse(erased.get(name) ?? '');
        const later = (rows: Found): boolean => [...rows.values()].some(r => r.newest !== null && Date.parse(r.newest) > at);
        // The clean-up takes every place, so every place is asked, also the ones this round does not read.
        const known = Number.isFinite(at) && !later(places) && !(round.parts.length < LEFT_ROW_PARTS.length && later(await everyPlaceOf(storage, nodeId, name)));
        if (known && !(await loadOwnerAgents(storage, name)).length) clean(await cleanFreeName(storage, config, name, erasedPartyPseudonym()));
        else entries.push(entryOf(nodeId, name, places, null));
        continue;
      }
      const older: Found = new Map();
      for (const part of round.parts) {
        const oldest = places.get(part.id)?.oldest;
        if (!oldest || oldest >= since) continue;
        const rows = (await readPart(storage, nodeId, part, [name], since)).get(name);
        if (rows) older.set(part.id, rows);
      }
      if (older.size) entries.push(entryOf(nodeId, name, older, since));
    }
    if (entries.length) await askOperator(storage, config, entries);
    out.asked = entries.length;
    await claim.finish({ state: 'done', at: new Date().toISOString(), ...out });
    if (out.cleaned + out.reserved) logger.info('Settled the rows older account erasures left', { ...out });
    return out;
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** Carry out 'delete' on one entry, by who holds the name now (services/incident-acts/decisions.ts). */
export async function settleRowsEntry(storage: Storage, config: AimeatConfig, entry: IncidentEntry): Promise<string> {
  // The answers do not repeat the name: they stay on the incident after an erasure took it out.
  const name = String(entry.params?.account ?? '');
  // An erasure since then put its pseudonym here, and it settled every row of the name.
  if (validateOwnerName(name) !== null) return 'the account was deleted meanwhile and its rows went with it; nothing was done';
  const pseudonym = String(entry.params?.pseudonym ?? '') || erasedPartyPseudonym();
  const since = await holderSince(storage, config.nodeId, name);
  if (since === 'unclear') return 'an unfinished erasure keeps the name reserved, and running that erasure again settles its rows; nothing was done';
  if (since !== null) {
    const rows = await storage.eraseRowsOlderThanHolder({ name, nodeId: config.nodeId, pseudonym });
    return `${rows} record(s) older than the account were removed or lost the name`;
  }
  const done = await cleanFreeName(storage, config, name, pseudonym);
  if (done === null) return 'an account was registered with the name just now; nothing was done';
  return done ? 'the records of the name were removed or lost the name; the name is free'
    : 'some clean-up steps failed; the name stays reserved, and a new incident names them';
}
