/**
 * @file src/services/app/error-reports.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's uncaught page errors, counted for its owner. The node adds a small script to
 *   every served app page (error-report-script.ts); it sends each new error once per page load to
 *   `POST /v1/signals/errors` (routes/apps/errors.ts), and this file keeps ONE record per app under its
 *   owner: each distinct error once, with how many times it happened, when first and last, and in which
 *   app versions. The owner reads it on the App Catalog page and through `aimeat_app_manage` action
 *   `errors`, and hears of a new error with one notice a day at most, never one per error.
 *
 *   WHY. Measured on 283 public apps on 2026-12-19: 23 caught their own page errors, no library or
 *   route of the node took one, and an owner learned that a published app broke only when a person
 *   told them.
 *
 *   NO USER DATA. The report carries the error's message, the script address it came from and its
 *   first stack lines, never the page's content, the person or their address. What an error message
 *   may carry of a person's input is taken out here, on the node, whatever the script sent: a query
 *   string or a fragment of an address, an email address, a token or a key, a run of six or more
 *   digits. No IP address is kept. A forged report can at most add counts to an app that exists, and
 *   the record is capped (MAX_KINDS distinct errors, the least recent dropped).
 *
 *   WHO AND WHERE, COUNTED, NOT KEPT PER VISIT (cleanContext, addContext). Each error also counts the
 *   coarse browser label of the report's User-Agent ("Chrome 131 · Windows · desktop", or "bot: …"
 *   for a machine; signals/browser-label.ts), whether the page held a sign-in and whether it was the
 *   app's owner (the script reads the page's stored session and sends one number, no identity), and
 *   keeps the newest scripts and stylesheets that had failed to load, with their HTTP status. That
 *   tells an owner whether an error is their code, one browser, a robot or a network that dropped
 *   the page's libraries: "AIMEAT is not defined" with every /v1/libs script failed is the last.
 *
 *   ONE RECORD, CHANGED ON ITS VERSION: the reports of one app that arrive while its record is being
 *   written wait and go in together in the next write (writeWaiting), and that write goes through
 *   updateRecord (record-cas.ts), so a burst of visitors loses no count and no report writes over
 *   another.
 *   NOT THE APP'S, NOT COUNTED (notTheApps): an error raised by a script the browser or its host
 *   app put in the page, on a scheme no app serves from (an extension, an in-app browser's iabjs://),
 *   and the ResizeObserver loop notice. The script skips them too; the node decides, so a page served
 *   with an older script counts them no more either.
 *   THIRTY DAYS. An error not seen for MAX_AGE_DAYS is no longer shown and goes from the record with
 *   the app's next report or with the daily job (error-review.ts), whichever comes first.
 *   THE OPERATOR'S REVIEW. `reviewed_at` on the record says until when the node's operator has looked at
 *   the app's errors (error-review.ts). It changes the operator's list only; the owner's stays whole.
 * @structure appErrorsKey · isRobotLabel · dropOld · redact · notTheApps · cleanReport · cleanContext · addContext · signatureOf ·
 *   writeWaiting · recordAppError · ownAppErrors · readAppErrors · clearAppErrors
 * @usage await recordAppError({ storage, config }, { ownerGhii, filename, report, context });
 * @version-history
 *   2026-12-30 — parseRecord reads every item by type: the record is in its owner's memory, so its stored
 *     shape is not certain (security review portion 98, V2-7).
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.5.0 — 2026-12-23 — Errors not seen for 30 days go (dropOld); the record keeps the operator's
 *     `reviewed_at`; isRobotLabel tells a robot's browser label from a person's
 *     (wish-appivirheiden-kuittaus-yll-pit-j-n-listalta).
 *   v1.4.0 — 2026-12-21 — notTheApps: an in-app browser's own script and the ResizeObserver loop
 *     notice are not counted (Jouni, 2026-12-21). redact keeps a versioned script name
 *     (three-world@1.min.js) and a stack column, which it had read as an email and a number.
 *   v1.3.0 — 2026-12-21 — Each error counts the browsers, the sign-in states and the offline reports
 *     behind it and keeps the failed loads (cleanContext, addContext).
 *   v1.2.0 — 2026-12-20 — The read answers `collecting` { node, app }: whether the node's switch
 *     (AIMEAT_APP_ERRORS) and the owner's per-app one (marks.errorReports) let new errors in.
 *   v1.1.0 — 2026-12-20 — Reports of one app that arrive at the same time are written together, one
 *     write in flight per app: twelve at once lost one count to updateRecord's ten attempts.
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovelluksen-virheet-omistajalle-node-lis-ker-yksen-jokaiseen).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { cutText, dateValue, listValue, objectValue, textValue, wholeValue } from '../../utils/stored-value.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { appErrorReportsOn } from '../app-record/error-report-script.js';

export const APP_ERRORS_PREFIX = 'signals.errors.app.';
export const appErrorsKey = (filename: string): string => `${APP_ERRORS_PREFIX}${filename}`;

/** The most distinct errors one app's record keeps; the least recently seen goes first. */
export const MAX_KINDS = 50;
/** The most app versions one error counts separately. */
export const MAX_VERSIONS = 10;
export const MAX_MESSAGE = 300;
export const MAX_SOURCE = 200;
export const MAX_STACK = 1200;
/** A new error is told to the owner at most once in this time per app. */
export const NOTICE_EVERY_MS = 24 * 60 * 60 * 1000;
/** An error not seen for this many days goes from the record (Jouni, 2026-12-23). */
export const MAX_AGE_DAYS = 30;

