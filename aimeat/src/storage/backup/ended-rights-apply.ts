/**
 * @file src/storage/backup/ended-rights-apply.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Carries every ended right of the replaced database into the restored one. A backup holds
 *   its credentials as they were: without this, a password that was changed because it leaked, a session
 *   that was signed out and an agent that was removed would all work again after a restore.
 *
 *   WHOM THE REPLACED DATABASE SPEAKS ABOUT. An account both have: the same name and the same creation
 *   time. For it, a right that is ended there, or that is in the backup and no longer there, is ended
 *   after the restore too, and where a value differs the replaced database's is the one in force. The
 *   data comes back in every case. An account it does not have is as the backup holds it.
 *
 *   THE SAME NAME, ANOTHER ACCOUNT (one erased and its name taken again). A token of the present holder
 *   carries the name only, so it would act for the earlier holder once that account is back. Its sessions
 *   go in as revoked, and a token of an agent of that name made before the restore stops working. That
 *   reaches every agent of the name, the earlier holder's too: a signed token without a session leaves no
 *   row, so nothing here says which agents the present holder had. What is stored and looked up by its
 *   hash (a refresh token, a personal access token) needs no cut: the present holder's is not in the backup.
 *
 *   A MOVE TO A NEW MACHINE looks the same: whoever sets it up makes an account first, often with the old
 *   name. Its tokens were signed with the new machine's own node key, and after the restore the server
 *   signs and verifies with the backup's, so they open nothing. There is no cut, and the agents of the
 *   account stay connected (`signedElsewhere`).
 *
 *   WHAT THE REPLACED DATABASE NEVER HELD. When an earlier restore took the server back in time, or the
 *   backup comes from another machine that went on by itself, a right made after the two parted is
 *   missing in the replaced database because it never came there. It is not ended by that. `RestoreHistory`
 *   says when they parted (services/node-backup/internal/history.ts). The other way round it is the same: what the
 *   replaced database holds from before that moment and the backup lacks was removed on the backup's side.
 *
 *   WHICH SIDE IS NEWER (`Newer`). The replaced database, when it lived on from the backup, and also when
 *   the backup is an earlier state of this server: the copy a restore made of what it replaced. There, what
 *   only the restores since changed is the copy's again (restore-left.ts). For a backup of another server
 *   the dates of the rows say it. When nothing does, the narrower permission, switch and stop count, and
 *   the log says so.
 *
 *   A SECRET THAT WOULD OPEN WITH NOTHING. A present value that opens with no key the server has after the
 *   restore is not carried when the backup's opens: the backup's stays with what describes it (`sealed` in
 *   ended-rights.ts), and the log counts them.
 * @structure RestoreHistory · SAME_HISTORY · PresentRights · readPresentRights · applyPresentRights
 * @usage
 *   const present = await readPresentRights(db, nodeId);           // before the tables are dropped
 *   await applyPresentRights(db, nodeId, present, SAME_HISTORY);   // after the backup's rows are in
 * @version-history
 *   v1.3.0 — 2026-12-26 — Going back to an earlier state of this server, what the backup's side removed, and what
 *     this restore left different (security review portion 61b).
 *   v1.2.0 — 2026-12-26 — A move to a new machine keeps the agents' connections of an account whose name is taken there.
 *   v1.1.0 — 2026-12-26 — A present secret that the restored keys do not open gives way to the backup's.
 *   v1.0.0 — 2026-12-25 — Initial: a restore keeps every ended right ended.
 */
import { generateKeyPair } from '../../auth/keypair.js';
import { localAccountName, runAsNode } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { isOn, NODE_ITSELF, RIGHTS, whenMs, type Opens, type Right, type RightContext } from './ended-rights.js';
import { beforeTheRestores, differs, digestOf, narrowerOf, noteCells, pick, type RestoreLeft } from './restore-left.js';
import type { RightsDb, Row, Value } from './rights-db.js';

/** What the replaced database and the backup have in common, times in milliseconds. */
export interface RestoreHistory {
  /** When the backup was made. */
  madeAt: number;
  /** The two were one database up to here. Infinity: the backup is of the replaced database itself. */
  commonUntil: number;
  /** What the restores behind the replaced database left different. */
  left?: RestoreLeft;
  /** The backup is an earlier state of this server, from before those restores. */
  earlierHere?: boolean;
  /** Nothing says which of the two is the newer one. */
  unknown?: boolean;
}
export const SAME_HISTORY: RestoreHistory = { madeAt: 0, commonUntil: Infinity };

