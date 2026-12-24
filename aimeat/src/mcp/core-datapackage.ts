/**
 * @file src/mcp/core-datapackage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent-facing half of the data-package contract: publish one, and get a resource
 *   in the shape a target program expects.
 *
 *   TWO TOOLS, NOT THREE. Reading a package back needs no new tool — `aimeat_storage_download` with
 *   `owner=` and `inline: true` already answers with the descriptor JSON, and the descriptor carries
 *   the Table Schema, which is how an agent learns the columns without being told them. Adding a
 *   third tool that does the same thing through a different door would be the second implementation
 *   this whole design exists to avoid.
 *
 *   PUBLISH CARRIES ROWS, AND SO IT IS CAPPED. Rows arrive as JSON in the tool arguments, which means
 *   they arrive through the model's context and are billed by the token. The cap is stated in the
 *   description rather than discovered at the failure, and the alternative — produce it from an
 *   extension or a workflow step, where the rows never touch a model — is named beside it, because
 *   an agent that reads that sentence will usually take the cheaper road.
 *
 *   IT WRITES THROUGH services/datapackage/, not through storage. An MCP tool that reached the store
 *   itself would be a second implementation of the quality gate, the hash and the address, and
 *   `aimeat/no-storage-in-mcp` exists because that has already happened here.
 *
 *   AND A THIRD FOR TAKING ONE BACK. aimeat_datapackage_withdraw calls the service DELETE
 *   /v1/datapackages/{owner}/{name} calls; neither of the other two tools has a shape that holds it.
 *
 *   AND A FOURTH FOR SELLING ONE. aimeat_datapackage_sell sets the EXCHANGE sale terms through the
 *   service PUT /v1/datapackages/{owner}/{name}/exchange calls (plan doc-mvwxcas3dom3, D5.1).
 * @structure registerCoreDataPackageTools() — aimeat_datapackage_publish, aimeat_datapackage_export,
 *   aimeat_datapackage_withdraw, aimeat_datapackage_sell
 * @usage
 *   import { registerCoreDataPackageTools } from './core-datapackage.js';
 *   registerCoreDataPackageTools(mcp, storage, config, getAgentGaii, caller);
 * @version-history
 *   2026-12-24 — Registers aimeat_reuse (mcp/reuse.ts; content reuse).
 *   2026-12-23 — aimeat_datapackage_export searches (from, to, filter, orderby) and its url answer says
 *     what the rows are and which days they cover; aimeat_datapackage_publish takes `content`.
 *   2026-12-22 — aimeat_datapackage_withdraw answers `paid_contracts`: what buyers had paid for and not used.
 *   2026-12-15 — aimeat_datapackage_publish files its publish request through askAfterPublish, the
 *     function POST /v1/datapackages uses, so a personal-data request is filed the same way on both
 *     (F-13af3a5d43). An agent's publish asks what it asked before.
 *   2026-12-14 — aimeat_datapackage_export format url answers `odata_url`, and its spreadsheet recipe
 *     opens the OData feed in place of the CSV (the Google Sheets IMPORTDATA formula is gone), and
 *     aimeat_datapackage_publish's note names the feed for a spreadsheet: the CSV keeps a cell that
 *     starts with a formula character as it is (decision 3 of 2026-12-14).
 *   2026-12-14 — aimeat_datapackage_export admits the holder of an EXCHANGE contract on the package, at
 *     the versions the contract covers, as REST and OData do: it asks contractReadOfRef
 *     (services/datapackage/contract-read.ts) and charges a read of rows once, after the rows were read;
 *     the address answer is not charged, and the CSV address charges at GET /v1/pub (decision 2 of
 *     2026-12-14, coherence review C3).
 *   2026-12-14 — aimeat_datapackage_export format url and aimeat_datapackage_publish say "no
 *     authentication" only for a package anyone opens; for a members, organism or private package they
 *     say the address answers only a reader its audience admits, with that reader's credential, and
 *     the export answers `open_to_anyone` (security audit 2026-12, lead on the export's text). The
 *     export names storage:read after a refused read only when the session cannot open the package:
 *     rows a label hides answer NOT_FOUND, as REST does (coherence review 2026-12, C7).
 *   2026-11-07 — Registers aimeat_receiver and aimeat_admin_receivers (mcp/receivers.ts).
 *   2026-11-01 — Registers aimeat_dataspace (mcp/dataspace.ts; plan doc-mvwxcas3dom3, D8.3).
 *   2026-11-01 — aimeat_datapackage_sell: a data package on EXCHANGE (plan doc-mvwxcas3dom3, D5.1, D5.2).
 *   2026-11-01 — Registers aimeat_party (mcp/party.ts; plan doc-mvwxcas3dom3, D2, D3.4).
 *   2026-11-01 — Registers aimeat_dataproduct (mcp/dataproduct.ts; plan doc-mvwxcas3dom3, D9).
 *   2026-11-01 — Registers the resource template aimeat://datapackage/{owner}/{name} (mcp/datapackage-resource.ts;
 *     plan doc-mvwxcas3dom3, D1.6).
 *   2026-11-01 — aimeat_datapackage_withdraw withdraws a package (purge deletes its files), through the
 *     service DELETE /v1/datapackages/{owner}/{name} calls; aimeat_datapackage_export answers GONE for a
 *     withdrawn package to a reader its audience admits (plan doc-mvwxcas3dom3, D0.3).
 *   2026-10-24 — aimeat_datapackage_publish refuses the shared anonymous principal with AUTH_REQUIRED, as
 *     POST /v1/datapackages does (secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-20 — aimeat_datapackage_export reads as the session caller, with its roles and current
 *     scopes, so the store asks storage:read of an agent reading its owner's private package
 *     (secaudit 2026-10 v41) and opens a pinned earlier version on its own audience (v42). A refusal
 *     for the missing word answers SCOPE_DENIED as REST does, not NOT_FOUND.
 *   2026-10-18 — On a node that shows its content to signed-in accounts only, a publish that would make
 *     the package public lands at 'members' and the answer carries `warnings` PUBLIC_IS_SIGNED_IN_HERE (plan V1.6).
 *   2026-10-18 — aimeat_datapackage_publish asks the publish gate as POST /v1/datapackages does: a
 *     public publish (the default) by an agent without publish:public lands at the audience the
 *     package had (a first version private) and answers with `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — aimeat_datapackage_publish takes `visibility` (public by default, members,
 *     organism:<id>, private), and aimeat_datapackage_export reads as this session, so a package's
 *     audience decides (plan doc-mvcn6c7e4e5q, V3.8).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.0.0 -- 2026-08-15 -- Initial (TARGET-063 vaihe 1, B3).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../utils/gaii.js';
import type { CallerContext } from '../services/caller-context.js';
import { datapackagePublishGate, askAfterPublish } from '../services/datapackage/publish-ask.js';
import { requesterOf } from '../services/publish-requests/ask.js';
import { closedNodeWarnings } from '../services/closed-node-level.js';
import { annotationsFor } from './annotations.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { emitChange } from '../services/event-bus.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { publishPackage, openPackage, parseRef } from '../services/datapackage/store.js';
import { readRows } from '../services/datapackage/search.js';
import { contentView } from '../services/datapackage/content.js';
import { lacksPackageReadScope, ownerAuthOf, DATAPACKAGE_READ_SCOPE, type DatapackageReader } from '../services/datapackage/audience.js';
import { withdrawPackage, withdrawalOfRef, withdrawnMessage, DATAPACKAGE_WITHDRAW_SCOPE } from '../services/datapackage/withdraw.js';
import { contractReadOfRef } from '../services/datapackage/contract-read.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { setPackageExchange, EXCHANGE_WRITE_SCOPE } from '../services/exchange/datapackage.js';
import { exchangeOutcome, reconcileAfterPackageWrite } from '../services/exchange/projection.js';
import { toCsv } from '../services/datapackage/table.js';
import type { TableSchema } from '../services/datapackage/contract.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';
import { toolError } from './tool-error.js';
import { registerDatapackageResource } from './datapackage-resource.js';
import { registerDataProductTool } from './dataproduct.js';
import { registerReuseTool } from './reuse.js';
import { registerPartyTool } from './party.js';
import { registerReceiverTools } from './receivers.js';
import { registerMandateTool } from './mandate.js';
import { registerDataspaceTool } from './dataspace.js';

/** What one tool call may carry as rows. Same number as the sandbox bridge, for one reason a person
 *  can remember: "8 MB is what crosses in one call, wherever you are standing". */
