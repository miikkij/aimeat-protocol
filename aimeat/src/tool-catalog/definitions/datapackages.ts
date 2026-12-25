/**
 * @file src/tool-catalog/definitions/datapackages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data package tools: publish a table as a package, export one of its resources, withdraw it.
 *   Moved unchanged out of discovery-work-boards.ts, which passed its 800-line limit; spread back in place
 *   there, so the catalog order is what it was. The changes up to 2026-12-23 are in that file's history.
 * @usage imported by ./discovery-work-boards.ts
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-23 — Extracted from discovery-work-boards.ts (pure extraction; no behavior change).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { DataContentSchema } from '../../models/dataproduct-schemas.js';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';
import { DATA_PACKAGE_KIND } from './package-kinds.js';
import { aiProvenanceCatalogInput } from './ai-provenance-note.js';

export const dataPackageTools = [
    {
        name: 'aimeat_datapackage_publish',
        description: 'Publish a table as an AIMEAT Data Package: a Frictionless descriptor with a Table Schema, canonical CSV bytes, AIMEAT provenance, and a permanent public address a program reads directly. The version IS the content hash, so re-publishing identical data answers unchanged:true and creates no second version. THE QUALITY GATE RUNS FIRST: a row that fails its schema means NOTHING is written and you get back the row and the column, with the package still at its previous version. `changes` is required — every version says what changed and why. Omitting a resource schema infers it and records schemaSource "inferred", so declare one when the types matter. Rows pass through your context and are capped at 8 MB per call; for a big or repeating table, produce it from an extension action or a workflow step instead, where the rows never touch a model. A RESOURCE IS THE WHOLE TABLE, NOT AN APPEND: publishing only today\'s rows REPLACES yesterday\'s, so to add to an existing package read the current rows with aimeat_datapackage_export first and publish them together with the new ones. WHEN THE ROWS WERE READ OUT OF PICTURES, name the picture in a `source_image` column (`source_image_2`, `_3` for later pages of one thing) holding the storage key you uploaded it under: the node turns it into the picture\'s permanent address so a reader can check any row against what it came from. The picture keeps whatever visibility it has — publishing the table does not publish the photographs. When the node asks the owner before making something public, a public publish (the default) is saved for the audience the package had, a first version private, and the answer contains publish_request, with the address to give the owner.' + DATA_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // idempotent because the version IS the content hash: publishing the same rows twice lands on
        // the same address and creates no second version.
        annotations: { title: 'Publish Data Package', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Publishing a data package writes BYTES and a catalogue entry. storage:write is the one that
        // matters — the catalogue is a projection of what was stored, and a package with bytes and no
        // listing is a package; a listing with no bytes is not.
        // The words POST /v1/datapackages asks (secaudit 2026-10 follow-up, A4).
        scope: ['storage:write', 'memory:write'],
        surfaces: ['appdev', 'agent', 'service', 'commerce'],
        input: {
            ...aiProvenanceCatalogInput,
            name: { type: 'string', required: true, description: 'Lowercase letters, digits and dashes. Becomes part of the permanent URL.' },
            changes: { type: 'string', required: true, description: 'What changed against the previous version and why.' },
            resources: { type: 'array', required: true, description: 'One or more { name, rows, schema?, title?, description? }. rows is an array of objects.', zod: z.array(z.object({
                name: z.string().max(INPUT_LIMITS.name).describe('Becomes data/{name}.csv inside the package.'),
                rows: z.array(z.record(z.string(), z.unknown())).describe('The table, as an array of objects.'),
                schema: z.unknown().optional().describe('A Frictionless Table Schema to DECLARE the types. Omit to have them inferred — the descriptor then records schemaSource "inferred", so a consumer can see nobody confirmed them.'),
                title: z.string().max(INPUT_LIMITS.title).optional(),
                description: z.string().max(INPUT_LIMITS.description).optional(),
            })).min(1) },
            title: { type: 'string', description: 'Human title for the package.' },
            description: { type: 'string', description: 'What the package contains, for a person deciding whether to use it.' },
            license: { type: 'string', description: 'e.g. CC-BY-4.0. You publish under your owner name; say the terms.' },
            sources: { type: 'array', description: 'Where the data came from: { url, title, retrievedAt }.', zod: z.array(z.object({
                url: z.string().max(INPUT_LIMITS.url).optional(), title: z.string().max(INPUT_LIMITS.title).optional(), retrievedAt: z.string().max(INPUT_LIMITS.id).optional(),
            })) },
            content: { type: 'object', description: 'What the rows are, for every reader: { kind: current | time_series | events, time_column? }. current is the newest state, time_series values of many days, events one row per event; the last two name the date column, and a reader then searches by period.', zod: DataContentSchema },
            legal_basis: { type: 'string', description: 'Why you may publish this — e.g. a public register, consent, a contract.' },
            visibility: { type: 'string', description: 'Who reads it: public (the default: anyone, at the permanent address), members (every account of this node), organism:<id> (the members of one organism you are in) or private (your owner only).', zod: z.string().regex(/^(private|members|public|organism:[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/).max(INPUT_LIMITS.id) },
        },
    },
    {
        name: 'aimeat_datapackage_export',
        description: 'Get one resource of a data package in the shape the target program expects. DEFAULT AND USUALLY RIGHT is format "url": the permanent CSV address (session-free for a public package; for a members, organism or private one it answers only a reader the audience or an EXCHANGE contract on the package admits, with that reader\'s credential, and `open_to_anyone` says which) plus the Table Schema and ready-made DuckDB / pandas / frictionless recipes — pass that address on rather than pulling rows through your context. For a spreadsheet program (Excel, Power BI), give the OData feed instead, /v1/odata/{owner}/{name}, which the answer names as `odata_url`: the CSV keeps every value as it was published, so a spreadsheet that opens it may run a cell that starts with =, +, - or @ as a formula. format "csv" or "json" returns a WINDOW of rows inline, for a small table you have to reason over yourself; the answer says so when it truncated. Search instead of reading everything: from and to are days (for a package that names a time column; the url answer shows `content` and the `period` it covers), filter is a condition on any column, orderby sorts. `ref` is pkg:owner/name for the newest version or pkg:owner/name@sha256:... to pin one that can never change under you. The Table Schema names every column and its type, so you never have to be told the columns.' + DATA_PACKAGE_KIND,
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Export Data Package', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'storage:read',
        surfaces: ['appdev', 'agent', 'service', 'commerce'],
        input: {
            ref: { type: 'string', required: true, description: 'pkg:owner/name, optionally @sha256:... to pin a version.' },
            resource: { type: 'string', required: true, description: 'Which resource of the package.' },
            format: { type: 'string', required: true, enum: ['url', 'csv', 'json'], description: 'url (default) = the permanent address. csv/json = inline rows.', zod: z.enum(['url', 'csv', 'json']).default('url') },
            limit: { type: 'number', description: 'Rows for csv/json (default 500, max 5000).', zod: z.number().int().positive().max(5000) },
            offset: { type: 'number', description: 'Row to start from, for csv/json.', zod: z.number().int().nonnegative() },
            select: { type: 'array', description: 'Only these columns.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            from: { type: 'string', description: 'The first day of the period, YYYY-MM-DD, included. For csv/json.', zod: z.string().max(INPUT_LIMITS.id) },
            to: { type: 'string', description: 'The last day of the period, YYYY-MM-DD, included. For csv/json.', zod: z.string().max(INPUT_LIMITS.id) },
            filter: { type: 'string', description: 'A condition: severity eq \'high\' and open gt 10. Operators eq, ne, gt, ge, lt, le, joined with and; contains(name,\'x\'), contains(tolower(name),\'x\'), startswith, endswith. For csv/json.', zod: z.string().max(INPUT_LIMITS.line) },
            orderby: { type: 'string', description: 'Columns to sort by: date desc, name. For csv/json.', zod: z.string().max(INPUT_LIMITS.line) },
        },
    },
    {
        name: 'aimeat_datapackage_withdraw',
        description: 'Withdraw one of your owner\'s data packages, so nobody reads it any more: the descriptor, the rows, the OData feed, the ODPS sheet and the files at its permanent addresses answer 410 Gone, and the package leaves the catalogue. The version files stay stored under the retention policy, and publishing a version again with aimeat_datapackage_publish restores the package. purge: true deletes every stored file of the package as well, which cannot be undone. When a buyer has a paid month or paid reads left, `paid_contracts` in the answer says what each one had not used: the server moves no money, so tell the owner that they return it or publish the package again. Only the owner\'s own packages; needs storage:write.' + DATA_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Destructive (it stops every read) and idempotent: a second withdrawal answers already_withdrawn.
        annotations: { title: 'Withdraw Data Package', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // The word DELETE /v1/datapackages/{owner}/{name} asks a principal of the owner.
        scope: 'storage:write',
        // Three surfaces, not the four publish and export are on: commerce sells data, it does not take it back.
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            ref: { type: 'string', required: true, description: 'pkg:owner/name of the package. A version pin (@sha256:...) is ignored: a withdrawal covers every version.', zod: z.string().max(INPUT_LIMITS.id) },
            purge: { type: 'boolean', description: 'true also deletes every stored file of the package and its pointer. Default false: the files stay and a new publish restores the package.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
