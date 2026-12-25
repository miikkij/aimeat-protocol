/**
 * @file src/services/node-backup/container.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The file format of a node backup, written and read as a stream so its size never has to
 *   fit in memory.
 *
 *   THE FILE. A first line that says what the file is, a second line of JSON (the header: which node,
 *   which version, when, whether it is encrypted), then the body. The body is a gzip stream of frames:
 *   one byte of kind, four bytes of length, the payload. A frame is a JSON entry or a piece of bytes
 *   that belongs to the entry before it. The last entry is `end`; a file without it was cut short, and
 *   reading it is an error, never a smaller backup.
 *
 *   A PASSWORD. The body can be encrypted with a key made from a password (scrypt, a random salt per
 *   file). It is cut into chunks, each sealed with AES-256-GCM (utils/aes-gcm.ts). The header, the
 *   chunk's number and whether it is the last one are authenticated with it, so a chunk that was
 *   changed, moved, repeated or dropped does not open. `resealBackup` puts a password on a
 *   file that has none, without reading the frames.
 * @structure BACKUP_MAGIC · BACKUP_FORMAT · BackupHeader · BackupFileError · backupFileAnswer · BackupWriter (entry, bytes, end) · createBackupWriter ·
 *   backupPasswordProblem · newKdf · deriveBackupKey · readBackupHeader · backupKeyFor · openBackup (async iterator of frames) · resealBackup
 * @usage
 *   const w = createBackupWriter(createWriteStream(path), header, key);
 *   await w.entry({ t: 'table', name }); await w.bytes(chunk); await w.end({ rows });
 *   for await (const f of openBackup(path, key)) { if (f.kind === 'entry') … else … }
 * @version-history
 *   v1.1.0 — 2026-12-25 — One answer for a file that cannot be used, and one check of the shortest password.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash, randomBytes, scrypt } from 'node:crypto';
import { createGunzip, createGzip } from 'node:zlib';
import { Transform, type Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { gcmOpen, gcmSeal } from '../../utils/aes-gcm.js';
import { INFLATE_STEP } from '../compression/inflate-step.js';

/** The first line of the file. */
export const BACKUP_MAGIC = 'AIMEAT-NODE-BACKUP';
/** The format this version writes. A reader refuses a higher number. */
export const BACKUP_FORMAT = 1;
/** The plain size of one encrypted chunk. */
const CHUNK = 1024 * 1024;
/** No frame is larger; a length above it is a damaged file, not a reason to allocate. */
const MAX_FRAME = 1024 * 1024 * 1024;
/** Longest header line read. */
const MAX_HEADER = 64 * 1024;
const IV = 12;
const TAG = 16;
/** Before the ciphertext of a chunk: its length and last flag, the IV and the tag. */
const CHUNK_HEAD = 4 + IV + TAG;

export interface BackupKdf { salt: string; n: number; r: number; p: number }

export interface BackupHeader {
  format: number;
  node_id: string;
  /** The server version that wrote the file. */
  version: string;
  created_at: string;
  storage: 'sqlite' | 'postgres-kysely';
  /** Present when the body is encrypted: how the key is made from the password. */
  encrypted?: BackupKdf;
}

export type BackupFileCode = 'NOT_A_BACKUP' | 'NEWER_FORMAT' | 'PASSWORD_REQUIRED' | 'WRONG_PASSWORD' | 'DAMAGED';

/** What is wrong with a backup file, in words the operator can act on. */
export class BackupFileError extends Error {
  constructor(public readonly code: BackupFileCode, message: string) {
    super(message);
    this.name = 'BackupFileError';
  }
}

/** The one HTTP answer for what is wrong with a file: 422 when no request can use it, 409 when another password or a newer server can. */
export function backupFileAnswer(err: BackupFileError): { status: 409 | 422; code: BackupFileCode; message: string } {
  return { status: err.code === 'DAMAGED' || err.code === 'NOT_A_BACKUP' ? 422 : 409, code: err.code, message: err.message };
}

const damaged = (what: string) => new BackupFileError('DAMAGED', `The backup file is damaged or was cut short (${what}). Nothing was changed. Use another copy of the file.`);

// ── The password ─────────────────────────────────────────────────────

/** The shortest password of a backup that leaves the server. A restore takes a file with any password. */
const MIN_BACKUP_PASSWORD = 8;

