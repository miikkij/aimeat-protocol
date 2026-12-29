/**
 * @file src/services/node-backup/internal/account-walk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Goes through one account's content in a backup and says of each piece whether it is on the
 *   server now, gone, or different. The comparison lists what this yields and the restore writes it, so
 *   what the operator saw and what is written follow one rule.
 *
 *   A PIECE is what is restored together: a record with its earlier versions, an app with all its versions,
 *   a file, a row. An ITEM is what the operator chooses: mostly one piece, but one conversation holds all its
 *   messages and a deleted workspace everything in it.
 *
 *   AN ITEM'S ID is a digest. The id of a changed item takes in what is on the server at that moment, so an
 *   id chosen from an older comparison no longer matches a record that was written since.
 * @structure ItemState · Piece · LeftOut · pausedLiving(value) · newRow(b, table, row) · appIsHere(b, appId) · piecesOf(ctx, b, leftOut)
 * @usage for await (const piece of piecesOf(ctx, b, left)) list.add(piece);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { createHash } from 'node:crypto';
import { logger } from '../../../utils/logger.js';
import { ACCOUNT_TABLES, tableOf, type AccountTableId } from '../../../storage/backup/account-tables.js';
import { keyOf, type Cells, type StagedRow } from '../../../storage/backup/account-stage.js';
import { contentState, type NewRow, type PresentRow } from '../../../storage/backup/account-present.js';
import { whenMs } from '../../../storage/backup/ended-rights.js';
import { localAccountOf } from '../../../utils/gaii.js';
import type { WorkspaceRegistryEntry } from '../../place/meta-read.js';
import { organismNamespace } from '../../place/own-namespace.js';
import { appToolsKey } from '../../../models/app-tool-schemas.js';
import { appDataMapId } from '../../app-record/app-ref.js';
import { appDataMapKey } from '../../data-map-record/data-map-types.js';
import { isStaffAccount } from '../../moderation/staff.js';
import { decisionOnRecord } from '../../moderation/targets-of-record.js';
import { standingDecision } from '../../moderation/standing.js';
import { NODE_REPORTER } from '../../moderation/review.js';
import { legacyPacingWriteRefusal } from '../../morsel/legacy-pacing-write.js';
import { PORTFOLIO_HTML_KEY } from '../../portfolio-record/config.js';
import { isPipelineFileKey } from '../../stored-files/own-files.js';
import { targetsOfFile } from '../../stored-files/withheld-file.js';
import type { Ctx, OpenedBackup } from './account-read.js';
import { appAccessNow, isLivingConfigKey, isPriceOrAccess, placeOfRecord, placeOfWorkspace, readersNow, type ItemKind, type LeftOutReason } from './account-scope.js';

export type ItemState = 'missing' | 'changed';

export interface Piece {
  /** The item it belongs to. */
  id: string;
  kind: ItemKind;
  state: ItemState;
  /** Whose space it is in: the person, one of their agents, an app's space or an organism. */
  holder: string;
  /** What the person knows it by: a key, a file name, a number. */
  name: string;
  /** When the backup's copy was last written, when the row says it. */
  written_at: string | null;
  table: AccountTableId;
  row: StagedRow;
  /** Every row that is written together, `row` included. */
  rows: StagedRow[];
  /** What is there now. For a missing piece, a record that is in the bin. */
  now: PresentRow | null;
  /** The deleted workspace it belongs to, as `<organism>/<workspace>`. */
  lost?: string;
  /** The app that must be there again before it is written. */
  withApp?: string;
  /** An app the operator had hidden when the backup was made, and shows again since. */
  shown?: true;
}

/** What was not taken, by reason. */
export type LeftOut = Partial<Record<LeftOutReason, number>>;

const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const isoOf = (v: unknown): string | null => { const at = whenMs(v as string); return Number.isFinite(at) ? new Date(at).toISOString() : null; };

/** The value of a record, or undefined for one that is no JSON: the node could not read it back, so it is not restored. */
function parsed(key: string, v: unknown): unknown {
  try { return JSON.parse(text(v)) as unknown; } catch (err) {
    logger.warn('account restore: a record in the backup cannot be read', { key, error: String(err) });
    return undefined;
  }
}

/** What the node decided against content holds here also where moderation.binding_decisions is off: this is the operator's own act, not the person's. */
const decisions = (ctx: Ctx) => ({ ...ctx.config, bindingDecisions: true });

