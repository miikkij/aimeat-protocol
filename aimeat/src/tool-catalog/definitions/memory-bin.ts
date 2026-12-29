/**
 * @file src/tool-catalog/definitions/memory-bin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog definitions of aimeat_memory_delete and aimeat_memory_restore: a record into
 *   the bin, a look at what a deleted one holds, and the way back. Kept out of schedules-tasks-memory.ts,
 *   which is near the max-file-lines boundary, and spread back into it right after aimeat_memory_write.
 * @structure memoryBinTools — two definitions
 * @usage import { memoryBinTools } from './memory-bin.js';  // spread in place
 * @version-history
 *   v1.0.0 — 2026-12-29 — Extracted from schedules-tasks-memory.ts; aimeat_memory_restore takes `preview`.
 */

import { flexibleBoolean } from '../input-schemas.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const memoryBinTools = [
    {
        name: 'aimeat_memory_delete',
        description: 'Delete one of your memory entries. It is NOT gone at once: it leaves every read immediately (by key, in lists, in searches) and stays takeable back for a grace window the node sets, after which it is removed for good. The answer tells you the moment that window closes. Deleted entries take no room in the quota, but when they fill one more quota the oldest go earlier, as your owner writes or an agent with memory:purge does. Use aimeat_memory_restore to change your mind. This node deliberately had no delete for a long time - a value could be emptied but never removed - and the window is how that caution survives.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // destructiveHint TRUE even though a delete is takeable back for the grace window: the client
        // showing this hint is asking whether to warn a person, and "it can be undone for a few days"
        // is not the same promise as "nothing is lost". Restore is the opposite — it only ever puts
        // something back — and repeating it changes nothing, so it is idempotent.
        annotations: { title: 'Delete Memory Entry', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // `memory:delete` finally reaches a tool. It was a scope an owner could grant that no tool
        // anywhere asked for, so granting it did nothing for an agent using tools.
        scope: 'memory:delete',
        input: {
            key: { type: 'string', required: true, description: 'Exact memory entry key to delete.' },
            owner_scope: { type: 'boolean', description: "Also reach your sibling agents' namespaces, and the OWNER's own when you hold the memory:write-as-owner scope, not only your own.", zod: flexibleBoolean },
        },
    },
    {
        name: 'aimeat_memory_restore',
        description: 'Put back a memory entry you deleted, whole, as long as the grace window has not closed and it was not removed earlier to make room. Refused once the entry has been removed for good, which is the honest answer to whether you can still have it. Also refused, saying what to do, when putting it back is your owner\'s decision (a crew definition with a browser site list, the welcome page open to anyone). With `preview` it restores nothing and answers what the entry holds, whose it is and until when it can be put back.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Restore Deleted Memory Entry', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // RESTORE IS A WRITE, not a delete. Putting a record back into the working set is making it
        // exist again, and an agent trusted to remove things is not automatically trusted to make
        // them reappear under a name someone else may now be using.
        scope: 'memory:write',
        input: {
            key: { type: 'string', required: true, description: 'Exact memory entry key to put back.' },
            owner_scope: { type: 'boolean', description: "Also reach your sibling agents' namespaces, and the OWNER's own when you hold the memory:write-as-owner scope.", zod: flexibleBoolean },
            preview: { type: 'boolean', description: "true shows the deleted entry's content and restores nothing. Needs the memory:read scope; with owner_scope, another holder's entry is shown only when you could read it before it was deleted.", zod: flexibleBoolean },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
