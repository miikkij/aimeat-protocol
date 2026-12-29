/**
 * @file src/services/dataproduct/internal/unconfirmed-personal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a run says when its history keeps a personal column the owner has not confirmed. The run
 *   publishes and collects its day all the same: a data product warns about this and never stops for it
 *   (Jouni, 2026-12-29). A definition gets there when it was stored before a column was asked about, or when
 *   a source began to mark a column personal later. Making the definition is where the question is asked
 *   (./history.ts personalRefusal).
 *
 *   Every run's answer and a preview carry the warning, and the definition's `lastRun` names the columns, so
 *   the product's page says it. The owner gets one notice, and the next one only for a column not named in it.
 * @structure HISTORY_PERSONAL_UNCONFIRMED · unconfirmedWarning · tellUnconfirmed
 * @usage await tellUnconfirmed(deps, ownerGhii, def, columns);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import type { DataProductDefinition } from '../../dataproduct-record/definition.js';
import { emitChange } from '../../event-bus.js';
import { sharedDataLink } from '../../notifications/links.js';
import { notify } from '../../notify.js';
import { logger } from '../../../utils/logger.js';
import type { SourceDeps } from './source-common.js';

export const HISTORY_PERSONAL_UNCONFIRMED = 'HISTORY_PERSONAL_UNCONFIRMED';

/** What a run's answer and a preview say of the personal columns nobody has confirmed the history for. */
export function unconfirmedWarning(columns: string[]): { code: typeof HISTORY_PERSONAL_UNCONFIRMED; message: string; columns: string[] } {
    return {
        code: HISTORY_PERSONAL_UNCONFIRMED,
        message: `The history keeps personal data the owner has not confirmed: ${columns.join(', ')}. The data product goes on publishing and collecting. `
            + 'A history keeps also what is deleted from the source later, and a figure counts too: a sum or an average of few rows can be one person\'s own value. '
            + 'Ask the owner. When they agree, define it again with history.confirm_personal: true. Otherwise leave those columns out, publish a count in place of the figure, or turn the history off.',
        columns,
    };
}

/**
 * Tell the owner about the columns, unless the definition's last run named every one of them already.
 * Best-effort: a notice that fails changes nothing about the run.
 */
export async function tellUnconfirmed(
    deps: SourceDeps, ownerGhii: string, def: Pick<DataProductDefinition, 'name' | 'title' | 'lastRun'>, columns: string[],
): Promise<void> {
    const before = def.lastRun?.personal_unconfirmed ?? [];
    if (columns.every(c => before.includes(c))) return;
    const name = def.title ?? def.name;
    const what = columns.join(', ');
    try {
        await notify(deps.storage, ownerGhii, {
            type: 'dataproduct_personal_unconfirmed',
            title: `The history of "${name}" keeps personal data`,
            body: `Your data product updates as before. Its history also keeps these columns with personal data, even when they are deleted from the source: ${what}. Open the data product and confirm this, or leave the columns out.`,
            link: sharedDataLink(def.name), i18n: { key: 'dataproduct_personal_unconfirmed', vars: { name, what } },
        });
        emitChange('notifications', ownerGhii);
    } catch (err) {
        logger.warn('dataproduct: the owner could not be told about unconfirmed personal data in a history', { name: def.name, error: String(err) });
    }
}