/** The value of a living document that comes back: paused, so that the person starts it and no pulse does. Null for any other value. */
export function pausedLiving(value: unknown): Record<string, unknown> | null {
  const v = value as { type?: unknown; status?: unknown } | null;
  if (typeof v !== 'object' || v?.type !== 'living-config') return null;
  return { ...v, status: { ...(typeof v.status === 'object' ? v.status : null), paused: true } };
}

/** A row with its bytes, ready to be written. */
export function newRow(b: OpenedBackup, id: AccountTableId, row: StagedRow): NewRow {
  const t = tableOf(id);
  const cells: Cells = { ...row.cells };
  for (const c of t.empty ?? []) if (c in cells) cells[c] = null;
  // A message that waited to be sent is a copy now: the delivery round (message-delivery/delivery.ts) must not send it.
  if (id === 'message' && cells.direction === 'outbound' && (cells.status === 'queued' || cells.status === 'failed')) Object.assign(cells, { status: 'undeliverable', error: 'restored_from_backup' });
  if (id === 'app' && cells.access) cells.access = appAccessNow(b.scope, text(cells.access));
  if (id === 'memory' && isLivingConfigKey(text(cells.key))) {
    const paused = pausedLiving(parsed(text(cells.key), cells.value));
    if (paused) cells.value = JSON.stringify(paused);
  }
  if (id === 'memory' && cells.visibility) Object.assign(cells, readersNow(b.scope, text(cells.visibility), text(cells.workspaceRef)));
  return { t, cells, bytes: t.bytes ? b.stage.bytes(row.at) ?? Buffer.alloc(0) : null };
}

/** Read which of the person's workspaces the backup has and the server does not, before anything of them is looked at. */
function findLostWorkspaces(b: OpenedBackup): void {
  const manifests = new Set<string>();
  const entries = new Map<string, WorkspaceRegistryEntry>();
  for (const part of b.stage.rows('memory')) {
    for (const r of part) {
      const key = text(r.cells.key);
      const manifest = /^organism\.([^.]+)\.w\.([^.]+)\.meta\.manifest$/.exec(key);
      if (manifest && !r.cells.deletedAt) manifests.add(`${manifest[1]}/${manifest[2]}`);
      const org = /^organism\.([^.]+)\.meta\.workspaces$/.exec(key)?.[1];
      const here = org ? b.scope.organisms.get(org) : undefined;
      if (!org || !here?.alone || r.cells.deletedAt) continue;
      const list = (parsed(key, r.cells.value) as { workspaces?: unknown } | null | undefined)?.workspaces;
      for (const e of Array.isArray(list) ? list as Array<WorkspaceRegistryEntry | null> : []) {
        if (typeof e?.id === 'string' && !here.workspaces.has(e.id)) entries.set(`${org}/${e.id}`, e);
      }
    }
  }
  // Without its manifest a workspace has no spaces, and its records would lie where no page shows them.
  for (const [at, e] of entries) if (manifests.has(at)) b.scope.lost.set(at, e);
}

const keysOf = (rows: readonly StagedRow[]) => rows.map(r => r.key);

/** The app of this id is the person's on the server now. */
export async function appIsHere(b: OpenedBackup, appId: string): Promise<boolean> {
  const t = tableOf('identity');
  const now = (await b.db.look(t, ['appId'], [JSON.stringify([appId])], { extra: ['ownerGhii'] })).values().next().value;
  return now?.cells.ownerGhii === b.scope.who.ghii;
}

/** The operator hid the app before the backup and withdrew that since. Without a record of a decision nobody knows it, and the app stays hidden. */
async function shownSince(ctx: Ctx, app: string, version: Cells): Promise<boolean> {
  if (!['1', 't', 'true'].includes(text(version.operatorHidden))) return false;
  const filedBy = `${NODE_REPORTER}@${ctx.config.nodeId}`;
  return (await ctx.storage.getFlagsByTarget('app', app)).some(f => f.flaggedBy === filedBy && f.status === 'dismissed' && whenMs(f.reviewedAt ?? null) >= whenMs(version.operatorHiddenAt));
}

