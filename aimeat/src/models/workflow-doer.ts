/**
 * @file src/models/workflow-doer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who does a step of a workspace workflow: its type and its schema. Moved out of
 *   workflow-schemas.ts (max-file-lines), which re-exports the type, when a doer could also name a
 *   group of the organism (services/organism-groups/groups.ts).
 * @structure StepDoer · StepDoerSchema · GROUP_ID_RE
 * @usage import { StepDoerSchema, type StepDoer } from './workflow-doer.js';
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Moved from workflow-schemas.ts; a doer may name a group (`group`).
 */
import { z } from 'zod';

/** A group's id in its organism: a lowercase slug. */
export const GROUP_ID_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;

/**
 * Who does a step of a workspace workflow: a member by account name, whoever holds a role in the
 * organism, or the members of a group of the organism. An agent step and an ai step name a member
 * (the agent is that member's agent, the model call runs on that member's AI account); a question
 * names a member, a role or a group.
 */
export interface StepDoer { owner?: string; role?: 'admin' | 'member'; group?: string }

/** A doer names one member, one role or one group: never two of them, and never none. */
export const StepDoerSchema = z.object({
  owner: z.string().min(1).max(100).regex(/^[a-z0-9][a-z0-9_.-]*$/i, 'owner is an account name').optional(),
  role: z.enum(['admin', 'member']).optional(),
  group: z.string().max(60).regex(GROUP_ID_RE, 'group is the id of a group of the organism: a lowercase slug').optional(),
}).strict().refine(d => (d.owner ? 1 : 0) + (d.role ? 1 : 0) + (d.group ? 1 : 0) === 1, 'a doer names one member (owner), one role or one group');
