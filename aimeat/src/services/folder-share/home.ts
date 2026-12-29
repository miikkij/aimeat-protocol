/**
 * @file src/services/folder-share/home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared folders of this computer: its person looks at what a picked folder holds, says
 *   the title, the licence and who finds it, shares it, changes it and ends it. And the answers to the
 *   AIMEAT this computer joined, which asks for the list and for the files.
 *
 *   TWO CONSENTS OF THE PERSON. The folder is picked in the Desktop app, and the first sharing of it is
 *   the person's own act after they saw the list. Later the person's agents may change the words, the
 *   licence and the audience, and end the share; ending asks nothing of anybody.
 *
 *   ONLY THE PEOPLE WHO RUN THIS COMPUTER. The folders are on their disk, so another account here sees
 *   none of this. The computer answers only the AIMEAT it joined (askerRefusal).
 *
 *   A CHANGE HOLDS THERE WHEN THE JOINED AIMEAT HAS HEARD OF IT. A notice that did not arrive is sent
 *   again until it does, and the person who changed the terms or ended the share is told meanwhile.
 * @structure folderShares · folderFiles · changeFolder · endFolder · startFolderWatch · stopFolderWatch ·
 *   tellFoldersChanged · cardsFor · pageFor · pieceFor
 * @usage const out = await changeFolder(deps, caller, 'ab12cd34ef56', { title, licence, audience, share: true });
 * @version-history
 *   v1.3.0 — 2026-12-29 — A share belongs to the account it was made under: the same account that joins again
 *     keeps it, and under another account the person shares the folder again (security review portion 92, G-4).
 *   2026-12-29 — The ids of a folder's files are computed once per reading, not for each piece (security review, portion 90).
 *   v1.2.0 — 2026-12-26 — The shared folders of one account hold a million files together: the answer says the
 *     limit and what is used, and a folder that would go over it is not shared (security review, portion 80).
 *   v1.1.0 — 2026-12-26 — A notice that did not arrive is sent again and the person is told; a piece is as
 *     long as it was asked (security review, portion 80).
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { mkdirSync, watch } from 'node:fs';
import path from 'node:path';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { runAsNode } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { patchOf } from '../../utils/zod-patch.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { readMemberships } from '../member-account/memberships.js';
import { readLink, systemOf, type HomeLink } from '../home-link-record/link-store.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { signNodeRequest } from '../signed-node-request.js';
import {
  askFields, AudienceSchema, FOLDER_ID_RE, FOLDER_LIMITS, FOLDERS_CHANGED_PATH, FolderTermsSchema,
  type Audience, type FileEntry, type FolderCard, type FolderTerms,
} from './contract.js';
import { mediaTypeOf } from './rules.js';
import { indexOf, placeIn } from './internal/file-index.js';
import { chosenFolders, forgetChosen, hasDesktop, openShared, walkFolder, watchFolder, type ChosenFolder, type FolderFiles } from './internal/scan.js';

export interface FolderDeps { config: AimeatConfig; storage: Storage }
type Refusal = { ok: false; status: number; code: string; message: string };
type Out<T = Record<string, unknown>> = { ok: true; data: T } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The change event of the page of this computer's shared folders. */
export const FOLDERS_DOMAIN = 'shared-folders';
export const FOLDERS_PAGE = '/v1/profile?tab=discover&reuse=folders';

/** What this computer keeps of one folder. The place on the disk is only in the app's own note. */
interface HomeFolder {
  /** All of them when it is shared; before that, the words prepared so far. */
  terms: Partial<FolderTerms> | null;
  shared_at: string | null;
  /** The AIMEAT it was shared on. Who finds a folder is chosen for one place, so joining another one shares nothing there. */
  on: string | null;
  /**
   * The account there that it was shared under. The same account that joins again keeps its shares; under
   * another account the words stay prepared and the person shares the folder again (Jouni, 2026-12-29).
   * Null in a record made before 2026-12-29 until it is read (recordOf).
   */
  account: string | null;
  keep: string[];
}
const EMPTY: HomeFolder = { terms: null, shared_at: null, on: null, account: null, keep: [] };
/** Files of one folder the person may keep on the joined AIMEAT too. */
const KEEP_MAX = 500;

