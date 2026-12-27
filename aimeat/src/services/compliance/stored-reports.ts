/**
 * @file src/services/compliance/stored-reports.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a stored compliance report is kept, and an erased person in one.
 *
 *   RETENTION. A report is deleted `complianceReportRetentionDays` days after it was made (five years by
 *   default, 0 = no end). Each report counts from its own date, the one the list shows, so a report that
 *   was stored before the setting existed goes no sooner than one stored today. The list says for each
 *   report after which day it is deleted, and which go in the next round, so an operator sees what a
 *   shorter setting deletes before the round runs. The nightly job deletes them. The content is emptied
 *   first and the emptied record is deleted, so nothing of a report stays among the deleted records that
 *   can still be restored.
 *
 *   ERASURE. A stored report names people: whose app, whose agent, who confirmed what. When an account is
 *   erased, the erasure's pseudonym takes the place of the account name and of every identity of the person
 *   in every stored report. Figures, classes, gaps and dates stay, and so does the report's own date. The
 *   name of an AI model stays: `openai/…` is no account, whatever the account is called.
 *
 *   A REPORT MADE WHILE SOMEBODY IS ERASED. The report is built from reads that take seconds, so an account
 *   can end between them and the write. Every erasure counts itself in one record before it goes through the
 *   stored reports, and storeBuiltReport builds the report again when that count rose during the build.
 * @structure reportRetentionDays() · storedReportsView() · runComplianceReportPrune() · storeBuiltReport() ·
 *   forgetInStoredReports()
 * @usage
 *   res.json(success(nodeId, await storedReportsView(storage, config)));
 *   scheduler.registerCoreHandler('compliance-report-prune', async () => { await runComplianceReportPrune(config, storage); });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item 52.3; Jouni, 2026-12-24).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { renamer } from '../incident-record/person-names.js';
import { CAS_ATTEMPTS, casPause, updateRecord } from '../record-cas.js';
import { listStoredReports, reportKeyFor, systemGhiiFor, writeStoredReport, type StoredReportEntry } from '../compliance-record/register.js';

const DAY = 86_400_000;
type RetentionConfig = Pick<AimeatConfig, 'nodeId' | 'complianceReportRetentionDays'>;

/** How many days a stored report is kept; 0 means no end. */
export const reportRetentionDays = (config: Pick<AimeatConfig, 'complianceReportRetentionDays'>): number =>
  Math.max(0, config.complianceReportRetentionDays || 0);

export interface StoredReportRow extends StoredReportEntry {
  /** The first nightly round after this moment deletes the report; null when reports have no end. */
  deleted_after: string | null;
}

export interface StoredReportsView {
  reports: StoredReportRow[];
  total: number;
  retention: {
    /** The setting compliance.report_retention_days; 0 is no end. */
    days: number;
    setting: 'compliance.report_retention_days';
    /** How many reports are past their time now, so the next nightly round deletes them. */
    due: number;
    /** The report that goes first of those that are not due yet, or null. */
    next: { id: string; deleted_after: string } | null;
  };
}

/** The stored reports, newest first, each with the day it goes. The REST list and the MCP list both answer this. */
export async function storedReportsView(storage: Storage, config: RetentionConfig, now: Date = new Date()): Promise<StoredReportsView> {
  const days = reportRetentionDays(config);
  const reports = (await listStoredReports(storage, config.nodeId)).map((r): StoredReportRow => ({
    ...r, deleted_after: days ? new Date(Date.parse(r.generated_at) + days * DAY).toISOString() : null,
  }));
  const ending = reports.filter((r): r is StoredReportRow & { deleted_after: string } => r.deleted_after !== null);
  const isDue = (r: { deleted_after: string }): boolean => Date.parse(r.deleted_after) <= now.getTime();
  const next = ending.filter(r => !isDue(r)).sort((a, b) => a.deleted_after.localeCompare(b.deleted_after))[0];
  return {
    reports, total: reports.length,
    retention: {
      days, setting: 'compliance.report_retention_days', due: ending.filter(isDue).length,
      next: next ? { id: next.id, deleted_after: next.deleted_after } : null,
    },
  };
}

/** The nightly round: delete every stored report past its time. Answers the ids it deleted. */
export async function runComplianceReportPrune(config: RetentionConfig, storage: Storage, now: Date = new Date()): Promise<string[]> {
  const { reports, retention } = await storedReportsView(storage, config, now);
  if (!retention.due) return [];
  const system = systemGhiiFor(config.nodeId);
  const deleted: string[] = [];
  for (const { id, deleted_after } of reports) {
    if (!deleted_after || Date.parse(deleted_after) > now.getTime()) continue;
    const key = reportKeyFor(id);
    const rec = await storage.getMemory(system, key);
    // One written again since the list was read has a new date of its own.
    if (!rec || Date.parse(rec.updatedAt) + retention.days * DAY > now.getTime()) continue;
    const emptied = await storage.setMemoryIfVersion({ ...rec, value: null, version: rec.version + 1 }, rec.version);
    if (emptied && await storage.deleteMemoryIfVersion(system, key, emptied.version)) deleted.push(id);
  }
  if (deleted.length) {
    emitChange('compliance');
    logger.info(`[compliance] deleted ${deleted.length} stored report(s) older than ${retention.days} days`, { ids: deleted });
  }
  return deleted;
}

