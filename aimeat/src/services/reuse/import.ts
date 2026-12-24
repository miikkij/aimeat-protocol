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
 *   is made from the file's address and the organism.
 * @structure ImportInput · Imported · importMaterial(deps, caller, input, opts)
 * @usage const out = await importMaterial(deps, caller, { id: 'avoindata:hinnat', organism_id, ws, purpose: 'City newsletter' }, {});
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material is taken into a project).
 */
import { createHash } from 'node:crypto';
import { createT, toLocale } from '../../i18n.js';
import { logger } from '../../utils/logger.js';
import type { CallerContext } from '../caller-context.js';
import { creditLine, termsOfLicence, type ReuseTerms, type ReuseUse } from '../datapackage/reuse-terms.js';
import { openPackage, readAllRows } from '../datapackage/store.js';
import { defineProduct, deleteProduct, getProduct, runStored, type DataProductCtx } from '../dataproduct/service.js';
import type { FetchedFile } from '../dataproduct/source-url.js';
import { readWorkspaceMetaRecord } from '../workspace/meta-read.js';
import { isRefusal, refuseUnlessMayChange, workspaceStanding } from '../workspace/change-core.js';
import { addWorkspaceSpaces } from '../workspace/member-changes.js';
import { workspaceCallerOf } from '../workspace/ops-caller.js';
import { publishWorkspaceOp, writeWorkspaceDraftsOp } from '../workspace/tool-ops.js';
import { CATALOGUE_LABELS, cataloguesOf, readCatalogueItem, tableFormat, type CatalogueFile } from './catalogues.js';
import { COPY_KEYWORD, cut, localItemId, parseItemId, refuse, type Receipt, type ReuseDeps, type ReuseRefusal, type ReuseResult } from './contract.js';
import { WORKS_RESOURCE } from './find.js';
import { takeMaterial, termsRefusal } from './take.js';

export interface ImportInput {
    id: string;
    organism_id: string;
    ws: string;
    /** Which file of a catalogue's dataset: its address or its title. Left out, the first one that reads as a table. */
    file?: string;
    /** The sheet of a workbook. Left out, the largest one. */
    sheet?: string;
    purpose?: string;
    work?: string;
    uses?: ReuseUse[];
    /** The document space the material is filed in; made when the workspace has none of that name. */
    space?: string;
    /** The language the document is written in. */
    language?: string;
    name_visible?: boolean;
}

export interface Imported {
    title: string;
    /** The address of the table for every tool that reads one, e.g. `pkg:alice/city-prices-1a2b3c`. */
    package: string;
    resource: string | null;
    rows: number | null;
    columns: string[];
    /** Who reads the package: `organism:<id>`, or the audience its maker chose. */
    readers: string;
    file?: { title: string; url: string };
    /** The other tables of the dataset, which `file` picks. */
    other_files?: Array<{ title: string; format: string; url: string }>;
    document: { space: string; id: string; published: boolean; note?: string } | null;
    credit: string;
    terms: ReuseTerms;
    receipt: Receipt;
    read: { tool: string; input: Record<string, unknown> };
    /** Present when somebody has to approve before the others see the table. */
    publish_request?: unknown;
}

export interface ImportOptions { app?: string; appGrant?: string }

const NAMESPACE = 'shared.materials';
const PREVIEW_ROWS = 10;
const PREVIEW_COLUMNS = 8;
/** Files tried when none is named: a catalogue lists dead addresses and web pages beside its tables. */
const TRIES = 4;

const passed = (r: { status: number; code: string; message: string; details?: Record<string, unknown> }): ReuseRefusal => refuse(r.status, r.code, r.message, r.details);

/** A package name from a title, made one of a kind by what it is a copy of and for whom. */
function packageName(title: string, identity: string): string {
    const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
    return `${slug || 'material'}-${createHash('sha256').update(identity).digest('hex').slice(0, 6)}`;
}

