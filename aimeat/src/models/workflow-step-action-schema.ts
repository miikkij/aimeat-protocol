/**
 * @file src/models/workflow-step-action-schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The zod schema of a workflow step's `action`, which models/workflow-schemas.ts puts
 *   into WorkflowStepSchema. Moved out of workflow-schemas.ts unchanged (max-file-lines).
 * @structure WorkflowStepActionSchema
 * @usage import { WorkflowStepActionSchema } from './workflow-step-action-schema.js';
 * @version-history
 *   v1.2.0 — 2026-12-12 — The `function` kind: call an AI function by name (workflow-function-step.ts; AI functions phase 2).
 *   v1.1.0 — 2026-12-09 — The `workflow` kind: run another workflow as a step (workflow-subflow.ts; landing L5).
 *   v1.0.0 — 2026-12-08 — Moved from workflow-schemas.ts unchanged (workflow pipelines plan, landing L2).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';
import { WorkflowAiStepActionSchema } from './workflow-ai-step.js';
import { StepDoerSchema } from './workflow-doer.js';
import { WorkflowChildActionSchema } from './workflow-subflow.js';
import { WorkflowFunctionStepActionSchema } from './workflow-function-step.js';

// A step's action: absent ⇒ the default agent-dispatch (back-compat). The two ecosystem kinds push
// to / invoke a GEAI over the tunnel and complete on the reply (onPushTerminal), never an agent task.
export const WorkflowStepActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent') }),
  // A prompt run on the owner's own model, here on the node (workflow-ai-step.ts).
  WorkflowAiStepActionSchema,
  // Another workflow, run at the version the step is bound to (workflow-subflow.ts).
  WorkflowChildActionSchema,
  // One AI function, called by name as the run's principal (workflow-function-step.ts).
  WorkflowFunctionStepActionSchema,
  z.object({
    kind: z.literal('export-out'),
    geai: z.string().min(1).max(200),                 // the target GEAI (eco:{app}#{owner}@{node})
    capability: z.string().min(1).max(120).optional(),// the GEAI ingest capability (default '__deposit__')
    from: z.string().min(1).max(200),                 // owner memory key/glob whose value is pushed
  }),
  z.object({
    kind: z.literal('trigger-geai'),
    geai: z.string().min(1).max(200),
    capability: z.string().min(1).max(120),           // the GEAI capability to invoke
    input: z.record(z.string().max(120), z.unknown()).optional(),
  }),
  z.object({
    kind: z.literal('human-input'),
    question: z.object({
      header: z.string().min(1).max(80).optional(),
      prompt: z.string().min(1).max(2000),            // {var}-templated at ask time
      options: z.array(z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(500),
      })).min(1).max(20),
      multiSelect: z.boolean().optional(),
      allowOther: z.boolean().optional(),
    }),
    answer_to_key: z.string().min(1).max(400).optional(),
    /** The key whose CONTENT the person is being asked to read. See the type above — this is the
     *  only field on the engine that may upgrade a provenance record to 'editorial-control'. */
    reviews_key: z.string().min(1).max(400).optional(),
    on_timeout: z.enum(['fail', 'skip', 'default']).optional(),
    default_option: z.string().min(1).max(64).optional(),
    escalate: z.object({ after_min: z.number().int().min(1).max(10080), to: StepDoerSchema }).strict().optional(),
    work: z.enum(['choose', 'approve', 'answer', 'do', 'provide']).optional(),
    about_key: z.string().min(1).max(400).optional(),
  }),
  z.object({
    kind: z.literal('extension'),
    extension: z.string().min(1).max(120),            // must be installed by THIS workflow's owner
    action: z.string().min(1).max(120),               // an action id on that extension
    instance_id: z.string().min(1).max(120).optional(),
    // Handed to the sandbox as the action's input, {var}-templated at dispatch. Values are opaque to
    // the engine; only string leaves are templated, so numbers and booleans survive as themselves.
    input: z.record(z.string().max(120), z.unknown()).optional(),
    /** Owner-namespace key the action's return value is written to, so a signal can gate on it.
     *  See the type above for why an extension step needs this and an agent step does not. */
    result_to_key: z.string().min(1).max(400).optional(),
    /** `{ param: owner key }`: input fields filled from the owner's memory at dispatch. See the type. */
    input_from: z.record(z.string().min(1).max(64), z.string().min(1).max(400))
      .refine(m => Object.keys(m).length <= 20, 'input_from names at most 20 fields').optional(),
    /** Call the action repeatedly and merge the pages. See the type above for why a step needs it:
     *  a producer that caps at 500 rows on a set of 718 otherwise publishes five-sevenths of the
     *  data with nothing saying so. */
    paging: z.object({
      offset_param: z.string().min(1).max(64),
      page_size: z.number().int().min(1).max(10000),
      items_at: z.string().min(1).max(200),
      total_at: z.string().min(1).max(200).optional(),
      // Required, not defaulted. A producer that never reports completion must not loop forever,
      // and the author is the one who knows how big their data can get.
      max_pages: z.number().int().min(1).max(200),
    }).strict().optional(),
    /** Call once per value and merge — the other shape a real producer has. See the type above. */
    for_each: z.object({
      values: z.array(z.string().min(1).max(200)).min(1).max(200),
      param: z.string().min(1).max(64),
      items_at: z.string().min(1).max(200),
    }).strict().optional(),
  }),
  z.object({
    kind: z.literal('datapackage'),
    // Part of the permanent address, so it is a name rather than a sentence: the same shape the
    // publish route enforces.
    name: z.string().min(2).max(64).regex(/^[a-z0-9][a-z0-9-]*$/),
    /** The owner-namespace key an earlier step wrote (its `result_to_key`), {var}-templated. */
    from_key: z.string().min(1).max(400),
    /** Dotted path to the rows INSIDE that value — a producer answers with an envelope far more
     *  often than with a bare array. Omit when the value is the array itself. */
    rows_at: z.string().min(1).max(200).optional(),
    /** Column name -> dotted path inside each row. See the type above for why this is a mapping
     *  and not a script. */
    columns: z.record(z.string().min(1).max(64), z.string().min(1).max(200)).optional(),
    /** Several lists in one answer as ONE table with a discriminator. See the type above. */
    union: z.array(z.object({
      rows_at: z.string().min(1).max(200),
      columns: z.record(z.string().min(1).max(64), z.string().min(1).max(200)).optional(),
      set: z.record(z.string().min(1).max(64), z.string().max(200)).optional(),
    }).strict()).min(1).max(20).optional(),
    /** A declared Table Schema. Shape-checked by the publish service, which owns that contract;
     *  validating it twice, in two places, is how the two definitions drift apart. */
    schema: z.object({ fields: z.array(z.object({ name: z.string().min(1).max(INPUT_LIMITS.id), type: z.string().min(1).max(INPUT_LIMITS.id) }).loose()).min(1) }).loose().optional(),
    /** Required, and required here rather than only at publish: a workflow that discovers the
     *  contract at 06:00 has already lost the run it was written for. */
    changes: z.string().min(1).max(2000),
    title: z.string().min(1).max(200).optional(),
    description: z.string().min(1).max(2000).optional(),
    resource: z.string().min(2).max(64).regex(/^[a-z0-9][a-z0-9-]*$/).optional(),
    provenance: z.record(z.string().max(60), z.unknown()).optional(),
    retention_policy: z.object({ keep: z.number().int().min(0), unit: z.string().min(1).max(20) }).optional(),
  // STRICT, and this one is worth the sentence. Zod strips unknown keys by default, so a workflow
  // written for a newer node saves against an older one with a 200 and the field QUIETLY GONE — it
  // then fails at 06:00 with nobody told. That is not hypothetical: the `columns` mapping was
  // dropped exactly this way on the first production apply, and the workflow would have refused
  // every row for a week while reporting a successful save.
  //
  // The older step kinds are deliberately left lax: they are live surfaces with existing clients,
  // and tightening them is a behaviour change that belongs in its own decision. This one is new,
  // so it starts honest.
  }).strict(),
]);
