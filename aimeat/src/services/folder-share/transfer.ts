/**
 * @file src/services/folder-share/transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file of a shared folder on its way to the one who took it: the address that hands it
 *   out, the checks at every download, and the day's limit.
 *
 *   THE FILE PASSES THROUGH AND IS NOT KEPT. A piece is asked from the computer when the reader took the
 *   one before, so a file of any size needs one piece of memory. A file the person keeps here too comes
 *   from their storage, and is then had while the computer is off.
 *
 *   AN ADDRESS IS NOT A RIGHT. It names the reader and what they took, for a day. Each download asks
 *   again whether the folder is shared, with this reader, under the licence they took it with.
 *
 *   THE DAY'S LIMIT is of the account that downloads, and counts what came from other people's
 *   computers. The whole file is counted before its first byte, so downloads at the same moment cannot
 *   pass the limit together, and what was not sent is given back. A computer from before `length` sends a
 *   whole piece for a part of one, and what it sent beyond the part is counted when it has come.
 *
 *   A COMPUTER HAS PLACES. AT_ONCE downloads pass from one computer at a time, and one account has at most
 *   PER_READER of them, so another reader always finds one. A download that nobody reads ends.
 * @structure folderFor · findFolder · fileAddress · partAsked · openDownload · describeDownload · readFile · readTicket · dailyLimitOf · leftToday
 * @usage const got = await openDownload(deps, ticket, fileId, { range: req.headers.range }); got.data.stream.pipe(res);
 * @version-history
 *   2026-12-29 — A request finds its file by the ids kept beside the list (security review, portion 90).
 *   v1.2.0 — 2026-12-26 — A part of a file asks its own length, one account has a limited number of a
 *     computer's places, and a download nobody reads ends (security review, portion 80).
 *   v1.1.0 — 2026-12-25 — An address works for an access token and an ecosystem app, and ends with the
 *     permission of whoever took it, an app's included.
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { createHash } from 'node:crypto';
import { SignJWT } from 'jose';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { ownerRefuses, recordIssuedAt } from '../../auth/credential-age.js';
import { signFor, verifyFor } from '../../auth/node-signer.js';
import { credentialIdsRevoked } from '../../auth/credential-revoked.js';
import { currentCredentialIds, type CredentialIds } from '../../utils/request-context.js';
import { isGEAI, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { audienceAllows, isOrganismMember, type AudienceAuth } from '../audience.js';
import { serviceRecords } from '../service-records.js';
import { saverAuthority } from '../workflow-authority/trigger-authority.js';
import { fileIdOf, fileVersion, FOLDER_LIMITS, type FileEntry } from './contract.js';
import { folderFileById, keptKeyOf, piecePath, sharedFolders, standing, type FolderRow, type ListDeps } from './lists.js';
import { mediaTypeOf } from './rules.js';
import { askComputer } from './wire.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** What a reader is asked for when they read: the account, and the agent or app that acts for it. */
export type FolderReader = AudienceAuth & { sub: string; owner: string };

/** May this reader find and take the folder now? */
export async function folderFor(deps: ListDeps, row: FolderRow, reader: FolderReader): Promise<boolean> {
  const { config, storage } = deps;
  if (!config.homeComputersEnabled || !config.homeComputersFolders) return false;
  const sharer = localAccountName(row.ownerGhii);
  if (ownerRefuses(await storage.getOwner(sharer), recordIssuedAt(row.card.shared_at))) return false;
  if (reader.owner === sharer) return true;
  if (row.card.audience.kind === 'members') return audienceAllows(storage, { level: 'members' }, reader);
  for (const id of row.card.audience.ids) {
    // The sharer too: one who left the organism shares nothing with it any more.
    if (await isOrganismMember(storage, id, reader) && await isOrganismMember(storage, id, { sub: sharer, owner: sharer })) return true;
  }
  return false;
}

