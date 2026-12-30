/**
 * @file src/services/surface-layout/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading, writing, versioning and restoring a surface layout, and the free-form
 *   passages its blocks point at. Every door — the HTTP routes, the import bundle and the MCP
 *   tools — comes through here, so the refusals and the changelog happen once.
 *
 *   TWO PREFIXES, BECAUSE THEY ARE NOT THE SAME KIND OF THING. The layout goes under `portal/`,
 *   which the LB mirror already syncs and the import bundle already understands; it is a list of
 *   block names, and on the portal it describes a public page anyway. The free-form BODIES do not:
 *   GET /v1/site/sync has no auth and returns every `portal/*` key WITH its value, so a department's
 *   internal note on its members' home would have been world-readable. Those go under `site/` at
 *   visibility 'owner' and are read only through the routes here. The cost is that they do not mirror
 *   yet; that is a known trade and its own work.
 *
 *   THE LAYOUT RECORD IS 'owner' TOO. It holds the hidden blocks, who changed it and their message, which
 *   the layout reads give to the operator only; as a public record the plain memory read gave them to
 *   anyone. The reads here and the sync feed take the record whatever its visibility is.
 *
 *   THE LAYOUT IS ONE VALUE, WRITTEN WHOLE. Never a key per block: the mirror never propagates a
 *   deletion (the origin ships an empty deleted_memory_keys on every sync), so a per-block key
 *   would be removable on the origin and permanent on every mirror.
 *
 *   UNDO IS FREE AND WAS NOT BUILT. `trackable: true` archives the previous value to memory_history
 *   on every overwrite, in both providers, and listMemoryHistory reads it back. A restore is
 *   re-validated before it is written: a version naming a block that has since left the registry is
 *   refused by name rather than restored into something that renders wrong.
 * @structure LAYOUT_KEY_PREFIX · FREEFORM_KEY_PREFIX · isReservedSurfaceKey · SurfaceLayoutService
 * @usage
 *   const svc = new SurfaceLayoutService(config, storage);
 *   const { layout, degraded } = await svc.resolve('home');
 * @version-history
 *   2026-12-30 — Reads a long run of spaces or marks in one pass (utils/trim-end.ts; security review portion 98).
 *   v1.6.1 — 2026-12-26 — A layout is stored at visibility 'owner', by a save and by a restore (security
 *     review U9; the older records: close-records-once.ts). A passage whose block left the front page, or
 *     whose page was reverted, is no longer public (followPortalBlocks; condition u008 of portion 80).
 *   v1.6.0 — 2026-12-26 — A passage named by the node belongs to one surface (ownPassages): two surfaces
 *     with a block of the same key wrote and read one record. withoutHidden(): the layout as its readers
 *     get it; the record of a passage in no shown portal block is stored 'owner' (followPortalBlocks), on
 *     the version that was read, and a new name is claimed with a create-only write (security review portion 80).
 *   v1.5.0 — 2026-12-25 — A write answers `replacedVersion`, read from the write itself: a second read of the
 *     history named another writer's version when two set the page at the same moment. The write is
 *     conditioned on the version it read, so two at the same moment each archive and name their own.
 *   v1.4.0 — 2026-11-14 — keepContentsMenu(): write() and the import keep the home's stored
 *     `contentsMenu` when a submission leaves it out.
 *   v1.3.0 — 2026-10-16 — readFreeformWithProvenance: each passage's provenance record id beside its
 *     words, so the page shows the AI label a passage owes; the layout read dropped it.
 *   v1.2.0 — 2026-10-08 — A portal passage is stored public (the portal is read without a session), so
 *     its provenance record resolves for a visitor; a member surface's stays 'owner'. Every passage gets
 *     provenanceForWrite's answer (an undeclared agent passage is stamped) with the node's switch, the
 *     session's scopes, the surface and the label policy. refuseProvenance() refuses, before the first
 *     write, a declaration the writer may not make and one record id for more than one passage (aiprov E9).
 *   v1.1.0 — 2026-09-24 — SECURITY (audit A8-1): callerIsOperator takes the principal and asks
 *     services/operator-principal.ts with site:layout-write, the question requireOperatorPrincipal
 *     asks on the HTTP door. It took an owner name and read the account's role alone.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord, SiteChangeLogEntry } from '../../storage/interface.js';
import type { MemoryVersionRecord } from '../../storage/repositories/memory.repository.js';
import { emitChange } from '../event-bus.js';
import { CAS_ATTEMPTS, UNCHANGED, casPause, updateMemoryRecord } from '../record-cas.js';
import { provenanceForWrite, provenanceDeclarationRefusal } from '../ai-provenance/provenance.js';
import type { DeclaredProvenance } from '../ai-provenance/provenance.js';
import { SITE_OWNER_GAII, SiteError } from '../site-record/site-owner.js';
import { defaultLayout } from './registry.js';
import type { ResolvedLayout, SurfaceBlockInstance, SurfaceId, SurfaceLayout } from './types.js';
import { SURFACE_IDS } from './types.js';
import { MAX_FREEFORM_BYTES, SLUG_RE, parseLayout, refuseMarkup, validateLayout } from './validate.js';
import { FREEFORM_KEY_PREFIX, freeformKey, layoutKey } from './keys.js';
import { operatorName, type OperatorCaller } from '../operator/principal.js';
import { SURFACE_LAYOUT_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { trimEndOf, trimOf } from '../../utils/trim-end.js';

export { LAYOUT_KEY_PREFIX, FREEFORM_KEY_PREFIX, layoutKey, freeformKey, isReservedSurfaceKey } from './keys.js';

/** A checked layout and its passages, accepted but not yet stored. */
export interface PreparedLayout {
    surface: SurfaceId;
    layout: SurfaceLayout;
    /** Block key → the words that belong behind it. */
    bodies: Record<string, string>;
    /** The block keys whose storage name the submission left to this service. commit() chooses it. */
    unnamed: string[];
}

