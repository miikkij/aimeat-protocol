/**
 * @file src/services/datapackage/ext-capability.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.datapackage` — the data-package contract as a HOST capability, because a
 *   sandboxed extension cannot load a shared library and the deterministic producers live there.
 *
 *   WHY A HOST CAPABILITY AND NOT A LIBRARY. Extension actions run in QuickJS with no module
 *   loader: the guest sees `ctx` and nothing else, and `ctx.fetch` answers with `text`, so even
 *   pulling the library over HTTP and eval'ing it is not a road. That was the open question in the
 *   spec, and this is the decided answer — the library's WORK (schema inference, validation, the
 *   content hash, canonical CSV, the storage writes, the catalogue entry) happens on the host, and
 *   the guest calls it. The browser binding and the MCP tools reach the SAME functions in
 *   ./store.js, so a package built by an extension, an app and an agent is byte-identical.
 *
 *   PUBLISH THROWS WHEN THE GATE REFUSES. It does not return `{ ok: false }`, and that is not an
 *   ergonomic preference: the scheduler and the workflow engine both record a normal return as a
 *   successful run, so a producer whose data failed validation would show green having published
 *   nothing. A throw is the only shape that reaches the owner on every road. `validate()` is the
 *   separate, non-throwing call for a producer that wants to look before it leaps.
 *
 *   THE SIZE CEILING IS THE BRIDGE, not the file limit. Rows cross as one JSON string through
 *   `vm.getString`, inside a sandbox whose memory ceiling is tens of megabytes, so the payload is
 *   capped at the same 8 MB as `ctx.files` — one number for "what may cross in one call", refused
 *   with a message naming the alternative rather than left to exhaust the VM.
 *
 *   THE PUBLISH GATE IS ASKED HERE TOO. A publish that raises the package to public asks the node's
 *   publish gate about the principals behind the run (`publishers`, services/publish-requests/actors.ts), as
 *   POST /v1/datapackages asks about its caller. One the owner is asked about gets the version
 *   published at the level the package had and a request filed, returned as `publishRequest`.
 *
 *   AND SO ARE THE WORDS. publish() and fail() write in the owner's storage, so a caller that does not
 *   hold storage:write and memory:write, the words POST /v1/datapackages asks, is refused with
 *   SCOPE_DENIED (`publishScopeAsk`, ../extension/internal/caller-scope-ask.ts) before anything is stored.
 *
 *   THE VERSION KEEPS THE LABELS OF WHAT THE RUN READ. The rows cross by value, so the node cannot
 *   tell which read they came from; the run's label trail (./label-trail.ts) is recorded as the
 *   version's label source, as a data product records its sources' (./source-labels.ts).
 *
 *   WHO open() AND rows() READ AS. The ruling of 2026-10-20 (secaudit 2026-10 v41) had every attended
 *   run read as the owner in person, whoever wrote the extension. That ruling still holds for the
 *   caller's own extension (the one its own account installed, `installedBy`): the owner's agents and
 *   apps act for the owner, so their extension reads every package of the owner, as before. It no
 *   longer holds for an extension of another account: such code reads the caller's packages only as
 *   the caller's own credential may, with the scopes that credential holds (callerPackageReader), so
 *   an agent without storage:read cannot hand the owner's private packages to another account's code
 *   by calling it. Changed by the owner's decision (Jouni, 2026-12-14). Since 2026-12-25 the caller's own
 *   extension reads as the owner only for the owner in person, the owner's agents and an app the owner's
 *   account published: an app of another account and an ecosystem app read there too with the scopes
 *   their own grant holds, as ctx.files.read does (Jouni, 2026-12-25; callsOwnCode in
 *   ../extension/internal/caller-scope-ask.ts). An unattended run calls only its owner's own extension
 *   (services/extension/system-run.ts), so it is not affected.
 * @structure makeExtensionDataPackage — the ctx.datapackage factory · callerPackageReader — whose rights
 *   an attended run reads with
 * @usage
 *   const datapackage = makeExtensionDataPackage({ storage, config, ownerGhii, producedBy, publishers,
 *     ...callerPackageReader(ext.installedBy, caller, callsOwnCode(ext.installedBy, caller, app)) });
 *   const ctx = buildExtensionCtx({ …, datapackage });
 * @version-history
 *   2026-12-30 — validate() names what is wrong with a schema without columns (table.ts schemaProblem).
 *   2026-12-25 — callerPackageReader: another account's app and an ecosystem app read the owner's packages
 *     through the owner's own extension with the scopes of their own grant.
 *   2026-12-25 — `publishScopeAsk`: publish() and fail() are refused with SCOPE_DENIED when the caller does
 *     not hold the words POST /v1/datapackages asks.
 *   2026-12-23 — rows() searches (from, to, filter, orderby; ./search.ts) and throws on an option it does not know.
 *   v1.7.0 -- 2026-12-22 -- `reads`: open() and rows() record the audience of the version they read in the
 *     run's read trail, which caps a data product built from the run's answer. An earlier version is
 *     recorded at its own audience and the package's, so the narrower of the two caps the product.
 *   v1.6.0 -- 2026-12-15 -- publish() with confirmPersonalPublic for a package an app's data map marks
 *     personal returns `publishRequest` and stores the version below public: an extension cannot give
 *     the owner's confirmation on its own (F-13af3a5d43, the developer's decision of 2026-12-15).
 *   v1.5.0 -- 2026-12-14 -- callerPackageReader: an extension of another account reads the caller's
 *     packages with the caller's own credential and scopes, not as the owner in person; the caller's
 *     own extension reads as before (the owner's decision of 2026-12-14, replacing the 2026-10-20
 *     ruling for another account's code).
 *   v1.4.1 -- 2026-11-15 -- The payload-size error says "a code path", not "a road".
 *   v1.4.0 -- 2026-11-08 -- `trail`: publish() records the labels of what the run read through ctx as
 *     the version's label source, so a reader those labels keep out reads no row of it; rows() adds the
 *     version it read (secaudit2026nov08b round 15,
 *     datapackage/ext-capability:publish-drops-label-source-of-run-reads).
 *   v1.3.0 -- 2026-10-22 -- `reader` and `narrowedNote`: an unattended run the owner set to read as
 *     its installer opens and reads packages as that principal, and a package the owner in person
 *     could open but the narrowed principal may not is refused with the note, as ctx.files refuses a
 *     file. Without `reader` nothing changes (secaudit 2026-10, v74).
 *   v1.2.0 -- 2026-10-22 -- publish() asks the node's publish gate about `publishers` before a raise to
 *     public, publishes at the kept level on an ask and returns `publishRequest` (secaudit 2026-10, v68).
 *     An agent without publish:public published public through an extension it installed, or through
 *     its unattended schedule, with no request to the owner.
 *   v1.1.1 -- 2026-10-20 -- open and rows read as the owner in person (ownerAuthOf names the role), so
 *     the store's storage:read rule for the owner's other principals does not apply to an extension
 *     run, attended or unattended (secaudit 2026-10 v41, standing rulings 1 and 5).
 *   v1.1.0 -- 2026-10-17 -- open and rows read as the owner, so a package published members,
 *     organism:<id> or private is read on its audience (plan doc-mvcn6c7e4e5q, V3.8).
 *   v1.0.0 -- 2026-08-15 -- Initial (TARGET-063 vaihe 1, A4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PublishInput, TableSchema } from '../datapackage-record/contract.js';
import { inferSchema, schemaProblem, validateRows, type ValidationIssue } from './table.js';
import { openPackage, parseRef, publishPackage, recordFailure, type OpenedPackage, type ProducedBy } from './store.js';
import { readRows, unknownSearchOptions, type RowSearch } from './search.js';
import { trustedPackageOf } from '../datapackage-record/audience-record.js';
import { versionAudienceOf } from './odps-read.js';
import { readPointer } from './version-audience.js';
import type { ReadTrail } from './read-trail.js';
import { packageCopyTargets, versionSourceTargets } from '../datapackage-record/source-labels.js';
import type { LabelTrail } from './label-trail.js';
import { ownerAuthOf, type DatapackageReader } from '../datapackage-record/audience.js';
import { datapackageGateOf, askAfterPublish } from './publish-ask.js';
import { requesterOf } from '../publish-requests/ask.js';
import type { PublishRequester } from '../publish-requests/store.js';
import { askActors, type PublishActor } from '../publish-requests/actors.js';
import { localAccountName } from '../../utils/gaii.js';

/** What may cross the sandbox bridge in one call, as serialised JSON. Same number as ctx.files. */
export const MAX_DATAPACKAGE_PAYLOAD_BYTES = 8 * 1024 * 1024;