/** The folder `folder` of the account `owner`, when this reader may have it. */
export async function findFolder(deps: ListDeps, owner: string, folder: string, reader: FolderReader): Promise<FolderRow | null> {
  const row = (await sharedFolders(deps)).find(r => r.card.id === folder && localAccountName(r.ownerGhii) === owner);
  return row && await folderFor(deps, row, reader) ? row : null;
}

const licenceMark = (licence: string): string => createHash('sha256').update(licence).digest('hex').slice(0, 16);
export const ADDRESS_HOURS = 24;

type Keys = { privateKey: CryptoKey; publicKey: CryptoKey };
// process-local: the node's key pair, set once at start in every process, as for the other tokens.
let keys: Keys | null = null;
export function initSharedFileKeys(privateKey: CryptoKey, publicKey: CryptoKey): void { keys = { privateKey, publicKey }; }

/**
 * The permission the request was made with: an app's grant, an access token, an AI connection. The address
 * ends with it. The session is left out: an address outlives the chat or the sign-in it was given in.
 */
function permissionNow(): CredentialIds | undefined {
  const { app_grant, pat, mcp_grant } = currentCredentialIds() ?? {};
  return app_grant || pat || mcp_grant ? { app_grant, pat, mcp_grant } : undefined;
}

/**
 * The address where `reader` gets the files of the folder for a day; a file's id goes after it. With
 * `file`, the address of that one file.
 */
export async function fileAddress(deps: ListDeps, row: FolderRow, reader: FolderReader, file?: string): Promise<string> {
  if (!keys) throw new Error('The keys of shared file addresses are not set');
  const cred = permissionNow();
  const token = await signFor('shared-file', new SignJWT({
    typ: 'shared-file', owner: reader.owner, of: localAccountName(row.ownerGhii), folder: row.card.id, licence: licenceMark(row.card.licence), ...(file ? { file } : {}), ...(cred ? { cred } : {}),
  }).setSubject(reader.sub).setIssuedAt().setExpirationTime(`${ADDRESS_HOURS}h`), keys.privateKey);
  return `${deps.config.baseUrl.replace(/\/+$/, '')}/v1/reuse/files/${token}${file ? `/${file}` : ''}`;
}

interface Ticket { sub: string; owner: string; of: string; folder: string; licence: string; file?: string; cred?: CredentialIds; iat: number }

/** What an address of a shared file says, when this node signed it and it has not ended. */
export async function readTicket(token: string): Promise<Ticket | null> {
  if (!keys) return null;
  try {
    const { payload } = await verifyFor('shared-file', token, keys, {});
    const t = payload as unknown as Ticket & { typ?: string };
    return t.typ === 'shared-file' && [t.sub, t.owner, t.of, t.folder, t.licence].every(x => typeof x === 'string') && typeof t.iat === 'number' ? t : null;
  } catch (err) {
    logger.debug('folder-share: an address of a shared file was refused', { error: String(err) });
    return null;
  }
}

interface Day { day: string; bytes: number }
const days = (deps: ListDeps) => serviceRecords<Day>(deps.storage, 'home.transfer.');
const today = (): string => new Date().toISOString().slice(0, 10);
/** Bytes one account may take in a day; 0 is no limit. */
export const dailyLimitOf = (deps: ListDeps): number => deps.config.homeComputersTransferDailyMb * 1024 * 1024;

/** Bytes the account may still take today, or null without a limit. */
export async function leftToday(deps: ListDeps, ownerGhii: string): Promise<number | null> {
  if (!dailyLimitOf(deps)) return null;
  const d = await days(deps).get(ownerGhii, 'day');
  return Math.max(0, dailyLimitOf(deps) - (d?.day === today() ? d.bytes : 0));
}

