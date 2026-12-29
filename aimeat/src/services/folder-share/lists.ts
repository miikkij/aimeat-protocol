/**
 * @file src/services/folder-share/lists.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AIMEAT keeps of the folders its people's home computers share: the title, the
 *   licence, the audience and the list of the files. The files themselves stay on the computers, but
 *   for the ones the person chose to keep here too, which are in their own storage.
 *
 *   THE LIST IS FETCHED, never taken from a message: the computer says only that something changed, and
 *   this AIMEAT asks it. A list that did not change is not fetched again (its version is a hash of it).
 *
 *   THE RECORDS ARE IN THE SHARER'S SERVICE NAMESPACE, which no app and no agent writes, so nobody
 *   offers a folder in another person's name. They go when the person ends the share, when the computer
 *   is removed, when it has not connected for a month, and with the account.
 *
 *   NEW TERMS NEED NO NEW LIST. Who finds a folder and its licence are stored before the changed list is
 *   read, with the old list beside them, so a list that cannot be read never keeps an earlier audience.
 *
 *   A COMPUTER RUNS WHATEVER ITS PERSON INSTALLED, so its answers have an end here: a list has as many
 *   pages as its files need, a piece of a file is a whole piece, and notices that come while the folders
 *   are being read are one more reading together.
 *   ONE ACCOUNT HAS ONE LIMIT for the files of all its folders (FOLDER_LIMITS.accountFiles). A list that would
 *   go over it is not taken in, and the person is told once. What an account has here already stays, and a
 *   list that is no longer than the one it replaces is always taken.
 *
 *   ONE FILE OR ONE SEARCH READS NO WHOLE LIST when it can be helped: beside a list this process keeps the
 *   ids of its files (./internal/file-index.ts) and what a search says of it (./internal/list-facts.ts).
 * @structure SharedFolder · syncFolders · sharedFolders · folderNow · folderFilesOf · folderFileById · folderFileIn ·
 *   folderFactsOf · keptKeyOf · forgetFoldersOf · dropStaleFolders · onFolderNews
 * @usage await syncFolders(deps, peer);
 * @version-history
 *   v1.3.0 — 2026-12-29 — A file is found by its id, and a folder for a search, without going through the whole
 *     list each time; a list is unpacked page by page (security review, portion 90).
 *   v1.2.0 — 2026-12-26 — The shared folders of one account hold a million files together (security review, portion 80).
 *   v1.1.0 — 2026-12-26 — New terms hold before the new list is read, a computer's answers have an end, and
 *     the lists in memory are bounded by their size (security review, portion 80).
 *   v1.0.1 — 2026-12-25 — A copy whose file grew too large, and a computer removed during a sync, leave nothing.
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { logger } from '../../utils/logger.js';
import { loopTurns } from '../../utils/loop-turns.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { ownerOfServiceNamespace } from '../../utils/service-namespace.js';
import { SizedCache } from '../../utils/sized-cache.js';
import { emitChange } from '../event-bus.js';
import type { PeerInfo } from '../federation.js';
import { homeComputerOfPeer } from '../home-link-record/store.js';
import { notify } from '../notify.js';
import { serviceRecords } from '../service-records.js';
import { removeStorageFile, writeStorageFile } from '../stored-files/write.js';
import { FILE_ID_RE, fileIdOf, FilePageSchema, fileVersion, FOLDER_LIMITS, FolderCardSchema, FolderListSchema, FOLDERS_PATH, type FileEntry, type FolderCard } from './contract.js';
import { indexNow, indexOf, placeIn, type FileIndex } from './internal/file-index.js';
import { factsOf, sizeOfFacts, type ListFacts } from './internal/list-facts.js';
import { mediaTypeOf } from './rules.js';
import { askComputer, askComputerJson } from './wire.js';

export interface ListDeps { config: AimeatConfig; storage: Storage }

export interface SharedFolder {
  card: FolderCard;
  /** The computer: its id in the person's list of home computers, its AIMEAT and its name. */
  computer: string;
  node_id: string;
  computer_name: string;
  /** Records the list is in. */
  pages: number;
  taken_at: string;
  /** File id → the state of the file that is kept here. */
  kept: Record<string, string>;
}
export interface FolderRow extends SharedFolder { ownerGhii: string }

