/**
 * @file src/services/app/template-proposals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent-proposed app templates — after building/publishing an app, an agent
 *   records what generalizes so the owner's NEXT build starts from it (fork the source app or
 *   scaffold from the reuse notes). Mirrors the skills-registry substrate 1:1: one manifest
 *   memory record per proposal at `template.catalog.{id}.manifest` under the owner's GHII,
 *   visibility `private` in v1 (sharing/selling later = a visibility flip, no migration).
 *   The tier/packs/composes fields reuse the curated AppTemplate vocabulary so promotion into
 *   src/data/app-templates.ts is a copy, not a mapping. Model attribution is MANDATORY and
 *   indicative. Read by the appdev overview and the `templates` discovery source.
 * @structure TemplateProposalManifest; readTemplateProposal(); proposeTemplate/setTemplateRecipe/
 *   listTemplateProposals/getTemplateProposal/deleteTemplateProposal; templateProposalKey()
 * @usage import { proposeTemplate, listTemplateProposals } from './template-proposals.js';
 * @version-history
 *   2026-12-30 — readTemplateProposal is the one reader of a stored proposal, each field in its own type
 *     and size (security review portion 98).
 *   2026-12-22 — A proposal takes its room before it is stored (services/quota/room.ts), and the session
 *     that asks is named: the account holder in person makes room in the bin with it.
 *   v1.2.0 — 2026-11-27 — A template carries an optional `recipe` (models/template-recipe.ts): an upsert
 *     with one replaces it, an upsert without one keeps the stored one, and setTemplateRecipe() replaces
 *     or removes it alone, on the record's version and under the same memory ceilings
 *     (wish-omistaja-tekee-omia-sovelluspohjia-ja-aloittaa-seuraavan-app).
 *   v1.1.1 — 2026-11-20 — `derived_from.filename` takes the app named without `.html` (services/app-record/app-ref.ts).
 *   v1.1.0 — 2026-11-19 — `tier` is optional: the retired Classic track's T1/T2/T3, kept on older
 *     proposals and tagged only when given. Atelier has no tiers.
 *   v1.0.0 — 2026-07-19 — initial (AppDev KB Phase 6).
 *   v1.0.1 — 2026-09-26 — The caller's account comes from localAccountOf, so a visitor from another
 *     node has none here and never reaches the local namesake's proposals (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-10-06 — proposeTemplate answers to the memory ceilings (memory-ceilings.ts) before it
 *     writes, and a refusal carries its status and code (secaudit 2026-10 last items, F3).
 *   v1.1.1 — 2026-10-19 — proposeTemplate writes on the version that was read (record-cas.ts
 *     updateMemoryRecord) and builds the proposal again on a fresh read after a conflict, so the
 *     proofs it carries over are the stored ones (check:atomic-writes).
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { isGEAI, localAccountOf } from '../../utils/gaii.js';
import { memoryCeilings } from '../memory/ceilings.js';
import { memoryRoom, reserveRoom, type RoomWriter } from '../quota/room.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { isValidContributionProof, type ContributionProof } from '../../models/contribution-proof.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { cutText, dateValue, listValue, objectValue, oneOfValue, textList, textValue, wholeValue } from '../../utils/stored-value.js';
import { resolveAppFilename } from '../app-record/app-ref.js';
import { TemplateRecipeSchema, type TemplateRecipe } from '../../models/template-recipe.js';

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface TemplateProposalManifest {
    id: string;
    title: string;
    description: string;
    /** The app this template was distilled from. */
    derivedFrom: { owner: string; filename: string; version: number; node: string };
    /**
     * The retired Classic track's tier. Kept on proposals written before 2026-11-19 and still
     * accepted, but no longer asked for: Atelier has no tiers (atelier-platform.ts).
     */
    tier?: 'T1' | 'T2' | 'T3';
    tags: string[];
    /** What generalizes: the parts a next build should copy/keep, in plain prose. */
    reuseNotes: string;
    /** How the next build should start from this. */
    startMode: 'fork' | 'scaffold' | 'either';
    startModeRationale?: string;
    /** The model that built the source app. MANDATORY, self-reported, indicative. */
    model: string;
    /** Per-model observations (which models handle this template well/badly). */
    modelNotes?: Array<{ model: string; notes: string; evidence?: string }>;
    /** Self-reported acceleration proofs (Phase 8 attaches these). */
    proofs?: ContributionProof[];
    /** Library packs the template relies on (pack registry ids). */
    packs?: string[];
    /** Component template ids this composes (curated registry vocabulary). */
    composes?: string[];
    /** What the next build starts from, as structured fields (models/template-recipe.ts). */
    recipe?: TemplateRecipe;
    proposedBy: string;
    createdAt: string;
    updatedAt: string;
}

