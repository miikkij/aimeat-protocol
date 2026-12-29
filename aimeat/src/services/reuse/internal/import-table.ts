/**
 * @file src/services/reuse/internal/import-table.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One file read as a table into a data package the organism reads: the step an import of a
 *   catalogue's dataset (./import.ts) and of a file from a shared folder (./import-folder.ts) share, with
 *   the refusals in an import's own words.
 * @structure copyTable(deps, caller, opts, input, item, file, terms, title, loaded)
 * @usage const copied = await copyTable(deps, caller, opts, input, item, file, terms, title);
 * @version-history
 *   2026-12-29 — A run that ends in an error leaves no product of a new import (security review portion 90).
 *   2026-12-26 — copyTable answers `undo`, which takes back the product and the package it made new, and
 *     moves a package that stood before back to its earlier version, for a take refused after the copy
 *     (security review U5, decision 7, hint u008).
 *   v1.0.0 — 2026-12-24 — Extracted from ./import.ts. New: `loaded`, for a file no address on the web has.
 */
import { logger } from '../../../utils/logger.js';
import type { CallerContext } from '../../caller-context.js';
import { creditLine, type ReuseTerms } from '../../datapackage/reuse-terms.js';
import { packageBefore, removeNewPackage, returnToVersionBefore } from '../../datapackage/purge.js';
import { defineProduct, deleteProduct, getProduct, putRunFactsBack, runFactsOf, runStored, type DataProductCtx } from '../../dataproduct/service.js';
import { datastorePart, surveyDatastore } from '../../dataproduct/datastore.js';
import type { FetchedFile } from '../../dataproduct/source-url.js';
import { TableFileError, type TableSurvey } from '../../table-file/contract.js';
import { tableInWords } from '../../table-file/survey.js';
import type { CatalogueFile } from './catalogues.js';
import { COPY_KEYWORD, cut, refuse, type ReuseDeps, type ReuseRefusal, type ReuseResult } from '../contract.js';
import { packageName, partOf, passed, tableOfPackage, type ImportInput, type ImportOptions, type Table } from './import-steps.js';

const NARROW = 'Send the import again with filter (year eq 2026 and city eq \'Turku\') and, when it helps, columns.';
/** The refusal in an import's own words: it has no source by a letter, and the file is not the caller's to split. */
function inWords(no: ReuseRefusal): ReuseRefusal {
    const { what, ...details } = no.details ?? {};
    if (typeof what !== 'string') return { ...no, message: no.message.replace(/^Source A \(url\): /, '') };
    const table = details.table as TableSurvey | undefined;
    const large = no.code === 'TOO_MANY_ROWS' || no.code === 'TABLE_TOO_LARGE';
    return { ...no, details, message: [what, ...(large ? [NARROW] : []), ...(table ? [tableInWords(table)] : [])].join(' ') };
}

/** The address the rows are asked from when the file itself is past the size limit. */
async function partFromPublisher(datastore: string, filter: string | undefined, refused: ReuseRefusal, account: string): Promise<ReuseResult<string>> {
    try {
        if (filter?.trim()) return { ok: true, data: await datastorePart(datastore, filter, account) };
        const table = await surveyDatastore(datastore, account);
        return refuse(413, refused.code, `${refused.message} Its publisher hands out a part of it by conditions on a place, a subject or a year. ${NARROW} ${tableInWords(table)}`, { ...refused.details, table });
    } catch (err) {
        if (err instanceof TableFileError) return refuse(400, err.code, `${err.message}${err.details.table ? ` ${tableInWords(err.details.table as TableSurvey)}` : ''}`, err.details);
        logger.warn('reuse: a datastore did not answer', { error: String(err) });
        return refused;
    }
}

/**
 * Read one file into a data package the organism reads. `loaded`: its bytes, when no address on the web has them.
 * `undo` takes back what this call made new, for a take refused after it (security review U5, decision 7):
 * the product's definition when no earlier import made it, and the package when its pointer was not stored
 * before. A package that stood before goes back to the version it stood on, and a version this run made goes.
 */
