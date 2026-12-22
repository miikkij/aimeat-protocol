/**
 * @file src/services/dataproduct/build.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Building a data product: resolve every source as the caller, combine, check the
 *   audience and the personal columns, and publish one version through the data package publish
 *   service, or (a preview) build it without storing (plan doc-mvwxcas3dom3, D9.3, D9.4, D9.9).
 *
 *   ONE PUBLISH CODE PATH. A build reaches services/datapackage/store.ts publishPackage after the
 *   publish gate POST /v1/datapackages asks (datapackagePublishGate), so versions, the content hash,
 *   `supersedes`, the audience, provenance and the catalogue entry are what every other producer gets.
 *   The same rows give the same hash, so a second build of unchanged material answers `unchanged`
 *   and no new version: the change description is made from the sources and the row counts only, and
 *   the fetch times are outside the hash (AimeatBlock.sourcesFetchedAt).
 *
 *   REFUSE BEFORE YOU WRITE. A source that fails, an audience wider than the narrowest source
 *   (AUDIENCE_WIDER_THAN_SOURCE), a personal column in a public product without the owner's
 *   confirmation (PERSONAL_DATA_PUBLIC, the code of the D1.7 guard), a shape its readers would have to
 *   follow (SHAPE_CHANGED, ./shape.ts) and a row that fails its schema all stop the build before
 *   anything is stored, so the package stays on its previous version.
 * @structure BuildContext · prepareBuild · previewProduct · runProduct
 * @usage const { outcome } = await runProduct({ deps, caller }, definition);
 * @version-history
 *   2026-12-22 — A run that would take a table or a column away from its readers, or change a type, is
 *     refused with SHAPE_CHANGED unless the caller accepts it (acceptShapeChange); a preview says it.
 *   2026-12-22 — AUDIENCE_WIDER_THAN_SOURCE over an extension source names what its action read.
 *   2026-12-18 — Each source is read with the definition's last save (savedAt), so an extension source
 *     of a product saved before the rule keeps the owner's reach (coherence review C2).
 *   2026-12-15 — runProduct gives the publish its app (ctx.app) and the personal columns it includes, so
 *     the personal-data check asks about them; a run an app started or a schedule or a source change
 *     fired cannot confirm on its own: its version is stored below public and one publish request asks
 *     the owner, whose approval holds for the later versions (F-13af3a5d43, the developer's decision
 *     of 2026-12-15, portion 10 decision 1).
 *   2026-12-14 — A run that a schedule or a source change fired, or that an app started, does not publish
 *     a package its owner withdrew: it fails with PACKAGE_WITHDRAWN, which says how to restore it, and
 *     the owner's own run by hand restores it as before (secaudit m11, F-36e7ad6604).
 *   v1.4.1 — 2026-11-08 — runProduct records every source item's label address, not the highest-ranked
 *     one (secaudit2026nov08b round 15).
 *   v1.4.0 — 2026-11-08 — runProduct records the strictest label of the source items with the version
 *     (datapackage/source-labels.ts), so a labelled record copied into the package keeps its readers
 *     (secaudit2026nov08 round 14).
 *   v1.3.1 — 2026-11-03 — AUDIENCE_WIDER_THAN_SOURCE over a restricted workspace says who can widen it
 *     (secaudit2026nov02d round 13b).
 *   v1.3.0 — 2026-11-01 — A definition's `attribution` and `i18n` go into the version (WP10e A2, A3).
 *   v1.2.0 — 2026-11-01 — A version a source change built records the producer schedule on-change (WP9c).
 *   v1.1.0 — 2026-11-01 — A definition's `retention` is the version's retention policy (WP9a).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D9).
 */
