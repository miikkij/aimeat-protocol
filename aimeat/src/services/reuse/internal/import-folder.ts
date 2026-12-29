/**
 * @file src/services/reuse/internal/import-folder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bring one file of a folder on somebody's own computer into a workspace
 *   (services/folder-share/): a table as a data package, as every other table, and any other file as a
 *   stored file the workspace reads. Its document has the same source, licence and credit lines.
 *
 *   ONE FILE AT A TIME. A whole folder stays where it is and is downloaded with action take: a project
 *   names what it uses, and this server does not fill with folders nobody opens.
 *
 *   THE PROJECT'S READERS ARE THE SHARER'S CHOICE. A folder shared with one organism goes into a
 *   workspace of that organism only; one shared with every account here goes into any.
 * @structure importFromFolder(deps, caller, id, input, place, opts)
 * @usage return importFromFolder(deps, caller, id, input, place.data, opts);
 * @version-history
 *   2026-12-29 — A page that anyone with the link opens names the stored file without its address and
 *     without the folder's description (security review portion 92, B-3).
 *   2026-12-29 — The workspace gets its space for material when the file is here, so a refused import makes
 *     none and asks nobody to approve one (security review portion 90).
 *   2026-12-26 — A take refused after the copy removes what this import made new: the stored file, or the
 *     product and package of a table; what an earlier import made stays, and a file it stored at the same key
 *     is written back as it was (security review U5, decision 7, hint u008).
 *   2026-12-26 — The audience is read again after the file arrived too, with the licence (security review
 *     portion 70, F-d8c66553dd).
 *   v1.0.1 — 2026-12-25 — The terms are read again after the file arrived and before it is written.
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { pubEmbedUrl } from '../../record/doc-images.js';
import type { CallerContext } from '../../caller-context.js';
import { kindOfBytes } from '../../dataproduct/source-url.js';
import { fileIdOf, type FileEntry } from '../../folder-share/contract.js';
import { folderFilesOf, type FolderRow } from '../../folder-share/lists.js';
import { isTable, mediaTypeOf } from '../../folder-share/rules.js';
import { readFile } from '../../folder-share/transfer.js';
import { removeStorageFile, writeStorageFile } from '../../stored-files/write.js';
import { emitChange } from '../../event-bus.js';
import type { StorageFileRecord } from '../../../storage/interface.js';
import { tableFileLimits } from '../../table-file/contract.js';
import { cut, refuse, type ItemId, type ReuseDeps, type ReuseResult } from '../contract.js';
import { folderFileNamed, folderPage, folderTerms, openFolder } from './folders.js';
import { documentId, finish, heldFromPage, packageName, passed, sourceLines, wordsFor, writeDocument, type Imported, type ImportedFile, type ImportInput, type ImportOptions, type MaterialSpace } from './import-steps.js';
import { copyTable } from './import-table.js';
import { takeMaterial, termsRefusal } from '../take.js';

const MB = 1024 * 1024;
const NAMES = 12;

/** A name a storage key takes: letters of the file's own name where the key's rules allow them. */
const keyName = (path: string): string => {
    const name = path.split('/').pop()!.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '');
    return name.length > 80 ? name.slice(-80).replace(/^[-.]+/, '') : name || 'file';
};

/** Whether the sharer's audience lets this folder's files into a project of `organismId`: the sharer's own always. */
const openToProject = (row: FolderRow, id: ItemId & { kind: 'folder' }, caller: CallerContext, organismId: string): boolean => {
    const { audience } = row.card;
    return id.owner === caller.owner || audience.kind !== 'organisms' || audience.ids.includes(organismId);
};

