/**
 * @file src/services/workspace/write-items.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared normalisation for workspace draft writes — the part `aimeat_workspace_write`
 *   does identically on all three MCP surfaces (the node-hosted server, the `aimeat connect` CLI
 *   server, and the tool-call definition table). One call may carry ONE item (space + value) or a
 *   BATCH (`items: [...]`), and a batch matters for more than round trips: an MCP client asks the
 *   human to approve every tool CALL, so migrating twenty documents one call at a time is twenty
 *   approval prompts — and one unanswered prompt ends the migration half-done.
 *
 *   The batch is all-or-nothing at the RESOLVE stage: every item is checked (space exists, is
 *   memory-backed, has an id where one is required) before anything is written. Documents get an
 *   auto-generated id when the caller gives none, so a half-written batch that the caller retries
 *   would otherwise duplicate the documents that already landed.
 * @structure MAX_BATCH_ITEMS · genDocId() · normalizeWriteItems() · resolveSpace() · resolveWriteItem()
 *   · isPlatformWorkspaceNamespace() · undeclaredSpaceRefusal() · readPublishSpace() · resolveSpaceNamespace()
 *   · undeclaredSpaceForKey()
 * @usage const norm = normalizeWriteItems({ space, value, id, section, items });
 *   if ('error' in norm) return fail(norm.error);
 *   const resolved = norm.items.map(it => resolveWriteItem(it, objectTypes));
 *   const refusal = await undeclaredSpaceForKey(storage, key);   // before anything is written
 * @version-history
 *   2026-12-30 — resolveSpaceNamespace reads the manifest copies people and agents hold
 *     (place/manifest-copies.ts), and `items` given as text is refused past JSON_MAX_DEPTH levels
 *     (security review portion 98).
 *   2026-12-27 — WriteObjectType, WorkspaceCoordinate, PublishObjectType, UndeclaredSpaceAudience,
 *     UndeclaredSpaceRefusal, UndeclaredSpaceContext, isPlatformWorkspaceNamespace,
 *     undeclaredSpaceRefusal, readPublishSpace, undeclaredSpaceForKey moved to
 *     place/undeclared-space.ts (folder boundaries).
 *   v1.6.2 — 2026-11-01 — undeclaredSpaceForKey() reads a key's space as the longest declared
 *     namespace the parsed one continues, so a memory write of a record whose id has a dot is no
 *     longer refused as UNDECLARED_SPACE (secaudit2026oct31w2 round 10b, dotted record ids).
 *   v1.6.1 — 2026-10-31 — readPublishSpace() refuses a namespace under `w.` when no ws is given: the
 *     publish, batch publish and reopen doors built that workspace record's key at the organism root
 *     and ran none of their workspace checks, so a member with no grant reopened a workspace's
 *     record into a draft of their own (secaudit 2026-10-31 inv-06).
 *   v1.6.0 — 2026-10-18 — resolveSpaceNamespace(): a publish, a batch publish and a reopen take a
 *     space by its name as the write tools do. The UNDECLARED_SPACE refusal for a member who named a
 *     declared space by its name says which namespace it has, instead of "declares no space" beside
 *     a list that shows it.
 *   v1.5.0 — 2026-09-25 — The UNDECLARED_SPACE refusal names the member's door too: a contributor
 *     adds the space with aimeat_workspace_space_add, under the workspace's rule.
 *   v1.4.0 — 2026-09-24 — readPublishSpace takes the space's own settings (`ot`) from the copy of the
 *     manifest that counts (services/workspace-meta.ts) when the caller passes `nodeId`, instead of the
 *     first live copy the scan returned. The UNDECLARED_SPACE decision still reads every copy.
 *   v1.3.0 — 2026-09-13 — UNDECLARED_SPACE is a REFUSAL on every door, decided by the developer on
 *     2026-09-13: 422, nothing written, naming the namespace, the spaces the manifest declares and how
 *     to declare one. undeclaredSpaceRefusal() is the one decision and the one wording; resolveSpace()
 *     (the MCP, connector and CLI workspace write, the document edits) and readPublishSpace() /
 *     undeclaredSpaceForKey() (the memory doors, publishDraft, the batch publish, intake) all return
 *     it. A workspace with no manifest declares nothing and is refused the same way. The workspace's
 *     own meta.* keys and the node-owned skills.* and access.* keys are not spaces and are exempt
 *     (isPlatformWorkspaceNamespace), because a skill file named `notes.draft` parses as a record.
 *   v1.2.0 — 2026-09-13 — UNDECLARED_SPACE: the warning a memory write or a publish carries when the
 *     workspace manifest declares no space for its namespace. The MCP write door refused that write
 *     here, while POST /v1/memory, the SDK's writeDraft and both publish doors stored the record and
 *     answered success, and the workspace read, which lists declared spaces only, never showed it.
 *     A production CRM ran a month and forty-four releases with four such spaces.
 *     readPublishSpace() is the manifest read both publish paths made inline.
 *   v1.1.0 — 2026-09-02 — resolveSpace() split out of resolveWriteItem(), which now calls it. The
 *     in-place document edits need the same manifest lookup and the same two refusals, and a second
 *     copy of "No space named X" is a second sentence to keep true.
 *   v1.0.0 — 2026-07-31 — Initial: batch normalisation shared by the three workspace_write surfaces.
 */