import type { CallerContext } from '../caller-context.js';
import type { PublishInput, TableSchema } from '../datapackage/contract.js';
import { publishPackage } from '../datapackage/store.js';
import { versionSourceTargets } from '../datapackage/source-labels.js';
import { inferSchema, validateRows, type ValidationIssue } from '../datapackage/table.js';
import { datapackagePublishGate, askAfterPublish } from '../datapackage/publish-ask.js';
import { requesterOf } from '../publish-requests/ask.js';
import { closedNodeWarnings } from '../closed-node-level.js';
import { descriptorToOdps, odpsToYamlDocument } from '../datapackage/odps.js';
import { odpsAddress } from '../datapackage/odps-read.js';
import { dataHolderFor } from '../datapackage/data-holder.js';
import { PERSONAL_DATA_PUBLIC } from '../datapackage/personal-guard.js';
import { PACKAGE_WITHDRAWN } from '../datapackage/version-audience.js';
import { emitChange } from '../event-bus.js';
import { DataProductError, scheduleLabelOf, type DataProductDefinition, type SourceShape } from './definition.js';
import { combineSources, type Combined } from './combine.js';
import { currentTablesOf, columnHadValue } from '../datapackage/current-tables.js';
import { settleSource, settleTables, shapeRefusal, usesColumn, type ShapeChange } from './shape.js';
import { affectedBy, consumersOf } from './data-links.js';
import { type ResolvedSource, type SourceCall, type SourceDeps, audienceFits, narrowest } from './source-common.js';
import { readRecordsSource, readAppSource, readMemorySource } from './sources-memory.js';
import { readExtensionSource, readFileSource, readDatapackageSource } from './sources-io.js';

export interface BuildContext {
    deps: SourceDeps;
    caller: CallerContext;
    /** The app an app grant's request comes from (`req.auth.app`), for the publish gate. */
    app?: string;
    /** The schedule that fired this build, when one did. */
    schedule?: string;
    /** The caller accepts, for this build, that the shape its readers rely on changes (./shape.ts). */
    acceptShapeChange?: boolean;
}

/** One source, read by its kind. */
async function resolveSource(call: SourceCall, exporting: boolean): Promise<ResolvedSource> {
    switch (call.spec.kind) {
        case 'records': return readRecordsSource(call);
        case 'app': return readAppSource(call, exporting);
        case 'memory': return readMemorySource(call, exporting);
        case 'extension': return readExtensionSource(call);
        case 'file': return readFileSource(call, exporting);
        case 'datapackage': return readDatapackageSource(call);
    }
}

export interface Prepared {
    sources: ResolvedSource[];
    combined: Combined;
    input: PublishInput;
    /** The narrowest audience the sources allow. */
    allowed: string;
    /** Why a version at the definition's audience would be refused, before any publish is asked. */
    refusal?: DataProductError;
    /** What this build changes for the readers of the newest version. A run is refused for it unless it is accepted. */
    changes: ShapeChange[];
    /** What to remember of each source when this build publishes. */
    shapes: Record<string, SourceShape>;
}

/** Where a missing column of a source is published: its output name, and its table when each source has its own. */
function publishedAt(def: DataProductDefinition, source: string, column: string, combined: Combined): Pick<ShapeChange, 'table' | 'published_as'> {
    if (def.aggregate?.length) return {}; // published only inside a summary's figures
    const name = def.columns?.find(c => c.source === source && c.from === column)?.name;
    const table = combined.resources.length === 1 ? combined.resources[0]!.name : combined.resources[def.sources.findIndex(s => s.id === source)]?.name;
    return { ...(table ? { table } : {}), ...(name && name !== column ? { published_as: name } : {}) };
}