export async function copyTable(
    deps: ReuseDeps, caller: CallerContext, opts: ImportOptions, input: ImportInput,
    item: { id: string; title: string; description: string; maker: string; address?: string; terms: ReuseTerms }, file: CatalogueFile, terms: ReuseTerms, title: string, loaded?: FetchedFile,
): Promise<ReuseResult<{ table: Table; publish_request?: unknown; undo: () => Promise<void> }>> {
    const readers = `organism:${input.organism_id}`;
    const part = partOf(input);
    const name = packageName(item.title, `${file.url}\n${input.sheet ?? ''}\n${readers}${part ? `\n${part}` : ''}`);
    const ctx: DataProductCtx = {
        deps, caller, fetched: new Map<string, FetchedFile>(loaded ? [[file.url, loaded]] : []),
        ...(opts.app ? { app: opts.app } : {}), ...(opts.appGrant ? { appGrant: opts.appGrant } : {}),
    };
    // What the person changed on the product after an earlier import (its name, its schedule) is theirs.
    const before = await getProduct(ctx, name);
    if (!before.ok && before.code !== 'NOT_FOUND') return passed(before);
    // The package may stand without the product (the person deleted the product and kept its package).
    const packageThen = await packageBefore(deps, caller.ownerGhii, name);
    // What the earlier import's run recorded on the product, written back when this run is taken back.
    const runThen = before.ok ? await runFactsOf(deps, caller.ownerGhii, name) : null;
    const attempt = async (url: string): Promise<ReuseResult<Awaited<ReturnType<typeof runStored>> & { ok: true }>> => {
        const made = before.ok ? before : await defineProduct(ctx, name, {
            title: cut(title, 200), description: cut(item.description || item.title, 2000), visibility: readers, keywords: [COPY_KEYWORD],
            ...(terms.licence ? { license: terms.licence } : {}),
            attribution: cut(creditLine({ title: item.title, maker: item.maker, terms, ...(item.address ? { address: item.address } : {}) }), 300),
            sources: [{
                id: 'A', kind: 'url', url, resource_name: 'table', ...(input.sheet ? { sheet: input.sheet } : {}),
                ...(input.filter?.trim() ? { filter: input.filter.trim() } : {}), ...(input.columns?.length ? { columns: input.columns } : {}),
            }],
        });
        const takeBack = async (): Promise<void> => { if (made.ok && !before.ok) await deleteProduct(ctx, name); };
        let run: Awaited<ReturnType<typeof runStored>> | null;
        try {
            run = made.ok ? await runStored(ctx, name) : null;
        } catch (err) {
            // An error of this node, and no refusal: the definition this import made goes all the same.
            await takeBack();
            throw err;
        }
        if (run?.ok) return { ok: true, data: run };
        await takeBack();
        return inWords(passed(run ?? made as ReuseRefusal));
    };
    let tried = await attempt(file.url);
    if (!tried.ok && tried.code === 'FILE_TOO_LARGE' && file.datastore && !before.ok) {
        const from = await partFromPublisher(file.datastore, input.filter, tried, caller.ownerGhii);
        tried = from.ok ? await attempt(from.data) : from;
    }
    if (!tried.ok) return tried;
    const run = tried.data;
    const table = await tableOfPackage(deps, caller, `pkg:${caller.owner}/${name}`, readers);
    if (!table) return refuse(500, 'IMPORT_UNREADABLE', 'The table was stored and could not be read back.');
    const undo = async (): Promise<void> => {
        if (!before.ok) await deleteProduct(ctx, name);
        else if (runThen) await putRunFactsBack(deps, caller.ownerGhii, name, runThen, run.data.last_run.at);
        if (!packageThen.pointer) await removeNewPackage(deps, caller.ownerGhii, name, packageThen.record);
        // The package stood before: it goes back to the version it stood on, and a version this run made goes.
        else await returnToVersionBefore(deps, caller.ownerGhii, name, packageThen);
    };
    return { ok: true, data: { table, ...(run.data.publish_request ? { publish_request: run.data.publish_request } : {}), undo } };
}