export interface ExtensionDataPackage {
    publish(input: PublishInput): Promise<{
        packageId: string; contentHash: string; descriptorUrl: string; unchanged: boolean;
        resources: Array<{ name: string; url: string; rowCount: number; bytes: number }>;
        /** Set when making it public waits for the owner: the version is published at the level the package had. */
        publishRequest?: unknown;
        warnings?: Array<{ code: string; message: string }>;
    }>;
    validate(resources: Array<{ name: string; rows: Array<Record<string, unknown>>; schema: 'infer' | TableSchema }>):
        Promise<{ ok: boolean; issues: ValidationIssue[]; schemas: Record<string, TableSchema> }>;
    inferSchema(rows: Array<Record<string, unknown>>): Promise<TableSchema>;
    open(ref: string): Promise<unknown | null>;
    rows(ref: string, resource: string, opts?: RowSearch):
        Promise<{ rows: Array<Record<string, unknown>>; total: number; schema: TableSchema } | null>;
    fail(name: string, message: string): Promise<void>;
}

/** The calling principal of an attended run, as services/extension/invoke.ts holds it. */
export interface PackageReadCaller {
    /** The resolved principal (the owner's GHII for the owner in person and an app grant, else the agent's GAII). */
    gaii: string;
    /** The bare account name the principal acts for. */
    owner: string;
    roles: readonly string[];
    /** The scopes the calling credential holds: what the caller lets the code it calls do. */
    scopes: readonly string[];
}

