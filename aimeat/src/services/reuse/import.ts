/**
 * @file src/services/reuse/import.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bring one piece of found material into a project (a workspace), with its source and
 *   licence: action `import` of aimeat_reuse and POST /v1/reuse/imports.
 *
 *   A DATASET OF AN OPEN CATALOGUE is a file on somebody's server. The node reads it as a table and keeps
 *   it as a data product of the caller with the file's address as its source, so the same table can be
 *   read again later, and publishes it as a data package the members of the organism read. MATERIAL THAT
 *   IS ON THIS NODE already has an address everybody named by its maker reads, so nothing is copied.
 *
 *   IN THE WORKSPACE stands one document per material: what it is, where it came from, its licence, the
 *   line that credits its maker, how it is read, and its first rows. The rows themselves stay in the
 *   package: a document is read whole by every AI that opens the workspace.
 *
 *   REFUSED BEFORE ANYTHING IS WRITTEN: a workspace the caller may not change, terms that do not give the
 *   asked uses, and a file that is no table or is past the node's limit. The receipt is written when the
 *   table stands, and the document last. A document that could not be written or published is said in the
 *   answer, because the table and the receipt are there.
 *
 *   IMPORTING THE SAME FILE AGAIN brings its newest version into the same package and document: the name
 *   is made from the file's address, the part taken of it and the organism.
 *
 *   A PART OF A LARGE FILE: `filter` and `columns` are applied while the file is read, so the row limit
 *   counts what stays. A file past the size limit is asked from its publisher's own server a part at a
 *   time when the catalogue has one (dataproduct/datastore.ts). A refusal says what the table holds,
 *   which other files there are, and what to send next, in its message: over MCP that is all there is.
 *   THE DOCUMENT REPLACES ONLY ITSELF: its id holds a mark of the package's whole address, and an id that
 *   another page has already is left to it. It shows no rows and no description of a table made from
 *   content with its own readers (a label, a regulated register), because everybody in the workspace
 *   reads the document; the table itself still answers each reader by those rules. The same holds for a
 *   material with fewer readers than everyone when anyone with the link opens the page (heldFromPage).
 *
 *   THE RECEIPT KNOWS THE PROJECT: what was asked of the material is kept on it, so that a new version
 *   comes in the same way (./updates.ts).
 * @structure importMaterial(deps, caller, input, opts) · fileTerms
 * @usage const out = await importMaterial(deps, caller, { id: 'avoindata:hinnat', organism_id, ws, purpose: 'City newsletter' }, {});
 * @version-history
 *   2026-12-29 — The header says what a page that anyone opens leaves out (security review portion 92, B-3).
 *   2026-12-29 — The space is made, or asked for, after the item, its audience, its terms and its files have
 *     been read, so a refused import leaves none (security review portion 90).
 *   2026-12-26 — A take refused after a catalogue's table was copied removes the product and the package the
 *     copy made new (security review U5, decision 7, hint u008).
 *   v1.2.0 — 2026-12-24 — The receipt keeps the project.
 *   v1.1.0 — 2026-12-24 — `filter` and `columns`, a file past the size limit by its publisher's datastore,
 *     the values that add up others, and refusals that say what to do next.
 *   2026-12-24 — A file of a shared folder is imported too (./import-folder.ts); the steps every import
 *     shares are in ./import-steps.ts and ./import-table.ts.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material is taken into a project).
 */
import type { CallerContext } from '../caller-context.js';
import { termsOfLicence, type ReuseTerms } from '../datapackage/reuse-terms.js';
import { trustedPackageOf } from '../datapackage-record/audience-record.js';
import { openPackage, parseRef } from '../datapackage/store.js';
import { fileNamed, openCatalogueItem, tableFormat, type CatalogueFile } from './internal/catalogues.js';
import { cut, localItemId, parseItemId, refuse, type ReuseDeps, type ReuseResult } from './contract.js';
import { WORKS_RESOURCE } from './internal/find.js';
import { importFromFolder } from './internal/import-folder.js';
import { finish, spaceFor, tableOfPackage, titleOf, type Imported, type ImportInput, type ImportOptions } from './internal/import-steps.js';
import { copyTable } from './internal/import-table.js';
import { placeProject } from './receipts.js';
import { packageTerms, takeMaterial, termsRefusal } from './take.js';

export type { Imported, ImportInput, ImportOptions } from './internal/import-steps.js';

