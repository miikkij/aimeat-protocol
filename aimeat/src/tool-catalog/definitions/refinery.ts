/**
 * @file refinery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refinery: the class packs, running one batch of a mail refinery definition, and
 *   following it. One slice of CLI_FALLBACK_TOOL_DEFINITIONS; re-assembled in order by definitions.ts.
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.1 — 2026-12-23 — aimeat_refinery_run says that nothing is filed when every message fails for a
 *     cause that is not the mail's (security review portion 42).
 *   v1.1.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.0.0 — 2026-09-29 — Initial (wish aimeat-refinery).
 */

import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const refineryTools = [
    {
        name: 'aimeat_refinery_classes',
        description: "The class packs a mail refinery sorts messages into: receipt, invoice, order, booking, job, system, support, newsletter and personal. Each says what the decision model is told the class is, whether a message of it is processed or only filed, and the fields an extraction reads from it (an invoice's vendor, amount, due date and reference, for example). A refinery definition names packs by id in its `classes`, or has classes of its own in the same shape. Read this before writing a definition, so the classes are ones the node already describes well.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Mail Refinery Class Packs', readOnlyHint: true, openWorldHint: false },
        // On `agent`: The mail refinery: a batch that reads, classifies and files a connected mailbox.
        surfaces: ['agent'],
        input: {},
    },
    {
        name: 'aimeat_refinery_run',
        description: "Run one batch of a mail refinery: read the next page of mail from where the last batch stopped, classify each message, read the fields its class names from the text and the PDF attachments, and file it as a row in the definition's workspace, in one of four queues (clear, unclear, unusable, skipped). The definition is the owner's memory record `<prefix>.config`: the mailbox (a connection id from aimeat_connection_list), the organism and workspace, the start date, the classes and the thresholds. It answers at once with the run; follow it with aimeat_refinery_status. It NEVER SENDS anything: approving a record and sending it on is a person's act in the app. A batch spends the owner's decision and model allowance for every message, so run one batch and report what it filed before running more. When every message fails for a cause that is not the mail's (no model key, the mailbox refusing), nothing is filed and the place in the mailbox stays, so the same mail is read again once the cause is fixed. message_ids runs exactly those messages again. Needs connections:read-through, ai:use, organism:rows and memory:write, all four; and the mailbox must be one YOU connected, because a connection belongs to the principal that made it.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Run a Mail Refinery Batch', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        // A refinery batch reads what is in a mailbox, and its progress names the subjects it read.
        // A run spends all four, as POST /v1/refinery/runs asks (REFINERY_RUN_SCOPES): offered on one word,
        // the tool was listed to an agent every call of which then failed (secaudit 2026-10, C3).
        scope: ['connections:read-through', 'ai:use', 'organism:rows', 'memory:write'],
        surfaces: ['agent'],
        input: {
            prefix: { type: 'string', required: true, description: 'Names the definition, `<prefix>.config`: lowercase letters, digits, - or _ (e.g. mail).' },
            message_ids: { type: 'array', description: 'Run exactly these messages again (at most 50), whether or not they already have rows.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
        },
    },
    {
        name: 'aimeat_refinery_status',
        description: 'How far a refinery batch is: running, done or failed; the step and the message it is on; the counts per queue; and the rows it filed, newest first. A failed run says why. A finished run is kept for an hour; after that the workspace rows and the `<prefix>.runs` record hold what it did.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Mail Refinery Batch Progress', readOnlyHint: true, openWorldHint: false },
        scope: 'connections:read-through',
        surfaces: ['agent'],
        input: {
            run_id: { type: 'string', required: true, description: 'The run id aimeat_refinery_run answered with.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
