/**
 * @file src/services/cultivar/internal/users.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who uses a Cultivar part: the apps that hold a copy of it.
 *
 *   Read from the dependency map: one 'part' edge per app that holds a copy, with the version the
 *   copy was taken from and where the copy stands (as taken, changed with a reason, changed without
 *   one). A reader is told how many apps hold the part, but an app is NAMED only when the reader may
 *   see it: their own apps, and the apps the app list shows them. Somebody else's unlisted or hidden
 *   app is counted, never named, which is the rule the dependency map's own lists follow
 *   (dependency-map.ts visibleAppRefs). The node's operator sees every app by name.
 *
 *   This file imports nothing from service.ts, so the card (service.ts), the person's list
 *   (mine.ts) and the operator's rows (overview.ts) can all call it.
 * @structure usersOf · PartUser · PartUsers · PartReader
 * @usage const used = await usersOf(deps, part, { ownerGhii, operator });
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial (wish-cultivar-oman-osan-jakaminen-omat-jaetut-osat-ja-kuka-niit-k).
 */
import { localAccountName } from '../../../utils/gaii.js';
import { visibleAppRefs } from '../../dependency-map.js';
import type { CultivarDeps, CultivarPart } from './store.js';

/** One app that holds a copy of a part. */
export interface PartUser {
  app: string;
  /** The version the copy was taken from, or null for a version this node does not hold. */
  version: number | null;
  hash: string;
  state: 'as-taken' | 'changed' | 'changed-without-reason';
}

/** Who uses a part: the apps the reader may see by name, and how many more there are. */
export interface PartUsers { apps: PartUser[]; others: number }

/** Who reads it: their account, and whether they run the node. */
export interface PartReader { ownerGhii: string; operator: boolean }

const STATE = { copy: 'as-taken', 'copy-changed': 'changed', 'copy-unexplained': 'changed-without-reason' } as const;

/**
 * The apps that hold a copy of the part. `visible` is the reader's set of app refs it may see by
 * name; pass it when one reader asks about many parts, so it is read once.
 */
export async function usersOf(deps: CultivarDeps, part: CultivarPart, reader: PartReader, visible?: Set<string>): Promise<PartUsers> {
  const edges = await deps.storage.listDependencyEdges({ toKind: 'part', toName: part.name });
  const account = localAccountName(reader.ownerGhii);
  const seen = reader.operator ? null : (visible ?? (await visibleAppRefs(deps.storage, reader.ownerGhii)).visible);
  const apps: PartUser[] = [];
  let others = 0;
  for (const e of edges) {
    if (e.fromKind !== 'app') continue;
    const own = e.fromRef.slice(0, e.fromRef.indexOf('/')) === account;
    if (seen && !own && !seen.has(e.fromRef)) { others++; continue; }
    const v = part.versions.find((x) => x.hash === e.toVersion);
    apps.push({ app: e.fromRef, version: v ? v.label : null, hash: e.toVersion ?? '', state: STATE[e.via as keyof typeof STATE] ?? 'as-taken' });
  }
  apps.sort((a, b) => a.app.localeCompare(b.app));
  return { apps, others };
}
