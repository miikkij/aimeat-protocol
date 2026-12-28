/**
 * @file src/services/app-space/rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of an app's own space: what the app's users append in their own name, read
 *   and remove (app space spec §5 and §7, Development doc-mxeh7z642pg1). REST
 *   (routes/apps/app-space-rows.ts), the MCP tools and the CLI (through REST) call these three
 *   functions; who may do what is decided once, in rows-access.ts.
 *
 *   THE DECLARATION BINDS EVERY WRITER. The row space's declaration in the app's data map
 *   (data-map-record/app-space-rows.ts) is read on every call: its schema is checked by the code that checks
 *   a workspace row (workspace-rows/row-schema.ts checkRowBodies), its index fields go to the same
 *   three columns (place/row-space.ts columnsForBody), and its limits hold for everyone but
 *   the per-minute one, which builders do not meet. Past the app's byte quota a row that adds is
 *   refused, whoever appends it; a space that drops its oldest rows goes on when it gives up as much.
 *
 *   ONE ROW PER PERSON. A space that declares `onePerUser` names each person's row from the person,
 *   with a keyed hash (the node's pseudonym key, classification/internal/pseudonymise.ts), so the unique index
 *   keeps one row per person under any race, and the row id tells a reader nothing about whose it is.
 *   `keep` higher or lower compares the new row's rank with the stored one and keeps the better.
 *
 *   A ROW IS NEVER ANOTHER PERSON'S TO REWRITE. An append that names another author's row id is refused,
 *   for builders too: builders remove a row, they do not put words in a user's name.
 *
 *   A READER SEES WHETHER A ROW IS THEIR OWN, NOT WHOSE THE OTHERS ARE. `mine` is on every row; the
 *   author's identity only for the builders and the operator.
 *
 *   A SECRET IS REFUSED, as in a key of the space (memory.ts): every reader of the space would read it.
 * @structure appendSpaceRows · listSpaceRows · deleteSpaceRow · rowView
 * @usage const out = await appendSpaceRows({ storage, config }, { caller, appClaim, appId, space: 'scores', rows: [{ body }] });
 * @version-history
 *   2026-12-28 — A change in the rows of an app of a closed account is told to the members of the organism that
 *     keeps it (security review portion 85, C-4).
 *   2026-12-26 — A removal refused to a stranger of an app kept from strangers answers as a missing app.
 *   v1.1.1 — 2026-12-25 — A new row gets its creation time and a time-ordered id at the write, so a space
 *     that drops its oldest rows never drops the row it just stored for one of the same millisecond.
 *   v1.1.0 — 2026-12-22 — Security review portion 30. The limits, the author of a repeated row id and
 *     the write are one step (F-4dedf8a1b9, F-448cf789ee); a row that adds past the app's quota is
 *     refused, where the owner had paid in morsels for every such row (F-7b2703bbcd); the
 *     per-minute limit counts a replaced and a removed row (F-8735af51f2).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 2).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppRowRecord } from '../../storage/types/app-rows.js';
import { spaceRefusalFor } from './access.js';
import { decideAppRows, type AppRowsAsk } from './internal/rows-access.js';
import type { AppRowSpaceDecl } from '../data-map-record/app-space-rows.js';
import { audienceWhileClosed } from '../data-map-record/app-space-parts.js';
import { columnsForBody, columnsForWhere, WorkspaceRowError } from '../place/row-space.js';
import { checkRowBodies } from '../workspace-rows/row-schema.js';
import { appSpaceUsage, checkAppSpaceQuota } from '../quota/app-space.js';
import { secretFindings } from '../app/generated-code-lint.js';
import { pseudonymKey } from '../security/pseudonym-key.js';
import { emitAppSpaceChange } from '../event-bus.js';
import { recordSpaceOperatorRead, recordSpaceOperatorRemove } from './audit.js';
import { withSpaceWriteLock } from '../app-space-record/write-lock.js';
import { windowCounter } from '../ephemeral-claims.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Refusal = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };
type Ask = Omit<AppRowsAsk, 'act'>;

/** The most rows one call appends. */
export const MAX_ROWS_PER_CALL = 100;
const ROW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

const refusal = (status: number, code: string, message: string, details?: Record<string, unknown>): Refusal =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });

