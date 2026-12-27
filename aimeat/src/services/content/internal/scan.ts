/**
 * @file src/services/content/internal/scan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A scan: the content class pipeline over many items at once, for what is already on
 *   the node or what arrived while the pipeline was off (Jouni, 2026-10-20: content that has no class yet
 *   is checked one item at a time, or a chosen set at once).
 *
 *   WHAT IT GOES THROUGH. The owner's files and their agents' (the owner sees what their agents
 *   hold), or exactly the keys named; filtered by kind; by default only the items without facts.
 *   Memory records are scanned only under a named prefix, because a whole account holds thousands
 *   of records and nearly all of them are short. `prune` also removes the facts of items that are
 *   gone, which is how facts of a deleted memory record leave.
 *
 *   ONE SCAN PER OWNER AT A TIME. A second start while one runs answers with the one running. A run
 *   lives in this process for an hour after it finishes; what lasts is the facts it wrote. Progress
 *   is announced as a `contentclass` change on the owner's event stream, at most once a second, so a
 *   page follows it without polling.
 *
 *   WHO STARTED IT, NOW. A scan can work for a long time after its start. Before each item it asks whether
 *   the agent or the app that started it is still there and still holds what the scan needs
 *   (workflow-authority/starter-now.ts, which a decision run and a refinery batch ask too); when not, the scan ends
 *   with the reason, and the facts already stored stay. The person's own scan ends only when the account
 *   is deactivated.
 * @structure ScanNeed · ScanOptions · ScanState · startScan · getScan · startedBy · runningScanOf · MAX_SCAN_ITEMS
 * @usage const { scan } = startScan(deps, caller, { kinds: ['image'], stages: ['describe'], needs: ['storage:read', 'ai:use'] });
 * @version-history
 *   v1.2.0 — 2026-12-24 — A scan an app started ends with the app's permission; the question is starterNow's.
 *   v1.1.0 — 2026-12-23 — The starter is asked again before each item; startedBy says whether a caller
 *     started a scan; the removal of gone items' facts is facts-store.ts pruneFacts; `mayUseAi` (security
 *     review portion 41: the open condition at scan.ts:189, F-9240ab0ad0, F-4565364089).
 *   v1.0.0 — 2026-10-20 — Initial (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.0.1 — 2026-11-02 — prune removes a gone item's profile sections file too.
 *   v1.0.2 — 2026-11-08 — A scan passes over every `contentclass-` file, the fingerprint's sections
 *     files too; it read them and stored a text copy of each.
 */
import { randomBytes } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { localAccountName } from '../../../utils/gaii.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { scopeIsCovered } from '../../../utils/scope-coverage.js';
import { starterNow, type StarterNow } from '../../workflow-authority/starter-now.js';
import { loadOwnerAgents } from '../../owner-scope/owner-identity.js';
import { inspectSource, ContentError } from './pipeline.js';
import { contentKindOf } from './kind.js';
import { getFacts, pruneFacts, sourceIdOf } from '../../content-record/facts-store.js';
import { NOT_READ_PREFIXES } from '../../stored-files/own-files.js';
import type { ContentKind, ContentSource, StageName } from '../../content-record/types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The most items one scan goes through. */
export const MAX_SCAN_ITEMS = 2000;
const KEEP_MS = 60 * 60 * 1000;
const STALL_MS = 6 * 60 * 60 * 1000;

/** A permission a scan can need. */
export type ScanNeed = 'storage:read' | 'memory:read' | 'ai:use';

export interface ScanOptions {
  /** Exactly these stored files of the caller (keys). */
  keys?: string[];
  kinds?: ContentKind[];
  /** Memory records under this prefix of the owner's own namespace. */
  memoryPrefix?: string;
  /** Only items with no facts yet, or without the asked stages done. Default true. */
  missingOnly?: boolean;
  stages?: StageName[];
  force?: boolean;
  limit?: number;
  /** Remove the facts of items that no longer exist. */
  prune?: boolean;
  /** The permission words the scan works on (service.ts scanFor): asked again of an agent or an app before each item. */
  needs?: ScanNeed[];
  /** `owner/file.html` when an app grant started it: the app acts under the person's own name, so only this names it. */
  appRef?: string;
  /** false: the starter may not spend on an AI model, so no risk step asks one (marks-stage.ts). */
  mayUseAi?: boolean;
}