/** Why a password is not enough for a backup that leaves the server, or null when it is. */
export function backupPasswordProblem(password: string | undefined): string | null {
  return (password ?? '').length >= MIN_BACKUP_PASSWORD ? null
    : `The file holds every person's data and the keys that open it. Give a password of at least ${MIN_BACKUP_PASSWORD} characters; the restore asks for it.`;
}

export function newKdf(): BackupKdf {
  return { salt: randomBytes(16).toString('hex'), n: 131072, r: 8, p: 1 };
}

/** The key of an encrypted file. The parameters come from the file, so they are bounded before use. */
export function deriveBackupKey(password: string, kdf: BackupKdf): Promise<Buffer> {
  const { n, r, p } = kdf;
  if (![n, r, p].every(Number.isInteger) || n < 1024 || n > 1048576 || (n & (n - 1)) !== 0 || r < 1 || r > 16 || p < 1 || p > 4) {
    return Promise.reject(damaged('its password settings'));
  }
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), Buffer.from(kdf.salt, 'hex'), 32, { N: n, r, p, maxmem: 256 * n * r }, (err, key) => {
      if (err) reject(err); else resolve(key);
    });
  });
}

/** What is authenticated with one chunk: the header, the chunk's number and whether it is the last. */
const chunkAad = (header: Buffer, index: number, last: boolean): Buffer => Buffer.concat([header, Buffer.from(`${index}${last ? '.' : ''}`)]);

const headerDigest = (line: string) => createHash('sha256').update(line).digest();

/** Cuts what passes into chunks and seals each: u32 (length and last flag), IV, tag, ciphertext. */
function sealing(key: Buffer, header: Buffer): Transform {
  let held: Buffer[] = [];
  let size = 0;
  let index = 0;
  const seal = (plain: Buffer, last: boolean): Buffer => {
    const { iv, tag, ct } = gcmSeal(key, plain, chunkAad(header, index++, last));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(((ct.length << 1) | (last ? 1 : 0)) >>> 0);
    return Buffer.concat([head, iv, tag, ct]);
  };
  return new Transform({
    transform(data: Buffer, _enc, done) {
      held.push(data);
      size += data.length;
      if (size > CHUNK) {
        const all = Buffer.concat(held, size);
        let at = 0;
        // One byte at least stays held, so the last chunk is always sealed as the last one.
        for (; all.length - at > CHUNK; at += CHUNK) this.push(seal(all.subarray(at, at + CHUNK), false));
        held = [Buffer.from(all.subarray(at))];
        size = all.length - at;
      }
      done();
    },
    flush(done) { this.push(seal(Buffer.concat(held, size), true)); done(); },
  });
}

/** Opens what `sealing` wrote. The first chunk that does not open means the password is wrong. */
function opening(key: Buffer, header: Buffer): Transform {
  let rest: Buffer = Buffer.alloc(0);
  let index = 0;
  let ended = false;
  return new Transform({
    transform(data: Buffer, _enc, done) {
      rest = rest.length ? Buffer.concat([rest, data]) : data;
      try {
        while (rest.length >= 4) {
          if (ended) throw damaged('it goes on after its end');
          const word = rest.readUInt32BE(0);
          const last = (word & 1) === 1;
          const len = word >>> 1;
          if (len > CHUNK) throw damaged('a chunk of an impossible size');
          if (rest.length < CHUNK_HEAD + len) break;
          const sealed = { iv: rest.subarray(4, 4 + IV), tag: rest.subarray(4 + IV, CHUNK_HEAD), ct: rest.subarray(CHUNK_HEAD, CHUNK_HEAD + len) };
          let plain: Buffer;
          try {
            plain = gcmOpen(key, sealed, chunkAad(header, index, last));
          } catch (err) {
            // GCM says only "does not open". On the first chunk that is the password, later a change.
            if (index === 0) throw new BackupFileError('WRONG_PASSWORD', 'The password does not open this backup.');
            throw damaged(`part ${index + 1} does not open: ${(err as Error).message}`);
          }
          this.push(plain);
          index++;
          ended = last;
          rest = rest.subarray(CHUNK_HEAD + len);
        }
        done();
      } catch (err) { done(err as Error); }
    },
    flush(done) { done(ended && rest.length === 0 ? null : damaged('its end is missing')); },
  });
}

// ── Writing ──────────────────────────────────────────────────────────

