/**
 * @file src/services/usage-watch/findings-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the usage watch keeps what it found: one record per day under the node's
 *   security account (`security.watch.findings.<YYYY-MM-DD>`), written on its version
 *   (services/record-cas.ts), with a time to live of the retention the operator set, so a day's
 *   findings go by themselves (G5). A finding the operator confirms becomes an incident in the
 *   node's one incident list, carrying its evidence, so what an open case rests on stays until the
 *   incident is closed and deleted (D4, G5).
 *
 *   ONE RECORD PER DAY, NOT ONE PER FINDING. A key per finding would put hundreds of keys a day under
 *   one account, which the memory budget forbids (keys_per_day × 365). A day holds at most
 *   MAX_PER_DAY findings; past it the day counts what it dropped, because the number of findings is
 *   chosen by whoever is attacking. In a full day a more severe finding takes the place of the least
 *   severe one still open, and a finding of another rule the place of the rule that filled the day, so
 *   many small findings keep no severe one out (F-7950345ec3). One an operator decided on, or is
 *   confirming now, stays.
 *
 *   AN ERASED PERSON. usage-watch/erasure.ts puts a pseudonym in the findings that named the person and
 *   marks them `forgotten`; a later version from a process's memory then changes only the counts.
 *
 *   WRITTEN IN THE BACKGROUND. A finding is queued and written within a couple of seconds, never on
 *   a request: a slow store must not slow a caller (I1, I2). A read merges what is still queued, so
 *   a finding is never invisible because it waits.
 * @structure FINDINGS_PREFIX · MAX_PER_DAY · queueFinding · flushFindings · listFindings · getFinding ·
 *   updateFinding · changeEveryFinding · recordCorrection · readCorrections · startFindingsFlush ·
 *   stopFindingsFlush · storeStatus · resetFindingsStoreForTest
 * @version-history
 *   v1.1.2 — 2026-12-24 — A finding about an act of the node itself keeps its actor; it was written as an
 *     erased person's (security review, item 49.3).
 *   v1.1.1 — 2026-12-23 — A full day keeps a finding whose confirmation is under way (change-prover, security review portion 49).
 *   v1.1.0 — 2026-12-23 — Security review portion 49: a full day keeps the severe findings (F-7950345ec3),
 *     a person's findings are chosen before the limit (F-2a3dbdb983), and an erased person leaves every
 *     finding (F-7f5bf55523). A model's view stays when the count grows.
 *   v1.0.2 — 2026-12-22 — A read takes the queue before the store, so a finding written while the store
 *     answered is not missed (e2e-usage-watch-export red on PostgreSQL in the nightly sweep).
 *   v1.0.1 — 2026-12-21 — A flush keeps its batch in the queue until the day record is written, so a
 *     read during the write still finds them (the person's own findings came back empty on PostgreSQL);
 *     one flush runs at a time, so two side by side do not count a dropped finding twice.
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { updateMemoryRecord, updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { securityOwner } from '../security-incident.js';
import { erasedPartyPseudonym } from '../../storage/erased-party.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { watchRenamer } from './person-names.js';
import { SEVERITY_RANK, type WatchClass, type WatchFinding, type WatchSeverity } from '../usage-watch-record/types.js';

export const FINDINGS_PREFIX = 'security.watch.findings.';
const CORRECTIONS_KEY = 'security.watch.corrections';
export const MAX_PER_DAY = 300;
const FLUSH_MS = 2000;

interface DayRecord { findings: WatchFinding[]; dropped: number }

const parseDay = (v: unknown): DayRecord => {
  const d = v as Partial<DayRecord> | null;
  return { findings: Array.isArray(d?.findings) ? d.findings : [], dropped: typeof d?.dropped === 'number' ? d.dropped : 0 };
};

/**
 * A stored finding with a newer version of it from the watch's memory: what an operator decided and what
 * a model said stay. One that an erased person was taken out of takes only the numbers, because the
 * memory still names them.
 */
function renewed(stored: WatchFinding, f: WatchFinding): WatchFinding {
  if (stored.forgotten) return { ...stored, count: f.count, last_at: f.last_at, params: f.params, reason: f.reason };
  return {
    ...f, status: stored.status, corrected: stored.corrected ?? f.corrected, incident: stored.incident ?? f.incident, model: stored.model ?? f.model,
    ...(stored.confirming ? { confirming: stored.confirming } : {}),
  };
}