export interface PresentRights {
  /** Account name to creation time. */
  accounts: Map<string, number>;
  /** Per right (PostgreSQL table name): its rows by key. A table that is not there has no entry. */
  rows: Map<string, Map<string, Row>>;
  /** The public half of the key the server signs its tokens with, null when the database holds none. */
  nodeKey: string | null;
}

/** A start signs with the key in the database before any key file (auth/node-keys.ts). */
async function nodeKeyOf(db: RightsDb): Promise<string | null> {
  const table = ['NodeKey', 'node_key'][db.side];
  if (!(await db.columns(table)).has('publicKey')) return null;
  const [row] = await db.rows(table, ['publicKey']);
  return row?.publicKey ? String(row.publicKey) : null;
}

const keyOf = (right: Right, row: Row): string => JSON.stringify(right.key.map(k => String(row[k])));

/**
 * The accounts of a database. A name that an erasure reserves (`disabledBy` 'erasure') is no account: a restore
 * before this one can have left it with the erased account's own time, and its closing is not to go onto the
 * account this restore brings back (erased-accounts.ts decides about those).
 */
async function accountsOf(db: RightsDb): Promise<Map<string, number>> {
  const cols = await db.columns(['Owner', 'owners'][db.side]);
  if (!cols.has('name') || !cols.has('createdAt')) return new Map();
  const by = cols.has('disabledBy') ? ['disabledBy'] : [];
  const rows = await db.rows(['Owner', 'owners'][db.side], ['name', 'createdAt', ...by]);
  return new Map(rows.filter(r => r.disabledBy !== 'erasure').map(r => [localAccountName(String(r.name)), whenMs(r.createdAt)]));
}

/** The columns a right is judged by. */
function judgedBy(right: Right): string[] {
  // `over` reads the marks of ends beside the columns it writes; asking for these few too is cheaper than naming them twice.
  const marks = ['status', 'state', 'revoked', 'disabledAt', 'usedAt', 'enabled', 'deletedAt', 'epoch', 'record', 'createdAt'];
  return [...new Set([...right.key, ...right.accountColumns ?? [], ...right.through ? [right.through.column] : [], ...right.born ? [right.born] : [], ...right.end ?? [], ...right.now ?? [], ...right.since ?? [], ...marks])];
}

/** The columns to read, as far as the table has them. */
const wanted = (right: Right, has: Map<string, unknown>): string[] => (right.add ? [...has.keys()] : judgedBy(right).filter(c => has.has(c)));

/** Read before the present tables go away. */
export function readPresentRights(db: RightsDb, nodeId: string): Promise<PresentRights> {
  return runAsNode(nodeId, async () => {
    const accounts = await accountsOf(db);
    const rows = new Map<string, Map<string, Row>>();
    for (const right of RIGHTS) {
      const table = right.tables[db.side];
      const cols = await db.columns(table);
      if (!right.key.every(k => cols.has(k))) continue;
      rows.set(right.tables[0], new Map((await db.rows(table, wanted(right, cols), right.where)).map(r => [keyOf(right, r), r])));
    }
    return { accounts, rows, nodeKey: await nodeKeyOf(db) };
  });
}

/** same: both databases hold the account. other: the name is another account now. unknown: only the backup has it. */
type Holder = 'same' | 'other' | 'unknown';

/** Whose value of a right is the later one: the replaced database's, the one the dates name, or nobody can say. */
type Newer = 'present' | 'dates' | 'unknown';

/**
 * Write into the restored database what ended since the backup. Answers what the restore leaves different
 * from the replaced database, null when the two share no account. `opens` says which sealed values open.
 */