/** Waits until the stream takes more, or is gone. Takes its listeners off again: this runs for every full buffer. */
function roomIn(s: Transform): Promise<void> {
  return new Promise(resolve => {
    const go = () => { s.off('drain', go); s.off('close', go); resolve(); };
    if (s.destroyed) { resolve(); return; }
    s.on('drain', go);
    s.on('close', go);
  });
}

const KIND_ENTRY = 1;
const KIND_BYTES = 2;

export interface BackupWriter {
  entry(value: Record<string, unknown>): Promise<void>;
  bytes(data: Buffer): Promise<void>;
  /**
   * Writes the `end` entry with the digest of everything before it, and waits until every byte is with
   * the destination. `more` adds what depends on that digest.
   */
  end(summary: Record<string, unknown>, more?: (digest: string) => Record<string, unknown>): Promise<void>;
  /** Gives up: the destination is destroyed, so nobody takes the piece for a backup. */
  abort(err: Error): void;
}

/** Writes a backup into `out`. `key` is required when the header says `encrypted`. */
export function createBackupWriter(out: Writable, header: BackupHeader, key?: Buffer): BackupWriter {
  if (Boolean(header.encrypted) !== Boolean(key)) throw new Error('an encrypted backup needs its key, and a plain one takes none');
  const line = JSON.stringify(header);
  out.write(`${BACKUP_MAGIC}\n${line}\n`);
  const zip = createGzip({ level: 6 });
  const chain: Array<Transform> = key ? [zip, sealing(key, headerDigest(line))] : [zip];
  let failure: Error | null = null;
  const fail = (err: Error) => { failure ??= err; for (const s of chain) s.destroy(); out.destroy(err); };
  for (const s of [...chain, out]) s.on('error', fail);
  // A client that goes away closes the destination without an error.
  out.on('close', () => { if (!out.writableFinished) fail(failure ?? new Error('the destination was closed before the backup was complete')); });
  chain.slice(1).reduce<Transform>((from, to) => from.pipe(to), zip).pipe(out);

  const seen = createHash('sha256');
  const push = async (kind: number, payload: Buffer) => {
    if (failure) throw failure;
    if (payload.length > MAX_FRAME) throw new Error(`one entry of ${payload.length} bytes is larger than the backup format holds`);
    const head = Buffer.alloc(5);
    head[0] = kind;
    head.writeUInt32BE(payload.length, 1);
    seen.update(head).update(payload);
    zip.write(head);
    if (!zip.write(payload)) await roomIn(zip);
    if (failure) throw failure;
  };
  return {
    entry: (value) => push(KIND_ENTRY, Buffer.from(JSON.stringify(value), 'utf8')),
    bytes: (data) => push(KIND_BYTES, data),
    async end(summary, more) {
      const digest = seen.copy().digest('hex');
      await push(KIND_ENTRY, Buffer.from(JSON.stringify({ t: 'end', ...summary, digest, ...more?.(digest) }), 'utf8'));
      zip.end();
      try { await finished(out); } catch (err) { throw failure ?? err; }
    },
    abort: (err) => fail(err),
  };
}

// ── Reading ──────────────────────────────────────────────────────────