/** The document space the material goes in, made when the workspace has none that fits. */
async function spaceFor(deps: ReuseDeps, caller: CallerContext, orgId: string, ws: string, wanted?: string, language?: string): Promise<ReuseResult<{ name: string; namespace: string }>> {
    const who = { principal: caller.principal, owner: caller.owner, roles: [...caller.roles], scopes: caller.scopes };
    const standing = await workspaceStanding(deps, who, orgId, ws);
    if (isRefusal(standing)) return passed(standing);
    const denied = refuseUnlessMayChange(standing);
    if (denied) return passed(denied);
    const manifest = (await readWorkspaceMetaRecord(deps.storage, orgId, ws, 'meta.manifest', deps.config.nodeId))?.value as
        { objectTypes?: Array<{ name?: string; namespace?: string; mode?: string; kind?: string }> } | undefined;
    const spaces = (manifest?.objectTypes ?? []).filter(s => s.name && s.namespace) as Array<{ name: string; namespace: string; mode?: string; kind?: string }>;
    const documents = spaces.filter(s => s.mode === 'document' || (!s.mode && s.kind === 'document'));
    const name = wanted?.trim() ? cut(wanted.trim(), 100) : '';
    if (name) {
        const same = spaces.find(s => s.name.toLowerCase() === name.toLowerCase() || s.namespace === name);
        if (same && !documents.includes(same)) return refuse(400, 'NOT_A_DOCUMENT_SPACE', `The space "${same.name}" holds records. Material is filed in a space for documents. Name another one.`);
        if (same) return { ok: true, data: same };
    }
    const ours = documents.find(s => s.namespace === NAMESPACE);
    if (ours) return { ok: true, data: ours };
    const add = { name: name || createT(toLocale(language))('reuseDocument.space'), namespace: NAMESPACE, mode: 'document' };
    const made = await addWorkspaceSpaces(deps, who, { orgId, ws, spaces: [add] });
    if (isRefusal(made)) return passed(made);
    if (made.status === 'pending_approval') {
        return refuse(409, 'SPACE_WAITS_FOR_APPROVAL', `The workspace has no space for material yet. Its creator has to approve the new space "${add.name}" first. Nothing was imported.`, { suggestion: made.suggestion });
    }
    return { ok: true, data: add };
}

interface Table { ref: string; version: string | null; resource: string | null; rows: number | null; columns: string[]; preview: Array<Record<string, unknown>>; readers: string }

async function tableOfPackage(deps: ReuseDeps, caller: CallerContext, ref: string, readers: string): Promise<Table | null> {
    const opened = await openPackage(deps, ref, deps.config.nodeId, caller.auth);
    const first = opened?.descriptor.resources[0];
    if (!opened || !first) return null;
    const read = await readAllRows(deps, ref, deps.config.nodeId, first.name, caller.auth);
    return {
        ref, version: opened.descriptor.aimeat.contentHash, resource: first.name, rows: read?.total ?? null,
        columns: (read?.schema.fields ?? []).map(f => f.name), preview: (read?.rows ?? []).slice(0, PREVIEW_ROWS), readers,
    };
}

/** The files of a dataset that may be a table, the likeliest first. */
function candidates(files: CatalogueFile[], wanted?: string): CatalogueFile[] {
    if (wanted?.trim()) {
        const w = wanted.trim().toLowerCase();
        return files.filter(f => f.url.toLowerCase() === w || f.title.toLowerCase() === w).slice(0, 1);
    }
    const order = ['csv', 'xlsx', 'json'];
    return files.map(f => ({ f, at: order.indexOf(tableFormat(f) ?? '') })).filter(x => x.at >= 0).sort((a, b) => a.at - b.at).map(x => x.f).slice(0, TRIES);
}

