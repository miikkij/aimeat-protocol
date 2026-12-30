/**
 * @file src/services/reuse/internal/import-steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The steps every import of material shares, whatever the material is: the document space it
 *   is filed in, the table as its package answers it, and the document that states the source, the
 *   licence, the credit line and the first rows. ./import.ts brings in a package and a catalogue's
 *   dataset, ./import-folder.ts a file of a folder on somebody's own computer.
 * @structure ImportInput · Imported · ImportOptions · passed · packageName · MaterialSpace · spaceFor · Table ·
 *   tableOfPackage · partOf · sourceLines · writeDocument · heldFromPage · partInWords · titleOf · documentId · finish
 * @usage const space = await spaceFor(deps, caller, input.organism_id, input.ws, input.space, input.language);
 * @version-history
 *   v1.3.0 — 2026-12-29 — The page of a material with fewer readers than everyone has no rows, totals and
 *     description when anyone with the link opens it (security review portion 92, B-3).
 *   2026-12-29 — spaceFor asks the right and answers how the space is made, so that a refused import makes
 *     none (security review portion 90).
 *   v1.2.0 — 2026-12-25 — The document in the answer has its address (`url`).
 *   2026-12-25 — A link's address is encoded a character at a time, the backslash too (code scanning 1950, 1951).
 *   v1.1.0 — 2026-12-24 — ImportOptions carries what a renewed use needs (./updates.ts).
 *   v1.0.0 — 2026-12-24 — Extracted from ./import.ts, unchanged (a folder's file is imported too).
 */
import { createHash } from 'node:crypto';
import { createT, toLocale } from '../../../i18n.js';
import { logger } from '../../../utils/logger.js';
import type { CallerContext } from '../../caller-context.js';
import type { ReuseTerms, ReuseUse } from '../../datapackage/reuse-terms.js';
import { hiddenByLabelSources, versionLabelSources } from '../../datapackage-record/source-labels.js';
import { resourceKey } from '../../datapackage-record/contract.js';
import { fileTarget } from '../../classification/labels.js';
import { readerForAgent } from '../../classification/reader.js';
import { openPackage, parseRef, readAllRows } from '../../datapackage/store.js';
import { documentLink } from '../../notifications/links.js';
import { readWorkspaceMetaRecord } from '../../place/meta-read.js';
import { isRefusal, refuseUnlessMayChange, workspaceStanding } from '../../workspace/operations/change-core.js';
import { addWorkspaceSpaces, writesAtOnce } from '../../workspace/member-changes.js';
import { workspaceCallerOf } from '../../workspace/ops-caller.js';
import { publishWorkspaceOp, writeWorkspaceDraftsOp } from '../../workspace/tool-ops.js';
import { totalsIn } from '../../table-file/survey.js';
import { tableFormat, type CatalogueFile } from './catalogues.js';
import { isDocPublicAt, readShareMetaOf, shareIsOpen } from '../../workspace/share.js';
import { cut, parseItemId, refuse, type Receipt, type ReuseDeps, type ReuseRefusal, type ReuseResult } from '../contract.js';
import { WORKS_RESOURCE } from './find.js';
import type { TakeOptions } from '../take.js';
import { trimOf, trimEndOf } from '../../../utils/trim-end.js';