export type AppErrorKind = 'error' | 'rejection';

export interface AppErrorReport {
  kind: AppErrorKind;
  message: string;
  source: string;
  line: number | null;
  col: number | null;
  stack: string;
}

export interface AppErrorItem extends AppErrorReport {
  sig: string;
  count: number;
  first_seen: string;
  last_seen: string;
  /** Counts by the app version that was live, newest versions kept. */
  versions: Record<string, number>;
  /** Counts by the coarse browser label (signals/browser-label.ts), the MAX_BROWSERS most frequent kept. Absent on records from before 2026-12-21. */
  browsers?: Record<string, number>;
  /** Counts by whether the page held a sign-in, and whether it was the app's owner. */
  who?: Partial<Record<AppErrorWho, number>>;
  /** The scripts and stylesheets that had failed to load when the error happened, the newest MAX_FAILED distinct. */
  failed_loads?: FailedLoad[];
  /** How many of the reports came from a browser that said it was offline. */
  offline?: number;
}

/** Whether the page held a stored sign-in when the error happened, read from the page, no identity sent. */
export type AppErrorWho = 'signed_out' | 'signed_in' | 'owner' | 'unknown';
export const APP_ERROR_WHO: readonly AppErrorWho[] = ['signed_out', 'signed_in', 'owner', 'unknown'];

/** A script or stylesheet of the page that did not load: its address without a query, and the HTTP status where the browser told it (0: no answer at all). */
export interface FailedLoad { url: string; status: number | null }

/** What one report says of the page and the browser around the error; it never changes the error's identity. */
export interface AppErrorContext { browser: string; who: AppErrorWho; failed: FailedLoad[]; offline: boolean }

/** The most browser labels one error counts separately. */
export const MAX_BROWSERS = 10;
/** The most failed loads one error keeps. */
export const MAX_FAILED = 5;

export interface AppErrorsRecord {
  v: 1;
  app: string;
  total: number;
  items: AppErrorItem[];
  /** When the owner was last told of a new error. */
  notified_at: string | null;
  /** The last error the node's operator has looked at: the operator's list shows what came after it. */
  reviewed_at?: string;
}

/** Whether a browser label is a machine's ("bot: googlebot", "ai: GPTBot"): browserLabel (signals/browser-label.ts) starts those with the visitor's class, and a person's with the browser. */
export const isRobotLabel = (label: string): boolean => /^(?:bot|ai): /.test(label);

/**
 * The operator's mark as stored, or null. The record is in the app owner's namespace, so the owner can
 * write it: a time that has not come, which would hide every later error from the operator, is no mark.
 */
export function operatorMark(v: unknown, nowMs = Date.now()): string | null {
  return typeof v === 'string' && Date.parse(v) <= nowMs ? v : null;
}

