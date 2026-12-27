/**
 * @file services/datapackage/export-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an export of one resource answers when it gives the ADDRESS and not the rows: the
 *   permanent CSV address, the OData feed, the Table Schema, who may read the address, and the lines a
 *   DuckDB, pandas, frictionless or spreadsheet reader starts from. aimeat_datapackage_export with
 *   format "url" on the node MCP and GET /v1/datapackages/{owner}/{name}/rows/{resource}?format=url
 *   (which the CLI and the connector call) both answer this, so the surfaces cannot drift.
 * @structure NOT_PUBLIC_ADDRESS_NOTE · resourceCsvUrl(opened, resource) · resourceAddressAnswer(config, ref, opened, resource)
 * @usage
 *   const answer = resourceAddressAnswer(config, ref, opened, resource);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: moved from mcp/core-datapackage.ts, so the REST route answers the same.
 */
import type { AimeatConfig } from '../../config.js';
import type { DescriptorResource, TableSchema } from '../datapackage-record/contract.js';
import { contentView } from '../datapackage-record/content.js';
import { parseRef, type OpenedPackage } from './store.js';
import { localAccountName } from '../../utils/gaii.js';

type Resource = DescriptorResource;

/** What an agent is told about the addresses of a package that is not public: GET /v1/pub answers them
 *  only to a reader the package's audience admits, so a program with no credential gets 404. */
export const NOT_PUBLIC_ADDRESS_NOTE = 'The address is permanent and answers byte ranges, but this package is not public: '
    + 'it answers only a reader the package\'s audience or an EXCHANGE contract on it admits, with that reader\'s own credential '
    + '(Authorization: Bearer), and a program with no credential gets 404. To hand the rows to such a program, '
    + 'read them with format csv or json, or publish the package public.';

/**
 * The Table Schema as a pandas `dtype` map. Only the columns pandas would get WRONG on its own are
 * named — a string field whose values look numeric — because a dtype map that restates what the
 * sniffer already gets right is noise in a recipe somebody has to read.
 *
 * `str` for every string field is deliberate and blunt: pandas cannot tell '001000' from 1000 after
 * the fact, so the safe answer is to stop it guessing on that column at all. Dates stay out — pandas
 * wants them in `parse_dates`, not `dtype`, and a wrong hint there is worse than none.
 */
function pandasDtypes(schema: TableSchema): Record<string, string> {
    const out: Record<string, string> = {};
    for (const f of schema.fields) if (f.type === 'string') out[f.name] = 'str';
    return out;
}

/** The permanent address of one resource's CSV, beside the descriptor it belongs to. */
export function resourceCsvUrl(opened: OpenedPackage, resource: Resource): string {
    return opened.descriptorUrl.replace(/datapackage\.json$/, '') + resource.path.split('/').map(encodeURIComponent).join('/');
}

/** The address answer of one resource. `ref` is the reference that was read, so a pinned read pins the feed. */
export function resourceAddressAnswer(config: AimeatConfig, ref: string, opened: OpenedPackage, resource: Resource): Record<string, unknown> {
    const parsed = parseRef(ref, config.nodeId);
    const csvUrl = resourceCsvUrl(opened, resource);
    // The OData feed is what a spreadsheet program opens: the CSV keeps every value as it was
    // published, so a cell that starts with =, +, - or @ may run as a formula in a spreadsheet
    // (services/datapackage/table.ts cell(); decision 3 of 2026-12-14). A pinned read pins the feed.
    const pinned = /@(sha256:[a-f0-9]{64})$/.exec(ref)?.[1];
    const odataUrl = `${config.baseUrl.replace(/\/+$/, '')}/v1/odata/${encodeURIComponent(localAccountName(parsed?.ownerGhii ?? ''))}/${encodeURIComponent(parsed?.name ?? '')}`
        + (pinned ? `?version=${encodeURIComponent(pinned)}` : '');
    return {
        format: 'url',
        url: csvUrl,
        descriptor_url: opened.descriptorUrl,
        odata_url: odataUrl,
        content_hash: opened.descriptor.aimeat.contentHash,
        rows: resource.rowCount,
        bytes: resource.bytes,
        // The Table Schema IS the answer to "what columns does this have". An agent
        // delivering this into another program reads it here rather than sampling rows.
        schema: resource.schema,
        // What the rows are, and the days they cover when the publisher named a time column.
        ...(opened.descriptor.aimeat.content ? { content: contentView(opened.descriptor.aimeat.content) } : {}),
        ...(resource.period ? { period: resource.period } : {}),
        recipes: {
            duckdb: `SELECT * FROM read_csv('${csvUrl}');`,
            // MEASURED, not assumed: a bare pandas.read_csv() re-sniffs the types and
            // read the article number '001000' back as the integer 1000, losing the
            // padding and the join key, while DuckDB kept the same bytes as VARCHAR.
            // The Table Schema is the authority — pass it, and the readers agree.
            pandas: `pandas.read_csv('${csvUrl}', dtype=${JSON.stringify(pandasDtypes(resource.schema))})`,
            pandas_note: 'Pass dtype. Without it pandas re-sniffs and turns a zero-padded identifier into a number.',
            frictionless: `frictionless.Package('${opened.descriptorUrl}')`,
            spreadsheet: `A spreadsheet program opens the OData feed, not the CSV: in Excel or Power BI, Get Data › OData feed › ${odataUrl}. `
                + 'The CSV keeps every value as it was published, so a spreadsheet that opens it may run a cell that starts with =, +, - or @ as a formula.',
        },
        // GET /v1/pub serves a package's files on the package's audience: only a public
        // package's address works with no credential (services/datapackage-record/audience.ts).
        open_to_anyone: opened.openToAnyone,
        note: opened.openToAnyone
            ? 'Permanent, no authentication, answers byte ranges. Pass this address on rather than the rows.'
            : NOT_PUBLIC_ADDRESS_NOTE,
    };
}