export interface ImportInput {
    id: string;
    organism_id: string;
    ws: string;
    /** Which file of a catalogue's dataset: its address or its title. Left out, the first one that reads as a table. */
    file?: string;
    /** The sheet of a workbook. Left out, the largest one. */
    sheet?: string;
    /** The rows to keep: `year eq 2026 and city eq 'Turku'`. */
    filter?: string;
    /** The columns to keep. */
    columns?: string[];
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
    /** The address of the table for every tool that reads one, e.g. `pkg:alice/city-prices-1a2b3c`. Absent for a file that is no table. */
    package?: string;
    /** A file that is no table, in the person's storage where the workspace reads it. */
    stored?: { owner: string; key: string; url: string; media_type: string; size: number };
    resource: string | null;
    rows: number | null;
    columns: string[];
    /** Who reads the package: `organism:<id>`, or the audience its maker chose. */
    readers: string;
    /** Cells that add up others ("Yhteensä"). For a sum over one column, leave its own out and keep the total of the others. */
    total_rows?: Array<{ column: string; value: string }>;
    file?: { title: string; url: string };
    /** The other tables of the dataset, which `file` picks. */
    other_files?: Array<{ title: string; format: string; url: string }>;
    /** `url` opens the document, for the members of the workspace. */
    document: { space: string; id: string; url: string; published: boolean; note?: string } | null;
    credit: string;
    terms: ReuseTerms;
    receipt: Receipt;
    read: { tool: string; input: Record<string, unknown> };
    /** Present when somebody has to approve before the others see the table. */
    publish_request?: unknown;
}

/** The file an import read. `path`: its place in a shared folder, whose files have no address of their own on the web. */
export type ImportedFile = CatalogueFile & { path?: string };

export interface ImportOptions extends TakeOptions { app?: string; appGrant?: string }

const NAMESPACE = 'shared.materials';
const PREVIEW_ROWS = 10;
const PREVIEW_COLUMNS = 8;
export const passed = (r: { status: number; code: string; message: string; details?: Record<string, unknown> }): ReuseRefusal => refuse(r.status, r.code, r.message, r.details);

/** A package name from a title, made one of a kind by what it is a copy of and for whom. */
export function packageName(title: string, identity: string): string {
    const slug = trimEndOf(trimOf(title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 48), '-');
    return `${slug || 'material'}-${createHash('sha256').update(identity).digest('hex').slice(0, 6)}`;
}

type Space = { name: string; namespace: string; mode?: string; kind?: string };
async function spacesOf(deps: ReuseDeps, orgId: string, ws: string): Promise<Space[]> {
    const manifest = (await readWorkspaceMetaRecord(deps.storage, orgId, ws, 'meta.manifest', deps.config.nodeId))?.value as { objectTypes?: Array<Partial<Space>> } | undefined;
    return (manifest?.objectTypes ?? []).filter((s): s is Space => !!s.name && !!s.namespace);
}

export interface MaterialSpace {
    /** The space, made now when the workspace has none that fits. Asked again, it is the same one. */
    make: () => Promise<ReuseResult<{ name: string; namespace: string }>>;
    /** A new space has to be approved, so `make` files the question and nothing is imported yet. */
    waits: boolean;
}

/**
 * The document space the material goes in. The caller's right to change the workspace is asked here, and
 * nothing is written before `make`: an import calls it when nothing else can refuse the material.
 */
export async function spaceFor(deps: ReuseDeps, caller: CallerContext, orgId: string, ws: string, wanted?: string, language?: string): Promise<ReuseResult<MaterialSpace>> {
    const who = { principal: caller.principal, owner: caller.owner, roles: [...caller.roles], scopes: caller.scopes };
    const standing = await workspaceStanding(deps, who, orgId, ws);
    if (isRefusal(standing)) return passed(standing);
    const denied = refuseUnlessMayChange(standing);
    if (denied) return passed(denied);
    const spaces = await spacesOf(deps, orgId, ws);
    const documents = spaces.filter(s => s.mode === 'document' || (!s.mode && s.kind === 'document'));
    const name = wanted?.trim() ? cut(wanted.trim(), 100) : '';
    if (name) {
        const same = spaces.find(s => s.name.toLowerCase() === name.toLowerCase() || s.namespace === name);
        if (same && !documents.includes(same)) return refuse(400, 'NOT_A_DOCUMENT_SPACE', `The space "${same.name}" holds records. Material is filed in a space for documents. Name another one.`);
        if (same) return { ok: true, data: { make: async () => ({ ok: true, data: same }), waits: false } };
    }
    const ours = documents.find(s => s.namespace === NAMESPACE);
    if (ours) return { ok: true, data: { make: async () => ({ ok: true, data: ours }), waits: false } };
    const add = { name: name || createT(toLocale(language))('reuseDocument.space'), namespace: NAMESPACE, mode: 'document' };
    const make: MaterialSpace['make'] = async () => {
        const made = await addWorkspaceSpaces(deps, who, { orgId, ws, spaces: [add] });
        if (isRefusal(made)) return passed(made);
        if (made.status === 'pending_approval') {
            return refuse(409, 'SPACE_WAITS_FOR_APPROVAL', `The workspace has no space for material yet. Its creator has to approve the new space "${add.name}" first. Nothing was imported.`, { suggestion: made.suggestion });
        }
        // Another import may have added the space first, under a name of its own.
        return { ok: true, data: (await spacesOf(deps, orgId, ws)).find(s => s.namespace === NAMESPACE) ?? add };
    };
    return { ok: true, data: { make, waits: !writesAtOnce(standing) } };
}