const keyOf = (id: string): string => `home.folder.${id}`;
const parse = (v: unknown): HomeFolder => {
  const r = v as Partial<HomeFolder> | null | undefined;
  return r && typeof r === 'object' ? { terms: r.terms ?? null, shared_at: r.shared_at ?? null, on: r.on ?? null, account: r.account ?? null, keep: Array.isArray(r.keep) ? r.keep : [] } : EMPTY;
};

/** Was it shared before the account was kept, on the AIMEAT that this link joined? */
const lacksAccount = (r: HomeFolder, link: HomeLink | null): boolean => !!link?.account && !!r.shared_at && r.on === link.node_id && r.account === null;

/**
 * The record of one folder. One that lacks its account gets the account of the link of now, also of one
 * that has ended: that is the account it was shared under. The first start of this version reads every
 * record (startFolderWatch), so a later joining under another account finds the account in it.
 */
async function recordOf(deps: FolderDeps, id: string, link: HomeLink | null): Promise<HomeFolder> {
  const r = parse((await deps.storage.getMemory(systemOf(deps.config), keyOf(id)))?.value);
  if (!lacksAccount(r, link)) return r;
  return updateRecord(deps.storage, systemOf(deps.config), keyOf(id), parse, live => (lacksAccount(live, link) ? { ...live, account: link!.account! } : UNCHANGED), { tag: 'folder-share' });
}

interface Running { lists: Map<string, FolderFiles>; watches: Map<string, () => void>; end: () => void; again?: NodeJS.Timeout }
// process-local: the lists this process read from the disk and its watches on the folders, keyed by node id. The disk is the source.
const running = new Map<string, Running>();
const runningOf = (nodeId: string): Running => {
  let r = running.get(nodeId);
  if (!r) running.set(nodeId, r = { lists: new Map(), watches: new Map(), end: () => undefined });
  return r;
};

/** The list of one folder: read once, and again after a change. */
async function listOf(deps: FolderDeps, f: ChosenFolder, keep: readonly string[], fresh = false): Promise<FolderFiles | null> {
  const lists = runningOf(deps.config.nodeId).lists;
  return serialByKey(`shared-folder ${deps.config.nodeId} ${f.id}`, async () => {
    const known = lists.get(f.id);
    if (known && !fresh) return known;
    try {
      const list = await walkFolder(f.path, new Set(keep));
      lists.set(f.id, list);
      return list;
    } catch (err) {
      logger.warn('folder-share: a shared folder could not be read', { id: f.id, error: String(err) });
      lists.delete(f.id);
      return null;
    }
  });
}

/** Null when the caller runs this computer and holds the word. */
async function refusal(caller: CallerContext, word: string): Promise<Refusal | null> {
  if (caller.anonymous || caller.visitor || (caller.kind !== 'owner' && caller.kind !== 'agent')) return refuse(403, 'NOT_THIS_COMPUTER', 'The shared folders belong to the person who runs this computer.');
  return await caller.operator(word) ? null : refuse(403, 'NOT_THIS_COMPUTER', `The shared folders belong to the person who runs this computer, and their agent needs "${word}".`);
}

interface FolderView extends Record<string, unknown> { id: string }

/** Since when the folder is shared on the AIMEAT this computer is joined to now, under the account it joined with. */
const sharedSince = (r: HomeFolder, link: HomeLink | null): string | null =>
  (link?.state === 'joined' && r.on === link.node_id && r.account === (link.account ?? null) ? r.shared_at : null);