/** The apps: which come back, and whose space (`app:<id>`) has a place to come back to. */
async function* apps(ctx: Ctx, b: OpenedBackup, left: Left, spaces: Map<string, 'here' | 'comes_back'>, settings: Map<string, string>): AsyncGenerator<Piece> {
  const identity = tableOf('identity');
  const app = tableOf('app');
  const idOf = new Map<string, StagedRow>();
  const blocked = new Set<string>();
  for (const part of b.stage.rows('identity')) {
    const byId = await b.db.look(identity, ['appId'], keysOf(part), { extra: ['ownerGhii'] });
    const byName = await b.db.look(identity, identity.unit, part.map(r => r.unit), { extra: ['appId'] });
    for (const r of part) {
      idOf.set(r.unit, r);
      const now = byId.get(r.key);
      const taken = byName.get(r.unit);
      if (now && now.cells.ownerGhii !== b.scope.who.ghii) blocked.add(r.unit);
      // The app was deleted and another one was made under its name.
      else if (!now && taken) blocked.add(r.unit);
      else if (now) spaces.set(text(r.cells.appId), 'here');
    }
  }
  const seen = new Set<string>();
  for (const part of b.stage.rows('app')) {
    const now = await b.db.look(app, app.unit, [...new Set(part.map(r => r.unit))], {});
    for (const r of part) {
      if (seen.has(r.unit)) continue;
      seen.add(r.unit);
      if (now.has(r.unit)) continue;
      const own = idOf.get(keyOf({ ownerGhii: r.cells.ownerGaii, filename: r.cells.filename }, identity.unit));
      const at = own?.unit ?? r.unit;
      const elsewhere = own && spaces.has(text(own.cells.appId))
        && !(await b.db.look(identity, identity.unit, [own.unit], {})).has(own.unit);
      // An app that was in somebody's custody then: who holds it is settled there, not here.
      if (blocked.has(at) || elsewhere || own?.cells.custody) { left('app_moved'); continue; }
      const name = text(r.cells.filename);
      if (await standingDecision(ctx.storage, decisions(ctx), 'app', `${text(r.cells.ownerName)}/${name}`)) { left('moderated'); continue; }
      const versions = b.stage.unit('app', r.unit);
      const last = versions.reduce((a, v) => (Number(v.cells.versionNumber) > Number(a.cells.versionNumber) ? v : a));
      const shown = await shownSince(ctx, `${text(r.cells.ownerName)}/${name}`, last.cells);
      if (own && !spaces.has(text(own.cells.appId))) spaces.set(text(own.cells.appId), 'comes_back');
      for (const key of [appToolsKey(name), appDataMapKey(appDataMapId(name))]) settings.set(key, name);
      yield {
        id: digest('app', r.unit), kind: 'app', state: 'missing', holder: text(r.cells.ownerGaii), name, written_at: isoOf(last.cells.createdAt),
        table: 'app', row: last, rows: versions, now: null, ...(shown ? { shown } : {}),
      };
    }
  }
}

/** Why a record of the backup does not count at all, whatever is on the server. */
function recordIsOver(cells: Cells): LeftOutReason | null {
  if (cells.deletedAt) return 'in_bin';
  const ttl = Number(cells.ttlHours ?? 0);
  return ttl > 0 && whenMs(cells.createdAt) + ttl * 3600_000 < Date.now() ? 'expired' : null;
}

type Left = (why: LeftOutReason, n?: number) => void;
type Spaces = ReadonlyMap<string, 'here' | 'comes_back'>;

/** An app's space comes back when the app is here or comes back itself. */
const spaceIsOpen = (spaces: Spaces, holder: string) => !holder.startsWith('app:') || spaces.has(holder.slice(4).replace(/~draft$/, ''));

