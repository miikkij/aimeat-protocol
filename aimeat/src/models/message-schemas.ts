/**
 * @file message-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Zod validation schemas for human↔human direct messaging — sending a message
 *   (markdown body + optional media attachment descriptors), the interactive-message payload
 *   (a federated AskUserQuestion: the question spec one way, the human's answers the other), and
 *   contact actions.
 * @structure MessageAttachmentInputSchema, InteractivePayloadSchema, MessageSendSchema
 * @usage import { MessageSendSchema } from '../models/message-schemas.js';
 * @version-history
 *   2026-12-30 -- MESSAGE_BODY_MAX: the body limit is one number, which a tracked response's reply uses too (security review portion 98, V3-2).
 *   2026-12-26 -- An answer set has at most 20 answers, and a broadcast carries questions only (security review U8, F-aa1c58539e).
 *   v1.7.0 -- 2026-10-21 -- Group chat: GroupCreateSchema, GroupMembersSchema, GroupLeaveSchema and
 *     GroupInvitationAnswerSchema for routes/message-groups.ts.
 *   v1.6.0 -- 2026-10-17 -- MessageSendAsOwnerSchema for POST /v1/messages/as-owner: no `interactive`, strict.
 *   v1.5.0 -- 2026-10-08 -- MessageSendSchema and BroadcastSendSchema take ai_provenance and
 *     ai_provenance_id (aiprov D5). The objects stripped them, so a REST or connector sender's
 *     declaration vanished and the message was stamped from the principal alone.
 *   v1.4.0 -- 2026-09-06 -- BroadcastSendSchema takes `subject`. Without it a broadcast could only
 *     open the nameless per-pair thread, so anyone who wanted a titled announcement looped the 1:1
 *     send instead and produced N threads with no shared id for a list to fold.
 *   v1.3.0 -- 2026-08-11 -- `to` accepts a named group address (support@operators) and is optional
 *     when conversation_id names a group thread: a reply into a group is addressed to the thread.
 *   Text limits raised — 2026-07-30 — prompts/labels to 10 000 and bodies to 200 000.
 *   v1.0.0 -- 2026-06-16 -- Initial creation for user-to-user messaging (layer 2: local messaging).
 *   v1.2.0 -- 2026-08-01 -- Voice messages: an attachment may carry `duration_seconds` and a
 *     `transcript`. Both are optional and additive, but the schema HAD to learn them — zod strips
 *     unknown keys, so a sender's transcript would otherwise have vanished silently between the
 *     request body and the stored record.
 *   v1.1.0 -- 2026-06-23 -- Interactive messages: InteractivePayloadSchema + `interactive` on send.
 */

import { z } from 'zod';
import { AiProvenanceBodyFields } from '../tool-catalog/ai-provenance-schema.js';

/** The most characters a message's body has. */
export const MESSAGE_BODY_MAX = 200_000;

/**
 * A media attachment descriptor supplied by the sender. The bytes are uploaded out-of-band via the
 * storage system; this only references them. `inline: true` means the body embeds it via cid:{id};
 * `id` is that cid handle. Full duplication / cross-node grant / quota handling is wired in a later
 * layer — here the descriptors are accepted and stored.
 */
export const MessageAttachmentInputSchema = z.object({
  storage_key: z.string().min(1).max(512),
  mime: z.string().min(1).max(128),
  size: z.number().int().nonnegative(),
  kind: z.enum(['image', 'audio', 'video', 'file']),
  name: z.string().max(256).optional(),
  inline: z.boolean().optional().default(false),
  id: z.string().min(1).max(64).optional(),
  /** Playing length of an audio/video attachment, measured by the sender's browser. Lets a thread
   *  show "0:14" before any bytes are fetched. */
  duration_seconds: z.number().nonnegative().max(86_400).optional(),
  /**
   * A transcript the SENDER attached. It travels with the message, so the recipient reads a voice
   * message without paying for their own transcription.
   *
   * `by` is accepted here only because the shape is shared with the stored record; the send path
   * overwrites it with 'sender'. A recipient's own transcript never arrives over the wire — it is
   * written to their own copy of the message and nowhere else.
   */
  transcript: z.object({
    text: z.string().max(20_000),
    by: z.enum(['sender', 'recipient']).optional(),
    model: z.string().max(128).optional(),
    lang: z.string().max(16).optional(),
    seconds: z.number().nonnegative().max(86_400).optional(),
    at: z.string().max(40).optional(),
  }).optional(),
});

