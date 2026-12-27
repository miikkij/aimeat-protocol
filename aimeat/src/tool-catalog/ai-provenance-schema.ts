/**
 * @file src/tool-catalog/ai-provenance-schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `ai_provenance` block every write tool accepts, as one zod schema (TARGET-058).
 *   It is the exact schema of the catalog's `ai_provenance` field (definitions/ai-provenance-note.ts),
 *   so both MCP surfaces register it through zodShapeFor(), and the connector's shell dispatch and the
 *   REST doors validate against it through src/mcp/ai-provenance-input.ts, which re-exports it.
 *
 *   `level` is required once the block is present, because a block that says nothing about level says
 *   nothing at all; everything else is optional detail the node records if offered and works out for
 *   itself if not. Identity is never in this shape: the node fills in who wrote it, which node and
 *   when.
 *
 *   Moved here unchanged from src/mcp/ai-provenance-input.ts on 2026-10-05 (secaudit 2026-10, M3): the
 *   catalog imports nothing above utils/ and models/, and the catalog is now where a field's exact
 *   schema lives.
 * @structure AiProvenanceBlockSchema · AiProvenanceBodyFields
 * @usage import { AiProvenanceBlockSchema } from '../ai-provenance-schema.js';
 * @version-history
 *   v1.5.0 — 2026-12-23 — model, provider, notes and a source's title, role and retrieved_at have the
 *     stored record's own limits, so an accepted block is always mintable (security review portion 38,
 *     F-0b0ffc752b).
 *   v1.4.0 — 2026-11-07 — `level` names `machine` (a program, no model) in its description.
 *   v1.3.0 — 2026-10-31 — Optional `rules_followed`: the generation rules a declarer followed for an
 *     image or a video it made elsewhere (services/ai-record/gen-rules.ts).
 *   v1.2.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.1.0 — 2026-10-08 — AiProvenanceBodyFields: ai_provenance and ai_provenance_id for a REST body
 *     schema to spread (aiprov D5).
 *   v1.1.0 — 2026-10-08 — Optional `media_kind`, `media_type` and `resembles_real`: a declaration can
 *     say a picture is a picture, so its label says so and the deep-fake rule can apply.
 *   v1.0.0 — 2026-10-05 — Moved from src/mcp/ai-provenance-input.ts v1.2.1 (secaudit 2026-10, M3).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../models/input-limits.js';
import {
  AI_PROVENANCE_LEVELS, AI_PROVENANCE_METHODS, AI_HUMAN_INVOLVEMENT, AiSourceUrlSchema,
  AI_MEDIA_KINDS, AI_RESEMBLES_REAL, MEDIA_TYPE_PATTERN,
} from '../models/ai-provenance-schemas.js';

/**
 * The longest name the stored record keeps (models/ai-provenance-schemas.ts `shortText`). A block
 * this schema accepts is always a record the mint accepts, so a wrong declaration is a 400 with the
 * field's name before the write, never an error from inside it. A blank field reads as left out.
 */
export const RECORD_SHORT_TEXT = 400;

const sourceInput = z.object({
  // The SAME scheme rule the stored record enforces, applied at the door. This field used to be a
  // bare `z.string()`: a declaration could carry `javascript:…`, the mint would then throw deep in
  // the service, and an author publishing an app got an opaque failure for an input the tool had
  // just accepted. One rule, stated once, refused where the caller can see it.
  url: AiSourceUrlSchema.describe('Where the material came from. Must be an http or https address.'),
  title: z.string().trim().max(RECORD_SHORT_TEXT).optional(),
  retrieved_at: z.string().trim().max(40)
    .refine((s) => s === '' || !Number.isNaN(Date.parse(s)), 'retrieved_at must be an ISO 8601 date-time')
    .optional().describe('ISO 8601 timestamp of when you fetched it.'),
  role: z.string().trim().max(RECORD_SHORT_TEXT).optional().describe("How it was used, e.g. 'primary' or 'background'."),
});