/**
 * What the writer said about how a passage was made.
 *
 * A free-form passage is prose on a page every member of this node lands on, and an AI is exactly
 * who an operator asks to write it. That makes it the case AI provenance exists for, so a caller
 * may declare, and the declaration is minted against the passage's own bytes when it is stored.
 * Silence stays UNSTATED: absent is never "a human wrote it".
 */
export interface PassageProvenance {
    /** The writer, resolved. A GHII, GAII or GEAI, never a bare owner name. */
    principal: string;
    /** The session's own scopes: a declaration needs provenance:write there as well as on the grant. */
    scopes?: readonly string[];
    /** An existing record the caller asked to attach. Checked against their own account. */
    declaredId?: string;
    /** What the caller said about how the words were produced. */
    declared?: DeclaredProvenance;
}

/** A layout as it arrives from an operator or their AI, with free-form text still inline. */
export interface LayoutSubmission {
    v?: number;
    surface?: string;
    /**
     * Untyped on purpose: this is what arrived over the wire, and it may carry a block's words
     * inline on `body`, which the stored shape has no field for. validateLayout is what decides
     * whether any of it is a block.
     */
    blocks?: unknown[];
    freeform?: Record<string, { ref: string; format: 'markdown' }>;
    /** The home only. Left out, the stored value stays (see write()). */
    contentsMenu?: boolean;
    meta?: { note?: string };
}

/** The storage names of the passages that may have left the portal, or all that the node has. */
type PassagesToCheck = readonly string[] | 'all';

export class SurfaceLayoutService {
    constructor(
        private config: AimeatConfig,
        private storage: Storage,
    ) { }

    /** Whether the string names a surface. Routes take it from the path, so it is never trusted. */
    static isSurface(value: string): value is SurfaceId {
        return (SURFACE_IDS as readonly string[]).includes(value);
    }