const PREFIX = 'home.shared.';
const parse = (v: unknown): SharedFolder | null => {
  const r = v as Partial<SharedFolder> | null;
  return r && typeof r === 'object' && typeof r.computer === 'string' && FolderCardSchema.safeParse(r.card).success ? r as SharedFolder : null;
};
const books = (storage: Storage) => serviceRecords<SharedFolder>(storage, PREFIX, { parse });
// Packed into one word, so the text search of the store does not read a hundred thousand file names.
const pageBooks = (storage: Storage) => serviceRecords<{ z: string }>(storage, 'home.sharedlist.');
// The folders whose newest list did not fit and whose person was told of it.
const fullBooks = (storage: Storage) => serviceRecords<{ told_at: string }>(storage, 'home.sharedfull.');
const pack = (files: FileEntry[]): { z: string } => ({ z: `z${gzipSync(JSON.stringify(files)).toString('hex')}` });
const unpack = (r: { z: string } | null): FileEntry[] => (r ? JSON.parse(gunzipSync(Buffer.from(r.z.slice(1), 'hex')).toString('utf8')) as FileEntry[] : []);

const keyOf = (computer: string, folder: string): string => `${computer}.${folder}`;
const pageKey = (computer: string, card: Pick<FolderCard, 'id' | 'version'>, n: number): string => `${computer}.${card.id}.${card.version.slice(0, 16)}.${n}`;
/** Where a file that is kept here too is in its sharer's storage. */
export const keptKeyOf = (folder: string, file: string): string => `shared-folders/${folder}/${file}`;

type News = (deps: ListDeps, row: FolderRow, fresh: readonly string[]) => Promise<void>;
// module-level: the listeners of new material, registered at import; not per-process state.
const news: News[] = [];
/** Hear of a folder that was shared, or got files: `fresh` are the paths it did not have before. */
export function onFolderNews(hear: News): void { news.push(hear); }

const TRIES = 3;

// process-local: the reading of each computer's folders that has not started yet.
const waiting = new Map<string, Promise<void>>();

/**
 * Bring what is kept of a computer's folders in line with what it shares now. A call that comes while
 * another one waits its turn is that one: it has not asked the computer yet, so it sees the change too.
 */
export async function syncFolders(deps: ListDeps, peer: PeerInfo): Promise<void> {
  const { config, storage } = deps;
  if (!config.homeComputersEnabled || !config.homeComputersFolders) return;
  const key = `home-folders ${config.nodeId} ${peer.nodeId}`;
  const next = waiting.get(key);
  if (next) return next;
  const turn = serialByKey(key, async () => {
    waiting.delete(key);
    const at = await homeComputerOfPeer(storage, peer);
    if (!at?.record) return;
    try {
      await syncOnce(deps, peer, { ownerGhii: at.ownerGhii, computer: at.id, name: at.record.name });
    } finally {
      // Removed while its lists were read: what was written after the removal goes too.
      if (!(await homeComputerOfPeer(storage, peer))?.record) await forgetFoldersOf(deps, at.ownerGhii, at.id);
    }
  });
  waiting.set(key, turn);
  await turn;
}

async function syncOnce(deps: ListDeps, peer: PeerInfo, whose: { ownerGhii: string; computer: string; name: string }): Promise<void> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const said = await askComputerJson(deps, peer, FOLDERS_PATH, FolderListSchema);
    // An AIMEAT from before shared folders answers that it knows no such address.
    if (!said.ok) { logger.debug('folder-share: a home computer gave no list of folders', { peer: peer.nodeId, code: said.code }); return; }
    const held = (await books(deps.storage).list(whose.ownerGhii)).filter(r => r.value.computer === whose.computer);
    const now = new Set(said.data.folders.map(f => f.id));
    for (const h of held) if (!now.has(h.value.card.id)) await forget(deps, whose.ownerGhii, h.value);
    await forgetFull(deps, whose.ownerGhii, whose.computer, now);
    let again = false;
    for (const card of said.data.folders) {
      const was = held.find(h => h.value.card.id === card.id)?.value ?? null;
      if (!await take(deps, peer, whose, card, was)) again = true;
    }
    emitChange('memory', whose.ownerGhii);
    if (!again) return;
  }
}

