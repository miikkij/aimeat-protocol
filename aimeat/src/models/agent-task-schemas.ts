/**
 * @file agent-task-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Zod validation schemas for agent task CRUD and lifecycle operations
 * @version-history
 *   2026-12-26 -- A task's lists take at most 200 items each and an event's details 64 000 characters as JSON (security review U8, F-d3fd5f4cb7).
 *     An update asks it with taskListRefusal, so a longer stored list goes back when it does not grow.
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 *   v1.1.0 -- 2026-05-29 -- Add 'revision_requested' task status, 'outdated' todo status, and 'revision_requested' event type for the owner-requests-changes-to-proposed-todos flow.
 *   v1.2.0 -- 2026-05-30 -- Raise task description max length 4096 -> 10000 chars (create + update). The agent crew reads task.description as its primary prompt, so this is the field that needs room.
 *   v1.3.0 -- 2026-07-26 -- resources.files: a task can carry FILE references (an invoice PDF, a form)
 *     alongside knowledge packages and memory keys. File-shaped work is naturally a task, and the only
 *     way to hand an agent a document used to be a DM. Input is a reference plus an optional name; mime
 *     and size are resolved server-side from the stored file.
 *   v1.4.0 -- 2026-10-02 -- `start` on create ('automatic' | 'confirm'): how this one task starts,
 *     overriding the agent's own setting; `effects` on a todo: what the step will do that the owner
 *     must see first (spend, send_as_owner, delete). services/agent-task-rules.ts decides with both.
 *   v1.5.0 -- 2026-10-27 -- Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 */
import { z } from 'zod';
import { INPUT_LIMITS, boundedJson } from './input-limits.js';

/** The most items one list of a task holds: a task list, and the public day's statistics, read whole tasks. */
export const TASK_LIST_MAX = 200;

/**
 * A file handed to the agent WITH the task. `ref` is "<ownerGaii>/<key>" (a bare key means the
 * caller's own storage) — the same reference form ctx.files.read and DM attachments use. The bytes are
 * never carried here: at create time the server checks the file exists and that the CREATOR may read
 * it, and every later read is authorized as the agent doing the reading.
 */
export const TaskFileRefSchema = z.object({
  ref: z.string().min(1).max(700),
  name: z.string().max(256).optional(),
});

const TodoStatusSchema = z.enum(['pending', 'active', 'done', 'failed', 'skipped', 'outdated']);

/** What a step declares it will do that the owner must see first. Mirrors TASK_EFFECTS. */
export const TodoEffectsSchema = z.array(z.enum(['spend', 'send_as_owner', 'delete'])).max(3);

