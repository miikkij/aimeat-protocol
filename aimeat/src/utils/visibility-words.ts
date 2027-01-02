/**
 * @file src/utils/visibility-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words a memory record's or a stored file's visibility is written in, as values
 *   and as zod schemas, for every surface that validates one: the REST bodies (models/schemas.ts),
 *   the tool catalog (which imports nothing above utils/) and the routes. `organism:<organism id>`
 *   is the active members of one organism (plan doc-mvcn6c7e4e5q, V3.2/V3.3); who passes it is
 *   services/audience.ts, and the id grammar here is the one parseAudience reads.
 * @structure ORGANISM_ID_RE · ORGANISM_VISIBILITY_RE · isOrganismVisibilityWord · MEMORY_WRITE_VISIBILITIES · STORED_VISIBILITY_WORDS · memoryWriteVisibilitySchema · storedVisibilitySchema
 * @usage
 *   visibility: memoryWriteVisibilitySchema.optional()
 *   if (!storedVisibilitySchema.safeParse(v).success) → 400
 * @version-history
 *   v1.3.0 — 2027-01-02 — A memory write takes the six words a stored file takes, so the REST bodies and
 *     aimeat_memory_write read storedVisibilitySchema (Core DATA-06). memoryWriteVisibilitySchema stays for
 *     a write that has no place to name a workspace: the output of a schedule.
 *   v1.2.0 — 2026-11-09 — visibilityToZone and isAnonymousGaii moved here unchanged from
 *     routes/memory/shared.ts, so services/memory-patch reads them without importing a route.
 *   v1.1.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.0.0 — 2026-10-17 — Initial (plan doc-mvcn6c7e4e5q, V3.2 + V3.3).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../models/input-limits.js';

const ORGANISM_ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,127}';

/** An organism id as the node mints it (a UUID) or as tests and imports write it. */
export const ORGANISM_ID_RE = new RegExp(`^${ORGANISM_ID}$`);

/** `organism:<organism id>`. */
export const ORGANISM_VISIBILITY_RE = new RegExp(`^organism:${ORGANISM_ID}$`);

/** True for a well-formed `organism:<id>` (whether the organism exists is not decided here). */
export function isOrganismVisibilityWord(value: unknown): value is `organism:${string}` {
  return typeof value === 'string' && ORGANISM_VISIBILITY_RE.test(value);
}

/** The plain words of a write that has no place to name a workspace: a schedule's `output_visibility`. */
export const MEMORY_WRITE_VISIBILITIES = ['private', 'owner', 'group', 'members', 'public'] as const;

/** The plain words a memory write and a stored file take; `workspace` needs a binding (`workspace_refs`). */
export const STORED_VISIBILITY_WORDS = ['private', 'owner', 'group', 'workspace', 'members', 'public'] as const;

// Typed as the template literal it guarantees, so a parsed value is a StoredVisibility, not a string.
const organismWord = z.string().regex(ORGANISM_VISIBILITY_RE, 'organism:<organism id>').max(INPUT_LIMITS.id) as unknown as z.ZodType<`organism:${string}`>;

/** The visibility of a write that names no workspace: one of MEMORY_WRITE_VISIBILITIES or `organism:<id>`. */
export const memoryWriteVisibilitySchema = z.union([z.enum(MEMORY_WRITE_VISIBILITIES), organismWord]);

/** A memory record's or a stored file's visibility: one of STORED_VISIBILITY_WORDS or `organism:<id>`. */
export const storedVisibilitySchema = z.union([z.enum(STORED_VISIBILITY_WORDS), organismWord]);

/** Map memory visibility to DMZ zone (Phase 0.6). Moved from routes/memory/shared.ts, which re-exports it. */
export function visibilityToZone(visibility: string): 'private' | 'dmz' | 'federation' {
  switch (visibility) {
    case 'private': return 'private';
    case 'owner': return 'dmz';
    case 'group': return 'dmz';
    case 'workspace': return 'dmz'; // node-local: readable by workspace members, never federated
    case 'members': return 'dmz'; // node-local: never replicated to federation
    case 'public': return 'federation';
    // 'organism:<id>': node-local like members and workspace, never replicated to federation.
    default: return isOrganismVisibilityWord(visibility) ? 'dmz' : 'private';
  }
}

/** Anonymous agents (shared#anonymous@...) may only write to keys prefixed with "anonymous." Moved from routes/memory/shared.ts. */
export function isAnonymousGaii(gaii: string): boolean {
  return gaii.includes('#anonymous@');
}
