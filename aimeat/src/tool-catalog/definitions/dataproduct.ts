/**
 * @file dataproduct.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for aimeat_dataproduct: define, read, preview, run and delete a data
 *   product, the definition that builds a data package version from material the owner holds (plan
 *   doc-mvwxcas3dom3, D9). One name with an `action`, as the goal and compliance tools do, because the
 *   six actions share one shape and every name has to stay in step on three surfaces.
 * @structure dataProductTools · DATAPRODUCT_ACTIONS
 * @usage imported by catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-29 — history: a sum and an average of a personal column are asked about (security review portion 90, A-4),
 *     and it starts again when the product turns from rows to figures (A-1).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — define takes the source kind `url`.
 *   2026-12-23 — define takes `content` and `history`.
 *   2026-12-22 — "get" and "list" name `origins`, and "list" `consumer_refs`.
 *   v1.6.0 — 2026-12-22 — `aggregate`: summary tables in place of the rows.
 *   v1.5.0 — 2026-12-22 — run takes `accept_shape_change`; "run" says what SHAPE_CHANGED means and "get"
 *     names `consumers`.
 *   v1.4.0 — 2026-11-02 — action "shared": what the account shares as data and who reads it (WP11).
 *   v1.3.0 — 2026-11-01 — `attribution` and `i18n`; the description may be Markdown (WP10e).
 *   v1.2.0 — 2026-11-01 — `schedule: { on: "change" }`; action "describe" with `lang` (WP9c).
 *   v1.1.0 — 2026-11-01 — `retention`; "list" says what each row carries (WP9a).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D9).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';
import {
    DataProductSourceSchema, DataProductCombineSchema, DataProductColumnsSchema, DataProductFilterSchema, DataProductAggregateSchema,
    DataProductScheduleSchema, DataProductRetentionSchema, DataProductVisibilitySchema, DataProductI18nSchema,
    DataContentSchema, DataProductHistorySchema,
} from '../../models/dataproduct-schemas.js';

export const DATAPRODUCT_ACTIONS = ['define', 'get', 'list', 'shared', 'preview', 'run', 'delete', 'describe'] as const;

export const dataProductTools = [
    {
        name: 'aimeat_dataproduct',
        description: 'Make a data product: a definition that builds a data package (a table at a permanent address, with versions, provenance and an ODPS sheet) from material the person already has, and rebuilds it on a schedule. '
            + 'When the person asks for one ("make a data product of the municipal budget signals, update it on Mondays"), find the material first (aimeat_discover, aimeat_workspace_read), then call action "define" with the sources and the schedule, then action "preview" and tell the person what the rows look like and who will read them. Run it when they agree. '
            + 'action "define" { name, sources, combine?, columns?, filter?, aggregate?, schedule?, visibility?, title?, description?, keywords?, license?, attribution?, i18n? } stores the definition (REPLACES one of the same name, so send every field again: "get" first, change what you need, define, then "run" to publish the change) after reading every source as you; '
            + 'the description may be Markdown (paragraphs, headings, lists, links), which the public dataset page renders; i18n contains the title, description and attribution per language; '
            + '"preview" { name } builds it without publishing: the first 20 rows of each resource, the row counts, the Table Schema, the validation result and the ODPS sheet the version would get (pass the definition fields too to preview a draft without storing it); '
            + '"run" { name } builds and publishes one version (the same rows give no new version: unchanged true). A run that would take a table or a column away from the readers, or change a column\'s type, publishes nothing and answers SHAPE_CHANGED with what changes and which of the person\'s own apps and products read it; a new column is published. Run it with accept_shape_change true when the person\'s request or your task covers that change; otherwise tell them what changes and ask first. When something reads what goes away, define the new shape as a second product beside this one instead, and delete the old one when nothing reads it; "get" (with `origins`, the person\'s own apps and products the data comes from, and `consumers`, their own apps, from the `reads` of the data maps, and products that read this one); "list" (each product with its `origins` and `consumer_refs`, so one call shows which app feeds which; each product with its freshness: fresh, late, stale or unscheduled; its audience, live named shares and reads in the last seven days); '
            + '"shared" (no name) answers "what data have I shared and who reads it": every data package of the account, made by a product or published directly, with its title, audience, licence, freshness, its live named shares (who, kind, until, last read, reads in 30 days), whether it is for sale on EXCHANGE or held by a data space participant, its reads in 30 days and last read; then the counts (all, public, named shares, for sale, data space), the shares to people and who read in 30 days. A public read with no account is not logged, so it is not counted. To stop one share use aimeat_consent_revoke with its id; to rebuild a product now, action "run"; the page is "Data you share" in the profile (/v1/profile?tab=sharedData). '
            + '"delete" (removes the definition and its schedule; the package stays); "describe" { name, lang?, and the definition fields for a draft } asks the person\'s own AI for a two- or three-sentence description from the name, the sources and the columns (no row is sent; needs ai:use): a draft for the person to change, AI-written, with its provenance record. '
            + 'SOURCES, each { id (A, B...), kind, ... }: records { organism_id, ws, space } (each published record of a workspace records space is a row); app { app, key_prefix, rows_at? } (an app\'s data, only the families its data map marks publishable); memory { key, rows_at?, owner? } (the array at rows_at of one record); extension { ext, action, input?, rows_at? } (an extension action the node runs); file { key, sheet?, filter? } (a stored CSV or XLSX); url { url, sheet?, rows_at?, filter? } (a CSV, XLSX or JSON file on the open web, fetched again at each run; to bring open data into a project use aimeat_reuse action import, which keeps the licence and the source too); datapackage { name, owner?, resource? } (another data package; it goes into the lineage). '
            + 'filter of a file or a url source is a condition, year eq 2026 and city eq \'Turku\', applied while the file is read: the row limit of an Excel sheet counts the rows it keeps, so it takes a part of a sheet that is too long. '
            + 'A source may name `columns`: a list to keep, or { column: "dotted.path" } to flatten nested values. '
            + 'COMBINE: "tables" (each source its own resource; the default with one source), "union" (rows appended; the columns must match), "join" with key { left: "A.kunta", right: "B.kunta" } (a left join of the first source; unmatched rows kept with nulls; a right key on several rows is refused). '
            + 'columns [{ source, from, name?, type?, description?, include? }] maps the output; filter { column, op eq|ne|gt|gte|lt|lte|contains|in, value } keeps rows; aggregate { by?, measures, resource?, from?, timezone? } (or a list of them) publishes figures counted from the rows in place of the rows: by ["severity"] or [{ column: "createdAt", part: "day|week|month" }], measures [{ name, fn count|sum|avg|min|max|count_distinct, column?, where? }], e.g. { by: ["component"], measures: [{ name: "open", fn: "count", where: { column: "status", op: "eq", value: "open" } }] }. Use it when the person wants numbers (an overview, a dashboard, a KPI): the readers then never get the rows; schedule { cron, timezone? } rebuilds on a schedule ("0 6 * * 1" is Mondays at 06:00), { on: "change" } rebuilds when a source changes (a records space, an app\'s data, a memory key, a file or another package; at most once every five minutes; refused with NO_CHANGE_SIGNAL for a product with an extension or a url source), null builds on demand only. '
            + 'WHAT THE ROWS ARE: content { kind, time_column? } says it to every reader: current (the newest state), time_series (values of many days) or events (each row is one event); the last two name the date column, and readers then search by period. When the source keeps only the newest state and the person wants to see how it changes, use history { keep_months?, column? }: each run adds the state as the rows of its day (one state per day, a later run of the day replaces it), kept 12 months unless keep_months says otherwise, and the readers get a time series. The node then also runs the product once a day. A product with a history keeps its 10 newest versions, because each holds the whole history. When it turns from rows to figures (aggregate), the history starts again and the days collected before stay in the earlier versions: the preview says so in warnings (HISTORY_STARTS_AGAIN), so tell the person before the run. With a personal column, also as its sum, average, lowest or highest value (a count is not one), define is refused with HISTORY_PERSONAL_DATA until the person agrees that the history also keeps what the source deletes later (history.confirm_personal true); another source column or a longer keep_months asks again. A run is never refused for it: it publishes and warns with HISTORY_PERSONAL_UNCONFIRMED, and you ask the person. '
            + 'WHO READS IT: visibility private (the default), members, organism:<id> or public; it may not be wider than its narrowest source (a private record, an organism workspace, or an extension action that read one of them, refuses public with AUDIENCE_WIDER_THAN_SOURCE). A column the data map marks personal is left out unless columns names it with include true, and then public is refused with PERSONAL_DATA_PUBLIC until the person confirms (confirm_personal_public true). '
            + 'Reading needs storage:read; define, run and delete need storage:write and memory:write; each source needs the permission its own read needs (organism:read, memory:read, ext:invoke, storage:read).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Data products: define, preview, run', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        // The read word: every action needs at least it. define, run and delete ask storage:write and
        // memory:write in the service, as PUT, POST .../run and DELETE /v1/dataproducts/{name} ask.
        scope: 'storage:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            action: { type: 'string', required: true, enum: [...DATAPRODUCT_ACTIONS], description: 'What to do. Start with "define", then "preview".' },
            name: { type: 'string', description: 'The product, which is also the package name: lowercase letters, digits and dashes. Every action but list and shared.', zod: z.string().max(64) },
            title: { type: 'string', description: 'For define: a human title for the package.', zod: z.string().max(INPUT_LIMITS.title) },
            description: { type: 'string', description: 'For define: what the package contains, for a person deciding whether to use it.', zod: z.string().max(INPUT_LIMITS.description) },
            keywords: { type: 'array', description: 'For define: keywords, which the catalogue and DCAT list.', zod: z.array(z.string().max(INPUT_LIMITS.name)).max(20) },
            license: { type: 'string', description: 'For define: the licence id: CC-BY-4.0, CC0-1.0 or proprietary (the node resolves these to the licence deed and name), or another SPDX id or licence URL.', zod: z.string().max(INPUT_LIMITS.name) },
            attribution: { type: 'string', description: 'For define: who to credit and how, in your words (CC BY asks for it), e.g. "Source: Finnish Medicines Agency Fimea, CC BY 4.0".', zod: z.string().max(INPUT_LIMITS.line) },
            i18n: { type: 'object', description: 'For define: the title, description and attribution per language, { fi: { title, description, attribution }, en: {...}, es: {...} }. Every field optional; a reader whose language is missing gets the base title and description. The description may be Markdown (headings, lists, links).', zod: DataProductI18nSchema },
            sources: { type: 'array', description: 'For define: one to ten sources, as the description lists.', zod: z.array(DataProductSourceSchema).min(1).max(10) },
            combine: { type: 'object', description: 'For define: { mode: tables | union | join, key?: { left: "A.col", right: "B.col" or a list } }.', zod: DataProductCombineSchema },
            columns: { type: 'array', description: 'For define: the output columns [{ source, from, name?, type?, description?, include? }]. Omit to keep every column of every source.', zod: DataProductColumnsSchema },
            filter: { type: 'object', description: 'For define: { column, op, value } keeps the rows that pass; null removes the filter.', zod: DataProductFilterSchema },
            aggregate: { type: 'object', description: 'For define: one summary, or a list of up to ten, each its own table: { by?, measures, resource?, from?, timezone? }. by: columns to group by, or { column, part: day | week | month, name? }; measures: { name, fn, column?, where? }. The product then publishes these tables and not its rows. from names the table to read when the product builds several. null removes it.', zod: DataProductAggregateSchema },
            schedule: { type: 'object', description: 'For define: { cron, timezone? } rebuilds the product on a schedule; { on: "change" } rebuilds it when a source changes; null builds on demand only.', zod: DataProductScheduleSchema },
            retention: { type: 'object', description: 'For define: { keep, unit? } keeps that many earlier versions (unit "versions", the default) or that many months of them; null or absent keeps every version. A version a share pins stays regardless.', zod: DataProductRetentionSchema },
            content: { type: 'object', description: 'For define: { kind: current | time_series | events, time_column? }: what the rows are, and the date column that says when each is from (needed for time_series and events). Leave it out with history unless it is current.', zod: DataContentSchema },
            history: { type: 'object', description: 'For define: { keep_months?, column?, confirm_personal? } collects one state per day into a time series; keep_months 1 to 120 (12 when absent), column the name of the day column (snapshot_date when absent). null turns it off: the next run then has the current state only.', zod: DataProductHistorySchema },
            visibility: { type: 'string', description: 'For define: private (the default), members, organism:<id> or public.', zod: DataProductVisibilitySchema },
            lang: { type: 'string', enum: ['en', 'fi', 'es'], description: 'For describe: the language of the draft (default en).' },
            accept_shape_change: { type: 'boolean', description: 'For run: the person agreed that this version takes a table or a column away from its readers, or changes a type. For this one run only.' },
            confirm_personal_public: { type: 'boolean', description: 'For define: the person agreed that a public product contains the columns the data map marks personal.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
