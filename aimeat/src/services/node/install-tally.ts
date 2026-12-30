/**
 * @file src/services/node/install-tally.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The other side of install-report.ts: the node the others ask adds each day's reports to
 *   counts, and its operator reads them: how many AIMEATs run, which versions and modes, which tools are
 *   used most and which of them fail.
 *
 *   COUNTS ONLY. One record per day, `node.installs.<day>`, holding numbers by name. No report is kept,
 *   and neither is the address it came from. A day's record goes away after 400 days.
 *
 *   ANYBODY CAN SEND A REPORT, so the numbers are an indication and nothing is decided on them by code.
 *   The route limits the reports of one address. A version is counted by its name only when it is a release
 *   this node knows (internal/known-releases.ts), so an invented one takes no place among the values of a day.
 *
 *   ONE WRITER IN A PROCESS. The reports that arrive while a write runs are counted together in the next one,
 *   so a burst of them is a few writes of the day's record. A process that stops loses what still waits.
 * @structure countsReports(config) · queueReport(storage, config, report) · countReport(storage, config, reports) · installTally(storage, config, from?, to?)
 * @usage if (countsReports(config)) queueReport(storage, config, report);
 * @version-history
 *   v1.1.0 — 2026-12-30 — queueReport(): one writer counts what has arrived, and a version this node does not
 *     know as a release is `other` (security review portion 97).
 *   v1.0.0 — 2026-12-29 — Initial (Jouni, 2026-12-29; node 5.0.0).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { updateRecord } from '../record-cas.js';
import { SETUP_FIELDS, type InstallReport, type SetupField, type Size } from './install-report.js';
import { releaseNames } from './internal/known-releases.js';

const PREFIX = 'node.installs.';
const KEEP_HOURS = 400 * 24;
const DAY_MS = 24 * 60 * 60 * 1000;
const PERIOD_DAYS_MAX = 366;
/** So many different values of one count a day; a report with another value is counted as `other`. */
const VALUES_MAX = 200;
/** So many reports wait for the next write at most; one that comes on top of them is answered and not counted. */
const WAITING_MAX = 500;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** One day: a count's name, then its values. */
type Day = Record<string, Record<string, number>>;
const parse = (v: unknown): Day => (v && typeof v === 'object' ? structuredClone(v) as Day : {});
/** A version as it is counted: the text after its numbers is the sender's own, so it is only said that there is one. */
const counted = (version: string): string => version.replace(/-.*$/, ' (pre-release)');
const plus = (values: Record<string, number>, name: string, by: number): void => {
  values[name] = (Object.hasOwn(values, name) ? values[name] : 0) + by;
};
/** The smallest number of a size class. */
const AT_LEAST: Record<Size, number> = { 0: 0, 1: 1, '2-9': 2, '10-99': 10, '100-999': 100, '1000+': 1000 };

/** True for the node that others ask: it names itself, or nobody, as the node to ask. */
export function countsReports(config: Pick<AimeatConfig, 'updateCheck' | 'updateCheckNode' | 'baseUrl'>): boolean {
  if (!config.updateCheck) return false;
  if (!config.updateCheckNode) return true;
  return URL.canParse(config.updateCheckNode) && URL.canParse(config.baseUrl)
    && new URL(config.updateCheckNode).host === new URL(config.baseUrl).host;
}

/** Add one report to a day's counts. */
function addReport(day: Day, report: InstallReport): void {
  const add = (count: string, value: string, by = 1): void => {
    const values = day[count] ??= {};
    const name = Object.hasOwn(values, value) || Object.keys(values).length < VALUES_MAX ? value : 'other';
    plus(values, name, by);
  };
  // A tool's name is in AIMEAT's own catalogue already, so its counts need no limit of their own.
  const addTool = (count: string, tool: string, by: number): void => {
    const values = day[count] ??= {};
    plus(values, tool, by);
  };
  for (const f of report.first ?? []) add('first', f);
  add('version', counted(report.version));
  add('node_js', String(report.node_js ?? 'other'));
  for (const f of Object.keys(SETUP_FIELDS) as SetupField[]) add(f, report[f]);
  if (report.updated_from) add('updated', `${counted(report.updated_from)} → ${counted(report.version)}`);
  if (report.use) {
    add('accounts', report.use.accounts);
    add('agents', report.use.agents);
    for (const f of report.use.features) add('features', f);
    for (const [tool, size] of Object.entries(report.use.tools)) {
      addTool('tool_reports', tool, 1);
      addTool('tool_calls', tool, AT_LEAST[size]);
    }
    for (const tool of Object.keys(report.use.failed)) addTool('tool_failed', tool, 1);
  }
}

/** Add reports to today's counts in one write, each a node's first of the day. Any other report changes nothing. */
export async function countReport(storage: Storage, config: AimeatConfig, reports: InstallReport | InstallReport[], now = Date.now()): Promise<void> {
  const firsts = [reports].flat().filter(r => r.first?.includes('day'));
  if (firsts.length === 0) return;
  await updateRecord(storage, `system@${config.nodeId}`, `${PREFIX}${dayOf(now)}`, parse, (day) => {
    for (const report of firsts) addReport(day, report);
    return day;
  }, { tag: 'system', ttlHours: KEEP_HOURS });
}

