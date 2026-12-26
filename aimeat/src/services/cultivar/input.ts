/**
 * @file src/services/cultivar/input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes a caller sends to Cultivar, as schemas. The REST routes validate a body
 *   with them (validateBody) and the service parses with the same ones, so a call that arrives
 *   over MCP is held to exactly what a call over HTTP is.
 *
 *   A part's text and its promise script are code: they keep their tabs and line ends, so they are
 *   bounded text, not the text a person reads. Everything on the card is text a person reads.
 * @structure CardSchema · OfferSchema · StatusSchema · TrySchema · OfferInput · StatusInput
 * @usage
 *   const parsed = OfferSchema.safeParse(raw);
 *   if (!parsed.success) return refuse(400, 'VALIDATION_ERROR', firstIssue(parsed.error));
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { z } from 'zod';
import { boundedText, requiredText, safeText } from '../../models/input-limits.js';
import { LIMITS, REACHES, STATUSES, USE_KINDS } from './internal/store.js';

const name = z.string().min(2).max(61).regex(/^[a-z0-9][a-z0-9-]{1,60}$/, 'A part name is lower-case letters, digits and hyphens, 2 to 61 characters, e.g. "zip-read".');

/** The part card. Every field but the name may be left out when the part exists already. */
export const CardSchema = z.object({
  name,
  job: requiredText(400).optional(),
  use: z.enum(USE_KINDS).optional(),
  domain: safeText(80).optional(),
  use_when: requiredText(800).optional(),
  not_when: requiredText(800).optional(),
  entry_points: z.array(requiredText(600)).min(1).max(12).optional(),
  needs: z.array(requiredText(400)).max(12).optional(),
  libs: z.array(safeText(120)).max(6).optional(),
  travels_with: safeText(800).optional(),
  cut: safeText(1600).optional(),
  evidence: safeText(1600).optional(),
  origin: z.object({ app: safeText(200).optional(), note: requiredText(800) }).strict().optional(),
  reach: z.enum(REACHES).optional(),
  organism: safeText(81).optional(),
}).strict();

export const OfferSchema = z.object({
  part: CardSchema,
  /** The text of the version offered. Left out when only the card or the promises change. */
  text: boundedText(LIMITS.textBytes).optional(),
  /** What this version is, in one or two sentences. */
  what: safeText(600).optional(),
  /** Why apps on an older version should take this one. */
  urgent: safeText(600).optional(),
  promises: z.object({
    script: boundedText(LIMITS.textBytes),
    fixtures: z.record(z.string().min(1).max(120), z.string().max(LIMITS.fixtureChars).regex(/^[A-Za-z0-9+/]*={0,2}$/, 'A fixture is the file as base64.')).optional(),
  }).strict().optional(),
  /** false stores without running the promises now. */
  run: z.boolean().optional(),
}).strict();

export const StatusSchema = z.object({
  status: z.enum(STATUSES).optional(),
  urgent: z.object({
    /** The version, by its 12-character name or its number. */
    version: z.union([z.string().min(1).max(12), z.number().int().min(1).max(LIMITS.versions)]),
    /** Why apps should take it. An empty text takes the mark away. */
    why: safeText(600),
  }).strict().optional(),
}).strict();

export const TrySchema = z.object({
  /** The text to hold to the part's promises: an app's changed copy, or a version not offered yet. */
  text: boundedText(LIMITS.textBytes),
  /** The version the text was taken from, by its 12-character name or its number: its promises are the ones the text is held to. */
  taken: z.union([z.string().min(1).max(12), z.number().int().min(1).max(LIMITS.versions)]).optional(),
}).strict();

export type OfferInput = z.infer<typeof OfferSchema>;
export type StatusInput = z.infer<typeof StatusSchema>;

/** The first thing wrong with an input, as one sentence that names the field. */
export function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'The input is not what this call takes.';
  const where = issue.path.length ? issue.path.join('.') : 'the input';
  return `${where}: ${issue.message}`;
}