import type { Storage } from '../../storage/interface.js';
import { JSON_MAX_DEPTH, deeperThan } from '../../utils/json-depth.js';
import { isMemoryBackedSpace } from '../place/meta-read.js';
import { manifestCopies, manifestSpaces } from '../place/manifest-copies.js';
import {
  type WriteObjectType, type WorkspaceCoordinate, type UndeclaredSpaceRefusal, undeclaredSpaceRefusal,
} from '../place/undeclared-space.js';

/** One tool call may carry this many items. Past this the caller should split the migration. */
export const MAX_BATCH_ITEMS = 50;

/** One requested write, after the top-level defaults have been folded in. */
export interface WriteItemInput {
    space: string;
    value: unknown;
    id?: string;
    section?: string;
}

/** A space the caller may write: it exists in the manifest, and it is memory-backed. */
export interface ResolvedSpace {
    /** The objectType NAME, which is what a caller and an error message should say. */
    name: string;
    /** Its namespace, which is what the memory key is built from. */
    namespace: string;
    /** Documents (`{ title, markdown }`) rather than schema-validated records. */
    isDoc: boolean;
}

/** A write the caller may perform: the space is real, memory-backed, and the id is settled. */
export interface ResolvedWriteItem {
    space: string;
    namespace: string;
    instanceId: string;
    isDoc: boolean;
    value: unknown;
    section?: string;
}

/** Document ids are generated when the caller gives none — unique per item within a batch. */
export function genDocId(): string {
    return 'doc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * Fold a call's arguments into a list of items. Single-item and batch calls come out the same shape,
 * so every surface has one code path below this line.
 *
 * `items` entries inherit `space` and `section` from the top level, which is what a migration into
 * one space actually looks like — the caller repeats only what differs.
 */
export function normalizeWriteItems(args: {
    space?: unknown;
    value?: unknown;
    id?: unknown;
    section?: unknown;
    items?: unknown;
}): { items: WriteItemInput[] } | { error: string } {
    const topSpace = typeof args.space === 'string' ? args.space.trim() : '';
    const topSection = typeof args.section === 'string' ? args.section.trim() : '';

    if (args.items !== undefined && args.items !== null) {
        // Some clients JSON-stringify an array param; accept that rather than failing on a string.
        let raw = args.items;
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch { return { error: '`items` must be an array of objects (it arrived as a string that is not JSON).' }; }
            if (deeperThan(raw)) return { error: `\`items\` may be nested at most ${JSON_MAX_DEPTH} levels deep.` };
        }
        if (!Array.isArray(raw)) return { error: '`items` must be an ARRAY of { space?, id?, value, section? } objects.' };
        if (raw.length === 0) return { error: '`items` is empty — pass at least one item, or use `value` for a single write.' };
        if (raw.length > MAX_BATCH_ITEMS) {
            return { error: `\`items\` holds ${raw.length} entries; the cap is ${MAX_BATCH_ITEMS} per call. Split the migration into batches of ${MAX_BATCH_ITEMS}.` };
        }
        const items: WriteItemInput[] = [];
        for (let i = 0; i < raw.length; i++) {
            const it = raw[i] as Record<string, unknown> | null;
            if (!it || typeof it !== 'object' || Array.isArray(it)) return { error: `items[${i}] must be an object with a \`value\`.` };
            const space = typeof it.space === 'string' && it.space.trim() ? it.space.trim() : topSpace;
            if (!space) return { error: `items[${i}] has no \`space\`, and no top-level \`space\` was given to fall back on.` };
            if (it.value === undefined || it.value === null) return { error: `items[${i}] has no \`value\`.` };
            const section = typeof it.section === 'string' && it.section.trim() ? it.section.trim() : topSection;
            items.push({
                space,
                value: it.value,
                ...(typeof it.id === 'string' && it.id.trim() ? { id: it.id.trim() } : {}),
                ...(section ? { section } : {}),
            });
        }
        return { items };
    }

    if (!topSpace) return { error: 'Pass `space` + `value` for one write, or `items: [...]` for several.' };
    if (args.value === undefined || args.value === null) return { error: 'Pass `value` for one write, or `items: [...]` for several.' };
    return {
        items: [{
            space: topSpace,
            value: args.value,
            ...(typeof args.id === 'string' && args.id.trim() ? { id: args.id.trim() } : {}),
            ...(topSection ? { section: topSection } : {}),
        }],
    };
}