/** The record without the errors last seen more than MAX_AGE_DAYS ago, their reports out of the total; the same object when none is that old. */
export function dropOld<R extends { total: number; items: AppErrorItem[] }>(rec: R, nowMs = Date.now()): R {
  const cutoff = nowMs - MAX_AGE_DAYS * 86_400_000;
  // A time that cannot be read is not proof of age, so that error stays.
  const old = new Set(rec.items.filter(i => Date.parse(i.last_seen) < cutoff));
  if (!old.size) return rec;
  return {
    ...rec,
    total: Math.max(0, rec.total - [...old].reduce((n, i) => n + (Number(i.count) || 0), 0)),
    items: rec.items.filter(i => !old.has(i)),
  };
}

/**
 * Take out of a text what may be a person's: the query and fragment of an address, an email address,
 * a bearer token, a JWT or a long key, a run of six or more digits. Linear: each pattern is anchored on
 * a literal or a bounded class.
 */
export function redact(text: string): string {
  return text
    // An address keeps its scheme, host and path; its query and fragment can carry anything.
    .replace(/(https?:\/\/[^\s?#"'<>]{1,300})[?#][^\s"'<>]{0,2000}/gi, '$1')
    // The domain ends where no label follows, so a versioned script name (three-world@1.min.js)
    // is not one: its last label is a file extension, which no top-level domain is.
    .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.(?!(?:m?js|cjs|css|map|json|wasm|html?)(?![A-Za-z0-9-]))[A-Za-z]{2,24}(?!\.?[A-Za-z0-9-])/g, '<email>')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <token>')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{0,}/g, '<token>')
    .replace(/\b(?:sk|pk|rk|ak)[-_][A-Za-z0-9_-]{12,}/g, '<key>')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '<id>')
    // A stack frame's column after a script address (…/x.min.js:6:337663, …/:12:1234567) is a position, not a number of a person.
    .replace(/(?<!\d)(?<!(?:\.(?:m?js|cjs|html?)|\/):\d{1,9}:)\d{6,}/g, '<n>');
}

/**
 * Whether a report is the browser's and not the app's: an error raised by a script on a scheme the
 * app cannot serve from (a browser extension, an in-app browser's injected script such as
 * iabjs://navigation_performance_logger_android, seen on aimeat.io 2026-12-20), where every frame of
 * the stack is such a script too; or the ResizeObserver loop notice, which the browser raises when it
 * moves size changes to the next frame and recovers from by itself (Resize Observer spec, "deliver
 * resize loop error notification"). Neither tells the owner anything to fix (Jouni, 2026-12-21).
 */
export function notTheApps(r: { message: string; source: string; stack: string }): boolean {
  if (/^(?:Uncaught\s+)?ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\.?$/i.test(r.message.trim())) return true;
  const foreign = (u: string) => /^[a-z][a-z0-9+.-]*:/i.test(u) && !/^(?:https?|blob|data|about|file):/i.test(u);
  if (!foreign(r.source)) return false;
  const frames = r.stack.match(/[a-z][a-z0-9+.-]*:\/\/[^\s)]+/gi) ?? [];
  return frames.every(foreign);
}

const cut = (s: unknown, n: number): string => (typeof s === 'string' ? s : '').slice(0, n);
const lineNo = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 10_000_000 ? v : null);

/**
 * The report as the node keeps it, or null for one that says nothing (no message) or is the
 * browser's and not the app's (notTheApps): cut to size, personal data taken out, the stack to its
 * first eight lines.
 */
export function cleanReport(raw: { k?: unknown; m?: unknown; s?: unknown; l?: unknown; c?: unknown; st?: unknown }): AppErrorReport | null {
  const message = redact(cut(raw.m, 2000)).trim().slice(0, MAX_MESSAGE);
  if (!message) return null;
  const stack = redact(cut(raw.st, 6000)).split('\n').slice(0, 8).map(l => l.trim().slice(0, 300)).join('\n').slice(0, MAX_STACK);
  const report: AppErrorReport = {
    kind: raw.k === 'rejection' ? 'rejection' : 'error',
    message,
    source: redact(cut(raw.s, 1000)).slice(0, MAX_SOURCE),
    line: lineNo(raw.l),
    col: lineNo(raw.c),
    stack,
  };
  return notTheApps(report) ? null : report;
}

/**
 * What a report says of the page and the browser, as the node keeps it: the coarse browser label of
 * the request's User-Agent, the sign-in state the script read (si: 0 signed out, 1 signed in, 2 the
 * app's owner), the failed loads cut to MAX_FAILED with their addresses redacted and their queries
 * taken out, and whether the browser said it was offline.
 */
