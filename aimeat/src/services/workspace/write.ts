/**
 * @file src/services/workspace/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing one workspace record, and removing one, for every surface that does either.
 *
 *   WHY THIS FILE EXISTS. A workspace draft is a memory record, and it was written two ways. The
 *   browser and the `aimeat connect` bridge write it through POST /v1/memory, which is
 *   services/memory/write.ts. The node's own MCP tools wrote it with a private helper inside
 *   src/mcp/workspaces.ts that called storage.setMemory itself. The two copies agreed on the schema
 *   lock and the provenance stamp and on almost nothing after that: the browser's write fired
 *   Tracked Response evaluation, event-triggered workflows, ecosystem push, automation recipes,
 *   federation replication and the memory change event, while the identical write by that person's
 *   own agent reached storage and stopped there. The August 2026 drift map counted that as one
 *   record-shape and four side-effect differences on `aimeat_workspace_write` alone: a memory
 *   contract watching a draft key never fired when an agent wrote the draft, and an open memory view
 *   did not show the agent's work until a reload.
 *
 *   WHY IT IS NOT services/memory/write.ts. A workspace record obeys a rule a general memory write
 *   must not: ONE owner per key. Current state (`.draft`, `.latest`, the meta records) belongs to the
 *   member's GHII whoever wrote it, and a copy of the same key left under a second identity is
 *   collapsed away, because the workspace read path resolves a key across owners and a forked key
 *   makes it pick between two answers. writeMemoryRecord deliberately leaves both copies standing and
 *   reports the second as `shadowedBy`, so routing this path through it would undo the rule.
 *   services/memory/ceilings.ts and services/workspace/operations/write-guards.ts both say so already; this file
 *   is where the write those two guard actually lives, so the fan-out can be shared even though the
 *   record shape cannot.
 *
 *   The delete is here for the same reason: `aimeat_workspace_object_delete` and
 *   POST /v1/organisms/:id/workspace/records/delete remove the same family of keys under the same
 *   own-or-same-owner rule, and the batch route still carries its own copy of the predicate.
 * @structure
 *   - findWorkspaceRecord() — the freshest record at an exact key, whichever identity owns it
 *   - writeWorkspaceRecord() — the one-owner-per-key write, the fork collapse, and the fan-out
 *   - deleteWorkspaceInstance() — one instance's whole family (bare / .draft / .latest / .version.N)
 *   - dropDeletedDocumentMarks() — a deleted document's shared fingerprint and content risk marks
 * @usage
 *   const prev = await findWorkspaceRecord(storage, key);
 *   await writeWorkspaceRecord({ storage, config }, { key, value, owner: ownerGhii, prev });
 * @version-history
 *   2027-01-02 — A workspace record an app writes under its grant names the app (writtenByApp).
 *   2026-12-29 — deleteWorkspaceInstance takes `by`: the owner is told when an agent deletes a record it may not
 *     read (classification/unread-delete.ts).
 *   2026-12-27 — findWorkspaceRecord moved to place/find-record.ts (folder boundaries).
 *   2026-12-26 — `ifVersion: null` counts a copy of any holder at the moment of the write: two people who
 *     created one new record at once each stored a copy, and both were told that theirs landed.
 *     `perHolder` for a key that may be held once per holder (security review portion 62).
 *   2026-12-23 — A write that leaves one copy of several puts the content risk entries of all the others in
 *     the bin: only the freshest copy's was carried, and the rest stayed in the list of what waits (security
 *     review portion 41).
 *   2026-12-23 — The content risk entry of a deleted copy stays with the copy while it is in the bin: a
 *     delete and a restore ended a hold. The entry is kept per holder (content-record/risk-holder.ts): a delete
 *     leaves another member's as it is, and a write that gives the key another holder takes it along
 *     (security review portion 41).
 *   2026-12-16 — dropDeletedDocumentMarks removes the content risk entry of a deleted draft and bare copy,
 *     which the workspace's record now keeps (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   2026-12-13 — The memory change event names the written key (decision 7 of 2026-12-13).
 *   2026-12-13 — The compare-and-swap is decided on the copy the read found, whoever holds it:
 *     `ifVersion: null` is refused while another member's copy exists, and a version is compared with
 *     that copy (F-750542a4c1). deleteWorkspaceInstance reads every key of the instance with the
 *     value-free key read, where a 5000-row value read met sibling ids first (F-73eae25fb9). The
 *     fingerprint and risk-mark drop is dropDeletedDocumentMarks(), run by the callers of both deletes
 *     with this node's id from the configuration (records-delete-op.ts afterRecordsGone, C7), where it
 *     took the id from the text after the caller's last '@'.
 *   2026-12-11 — deleteWorkspaceInstance tells the workspace's live domain (emitWorkspaceChange), naming
 *     the published copy when it went: aimeat_workspace_object_delete told no open page of the workspace.
 *   2026-12-06 — deleteWorkspaceInstance and workspaceInstanceHasRows take `manager`: an organism owner
 *     or admin, or the workspace's creator, also removes the copies the organism holds, which belong to
 *     no account (services/place/own-namespace.ts); isInstanceRowOf answers for both.
 *   2026-12-06 — workspaceInstanceHasRows: whether deleteWorkspaceInstance has a row to remove, asked before
 *     the team approval gate (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   2026-12-05 — A write over a copy the organism holds drops that copy's writer tag.
 *   2026-11-20 — afterMemoryWrite gets the value's size, for the value signals (services/value/signal-buffer.ts).
 *   2026-11-04 — requireCas() deleted: setMemoryIfVersion and createMemoryIfAbsent are required on
 *     Storage, so the guarded write calls them directly (codebase analysis 2026-11-03, item D-e).
 *   v1.4.0 — 2026-11-03 — deleteWorkspaceInstance also removes the document's shared fingerprint
 *     once no copy of its published version is left (services/content/internal/shared-profile.ts).
 *   v1.3.0 — 2026-09-29 — A landed record is scheduled for write-time classification
 *     (services/classification/classify-on-write.ts, TARGET-082 V3).
 *   v1.2.0 — 2026-09-24 — `onLanded`: what the caller stores only if the record lands, run after the
 *     store took it and before the collapse and the fan-out. The workspace draft door stores the
 *     draft's provenance record there, so a write that loses its compare-and-swap leaves none.
 *   v1.1.0 — 2026-09-02 — `ifVersion`: the write can be a compare-and-swap, and it reports whether it
 *     landed. In-place document edits (append, section replace) read, compute and write, and without
 *     this two sessions editing one spec would silently lose one of the two.
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 8). The write, the collapse and the family
 *     delete move out of src/mcp/workspaces.ts; the fan-out every other write surface runs
 *     (afterMemoryWrite) comes with them, so an agent's workspace write stops being silent.
 */
