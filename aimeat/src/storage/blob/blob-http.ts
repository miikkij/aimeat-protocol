/**
 * @file src/storage/blob/blob-http.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The HTTP and XML pieces the S3 and Azure Blob clients share: RFC 3986 encoding of an
 *   object key, reading the few XML elements a listing or an error carries, and turning a failed
 *   answer into a BlobStoreError whose message a person can act on. Both services answer in XML, and
 *   only a handful of elements are ever read, so this reads them by name rather than parsing a tree.
 * @structure uriEncode · xmlEscape · xmlValues · xmlValue · failure · bodyBuffer · bodyRange · bodyText · drain ·
 *   SMALL_BODY_MAX_BYTES · OBJECT_READ_MAX_BYTES (every answer is read under a ceiling)
 * @usage const keys = xmlValues(text, 'Key');
 * @version-history
 *   2026-12-26 — xmlEscape, for the part list that completes an upload in pieces.
 *   2026-12-25 — xmlValues reads each part of the text once, and an error answer is read to its first
 *     64 KB (security review portion 59, F-974ab94f85). bodyBuffer takes the limit of its read, and
 *     bodyRange holds no more than the range asked for (F-c0af0b437c).
 *   v1.0.0 — 2026-10-29 — Initial (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 */
import { BlobStoreError } from './blob-types.js';
import { readBodyCapped, readBodyPrefix, readTextCapped } from '../../utils/read-capped.js';
import { logger } from '../../utils/logger.js';

/**
 * RFC 3986 percent-encoding: every byte except `A-Z a-z 0-9 - _ . ~`. encodeURIComponent leaves
 * `! ' ( ) *` alone, and a signature computed over a path that the server encodes differently is
 * refused, so those five are encoded here too. `keepSlash` leaves `/` as it is, for an object key.
 */
export function uriEncode(s: string, keepSlash: boolean): string {
  const out = encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return keepSlash ? out.replace(/%2F/g, '/') : out;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlDecode(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-fA-F]+));/g, (_m, name: string, dec?: string, hex?: string) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name]);
}

/** Text as the content of an XML element of a request. */
export function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The text of every `<tag>…</tag>` in `xml`, in order. An element that holds other elements (one
 * `<Contents>` of a listing) is read with `raw`, so its inner values are decoded once, when they are
 * read, and a key containing `&amp;lt;` does not turn into `<`.
 *
 * Another server wrote the text, so each part of it is read once: from an opening tag to the closing
 * tag after it, and on from there. An opening tag with no closing tag after it ends the read, since no
 * later one can have a closing tag either. utils/html-blocks.ts elementBodies reads a page the same way,
 * but by HTML's rules (any case, attributes); these names are exact.
 */
export function xmlValues(xml: string, tag: string, raw = false, max = Infinity): string[] {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const out: string[] = [];
  let at = xml.indexOf(open);
  while (at !== -1 && out.length < max) {
    const start = at + open.length;
    const end = xml.indexOf(close, start);
    if (end === -1) break;
    const text = xml.slice(start, end);
    out.push(raw ? text : xmlDecode(text));
    at = xml.indexOf(open, end + close.length);
  }
  return out;
}

export function xmlValue(xml: string, tag: string): string | undefined {
  return xmlValues(xml, tag, false, 1)[0];
}

/** The text without the full stops at its end, read from the end: a pattern such as `\.+$` starts again
 *  at every full stop of a long row that is not at the end. */
function withoutLastStops(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '.') end--;
  return s.slice(0, end);
}

/**
 * A BlobStoreError for an answer that was not a success. The store's own code (`AccessDenied`,
 * `AuthenticationFailed`, `NoSuchBucket`, `ContainerNotFound`) is kept, because it is what tells an
 * operator which setting is wrong; the status alone does not. Both services write the code and the
 * message at the beginning, so only the first ERROR_BODY_MAX_BYTES are read.
 */
export async function failure(res: Response, what: string, where: string): Promise<BlobStoreError> {
  let text = '';
  try {
    text = (await readBodyPrefix(res, ERROR_BODY_MAX_BYTES)).toString('utf8');
  } catch (err) {
    // The status below is still reported; only the store's own code and message are missing.
    logger.warn('file store: an error answer could not be read', { where, status: res.status, error: err instanceof Error ? err.message : String(err) });
  }
  const code = xmlValue(text, 'Code') ?? res.headers.get('x-ms-error-code') ?? `HTTP_${res.status}`;
  const message = xmlValue(text, 'Message')?.split('\n')[0].trim();
  const detail = message && withoutLastStops(message);
  return new BlobStoreError(`${what} failed at ${where}: ${res.status} ${code}${detail ? ` (${detail})` : ''}`, res.status, code);
}

/** How much of an error answer is read. */
const ERROR_BODY_MAX_BYTES = 64 * 1024;

/** The most a listing page may hold. */
export const SMALL_BODY_MAX_BYTES = 8 * 1024 * 1024;

/** The largest object any whole read takes: 5 GiB, the most one S3 PUT (and so one write here) can
 *  store. The caller names its own, smaller limit for the object it reads. */
export const OBJECT_READ_MAX_BYTES = 5 * 1024 * 1024 * 1024;

/**
 * An object's bytes, at most `maxBytes` of them: the caller says how large the object may be, from the
 * file's row or its own write. A larger answer is refused as soon as it passes the limit.
 */
export async function bodyBuffer(res: Response, where: string, maxBytes: number): Promise<Buffer> {
  const most = Math.min(maxBytes, OBJECT_READ_MAX_BYTES);
  const body = await readBodyCapped(res, most);
  if (body === null) throw new BlobStoreError(`An object at ${where} is larger than ${most} bytes`, res.status, 'TOO_LARGE');
  return body;
}

/**
 * The bytes `start` to `start + length` from the answer to a range request; never more than `length`
 * bytes are held. A server that ignores the range answers 200 with the whole object: the bytes before
 * the range are dropped as they arrive, and the read stops at its end.
 */
export async function bodyRange(res: Response, where: string, start: number, length: number): Promise<Buffer> {
  if (res.status !== 200) return bodyBuffer(res, where, length);
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let skip = start;
  let room = length;
  while (room > 0) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts);
    if (value.byteLength <= skip) { skip -= value.byteLength; continue; }
    const part = value.subarray(skip, skip + room);
    skip = 0;
    room -= part.byteLength;
    parts.push(part);
  }
  await reader.cancel().catch(err => logger.warn('file store: closing an answer after its range failed', { where, error: String(err) }));
  return Buffer.concat(parts);
}

/** A listing's XML, read under SMALL_BODY_MAX_BYTES. */
export async function bodyText(res: Response, where: string): Promise<string> {
  const text = await readTextCapped(res, SMALL_BODY_MAX_BYTES);
  if (text === null) throw new BlobStoreError(`A listing from ${where} is larger than ${SMALL_BODY_MAX_BYTES} bytes`, res.status, 'TOO_LARGE');
  return text;
}

/** Read and drop an answer whose body says nothing (a stored object's ETag, a 404), so the
 *  connection goes back to the pool. Bounded, so a store that answers with megabytes cannot hold us. */
export async function drain(res: Response): Promise<void> {
  await readBodyPrefix(res, 64 * 1024);
}
