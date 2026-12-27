/**
 * @file src/services/compliance-report/internal/open-items.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one number of the operator's compliance report: how many things wait for a look,
 *   and which apps wait for somebody else. The Compliance page, the monthly notification and the
 *   e-mailed report all print what this counts, so the three never disagree.
 *
 *   ONE APP IS ONE ITEM. An app is often named by an AI-use gap, several gaps of its records and a
 *   register draft at once, and a person fixes the app, not the sentences. What names no app (a
 *   model, the node's own documents, an anti-money-laundering finding) counts once each. `kinds`
 *   counts the sentences, so its numbers can add up to more than `total`.
 *
 *   ANOTHER ACCOUNT'S APP IS COUNTED APART (Jouni, 2026-12-23). Its data map, its record of
 *   processing, its privacy notice and its AI Act answers are its maker's to write, and the node asks
 *   the maker for them (ask-makers.ts). The operator can do nothing about it but wait or ask, so it
 *   is not in the operator's total. It is still counted and named: `waiting_on_makers`.
 * @structure OpenItems · gapApps() · countOpenItems()
 * @usage const open = countOpenItems({ aiGaps, recordGaps, drafts, aml }, operatorNames);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial. The count was in public/views/admin/compliance-tab.gaps.js, where
 *     only the page could read it.
 */
import { appDisplayName } from '../../app-record/app-ref.js';

/** A gap as the count reads it: its evidence says which app it is about, if any. */
interface CountedGap { kind: string; evidence?: Record<string, unknown> }

export interface OpenItems {
  /** What waits for the operator: their own apps, each once, and everything that is about no app. */
  total: number;
  /** How many of `total` are apps. */
  apps: number;
  /** The gaps of the records of processing in `total`, before an app is counted once. */
  records: number;
  /** The places in `total` with a register the node drafted and nobody reviewed. */
  drafts: number;
  /**
   * What waits for the operator by kind, the biggest first: a gap's own kind, `register-draft` and
   * `aml-finding`. One app can be in several rows.
   */
  kinds: Array<{ kind: string; count: number }>;
  /** Apps of accounts that do not run the node, each once, as `owner/app`. Not in `total`. */
  waiting_on_makers: { total: number; apps: string[] };
}

/** One app's key, whichever way a gap names it: `owner/app`, with or without `.html`. */
const keyOf = (owner: string, filename: string): string => `${owner}/${appDisplayName(filename)}`;

/** The key of an `owner/filename` reference, or null when it names no owner. */
function keyOfRef(ref: unknown): string | null {
  const s = typeof ref === 'string' ? ref : '';
  const at = s.indexOf('/');
  return at > 0 ? keyOf(s.slice(0, at), s.slice(at + 1)) : null;
}

/** The apps one gap is about, as `owner/app`. Empty when it is about no app. */
export function gapApps(gap: CountedGap): string[] {
  const ev = gap.evidence ?? {};
  if (ev.scope === 'app' && typeof ev.owner === 'string' && typeof ev.app === 'string') return [keyOf(ev.owner, ev.app)];
  // A gap of the records names its app by `scope: 'app'` only; an AI-use gap by a reference.
  if (ev.scope !== undefined) return [];
  const refs = Array.isArray(ev.apps) ? ev.apps : [ev.app];
  return refs.map(keyOfRef).filter((k): k is string => k !== null);
}

/**
 * Count what is open. `operators` holds the account names that run the node; with none (a node
 * nobody runs yet) no account is "another one", so everything is in the total.
 */
export function countOpenItems(
  parts: {
    aiGaps: readonly CountedGap[];
    recordGaps: readonly CountedGap[];
    drafts?: { total: number; app: number; app_refs: readonly string[] };
    /** The anti-money-laundering findings that wait for a person. */
    aml: number;
  },
  operators: ReadonlySet<string>,
): OpenItems {
  const own = new Set<string>();
  const others = new Set<string>();
  const byKind = new Map<string, number>();
  const isOwn = (key: string): boolean => operators.size === 0 || operators.has(key.slice(0, key.indexOf('/')));
  /** Files the apps under whose they are; true when the operator has something to do. */
  const file = (keys: string[]): boolean => {
    for (const k of keys) (isOwn(k) ? own : others).add(k);
    return keys.some(isOwn);
  };
  let loose = 0;
  let records = 0;
  /** Counts one gap; true when it waits for the operator. */
  const count = (gap: CountedGap): boolean => {
    const keys = gapApps(gap);
    if (!keys.length) loose++;
    else if (!file(keys)) return false;
    byKind.set(gap.kind, (byKind.get(gap.kind) ?? 0) + 1);
    return true;
  };
  for (const gap of parts.aiGaps) count(gap);
  for (const gap of parts.recordGaps) if (count(gap)) records++;
  const d = parts.drafts;
  let drafts = 0;
  if (d) {
    drafts = Math.max(0, d.total - d.app);
    loose += drafts;
    for (const ref of d.app_refs) { const k = keyOfRef(ref); if (k && file([k])) drafts++; }
  }
  if (drafts > 0) byKind.set('register-draft', drafts);
  if (parts.aml > 0) byKind.set('aml-finding', parts.aml);
  return {
    total: own.size + loose + parts.aml,
    apps: own.size,
    records,
    drafts,
    kinds: [...byKind].map(([kind, n]) => ({ kind, count: n })).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind)),
    waiting_on_makers: { total: others.size, apps: [...others].sort((a, b) => a.localeCompare(b)) },
  };
}
