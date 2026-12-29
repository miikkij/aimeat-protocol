/**
 * @file src/services/dataproduct/internal/sources-io.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data product sources that read something other than memory: an extension action
 *   the node runs, a stored CSV or XLSX file, and another data package (plan doc-mvwxcas3dom3, D9.1).
 *
 *   extension    runExtensionActionAsSystem, the code path a schedule and a workflow extension step
 *                run: the owner's own active extension only. A principal other than the owner in
 *                person needs ext:invoke, as aimeat_extension_invoke asks. The rows are the array at
 *                `rows_at` of the answer. An app whose data map names the extension and marks its data
 *                personal makes every column personal (services/datapackage/personal-guard.ts).
 *   file         resolveFileRef, the check GET /v1/pub and the file references use: a bare key is the
 *                owner's file (an agent's own file first), `<owner ghii>/<key>` another account's, read
 *                only when its visibility admits the caller. The table reader (services/table-file) reads a CSV
 *                or one sheet of an XLSX whole, or refuses it with its size; it never reads a part.
 *   datapackage  openPackage and readAllRows as the caller, so a package's audience decides; the
 *                version read goes into the new version's lineage, and its label source and its file's
 *                label into the new version's (labelSources), as a file source's file label does.
 * @structure readExtensionSource · tableOfFile · tableRefusal · readFileSource · readDatapackageSource · typedFromStrings
 * @usage const src = await readFileSource(call, exporting);
 * @version-history
 *   2026-12-29 — A file source whose bare key names an agent's own file that is kept from the agent is
 *     refused, and no longer reads the owner's file of that name (f-file-reference-read-regulated-whole).
 *   2026-12-29 — A datapackage source of the owner's own says which of its columns the product that built it
 *     knew as personal, for the history's question (security review portion 90, A-5).
 *   2026-12-28 — An extension source reads whom it acts for before it takes a run slot, so a failed read
 *     no longer keeps the slot until the node restarts (security review portion 87).
 *   2026-12-26 — A table file is read in its account's turn (security review, portion 80).
 *   2026-12-24 — A file source reads the whole table, up to the node's limits (table-file). A sheet ended
 *     at 2 000 rows or 200 kB and nothing said so. A semicolon CSV and a Windows one read as written.
 *   2026-12-22 — Each source says which columns its rows held and which it declares, so a version that
 *     would change its readers' columns is seen (shape.ts).
 *   2026-12-22 — An extension source allows the audience of what its run read (readsAudience). It was
 *     public whatever the action read, so a public product could carry a private file's or key's rows.
 *   2026-12-18 — An extension source's run reads as the agent or the ecosystem app that builds the
 *     product, as its direct call of the action does; a definition saved before the rule keeps the
 *     owner's reach (services/extension/acts-for-keep.ts; coherence review C2, the owner's decision).
 *   2026-12-18 — An extension source's run takes a slot of the node's run pool on the owner's share, and
 *     waits for one when the share is full, as the AI provider's run does (coherence review portion 26, C3).
 *   v1.2.1 — 2026-11-08 — An extension source carries the labels of what the run read (labelSources from
 *     runExtensionActionAsSystem; secaudit2026nov08b round 15,
 *     datapackage/ext-capability:publish-drops-label-source-of-run-reads).
 *   v1.2.0 — 2026-11-08 — A datapackage source carries the version's label source and its file's label,
 *     and a file source its file's label, so a derived product keeps the readers of what it copied
 *     (secaudit2026nov08b round 15, dataproduct/sources-io:derived-product-drops-upstream-version-label-source).
 *   v1.1.1 — 2026-11-01 — A package source's audience is the service's record (trustedPackageOf), not
 *     the pointer's visibility (WP9e, incident ...-mvxozs2r).
 *   v1.1.0 — 2026-11-01 — An extension action's output schema gives its columns' types and descriptions,
 *     and another package's Table Schema its descriptions (WP9c, the wizard's step 2).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D9.1).
 */
