/**
 * @file src/services/cultivar/overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two views over many apps and many parts: the harvest queue (the apps whose sign
 *   is on) and, for the node's operator, the health of the registry.
 *
 *   THE HARVEST QUEUE for a person is their own apps; for the operator it is every app on the
 *   node. An app is on it when its sign is anything but "growing" (sign.ts).
 *
 *   THE HEALTH VIEW answers three questions an operator has: which parts exist and do their
 *   promises hold (with how many apps hold each and on which versions); which apps wait for a
 *   reading; and which apps hold a version older than one marked urgent.
 *
 *   A list over every app reads the usage rollup once and the removals record once, and asks an
 *   app's owner's word only for the apps whose use is steady, so the cost grows with the apps in
 *   steady use and not with every app on the node.
 * @structure harvestQueue · registryHealth · QUEUE_APPS_MAX
 * @usage
 *   const out = await registryHealth({ storage, config }, caller);
 * @version-history
 *   2026-12-26 — A part offered to the whole node says in the health view which version the operator approved
 *     and how many newer ones wait for the operator to offer it again (`approved`; security review U5,
 *     decision 10, F-12e6e2e242).
 *   2026-12-26 — The caller's own queue names a part behind an urgent version only when the caller may
 *     read that part (canRead, as copies.ts reads it): an app's marks with a guessed name told its owner
 *     of a private part and its urgent reason (security review portion 71, F-9b64898ceb).
 *   v2.1.0 — 2026-12-04 — Each part's row lists the apps that use it (`used_by`, users.ts).
 *   v2.0.0 — 2026-12-04 — No pairs: the developer ruled the pair mechanism useless, so `same_job`
 *     and the same-job sign are gone. `unjudged` is gone with cannotJudge.
 *   v1.2.0 — 2026-12-04 — The pairs come from the `cultivar:wrote` marks (same-thing.ts), each pair
 *     with its job and both apps' sentences; `in_many_apps` is gone with the Design Book source.
 *   v1.1.0 — 2026-12-04 — The health view lists the things three or more apps wrote
 *     (`in_many_apps`), which light no sign, and the signs and the pairs come from one pass
 *     (same-thing.ts).
 *   v1.0.2 — 2026-12-04 — The operator's two lists read every app on the node (adminView): an
 *     unlisted or operator-hidden app was left out of the node's queue.
 *   v1.0.1 — 2026-12-04 — The health view says for each part whether it has promises
 *     (`has_promises`), so a page tells a part with no tests from one whose run did not happen.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import type { CallerContext } from '../caller-context.js';
import { localAccountName } from '../../utils/gaii.js';
import { queryUsageRollupLive, dayNDaysAgo } from '../usage/usage-read.js';
import { DesignBookReasons } from '../design-book-record/reasons.js';
import { summarise } from './internal/promise-run.js';
import { actorOf, canRead, refuse, recommendedVersion, versionStanding, type Actor, type Outcome, type Refusal } from './service.js';
import { removalOfLive, removalStillShown, signFrom, usedIn, SIGN_RULES, type AppSign } from './internal/sign.js';
import { usersOf } from './internal/users.js';
import { currentRun, listParts, newestOf, stageOf, type CultivarDeps, type CultivarPart } from './internal/store.js';

/** How many apps one queue reads. A node past this lists its newest. */
export const QUEUE_APPS_MAX = 5000;
/** For how many apps one list reads two versions to see whether a large part left. */
const REMOVAL_READS_MAX = 40;

const isRefusal = (v: unknown): v is Refusal => !!v && typeof v === 'object' && (v as Refusal).ok === false;

interface QueueRow { app: string; version: number; sign: AppSign }