/** The declaration block. */
export const AiProvenanceBlockSchema = z.object({
  level: z.enum(AI_PROVENANCE_LEVELS).describe(
    "How much of this a model made. 'original' = a person wrote it, no model involved. "
    + "'assisted' = a person wrote it and a model edited or refined it. 'synthesized' = a model "
    + "combined real sources into new content at someone's direction. 'ai-generated' = a model "
    + "produced it. 'machine' = a program produced it with no model and no person writing it "
    + '(a sensor reading, an export from another system).'),
  method: z.enum(AI_PROVENANCE_METHODS).optional().describe(
    'Optional detail under level: how the content was produced.'),
  human_involvement: z.enum(AI_HUMAN_INVOLVEMENT).optional().describe(
    'Whether a person examined what the model produced. Only a step where someone reads the '
    + 'SUBSTANCE and can reject it counts: a skim, a spell-check or clicking publish is '
    + "'light-review' at most. Omitted means 'none'."),
  model: z.string().trim().max(RECORD_SHORT_TEXT).optional().describe(
    "The model that produced it, as the provider names it, e.g. 'anthropic/claude-opus-5'. "
    + 'When you made it, this is YOUR OWN model id: self-identify from your own configuration, never '
    + 'ask the person. Without it the record says only who served the model, never which one.'),
  provider: z.string().trim().max(RECORD_SHORT_TEXT).optional().describe(
    "Who served the model, when that is not obvious from its name — e.g. 'openrouter' in front of "
    + "someone else's model. Say it when you route through an intermediary, because 'which model' "
    + 'and "who ran it" are different questions and a reader tracing an output needs both.'),
  media_kind: z.enum(AI_MEDIA_KINDS).optional().describe(
    "What kind of thing this is: text | image | audio | video | code | data. It decides the label's "
    + 'words (a picture is not "this text") and whether the deep-fake rule applies, which covers '
    + 'image, audio and video only. Omitted: the node states text for text it stores, and nothing '
    + 'for bytes.'),
  media_type: z.string().trim().toLowerCase().regex(MEDIA_TYPE_PATTERN, 'media_type must be an IANA media type such as audio/mpeg')
    .max(INPUT_LIMITS.id).optional().describe("The IANA media type of the bytes, e.g. 'audio/mpeg' or 'image/png'."),
  resembles_real: z.enum(AI_RESEMBLES_REAL).optional().describe(
    'For image, audio or video: does it resemble a real person, place, object or event (a cloned '
    + "voice, a likeness)? 'yes' | 'no' | 'unknown'. Public synthetic media is labelled either way; "
    + "this decides only whether the record cites the deep-fake rule ('yes') or labels as a precaution."),
  rules_followed: z.array(z.string().trim().min(1).max(INPUT_LIMITS.id)).max(20).optional().describe(
    'For an image or a video you made OUTSIDE this node: the generation rules you followed, by id '
    + '(aimeat_ai_gen_rules lists the rules in force and their directive text, e.g. people-artistic). '
    + 'A rule in force you do not name is recorded as unknown.'),
  sources: z.array(sourceInput).max(100).optional().describe(
    'For synthesized content: where the material came from.'),
  notes: z.string().trim().max(1_000).optional().describe(
    'Anything a reader would need to interpret the above. Never prompt text or anything private — '
    + 'the record is publishable alongside the content.'),
});

/**
 * The two optional fields a REST write body spreads into its own zod object, so the routes that take
 * a declaration (the DM send and broadcast, board post and reply, agent messages, task completion)
 * validate it against the same block the MCP tools register. A zod object strips unknown keys, so a
 * body schema without these fields dropped a declaration in silence.
 */
export const AiProvenanceBodyFields = {
  ai_provenance: AiProvenanceBlockSchema.optional(),
  ai_provenance_id: z.string().min(1).max(200).optional(),
};
