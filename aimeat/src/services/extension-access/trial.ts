/**
 * @file src/services/extension-access/trial.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The free trial of a money-priced extension action (federation phase A.6, decision P22):
 *   an agent finds the action in the node's product feed and runs it a few times before it buys. The
 *   provider declares `commercial.trial: { calls, perDay }` on the action; each calling identity (an
 *   agent, an account, a member account of another server's person) runs `calls` calls without paying,
 *   and all callers together at most `perDay` in one UTC day. The daily ceiling is the real bound: a new
 *   agent costs little to make, so the per-caller count alone would bound little. A visitor with no
 *   account runs no priced action at all (services/extension/invoke.ts), so it gets no trial either.
 *
 *   ONE RECORD PER ACTION, in the provider's own memory (`ext.trial.<ext>.<action>`): the owner can read
 *   it, it goes with the owner's account when the account is erased, and it is written on its version
 *   (updateRecord), so two calls at once cannot both take the last trial call. A caller is kept only as
 *   a digest of its key, never an address or an identity. The record keeps at most TRIAL_KEYS_KEPT
 *   callers; past that a new caller gets no trial, and the ones counted keep their count.
 *   Uninstalling the extension removes its records (forgetTrials, called by extension/lifecycle.ts).
 * @structure TRIAL_MAX_CALLS · TRIAL_MAX_PER_DAY · TRIAL_KEYS_KEPT · TrialTerms · takeTrialCall() · forgetTrials()
 * @usage const t = await takeTrialCall(storage, `${owner}@${nodeId}`, ext.name, action.id, action.commercial.trial, key);
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (federation phase A.6).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

/** The most free calls one caller may be given, and the most a day for all callers (manifest.ts reads both). */
export const TRIAL_MAX_CALLS = 100;
export const TRIAL_MAX_PER_DAY = 10_000;
/** The callers one action's record remembers; a value holds 1024 kB, and a digest entry is about 40 bytes. */
export const TRIAL_KEYS_KEPT = 10_000;

export interface TrialTerms { calls: number; perDay: number }
interface TrialRecord { day: string; dayCalls: number; callers: Record<string, number> }

const recordPrefix = (ext: string) => `ext.trial.${ext}.`;
const recordKey = (ext: string, action: string) => `${recordPrefix(ext)}${action}`;
const digest = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 24);
const parse = (v: unknown): TrialRecord => {
  const r = v as Partial<TrialRecord> | null;
  return {
    day: typeof r?.day === 'string' ? r.day : '',
    dayCalls: typeof r?.dayCalls === 'number' ? r.dayCalls : 0,
    callers: r?.callers && typeof r.callers === 'object' ? { ...r.callers } : {},
  };
};

/**
 * Take one free call for `callerKey`, or say why there is none: `used` (this caller had its calls),
 * `day` (all callers had today's calls) or `full` (the record remembers as many callers as it can).
 */
export async function takeTrialCall(
  storage: Storage, providerGhii: string, ext: string, action: string, terms: TrialTerms, callerKey: string,
): Promise<{ ok: true; left: number } | { ok: false; reason: 'used' | 'day' | 'full' }> {
  const today = new Date().toISOString().slice(0, 10);
  const who = digest(callerKey);
  let answer: { ok: true; left: number } | { ok: false; reason: 'used' | 'day' | 'full' } = { ok: false, reason: 'used' };
  await updateRecord<TrialRecord>(storage, providerGhii, recordKey(ext, action), parse, cur => {
    const dayCalls = cur.day === today ? cur.dayCalls : 0;
    const had = cur.callers[who] ?? 0;
    // Each attempt of the write decides again, on the version it read.
    if (had >= terms.calls) { answer = { ok: false, reason: 'used' }; return UNCHANGED; }
    if (dayCalls >= terms.perDay) { answer = { ok: false, reason: 'day' }; return UNCHANGED; }
    if (had === 0 && Object.keys(cur.callers).length >= TRIAL_KEYS_KEPT) { answer = { ok: false, reason: 'full' }; return UNCHANGED; }
    answer = { ok: true, left: terms.calls - had - 1 };
    return { day: today, dayCalls: dayCalls + 1, callers: { ...cur.callers, [who]: had + 1 } };
  }, { tag: 'extension-trial' });
  return answer;
}

/** Remove every trial record of extension `ext` from its provider's memory: the extension is uninstalled. */
export async function forgetTrials(storage: Storage, providerGhii: string, ext: string): Promise<number> {
  const rows = await storage.listMemory(providerGhii, { prefix: recordPrefix(ext), limit: 1000 });
  for (const r of rows) await storage.deleteMemory(providerGhii, r.key);
  return rows.length;
}