export interface Table { ref: string; version: string | null; resource: string | null; rows: number | null; columns: string[]; preview: Array<Record<string, unknown>>; totals: Array<{ column: string; value: string }>; readers: string;
    /** True when the table is made from content with its own readers, so its rows stay out of the document. */
    closed: boolean }

export async function tableOfPackage(deps: ReuseDeps, caller: CallerContext, ref: string, readers: string): Promise<Table | null> {
    const opened = await openPackage(deps, ref, deps.config.nodeId, caller.auth);
    const first = opened?.descriptor.resources[0];
    if (!opened || !first) return null;
    const read = await readAllRows(deps, ref, deps.config.nodeId, first.name, caller.auth);
    const { ownerGhii, name } = parseRef(ref, deps.config.nodeId)!;
    const file = resourceKey(name, opened.descriptor.aimeat.contentHash, first.name);
    const closed = (await versionLabelSources(deps.storage, ownerGhii, name, opened.descriptor.aimeat.contentHash)).length > 0
        || await hiddenByLabelSources(deps, readerForAgent(deps, `reader#${ownerGhii}`), [fileTarget(ownerGhii, file, (await deps.storage.getStorageFileMeta(ownerGhii, file))?.workspaceRef)]);
    return {
        ref, version: opened.descriptor.aimeat.contentHash, resource: first.name, rows: read?.total ?? null,
        columns: (read?.schema.fields ?? []).map(f => f.name), preview: (read?.rows ?? []).slice(0, PREVIEW_ROWS),
        totals: read && first.name !== WORKS_RESOURCE ? totalsIn(read.schema.fields.map(f => f.name), read.rows) : [], readers, closed,
    };
}

/** The part of the file that is asked, as one line of words; empty for the whole file. */
export const partOf = (input: ImportInput): string => [input.filter?.trim(), input.columns?.length ? input.columns.join(', ') : ''].filter(Boolean).join('; ');

