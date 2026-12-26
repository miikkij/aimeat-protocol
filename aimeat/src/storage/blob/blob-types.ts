/**
 * @file src/storage/blob/blob-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes shared by the object stores a stored file's bytes can live in (S3 and Azure
 *   Blob), and the reference a StorageFile row keeps to its object. A row with a `blobRef` holds no
 *   bytes of its own: the bytes are one object in the store the reference names.
 *
 *   THE REFERENCE. `<storeId>|<objectKey>`. `storeId` is `node:s3` or `node:azure` for the store the
 *   operator set for the whole node, or `owner:<ghii>` for the store one person connected. The
 *   reference names the store by its role and not by its bucket, so an operator who copies every
 *   object to a new bucket under the same keys and points the node at it changes nothing in the
 *   database. The object key is new for every write (a random id under the store's prefix), so a
 *   re-upload never overwrites the object an older download handle was minted for.
 * @structure BlobSpec · S3Spec · AzureSpec · BlobFetch · BlobStore · BlobListPage · PieceUpload · strongEtag ·
 *   BlobStoreError · formatBlobRef · parseBlobRef · nodeStoreId · ownerStoreId
 * @usage
 *   const ref = formatBlobRef(nodeStoreId('s3'), 'aimeat/files/1f0c…');
 *   const { storeId, objectKey } = parseBlobRef(row.blobRef)!;
 * @version-history
 *   2026-12-26 — startPieces, unfinishedUploads and abortUpload; head() tells the etag and getRange()
 *     takes one (a file moves between stores in pieces, blob-pieces.ts).
 *   2026-12-25 — get() names the most it may read (security review portion 59, F-c0af0b437c).
 *   v1.2.0 — 2026-12-13 — signedWriteHeaders adds if-none-match: *, which a write address needs (review
 *     in portions, unit M2).
 *   v1.1.0 — 2026-10-31 — head() and signedUrl() on a store, SignedObjectOp, signedWriteHeaders and
 *     attachmentDisposition: a large file goes from the client to the store and back without passing
 *     through the node (wish-suuret-tiedostot-virtaavat-aimeat-io-n-l-pi-ilman-koko-tiedo).
 *   v1.0.0 — 2026-10-29 — Initial (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 */

/** An S3-compatible store: AWS S3, Cloudflare R2, Hetzner, Backblaze B2, SeaweedFS, MinIO. */
export interface S3Spec {
  kind: 's3';
  /** `https://host[:port]`. Empty for AWS, which is then `https://s3.<region>.amazonaws.com`. */
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** For temporary AWS credentials only. */
  sessionToken?: string;
  /** `<endpoint>/<bucket>/<key>` instead of `<bucket>.<endpoint>/<key>`. Default: on with an endpoint. */
  pathStyle?: boolean;
}

/** An Azure Blob Storage container. One of `accountKey` and `sasToken` is set. */
export interface AzureSpec {
  kind: 'azure';
  accountName: string;
  container: string;
  /** Base64 account key: requests are signed with Shared Key. */
  accountKey?: string;
  /** A container SAS (`sv=…&sig=…`, no leading `?`): appended to every request instead of signing. */
  sasToken?: string;
  /** The blob service address. Default `https://<account>.blob.core.windows.net`; Azurite is
   *  `http://127.0.0.1:10000/<account>`. */
  endpoint?: string;
}

export type BlobSpec = S3Spec | AzureSpec;

/** The HTTP client a store sends through. The node's own store uses fetch; a store a person connected
 *  goes through safeFetch, so a configured address cannot reach the node's private network. */
export type BlobFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: Buffer }) => Promise<Response>;

export interface BlobListPage {
  objects: { key: string; lastModified: string; size: number }[];
  /** Pass back to list() for the next page; absent on the last page. */
  next?: string;
}