/** Read every source, combine, and name what a publish at the definition's audience would refuse. */
export async function prepareBuild(ctx: BuildContext, def: DataProductDefinition): Promise<Prepared> {
    const exporting = def.visibility !== 'private';
    const sources: ResolvedSource[] = [];
    const lost: Array<{ source: string; column: string }> = [];
    const shapes: Record<string, SourceShape> = {};
    for (const spec of def.sources) {
        const read = await resolveSource({ deps: ctx.deps, caller: ctx.caller, spec, productName: def.name, savedAt: def.updatedAt }, exporting);
        const settled = settleSource(read, spec, def.sourceShapes?.[spec.id], c => usesColumn(def, spec.id, c), !ctx.acceptShapeChange);
        sources.push(settled.source);
        shapes[spec.id] = settled.shape;
        lost.push(...settled.missing.map(column => ({ source: spec.id, column })));
    }
    const built = combineSources(def, sources);
    const ownerGhii = ctx.caller.ownerGhii;
    const store = { storage: ctx.deps.storage, config: ctx.deps.config };
    const current = await currentTablesOf(store, ownerGhii, def.name);
    const compared = await settleTables(current, built, (table, column) => columnHadValue(store, ownerGhii, def.name, current!, table, column));
    const combined: Combined = { ...built, resources: compared.resources };
    const changes: ShapeChange[] = [
        ...lost.map(l => ({ kind: 'source_column_missing' as const, ...l, ...publishedAt(def, l.source, l.column, built) })),
        ...compared.changes,
    ];
    const allowed = narrowest(sources.map(s => s.audience));
    let refusal: DataProductError | undefined;
    const tooWide = sources.find(s => !audienceFits(def.visibility, s.audience));
    if (tooWide) {
        refusal = new DataProductError('AUDIENCE_WIDER_THAN_SOURCE',
            `The product's audience "${def.visibility}" is wider than source ${tooWide.id} allows ("${tooWide.audience}", from ${tooWide.provenance.address}${tooWide.audienceFrom ? `, whose action read ${tooWide.audienceFrom}` : ''}). `
            + `The widest audience these sources allow is "${allowed}". Choose that or narrower, or widen the source first.`
            + (tooWide.provenance.kind === 'records' && tooWide.audience === 'private'
                ? ' This workspace is open only to the members it names, so a product over it you define can only be private. '
                  + 'The workspace\'s creator or an organism admin can define the product for the whole organism, or open the workspace to every member, and then you can.'
                : ''), 409, tooWide.id,
            { allowed, source_kind: tooWide.provenance.kind, source_audience: tooWide.audience });
    } else if (def.visibility === 'public' && combined.personalIncluded.length && !def.confirmPersonalPublic) {
        refusal = new DataProductError(PERSONAL_DATA_PUBLIC,
            `The columns ${combined.personalIncluded.join(', ')} are data the data map marks personal, and the product would be public. `
            + 'Nothing was written. Leave those columns out, choose a narrower audience, or, when the owner agrees, define it again with confirm_personal_public: true.', 409);
    }
    const rows = combined.resources.reduce((n, r) => n + r.rows.length, 0);
    const fetchedAt = Object.fromEntries(sources.map(s => [s.id, s.fetchedAt]));
    const lineage = sources.map(s => s.lineage).filter((l): l is string => !!l);
    const input: PublishInput = {
        name: def.name,
        // Made from the sources and the counts only, so a build of the same rows hashes the same.
        changes: `Built by the data product "${def.name}" from ${sources.map(s => `${s.id} (${s.provenance.kind})`).join(', ')}: `
            + `${rows} row${rows === 1 ? '' : 's'} in ${combined.resources.length} resource${combined.resources.length === 1 ? '' : 's'}.`,
        resources: combined.resources.map(r => ({ name: r.name, rows: r.rows, schema: r.schema })),
        ...(def.title ? { title: def.title } : {}),
        ...(def.description ? { description: def.description } : {}),
        ...(def.keywords?.length ? { keywords: def.keywords } : {}),
        provenance: {
            sources: sources.map(s => ({ id: s.id, kind: s.provenance.kind, address: s.provenance.address, role: 'source',
                ...(s.provenance.title ? { title: s.provenance.title } : {}), ...(s.provenance.license ? { license: s.provenance.license } : {}) })),
            ...(combined.transformations.length ? { transformations: combined.transformations } : {}),
            ...(lineage.length ? { lineage } : {}),
            ...(def.license ? { license: def.license } : {}),
            ...(def.attribution ? { attribution: def.attribution } : {}),
            ...(def.i18n ? { i18n: def.i18n } : {}),
            sourcesFetchedAt: fetchedAt,
        },
        ...(def.confirmPersonalPublic ? { confirmPersonalPublic: true } : {}),
        ...(def.retention ? { retentionPolicy: def.retention } : {}),
    };
    return { sources, combined, input, allowed, changes, shapes, ...(refusal ? { refusal } : {}) };
}

