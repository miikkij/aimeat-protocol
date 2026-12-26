/**
 * @file src/services/folder-share/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A folder on a person's own computer that others find and take files from, and what the two
 *   ends agree on: the home computer, which has the files, and the AIMEAT it joined, which keeps the list
 *   of their names.
 *
 *   THE FILES STAY ON THE COMPUTER. The joined AIMEAT stores the folder's title, licence, audience and
 *   the list (path, size, time of change). A file crosses the computer's open connection when somebody
 *   takes it, in pieces, and is not stored on the way.
 *
 *   ONLY THE DESKTOP APP NAMES A FOLDER. It writes one small file per folder the person picked in the
 *   system's own dialog (./scan.ts). No route and no tool takes a path.
 *
 *   The joined AIMEAT asks; the computer answers three signed requests: its folders, one page of a
 *   folder's list, one file (its hash, or one piece of its bytes). The computer says only that something
 *   changed.
 * @structure FOLDER_LIMITS · Audience · FolderTerms · FileEntry · FolderCard · addresses · schemas · fileIdOf ·
 *   entryOf · signed fields
 * @usage const page = await ask(`${FOLDERS_PATH}/${id}/files?from=0`);
 * @version-history
 *   v1.0.1 — 2026-12-26 — accountFiles: how many files the shared folders of one account hold together (security review, portion 80).
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const FOLDER_LIMITS = {
  /** Folders one computer shares at a time. */
  folders: 50,
  /** Files of one folder that are listed. A folder with more is shared in parts, and the person is told. */
  files: 100_000,
  /** Files of all shared folders of one account together, on all its computers. */
  accountFiles: 1_000_000,
  /** Entries in one page of the list, and in one stored record of it. */
  page: 2000,
  /** Bytes of one piece of a file. The next piece is asked when the reader took this one. */
  piece: 4 * 1024 * 1024,
  /** Characters. */
  path: 1000, title: 200, description: 2000, licence: 200, attribution: 300,
  organisms: 50,
  /** A computer that has not connected for this long is no longer in the search. */
  staleDays: 30,
} as const;

export const FOLDER_ID_RE = /^[a-z0-9]{12}$/;
export const FILE_ID_RE = /^[a-f0-9]{16}$/;

/** Who finds the folder: everybody with an account on the joined AIMEAT, or the members of named organisms. */
export const AudienceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('members') }).strict(),
  z.object({ kind: z.literal('organisms'), ids: z.array(z.string().min(1).max(128)).min(1).max(FOLDER_LIMITS.organisms) }).strict(),
]);
export type Audience = z.infer<typeof AudienceSchema>;

/** One line without control or invisible direction characters, which could make a name read as another. */
const line = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[\p{Cc}\p{Cf}]/u.test(s), 'one line of visible characters');

/** What the person decides about a shared folder. */
export const FolderTermsSchema = z.object({
  title: line(FOLDER_LIMITS.title),
  description: z.string().trim().max(FOLDER_LIMITS.description).default(''),
  licence: line(FOLDER_LIMITS.licence),
  attribution: line(FOLDER_LIMITS.attribution).optional(),
  audience: AudienceSchema,
}).strict();
export type FolderTerms = z.infer<typeof FolderTermsSchema>;

/** One file of the list. Short names, because a folder has thousands. */
export const FileEntrySchema = z.object({
  /** The path inside the folder, parts joined with `/`. */
  p: z.string().min(1).max(FOLDER_LIMITS.path).refine(isPlainPath, 'a path inside the folder'),
  /** Bytes. */
  s: z.number().int().min(0),
  /** The time of change, in whole milliseconds. */
  m: z.number().int().min(0),
  /** The person keeps this file on the joined AIMEAT too. */
  k: z.literal(1).optional(),
}).strict();
export type FileEntry = z.infer<typeof FileEntrySchema>;

/** A shared folder as the computer states it. */
export const FolderCardSchema = FolderTermsSchema.extend({
  id: z.string().max(12).regex(FOLDER_ID_RE),
  files: z.number().int().min(0).max(FOLDER_LIMITS.files),
  bytes: z.number().int().min(0),
  /** A hash of the whole list: another list, another version. */
  version: z.string().max(64).regex(/^[a-f0-9]{64}$/),
  shared_at: z.string().min(10).max(40),
}).strict();
export type FolderCard = z.infer<typeof FolderCardSchema>;

export const FolderListSchema = z.object({ folders: z.array(FolderCardSchema).max(FOLDER_LIMITS.folders) });
export const FilePageSchema = z.object({
  version: z.string().max(64), files: z.array(FileEntrySchema).max(FOLDER_LIMITS.page), next: z.number().int().nullable(),
});

/** The state of one file, as a receipt names it. Another content has another time of change. */
export const fileVersion = (f: Pick<FileEntry, 's' | 'm'>): string => `${f.s}-${f.m}`;

/** Parts joined with `/`, none of them empty, `.` or `..`, and nothing another system reads as a separator or a drive. */
export function isPlainPath(p: string): boolean {
  return !/[\\\p{Cc}]/u.test(p) && !/^[a-z]:/i.test(p) && p.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/** The id of a file in its folder. It says nothing of the path to whoever sees an address. */
export function fileIdOf(folderId: string, path: string): string {
  return createHash('sha256').update(`${folderId}\n${path}`).digest('hex').slice(0, 16);
}

/** The version of a list. */
export function versionOf(files: readonly FileEntry[]): string {
  const hash = createHash('sha256');
  for (const f of files) hash.update(`${f.p}\n${f.s} ${f.m} ${f.k ?? 0}\n`);
  return hash.digest('hex');
}

/** Where a home computer answers about its folders, and where it says that they changed. */
export const FOLDERS_PATH = '/v1/federation/shared-folders';
export const FOLDERS_CHANGED_PATH = '/v1/federation/shared-folders/changed';

/** What the signature of a request between the two covers: the address with its query. */
export const askFields = (pathWithQuery: string): Record<string, string> => ({ asks: 'shared-folders', path: pathWithQuery });