/** Count `bytes` for today. False when they pass the limit; nothing is counted then. */
async function count(deps: ListDeps, ownerGhii: string, bytes: number): Promise<boolean> {
  if (!dailyLimitOf(deps)) return true;
  let fits = true;
  await days(deps).update(ownerGhii, 'day', (live) => {
    const used = live?.day === today() ? live.bytes : 0;
    fits = used + bytes <= dailyLimitOf(deps);
    return { day: today(), bytes: fits ? used + bytes : used };
  });
  return fits;
}

/** Count bytes that have come already, past the limit too: the next download finds the day full. */
async function countCame(deps: ListDeps, ownerGhii: string, bytes: number): Promise<void> {
  if (!dailyLimitOf(deps) || bytes <= 0) return;
  await days(deps).update(ownerGhii, 'day', live => ({ day: today(), bytes: (live?.day === today() ? live.bytes : 0) + bytes }));
}

async function giveBack(deps: ListDeps, ownerGhii: string, day: string, bytes: number): Promise<void> {
  if (!dailyLimitOf(deps) || bytes <= 0) return;
  await days(deps).update(ownerGhii, 'day', live => (live?.day === day ? { day, bytes: Math.max(0, live.bytes - bytes) } : live ?? { day: today(), bytes: 0 }), { existingOnly: true });
}

// process-local: a computer's connection is in one process, and so are the downloads through it.
// Counted by the computer, and by the computer and the account that reads.
const running = new Map<string, number>();
/** Downloads from one computer at a time, so busy readers do not fill a home connection. */
const AT_ONCE = 8;
/** And of them for one account. */
const PER_READER = 6;
/** A download whose reader took nothing for this long ends. */
const UNREAD_MS = 5 * 60_000;
/** A piece is handed over in parts of this size, so a slow reader is seen to read. */
const PART = 256 * 1024;

const add = (key: string, n: 1 | -1): void => {
  const now = (running.get(key) ?? 0) + n;
  if (now > 0) running.set(key, now);
  else running.delete(key);
};

export interface DownloadFacts {
  name: string; media_type: string; size: number;
  /** The bytes that are sent: the whole file, or the asked part of it. */
  from: number; to: number; partial: boolean;
  etag: string;
}
export interface Download extends DownloadFacts { stream: Readable }

/** `bytes=100-` or `bytes=100-199` as the first and the last byte. Null when it asks for no part of the file. */
export function partAsked(range: string | undefined, size: number): { from: number; to: number } | null {
  const m = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(range ?? '');
  if (!m) return null;
  const from = Number(m[1]);
  const to = Math.min(m[2] ? Number(m[2]) : size - 1, size - 1);
  return from <= to ? { from, to } : null;
}

const GONE = refuse(404, 'NOT_SHARED', 'This is not shared with you now, or the address has ended. Search again and take it again.');

/** What an address names now, when its reader may still have it. */
async function named(deps: ListDeps, token: string, fileId: string | undefined): Promise<{ ok: true; row: FolderRow; entry: FileEntry; owner: string } | Refusal> {
  const t = await readTicket(token);
  const wanted = fileId ?? t?.file;
  if (!t || !wanted || (t.file && t.file !== wanted)) return GONE;
  const account = await deps.storage.getOwner(t.owner);
  if (!account || ownerRefuses(account, { ms: t.iat * 1000, exact: false })) return GONE;
  // Whoever took it and lost the permission since reads nothing by the address: an agent or an ecosystem app
  // that is gone, an app's grant or an access token that was withdrawn.
  if (t.sub.includes('#') && (await saverAuthority(deps.storage, { kind: isGEAI(t.sub) ? 'ecosystem' : 'agent', id: t.sub })).gone) return GONE;
  if (t.cred && await credentialIdsRevoked(t.cred)) return GONE;
  const reader: FolderReader = { sub: t.sub, owner: t.owner };
  const row = await findFolder(deps, t.of, t.folder, reader);
  if (!row) return GONE;
  if (licenceMark(row.card.licence) !== t.licence) return refuse(409, 'LICENCE_CHANGED', 'The licence changed after you took this. Read the new one and take it again.');
  const entry = await folderFileById(deps, row, wanted);
  if (!entry) return refuse(404, 'NOT_SHARED', 'The folder does not share this file any more.');
  return { ok: true, row, entry, owner: t.owner };
}

