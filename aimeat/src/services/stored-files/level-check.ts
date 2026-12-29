/**
 * @file src/services/stored-files/level-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the level of a stored file must meet before the file is stored: a visibility word the
 *   column holds, a workspace for a workspace file, a group for a group file, and a membership for an
 *   organism's file. Asked by the shared write and the presigned mint (write.ts), and the group half by
 *   the routes that check a request before them. Moved from write.ts by pure extraction (800-line limit).
 * @structure KeyRefusal · groupBindingRefusal · levelRefusal · newLevelRefusal
 * @usage const refused = await newLevelRefusal(storage, ownerGaii, key, visibility, groupId, workspaceRef);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Extracted from write.ts, whose version history holds the earlier changes.
 */
import type { Storage } from '../../storage/interface.js';
import { STORED_VISIBILITY_WORDS } from '../../utils/visibility-words.js';
import { groupKnownTo } from '../sharing-groups/reach.js';
import { organismVisibilityRefusal, isStoredVisibility, type OrganismVisibilityRefusal } from '../place/visibility.js';
import { unknownGroupRefusal } from '../../storage/memory-sharing.js';

/**
 * The refusals the key fence and the level checks can produce. Narrower than the write's and the delete's
 * result types on purpose, so it is assignable to both, and neither route can be handed a refusal code it
 * does not answer for.
 */
export interface KeyRefusal {
    ok: false;
    status: number;
    code: 'INVALID_INPUT' | 'FORBIDDEN';
    message: string;
}

/**
 * A group file names its group. Stored without one it is readable by nobody but its owner
 * (consent.ts answers missing_group_id), and the uploader learns nothing, so it is refused here with
 * what to send instead. Exported for the upload routes that check a request before the shared write:
 * POST /v1/memory/files and the chunked init. The value may come straight from a JSON body, so anything
 * but a non-blank string names no group, and an id with no group behind it answers group_not_found on
 * every read, so it is refused as well. So is a group `writer` neither owns nor is in, unless the file at
 * `key` has that group already: a rewrite adds no reader. That file is read only after a refusal.
 */
export async function groupBindingRefusal(
    storage: Pick<Storage, 'getSharingGroup' | 'getStorageFileMeta'>, visibility: unknown, groupId: unknown, writer: string, key: string,
): Promise<KeyRefusal | null> {
    if (visibility !== 'group') return null;
    if (typeof groupId === 'string' && groupId.trim()) {
        const unknown = await unknownGroupRefusal(storage, visibility, groupId, groupKnownTo(writer));
        if (!unknown || (await storage.getStorageFileMeta(writer, key))?.groupId === groupId) return null;
        return { ok: false, ...unknown };
    }
    return {
        ok: false, status: 400, code: 'INVALID_INPUT',
        message: 'visibility "group" requires group_id, the id of a sharing group whose members will read the file '
            + '(aimeat_group_list or GET /v1/groups lists yours). Without a group the file opens to nobody. '
            + 'To share it with a workspace, send visibility "workspace" with workspace_refs. To keep it to yourself, send "private".',
    };
}

/**
 * A level the visibility column may hold, and a workspace file that names its workspace. Asked by the
 * write and the presigned mint on the level the node settled on, so every upload door refuses a word
 * no reader understands (the file was stored and then opened to its owner alone) and gives no URL for a
 * workspace file that could not land (review in portions, unit M2).
 */
export function levelRefusal(visibility: unknown, workspaceRef: string | undefined): KeyRefusal | null {
    if (visibility === undefined) return null;
    if (!isStoredVisibility(visibility)) {
        return {
            ok: false, status: 400, code: 'INVALID_INPUT',
            message: `visibility must be one of: ${STORED_VISIBILITY_WORDS.join(', ')}, or "organism:<organism id>"`,
        };
    }
    if (visibility === 'workspace' && !workspaceRef) {
        return {
            ok: false, status: 400, code: 'INVALID_INPUT',
            message: 'visibility "workspace" requires workspace_refs (or workspace_ref) as one or more "<organismId>/<workspaceId>"',
        };
    }
    return null;
}

/**
 * What a level the writer named, or the node's default gave, must meet: a level the column holds with its
 * workspace, a group file's group, and an organism that the account owning the namespace is an active
 * member of. Asked by the write and the presigned mint; not of the level a replaced file keeps, which
 * adds no reader.
 */
export async function newLevelRefusal(
    storage: Storage, ownerGaii: string, key: string, visibility: string, groupId: string | undefined, workspaceRef: string | undefined,
): Promise<KeyRefusal | ({ ok: false } & OrganismVisibilityRefusal) | null> {
    const refused = levelRefusal(visibility, workspaceRef) ?? await groupBindingRefusal(storage, visibility, groupId, ownerGaii, key);
    if (refused) return refused;
    const audience = await organismVisibilityRefusal(storage, visibility, { identity: ownerGaii });
    return audience ? { ok: false, ...audience } : null;
}