/** The signs of many apps, with one read of each shared record. */
async function signsOf(deps: CultivarDeps, apps: Array<{ ownerName: string; ownerGaii: string; filename: string; versionNumber: number; createdAt?: string }>, ownOnly: boolean): Promise<QueueRow[]> {
  const days = SIGN_RULES.weeks * 7;
  const byApp = new Map<string, Array<{ bucket: string; calls: number }>>();
  if (ownOnly) {
    for (const a of apps) {
      const ref = `${a.ownerName}/${a.filename}`;
      const rows = await queryUsageRollupLive(deps.storage, { cut: 'call.app', grain: 'day', from: dayNDaysAgo(days - 1), to: dayNDaysAgo(0), appId: ref, limit: 5000 }, 'call');
      byApp.set(ref, rows.map((r) => ({ bucket: r.bucket, calls: r.calls })));
    }
  } else {
    // Every app's rows in one read. The caller is the operator: registryHealth and harvestQueue decide that.
    const rows = await queryUsageRollupLive(deps.storage, { cut: 'call.app', grain: 'day', from: dayNDaysAgo(days - 1), to: dayNDaysAgo(0), limit: 200_000 }, 'call');
    for (const r of rows) {
      if (!r.appId) continue;
      const list = byApp.get(r.appId) ?? [];
      list.push({ bucket: r.bucket, calls: r.calls });
      byApp.set(r.appId, list);
    }
  }
  const reasons = new DesignBookReasons(deps.storage, deps.config);
  const out: QueueRow[] = [];
  let removalReads = 0;
  for (const a of apps) {
    const ref = `${a.ownerName}/${a.filename}`;
    const used = usedIn(byApp.get(ref) ?? []);
    // Two versions are read only for an app used lately whose live version is new, and for at most
    // REMOVAL_READS_MAX apps in one list: the rest show a removal on the app's own page.
    let removed: Awaited<ReturnType<typeof removalOfLive>>;
    if (used.lately && removalStillShown(a) && removalReads < REMOVAL_READS_MAX) {
      removalReads++;
      removed = await removalOfLive(deps, a);
    }
    let kept = false;
    let ageDays = 0;
    // The owner's word and the app's age are read only where they can change the answer.
    if (!removed && used.weeks >= SIGN_RULES.weeksUsed) {
      kept = (await reasons.keptState(a.ownerGaii, a.filename)).kept;
      const sizes = kept ? await deps.storage.listAppVersionSizes(a.ownerGaii, a.filename) : [];
      const first = sizes[sizes.length - 1]?.createdAt;
      ageDays = first ? Math.floor((Date.now() - Date.parse(first)) / 86_400_000) : 0;
    }
    const sign = signFrom(ref, { used, kept, ageDays, ...(removed ? { removed } : {}) });
    if (sign.state !== 'growing') out.push({ app: ref, version: a.versionNumber, sign });
  }
  const rank = { 'part-leaving': 0, settled: 1, growing: 2 } as const;
  return out.sort((x, y) => rank[x.sign.state] - rank[y.sign.state] || x.app.localeCompare(y.app));
}

/** The apps holding a version older than one marked urgent, among the given parts; with `reader`, the parts it may read. */
async function behindUrgent(deps: CultivarDeps, parts: CultivarPart[], onlyOwner?: string, reader?: Actor): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const part of parts) {
    const urgent = part.versions.filter((v) => v.urgent && versionStanding(part, v) !== 'failed');
    if (!urgent.length) continue;
    if (reader && !(await canRead(deps, part, reader))) continue;
    const newestUrgent = urgent[urgent.length - 1]!;
    for (const e of await deps.storage.listDependencyEdges({ toKind: 'part', toName: part.name })) {
      if (onlyOwner && !e.fromRef.startsWith(`${onlyOwner}/`)) continue;
      const held = part.versions.find((v) => v.hash === e.toVersion);
      if (held && held.label >= newestUrgent.label) continue;
      out.push({
        app: e.fromRef, part: part.name, holds: held ? { version: held.label, hash: held.hash } : { version: null, hash: e.toVersion },
        urgent: { version: newestUrgent.label, hash: newestUrgent.hash, why: newestUrgent.urgent },
        copy: e.via === 'copy' ? 'as-taken' : e.via === 'copy-changed' ? 'changed' : 'changed-without-reason',
      });
    }
  }
  return out;
}

/**
 * The harvest queue: the caller's own apps whose sign is on, and their copies that are behind a
 * version marked urgent. With `node` true and the operator asking, every app on the node.
 */
