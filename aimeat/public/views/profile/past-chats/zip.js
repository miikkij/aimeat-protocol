/**
 * @file public/views/profile/past-chats/zip.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the entries of a ZIP file in the browser, without a library: the export a person
 *   downloads from ChatGPT or Claude is a ZIP, and it is read here so that the file itself never
 *   leaves the person's computer.
 *
 *   Only the list at the end of the file and the entries asked for are read into memory, so the
 *   pictures and recordings of a large export cost nothing. A ZIP64 archive and an encrypted entry are
 *   not read: ZipError says which, and the page asks for the unpacked file instead.
 * @structure ZipError · zipEntries(blob)
 * @usage const entries = await zipEntries(file); const text = await entries[0].text();
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */

/** Why a file could not be read: 'not-zip', 'too-large' (ZIP64), 'locked' or 'method'. */
export class ZipError extends Error {
  constructor(code) { super(`zip: ${code}`); this.code = code; }
}

const END_SIGNATURE = 0x06054b50;
const ENTRY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_BYTES = 22;
/** The end record may be followed by a comment of at most this many bytes. */
const MAX_COMMENT = 0xffff;
const ZIP64_MARK = 0xffffffff;

const viewOf = async (blob, from, to) => new DataView(await blob.slice(from, to).arrayBuffer());

async function inflate(blob) {
  const stream = blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).blob();
}

/**
 * The entries of a ZIP file: each with its `name`, its unpacked `size` and `text()`, which reads it.
 * @param {Blob} blob
 * @returns {Promise<{ name: string, size: number, text: () => Promise<string> }[]>}
 */
export async function zipEntries(blob) {
  const tailFrom = Math.max(0, blob.size - END_BYTES - MAX_COMMENT);
  const tail = await viewOf(blob, tailFrom, blob.size);
  let end = -1;
  for (let i = tail.byteLength - END_BYTES; i >= 0; i--) {
    if (tail.getUint32(i, true) === END_SIGNATURE) { end = i; break; }
  }
  if (end < 0) throw new ZipError('not-zip');
  const count = tail.getUint16(end + 10, true);
  const listSize = tail.getUint32(end + 12, true);
  const listFrom = tail.getUint32(end + 16, true);
  if (listFrom === ZIP64_MARK || count === 0xffff) throw new ZipError('too-large');

  const list = await viewOf(blob, listFrom, listFrom + listSize);
  const utf8 = new TextDecoder();
  const out = [];
  for (let at = 0, n = 0; n < count && at + 46 <= list.byteLength; n++) {
    if (list.getUint32(at, true) !== ENTRY_SIGNATURE) throw new ZipError('not-zip');
    const flags = list.getUint16(at + 8, true);
    const method = list.getUint16(at + 10, true);
    const packed = list.getUint32(at + 20, true);
    const size = list.getUint32(at + 24, true);
    const nameLength = list.getUint16(at + 28, true);
    const local = list.getUint32(at + 42, true);
    const name = utf8.decode(new Uint8Array(list.buffer, list.byteOffset + at + 46, nameLength));
    at += 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true);
    out.push({ name, size, text: () => entryText(blob, { flags, method, packed, size, local }) });
  }
  return out;
}

async function entryText(blob, { flags, method, packed, size, local }) {
  if (flags & 1) throw new ZipError('locked');
  if (packed === ZIP64_MARK || size === ZIP64_MARK || local === ZIP64_MARK) throw new ZipError('too-large');
  const head = await viewOf(blob, local, local + 30);
  if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL_SIGNATURE) throw new ZipError('not-zip');
  // The name and the extra field may differ in length from the ones in the list, so they are read here.
  const from = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const body = blob.slice(from, from + packed);
  if (method === 0) return body.text();
  if (method === 8) return (await inflate(body)).text();
  throw new ZipError('method');
}
