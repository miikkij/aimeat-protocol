/**
 * @file src/storage/providers/postgres-kysely/methods/files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-file domain for the Postgres+Kysely backend (StorageFile table, bytea `data`) +
 *   the transient in-memory chunked-upload buffer. Translated 1:1 from the Prisma implementation:
 *   create is upsert (re-upload replaces), sumStorageBytesForOwners is one cross-identity aggregate,
 *   listStorageFiles omits the bytes.
 * @version-history
 *   2027-01-02 — writtenByApp is written with the content and read on every path (migration 0212).
 *   2026-12-30 — replaceStorageFile takes `notIfPublic`: nothing is written while the file is public.
 *   2026-12-30 — replaceStorageFile: new content that leaves the row's visibility and links as they are, in
 *     one statement. Both row writes take the condition on the file's accounts.
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-26 — A file's size is read, summed and written through ../stored-file-size.ts, so a file of
 *     2 GiB or more is recorded (migration 0204).
 *   2026-12-26 — storageFileMaxBytes: the largest value PostgreSQL takes.
 *   2026-12-25 — updateFileVisibility takes `expect` (coherence review portion 59, C6).
 *   2026-12-22 — fileTotalsOver: the principals over a number of bytes (services/quota/over-quota.ts).
 *   2026-12-13 — moveStorageFileBytes takes `content`: the same conditional write also replaces the type,
 *     provenance, tags and creation time (finding f-portionm2-public-bytes-replace).
 *   2026-12-08 — listStorageFilesPage: one page under a prefix, compared as characters.
 *   2026-11-09 — storageFileHolders: which identities hold a key, in one query.
 *   2026-11-08 — `rowVersion` (migration 0128): every write of a row gives it a new random token, and
 *     moveStorageFileBytes writes only where the bytes live, and only while the row still has the token
 *     the move read (secaudit2026nov08b round 15b, file-store/relocate-from-store-rewrites-stale-row).
 *   2026-10-30 — listStorageFilesInDatabase is listStorageFilesIn: the files of the database or of one
 *     store id (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   2026-10-29 — `blobRef` is written and read on every path (migration 0121): a row whose bytes are an
 *     object in an S3 or Azure Blob store holds an empty `data`. createStorageFile keeps the UTF-8
 *     verdict the caller settled for such a row, because the bytes it would measure are not here.
 *     setStorageFileBlobRef, storageFileBlobRefsIn, listStorageFilesInDatabase and countStorageFilesByStore. The record mapping
 *     is one function (toRecord) instead of five copies.
 *   2026-10-16 — The chunked-upload methods go through the shared ChunkedUploadStore: an expired session reads
 *     as gone and is swept, which this backend never did (QA audit F05b-02).
 *   v1.0.0 — 2026-07-15 — Phase 5: storage files on Postgres+Kysely.
 *   v1.1.0 — 2026-07-16 — listStorageFilesForOwners batch primitive.
 *   v1.2.0 — 2026-08-15 — TARGET-063: getStorageFileMeta and readStorageFileRange (database-side
 *     substring), and the UTF-8 verdict settled on write.
 *   v1.3.0 — 2026-10-03 — listFontFilesAcrossOwners: font files of every owner, one bounded query.
 *   v1.4.0 — 2026-10-08 — aiProvenanceId is written, read on every path, and set alone by
 *     setStorageFileProvenance. Schema: migrations/0096_storage_file_provenance.sql.
 *   v1.5.0 — 2026-10-10 — A value larger than BYTEA_SLICE_BYTES is read in slices, by getStorageFile
 *     and by readStorageFileRange. One query for a value of 256 MB or more made the driver build a
 *     string V8 refuses, and the process exited. createStorageFile binds the bytes once (the update
 *     half reads `excluded`): bound twice, a file over 512 MB passed Postgres's 1 GB message limit.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { ChunkedUploadRecord, StorageFileBytesMove, StorageFileRecord } from '../../../interface.js';
import type { WriteWhileStanding } from '../../../account-hold.js';
import type { PostgresKyselyStorage } from '../index.js';
import { utf8VerdictFor } from '../../../../utils/app-content-type.js';
import { STORED_FILE_SIZE, storedFileSize } from '../stored-file-size.js';

/** The size of a file, inside the statements below. */
const SIZE = sql.raw(STORED_FILE_SIZE);

