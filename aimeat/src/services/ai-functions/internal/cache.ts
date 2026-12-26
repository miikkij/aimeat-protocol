/**
 * @file src/services/ai-functions/internal/cache.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The result cache of an AI function: the same input, the same version and the same AI
 *   settings give the stored result until its TTL ends (decision-ai-functions-a-per-caller-cache-...).
 *
 *   PER CALLER, ALWAYS, IN THIS PHASE. A shared cache would hand caller B the result A computed and
 *   tell B that A asked the same thing; the spec allows sharing only for a function that reads
 *   nobody's data and handles public facts, which a phase-1 function cannot declare. So the cache
 *   is one record per (caller principal, function), `aifn-cache.<hash>` in the CALLER's account
 *   service namespace, holding at most ENTRIES_MAX entries: one record, never one key per input
 *   (.claude/rules/namespaces-memory.md).
 *
 *   WHAT A HIT NEEDS. The input's hash, the version, and a fingerprint of the caller's AI settings:
 *   the versions of the role, routing and policy records and of the old model settings. Any change
 *   there (a new model on the role, a new routing rule) is a miss, so a cached result never outlives
 *   the model choice that made it. The TTL is the function's; a result over RESULT_MAX_BYTES is not
 *   kept.
 * @structure cacheKeyOf · settingsFingerprint · readCached · writeCached
 * @version-history
 *   v1.1.0 — 2026-12-12 — A cache record ends with its last entry (ttlHours), so a removed function leaves no cache in any caller's account.
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { serviceRecords } from '../../service-records.js';
import { ROLES_KEY } from '../../ai/roles.js';

export const ENTRIES_MAX = 50;
export const RESULT_MAX_BYTES = 64 * 1024;

interface CacheEntry {
  hash: string;
  version: string;
  fingerprint: string;
  at: string;
  expiresAt: string;
  model: string;
  result: Record<string, unknown>;
}
interface CacheRecord { entries: CacheEntry[] }

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Keys sorted at every level, so two inputs that differ only in key order hash alike. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export function inputHash(input: Record<string, unknown>): string {
  return sha(canonical(input));
}

/** A short hash of a whole definition (prompt, schemas, model settings): part of a hit's version. */
export function definitionHash(def: unknown): string {
  return sha(canonical(def)).slice(0, 16);
}

function records(storage: Storage) {
  return serviceRecords<CacheRecord>(storage, 'aifn-cache.', {
    parse: v => (v && typeof v === 'object' && Array.isArray((v as CacheRecord).entries) ? v as CacheRecord : null),
  });
}

/** The record key of one caller's cache of one function. */
export function cacheKeyOf(principal: string, ref: string): string {
  return sha(`${principal}\n${ref}`).slice(0, 32);
}

/**
 * The versions of the records that choose this caller's model. `payerGhii` is the account whose
 * settings the planner reads (the caller's account in phase 1).
 */
export async function settingsFingerprint(storage: Storage, payerGhii: string): Promise<string> {
  const keys = [ROLES_KEY, 'ai.routing.owner', 'ai.policy.models', 'openrouter.settings'];
  const versions = await Promise.all(keys.map(async k => (await storage.getMemory(payerGhii, k))?.version ?? 0));
  return sha(versions.join('|')).slice(0, 16);
}

export async function readCached(
  storage: Storage, ownerGhii: string, key: string, want: { hash: string; version: string; fingerprint: string },
): Promise<CacheEntry | null> {
  const rec = await records(storage).get(ownerGhii, key);
  const now = Date.now();
  return rec?.entries.find(e => e.hash === want.hash && e.version === want.version && e.fingerprint === want.fingerprint
    && Date.parse(e.expiresAt) > now) ?? null;
}

/** Keep one result; expired entries and the oldest beyond ENTRIES_MAX go. A failed write is the caller's to log. */
export async function writeCached(
  storage: Storage, ownerGhii: string, key: string,
  entry: { hash: string; version: string; fingerprint: string; ttlSeconds: number; model: string; result: Record<string, unknown> },
): Promise<boolean> {
  if (JSON.stringify(entry.result).length > RESULT_MAX_BYTES) return false;
  const r = records(storage);
  const now = Date.now();
  const prior = (await r.get(ownerGhii, key))?.entries ?? [];
  const kept = prior.filter(e => Date.parse(e.expiresAt) > now && !(e.hash === entry.hash && e.version === entry.version));
  const fresh: CacheEntry = {
    hash: entry.hash, version: entry.version, fingerprint: entry.fingerprint, model: entry.model, result: entry.result,
    at: new Date(now).toISOString(), expiresAt: new Date(now + entry.ttlSeconds * 1000).toISOString(),
  };
  const entries = [fresh, ...kept].slice(0, ENTRIES_MAX);
  // The record ends with its last entry: a function nobody calls any more, or one that was removed,
  // leaves no cache behind in any caller's account (change-prover, phase 2).
  const lastMs = Math.max(...entries.map(e => Date.parse(e.expiresAt)));
  await r.put(ownerGhii, key, { entries }, { ttlHours: Math.max(1, Math.ceil((lastMs - now) / 3_600_000)) });
  return true;
}