export function cleanContext(raw: { si?: unknown; fl?: unknown; off?: unknown }, browser: string): AppErrorContext {
  const who: AppErrorWho = raw.si === 0 ? 'signed_out' : raw.si === 1 ? 'signed_in' : raw.si === 2 ? 'owner' : 'unknown';
  const failed: FailedLoad[] = [];
  for (const f of Array.isArray(raw.fl) ? raw.fl.slice(0, MAX_FAILED) : []) {
    const u = f && typeof f === 'object' ? (f as { u?: unknown }).u : null;
    const url = redact(cut(u, 1000)).replace(/[?#].*$/, '').slice(0, MAX_SOURCE);
    if (!url || failed.some(x => x.url === url)) continue;
    const s = (f as { s?: unknown }).s;
    failed.push({ url, status: typeof s === 'number' && Number.isInteger(s) && s >= 0 && s < 1000 ? s : null });
  }
  return { browser: browser.slice(0, 80) || 'unknown', who, failed, offline: raw.off === 1 };
}

/** Count one report's context into an error it belongs to. */
function addContext(item: AppErrorItem, ctx: AppErrorContext): void {
  const browsers = { ...(item.browsers ?? {}) };
  browsers[ctx.browser] = (browsers[ctx.browser] ?? 0) + 1;
  item.browsers = Object.fromEntries(Object.entries(browsers).sort((a, b) => b[1] - a[1]).slice(0, MAX_BROWSERS));
  const who = { ...(item.who ?? {}) };
  who[ctx.who] = (who[ctx.who] ?? 0) + 1;
  item.who = who;
  if (ctx.failed.length) {
    const kept = (item.failed_loads ?? []).filter(f => !ctx.failed.some(n => n.url === f.url));
    item.failed_loads = [...ctx.failed, ...kept].slice(0, MAX_FAILED);
  }
  if (ctx.offline) item.offline = (item.offline ?? 0) + 1;
}

/** One error's identity: its kind, its message with the numbers out, where it came from. */
export function signatureOf(r: AppErrorReport): string {
  const shape = [r.kind, r.message.replace(/\d+/g, '#'), r.source, r.line ?? ''].join('|');
  return createHash('sha256').update(shape).digest('hex').slice(0, 16);
}

/** Counts by a name, as stored: only whole numbers count. */
const storedCounts = (raw: unknown): Record<string, number> =>
  Object.fromEntries(Object.entries(objectValue(raw) ?? {}).filter((e): e is [string, number] => wholeValue(e[1]) !== undefined));

/**
 * One stored error, or undefined for an item that has no message, no identity or no time it was last seen:
 * those the lists and the 30 days are read from. Any other field of a wrong type reads as not counted.
 */
function storedItem(raw: unknown): AppErrorItem | undefined {
  const r = objectValue(raw);
  if (!r || typeof r.message !== 'string') return undefined;
  const sig = textValue(r.sig, INPUT_LIMITS.id);
  // Any text is a time here: one that cannot be read is no proof of age (dropOld).
  const lastSeen = textValue(r.last_seen, 64);
  if (!sig || !lastSeen) return undefined;
  const { browsers, who, failed_loads: failed, offline, ...rest } = r;
  return {
    ...rest,
    kind: r.kind === 'rejection' ? 'rejection' : 'error',
    message: cutText(r.message, MAX_MESSAGE),
    source: cutText(r.source, MAX_SOURCE) ?? '',
    line: lineNo(r.line),
    col: lineNo(r.col),
    stack: cutText(r.stack, MAX_STACK) ?? '',
    sig,
    count: wholeValue(r.count) ?? 0,
    first_seen: textValue(r.first_seen, 64) ?? lastSeen,
    last_seen: lastSeen,
    versions: storedCounts(r.versions),
    ...(objectValue(browsers) ? { browsers: storedCounts(browsers) } : {}),
    ...(objectValue(who) ? { who: storedCounts(who) } : {}),
    ...(Array.isArray(failed) ? { failed_loads: listValue(failed, MAX_FAILED, storedLoad) ?? [] } : {}),
    ...(wholeValue(offline) !== undefined ? { offline: wholeValue(offline)! } : {}),
  };
}

const storedLoad = (raw: unknown): FailedLoad | undefined => {
  const url = textValue(objectValue(raw)?.url, MAX_SOURCE);
  return url ? { url, status: wholeValue(objectValue(raw)?.status) ?? null } : undefined;
};

/** A stored value as a record; anything else reads as empty, and an item that is no error is left out. */
export function parseRecord(app: string): (v: unknown) => AppErrorsRecord {
  return (v) => {
    const r = objectValue(v);
    const mark = operatorMark(r?.reviewed_at);
    return {
      v: 1, app,
      total: wholeValue(r?.total) ?? 0,
      items: listValue(r?.items, Infinity, storedItem) ?? [],
      notified_at: dateValue(r?.notified_at) ?? null,
      ...(mark ? { reviewed_at: mark } : {}),
    };
  };
}

/** The address of the app's errors in the App Catalog. */
function errorsUrl(config: Pick<AimeatConfig, 'baseUrl'>, ownerGhii: string, filename: string): string {
  return `${config.baseUrl.replace(/\/+$/, '')}/v1/appcat?app=${encodeURIComponent(`${localAccountName(ownerGhii)}/${filename}`)}&section=errors`;
}

/** One report waiting for its app's next write, and the caller waiting for its answer. */
interface PendingReport {
  report: AppErrorReport;
  sig: string;
  version: string;
  at: string;
  context: AppErrorContext | null;
  done: (answer: { isNew: boolean; told: boolean }) => void;
  fail: (err: unknown) => void;
}

/**
 * The reports of one app waiting for a write, keyed by owner and filename. A page that breaks for many
 * visitors at once sends many reports in the same moment; one version-checked write each would give up
 * after updateRecord's ten attempts and lose counts. So the reports that arrive while the app's record
 * is being written wait here and go in together, in one write: one write in flight per app on this
 * process, whatever the number of visitors.
 */
// process-local: a second process keeps its own batches; its writes and this one's meet in updateRecord's version check, one write in flight per app per process.
const waiting = new Map<string, { list: PendingReport[]; writing: boolean }>();

/** Count the waiting reports of one app into its record, a batch at a time, until none wait. */
async function writeWaiting(deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, filename: string, key: string): Promise<void> {
  const { storage, config } = deps;
  const q = waiting.get(key);
  if (!q) return;
  q.writing = true;
  while (q.list.length) {
    const batch = q.list.splice(0, q.list.length);
    const answers = batch.map(() => ({ isNew: false, told: false }));
    try {
      await updateRecord(storage, ownerGhii, appErrorsKey(filename), parseRecord(filename), (stored) => {
        const cur = dropOld(stored);
        const items: AppErrorItem[] = cur.items.map(i => ({ ...i, versions: { ...i.versions } }));
        let notifiedAt = cur.notified_at;
        batch.forEach((p, n) => {
          answers[n] = { isNew: false, told: false };
          const found = items.find(i => i.sig === p.sig);
          if (found) {
            found.count += 1;
            found.last_seen = p.at;
            found.versions[p.version] = (found.versions[p.version] ?? 0) + 1;
            const kept = Object.keys(found.versions).sort((a, b) => Number(b) - Number(a)).slice(0, MAX_VERSIONS);
            found.versions = Object.fromEntries(kept.map(k => [k, found.versions[k]]));
            if (p.context) addContext(found, p.context);
            return;
          }
          const item: AppErrorItem = { ...p.report, sig: p.sig, count: 1, first_seen: p.at, last_seen: p.at, versions: { [p.version]: 1 } };
          if (p.context) addContext(item, p.context);
          items.push(item);
          if (items.length > MAX_KINDS) {
            items.sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
            items.length = MAX_KINDS;
          }
          const told = !notifiedAt || Date.parse(p.at) - Date.parse(notifiedAt) >= NOTICE_EVERY_MS;
          if (told) notifiedAt = p.at;
          answers[n] = { isNew: true, told };
        });
        return { ...cur, total: cur.total + batch.length, items, notified_at: notifiedAt };
      }, { tag: 'app-errors', visibility: 'owner' });

      // The owner was erased while the reports were in flight: take the record back out.
      if (!(await storage.getOwner(localAccountName(ownerGhii)))) {
        await storage.deleteMemorySubtree(ownerGhii, appErrorsKey(filename)).catch(e => logger.warn('app-errors: a record of an erased owner was not removed', { error: String(e) }));
        batch.forEach((p, n) => p.done({ isNew: answers[n].isNew, told: false }));
        continue;
      }
      emitChange('signals', ownerGhii, [appErrorsKey(filename)]);
      const toldAt = answers.findIndex(a => a.told);
      if (toldAt >= 0) {
        const message = batch[toldAt].report.message.slice(0, 160);
        await notify(storage, ownerGhii, {
          type: 'app_error', wordsBy: null, // the page's own report, which any visitor's browser sends
          title: `${filename}: a new error in the app`,
          body: message,
          link: errorsUrl(config, ownerGhii, filename),
          i18n: { key: 'app_error', vars: { app: filename, message } },
        });
      }
      batch.forEach((p, n) => p.done(answers[n]));
    } catch (err) {
      batch.forEach(p => p.fail(err));
    }
  }
  waiting.delete(key);
}

/**
 * Count one report into the app's record. A new distinct error tells the owner, once a day at most.
 * The caller has checked that the app exists and is the owner's. Answers whether the error was new,
 * once the write that holds the report is done.
 */
export function recordAppError(
  deps: { storage: Storage; config: AimeatConfig },
  input: { ownerGhii: string; filename: string; version?: number | null; report: AppErrorReport; context?: AppErrorContext | null },
): Promise<{ isNew: boolean; told: boolean }> {
  const { ownerGhii, filename, report } = input;
  const key = `${ownerGhii}\n${filename}`;
  return new Promise((done, fail) => {
    let q = waiting.get(key);
    if (!q) { q = { list: [], writing: false }; waiting.set(key, q); }
    q.list.push({
      report,
      sig: signatureOf(report),
      version: input.version == null ? '?' : String(input.version),
      at: new Date().toISOString(),
      context: input.context ?? null,
      done,
      fail,
    });
    if (!q.writing) void writeWaiting(deps, ownerGhii, filename, key);
  });
}

/**
 * The owner's read or clear of one of their own apps' errors, for the REST route and the MCP tool
 * alike: a refusal when the owner has no app of that name, else the answer both surfaces send.
 */
export async function ownAppErrors(
  storage: Storage, ownerGhii: string, filename: string, action: 'read' | 'clear',
  config?: Pick<AimeatConfig, 'appErrorsEnabled'>,
): Promise<{ refusal: { code: 'NOT_FOUND'; message: string } } | { answer: Record<string, unknown> }> {
  const app = await storage.getApp(ownerGhii, filename);
  if (!app) return { refusal: { code: 'NOT_FOUND', message: `You have no app ${filename}` } };
  if (action === 'clear') return { answer: { app: filename, cleared: await clearAppErrors(storage, ownerGhii, filename) } };
  const rec = await readAppErrors(storage, ownerGhii, filename);
  // Whether new errors arrive: the node's switch (AIMEAT_APP_ERRORS) and the owner's for this app.
  const collecting = { node: config?.appErrorsEnabled !== false, app: appErrorReportsOn(app.manifest) };
  return { answer: { app: filename, collecting, total: rec.total, distinct: rec.items.length, items: rec.items } };
}

/** The app's error record for its owner, empty when nothing was reported. Newest first. */
export async function readAppErrors(storage: Storage, ownerGhii: string, filename: string): Promise<AppErrorsRecord> {
  const rec = await storage.getMemory(ownerGhii, appErrorsKey(filename));
  const out = dropOld(parseRecord(filename)(rec?.value));
  out.items = [...out.items].sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
  return out;
}

/** Empty the app's error record (the owner fixed them). Answers how many distinct errors there were. */
export async function clearAppErrors(storage: Storage, ownerGhii: string, filename: string): Promise<number> {
  let had = 0;
  await updateRecord(storage, ownerGhii, appErrorsKey(filename), parseRecord(filename), (cur) => {
    had = cur.items.length;
    if (!had && !cur.total) return UNCHANGED;
    return { ...cur, total: 0, items: [] };
  }, { tag: 'app-errors', visibility: 'owner' });
  emitChange('signals', ownerGhii, [appErrorsKey(filename)]);
  return had;
}