async function viewOf(deps: FolderDeps, caller: CallerContext, f: ChosenFolder): Promise<FolderView> {
  const link = await readLink(deps);
  const r = await recordOf(deps, f.id, link);
  const since = sharedSince(r, link);
  const list = f.refusal ? null : await listOf(deps, f, r.keep);
  const t = r.terms;
  return {
    id: f.id, folder: path.basename(f.path) || f.path, ...(caller.inPerson ? { path: f.path } : {}),
    state: f.refusal ?? (!list ? 'missing' : since ? 'shared' : 'chosen'),
    ...(t?.title ? { title: t.title } : {}), ...(t?.description ? { description: t.description } : {}), ...(t?.licence ? { license: t.licence } : {}),
    ...(t?.audience ? { visibility: audienceSaid(t.audience) } : {}), ...(t?.attribution ? { attribution: t.attribution } : {}),
    shared_at: since, kept: r.keep.length,
    ...(list ? { files: list.files.length, bytes: list.bytes, left_out: list.left_out, ...(list.too_many ? { too_many: true, listed_at_most: FOLDER_LIMITS.files } : {}) } : {}),
  };
}

/** The folders of this computer, the AIMEAT they are shared on, and the organisms that can be an audience there. */
export async function folderShares(deps: FolderDeps, caller: CallerContext): Promise<Out> {
  const no = await refusal(caller, 'storage:read');
  if (no) return no;
  const link = await readLink(deps);
  const joined = link?.state === 'joined' ? { url: link.url, node_id: link.node_id, account: link.account } : null;
  const there = joined ? (await readMemberships(deps.storage, caller.ownerGhii)).nodes[joined.node_id] : undefined;
  const folders: FolderView[] = [];
  for (const f of await chosenFolders(deps.config)) folders.push(await viewOf(deps, caller, f));
  return { ok: true, data: {
    desktop: hasDesktop(deps.config), joined,
    // Null: the account here is not connected to the account there, so its organisms are not known here.
    organisms: there ? there.organisms.map(o => ({ id: o.id, name: o.name })) : null,
    folders, shared_files: folders.reduce((n, f) => n + (f.state === 'shared' ? Number(f.files ?? 0) : 0), 0), file_limit: FOLDER_LIMITS.accountFiles,
    page: `${deps.config.baseUrl.replace(/\/+$/, '')}${FOLDERS_PAGE}`,
    ...(folders.length ? {} : { next: 'The person picks a folder in the AIMEAT Desktop app, with the button "Share a folder". No tool can name a folder of the computer.' }),
  } };
}

async function chosen(deps: FolderDeps, id: string): Promise<ChosenFolder | null> {
  return FOLDER_ID_RE.test(id) ? (await chosenFolders(deps.config)).find(f => f.id === id) ?? null : null;
}
const NO_FOLDER = refuse(404, 'NOT_FOUND', 'There is no such folder. The person picks folders in the AIMEAT Desktop app.');

