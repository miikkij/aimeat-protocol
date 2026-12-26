/**
 * @file services/packages/distribution/internal/distribution-notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The receiving AIMEAT's side of distribution: its operators are told when a private
 *   package becomes available to it, when its updates end in 14 days, and when they have ended (design
 *   doc-mx8wp3bjj2mt, E; approved 4.12.2026).
 *
 *   THIS AIMEAT READS, THE REPOSITORY SENDS NOTHING. The facts come from the repository's signed
 *   listing, which this node asks for (catalogue/default-repository.ts fetchPrivateListing): in the
 *   daily package check, and when a person opens Get apps. So a group's owner has no path into this
 *   AIMEAT. The cost is a delay of at most a day.
 *
 *   ONCE EACH. What was told is one record, `package-distribution.seen` under `system@<nodeId>`:
 *   per package, when it was first seen and the end date each notice was sent for. A new end date (a
 *   renewal, a new distribution) is told again.
 *
 *   WHAT THE NOTICE NAMES. The package's name and the date. Never a group, a group's name or another
 *   AIMEAT: the listing carries none (package-entitlements.ts repositoryListing).
 * @structure SEEN_KEY · ENDING_DAYS · GONE_DAYS · noticeDistributions()
 * @usage await noticeDistributions({ storage, config }, privateEntries);
 * @version-history
 *   2026-12-17 — A package the listing no longer names is marked `gone_since` and forgotten GONE_DAYS
 *     later, so the seen record holds what is served now (security review portion 28, F-fb749a098d).
 *   v1.0.0 — 2026-12-04 — Initial (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 */
import type { Storage } from '../../../../storage/interface.js';
import type { AimeatConfig } from '../../../../config.js';
import { updateRecord, UNCHANGED } from '../../../record-cas.js';
import { notify, type NotifyInput } from '../../../notify.js';
import { listOperatorGhiis } from '../../../operators.js';
import { getAppsLink } from '../../../notifications/links.js';
import { logger } from '../../../../utils/logger.js';

export const SEEN_KEY = 'package-distribution.seen';
/** How many days before the end of updates the operators are told. */
export const ENDING_DAYS = 14;

/** How many days a package the listing stopped naming is remembered, so a short absence is not announced again. */
export const GONE_DAYS = 30;

interface SeenEntry { first_seen: string; ending_told?: string; ended_told?: string; gone_since?: string }
interface Seen { packages: Record<string, SeenEntry> }

/** What a notice needs of one private package of the signed listing. */
export interface DistributedPackage {
  group_id: string;
  name: string;
  catalog?: { name?: { [lang: string]: string } | string } | null;
  distribution: { source: 'bought' | 'distributed'; updates_until: string | null };
}

const parse = (v: unknown): Seen => {
  const o = v as Partial<Seen> | null;
  return { packages: o && o.packages && typeof o.packages === 'object' ? { ...o.packages } : {} };
};

/** The package's name as a person reads it: the catalogue name in English, else the package name. */
function nameOf(p: DistributedPackage): string {
  const n = p.catalog?.name;
  if (typeof n === 'string' && n) return n;
  if (n && typeof n === 'object' && typeof n.en === 'string' && n.en) return n.en;
  return p.name;
}

/**
 * Tell this AIMEAT's operators what is new in the private packages the repository serves it. Returns
 * how many notices went out (to each operator).
 */
export async function noticeDistributions(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> & Partial<AimeatConfig> }, packages: DistributedPackage[], nowMs = Date.now(),
): Promise<number> {
  const now = new Date(nowMs).toISOString();
  let toSend: NotifyInput[] = [];
  await updateRecord<Seen>(deps.storage, `system@${deps.config.nodeId}`, SEEN_KEY, parse, cur => {
    toSend = [];
    const next: Seen = { packages: { ...cur.packages } };
    for (const p of packages) {
      const name = nameOf(p);
      const link = getAppsLink(p.group_id);
      const had = next.packages[p.group_id];
      const entry: SeenEntry = had ? { ...had } : { first_seen: now };
      if (!had) {
        toSend.push({
          type: 'package_distributed', title: `${name} is available to this AIMEAT`, link,
          body: 'Open Get apps to read about it and install it.',
          i18n: { key: p.distribution.source === 'bought' ? 'package_bought_available' : 'package_distributed', vars: { name } },
        });
      }
      const until = p.distribution.updates_until;
      const end = until ? Date.parse(until) : NaN;
      if (until && Number.isFinite(end)) {
        const date = until.slice(0, 10);
        if (end <= nowMs && entry.ended_told !== until && had) {
          // A package seen first after its end was never running here: nothing ended for this AIMEAT.
          entry.ended_told = until;
          toSend.push({
            type: 'package_distribution_ended', title: `Updates for ${name} have ended`, link,
            body: 'This AIMEAT gets no new versions of the package. The installed version keeps working.',
            i18n: { key: p.distribution.source === 'bought' ? 'package_bought_updates_ended' : 'package_distribution_ended', vars: { name, date } },
          });
        } else if (end > nowMs && end - nowMs <= ENDING_DAYS * 86_400_000 && entry.ending_told !== until) {
          entry.ending_told = until;
          toSend.push({
            type: 'package_distribution_ending', title: `Updates for ${name} end on ${date}`, link,
            body: 'After that date this AIMEAT gets no new versions of the package. The installed version keeps working.',
            i18n: { key: p.distribution.source === 'bought' ? 'package_bought_updates_ending' : 'package_distribution_ending', vars: { name, date } },
          });
        }
      }
      delete entry.gone_since;
      next.packages[p.group_id] = entry;
    }
    // A package the listing no longer names is marked, and forgotten GONE_DAYS later: the record holds
    // what the repository serves now, not every package it ever listed (F-fb749a098d). One that comes
    // back within those days is not announced again.
    const listed = new Set(packages.map(p => p.group_id));
    let pruned = false;
    for (const [id, entry] of Object.entries(next.packages)) {
      if (listed.has(id)) continue;
      if (!entry.gone_since) { next.packages[id] = { ...entry, gone_since: now }; pruned = true; }
      else if (nowMs - Date.parse(entry.gone_since) > GONE_DAYS * 86_400_000) { delete next.packages[id]; pruned = true; }
    }
    return toSend.length || pruned || Object.keys(next.packages).length !== Object.keys(cur.packages).length
      || packages.some(p => cur.packages[p.group_id]?.gone_since) ? next : UNCHANGED;
  }, { tag: 'package-distribution' });
  if (!toSend.length) return 0;
  const operators = await listOperatorGhiis(deps.storage, deps.config as AimeatConfig);
  for (const n of toSend) {
    await Promise.all(operators.map(ghii => notify(deps.storage, ghii, n).catch(err => {
      logger.warn('Could not tell an operator about a distributed package', { type: n.type, error: String(err) });
    })));
  }
  return toSend.length;
}