export function applyPresentRights(db: RightsDb, nodeId: string, present: PresentRights, history: RestoreHistory, opens?: Opens): Promise<RestoreLeft | null> {
  return runAsNode(nodeId, async () => {
    const restored = await accountsOf(db);
    const at = new Date().toISOString();
    const c: RightContext = { db, at, deadKey: async () => (await generateKeyPair()).publicKey };
    const holderOf = (name: string | null): Holder => {
      const account = name === NODE_ITSELF ? null : localAccountName(name);
      // The server's own, and a visitor's from another server: the replaced database speaks when it is of this server at all.
      if (account === null || account.includes('@')) return [...present.accounts].some(([n, made]) => restored.get(n) === made) ? 'same' : 'unknown';
      const [here, there] = [present.accounts.get(account), restored.get(account)];
      if (here === undefined || there === undefined) return 'unknown';
      return here === there ? 'same' : 'other';
    };
    const memo = new Map<string | null, Holder>();
    const holder = (name: string | null): Holder => {
      const known = memo.get(name) ?? holderOf(name);
      memo.set(name, known);
      return known;
    };
    const past = history.earlierHere ? history.left : undefined;
    const newer: Newer = past || history.madeAt <= history.commonUntil ? 'present' : history.unknown ? 'unknown' : 'dates';
    const back = new Set(past?.brought);
    const newerOf = (name: string | null): Newer => (back.size && name !== NODE_ITSELF && back.has(digestOf(localAccountName(name))) ? 'unknown' : newer);
    const before = new Set(history.left?.brought);
    const brought = [...restored.keys()].filter(name => holder(name) !== 'same' || before.has(digestOf(name))).map(name => digestOf(name));
    const state: State = { c, present, history, past, newer, newerOf, holder, holders: new Map(), changed: 0, narrowed: 0, opens, lost: {}, left: { brought, taken: {}, cells: {} } };
    for (const right of RIGHTS) await carry(right, state);
    const lost = Object.values(state.lost).reduce((sum, count) => sum + count, 0);
    if (lost) logger.warn('restore: present secrets are sealed with a data key the server does not have after this restore, so the backup\'s are in their place', { rows: lost, kinds: state.lost });
    if (state.narrowed) logger.warn('restore: nothing says whether the backup or the replaced database holds the newer permissions, so the narrower of the two is in force', { rows: state.narrowed });
    await endEarlierHolders(state);
    if (state.changed) logger.info('restore: rights that ended after the backup was made stay ended', { changed: state.changed });
    return holder(NODE_ITSELF) === 'same' ? state.left : null;
  });
}

interface State {
  c: RightContext;
  present: PresentRights;
  history: RestoreHistory;
  /** The backup is an earlier state of this server, and this is what the restores since left different. */
  past?: RestoreLeft;
  newer: Newer;
  /** The same for the rights of one account: one that only came back with a backup may be the older one. */
  newerOf(name: string | null): Newer;
  holder(name: string | null): Holder;
  /** Per right: whose each row of the backup is, for a right that belongs to another one's row. */
  holders: Map<string, Map<string, Holder>>;
  changed: number;
  /** Rows where the narrower of two values was taken. */
  narrowed: number;
  opens?: Opens;
  /** Per right: rows where the backup's sealed values stand in place of present ones that open with nothing. */
  lost: Record<string, number>;
  /** What this restore leaves different. */
  left: RestoreLeft;
}

const only = (row: Row, cols: Map<string, unknown>): Row => Object.fromEntries(Object.entries(row).filter(([k]) => cols.has(k)));

/** Take the sealed values out of `set` when no key opens them after the restore and the backup's open and may stand in their place. */
function leaveLostSecrets(right: Right, backup: Row, present: Row, set: Row, s: State): void {
  const { sealed } = right;
  if (!sealed || !s.opens) return;
  const [table, opens] = [right.tables[0], s.opens];
  const openIn = (row: Row, column: string) => typeof row[column] !== 'string' || opens(row[column], { table, column, row });
  const lost = sealed.secrets.some(column => column in set && differs(backup[column], present[column]) && !openIn(present, column));
  if (!lost || !sealed.secrets.every(column => openIn(backup, column)) || !(sealed.fits?.(backup, present) ?? true)) return;
  for (const column of [...sealed.secrets, ...sealed.with ?? []]) delete set[column];
  s.lost[table] = (s.lost[table] ?? 0) + 1;
}