export async function importFromFolder(
    deps: ReuseDeps, caller: CallerContext, id: ItemId & { kind: 'folder' }, input: ImportInput, place: MaterialSpace, opts: ImportOptions,
): Promise<ReuseResult<Imported>> {
    const row = await openFolder(deps, caller, id);
    if (!row) return refuse(404, 'NOT_FOUND', `There is no material "${cut(input.id, 200)}" that you can open. Search again: it may not be shared with you any more.`);
    if (!openToProject(row, id, caller, input.organism_id)) {
        return refuse(409, 'NOT_OPEN_TO_PROJECT', 'The folder is shared with another organism, so its files do not go into this project. Take it into your own use with action take, or ask the maker to share it with this organism.');
    }
    const named = id.file ?? input.file;
    const all = named ? null : await folderFilesOf(deps, row);
    const entry = named ? await folderFileNamed(deps, row, named) : all?.length === 1 ? all[0]! : null;
    if (!entry) {
        const files = all ?? await folderFilesOf(deps, row);
        const some = files.slice(0, NAMES).map(f => f.p).join('; ');
        return refuse(named ? 404 : 400, named ? 'NOT_FOUND' : 'FILE_REQUIRED', `${named ? `The folder shares no file "${cut(named, 200)}".` : 'Name the file to bring in with file.'} Its files: ${some}${files.length > NAMES ? `; and ${files.length - NAMES} more, which action look lists` : ''}.`);
    }
    const terms = folderTerms(row);
    const no = termsRefusal(terms, input.uses ?? []);
    if (no) return no;

    const asTable = isTable(entry.p);
    const max = asTable ? tableFileLimits(deps.config).maxBytes : deps.config.storageMaxFileSizeMb * MB;
    if (entry.s > max) {
        return refuse(413, 'FILE_TOO_LARGE', `The file is ${Math.ceil(entry.s / MB)} MB, and a project takes at most ${Math.floor(max / MB)} MB of one file. Take it with action take and download it to your own computer.`);
    }
    // A space that has to be approved is asked for before the file is fetched, because nothing is imported
    // without it. One that is made at once waits until the file is here (./import-steps.ts spaceFor).
    const waiting = place.waits ? await place.make() : null;
    if (waiting && !waiting.ok) return waiting;
    const makeSpace = async (): ReturnType<MaterialSpace['make']> => waiting ?? place.make();
    const got = await readFile(deps, row, entry, caller.owner);
    if (!got.ok) return refuse(got.status, got.code, got.message);
    // A large file is long on its way. Its terms and its audience are read again before anything of it
    // is written: the audience was not, so a file reached an organism the sharer had just taken out of it
    // (security review portion 70, F-d8c66553dd).
    const still = await openFolder(deps, caller, id);
    if (!still || still.card.licence !== row.card.licence || !openToProject(still, id, caller, input.organism_id)) return refuse(409, 'CHANGED_MEANWHILE', 'The licence or the audience of the folder changed while the file was fetched, so nothing was written. Fetch it again to see the terms of now.');

    const fileId = fileIdOf(row.card.id, entry.p);
    const itemId = `folder:${id.owner}/${row.card.id}/${fileId}`;
    const page = folderPage(deps, row);
    const item = { id: itemId, title: cut(`${row.card.title}: ${entry.p}`, 300), description: row.card.description, maker: id.owner, address: page, terms };
    const file: ImportedFile = { title: entry.p, path: entry.p, format: entry.p.split('.').pop() ?? '', url: `${page}&file=${fileId}`, licence: row.card.licence };
    const take = { id: itemId, purpose: input.purpose!, uses: input.uses, name_visible: input.name_visible, ...(input.work ? { work: input.work } : {}) };
    const at = { title: file.title, url: file.url };

    if (asTable) {
        const kind = kindOfBytes(got.data);
        const copied = typeof kind === 'string'
            ? await copyTable(deps, caller, opts, input, item, file, terms, item.title, { bytes: got.data, kind, at: new Date().toISOString() })
            : refuse(422, 'NOT_ROWS', `The file is ${kind.not}, not a table.`);
        if (copied.ok) {
            const space = await makeSpace();
            if (!space.ok) { await copied.data.undo(); return space; }
            const taken = await takeMaterial(deps, caller, take, opts);
            // Refused after the copy (the terms changed meanwhile): what this import made new goes (decision 7).
            if (!taken.ok) { await copied.data.undo(); return taken; }
            const done = await finish(deps, caller, input, space.data, item, terms, taken.data.receipt, copied.data.table, file, [file]);
            return done.ok ? { ok: true, data: { ...done.data, file: at, ...(copied.data.publish_request ? { publish_request: copied.data.publish_request } : {}) } } : done;
        }
        // A JSON file of settings has a table's name and no rows. It is brought in as the file it is, unless a part of a table was asked.
        if (copied.code !== 'NOT_ROWS' || input.filter || input.sheet || input.columns?.length) return copied;
    }
    return storeFile(deps, caller, input, makeSpace, { item, entry, file, fileId, bytes: got.data, take, opts });
}