    /**
     * Whether the PRINCIPAL acting here may arrange this node's pages: the operator in person, or
     * an operator account's agent holding site:layout-write (services/operator/principal.ts).
     *
     * It lives in the service rather than in the tool that needs it, because a capability written
     * twice is how this surface and REST came to differ in 315 measured places. The HTTP door asks
     * the same question through requireOperatorPrincipal; the tool surface asks here.
     */
    async callerIsOperator(caller: OperatorCaller): Promise<boolean> {
        return (await operatorName(this.storage, caller, SURFACE_LAYOUT_WRITE_SCOPE)) !== null;
    }

    // ── Reading ──

    /**
     * What this surface should render. Falls back to the built-in layout when nothing is stored, when
     * the stored value cannot be read, or when repairing it left nothing. Never throws: this is on
     * the path of every page load.
     */
    async resolve(surface: SurfaceId): Promise<ResolvedLayout> {
        let stored: unknown;
        try {
            const record = await this.storage.getMemory(SITE_OWNER_GAII, layoutKey(surface));
            stored = record?.value;
        } catch (err) {
            // A storage failure must not blank the page. It is loud in the log and invisible to the
            // visitor, who gets the built-in layout.
            return {
                layout: defaultLayout(surface, this.config),
                degraded: true,
                problems: [`The stored layout could not be read (${(err as Error).message}); the built-in one is being shown.`],
                source: 'default',
            };
        }
        if (stored === undefined || stored === null) {
            return { layout: defaultLayout(surface, this.config), degraded: false, problems: [], source: 'default' };
        }

        const parsed = parseLayout(stored, surface, this.config);
        if (parsed.layout.blocks.length === 0) {
            return {
                layout: defaultLayout(surface, this.config),
                degraded: true,
                problems: parsed.problems.length
                    ? parsed.problems
                    : ['The stored layout held no blocks this node could show, so the built-in one is being shown.'],
                source: 'default',
            };
        }
        return { ...parsed, source: 'stored' };
    }

    /**
     * The layout as the readers of the page get it: without the blocks the operator hid, their
     * headings, and the references to their passages. Whoever arranges the page reads it whole.
     */
    static withoutHidden(layout: SurfaceLayout): SurfaceLayout {
        const shown = new Set<string>();
        const keep = (list: SurfaceBlockInstance[]): SurfaceBlockInstance[] => list.filter(b => !b.hidden).map(b => {
            shown.add(b.key);
            return b.children ? { ...b, children: keep(b.children) } : b;
        });
        const blocks = keep(layout.blocks);
        if (!layout.freeform) return { ...layout, blocks };
        return { ...layout, blocks, freeform: Object.fromEntries(Object.entries(layout.freeform).filter(([key]) => shown.has(key))) };
    }

    /** The passages that a shown block names. Two blocks may name one passage, and one of them may be hidden. */
    private static shownRefs(layout: SurfaceLayout): Set<string> {
        return new Set(Object.values(SurfaceLayoutService.withoutHidden(layout).freeform ?? {}).map(e => e.ref));
    }

    /** The passages the page shows: those of its free-form blocks, and one that a portal.text block names, which reads the record itself. */
    private static usedRefs(layout: SurfaceLayout): Set<string> {
        const used = SurfaceLayoutService.shownRefs(layout);
        for (const block of SurfaceLayoutService.withoutHidden(layout).blocks.flatMap(b => [b, ...(b.children ?? [])])) {
            const key = block.id === 'portal.text' && typeof block.props?.key === 'string' ? block.props.key.trim() : '';
            if (key.startsWith(FREEFORM_KEY_PREFIX)) used.add(key.slice(FREEFORM_KEY_PREFIX.length));
        }
        return used;
    }

    /** The words behind the free-form blocks in a layout, keyed by the block's own key. */
    async readFreeform(layout: SurfaceLayout): Promise<Record<string, string>> {
        return (await this.readFreeformWithProvenance(layout)).text;
    }