export const AgentTaskCreateSchema = z.object({
  title: z.string().min(1).max(256),
  description: z.string().max(10000).optional().default(''),
  scope: z.array(z.object({
    name: z.string().max(INPUT_LIMITS.name),
    value: z.string().max(INPUT_LIMITS.text),
    type: z.enum(['text', 'url', 'memory_key', 'number', 'cron']),
    description: z.string().max(INPUT_LIMITS.description).optional(),
  })).max(TASK_LIST_MAX).optional().default([]),
  rules: z.array(z.string().max(INPUT_LIMITS.description)).max(TASK_LIST_MAX).optional().default([]),
  verification: z.object({
    user_expects: z.string().max(INPUT_LIMITS.description),
    technical_checks: z.array(z.string().max(INPUT_LIMITS.description)).max(TASK_LIST_MAX),
  }).optional().default({ user_expects: '', technical_checks: [] }),
  resources: z.object({
    knowledge_packages: z.array(z.string().max(INPUT_LIMITS.key)).max(TASK_LIST_MAX).optional(),
    memory_keys: z.array(z.string().max(INPUT_LIMITS.key)).max(TASK_LIST_MAX).optional(),
    memory_prefixes: z.array(z.string().max(INPUT_LIMITS.key)).max(TASK_LIST_MAX).optional(),
    files: z.array(TaskFileRefSchema).max(20).optional(),
  }).optional(),
  todos: z.array(z.object({
    id: z.string().max(INPUT_LIMITS.id),
    order: z.number(),
    title: z.string().max(INPUT_LIMITS.title),
    description: z.string().max(INPUT_LIMITS.description).optional().default(''),
    environment: z.enum(['aimeat', 'agent']),
    environment_reason: z.string().max(INPUT_LIMITS.line).optional(),
    verification: z.string().max(INPUT_LIMITS.description).optional().default(''),
    estimate_minutes: z.number().optional(),
    status: TodoStatusSchema.optional().default('pending'),
    effects: TodoEffectsSchema.optional(),
  })).max(TASK_LIST_MAX).optional().default([]),
  // 'queued', because that is what the OTHER TWO DOORS have always defaulted to and because 'draft'
  // was, until POST .../queue existed, a state with no exit at all. A caller who omitted `status`
  // over REST got a task nothing could start, complete or advance, and the 409 that followed said
  // INVALID_STATE, which reads as a race rather than as a one-way door. Every in-house caller had
  // already worked around it by passing 'queued' explicitly — one of them with a comment saying it
  // was REQUIRED — which is what a wrong default looks like from the outside.
  //
  // This does not loosen the owner's review gate. 'queued' means visible to the agent, not started:
  // resolveAutoActivation() only runs the task on its own when the start decision says so: the
  // owner's standing answer for the agent (or for this task), never past the permission floor.
  // Everything else still waits for POST .../start. 'draft' remains available, now as an explicit choice rather than a trap.
  status: z.enum(['draft', 'queued']).optional().default('queued'),
  // How THIS task starts: 'automatic' (the agent proposes its plan and goes on) or 'confirm' (it
  // waits for the owner's OK). Absent = the agent's own setting. 'automatic' is refused unless the
  // caller may loosen the agent's leash (services/agent/task-write.ts), and the permission floor
  // holds a task for the owner whatever this says.
  start: z.enum(['automatic', 'confirm']).optional(),
  parent_task_id: z.string().max(INPUT_LIMITS.id).optional(),
  // One-live-commission guard. A caller that knows which job this is (a form submit id, a row id)
  // sends its own key; everyone else gets a server-derived fingerprint over agent + title +
  // description. `allow_duplicate` is the deliberate "yes, run this a second time in parallel".
  // Distinct from the platform's `Idempotency-Key` HEADER (middleware/idempotency.ts), which is a
  // UUID-keyed 24h replay cache of the whole response; this one asks "is this job already running?".
  idempotency_key: z.string().min(1).max(200).optional(),
  allow_duplicate: z.boolean().optional(),
});

export const AgentTaskUpdateSchema = z.object({
  title: z.string().min(1).max(256).optional(),
  description: z.string().max(10000).optional(),
  scope: z.array(z.object({
    name: z.string().max(INPUT_LIMITS.name),
    value: z.string().max(INPUT_LIMITS.text),
    type: z.enum(['text', 'url', 'memory_key', 'number', 'cron']),
    description: z.string().max(INPUT_LIMITS.description).optional(),
  })).optional(),
  rules: z.array(z.string().max(INPUT_LIMITS.description)).optional(),
  verification: z.object({
    user_expects: z.string().max(INPUT_LIMITS.description),
    technical_checks: z.array(z.string().max(INPUT_LIMITS.description)),
  }).optional(),
  resources: z.object({
    knowledge_packages: z.array(z.string().max(INPUT_LIMITS.key)).optional(),
    memory_keys: z.array(z.string().max(INPUT_LIMITS.key)).optional(),
    memory_prefixes: z.array(z.string().max(INPUT_LIMITS.key)).optional(),
    files: z.array(TaskFileRefSchema).max(20).optional(),
  }).optional(),
  todos: z.array(z.object({
    id: z.string().max(INPUT_LIMITS.id),
    order: z.number(),
    title: z.string().max(INPUT_LIMITS.title),
    description: z.string().max(INPUT_LIMITS.description).optional().default(''),
    environment: z.enum(['aimeat', 'agent']),
    environment_reason: z.string().max(INPUT_LIMITS.line).optional(),
    verification: z.string().max(INPUT_LIMITS.description).optional().default(''),
    estimate_minutes: z.number().optional(),
    status: TodoStatusSchema.optional().default('pending'),
    completed_at: z.string().max(INPUT_LIMITS.id).optional(),
    effects: TodoEffectsSchema.optional(),
  })).optional(),
});