/** The header of a backup file, and where its body starts. */
export async function readBackupHeader(path: string): Promise<{ header: BackupHeader; line: string; bodyAt: number }> {
  const fh = await open(path, 'r');
  let head: Buffer;
  try {
    const buf = Buffer.alloc(MAX_HEADER);
    const { bytesRead } = await fh.read(buf, 0, MAX_HEADER, 0);
    head = buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
  const first = head.indexOf(0x0a);
  if (first < 0 || head.subarray(0, first).toString('utf8') !== BACKUP_MAGIC) {
    throw new BackupFileError('NOT_A_BACKUP', 'This file is not an AIMEAT server backup.');
  }
  const second = head.indexOf(0x0a, first + 1);
  if (second < 0) throw damaged('its first lines');
  const line = head.subarray(first + 1, second).toString('utf8');
  let header: BackupHeader;
  try { header = JSON.parse(line) as BackupHeader; } catch (err) { throw damaged(`its first lines: ${(err as Error).message}`); }
  if (typeof header?.format !== 'number' || typeof header.node_id !== 'string') throw damaged('its first lines');
  if (header.format > BACKUP_FORMAT) {
    throw new BackupFileError('NEWER_FORMAT', `This backup was made with a newer server (${header.version}). Update this server first, then restore.`);
  }
  return { header, line, bodyAt: second + 1 };
}

/** The key for a file: null when the file has no password, an error when one is needed and missing. */
export async function backupKeyFor(header: BackupHeader, password: string | undefined): Promise<Buffer | undefined> {
  if (!header.encrypted) return undefined;
  if (!password) throw new BackupFileError('PASSWORD_REQUIRED', 'This backup is protected with a password. Give the password it was made with.');
  return deriveBackupKey(password, header.encrypted);
}

export type BackupFrame = { kind: 'entry'; value: Record<string, unknown> & { t: string } } | { kind: 'bytes'; data: Buffer };

/**
 * Every frame of a file, in order. It throws a BackupFileError when the file was cut short or changed,
 * so a caller that reached the end without an error has read the whole backup.
 */
export async function* openBackup(path: string, key?: Buffer): AsyncGenerator<BackupFrame> {
  const { header, line, bodyAt } = await readBackupHeader(path);
  if (header.encrypted && !key) throw new BackupFileError('PASSWORD_REQUIRED', 'This backup is protected with a password. Give the password it was made with.');
  const source = createReadStream(path, { start: bodyAt, highWaterMark: 256 * 1024 });
  const unzip = createGunzip({ chunkSize: INFLATE_STEP });
  let failure: Error | null = null;
  const fail = (err: Error) => {
    failure ??= err instanceof BackupFileError ? err : damaged(err.message);
    unzip.destroy(failure);
  };
  source.on('error', fail);
  if (key && header.encrypted) source.pipe(opening(key, headerDigest(line)).on('error', fail)).pipe(unzip);
  else source.pipe(unzip);
  unzip.on('error', fail);

  const seen = createHash('sha256');
  let parts: Buffer[] = [];
  let have = 0;
  const take = (n: number): Buffer => {
    const all = parts.length === 1 ? parts[0] : Buffer.concat(parts, have);
    parts = all.length > n ? [all.subarray(n)] : [];
    have -= n;
    return all.subarray(0, n);
  };
  let need: { kind: number; length: number } | null = null;
  let ended = false;
  try {
    for await (const piece of unzip as AsyncIterable<Buffer>) {
      parts.push(piece);
      have += piece.length;
      for (;;) {
        if (!need) {
          if (have < 5) break;
          const head = take(5);
          need = { kind: head[0], length: head.readUInt32BE(1) };
          if ((need.kind !== KIND_ENTRY && need.kind !== KIND_BYTES) || need.length > MAX_FRAME) throw damaged('an entry of an unknown kind');
        }
        if (have < need.length) break;
        const payload = take(need.length);
        const kind = need.kind;
        need = null;
        if (ended) throw damaged('it goes on after its end');
        const head = Buffer.alloc(5);
        head[0] = kind;
        head.writeUInt32BE(payload.length, 1);
        if (kind === KIND_BYTES) { seen.update(head).update(payload); yield { kind: 'bytes', data: payload }; continue; }
        const value = JSON.parse(payload.toString('utf8')) as Record<string, unknown> & { t: string };
        if (value.t === 'end') {
          ended = true;
          if (value.digest !== seen.copy().digest('hex')) throw damaged('its contents do not match its end');
        }
        seen.update(head).update(payload);
        yield { kind: 'entry', value };
      }
    }
  } catch (err) {
    if (failure) throw failure;
    // A caller that throws inside its own loop body never lands here: that error stays its own.
    throw err instanceof BackupFileError ? err : damaged((err as Error).message);
  } finally {
    source.destroy();
    unzip.destroy();
  }
  if (failure) throw failure;
  if (!ended) throw damaged('its end is missing');
}

/** Copies a file that has no password into `out` with one. The frames are not read. */
export async function resealBackup(path: string, out: Writable, password: string): Promise<void> {
  const { header, bodyAt } = await readBackupHeader(path);
  if (header.encrypted) throw new Error('this backup has a password already');
  const kdf = newKdf();
  const key = await deriveBackupKey(password, kdf);
  const line = JSON.stringify({ ...header, encrypted: kdf });
  const source = createReadStream(path, { start: bodyAt, highWaterMark: 256 * 1024 });
  const seal = sealing(key, headerDigest(line));
  const stop = (err: Error) => { source.destroy(); out.destroy(err); };
  source.on('error', stop);
  seal.on('error', stop);
  out.on('close', () => { if (!out.writableFinished) source.destroy(); });
  out.write(`${BACKUP_MAGIC}\n${line}\n`);
  source.pipe(seal).pipe(out);
  await finished(out);
}
