/**
 * @file src/services/cultivar/sign.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one sign on an app that says when a harvest reading is worth doing. A reading is
 *   careful work by an AI that reads the app, so it is offered only to an app that earned it. Four
 *   states, the strongest that holds:
 *     growing        nothing to do
 *     settled        the app was used in at least three of the last four weeks AND its owner said
 *                    it turned out well: a reading is offered
 *     part-leaving   a publish removed a large part of an app in use, or a draft is about to: read
 *                    the version that still holds it
 *     same-job       another app of the same owner, or of an organism they share, made the same
 *                    thing by hand: the strongest sign that a part exists
 *
 *   WHAT IS NOT A SIGN, because it was measured on 500 versions of eight apps: how many versions an
 *   app has, and how long it has stood without a change. Versions come in bursts, and an app that
 *   stood still for two months held four faults in its first version's code.
 *
 *   WHERE EACH FACT COMES FROM. Use: the node's own usage rollup (`call.app`, every call tied to
 *   the app, by day). The owner's word: the keep the Design Book records (reasons.ts keptState),
 *   never a finished build. The same job: what each app's builder WROTE in its build notes as made
 *   by hand, matched on the words; the code of the two apps is never compared. A removal: the
 *   lines of the earlier version that the next one no longer has. That last one only says that
 *   something large left; which part it was is for the reading to say.
 * @structure signFor · signFrom · removalBetween · removalByPublish · removalOfLive · sameJobPairs ·
 *   sameJobFor · weeksUsed · usedIn · AppSign · SignState · SIGN_RULES
 * @usage
 *   const sign = await signFor(deps, { ownerName, ownerGhii, filename }, { liveText, draftText });
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { MemoryRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { queryUsageRollupLive, dayNDaysAgo } from '../usage/usage-read.js';
import { DesignBookReasons, MADE_KEY, type MadeRow } from '../design-book/reasons.js';
import { situationWords, wordsMatch } from './search.js';
import { cultivarOwner, type CultivarDeps } from './store.js';

export const SIGN_RULES = {
  /** The window use is read over, and how many of its weeks must have had use. */
  weeks: 4,
  weeksUsed: 3,
  /** An app younger than this has no weeks to show yet. */
  minAgeDays: 21,
  /** A removal counts as large from this many bytes of lines, when they are this share of the earlier version. */
  removedBytes: 6000,
  removedShare: 0.12,
  /** A removal is shown for this long. The earlier version stays readable after that; the sign does not. */
  removalDays: 30,
  /** "In use" for a removal: a call in this many days. */
  inUseDays: 14,
} as const;

export type SignState = 'growing' | 'settled' | 'part-leaving' | 'same-job';

export interface Removal {
  /** The version that no longer has the lines, or null for a draft not published yet. */
  version: number | null;
  /** The version that still holds them. */
  from_version: number;
  bytes: number;
  of_bytes: number;
  at: string;
}

export interface SameJob { app: string; name: string; what: string; mine: string }

export interface AppSign {
  state: SignState;
  /** What the state rests on, in one sentence. */
  says: string;
  /** What to do, when there is something to do. */
  next: string;
  facts: {
    weeks_used: number; of_weeks: number; kept: boolean;
    removed?: Removal;
    same_job?: SameJob[];
  };
}

function parse<T>(rec: MemoryRecord | null): T | null {
  if (!rec) return null;
  try {
    return (typeof rec.value === 'string' ? JSON.parse(rec.value) : rec.value) as T;
  } catch (err) {
    logger.warn('cultivar: the record of things made by hand is not readable JSON and is read as empty', { error: String(err) });
    return null;
  }
}

/**
 * What the next text no longer has of the earlier one: the bytes of the earlier version's lines
 * that appear nowhere in the next. Null when the two cannot be compared line by line (a source
 * written as a few very long lines).
 */
export function removalBetween(earlier: string, next: string): { bytes: number; of_bytes: number } | null {
  const lines = (t: string): string[] => t.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 8);
  const before = lines(earlier);
  if (before.length < 40 || earlier.length / before.length > 400) return null;
  const kept = new Map<string, number>();
  for (const l of lines(next)) kept.set(l, (kept.get(l) ?? 0) + 1);
  let bytes = 0;
  let of = 0;
  for (const l of before) {
    of += l.length;
    const n = kept.get(l) ?? 0;
    if (n > 0) kept.set(l, n - 1); else bytes += l.length;
  }
  return { bytes, of_bytes: of };
}