import { valueBytes } from '../value/signal-buffer.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { collapseKeyTo } from '../place/record-helpers.js';
import { afterMemoryWrite } from '../memory/write.js';
import { emitChange, emitWorkspaceChange, workspaceOfKey } from '../event-bus.js';
import { isSameOwner } from '../../utils/gaii.js';
import { appOfWrite } from '../app-record/app-space-identity.js';
import { classifyAfterWrite } from '../classification/classify-on-write.js';
import type { ContentReader } from '../classification/reader.js';
import { recordItem, removedOf, unreadBy, tellOwnerOfUnreadDelete } from '../classification/unread-delete.js';
import { workspaceDocOfKey, sharedProfilePrefixOf, systemOwnerOf } from '../place/shared-profile-key.js';
import { binGoneRiskEntries, carryRiskEntries } from '../content-record/risk-holder.js';
import { logger } from '../../utils/logger.js';
import { withoutWriterTag, isAnOrganismNamespace } from '../place/own-namespace.js';
import { findWorkspaceRecord } from '../place/find-record.js';

export interface WorkspaceWriteDeps {
    storage: Storage;
    config: AimeatConfig;
}

export interface WorkspaceRecordWrite {
    key: string;
    value: unknown;
    /** The identity this key belongs to. One owner per key: content and current state use the
     *  member's GHII, and meta that must stay under a specific identity names it here. */
    owner: string;
    /**
     * The record this write replaces, when the caller already read it. Pass `null` to assert the key
     * is new (a fresh instance, a fresh workspace); leave it out and the lookup happens here.
     */
    prev?: MemoryRecord | null;
    /** The provenance record for THIS value. Attached, never inherited from `prev`: new bytes are a
     *  new claim, and content-free meta writes make no claim at all. */
    aiProvenanceId?: string;
    /**
     * WHO is writing — a GHII, a GAII or a GEAI. Not the same as `owner`, which is the namespace it
     * lands in: an agent writing a workspace record on its member's behalf is the member's owner and
     * the agent's hand, and the write tally exists to tell those apart. Omitted means the caller
     * cannot name a principal, and then nothing is counted rather than something wrong being.
     */
    principal?: string;
    /**
     * COMPARE-AND-SWAP. Omit for the historical behaviour, which is last-write-wins: the caller
     * replaces the whole value and does not care what was there.
     *
     * A number means "land this only if the stored record is still at that version"; `null` means
     * "only if the key is still absent". Both refuse by returning `{ written: false }` having
     * written NOTHING, so a caller that read, computed and lost the race re-reads and recomputes on
     * top of the winner instead of over it.
     *
     * This exists for the in-place document edits, and it is the difference between two sessions
     * appending to one spec and one of them silently disappearing. Do not simplify it back into a
     * read-then-write: the read and the write are two round trips, and everything that matters here
     * happens between them.
     */
    ifVersion?: number | null;
    /**
     * With `ifVersion: null`: the key may be held once per holder, so only the writer's own row counts as
     * "there already". For a record a person files under their own identity or their agent's, such as a
     * request for access. Left out, any holder's copy counts, the rule of workspace content.
     */
    perHolder?: boolean;
    /**
     * What the caller stores ONLY IF this record lands: run once the store has taken it, before the
     * fork collapse and before anything is told about the write, and never when a compare-and-swap
     * refused it. The provenance record the value names by `aiProvenanceId` is the case it exists
     * for: the store is append-only, so a record about bytes that never landed cannot be taken back.
     */
    onLanded?: () => Promise<void>;
}

