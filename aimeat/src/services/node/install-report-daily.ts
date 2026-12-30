/**
 * @file src/services/node/install-report-daily.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one report a day that is counted (install-report.ts): which periods it is the first
 *   of, and with level `usage` what this node's tools were used for since the last one.
 *
 *   ONE PROCESS SENDS IT. The day is claimed in one record of the node before anything is sent, so two
 *   processes, or a node that starts five times a day, are counted once. A report that did not arrive
 *   gives the day back (`undo`), and the next round tries again.
 *
 *   THE RECORD IS ALSO THE OPERATOR'S ANSWER to "what does my node tell": it keeps the last report word
 *   for word, and lastReport() gives it to the header's dialog and to aimeat_admin_node_update.
 * @structure claimDailyReport(storage, config, install) · lastReport(storage, config)
 * @usage const daily = await claimDailyReport(storage, config, detectInstall().method);
 * @version-history
 *   v1.0.1 — 2026-12-30 — `updated_from` says the version as reportedVersion does (security review portion 97).
 *   v1.0.0 — 2026-12-29 — Initial (Jouni, 2026-12-29; node 5.0.0).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { getSoftwareVersion } from '../../utils/version.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { readUsageRollup } from '../usage/usage-read.js';
import { basicReport, FEATURES, isOwnTool, reportedVersion, sizeClass, type First, type InstallReport, type InstallUse } from './install-report.js';

const KEY = 'node.install-report';
const DAY_MS = 24 * 60 * 60 * 1000;
/** A node that was off for longer reports the last thirty days of use. */
const USE_DAYS_MAX = 30;

interface Sent { day: string; week: string; month: string; version: string; at: string; report: InstallReport | null }

/** The first report did not arrive: the next one is still the first. */
const NOTHING_SENT: Sent = { day: '', week: '', month: '', version: '', at: '', report: null };

const parse = (v: unknown): Sent | null => (v && typeof v === 'object' && typeof (v as Sent).day === 'string' ? v as Sent : null);
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** The Monday of the day's week, which names the week. */
const weekOf = (ms: number): string => dayOf(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS);

async function useSince(storage: Storage, config: AimeatConfig, lastDay: string | null, now: number): Promise<InstallUse> {
  const to = dayOf(now - DAY_MS);
  const earliest = dayOf(now - USE_DAYS_MAX * DAY_MS);
  const from = !lastDay ? to : lastDay < earliest ? earliest : lastDay;
  const [accounts, agents, { rows }] = await Promise.all([
    storage.countOwners(), storage.countAgents(new Date(now).toISOString()),
    from > to ? { rows: [] } : readUsageRollup(storage, { cut: 'call.tool', grain: 'day', from, to }, 'call'),
  ]);
  const calls: Record<string, number> = {};
  const errors: Record<string, number> = {};
  for (const r of rows) {
    if (r.surface !== 'mcp' || !isOwnTool(r.coordinate)) continue;
    calls[r.coordinate] = (calls[r.coordinate] ?? 0) + r.calls;
    if (r.errors) errors[r.coordinate] = (errors[r.coordinate] ?? 0) + r.errors;
  }
  const classes = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).map(([name, n]) => [name, sizeClass(n)]));
  return {
    accounts: sizeClass(accounts), agents: sizeClass(agents.total),
    features: Object.keys(FEATURES).filter(f => FEATURES[f](config)),
    tools: classes(calls), failed: classes(errors),
  };
}

/**
 * Today's report, claimed for this process, or null when it was sent already. `undo` gives the day back.
 */
export async function claimDailyReport(
  storage: Storage, config: AimeatConfig, install: string, now = Date.now(),
): Promise<{ report: InstallReport; undo: () => Promise<void> } | null> {
  const owner = `system@${config.nodeId}`;
  const stored = parse((await storage.getMemory(owner, KEY))?.value);
  const before = stored?.day ? stored : null;
  const [day, week, month] = [dayOf(now), weekOf(now), dayOf(now).slice(0, 7)];
  if (before?.day === day) return null;
  const version = getSoftwareVersion();
  const first: First[] = ['day'];
  if (before?.week !== week) first.push('week');
  if (before?.month !== month) first.push('month');
  if (!before) first.push('ever');
  const setup = basicReport(config, install);
  const from = before ? reportedVersion(before.version) : null;
  const report: InstallReport = {
    ...setup, first,
    ...(from && from !== setup.version ? { updated_from: from } : {}),
    ...(config.updateCheckReport === 'usage' ? { use: await useSince(storage, config, before?.day ?? null, now) } : {}),
  };
  const mine: Sent = { day, week, month, version, at: new Date(now).toISOString(), report };
  let won = false;
  await updateRecord(storage, owner, KEY, parse, (cur) => {
    won = cur?.day !== day;
    return won ? mine : UNCHANGED;
  }, { tag: 'system' });
  if (!won) return null;
  return {
    report,
    undo: async () => {
      await updateRecord(storage, owner, KEY, parse, cur => (cur?.at !== mine.at ? UNCHANGED
        : before ?? NOTHING_SENT), { tag: 'system' });
    },
  };
}

/** The last report this node sent, word for word, or null when it has sent none. */
export async function lastReport(storage: Storage, config: AimeatConfig): Promise<{ at: string; report: InstallReport } | null> {
  const sent = parse((await storage.getMemory(`system@${config.nodeId}`, KEY))?.value);
  return sent?.report ? { at: sent.at, report: sent.report } : null;
}