/**
 * The most bytea one query brings back.
 *
 * Postgres sends a bytea value to this driver as hex text, two characters per byte, and pg-protocol
 * turns that text into ONE JavaScript string. V8 refuses a string past 0x1fffffe8 characters, which
 * is a value of 268 435 444 bytes. The refusal is thrown inside the socket's data handler, where no
 * caller can catch it, so the whole node process exits. Measured on 2026-10-10 with a 400 MB file
 * and `Range: bytes=0-`, the first request a `<video>` element makes: ERR_STRING_TOO_LONG, exit.
 *
 * The per-file ceiling used to keep every value far below that (10 MB by default, 50 MB on
 * aimeat.io). Since an operator may set it to 1024 MB, no read may depend on the ceiling for its
 * safety. 32 MB is 64 MB of text per query: small enough to be far from the limit, large enough
 * that a 1 GB file is 32 round trips.
 */
export const BYTEA_SLICE_BYTES = 32 * 1024 * 1024;

/** `length` bytes from byte offset `start`, in one query. `length` is at most one slice. */
async function readOneSlice(self: PostgresKyselyStorage, ownerGaii: string, key: string, start: number, length: number): Promise<Buffer | null> {
  // `substring(bytea from N for L)` counts from 1. The caller's `start` is a byte offset, which
  // counts from 0, and that difference is worth exactly one +1 in one place rather than in every
  // route that ever serves a range.
  const r = await self.db.selectFrom('StorageFile')
    .select(sql<Buffer>`substring("data" from ${start + 1} for ${length})`.as('chunk'))
    .where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
  if (!r) return null;
  return Buffer.from(r.chunk);
}

/** The same bytes as one read would give, fetched a slice at a time. Null when the row is gone. */
async function readInSlices(self: PostgresKyselyStorage, ownerGaii: string, key: string, start: number, length: number): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let got = 0;
  while (got < length) {
    const part = await readOneSlice(self, ownerGaii, key, start + got, Math.min(BYTEA_SLICE_BYTES, length - got));
    if (!part) return null;
    // A short slice means the value ends here: the range ran past the end, as substring allows.
    if (part.length === 0) break;
    parts.push(part);
    got += part.length;
  }
  return Buffer.concat(parts, got);
}

/** Every column except the bytes: what a metadata read, a listing and a range reply select. */
const META_COLUMNS = ['key', 'ownerGaii', 'visibility', 'groupId', 'workspaceRef', 'mimeType', sql<string>`${SIZE}`.as('size'), 'tags', 'federate', 'utf8Verified', 'aiProvenanceId', 'blobRef', 'rowVersion', 'writtenByApp', 'createdAt'] as const;

interface FileRow {
  key: string; ownerGaii: string; visibility: string; groupId: string | null; workspaceRef: string | null;
  mimeType: string; size: string; tags: string[] | null; federate: boolean | null; utf8Verified?: boolean | null;
  aiProvenanceId: string | null; blobRef: string | null; rowVersion?: string | null; writtenByApp: string | null; createdAt: Date | string;
}

/** One row shape, one record shape: `data` is passed in because only the caller knows whether it read the bytes. */
function toRecord(r: FileRow, data: Buffer): StorageFileRecord {
  return {
    key: r.key, ownerGaii: r.ownerGaii, visibility: r.visibility as StorageFileRecord['visibility'],
    groupId: r.groupId ?? undefined, workspaceRef: r.workspaceRef ?? undefined, mimeType: r.mimeType,
    size: Number(r.size), data, tags: r.tags || [], federate: r.federate ?? false,
    aiProvenanceId: r.aiProvenanceId ?? undefined,
    blobRef: r.blobRef ?? undefined,
    writtenByApp: r.writtenByApp ?? undefined,
    rowVersion: r.rowVersion ?? undefined,
    utf8Verified: r.utf8Verified ?? undefined,
    createdAt: (r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt)).toISOString(),
  };
}

/** What a write says about a file's content: every column of the row but its key, its owner and who may read it. */
function contentColumns(file: StorageFileRecord) {
  return {
    mimeType: file.mimeType, ...storedFileSize(file.size), data: file.data,
    tags: file.tags || [], federate: file.federate ?? false, createdAt: new Date(file.createdAt),
    // A row whose bytes are an object elsewhere arrives with an empty `data` and the verdict the
    // file-store wrapper settled from the real bytes; measuring the empty buffer would say "valid".
    utf8Verified: file.blobRef ? (file.utf8Verified ?? null) : utf8VerdictFor(file),
    // A re-upload under the same key replaces the record too: new bytes, new statement or none.
    aiProvenanceId: file.aiProvenanceId ?? null,
    writtenByApp: file.writtenByApp ?? null,
    blobRef: file.blobRef ?? null,
    // Never the caller's: a write is a new version of the row, whatever the record it came from.
    rowVersion: randomUUID(),
  };
}