export interface ScanState {
  id: string;
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt?: string;
  /** Items chosen, and how many are behind us. */
  n: number;
  i: number;
  current: string;
  counts: { inspected: number; skipped: number; failed: number; pruned: number };
  /** The last few failures, newest first. */
  failures: Array<{ key: string; error: string }>;
  stages: StageName[] | 'settings';
  by: string;
  error?: string;
}

interface Entry { owner: string; starter: string; state: ScanState; finished?: number }
const scans = new Map<string, Entry>();

/** A caller as a scan's starter: an app acts under the person's own name, so the kind is part of it. */
const starterOf = (caller: CallerContext): string => `${caller.kind}:${caller.principal}`;

/** Whether this caller started the scan. */
export function startedBy(caller: CallerContext, state: ScanState): boolean {
  return scans.get(state.id)?.starter === starterOf(caller);
}

/** What each permission a scan can need is for, as a person reads it after "your permission". */
const NEED_WORDS: Readonly<Record<ScanNeed, string>> = {
  'storage:read': 'to read files', 'memory:read': 'to read memory', 'ai:use': 'to use AI',
};

/** Whether the scan's starter may go on, as a decision run and a refinery batch ask it. */
function starterOfScanNow(deps: Deps, caller: CallerContext, opts: ScanOptions, startedAt: string): Promise<StarterNow> {
  return starterNow(deps.storage, {
    ownerGhii: caller.ownerGhii, principal: caller.principal, inPerson: caller.inPerson, startedAt, ...(opts.appRef ? { appRef: opts.appRef } : {}),
  }, {
    // The words its credential held at the start: what it never held is not asked here.
    needs: (opts.needs ?? []).filter((scope) => caller.has(scope)).map((scope) => ({ scope, to: NEED_WORDS[scope] })),
    after: {
      reactivated: 'The facts it wrote stay. Start a scan again after the operator reactivates it.',
      gone: 'The facts it wrote stay. Start a scan again for the rest.',
      lost: 'The facts it wrote stay. Give the permission again and start a scan for the rest, or start one yourself.',
    },
  });
}

function sweep(): void {
  const now = Date.now();
  for (const [id, r] of scans) if (r.finished && now - r.finished > KEEP_MS) scans.delete(id);
}

/** The scan of this owner that is still working, if one is. A stalled one is marked failed. */
export function runningScanOf(ownerGhii: string): ScanState | null {
  for (const r of scans.values()) {
    if (r.owner !== ownerGhii || r.state.status !== 'running') continue;
    if (Date.now() - Date.parse(r.state.startedAt) > STALL_MS) {
      r.state.status = 'failed'; r.state.error = 'stalled'; r.finished = Date.now();
      continue;
    }
    return r.state;
  }
  return null;
}

export function getScan(id: string, ownerGhii: string): ScanState | null {
  sweep();
  const r = scans.get(id);
  return r && r.owner === ownerGhii ? r.state : null;
}

