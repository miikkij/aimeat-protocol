/**
 * @file src/services/cultivar/same-thing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which apps wrote the same job in their own code: the source of the app sign
 *   "the same job elsewhere" (sign.ts) and of the operator's list of pairs.
 *
 *   THE SOURCE IS WHAT A BUILDER'S AI MARKED IN THE CODE. When it writes working code for a job
 *   because no part does it, it marks that code `cultivar:wrote <job> <one sentence>` (marks.ts
 *   jobsIn), and the publish records the mark in the dependency map as a 'job' edge. Before it
 *   names the job it runs a Cultivar search, which also lists the jobs other apps it can see have
 *   marked; when one of those is the same job, it uses the same name. So two apps that wrote one
 *   job carry ONE NAME, and the node compares names, never words and never code. The judgement
 *   that two jobs are one was made by an AI that read both sentences.
 *
 *   WHY NOT THE DESIGN BOOK'S NOTES. The first version of this sign read the Book's record of
 *   things made by hand. That record is where a builder notes what the LOOK kit lacked: layouts,
 *   wrappers, cards. On a node with 477 such rows from 114 apps it paired layout pieces and never
 *   found the case Cultivar exists for: two apps that each read the files inside a ZIP had no row
 *   in it at all (2026-12-04).
 *
 *   A PAIR IS TWO WRITINGS, NOT TWO COPIES. An app forked from another, an app installed from a
 *   package and a test copy carry the other app's marks byte for byte. Two apps whose sentences for
 *   the job are the same text are one writing copied, and light nothing. Two writings by two AIs
 *   come with two sentences.
 *
 *   A pair lights the sign only for two apps that stand together: one account, or two accounts in
 *   one closed organism (sign.ts togetherReader).
 * @structure jobRows · markedJobsFor · sameThings · SameJob · SameThings · JobRow · MarkedJob
 * @usage
 *   const map = await sameThings(await jobRows(deps), togetherReader(deps));
 *   map.byApp.get('alice/quotes.html');   // what lights that app's sign
 * @version-history
 *   v2.0.0 — 2026-12-04 — The source is the `cultivar:wrote` mark, matched by name. The Design
 *     Book's notes, matched by words, are no longer read: they describe looks, not jobs.
 *   v1.0.0 — 2026-12-04 — Initial: moved out of sign.ts and measured on real rows.
 */
import type { CultivarDeps } from './store.js';

/** One job one app marked: the app, the job's name and the app's own sentence for it. */
export interface JobRow { app: string; job: string; what: string }

/** What lights one app's sign: the other app, the job's name, its sentence there and this app's. */
export interface SameJob { app: string; name: string; what: string; mine: string }

export interface SameThings {
  /** What lights each app's sign. */
  byApp: Map<string, SameJob[]>;
  /** Each pair once, for the operator. */
  pairs: Array<{ a: string; b: string; job: string; what_a: string; what_b: string }>;
}

const PAIRS_MAX = 50;
const SIGN_MATCHES_MAX = 5;
const ownerOf = (appRef: string): string => appRef.slice(0, appRef.indexOf('/'));
/** Two sentences are one text when they differ only in spaces and letter case. */
const oneText = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** Every job an app marked, from the dependency map. Cortex sources are not apps and are left out. */
export async function jobRows(deps: CultivarDeps): Promise<JobRow[]> {
  const edges = await deps.storage.listDependencyEdges({ toKind: 'job' });
  return edges.filter((e) => e.fromKind === 'app').map((e) => ({ app: e.fromRef, job: e.toName, what: e.toVersion ?? '' }));
}

/** One job other apps marked, as a search answers it: the name to reuse, a sentence and the apps. */
export interface MarkedJob { job: string; what: string; apps: string[] }

/**
 * The jobs a builder may name its own code after: the ones marked in apps the viewer can see that
 * stand together with the viewer's account (its own apps, and those of a closed organism it is in).
 * With words, only the jobs whose name or sentence fits them (search.ts scoreCard).
 */
export async function markedJobsFor(
  rows: JobRow[], viewer: string, canSee: (app: string) => boolean, together: (a: string, b: string) => Promise<boolean>,
  fits: (job: string, what: string) => boolean, limit = 20,
): Promise<MarkedJob[]> {
  const byJob = new Map<string, MarkedJob>();
  const owners = new Map<string, boolean>();
  for (const r of rows) {
    if (!canSee(r.app)) continue;
    const owner = ownerOf(r.app);
    if (!owners.has(owner)) owners.set(owner, owner === viewer || await together(viewer, owner));
    if (!owners.get(owner) || !fits(r.job, r.what)) continue;
    const cur = byJob.get(r.job) ?? { job: r.job, what: r.what, apps: [] };
    if (!cur.apps.includes(r.app)) cur.apps.push(r.app);
    byJob.set(r.job, cur);
  }
  return [...byJob.values()].sort((a, b) => b.apps.length - a.apps.length || a.job.localeCompare(b.job)).slice(0, limit);
}

/** The pairs among the rows. `together` is asked only for two apps that marked one job. */
export async function sameThings(rows: JobRow[], together: (a: string, b: string) => Promise<boolean>): Promise<SameThings> {
  const byJob = new Map<string, JobRow[]>();
  for (const r of rows) byJob.set(r.job, [...(byJob.get(r.job) ?? []), r]);
  const out: SameThings = { byApp: new Map(), pairs: [] };
  const add = (app: string, mine: JobRow, other: JobRow): void => {
    const cur = out.byApp.get(app) ?? [];
    if (cur.length < SIGN_MATCHES_MAX) cur.push({ app: other.app, name: other.job, what: other.what, mine: mine.what });
    out.byApp.set(app, cur);
  };
  for (const [job, list] of [...byJob].sort((x, y) => x[0].localeCompare(y[0]))) {
    const apps = [...list].sort((x, y) => x.app.localeCompare(y.app));
    for (let i = 0; i < apps.length; i++) {
      for (let j = i + 1; j < apps.length; j++) {
        const a = apps[i]!;
        const b = apps[j]!;
        if (a.app === b.app || oneText(a.what, b.what)) continue;
        if (!(await together(ownerOf(a.app), ownerOf(b.app)))) continue;
        add(a.app, a, b);
        add(b.app, b, a);
        if (out.pairs.length < PAIRS_MAX) out.pairs.push({ a: a.app, b: b.app, job, what_a: a.what, what_b: b.what });
      }
    }
  }
  return out;
}