/** Read one file of a dataset into a data package the organism reads. */
async function copyTable(
    deps: ReuseDeps, caller: CallerContext, opts: ImportOptions, input: ImportInput,
    item: { id: string; title: string; description: string; maker: string; address?: string; terms: ReuseTerms }, file: CatalogueFile, terms: ReuseTerms, title: string,
): Promise<ReuseResult<{ table: Table; publish_request?: unknown }>> {
    const readers = `organism:${input.organism_id}`;
    const name = packageName(item.title, `${file.url}\n${input.sheet ?? ''}\n${readers}`);
    const ctx: DataProductCtx = {
        deps, caller, fetched: new Map<string, FetchedFile>(),
        ...(opts.app ? { app: opts.app } : {}), ...(opts.appGrant ? { appGrant: opts.appGrant } : {}),
    };
    // What the person changed on the product after an earlier import (its name, its schedule) is theirs.
    const before = await getProduct(ctx, name);
    if (!before.ok && before.code !== 'NOT_FOUND') return passed(before);
    if (!before.ok) {
        const made = await defineProduct(ctx, name, {
            title: cut(title, 200), description: cut(item.description || item.title, 2000), visibility: readers, keywords: [COPY_KEYWORD],
            ...(terms.licence ? { license: terms.licence } : {}),
            attribution: cut(creditLine({ title: item.title, maker: item.maker, terms, ...(item.address ? { address: item.address } : {}) }), 300),
            sources: [{ id: 'A', kind: 'url', url: file.url, resource_name: 'table', ...(input.sheet ? { sheet: input.sheet } : {}) }],
        });
        if (!made.ok) return passed(made);
    }
    const run = await runStored(ctx, name);
    if (!run.ok) {
        if (!before.ok) await deleteProduct(ctx, name);
        return passed(run);
    }
    const table = await tableOfPackage(deps, caller, `pkg:${caller.owner}/${name}`, readers);
    if (!table) return refuse(500, 'IMPORT_UNREADABLE', 'The table was stored and could not be read back.');
    return { ok: true, data: { table, ...(run.data.publish_request ? { publish_request: run.data.publish_request } : {}) } };
}

