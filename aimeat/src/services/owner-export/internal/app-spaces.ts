/**
 * @file src/services/owner-export/internal/app-spaces.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app spaces a person owns, for their data export: every app whose identity names
 *   them as its owner (AppIdentity.ownerGhii), an organism's app included, since the organism's app is
 *   held by its responsible person. For each, both sides: the keys with their values, the files'
 *   metadata with the address that serves their bytes, and the rows of every row space. The JSON
 *   export (account-sections.ts) carries them inline; the ZIP job (build.ts) writes the keys and rows
 *   as NDJSON files and the files' bytes, under the parts `memories` and `files`.
 *
 *   EVERY READ IS A PAGE. The apps, the keys, the files and the rows are read 200 at a time, by a key
 *   or a cursor, never as one list; nothing here holds more than one page.
 *
 *   A ROW'S AUTHOR STAYS OUT. Rows other people wrote are content of the app the owner holds, so they
 *   are in the export; whose they are is not. A row carries `mine` (the owner wrote it), as a reader
 *   who does not build the app sees it, and never the author's identity: the export names other
 *   people only where they are the person's own relationship (a contact, a counterparty, who used a
 *   consent), never as the authors of content in a place the person runs; posts others wrote on a
 *   board are left out of the export the same way (account-sections.ts). An author erases their own
 *   rows with their account; a copy naming them would outlive that.
 *
 *   ONLY THE SPACE'S OWN CONTENT. Keys under `appspace.` and files under `appspace/`
 *   (prefixes.ts), the same content the space totals count.
 * @structure ownedAppSpaces · appSpaceHead · spaceKeyPages · spaceFilePages · spaceFileUrl ·
 *   spaceRowPages · measureAppSpaces
 * @usage for await (const app of ownedAppSpaces(storage, ghii)) for await (const k of spaceKeyPages(storage, app.appId)) …
 * @version-history
 *   v1.0.0 — 2026-12-09 — Initial: the export carried no app space (app space phase 5).
 */
import type { Storage, StorageFileRecord } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import { appSpaceOwner, type AppSpaceSide } from '../../../utils/app-id.js';
import { SPACE_FILE_PREFIX, SPACE_KEY_PREFIX } from '../../app-space-record/prefixes.js';

/** Items read per page. */
const PAGE = 200;
const SIDES: readonly AppSpaceSide[] = ['live', 'draft'];

/** Every app this person owns that has a space, in id order, a page of ids at a time. */
export async function* ownedAppSpaces(storage: Storage, ghii: string): AsyncGenerator<AppIdentityRow> {
  let after: string | undefined;
  for (;;) {
    const ids = await storage.listAppIdsOfOwner(ghii, { limit: PAGE, ...(after ? { after } : {}) });
    for (const id of ids) {
      const app = await storage.getAppIdentity(id);
      if (app) yield app;
    }
    if (ids.length < PAGE) return;
    after = ids[ids.length - 1];
  }
}

/** What names one app space in the export. */
export function appSpaceHead(app: AppIdentityRow) {
  return { app_id: app.appId, app: `${app.ownerName}/${app.filename}`, organism_id: app.organismId ?? null, created_at: app.createdAt };
}

/** Every key of the space with its value, the live side first. */
export async function* spaceKeyPages(storage: Storage, appId: string) {
  for (const side of SIDES) {
    const owner = appSpaceOwner(appId, side);
    let after: string | undefined;
    for (;;) {
      const page = await storage.listMemory(owner, { prefix: SPACE_KEY_PREFIX, limit: PAGE, ...(after !== undefined ? { after } : {}) });
      for (const r of page) {
        yield { side, key: r.key.slice(SPACE_KEY_PREFIX.length), value: r.value, version: r.version, created_at: r.createdAt, updated_at: r.updatedAt };
      }
      if (page.length < PAGE) break;
      after = page[page.length - 1].key;
    }
  }
}

/** The address that serves one file's bytes (routes/apps/app-space.ts), for its owner signed in. */
export function spaceFileUrl(baseUrl: string, appId: string, side: AppSpaceSide, path: string): string {
  const p = path.split('/').map(encodeURIComponent).join('/');
  return `${baseUrl}/v1/apps/${encodeURIComponent(appId)}/space/files/${p}${side === 'draft' ? '?side=draft' : ''}`;
}

/** One file as the export lists it: its metadata and the address of its bytes. */
function fileView(baseUrl: string, appId: string, side: AppSpaceSide, f: StorageFileRecord) {
  const path = f.key.slice(SPACE_FILE_PREFIX.length);
  return { side, path, size: f.size, mime_type: f.mimeType, created_at: f.createdAt, download: spaceFileUrl(baseUrl, appId, side, path) };
}

/** Every file of the space, both sides, with the record the ZIP job reads the bytes by. */
export async function* spaceFileRecords(storage: Storage, appId: string): AsyncGenerator<{ side: AppSpaceSide; owner: string; file: StorageFileRecord }> {
  for (const side of SIDES) {
    const owner = appSpaceOwner(appId, side);
    let after: string | undefined;
    for (;;) {
      const page = await storage.listStorageFilesPage(owner, { prefix: SPACE_FILE_PREFIX, limit: PAGE, ...(after ? { after } : {}) });
      for (const file of page) yield { side, owner, file };
      if (page.length < PAGE) break;
      after = page[page.length - 1].key;
    }
  }
}

/** Every file of the space as the export lists it, without its bytes. */
export async function* spaceFilePages(storage: Storage, baseUrl: string, appId: string) {
  for await (const { side, file } of spaceFileRecords(storage, appId)) yield fileView(baseUrl, appId, side, file);
}

/** Every row of every row space of the app, both sides, oldest first, with `mine` and never the author. */
export async function* spaceRowPages(storage: Storage, appId: string, ghii: string) {
  for (const s of await storage.appRowStats(appId)) {
    let cursor: string | undefined;
    for (;;) {
      const page = await storage.listAppRows({ appId, side: s.side, space: s.space, order: 'asc', limit: PAGE, ...(cursor ? { cursor } : {}) });
      for (const r of page.rows) {
        yield {
          side: r.side, space: r.space, row_id: r.rowId, body: r.body, rank: r.rank, mine: r.author === ghii,
          occurred_at: r.occurredAt, created_at: r.createdAt, updated_at: r.updatedAt,
        };
      }
      if (!page.cursor || page.rows.length === 0) break;
      cursor = page.cursor;
    }
  }
}

/**
 * What the person's app spaces add to the export's parts, measured from the space totals (no value
 * and no byte read): the keys and rows go with `memories`, the files with `files`.
 */
export async function measureAppSpaces(storage: Storage, ghii: string): Promise<{ records: { count: number; bytes: number }; files: { count: number; bytes: number } }> {
  const out = { records: { count: 0, bytes: 0 }, files: { count: 0, bytes: 0 } };
  let after: string | undefined;
  for (;;) {
    const ids = await storage.listAppIdsOfOwner(ghii, { limit: PAGE, ...(after ? { after } : {}) });
    for (const t of await storage.appSpaceTotalsFor(ids)) {
      out.records.count += t.keys + t.rows;
      out.records.bytes += t.keyBytes + t.rowBytes;
      out.files.count += t.files;
      out.files.bytes += t.fileBytes;
    }
    if (ids.length < PAGE) return out;
    after = ids[ids.length - 1];
  }
}
