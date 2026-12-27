/**
 * @file src/services/reuse/share.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Share pictures, texts, sounds and videos for others to use: a collection with a licence.
 *
 *   A COLLECTION IS A DATA PACKAGE whose one table, `works`, has a row per work: its title, media type,
 *   credit, description and the file. So a collection has versions, an audience, a withdrawal, a catalogue
 *   entry, a sale and a use count with no code of its own.
 *
 *   THE FILES ARE PART OF THE VERSION, at `datapkg/<name>/<hash>/files/<sha256>.<ext>`: they are copied
 *   when the collection is published, so a later change of the person's own file changes no published
 *   work, and what a version's folder gets (its audience, retention, purge and the labels of what it was
 *   copied from) reaches them. The version's descriptor names each one in `parameters.files`, and a file
 *   it does not name is no file of the package (services/datapackage/file-read.ts).
 *
 *   A COLLECTION NEEDS A LICENCE. Without one nobody may use a work, and a search for usable material
 *   leaves it out, so sharing one would help nobody.
 * @structure WorkInput · ShareInput · shareWorks(deps, caller, input) · worksOf(descriptor, rows)
 * @usage const out = await shareWorks(deps, caller, { name: 'winter-photos', license: 'CC-BY-4.0', works: [{ title: 'Harbour', file: 'images/harbour.png' }] });
 * @version-history
 *   v1.1.1 — 2026-12-24 — The works are read from the version the share builds on, and a version that is gone by then is a new try:
 *     a share that met another between its reads was refused with NOT_READABLE.
 *   v1.1.0 — 2026-12-24 — A name that holds something the caller may not read is refused: it was taken for a free
 *     one, and the person's own collection was replaced. Shares sent at the same moment keep each other's works and files.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { createHash } from 'node:crypto';
import type { ContentLabelTarget, StorageFileRecord } from '../../storage/interface.js';
import { authorizeRead } from '../access-guard.js';
import type { CallerContext } from '../caller-context.js';
import { readerFor } from '../classification/reader.js';
import { fileVisibilityOf } from '../datapackage-record/audience.js';
import { trustedAudienceOf, trustedPackageOf } from '../datapackage-record/audience-record.js';
import { bare, descriptorKey, packageKeyRoot, type Descriptor, type PublishInput, type TableSchema } from '../datapackage-record/contract.js';
import { askAfterPublish, datapackagePublishGate } from '../datapackage/publish-ask.js';
import { termsOfLicence, type ReuseTerms } from '../datapackage/reuse-terms.js';
import { readRows } from '../datapackage/search.js';
import { fileCopyTargets, readStoredFileShownTo, versionLabelSources, versionSourceTargets } from '../datapackage-record/source-labels.js';
import { openPackage, publishPackage, VERSION_MOVED } from '../datapackage/store.js';
import { licenseOf } from '../datapackage/version-audience.js';
import { emitChange } from '../event-bus.js';
import { requesterOf } from '../publish-requests/ask.js';
import { emitResourceListChanged, emitResourceUpdated } from '../resource-events.js';
import { writeStorageFile } from '../stored-files/write.js';
import { cut, refuse, type ReuseDeps, type ReuseRefusal, type ReuseResult } from './contract.js';
import { WORKS_RESOURCE } from './internal/find.js';

export interface WorkInput {
    title: string;
    /** The key of a file the person or this agent has stored. */
    file?: string;
    /** The text itself, for a work that is a text. */
    text?: string;
    description?: string;
    /** Who made it, in the words the credit line uses. */
    credit?: string;
}

export interface ShareInput {
    name: string;
    title?: string;
    description?: string;
    license?: string;
    attribution?: string;
    keywords?: string[];
    visibility?: string;
    works?: WorkInput[];
    /** Titles of works that leave the collection. */
    remove?: string[];
}

/** The most works in one collection: each version keeps its own copy of the files. */
export const WORKS_MAX = 100;
const EARLIER_VERSIONS = 1;

const EXTENSIONS: Record<string, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
    'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/flac': 'flac', 'audio/webm': 'weba',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'text/plain': 'txt', 'text/markdown': 'md', 'application/pdf': 'pdf',
};

const SCHEMA: TableSchema = {
    fields: [
        { name: 'title', type: 'string' }, { name: 'media_type', type: 'string' }, { name: 'file', type: 'string' },
        { name: 'bytes', type: 'integer' }, { name: 'credit', type: 'string' }, { name: 'description', type: 'string' },
    ],
} as TableSchema;

interface Row extends Record<string, unknown> { title: string; media_type: string; file: string; bytes: number; credit: string | null; description: string | null }
interface Body { data: Buffer; mime: string; provenance?: string }

