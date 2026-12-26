/**
 * @file src/services/cultivar/mine.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's own Cultivar parts: who may take each one, its tests, its versions and
 *   who uses it. Who uses a part is users.ts: the apps that hold a copy, named only when the person
 *   may see them. The same answer serves the person's page (Settings & Controls, "My parts") and
 *   their AI (aimeat_cultivar_search with view "mine"); the card and the operator's rows read
 *   users.ts too.
 * @structure myParts
 * @usage const out = await myParts(deps, caller);
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial (wish-cultivar-oman-osan-jakaminen-omat-jaetut-osat-ja-kuka-niit-k).
 */
import type { CallerContext } from '../caller-context.js';
import { visibleAppRefs } from '../dependency-map.js';
import { summarise } from './internal/promise-run.js';
import { actorOf, recommendedVersion, type Outcome, type Refusal } from './service.js';
import { currentRun, listParts, newestOf, stageOf, type CultivarDeps } from './internal/store.js';
import { usersOf } from './internal/users.js';

const isRefusal = (v: unknown): v is Refusal => !!v && typeof v === 'object' && (v as Refusal).ok === false;

/** The parts the caller made, each with who may take it, its tests, its versions and who uses it. */
export async function myParts(deps: CultivarDeps, c: CallerContext): Promise<Outcome> {
  const actor = await actorOf(c);
  if (isRefusal(actor)) return actor;
  const mine = (await listParts(deps)).filter((p) => p.offered_by_owner === actor.ownerGhii);
  const { visible } = await visibleAppRefs(deps.storage, actor.ownerGhii);
  const parts: Array<Record<string, unknown>> = [];
  for (const part of mine) {
    const newest = newestOf(part);
    const run = newest ? currentRun(part, newest.hash) : undefined;
    const own = newest ? summarise(run, newest.label) : null;
    const take = recommendedVersion(part);
    parts.push({
      name: part.name, job: part.job, use: part.use,
      reach: part.reach, ...(part.organism ? { organism: part.organism } : {}),
      status: part.status, stage: stageOf(part),
      versions: part.versions.map((v) => ({ version: v.label, hash: v.hash, what: v.what, ...(v.urgent ? { urgent: v.urgent } : {}) })),
      ...(take ? { take: { version: take.label, hash: take.hash } } : {}),
      promises: own ? { passed: own.passed, of: own.of, failed: own.failed } : null,
      ...(run && !run.ran ? { not_run: run.reason } : {}),
      ...(!part.promises_hash ? { not_run: 'This part has no promises.' } : {}),
      ...(part.origin?.app ? { origin_app: part.origin.app } : {}),
      // The person is the reader: their own apps and the listed ones by name, the rest counted.
      used_by: await usersOf(deps, part, { ownerGhii: actor.ownerGhii, operator: false }, visible),
      updated_at: part.updated_at,
    });
  }
  parts.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return {
    ok: true,
    data: {
      parts, count: parts.length,
      note: parts.length
        ? 'reach says who may take a part: "own" is you alone, "organism" the members of one organism, "node" everyone on this server once the operator offers it. '
          + 'Change it with aimeat_cultivar_offer { part: { name, reach, organism? } }. used_by names the apps you may see; others counts the rest.'
        : 'You have made no part yet. A part is made from an app that has been in steady use, by the harvest reading (skill aimeat-cultivar).',
    },
  };
}