/** What the folder holds, as the person looks at it before sharing. `q` keeps the files whose path has every word. */
export async function folderFiles(deps: FolderDeps, caller: CallerContext, id: string, ask: { q?: string; from?: number; limit?: number }): Promise<Out> {
  const no = await refusal(caller, 'storage:read');
  if (no) return no;
  const f = await chosen(deps, id);
  if (!f) return NO_FOLDER;
  const list = f.refusal ? null : await listOf(deps, f, (await recordOf(deps, id, await readLink(deps))).keep);
  if (!list) return refuse(409, 'FOLDER_NOT_READABLE', 'The folder cannot be read now. It may be on a disk that is not connected.');
  const words = (ask.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? list.files.filter(e => words.every(w => e.p.toLowerCase().includes(w))) : list.files;
  const from = Math.max(0, Math.floor(ask.from ?? 0));
  const limit = Math.min(Math.max(1, Math.floor(ask.limit ?? 50)), 500);
  return { ok: true, data: {
    total: hits.length, left_out: list.left_out,
    files: hits.slice(from, from + limit).map(e => ({ path: e.p, size: e.s, modified: new Date(e.m).toISOString(), media_type: mediaTypeOf(e.p), ...(e.k ? { kept: true } : {}) })),
    next: from + limit < hits.length ? from + limit : null,
  } };
}

export interface FolderChange {
  title?: string;
  description?: string;
  license?: string;
  attribution?: string;
  /** `members`, or `organism:<id>`, several separated by commas. */
  visibility?: string;
  /** Start sharing it. */
  share?: boolean;
  /** Paths of files that are kept on the joined AIMEAT too, so they can be had while the computer is off. */
  keep?: string[];
  /** Paths that are no longer kept there. */
  release?: string[];
}

function audienceIn(said: string): Audience | null {
  if (said.trim() === 'members') return { kind: 'members' };
  const ids = said.split(',').map(p => /^organism:([\w.-]{1,128})$/.exec(p.trim())?.[1]);
  const read = AudienceSchema.safeParse({ kind: 'organisms', ids: [...new Set(ids)] });
  return read.success ? read.data : null;
}
const audienceSaid = (a: Audience): string => (a.kind === 'members' ? 'members' : a.ids.map(o => `organism:${o}`).join(','));

/** Say or change the terms of a folder, and with `share` start sharing it. */
export async function changeFolder(deps: FolderDeps, caller: CallerContext, id: string, change: FolderChange): Promise<Out> {
  const no = await refusal(caller, 'storage:write');
  if (no) return no;
  const f = await chosen(deps, id);
  if (!f) return NO_FOLDER;
  const { share, keep, release } = change;
  const audience = change.visibility === undefined ? undefined : audienceIn(change.visibility);
  if (audience === null) return refuse(400, 'INVALID_INPUT', 'visibility is members (every account of the AIMEAT this computer joined) or organism:<id>, several separated by commas.');
  const words = { title: change.title, description: change.description, licence: change.license, attribution: change.attribution, audience };
  const link = await readLink(deps);
  const before = await recordOf(deps, id, link);
  if (share && !sharedSince(before, link) && !caller.inPerson) {
    return refuse(403, 'PERSON_SHARES_FIRST', `The person looks at the list of the files and shares the folder themselves the first time, on ${deps.config.baseUrl.replace(/\/+$/, '')}${FOLDERS_PAGE}. After that you can change it.`);
  }
  if (share && f.refusal) return refuse(409, 'FOLDER_NOT_SHAREABLE', REFUSED[f.refusal]);
  if (share && link?.state !== 'joined') return refuse(409, 'NOT_JOINED', 'This computer has not joined an AIMEAT on the internet yet, so nobody could find the folder. Join one first.');
  const asked = words.audience?.kind === 'organisms' ? words.audience.ids : [];
  if (asked.length) {
    const mine = new Set(link ? ((await readMemberships(deps.storage, caller.ownerGhii)).nodes[link.node_id]?.organisms ?? []).map(o => o.id) : []);
    const unknown = asked.filter(o => !mine.has(o));
    if (unknown.length) return refuse(400, 'NOT_YOUR_ORGANISM', `You are not a member of ${unknown.join(', ')} on the AIMEAT this computer joined, or your account here is not connected to your account there.`);
  }
  const list = f.refusal ? null : await listOf(deps, f, before.keep);
  // A folder that is shared already stays shared, however many files the folders hold.
  if (share && list && !sharedSince(before, link)) {
    let together = list.files.length;
    for (const s of await sharedNow(deps)) together += (await listOf(deps, s.folder, s.keep))?.files.length ?? 0;
    if (together > FOLDER_LIMITS.accountFiles) {
      return refuse(409, 'TOO_MANY_SHARED_FILES', `The shared folders of one account hold at most ${FOLDER_LIMITS.accountFiles} files together, and with this one they would hold ${together}. Share a smaller folder, or end the share of another one first.`);
    }
  }
  const known = new Set(list?.files.map(e => e.p));
  const gone = (keep ?? []).filter(p => !known.has(p));
  if (gone.length) return refuse(400, 'NOT_IN_FOLDER', `The folder shares no file ${gone.slice(0, 3).map(p => `"${p}"`).join(', ')}.`);

  const said = Object.fromEntries(Object.entries(words).filter(([, v]) => v !== undefined));
  let wrong: Refusal | null = null;
  await updateRecord(deps.storage, systemOf(deps.config), keyOf(id), parse, (live) => {
    wrong = null;
    const since = sharedSince(live, link);
    // Words may be prepared one at a time; a folder that is shared, or is shared now, has them all.
    const schema = share || since ? FolderTermsSchema : patchOf(FolderTermsSchema);
    const merged = Object.keys(said).length || share ? schema.safeParse({ ...(live.terms ?? {}), ...said, ...(change.attribution === '' ? { attribution: undefined } : {}) }) : null;
    if (merged && !merged.success) {
      const said = { licence: 'license', audience: 'visibility' } as Record<string, string>;
      const missing = merged.error.issues.map(i => String(i.path[0] ?? '')).filter(Boolean).map(f => said[f] ?? f);
      wrong = refuse(400, 'TERMS_MISSING', `A shared folder needs a title, a licence and who finds it. Missing or wrong: ${[...new Set(missing)].join(', ')}.`);
      return UNCHANGED;
    }
    const kept = [...new Set([...live.keep.filter(p => !(release ?? []).includes(p)), ...(keep ?? [])])];
    if (kept.length > KEEP_MAX) {
      wrong = refuse(400, 'TOO_MANY_KEPT', `At most ${KEEP_MAX} files of one folder are kept on the server.`);
      return UNCHANGED;
    }
    return {
      terms: merged?.data ?? live.terms, keep: kept,
      ...(share && link && !since ? { shared_at: new Date().toISOString(), on: link.node_id, account: link.account ?? null } : { shared_at: live.shared_at, on: live.on, account: live.account }),
    };
  }, { tag: 'folder-share' });
  if (wrong) return wrong;
  if (keep || release) await listOf(deps, f, (await recordOf(deps, id, link)).keep, true);
  const told = await settle(deps);
  const folder = await viewOf(deps, caller, f);
  // Words of a folder that is not shared concern nobody else.
  if (!folder.shared_at) return { ok: true, data: { folder } };
  return { ok: true, data: { folder, told, ...(told ? {} : { note: 'The AIMEAT you joined did not hear of this change yet. Until it does, everything there is as it was earlier, the audience and the licence too. This computer tells it again by itself.' }) } };
}

const REFUSED: Record<NonNullable<ChosenFolder['refusal']>, string> = {
  missing: 'The folder cannot be read now. It may be on a disk that is not connected.',
  not_absolute: 'The folder has no full path on this computer.',
  network: 'A folder on another computer of the network cannot be shared from here.',
  disk: 'A whole disk cannot be shared. Pick a folder on it.',
  home: 'Your whole home folder, or a folder above it, cannot be shared. Pick a folder in it.',
  app_data: 'This folder holds the data of AIMEAT itself, or is a part of it, so it cannot be shared.',
};

/** End the share. The files stay where they are; the joined AIMEAT removes its list and what it kept. */
export async function endFolder(deps: FolderDeps, caller: CallerContext, id: string): Promise<Out> {
  const no = await refusal(caller, 'storage:write');
  if (no) return no;
  const f = await chosen(deps, id);
  if (!f) return NO_FOLDER;
  const { keep, on } = await recordOf(deps, id, await readLink(deps));
  // The record first: from now on this computer answers nothing of the folder, whatever happens next.
  await deps.storage.bulkDeleteMemory([{ ownerGaii: systemOf(deps.config), key: keyOf(id) }]);
  await forgetChosen(deps.config, id);
  runningOf(deps.config.nodeId).lists.delete(id);
  const told = await settle(deps);
  if (told) return { ok: true, data: { ended: id, told } };
  const kept = on ? keep.length : 0;
  return { ok: true, data: {
    ended: id, told, ...(kept ? { kept } : {}),
    note: `The AIMEAT you joined was not reached. This computer tells it again by itself, and it removes the folder from its search when it hears. Nobody gets files from this computer meanwhile.${kept
      ? ` ${kept === 1 ? 'The file that is kept there too' : `The ${kept} files that are kept there too`} can still be taken until then; to remove ${kept === 1 ? 'it' : 'them'} now, delete shared-folders/${id} from your files there.` : ''}`,
  } };
}

/** The folders that are shared now, with their terms. */
async function sharedNow(deps: FolderDeps): Promise<Array<{ folder: ChosenFolder; terms: FolderTerms; shared_at: string; keep: string[] }>> {
  const out = [];
  const link = await readLink(deps);
  if (!link) return [];
  for (const folder of await chosenFolders(deps.config)) {
    // Every record is read, also when nothing is joined or the folder is not there now: one that lacks its account gets it here.
    const r = await recordOf(deps, folder.id, link);
    if (folder.refusal) continue;
    const since = sharedSince(r, link);
    const terms = since ? FolderTermsSchema.safeParse(r.terms) : null;
    if (since && terms?.success) out.push({ folder, terms: terms.data, shared_at: since, keep: r.keep });
  }
  return out;
}

/** Bring the watches in line with what is shared, and tell the joined AIMEAT. */
async function settle(deps: FolderDeps): Promise<boolean> {
  const { watches } = runningOf(deps.config.nodeId);
  const shared = await sharedNow(deps);
  for (const [id, end] of watches) if (!shared.some(s => s.folder.id === id)) { end(); watches.delete(id); }
  for (const s of shared) {
    if (watches.has(s.folder.id)) continue;
    watches.set(s.folder.id, watchFolder(s.folder.path, () => runAsNode(deps.config.nodeId, () => {
      changedOnDisk(deps, s.folder).catch((err: unknown) => logger.warn('folder-share: a change in a shared folder was not taken in', { error: String(err) }));
    })));
  }
  emitChange(FOLDERS_DOMAIN);
  return tellUntilHeard(deps);
}

/** How long after a notice that did not arrive the next one goes: a minute, five minutes, and then half an hour each time. */
const AGAIN_MS = [60_000, 300_000, 1_800_000] as const;

/** Tell the joined AIMEAT now, and when it was not reached, again later until it was. */
async function tellUntilHeard(deps: FolderDeps, attempt = 0): Promise<boolean> {
  const r = runningOf(deps.config.nodeId);
  clearTimeout(r.again);
  const told = await tellFoldersChanged(deps);
  // One wait at a time: another change while this one was told has its own.
  clearTimeout(r.again);
  if (told || (await readLink(deps))?.state !== 'joined') return told;
  r.again = setTimeout(() => runAsNode(deps.config.nodeId, () => {
    // The watch ended meanwhile: nothing is told from here any more.
    if (running.get(deps.config.nodeId) !== r) return;
    tellUntilHeard(deps, attempt + 1).catch((err: unknown) => logger.warn('folder-share: the joined AIMEAT was not told of the folders', { error: String(err) }));
  }), AGAIN_MS[Math.min(attempt, AGAIN_MS.length - 1)]);
  r.again.unref();
  return false;
}

async function changedOnDisk(deps: FolderDeps, f: ChosenFolder): Promise<void> {
  const before = runningOf(deps.config.nodeId).lists.get(f.id)?.version;
  const now = await listOf(deps, f, (await recordOf(deps, f.id, await readLink(deps))).keep, true);
  if (now?.version === before) return;
  emitChange(FOLDERS_DOMAIN);
  await tellUntilHeard(deps);
}

/** Say to the joined AIMEAT that the folders changed; it asks for them. False when it was not reached. */
export async function tellFoldersChanged(deps: FolderDeps): Promise<boolean> {
  const link = await readLink(deps);
  if (link?.state !== 'joined') return false;
  const headers = await signNodeRequest(deps.storage, deps.config, link.node_id, askFields(FOLDERS_CHANGED_PATH));
  const answer = await peerFetch(`${link.url}${FOLDERS_CHANGED_PATH}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' }, { timeoutMs: deps.config.federationTimeoutMs });
  return answer.ok && answer.status < 300;
}

/** At start: watch the folders that are shared, and the place where the app notes a new one. */
export async function startFolderWatch(deps: FolderDeps): Promise<void> {
  const dir = deps.config.sharedFoldersDir;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const w = watch(dir, { persistent: false }, () => runAsNode(deps.config.nodeId, () => {
    settle(deps).catch((err: unknown) => logger.warn('folder-share: a picked folder was not taken in', { error: String(err) }));
  }));
  w.on('error', (err) => { logger.warn('folder-share: newly picked folders are seen when the page is opened', { error: String(err) }); w.close(); });
  runningOf(deps.config.nodeId).end = () => w.close();
  // The joined AIMEAT asks by itself when the connection opens.
  await settle(deps);
}

export function stopFolderWatch(nodeId: string): void {
  const r = running.get(nodeId);
  if (!r) return;
  r.end();
  clearTimeout(r.again);
  for (const end of r.watches.values()) end();
  running.delete(nodeId);
}

// ── The answers to the joined AIMEAT ─────────────────────────────

/** The folders shared on it now. */
export async function cardsFor(deps: FolderDeps): Promise<FolderCard[]> {
  const cards: FolderCard[] = [];
  for (const s of await sharedNow(deps)) {
    const list = await listOf(deps, s.folder, s.keep);
    if (list) cards.push({ ...s.terms, id: s.folder.id, files: list.files.length, bytes: list.bytes, version: list.version, shared_at: s.shared_at });
  }
  return cards;
}

async function sharedOne(deps: FolderDeps, id: string): Promise<{ folder: ChosenFolder; list: FolderFiles } | null> {
  const s = (await sharedNow(deps)).find(x => x.folder.id === id);
  const list = s ? await listOf(deps, s.folder, s.keep) : null;
  return s && list ? { folder: s.folder, list } : null;
}
const NOT_SHARED = refuse(404, 'NOT_SHARED', 'This computer shares no such folder or file now.');

/** One page of a folder's list, of the version that is asked for. */
export async function pageFor(deps: FolderDeps, id: string, from: number, version: string): Promise<Out<{ version: string; files: FileEntry[]; next: number | null }>> {
  const s = await sharedOne(deps, id);
  if (!s) return NOT_SHARED;
  if (version && version !== s.list.version) return refuse(409, 'LIST_CHANGED', 'The folder changed. Ask for the folders again.');
  const at = Math.max(0, Math.floor(from) || 0);
  const next = at + FOLDER_LIMITS.page;
  return { ok: true, data: { version: s.list.version, files: s.list.files.slice(at, next), next: next < s.list.files.length ? next : null } };
}

async function entryFor(deps: FolderDeps, id: string, fileId: string): Promise<{ root: string; entry: FileEntry } | null> {
  const s = await sharedOne(deps, id);
  // The ids are computed once per reading of the folder: each piece of a download asks here.
  const entry = s?.list.files[placeIn(await indexOf(id, s.list.files), fileId)];
  return s && entry ? { root: s.folder.path, entry } : null;
}

/** One piece of a file, of at most `length` bytes, while it is the one the asker was told about. */
export async function pieceFor(deps: FolderDeps, id: string, fileId: string, ask: { from: number; size: number; modified: number; length: number }): Promise<Out<Buffer>> {
  const found = await entryFor(deps, id, fileId);
  if (!found) return NOT_SHARED;
  const opened = await openShared(found.root, { p: found.entry.p, s: ask.size, m: ask.modified });
  if (!opened) return refuse(409, 'FILE_CHANGED', 'The file changed or went away after it was taken. Take it again.');
  try {
    const length = Math.max(0, Math.min(FOLDER_LIMITS.piece, ask.length, opened.size - ask.from));
    const piece = Buffer.allocUnsafe(length);
    let got = 0;
    while (got < length) {
      const { bytesRead } = await opened.handle.read(piece, got, length - got, ask.from + got);
      if (!bytesRead) return refuse(409, 'FILE_CHANGED', 'The file changed while it was read. Take it again.');
      got += bytesRead;
    }
    // Saved over while it was read: the piece may hold some of the new content.
    const now = await opened.handle.stat();
    if (now.size !== ask.size || Math.floor(now.mtimeMs) !== ask.modified) return refuse(409, 'FILE_CHANGED', 'The file changed while it was read. Take it again.');
    return { ok: true, data: piece };
  } finally {
    await opened.handle.close();
  }
}
