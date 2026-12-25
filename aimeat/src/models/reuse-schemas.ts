/**
 * @file src/models/reuse-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The inputs of content reuse, one schema per field, used by the request bodies of /v1/reuse
 *   and by the catalog entry of aimeat_reuse, so REST, the node MCP and the CLI accept the same values.
 * @structure ReuseUsesSchema · ReuseWorkSchema · ReuseColumnsSchema · ReuseTakeBodySchema · ReuseWantBodySchema · ReuseShareBodySchema · ReuseRuleBodySchema · ReuseRuleAskBodySchema
 * @usage validateBody(ReuseTakeBodySchema, config.nodeId)
 * @version-history
 *   v1.2.1 — 2026-12-25 — An import names as many columns as a sheet can hold; it was 200.
 *   v1.2.0 — 2026-12-24 — A saved search, and `file` in a take.
 *   v1.1.0 — 2026-12-24 — The body of POST /v1/reuse/imports.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

export const ReuseUsesSchema = z.array(z.enum(['modify', 'publish', 'commercial', 'resell', 'ai_training'])).max(5);
export const ReuseWorkSchema = z.object({
    title: z.string().min(1).max(300), file: z.string().max(1024).optional(), text: z.string().max(200_000).optional(),
    description: z.string().max(1000).optional(), credit: z.string().max(300).optional(),
});
/** Micro-units: 5 EUR is 5000000. */
export const ReuseAmountSchema = z.number().int().min(0).max(1_000_000_000_000);
export const ReuseCurrencySchema = z.string().max(3).regex(/^[A-Z]{3}$/);
/** Two letters, as in fi. */
export const ReuseCountrySchema = z.string().max(2).regex(/^[A-Za-z]{2}$/).transform(c => c.toLowerCase());

/** The columns an import keeps. The most is what one sheet of an Excel workbook holds, so no table is refused for its width. */
export const ReuseColumnsSchema = z.array(z.string().max(300)).max(16_384);

export const ReuseTakeBodySchema = z.object({
    id: z.string().min(1).max(600), file: z.string().max(2000).optional(), purpose: z.string().min(1).max(500), work: z.string().max(300).nullish(), uses: ReuseUsesSchema.optional(),
    name_visible: z.boolean().optional(), accept_price: ReuseAmountSchema.optional(), accept_currency: ReuseCurrencySchema.optional(),
});
export const ReuseImportBodySchema = z.object({
    id: z.string().min(1).max(600), organism_id: z.string().min(1).max(200), ws: z.string().min(1).max(200), purpose: z.string().min(1).max(500),
    work: z.string().max(300).optional(), uses: ReuseUsesSchema.optional(), file: z.string().max(2000).optional(), sheet: z.string().max(200).optional(),
    filter: z.string().max(INPUT_LIMITS.line).optional(), columns: ReuseColumnsSchema.optional(),
    space: z.string().max(100).optional(), language: z.enum(['en', 'fi', 'es']).optional(), name_visible: z.boolean().optional(),
});
/** The licence a new version is under, as the caller read it in the refusal. */
export const ReuseLicenceSchema = z.string().max(500);
export const ReuseUpdateBodySchema = z.object({ accept_licence: ReuseLicenceSchema.optional() });
export const ReuseAutoBodySchema = z.object({ auto: z.boolean() });
export const ReuseWatchBodySchema = z.object({
    q: z.string().min(1).max(500), uses: ReuseUsesSchema.optional(), free: z.boolean().optional(), country: ReuseCountrySchema.optional(),
    where: z.array(z.enum(['here', 'nodes', 'catalogues'])).max(3).optional(),
});
export const ReuseWantBodySchema = z.object({
    q: z.string().min(1).max(500), purpose: z.string().max(500).optional(), uses: ReuseUsesSchema.optional(),
    max_month: ReuseAmountSchema.optional(),
});
export const ReuseShareBodySchema = z.object({
    name: z.string().min(2).max(64), title: z.string().max(200).optional(), description: z.string().max(4000).optional(),
    license: z.string().max(200).optional(), attribution: z.string().max(300).optional(), keywords: z.array(z.string().max(80)).max(20).optional(),
    visibility: z.string().max(120).optional(), works: z.array(ReuseWorkSchema).max(100).optional(), remove: z.array(z.string().max(300)).max(100).optional(),
});
export const ReuseRuleBodySchema = z.object({
    uses: ReuseUsesSchema, max_month: ReuseAmountSchema.nullish(), currency: ReuseCurrencySchema.optional(),
});
export const ReuseRuleAskBodySchema = ReuseRuleBodySchema.extend({ why: z.string().min(1).max(500) });