// ── Interactive messages (federated AskUserQuestion) ──

/** One selectable option in an interactive question. */
export const InteractiveOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(2_000),
});

/** A single structured question (mirrors the AskUserQuestion shape). */
export const InteractiveQuestionSchema = z.object({
  id: z.string().min(1).max(64),
  header: z.string().min(1).max(80),
  prompt: z.string().min(1).max(10_000),
  options: z.array(InteractiveOptionSchema).min(1).max(20),
  multiSelect: z.boolean().optional().default(false),
  allowOther: z.boolean().optional().default(true),
  required: z.boolean().optional().default(false),
});

/** The human's answer to one question: chosen option ids + an optional freeform "Other" value. */
export const InteractiveAnswerSchema = z.object({
  selected: z.array(z.string().min(1).max(64)).max(20),
  other: z.string().max(2000).nullish(),
});

/** The most questions in one set, and so the most answers in one reply. */
const QUESTIONS_MAX = 20;

/** An agent asks: a question set. */
const InteractiveQuestionsSchema = z.object({
  role: z.literal('questions'),
  v: z.number().int().positive().optional().default(1),
  questions: z.array(InteractiveQuestionSchema).min(1).max(QUESTIONS_MAX),
  submitLabel: z.string().max(80).optional(),
});

/**
 * The optional structured payload on a direct message. `questions` = an agent asks the human; `answers`
 * = the human's reply (machine-readable picks; the body still carries a human-readable summary).
 */
export const InteractivePayloadSchema = z.discriminatedUnion('role', [
  InteractiveQuestionsSchema,
  z.object({
    role: z.literal('answers'),
    v: z.number().int().positive().optional().default(1),
    answersFor: z.string().min(1).max(64),
    answers: z.record(z.string().min(1).max(64), InteractiveAnswerSchema)
      .refine(a => Object.keys(a).length <= QUESTIONS_MAX, { message: `At most ${QUESTIONS_MAX} answers, the most questions a set holds.` }),
  }),
]);

export const MessageSendSchema = z.object({
  /**
   * Recipient: a human GHII (`owner@node`), an agent (`agent#owner@node`), an app
   * (`eco:app#owner@node`), or a NAMED GROUP address — `support@operators`, which reaches whoever
   * runs this node. Optional when `conversation_id` names an existing group thread, because a reply
   * into a group is addressed to the thread rather than to one of the people in it.
   */
  to: z.string().min(3).max(256).optional().default(''),
  /** GFM markdown body. May be empty when sending attachment-only. */
  body: z.string().max(MESSAGE_BODY_MAX).optional().default(''),
  /** Id of a message being replied to (same conversation). */
  reply_to: z.string().uuid().optional(),
  /** Continue a specific thread by id (e.g. an existing subject thread). Omit for the default pair thread. */
  conversation_id: z.string().min(8).max(64).optional(),
  /** Open a NEW subject thread with this title (a fresh conversation id is minted server-side). */
  subject: z.string().min(1).max(200).optional(),
  attachments: z.array(MessageAttachmentInputSchema).max(20).optional(),
  /** Interactive payload — a question set (agent asks) or the human's answers (reply). */
  interactive: InteractivePayloadSchema.optional(),
  /** The id of a mandate the sending agent shows to the recipient (services/mandate/present.ts). */
  mandate: z.string().min(1).max(5000).optional(),
  /** How the body was made, and an existing record to attach: what aimeat_dm_send takes. */
  ...AiProvenanceBodyFields,
}).refine(
  d => (d.body?.trim().length ?? 0) > 0 || (d.attachments?.length ?? 0) > 0 || d.interactive != null,
  { message: 'A message must have a body, an attachment, or an interactive payload' },
);

/**
 * POST /v1/messages/as-owner (routes/messages-as-owner.ts): what aimeat_dm_send_as_owner takes. No
 * `interactive`: an agent asks its questions in its own name with POST /v1/messages. Strict, so a
 * field the route does not take is refused rather than dropped.
 */