/** One row as a reader sees it. */
export interface AppRowView {
  row_id: string;
  body: Record<string, unknown>;
  occurred_at: string;
  created_at: string;
  updated_at: string;
  /** Whether the reader wrote it. */
  mine: boolean;
  /** The space's rankBy number, when it ranks. */
  rank?: number | null;
  /** The person in whose name it was written: for the builders and the operator only. */
  author?: string;
}

export function rowView(r: AppRowRecord, decl: AppRowSpaceDecl, person: string | null, seesAuthors: boolean): AppRowView {
  return {
    row_id: r.rowId, body: r.body, occurred_at: r.occurredAt, created_at: r.createdAt, updated_at: r.updatedAt,
    mine: !!person && r.author === person,
    ...(decl.rankBy ? { rank: r.rank } : {}),
    ...(seesAuthors ? { author: r.author } : {}),
  };
}

/** The row id of a person's one row in a `onePerUser` space: keyed, so it cannot be turned back into the person. */
async function personalRowId(deps: Deps, appId: string, space: string, person: string): Promise<string> {
  const key = await pseudonymKey(deps.storage, deps.config.nodeId);
  return `u-${createHmac('sha256', key).update(`app-row\u0000${appId}\u0000${space}\u0000${person}`).digest('hex').slice(0, 32)}`;
}