const MAX_ROWS_BYTES = 8 * 1024 * 1024;

/** What an agent is told about the addresses of a package that is not public: GET /v1/pub answers them
 *  only to a reader the package's audience admits, so a program with no credential gets 404. */
const NOT_PUBLIC_ADDRESS_NOTE = 'The address is permanent and answers byte ranges, but this package is not public: '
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

const jsonContent = (value: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});
const errContent = (value: unknown) => ({ ...jsonContent(value), isError: true as const });

export function registerCoreDataPackageTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    /** The session's caller (services/caller-context.ts), for the publish gate. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();
    const store = { storage, config };

    // aimeat://datapackage/{owner}/{name}: the descriptor and a first-rows sample, read as this session.
    registerDatapackageResource(mcp, storage, config, caller);
    // aimeat_dataproduct: a definition that builds a package version from material (mcp/dataproduct.ts).
    registerDataProductTool(mcp, config, storage, caller);
    // aimeat_reuse: find material others offer and take it into use with a receipt (mcp/reuse.ts).
    registerReuseTool(mcp, config, storage, caller);
    // aimeat_party: outside parties and the named shares of packages to them (mcp/party.ts).
    registerPartyTool(mcp, config, storage, caller);
    // aimeat_receiver and aimeat_admin_receivers: the address and key an outside program writes into one
    // place of the owner's data with (mcp/receivers.ts).
    registerReceiverTools(mcp, config, storage, caller);
    // aimeat_mandate: a signed proof of what an agent may do, prepared here and signed by the owner (mcp/mandate.ts).
    registerMandateTool(mcp, config, storage, caller);
    // The owner's side of the Dataspace Protocol (plan D8.3).
    registerDataspaceTool(mcp, config, storage, caller);

    /**
     * The refusal REST gives (GET /v1/datapackages/..., 403 SCOPE_DENIED naming storage:read) when this
     * session acts for the package's owner, lacks storage:read, and the owner can open what it asked
     * for. Null otherwise, so a missing package stays NOT_FOUND. The tool's catalog scope is storage:read
     * and the session gate refuses it first while scopes are enforced (AIMEAT_MCP_ENFORCE_SCOPES); this
     * is the answer on a node that turned enforcement off.
     */
    const scopeRefusal = async (ref: string, reader: DatapackageReader) => {
        // A withdrawn package answers GONE to a reader its audience admits, as REST answers 410.
        const withdrawn = await withdrawalOfRef(store, ref, config.nodeId, reader);
        if (withdrawn) return toolError('GONE', withdrawnMessage(ref, withdrawn.withdrawnAt));
        const parsed = parseRef(ref, config.nodeId);
        if (!parsed || !lacksPackageReadScope(parsed.ownerGhii, reader, parsed.name)) return null;
        // The word is the cause only when this session cannot open the package: one it opens whose
        // rows a label hides gets NOT_FOUND, as REST answers, since storage:read would not open them
        // (coherence review 2026-12, C7).
        if (await openPackage(store, ref, config.nodeId, reader)) return null;
        if (!(await openPackage(store, ref, config.nodeId, ownerAuthOf(parsed.ownerGhii)))) return null;
        return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_datapackage_export', [DATAPACKAGE_READ_SCOPE], { baseUrl: config.baseUrl, agentGaii }) }], isError: true as const };
    };

    // ── aimeat_datapackage_publish ──
    mcp.registerTool(
        'aimeat_datapackage_publish',
        {
            description: descriptionFor('aimeat_datapackage_publish'),
            inputSchema: zodShapeFor('aimeat_datapackage_publish'),
            annotations: annotationsFor('aimeat_datapackage_publish'),
        },
        async ({ name, changes, resources, title, description, license, sources, legal_basis, ai_provenance, ai_provenance_id, visibility, content }) => {
            const bytes = Buffer.byteLength(JSON.stringify(resources ?? []), 'utf8');
            if (bytes > MAX_ROWS_BYTES) {
                return errContent({
                    code: 'PAYLOAD_TOO_LARGE',
                    message: `The rows are ${Math.round(bytes / 1024)} kB, over the ${MAX_ROWS_BYTES / 1024 / 1024} MB one-call limit.`,
                    what_to_do: 'Publish the table in periods (one version per window), or move the production to an '
                        + 'extension action or a workflow step — there the rows never pass through a model context and '
                        + 'are neither token-billed nor size-capped by this tool.',
                });
            }

            // The shared anonymous principal does not publish, as POST /v1/datapackages refuses it:
            // a package is written outside the anonymous namespaces and read by other people.
            if (isAnonymousPrincipal({ sub: agentGaii })) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);

            // Publishing it public (the default) asks the publish gate, as POST /v1/datapackages does.
            const ownerGhii = ownerGhiiOf(agentGaii);
            const gate = await datapackagePublishGate(store, caller(), undefined, ownerGhii, name, visibility);
            if (gate.kind === 'refused') return errContent({ code: gate.code, message: gate.message, published: false });
            const out = await publishPackage(store, ownerGhii, {
                name, changes,
                resources: (resources ?? []).map(r => ({
                    name: r.name,
                    rows: r.rows ?? [],
                    schema: (r.schema as TableSchema | undefined) ?? 'infer',
                    ...(r.title ? { title: r.title } : {}),
                    ...(r.description ? { description: r.description } : {}),
                })),
                ...(title ? { title } : {}),
                ...(description ? { description } : {}),
                provenance: {
                    ...(license ? { license } : {}),
                    ...(sources?.length ? { sources } : {}),
                    ...(legal_basis ? { legalBasis: legal_basis } : {}),
                },
                ...(content ? { content } : {}),
                declaredProvenance: toDeclaredProvenance(ai_provenance),
                ...(ai_provenance_id ? { declaredProvenanceId: ai_provenance_id } : {}),
                ...(gate.visibility !== undefined ? { visibility: gate.visibility } : {}),
            }, { gaii: agentGaii, kind: 'agent' });

            if (!out.ok) {
                // The coordinates, not a verdict. An agent that gets "row 412, column dispensed_at,
                // expected date, got n/a" can fix the row; one that gets "invalid" re-sends the same
                // table with a different prompt.
                return errContent({
                    code: out.code,
                    message: out.message,
                    issues: out.issues.slice(0, 50),
                    issues_total: out.issues.length,
                    published: false,
                    note: 'Nothing was written. The package is still at its previous version.',
                });
            }
            // The open page hears about it, the same domain POST /v1/datapackages emits.
            emitChange('files');
            // The gate's request, or the personal-data one POST /v1/datapackages files the same way.
            const asked = await askAfterPublish(store, caller().owner, ownerGhii, name, out, gate, () => requesterOf(store, caller()))
                ?? closedNodeWarnings(gate.warning);
            return jsonContent({
                ...(await writeProvenanceEcho(storage, config, out.descriptor.aimeat.aiProvenanceId)),
                // Published, not public yet: the owner approves (its next_step says what to tell them).
                ...asked,
                package_id: out.descriptor.aimeat.packageId,
                content_hash: out.contentHash,
                descriptor_url: out.descriptorUrl,
                unchanged: out.unchanged,
                schema_source: out.descriptor.aimeat.schemaSource,
                resources: out.resources,
                ...(out.pruned.length ? {
                    pruned_versions: out.pruned,
                    pruned_note: 'The retention policy removed these older versions. Anyone pinned to one now gets a 404.',
                } : {}),
                note: out.unchanged
                    ? 'Identical content was already published — this is NOT a new version. Say "no change", not "updated".'
                    : await openPackage(store, `pkg:${localAccountName(ownerGhii)}/${name}@${out.contentHash}`, config.nodeId, null)
                        ? 'Published. descriptor_url is permanent, needs no authentication and answers byte ranges: give it to '
                            + 'DuckDB, pandas, frictionless-py or a person. Do not re-download the rows to pass them on. A spreadsheet '
                            + `program opens the OData feed instead: ${config.baseUrl.replace(/\/+$/, '')}/v1/odata/${encodeURIComponent(localAccountName(ownerGhii))}/${encodeURIComponent(name)}.`
                        : `Published. ${NOT_PUBLIC_ADDRESS_NOTE}`,
            });
        },
    );

    // ── aimeat_datapackage_export ──
    mcp.registerTool(
        'aimeat_datapackage_export',
        {
            description: descriptionFor('aimeat_datapackage_export'),
            inputSchema: zodShapeFor('aimeat_datapackage_export'),
            annotations: annotationsFor('aimeat_datapackage_export'),
        },
        async ({ ref, resource, format, limit, offset, select, from, to, filter, orderby }) => {
            // This session as a reader, with its roles and its current scopes: an agent of the owner
            // reads a private package of its owner only with storage:read, and every other package
            // on its audience (secaudit 2026-10 v41).
            const session = caller().auth;
            // An EXCHANGE contract admits its holder here as it does on REST, OData and GET /v1/pub: the
            // service decides it and meters the data read (services/datapackage/contract-read.ts). A
            // reader the package's audience already admits gets no contract answer and reads as before.
            const parsed = parseRef(ref, config.nodeId);
            const contract = parsed ? await contractReadOfRef(store, session, parsed) : null;
            if (contract && !contract.ok) return toolError(contract.code, contract.message);
            const reader = contract ? contract.reader : session;
            const readRef = contract && parsed ? `pkg:${localAccountName(parsed.ownerGhii)}/${parsed.name}@${contract.version}` : ref;
            const opened = await openPackage(store, readRef, config.nodeId, reader);
            if (!opened) {
                if (contract) return errContent({ code: 'NOT_FOUND', message: `No such data package: ${ref}` });
                return (await scopeRefusal(ref, reader)) ?? errContent({ code: 'NOT_FOUND', message: `No such data package: ${ref}` });
            }
            const res = opened.descriptor.resources.find(r => r.name === resource);
            if (!res) {
                return errContent({
                    code: 'NOT_FOUND',
                    message: `Package ${ref} has no resource "${resource}"`,
                    available: opened.descriptor.resources.map(r => r.name),
                });
            }
            const csvUrl = opened.descriptorUrl.replace(/datapackage\.json$/, '') + res.path.split('/').map(encodeURIComponent).join('/');

            const searched = [['from', from], ['to', to], ['filter', filter], ['orderby', orderby]].filter(([, v]) => v).map(([k]) => k);
            if (format === 'url' && searched.length) {
                return toolError('INVALID_INPUT', `format "url" gives the address of the whole table, so it takes no ${searched.join(', ')}. Use format "json" or "csv" to search.`);
            }
            if (format === 'url') {
                // The OData feed is what a spreadsheet program opens: the CSV keeps every value as it was
                // published, so a cell that starts with =, +, - or @ may run as a formula in a spreadsheet
                // (services/datapackage/table.ts cell(); decision 3 of 2026-12-14). A pinned read pins the feed.
                const pinned = /@(sha256:[a-f0-9]{64})$/.exec(readRef)?.[1];
                const odataUrl = `${config.baseUrl.replace(/\/+$/, '')}/v1/odata/${encodeURIComponent(localAccountName(parsed?.ownerGhii ?? ''))}/${encodeURIComponent(parsed?.name ?? '')}`
                    + (pinned ? `?version=${encodeURIComponent(pinned)}` : '');
                return jsonContent({
                    format: 'url',
                    url: csvUrl,
                    descriptor_url: opened.descriptorUrl,
                    odata_url: odataUrl,
                    content_hash: opened.descriptor.aimeat.contentHash,
                    rows: res.rowCount,
                    bytes: res.bytes,
                    // The Table Schema IS the answer to "what columns does this have". An agent
                    // delivering this into another program reads it here rather than sampling rows.
                    schema: res.schema,
                    // What the rows are, and the days they cover when the publisher named a time column.
                    ...(opened.descriptor.aimeat.content ? { content: contentView(opened.descriptor.aimeat.content) } : {}),
                    ...(res.period ? { period: res.period } : {}),
                    recipes: {
                        duckdb: `SELECT * FROM read_csv('${csvUrl}');`,
                        // MEASURED, not assumed: a bare pandas.read_csv() re-sniffs the types and
                        // read the article number '001000' back as the integer 1000, losing the
                        // padding and the join key, while DuckDB kept the same bytes as VARCHAR.
                        // The Table Schema is the authority — pass it, and the readers agree.
                        pandas: `pandas.read_csv('${csvUrl}', dtype=${JSON.stringify(pandasDtypes(res.schema))})`,
                        pandas_note: 'Pass dtype. Without it pandas re-sniffs and turns a zero-padded identifier into a number.',
                        frictionless: `frictionless.Package('${opened.descriptorUrl}')`,
                        spreadsheet: `A spreadsheet program opens the OData feed, not the CSV: in Excel or Power BI, Get Data › OData feed › ${odataUrl}. `
                            + 'The CSV keeps every value as it was published, so a spreadsheet that opens it may run a cell that starts with =, +, - or @ as a formula.',
                    },
                    // GET /v1/pub serves a package's files on the package's audience: only a public
                    // package's address works with no credential (services/datapackage/audience.ts).
                    open_to_anyone: opened.openToAnyone,
                    note: opened.openToAnyone
                        ? 'Permanent, no authentication, answers byte ranges. Pass this address on rather than the rows.'
                        : NOT_PUBLIC_ADDRESS_NOTE,
                });
            }

            const page = await readRows(store, readRef, config.nodeId, resource, {
                offset: offset ?? 0, limit: limit ?? 500, ...(select?.length ? { select } : {}),
                ...(from ? { from } : {}), ...(to ? { to } : {}), ...(filter ? { filter } : {}), ...(orderby ? { orderby } : {}),
            }, reader);
            if (!page) {
                if (contract) return errContent({ code: 'NOT_FOUND', message: `Could not read ${resource} of ${ref}` });
                return (await scopeRefusal(ref, reader)) ?? errContent({ code: 'NOT_FOUND', message: `Could not read ${resource} of ${ref}` });
            }
            if ('refused' in page) return toolError('INVALID_INPUT', page.refused);
            // A contract's data read is charged after the rows were read and before they are sent, as REST
            // charges a row window; a refused charge sends no rows.
            if (contract) {
                const paid = await contract.charge();
                if (!paid.ok) return toolError(paid.code, paid.message);
            }
            const truncated = page.total > page.rows.length + (offset ?? 0);
            const body = format === 'csv'
                ? { format: 'csv', csv: toCsv(page.rows, page.schema).toString('utf8') }
                : { format: 'json', rows: page.rows };
            return jsonContent({
                ...body,
                schema: page.schema,
                total: page.total,
                returned: page.rows.length,
                truncated,
                url: csvUrl,
                ...(truncated ? {
                    note: 'This is a WINDOW, not the table. For the whole thing use format "url" and let the target '
                        + 'program read the address — pulling every row through a model context is slow and billed.',
                } : {}),
            });
        },
    );

    // ── aimeat_datapackage_withdraw ──
    // The same service DELETE /v1/datapackages/{owner}/{name} calls (services/datapackage/withdraw.ts),
    // which decides who may withdraw: the owner's principal with storage:write.
    mcp.registerTool(
        'aimeat_datapackage_withdraw',
        {
            description: descriptionFor('aimeat_datapackage_withdraw'),
            inputSchema: zodShapeFor('aimeat_datapackage_withdraw'),
            annotations: annotationsFor('aimeat_datapackage_withdraw'),
        },
        async ({ ref, purge }) => {
            if (isAnonymousPrincipal({ sub: agentGaii })) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const parsed = parseRef(ref, config.nodeId);
            if (!parsed) return toolError('INVALID_INPUT', 'ref must look like "pkg:owner/name".');
            const out = await withdrawPackage(store, caller(), parsed.ownerGhii, parsed.name, { purge: purge === true });
            if (!out.ok) {
                if (out.code === 'SCOPE_DENIED') {
                    return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_datapackage_withdraw', [DATAPACKAGE_WITHDRAW_SCOPE], { baseUrl: config.baseUrl, agentGaii }) }], isError: true as const };
                }
                return toolError(out.code, out.message);
            }
            return jsonContent({
                package_id: out.packageId, status: 'withdrawn', withdrawn_at: out.withdrawnAt, purged: out.purged,
                already_withdrawn: out.alreadyWithdrawn, files_deleted: out.filesDeleted, catalogue_removed: out.catalogueRemoved,
                paid_contracts: out.paidContracts,
                note: (out.purged
                    ? 'The package and every stored file of it are deleted. Its addresses answer 404 now.'
                    : 'Withdrawn: every read of the package answers 410 and it is out of the catalogue. Publishing a version again restores it.')
                    + (out.paidContracts.length ? ' The buyers in paid_contracts had paid for more than they used. The server moved no money: the owner returns the unused part, or publishes the package again.' : ''),
            });
        },
    );

    // ── aimeat_datapackage_sell ──
    // The same service PUT /v1/datapackages/{owner}/{name}/exchange calls (services/exchange/datapackage.ts),
    // which decides who may sell (the owner's principal with exchange:write) and asks the data
    // intermediation setting before a new listing.
    mcp.registerTool(
        'aimeat_datapackage_sell',
        {
            description: descriptionFor('aimeat_datapackage_sell'),
            inputSchema: zodShapeFor('aimeat_datapackage_sell'),
            annotations: annotationsFor('aimeat_datapackage_sell'),
        },
        async (args) => {
            if (isAnonymousPrincipal({ sub: agentGaii })) return toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL);
            const { ref, ...terms } = args as { ref: string } & Record<string, unknown>;
            const m = /^pkg:([^/@]+)\/([^@]+)(?:@sha256:[a-f0-9]{64})?$/.exec(ref);
            if (!m) return toolError('INVALID_INPUT', 'ref must look like "pkg:owner/name".');
            const out = await setPackageExchange(store, caller(), m[1]!, m[2]!, terms,
                async (ownerGhii, name) => exchangeOutcome(await reconcileAfterPackageWrite(storage, ownerGhii, name), 'aimeat_datapackage_sell again'));
            if (!out.ok) {
                if (out.code === 'SCOPE_DENIED') {
                    return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_datapackage_sell', [EXCHANGE_WRITE_SCOPE], { baseUrl: config.baseUrl, agentGaii }) }], isError: true as const };
                }
                return toolError(out.code, out.message);
            }
            return jsonContent({ exchange: out.terms, listing: out.listing });
        },
    );
}