import { bare, type FieldType } from '../../datapackage-record/contract.js';
import type { ContentLabelTarget } from '../../../storage/interface.js';
import { runExtensionActionAsSystem } from '../../extension/system-run.js';
import { waitExtensionRunSlot } from '../../extension-record/run-slots.js';
import { unattendedActsFor } from '../../extension/acts-for-keep.js';
import { extensionWallClockMs } from '../../extension-record/run-deadline.js';
import { personalRowsFor } from '../../datapackage/personal-guard.js';
import { resolveFileRef } from '../../file-refs/file-refs.js';
import { readerFor } from '../../classification/reader.js';
import { fileTarget } from '../../classification/labels.js';
import { readTable } from '../../table-file/read-bounded.js';
import { TableFileError, tableFileLimits, type TableAsk, type TableSurvey } from '../../table-file/contract.js';
import { tableInWords } from '../../table-file/survey.js';
import { columnType, decimalPoint } from '../../table-file/columns.js';
import { openPackage, readAllRows } from '../../datapackage/store.js';
import { trustedPackageOf } from '../../datapackage-record/audience-record.js';
import { fileCopyTargets, packageCopyTargets } from '../../datapackage-record/source-labels.js';
import { atPath } from '../../workflow/engine-step-rows.js';
import { findExtension } from '../../component-address/address.js';
import { logger } from '../../../utils/logger.js';
import type { RunRead } from '../../datapackage/read-trail.js';
import { workspaceCallerOf } from '../../workspace/ops-caller.js';
import { descriptionsOfJson, fieldTypeOfJson, recordsAudienceCap } from './sources-memory.js';
import {
    type ResolvedSource, type SourceCall, sourceError, needWord, shapeRows, tableOf, audienceOfStored, narrowest,
} from './source-common.js';
import { presenceOf, declaredColumns } from './shape.js';
import type { DataProductError, SourceSpec } from '../../dataproduct-record/definition.js';

const now = () => new Date().toISOString();

/** An extension action's answer, the array at rows_at. */
export async function readExtensionSource(call: SourceCall): Promise<ResolvedSource> {
    const { deps, caller, spec } = call;
    needWord(call, 'ext:invoke');
    // An agent's or an ecosystem app's build reads as that principal, as its direct call of the action
    // does; a definition saved before the rule keeps the owner's reach (coherence review C2). Read before
    // the slot is taken: a read that fails holds no slot.
    const actsFor = await unattendedActsFor(deps.storage, deps.config.nodeId, { kind: caller.kind, id: caller.principal }, call.savedAt);
    // The run takes a slot of the node's run pool on the owner's share, as POST /v1/ext and the AI
    // provider do (run-slots.ts); a build waits for one rather than failing half-way, at most one run's
    // wall clock (coherence review portion 26, C3).
    const slot = await waitExtensionRunSlot(deps.config, caller.ownerGhii, {
        maxWaitMs: extensionWallClockMs({ timeoutMs: deps.config.extensionTimeoutMs }),
    });
    if (!slot.ok) throw sourceError(spec, slot.code, slot.message, 503);
    let result: unknown;
    let labelSources: ContentLabelTarget[];
    let reads: RunRead[];
    try {
        const out = await runExtensionActionAsSystem(deps, {
            extensionName: spec.ext!, actionId: spec.action!, input: spec.input ?? {},
            ...(spec.instance_id ? { instanceId: spec.instance_id } : {}),
            callerGaii: caller.principal, ownerName: caller.owner, storageOwnerGhii: caller.ownerGhii,
            ...(actsFor ? { actsFor } : {}),
            logLabel: `dataproduct:${call.productName}:${spec.id}`, producerKind: 'extension',
            producerRef: `dataproducts.${call.productName}`,
        });
        result = out.result;
        // What the run read: the rows of its answer keep those labels (datapackage/label-trail.ts).
        labelSources = out.labelSources ?? [];
        reads = out.readAudiences ?? [];
    } catch (err) {
        throw sourceError(spec, 'SOURCE_FAILED', (err as Error).message, 502);
    } finally {
        slot.release();
    }
    const found = spec.rows_at ? atPath(result, spec.rows_at) : result;
    if (!Array.isArray(found)) {
        throw sourceError(spec, 'NOT_ROWS', `the answer of ${spec.ext}/${spec.action} has no array${spec.rows_at ? ` at "${spec.rows_at}"` : ''}. Name the path to the rows in rows_at.`);
    }
    // The action's output schema, at the rows: what each column is and its type, where it says so.
    const rowSchema = await actionRowSchema(call);
    const types: Record<string, FieldType | undefined> = {};
    if (!spec.columns) for (const [col, p] of Object.entries(rowSchema ?? {})) types[col] = fieldTypeOfJson(p);
    const table = tableOf(spec.id, shapeRows(found, spec.columns), types);
    const personal = (await personalRowsFor(deps.storage, caller.ownerGhii, call.productName, { extension: spec.ext! })).length > 0;
    return {
        // Its output schema is what the action says, not what it is held to, so it declares nothing here.
        ...table, presence: presenceOf(found, spec.columns), ...(rowSchema && !spec.columns ? { descriptions: descriptionsOfJson(rowSchema) } : {}),
        personal: personal ? new Set(table.columns) : new Set(), ...(await readsAudience(call, reads)), fetchedAt: now(), labelSources,
        provenance: { kind: 'extension', address: `ext:${spec.ext}/${spec.action}` },
    };
}