/** The part of a file a request asks. `ifRange` names the version the reader has a part of: of another one it gets the whole. */
export interface Part { range?: string; ifRange?: string }

/** Open one file for a download by its address, or a part of it. */
export async function openDownload(deps: ListDeps, token: string, fileId: string | undefined, part: Part = {}): Promise<{ ok: true; data: Download } | Refusal> {
  const at = await named(deps, token, fileId);
  return at.ok ? openFile(deps, at.row, at.entry, at.owner, part) : at;
}

/** The same without its bytes: the name and the size, and nothing is asked of the computer. */
export async function describeDownload(deps: ListDeps, token: string, fileId: string | undefined): Promise<{ ok: true; data: DownloadFacts } | Refusal> {
  const at = await named(deps, token, fileId);
  return at.ok ? { ok: true, data: factsOf(at.entry) } : at;
}

function factsOf(entry: FileEntry, part: Part = {}): DownloadFacts {
  const etag = `"${fileVersion(entry)}"`;
  const { from, to } = (part.ifRange === undefined || part.ifRange === etag ? partAsked(part.range, entry.s) : null) ?? { from: 0, to: entry.s - 1 };
  return { name: entry.p.split('/').pop()!, media_type: mediaTypeOf(entry.p), size: entry.s, etag, from, to, partial: from > 0 || to < entry.s - 1 };
}

/** The whole file in memory, for one that is read here. The caller has checked its size and that the reader may have it. */
export async function readFile(deps: ListDeps, row: FolderRow, entry: FileEntry, owner: string): Promise<{ ok: true; data: Buffer } | Refusal> {
  const got = await openFile(deps, row, entry, owner);
  if (!got.ok) return got;
  try {
    return { ok: true, data: await buffer(got.data.stream) };
  } catch (err) {
    logger.info('folder-share: a file ended early', { folder: row.card.id, error: String(err) });
    return refuse(502, 'ENDED_EARLY', 'The file did not arrive whole: the computer went away or the file changed on the way. Try again.');
  }
}