/** Whether the list fits in what one account may have here. A list no longer than the one it replaces does, also over the limit. */
async function fits(deps: ListDeps, ownerGhii: string, computer: string, card: FolderCard, was: SharedFolder | null): Promise<boolean> {
  if (card.files <= (was?.card.files ?? 0)) return true;
  const others = (await books(deps.storage).list(ownerGhii)).filter(r => r.value.computer !== computer || r.value.card.id !== card.id);
  return others.reduce((n, r) => n + r.value.card.files, card.files) <= FOLDER_LIMITS.accountFiles;
}

/** The list is not taken in. Its person hears it once, and again only after the folder fitted in between. */
async function full(deps: ListDeps, whose: { ownerGhii: string; computer: string; name: string }, card: FolderCard): Promise<true> {
  const { ownerGhii, computer, name } = whose;
  if (await fullBooks(deps.storage).get(ownerGhii, keyOf(computer, card.id))) return true;
  await fullBooks(deps.storage).put(ownerGhii, keyOf(computer, card.id), { told_at: new Date().toISOString() });
  await notify(deps.storage, ownerGhii, {
    type: 'home_folders_full',
    title: 'Your shared folders reached the limit',
    body: `On this AIMEAT your shared folders hold at most one million files together. "${card.title}" on ${name} would go over that, so nobody finds its new files here. Stop sharing another folder, or share a smaller one.`,
    link: '/v1/profile?tab=discover&reuse=find',
    i18n: { key: 'home_folders_full', vars: { title: card.title, computer: name } },
  });
  return true;
}

/** The folders of a computer that are not in `shared` are full no more. */
async function forgetFull(deps: ListDeps, ownerGhii: string, computer: string, shared: ReadonlySet<string>): Promise<void> {
  const prefix = keyOf(computer, '');
  for (const r of await fullBooks(deps.storage).list(ownerGhii)) {
    if (r.key.startsWith(prefix) && !shared.has(r.key.slice(prefix.length))) await fullBooks(deps.storage).delete(ownerGhii, r.key);
  }
}