/** The lists a stored task holds, by the name each has in a request. */
interface StoredTaskLists {
  todos?: readonly unknown[]; scope?: readonly unknown[]; rules?: readonly unknown[];
  verification?: { technicalChecks?: readonly unknown[] };
  resources?: { knowledgePackages?: readonly unknown[]; memoryKeys?: readonly unknown[]; memoryPrefixes?: readonly unknown[] };
}

/**
 * Why an update of a task's lists is not stored, or null. The limit is for a list that grows: one stored
 * over TASK_LIST_MAX goes back with a step marked done, or shorter. The schema cannot see the stored task.
 */
export function taskListRefusal(body: z.infer<typeof AgentTaskUpdateSchema>, stored: StoredTaskLists): string | null {
  const lists: Array<[string, readonly unknown[] | undefined, readonly unknown[] | undefined]> = [
    ['todos', body.todos, stored.todos], ['scope', body.scope, stored.scope], ['rules', body.rules, stored.rules],
    ['verification.technical_checks', body.verification?.technical_checks, stored.verification?.technicalChecks],
    ['resources.knowledge_packages', body.resources?.knowledge_packages, stored.resources?.knowledgePackages],
    ['resources.memory_keys', body.resources?.memory_keys, stored.resources?.memoryKeys],
    ['resources.memory_prefixes', body.resources?.memory_prefixes, stored.resources?.memoryPrefixes],
  ];
  const over = lists.find(([, next, had]) => (next?.length ?? 0) > Math.max(TASK_LIST_MAX, had?.length ?? 0));
  return over ? `${over[0]} takes at most ${TASK_LIST_MAX} items (you sent ${over[1]!.length}).` : null;
}

export const AgentTaskEventSchema = z.object({
  type: z.enum(['started', 'progress', 'todo_completed', 'todo_failed',
    'memory_write', 'extension_install', 'app_publish',
    'verification', 'completed', 'failed', 'message',
    'revision_requested']),
  message: z.string().min(1).max(4096),
  details: boundedJson(z.record(z.string(), z.unknown())).optional(),
});

// POST /v1/agents/:name/tasks/:id/rate -- peer/owner review of a completed
// task's deliverable. The `context` enum is the quality "dimension"
// (factual/creative/...). For the factual family
// (factual/research/code/summarization) an agent rating must set
// source_grounded=true; the endpoint hard-gates ungrounded agent ratings there
// so stars measure faithfulness, not showiness. Human-owner ratings are exempt.
export const RatingContextSchema = z.enum([
  'factual', 'creative', 'code', 'planning',
  'summarization', 'research', 'communication', 'other',
]);

export const AgentTaskRateSchema = z.object({
  stars: z.number().int().min(1).max(5),
  context: RatingContextSchema,
  comment: z.string().max(2048).optional(),
  source_grounded: z.boolean().optional().default(false),
  unsupported: z.number().int().min(0).optional(),
  evaluated_model: z.string().max(128).optional(),
  // Free-form eval context (temperature, top_p, max_tokens, tokens, cost, ...).
  // Stored on the rating for later slicing; size-capped in the route handler.
  metadata: z.record(z.string(), z.unknown()).optional(),
});

// PATCH /v1/agents/:name/tasks/:id/triage -- owner moves a task between the
// Tasks-tab buckets. 'kept' -> Keep, 'archived' -> Archive, null -> back to the
// default (Recent / auto-archive).
export const AgentTaskTriageSchema = z.object({
  triage: z.enum(['kept', 'archived']).nullable(),
});

export const AgentTaskTodoUpdateSchema = z.object({
  status: TodoStatusSchema,
  completed_at: z.string().max(INPUT_LIMITS.id).optional(),
});

// POST /v1/agents/:name/tasks/:id/request-changes -- owner sends a free-text
// change request about a proposed todo list. The endpoint marks the existing
// todos 'outdated', flips the task to 'revision_requested', appends a
// matching task event, and pushes the message to the agent so it can revise.
export const AgentTaskRequestChangesSchema = z.object({
  message: z.string().min(1).max(4096),
});
