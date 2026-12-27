/**
 * @file src/services/account/external-open-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step that names the outsider accounts that are open past their last day (security
 *   review portion 72, item 8; Jouni, 2026-12-27). Before 2026-12-26 a person's home server or an
 *   organisation's directory could open an account again after the hourly round had closed it on its last
 *   day (external-round.ts). An operator can have opened one on purpose, and nothing tells the two apart, so
 *   the step closes none: one incident on the Security page names each account with its last day and the
 *   address of the page where it is closed.
 *
 *   An account whose day has passed and that the round has not closed yet is not named: the next round
 *   closes it. A node with none gets no incident. The step runs once per node.
 * @structure EXTERNAL_OPEN_KEY · openPastLastDay(storage, now) · reportOpenExternalsOnce(storage, config)
 * @usage await reportOpenExternalsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 8).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { recordRequiredIncident } from '../security-incident.js';
import { EXTERNAL_GAII, type ExternalMark } from './external.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const EXTERNAL_OPEN_KEY = 'migrations.secaudit2026dec.external-open-past-last-day';

/** The outsider accounts the round closed on their last day and that are open now, with that day. */
export async function openPastLastDay(storage: Storage, now = new Date().toISOString()): Promise<Array<{ owner: string; until: string }>> {
  const marks = (await listAllMemoryPages(storage, { prefix: 'external.', ownerPrefix: EXTERNAL_GAII })).items;
  const open: Array<{ owner: string; until: string }> = [];
  for (const rec of marks) {
    const mark = rec.value as ExternalMark | null;
    if (rec.ownerGaii !== EXTERNAL_GAII || !mark?.closedAt || mark.until > now) continue;
    const owner = rec.key.slice('external.'.length);
    const account = await storage.getOwner(owner);
    if (account && !account.disabledAt) open.push({ owner, until: mark.until });
  }
  return open.sort((a, b) => a.owner.localeCompare(b.owner));
}

/**
 * Name the accounts in one Security page incident, and record the run. Changes no account. Throws when
 * a write fails, and then leaves no record, so the next start tries again.
 * @returns the full identities named, or null on a node that ran the step before
 */
export async function reportOpenExternalsOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>): Promise<string[] | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, EXTERNAL_OPEN_KEY);
  if (!claim) return null;
  try {
    const open = await openPastLastDay(storage);
    const named = open.map(o => `${o.owner}@${config.nodeId}`);
    if (open.length) {
      const accounts = open.map((o, i) => `${named[i]} (${o.until.slice(0, 10)})`).join(', ');
      const page = `${config.baseUrl.replace(/\/+$/, '')}/v1/admin?tab=owners`;
      await recordRequiredIncident(storage, config, {
        type: 'external_accounts_open',
        code: 'EXTERNAL_OPEN_PAST_LAST_DAY',
        actorGhii: `system@${config.nodeId}`,
        actorName: 'node',
        source: 'boot',
        params: { count: String(open.length), accounts, page },
        detail: `${open.length} outsider account(s) are open past the last day their invitation gave: ${accounts}. `
          + 'The server closed each on its day, and an operator, the person\'s home server or an organisation\'s directory opened it again. '
          + `Nothing was changed. Close each one that must not be open at ${page} (aimeat_admin_owner_disable). To give one more days, invite `
          + 'the person again by email with a new number of days (aimeat_organism_invite_email with external_days).',
      });
      logger.warn(`${open.length} outsider account(s) are open past their last day; see the Security page`);
    }
    // The count alone: the names are in the incident, which an erasure rewrites.
    await claim.finish({ at: new Date().toISOString(), accounts: open.length });
    return named;
  } catch (err) {
    await claim.release();
    throw err;
  }
}
