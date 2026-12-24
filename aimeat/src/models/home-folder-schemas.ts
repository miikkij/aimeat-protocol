/**
 * @file src/models/home-folder-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The body of PATCH /v1/home-folders/{id}: the terms of a folder shared from the person's own
 *   computer, field by field, because a change names only what changes. The words are those of
 *   action share (`license`, `visibility`), so one person or AI says a licence and an audience one way.
 * @structure HomeFolderChangeSchema
 * @usage validateBody(HomeFolderChangeSchema, config.nodeId)
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { z } from 'zod';

const paths = z.array(z.string().min(1).max(1024)).max(500);

export const HomeFolderChangeSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  license: z.string().min(1).max(200).optional(),
  /** An empty one takes the credit line away; the maker's name is used then. */
  attribution: z.string().max(300).optional(),
  /** `members`, or `organism:<id>`, several separated by commas. */
  visibility: z.string().min(1).max(3000).optional(),
  share: z.literal(true).optional(),
  keep: paths.optional(),
  release: paths.optional(),
}).strict();
