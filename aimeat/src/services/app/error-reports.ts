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
 *   ONE RECORD, CHANGED ON ITS VERSION: concurrent reports of many visitors go through updateRecord
 *   (record-cas.ts), so no count is lost and no report writes over another.
 * @structure appErrorsKey · redact · cleanReport · signatureOf · recordAppError · ownAppErrors ·
 *   readAppErrors · clearAppErrors
 * @usage await recordAppError({ storage, config }, { ownerGhii, filename, report: body });
 * @version-history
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
}

export interface AppErrorsRecord {
  v: 1;
  app: string;
  total: number;
  items: AppErrorItem[];
  /** When the owner was last told of a new error. */
  notified_at: string | null;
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
    .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g, '<email>')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <token>')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{0,}/g, '<token>')
    .replace(/\b(?:sk|pk|rk|ak)[-_][A-Za-z0-9_-]{12,}/g, '<key>')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '<id>')
    .replace(/\d{6,}/g, '<n>');
}

const cut = (s: unknown, n: number): string => (typeof s === 'string' ? s : '').slice(0, n);
const lineNo = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 10_000_000 ? v : null);

/**
 * The report as the node keeps it, or null for one that says nothing (no message): cut to size,
 * personal data taken out, the stack to its first eight lines.
 */
export function cleanReport(raw: { k?: unknown; m?: unknown; s?: unknown; l?: unknown; c?: unknown; st?: unknown }): AppErrorReport | null {
  const message = redact(cut(raw.m, 2000)).trim().slice(0, MAX_MESSAGE);
  if (!message) return null;
  const stack = redact(cut(raw.st, 6000)).split('\n').slice(0, 8).map(l => l.trim().slice(0, 300)).join('\n').slice(0, MAX_STACK);
  return {
    kind: raw.k === 'rejection' ? 'rejection' : 'error',
    message,
    source: redact(cut(raw.s, 1000)).slice(0, MAX_SOURCE),
    line: lineNo(raw.l),
    col: lineNo(raw.c),
    stack,
  };
}

/** One error's identity: its kind, its message with the numbers out, where it came from. */
export function signatureOf(r: AppErrorReport): string {
  const shape = [r.kind, r.message.replace(/\d+/g, '#'), r.source, r.line ?? ''].join('|');
  return createHash('sha256').update(shape).digest('hex').slice(0, 16);
}

/** A stored value as a record; anything else reads as empty. */
function parseRecord(app: string): (v: unknown) => AppErrorsRecord {
  return (v) => {
    const r = v && typeof v === 'object' ? v as Partial<AppErrorsRecord> : null;
    return {
      v: 1, app,
      total: typeof r?.total === 'number' ? r.total : 0,
      items: Array.isArray(r?.items) ? r.items as AppErrorItem[] : [],
      notified_at: typeof r?.notified_at === 'string' ? r.notified_at : null,
    };
  };
}

/** The address of the app's errors in the App Catalog. */
function errorsUrl(config: Pick<AimeatConfig, 'baseUrl'>, ownerGhii: string, filename: string): string {
  return `${config.baseUrl.replace(/\/+$/, '')}/v1/appcat?app=${encodeURIComponent(`${localAccountName(ownerGhii)}/${filename}`)}&section=errors`;
}

/**
 * Count one report into the app's record. A new distinct error tells the owner, once a day at most.
 * The caller has checked that the app exists and is the owner's. Answers whether the error was new.
 */