const isLarge = (r: { bytes: number; of_bytes: number }): boolean =>
  r.bytes >= SIGN_RULES.removedBytes && r.bytes >= r.of_bytes * SIGN_RULES.removedShare;

/** In how many of the last four weeks the app had a call, and whether it had one lately. */
export async function weeksUsed(deps: CultivarDeps, appRef: string): Promise<{ weeks: number; lately: boolean }> {
  const days = SIGN_RULES.weeks * 7;
  // One app's rows: every caller of signFor has shown the reader owns the app or runs the node.
  const rows = await queryUsageRollupLive(deps.storage, { cut: 'call.app', grain: 'day', from: dayNDaysAgo(days - 1), to: dayNDaysAgo(0), appId: appRef, limit: 5000 }, 'call');
  return usedIn(rows.map((r) => ({ bucket: r.bucket, calls: r.calls })));
}

/** The same answer from rows already read, for a list of many apps. */
export function usedIn(rows: Array<{ bucket: string; calls: number }>): { weeks: number; lately: boolean } {
  const today = Date.parse(`${dayNDaysAgo(0)}T00:00:00Z`);
  const weeks = new Set<number>();
  let lately = false;
  for (const r of rows) {
    if (r.calls <= 0) continue;
    const ago = Math.round((today - Date.parse(`${r.bucket.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
    if (!(ago >= 0) || ago >= SIGN_RULES.weeks * 7) continue;
    weeks.add(Math.floor(ago / 7));
    if (ago < SIGN_RULES.inUseDays) lately = true;
  }
  return { weeks: weeks.size, lately };
}

/**
 * What a publish that replaced `earlier` with `next` removed, when that is a large part of an app
 * in use. Null for a small change, and for an app nobody used lately.
 */
export async function removalByPublish(deps: CultivarDeps, app: { ownerName: string; filename: string; version: number }, earlier: string, next: string): Promise<Removal | null> {
  const diff = removalBetween(earlier, next);
  if (!diff || !isLarge(diff)) return null;
  if (!(await weeksUsed(deps, `${app.ownerName}/${app.filename}`)).lately) return null;
  return { version: app.version, from_version: app.version - 1, bytes: diff.bytes, of_bytes: diff.of_bytes, at: new Date().toISOString() };
}

/** Whether an app's live version is new enough for what it removed to still be a sign. */
export function removalStillShown(app: { versionNumber: number; createdAt?: string }): boolean {
  if (app.versionNumber < 2 || !app.createdAt) return false;
  return Date.now() - Date.parse(app.createdAt) <= SIGN_RULES.removalDays * 86_400_000;
}

/**
 * What the app's live version removed from the one before it, when that was a large part. NOTHING
 * IS STORED FOR THIS: it is read from the two versions the node holds, so it is gone with the app,
 * and a later version that brings the lines back ends it. The caller has shown the app was used
 * lately (`removalStillShown` and `weeksUsed`), which is what makes the two reads worth making.
 */
export async function removalOfLive(
  deps: CultivarDeps, app: { ownerGaii: string; filename: string; versionNumber: number; createdAt?: string }, liveText?: string,
): Promise<Removal | undefined> {
  if (!removalStillShown(app)) return undefined;
  const textOf = (a: { mimeType: string; data: Buffer | Uint8Array } | null): string =>
    (a && /html|javascript|json|text/i.test(a.mimeType) ? Buffer.from(a.data).toString('utf8') : '');
  const before = textOf(await deps.storage.getApp(app.ownerGaii, app.filename, app.versionNumber - 1));
  const now = liveText ?? textOf(await deps.storage.getApp(app.ownerGaii, app.filename, app.versionNumber));
  if (!before || !now) return undefined;
  const diff = removalBetween(before, now);
  if (!diff || !isLarge(diff)) return undefined;
  return { version: app.versionNumber, from_version: app.versionNumber - 1, bytes: diff.bytes, of_bytes: diff.of_bytes, at: app.createdAt! };
}

/** What every app wrote in its build notes as made by hand (the Design Book's shared record). */
export async function madeRows(deps: CultivarDeps): Promise<MadeRow[]> {
  const rec = parse<{ rows?: MadeRow[] }>(await deps.storage.getMemory(cultivarOwner(deps.config), MADE_KEY));
  return Array.isArray(rec?.rows) ? rec.rows.filter((r) => r && typeof r.app === 'string' && typeof r.name === 'string') : [];
}

/** Whether two things made by hand are the same job, by the words their builders used for them. */
export function sameJob(a: { name: string; what: string }, b: { name: string; what: string }): boolean {
  const wa = situationWords(`${a.name} ${a.what ?? ''}`);
  const wb = situationWords(`${b.name} ${b.what ?? ''}`);
  if (!wa.length || !wb.length) return false;
  const shared = wa.filter((w) => wb.some((x) => wordsMatch(w, x))).length;
  return shared >= 3 && shared / Math.min(wa.length, wb.length) >= 0.5;
}

const ownerOf = (appRef: string): string => appRef.slice(0, appRef.indexOf('/'));

/** A reader of which accounts stand together: the same account, or two that share a closed organism. */
export function togetherReader(deps: CultivarDeps): (a: string, b: string) => Promise<boolean> {
  const orgs = new Map<string, Promise<Set<string>>>();
  const closed = new Map<string, Promise<boolean>>();
  const organismsOf = (account: string): Promise<Set<string>> => {
    let p = orgs.get(account);
    if (!p) {
      p = deps.storage.listMembershipsByGhii(account).then((rows) => new Set(rows.filter((m) => m.status === 'active').map((m) => m.organismId)));
      orgs.set(account, p);
    }
    return p;
  };
  // An organism anyone may join says nothing about two apps belonging together.
  const isClosed = (id: string): Promise<boolean> => {
    let p = closed.get(id);
    if (!p) {
      p = deps.storage.getOrganism(id).then((o) => !!o && !o.archived && o.joinPolicy !== 'open');
      closed.set(id, p);
    }
    return p;
  };
  return async (a, b) => {
    if (a === b) return true;
    const [mine, theirs] = await Promise.all([organismsOf(a), organismsOf(b)]);
    for (const id of mine) if (theirs.has(id) && await isClosed(id)) return true;
    return false;
  };
}

/** The other apps that made the same thing by hand as this app did, among apps that stand together with it. */
export async function sameJobFor(appRef: string, rows: MadeRow[], together: (a: string, b: string) => Promise<boolean>): Promise<SameJob[]> {
  const mine = rows.filter((r) => r.app === appRef);
  if (!mine.length) return [];
  const out: SameJob[] = [];
  for (const other of rows) {
    if (other.app === appRef || out.some((o) => o.app === other.app)) continue;
    const match = mine.find((m) => sameJob(m, other));
    if (!match || !(await together(ownerOf(appRef), ownerOf(other.app)))) continue;
    out.push({ app: other.app, name: other.name, what: other.what ?? '', mine: match.name });
    if (out.length >= 5) break;
  }
  return out;
}

/** Every pair of apps that stand together and made the same thing by hand, each pair once. */
export async function sameJobPairs(deps: CultivarDeps, rows: MadeRow[]): Promise<Array<{ a: string; b: string; job_a: string; job_b: string }>> {
  const together = togetherReader(deps);
  const out: Array<{ a: string; b: string; job_a: string; job_b: string }> = [];
  const seen = new Set<string>();
  for (let i = 0; i < rows.length && out.length < 50; i++) {
    for (let j = i + 1; j < rows.length && out.length < 50; j++) {
      const a = rows[i]!;
      const b = rows[j]!;
      if (a.app === b.app) continue;
      const key = [a.app, b.app].sort().join('|');
      if (seen.has(key) || !sameJob(a, b)) continue;
      if (!(await together(ownerOf(a.app), ownerOf(b.app)))) continue;
      seen.add(key);
      out.push({ a: a.app, b: b.app, job_a: a.name, job_b: b.name });
    }
  }
  return out;
}

export interface SignInputs {
  used: { weeks: number; lately: boolean };
  kept: boolean;
  /** How many days ago the app's first version was published. */
  ageDays: number;
  removed?: Removal;
  sameJob: SameJob[];
}

/** The state the facts add up to. Pure, so the rules are tested without a node. */
export function signFrom(app: string, f: SignInputs): AppSign {
  const facts = { weeks_used: f.used.weeks, of_weeks: SIGN_RULES.weeks, kept: f.kept, ...(f.removed ? { removed: f.removed } : {}), ...(f.sameJob.length ? { same_job: f.sameJob } : {}) };
  const reading = 'Do the harvest reading: skill aimeat-cultivar (aimeat_skill_get). Nothing in the app changes.';
  if (f.sameJob.length) {
    const other = f.sameJob[0]!;
    return {
      state: 'same-job', facts,
      says: `${app} made "${other.mine}" by hand, and ${other.app} made "${other.name}": the same job, written twice.`,
      next: `Read both apps for one part that does this job. ${reading}`,
    };
  }
  if (f.removed) {
    const kb = Math.round(f.removed.bytes / 1024);
    return {
      state: 'part-leaving', facts,
      says: f.removed.version === null
        ? `The draft of ${app} removes about ${kb} kB of what version ${f.removed.from_version} holds.`
        : `Version ${f.removed.version} of ${app} removed about ${kb} kB of what version ${f.removed.from_version} held.`,
      next: f.removed.version === null
        ? `Before the draft is published, read version ${f.removed.from_version} for parts worth keeping for other apps. ${reading}`
        : `Version ${f.removed.from_version} still holds it: read that version for parts worth keeping for other apps. ${reading}`,
    };
  }
  const steady = f.used.weeks >= SIGN_RULES.weeksUsed && f.ageDays >= SIGN_RULES.minAgeDays;
  if (steady && f.kept) {
    return {
      state: 'settled', facts,
      says: `${app} was used in ${f.used.weeks} of the last ${SIGN_RULES.weeks} weeks, and its owner said it turned out well.`,
      next: `A harvest reading is offered: an AI reads the app for parts other apps could use. ${reading}`,
    };
  }
  return {
    state: 'growing', facts,
    says: steady
      ? `${app} is in steady use. Its owner has not said that it turned out well (aimeat_designbook_keep), which is the other half of a settled app.`
      : `${app} is still growing: used in ${f.used.weeks} of the last ${SIGN_RULES.weeks} weeks.`,
    next: 'Nothing to do. Parts are harvested from an app after it has settled in use, never while it is being built.',
  };
}

/** The sign of one app. `draftText` is the draft waiting to be published, when there is one. */
export async function signFor(
  deps: CultivarDeps, app: { ownerName: string; ownerGhii: string; filename: string; versionNumber: number; createdAt?: string; firstPublishedAt?: string },
  texts: { liveText?: string; draftText?: string } = {},
): Promise<AppSign> {
  const ref = `${app.ownerName}/${app.filename}`;
  const [used, kept, rows] = await Promise.all([
    weeksUsed(deps, ref),
    new DesignBookReasons(deps.storage, deps.config).keptState(app.ownerGhii, app.filename),
    madeRows(deps),
  ]);
  let removed: Removal | undefined = used.lately
    ? await removalOfLive(deps, { ownerGaii: app.ownerGhii, filename: app.filename, versionNumber: app.versionNumber, ...(app.createdAt ? { createdAt: app.createdAt } : {}) }, texts.liveText)
    : undefined;
  // A draft that would remove a large part says so before the publish, which is when reading is easiest.
  if (texts.liveText && texts.draftText && used.lately) {
    const diff = removalBetween(texts.liveText, texts.draftText);
    if (diff && isLarge(diff)) removed = { version: null, from_version: app.versionNumber, bytes: diff.bytes, of_bytes: diff.of_bytes, at: new Date().toISOString() };
  }
  const ageDays = app.firstPublishedAt ? Math.floor((Date.now() - Date.parse(app.firstPublishedAt)) / 86_400_000) : 0;
  return signFrom(ref, { used, kept: kept.kept, ageDays, ...(removed ? { removed } : {}), sameJob: await sameJobFor(ref, rows, togetherReader(deps)) });
}