/**
 * The widest audience the answer of an extension's action may have: the narrowest of what its run read
 * through the node, and the item that narrowed it. A run that read nothing narrower than public (its
 * own public keys, an outside service) allows public. Rows of a workspace cap as a records source does.
 */
async function readsAudience(call: SourceCall, reads: RunRead[]): Promise<{ audience: string; audienceFrom?: string }> {
    const { deps, caller } = call;
    const capOf = (organismId: string, ws: string) => recordsAudienceCap(call,
        workspaceCallerOf({ principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: caller.scopes }, deps.config), organismId, ws);
    let audience = 'public';
    let audienceFrom: string | undefined;
    for (const r of reads) {
        const own = r.kind === 'stored' ? audienceOfStored(r.visibility) : await capOf(r.organismId, r.ws);
        const next = narrowest([audience, own]);
        if (next !== audience) { audience = next; audienceFrom = r.address; }
    }
    return { audience, ...(audienceFrom ? { audienceFrom } : {}) };
}

/**
 * The properties of one row in an extension action's declared output schema: the schema walked down
 * `rows_at`, then into the array's items. Null when the action declares none, or the path leads to no
 * array of objects.
 */
async function actionRowSchema(call: SourceCall): Promise<Record<string, unknown> | null> {
    const { deps, caller, spec } = call;
    // The schema only describes the columns: a lookup that fails leaves them undescribed, said in the log.
    const ext = await findExtension(deps.storage, spec.ext!, caller.owner, 'manage').catch((err: unknown) => {
        logger.debug('dataproduct: the extension\'s output schema could not be read', { ext: spec.ext, error: String(err) });
        return null;
    });
    let node = (ext?.actions.find(a => a.id === spec.action) as { outputSchema?: unknown } | undefined)?.outputSchema as Record<string, unknown> | undefined;
    for (const seg of (spec.rows_at ?? '').split('.').filter(Boolean)) {
        node = (node?.properties as Record<string, Record<string, unknown>> | undefined)?.[seg];
    }
    const items = node?.type === 'array' ? node.items as Record<string, unknown> | undefined : undefined;
    const props = items?.properties;
    return props && typeof props === 'object' ? props as Record<string, unknown> : null;
}

/** Text values, typed: a column whose every value is a number becomes a number column. */
export function typedFromStrings(rows: Array<Record<string, unknown>>, columns: string[]): { rows: Array<Record<string, unknown>>; types: Record<string, FieldType> } {
    const types: Record<string, FieldType> = {};
    for (const c of columns) {
        const t = columnType(rows.map(r => (r[c] === null || r[c] === undefined ? null : String(r[c]))));
        types[c] = t.type;
        if (t.commas) for (const r of rows) if (r[c]) r[c] = decimalPoint(String(r[c]));
    }
    return { rows, types };
}