/** Which finding of a full day makes room for `f`: its index, or -1 when none is less worth keeping. */
function roomFor(findings: readonly WatchFinding[], f: WatchFinding): number {
  const perRule = new Map<string, number>();
  for (const x of findings) perRule.set(x.rule, (perRule.get(x.rule) ?? 0) + 1);
  let at = -1;
  for (let i = 0; i < findings.length; i++) {
    const x = findings[i];
    if (x.status !== 'open' || x.corrected || x.confirming) continue;
    const less = SEVERITY_RANK[x.severity] < SEVERITY_RANK[f.severity]
      || (x.severity === f.severity && x.rule !== f.rule && (perRule.get(x.rule) ?? 0) > MAX_PER_DAY / 2);
    // The least severe goes first, and of those the one that has been quiet the longest.
    if (less && (at < 0 || SEVERITY_RANK[x.severity] < SEVERITY_RANK[findings[at].severity]
      || (x.severity === findings[at].severity && x.last_at < findings[at].last_at))) at = i;
  }
  return at;
}

/** The day a finding belongs to: the day it was first seen, from its id (uwf-YYYYMMDD-...). */
export function dayOf(id: string): string | null {
  const m = /^uwf-(\d{4})(\d{2})(\d{2})-[a-z0-9]+$/.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

interface Bound { storage: Storage; nodeId: string; retentionDays: () => number }
// process-local: each process writes what it found; the day record merges them by finding id.
let bound: Bound | null = null;
// process-local: the findings waiting to be written, newest version of each by id.
const pending = new Map<string, WatchFinding>();
// process-local: nothing; each process runs its own flush.
let timer: ReturnType<typeof setInterval> | null = null;
const status = { written: 0, write_errors: 0, last_flush_at: '' as string, last_error: '' as string };

export function startFindingsFlush(storage: Storage, nodeId: string, retentionDays: () => number): void {
  bound = { storage, nodeId, retentionDays };
  if (timer) return;
  // process-local: each process writes the findings it made; the day record merges them by id.
  timer = setInterval(() => { void flushFindings(); }, FLUSH_MS);
  timer.unref?.();
}

export async function stopFindingsFlush(): Promise<void> {
  if (timer) { clearInterval(timer); timer = null; }
  await flushFindings();
}

/** Queue a new or changed finding; it is written within FLUSH_MS. */
export function queueFinding(f: WatchFinding): void {
  pending.set(f.id, f);
}

// process-local: the flush this process runs now, so its second flush waits instead of writing the same
// batch; a second process flushes its own queue, and the day record merges by id on its version.
let flushing: Promise<void> | null = null;

/**
 * Write every queued finding to its day. Never throws: a failure is counted and retried next time.
 * One flush at a time: the batch stays queued while it is written, so two flushes side by side (the
 * timer's and the one updateFinding asks for) took the same batch and counted a dropped finding twice.
 * A second call waits for the running flush and then writes what is still queued.
 */
export async function flushFindings(): Promise<void> {
  while (flushing) await flushing;
  flushing = flushOnce().finally(() => { flushing = null; });
  return flushing;
}

async function flushOnce(): Promise<void> {
  if (!bound || !pending.size) return;
  const { storage, nodeId, retentionDays } = bound;
  // The batch stays in the queue until its day record is written: emptied first, a finding was in
  // neither place while the write waited on the database, and a read in that moment (the operator's
  // list, the person's own findings) answered without it. Seen on PostgreSQL, whose write yields.
  const batch = [...pending.values()];
  const byDay = new Map<string, WatchFinding[]>();
  for (const f of batch) {
    const day = dayOf(f.id);
    if (!day) { if (pending.get(f.id) === f) pending.delete(f.id); continue; }
    byDay.set(day, [...(byDay.get(day) ?? []), f]);
  }
  for (const [day, items] of byDay) {
    try {
      let added: WatchFinding[] = [];
      await updateRecord(storage, securityOwner(nodeId), `${FINDINGS_PREFIX}${day}`, parseDay, cur => {
        const findings = [...cur.findings];
        let dropped = cur.dropped;
        added = [];
        for (const f of items) {
          const i = findings.findIndex(x => x.id === f.id);
          if (i >= 0) { findings[i] = renewed(findings[i], f); continue; }
          if (findings.length < MAX_PER_DAY) findings.push(f);
          else {
            dropped++;
            const room = roomFor(findings, f);
            if (room < 0) continue;
            findings[room] = f;
          }
          added.push(f);
        }
        return { findings, dropped };
      }, { tag: 'security', ttlHours: (retentionDays() + 1) * 24 });
      status.written += items.length;
      // Written: off the queue, unless a newer version of it arrived meanwhile.
      for (const f of items) if (pending.get(f.id) === f) pending.delete(f.id);
      for (const f of added) await forgetIfGone(storage, nodeId, day, f);
    } catch (err) {
      status.write_errors++;
      status.last_error = String(err).slice(0, 300);
      // They stay in the queue; the next flush tries again.
      logger.warn('usage-watch: findings could not be written; kept for the next try', { day, error: String(err) });
    }
  }
  status.last_flush_at = new Date().toISOString();
  // The Security page reads the findings again on this domain (security-tab.usage-watch.js): an event
  // that carries only the domain's name, at most once a flush, never a poll.
  if (batch.length) emitChange('usage-watch');
}

/**
 * A finding waits in the queue for a moment, and the person's account can be erased meanwhile, also by
 * another process. So the account is asked for once more after the first write, and one that is gone
 * leaves the finding.
 */
async function forgetIfGone(storage: Storage, nodeId: string, day: string, f: WatchFinding): Promise<void> {
  if (f.actor_kind === 'node') return;
  const ghii = f.owner || (f.actor ? ownerGhiiOf(f.actor) : '');
  const name = ghii ? localAccountOf(ghii) : null;
  if (!name || await storage.getOwner(name)) return;
  const rename = watchRenamer({ name, ghii: `${name}@${nodeId}` }, erasedPartyPseudonym());
  await changeDay(storage, nodeId, day, x => (x.id === f.id && !x.forgotten ? { ...rename.finding(x), forgotten: true } : x));
}

/** Change the findings of one day on the record's version; its lifetime stays. Answers how many changed. */
async function changeDay(storage: Storage, nodeId: string, day: string, change: (f: WatchFinding) => WatchFinding): Promise<number> {
  let changed = 0;
  await updateMemoryRecord(storage, securityOwner(nodeId), `${FINDINGS_PREFIX}${day}`, rec => {
    changed = 0;
    if (!rec) return UNCHANGED;
    const cur = parseDay(rec.value);
    const findings = cur.findings.map(f => { const next = change(f); if (next !== f) changed++; return next; });
    return changed ? { value: { ...cur, findings } as unknown as Record<string, unknown> } : UNCHANGED;
  });
  return changed;
}

/** Change every finding the node still keeps, whatever its day. `change` answers the same object to leave it. */
export async function changeEveryFinding(storage: Storage, nodeId: string, change: (f: WatchFinding) => WatchFinding): Promise<number> {
  let changed = 0;
  for (const rec of await storage.listMemory(securityOwner(nodeId), { prefix: FINDINGS_PREFIX })) {
    changed += await changeDay(storage, nodeId, rec.key.slice(FINDINGS_PREFIX.length), change);
  }
  if (changed) emitChange('usage-watch');
  return changed;
}

/** The days from today backwards, `days` of them. */
function lastDays(days: number): string[] {
  const out: string[] = [];
  const now = Date.now();
  for (let i = 0; i < days; i++) out.push(new Date(now - i * 86_400_000).toISOString().slice(0, 10));
  return out;
}

export interface FindingFilter {
  days?: number;
  status?: WatchFinding['status'];
  class?: WatchClass;
  min_severity?: WatchSeverity;
  rule?: string;
  kind?: number;
  actor?: string;
  source?: string;
  /** The findings about one person (a GHII): their own account, or one of their agents. */
  person?: string;
  limit?: number;
}

/** Whether a finding is about this person: their own account, or one of their agents. */
const isPersons = (f: WatchFinding, ghii: string): boolean => f.owner === ghii || (!!f.actor && ownerGhiiOf(f.actor) === ghii);

function wanted(f: WatchFinding, q: FindingFilter): boolean {
  if (q.person && !isPersons(f, q.person)) return false;
  if (q.status && f.status !== q.status) return false;
  if (q.class && f.class !== q.class) return false;
  if (q.min_severity && SEVERITY_RANK[f.severity] < SEVERITY_RANK[q.min_severity]) return false;
  if (q.rule && f.rule !== q.rule) return false;
  if (q.kind !== undefined && f.kind !== q.kind) return false;
  if (q.actor && f.actor !== q.actor && !f.related.actors.includes(q.actor)) return false;
  if (q.source && f.source !== q.source && !f.related.sources.includes(q.source)) return false;
  return true;
}

/**
 * One finding from the store's version and the queue's. A finding's count grows with every version, so
 * a stored count that is not lower means the queue's version is already written, and the stored one also
 * holds what an operator decided. A newer version from the queue keeps that decision.
 */
function merged(stored: WatchFinding | null | undefined, queued: WatchFinding | undefined): WatchFinding | null {
  if (!stored || !queued) return stored ?? queued ?? null;
  if (stored.count >= queued.count) return stored;
  return renewed(stored, queued);
}

/**
 * Findings of the last `days` days (the retention by default), most severe first and newest first
 * within a severity (D1), with what is still queued, and how many each day dropped.
 */
export async function listFindings(storage: Storage, nodeId: string, retentionDays: number, q: FindingFilter = {}): Promise<{ items: WatchFinding[]; total: number; dropped: number }> {
  const days = Math.max(1, Math.min(q.days ?? retentionDays, retentionDays, 365));
  const byId = new Map<string, WatchFinding>();
  let dropped = 0;
  // The queue is read BEFORE the store. Read after it, a flush that finished while the store answered had
  // already emptied the queue, and the finding was in neither place.
  const queued = [...pending.values()];
  for (const day of lastDays(days)) {
    const rec = await storage.getMemory(securityOwner(nodeId), `${FINDINGS_PREFIX}${day}`);
    const d = parseDay(rec?.value);
    dropped += d.dropped;
    for (const f of d.findings) byId.set(f.id, f);
  }
  for (const f of queued) byId.set(f.id, merged(byId.get(f.id), f) ?? f);
  const all = [...byId.values()].filter(f => wanted(f, q))
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.last_at.localeCompare(a.last_at));
  return { items: all.slice(0, Math.max(1, Math.min(q.limit ?? 200, 1000))), total: all.length, dropped };
}