export async function recordAppError(
  deps: { storage: Storage; config: AimeatConfig },
  input: { ownerGhii: string; filename: string; version?: number | null; report: AppErrorReport },
): Promise<{ isNew: boolean; told: boolean }> {
  const { storage, config } = deps;
  const { ownerGhii, filename, report } = input;
  const sig = signatureOf(report);
  const at = new Date().toISOString();
  const version = input.version == null ? '?' : String(input.version);
  let isNew = false;
  let told = false;
  await updateRecord(storage, ownerGhii, appErrorsKey(filename), parseRecord(filename), (cur) => {
    isNew = false; told = false;
    const items = cur.items.map(i => ({ ...i, versions: { ...i.versions } }));
    const found = items.find(i => i.sig === sig);
    if (found) {
      found.count += 1;
      found.last_seen = at;
      found.versions[version] = (found.versions[version] ?? 0) + 1;
      const kept = Object.keys(found.versions).sort((a, b) => Number(b) - Number(a)).slice(0, MAX_VERSIONS);
      found.versions = Object.fromEntries(kept.map(k => [k, found.versions[k]]));
    } else {
      isNew = true;
      items.push({ ...report, sig, count: 1, first_seen: at, last_seen: at, versions: { [version]: 1 } });
      if (items.length > MAX_KINDS) {
        items.sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
        items.length = MAX_KINDS;
      }
    }
    told = isNew && (!cur.notified_at || Date.parse(at) - Date.parse(cur.notified_at) >= NOTICE_EVERY_MS);
    return { v: 1 as const, app: filename, total: cur.total + 1, items, notified_at: told ? at : cur.notified_at };
  }, { tag: 'app-errors', visibility: 'owner' });

  // The owner was erased while the report was in flight: take the record back out.
  if (!(await storage.getOwner(localAccountName(ownerGhii)))) {
    await storage.deleteMemorySubtree(ownerGhii, appErrorsKey(filename)).catch(e => logger.warn('app-errors: a record of an erased owner was not removed', { error: String(e) }));
    return { isNew, told: false };
  }
  emitChange('signals', ownerGhii, [appErrorsKey(filename)]);
  if (told) {
    await notify(storage, ownerGhii, {
      type: 'app_error',
      title: `${filename}: a new error in the app`,
      body: report.message.slice(0, 160),
      link: errorsUrl(config, ownerGhii, filename),
      i18n: { key: 'app_error', vars: { app: filename, message: report.message.slice(0, 160) } },
    });
  }
  return { isNew, told };
}

/**
 * The owner's read or clear of one of their own apps' errors, for the REST route and the MCP tool
 * alike: a refusal when the owner has no app of that name, else the answer both surfaces send.
 */
export async function ownAppErrors(
  storage: Storage, ownerGhii: string, filename: string, action: 'read' | 'clear',
): Promise<{ refusal: { code: 'NOT_FOUND'; message: string } } | { answer: Record<string, unknown> }> {
  if (!(await storage.getApp(ownerGhii, filename))) return { refusal: { code: 'NOT_FOUND', message: `You have no app ${filename}` } };
  if (action === 'clear') return { answer: { app: filename, cleared: await clearAppErrors(storage, ownerGhii, filename) } };
  const rec = await readAppErrors(storage, ownerGhii, filename);
  return { answer: { app: filename, total: rec.total, distinct: rec.items.length, items: rec.items } };
}

/** The app's error record for its owner, empty when nothing was reported. Newest first. */
export async function readAppErrors(storage: Storage, ownerGhii: string, filename: string): Promise<AppErrorsRecord> {
  const rec = await storage.getMemory(ownerGhii, appErrorsKey(filename));
  const out = parseRecord(filename)(rec?.value);
  out.items = [...out.items].sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
  return out;
}

/** Empty the app's error record (the owner fixed them). Answers how many distinct errors there were. */
export async function clearAppErrors(storage: Storage, ownerGhii: string, filename: string): Promise<number> {
  let had = 0;
  await updateRecord(storage, ownerGhii, appErrorsKey(filename), parseRecord(filename), (cur) => {
    had = cur.items.length;
    if (!had && !cur.total) return UNCHANGED;
    return { v: 1 as const, app: filename, total: 0, items: [], notified_at: cur.notified_at };
  }, { tag: 'app-errors', visibility: 'owner' });
  emitChange('signals', ownerGhii, [appErrorsKey(filename)]);
  return had;
}
