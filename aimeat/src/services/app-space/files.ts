/**
 * @file src/services/app-space/files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files of an app's own space: list, read, upload (inline, or an upload address for
 *   a file too large to send in a call) and delete, for every surface. decideAppSpace (./access.ts)
 *   decides each act first.
 *
 *   ONE WRITE PATH. A file is stored through writeStorageFile with the space as its owner
 *   (`app:<appId>` or `app:<appId>~draft`), so the per-file limit, the store, the bytes and the change
 *   events are the ones every file has. services/quota/quota.ts asks the app space quota for such an owner;
 *   writeStorageFile refuses a text file holding a key and leaves out the side effects made for a
 *   person's namespace (stored-files/write.ts).
 *
 *   FENCES (plan G1 to G3): every file is `private` and stored under `appspace/<path>`; the audience of
 *   a path comes from the app's data map, never from the file row.
 * @structure SPACE_FILE_PREFIX · isSpacePath · listSpaceFiles · locateSpaceFile · spaceFileDetails ·
 *   uploadSpaceFile · spaceUploadUrl · deleteSpaceFile
 * @usage const out = await uploadSpaceFile(deps, { caller, appId, path: 'art/ship.png', data, mimeType });
 * @version-history
 *   v1.5.0 — 2026-12-30 — A file is stored only while the app owner's account and the writer's stand.
 *   v1.4.0 — 2026-12-22 — A list's cursor names no path its reader may not read (F-cfdd119996), and
 *     locateSpaceFile says whether a cache may share the answer (security review portion 30).
 *   v1.3.0 — 2026-12-15 — spaceFileDetails: a file's details and the text of a small text file, the answer
 *     aimeat_app_space_read gave in its own handler, for that tool and GET .../space/files/{path}?details=true,
 *     which the CLI dispatch reads (it had fetched the bytes and parsed them as JSON). It replaces
 *     readSpaceFile and reads the bytes only for that text.
 *   v1.2.0 — 2026-12-14 — locateSpaceFile: the access decision and the file's metadata without its
 *     bytes, so the GET route answers byte ranges; readSpaceFile builds on it for the MCP read.
 *   v1.1.0 — 2026-12-13 — The upload address and the inline upload name the writer (`provenance.actor`,
 *     the caller's principal). The token's subject stays the space; without an actor the PUT asked
 *     the space as if it were an account and refused every upload address
 *     (wish-sovelluksen-omaan-tilaan-voi-ladata-suuren-tiedoston-latauso).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import { APP_SPACE_PREFIX, appSpaceOwner } from '../../utils/app-id.js';
import { decideAppSpace, type AppSpaceAsk } from './access.js';
import { audienceOfPart } from '../data-map-record/app-space-parts.js';
import { writeStorageFile, removeStorageFile, mintStorageUploadUrl } from '../stored-files/write.js';
import { fileAccountsNow } from '../stored-files/accounts.js';
import { recordSpaceOperatorRead } from './audit.js';
import { cursorAfter, listCursor } from './internal/list-cursor.js';
import { SPACE_FILE_PREFIX } from '../app-space-record/prefixes.js';

export { SPACE_FILE_PREFIX };
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const LIST_DEFAULT = 100;
const LIST_MAX = 500;

/** A path an app space takes: segments of letters, digits, `.`, `_` and `-` joined by `/`, at most 300. */
export function isSpacePath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 300) return false;
  return path.split('/').every(s => SEGMENT.test(s) && s !== '..');
}

type Deps = { storage: Storage; config: AimeatConfig };
type Refusal = { ok: false; status: number; code: string; message: string };
type Ask = Omit<AppSpaceAsk, 'act' | 'part'>;

/**
 * The principal that writes, never the space: an app space is no principal (access.ts), so a file
 * written in it names the person, agent or app token that wrote it, as a key written in it does
 * (memory.ts provenanceForWrite).
 */
const writerOf = (ask: Ask) => ({ actor: ask.caller.principal, scopes: ask.caller.scopes, pipeline: 'app-space.files' });

const badPath = (path: unknown): Refusal => ({
  ok: false, status: 400, code: 'INVALID_INPUT',
  message: `"${String(path).slice(0, 80)}" is not an app space path: folders and a file name of letters, digits, ".", "_" and "-", joined by "/", at most 300 characters.`,
});