/** The table of a file, whole. A file that is none, or is past a limit, is refused with what it is. */
export async function tableOfFile(call: SourceCall, data: Buffer, ask: TableAsk): Promise<Array<Record<string, unknown>>> {
    const { deps, spec } = call;
    try {
        const table = await readTable(data, ask, tableFileLimits(deps.config), { account: call.caller.ownerGhii });
        return table.rows.map(r => Object.fromEntries(table.columns.map((c, i) => [c, r[i] ?? null])));
    } catch (err) {
        if (!(err instanceof TableFileError)) {
            logger.warn('dataproduct: a table file did not read', { source: spec.id, error: String(err) });
            throw sourceError(spec, 'NOT_ROWS', 'the file could not be read as a table.');
        }
        throw tableRefusal(spec, err);
    }
}

/** What a table file was refused for, with what the table holds when a part of it could be taken. */
export function tableRefusal(spec: SourceSpec, err: TableFileError): DataProductError {
    if (err.code === 'NOT_A_TABLE' || err.code === 'NO_SUCH_SHEET') return sourceError(spec, 'NOT_ROWS', err.message, 400, err.details);
    if (err.code === 'READER_BUSY') return sourceError(spec, err.code, err.message, 503, { ...err.details, what: err.what });
    const table = err.details.table as TableSurvey | undefined;
    const large = err.code === 'TOO_MANY_ROWS' || err.code === 'TABLE_TOO_LARGE';
    const part = table ? ` ${large ? 'Or take a part of it: filter keeps the rows you need (year eq 2026 and city eq \'Turku\') and columns the columns. ' : ''}${tableInWords(table)}` : '';
    return sourceError(spec, err.code, `${err.message}${part}`, ['BAD_FILTER', 'NO_SUCH_COLUMN', 'NOTHING_LEFT'].includes(err.code) ? 400 : 413, { ...err.details, what: err.what });
}

/** A stored CSV or XLSX file. */
export async function readFileSource(call: SourceCall, exporting: boolean): Promise<ResolvedSource> {
    const { deps, caller, spec } = call;
    needWord(call, 'storage:read');
    const reader = readerFor(deps, caller.auth);
    const accessor = { gaii: caller.principal, sub: caller.auth.sub, owner: caller.owner, reader };
    const key = spec.key!;
    const named = key.includes('@') && key.indexOf('/') > key.indexOf('@');
    // A bare key: an agent's own file first, then the owner's when the agent stores none under the key. An
    // own file that is kept from the agent ends the search, so another file never takes its place.
    const refs = named ? [key] : [...(caller.principal !== caller.ownerGhii ? [`${caller.principal}/${key}`] : []), `${caller.ownerGhii}/${key}`];
    let resolved: Awaited<ReturnType<typeof resolveFileRef>> | null = null;
    for (const ref of refs) {
        resolved = await resolveFileRef(deps.storage, deps.config, ref, accessor);
        if (resolved.reason !== 'not_found_in_your_namespace') break;
    }
    if (!resolved || resolved.access === 'missing') throw sourceError(spec, 'NOT_FOUND', `there is no file "${key}".`, 404);
    if (resolved.access === 'denied' || !resolved.file) throw sourceError(spec, 'FORBIDDEN', `you may not read the file "${key}".`, 403);
    const file = resolved.file;
    if (exporting) {
        const { left } = await reader.leave([file], f => fileTarget(f.ownerGaii, f.key, f.workspaceRef), { kind: 'export', organismId: null });
        if (left.length) throw sourceError(spec, 'CLASSIFIED', `"${key}" is ${left[0]!.reason}, so it is not published.`, 403);
    }
    const isXlsx = /spreadsheetml\.sheet/.test(file.mimeType) || /\.xlsx$/i.test(file.key);
    const isCsv = /csv/.test(file.mimeType) || /\.csv$/i.test(file.key);
    if (!isXlsx && !isCsv) throw sourceError(spec, 'INVALID_INPUT', `"${key}" is ${file.mimeType}; a file source reads a CSV or an XLSX file.`);
    const part = { explain: true, ...(spec.filter ? { filter: spec.filter } : {}) };
    const raw = await tableOfFile(call, file.data, isXlsx ? { kind: 'xlsx', ...(spec.sheet ? { sheet: spec.sheet } : {}), ...part } : { kind: 'csv', ...part });
    const shaped = shapeRows(raw, spec.columns);
    const table = tableOf(spec.id, shaped);
    const typed = typedFromStrings(table.rows, table.columns);
    return {
        ...table, types: typed.types, typesInferred: true, presence: presenceOf(raw, spec.columns), audience: audienceOfStored(file.visibility), fetchedAt: now(),
        labelSources: await fileCopyTargets(deps.storage, file.ownerGaii, file.key, file.workspaceRef),
        provenance: { kind: 'file', address: `${file.ownerGaii}/${file.key}`, title: file.key.split('/').pop() },
    };
}

