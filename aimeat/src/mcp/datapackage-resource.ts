/**
 * @file src/mcp/datapackage-resource.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP resource template `aimeat://datapackage/{owner}/{name}`: one data package as a
 *   client attaches it to a conversation, its descriptor and the first rows of each resource, so the
 *   model sees the columns and a sample without a tool call.
 *
 *   It reads as this session (the caller's roles and scopes) through the same service the descriptor
 *   route and aimeat_datapackage_export read through (services/datapackage/store.ts openPackage and
 *   readRows), so a package the session may not read answers "Not found", and a withdrawn one too. An
 *   EXCHANGE contract the session holds admits it as it does on every read surface (contract-read.ts). The
 *   permission is aimeat_datapackage_export's (mcp/resource-gate.ts). The list names the packages of the
 *   session's account and the members and organism packages it may read; a public package of another
 *   account is read by its address and not listed, because a node's public packages can be thousands.
 * @structure registerDatapackageResource(mcp, storage, config, caller) · DATAPACKAGE_RESOURCE_ROWS
 * @usage registerDatapackageResource(mcp, storage, config, caller);   // from registerCoreDataPackageTools
 * @version-history
 *   2026-12-23 — The sample rows are read with the shared row search (services/datapackage/search.ts).
 *   2026-12-14 — A read admits the holder of an EXCHANGE contract on the package at the newest version the
 *     contract covers (services/datapackage/contract-read.ts contractReadOfRef), and charges the sample
 *     rows once; a refused charge answers the descriptor without rows and `rows_refused` (decision 2 of
 *     2026-12-14, coherence review C3). The note sends a spreadsheet program to odata_url (decision 3).
 *   2026-12-14 — The list is visiblePackages' own and shared reaches (services/datapackage/visible.ts), so
 *     a package whose catalogue entry a label keeps from this session is not listed, as the library and
 *     discovery leave it out (coherence review m11, C2).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D1.6).
 */
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { openPackage, parseRef } from '../services/datapackage/store.js';
import { readRows } from '../services/datapackage/search.js';
import { contractReadOfRef } from '../services/datapackage/contract-read.js';
import { datasetLinks } from '../services/datapackage/catalogue-facts.js';
import { visiblePackages, viewerOf } from '../services/datapackage/visible.js';

/** Rows of each resource the resource carries: a sample, not the table. */
export const DATAPACKAGE_RESOURCE_ROWS = 20;
/** How many packages the list names at most. */
const LIST_CAP = 200;

export function registerDatapackageResource(
    mcp: McpServer, storage: Storage, config: AimeatConfig, caller: () => CallerContext,
): void {
    const store = { storage, config };
    mcp.registerResource(
        'datapackage',
        new ResourceTemplate('aimeat://datapackage/{owner}/{name}', {
            list: async () => {
                // The one function that decides what a listing of data packages names
                // (services/datapackage/visible.ts): the account's own and the members and organism
                // packages it may read, each asked about the catalogue entry's label as the library and
                // discovery ask (coherence review m11, C2).
                const viewer = viewerOf(config, caller().auth);
                const listed = [...await visiblePackages(store, viewer, 'own'), ...await visiblePackages(store, viewer, 'shared')]
                    .sort((a, b) => b.facts.modified.localeCompare(a.facts.modified))
                    .slice(0, LIST_CAP);
                return {
                    resources: listed.map(({ facts: f, audience }) => ({
                        uri: `aimeat://datapackage/${encodeURIComponent(f.owner)}/${encodeURIComponent(f.name)}`,
                        name: f.title,
                        mimeType: 'application/json',
                        description: `Data package ${f.packageId} (${audience}): ${f.resources.map(r => `${r.name}, ${r.rowCount} rows`).join('; ')}`,
                    })),
                };
            },
        }),
        { mimeType: 'application/json', description: 'A data package: its descriptor (with the Table Schema) and the first rows of each resource' },
        async (uri, variables) => {
            const owner = decodeURIComponent(String(variables.owner ?? ''));
            const name = decodeURIComponent(String(variables.name ?? ''));
            const session = caller().auth;
            // An EXCHANGE contract admits its holder as REST, OData, aimeat_datapackage_export and GET
            // /v1/pub do (services/datapackage/contract-read.ts), at the newest version it covers.
            const parsed = parseRef(`pkg:${owner}/${name}`, config.nodeId);
            const contract = parsed ? await contractReadOfRef(store, session, parsed) : null;
            if (contract && !contract.ok) return { contents: [{ uri: uri.toString(), text: `${contract.code}: ${contract.message}` }] };
            const ref = contract ? `pkg:${owner}/${name}@${contract.version}` : `pkg:${owner}/${name}`;
            const reader = contract ? contract.reader : session;
            const opened = await openPackage(store, ref, config.nodeId, reader);
            if (!opened) return { contents: [{ uri: uri.toString(), text: 'Not found' }] };
            let samples: Record<string, unknown> = {};
            for (const r of opened.descriptor.resources) {
                const page = await readRows(store, ref, config.nodeId, r.name, { limit: DATAPACKAGE_RESOURCE_ROWS }, reader);
                if (page && !('refused' in page)) samples[r.name] = { rows: page.rows, total: page.total, returned: page.rows.length };
            }
            // The sample rows are a data read: a contract is charged once for them, after they were read,
            // and a refused charge sends the descriptor without them and says why.
            let refused: { code: string; message: string } | undefined;
            if (contract && Object.keys(samples).length) {
                const paid = await contract.charge();
                if (!paid.ok) { refused = { code: paid.code, message: paid.message }; samples = {}; }
            }
            const links = datasetLinks(config.baseUrl, {
                owner, name, catalogueId: '', descriptorUrl: opened.descriptorUrl, audience: '',
            });
            return {
                contents: [{
                    uri: uri.toString(),
                    mimeType: 'application/json',
                    text: JSON.stringify({
                        descriptor: opened.descriptor,
                        descriptor_url: opened.descriptorUrl,
                        odata_url: links.odata,
                        odps_url: links.odps,
                        ...(opened.latest ? { latest: opened.latest } : {}),
                        rows: samples,
                        ...(refused ? { rows_refused: refused } : {}),
                        note: `The first ${DATAPACKAGE_RESOURCE_ROWS} rows of each resource. The whole table is at its CSV address; aimeat_datapackage_export with format "url" gives it. A spreadsheet program opens odata_url instead, since the CSV keeps a cell that starts with =, +, - or @ as it is.`,
                    }),
                }],
            };
        },
    );
}