/** What waits to be counted in one storage: the reports with the time each arrived. */
interface Queue { waiting: Array<{ report: InstallReport; at: number }>; writing: boolean }
// process-local: each process writes the reports it received; the day record's version decides between two processes.
const queues = new WeakMap<Storage, Queue>();

/** Count what waits, in one write for each day, until nothing waits. A write that fails loses its reports and says so. */
async function writeQueue(storage: Storage, config: AimeatConfig, queue: Queue): Promise<void> {
  queue.writing = true;
  while (queue.waiting.length > 0) {
    // Reports that arrive from here on are in the next write.
    const batch = queue.waiting.splice(0);
    try {
      const nameOf = await releaseNames(config);
      for (const day of new Set(batch.map(w => dayOf(w.at)))) {
        const named = batch.filter(w => dayOf(w.at) === day).map(({ report }) => ({
          ...report, version: nameOf(report.version), ...(report.updated_from ? { updated_from: nameOf(report.updated_from) } : {}),
        }));
        await countReport(storage, config, named, Date.parse(day));
      }
    } catch (err) {
      logger.warn('node-update-check: reports were not counted', { reports: batch.length, error: String(err) });
    }
  }
  queue.writing = false;
}

/**
 * Take a node's first report of the day into the counts. The caller does not wait: one writer in the process
 * adds every report that has arrived in one write, and what arrives meanwhile goes into the next one.
 */
export function queueReport(storage: Storage, config: AimeatConfig, report: InstallReport): void {
  if (!report.first?.includes('day')) return;
  let queue = queues.get(storage);
  if (!queue) queues.set(storage, queue = { waiting: [], writing: false });
  if (queue.waiting.length >= WAITING_MAX) return;
  queue.waiting.push({ report, at: Date.now() });
  if (!queue.writing) void writeQueue(storage, config, queue);
}

export interface InstallTally {
  /** Whether this node is one that others report to. */
  counts: boolean;
  from: string;
  to: string;
  /** How many AIMEATs reported on the last full day, in its week so far and in its month so far. */
  active: { day: number; week: number; month: number };
  /** How many reported for the first time in the period. */
  new_installs: number;
  days: Array<{ day: string; reports: number }>;
  /** The last full day by version, mode and the other set-up fields: a value and how many AIMEATs had it. */
  setup_day: string | null;
  setup: Record<string, Record<string, number>>;
  updated: Record<string, number>;
  /** Most used first. `reports`: daily reports that named the tool; `calls_at_least`: from the size classes. */
  tools: Array<{ tool: string; reports: number; calls_at_least: number; failed_reports: number }>;
}

/** The counts of a period, by default the last thirty days. Today is not over, so it is in `days` only. */
export async function installTally(storage: Storage, config: AimeatConfig, from?: string, to?: string, now = Date.now()): Promise<InstallTally> {
  const today = new Date(now).toISOString().slice(0, 10);
  const last = to && to < today ? to : today;
  const lastMs = Date.parse(last);
  const oldest = new Date(lastMs - (PERIOD_DAYS_MAX - 1) * DAY_MS).toISOString().slice(0, 10);
  const start = !from ? new Date(lastMs - 29 * DAY_MS).toISOString().slice(0, 10) : from < oldest ? oldest : from;
  const owner = `system@${config.nodeId}`;
  // The month of the last day can begin before the period.
  const readFrom = [start, `${last.slice(0, 7)}-01`, new Date(lastMs - 40 * DAY_MS).toISOString().slice(0, 10)].sort()[0];
  const all = new Map((await storage.listMemory(owner, { prefix: PREFIX, after: `${PREFIX}${readFrom}` })).map(r => [r.key.slice(PREFIX.length), parse(r.value)]));
  const inPeriod = [...all.keys()].filter(d => d >= start && d <= last).sort();

  const total = (days: string[], count: string): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const d of days) for (const [k, n] of Object.entries(all.get(d)?.[count] ?? {})) plus(out, k, n);
    return out;
  };
  const setupDay = inPeriod.filter(d => d < today).at(-1) ?? null;
  const at = setupDay ?? last;
  const monday = new Date(Date.parse(at) - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
  const between = (a: string): string[] => [...all.keys()].filter(d => d >= a && d <= at);
  const [reports, calls, failed] = ['tool_reports', 'tool_calls', 'tool_failed'].map(c => total(inPeriod, c));
  const day = setupDay ? all.get(setupDay) ?? {} : {};
  return {
    counts: countsReports(config), from: start, to: last,
    active: { day: day.first?.day ?? 0, week: total(between(monday), 'first').week ?? 0, month: total(between(`${at.slice(0, 7)}-01`), 'first').month ?? 0 },
    new_installs: total(inPeriod, 'first').ever ?? 0,
    days: inPeriod.map(d => ({ day: d, reports: all.get(d)?.first?.day ?? 0 })),
    setup_day: setupDay,
    setup: Object.fromEntries(['version', 'node_js', ...Object.keys(SETUP_FIELDS), 'accounts', 'agents', 'features'].map(c => [c, day[c] ?? {}])),
    updated: total(inPeriod, 'updated'),
    tools: Object.entries(reports).map(([tool, n]) => ({ tool, reports: n, calls_at_least: calls[tool] ?? 0, failed_reports: failed[tool] ?? 0 }))
      .sort((a, b) => b.reports - a.reports || b.calls_at_least - a.calls_at_least),
  };
}
