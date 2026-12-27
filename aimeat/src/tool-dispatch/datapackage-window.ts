/**
 * @file tool-dispatch/datapackage-window.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows answer of aimeat_datapackage_export on the CLI dispatch: the window GET
 *   /v1/datapackages/{owner}/{name}/rows/{resource} gives, in the format that was asked (json or csv),
 *   with `truncated` when the table holds more. The CSV is written by the function the node writes it
 *   with (services/datapackage/table.ts), so a cell reads the same on every surface.
 * @structure DatapackagePage · datapackageWindow(format, page)
 * @usage
 *   return { ...page, data: datapackageWindow('csv', page.data) };
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { toCsv } from '../services/datapackage/table.js';
import type { TableSchema } from '../services/datapackage-record/contract.js';

/** What the rows route answers for one window. */
export interface DatapackagePage {
    rows: Array<Record<string, unknown>>;
    total: number;
    schema: TableSchema;
    offset: number;
    count: number;
}

export function datapackageWindow(format: string, page: DatapackagePage): Record<string, unknown> {
    const truncated = page.total > page.offset + page.rows.length;
    return {
        ...(format === 'csv' ? { format: 'csv', csv: toCsv(page.rows, page.schema).toString('utf8') } : { format: 'json', rows: page.rows }),
        schema: page.schema,
        total: page.total,
        offset: page.offset,
        returned: page.count,
        truncated,
        ...(truncated ? {
            note: 'This is a WINDOW, not the table. For the whole thing use format "url" and let the target '
                + 'program read the address.',
        } : {}),
    };
}