/**
 * Write back a stored file as it was read: its bytes, type, readers, tags, provenance and time. Where the
 * bytes are kept (the database or an object store) is the storage's choice, as on any write, so the
 * location fields of the read are not carried. Not asked against the quota: the account held the file a
 * moment ago, and the refused write is what replaced it.
 */
async function putBack(deps: ReuseDeps, file: StorageFileRecord): Promise<void> {
    const { rowVersion, blobRef, storeChoice, ...row } = file;
    void rowVersion; void blobRef; void storeChoice;
    await deps.storage.createStorageFile(row);
    emitChange('files', file.ownerGaii);
}

async function storeFile(
    deps: ReuseDeps, caller: CallerContext, input: ImportInput, makeSpace: MaterialSpace['make'],
    f: { item: { id: string; title: string; description: string; maker: string; address: string; terms: ReturnType<typeof folderTerms> }; entry: FileEntry; file: ImportedFile; fileId: string; bytes: Buffer; take: Parameters<typeof takeMaterial>[2]; opts: ImportOptions },
): Promise<ReuseResult<Imported>> {
    const media = mediaTypeOf(f.entry.p);
    // The person's own storage, as the receipt is theirs: an agent brought it in, and nobody's AI made it.
    const key = `materials/${input.ws}/${f.fileId}/${keyName(f.entry.p)}`;
    // A file an earlier import stored at this key is that import's: read whole before the write, so a refused
    // take puts it back as it was. It is the person's own file at this key, which a project takes at most
    // storageMaxFileSizeMb of, the limit the new bytes are held under too.
    const earlier = await deps.storage.getStorageFile(caller.ownerGhii, key);
    const stored = await writeStorageFile(deps, caller.ownerGhii, {
        key, data: f.bytes, mimeType: media, visibility: 'workspace', workspaceRef: `${input.organism_id}/${input.ws}`,
    });
    if (!stored.ok) return passed(stored);
    // Refused after the write (the terms changed meanwhile): the new file goes, and an earlier one comes back (decision 7).
    const undo = async (): Promise<void> => {
        if (earlier) await putBack(deps, earlier);
        else await removeStorageFile(deps, caller.ownerGhii, key);
    };
    const space = await makeSpace();
    if (!space.ok) { await undo(); return space; }
    const taken = await takeMaterial(deps, caller, f.take, f.opts);
    if (!taken.ok) { await undo(); return taken; }
    const { receipt } = taken.data;
    const url = pubEmbedUrl(caller.ownerGhii, key);
    const w = wordsFor(input);
    const name = f.entry.p.split('/').pop()!.replace(/[[\]\\]/g, ' ');
    const at = await documentId(deps, input, space.data.namespace, packageName(f.item.title, f.item.id), m => m.id === f.item.id);
    // A shared page hands out the file its text links (routes/organisms/share-file-pass.ts), so on a page
    // that anyone opens the file is named without its address. A folder is never shared with everyone.
    const closed = await heldFromPage(deps, input, space.data, at, { id: f.item.id, readers: 'folder' });
    const markdown = [
        ...sourceLines(input, f.item, f.item.terms, receipt.credit, f.file, closed),
        `## ${w('file')}`, '', closed ? w('fileClosed', { owner: caller.ownerGhii, key }) : `${media.startsWith('image/') ? '!' : ''}[${name}](${url})`,
    ].join('\n');
    const document = await writeDocument(deps, caller, input, space.data, at, {
        title: cut(f.item.title, 200), markdown,
        material: { id: f.item.id, receipt: receipt.id, file: f.file.url, stored: `${caller.ownerGhii}/${key}`, version: receipt.material.version, licence: f.item.terms.licence, credit: receipt.credit, ...(closed ? { closed } : {}) },
    });
    return { ok: true, data: {
        title: f.item.title, stored: { owner: caller.ownerGhii, key, url: `${deps.config.baseUrl.replace(/\/+$/, '')}${url}`, media_type: media, size: f.bytes.length },
        resource: null, rows: null, columns: [], readers: `organism:${input.organism_id}`, file: { title: f.file.title, url: f.file.url },
        document, credit: receipt.credit, terms: f.item.terms, receipt,
        read: { tool: 'aimeat_storage_download', input: { key, owner: caller.ownerGhii } },
    } };
}