/** The works of an opened collection, each with the address of its file. Null when the package is no collection. */
export async function worksOf(
    deps: ReuseDeps, ref: string, descriptorUrl: string, reader: CallerContext['auth'],
): Promise<Array<{ title: string; media_type: string; url: string; credit: string | null; description: string | null }> | null> {
    const page = await readRows(deps, ref, deps.config.nodeId, WORKS_RESOURCE, { limit: WORKS_MAX }, reader);
    if (!page || 'refused' in page) return null;
    const base = descriptorUrl.replace(/datapackage\.json$/, '');
    return (page.rows as Row[]).filter(r => /^files\/[a-f0-9]{64}\.[a-z0-9]{1,5}$/.test(String(r.file)))
        .map(r => ({ title: r.title, media_type: r.media_type, url: `${base}${r.file}`, credit: r.credit ?? null, description: r.description ?? null }));
}

/** A file this caller may open, among their own and their owner's, or null. A label that keeps the caller out does so here too. */
async function ownFile(deps: ReuseDeps, caller: CallerContext, key: string): Promise<{ holder: string; file: StorageFileRecord } | null> {
    const reader = readerFor(deps, caller.auth);
    for (const holder of new Set([caller.principal, caller.ownerGhii])) {
        const file = await readStoredFileShownTo(deps, reader, holder, key);
        if (!file) continue;
        const { allowed } = await authorizeRead(deps.storage, deps.config, {
            ownerGaii: holder, accessorGaii: caller.principal, resourceKey: `storage:${key}`, visibility: file.visibility, action: 'read',
            ...(file.groupId ? { groupId: file.groupId } : {}), ...(file.workspaceRef ? { workspaceRef: file.workspaceRef } : {}),
            accessorSub: caller.auth.sub, accessorOwner: caller.owner,
        });
        if (allowed) return { holder, file };
    }
    return null;
}

export interface Shared {
    id: string; version: string; unchanged: boolean; works: number; terms: ReuseTerms; address: string;
    /** Present when the owner has to approve making it public. */
    [extra: string]: unknown;
}

const TRIES = 8;

/**
 * Publish the collection: the works it has, without the removed ones, and the new ones. When somebody else
 * published it meanwhile, it is built again on that version, so the works of both are in it.
 */
export async function shareWorks(deps: ReuseDeps, caller: CallerContext, input: ShareInput, app?: string): Promise<ReuseResult<Shared>> {
    for (let i = 1; ; i++) {
        const out = await shareOnce(deps, caller, input, app);
        if (out.ok || out.code !== VERSION_MOVED || i === TRIES) return out;
        await new Promise<void>(resolve => { setTimeout(resolve, Math.floor(Math.random() * 40 * i)); });
    }
}

/**
 * The version a collection the caller cannot open is built on: '' when the name is free, the withdrawn one when a
 * person brings a collection back. A name that holds something else is refused, so nothing is replaced unseen.
 */
async function versionUnseen(deps: ReuseDeps, caller: CallerContext, name: string): Promise<ReuseResult<string>> {
    // A deleted package has no pointer file left, and its record still says which version it stood on.
    const { current, withdrawnAt } = (await trustedPackageOf(deps.storage, deps.config.nodeId, caller.ownerGhii, name))?.trusted
        ?? await trustedAudienceOf(deps.storage, deps.config.nodeId, caller.ownerGhii, name, undefined);
    if (!current) return { ok: true, data: '' };
    if (!withdrawnAt) {
        return refuse(409, 'NAME_TAKEN', `The name "${name}" is in use by something you may not read, so nothing was changed. Choose another name, or ask the person for "storage:read".`);
    }
    const file = await deps.storage.getStorageFile(caller.ownerGhii, descriptorKey(name, current));
    const first = file ? (JSON.parse(file.data.toString('utf8')) as Descriptor).resources[0]?.name : WORKS_RESOURCE;
    return first === WORKS_RESOURCE ? { ok: true, data: current }
        : refuse(409, 'NAME_TAKEN', `"${name}" is a withdrawn data package with tables, not a collection of works. Choose another name.`);
}