export const MessageSendAsOwnerSchema = z.object({
  to: z.string().min(3).max(256).optional().default(''),
  body: z.string().max(MESSAGE_BODY_MAX).optional().default(''),
  reply_to: z.string().uuid().optional(),
  conversation_id: z.string().min(8).max(64).optional(),
  subject: z.string().min(1).max(200).optional(),
  attachments: z.array(MessageAttachmentInputSchema).max(20).optional(),
  ...AiProvenanceBodyFields,
}).strict().refine(
  d => (d.body?.trim().length ?? 0) > 0 || (d.attachments?.length ?? 0) > 0,
  { message: 'A message must have a body or an attachment' },
);

// ── Group chat (routes/message-groups.ts) ──

/** `as_owner`: an agent acts in its owner's name, on the messages:send-as-owner scope. */
const GroupAsOwnerField = { as_owner: z.boolean().optional() };
const GroupMemberList = z.array(z.string().min(1).max(256)).max(63);

/** POST /v1/messages/groups: open a group with its first message. */
export const GroupCreateSchema = z.object({
  members: GroupMemberList.min(1),
  subject: z.string().trim().min(1).max(200),
  body: z.string().max(MESSAGE_BODY_MAX).refine(b => b.trim().length > 0, { message: 'A group opens with a first message' }),
  ...GroupAsOwnerField,
  ...AiProvenanceBodyFields,
}).strict();

/** POST /v1/messages/groups/:conversationId/members: the manager adds and removes. */
export const GroupMembersSchema = z.object({
  add: GroupMemberList.optional(),
  remove: GroupMemberList.optional(),
  ...GroupAsOwnerField,
}).strict().refine(d => (d.add?.length ?? 0) + (d.remove?.length ?? 0) > 0, { message: 'Name somebody to add or remove' });

/** POST /v1/messages/groups/:conversationId/leave */
export const GroupLeaveSchema = z.object({ ...GroupAsOwnerField }).strict();

/** POST /v1/messages/groups/:conversationId/invitation: accept or decline. */
export const GroupInvitationAnswerSchema = z.object({ accept: z.boolean(), ...GroupAsOwnerField }).strict();

// ── Broadcast / send-to-many ──

/** Send one message to many recipients (an explicit list and/or a Share Group's members). `mode`
 *  'announcement' = non-respondable (read-only); 'broadcast' = each recipient can reply (1:1 thread).
 *  An `interactive` payload makes it a poll fanned out to everyone. */
export const BroadcastSendSchema = z.object({
  to: z.array(z.string().min(3).max(256)).max(500).optional(),
  group_id: z.string().min(1).max(64).optional(),
  audience: z.enum(['node-users', 'federation-users']).optional(),  // OPERATOR-only (gated at the route)
  mode: z.enum(['broadcast', 'announcement']).optional().default('broadcast'),
  // A titled announcement opens a NAMED thread per recipient instead of dropping into the nameless
  // per-pair thread. Its absence is why a sender who wanted a title had to loop the 1:1 send instead,
  // and twenty untitled-but-separate threads is exactly what a broadcast exists to avoid.
  subject: z.string().min(1).max(200).optional(),
  body: z.string().max(MESSAGE_BODY_MAX).optional().default(''),
  attachments: z.array(MessageAttachmentInputSchema).max(20).optional(),
  /** A question set only, as aimeat_dm_broadcast takes: an answer goes to the one who asked. */
  interactive: InteractiveQuestionsSchema.optional(),
  ...AiProvenanceBodyFields,
}).refine(
  d => (d.to?.length ?? 0) > 0 || !!d.group_id || !!d.audience,
  { message: 'A broadcast needs recipients (to[], group_id, or audience)' },
).refine(
  d => (d.body?.trim().length ?? 0) > 0 || (d.attachments?.length ?? 0) > 0 || d.interactive != null,
  { message: 'A broadcast must have a body, an attachment, or an interactive payload' },
);

export type MessageSendInput = z.infer<typeof MessageSendSchema>;
export type MessageAttachmentInput = z.infer<typeof MessageAttachmentInputSchema>;
export type InteractivePayloadInput = z.infer<typeof InteractivePayloadSchema>;
export type InteractiveQuestionInput = z.infer<typeof InteractiveQuestionSchema>;
export type BroadcastSendInput = z.infer<typeof BroadcastSendSchema>;