const inCell = (v: unknown): string => (v === null || v === undefined ? '' : cut(String(v).replace(/\s+/g, ' ').trim(), 60).replace(/([\\|`*_[\]<>])/g, '\\$1'));
/** One line of somebody else's words inside Markdown: no markup of theirs takes effect. */
export const plain = (s: string): string => s.replace(/\s+/g, ' ').trim().replace(/([\\`*_[\]<>#|])/g, '\\$1');

/** One character as its percent code. encodeURIComponent leaves the round brackets as they are. */
const percent = (c: string): string => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c));
/** A link whose words are its address, unless others are given. A bracket in the address, or a backslash at its end, would break the link. */
export const link = (url: string, words = url): string => `[${plain(words)}](${url.replace(/[()<>\\\s]/g, percent)})`;

export const wordsFor = (input: ImportInput) => {
    const t = createT(toLocale(input.language));
    return (k: string, vars?: Record<string, string | number>): string => t(`reuseDocument.${k}`, vars);
};

/** The lines every document of a material starts with: whose it is, where it is from, and what its licence gives. */
export function sourceLines(input: ImportInput, item: { description: string; maker: string; address?: string }, terms: ReuseTerms, credit: string, file?: ImportedFile, closed = false): string[] {
    const t = createT(toLocale(input.language));
    const w = wordsFor(input);
    const uses = (answer: string) => Object.entries(terms.uses).filter(([, a]) => a === answer).map(([u]) => t(`discover.material.can.${u}`)).join(', ');
    return [
        ...(item.description && !closed ? [plain(cut(item.description, 1000)), ''] : []),
        `- **${w('maker')}:** ${plain(item.maker)}`,
        ...(item.address ? [`- **${w('source')}:** ${link(item.address)}`] : []),
        ...(file ? [`- **${w('file')}:** ${file.path ? plain(file.path) : link(file.url)}`] : []),
        ...(partOf(input) ? [`- **${w('part')}:** ${plain(partOf(input))}`] : []),
        `- **${w('licence')}:** ${terms.licence ? plain(terms.licence) : w('noLicence')}${terms.url ? `, ${link(terms.url)}` : ''}`,
        ...(uses('yes') ? [`- **${w('allowed')}:** ${uses('yes')}`] : []),
        ...(uses('no') ? [`- **${w('forbidden')}:** ${uses('no')}`] : []),
        `- **${w('credit')}:** ${plain(credit)}`,
        ...(input.purpose ? [`- **${w('purpose')}:** ${plain(input.purpose)}`] : []),
        '',
    ];
}

function documentText(input: ImportInput, item: { title: string; description: string; maker: string; address?: string }, terms: ReuseTerms, credit: string, table: Table, file?: ImportedFile): string {
    const w = wordsFor(input);
    const shown = table.columns.slice(0, PREVIEW_COLUMNS);
    return [
        ...sourceLines(input, item, terms, credit, file, table.closed),
        `## ${w('table')}`, '',
        table.rows === null ? w('works') : w('size', { rows: table.rows, columns: table.columns.length }), '',
        w('read', { ref: table.ref, resource: table.resource ?? '' }), '',
        ...(table.closed ? [w('closed')] : []),
        ...(table.totals.length && !table.closed ? [w('totals', { list: table.totals.map(x => `${plain(x.column)}: ${plain(x.value)}`).join('; ') }), ''] : []),
        ...(shown.length && table.preview.length && !table.closed ? [
            `| ${shown.map(inCell).join(' | ')} |`, `|${shown.map(() => ' --- |').join('')}`,
            ...table.preview.map(r => `| ${shown.map(c => inCell(r[c])).join(' | ')} |`), '',
            ...(table.rows !== null && (table.rows > table.preview.length || table.columns.length > shown.length) ? [w('firstRows', { n: table.preview.length })] : []),
        ] : []),
    ].join('\n').trimEnd();
}

/**
 * Does the page of this material stay without its content? It does when the maker shares the material with
 * fewer people than everyone and the workspace's share opens the page to anyone with its link (Jouni,
 * 2026-12-29). Open data is shown on every page; `readers` of its copy say who reads the copy, not the source.
 */
export async function heldFromPage(deps: ReuseDeps, input: ImportInput, space: { name: string }, documentId: string, material: { id: string; readers: string }): Promise<boolean> {
    if (material.readers === 'public' || parseItemId(material.id, deps.config.nodeId)?.kind === 'catalogue') return false;
    const share = await readShareMetaOf(deps.storage, deps.config, input.organism_id, input.ws);
    return shareIsOpen(share) && isDocPublicAt(share, space.name, documentId);
}

/** File the document and publish it. What stops it is answered as words, because the table already stands. */
export async function writeDocument(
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
    const url = `${deps.config.baseUrl}${documentLink(input.organism_id, input.ws, space.name, id)}`;
    return { space: space.name, id, url, published: out.ok, ...(out.ok ? {} : { note: out.message }) };
}

/** A filter in a few words for a title: the values it asks for. "city eq 'Turku' and year ge 2020" is "Turku, ≥ 2020". */
export function partInWords(filter: string): string {
    const SIGN: Record<string, string> = { ne: '≠ ', gt: '> ', ge: '≥ ', lt: '< ', le: '≤ ' };
    const found = [...filter.matchAll(/,\s*'((?:[^']|'')*)'\s*\)|\b(eq|ne|gt|ge|lt|le)\s+(?:'((?:[^']|'')*)'|([^\s')]+))/g)];
    return found.map(m => `${SIGN[m[2] ?? ''] ?? ''}${(m[1] ?? m[3] ?? m[4] ?? '').replaceAll("''", "'")}`).join(', ') || filter;
}

/** The dataset's title, with the file's own when the dataset has several tables, and the part taken: each is a document of its own. */
export function titleOf(item: { title: string }, file: CatalogueFile, files: CatalogueFile[], input: ImportInput): string {
    const base = files.filter(f => tableFormat(f)).length > 1 && file.title && file.title !== item.title ? `${cut(item.title, 100)}: ${cut(file.title, 60)}` : cut(item.title, 160);
    // A list shows the start of a title, so a long one is cut to leave the part in sight.
    return input.filter?.trim() ? `${cut(base, 80)} (${cut(partInWords(input.filter.trim()), 100)})` : base;
}

/** The id of the material's document in the space: the one it has, or the first that no other page has. */
export async function documentId(deps: ReuseDeps, input: ImportInput, namespace: string, base: string, isOurs: (material: { id?: string; package?: string }) => boolean): Promise<string> {
    for (let n = 1; ; n++) {
        const id = n === 1 ? base : `${base}-${n}`;
        const key = `organism.${input.organism_id}.w.${input.ws}.${namespace}.${id}`;
        const there = await deps.storage.getMemoryByKeysAnyOwner([key, `${key}.latest`, `${key}.draft`]);
        if (there.every(r => isOurs((r.value as { material?: { id?: string; package?: string } } | null)?.material ?? {}))) return id;
    }
}

export async function finish(
    deps: ReuseDeps, caller: CallerContext, input: ImportInput, space: { name: string; namespace: string },
    item: { title: string; description: string; maker: string; address?: string }, terms: ReuseTerms, receipt: Receipt, table: Table, file?: ImportedFile, files: CatalogueFile[] = [],
): Promise<ReuseResult<Imported>> {
    const named = file ? titleOf(item, file, files, input) : item.title;
    // A copy's name is one of a kind already; two makers may give their packages the same one.
    const name = table.ref.split('/').pop()!;
    const at = await documentId(deps, input, space.namespace, file ? name : packageName(name, table.ref), m => m.package === table.ref || (!!m.id && m.id === receipt.material.id));
    const closed = table.closed || await heldFromPage(deps, input, space, at, { id: receipt.material.id, readers: table.readers });
    const document = await writeDocument(deps, caller, input, space, at, {
        title: cut(named, 200), markdown: documentText(input, item, terms, receipt.credit, { ...table, closed }, file),
        // `closed`: the page shows none of the material, so a share that opens it later has nothing to say of it (workspace/internal/share-imported.ts).
        material: { id: receipt.material.id, receipt: receipt.id, package: table.ref, version: table.version, licence: terms.licence, credit: receipt.credit, ...(file ? { file: file.url } : {}), ...(closed ? { closed } : {}) },
    });
    return { ok: true, data: {
        title: named, package: table.ref, resource: table.resource, rows: table.rows, columns: table.columns, readers: table.readers,
        ...(table.totals.length ? { total_rows: table.totals } : {}),
        document, credit: receipt.credit, terms, receipt,
        read: { tool: 'aimeat_datapackage_export', input: { ref: table.ref, ...(table.resource ? { resource: table.resource } : {}), format: 'json' } },
    } };
}