export const templateProposalKey = (id: string): string => `template.catalog.${id}.manifest`;
export const TEMPLATE_PROPOSAL_KEY_RE = /^template\.catalog\.([a-z0-9]+(?:-[a-z0-9]+)*)\.manifest$/;

/** The most entries read of one list. A proposal through the tool has at most 20 in any of them. */
const LIST_MAX = 100;
/** The most proofs read: more than a record of the largest size holds. */
const PROOFS_MAX = 20_000;

/** A stored recipe with the fields a newer version added, or none when a known field has another type. */
const StoredRecipe = TemplateRecipeSchema.loose();

/**
 * What a stored record says as a template proposal, or null when its value is no object. The one reader
 * of these records: they are ordinary memory records, so a client can write one without proposeTemplate,
 * and the directory reads those of every account.
 *
 * Each known field is taken in its own type and size. A required one that does not fit reads as empty,
 * an optional one as absent, and a field this version does not know is kept. The id is the key's.
 */
export function readTemplateProposal(record: Pick<MemoryRecord, 'key' | 'value' | 'createdAt' | 'updatedAt'>): TemplateProposalManifest | null {
    const v = objectValue(record.value);
    if (!v) return null;
    const from = objectValue(v.derivedFrom);
    const recipe = v.recipe === undefined ? undefined : StoredRecipe.safeParse(v.recipe).data as TemplateRecipe | undefined;
    const words = (raw: unknown): string[] | undefined => textList(raw, LIST_MAX, INPUT_LIMITS.name);
    const out: Record<string, unknown> = {
        ...v,
        id: record.key.replace(/^template\.catalog\./, '').replace(/\.manifest$/, ''),
        title: cutText(v.title, INPUT_LIMITS.title) ?? '',
        description: cutText(v.description, INPUT_LIMITS.description) ?? '',
        derivedFrom: {
            owner: textValue(from?.owner, INPUT_LIMITS.id) ?? '',
            filename: textValue(from?.filename, INPUT_LIMITS.id) ?? '',
            version: wholeValue(from?.version) ?? 0,
            node: textValue(from?.node, INPUT_LIMITS.id) ?? '',
        },
        tier: oneOfValue(v.tier, ['T1', 'T2', 'T3']),
        tags: words(v.tags) ?? [],
        reuseNotes: cutText(v.reuseNotes, INPUT_LIMITS.text) ?? '',
        startMode: oneOfValue(v.startMode, ['fork', 'scaffold', 'either']) ?? 'either',
        startModeRationale: cutText(v.startModeRationale, INPUT_LIMITS.description),
        model: textValue(v.model, INPUT_LIMITS.name) ?? '',
        modelNotes: listValue(v.modelNotes, LIST_MAX, storedModelNote),
        proofs: listValue(v.proofs, PROOFS_MAX, p => (isValidContributionProof(p) ? p : undefined)),
        packs: words(v.packs),
        composes: words(v.composes),
        recipe,
        proposedBy: textValue(v.proposedBy, INPUT_LIMITS.id) ?? '',
        createdAt: dateValue(v.createdAt) ?? record.createdAt,
        updatedAt: dateValue(v.updatedAt) ?? record.updatedAt,
    };
    for (const [field, value] of Object.entries(out)) if (value === undefined) delete out[field];
    return out as unknown as TemplateProposalManifest;
}

function storedModelNote(raw: unknown): { model: string; notes: string; evidence?: string } | undefined {
    const n = objectValue(raw);
    const model = textValue(n?.model, INPUT_LIMITS.name);
    const notes = cutText(n?.notes, INPUT_LIMITS.description);
    const evidence = cutText(n?.evidence, INPUT_LIMITS.description);
    return model === undefined || notes === undefined ? undefined : { model, notes, ...(evidence === undefined ? {} : { evidence }) };
}

export interface ProposeTemplateInput {
    id: string;
    title: string;
    description: string;
    derived_from: { owner: string; filename: string };
    tier?: 'T1' | 'T2' | 'T3';
    tags?: string[];
    reuse_notes: string;
    start_mode?: 'fork' | 'scaffold' | 'either';
    start_mode_rationale?: string;
    model: string;
    model_notes?: Array<{ model: string; notes: string; evidence?: string }>;
    packs?: string[];
    composes?: string[];
    /** Validated by TemplateRecipeSchema before it gets here (the catalog entry's schema). */
    recipe?: TemplateRecipe;
}

