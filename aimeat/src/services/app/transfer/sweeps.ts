/**
 * @file src/services/app/transfer/sweeps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two scheduled sides of moving apps (plan Development doc-mxf06bhe66q5 §2, §4):
 *   - the legal hold forgets a record when its retention ends (`retainUntil`, ten years after the
 *     erasure that held it), so the hold does not only grow (core job legal-hold-sweep, daily);
 *   - the operators are reminded of the apps in operator custody, with how many days each has been
 *     there, so a floating app is given on (ruling 2026-12-08, item 1: the operator is pressed to pass
 *     it on; core job app-custody-reminder, weekly); the same job reminds the owners and admins of an
 *     organism of its apps that wait for a new responsible person (custody 'organism', phase 3b).
 * @structure custodySinceOf · sweepLegalHold · remindAppsInCustody · remindOrganismCustody
 * @usage scheduler.registerCoreHandler('legal-hold-sweep', () => sweepLegalHold(storage, config));
 * @version-history
 *   v1.1.0 — 2026-12-08 — The reminder names operator custody to operators and organism custody to
 *     each organism's owners and admins (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { isOperatorAccount } from '../../../utils/operator-account.js';
import { logger } from '../../../utils/logger.js';
import { notify } from '../../notify.js';
import { notifyManagers } from '../organism-binding/service.js';

const HOLD_PREFIX = 'legalhold.';
const DAY_MS = 86_400_000;

/** When an app came into custody: the newest name it left, which the move into custody wrote. */
export async function custodySinceOf(storage: Storage, appId: string): Promise<string | null> {
  const names = await storage.listAppFormerNames(appId);
  return names.length ? names[names.length - 1]!.movedAt : null;
}

/** Remove every held record whose retention has ended. Returns how many went. */
export async function sweepLegalHold(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<number> {
  const system = `system@${config.nodeId}`;
  const due: Array<{ ownerGaii: string; key: string }> = [];
  for (const r of await storage.listMemoryKeysByPrefix(HOLD_PREFIX)) {
    if (r.ownerGaii !== system) continue;
    const rec = await storage.getMemory(system, r.key);
    const until = Date.parse(String((rec?.value as { retainUntil?: unknown } | undefined)?.retainUntil ?? ''));
    if (Number.isFinite(until) && until <= now) due.push({ ownerGaii: system, key: r.key });
  }
  if (!due.length) return 0;
  await storage.bulkDeleteMemory(due);
  for (const d of due) await storage.pruneMemoryHistory(d.ownerGaii, d.key, 0);
  logger.info('legal hold: records past their retention removed', { count: due.length });
  return due.length;
}

/**
 * Tell every operator which apps are in operator custody and for how long, and the owners and admins
 * of each organism which of its apps wait for a new responsible person. Returns how many apps were named.
 */
export async function remindAppsInCustody(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<number> {
  const organismApps = await remindOrganismCustody(storage, config, now);
  const apps = await storage.listAppsInCustody({ limit: 200, custody: 'operator' });
  if (!apps.length) return organismApps;
  const lines: string[] = [];
  for (const a of apps) {
    const since = await custodySinceOf(storage, a.appId);
    const days = since ? Math.max(0, Math.floor((now - Date.parse(since)) / DAY_MS)) : null;
    lines.push(`${a.filename} (held by ${a.ownerName}${days !== null ? `, ${days} days` : ''})`);
  }
  for (const o of (await storage.listOwners()).filter(isOperatorAccount)) {
    await notify(storage, `${o.name}@${config.nodeId}`, {
      type: 'app_custody', title: `${apps.length} app${apps.length === 1 ? ' is' : 's are'} waiting in operator custody`,
      body: `Give each to someone who takes it on (aimeat_app_transfer, action offer): ${lines.join('; ')}.`,
    }).catch((err: unknown) => logger.warn('app custody: an operator was not reminded', { operator: o.name, error: String(err) }));
  }
  return apps.length + organismApps;
}

/** The organism side of the reminder: one notice per organism, to its owners and admins. */
async function remindOrganismCustody(storage: Storage, config: AimeatConfig, now: number): Promise<number> {
  const apps = await storage.listAppsInCustody({ limit: 200, custody: 'organism' });
  const byOrganism = new Map<string, string[]>();
  for (const a of apps) {
    if (!a.organismId) continue;
    const since = await custodySinceOf(storage, a.appId);
    const days = since ? Math.max(0, Math.floor((now - Date.parse(since)) / DAY_MS)) : null;
    byOrganism.set(a.organismId, [...(byOrganism.get(a.organismId) ?? []), `${a.filename} (held by ${a.ownerName}${days !== null ? `, ${days} days` : ''})`]);
  }
  for (const [id, lines] of byOrganism) {
    const organism = await storage.getOrganism(id);
    if (!organism) continue;
    await notifyManagers({ storage, config }, organism, {
      type: 'app_custody', title: `${lines.length} app${lines.length === 1 ? '' : 's'} of ${organism.name || organism.id} wait for a responsible person`,
      body: `Their paid calls, sales and AI are stopped until then. Give each to a member (aimeat_app_transfer, action offer), or keep it if you hold it (aimeat_app_organism, action keep): ${lines.join('; ')}.`,
    });
  }
  return [...byOrganism.values()].reduce((n, l) => n + l.length, 0);
}