/** Take in one folder. False when it changed while its list was read. */
async function take(
  deps: ListDeps, peer: PeerInfo, whose: { ownerGhii: string; computer: string; name: string }, card: FolderCard, was: SharedFolder | null,
): Promise<boolean> {
  const { storage } = deps;
  const { ownerGhii, computer } = whose;
  const row: SharedFolder = { card, computer, node_id: peer.nodeId, computer_name: whose.name, pages: was?.pages ?? 0, taken_at: new Date().toISOString(), kept: was?.kept ?? {} };
  let files: FileEntry[] | null = null;
  if (was?.card.version !== card.version) {
    if (was) {
      const { files: held, bytes, version } = was.card;
      const terms: FolderCard = { ...card, files: held, bytes, version };
      if (JSON.stringify(FolderCardSchema.parse(terms)) !== JSON.stringify(FolderCardSchema.parse(was.card))) await books(storage).put(ownerGhii, keyOf(computer, card.id), { ...row, card: terms });
    }
    if (!await fits(deps, ownerGhii, computer, card, was)) return full(deps, whose, card);
    files = [];
    // One page more than the files need, for a last page that is empty.
    let pagesLeft = Math.ceil(card.files / FOLDER_LIMITS.page) + 1;
    for (let from: number | null = 0; from !== null;) {
      if (pagesLeft-- <= 0) return endless(peer);
      const page: Awaited<ReturnType<typeof readPage>> = await readPage(deps, peer, card, from);
      if (!page.ok) {
        if (page.code !== 'LIST_CHANGED') logger.warn('folder-share: the list of a shared folder was not read', { peer: peer.nodeId, code: page.code });
        return page.code !== 'LIST_CHANGED';
      }
      files.push(...page.data.files);
      if (files.length > card.files || (page.data.next !== null && (page.data.next <= from || !page.data.files.length))) return endless(peer);
      from = page.data.next;
    }
    row.pages = Math.ceil(files.length / FOLDER_LIMITS.page);
    for (let n = 0; n < row.pages; n++) await pageBooks(storage).put(ownerGhii, pageKey(computer, card, n), pack(files.slice(n * FOLDER_LIMITS.page, (n + 1) * FOLDER_LIMITS.page)));
  }
  // Asked again where the row is stored: another computer of the account may have brought a list meanwhile.
  const stored = await serialByKey(`shared-files ${deps.config.nodeId} ${ownerGhii}`, async () => {
    if (files && !await fits(deps, ownerGhii, computer, card, was)) return false;
    await books(storage).put(ownerGhii, keyOf(computer, card.id), row);
    // Read again: the version is the computer's word, and it may have named another list with it before.
    if (files) for (const kept of [read, indexes, facts]) kept.delete(versionKey(deps, { ownerGhii, computer, card }));
    return true;
  });
  if (!stored) {
    for (let n = 0; n < row.pages; n++) await pageBooks(storage).delete(ownerGhii, pageKey(computer, card, n));
    return full(deps, whose, card);
  }
  if (await fullBooks(storage).get(ownerGhii, keyOf(computer, card.id))) await fullBooks(storage).delete(ownerGhii, keyOf(computer, card.id));
  if (!files) {
    // The same list: a file that could not be fetched the last time is tried again.
    await keepChosen(deps, peer, ownerGhii, row, await folderFilesOf(deps, { ...row, ownerGhii }));
    return true;
  }
  const before = was ? await folderFilesOf(deps, { ...was, ownerGhii }) : [];
  if (was) for (let n = 0; n < was.pages; n++) await pageBooks(storage).delete(ownerGhii, pageKey(computer, was.card, n));
  await keepChosen(deps, peer, ownerGhii, row, files);
  const had = new Set(before.map(f => f.p));
  const fresh = files.filter(f => !had.has(f.p)).map(f => f.p);
  if (fresh.length) {
    for (const hear of news) await hear(deps, { ...row, ownerGhii }, fresh).catch((err: unknown) => logger.warn('folder-share: the news of a folder was not told', { error: String(err) }));
  }
  return true;
}

/** The list goes on past what the computer said it holds: what was read is left, and asking again would not help. */
function endless(peer: PeerInfo): true {
  logger.warn('folder-share: the list of a shared folder goes on past its own number of files, so it was not taken in', { peer: peer.nodeId });
  return true;
}

const readPage = (deps: ListDeps, peer: PeerInfo, card: FolderCard, from: number) =>
  askComputerJson(deps, peer, `${FOLDERS_PATH}/${card.id}/files?from=${from}&version=${card.version}`, FilePageSchema);

/** The files the person keeps here too: fetch the new and changed ones, remove the ones no longer chosen. */
async function keepChosen(deps: ListDeps, peer: PeerInfo, ownerGhii: string, row: SharedFolder, files: FileEntry[]): Promise<void> {
  const chosen = new Map(files.filter(f => f.k).map(f => [fileIdOf(row.card.id, f.p), f]));
  const kept: Record<string, string> = {};
  for (const [id, state] of Object.entries(row.kept)) {
    if (chosen.has(id)) kept[id] = state;
    else await removeStorageFile(deps, ownerGhii, keptKeyOf(row.card.id, id));
  }
  for (const [id, f] of chosen) {
    if (kept[id] === fileVersion(f)) continue;
    // The state of the copy that is here stays until the new one is: ending the share removes what this names.
    const bytes = f.s <= deps.config.storageMaxFileSizeMb * 1024 * 1024 ? await wholeFile(deps, peer, row.card.id, f) : null;
    if (!bytes) { logger.info('folder-share: a file could not be kept here', { peer: peer.nodeId, bytes: f.s }); continue; }
    const wrote = await writeStorageFile(deps, ownerGhii, { key: keptKeyOf(row.card.id, id), data: bytes, mimeType: mediaTypeOf(f.p), visibility: 'private', tags: ['shared-folder'] });
    if (wrote.ok) kept[id] = fileVersion(f);
    else logger.info('folder-share: a file could not be kept here', { peer: peer.nodeId, code: wrote.code });
  }
  if (JSON.stringify(kept) === JSON.stringify(row.kept)) return;
  row.kept = kept;
  await books(deps.storage).put(ownerGhii, keyOf(row.computer, row.card.id), row);
}