/** Files tried when none is named: a catalogue lists dead addresses and web pages beside its tables. */
const TRIES = 4;

/** The files of a dataset that may be a table, the likeliest first. */
function candidates(files: CatalogueFile[], wanted?: string): CatalogueFile[] {
    if (wanted?.trim()) {
        const one = fileNamed(files, wanted);
        return one ? [one] : [];
    }
    const order = ['csv', 'xlsx', 'json'];
    return files.map(f => ({ f, at: order.indexOf(tableFormat(f) ?? '') })).filter(x => x.at >= 0).sort((a, b) => a.at - b.at).map(x => x.f).slice(0, TRIES);
}

/** Bring one item into a workspace. */
export async function importMaterial(deps: ReuseDeps, caller: CallerContext, input: ImportInput, opts: ImportOptions = {}): Promise<ReuseResult<Imported>> {
    const out = await bringIn(deps, caller, input, opts);
    if (!out.ok) return out;
    const { receipt, file, terms } = out.data;
    const kept = await placeProject(deps.storage, caller.ownerGhii, receipt.id, {
        organism_id: input.organism_id, ws: input.ws, version: receipt.material.version, licence: terms.licence,
        ...(file && parseItemId(receipt.material.id, deps.config.nodeId)?.kind === 'catalogue' ? { file: file.url } : {}),
        ...(input.space?.trim() ? { space: input.space.trim() } : {}), ...(input.language ? { language: input.language } : {}),
        ...(input.sheet ? { sheet: input.sheet } : {}), ...(input.filter?.trim() ? { filter: input.filter.trim() } : {}), ...(input.columns?.length ? { columns: input.columns } : {}),
    });
    return { ok: true, data: { ...out.data, receipt: kept ?? receipt } };
}

