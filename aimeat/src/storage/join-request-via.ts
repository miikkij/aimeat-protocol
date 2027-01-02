/**
 * @file src/storage/join-request-via.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the `via` column of a join request, which both providers store as the JSON text
 *   of a JoinRequestVia ({ kind, ref, label }). One reader for both, so a stored value that is not
 *   that shape reads as "no source" in SQLite and PostgreSQL alike and never reaches a caller as a
 *   half-built object.
 *   It reads an organism's `joinApps` column too, the JSON text of a list of "owner/filename".
 * @structure parseJoinRequestVia() · parseJoinApps() · joinAppsWithout()
 * @usage const via = parseJoinRequestVia(row.via);   // JoinRequestVia | undefined
 * @version-history
 *   v1.2.0 — 2027-01-02 — joinAppsWithout: an app out of the list, or under its new name.
 *   v1.1.0 — 2026-11-29 — parseJoinApps (migration 0139).
 *   v1.0.0 — 2026-11-12 — Initial (migration 0129).
 */
import type { JoinRequestVia } from './types/organisms-federation.js';
import { equalAppId } from '../utils/app-name-match.js';
import { logger } from '../utils/logger.js';

const KINDS: ReadonlySet<string> = new Set(['app', 'portfolio', 'company']);

/** The stored `via` text as a JoinRequestVia, or undefined when the column is empty or not that shape. */
export function parseJoinRequestVia(raw: unknown): JoinRequestVia | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger.warn('join request: the via column does not parse; read as a request with no source', {
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
  const v = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<JoinRequestVia>;
  if (typeof v.kind !== 'string' || !KINDS.has(v.kind) || typeof v.ref !== 'string' || !v.ref) return undefined;
  return { kind: v.kind, ref: v.ref, label: typeof v.label === 'string' ? v.label : v.ref };
}

/**
 * The stored `joinApps` text of an organism as its list of "owner/filename", or undefined when the
 * column is empty or not a list of such strings. A value that is not that shape names no app, so a
 * damaged column never lets an app in.
 */
export function parseJoinApps(raw: unknown): string[] | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger.warn('organism: the joinApps column does not parse; read as no app', {
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const apps = parsed.filter((a): a is string => typeof a === 'string' && /^[^/\s]+\/[^/\s]+$/.test(a));
  return apps.length ? apps : undefined;
}

/**
 * The stored `joinApps` text after the app `from` left the list, or became `to`: null for an empty list,
 * undefined when the list does not name the app.
 */
export function joinAppsWithout(raw: unknown, from: string, to: string | null): string | null | undefined {
  const apps = parseJoinApps(raw) ?? [];
  if (!apps.some(a => equalAppId(a, from))) return undefined;
  const next = [...new Set(apps.flatMap(a => (equalAppId(a, from) ? (to ? [to] : []) : [a])))];
  return next.length ? JSON.stringify(next) : null;
}