/** Open a file for the account `owner`, which the caller has found to be allowed it. */
async function openFile(deps: ListDeps, row: FolderRow, entry: FileEntry, owner: string, asked?: Part): Promise<{ ok: true; data: Download } | Refusal> {
  const wanted = fileIdOf(row.card.id, entry.p);
  const facts = factsOf(entry, asked);
  const part = { from: facts.from, to: facts.to };
  if (row.kept[wanted] === fileVersion(entry)) {
    const file = await deps.storage.getStorageFile(row.ownerGhii, keptKeyOf(row.card.id, wanted));
    if (file && file.data.length === entry.s) return { ok: true, data: { ...facts, stream: Readable.from([file.data.subarray(part.from, part.to + 1)], { objectMode: false }) } };
  }
  const peer = await deps.storage.getFederationPeer(row.node_id);
  const away = refuse(503, 'NOT_CONNECTED', `"${row.card.title}" is on ${localAccountName(row.ownerGhii)}'s own computer, and it is not connected now. Try again when it is.`);
  if (!peer || !standing(peer).connected) return away;
  const places = [row.node_id, `${row.node_id} ${owner}`];
  if ((running.get(places[0]!) ?? 0) >= AT_ONCE) return refuse(503, 'BUSY', 'Several files are on their way from this computer now. Try again in a moment.');
  if ((running.get(places[1]!) ?? 0) >= PER_READER) return refuse(503, 'BUSY', `${PER_READER} files are on their way to you from this computer now, which is the most for one account at a time. Take the next one when one of them has arrived.`);

  const length = part.to - part.from + 1;
  const mine = localAccountName(row.ownerGhii) === owner;
  const readerGhii = `${owner}@${deps.config.nodeId}`;
  for (const p of places) add(p, 1);
  const end = (): void => { for (const p of places) add(p, -1); };
  // What a computer sent beyond the part that was asked took the connection too.
  const beyond = async (bytes: number): Promise<void> => { if (!mine) await countCame(deps, readerGhii, bytes); };
  const day = today();
  let sent = 0;
  try {
    if (!mine && dailyLimitOf(deps) && length > dailyLimitOf(deps)) {
      end();
      return refuse(413, 'LARGER_THAN_DAILY_LIMIT', `This file is ${megabytes(length)} MB, and one account may take ${deps.config.homeComputersTransferDailyMb} MB from home computers in a day, so it cannot be downloaded through this AIMEAT. Its maker can share it in smaller parts.`);
    }
    if (!mine && !await count(deps, readerGhii, length)) {
      end();
      return refuse(429, 'DAILY_TRANSFER_LIMIT', `This file is ${megabytes(length)} MB, and ${megabytes(await leftToday(deps, readerGhii) ?? 0)} MB is left of what one account may take from home computers today (${deps.config.homeComputersTransferDailyMb} MB). The count starts again at midnight UTC.`);
    }
    // The first piece before the answer, so a refusal of the computer is an answer and not a broken file.
    const stop = new AbortController();
    const first = length > 0 ? await piece(deps, peer, row, entry, part.from, part.to, stop.signal, beyond) : { ok: true as const, data: Buffer.alloc(0) };
    if (!first.ok) {
      end();
      if (!mine) await giveBack(deps, readerGhii, day, length);
      return first.code === 'NOT_CONNECTED' ? away : first;
    }
    let unread: NodeJS.Timeout | undefined;
    // Starts again at each part the reader takes, and at the last one, which waits in the stream.
    const wait = (): void => {
      clearTimeout(unread);
      unread = setTimeout(() => stream.destroy(new Error('Nobody read the file')), UNREAD_MS);
      unread.unref();
    };
    const stream: Readable = Readable.from((async function* () {
      let next = first.data;
      for (;;) {
        // Counted before it is handed over: a reader that takes a piece and leaves has taken it.
        sent += next.length;
        for (let at = 0; at < next.length; at += PART) { wait(); yield next.subarray(at, at + PART); }
        wait();
        if (sent >= length) return;
        const got = await piece(deps, peer, row, entry, part.from + sent, part.to, stop.signal, beyond);
        // The reader sees a transfer that ended early, never a file with a piece of another version in it.
        if (!got.ok || !got.data.length) throw new Error(got.ok ? 'The computer sent nothing' : got.message);
        next = got.data;
      }
    })(), { objectMode: false, highWaterMark: PART });
    wait();
    stream.once('close', () => {
      clearTimeout(unread);
      stop.abort();
      end();
      if (!mine) giveBack(deps, readerGhii, day, length - sent).catch((err: unknown) => logger.warn('folder-share: an unsent part was not given back to the day', { error: String(err) }));
    });
    return { ok: true, data: { ...facts, stream } };
  } catch (err) {
    end();
    throw err;
  }
}

const megabytes = (n: number): string => (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0);

async function piece(deps: ListDeps, peer: { nodeId: string; url: string }, row: FolderRow, entry: FileEntry, from: number, to: number, signal: AbortSignal, beyond: (bytes: number) => Promise<void>): Promise<{ ok: true; data: Buffer } | Refusal> {
  const length = Math.min(FOLDER_LIMITS.piece, to - from + 1);
  const got = await askComputer(deps, peer, piecePath(row.card.id, entry, from, length), undefined, signal);
  if (!got.ok) return got;
  if (got.data.length > length) await beyond(got.data.length - length);
  return { ok: true, data: got.data.subarray(0, length) };
}
