/**
 * @file src/models/dataproduct-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The zod shape of a data product definition body: PUT /v1/dataproducts/{name} and a
 *   draft preview validate it (validateBody), and the catalog entry of aimeat_dataproduct takes its
 *   field schemas from here, so the REST body and the MCP arguments are bounded alike. The meaning of
 *   each field is checked once more by services/dataproduct-record/definition.ts normaliseDefinition.
 * @structure DataProductSourceSchema · DataProductCombineSchema · DataProductColumnsSchema ·
 *   DataProductFilterSchema · DataProductScheduleSchema · DataProductVisibilitySchema ·
 *   DataProductBodySchema · DataProductRunBodySchema
 * @usage router.put('/v1/dataproducts/:name', ..., validateBody(DataProductBodySchema, config.nodeId), handler)
 * @version-history
 *   2026-12-24 — The source kind `url`: a table file at a public address.
 *   2026-12-23 — `content` and `history`.
 *   2026-12-22 — `aggregate` (DataProductAggregateSchema): summary tables in place of the rows.
 *   2026-12-22 — The run body takes `accept_shape_change`.
 *   v1.3.0 — 2026-11-01 — `attribution` and `i18n` (DataProductWordsSchema, DataProductI18nSchema; WP10e).
 *   v1.2.0 — 2026-11-01 — `schedule.on: "change"` (WP9c); the describe body (DataProductDescribeBodySchema).
 *   v1.1.0 — 2026-11-01 — `retention` { keep, unit } (WP9a).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D9).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';

const id = z.string().max(INPUT_LIMITS.id);
const name = z.string().max(INPUT_LIMITS.name);
const key = z.string().max(INPUT_LIMITS.key);

export const DataProductSourceSchema = z.object({
    id: z.string().max(16).optional(),
    kind: z.enum(['records', 'app', 'memory', 'extension', 'file', 'datapackage', 'url']),
    organism_id: id.optional(), ws: id.optional(), space: name.optional(),
    app: name.optional(), key_prefix: key.optional(),
    key: key.optional(), owner: id.optional(), rows_at: key.optional(),
    ext: name.optional(), action: name.optional(), input: z.record(z.string(), z.unknown()).optional(), instance_id: id.optional(),
    sheet: name.optional(), filter: z.string().max(INPUT_LIMITS.line).optional(), url: z.string().max(2000).optional(), name: name.optional(), resource: name.optional(), resource_name: name.optional(),
    columns: z.union([z.array(name), z.record(z.string(), key)]).optional(),
});

export const DataProductCombineSchema = z.object({
    mode: z.enum(['tables', 'union', 'join']),
    key: z.object({ left: name, right: z.union([name, z.array(name).max(10)]) }).optional(),
});

export const DataProductColumnsSchema = z.array(z.object({
    source: z.string().max(16), from: name, name: name.optional(),
    type: z.enum(['string', 'integer', 'number', 'boolean', 'date', 'datetime', 'any']).optional(),
    description: z.string().max(INPUT_LIMITS.line).optional(), include: z.boolean().optional(),
})).max(500);

const FilterTestSchema = z.object({
    column: name, op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'in']), value: z.unknown(),
});
export const DataProductFilterSchema = FilterTestSchema.nullable();

const SummarySchema = z.object({
    resource: z.string().max(64).optional(), from: z.string().max(64).optional(), timezone: name.optional(),
    by: z.array(z.union([name, z.object({
        column: name, part: z.enum(['day', 'week', 'month']).optional(), name: name.optional(), description: z.string().max(INPUT_LIMITS.line).optional(),
    }).strict()])).max(8).optional(),
    measures: z.array(z.object({
        name, fn: z.enum(['count', 'sum', 'avg', 'min', 'max', 'count_distinct']), column: name.optional(),
        where: z.union([FilterTestSchema, z.array(FilterTestSchema).max(10)]).optional(), description: z.string().max(INPUT_LIMITS.line).optional(),
    }).strict()).min(1).max(50),
}).strict();

/** One summary table, or up to ten: the figures a product publishes in place of its rows. */
export const DataProductAggregateSchema = z.union([SummarySchema, z.array(SummarySchema).min(1).max(10)]).nullable();

/** A clock { cron, timezone? }, or { on: "change" } to run when a source changes (definition.ts checks which). */
export const DataProductScheduleSchema = z.object({ cron: name.optional(), timezone: name.optional(), on: z.literal('change').optional() }).nullable();

export const DataProductRetentionSchema = z.object({ keep: z.number().int().min(1).max(1000), unit: z.enum(['versions', 'months']).optional() }).nullable();

/** What the rows are, and the date column that says when each is from (services/datapackage-record/content.ts). */
export const DataContentSchema = z.object({ kind: z.enum(['current', 'time_series', 'events']), time_column: name.optional() }).strict();

/** The history a product collects of itself, one state per day (services/dataproduct/internal/history.ts). */
export const DataProductHistorySchema = z.object({
    keep_months: z.number().int().min(1).max(120).optional(), column: name.optional(), confirm_personal: z.boolean().optional(),
    /** Written by the node; accepted and ignored, so what `get` answers can be sent back. */
    confirmed: z.object({ by: id, at: id, columns: z.array(name).max(500) }).optional(),
}).strict().nullable();

export const DataProductVisibilitySchema = z.string().regex(/^(private|members|public|organism:[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/).max(INPUT_LIMITS.id);

/** The words of a product in one language. */
export const DataProductWordsSchema = z.object({
    title: z.string().max(INPUT_LIMITS.title).optional(),
    description: z.string().max(INPUT_LIMITS.description).optional(),
    attribution: z.string().max(INPUT_LIMITS.line).optional(),
}).strict();

/** The words per language, keyed by a two-letter ISO 639-1 code (definition.ts caps the count). */
export const DataProductI18nSchema = z.record(z.string().max(2).regex(/^[a-z]{2}$/), DataProductWordsSchema);

export const DataProductBodySchema = z.object({
    title: z.string().max(INPUT_LIMITS.title).optional(),
    description: z.string().max(INPUT_LIMITS.description).optional(),
    keywords: z.array(name).max(20).optional(),
    license: name.optional(),
    attribution: z.string().max(INPUT_LIMITS.line).optional(),
    i18n: DataProductI18nSchema.optional(),
    sources: z.array(DataProductSourceSchema).min(1).max(10).optional(),
    combine: DataProductCombineSchema.optional(),
    columns: DataProductColumnsSchema.optional(),
    filter: DataProductFilterSchema.optional(),
    aggregate: DataProductAggregateSchema.optional(),
    schedule: DataProductScheduleSchema.optional(),
    retention: DataProductRetentionSchema.optional(),
    content: DataContentSchema.optional(),
    history: DataProductHistorySchema.optional(),
    visibility: DataProductVisibilitySchema.optional(),
    confirm_personal_public: z.boolean().optional(),
}).strict();

/** POST /v1/dataproducts/{name}/describe: a draft body (or none, for the stored definition) and the language. */
export const DataProductDescribeBodySchema = DataProductBodySchema.extend({ lang: z.enum(['en', 'fi', 'es']).optional() }).strict();

/** POST /v1/dataproducts/{name}/run: nothing, or the caller's word that the readers' shape may change this once. */
export const DataProductRunBodySchema = z.object({ accept_shape_change: z.boolean().optional() }).strict().optional();