/** Another data package: one resource of its newest version. */
export async function readDatapackageSource(call: SourceCall): Promise<ResolvedSource> {
    const { deps, caller, spec } = call;
    const owner = spec.owner ?? caller.owner;
    if (owner === caller.owner && spec.name === call.productName) {
        throw sourceError(spec, 'INVALID_INPUT', 'a product cannot read the package it builds.');
    }
    const ref = `pkg:${owner}/${spec.name}`;
    const opened = await openPackage(deps, ref, deps.config.nodeId, caller.auth);
    if (!opened) throw sourceError(spec, 'NOT_FOUND', `there is no data package ${ref} you may read.`, 404);
    const d = opened.descriptor;
    const resource = spec.resource ?? d.resources[0]?.name;
    const all = resource ? await readAllRows(deps, ref, deps.config.nodeId, resource, caller.auth) : null;
    if (!all) throw sourceError(spec, 'NOT_FOUND', `${ref} has no resource "${resource}". Its resources: ${d.resources.map(r => r.name).join(', ')}.`, 404);
    const types = Object.fromEntries(all.schema.fields.map(f => [f.name, f.type]));
    const shaped = spec.columns ? shapeRows(all.rows, spec.columns) : all.rows;
    const table = tableOf(spec.id, shaped, spec.columns ? {} : types, new Set(), spec.columns ? [] : all.schema.fields.map(f => f.name));
    // The other package's Table Schema says what each column is.
    const descriptions = spec.columns ? {} : Object.fromEntries(all.schema.fields.filter(f => f.description).map(f => [f.name, String(f.description)]));
    // The source's audience bounds the product's: it is the one the service recorded, never the
    // pointer file's word, which an app with storage:write rewrites (./audience-record.ts).
    const ownerGhii = owner.includes('@') ? owner : `${owner}@${deps.config.nodeId}`;
    const pkg = await trustedPackageOf(deps.storage, deps.config.nodeId, ownerGhii, spec.name!);
    const license = d.licenses?.[0]?.name ?? d.aimeat.license;
    // The columns the version's own product knew as personal, when the package is this owner's: under the names they have here.
    const marked = new Set(ownerGhii === caller.ownerGhii ? pkg?.trusted.personalColumns?.[bare(d.aimeat.contentHash)] ?? [] : []);
    const pathOf = (column: string) => (spec.columns && !Array.isArray(spec.columns) ? spec.columns[column] ?? column : column);
    const knownPersonal = new Set(marked.size ? table.columns.filter(c => marked.has(pathOf(c))) : []);
    // The labels the version read keeps travel with the copy (datapackage-record/source-labels.ts).
    const labelSources = await packageCopyTargets(deps.storage, ownerGhii, spec.name!, d.aimeat.contentHash, resource!);
    return {
        ...table, ...(knownPersonal.size ? { knownPersonal } : {}), presence: presenceOf(all.rows, spec.columns), declared: declaredColumns(all.schema.fields.map(f => f.name), spec.columns),
        descriptions, audience: audienceOfStored(pkg ? pkg.trusted.visibility ?? 'public' : 'private'), fetchedAt: now(), labelSources,
        lineage: `${d.aimeat.packageId}@${d.aimeat.contentHash}`,
        provenance: { kind: 'datapackage', address: opened.descriptorUrl, ...(d.title ? { title: d.title } : {}), ...(license ? { license } : {}) },
    };
}