async function* records(ctx: Ctx, b: OpenedBackup, left: Left, spaces: Spaces, settings: ReadonlyMap<string, string>): AsyncGenerator<Piece> {
  const t = tableOf('memory');
  for (const part of b.stage.rows('memory')) {
    const now = await b.db.look(t, t.key[b.db.side], keysOf(part), { content: t.content, extra: ['deletedAt', 'deletedBy'] });
    // What an account wrote into an organism long ago can be stored under the organism itself by now.
    const inOrganism = part.flatMap((r) => {
      const org = /^organism\.([^.]+)\./.exec(text(r.cells.key))?.[1];
      return org && r.cells.ownerGaii !== organismNamespace(org) ? [{ key: r.key, as: JSON.stringify([organismNamespace(org), r.cells.key]) }] : [];
    });
    const held = await b.db.look(t, ['ownerGaii', 'key'], inOrganism.map(o => o.as), { extra: ['deletedAt'] });
    const moved = new Set(inOrganism.filter(o => held.get(o.as) && !held.get(o.as)!.cells.deletedAt).map(o => o.key));
    for (const r of part) {
      const holder = text(r.cells.ownerGaii);
      const key = text(r.cells.key);
      if (/^organism\.[^.]+\.meta\.workspaces$/.test(key)) continue;
      const there = now.get(r.key) ?? null;
      const state = there && !there.cells.deletedAt ? 'changed' : 'missing';
      if (state === 'changed' && there!.state === contentState(t, r.cells, null, t.content)) continue;
      if (moved.has(r.key)) continue;
      const over = recordIsOver(r.cells);
      if (over) { left(over); continue; }
      // An old price or an old list of readers comes back only together with its app.
      if (isPriceOrAccess(key) && !settings.has(key)) { left('price_or_access'); continue; }
      const place = placeOfRecord(b.scope, holder, key);
      if ('out' in place) { left(place.out); continue; }
      if (!spaceIsOpen(spaces, holder)) { left('app_moved'); continue; }
      const value = parsed(key, r.cells.value);
      if (value === undefined || legacyPacingWriteRefusal(key, value, { restoring: true })) { left('server_record'); continue; }
      if (there?.cells.deletedAt && await binnedByStaff(ctx, b, there.cells.deletedBy)) { left('moderated'); continue; }
      if (await decisionOnRecord(ctx.storage, decisions(ctx), { ownerGaii: holder, key })) { left('moderated'); continue; }
      const ws = /^organism\.([^.]+)\.w\.([^.]+)\./.exec(key);
      const lost = ws && b.scope.lost.has(`${ws[1]}/${ws[2]}`) ? `${ws[1]}/${ws[2]}` : undefined;
      // What is left of a deleted workspace is newer than the backup and stays as it is.
      if (lost && state === 'changed') continue;
      yield {
        id: lost ? digest('lost', lost) : digest('memory', r.key, state === 'changed' ? there!.state : ''),
        kind: place.kind, state, holder, name: lost ? b.scope.lost.get(lost)!.name ?? lost : key, written_at: isoOf(r.cells.updatedAt),
        table: 'memory', row: r, rows: [r], now: there, ...(lost ? { lost } : {}), ...(settings.has(key) ? { withApp: settings.get(key)! } : {}),
      };
    }
  }
}

/** Somebody of the server's staff put it in the bin, and it was not the person. */
async function binnedByStaff(ctx: Ctx, b: OpenedBackup, by: unknown): Promise<boolean> {
  return text(by) !== '' && localAccountOf(text(by)) !== b.scope.who.owner && await isStaffAccount(ctx.storage, text(by));
}

/** Staff decided against the file or against what it is a part of: an app, a data package, the person's page. */
async function fileDecided(ctx: Ctx, b: OpenedBackup, holder: string, key: string): Promise<boolean> {
  const { owner, ghii } = b.scope.who;
  const targets = [
    ...targetsOfFile(owner, holder, key),
    // An agent of the person may hold the file; the decision names the person.
    ...(holder === ghii ? [] : targetsOfFile(owner, ghii, key).filter(t => t.type === 'data_package')),
    ...(key === PORTFOLIO_HTML_KEY ? [{ type: 'portfolio' as const, id: ghii }] : []),
  ];
  for (const t of targets) if (await standingDecision(ctx.storage, decisions(ctx), t.type, t.id)) return true;
  return false;
}

async function* files(ctx: Ctx, b: OpenedBackup, left: Left, spaces: Spaces): AsyncGenerator<Piece> {
  const t = tableOf('file');
  for (const part of b.stage.rows('file', 50)) {
    const now = await b.db.look(t, t.key[b.db.side], keysOf(part), { content: t.content, extra: ['blobRef', 'size', 'createdAt', 'rowVersion'] });
    for (const r of part) {
      const holder = text(r.cells.ownerGaii);
      const key = text(r.cells.key);
      const there = now.get(r.key) ?? null;
      const about = (c: Cells) => [Number(c.size), whenMs(c.createdAt)].join('.');
      // The bytes in a file store are not read to be compared: a new upload has a new time.
      const inStore = Boolean(r.cells.blobRef) || Boolean(there?.cells.blobRef);
      if (there && (inStore ? about(there.cells) === about(r.cells) : there.state === contentState(t, r.cells, b.stage.bytes(r.at), t.content))) continue;
      // The server's own copy of a file's text. It is made again when the file is read.
      if (isPipelineFileKey(key)) { left('server_record'); continue; }
      const ref = text(r.cells.blobRef);
      if (ref && b.storedFile(ref) === null) { left('own_file_store'); continue; }
      if (!spaceIsOpen(spaces, holder)) { left('app_moved'); continue; }
      const place = key.startsWith('organism.') ? placeOfRecord(b.scope, holder, key) : null;
      if (place && 'out' in place) { left(place.out); continue; }
      if (await fileDecided(ctx, b, holder, key)) { left('moderated'); continue; }
      const state = there ? 'changed' : 'missing';
      yield {
        id: digest('file', r.key, there ? `${there.state}.${about(there.cells)}` : ''), kind: holder.startsWith('app:') ? 'app_data' : 'file', state, holder, name: key,
        written_at: isoOf(r.cells.createdAt), table: 'file', row: r, rows: [r], now: there,
      };
    }
  }
}

