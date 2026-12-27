/**
 * @file src/services/federation/member-act/use-from.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which servers the people who used a provider's offerings came from (federation phase A.4,
 *   decision P24: use across servers shows in the views the provider already has, and the row says the
 *   server and the network). A forwarded call runs as a relay agent of the person's member account, so
 *   the usage rows name the member account and never the home. This record says it per offering.
 *
 *   WRITTEN by the server that runs a forwarded call, once the call ends (act.ts): for each offering the
 *   call used (noted at the metered gate, metered/access.ts, through the call's collector in money.ts),
 *   one more call from the person's home server, with the networks this server shares with that server.
 *   READ by the provider's overview (overview/internal/overview-sources.ts), for the period it shows.
 *
 *   Record: under the provider's own account, `federation.work.from.<YYYY-MM>` (the reserved prefix
 *   `federation.work.`, so only the node writes it), holding per day, per offering coordinate and per
 *   home server `{ calls, networks }`; kept 400 days. No person is named: a server and its networks.
 * @structure UseFrom · recordUsesFrom() · usesFromIn()
 * @usage const from = await usesFromIn(storage, ownerGhii, '2026-12-01', '2026-12-16');
 * @version-history
 *   v1.0.1 — 2026-12-16 — A use is written only under a full identity (change-prover run of phase A.4).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.4).
 */
import type { Storage } from '../../../storage/interface.js';
import { updateRecord } from '../../record-cas.js';
import { utcDayOf } from '../../federation-record/use-counter.js';

/** One home server's calls on one offering. */
export interface UseFrom { calls: number; networks: string[] }
type Month = { days: Record<string, Record<string, Record<string, UseFrom>>> };

const monthKey = (day: string) => `federation.work.from.${day.slice(0, 7)}`;
const parse = (v: unknown): Month => {
  const days = (v as Partial<Month> | null)?.days;
  return { days: days && typeof days === 'object' ? days : {} };
};

/** Add one call per used offering to each provider's record, from `home` with its `networks`. */
export async function recordUsesFrom(
  storage: Storage, home: string, networks: readonly string[], uses: ReadonlyArray<{ provider: string; coordinate: string }>,
): Promise<void> {
  if (!uses.length) return;
  const day = utcDayOf();
  const byProvider = new Map<string, string[]>();
  for (const u of uses) byProvider.set(u.provider, [...(byProvider.get(u.provider) ?? []), u.coordinate]);
  for (const [provider, coordinates] of byProvider) {
    // Only under a full identity of an account: a bare name is no account (change-prover run of phase A.4).
    if (!provider.includes('@')) continue;
    await updateRecord(storage, provider, monthKey(day), parse, cur => {
      const d = { ...(cur.days[day] ?? {}) };
      for (const c of coordinates) {
        const row = { ...(d[c] ?? {}) };
        const was = row[home] ?? { calls: 0, networks: [] };
        row[home] = { calls: was.calls + 1, networks: [...new Set([...was.networks, ...networks])].sort() };
        d[c] = row;
      }
      return { days: { ...cur.days, [day]: d } };
    }, { tag: 'federation-use-from', ttlHours: 400 * 24 });
  }
}

/** Per offering coordinate, per home server, the calls in [fromDay, toDay] (UTC days, both included). */
export async function usesFromIn(storage: Storage, providerGhii: string, fromDay: string, toDay: string): Promise<Map<string, Map<string, UseFrom>>> {
  const months = new Set<string>();
  for (let t = Date.parse(`${fromDay}T00:00:00Z`); t <= Date.parse(`${toDay}T00:00:00Z`); t += 86_400_000) months.add(new Date(t).toISOString().slice(0, 7));
  const out = new Map<string, Map<string, UseFrom>>();
  for (const m of months) {
    const rec = parse((await storage.getMemory(providerGhii, `federation.work.from.${m}`))?.value);
    for (const [day, coords] of Object.entries(rec.days)) {
      if (day < fromDay || day > toDay) continue;
      for (const [c, homes] of Object.entries(coords)) {
        const row = out.get(c) ?? new Map<string, UseFrom>();
        for (const [home, u] of Object.entries(homes)) {
          const was = row.get(home) ?? { calls: 0, networks: [] };
          row.set(home, { calls: was.calls + (u.calls ?? 0), networks: [...new Set([...was.networks, ...(u.networks ?? [])])].sort() });
        }
        out.set(c, row);
      }
    }
  }
  return out;
}