/** One finding by its id, with what is still queued for it. */
export async function getFinding(storage: Storage, nodeId: string, id: string): Promise<WatchFinding | null> {
  const day = dayOf(id);
  if (!day) return null;
  // The queue before the store, as in listFindings.
  const queued = pending.get(id);
  const rec = await storage.getMemory(securityOwner(nodeId), `${FINDINGS_PREFIX}${day}`);
  return merged(parseDay(rec?.value).findings.find(f => f.id === id), queued);
}

/**
 * Change one finding on its version: an operator's correction, confirmation or dismissal. Writes what
 * is queued first, so the change lands on the newest count. Answers the finding as written, or null.
 */
export async function updateFinding(storage: Storage, nodeId: string, retentionDays: number, id: string,
  change: (f: WatchFinding) => WatchFinding): Promise<WatchFinding | null> {
  const day = dayOf(id);
  if (!day) return null;
  if (pending.has(id)) await flushFindings();
  let out: WatchFinding | null = null;
  await updateRecord(storage, securityOwner(nodeId), `${FINDINGS_PREFIX}${day}`, parseDay, cur => {
    const i = cur.findings.findIndex(f => f.id === id);
    if (i < 0) return UNCHANGED;
    const findings = [...cur.findings];
    findings[i] = change(findings[i]);
    out = findings[i];
    return { ...cur, findings };
  }, { tag: 'security', ttlHours: (retentionDays + 1) * 24 });
  if (out) emitChange('usage-watch');
  return out;
}