/** One container of objects. Keys are full object keys; the caller adds its prefix. */
export interface BlobStore {
  readonly kind: BlobSpec['kind'];
  /** What a person reads in a message: `s3 bucket "x" at host` or `azure container "x" in account y`. */
  describe(): string;
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  /** The whole object, or null when there is none. An object larger than `maxBytes` throws a
   *  BlobStoreError with code TOO_LARGE, and no more than that is read: a store a person connected
   *  answers what its server likes, so the caller says how large the object may be. */
  get(key: string, maxBytes: number): Promise<Buffer | null>;
  /** `length` bytes from byte `start`; shorter at the end of the object, empty past it; null when
   *  there is no object. Never more than `length` bytes are held. With `etag` (from head()) the read is
   *  refused when the object is another one by now, so parts of two objects are never put together. */
  getRange(key: string, start: number, length: number, etag?: string): Promise<Buffer | null>;
  /** Removes the object. An object that is already gone is not an error. */
  delete(key: string): Promise<void>;
  list(prefix: string, next?: string): Promise<BlobListPage>;
  /** The object's size and content type, or null when there is none. `etag` names these exact bytes,
   *  when the store gives a strong one. */
  head?(key: string): Promise<{ size: number; contentType: string; etag?: string } | null>;
  /** Begin writing one object in pieces (S3 multipart upload, Azure blocks); null when this store
   *  cannot, and the caller writes the object whole. blob-pieces.ts is the caller. */
  startPieces?(key: string, contentType: string): Promise<PieceUpload | null>;
  /** The uploads in pieces under `prefix` that were begun and neither completed nor aborted. Absent
   *  where the store removes them by itself (Azure). */
  unfinishedUploads?(prefix: string, next?: string): Promise<{ uploads: { key: string; id: string; startedAt: string }[]; next?: string }>;
  /** Abort one of them, which removes its pieces. One that is already gone is not an error. */
  abortUpload?(key: string, id: string): Promise<void>;
  /** A time-limited address that reads or writes this one object straight from the store, without
   *  the node in between; null when the store's credentials cannot sign one (an Azure store connected
   *  with a SAS instead of the account key). */
  signedUrl?(key: string, op: SignedObjectOp): string | null;
}

/** One object on its way to a store in pieces. The object exists only after complete(). */
export interface PieceUpload {
  /** The next piece, in order. */
  put(piece: Buffer): Promise<void>;
  complete(): Promise<void>;
  /** Remove every piece, and the object when complete() had made it before its answer was lost. */
  abort(): Promise<void>;
}

/** The etag of an answer when it names the exact bytes; a weak one (`W/`) does not, and If-Match refuses it. */
export function strongEtag(headers: Headers): { etag?: string } {
  const etag = headers.get('etag');
  return etag && !etag.startsWith('W/') ? { etag } : {};
}

/** What a signed object address allows.A write address creates or replaces one object; a read address
 *  names the type and download name the store answers with. */
export type SignedObjectOp =
  | { kind: 'write'; expiresInSec: number; contentType: string }
  | { kind: 'read'; expiresInSec: number; contentType?: string; filename?: string };

/** The headers a client sends with its PUT to a signed write address of a store of this kind. Azure
 *  refuses a blob write without x-ms-blob-type. */
export function signedWriteHeaders(kind: BlobSpec['kind'], contentType: string): Record<string, string> {
  // `if-none-match: *` makes the write address write once: S3 signs it into the address, so a PUT
  // without it is refused, and Azure refuses an overwrite with it (and its SAS grants create only).
  return kind === 'azure'
    ? { 'x-ms-blob-type': 'BlockBlob', 'content-type': contentType, 'if-none-match': '*' }
    : { 'content-type': contentType, 'if-none-match': '*' };
}

/** `attachment; filename="…"` with the RFC 6266 `filename*` form for a name outside ASCII. */
export function attachmentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** A store answered something other than success. `status` is the HTTP status, 0 when none came. */
export class BlobStoreError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'BlobStoreError';
  }
}

/** `node:s3` or `node:azure`: the kind is part of the name, so an operator who sends new files back to
 *  the database (or to the other kind) still has the old files read with the settings they were
 *  written with. */
export function nodeStoreId(kind: BlobSpec['kind']): string {
  return `node:${kind}`;
}

export function ownerStoreId(ownerGhii: string): string {
  return `owner:${ownerGhii}`;
}

export function formatBlobRef(storeId: string, objectKey: string): string {
  return `${storeId}|${objectKey}`;
}

/** The store and object a reference names, or null for a value that is not a reference. */
export function parseBlobRef(ref: string | null | undefined): { storeId: string; objectKey: string } | null {
  if (!ref) return null;
  const bar = ref.indexOf('|');
  if (bar <= 0 || bar === ref.length - 1) return null;
  return { storeId: ref.slice(0, bar), objectKey: ref.slice(bar + 1) };
}