export async function harvestQueue(deps: CultivarDeps, c: CallerContext, opts: { node?: boolean } = {}): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  if (opts.node && !actor.operator) return refuse(403, 'OPERATOR_ONLY', 'The queue of every app on the node is the operator\'s. Leave `node` out for your own apps.');
  const account = localAccountName(actor.ownerGhii);
  // The operator's list is every app on the node, unlisted and hidden ones too (adminView).
  const { apps } = await deps.storage.listApps(opts.node
    ? { limit: QUEUE_APPS_MAX, offset: 0, adminView: true }
    : { ownerGaii: actor.ownerGhii, viewerGhii: actor.ownerGhii, limit: QUEUE_APPS_MAX, offset: 0 });
  const queue = await signsOf(deps, apps, !opts.node);
  const behind = await behindUrgent(deps, await listParts(deps), opts.node ? undefined : account, opts.node ? undefined : actor);
  return {
    ok: true,
    data: {
      scope: opts.node ? 'node' : 'own', apps_read: apps.length, queue, behind_urgent: behind,
      note: queue.length
        ? 'Each app here has a reason for a harvest reading; its sign says which. The reading is skill aimeat-cultivar.'
        : 'No app is waiting for a harvest reading. An app comes here when it settled in use and its owner said it turned out well, or when a large part leaves it.',
    },
  };
}

/** For a part offered to the whole node: the version the operator approved, and how many newer ones another account does not get by default. */
function approvedOf(part: CultivarPart): { version: number; hash: string; newer: number } | null {
  if (part.reach !== 'node' || part.status !== 'offered' || !part.approved) return null;
  const v = part.versions.find((x) => x.hash === part.approved);
  return v ? { version: v.label, hash: v.hash, newer: part.versions.filter((x) => x.label > v.label).length } : null;
}

/** The registry's health, for the node's operator: the parts, the queue and the apps behind. */
export async function registryHealth(deps: CultivarDeps, c: CallerContext): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  if (!actor.operator) return refuse(403, 'OPERATOR_ONLY', 'The health of the whole registry is the node operator\'s view. aimeat_cultivar_search lists the parts you can read.');
  const all = await listParts(deps);
  const parts: Array<Record<string, unknown>> = [];
  for (const part of all) {
    const edges = await deps.storage.listDependencyEdges({ toKind: 'part', toName: part.name });
    const newest = newestOf(part);
    const run = newest ? currentRun(part, newest.hash) : undefined;
    const own = newest ? summarise(run, newest.label) : null;
    const inUse = part.versions.map((v) => ({ version: v.label, hash: v.hash, apps: edges.filter((e) => e.toVersion === v.hash).length })).filter((v) => v.apps > 0);
    const unknown = edges.filter((e) => !part.versions.some((v) => v.hash === e.toVersion)).length;
    const take = recommendedVersion(part);
    const approved = approvedOf(part);
    parts.push({
      name: part.name, job: part.job, use: part.use, reach: part.reach, ...(part.organism ? { organism: part.organism } : {}),
      status: part.status, stage: stageOf(part), offered_by: part.offered_by,
      versions: part.versions.length,
      ...(take ? { take: { version: take.label, hash: take.hash } } : {}),
      ...(approved ? { approved } : {}),
      has_promises: !!part.promises_hash,
      promises: own ? { passed: own.passed, of: own.of, failed: own.failed } : null,
      ...(run && !run.ran ? { not_run: run.reason } : {}),
      ...(!part.promises_hash ? { not_run: 'This part has no promises.' } : {}),
      held_by: { apps: edges.length, changed_with_a_reason: edges.filter((e) => e.via === 'copy-changed').length, changed_without_a_reason: edges.filter((e) => e.via === 'copy-unexplained').length },
      versions_in_use: inUse,
      used_by: await usersOf(deps, part, actor),
      ...(unknown ? { apps_on_a_version_not_held_here: unknown } : {}),
      urgent: part.versions.filter((v) => v.urgent).map((v) => ({ version: v.label, why: v.urgent })),
      updated_at: part.updated_at,
    });
  }
  const { apps } = await deps.storage.listApps({ limit: QUEUE_APPS_MAX, offset: 0, adminView: true });
  const [queue, behind] = await Promise.all([signsOf(deps, apps, false), behindUrgent(deps, all)]);
  return {
    ok: true,
    data: {
      parts,
      waiting_for_the_operator: all.filter((p) => p.status === 'proposed' && p.reach === 'node').map((p) => p.name),
      apps_read: apps.length, queue, behind_urgent: behind,
    },
  };
}
