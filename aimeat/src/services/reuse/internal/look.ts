/**
 * @file src/services/reuse/internal/look.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Look at one found item before it is taken: the files of a dataset, and what a table holds
 *   (its rows, its columns with their values, its first rows). Action `look` of aimeat_reuse and
 *   GET /v1/reuse/material.
 *
 *   NOTHING IS WRITTEN AND NOBODY IS TOLD. A receipt says that a material was used, so it must not be
 *   the price of finding out whether it fits: a source list would then name what was only opened.
 * @structure LookInput · Looked · lookAtMaterial(deps, caller, input)
 * @usage const out = await lookAtMaterial(deps, caller, { id: 'avoindata:hinnat', file: 'data.csv' });
 * @version-history
 *   2026-12-29 — A file is fetched in its account's turn (security review portion 90).
 *   2026-12-26 — A table is read in its account's turn (security review, portion 80).
 *   2026-12-24 — A folder on somebody's own computer: its files, and what one of its tables holds.
 *   2026-12-24 — Only an Excel sheet is told that it is past the row limit; CSV and JSON have none.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { logger } from '../../../utils/logger.js';
import type { CallerContext } from '../../caller-context.js';
import { termsOfLicence, type ReuseTerms } from '../../datapackage/reuse-terms.js';
import { openPackage, readAllRows } from '../../datapackage/store.js';
import { licenseOf } from '../../datapackage/version-audience.js';
import { surveyDatastore } from '../../dataproduct/datastore.js';
import { DataProductError } from '../../dataproduct-record/definition.js';
import { columnsOf, fetchTableFile, kindOfBytes } from '../../dataproduct/source-url.js';
import type { FileEntry } from '../../folder-share/contract.js';
import { folderFilesOf, type FolderRow } from '../../folder-share/lists.js';
import { isTable } from '../../folder-share/rules.js';
import { readFile } from '../../folder-share/transfer.js';
import { TableFileError, tableFileLimits, type TableSurvey } from '../../table-file/contract.js';
import { surveyTable } from '../../table-file/read-bounded.js';
import { surveyRows } from '../../table-file/survey.js';
import { fileNamed, openCatalogueItem, tableFormat, type CatalogueFile } from './catalogues.js';
import { cut, localItemId, parseItemId, refuse, type ItemId, type ReuseDeps, type ReuseResult } from '../contract.js';
import { computerNow, folderFileOf, folderPage, folderTerms, listFolder, openFolder, type FolderFile } from './folders.js';

export interface LookInput {
    id: string;
    /** One file of a dataset by its address or title, or one table of a package. */
    file?: string;
    sheet?: string;
    /** A folder: only the files whose path has every word of this. */
    q?: string;
    /** A folder: the first file of the list to show, for the next part of a long one. */
    from?: number;
}

export interface Looked {
    id: string;
    title: string;
    description: string;
    maker: string;
    address?: string;
    terms: ReuseTerms;
    /** The dataset's files; `table` marks the ones that may be read as a table. */
    files?: Array<{ title: string; format: string; url: string; table: boolean }>;
    /** A folder on somebody's own computer: one part of its list, and whether the computer is connected now. */
    folder?: { files: FolderFile[]; total: number; next: number | null; connected: boolean; last_seen: string | null };
    /** The tables of a package of this node. */
    tables?: string[];
    /** What one table holds: the one `file` names, or the only one there is. */
    table?: TableSurvey & { file: string; note?: string };
    /** Why `table` is not there. */
    table_error?: string;
    next: string;
}

const NEXT = 'Nothing was taken. Bring a table in with action import; `filter` and `columns` take a part of it.';

export async function lookAtMaterial(deps: ReuseDeps, caller: CallerContext, input: LookInput): Promise<ReuseResult<Looked>> {
    const id = parseItemId(input.id, deps.config.nodeId);
    if (!id) return refuse(400, 'INVALID_INPUT', 'id is the id of an item a search found, e.g. "avoindata:city-prices".');
    if (id.kind === 'offer' || (id.kind !== 'catalogue' && id.node)) {
        return refuse(409, 'NOT_HERE', 'This material is on another server or is something on sale, so its rows cannot be shown from here. The search result has its terms and its address.');
    }
    if (id.kind === 'pkg') {
        const ref = localItemId(id);
        const opened = await openPackage(deps, ref, deps.config.nodeId, caller.auth);
        if (!opened) return refuse(404, 'NOT_FOUND', `There is no material "${input.id}" that you can open.`);
        const d = opened.descriptor;
        const tables = d.resources.map(r => r.name);
        const name = input.file ?? tables[0];
        const read = name ? await readAllRows(deps, ref, deps.config.nodeId, name, caller.auth) : null;
        return { ok: true, data: {
            id: ref, title: cut(d.title ?? d.name, 300), description: cut(d.description ?? '', 1000), maker: id.owner, address: opened.descriptorUrl,
            terms: termsOfLicence(licenseOf(d), d.licenses?.[0]?.path), tables,
            ...(read && name ? { table: { ...surveyRows(read.schema.fields.map(f => f.name), read.rows), file: name } }
                : { table_error: `The package has no table "${cut(String(name), 100)}".` }),
            next: NEXT,
        } };
    }
    if (id.kind === 'folder') return lookInFolder(deps, caller, id, input);
    const found = await openCatalogueItem(deps, id);
    if (!found.ok) return found;
    const { item, files } = found.data;
    const inTable = files.filter(f => tableFormat(f));
    const file = input.file?.trim() ? fileNamed(files, input.file) : inTable.length === 1 ? inTable[0] : undefined;
    return { ok: true, data: {
        id: item.id, title: item.title, description: item.description, maker: item.maker, ...(item.address ? { address: item.address } : {}), terms: item.terms,
        files: files.map(f => ({ title: f.title || f.format || f.url, format: f.format, url: f.url, table: !!tableFormat(f) })),
        ...(file ? await tableOf(deps, caller, file, input.sheet)
            : input.file?.trim() ? { table_error: `The dataset has no file "${cut(input.file, 200)}". Name one of \`files\` by its url.` } : {}),
        next: file || !inTable.length ? NEXT : `Name one of \`files\` in \`file\` to see its columns and first rows. ${NEXT}`,
    } };
}