/**
 * Resolve a space NAME (or its namespace) against the workspace manifest. A space the manifest does
 * not declare, or declares with a backing whose data does not live in workspace records, is refused
 * with undeclaredSpaceRefusal(), the one decision every door that writes a workspace record answers to.
 *
 * Shared by the write path below and by the in-place document edits (services/workspace/operations/doc-edit.ts).
 * `at` names the item in a batch, so the caller learns WHICH of twenty documents was wrong instead of
 * that "the batch" failed. `where` names the workspace for the repair; the connector and CLI doors
 * that do not pass it get the route with its placeholders left in.
 *
 * `error` stays a plain string beside the refusal, because the connector MCP door and the CLI dispatch
 * render `error` and nothing else.
 */
export function resolveSpace(
    space: string,
    objectTypes: WriteObjectType[],
    at?: string,
    where?: WorkspaceCoordinate,
): ResolvedSpace | { error: string; refusal: UndeclaredSpaceRefusal } {
    const types = (objectTypes ?? []).filter((o): o is WriteObjectType => !!o && typeof o === 'object');
    const ot = types.find(o => (o.name === space || o.namespace === space) && !!o.namespace && isMemoryBackedSpace(o));
    if (!ot || !ot.namespace) {
        // Built by construction to refuse: no memory-backed space matched by name or namespace.
        const refusal = undeclaredSpaceRefusal(space, types, {
            organismId: where?.organismId ?? '{organism_id}', ws: where?.ws ?? '{ws}', acceptName: true, at,
        }) as UndeclaredSpaceRefusal;
        return { error: refusal.message, refusal };
    }
    return {
        name: ot.name || space,
        namespace: ot.namespace,
        // Old manifests declared documents as kind:'document' without a mode — honour the intent.
        isDoc: ot.mode === 'document' || (!ot.mode && ot.kind === 'document'),
    };
}

/**
 * The namespace a publish, a batch publish or a reopen names, when the caller gave the space's NAME.
 * The write tools take a space by name or by namespace (resolveSpace above), so a document written
 * into `notes` was then refused on publish as an undeclared space, by a message that listed `notes`
 * as declared. Returns `given` unchanged when a declared space has it as its namespace, when no
 * memory-backed space has it as its name, or when two copies of the manifest map the name to
 * different namespaces; otherwise the one namespace that name declares. Call it before anything that
 * reads the namespace: the role check, the fenced-space rule and the key are all built from it.
 */
export async function resolveSpaceNamespace(
    storage: Storage, organismId: string, ws: string | undefined, given: string,
): Promise<string> {
    if (!ws || !given || given.includes('.')) return given;
    const types = (await manifestCopies(storage, `organism.${organismId}.w.${ws}.meta.manifest`, { archived: 'include' }))
        .flatMap(r => manifestSpaces<WriteObjectType>(r.value));
    if (types.some(o => o.namespace === given)) return given;
    const named = new Set(types.filter(o => o.name === given && typeof o.namespace === 'string' && !!o.namespace && isMemoryBackedSpace(o)).map(o => o.namespace as string));
    return named.size === 1 ? [...named][0] : given;
}

/**
 * Check one item against the workspace manifest and settle its id. Returns the resolved write or a
 * message written for the agent that has to fix the call; `refusal` is set when the space is the
 * problem, so a door can answer with its status and code.
 */
export function resolveWriteItem(
    item: WriteItemInput,
    objectTypes: WriteObjectType[],
    at?: string,
    where?: WorkspaceCoordinate,
): ResolvedWriteItem | { error: string; refusal?: UndeclaredSpaceRefusal } {
    const prefix = at ? `${at}: ` : '';
    const ot = resolveSpace(item.space, objectTypes, at, where);
    if ('error' in ot) return ot;
    const isDoc = ot.isDoc;
    const fromValue = item.value && typeof item.value === 'object' && !Array.isArray(item.value)
        ? String((item.value as Record<string, unknown>).id ?? '').trim()
        : '';
    let instanceId = item.id || fromValue;
    if (!instanceId && isDoc) instanceId = genDocId();
    if (!instanceId) return { error: `${prefix}A records write needs an id (pass \`id\`, or include \`id\` in \`value\`).` };
    return {
        space: ot.name || item.space,
        namespace: ot.namespace,
        instanceId,
        isDoc,
        value: item.value,
        ...(item.section ? { section: item.section } : {}),
    };
}
