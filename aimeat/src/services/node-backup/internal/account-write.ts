/**
 * @file src/services/node-backup/internal/account-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes the chosen pieces of one account back (account-walk.ts says what there is to choose).
 *
 *   A MISSING PIECE is added as the backup has it, its earlier versions and its times with it, and only where
 *   nothing is. A record that is still in the bin is taken out of the bin instead: that is the newer content.
 *
 *   A CHANGED PIECE is replaced only when the operator chose it by its id, and only while it is what the
 *   comparison read. A record's present content stays as an earlier version of it, and a workspace row's as a
 *   revision. A file and an app's row have no earlier versions: their present content is gone.
 *
 *   A LIVING DOCUMENT comes back paused, because its next pulse would spend the person's money and write in
 *   their name. One that is replaced keeps the status it has now.
 *
 *   THE ACCOUNT IS HELD in the same transaction as each write (storage/backup/account-present.ts, and
 *   services/account/late-write.ts for a write through the storage), so an account that is erased while this
 *   runs gets nothing afterwards. A file's bytes may go to a file store, which no transaction holds: the
 *   account is asked after it, and the file is removed again when the account is gone.
 * @structure NotAdded · writePiece(ctx, b, account, piece) · registerLost(ctx, b, account, at)
 * @usage const why = await writePiece(ctx, b, account, piece); if (why) notAdded.push({ ...piece, reason: why });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { randomUUID } from 'node:crypto';
import { tableOf } from '../../../storage/backup/account-tables.js';
import { keyOf, type Cells } from '../../../storage/backup/account-stage.js';
import type { NewRow } from '../../../storage/backup/account-present.js';
import { whenMs } from '../../../storage/backup/ended-rights.js';
import type { MemoryRecord, StorageFileRecord } from '../../../storage/interface.js';
import { AccountGoneError, type AccountsNow } from '../../account/late-write.js';
import { memoryRestored } from '../../memory/removal-hooks.js';
import { workspaceRegistrations, type WorkspaceRegistryEntry } from '../../place/meta-read.js';
import { organismNamespace } from '../../place/own-namespace.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { afterDocumentKeyBack } from '../../workspace/records-delete-op.js';
import { logger } from '../../../utils/logger.js';
import type { Ctx, OpenedBackup } from './account-read.js';
import { isLivingConfigKey, readersNow } from './account-scope.js';
import { appIsHere, newRow, pausedLiving, type Piece } from './account-walk.js';

/** taken: another thing has its number or its name now. moved_on: it changed after the comparison. app_not_here: its app did not come back. holder_gone: the agent is removed. */
export type NotAddedReason = 'taken' | 'moved_on' | 'app_not_here' | 'holder_gone';

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** What the account a write is for is held by: the account itself, unless the row is an agent's. */
const holderOf = (b: OpenedBackup, identity: string) => ({ owner: b.scope.who.owner, made: b.made, identity });

/** A rule of the database other than "it is there already" refused the row. */
const isConstraint = (err: unknown): boolean => /^(23|SQLITE_CONSTRAINT)/.test(String((err as { code?: unknown } | null)?.code ?? ''));

/** Null when the account is gone: that ends the whole restore. */
async function add(b: OpenedBackup, identity: string, rows: NewRow[], must = rows.length): Promise<boolean[] | 'holder_gone' | 'taken'> {
  try {
    const added = await b.db.add(rows, holderOf(b, identity), must);
    if (added) return added;
  } catch (err) {
    if (!isConstraint(err)) throw err;
    logger.warn('account restore: the database refused a row', { table: rows[0]?.t.id, error: String(err) });
    return 'taken';
  }
  if (await b.db.made(b.scope.who.owner) !== b.made) throw new AccountGoneError();
  return 'holder_gone';
}

/** The column of an app's row that says no operator hides it, in the form of each database. */
const SHOWN: Cells = { operatorHiddenBy: null, operatorHiddenAt: null, operatorHideReason: null };

/** Take a record out of the bin. A living document is paused in the same write. */
async function outOfBin(ctx: Ctx, account: AccountsNow, holder: string, key: string): Promise<boolean> {
  const { storage } = ctx;
  return account.write(async () => {
    if (!await storage.restoreMemory(holder, key)) return false;
    const rec = isLivingConfigKey(key) ? await storage.getMemory(holder, key) : null;
    const value = rec && pausedLiving(rec.value);
    if (value) await storage.setMemoryIfVersion({ ...rec, value, version: rec.version + 1, updatedAt: new Date().toISOString() }, rec.version);
    return true;
  });
}