    /**
     * The same words, and the provenance record each passage carries (an AI wrote it), keyed the
     * same way, so the page can show the label a passage owes.
     */
    async readFreeformWithProvenance(layout: SurfaceLayout): Promise<{ text: Record<string, string>; provenance: Record<string, string> }> {
        const text: Record<string, string> = {};
        const provenance: Record<string, string> = {};
        for (const [key, entry] of Object.entries(layout.freeform ?? {})) {
            const record = await this.storage.getMemory(SITE_OWNER_GAII, freeformKey(entry.ref));
            if (!record || typeof record.value !== 'string') continue;
            text[key] = record.value;
            if (record.aiProvenanceId) provenance[key] = record.aiProvenanceId;
        }
        return { text, provenance };
    }

    // ── Writing ──

    /**
     * Store a layout. Validates the whole thing first and writes nothing if any part of it is
     * refused. Free-form text may arrive inline on the block (which is what one paste from an AI
     * looks like); it is split out to its own record here so the layout stays small and each
     * passage gets its own history.
     */
    async write(
        surface: SurfaceId,
        submission: LayoutSubmission,
        changedBy: string,
        source: SurfaceLayout['meta']['source'],
        provenance?: PassageProvenance,
    ): Promise<ResolvedLayout> {
        const prepared = this.prepare(surface, await this.keepContentsMenu(surface, submission), changedBy, source);
        await this.refuseProvenance([prepared], provenance);
        return this.commit(prepared, changedBy, provenance);
    }

    /**
     * The submission with the home's stored `contentsMenu` when it leaves the field out. The menu is
     * one switch beside the blocks, and the callers that rearrange the blocks (an AI with
     * aimeat_surface_layout_set, a pasted import, "start from the built-in layout") do not all send
     * it, so moving a block never turns a hidden menu back on. Every write path calls this before
     * prepare(): write() itself, and the import route for each surface it holds.
     */
    async keepContentsMenu(surface: SurfaceId, submission: LayoutSubmission): Promise<LayoutSubmission> {
        if (surface !== 'home' || submission.contentsMenu !== undefined) return submission;
        const current = await this.resolve(surface);
        if (current.source !== 'stored' || typeof current.layout.contentsMenu !== 'boolean') return submission;
        return { ...submission, contentsMenu: current.layout.contentsMenu };
    }

    /**
     * What the writer said about the passages, refused before the first of them is stored: a
     * declaration the writer may not make (403 SCOPE_DENIED), and one record id for more than one
     * passage (422). A record describes one set of bytes, so attaching one id to every passage put a
     * statement about one passage on the others (aiprov E9). `passages` counts what will be written.
     */
    async refuseProvenance(prepared: Array<Pick<PreparedLayout, 'bodies'>> | number, provenance?: PassageProvenance): Promise<void> {
        if (!provenance) return;
        const passages = typeof prepared === 'number' ? prepared : prepared.reduce((n, p) => n + Object.keys(p.bodies).length, 0);
        if (provenance.declaredId && passages > 1) {
            throw new SiteError('PROVENANCE_ID_AMBIGUOUS',
                `One ai_provenance_id names one passage, and this write stores ${passages}. Declare with ai_provenance instead, or write the passages one at a time.`, 422);
        }
        const refusal = await provenanceDeclarationRefusal(this.storage, {
            principal: provenance.principal, declaredId: provenance.declaredId, declared: provenance.declared,
            enabled: this.config.aiProvenance, scopes: provenance.scopes,
        });
        if (refusal) throw new SiteError(refusal.code, refusal.message, 403);
    }

    /**
     * Everything that can be refused, done and nothing stored. Split out of write() so a paste
     * covering several surfaces can be checked in full before the first of them is written: half an
     * import applied leaves a page in a state nobody designed, and the operator with no way to tell
     * which half.
     */
    prepare(
        surface: SurfaceId,
        submission: LayoutSubmission,
        changedBy: string,
        source: SurfaceLayout['meta']['source'],
    ): PreparedLayout {
        const { bodies, unnamed } = this.extractInlineBodies(submission);
        // `v` is passed through rather than forced: a submission written against a schema this node
        // does not know must be REFUSED, and stamping 1 over it would accept a shape nobody checked.
        // The rule itself lives in validateLayout, so every door gives the same answer.
        const layout = validateLayout(
            { ...submission, v: submission.v ?? 1, surface, meta: { ...submission.meta, updatedBy: changedBy, source } },
            surface,
            this.config,
        );
        // Every body is refused before any of them is stored, for the same reason.
        for (const [blockKey, body] of Object.entries(bodies)) {
            refuseMarkup(body, `the free-form block "${blockKey}"`);
        }
        return { surface, layout, bodies, unnamed };
    }