/** How many times a report is built again because an account ended while it was built. */
const BUILDS = 5;

/** How many erasures have gone through the stored reports: a number, and nothing about who. */
const ERASURES_KEY = 'compliance.reportErasures';
const erasuresIn = (v: unknown): number => (typeof v === 'number' ? v : 0);
const erasuresSoFar = async (storage: Storage, nodeId: string): Promise<number> =>
  erasuresIn((await storage.getMemory(systemGhiiFor(nodeId), ERASURES_KEY))?.value);

/**
 * Build a report and store it under `id`. Built again when an account was erased between the start of the
 * reading and the end of the write: that erasure went through the stored reports before this one was there.
 */
export async function storeBuiltReport<T>(storage: Storage, nodeId: string, id: string, build: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const before = await erasuresSoFar(storage, nodeId);
    const report = await build();
    await writeStoredReport(storage, nodeId, id, report);
    if (await erasuresSoFar(storage, nodeId) === before) return report;
    if (attempt === BUILDS) {
      logger.warn('compliance: accounts ended during every build of this report; the last one may name an erased account', { id });
      return report;
    }
  }
}

/** The fields of a report whose whole value is an account name, wherever they are in it. */
const ACCOUNT_FIELDS = new Set([
  'owner', 'provider', 'buyer', 'beneficiary', 'from', 'counterparty', 'subject', 'confirmedBy', 'updatedBy', 'added_by',
  'compliance_officer', 'compliance_manager', 'deputy', 'privacyContact', 'reviewedBy', 'by', 'account', 'reader',
]);
/** The fields that hold the name of an AI model, whose maker can have the same name as an account. */
const MODEL_FIELDS = new Set(['model', 'models']);

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The report without the person: their account name, every identity of theirs, and the title of their own register entries. */
export function withoutPerson(report: unknown, person: { name: string; ghii: string }, pseudonym: string): unknown {
  const rename = renamer(person, pseudonym);
  const name = escapeRegExp(person.name);
  // Where the report's own sentences hold a bare account name (scope-gaps.ts: a request, a confirmation).
  const inSentence = new RegExp(`(?<= request from )${name}(?=, received )|(?<=\\. )${name}(?= confirmed it on )`, 'g');
  // An entry about the person's own use can have their name in its title, and the gaps quote the title.
  const usecases = isObject(report) && isObject(report.register) && Array.isArray(report.register.usecases) ? report.register.usecases.filter(isObject) : [];
  const theirs = usecases.filter(u => typeof u.ownerGhii === 'string' && rename.names(u.ownerGhii));
  const titles = theirs.map(u => u.title).filter((t): t is string => typeof t === 'string' && t !== '');
  const erased = `Erased account ${pseudonym}`;

  const text = (s: string): string =>
    titles.reduce((out, t) => out.replaceAll(`"${t}"`, `"${erased}"`), rename.record(s, true) as string).replace(inSentence, pseudonym);
  const field = (key: string, v: unknown): unknown => {
    if (typeof v === 'string' && ACCOUNT_FIELDS.has(key) && rename.names(v)) return pseudonym;
    // The finding of one account's outside parties has the account name at the end of its id.
    if (key === 'id' && v === `person_party_contact:${person.name}`) return `person_party_contact:${pseudonym}`;
    return MODEL_FIELDS.has(key) ? v : walk(v);
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (!isObject(v)) return v;
    const next = Object.fromEntries(Object.entries(v).map(([k, x]) => [rename.record(k, true) as string, field(k, x)]));
    if (theirs.includes(v)) next.title = erased;
    // The gap about a model says the model's name in its sentence too.
    if (isObject(v.evidence) && typeof v.evidence.model === 'string') next.detail = v.detail;
    return next;
  };
  return walk(report);
}

/**
 * Put the erasure's pseudonym in place of the person in every stored report, on the version that was read.
 * The report keeps its date, so its retention does not start again. Answers how many reports changed.
 */
export async function forgetInStoredReports(storage: Storage, nodeId: string, person: { name: string; ghii: string }, pseudonym: string): Promise<number> {
  const system = systemGhiiFor(nodeId);
  await updateRecord(storage, system, ERASURES_KEY, erasuresIn, n => n + 1, { tag: 'compliance' });
  let changed = 0;
  for (const { id } of await listStoredReports(storage, nodeId)) {
    const key = reportKeyFor(id);
    for (let attempt = 0; ; attempt++) {
      if (attempt === CAS_ATTEMPTS) throw new Error(`${key} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
      if (attempt) await casPause(attempt - 1);
      const rec = await storage.getMemory(system, key);
      if (!rec) break;
      const value = withoutPerson(rec.value, person, pseudonym);
      if (JSON.stringify(value) === JSON.stringify(rec.value)) break;
      if (await storage.setMemoryIfVersion({ ...rec, value, version: rec.version + 1 }, rec.version)) { changed++; break; }
    }
  }
  return changed;
}
