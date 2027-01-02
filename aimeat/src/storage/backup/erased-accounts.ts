/**
 * @file src/storage/backup/erased-accounts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account that was erased after a backup was made stays erased when that backup is put back.
 *   A backup holds the account as it was, with its password and its access, and a person who asked for the
 *   erasure is not to come back because the server needed a restore.
 *
 *   WHAT SAYS THAT AN ACCOUNT WAS ERASED. The replaced database: the server logs every erasure it did in its
 *   list of data subject requests (`compliance.requests`, services/compliance-record/docs.ts), with the name
 *   and the time, and never shortens that part of the list. An account of the backup that was made before its
 *   name's erasure is the erased one; one made after it is a later holder's. Beside it `listed` answers from
 *   the list in the backup folder (services/node-backup/erased-list.ts), for a database that cannot be read.
 *
 *   AN ACCOUNT THAT LIVES STAYS. Only an erasure done after the backup was made counts: an account that is in a
 *   backup from after its erasure was brought back on purpose, and so was one the replaced database holds, made
 *   at the same moment. And an operator may ask for the erased accounts (`bringBack`, the command line only):
 *   an erasure can be a mistake or somebody else's act, and a backup is then the one way back. Their lines in
 *   the log stay out of the restored database, because there the erasure is undone.
 *
 *   WHAT A RESTORE DOES WITH IT. The account goes in as the reservation an erasure leaves on a name
 *   (services/owner/erasure-pending.ts): no role, deactivated by `erasure`, and a record of what is left to do. So
 *   nothing signs in with it and its content is withheld from the first moment. The erasure itself needs a
 *   running storage, and the next start does it before the server answers anybody
 *   (services/owner/erasure-after-restore.ts).
 *
 *   WHAT COMES OVER. The log's own lines of erasures, so the next restore knows them too and the proof of the
 *   request is not lost. And the names a server keeps from new holders (services/account-name/account-name.ts)
 *   with the key they are hashed with, when the backup has none.
 * @structure RESTORED_ERASURE_STEP · Erasures · readErasures · KeepErased · keepErased
 * @usage
 *   const erased = await readErasures(db, nodeId);           // before the tables are dropped
 *   const { again } = await keepErased(db, nodeId, erased, { madeAt, listed }); // after the backup's rows are in, before the rights
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: an account erased after the backup is erased again.
 */
import { randomUUID } from 'node:crypto';
import { logger } from '../../utils/logger.js';
import { localAccountName, runAsNode } from '../../utils/gaii.js';
import { whenMs } from './ended-rights.js';
import type { RightsDb, Row, Value } from './rights-db.js';

/** The step a reservation made here names, so the next start finds it (services/owner/erasure-after-restore.ts). */
export const RESTORED_ERASURE_STEP = 'restored_from_backup';

const LOG = 'compliance.requests';
const NAMES_KEY = 'compliance.pseudonym-key';
const PENDING = 'erasure.pending.';
/** `disabledBy` of a reservation (services/account/erasure-reservation.ts, which storage does not import). */
const RESERVED_BY = 'erasure';

interface LoggedLine { id?: unknown; kind?: unknown; subject?: unknown; closedAt?: unknown; auto?: unknown }

/** What the replaced database knows about erased accounts. */
export interface Erasures {
  /** Account name to the time of its last erasure. */
  at: Map<string, number>;
  /** The accounts it holds, `<name> <creation time>`. */
  held: Set<string>;
  /** Its records the restored database needs: the log, the kept names and their key. Whole rows, by key. */
  records: Map<string, Row>;
}
export const NOTHING_ERASED: Erasures = { at: new Map(), held: new Set(), records: new Map() };

const memory = (db: RightsDb): string => ['Memory', 'memory'][db.side];
const owners = (db: RightsDb): string => ['Owner', 'owners'][db.side];
const quoted = (text: string): string => `'${text.replace(/'/g, "''")}'`;
const ours = (nodeId: string): string =>
  `"ownerGaii" = ${quoted(`system@${nodeId}`)} AND "deletedAt" IS NULL AND ("key" IN (${quoted(LOG)}, ${quoted(NAMES_KEY)}) OR "key" LIKE 'names.retired.%')`;