    /** Write what prepare() already accepted. Nothing here can refuse; refuseProvenance() runs first. */
    async commit(prepared: PreparedLayout, changedBy: string, provenance?: PassageProvenance): Promise<ResolvedLayout> {
        const { surface, bodies } = prepared;
        const provenanceIds = new Map<string, string | undefined>();
        const provenanceOf = async (blockKey: string, visibility: 'public' | 'owner'): Promise<string | undefined> => {
            if (!provenanceIds.has(blockKey)) provenanceIds.set(blockKey, await this.provenanceIdFor(bodies[blockKey]!, provenance, visibility));
            return provenanceIds.get(blockKey);
        };
        // The portal is served to anyone without a session (GET /v1/site/layout/portal), so its
        // passages are public; the member surfaces are read signed in. Stored as 'owner' whatever
        // the surface, a portal passage's provenance record could never be resolved by a visitor.
        // A passage in a hidden block is on no page yet, so its record is not public either.
        const claimed = new Set<string>();
        const layout = await this.ownPassages(prepared, async (ref, blockKey) => {
            const visibility = surface === 'portal' && SurfaceLayoutService.withoutHidden(prepared.layout).freeform?.[blockKey] ? 'public' : 'owner';
            const record = this.siteRecord(freeformKey(ref), bodies[blockKey]!, visibility, ['site', 'freeform'], await provenanceOf(blockKey, visibility));
            if (!await this.storage.createMemoryIfAbsent(record)) return false;
            claimed.add(blockKey);
            return true;
        });
        const shown = SurfaceLayoutService.shownRefs(layout);
        for (const [blockKey, body] of Object.entries(bodies)) {
            const ref = layout.freeform?.[blockKey]?.ref;
            if (!ref || claimed.has(blockKey)) continue;
            const visibility = surface === 'portal' && shown.has(ref) ? 'public' : 'owner';
            await this.putMemory(freeformKey(ref), body, visibility, ['site', 'freeform'], await provenanceOf(blockKey, visibility));
        }
        // 'owner', so the plain memory reads do not hand out what the layout reads leave out.
        const replacedVersion = await this.putMemory(layoutKey(surface), JSON.stringify(layout), 'owner', ['site', 'layout']);
        await this.followPortalBlocks(SurfaceLayoutService.passagesOf(surface));
        await this.log('layout_set', `Set the ${surface} layout (${layout.blocks.length} blocks)`, changedBy);
        emitChange('site');
        return { layout, degraded: false, problems: [], source: 'stored', replacedVersion };
    }

    /** Store one free-form passage on its own, without rewriting the layout around it. */
    async writeFreeform(slug: string, body: string, changedBy: string, provenance?: PassageProvenance): Promise<void> {
        if (!SLUG_RE.test(slug)) {
            throw new SiteError('FREEFORM_INVALID',
                `"${slug}" is not a usable name for a passage: lower-case letters, numbers and dashes.`, 422);
        }
        refuseMarkup(body, `the passage "${slug}"`);
        await this.refuseProvenance(1, provenance);
        // Public when the portal, which anyone reads without a session, shows this passage.
        const portal = await this.resolve('portal');
        const visibility = portal.source === 'stored' && SurfaceLayoutService.usedRefs(portal.layout).has(slug) ? 'public' : 'owner';
        await this.putMemory(freeformKey(slug), body, visibility, ['site', 'freeform'],
            await this.provenanceIdFor(body, provenance, visibility));
        // The block may have been hidden, shown or removed since the layout was read.
        await this.followPortalBlocks([slug]);
        await this.log('layout_set', `Set the passage ${slug} (${Buffer.byteLength(body, 'utf-8')} bytes)`, changedBy);
        emitChange('site');
    }