export interface SpaceFileMeta { path: string; size: number; mime_type: string; created_at: string; audience: string | null }

const metaOf = (f: StorageFileRecord, audience: string | null): SpaceFileMeta => ({
  path: f.key.slice(SPACE_FILE_PREFIX.length), size: f.size, mime_type: f.mimeType, created_at: f.createdAt, audience,
});

/** One page of files under a folder, without their bytes. */
export async function listSpaceFiles(
  deps: Deps, ask: Ask & { folder?: string; limit?: number; cursor?: string },
): Promise<{ ok: true; side: string; items: SpaceFileMeta[]; next_cursor: string | null } | Refusal> {
  const folder = ask.folder ?? '';
  if (folder && !isSpacePath(folder.replace(/\/$/, ''))) return badPath(folder);
  const d = await decideAppSpace(deps, { ...ask, act: 'read', part: { kind: 'files', path: folder } });
  if (!d.ok) return d;
  if (d.operatorRead) await recordSpaceOperatorRead(deps.storage, d.app, ask.caller.principal, { kind: 'files', path: folder });
  const limit = Math.min(Math.max(1, Math.floor(ask.limit ?? LIST_DEFAULT)), LIST_MAX);
  const owner = appSpaceOwner(d.app.appId, d.side);
  const after = await cursorAfter(deps, owner, ask.cursor, isSpacePath);
  const rows = await deps.storage.listStorageFilesPage(owner, {
    prefix: SPACE_FILE_PREFIX + folder, limit: limit + 1, ...(after ? { after: SPACE_FILE_PREFIX + after } : {}),
  });
  const page = rows.slice(0, limit);
  const items: SpaceFileMeta[] = [];
  for (const f of page) {
    const path = f.key.slice(SPACE_FILE_PREFIX.length);
    const audience = d.side === 'live' ? audienceOfPart(d.space, { kind: 'files', path }) : null;
    if (audience && !d.reads.includes(audience)) continue;
    items.push(metaOf(f, audience));
  }
  const last = rows.length > limit ? page[page.length - 1]?.key.slice(SPACE_FILE_PREFIX.length) : undefined;
  return {
    ok: true, side: d.side, items,
    next_cursor: last ? await listCursor(deps, owner, last, items[items.length - 1]?.path === last) : null,
  };
}

/**
 * One file the caller may read, as its metadata and where its bytes are (`owner`, `key`), without the
 * bytes: the route serves it through serveStoredFile, which reads a range as a range. `shared` says
 * every reader gets this answer, so a cache may keep it: a public part of the live side, of an app the
 * operator did not hide.
 */
export async function locateSpaceFile(
  deps: Deps, ask: Ask & { path: string },
): Promise<{ ok: true; side: string; file: StorageFileRecord; audience: string | null; shared: boolean; owner: string; key: string } | Refusal> {
  if (!isSpacePath(ask.path)) return badPath(ask.path);
  const d = await decideAppSpace(deps, { ...ask, act: 'read', part: { kind: 'files', path: ask.path } });
  if (!d.ok) return d;
  if (d.operatorRead) await recordSpaceOperatorRead(deps.storage, d.app, ask.caller.principal, { kind: 'files', path: ask.path });
  const owner = appSpaceOwner(d.app.appId, d.side);
  const key = SPACE_FILE_PREFIX + ask.path;
  const file = await deps.storage.getStorageFileMeta(owner, key);
  if (!file) return spaceFileMissing(ask.path, d.side);
  return { ok: true, side: d.side, file, audience: d.audience, shared: d.side === 'live' && d.audience === 'public' && !d.closed, owner, key };
}

const spaceFileMissing = (path: string, side: string): Refusal =>
  ({ ok: false, status: 404, code: 'NOT_FOUND', message: `This app space holds no file "${path}" on its ${side} side.` });

/** A text file this size or smaller is answered with its text. */
const INLINE_TEXT_MAX = 100 * 1024;
const TEXT_TYPE = /^(text\/|application\/(json|xml|javascript|csv)|image\/svg\+xml)/i;

export interface SpaceFileDetails {
  side: string; path: string; size: number; mime_type: string; audience: string | null; url: string; text?: string;
}

/**
 * One file's details, as aimeat_app_space_read and GET .../space/files/{path}?details=true answer
 * them: its side, size, type, audience and address, and the text of a text file of at most 100 kB.
 * The bytes are read only for that text.
 */