/** The address of one piece of a file at its computer. With `length`, no more than that; a computer from before it sends a whole piece. */
export const piecePath = (folder: string, f: FileEntry, from: number, length?: number): string =>
  `${FOLDERS_PATH}/${folder}/files/${fileIdOf(folder, f.p)}?from=${from}&size=${f.s}&modified=${f.m}${length === undefined ? '' : `&length=${length}`}`;

/** One whole file from its computer, for a file small enough to be held in memory. Null when it was not given whole. */
export async function wholeFile(deps: ListDeps, peer: { nodeId: string; url: string }, folder: string, f: FileEntry): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  for (let from = 0; from < f.s;) {
    const piece = await askComputer(deps, peer, piecePath(folder, f, from));
    // A computer sends whole pieces, and the last one to the end of the file.
    if (!piece.ok || piece.data.length !== Math.min(FOLDER_LIMITS.piece, f.s - from)) return null;
    parts.push(piece.data);
    from += piece.data.length;
  }
  return Buffer.concat(parts);
}

/** Every folder that is kept here, with the account that shares it. */
export async function sharedFolders(deps: ListDeps): Promise<FolderRow[]> {
  const { items } = await listAllMemoryPages(deps.storage, { prefix: PREFIX });
  return items.flatMap((r) => {
    // A record under this prefix in any other namespace is something else's.
    const ownerGhii = ownerOfServiceNamespace(r.ownerGaii);
    const row = ownerGhii ? parse(r.value) : null;
    return row && ownerGhii ? [{ ...row, ownerGhii }] : [];
  });
}

/** The folder as it is kept at this moment, or null when it is not shared any more. */
export async function folderNow(deps: ListDeps, row: FolderRow): Promise<FolderRow | null> {
  const now = await books(deps.storage).get(row.ownerGhii, keyOf(row.computer, row.card.id));
  return now ? { ...now, ownerGhii: row.ownerGhii } : null;
}

// process-local: lists that were read, by their version. The stored records are the source. An entry is an
// object and its path, so a list of a hundred thousand files is some 20 MB.
const read = new SizedCache<FileEntry[]>(128 * 1024 * 1024, files => files.reduce((n, f) => n + f.p.length + 100, 100));
// process-local: the lists being read now, so readers at the same moment share one reading.
const loading = new Map<string, Promise<FileEntry[]>>();

// process-local: what is kept of a list for longer than the list: the ids of its files, for four million
// files together, and what a search says of it, for some thousand folders.
const indexes = new SizedCache<FileIndex>(32 * 1024 * 1024, i => i.byteLength + 100);
const facts = new SizedCache<ListFacts>(16 * 1024 * 1024, sizeOfFacts);
// process-local: lists that were read while they were being replaced. Nothing of them is kept.
const partial = new WeakSet<readonly FileEntry[]>();

const versionKey = (deps: ListDeps, row: Pick<FolderRow, 'ownerGhii' | 'computer' | 'card'>): string =>
  `${deps.config.nodeId} ${row.ownerGhii} ${row.computer} ${row.card.id} ${row.card.version}`;

/** The file of the folder with this id, or null. The list is read once per version, and one page of it after that. */
export async function folderFileById(deps: ListDeps, row: FolderRow, id: string): Promise<FileEntry | null> {
  if (!FILE_ID_RE.test(id)) return null;
  const key = versionKey(deps, row);
  let index = indexes.get(key);
  if (!index) {
    const files = await folderFilesOf(deps, row);
    index = await indexOf(row.card.id, files);
    if (partial.has(files)) return files[placeIn(index, id)] ?? null;
    indexes.set(key, index);
  }
  const at = placeIn(index, id);
  if (at < 0) return null;
  const files = read.get(key);
  const entry = files ? files[at] : unpack(await pageBooks(deps.storage).get(row.ownerGhii, pageKey(row.computer, row.card, Math.floor(at / FOLDER_LIMITS.page))))[at % FOLDER_LIMITS.page];
  // The page may be gone by now, with its version of the list.
  return entry && fileIdOf(row.card.id, entry.p) === id ? entry : null;
}