/** What a write did. `written: false` means a compare-and-swap refused and nothing was stored. */
export interface WorkspaceWriteOutcome {
    written: boolean;
    /** The version now at the key: the one this write created, or the one that beat it. */
    version: number;
}

/**
 * Write one workspace record under a single owner, collapse any copy of the key left under another
 * identity, then run everything a memory write sets off.
 *
 * Attribution costs nothing here: the immutable `.version.N` snapshots and the activity timeline
 * keep the writing agent's GAII, so holding current state under the member GHII loses no history.
 *
 * With `ifVersion` the store is a compare-and-swap and the write may be REFUSED — check the
 * outcome. Nothing after the swap runs when it was refused: no collapse, no change event, no
 * fan-out, because nothing was stored and announcing a write that did not happen is its own defect.
 */
export async function writeWorkspaceRecord(
    deps: WorkspaceWriteDeps,
    input: WorkspaceRecordWrite,
): Promise<WorkspaceWriteOutcome> {
    const { storage } = deps;
    const prev = input.prev === undefined ? await findWorkspaceRecord(storage, input.key) : input.prev;
    const now = new Date().toISOString();
    const writtenByApp = await appOfWrite(storage, deps.config.nodeId);
    const record = {
        key: input.key,
        ownerGaii: input.owner,
        value: input.value,
        visibility: prev?.visibility ?? 'private',
        // Without the writer tag of a copy the organism held: this write has its own writer, the
        // holder it lands under (services/place/own-namespace.ts).
        tags: withoutWriterTag(prev?.tags),
        ttlHours: null,
        ...(input.aiProvenanceId ? { aiProvenanceId: input.aiProvenanceId } : {}),
        ...(writtenByApp ? { writtenByApp } : {}),
        version: prev ? prev.version + 1 : 1,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
    };

    if (input.ifVersion !== undefined) {
        // The guarded path. `null` is "only if still absent", which is the FIRST write of a key,
        // where there is no version to compare against — without it two sessions starting the same
        // draft at the same moment would each believe they created it.
        //
        // The record is read across owners (prev), so the swap is decided on that copy too. A swap on
        // the writer's own row alone inserted "only if absent" beside another member's copy and then
        // collapsed it away, and refused a matching version on every retry because the writer held
        // no row (security audit 2026-12-13, F-750542a4c1). Another owner's copy at the expected
        // version is claimed first, by writing the new value over it on that version, so a second
        // writer at the same version loses; the value then moves to the writer and the copy is
        // collapsed below, as every workspace write does.
        // "Only if absent" is asked again inside the write: the first writes of one key take turns, because
        // the insert alone sees the writer's own row and not a copy another member stored after `prev` was
        // read (publish-store.ts does the same for the first publishes of a space).
        let swapped: unknown;
        let standing = prev?.version ?? 0;
        if (input.ifVersion === null) {
            swapped = prev ? null : input.perHolder ? await storage.createMemoryIfAbsent(record) : await storage.transaction(async () => {
                await storage.lockAppSpaceWrites(`workspace-first-write:${input.key}`);
                const there = (await storage.getMemoryByKeysAnyOwner([input.key])).filter(r => !r.archived);
                if (!there.length) return storage.createMemoryIfAbsent(record);
                standing = Math.max(...there.map(r => r.version));
                return null;
            });
        } else if (prev && prev.ownerGaii !== input.owner) {
            const expected = input.ifVersion;
            swapped = prev.version !== expected ? null : await storage.transaction(async () => {
                if (!await storage.setMemoryIfVersion({ ...record, ownerGaii: prev.ownerGaii }, expected)) return null;
                return storage.setMemory(record);
            });
        } else {
            swapped = await storage.setMemoryIfVersion(record, input.ifVersion);
        }
        if (!swapped) return { written: false, version: standing };
    } else {
        await storage.setMemory(record);
    }
    // Landed: what the caller stores only if it did, before anything below reads or announces it.
    if (input.onLanded) await input.onLanded();

    if (prev && prev.ownerGaii !== input.owner) {
        await collapseKeyTo(storage, input.key, input.owner);
        // The document has another holder now; what was decided on its content risk marks goes with it. The
        // entries of the copies of other holders go into the bin with those copies.
        await carryRiskEntries(storage, deps.config.nodeId, [{ key: input.key, from: prev.ownerGaii, to: input.owner }])
            .then(() => binGoneRiskEntries(storage, deps.config.nodeId, [input.key]))
            .catch((e: unknown) => logger.warn('workspace write: the content risk entry stays with the earlier holder', { error: String((e as Error)?.message ?? e) }));
    }

    // What the write sets off, which is the half this path used to skip. POST /v1/memory has emitted
    // the memory change and run the fan-out since both existed; a workspace draft written through a
    // tool call did neither, so a Tracked Response watching the key stayed quiet, an event-triggered
    // workflow never started, a subscribed ecosystem app was never told, and the record waited for
    // the next scheduled federation sync. Same act, same consequences, whichever door it came in.
    emitChange('memory', undefined, [input.key]);
    // Write-time classification (TARGET-082 V3): scheduled, never awaited, nothing while it is off.
    classifyAfterWrite(deps, input.owner, input.key, input.value);
    // The value's size, so the value signals tell a correction from a publish as it was
    // (services/value/signal-buffer.ts).
    await afterMemoryWrite(deps, input.owner, input.key, !!prev, input.principal, undefined, { bytes: valueBytes(input.value) });
    return { written: true, version: record.version };
}