async function* rowsOfSpaces(b: OpenedBackup, left: Left, spaces: Spaces, id: 'app_row' | 'workspace_row'): AsyncGenerator<Piece> {
  const t = tableOf(id);
  for (const part of b.stage.rows(id)) {
    const now = await b.db.look(t, t.key[b.db.side], keysOf(part), { content: t.content, extra: ['updatedAt'] });
    for (const r of part) {
      const there = now.get(r.key) ?? null;
      if (there?.state === contentState(t, r.cells, null, t.content)) continue;
      let lost: string | undefined;
      if (id === 'app_row') {
        if (!spaceIsOpen(spaces, `app:${text(r.cells.appId)}`)) { left('app_moved'); continue; }
      } else {
        const place = placeOfWorkspace(b.scope, text(r.cells.organismId), text(r.cells.wsId));
        if ('out' in place) { left(place.out); continue; }
        if (place.lost) lost = `${text(r.cells.organismId)}/${text(r.cells.wsId)}`;
        if (lost && there) continue;
      }
      yield {
        id: lost ? digest('lost', lost) : digest(id, r.key, there?.state ?? ''), kind: id === 'app_row' ? 'app_data' : 'workspace', state: there ? 'changed' : 'missing',
        holder: id === 'app_row' ? `app:${text(r.cells.appId)}` : organismNamespace(text(r.cells.organismId)),
        name: lost ? b.scope.lost.get(lost)!.name ?? lost : `${text(id === 'app_row' ? r.cells.space : r.cells.namespace)} / ${text(r.cells.rowId)}`,
        written_at: isoOf(r.cells.updatedAt), table: id, row: r, rows: [r], now: there, ...(lost ? { lost } : {}),
      };
    }
  }
}

const BOOK_NAME: Partial<Record<AccountTableId, string>> = { company: 'name', year: 'label', invoice: 'invoiceNumber', voucher: 'voucherNumber' };

/** Messages, books and links: only what is gone comes back. A difference in them is a state the server keeps. */
async function* onlyGone(b: OpenedBackup, id: AccountTableId): AsyncGenerator<Piece> {
  const t = tableOf(id);
  for (const part of b.stage.rows(id)) {
    const now = await b.db.look(t, t.key[b.db.side], keysOf(part), {});
    for (const r of part) {
      if (now.has(r.key)) continue;
      const c = r.cells;
      const holder = text(c.ownerGhii ?? c.ownerGaii);
      const own = { id: digest(id, r.key), state: 'missing' as const, holder, table: id, row: r, rows: [r], now: null };
      if (id === 'message') {
        const other = text(c.direction) === 'outbound' ? c.recipientGhii : c.senderGhii;
        yield { ...own, id: digest('conversation', r.unit), kind: 'message', name: text(other), written_at: isoOf(c.createdAt) };
      } else if (id === 'link') yield { ...own, kind: 'link', name: `${text(c.source)} → ${text(c.target)}`, written_at: isoOf(c.linked_at) };
      else yield { ...own, kind: 'bookkeeping', name: `${id} ${text(c[BOOK_NAME[id] ?? 'id'] ?? c.id)}`, written_at: isoOf(c.updatedAt) };
    }
  }
}

/** Every piece of the account that is gone or different, in the order they are written: an app before its space, a workspace's records before its rows. */
export async function* piecesOf(ctx: Ctx, b: OpenedBackup, leftOut: LeftOut): AsyncGenerator<Piece> {
  const left: Left = (why, n = 1) => { leftOut[why] = (leftOut[why] ?? 0) + n; };
  if (b.found.removed_agents > 0) left('removed_agent', b.found.removed_agents);
  findLostWorkspaces(b);
  const spaces = new Map<string, 'here' | 'comes_back'>();
  const settings = new Map<string, string>();
  yield* apps(ctx, b, left, spaces, settings);
  yield* rowsOfSpaces(b, left, spaces, 'app_row');
  yield* records(ctx, b, left, spaces, settings);
  yield* files(ctx, b, left, spaces);
  yield* rowsOfSpaces(b, left, spaces, 'workspace_row');
  for (const t of ACCOUNT_TABLES) if (['message', 'company', 'year', 'invoice', 'voucher', 'quote', 'link'].includes(t.id)) yield* onlyGone(b, t.id);
}