async function addMissing(ctx: Ctx, b: OpenedBackup, account: AccountsNow, p: Piece): Promise<NotAddedReason | null> {
  const { storage, config } = ctx;
  if (p.table === 'app') {
    // The app's id is what its space and its grants are addressed by, so it is written with the app.
    const ids = b.stage.unit('identity', keyOf({ ownerGhii: p.row.cells.ownerGaii, filename: p.row.cells.filename }, tableOf('identity').unit));
    const drafts = b.stage.unit('draft', p.row.unit);
    const versions = p.rows.map(r => newRow(b, 'app', r));
    if (p.shown) for (const v of versions) Object.assign(v.cells, SHOWN, { operatorHidden: b.db.side ? 0 : 'false' });
    const out = await add(b, p.holder, [...versions, ...ids.map(r => newRow(b, 'identity', r)), ...drafts.map(r => newRow(b, 'draft', r))], p.rows.length);
    return typeof out === 'string' ? out : out.slice(0, p.rows.length).every(Boolean) ? null : 'taken';
  }
  if (p.table === 'memory') {
    const key = text(p.row.cells.key);
    if (p.now?.cells.deletedAt) {
      if (!await outOfBin(ctx, account, p.holder, key)) return 'moved_on';
    } else {
      const out = await add(b, p.holder, [newRow(b, 'memory', p.row), ...b.stage.unit('history', p.row.unit).map(r => newRow(b, 'history', r))], 1);
      if (typeof out === 'string') return out;
      if (!out[0]) return 'taken';
    }
    memoryRestored({ storage, config }, p.holder, key);
    // A deleted workspace comes back with its own list of sections.
    if (!p.lost) await afterDocumentKeyBack(ctx, { principal: b.scope.who.ghii, owner: b.scope.who.owner, roles: ['owner'] }, key);
    return null;
  }
  const out = await add(b, p.holder, p.rows.map(r => newRow(b, p.table, r)));
  return typeof out === 'string' ? out : out.every(Boolean) ? null : 'taken';
}

/** The file as the backup has it, over what is there or as a new one. */
async function writeFile(ctx: Ctx, b: OpenedBackup, p: Piece): Promise<NotAddedReason | null> {
  const { storage } = ctx;
  const t = tableOf('file');
  const c = p.row.cells;
  const key = text(c.key);
  const identity = p.holder;
  // Asked again right before the write: this one is not guarded by the database.
  const there = (await b.db.look(t, t.key[b.db.side], [p.row.key], { content: t.content, extra: ['rowVersion'] })).get(p.row.key) ?? null;
  if ((there?.state ?? null) !== (p.now?.state ?? null) || (there?.cells.rowVersion ?? null) !== (p.now?.cells.rowVersion ?? null)) return 'moved_on';
  if (identity.includes('#') && !await storage.getAgent(identity)) return 'holder_gone';
  const ref = text(c.blobRef);
  const data = ref ? b.storedFile(ref) : b.stage.bytes(p.row.at);
  if (data === null) return 'moved_on';
  const present = there ? await storage.getStorageFileMeta(identity, key) : null;
  // SQLite keeps the tags as a JSON list, PostgreSQL as an array of its own form.
  const tags = text(c.tags).startsWith('[') ? JSON.parse(text(c.tags)) as string[] : pgList(text(c.tags));
  const back = readersNow(b.scope, text(c.visibility), text(c.workspaceRef));
  const file: StorageFileRecord = {
    key, ownerGaii: identity, mimeType: text(c.mimeType), size: data.length, data,
    // The time of this content: a file in a store is compared by it (account-walk.ts), and the next look would find a change otherwise.
    createdAt: new Date(whenMs(text(c.createdAt))).toISOString(),
    // Who may read it stays as it is now. A file that was gone comes back as it was, for the places the person still has.
    visibility: present?.visibility ?? back.visibility as StorageFileRecord['visibility'],
    groupId: present ? present.groupId : text(c.groupId) || undefined,
    workspaceRef: present ? present.workspaceRef : back.workspaceRef ?? undefined,
    tags: present?.tags ?? tags, federate: present?.federate ?? ['1', 't', 'true'].includes(text(c.federate)),
    aiProvenanceId: text(c.aiProvenanceId) || undefined,
  };
  await storage.createStorageFile(file);
  if (await b.db.made(b.scope.who.owner) !== b.made) {
    await storage.deleteStorageFile(identity, key);
    throw new AccountGoneError();
  }
  return null;
}