const inCell = (v: unknown): string => (v === null || v === undefined ? '' : cut(String(v).replace(/\s+/g, ' ').trim(), 60).replace(/([\\|`*_[\]<>])/g, '\\$1'));
/** One line of somebody else's words inside Markdown: no markup of theirs takes effect. */
const plain = (s: string): string => s.replace(/\s+/g, ' ').trim().replace(/([\\`*_[\]<>#|])/g, '\\$1');

/** A link whose words are its address. A bracket in the address would end the link early. */
const link = (url: string): string => `[${plain(url)}](${url.replace(/[()<>\s]/g, c => encodeURIComponent(c).replace('(', '%28').replace(')', '%29'))})`;

function documentText(input: ImportInput, item: { title: string; description: string; maker: string; address?: string }, terms: ReuseTerms, credit: string, table: Table, file?: CatalogueFile): string {
    const t = createT(toLocale(input.language));
    const w = (k: string, vars?: Record<string, string | number>) => t(`reuseDocument.${k}`, vars);
    const shown = table.columns.slice(0, PREVIEW_COLUMNS);
    const uses = (answer: string) => Object.entries(terms.uses).filter(([, a]) => a === answer).map(([u]) => t(`discover.material.can.${u}`)).join(', ');
    return [
        ...(item.description ? [plain(cut(item.description, 1000)), ''] : []),
        `- **${w('maker')}:** ${plain(item.maker)}`,
        ...(item.address ? [`- **${w('source')}:** ${link(item.address)}`] : []),
        ...(file ? [`- **${w('file')}:** ${link(file.url)}`] : []),
        `- **${w('licence')}:** ${terms.licence ? plain(terms.licence) : w('noLicence')}${terms.url ? `, ${link(terms.url)}` : ''}`,
        ...(uses('yes') ? [`- **${w('allowed')}:** ${uses('yes')}`] : []),
        ...(uses('no') ? [`- **${w('forbidden')}:** ${uses('no')}`] : []),
        `- **${w('credit')}:** ${plain(credit)}`,
        ...(input.purpose ? [`- **${w('purpose')}:** ${plain(input.purpose)}`] : []),
        '',
        `## ${w('table')}`, '',
        table.rows === null ? w('works') : w('size', { rows: table.rows, columns: table.columns.length }), '',
        w('read', { ref: table.ref, resource: table.resource ?? '' }), '',
        ...(shown.length && table.preview.length ? [
            `| ${shown.map(inCell).join(' | ')} |`, `|${shown.map(() => ' --- |').join('')}`,
            ...table.preview.map(r => `| ${shown.map(c => inCell(r[c])).join(' | ')} |`), '',
            ...(table.rows !== null && (table.rows > table.preview.length || table.columns.length > shown.length) ? [w('firstRows', { n: table.preview.length })] : []),
        ] : []),
    ].join('\n').trimEnd();
}

/** File the document and publish it. What stops it is answered as words, because the table already stands. */
async function writeDocument(
    deps: ReuseDeps, caller: CallerContext, input: ImportInput, space: { name: string; namespace: string }, id: string, value: Record<string, unknown>,
): Promise<Imported['document']> {
    const who = workspaceCallerOf({ principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: caller.scopes }, deps.config);
    const at = { organismId: input.organism_id, ws: input.ws };
    const wrote = await writeWorkspaceDraftsOp(deps, who, { ...at, space: space.name, id, value, nodeStamp: { level: 'machine' }, pipeline: 'reuse.import' });
    if (!wrote.ok) {
        logger.warn('reuse: the document of an import was not written', { code: wrote.code, ws: input.ws });
        return null;
    }
    const out = await publishWorkspaceOp(deps, who, { ...at, namespace: space.namespace, id, onGate: 'ask' });
    return { space: space.name, id, published: out.ok, ...(out.ok ? {} : { note: out.message }) };
}

/** Bring one item into a workspace. */
export async function importMaterial(deps: ReuseDeps, caller: CallerContext, input: ImportInput, opts: ImportOptions = {}): Promise<ReuseResult<Imported>> {
    const purpose = input.purpose?.trim();
    if (!purpose) return refuse(400, 'PURPOSE_REQUIRED', 'Say in purpose what the material is used for. The maker sees it.');
    const id = parseItemId(input.id, deps.config.nodeId);
    if (!id) return refuse(400, 'INVALID_INPUT', 'id is the id of an item a search found, e.g. "avoindata:city-prices".');
    if (id.kind === 'offer' || (id.kind === 'pkg' && id.node)) {
        return refuse(409, 'NOT_IMPORTABLE', 'This material is on another server or is something on sale that answers when it is called. Take it into use with action take, which says how it is read.');
    }
    const space = await spaceFor(deps, caller, input.organism_id, input.ws, input.space, input.language);
    if (!space.ok) return space;
    const take = { id: input.id, purpose, uses: input.uses, name_visible: input.name_visible, ...(input.work ? { work: input.work } : {}) };

    if (id.kind === 'pkg') {
        const opened = await openPackage(deps, localItemId(id), deps.config.nodeId, caller.auth);
        if (!opened) return refuse(404, 'NOT_FOUND', `There is no material "${input.id}" that you can open.`);
        // The others of the project read it by its maker's own choice, so a narrower one is said and not widened.
        const readers = opened.openToAnyone ? 'public' : opened.latest?.visibility ?? 'private';
        if (readers !== 'public' && readers !== 'members' && readers !== `organism:${input.organism_id}`) {
            return refuse(409, 'NOT_OPEN_TO_PROJECT', 'The members of this organism cannot open this material: its maker shares it with fewer people. Take it into your own use with action take, or ask the maker to share it with the organism.', { readers });
        }
        const taken = await takeMaterial(deps, caller, take);
        if (!taken.ok) return taken;
        const table = await tableOfPackage(deps, caller, `pkg:${id.owner}/${id.name}`, readers);
        if (!table) return refuse(404, 'NOT_FOUND', `There is no material "${input.id}" that you can open.`);
        const works = table.resource === WORKS_RESOURCE;
        const d = opened.descriptor;
        const item = { title: taken.data.receipt.material.title, description: d.description ?? '', maker: id.owner, ...(taken.data.receipt.material.address ? { address: taken.data.receipt.material.address } : {}) };
        return finish(deps, caller, input, space.data, item, taken.data.terms, taken.data.receipt, works ? { ...table, columns: ['title', 'description', 'credit'].filter(c => table.columns.includes(c)) } : table);
    }

    const label = CATALOGUE_LABELS[id.catalogue];
    if (!cataloguesOf(deps.config).includes(id.catalogue)) return refuse(403, 'CATALOGUE_OFF', `The operator of this server does not let it ask ${label}.`);
    let read: Awaited<ReturnType<typeof readCatalogueItem>>;
    try {
        read = await readCatalogueItem(id.catalogue, id.id);
    } catch (err) {
        logger.warn('reuse: a catalogue item could not be read', { catalogue: id.catalogue, error: String(err) });
        return refuse(502, 'CATALOGUE_UNREACHABLE', `${label} did not answer. Try again in a moment.`);
    }
    if (!read) return refuse(404, 'NOT_FOUND', `${label} has no dataset "${id.id}".`);
    const { item, files } = read;
    const no = termsRefusal(item.terms, input.uses ?? []);
    if (no) return no;
    const listed = files.map(f => ({ title: f.title || f.format || f.url, format: f.format, url: f.url }));
    const tries = candidates(files, input.file);
    if (!tries.length) {
        return refuse(422, 'NO_TABLE', input.file
            ? `The dataset has no file "${cut(input.file, 200)}". Its files are in details.`
            : 'The dataset lists no CSV, Excel or JSON file, so it cannot be imported as a table. Open its page and read it there.', { files: listed, page: item.address });
    }
    const failed: Array<{ file: string; code: string; message: string }> = [];
    for (const file of tries) {
        const copied = await copyTable(deps, caller, opts, input, item, file, fileTerms(item.terms, file), titleOf(item, file, files));
        if (!copied.ok) {
            failed.push({ file: file.title || file.url, code: copied.code, message: copied.message });
            // Only what the file itself is sends the import to the next one.
            if (input.file || !['NOT_ROWS', 'SOURCE_UNREACHABLE'].includes(copied.code)) return refuse(copied.status, copied.code, copied.message, { ...copied.details, files: listed });
            continue;
        }
        const taken = await takeMaterial(deps, caller, take);
        if (!taken.ok) return taken;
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
function fileTerms(item: ReuseTerms, file: CatalogueFile): ReuseTerms {
    return file.licence && file.licence !== item.licence ? termsOfLicence(file.licence) : item;
}

/** The dataset's title, with the file's own when the dataset has several tables: each is a document of its own. */
function titleOf(item: { title: string }, file: CatalogueFile, files: CatalogueFile[]): string {
    return files.filter(f => tableFormat(f)).length > 1 && file.title && file.title !== item.title ? `${cut(item.title, 120)}: ${cut(file.title, 75)}` : item.title;
}

async function finish(
    deps: ReuseDeps, caller: CallerContext, input: ImportInput, space: { name: string; namespace: string },
    item: { title: string; description: string; maker: string; address?: string }, terms: ReuseTerms, receipt: Receipt, table: Table, file?: CatalogueFile, files: CatalogueFile[] = [],
): Promise<ReuseResult<Imported>> {
    const named = file ? titleOf(item, file, files) : item.title;
    const markdown = documentText(input, item, terms, receipt.credit, table, file);
    const document = await writeDocument(deps, caller, input, space, table.ref.split('/').pop()!, {
        title: cut(named, 200), markdown,
        material: { id: receipt.material.id, receipt: receipt.id, package: table.ref, version: table.version, licence: terms.licence, credit: receipt.credit, ...(file ? { file: file.url } : {}) },
    });
    return { ok: true, data: {
        title: named, package: table.ref, resource: table.resource, rows: table.rows, columns: table.columns, readers: table.readers,
        document, credit: receipt.credit, terms, receipt,
        read: { tool: 'aimeat_datapackage_export', input: { ref: table.ref, ...(table.resource ? { resource: table.resource } : {}), format: 'json' } },
    } };
}