async function bringIn(deps: ReuseDeps, caller: CallerContext, input: ImportInput, opts: ImportOptions): Promise<ReuseResult<Imported>> {
    const purpose = input.purpose?.trim();
    if (!purpose) return refuse(400, 'PURPOSE_REQUIRED', 'Say in purpose what the material is used for. The maker sees it.');
    const id = parseItemId(input.id, deps.config.nodeId);
    if (!id) return refuse(400, 'INVALID_INPUT', 'id is the id of an item a search found, e.g. "avoindata:city-prices".');
    if (id.kind === 'offer' || (id.kind !== 'catalogue' && id.node)) {
        return refuse(409, 'NOT_IMPORTABLE', 'This material is on another server or is something on sale that answers when it is called. Take it into use with action take, which says how it is read.');
    }
    const place = await spaceFor(deps, caller, input.organism_id, input.ws, input.space, input.language);
    if (!place.ok) return place;
    const take = { id: input.id, purpose, uses: input.uses, name_visible: input.name_visible, ...(input.work ? { work: input.work } : {}) };

    if (id.kind === 'pkg') {
        const opened = await openPackage(deps, localItemId(id), deps.config.nodeId, caller.auth);
        if (!opened) return refuse(404, 'NOT_FOUND', `There is no material "${input.id}" that you can open.`);
        // The others of the project read it by its maker's own choice, so a narrower one is said and not widened.
        // It is the audience the service recorded: the pointer file is one an app can write.
        const at = parseRef(`pkg:${id.owner}/${id.name}`, deps.config.nodeId);
        const recorded = at && !opened.openToAnyone ? (await trustedPackageOf(deps.storage, deps.config.nodeId, at.ownerGhii, at.name))?.trusted.visibility : undefined;
        const readers = opened.openToAnyone ? 'public' : recorded && recorded !== 'public' ? recorded : 'private';
        if (readers !== 'public' && readers !== 'members' && readers !== `organism:${input.organism_id}`) {
            return refuse(409, 'NOT_OPEN_TO_PROJECT', 'The members of this organism cannot open this material: its maker shares it with fewer people. Take it into your own use with action take, or ask the maker to share it with the organism.', { readers });
        }
        const refused = termsRefusal(packageTerms(opened.descriptor), input.uses ?? []);
        if (refused) return refused;
        const table = await tableOfPackage(deps, caller, `pkg:${id.owner}/${id.name}`, readers);
        if (!table) return refuse(404, 'NOT_FOUND', `There is no material "${input.id}" that you can open.`);
        const space = await place.data.make();
        if (!space.ok) return space;
        const taken = await takeMaterial(deps, caller, take, opts);
        if (!taken.ok) return taken;
        const works = table.resource === WORKS_RESOURCE;
        const d = opened.descriptor;
        const item = { title: taken.data.receipt.material.title, description: d.description ?? '', maker: id.owner, ...(taken.data.receipt.material.address ? { address: taken.data.receipt.material.address } : {}) };
        return finish(deps, caller, input, space.data, item, taken.data.terms, taken.data.receipt, works ? { ...table, columns: ['title', 'description', 'credit'].filter(c => table.columns.includes(c)) } : table);
    }

    if (id.kind === 'folder') return importFromFolder(deps, caller, id, input, place.data, opts);

    const read = await openCatalogueItem(deps, id);
    if (!read.ok) return read;
    const { item, files } = read.data;
    const no = termsRefusal(item.terms, input.uses ?? []);
    if (no) return no;
    const listed = files.map(f => ({ title: f.title || f.format || f.url, format: f.format, url: f.url }));
    const tries = candidates(files, input.file);
    if (!tries.length) {
        return refuse(422, 'NO_TABLE', input.file
            ? `The dataset has no file "${cut(input.file, 200)}".${otherFiles(files)}`
            : 'The dataset lists no CSV, Excel or JSON file, so it cannot be imported as a table. Open its page and read it there.', { files: listed, page: item.address });
    }
    // A space that has to be approved is asked for before the file is copied, because nothing is imported
    // without it. One that is made at once waits until a file has been read as a table.
    const waiting = place.data.waits ? await place.data.make() : null;
    if (waiting && !waiting.ok) return waiting;
    const failed: Array<{ file: string; code: string; message: string }> = [];
    for (const file of tries) {
        const copied = await copyTable(deps, caller, opts, input, item, file, fileTerms(item.terms, file), titleOf(item, file, files, input));
        if (!copied.ok) {
            failed.push({ file: file.title || file.url, code: copied.code, message: copied.message });
            // Only what the file itself is sends the import to the next one.
            if (input.file || !['NOT_ROWS', 'SOURCE_UNREACHABLE'].includes(copied.code)) return refuse(copied.status, copied.code, `${copied.message}${otherFiles(files, file)}`, { ...copied.details, file: { title: file.title || file.format, url: file.url }, files: listed });
            continue;
        }
        const space = waiting ?? await place.data.make();
        if (!space.ok) { await copied.data.undo(); return space; }
        const taken = await takeMaterial(deps, caller, take, opts);
        // Refused after the copy (the terms changed meanwhile): what this import made new goes (decision 7).
        if (!taken.ok) { await copied.data.undo(); return taken; }
        const others = files.filter(f => f.url !== file.url && tableFormat(f)).map(f => ({ title: f.title || f.format, format: f.format, url: f.url }));
        const done = await finish(deps, caller, input, space.data, item, fileTerms(item.terms, file), taken.data.receipt, copied.data.table, file, files);
        if (!done.ok) return done;
        return { ok: true, data: {
            ...done.data, file: { title: file.title || file.format, url: file.url }, ...(others.length ? { other_files: others } : {}),
            ...(copied.data.publish_request ? { publish_request: copied.data.publish_request } : {}),
        } };
    }
    return refuse(422, 'NO_TABLE', `None of the dataset's files could be read as a table. ${failed.map(f => `${f.file}: ${f.message}`).join(' ')}`, { tried: failed, files: listed, page: item.address });
}

/** A dataset's files may have different licences; the document and the package state the one of the file read. */
export function fileTerms(item: ReuseTerms, file: CatalogueFile): ReuseTerms {
    return file.licence && file.licence !== item.licence ? termsOfLicence(file.licence) : item;
}

const FILES_NAMED = 12;

/** The dataset's other tables by name, for a refusal: another year's file may be the one that fits. */
function otherFiles(files: CatalogueFile[], not?: CatalogueFile): string {
    const others = files.filter(f => f !== not && tableFormat(f));
    if (!others.length) return '';
    const more = others.length > FILES_NAMED ? `; and ${others.length - FILES_NAMED} more, which action look lists` : '';
    return ` The dataset's ${not ? 'other ' : ''}tables, for file: ${others.slice(0, FILES_NAMED).map(f => `${cut(f.title || f.url, 100)} (${f.format})`).join('; ')}${more}.`;
}