async function carry(right: Right, s: State): Promise<void> {
  const { db } = s.c;
  const table = right.tables[db.side];
  const cols = await db.columns(table);
  const [name] = right.tables;
  const found = s.present.rows.get(name);
  if (!found) return;
  if (!right.key.every(k => cols.has(k))) { noteTaken(right, found, new Set(), s); return; }
  const rows = await db.rows(table, wanted(right, cols), right.where);
  const inBackup = new Map(rows.map(row => [keyOf(right, row), { ...row }]));
  const cells = s.past?.cells[name] ?? {};
  // As if the restores since had not been, where the backup is an earlier state of this server.
  const here = new Map([...found].map(([id, row]) => [id, beforeTheRestores(right, inBackup.get(id) ?? {}, row, cells[digestOf(id)])]));
  const holders = new Map<string, Holder>();
  s.holders.set(right.tables[0], holders);
  const parents = right.through ? s.holders.get(right.through.table) : undefined;
  const holderOfRow = (r: Row): Holder => (right.through ? parents?.get(JSON.stringify([String(r[right.through.column])])) ?? 'unknown' : s.holder(right.account(r)));
  if (right.tables[0] === 'Ghii') await freeAddresses(right, table, rows, here, holderOfRow, s);

  const stays = new Set<string>();
  const operators = name === 'Owner' ? rows.filter(isOperator).map(row => ({ row, roles: row.roles })) : [];
  const stands = (account: string) => s.holder(account) === 'same';
  for (const row of rows) {
    const id = keyOf(right, row);
    stays.add(id);
    const whose = holderOfRow(row);
    holders.set(id, whose);
    const now = here.get(id);
    const over = now !== undefined && (right.over?.(now, stands) ?? false);
    if (whose !== 'same' && !(over && right.anyAccount)) continue;
    let set: Row = {};
    if (now) {
      const newer = s.newerOf(right.account(row));
      const inForce = newer === 'present' || (right.since ?? []).some(k => whenMs(now[k]) > s.history.madeAt);
      const narrower = !inForce && newer === 'unknown' ? narrowerOf(right.narrower ?? {}, row, now) : {};
      if (Object.keys(narrower).length) s.narrowed++;
      set = { ...(inForce ? pick(now, right.now ?? []) : narrower), ...(over ? pick(now, right.end ?? []) : {}) };
      if (inForce) right.change?.(row, now, set);
      leaveLostSecrets(right, row, now, set, s);
    } else if (right.gone !== 'keep' && heldOnce(right, row, id, s)) {
      if (right.gone === 'delete') { await db.remove(table, pick(row, right.key)); stays.delete(id); s.changed++; continue; }
      set = await right.gone(row, s.c);
    }
    set = Object.fromEntries(Object.entries(only(set, cols)).filter(([k, v]) => differs(row[k], v)));
    if (Object.keys(set).length === 0) continue;
    await db.update(table, pick(row, right.key), set);
    Object.assign(row, set);
    s.changed++;
  }
  if (operators.length) await keepAnOperator(table, rows, operators, right, s);
  for (const row of rows) {
    const id = keyOf(right, row);
    if (!stays.has(id) || holders.get(id) !== 'same') continue;
    const mark = digestOf(id);
    const noted = noteCells(judgedBy(right).filter(k => !right.key.includes(k)), inBackup.get(id)!, row, found.get(id), s.history.left?.cells[name]?.[mark]);
    if (noted) (s.left.cells[name] ??= {})[mark] = noted;
  }
  if (right.add) {
    for (const [id, row] of here) {
      if (inBackup.has(id) || s.holder(right.account(row)) !== 'same' || !right.add(row, s.c)) continue;
      if (!endedThere(right, row, s)) { await addRow(table, row, s); stays.add(id); }
      // A right without a row counts as one in force where `gone` writes an end, so its end goes in.
      else if (typeof right.gone === 'function') await addRow(table, { ...row, ...await right.gone(row, s.c) }, s);
    }
  }
  noteTaken(right, found, stays, s);
}

/** Rows that were here and are not any more, by this restore or by one before it. */
function noteTaken(right: Right, found: Map<string, Row>, stays: Set<string>, s: State): void {
  if (right.gone === 'keep') return;
  const [name] = right.tables;
  const taken = new Set([...found].filter(([id, row]) => !stays.has(id) && (right.through || s.holder(right.account(row)) !== 'unknown')).map(([id]) => digestOf(id)));
  const earlier = s.history.left?.taken[name] ?? [];
  if (earlier.length) {
    const there = new Set([...stays].map(id => digestOf(id)));
    for (const id of earlier) if (!there.has(id)) taken.add(id);
  }
  if (taken.size) s.left.taken[name] = [...taken];
}

/** A right missing in the replaced database was ended there only when that database once held it. */
function heldOnce(right: Right, row: Row, id: string, s: State): boolean {
  if (s.past && s.newerOf(right.account(row)) === 'present') return !s.past.taken[right.tables[0]]?.includes(digestOf(id));
  if (s.history.commonUntil === Infinity || !right.born) return true;
  return !(whenMs(row[right.born]) > s.history.commonUntil);
}