/** The refusal of a build that changes the shape, with the owner's own apps and products it reaches. */
async function refusalOfShape(ctx: BuildContext, def: DataProductDefinition, changes: ShapeChange[]): Promise<DataProductError> {
    // A summary's readers name its figures, not the source column those are counted from: it reaches them all.
    const reached = def.aggregate?.length ? changes.map(c => (c.kind === 'source_column_missing' ? { kind: c.kind } : c)) : changes;
    const consumers = affectedBy(await consumersOf(ctx.deps, ctx.caller.ownerGhii, def.name), reached);
    return shapeRefusal(changes, { changes, consumers });
}

const PREVIEW_ROWS = 20;

/** Build without publishing: rows, counts, schema, validation, and the ODPS sheet the version would get. */
export async function previewProduct(ctx: BuildContext, def: DataProductDefinition): Promise<Record<string, unknown>> {
    const prepared = await prepareBuild(ctx, def);
    const { combined, sources } = prepared;
    const issues: ValidationIssue[] = [];
    const schemas: Record<string, TableSchema> = {};
    for (const r of combined.resources) {
        const schema = r.schema === 'infer' ? inferSchema(r.rows) : r.schema;
        schemas[r.name] = schema;
        issues.push(...validateRows(r.name, r.rows, schema));
    }
    const base = {
        name: def.name, audience: def.visibility, allowed_audience: prepared.allowed,
        sources: sources.map(s => ({ id: s.id, kind: s.provenance.kind, address: s.provenance.address, rows: s.rows.length, audience: s.audience,
            ...(s.personal.size ? { personal_columns: [...s.personal] } : {}) })),
        resources: combined.resources.map(r => ({ name: r.name, row_count: r.rows.length, schema: schemas[r.name], rows: r.rows.slice(0, PREVIEW_ROWS) })),
        transformations: combined.transformations,
        validation: { ok: issues.length === 0, issues },
        ...(prepared.changes.length ? { shape_changes: prepared.changes } : {}),
        published: false,
    };
    if (prepared.refusal) return { ...base, publish_check: { ok: false, code: prepared.refusal.code, message: prepared.refusal.message } };
    if (issues.length) return { ...base, publish_check: { ok: false, code: 'QUALITY_GATE', message: `${issues.length} row/column problem(s); a run would write no version.` } };
    if (prepared.changes.length) {
        const shape = await refusalOfShape(ctx, def, prepared.changes);
        return { ...base, publish_check: { ok: false, code: shape.code, message: shape.message, ...shape.details } };
    }
    const ownerGhii = ctx.caller.ownerGhii;
    const dry = await publishPackage({ storage: ctx.deps.storage, config: ctx.deps.config }, ownerGhii, { ...prepared.input, visibility: def.visibility },
        { gaii: ctx.caller.principal, kind: 'dataproduct', ref: `dataproducts.${def.name}` }, { dryRun: true });
    if (!dry.ok) return { ...base, publish_check: { ok: false, code: dry.code, message: dry.message } };
    const doc = descriptorToOdps({
        descriptor: dry.descriptor, ownerGhii, baseUrl: ctx.deps.config.baseUrl, descriptorUrl: dry.descriptorUrl, audience: def.visibility,
        dataHolder: await dataHolderFor(ctx.deps, ownerGhii, def.visibility),
        resourceUrls: Object.fromEntries(dry.resources.map(r => [r.name, r.url])),
    });
    return {
        ...base, publish_check: { ok: true },
        content_hash: dry.contentHash, unchanged: dry.unchanged,
        odps: doc, odps_yaml: odpsToYamlDocument(doc),
    };
}

export interface RunOutcome {
    package_id: string; content_hash: string; descriptor_url: string; odps_url: string; unchanged: boolean;
    rows: number; resources: Array<{ name: string; url: string; rowCount: number; bytes: number }>;
    sources: Array<{ id: string; rows: number; fetchedAt: string }>;
    /** What the caller accepted that this version changes for its readers. */
    shape_changes?: ShapeChange[];
    publish_request?: unknown; warnings?: unknown[];
}