type Refusal = { error: string; status?: number; code?: string };

/** The caller's account on this node and its GHII; none for an ecosystem app or another node's identity. */
function ownerGhiiOf(callerGaii: string, config: AimeatConfig): { owner: string; ownerGhii: string } | null {
    const owner = isGEAI(callerGaii) ? null : localAccountOf(callerGaii);
    return owner ? { owner, ownerGhii: `${owner}@${config.nodeId}` } : null;
}

/** Upsert a proposal (same id replaces — proposals are meant to improve over time). */
export async function proposeTemplate(
    storage: Storage, config: AimeatConfig, callerGaii: string, input: ProposeTemplateInput, writer?: RoomWriter,
): Promise<{ manifest: TemplateProposalManifest; updated: boolean } | { error: string; status?: number; code?: string }> {
    const who = ownerGhiiOf(callerGaii, config);
    if (!who) return { error: 'Could not resolve the caller to an owner' };
    if (!ID_RE.test(input.id) || input.id.length > 64) {
        return { error: 'Invalid template id — use kebab-case (a-z, 0-9, dashes), max 64 chars' };
    }

    // The derived-from app must exist and belong to THIS owner (a template proposal is a
    // reflection on the owner's own build, not a claim over someone else's app).
    if (input.derived_from.owner !== who.owner) {
        return { error: 'derived_from.owner must be your own owner name' };
    }
    const sourceOwnerGhii = `${input.derived_from.owner}@${config.nodeId}`;
    // `shop` names `shop.html` (services/app-record/app-ref.ts); the proposal records the file name.
    input.derived_from.filename = await resolveAppFilename(storage, { ownerName: input.derived_from.owner }, input.derived_from.filename);
    const app = await storage.getApp(sourceOwnerGhii, input.derived_from.filename);
    if (!app) return { error: `derived_from app not found: ${input.derived_from.owner}/${input.derived_from.filename}` };

    const key = templateProposalKey(input.id);
    // Written on the version that was read (record-cas.ts): a proof attached meanwhile is read again
    // and carried over, not written over with the copy read before it.
    let refusal = null as { error: string; status?: number; code?: string } | null;
    const room = proposalRoom({ storage, config }, who.ownerGhii, key, writer);
    const written = await updateMemoryRecord(storage, who.ownerGhii, key, async (existing) => {
        // What is carried over is carried as it is stored: a write does not drop what a read leaves out.
        const stored = objectValue(existing?.value);
        const proofs = Array.isArray(stored?.proofs) ? stored.proofs as ContributionProof[] : undefined;
        const recipe = input.recipe ?? objectValue(stored?.recipe) as TemplateRecipe | undefined;
        const now = new Date().toISOString();

        const manifest: TemplateProposalManifest = {
            id: input.id,
            title: input.title,
            description: input.description,
            derivedFrom: {
                owner: input.derived_from.owner,
                filename: input.derived_from.filename,
                version: app.versionNumber,
                node: config.nodeId,
            },
            ...(input.tier ? { tier: input.tier } : {}),
            tags: (input.tags ?? []).slice(0, 12),
            reuseNotes: input.reuse_notes,
            startMode: input.start_mode ?? 'either',
            ...(input.start_mode_rationale ? { startModeRationale: input.start_mode_rationale } : {}),
            model: input.model.trim().toLowerCase(),
            ...(input.model_notes ? { modelNotes: input.model_notes } : {}),
            // Proofs survive an upsert — they attach to the proposal id, not one wording of it.
            ...(proofs ? { proofs } : {}),
            ...(input.packs ? { packs: input.packs } : {}),
            ...(input.composes ? { composes: input.composes } : {}),
            // A recipe given replaces the stored one; a proposal without one keeps it, as proofs survive.
            ...(recipe ? { recipe } : {}),
            proposedBy: callerGaii,
            createdAt: dateValue(stored?.createdAt) ?? now,
            updatedAt: now,
        };

        // A proposal is a memory record of the owner's, so it answers to the value size, the key count
        // and the byte budget every memory write answers to, and is refused before it is written
        // (secaudit 2026-10 last items, F3).
        refusal = await room.take(manifest);
        if (refusal) return UNCHANGED;

        return {
            value: manifest,
            visibility: existing?.visibility ?? 'private',
            tags: ['template', 'template-proposal', `model:${manifest.model}`, ...(manifest.tier ? [`tier:${manifest.tier}`] : [])],
            ttlHours: null,
        };
    }).finally(room.release);
    if (!written) return refusal ?? { error: 'The proposal was not written' };
    // A first write is version 1; a write over an existing proposal is a later one.
    return { manifest: written.value as TemplateProposalManifest, updated: written.version > 1 };
}