function rankOf(decl: AppRowSpaceDecl, body: Record<string, unknown>): number | null {
  if (!decl.rankBy) return null;
  const v = body[decl.rankBy];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Whether a new rank beats a stored one under the space's `keep`. A missing new rank never beats. */
function beats(keep: AppRowSpaceDecl['keep'], next: number | null, stored: number | null): boolean {
  if (keep === 'latest') return true;
  if (next === null) return false;
  if (stored === null) return true;
  return keep === 'higher' ? next > stored : next < stored;
}

/** One person's writes in one row space. */
interface Writer { appId: string; side: 'live' | 'draft'; space: string; person: string }

const WRITE_WINDOW_MS = 60_000;
/** The rows each person wrote in the window, node-wide (services/ephemeral-claims.ts). */
const rowWrites = windowCounter('app-space-row-writes');
const writerKey = (w: Writer): string => `${w.appId}\u0000${w.side}\u0000${w.space}\u0000${w.person}`;

/**
 * How many rows this person wrote in the last minute: the larger of the rows made in the last 60
 * seconds that are still stored, and the counted writes. The stored rows alone miss a row that was
 * replaced (it keeps its first createdAt) and one that was removed.
 */
async function writesInLastMinute(storage: Storage, w: Writer): Promise<number> {
  const made = await storage.countAppRows({ appId: w.appId, side: w.side, space: w.space, author: w.person, since: new Date(Date.now() - WRITE_WINDOW_MS).toISOString() });
  const counted = await rowWrites.read(writerKey(w));
  return Math.max(made, counted && counted.expiresAt > Date.now() ? counted.count : 0);
}

/**
 * Take `rows` writes of this person's minute, in one statement each, so calls at one moment share one
 * limit. True when they fit. The caller gives back what it did not write, also when they do not fit.
 */
async function takeWrites(w: Writer, rows: number, perMinute: number): Promise<boolean> {
  let count = 0;
  for (let i = 0; i < rows; i++) count = (await rowWrites.bump(writerKey(w), { windowMs: WRITE_WINDOW_MS })).count;
  return count <= perMinute;
}

async function giveBackWrites(w: Writer, rows: number): Promise<void> {
  for (let i = 0; i < rows; i++) await rowWrites.release(writerKey(w));
}

/** What an append wrote, before the answer is made. */
interface Appended { ok: true; written: number; kept: number; dropped: number }

/** Thrown inside the write's transaction to take back an append that grew a space already over its quota. */
class SpaceFullRollback extends Error {
  constructor(readonly refusal: Refusal) { super(refusal.message); }
}

export async function appendSpaceRows(
  deps: Deps, ask: Ask & { rows: Array<{ rowId?: unknown; occurredAt?: unknown; body?: unknown }> },
): Promise<{
  ok: true; side: string; space: string; written: number; kept: number; row_ids: string[]; dropped: number;
} | Refusal> {
  const { storage, config } = deps;
  if (!Array.isArray(ask.rows) || ask.rows.length === 0) return refusal(400, 'NO_ROWS', 'Pass at least one row to append, as rows: [{ body: { ... } }].');
  if (ask.rows.length > MAX_ROWS_PER_CALL) return refusal(400, 'BATCH_TOO_LARGE', `${ask.rows.length} rows in one call; the cap is ${MAX_ROWS_PER_CALL}.`);
  const d = await decideAppRows(deps, { ...ask, act: 'append' });
  if (!d.ok) return d;
  const { app, side, decl } = d;
  const person = d.person as string;

  // Per person per minute, counted node-wide. Read here, and taken below when the rows are sound.
  const perMinute = Math.min(decl.perMinute ?? config.appSpaceRowsPerMinute, config.appSpaceRowsPerMinute);
  const writer: Writer = { appId: app.appId, side, space: decl.name, person };
  const tooMany = (recent: number): Refusal =>
    refusal(429, 'RATE_LIMITED', `"${decl.name}" takes ${perMinute} rows a minute from one person, and you have written ${recent} in the last minute. Try again in a minute.`);
  if (!d.builder) {
    const recent = await writesInLastMinute(storage, writer);
    if (recent + ask.rows.length > perMinute) return tooMany(recent);
  }

  const now = new Date().toISOString();
  const maxRowBytes = config.wsRowsMaxRowKb * 1024;
  const records: AppRowRecord[] = [];
  for (const [i, raw] of ask.rows.entries()) {
    const body = raw?.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return refusal(400, 'INVALID_ROW', `rows[${i}] needs a \`body\` object.`);
    const json = JSON.stringify(body);
    const bytes = Buffer.byteLength(json, 'utf8');
    if (bytes > maxRowBytes) {
      return refusal(413, 'ROW_TOO_LARGE', `rows[${i}] is ${bytes} bytes and one row may hold ${maxRowBytes}. Put large content in a file of the app space and let the row name it.`);
    }
    if (secretFindings(json).length) {
      return refusal(422, 'SECRET_IN_VALUE', `rows[${i}] holds what looks like an API key, a token or a private key. Everyone who reads "${decl.name}" would read it.`);
    }
    let rowId: string;
    if (decl.onePerUser) rowId = await personalRowId(deps, app.appId, decl.name, person);
    else if (raw.rowId === undefined || raw.rowId === null || raw.rowId === '') rowId = randomUUID();
    else if (typeof raw.rowId === 'string' && ROW_ID.test(raw.rowId)) rowId = raw.rowId;
    else return refusal(400, 'INVALID_ROW', `rows[${i}].rowId must be a letter or digit, then letters, digits, ".", "_", ":" or "-", at most 200 characters.`);
    let occurredAt = now;
    if (raw.occurredAt !== undefined && raw.occurredAt !== null) {
      const t = typeof raw.occurredAt === 'string' ? Date.parse(raw.occurredAt) : NaN;
      if (Number.isNaN(t)) return refusal(400, 'INVALID_ROW', `rows[${i}].occurredAt must be an ISO 8601 time.`);
      occurredAt = new Date(t).toISOString();
    }
    const b = body as Record<string, unknown>;
    records.push({
      id: randomUUID(), appId: app.appId, side, space: decl.name, rowId, author: person, writtenBy: ask.caller.principal,
      ...columnsForBody(decl, b), rank: rankOf(decl, b), occurredAt, createdAt: now, updatedAt: now, body: b, bytes,
    });
  }

  if (decl.schema) {
    try {
      checkRowBodies(decl.schema, decl.name, records.map(r => r.body), 'The schema is the row space\'s `schema` in the app\'s data map (aimeat_datamap_get).');
    } catch (err) {
      if (err instanceof WorkspaceRowError) return refusal(err.statusCode, err.code, err.message, err.details);
      throw err;
    }
  }

  // A repeated row id inside one call: the last one wins, as it does across calls.
  const batch = [...new Map(records.map(r => [r.rowId, r])).values()];
  const maxRows = Math.min(decl.maxRows ?? config.appSpaceMaxRows, config.appSpaceMaxRows);

  // What is stored under these ids, every limit and the write itself, as one step (write-lock.ts): the
  // storage method replaces the content of a row whose id exists and keeps its author, so whose row it
  // is must still be true when it writes.
  const write = () => withSpaceWriteLock(storage, app, async (): Promise<Appended | Refusal> => {
    const stored = new Map((await storage.getAppRowsByIds(app.appId, side, decl.name, batch.map(r => r.rowId))).map(r => [r.rowId, r]));
    const toWrite: AppRowRecord[] = [];
    let kept = 0;
    for (const r of batch) {
      const old = stored.get(r.rowId);
      if (!old) { toWrite.push(r); continue; }
      if (old.author !== person) return refusal(403, 'ROW_NOT_YOURS', `The row "${r.rowId}" of "${decl.name}" was written by another person. A row is changed only by the person who wrote it; append it under another row id.`);
      if (!decl.onePerUser && decl.own !== 'edit') {
        return refusal(409, 'ROW_EXISTS', `"${decl.name}" keeps a row as it was written (own: "${decl.own}"); the row "${r.rowId}" exists. Append under another row id${decl.own === 'delete' ? ', or remove the row first' : ''}.`);
      }
      if (decl.onePerUser && !beats(decl.keep, r.rank, old.rank)) { kept++; continue; }
      toWrite.push(r);
    }
    if (!toWrite.length) return { ok: true, written: 0, kept, dropped: 0 };

    const adding = toWrite.filter(r => !stored.has(r.rowId)).length;
    if (adding > 0 && decl.whenFull === 'refuse') {
      const held = await storage.countAppRows({ appId: app.appId, side, space: decl.name });
      if (held + adding > maxRows) {
        return refusal(413, 'SPACE_FULL', `"${decl.name}" holds ${held} rows and may hold ${maxRows}. The app's builders remove rows, or declare whenFull "drop-oldest" so the oldest rows make room.`);
      }
    }

    const addBytes = toWrite.reduce((n, r) => n + r.bytes, 0);
    const replacingBytes = toWrite.reduce((n, r) => n + (stored.get(r.rowId)?.bytes ?? 0), 0);
    const quota = await checkAppSpaceQuota(config, storage, { app, addBytes, replacingBytes });
    // Past the quota nobody adds (Jouni, 2026-12-22). A person using the app cannot make room, so their
    // words name who can; the builders read how full it is.
    const full = quota.allowed ? null : d.builder
      ? refusal(413, quota.code ?? 'QUOTA_EXCEEDED', quota.reason ?? 'The app space quota is exceeded.')
      : refusal(413, 'QUOTA_EXCEEDED', 'This app\'s own space is full, so it takes no new rows. The row was not stored. The app\'s owner or its builders make room: they remove rows, keys or files the app no longer needs, or ask the operator for more room.');
    // A space that drops its oldest rows may give up as much as it takes, which only the write shows.
    if (full && decl.whenFull !== 'drop-oldest') return full;
    // trimAppRows and listAppRows order by time and then by id. The time and the id are given here, under
    // the lock, and the id grows with each row, so two rows of one millisecond keep the order they were
    // written in. The storage method keeps the id and the creation time of a row it replaces.
    const at = new Date().toISOString();
    await storage.appendAppRows(toWrite.map(r => ({ ...r, id: uuidv7(), createdAt: at, updatedAt: at })));
    const dropped = decl.whenFull === 'drop-oldest' ? await storage.trimAppRows(app.appId, side, decl.name, maxRows) : 0;
    if (full && (await appSpaceUsage(storage, app.appId)).bytes > quota.app.bytes) throw new SpaceFullRollback(full);
    return { ok: true, written: toWrite.length, kept, dropped };
  }).catch((err: unknown) => {
    if (err instanceof SpaceFullRollback) return err.refusal;
    throw err;
  });

  // The minute is taken before the write, so calls at one moment share it, and what was not written
  // (a refusal, a row that did not beat the stored one) is given back.
  let out: Appended | Refusal;
  if (d.builder) out = await write();
  else {
    let written = 0;
    try {
      out = await takeWrites(writer, batch.length, perMinute) ? await write() : tooMany(perMinute);
      if (out.ok) written = out.written;
    } finally {
      await giveBackWrites(writer, batch.length - written);
    }
  }
  if (!out.ok) return out;
  if (out.written) emitAppSpaceChange(app.appId, decl.name, side, audienceWhileClosed(decl.audience, d));
  return {
    ok: true, side, space: decl.name, written: out.written, kept: out.kept, row_ids: batch.map(r => r.rowId), dropped: out.dropped,
  };
}

export async function listSpaceRows(deps: Deps, ask: Ask & {
  where?: Record<string, unknown>; mine?: boolean; since?: string; until?: string; changedSince?: string;
  order?: 'asc' | 'desc' | 'rank-desc' | 'rank-asc'; limit?: number; cursor?: string;
}): Promise<{ ok: true; side: string; space: string; rows: AppRowView[]; cursor: string | null } | Refusal> {
  const d = await decideAppRows(deps, { ...ask, act: 'read' });
  if (!d.ok) return d;
  const { app, side, decl } = d;
  if ((ask.order === 'rank-desc' || ask.order === 'rank-asc') && !decl.rankBy) {
    return refusal(400, 'NOT_RANKED', `"${decl.name}" ranks nothing, so it is read newest first ("desc") or oldest first ("asc"). A row space ranks by the field its rankBy names.`);
  }
  if (ask.mine && !d.person) return refusal(401, 'AUTH_REQUIRED', 'Your own rows are read signed in.');
  for (const field of Object.keys(ask.where ?? {})) {
    if (!decl.indexOn.includes(field)) {
      return refusal(400, 'FIELD_NOT_INDEXED', decl.indexOn.length
        ? `"${decl.name}" is filtered by ${decl.indexOn.join(', ')} only. Everything else is in each row's body.`
        : `"${decl.name}" indexes no fields, so it is not filtered. A row space names up to three fields in its indexOn.`);
    }
  }
  if (d.operator) await recordSpaceOperatorRead(deps.storage, app, ask.caller.principal, { kind: 'rows', path: decl.name });
  const page = await deps.storage.listAppRows({
    appId: app.appId, side, space: decl.name, ...columnsForWhere(decl, ask.where),
    ...(ask.mine && d.person ? { author: d.person } : {}),
    since: ask.since, until: ask.until, changedSince: ask.changedSince, order: ask.order, limit: ask.limit, cursor: ask.cursor,
  });
  const seesAuthors = d.builder || !!d.operator;
  return { ok: true, side, space: decl.name, rows: page.rows.map(r => rowView(r, decl, d.person, seesAuthors)), cursor: page.cursor };
}

export async function deleteSpaceRow(
  deps: Deps, ask: Ask & { rowId: string },
): Promise<{ ok: true; side: string; space: string; row_id: string; removed: true } | Refusal> {
  const d = await decideAppRows(deps, { ...ask, act: 'delete' });
  if (!d.ok) return d;
  const { app, side, decl } = d;
  const [row] = typeof ask.rowId === 'string' && ROW_ID.test(ask.rowId)
    ? await deps.storage.getAppRowsByIds(app.appId, side, decl.name, [ask.rowId]) : [];
  // Any signed-in person may remove a row of their own, so these two are said after the row is read.
  const refused = (r: Refusal) => spaceRefusalFor(deps.storage, d, ask, r);
  if (!row) return refused(refusal(404, 'NOT_FOUND', `"${decl.name}" holds no row "${String(ask.rowId).slice(0, 80)}" on its ${side} side.`));
  const own = !!d.person && row.author === d.person;
  if (own && decl.own === 'none' && !d.builder && !d.operator) {
    return refusal(403, 'FORBIDDEN', `"${decl.name}" keeps its rows as they were written (own: "none"). The app's builders remove a row; erasing your account removes every row you wrote.`);
  }
  if (!own && !d.builder && !d.operator) return refused(refusal(403, 'ROW_NOT_YOURS', 'A row is removed by the person who wrote it, the app\'s builders or the operator.'));
  if (!own && !d.builder && d.operator) await recordSpaceOperatorRemove(deps.storage, app, ask.caller.principal, { side, space: decl.name, row_id: row.rowId });
  await deps.storage.deleteAppRow(app.appId, side, decl.name, row.rowId);
  emitAppSpaceChange(app.appId, decl.name, side, audienceWhileClosed(decl.audience, d));
  return { ok: true, side, space: decl.name, row_id: row.rowId, removed: true };
}