/**
 * Build and publish one version. Throws DataProductError; nothing is stored when it throws. `shapes` is
 * what the run saw of each source, for the definition to remember (./service.ts recordRun).
 */
export async function runProduct(ctx: BuildContext, def: DataProductDefinition): Promise<{ outcome: RunOutcome; shapes: Record<string, SourceShape> }> {
    const prepared = await prepareBuild(ctx, def);
    if (prepared.refusal) throw prepared.refusal;
    if (prepared.changes.length && !ctx.acceptShapeChange) throw await refusalOfShape(ctx, def, prepared.changes);
    const store = { storage: ctx.deps.storage, config: ctx.deps.config };
    const ownerGhii = ctx.caller.ownerGhii;
    // The gate POST /v1/datapackages asks: an agent without publish:public publishes at the audience
    // the package had, and the request is filed after.
    const gate = await datapackagePublishGate(store, ctx.caller, ctx.app, ownerGhii, def.name, def.visibility);
    if (gate.kind === 'refused') throw new DataProductError(gate.code, gate.message, gate.status);
    // The version keeps the labels of the items its rows were copied from (datapackage/source-labels.ts).
    const labelSource = await versionSourceTargets(store, prepared.sources.flatMap(s => s.labelSources ?? []));
    const out = await publishPackage(store, ownerGhii, { ...prepared.input, ...(gate.visibility !== undefined ? { visibility: gate.visibility } : {}) }, {
        gaii: ctx.caller.principal, kind: 'dataproduct', ref: `dataproducts.${def.name}`,
        ...(ctx.schedule ? { schedule: ctx.schedule } : scheduleLabelOf(def) ? { schedule: scheduleLabelOf(def) } : {}),
        // A run a schedule or a source change fired, or an app started, brings no withdrawn package back;
        // the owner's own run by hand does (datapackage/store.ts restoresWithdrawn).
        ...(ctx.schedule || ctx.app ? { unattended: true } : {}),
        // The personal-data check asks about the app that started the run (its data map) and about the
        // personal columns the run includes; a confirmation in the definition stands for the owner only
        // on a run a person started (datapackage/personal-guard.ts, F-13af3a5d43).
        ...(ctx.app ? { app: ctx.app } : {}),
        ...(prepared.combined.personalIncluded.length ? { personalColumns: prepared.combined.personalIncluded } : {}),
    }, { labelSource });
    if (!out.ok) {
        const first = out.issues?.[0];
        const detail = first ? ` First: row ${first.row ?? '?'}, field "${first.field ?? '?'}": ${first.message}.` : '';
        throw new DataProductError(out.code, out.message + detail,
            out.code === 'QUALITY_GATE' ? 422 : out.code === PERSONAL_DATA_PUBLIC || out.code === PACKAGE_WITHDRAWN ? 409 : 400);
    }
    emitChange('files');
    // The gate's request, or the one a confirmation the run may not give on its own files.
    const asked = await askAfterPublish(store, ctx.caller.owner, ownerGhii, def.name, out, gate, () => requesterOf(store, ctx.caller, ctx.app))
        ?? closedNodeWarnings(gate.warning);
    const outcome: RunOutcome = {
        package_id: out.descriptor.aimeat.packageId, content_hash: out.contentHash, descriptor_url: out.descriptorUrl,
        odps_url: odpsAddress(ctx.deps.config.baseUrl, ctx.caller.owner, def.name, out.contentHash),
        unchanged: out.unchanged, rows: out.resources.reduce((n, r) => n + r.rowCount, 0), resources: out.resources,
        sources: prepared.sources.map(s => ({ id: s.id, rows: s.rows.length, fetchedAt: s.fetchedAt })),
        ...(prepared.changes.length ? { shape_changes: prepared.changes } : {}),
        ...(asked.publish_request ? { publish_request: asked.publish_request } : {}),
        ...(asked.warnings?.length ? { warnings: asked.warnings } : {}),
    };
    return { outcome, shapes: prepared.shapes };
}
