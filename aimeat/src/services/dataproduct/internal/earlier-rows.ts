/**
 * @file src/services/dataproduct/internal/earlier-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a run says when a product that published rows now publishes figures (`aggregate`): the
 *   earlier versions with the rows are still stored (Jouni, 2026-12-29). They are the owner's, a version keeps
 *   the audience it was published to, and a share made while the package had the rows opens them, so the run
 *   deletes nothing. It names them in its answer and in a notice to the owner, with what removes them.
 *
 *   A product that collects a history starts it again in that run (./history.ts historyBase), and the days
 *   collected before are in those versions. The preview, the run's answer and the notice say so too. When the
 *   product's own retention removed those versions in the run, the answer and the notice say that the days
 *   went with them.
 *
 *   Told by the run that follows a version with rows, so once: the version before the next run has figures.
 * @structure EARLIER_ROWS_STORED · HISTORY_STARTS_AGAIN · figuresOverRows · rowsBefore ·
 *   historyStartsAgain · tellEarlierRows
 * @usage const warning = await tellEarlierRows(deps, ownerGhii, def, before, startsAgain);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-1).
 */
import { descriptorKey } from '../../datapackage-record/contract.js';
import { madeFigures } from '../../datapackage-record/share-versions.js';
import type { CurrentTables } from '../../datapackage/current-tables.js';
import type { DataProductDefinition } from '../../dataproduct-record/definition.js';
import { emitChange } from '../../event-bus.js';
import { sharedDataLink } from '../../notifications/links.js';
import { notify } from '../../notify.js';
import { logger } from '../../../utils/logger.js';
import type { SourceDeps } from './source-common.js';

export const EARLIER_ROWS_STORED = 'EARLIER_ROWS_STORED';
export const HISTORY_STARTS_AGAIN = 'HISTORY_STARTS_AGAIN';

type Warning = { code: typeof EARLIER_ROWS_STORED | typeof HISTORY_STARTS_AGAIN; message: string };

/** Does `def` publish figures, where the version these transformations are of has rows? */
export const figuresOverRows = (def: Pick<DataProductDefinition, 'aggregate'>, transformations: CurrentTables['transformations']): boolean =>
    !!def.aggregate?.length && !madeFigures(transformations);

/** The version with rows that a run of `def` puts figures in place of, or undefined when it does not. */
export function rowsBefore(def: Pick<DataProductDefinition, 'aggregate'>, current: CurrentTables | null): string | undefined {
    return current && figuresOverRows(def, current.transformations) ? current.contentHash : undefined;
}

/** What a preview says of a run that starts the history again. */
export function historyStartsAgain(def: Pick<DataProductDefinition, 'retention'>): Warning {
    return {
        code: HISTORY_STARTS_AGAIN,
        message: 'A run of this publishes figures in place of rows, so its history starts again: the version has the figures of the day of the run only. The days collected before stay in the earlier versions. '
            + (def.retention
                ? `The product's retention (keep ${def.retention.keep} ${def.retention.unit}) removes those versions when their time comes, and the days with them. To keep the days, make the retention longer before the run.`
                : 'They are not deleted.'),
    };
}

/**
 * Tell the owner that the version `before` and the ones before it are still stored, and, with
 * `startsAgain`, that the history starts again and its earlier days are in them. When the run's retention
 * removed `before`: undefined, or that the collected days went with it. The notice is best-effort: one that
 * fails changes nothing about the run.
 */
export async function tellEarlierRows(
    deps: SourceDeps, ownerGhii: string, def: Pick<DataProductDefinition, 'name' | 'title'>, before: string, startsAgain: boolean,
): Promise<Warning | undefined> {
    const stored = !!(await deps.storage.getStorageFileMeta(ownerGhii, descriptorKey(def.name, before)));
    if (!stored && !startsAgain) return undefined;
    const name = def.title ?? def.name;
    const remove = 'ask your AI to make the data product keep only its newest version. They are then deleted when it next publishes a new version.';
    const said = !stored
        ? {
            key: 'dataproduct_history_again', title: `The history of "${name}" started again`,
            body: 'The new version has figures only, so its history starts again from this version. The days collected before were in the earlier versions with the rows. They are deleted, because the data product does not keep those versions.',
        }
        : startsAgain
            ? {
                key: 'dataproduct_earlier_rows_history', title: `Earlier versions of "${name}" still have the rows`,
                body: 'The new version has figures only, so its history starts again from this version. The days collected before are in the earlier versions with the rows. Those versions are still stored, and whoever could read them still can. '
                    + `To remove them and their days, ${remove}`,
            }
            : {
                key: 'dataproduct_earlier_rows', title: `Earlier versions of "${name}" still have the rows`,
                body: `The new version has figures only. The earlier versions with the rows are still stored, and whoever could read them still can. To remove them, ${remove}`,
            };
    try {
        await notify(deps.storage, ownerGhii, {
            type: 'dataproduct_earlier_rows', title: said.title, body: said.body, link: sharedDataLink(def.name), i18n: { key: said.key, vars: { name } },
        });
        emitChange('notifications', ownerGhii);
    } catch (err) {
        logger.warn('dataproduct: the owner could not be told about earlier versions with rows', { name: def.name, error: String(err) });
    }
    if (!stored) {
        return {
            code: HISTORY_STARTS_AGAIN,
            message: 'This version has figures only, so its history starts again from this version. The days collected before were in the earlier versions with the rows, and the product\'s retention removed those versions.',
        };
    }
    return {
        code: EARLIER_ROWS_STORED,
        message: 'This version has figures only. '
            + (startsAgain ? 'Its history starts again from this version, and the days collected before are in the earlier versions. ' : '')
            + 'The earlier versions with the rows are still stored: each keeps the audience it was published to, and a share made while the package had the rows opens them. '
            + 'To remove them, define the product with retention { "keep": 1, "unit": "versions" }: they are deleted when it next publishes a new version, except one a share pins. Until then nothing about them changes.',
    };
}