async function lookInFolder(deps: ReuseDeps, caller: CallerContext, id: ItemId & { kind: 'folder' }, input: LookInput): Promise<ReuseResult<Looked>> {
    const row = await openFolder(deps, caller, id);
    if (!row) return refuse(404, 'NOT_FOUND', `There is no material "${cut(input.id, 200)}" that you can open. Search again: it may not be shared with you any more.`);
    const named = id.file ?? input.file;
    const entry = named ? folderFileOf(row, await folderFilesOf(deps, row), named) : null;
    const [list, now] = await Promise.all([
        listFolder(deps, row, { ...(entry ? { only: entry } : {}), ...(input.q ? { q: input.q } : {}), ...(input.from ? { from: input.from } : {}) }),
        computerNow(deps, row),
    ]);
    return { ok: true, data: {
        id: localItemId(id), title: cut(row.card.title, 300), description: cut(row.card.description, 1000), maker: id.owner, address: folderPage(deps, row), terms: folderTerms(row),
        folder: { ...list, ...now },
        ...(named && !entry ? { table_error: `The folder shares no file "${cut(named, 200)}". Name one of \`folder.files\` by its path.` } : {}),
        ...(entry && isTable(entry.p) ? await tableOfFolder(deps, caller, row, entry, input.sheet) : {}),
        next: `Nothing was taken. Action take answers with the addresses the files are downloaded from; action import brings one file into a project.${list.next === null ? '' : ` The list goes on: ask again with from ${list.next}, or with q for the files whose path has those words.`}`,
    } };
}

async function tableOfFolder(deps: ReuseDeps, caller: CallerContext, row: FolderRow, entry: FileEntry, sheet?: string): Promise<Pick<Looked, 'table' | 'table_error'>> {
    const limits = tableFileLimits(deps.config);
    if (entry.s > limits.maxBytes) return { table_error: `The file is past the ${Math.floor(limits.maxBytes / 1024 / 1024)} MB that is read here. Take it and open it on your own computer.` };
    const got = await readFile(deps, row, entry, caller.owner);
    if (!got.ok) return { table_error: got.message };
    const kind = kindOfBytes(got.data);
    if (typeof kind !== 'string') return { table_error: `The file is ${kind.not}, not a table.` };
    try {
        const table = await surveyTable(got.data, { kind, header: 'auto', ...(sheet ? { sheet } : { pick: 'largest' as const }) }, limits, { account: caller.ownerGhii });
        return { table: { ...table, file: entry.p, ...pastRows(kind, table.rows, limits.maxRows) } };
    } catch (err) {
        if (err instanceof TableFileError) return { table_error: err.what };
        logger.warn('reuse: a file of a folder could not be looked at', { error: String(err) });
        return { table_error: 'The file could not be read as a table.' };
    }
}

const pastRows = (kind: string, rows: number, max: number): { note?: string } =>
    (kind === 'xlsx' && rows > max ? { note: `Import takes at most ${max} rows of an Excel sheet, so give it a filter.` } : {});

async function tableOf(deps: ReuseDeps, caller: CallerContext, file: CatalogueFile, sheet?: string): Promise<Pick<Looked, 'table' | 'table_error'>> {
    const limits = tableFileLimits(deps.config);
    const name = file.title || file.url;
    try {
        const got = await fetchTableFile(file.url, limits.maxBytes, caller.ownerGhii);
        const table = await surveyTable(got.bytes, { kind: got.kind, header: 'auto', ...(sheet ? { sheet } : { pick: 'largest' as const }) }, limits, { account: caller.ownerGhii });
        const telling = columnsOf(file.url, got.bytes);
        if (telling) table.columns = table.columns.filter(c => telling.includes(c.name));
        if (telling) table.sample = table.sample.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => telling.includes(k))));
        return { table: { ...table, file: name, ...pastRows(got.kind, table.rows, limits.maxRows) } };
    } catch (err) {
        if (err instanceof TableFileError && err.code === 'FILE_TOO_LARGE' && file.datastore) {
            try {
                return { table: { ...await surveyDatastore(file.datastore, caller.ownerGhii), file: name, note: 'The file is past the size limit. Its publisher hands out a part of the rows: give import a filter with conditions on a place, a subject or a period. The columns show only some of their values, and a value that adds up others may be missing here.' } };
            } catch (inner) {
                logger.warn('reuse: a datastore did not answer', { error: String(inner) });
            }
        }
        if (err instanceof TableFileError) return { table_error: err.what };
        if (err instanceof DataProductError) return { table_error: err.message };
        logger.warn('reuse: a file could not be looked at', { error: String(err) });
        return { table_error: 'The file could not be read as a table.' };
    }
}