/** PostgreSQL writes a list of text as {a,"b c"}. */
function pgList(v: string): string[] {
  if (!/^\{.+\}$/s.test(v)) return [];
  return [...v.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(m => (m[1] === undefined ? m[2] : m[1].replace(/\\(.)/g, '$1')));
}

async function replaceChanged(ctx: Ctx, b: OpenedBackup, account: AccountsNow, p: Piece): Promise<NotAddedReason | null> {
  const { storage } = ctx;
  const t = tableOf(p.table);
  const now = new Date().toISOString();
  if (p.table === 'memory') {
    const key = text(p.row.cells.key);
    const there = (await b.db.look(t, t.key[b.db.side], [p.row.key], { content: t.content, extra: ['value', 'version', 'updatedAt', 'deletedAt'] })).get(p.row.key);
    if (!there || there.cells.deletedAt || there.state !== p.now!.state) return 'moved_on';
    const present = await storage.getMemory(p.holder, key);
    if (!present || present.version !== Number(there.cells.version)) return 'moved_on';
    // The present content is kept as an earlier version, also for a record that keeps none by itself.
    const history = tableOf('history');
    const kept: Cells = { ownerGaii: p.holder, key, version: there.cells.version, value: there.cells.value, recordedAt: there.cells.updatedAt };
    if (!present.trackable) {
      const out = await add(b, p.holder, [{ t: history, cells: kept, bytes: null }]);
      if (typeof out === 'string') return out === 'taken' ? 'moved_on' : out;
    }
    const back = JSON.parse(text(p.row.cells.value)) as unknown;
    const status = isLivingConfigKey(key) && pausedLiving(back) ? (present.value as { status?: unknown } | null)?.status : undefined;
    const next: MemoryRecord = { ...present, value: status ? { ...(back as object), status } : back, updatedAt: now, aiProvenanceId: text(p.row.cells.aiProvenanceId) || undefined };
    return await account.write(() => storage.setMemoryIfVersion(next, present.version)) ? null : 'moved_on';
  }
  const c = p.row.cells;
  const set: Cells = { body: c.body, k1: c.k1, k2: c.k2, k3: c.k3, rank: c.rank, occurredAt: c.occurredAt, updatedAt: now, bytes: c.bytes };
  if (p.table === 'workspace_row') {
    delete set.rank;
    const row = await storage.getWorkspaceRow(text(c.organismId), text(c.wsId), text(c.namespace), text(c.rowId));
    if (!row) return 'moved_on';
    await account.write(() => storage.appendWorkspaceRowRevisions([{
      ...row, revisionId: randomUUID(), updatedBy: row.updatedBy ?? row.createdBy, replacedAt: now, replacedBy: b.scope.who.ghii,
    }]));
    set.updatedBy = c.updatedBy ?? c.createdBy;
  }
  const done = await b.db.replace(t, p.row.key, set, 'updatedAt', p.now!.cells.updatedAt, holderOf(b, b.scope.who.ghii));
  if (done === null) throw new AccountGoneError();
  return done ? null : 'moved_on';
}

/** Write one piece. Answers why it was not written, or null when it was. Throws AccountGoneError when the account is gone. */
export async function writePiece(ctx: Ctx, b: OpenedBackup, account: AccountsNow, p: Piece): Promise<NotAddedReason | null> {
  if (p.holder.startsWith('app:') && !await appIsHere(b, p.holder.slice(4).replace(/~draft$/, ''))) return 'app_not_here';
  if (p.withApp && !await ctx.storage.getApp(b.scope.who.ghii, p.withApp)) return 'app_not_here';
  // The memberships and the workspaces were read when the work began, and a large backup takes minutes.
  const [, organism, ws] = p.table === 'workspace_row' ? ['', text(p.row.cells.organismId), text(p.row.cells.wsId)]
    : /^organism\.([^.]+)\.(?:w\.([^.]+)\.)?/.exec(text(p.row.cells.key)) ?? [];
  if (organism && (await ctx.storage.getMembership(organism, b.scope.who.owner))?.status !== 'active') return 'moved_on';
  if (organism && ws && !p.lost && !(await workspaceRegistrations(ctx.storage, organism, { nodeId: ctx.config.nodeId })).has(ws)) return 'moved_on';
  if (p.table === 'file') return writeFile(ctx, b, p);
  return p.state === 'missing' ? addMissing(ctx, b, account, p) : replaceChanged(ctx, b, account, p);
}

/** Put a workspace whose records came back on its organism's list again. */
export async function registerLost(ctx: Ctx, b: OpenedBackup, account: AccountsNow, at: string): Promise<void> {
  const entry = b.scope.lost.get(at);
  if (!entry) return;
  const org = at.slice(0, at.indexOf('/'));
  await account.write(() => updateRecord(ctx.storage, organismNamespace(org), `organism.${org}.meta.workspaces`,
    (v) => { const list = (v as { workspaces?: WorkspaceRegistryEntry[] } | undefined)?.workspaces; return { workspaces: Array.isArray(list) ? list : [] }; },
    (cur) => (cur.workspaces.some(w => w.id === entry.id) ? UNCHANGED : { workspaces: [...cur.workspaces, entry] }),
    { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' }));
}