/** The backup's side held this right and holds it no more, so it was ended there. The other direction of heldOnce. */
function endedThere(right: Right, row: Row, s: State): boolean {
  return s.newerOf(right.account(row)) !== 'present' && right.born !== undefined && whenMs(row[right.born]) <= s.history.commonUntil;
}

/** Add a row of the replaced database, unless the backup's table asks for a value that database did not have. */
async function addRow(table: string, row: Row, s: State): Promise<void> {
  const cols = await s.c.db.columns(table);
  const missing = [...cols].filter(([k, d]) => d.required && (row[k] === undefined || row[k] === null));
  if (missing.length) { logger.warn('restore: a row of the replaced database does not fit the backup\'s table and was left out', { table, columns: missing.map(([k]) => k) }); return; }
  await s.c.db.insert(table, only(row, cols));
  s.changed++;
}

/**
 * One address belongs to one account. An address the backup gives to somebody else than the replaced
 * database does goes to the account that has it now, so it is taken off the other one first.
 */
async function freeAddresses(right: Right, table: string, rows: Row[], here: Map<string, Row>, holderOfRow: (r: Row) => Holder, s: State): Promise<void> {
  if (s.newer !== 'present') return;
  const cols = await s.c.db.columns(table);
  if (!cols.has('emailHash')) return;
  const now = new Map<Value, string>();
  for (const row of rows) {
    const mine = here.get(keyOf(right, row));
    if (mine?.emailHash && holderOfRow(row) === 'same') now.set(mine.emailHash, keyOf(right, row));
  }
  for (const row of rows) {
    const taken = row.emailHash ? now.get(row.emailHash) : undefined;
    if (taken === undefined || taken === keyOf(right, row)) continue;
    const off = only({ emailHash: null, emailVerifiedAt: null }, cols);
    await s.c.db.update(table, pick(row, right.key), off);
    Object.assign(row, off);
    s.changed++;
  }
}

const isOperator = (r: Row): boolean => /(^|[^\w-])operator($|[^\w-])/.test(String(r.roles ?? '')) && (r.disabledAt === null || r.disabledAt === undefined);

/** An operator role that was taken away stays away, unless nobody would be left to run the server. */
async function keepAnOperator(table: string, rows: Row[], inBackup: Array<{ row: Row; roles: Value }>, right: Right, s: State): Promise<void> {
  if (rows.some(isOperator)) return;
  for (const { row, roles } of inBackup) {
    if (!isOperator({ ...row, roles })) continue;
    await s.c.db.update(table, pick(row, right.key), { roles });
    row.roles = roles;
    logger.warn('restore: nobody who runs the server now is in the backup, so an account that was an operator in it is one again', { owner: String(row.name) });
  }
}

/**
 * No token of the replaced database verifies after the restore: it signed with another node key than the
 * backup's. A key that is not known counts as the same one. So does another key on a server that shares an
 * account with the backup: its key was replaced, and the restore puts back the one it signed with before.
 */
async function signedElsewhere(s: State): Promise<boolean> {
  const restored = await nodeKeyOf(s.c.db);
  return s.present.nodeKey !== null && restored !== null && s.present.nodeKey !== restored && s.holder(NODE_ITSELF) !== 'same';
}

/** The name is another account now: what the present holder has out there must not open the earlier holder's data. */
async function endEarlierHolders(s: State): Promise<void> {
  if (await signedElsewhere(s)) return;
  const { db, at } = s.c;
  const agents = ['Agent', 'agents'][db.side];
  if ((await db.columns(agents)).has('credentialsValidAfter')) {
    for (const row of await db.rows(agents, ['gaii', 'owner'])) {
      if (s.holder(String(row.owner)) !== 'other') continue;
      await db.update(agents, { gaii: row.gaii }, { credentialsValidAfter: at });
      s.changed++;
    }
  }
  for (const row of s.present.rows.get('Session')?.values() ?? []) {
    if (s.holder(String(row.owner)) !== 'other' || !(whenMs(row.expiresAt) > Date.parse(at)) && !isOn(row.revoked)) continue;
    await addRow(['Session', 'sessions'][db.side], { ...row, revoked: db.flag(true) }, s);
  }
}