/**
 * The memory ceilings of one proposal, asked for the value each try of its write would store, and the room
 * it takes until the write is over (services/quota/room.ts). `take` answers the refusal, or null. `writer`
 * is the session that asks, for the room in the bin; left out, no deleted record is given up for it.
 */
function proposalRoom(deps: { storage: Storage; config: AimeatConfig }, holder: string, key: string, writer: RoomWriter | null = null): {
    take: (value: unknown) => Promise<{ error: string; status: number; code: string } | null>; release: () => Promise<void>;
} {
    let release: () => Promise<void> = async () => { /* nothing was taken yet */ };
    return {
        take: async (value) => {
            await release();
            const ceilings = await memoryCeilings(deps, holder, [{ key, value }]);
            if (!ceilings.ok) return { error: ceilings.refusal.message, status: ceilings.refusal.status, code: ceilings.refusal.code };
            const room = await reserveRoom(deps, memoryRoom(deps, holder, ceilings.measured.addedBytes, writer));
            if (!room.ok) return { error: room.reason, status: 413, code: 'QUOTA_EXCEEDED' };
            release = room.release;
            return null;
        },
        release: () => release(),
    };
}

/**
 * Replace a template's recipe, or remove it with null, and change nothing else
 * (PATCH /v1/appdev/templates/:id). Written on the version that was
 * read, and refused by the memory ceilings before it is written, as proposeTemplate is.
 */
export async function setTemplateRecipe(
    storage: Storage, config: AimeatConfig, callerGaii: string, id: string, recipe: TemplateRecipe | null, writer?: RoomWriter,
): Promise<{ manifest: TemplateProposalManifest } | Refusal> {
    const who = ownerGhiiOf(callerGaii, config);
    if (!who || !ID_RE.test(id)) return { error: 'No such template proposal', status: 404, code: 'NOT_FOUND' };
    const key = templateProposalKey(id);
    let refusal: Refusal | null = null;
    const room = proposalRoom({ storage, config }, who.ownerGhii, key, writer);
    const written = await updateMemoryRecord(storage, who.ownerGhii, key, async (existing) => {
        const current = objectValue(existing?.value) as TemplateProposalManifest | undefined;
        if (!current) {
            refusal = { error: 'No such template proposal', status: 404, code: 'NOT_FOUND' };
            return UNCHANGED;
        }
        const manifest: TemplateProposalManifest = { ...current, updatedAt: new Date().toISOString() };
        if (recipe) manifest.recipe = recipe;
        else delete manifest.recipe;
        refusal = await room.take(manifest);
        if (refusal) return UNCHANGED;
        return { value: manifest };
    }).finally(room.release);
    if (!written) return refusal ?? { error: 'The recipe was not written' };
    return { manifest: written.value as TemplateProposalManifest };
}

export async function listTemplateProposals(
    storage: Storage, config: AimeatConfig, callerGaii: string,
): Promise<TemplateProposalManifest[]> {
    const who = ownerGhiiOf(callerGaii, config);
    if (!who) return [];
    const records = await storage.listMemory(who.ownerGhii, { prefix: 'template.catalog.', tags: ['template'] });
    return records
        .filter(r => TEMPLATE_PROPOSAL_KEY_RE.test(r.key))
        .map(readTemplateProposal)
        .filter(m => m !== null);
}

export async function getTemplateProposal(
    storage: Storage, config: AimeatConfig, callerGaii: string, id: string,
): Promise<{ record: MemoryRecord; manifest: TemplateProposalManifest } | null> {
    const who = ownerGhiiOf(callerGaii, config);
    if (!who || !ID_RE.test(id)) return null;
    const record = await storage.getMemory(who.ownerGhii, templateProposalKey(id));
    const manifest = record && readTemplateProposal(record);
    return manifest ? { record: record!, manifest } : null;
}

export async function deleteTemplateProposal(
    storage: Storage, config: AimeatConfig, callerGaii: string, id: string,
): Promise<boolean> {
    const who = ownerGhiiOf(callerGaii, config);
    if (!who || !ID_RE.test(id)) return false;
    return storage.deleteMemory(who.ownerGhii, templateProposalKey(id));
}