const who = (name: string, made: number): string => `${name} ${made}`;

/** A record's value, or null when it is no object. The rows come from a file, so their shape is not trusted. */
function valueOf(row: Row | undefined): Record<string, unknown> | null {
  if (typeof row?.value !== 'string') return null;
  try {
    const v: unknown = JSON.parse(row.value);
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch (err) {
    logger.warn('restore: a record of the server cannot be read and is left out', { key: String(row.key), error: String(err) });
    return null;
  }
}

/** The erasures the server logged itself. A line somebody wrote by hand is no evidence of one. */
const linesOf = (row: Row | undefined): LoggedLine[] => {
  const items = valueOf(row)?.items;
  return (Array.isArray(items) ? items : []).filter((l): l is LoggedLine =>
    !!l && typeof l === 'object' && l.kind === 'erasure' && l.auto === true && typeof l.subject === 'string' && !l.subject.includes('@')
    && typeof l.closedAt === 'string' && Number.isFinite(Date.parse(l.closedAt)));
};

async function recordsOf(db: RightsDb, nodeId: string): Promise<Map<string, Row>> {
  const cols = await db.columns(memory(db));
  if (!cols.has('deletedAt') || !cols.has('value')) return new Map();
  return new Map((await db.rows(memory(db), [...cols.keys()], ours(nodeId))).map(r => [String(r.key), r]));
}

/** Read before the present tables go away. */
export function readErasures(db: RightsDb, nodeId: string): Promise<Erasures> {
  return runAsNode(nodeId, async () => {
    const records = await recordsOf(db, nodeId);
    const at = new Map<string, number>();
    for (const line of linesOf(records.get(LOG))) {
      const [name, when] = [localAccountName(String(line.subject)), Date.parse(String(line.closedAt))];
      at.set(name, Math.max(at.get(name) ?? 0, when));
    }
    const cols = await db.columns(owners(db));
    const rows = cols.has('disabledBy') ? await db.rows(owners(db), ['name', 'createdAt', 'disabledBy']) : [];
    const held = new Set(rows.filter(r => r.disabledBy !== RESERVED_BY).map(r => who(localAccountName(String(r.name)), whenMs(r.createdAt))));
    return { at, held, records };
  });
}

/** Add a record of the server's own, with a value for every column that has to have one. */
async function addRecord(db: RightsDb, row: Row): Promise<boolean> {
  const cols = await db.columns(memory(db));
  const whole: Row = { ...(cols.has('id') ? { id: randomUUID() } : {}), ...row };
  const missing = [...cols].filter(([k, c]) => c.required && (whole[k] === undefined || whole[k] === null)).map(([k]) => k);
  if (missing.length) { logger.warn('restore: a record of the server does not fit the backup\'s table and was left out', { key: String(row.key), columns: missing }); return false; }
  await db.insert(memory(db), Object.fromEntries(Object.entries(whole).filter(([k]) => cols.has(k))));
  return true;
}

/** The log's erasures and the kept names of the replaced database go into the restored one, each once. */
async function carryRecords(db: RightsDb, nodeId: string, erased: Erasures, undone: ReadonlySet<string>): Promise<void> {
  const there = await recordsOf(db, nodeId);
  const put = async (key: string, merged: Record<string, unknown> | null): Promise<void> => {
    const [row, now] = [erased.records.get(key)!, there.get(key)];
    if (!now) await addRecord(db, merged ? { ...row, value: JSON.stringify(merged) } : row);
    else if (merged) await db.update(memory(db), { ownerGaii: now.ownerGaii, key }, { value: JSON.stringify(merged) });
  };
  const lines = linesOf(erased.records.get(LOG)).filter(l => !undone.has(localAccountName(String(l.subject))));
  if (lines.length) {
    const has = new Set(linesOf(there.get(LOG)).map(l => l.id));
    const items = valueOf(there.get(LOG))?.items;
    const more = lines.filter(l => !has.has(l.id));
    if (more.length) await put(LOG, { ...valueOf(there.get(LOG)), items: [...(Array.isArray(items) ? items : []), ...more] });
  }
  // A hash says nothing under another key, so the kept names come only when both sides hash with the same one.
  const [theirKey, ourKey] = [valueOf(there.get(NAMES_KEY))?.key, valueOf(erased.records.get(NAMES_KEY))?.key];
  if (!ourKey || (theirKey && theirKey !== ourKey)) return;
  if (!theirKey) await put(NAMES_KEY, null);
  for (const [key, row] of erased.records) {
    if (!key.startsWith('names.retired.')) continue;
    const list = (r: Row | undefined): unknown[] => { const h = valueOf(r)?.hashes; return Array.isArray(h) ? h : []; };
    const before = list(there.get(key));
    const hashes = [...new Set([...before, ...list(row)])];
    if (hashes.length > before.length) await put(key, { hashes });
  }
}

/** What keepErased asks beside the replaced database. */
export interface KeepErased {
  /** When the backup was made (milliseconds). */
  madeAt: number;
  /** When the account of this name, made at this moment, was erased, by the list in the backup folder; null when it is not on it. */
  listed: (name: string, made: number) => number | null;
  /** Bring the erased accounts back with what the backup has of them. */
  bringBack?: boolean;
}

/**
 * Reserve every restored account that was erased after the backup, and carry what the server knows of
 * erasures. Called before the ended rights are applied, so an erased account is never picked as the operator
 * that has to be left. Answers how many accounts the next start erases, and which ones `bringBack` let in.
 */
export function keepErased(
  db: RightsDb, nodeId: string, erased: Erasures, how: KeepErased,
): Promise<{ again: number; broughtBack: string[] }> {
  return runAsNode(nodeId, async () => {
    const cols = await db.columns(owners(db));
    const at = new Date().toISOString();
    const system = `system@${nodeId}`;
    const empty = (c: string, on: Map<string, { type: string }>): Value => (/\[\]$/.test(on.get(c)?.type ?? '') ? '{}' : '[]');
    let again = 0;
    const broughtBack: string[] = [];
    for (const row of cols.has('disabledBy') ? await db.rows(owners(db), ['name', 'createdAt', 'disabledBy']) : []) {
      const [name, made] = [localAccountName(String(row.name)), whenMs(row.createdAt)];
      if (row.disabledBy === RESERVED_BY || erased.held.has(who(name, made))) continue;
      // The later of the two: one of them may know only an erasure from before the account was brought back.
      const when = Math.max(erased.at.get(name) ?? 0, how.listed(name, made) ?? 0);
      if (when < made || when < how.madeAt || when === 0) continue;
      if (how.bringBack) { broughtBack.push(name); continue; }
      await db.update(owners(db), { name: row.name }, { roles: empty('roles', cols), disabledAt: at, disabledBy: RESERVED_BY });
      const tags = empty('tags', await db.columns(memory(db)));
      const key = `${PENDING}${name}`;
      await db.remove(memory(db), { ownerGaii: system, key });
      await addRecord(db, {
        key, ownerGaii: system, visibility: 'private', tags, version: 1, createdAt: at, updatedAt: at,
        value: JSON.stringify({ name, agents: [], pseudonym: '', steps: [RESTORED_ERASURE_STEP], at }),
      });
      again++;
    }
    await carryRecords(db, nodeId, erased, new Set(broughtBack));
    if (again) logger.warn('restore: accounts of the backup were erased after it was made, so they open nothing, and the next start erases them again', { accounts: again });
    if (broughtBack.length) logger.warn('restore: accounts that were erased after the backup came back, as the command asked', { accounts: broughtBack.length });
    return { again, broughtBack };
  });
}