    /**
     * Go back to the built-in layout for a surface. The free-form passages keep their words and their
     * history; one that the front page does not show any more is no longer public.
     */
    async remove(surface: SurfaceId, changedBy: string): Promise<void> {
        await this.storage.deleteMemory(SITE_OWNER_GAII, layoutKey(surface));
        await this.followPortalBlocks(SurfaceLayoutService.passagesOf(surface));
        await this.log('layout_delete', `Reverted the ${surface} surface to the built-in layout`, changedBy);
        emitChange('site');
    }

    // ── Versions ──

    /** Earlier versions of this surface's layout, newest first. */
    async versions(surface: SurfaceId, limit = 50): Promise<MemoryVersionRecord[]> {
        return this.storage.listMemoryHistory(SITE_OWNER_GAII, layoutKey(surface), { limit });
    }

    /**
     * Put an earlier version back. It is re-validated first: a version naming a block that has since
     * left the registry, or one this node can no longer serve, is refused by name rather than
     * restored into a page that renders wrong.
     */
    async restore(surface: SurfaceId, version: number, changedBy: string): Promise<ResolvedLayout> {
        const history = await this.versions(surface, 200);
        const found = history.find(h => h.version === version);
        if (!found) {
            throw new SiteError('VERSION_NOT_FOUND', `There is no version ${version} of the ${surface} layout.`, 404);
        }
        let value: unknown = found.value;
        if (typeof value === 'string') {
            try {
                value = JSON.parse(value);
            } catch {
                throw new SiteError('VERSION_UNREADABLE', `Version ${version} of the ${surface} layout cannot be read.`, 422);
            }
        }
        const candidate = validateLayout(
            { ...(value as object), surface, meta: { updatedBy: changedBy, source: 'admin', note: `Restored version ${version}` } },
            surface,
            this.config,
        );
        await this.putMemory(layoutKey(surface), JSON.stringify(candidate), 'owner', ['site', 'layout']);
        await this.followPortalBlocks(SurfaceLayoutService.passagesOf(surface));
        await this.log('layout_restore', `Restored the ${surface} layout to version ${version}`, changedBy);
        emitChange('site');
        return { layout: candidate, degraded: false, problems: [], source: 'stored' };
    }

    // ── Internal ──