/** The same in a list the caller has. */
export const folderFileIn = (row: FolderRow, files: readonly FileEntry[], id: string): FileEntry | null =>
  (FILE_ID_RE.test(id) ? files[placeIn(indexNow(row.card.id, files), id)] : undefined) ?? null;

/** What a search says of the folder, without its list when the list was read before. */
export async function folderFactsOf(deps: ListDeps, row: FolderRow): Promise<ListFacts> {
  const key = versionKey(deps, row);
  const known = facts.get(key);
  if (known) return known;
  const files = await folderFilesOf(deps, row);
  const said = await factsOf(files);
  if (!partial.has(files)) facts.set(key, said);
  return said;
}

/** The files of a folder, in the order of their paths. */
export async function folderFilesOf(deps: ListDeps, row: FolderRow): Promise<FileEntry[]> {
  const key = versionKey(deps, row);
  const known = read.get(key);
  if (known) return known;
  let list = loading.get(key);
  if (!list) {
    list = readList(deps, row, key).finally(() => { loading.delete(key); });
    loading.set(key, list);
  }
  return list;
}

/** One list at a time, page by page: unpacking a long one takes a while, and the event loop has its turn between two pages. */
function readList(deps: ListDeps, row: FolderRow, key: string): Promise<FileEntry[]> {
  return serialByKey('folder-share read a list', async () => {
    const pages = await Promise.all(Array.from({ length: row.pages }, (_, n) => pageBooks(deps.storage).get(row.ownerGhii, pageKey(row.computer, row.card, n))));
    const files: FileEntry[] = [];
    const turn = loopTurns(1);
    for (const page of pages) {
      for (const f of unpack(page)) files.push(f);
      if (turn.due(1)) await turn.take();
    }
    // A list that is being replaced at this moment is not whole, and is not kept.
    if (pages.every(p => p !== null)) read.set(key, files);
    else partial.add(files);
    return files;
  });
}

async function forget(deps: ListDeps, ownerGhii: string, row: SharedFolder): Promise<void> {
  // The row first: without it nothing finds the folder, whatever happens to the rest.
  await books(deps.storage).delete(ownerGhii, keyOf(row.computer, row.card.id));
  // Every page of the folder, so one that a stopped process left behind goes too.
  for (const p of await pageBooks(deps.storage).list(ownerGhii)) if (p.key.startsWith(`${keyOf(row.computer, row.card.id)}.`)) await pageBooks(deps.storage).delete(ownerGhii, p.key);
  for (const id of Object.keys(row.kept)) await removeStorageFile(deps, ownerGhii, keptKeyOf(row.card.id, id));
}

/** The computer is removed: its folders go, with what was kept of them. */
export async function forgetFoldersOf(deps: ListDeps, ownerGhii: string, computer: string): Promise<number> {
  const mine = (await books(deps.storage).list(ownerGhii)).filter(r => r.value.computer === computer);
  for (const r of mine) await forget(deps, ownerGhii, r.value);
  await forgetFull(deps, ownerGhii, computer, new Set());
  if (mine.length) emitChange('memory', ownerGhii);
  return mine.length;
}

/** Is the computer connected, and has it been here within the month? */
export function standing(peer: Pick<PeerInfo, 'status' | 'lastSeen'> | null | undefined, now = Date.now()): { connected: boolean; stale: boolean } {
  const connected = peer?.status === 'active';
  return { connected, stale: !peer || (!connected && now - Date.parse(peer.lastSeen) > FOLDER_LIMITS.staleDays * 86_400_000) };
}

/** Once a day: the folders of computers that have been away for a month go. They come back with the computer. */
export async function dropStaleFolders(deps: ListDeps): Promise<number> {
  let n = 0;
  for (const row of await sharedFolders(deps)) {
    if (!standing(await deps.storage.getFederationPeer(row.node_id)).stale) continue;
    await forget(deps, row.ownerGhii, row);
    n++;
  }
  return n;
}