/** Run a row write, inside the condition on its accounts when there is one. */
const held = <T>(write: () => Promise<T>, whileStanding: WriteWhileStanding | undefined): Promise<T> => (whileStanding ? whileStanding(write) : write());

export const fileMethods = {
  /** 1 GiB: PostgreSQL's limit for one value, and the most quota.storage_max_file_size_mb allows. */
  storageFileMaxBytes: 1024 * 1024 * 1024,

  async createStorageFile(this: PostgresKyselyStorage, file: StorageFileRecord, whileStanding?: WriteWhileStanding): Promise<StorageFileRecord> {
    const shared = {
      ...contentColumns(file), visibility: file.visibility, groupId: file.groupId ?? null, workspaceRef: file.workspaceRef ?? null,
    };
    // THE BYTES ARE BOUND ONCE. The update half names the row the insert proposed (`excluded`)
    // instead of repeating the values. Repeating them bound `data` as two parameters of one
    // statement, so the message Postgres received was twice the file, and Postgres drops a
    // connection whose message passes 1 GB: a file over 512 MB could not be stored and took the
    // connection with it (measured 2026-10-10: 500 MB stored, 550 MB did not).
    await held(() => this.db.insertInto('StorageFile').values({ key: file.key, ownerGaii: file.ownerGaii, ...shared })
      .onConflict(oc => oc.columns(['ownerGaii', 'key']).doUpdateSet(eb => ({
        visibility: eb.ref('excluded.visibility'), mimeType: eb.ref('excluded.mimeType'), size: eb.ref('excluded.size'),
        sizeBytes: eb.ref('excluded.sizeBytes'), data: eb.ref('excluded.data'), tags: eb.ref('excluded.tags'), federate: eb.ref('excluded.federate'),
        groupId: eb.ref('excluded.groupId'), workspaceRef: eb.ref('excluded.workspaceRef'),
        createdAt: eb.ref('excluded.createdAt'), utf8Verified: eb.ref('excluded.utf8Verified'),
        aiProvenanceId: eb.ref('excluded.aiProvenanceId'), blobRef: eb.ref('excluded.blobRef'),
        rowVersion: eb.ref('excluded.rowVersion'), writtenByApp: eb.ref('excluded.writtenByApp'),
      }))).execute(), whileStanding);
    return { ...file, rowVersion: shared.rowVersion, utf8Verified: shared.utf8Verified ?? undefined };
  },

  async replaceStorageFile(this: PostgresKyselyStorage, file: StorageFileRecord, whileStanding?: WriteWhileStanding, opts?: { notIfPublic?: boolean }): Promise<StorageFileRecord | null> {
    // One statement that does not name visibility, groupId or workspaceRef: whatever they are when it
    // takes the row, they stay, and it answers them.
    const content = contentColumns(file);
    const row = await held(() => this.db.updateTable('StorageFile').set(content)
      .where('ownerGaii', '=', file.ownerGaii).where('key', '=', file.key)
      .$if(!!opts?.notIfPublic, q => q.where('visibility', '<>', 'public'))
      .returning(['visibility', 'groupId', 'workspaceRef']).executeTakeFirst(), whileStanding);
    if (!row) return null;
    return {
      ...file, visibility: row.visibility as StorageFileRecord['visibility'], groupId: row.groupId ?? undefined, workspaceRef: row.workspaceRef ?? undefined,
      rowVersion: content.rowVersion, utf8Verified: content.utf8Verified ?? undefined,
    };
  },

  async getStorageFile(this: PostgresKyselyStorage, ownerGaii: string, key: string): Promise<StorageFileRecord | null> {
    // The bytes come back in this one query only when the value is small. A larger one is NULL here
    // and is read in slices below; BYTEA_SLICE_BYTES says why. `octet_length` reads the length from
    // the value's header, so it does not fetch the value.
    const r = await this.db.selectFrom('StorageFile')
      .select(META_COLUMNS)
      .select(sql<number>`octet_length("data")`.as('bytes'))
      .select(sql<Buffer | null>`CASE WHEN octet_length("data") <= ${BYTEA_SLICE_BYTES} THEN "data" END`.as('data'))
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    if (!r) return null;
    const data = r.data ? Buffer.from(r.data) : await readInSlices(this, ownerGaii, key, 0, Number(r.bytes));
    // Null only when the row was deleted between the two reads.
    if (!data) return null;
    return toRecord(r, data);
  },

  async getStorageFileMeta(this: PostgresKyselyStorage, ownerGaii: string, key: string): Promise<StorageFileRecord | null> {
    const r = await this.db.selectFrom('StorageFile')
      .select(META_COLUMNS)
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    return r ? toRecord(r, Buffer.alloc(0)) : null;
  },

  async readStorageFileRange(this: PostgresKyselyStorage, ownerGaii: string, key: string, start: number, length: number): Promise<Buffer | null> {
    if (length <= 0) return Buffer.alloc(0);
    // A range longer than one slice is read as several, for the reason BYTEA_SLICE_BYTES gives. A
    // caller that asks for 400 MB gets 400 MB; it does not get a dead process.
    if (length > BYTEA_SLICE_BYTES) return readInSlices(this, ownerGaii, key, start, length);
    return readOneSlice(this, ownerGaii, key, start, length);
  },

  async listStorageFiles(this: PostgresKyselyStorage, ownerGaii: string): Promise<StorageFileRecord[]> {
    const rows = await this.db.selectFrom('StorageFile')
      .select(META_COLUMNS)
      .where('ownerGaii', '=', ownerGaii).orderBy('createdAt').orderBy('id').execute();
    return rows.map(r => toRecord(r, Buffer.alloc(0)));
  },

  async listStorageFilesPage(this: PostgresKyselyStorage, ownerGaii: string, opts: { prefix?: string; limit: number; after?: string }): Promise<StorageFileRecord[]> {
    let q = this.db.selectFrom('StorageFile').select(META_COLUMNS).where('ownerGaii', '=', ownerGaii);
    // Compared as characters: LIKE would read `_` as any character.
    if (opts.prefix) q = q.where(sql<boolean>`left("key", ${opts.prefix.length}) = ${opts.prefix}`);
    if (opts.after) q = q.where('key', '>', opts.after);
    const rows = await q.orderBy('key').limit(Math.max(1, Math.min(Math.floor(opts.limit), 1000))).execute();
    return rows.map(r => toRecord(r, Buffer.alloc(0)));
  },

  async listStorageFilesForOwners(this: PostgresKyselyStorage, ownerGaiis: string[]): Promise<Record<string, StorageFileRecord[]>> {
    const out: Record<string, StorageFileRecord[]> = {};
    for (const g of ownerGaiis) out[g] = [];
    if (ownerGaiis.length === 0) return out;
    const rows = await this.db.selectFrom('StorageFile')
      .select(META_COLUMNS)
      .where('ownerGaii', 'in', ownerGaiis).orderBy('createdAt').orderBy('id').execute();
    for (const r of rows) (out[r.ownerGaii] ??= []).push(toRecord(r, Buffer.alloc(0)));
    return out;
  },

  async storageFileHolders(this: PostgresKyselyStorage, ownerGaiis: readonly string[], key: string): Promise<string[]> {
    if (ownerGaiis.length === 0) return [];
    const rows = await this.db.selectFrom('StorageFile').select('ownerGaii')
      .where('key', '=', key).where('ownerGaii', 'in', [...ownerGaiis]).execute();
    return rows.map(r => r.ownerGaii);
  },

  async sumStorageBytesForOwners(this: PostgresKyselyStorage, ownerGaiis: string[]): Promise<{ bytes: number; count: number }> {
    if (ownerGaiis.length === 0) return { bytes: 0, count: 0 };
    const r = await this.db.selectFrom('StorageFile')
      .select([sql<number>`coalesce(sum(${SIZE}),0)`.as('bytes'), sql<number>`count(*)`.as('count')])
      .where('ownerGaii', 'in', ownerGaiis).executeTakeFirst();
    return { bytes: Number(r?.bytes ?? 0), count: Number(r?.count ?? 0) };
  },

  async fileTotalsOver(this: PostgresKyselyStorage, minBytes: number, limit: number): Promise<Array<{ ownerGaii: string; bytes: number }>> {
    const rows = await this.db.selectFrom('StorageFile')
      .select(['ownerGaii', sql<string>`sum(${SIZE})`.as('b')])
      .where(sql<boolean>`("blobRef" is null or "blobRef" not like 'owner:%')`)
      .groupBy('ownerGaii').having(sql<boolean>`sum(${SIZE}) > ${minBytes}`)
      .orderBy('b', 'desc').orderBy('ownerGaii').limit(Math.max(1, Math.floor(limit))).execute();
    return rows.map(r => ({ ownerGaii: r.ownerGaii, bytes: Number(r.b) }));
  },

  async listFontFilesAcrossOwners(this: PostgresKyselyStorage, opts: { limit: number; excludeOwner?: string }): Promise<{ total: number; items: StorageFileRecord[] }> {
    // One statement: the rows and, by a window count, how many matched. `data` is not selected, so
    // no bytea is read. The test for a font is the SQLite provider's (methods/files.ts).
    const rows = await this.db.selectFrom('StorageFile')
      .select(META_COLUMNS)
      .select(sql<string>`count(*) over ()`.as('total'))
      .where('ownerGaii', '!=', opts.excludeOwner ?? '')
      .where(sql<boolean>`(lower("mimeType") like 'font/%' or lower("mimeType") like 'application/font%' or lower("mimeType") like 'application/x-font%'
        or lower("key") like '%.woff2' or lower("key") like '%.woff' or lower("key") like '%.ttf' or lower("key") like '%.otf')`)
      .orderBy('createdAt', 'desc').limit(Math.max(0, Math.floor(opts.limit))).execute();
    return {
      total: rows.length ? Number(rows[0].total) : 0,
      items: rows.map(r => toRecord(r, Buffer.alloc(0))),
    };
  },

  async deleteStorageFile(this: PostgresKyselyStorage, ownerGaii: string, key: string): Promise<boolean> {
    const r = await this.db.deleteFrom('StorageFile').where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async updateFileTagsByKey(this: PostgresKyselyStorage, ownerGaii: string, key: string, tags: string[]): Promise<StorageFileRecord | null> {
    const r = await this.db.updateTable('StorageFile').set({ tags, rowVersion: randomUUID() }).where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    if (Number(r.numUpdatedRows ?? 0) === 0) return null;
    return this.getStorageFile(ownerGaii, key);
  },

  async updateFileVisibility(this: PostgresKyselyStorage, ownerGaii: string, key: string, visibility: StorageFileRecord['visibility'], workspaceRef?: string, expect?: { rowVersion?: string }): Promise<StorageFileRecord | null> {
    const rowVersion = randomUUID();
    const data = workspaceRef === undefined ? { visibility, rowVersion } : { visibility, workspaceRef: workspaceRef || null, rowVersion };
    let q = this.db.updateTable('StorageFile').set(data).where('ownerGaii', '=', ownerGaii).where('key', '=', key);
    if (expect) q = q.where(sql<boolean>`"rowVersion" IS NOT DISTINCT FROM ${expect.rowVersion ?? null}`);
    const r = await q.executeTakeFirst();
    if (Number(r.numUpdatedRows ?? 0) === 0) return null;
    return this.getStorageFile(ownerGaii, key);
  },

  async setStorageFileProvenance(this: PostgresKyselyStorage, ownerGaii: string, key: string, aiProvenanceId: string): Promise<boolean> {
    const r = await this.db.updateTable('StorageFile').set({ aiProvenanceId, rowVersion: randomUUID() })
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async setStorageFileBlobRef(this: PostgresKyselyStorage, ownerGaii: string, key: string, blobRef: string, size: number): Promise<boolean> {
    const r = await this.db.updateTable('StorageFile').set({ blobRef, data: Buffer.alloc(0), rowVersion: randomUUID() })
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key)
      .where('blobRef', 'is', null).where(sql<boolean>`${SIZE} = ${size}`).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async moveStorageFileBytes(this: PostgresKyselyStorage, ownerGaii: string, key: string, move: StorageFileBytesMove): Promise<boolean> {
    // Only the columns that say where the bytes are. The others (visibility, tags, provenance, the
    // workspace binding) are not written at all, and the compare on the version keeps a move from
    // landing on a row that changed after it was read. NULL compares as a value: a row from before
    // migration 0128 has no version until its first write.
    // New content (an approved change to a public file) also replaces what the bytes are, in the same write.
    const c = move.content;
    const r = await this.db.updateTable('StorageFile')
      .set({
        blobRef: move.blobRef ?? null, data: move.data, ...storedFileSize(move.size),
        utf8Verified: move.utf8Verified ?? null, rowVersion: randomUUID(),
        ...(c ? { mimeType: c.mimeType, aiProvenanceId: c.aiProvenanceId ?? null, writtenByApp: c.writtenByApp ?? null, tags: c.tags, createdAt: new Date(c.createdAt) } : {}),
      })
      .where('ownerGaii', '=', ownerGaii).where('key', '=', key)
      .where(sql<boolean>`"rowVersion" IS NOT DISTINCT FROM ${move.expect.rowVersion ?? null}`)
      .where(sql<boolean>`"blobRef" IS NOT DISTINCT FROM ${move.expect.blobRef ?? null}`)
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async storageFileBlobRefsIn(this: PostgresKyselyStorage, refs: string[]): Promise<string[]> {
    if (refs.length === 0) return [];
    const rows = await this.db.selectFrom('StorageFile').select('blobRef').where('blobRef', 'in', refs).execute();
    return rows.map(r => r.blobRef).filter((x): x is string => !!x);
  },

  async listStorageFilesIn(this: PostgresKyselyStorage, opts: { store: string; limit: number; after?: { ownerGaii: string; key: string }; owners?: string[] }): Promise<StorageFileRecord[]> {
    if (opts.owners && opts.owners.length === 0) return [];
    // A store id is compared as the reference's first part, never with LIKE: an owner's identity may
    // hold `_`, which LIKE reads as any character.
    const head = `${opts.store}|`;
    let q = opts.store === 'database'
      ? this.db.selectFrom('StorageFile').select(META_COLUMNS).where('blobRef', 'is', null)
      : this.db.selectFrom('StorageFile').select(META_COLUMNS).where(sql<string>`left("blobRef", ${head.length})`, '=', head);
    if (opts.owners) q = q.where('ownerGaii', 'in', opts.owners);
    if (opts.after) {
      const a = opts.after;
      q = q.where(eb => eb.or([eb('ownerGaii', '>', a.ownerGaii), eb.and([eb('ownerGaii', '=', a.ownerGaii), eb('key', '>', a.key)])]));
    }
    const rows = await q.orderBy('ownerGaii').orderBy('key').limit(Math.max(1, Math.floor(opts.limit))).execute();
    return rows.map(r => toRecord(r, Buffer.alloc(0)));
  },

  async countStorageFilesByStore(this: PostgresKyselyStorage): Promise<{ store: string; count: number; bytes: number }[]> {
    const rows = await this.db.selectFrom('StorageFile')
      .select([
        sql<string>`coalesce(split_part("blobRef", '|', 1), 'database')`.as('store'),
        sql<number>`count(*)`.as('count'), sql<number>`coalesce(sum(${SIZE}), 0)`.as('bytes'),
      ])
      .groupBy(sql`coalesce(split_part("blobRef", '|', 1), 'database')`).execute();
    return rows.map(r => ({ store: r.store, count: Number(r.count), bytes: Number(r.bytes) }));
  },

  // ── Chunked uploads (transient, in-memory — matches the other backends) ──
  async createChunkedUpload(this: PostgresKyselyStorage, record: ChunkedUploadRecord): Promise<ChunkedUploadRecord> {
    return this.chunkedUploads.create(record);
  },
  async getChunkedUpload(this: PostgresKyselyStorage, uploadId: string): Promise<ChunkedUploadRecord | null> {
    return this.chunkedUploads.get(uploadId);
  },
  async addChunk(this: PostgresKyselyStorage, uploadId: string, chunkIndex: number, data: Buffer): Promise<boolean> {
    return this.chunkedUploads.addChunk(uploadId, chunkIndex, data);
  },
  async deleteChunkedUpload(this: PostgresKyselyStorage, uploadId: string): Promise<boolean> {
    return this.chunkedUploads.delete(uploadId);
  },
  async chunkedUploadsHeldBy(this: PostgresKyselyStorage, ownerGaii: string): Promise<{ sessions: number; bytes: number }> {
    return this.chunkedUploads.heldBy(ownerGaii);
  },
  async sweepExpiredChunkedUploads(this: PostgresKyselyStorage): Promise<number> {
    return this.chunkedUploads.sweep();
  },
};