/** The items a scan goes through, in the order it takes them. */
async function chooseItems(deps: Deps, caller: CallerContext, opts: ScanOptions): Promise<ContentSource[]> {
  const limit = Math.max(1, Math.min(MAX_SCAN_ITEMS, opts.limit ?? 200));
  const kinds = opts.kinds?.length ? new Set(opts.kinds) : null;
  const out: ContentSource[] = [];
  if (opts.keys?.length) {
    for (const key of opts.keys.slice(0, limit)) out.push({ kind: 'file', owner: caller.principal, key });
  } else if (!opts.memoryPrefix) {
    // The owner's own files and, for the account holder, their agents' too.
    const identities = [caller.principal];
    if (caller.inPerson) for (const a of await loadOwnerAgents(deps.storage, localAccountName(caller.ownerGhii))) identities.push(a.gaii);
    const byOwner = await deps.storage.listStorageFilesForOwners(identities);
    const files = Object.entries(byOwner).flatMap(([owner, fs]) => fs.map((f) => ({ owner, f })))
      .filter(({ f }) => !NOT_READ_PREFIXES.some((p) => f.key.startsWith(p)))
      .filter(({ f }) => !kinds || kinds.has(contentKindOf(f.mimeType ?? '', f.key)))
      .sort((a, b) => String(b.f.createdAt ?? '').localeCompare(String(a.f.createdAt ?? '')));
    for (const { owner, f } of files) out.push({ kind: 'file', owner, key: f.key });
  }
  if (opts.memoryPrefix) {
    const recs = await deps.storage.listMemory(caller.principal, { prefix: opts.memoryPrefix });
    for (const r of recs) if (!r.key.startsWith('contentclass.')) out.push({ kind: 'memory', owner: caller.principal, key: r.key });
  }
  if (opts.missingOnly === false || opts.force) return out.slice(0, limit);
  const kept: ContentSource[] = [];
  for (const s of out) {
    if (kept.length >= limit) break;
    const f = await getFacts(deps.storage, caller.ownerGhii, sourceIdOf(s));
    const done = f && (opts.stages ?? []).every((st) => f.stages[st]?.ok);
    if (!done) kept.push(s);
  }
  return kept;
}

/**
 * Start a scan for the caller's account; answers at once with its state. With one already running
 * for this owner, answers with that one and `already: true`.
 */
export function startScan(deps: Deps, caller: CallerContext, opts: ScanOptions): { scan: ScanState; already: boolean } {
  if (deps.config.contentClassMode === 'off') throw new ContentError('NOT_FOUND', 404, 'Content classes are off on this node.');
  sweep();
  const running = runningScanOf(caller.ownerGhii);
  if (running) return { scan: running, already: true };
  const state: ScanState = {
    id: `scan_${randomBytes(8).toString('hex')}`, status: 'running', startedAt: new Date().toISOString(), n: 0, i: 0, current: '',
    counts: { inspected: 0, skipped: 0, failed: 0, pruned: 0 }, failures: [], stages: opts.stages ?? 'settings', by: caller.principal,
  };
  const entry: Entry = { owner: caller.ownerGhii, starter: starterOf(caller), state };
  scans.set(state.id, entry);
  let last = 0;
  const tick = (force = false) => {
    const now = Date.now();
    if (force || now - last >= 1000) { last = now; emitChange('contentclass', caller.ownerGhii); }
  };
  void (async () => {
    if (opts.prune) state.counts.pruned = await pruneFacts(deps, caller.ownerGhii);
    const items = await chooseItems(deps, caller, opts);
    state.n = items.length; tick(true);
    for (const s of items) {
      const now = await starterOfScanNow(deps, caller, opts, state.startedAt);
      if ('stop' in now) { state.status = 'failed'; state.error = now.stop; return; }
      // An agent or an app that lost ai:use since the start of a scan that did not need it: no risk step asks a model.
      const mayUseAi = now.held && !scopeIsCovered(now.held, 'ai:use') ? false : opts.mayUseAi;
      state.i += 1; state.current = s.key; tick();
      try {
        const r = await inspectSource(deps, caller, s, {
          ...(opts.stages ? { stages: opts.stages } : {}), ...(opts.force ? { force: true } : {}), ...(mayUseAi === undefined ? {} : { mayUseAi }),
        });
        if (r.ran.length) state.counts.inspected += 1; else state.counts.skipped += 1;
      } catch (err) {
        state.counts.failed += 1;
        state.failures.unshift({ key: s.key, error: String((err as Error)?.message ?? err).slice(0, 300) });
        state.failures.length = Math.min(state.failures.length, 20);
      }
      if (state.status !== 'running') return;
    }
    state.status = 'done';
  })().catch((err: unknown) => {
    state.status = 'failed';
    state.error = String((err as Error)?.message ?? err);
    logger.warn('contentclass: a scan failed', { scan: state.id, error: state.error });
  }).finally(() => {
    state.current = '';
    state.finishedAt = new Date().toISOString();
    entry.finished = Date.now();
    tick(true);
  });
  return { scan: state, already: false };
}