/**
 * Whose rights ctx.datapackage reads with on an attended run (see the file header). `ownCode` (the
 * caller's own extension called by the owner or a program of the owner's own; callsOwnCode): nothing, so
 * open() and rows() read as the owner in person. Any other run: the caller's own credential, its
 * principal, roles and scopes, the reader the REST routes take for the same token, with the note the
 * refusal carries so the person knows what to change.
 */
export function callerPackageReader(
    extensionOwner: string, caller: PackageReadCaller, ownCode: boolean,
): { reader?: DatapackageReader; narrowedNote?: string } {
    if (ownCode) return {};
    return {
        reader: { sub: caller.gaii, owner: caller.owner, roles: [...caller.roles], scopes: [...caller.scopes] },
        narrowedNote: extensionOwner === caller.owner
            ? 'The app that called this extension is not your own, so the extension reads your data packages only as that app may: '
                + 'a private package needs the storage:read permission. The app asks for it when its author adds storage:read to its permissions.'
            : `This extension belongs to another account (${extensionOwner}), so it reads your data packages only as the `
            + 'agent or app that called it may: a private package needs the storage:read permission on that agent or app. '
            + 'Give it that permission in Settings & Controls > Agents (an app: its permissions on the app\'s page), '
            + 'or call the extension signed in yourself.',
    };
}

/** Refuse an oversized payload at the boundary, naming what to do instead. */
function guardSize(what: string, value: unknown): void {
    const bytes = Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
    if (bytes > MAX_DATAPACKAGE_PAYLOAD_BYTES) {
        throw new Error(
            `${what} is ${Math.round(bytes / 1024)} kB, over the ${MAX_DATAPACKAGE_PAYLOAD_BYTES / 1024 / 1024} MB sandbox `
            + 'bridge limit. Publish the table in periods (one package version per window) rather than one '
            + 'unbounded version, or produce it from a code path with no sandbox between it and the data.');
    }
}