/**
 * Delete one workspace instance's whole family: the bare key (an un-suffixed write, which the
 * workspace read surfaces as the current value), `.draft`, `.latest` and every `.version.N`.
 *
 * The prefix carries no trailing dot so the bare key is caught too; the per-row guard then excludes
 * sibling instances like `${base}0` or `${base}-x`, so only this exact id is ever touched. Records
 * owned by the caller or by one of their own agents go; another owner's do not — a member deletes
 * their own work and nobody else's.
 *
 * The keys are read with the value-free key read, every one of them, the read workspaceInstanceHasRows
 * makes. A value read of at most 5000 rows of the prefix met the sibling ids first (`${base}-1` sorts
 * before `${base}.latest`), so with enough siblings, or a long kept history, part of the instance
 * stayed while the delete answered success (security audit 2026-12-13, F-73eae25fb9).
 *
 * What a delete takes with it besides the rows (the document's marks and its section filing) is the
 * caller's to run once the rows are gone: services/workspace/records-delete-op.ts afterRecordsGone.
 *
 * `by` is the caller's reader: an agent that removes a record it may not read tells the owner
 * (services/classification/unread-delete.ts).
 *
 * Returns how many keys were removed.
 */
export async function deleteWorkspaceInstance(
    storage: Storage,
    args: { base: string; callerGhii: string; manager?: boolean; by?: { reader: ContentReader; config: AimeatConfig } },
): Promise<number> {
    const { base, callerGhii, by } = args;
    const rows = (await storage.listMemoryKeysByPrefix(base)).filter(r => isInstanceRowOf(base, callerGhii, r, args.manager === true));
    const unread = await unreadBy(by?.reader, rows.map(r => recordItem(r, base)));
    const removed: typeof rows = [];
    let publishedGone = false;
    for (const r of rows) {
        if (await storage.deleteMemory(r.ownerGaii, r.key)) {
            removed.push(r);
            if (r.key === `${base}.latest`) publishedGone = true;
        }
    }
    const deleted = removed.length;
    if (by) await tellOwnerOfUnreadDelete({ storage, config: by.config }, by.reader, removedOf(unread, removed));
    if (deleted) {
        // The workspace's open pages re-read: its members', and, when the published copy went, a
        // stream that follows the workspace's public share (ChangeEvent.publishedKey).
        const inWs = workspaceOfKey(base);
        if (inWs) emitWorkspaceChange(inWs.organismId, inWs.ws, publishedGone ? `${base}.latest` : undefined);
    }
    return deleted;
}