export async function spaceFileDetails(
  deps: Deps, ask: Ask & { path: string },
): Promise<{ ok: true; details: SpaceFileDetails } | Refusal> {
  const at = await locateSpaceFile(deps, ask);
  if (!at.ok) return at;
  const inline = at.file.size <= INLINE_TEXT_MAX && TEXT_TYPE.test(at.file.mimeType);
  const bytes = inline ? (await deps.storage.getStorageFile(at.owner, at.key))?.data : undefined;
  if (inline && !bytes) return spaceFileMissing(ask.path, at.side);
  const url = `${deps.config.baseUrl}/v1/apps/${ask.appId}/space/files/${ask.path.split('/').map(encodeURIComponent).join('/')}${at.side === 'draft' ? '?side=draft' : ''}`;
  return {
    ok: true,
    details: {
      side: at.side, path: ask.path, size: at.file.size, mime_type: at.file.mimeType, audience: at.audience, url,
      ...(bytes ? { text: Buffer.from(bytes).toString('utf8') } : {}),
    },
  };
}

/** Store one file whose bytes the caller sent. */
export async function uploadSpaceFile(
  deps: Deps, ask: Ask & { path: string; data: Buffer; mimeType?: string },
): Promise<{ ok: true; side: string; file: SpaceFileMeta } | Refusal> {
  if (!isSpacePath(ask.path)) return badPath(ask.path);
  // Read before the decision: the file is stored only while the app owner's account and the writer's stand.
  const accounts = await fileAccountsNow(deps.storage, APP_SPACE_PREFIX + ask.appId, ask.caller.principal);
  const d = await decideAppSpace(deps, { ...ask, act: 'write', part: { kind: 'files', path: ask.path } });
  if (!d.ok) return d;
  const out = await writeStorageFile(deps, appSpaceOwner(d.app.appId, d.side), {
    accounts,
    key: SPACE_FILE_PREFIX + ask.path, data: ask.data, mimeType: ask.mimeType, visibility: 'private',
    provenance: writerOf(ask),
  });
  if (!out.ok) return out;
  return { ok: true, side: d.side, file: metaOf(out.file, null) };
}

/**
 * An upload address for one file too large to send in a call: the client PUTs the bytes there within
 * the hour. Who may write was decided now; the quota and the key check run when the bytes land.
 */
export async function spaceUploadUrl(
  deps: Deps, ask: Ask & { path: string; mimeType?: string },
): Promise<{ ok: true; side: string; upload_url: string; content_type: string; max_bytes: number; expires_in_seconds: number } | Refusal> {
  if (!isSpacePath(ask.path)) return badPath(ask.path);
  const d = await decideAppSpace(deps, { ...ask, act: 'write', part: { kind: 'files', path: ask.path } });
  if (!d.ok) return d;
  // The writer rides in the token as its actor: the PUT asks whether that writer still exists and
  // still writes this side (services/upload/principal.ts), and the file records who wrote it.
  const out = await mintStorageUploadUrl(deps, appSpaceOwner(d.app.appId, d.side), {
    key: SPACE_FILE_PREFIX + ask.path, mimeType: ask.mimeType, visibility: 'private',
    provenance: writerOf(ask),
  });
  if (!out.ok) return out;
  return { ok: true, side: d.side, upload_url: out.uploadUrl, content_type: out.contentType, max_bytes: out.maxBytes, expires_in_seconds: out.expiresInSeconds };
}

export async function deleteSpaceFile(
  deps: Deps, ask: Ask & { path: string },
): Promise<{ ok: true; side: string; path: string } | Refusal> {
  if (!isSpacePath(ask.path)) return badPath(ask.path);
  const d = await decideAppSpace(deps, { ...ask, act: 'delete', part: { kind: 'files', path: ask.path } });
  if (!d.ok) return d;
  const out = await removeStorageFile(deps, appSpaceOwner(d.app.appId, d.side), SPACE_FILE_PREFIX + ask.path);
  if (!out.ok) {
    return out.code === 'NOT_FOUND'
      ? { ok: false, status: 404, code: 'NOT_FOUND', message: `This app space holds no file "${ask.path}" on its ${d.side} side.` }
      : out;
  }
  return { ok: true, side: d.side, path: ask.path };
}
