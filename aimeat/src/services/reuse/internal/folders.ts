/**
 * @file src/services/reuse/internal/folders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Folders shared from people's own computers as material a search finds, looks into and
 *   takes (services/folder-share/). The material is the folder: a search shows it once, with the names
 *   of the files that met the words, and one file or all of it is taken.
 * @structure foldersFor(deps, caller, q, maker) · openFolder · folderFileOf · folderFileNamed · listFolder · computerNow · folderPage · folderSource
 * @usage const items = await foldersFor(deps, caller, 'harbour photos');
 * @version-history
 *   2026-12-29 — A search reads the list of a folder only when a path of it may have the words, and going
 *     through a long list leaves the event loop its turns (security review portion 90).
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { localAccountName } from '../../../utils/gaii.js';
import { loopTurns } from '../../../utils/loop-turns.js';
import type { CallerContext } from '../../caller-context.js';
import { termsOfLicence, type ReuseTerms } from '../../datapackage/reuse-terms.js';
import { purposeQuery } from '../../text-match/purpose-match.js';
import { ADDRESS_HOURS, fileAddress, findFolder, folderFor, dailyLimitOf, leftToday } from '../../folder-share/transfer.js';
import { fileIdOf, fileVersion, type FileEntry } from '../../folder-share/contract.js';
import { folderFactsOf, folderFileById, folderFileIn, folderFilesOf, sharedFolders, standing, type FolderRow } from '../../folder-share/lists.js';
import { isTable, mediaTypeOf } from '../../folder-share/rules.js';
import { cut, REUSE_LIMITS, type ItemId, type ReuseDeps, type ReuseItem } from '../contract.js';

/** File names one item shows, and files one answer lists. */
const NAMES = 5;
export const FILES_LISTED = 100;

type FolderId = ItemId & { kind: 'folder' };

const wordsOf = (q: string | undefined): string[] => [...new Set((q ?? '').split(/[,;\n]/).flatMap(p => purposeQuery(p)?.words ?? []))].filter(w => w.length > 2);

/** Characters of paths that are searched before the event loop has its turn. */
const TURN = 512 * 1024;

/** How many paths have one of the words, and the first NAMES of them, those with the most words first. */
async function matching(files: readonly FileEntry[], words: readonly string[]): Promise<{ count: number; names: string[] }> {
    let count = 0;
    // By how many words a path has; within one number, the order of the list.
    const best = new Map<number, string[]>();
    const turn = loopTurns(TURN);
    for (const f of files) {
        const p = f.p.toLowerCase();
        let n = 0;
        for (const w of words) if (p.includes(w)) n++;
        if (n) {
            count++;
            const at = best.get(n);
            if (!at) best.set(n, [f.p]); else if (at.length < NAMES) at.push(f.p);
        }
        if (turn.due(p.length * (1 + words.length))) await turn.take();
    }
    return { count, names: [...best].sort((a, b) => b[0] - a[0]).flatMap(([, names]) => names).slice(0, NAMES) };
}

/** The terms of a folder: its licence, and what a folder's sharer cannot be asked by the licence alone. */
export const folderTerms = (row: FolderRow): ReuseTerms => termsOfLicence(row.card.licence);

const idOf = (row: FolderRow, file?: string): string => `folder:${localAccountName(row.ownerGhii)}/${row.card.id}${file ? `/${file}` : ''}`;

/** The page that shows the folder to somebody who may have it. */
export const folderPage = (deps: ReuseDeps, row: FolderRow): string => `${deps.config.baseUrl.replace(/\/+$/, '')}/v1/profile?tab=discover&reuse=folder&folder=${encodeURIComponent(idOf(row))}`;

/** May the caller be shown a folder shared with an organism? As for a package shared with one. */
const readsOrganisms = (caller: CallerContext, row: FolderRow): boolean => row.card.audience.kind === 'members' || caller.has('organism:read');

/** The folders this caller may take from. With `maker`, that person's only. */
export async function foldersFor(deps: ReuseDeps, caller: CallerContext, q?: string, maker?: string): Promise<ReuseItem[]> {
    if (!deps.config.homeComputersEnabled || !deps.config.homeComputersFolders) return [];
    const words = wordsOf(q);
    const out: ReuseItem[] = [];
    for (const row of await sharedFolders(deps)) {
        const owner = localAccountName(row.ownerGhii);
        if ((maker && maker !== owner) || !readsOrganisms(caller, row) || !await folderFor(deps, row, caller.auth)) continue;
        const { connected, stale } = standing(await deps.storage.getFederationPeer(row.node_id));
        if (stale) continue;
        const { files, tables, newest, first, mayHold } = await folderFactsOf(deps, row);
        // The list is read only for words that a path of it may have.
        const near = words.filter(mayHold);
        const met = near.length ? await matching(await folderFilesOf(deps, row), near) : { count: 0, names: [] };
        out.push({
            id: idOf(row), title: cut(row.card.title, 300), description: cut(row.card.description, REUSE_LIMITS.description),
            kind: tables * 2 > files ? 'data' : 'content', where: deps.config.nodeId, maker: owner, terms: folderTerms(row), price: null, address: folderPage(deps, row),
            // A computer's clock may be wrong: a time after now says nothing about the material.
            updated: newest > 0 ? new Date(Math.min(newest, Date.now())).toISOString() : row.card.shared_at,
            folder: { files, bytes: row.card.bytes, matching: met.count, names: (met.count ? met.names : first).slice(0, NAMES).map(p => cut(p, 200)) },
            connected, ...(tables ? { importable: 'probably' as const } : {}), ...(owner === caller.owner ? { own: true as const } : {}),
        });
    }
    return out;
}