/** A row deleteWorkspaceInstance removes: this exact id (never a sibling such as `${base}0`), in one
 *  of its roles (the bare key, `.draft`, `.latest`, `.version.N`), owned by the caller or one of
 *  their own agents. A copy the organism holds belongs to no member: with `manager` (an organism owner
 *  or admin, or the workspace's creator, services/workspace/place-held.ts managesPlaceHeld) it is one too. */
function isInstanceRowOf(base: string, callerGhii: string, r: { ownerGaii: string; key: string }, manager = false): boolean {
    if (r.key !== base && !r.key.startsWith(`${base}.`)) return false;              // exclude sibling ids
    const placeHeld = manager && isAnOrganismNamespace(r.ownerGaii);
    if (!placeHeld && r.ownerGaii !== callerGhii && !isSameOwner(r.ownerGaii, callerGhii)) return false;
    const role = r.key === base ? '' : r.key.slice(base.length + 1);                // '' = the bare key
    return role === '' || role === 'draft' || role === 'latest' || /^version\.\d+$/.test(role);
}

/**
 * True when deleteWorkspaceInstance has a row to remove, from a key read that loads no value. Asked
 * before the team approval gate, so no lead is asked about a delete that removes nothing. The key read
 * sees every row the value read sees (and rows past their time limit too), so false here means the
 * delete would remove nothing: a caller that gets false answers so and stops.
 */
export async function workspaceInstanceHasRows(storage: Storage, args: { base: string; callerGhii: string; manager?: boolean }): Promise<boolean> {
    return (await storage.listMemoryKeysByPrefix(args.base)).some(r => isInstanceRowOf(args.base, args.callerGhii, r, args.manager === true));
}

/**
 * The shared fingerprint of a document goes when no copy of its published version is left
 * (services/content/internal/shared-profile.ts). The content risk marks of each copy (bare, draft, published) go
 * when that holder's own row is gone (content-record/risk-holder.ts); a copy of another member that stays keeps
 * its own. A copy goes into the bin, and so does what was decided on its marks: a restore brings both back.
 * The fingerprint is keyed by namespace and id, which the base alone cannot split, so the fingerprints
 * of the workspace are read once per workspace and matched on the document key they name. `nodeId` is this node's own
 * id, whose system identity holds both records. Called after a delete, for the instances it removed
 * rows of (services/workspace/records-delete-op.ts afterRecordsGone).
 */
export async function dropDeletedDocumentMarks(storage: Storage, nodeId: string, bases: string[]): Promise<void> {
    const owner = systemOwnerOf(nodeId);
    await binGoneRiskEntries(storage, nodeId, bases.flatMap(base => [base, `${base}.draft`, `${base}.latest`]));
    const goneByWs = new Map<string, { organismId: string; ws: string; latest: Set<string> }>();
    for (const base of bases) {
        const latest = `${base}.latest`;
        const at = workspaceDocOfKey(latest);
        if (!at || await findWorkspaceRecord(storage, latest)) continue;
        const k = `${at.organismId}\0${at.ws}`;
        const entry = goneByWs.get(k) ?? { organismId: at.organismId, ws: at.ws, latest: new Set<string>() };
        entry.latest.add(latest);
        goneByWs.set(k, entry);
    }
    for (const { organismId, ws, latest } of goneByWs.values()) {
        const { items } = await storage.listAllMemory({ prefix: sharedProfilePrefixOf(organismId, ws), limit: 5000 });
        for (const r of items) {
            const doc = (r.value as { doc?: { key?: unknown } } | null)?.doc;
            if (r.ownerGaii === owner && typeof doc?.key === 'string' && latest.has(doc.key)) await storage.deleteMemory(owner, r.key);
        }
    }
}