async function shareOnce(deps: ReuseDeps, caller: CallerContext, input: ShareInput, app?: string): Promise<ReuseResult<Shared>> {
    const { storage, config } = deps;
    if (!caller.has('storage:write') || !caller.has('memory:write')) return refuse(403, 'SCOPE_DENIED', 'Sharing a collection needs "storage:write" and "memory:write".');
    const name = (input.name ?? '').trim();
    if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/.test(name)) return refuse(400, 'INVALID_INPUT', 'name is 2 to 64 lowercase letters, digits and dashes, e.g. "winter-photos".');
    const ref = `pkg:${caller.owner}/${name}`;
    const before = await openPackage(deps, ref, config.nodeId, caller.auth);
    if (before && before.descriptor.resources[0]?.name !== WORKS_RESOURCE) return refuse(409, 'NAME_TAKEN', `${ref} is a data package with tables, not a collection of works. Choose another name.`);
    const unseen = before ? null : await versionUnseen(deps, caller, name);
    if (unseen && !unseen.ok) return unseen;
    const builtOn = before ? before.descriptor.aimeat.contentHash : unseen!.data;

    const license = input.license?.trim() || (before && licenseOf(before.descriptor));
    if (!license) return refuse(400, 'LICENCE_REQUIRED', 'Say which licence the works have, e.g. CC-BY-4.0 (use freely, credit the maker), CC-BY-NC-4.0 (no commercial use) or CC0-1.0 (no conditions). Without one nobody may use them.');

    // The works that stay, with their bytes from the version that is there.
    const files = new Map<string, Body>();
    const rows = new Map<string, Row>();
    const labels: ContentLabelTarget[] = [];
    if (before) {
        // The rows and the files of one version: the newest one may be another by now, and the one read here removed.
        const unreadable = async (message: string): Promise<ReuseRefusal> => {
            const now = (await trustedPackageOf(storage, config.nodeId, caller.ownerGhii, name))?.trusted.current;
            return now === builtOn ? refuse(409, 'NOT_READABLE', message)
                : refuse(409, VERSION_MOVED, 'The collection got new versions while this share was made, so nothing was changed. Send it again.');
        };
        const kept = await readRows(deps, `${ref}@${builtOn}`, config.nodeId, WORKS_RESOURCE, { limit: WORKS_MAX }, caller.auth);
        if (!kept || 'refused' in kept) return unreadable('The works that are in the collection now cannot be read, so nothing was changed.');
        const hash = bare(before.descriptor.aimeat.contentHash);
        labels.push(...await versionLabelSources(storage, caller.ownerGhii, name, before.descriptor.aimeat.contentHash));
        const gone = new Set((input.remove ?? []).map(t => t.trim()));
        for (const r of kept.rows as Row[]) {
            if (gone.has(r.title)) continue;
            const file = await storage.getStorageFile(caller.ownerGhii, `${packageKeyRoot(name)}/${hash}/${r.file}`);
            if (!file) return unreadable(`The file of "${r.title}" is missing from the collection, so nothing was changed. Remove that work, or send it again.`);
            rows.set(r.title, { title: r.title, media_type: r.media_type, file: r.file, bytes: Number(r.bytes), credit: r.credit ?? null, description: r.description ?? null });
            files.set(r.file, { data: file.data, mime: file.mimeType, ...(file.aiProvenanceId ? { provenance: file.aiProvenanceId } : {}) });
        }
    }

    for (const w of input.works ?? []) {
        const title = cut((w.title ?? '').trim(), 300);
        if (!title) return refuse(400, 'INVALID_INPUT', 'Each work needs a title.');
        let body: Body;
        if (w.text?.trim()) body = { data: Buffer.from(w.text, 'utf8'), mime: 'text/markdown' };
        else {
            const own = w.file ? await ownFile(deps, caller, w.file) : null;
            if (!own) return refuse(404, 'FILE_NOT_FOUND', `"${title}" needs text, or file: the key of a file you have stored (aimeat_storage_upload). ${w.file ? `There is no file "${w.file}" that you can open.` : ''}`.trim());
            const mime = own.file.mimeType.split(';')[0]!.trim().toLowerCase();
            body = { data: own.file.data, mime, ...(own.file.aiProvenanceId ? { provenance: own.file.aiProvenanceId } : {}) };
            labels.push(...await fileCopyTargets(storage, own.holder, w.file!, own.file.workspaceRef));
        }
        const ext = EXTENSIONS[body.mime];
        if (!ext) return refuse(400, 'KIND_NOT_SHARED', `"${title}" is ${body.mime}. A collection holds pictures, sounds, videos, texts and PDF files. Publish a table with aimeat_datapackage_publish.`);
        const file = `files/${createHash('sha256').update(body.data).digest('hex')}.${ext}`;
        files.set(file, body);
        rows.set(title, { title, media_type: body.mime, file, bytes: body.data.length, credit: w.credit?.trim() ? cut(w.credit.trim(), 300) : null, description: w.description?.trim() ? cut(w.description.trim(), 1000) : null });
    }
    if (!rows.size) return refuse(400, 'NO_WORKS', 'The collection would have no works. Send works, or withdraw the collection with aimeat_datapackage_withdraw.');
    if (rows.size > WORKS_MAX) return refuse(400, 'TOO_MANY_WORKS', `The collection would have ${rows.size} works, and the most is ${WORKS_MAX}. Make another collection.`);

    // Named, else the audience the service recorded for the collection, else the node's own starting level.
    const audience = input.visibility ?? (before ? (await trustedAudienceOf(storage, config.nodeId, caller.ownerGhii, name, before.latest)).visibility : undefined);
    const gate = await datapackagePublishGate(deps, caller, app, caller.ownerGhii, name, audience);
    if (gate.kind === 'refused') return refuse(gate.status, gate.code, gate.message);
    const list = [...rows.values()];
    const named = [...new Set(list.map(r => r.file))].sort();
    const d = before?.descriptor;
    const changes = [input.works?.length ? `added ${input.works.map(w => w.title).join(', ')}` : '', input.remove?.length ? `removed ${input.remove.join(', ')}` : ''].filter(Boolean).join('; ') || 'the description or the terms changed';
    const publish: PublishInput = {
        name, changes: cut(changes, 500), resources: [{ name: WORKS_RESOURCE, rows: list, schema: SCHEMA, title: 'Works' }],
        title: input.title?.trim() || d?.title || name, ...(input.description?.trim() || d?.description ? { description: input.description?.trim() || d!.description! } : {}),
        ...(input.keywords ?? d?.keywords ? { keywords: input.keywords ?? d!.keywords! } : {}),
        parameters: { files: named }, retentionPolicy: { keep: EARLIER_VERSIONS, unit: 'versions' },
        provenance: { license, ...(input.attribution?.trim() || d?.aimeat.attribution ? { attribution: input.attribution?.trim() || d!.aimeat.attribution! } : {}) },
        ...(gate.visibility !== undefined ? { visibility: gate.visibility } : {}),
    };
    const producedBy = { gaii: caller.principal, kind: caller.kind === 'agent' ? 'agent' as const : 'manual' as const };
    const problem = (o: { code: string; message: string; issues: unknown[] }) => refuse(o.code === VERSION_MOVED ? 409 : 400, o.code, o.message, { issues: o.issues.slice(0, 20) });
    // The dry run gives the version's address and every refusal, before a file is stored.
    const dry = await publishPackage(deps, caller.ownerGhii, publish, producedBy, { dryRun: true });
    if (!dry.ok) return problem(dry);

    const root = `${packageKeyRoot(name)}/${bare(dry.contentHash)}/`;
    const versionThere = async () => !!(await storage.getStorageFileMeta(caller.ownerGhii, descriptorKey(name, dry.contentHash)));
    const writer = { storage, config, emitResourceUpdated, emitResourceListChanged };
    const wrote: string[] = [];
    /** Store the files of this version that are not there. */
    const putFiles = async (): Promise<ReuseResult<null>> => {
        for (const file of named) {
            const key = `${root}${file}`;
            if (await storage.getStorageFileMeta(caller.ownerGhii, key)) continue;
            const body = files.get(file)!;
            const stored = await writeStorageFile(writer, caller.ownerGhii, {
                key, data: body.data, mimeType: body.mime, visibility: fileVisibilityOf(gate.visibility ?? 'private'), ...(body.provenance ? { aiProvenanceId: body.provenance } : {}),
            });
            if (!stored.ok) return refuse(stored.status, stored.code, stored.message);
            wrote.push(key);
        }
        return { ok: true, data: null };
    };
    // The address comes from the contents, so the same share sent twice has the same files. A refused one takes its files
    // away only while no version has them. It looks again after that, and the one that published looks after its
    // descriptor is stored, so in either order one of the two puts back what is missing.
    const undo = async () => {
        if (await versionThere()) return;
        for (const key of wrote) await storage.deleteStorageFile(caller.ownerGhii, key);
        if (await versionThere()) await putFiles();
    };
    const put = await putFiles();
    if (!put.ok) { await undo(); return put; }
    const out = await publishPackage(deps, caller.ownerGhii, publish, producedBy, { labelSource: await versionSourceTargets(deps, labels), expectCurrent: builtOn });
    if (!out.ok) { await undo(); return problem(out); }
    const whole = await putFiles();
    if (!whole.ok) return whole;
    emitChange('files');
    const asked = await askAfterPublish(deps, caller.owner, caller.ownerGhii, name, out, gate, () => requesterOf(deps, caller));
    return { ok: true, data: { id: ref, version: out.contentHash, unchanged: out.unchanged, works: list.length, terms: termsOfLicence(license), address: out.descriptorUrl, ...(asked ?? {}) } };
}