export interface Corrections { rules: Record<string, Record<string, number>>; total: number }

/** Count an operator's correction per rule and class, for improving the rule (C5). Kept without a time limit. */
export async function recordCorrection(storage: Storage, nodeId: string, rule: string, to: WatchClass): Promise<void> {
  await updateRecord<Corrections>(storage, securityOwner(nodeId), CORRECTIONS_KEY,
    v => { const c = v as Partial<Corrections> | null; return { rules: c?.rules ?? {}, total: c?.total ?? 0 }; },
    cur => ({ total: cur.total + 1, rules: { ...cur.rules, [rule]: { ...(cur.rules[rule] ?? {}), [to]: ((cur.rules[rule] ?? {})[to] ?? 0) + 1 } } }),
    { tag: 'security' });
}

export async function readCorrections(storage: Storage, nodeId: string): Promise<Corrections> {
  const rec = await storage.getMemory(securityOwner(nodeId), CORRECTIONS_KEY);
  const c = rec?.value as Partial<Corrections> | undefined;
  return { rules: c?.rules ?? {}, total: c?.total ?? 0 };
}

export function storeStatus(): typeof status & { queued: number } {
  return { ...status, queued: pending.size };
}

/** Test seam: forget the queue and the counters. */
export function resetFindingsStoreForTest(): void {
  pending.clear();
  status.written = 0; status.write_errors = 0; status.last_flush_at = ''; status.last_error = '';
}