/** The folder an id names, when the caller may have it. */
export async function openFolder(deps: ReuseDeps, caller: CallerContext, id: FolderId): Promise<FolderRow | null> {
    const row = await findFolder(deps, id.owner, id.folder, caller.auth);
    return row && readsOrganisms(caller, row) ? row : null;
}

/** The file with this path in the folder, or this name when only one file has it. */
function byPath(files: readonly FileEntry[], w: string): FileEntry | null {
    const named: FileEntry[] = [];
    for (const f of files) {
        if (f.p === w) return f;
        if (f.p.endsWith(`/${w}`) && !w.includes('/')) named.push(f);
    }
    return named.length === 1 ? named[0]! : null;
}

/** The file `named` by its id, its path in the folder, or its name when only one file has it. */
export function folderFileOf(row: FolderRow, files: readonly FileEntry[], named: string): FileEntry | null {
    const w = named.trim();
    return folderFileIn(row, files, w) ?? byPath(files, w);
}

/** The same without the list for a file named by its id, which is how an item of a search names it. */
export async function folderFileNamed(deps: ReuseDeps, row: FolderRow, named: string): Promise<FileEntry | null> {
    const w = named.trim();
    return await folderFileById(deps, row, w) ?? byPath(await folderFilesOf(deps, row), w);
}

export interface FolderFile {
    /** What action take and import are given in `file`. */
    path: string;
    /** The id of this file alone, as an item. */
    id: string;
    size: number;
    modified: string;
    media_type: string;
    table: boolean;
    /** It can be had while the computer is off. */
    kept_here?: true;
    /** Where it is downloaded, once it is taken. */
    url?: string;
}

const fileView = (row: FolderRow, f: FileEntry, base?: string): FolderFile => {
    const id = fileIdOf(row.card.id, f.p);
    return {
        path: f.p, id: idOf(row, id), size: f.s, modified: new Date(f.m).toISOString(), media_type: mediaTypeOf(f.p), table: isTable(f.p),
        ...(row.kept[id] === fileVersion(f) ? { kept_here: true as const } : {}), ...(base ? { url: `${base}/${id}` } : {}),
    };
};

/** The files whose path has every one of the words. */
async function withEvery(files: FileEntry[], words: readonly string[]): Promise<FileEntry[]> {
    if (!words.length) return files;
    const hits: FileEntry[] = [];
    const turn = loopTurns(TURN);
    for (const f of files) {
        const p = f.p.toLowerCase();
        if (words.every(w => p.includes(w))) hits.push(f);
        if (turn.due(p.length * (1 + words.length))) await turn.take();
    }
    return hits;
}

/** One part of a folder's list: every file, or the ones whose path has every word of `q`. */
export async function listFolder(deps: ReuseDeps, row: FolderRow, ask: { q?: string; from?: number; only?: FileEntry }): Promise<{ files: FolderFile[]; total: number; next: number | null }> {
    const words = [...new Set((ask.q ?? '').toLowerCase().split(/\s+/).filter(Boolean))];
    const hits = ask.only ? [ask.only] : await withEvery(await folderFilesOf(deps, row), words);
    const from = Math.max(0, Math.floor(ask.from ?? 0));
    const next = from + FILES_LISTED;
    return { files: hits.slice(from, next).map(f => fileView(row, f)), total: hits.length, next: next < hits.length ? next : null };
}

/** The state of the folder's computer in words, for an answer. */
export async function computerNow(deps: ReuseDeps, row: FolderRow): Promise<{ connected: boolean; last_seen: string | null }> {
    const peer = await deps.storage.getFederationPeer(row.node_id);
    return { connected: standing(peer).connected, last_seen: peer?.lastSeen ?? null };
}

/** The folder, or one file of it, as something to take: what a receipt names, and how the files are had. */
export async function folderSource(deps: ReuseDeps, caller: CallerContext, row: FolderRow, named?: string): Promise<{
    id: string; title: string; version: string; address: string; terms: ReuseTerms; words?: string; read: Record<string, unknown>;
} | null> {
    const one = named ? await folderFileNamed(deps, row, named) : null;
    if (named && !one) return null;
    const now = await computerNow(deps, row);
    const left = await leftToday(deps, caller.ownerGhii);
    const how = {
        valid_hours: ADDRESS_HOURS, connected: now.connected, ...(left === null ? {} : { left_today_bytes: left, daily_limit_bytes: dailyLimitOf(deps) }),
        ...(now.connected ? {} : { note: 'The computer that shares this is not connected now. The addresses work when it is, for a day; after that take it again.' }),
    };
    const base = { address: folderPage(deps, row), terms: folderTerms(row), ...(row.card.attribution ? { words: row.card.attribution } : {}) };
    if (one) {
        const id = fileIdOf(row.card.id, one.p);
        const url = await fileAddress(deps, row, caller.auth, id);
        return { ...base, id: idOf(row, id), title: cut(`${row.card.title}: ${one.p}`, 300), version: fileVersion(one), read: { files: [{ ...fileView(row, one), url }], total: 1, ...how } };
    }
    const files = await folderFilesOf(deps, row);
    const at = await fileAddress(deps, row, caller.auth);
    return { ...base, id: idOf(row), title: cut(row.card.title, 300), version: row.card.version, read: {
        files: files.slice(0, FILES_LISTED).map(f => fileView(row, f, at)), total: files.length, ...how,
        ...(files.length > FILES_LISTED ? { files_base: at, more: `The first ${FILES_LISTED} of ${files.length} files are here. Action look lists the others (from, q); a file's address is files_base, a slash and the last part of its id.` } : {}),
    } };
}