export function makeExtensionDataPackage(deps: {
    config: AimeatConfig;
    storage: Storage;
    /**
     * WHOSE package this is. Always the owner's GHII, on every road — never the agent GAII and never
     * `scheduler@node`. A package produced from the app, on a clock, by a workflow step or by an
     * agent must land at ONE permanent address, or the producer is not interchangeable.
     */
    ownerGhii: string;
    /** Who actually produced it, for the provenance block. The exact principal, not the owner. */
    producedBy: ProducedBy;
    /**
     * The principals the node's publish gate is asked about before a publish raises the package to
     * public (services/publish-requests/actors.ts): the caller of an attended action, the installer of an
     * unattended one, and a workflow run's principal. Absent asks nothing, as before.
     */
    publishers?: readonly PublishActor[];
    /**
     * Who open() and rows() read AS, when narrower than the owner in person: an unattended run the
     * owner set to read as the principal that wrote the code (extension-system-run.ts), or an
     * attended run of another account's extension, which reads as its caller (callerPackageReader).
     * Absent, they read as the owner in person, as they always have. Writes never use it.
     */
    reader?: DatapackageReader;
    /** Said in the refusal when `reader` is what kept a package out, so the owner can change it. */
    narrowedNote?: string;
    /**
     * The run's label trail (./label-trail.ts): what the run read through ctx, recorded as the label
     * source of every version publish() makes. rows() adds the version it read. Absent records nothing.
     */
    trail?: LabelTrail;
    /** The run's read trail (../extension/read-trail.ts): the audience of each package open() and rows() read. */
    reads?: ReadTrail;
    /** Set when the caller lacks the words of POST /v1/datapackages: publish() and fail() are refused with it, as `SCOPE_DENIED: <text>`. */
    publishScopeAsk?: string;
}): ExtensionDataPackage {
    const { config, storage, ownerGhii, producedBy } = deps;
    const store = { storage, config };
    const readAs = deps.reader ?? ownerAuthOf(ownerGhii);
    /**
     * After a narrowed read found nothing: when the owner in person would have opened the same
     * package, the narrowing kept it out, and the run is told so with the owner's way to change it
     * (ctx.files throws the same way). A package nobody here may read stays an ordinary null.
     */
    const refuseIfNarrowed = async (ref: string): Promise<void> => {
        if (!deps.reader) return;
        if (!(await openPackage(store, ref, config.nodeId, ownerAuthOf(ownerGhii)))) return;
        throw new Error(`Access denied for data package "${ref}".${deps.narrowedNote ? ` ${deps.narrowedNote}` : ''}`);
    };
    /**
     * Who may read the version the run read: anyone, when it opens to anyone; else whoever both the
     * package and that version admit. An earlier version keeps an audience of its own (./audience.ts
     * versionOpenTo), so a private one stays private after the package opened to members.
     */
    const noteRead = async (ref: string, opened: OpenedPackage): Promise<void> => {
        const parsed = parseRef(ref, config.nodeId);
        if (!deps.reads || !parsed) return;
        if (opened.openToAnyone) { deps.reads.stored('public', ref); return; }
        const { ownerGhii: holder, name } = parsed;
        const pkg = (await trustedPackageOf(storage, config.nodeId, holder, name))?.trusted.visibility ?? 'private';
        const version = await versionAudienceOf(store, holder, name, opened.descriptor.aimeat.contentHash, opened.latest ?? await readPointer(store, holder, name));
        for (const level of new Set([pkg, version])) deps.reads.stored(level, ref);
    };

    const refuseWithoutWords = (): void => {
        if (deps.publishScopeAsk) throw new Error(`SCOPE_DENIED: ${deps.publishScopeAsk}`);
    };

    return {
        async publish(input) {
            refuseWithoutWords();
            guardSize('the package payload', input);
            // The publish gate, as POST /v1/datapackages asks it (./publish-ask.ts): a raise to public
            // by a principal the owner is asked about publishes at the level the package had (a first
            // version private) and files the request after. A refusal (nobody on this node to ask)
            // throws, as every other refusal here does.
            const gate = deps.publishers
                ? await datapackageGateOf(store, () => askActors(store, deps.publishers!), ownerGhii, String(input?.name ?? ''),
                    input?.visibility !== undefined ? String(input.visibility) : undefined)
                : null;
            if (gate?.kind === 'refused') throw new Error(`${gate.code}: ${gate.message}`);
            const level = gate?.kind === 'go' ? gate.visibility : undefined;
            // The version keeps the labels of what this run read (./label-trail.ts, ./source-labels.ts).
            // A run that read nothing labelled records nothing, as before.
            const labelSource = deps.trail ? await versionSourceTargets(store, deps.trail.targets()) : null;
            const out = await publishPackage(store, ownerGhii, level !== undefined ? { ...input, visibility: level } : input, producedBy,
                labelSource ? { labelSource } : {});
            if (!out.ok) {
                // THROW, do not return a verdict. See the file header: an unattended road records a
                // normal return as success, so a returned refusal is a green run that published
                // nothing. The first coordinates travel in the message because a producer reading a
                // log needs the row and the column, not a count.
                const head = out.issues.slice(0, 5)
                    .map(i => `${i.resource} row ${i.row}, ${i.field}: ${i.message}`)
                    .join('; ');
                throw new Error(`${out.code}: ${out.message}${head ? ` — ${head}` : ''}`);
            }
            // Published at the level the package had, and making it public waits for the owner: a
            // return, not a throw, because the version did land. `publishRequest` says what to tell them.
            // Or the extension confirmed a public package from personal data on its own, which is not the
            // owner's confirmation: the version landed below public and one request asks the owner
            // (./personal-guard.ts, F-13af3a5d43). The one who asks is the principal behind the run.
            const personalRequester = (): PublishRequester => {
                const actor = deps.publishers?.[0];
                if (!actor) {
                    return producedBy.gaii.includes('#')
                        ? { principal: producedBy.gaii, kind: 'agent', sub: producedBy.gaii }
                        : { principal: ownerGhii, kind: 'person', sub: localAccountName(ownerGhii) };
                }
                const r = requesterOf(store, actor.caller, actor.app);
                return actor.requesterPrincipal ? { ...r, principal: actor.requesterPrincipal } : r;
            };
            const asked = await askAfterPublish(store, localAccountName(ownerGhii), ownerGhii, input.name, out,
                gate?.kind === 'go' ? gate : null, personalRequester);
            return {
                packageId: out.descriptor.aimeat.packageId,
                contentHash: out.contentHash,
                descriptorUrl: out.descriptorUrl,
                unchanged: out.unchanged,
                resources: out.resources,
                ...(asked?.publish_request ? { publishRequest: asked.publish_request } : {}),
                ...(asked?.warnings ? { warnings: asked.warnings } : {}),
                ...(gate?.kind === 'go' && gate.warning ? { warnings: [gate.warning] } : {}),
            };
        },

        async validate(resources) {
            guardSize('the resources to validate', resources);
            const issues: ValidationIssue[] = [];
            const schemas: Record<string, TableSchema> = {};
            for (const r of Array.isArray(resources) ? resources : []) {
                const schema = r.schema === 'infer' ? inferSchema(r.rows ?? []) : (r.schema as TableSchema);
                const unusable = schemaProblem(r.name, schema);
                if (unusable) throw new Error(`INVALID_INPUT: ${unusable}`);
                schemas[r.name] = schema;
                issues.push(...validateRows(r.name, r.rows ?? [], schema));
            }
            return { ok: issues.length === 0, issues, schemas };
        },

        async inferSchema(rows) {
            guardSize('the rows to infer from', rows);
            // A PROPOSAL. It is returned so the producer can look at it, adjust it and declare it;
            // publishing with `schema: 'infer'` records `schemaSource: 'inferred'` in the descriptor
            // so a consumer can see that nobody confirmed the types.
            return inferSchema(Array.isArray(rows) ? rows : []);
        },

        async open(ref) {
            // The caller's own extension reads as its owner: their own packages, public ones, and those
            // whose audience admits the owner (./audience.ts). A run the owner narrowed, and an
            // extension of another account (callerPackageReader), read as `reader`.
            const opened = await openPackage(store, String(ref || ''), config.nodeId, readAs);
            if (!opened) await refuseIfNarrowed(String(ref || ''));
            else await noteRead(String(ref || ''), opened);
            return opened ? { ...opened.descriptor, descriptorUrl: opened.descriptorUrl } : null;
        },

        async rows(ref, resource, opts) {
            const unknown = unknownSearchOptions(Object.keys(opts ?? {}));
            if (unknown) throw new Error(`INVALID_INPUT: ${unknown}`);
            const out = await readRows(store, String(ref || ''), config.nodeId, String(resource || ''), opts ?? {}, readAs);
            if (out && 'refused' in out) throw new Error(`INVALID_INPUT: ${out.refused}`);
            if (!out) await refuseIfNarrowed(String(ref || ''));
            // The version read and its file join the run's label trail, and its audience the read trail.
            if (out && (deps.trail || deps.reads)) {
                const parsed = parseRef(String(ref || ''), config.nodeId);
                const opened = parsed ? await openPackage(store, String(ref || ''), config.nodeId, readAs) : null;
                // Withdrawn or narrowed between the two reads: the rows are out, so they count as private.
                if (opened) await noteRead(String(ref || ''), opened);
                else deps.reads?.stored('private', String(ref || ''));
                if (deps.trail && parsed && opened) {
                    await deps.trail.add(await packageCopyTargets(storage, parsed.ownerGhii, parsed.name, opened.descriptor.aimeat.contentHash, String(resource || '')));
                }
            }
            return out;
        },

        async fail(name, message) {
            refuseWithoutWords();
            // The producer saying so itself, for the case it can detect and the road cannot: an
            // upstream that answered with an empty body, a source that returned yesterday's file.
            // The run should ALSO throw; this is what leaves the reason on the package.
            await recordFailure(store, ownerGhii, String(name || ''), String(message || 'the run failed'));
        },
    };
}