    /**
     * A passage's record is public while a shown block of the portal names it, and 'owner' otherwise: the
     * portal is read without a session, and a member page gets its words from this service whatever the
     * visibility is. `check` holds the passages to look at beside those the stored portal names. Called
     * after each write that may change this and once at start (close-records-once.ts). When the portal was
     * saved meanwhile it goes again, so of two writes at the same moment the last one leaves it right.
     * Only the visibility changes: words that somebody saves meanwhile stay.
     */
    async followPortalBlocks(check: PassagesToCheck = 'all'): Promise<void> {
        for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
            const portal = await this.portalStamp();
            await this.settlePassages(check);
            if (await this.portalStamp() === portal) return;
        }
    }

    /**
     * What a write of this page may take off the portal. A save of a member page looks at none of the
     * rest: the portal may be storing a new passage at the same moment, before the layout that names it.
     */
    private static passagesOf(surface: SurfaceId): PassagesToCheck {
        return surface === 'portal' ? 'all' : [];
    }

    /** Which record of the portal is stored now; another text when it was saved or reverted. */
    private async portalStamp(): Promise<string> {
        const row = await this.storage.getMemoryMeta(SITE_OWNER_GAII, layoutKey('portal'));
        return row ? `${row.version}@${row.updatedAt}` : 'none';
    }

    private async settlePassages(check: PassagesToCheck): Promise<void> {
        const settle = (ref: string, visibility: 'public' | 'owner') => updateMemoryRecord(this.storage, SITE_OWNER_GAII, freeformKey(ref),
            kept => (!kept || kept.visibility === visibility ? UNCHANGED : { visibility }));
        const portal = await this.resolve('portal');
        // A stored portal that cannot be read does not say which passages it shows.
        if (portal.source === 'default' && portal.degraded) return;
        const shown = SurfaceLayoutService.usedRefs(portal.layout);
        const refs = new Set([...shown, ...Object.values(portal.layout.freeform ?? {}).map(e => e.ref)]);
        const rest = check !== 'all' ? check
            : (await this.storage.listMemoryMeta(SITE_OWNER_GAII, { prefix: FREEFORM_KEY_PREFIX }))
                .filter(r => r.visibility === 'public').map(r => r.key.slice(FREEFORM_KEY_PREFIX.length));
        for (const ref of rest) refs.add(ref);
        for (const ref of refs) await settle(ref, shown.has(ref) ? 'public' : 'owner');
    }

    /**
     * The layout with a storage name for every passage whose submission gave none: the name this
     * surface's block has now, else the block key's own slug while nothing is stored under it, else the
     * slug with the surface in front. Never a name that another surface or another block uses: a block
     * key is unique in one layout only, and by its slug alone the words for the members' home were
     * served on the front page. A name that the submission gives stays, so sharing is still possible.
     *
     * `claim` stores the block's words under the slug when nothing is there, and answers whether it did:
     * two surfaces saved at the same moment do not see each other's layout, and one of them gets it.
     */
    private async ownPassages(prepared: PreparedLayout, claim: (ref: string, blockKey: string) => Promise<boolean>): Promise<SurfaceLayout> {
        const { surface, layout, unnamed } = prepared;
        if (!layout.freeform || unnamed.length === 0) return layout;
        const refsOf = async (s: SurfaceId) => (await this.resolve(s)).layout.freeform ?? {};
        const taken = new Set(Object.entries(layout.freeform).filter(([key]) => !unnamed.includes(key)).map(([, e]) => e.ref));
        for (const other of SURFACE_IDS) {
            if (other === surface) continue;
            for (const entry of Object.values(await refsOf(other))) taken.add(entry.ref);
        }
        const present = await refsOf(surface);
        // A removed passage keeps its name and its history: a create under it would drop them.
        const removed = new Set((await this.storage.listDeletedMemory(SITE_OWNER_GAII)).map(r => r.key));
        const freeform = { ...layout.freeform };
        for (const key of unnamed) {
            const own = present[key]?.ref;
            const slug = slugFor(key);
            const named = trimEndOf(`${surface}-${slug}`.slice(0, 64), '-');
            const ref = own && !taken.has(own) ? own
                : !taken.has(slug) && !removed.has(freeformKey(slug)) && await claim(slug, key) ? slug
                    : !taken.has(named) ? named : `p${randomBytes(4).toString('hex')}`;
            taken.add(ref);
            freeform[key] = { ref, format: 'markdown' };
        }
        return { ...layout, freeform };
    }

    /**
     * Pull `body` off the blocks it arrived on and leave a reference in its place. One paste from an
     * AI carries the words inside the block, which is the right shape to write and the wrong shape
     * to store.
     */
    private extractInlineBodies(submission: LayoutSubmission): { bodies: Record<string, string>; unnamed: string[] } {
        const bodies: Record<string, string> = {};
        const unnamed: string[] = [];
        const freeform: Record<string, { ref: string; format: 'markdown' }> = { ...(submission.freeform ?? {}) };
        const strip = (list: unknown[] | undefined): void => {
            for (const item of list ?? []) {
                if (!item || typeof item !== 'object') continue;
                const inst = item as Record<string, unknown>;
                if (Array.isArray(inst.children)) strip(inst.children);
                if (inst.id !== 'common.freeform' || typeof inst.body !== 'string') continue;
                const key = typeof inst.key === 'string' && inst.key ? inst.key : '';
                if (!key) continue;
                bodies[key] = inst.body;
                delete inst.body;
                if (!freeform[key]) { freeform[key] = { ref: slugFor(key), format: 'markdown' }; unnamed.push(key); }
            }
        };
        strip(submission.blocks);
        // Also pick up bodies for entries that already carried a ref, so an edit-in-place still writes.
        submission.freeform = Object.keys(freeform).length ? freeform : submission.freeform;
        return { bodies, unnamed };
    }

    /**
     * The provenance record of one passage: the writer's declaration or attached id, else the
     * node's stamp for an agent writer (a person writing says nothing and is not stamped). An
     * undeclared agent passage went unstamped until 2026-10-08, and the record was minted without
     * the node's switch, the session's scopes, the surface or the label policy (aiprov E9).
     */
    private async provenanceIdFor(body: string, provenance: PassageProvenance | undefined, visibility: 'public' | 'owner'): Promise<string | undefined> {
        if (!provenance) return undefined;
        return provenanceForWrite(this.storage, {
            principal: provenance.principal,
            scopes: provenance.scopes,
            content: body,
            declaredId: provenance.declaredId,
            declared: provenance.declared,
            pipeline: 'surface.freeform',
            surface: { visibility, humanAudience: true },
            labelPolicy: this.config.aiLabelPublic,
            nodeId: this.config.nodeId,
            baseUrl: this.config.baseUrl,
            enabled: this.config.aiProvenance,
        });
    }

    /** One record of the site as this service writes it, over `existing` when there is one. */
    private siteRecord(
        key: string, value: string, visibility: 'public' | 'owner', tags: string[], aiProvenanceId?: string, existing?: MemoryRecord | null,
    ): MemoryRecord {
        const now = new Date().toISOString();
        return {
            key,
            ownerGaii: SITE_OWNER_GAII,
            value,
            visibility,
            tags,
            ttlHours: null,
            version: (existing?.version ?? 0) + 1,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            // The previous value is archived on overwrite, which is where undo comes from.
            trackable: true,
            // Write-through and never inherited: new words are new content, and carrying the old
            // record forward would make this assert something about bytes that no longer exist.
            ...(aiProvenanceId ? { aiProvenanceId } : {}),
        };
    }

    /** Answers the version that was archived by this write, or null when nothing was stored under the key. */
    private async putMemory(
        key: string,
        value: string,
        visibility: 'public' | 'owner',
        tags: string[],
        aiProvenanceId?: string,
    ): Promise<number | null> {
        for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
            if (attempt) await casPause(attempt - 1);
            const existing = await this.storage.getMemory(SITE_OWNER_GAII, key);
            const record = this.siteRecord(key, value, visibility, tags, aiProvenanceId, existing);
            if (existing) {
                if (await this.storage.setMemoryIfVersion(record, existing.version)) return existing.version;
                continue;
            }
            const removed = (await this.storage.listDeletedMemory(SITE_OWNER_GAII)).find(r => r.key === key);
            if (!removed) {
                if (await this.storage.createMemoryIfAbsent(record)) return null;
                continue;
            }
            // Over a removed record: setMemory archives it and goes on from its version number, while
            // createMemoryIfAbsent starts at 1 again, where the history already has another value. A number
            // past the next one means that another writer came first, and that this write archived theirs.
            const stored = await this.storage.setMemory(record);
            return stored.version > removed.version + 1 ? stored.version - 1 : null;
        }
        throw new SiteError('CONFLICT', 'The page changed while it was being saved. Try again.', 409);
    }

    private async log(action: SiteChangeLogEntry['action'], summary: string, changedBy: string): Promise<string> {
        const id = `site-${Date.now()}-${randomBytes(4).toString('hex')}`;
        await this.storage.addSiteChangeLog({ id, action, summary, changedBy, changedAt: new Date().toISOString() });
        return id;
    }
}

/** A storage name derived from the block's own key, so the two stay legible next to each other. */
function slugFor(blockKey: string): string {
    const slug = trimOf(blockKey.toLowerCase().replace(/[^a-z0-9-]+/g, '-'), '-').slice(0, 64);
    return SLUG_RE.test(slug) ? slug : `p${randomBytes(4).toString('hex')}`;
}

export { MAX_FREEFORM_BYTES };
