/**
 * @file src/services/app/lineage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Fork lineage for a published app — the data behind the catalog's
 *   "forks" list and lineage view. Descendants are walked from the append-only
 *   app_forks event log (so the chain survives a child being parked or deleted),
 *   ancestry from each app's manifest.forkedFrom. Every node carries a LIVE status
 *   (public / parked / hidden / deleted) resolved against the apps table. A pure
 *   projection of current state — never persisted. Mirrors the structure-graph.ts
 *   nodes/edges shape so a client can render it as a tree/Mermaid diagram.
 *
 *   WHO READS THEM. The forks list and the lineage answer only a caller the app's own read admits
 *   (services/app/read-gate.ts appReadRefusal): an app the operator hid answers as a missing one, an
 *   app that needs a sign-in answers 401 or 403. GET .../forks, GET .../lineage and the MCP action
 *   lineage call appForksView and appLineageView, so the two surfaces answer alike.
 *
 *   BOUNDED. One request reads at most FORKS_MAX fork events per app and LINEAGE_MAX_NODES nodes;
 *   the fork events are an append-only log that grows with every fork ever made, deleted ones too.
 * @structure
 *   - resolveAppStatus() — one app's live status from the apps table
 *   - collectAppLineage() — ancestry (forkedFrom up) + descendants (app_forks down)
 *   - appForksView() · appLineageView() — the gated, bounded answers of the routes and the MCP action
 * @usage
 *   import { collectAppLineage, resolveAppStatus } from './lineage.js';
 *   const out = await appLineageView(storage, config, owner, filename, reader);
 * @version-history
 *   2026-12-16 — appForksView and appLineageView: the app read's gates for the forks list and the
 *     lineage (REST and the MCP action), and a bound on the fork events one request reads; the lineage
 *     walk listed every child of a node however many (security review portion 22, C1, F-8436852617,
 *     F-858d178ddc).
 *   v1.0.0 — 2026-07-07 — Initial: fork lineage collector (Phase 2 fork stats/lineage).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { appReadRefusal, type AppReader } from './read-gate.js';

export type AppStatus = 'public' | 'parked' | 'hidden' | 'deleted';

export interface LineageNode {
  id: string;                 // `${owner}/${filename}`
  owner: string;
  filename: string;
  status: AppStatus;
  forkedAt: string | null;    // when this node was forked from its parent (descendants only)
  relation: 'self' | 'ancestor' | 'descendant';
}
export interface LineageEdge { from: string; to: string }   // parent id → child id

export interface AppLineage {
  self: string;               // id of the queried app
  nodes: LineageNode[];
  edges: LineageEdge[];
  descendantCount: number;    // total distinct forks below this app (whole subtree)
  directForkCount: number;    // immediate children only
}

const idOf = (owner: string, filename: string) => `${owner}/${filename}`;

/** Live status of an app record (already loaded). */
export function appRecordStatus(app: AppRecord): AppStatus {
  if (app.operatorHidden) return 'hidden';
  if (app.parked) return 'parked';
  return 'public';
}

/** Live status of an app by owner/filename; 'deleted' when no record exists. */
export async function resolveAppStatus(storage: Storage, owner: string, filename: string): Promise<AppStatus> {
  const app = await storage.getAppByOwnerName(owner, filename);
  return app ? appRecordStatus(app) : 'deleted';
}

// Bound the traversal so a pathological chain can never make one request expensive.
const MAX_NODES = 250;
/** The most nodes one lineage answer carries. */
export const LINEAGE_MAX_NODES = MAX_NODES;
/** The most forks GET .../forks lists; `count` is still the whole number. */
export const FORKS_MAX = MAX_NODES;

/**
 * Build the full cross-owner fork lineage for an app. Returns null if the app does
 * not exist. Descendants come from app_forks (independent of whether the child app
 * still exists); ancestry follows manifest.forkedFrom until the root or a deleted
 * ancestor (whose forkedFrom can no longer be read).
 */
export async function collectAppLineage(storage: Storage, owner: string, filename: string): Promise<AppLineage | null> {
  const app = await storage.getAppByOwnerName(owner, filename);
  if (!app) return null;
  return lineageOf(storage, app);
}

/** The lineage of an app already read. */
async function lineageOf(storage: Storage, app: AppRecord): Promise<AppLineage> {
  const filename = app.filename;
  const selfId = idOf(app.ownerName, filename);
  const nodes = new Map<string, LineageNode>();
  const edges: LineageEdge[] = [];
  const seenEdge = new Set<string>();
  const addEdge = (from: string, to: string) => {
    const k = `${from}->${to}`;
    if (!seenEdge.has(k)) { seenEdge.add(k); edges.push({ from, to }); }
  };

  nodes.set(selfId, { id: selfId, owner: app.ownerName, filename, status: appRecordStatus(app), forkedAt: null, relation: 'self' });

  // ── Ancestry: follow manifest.forkedFrom upward ──
  let cur: AppRecord | null = app;
  let curId = selfId;
  let guard = 0;
  while (cur && cur.manifest.forkedFrom && guard++ < MAX_NODES && nodes.size < MAX_NODES) {
    const p = cur.manifest.forkedFrom;
    const pid = idOf(p.owner, p.filename);
    addEdge(pid, curId);
    const parentApp = await storage.getAppByOwnerName(p.owner, p.filename);
    if (!nodes.has(pid)) {
      nodes.set(pid, {
        id: pid, owner: p.owner, filename: p.filename,
        status: parentApp ? appRecordStatus(parentApp) : 'deleted',
        forkedAt: null, relation: 'ancestor',
      });
    }
    if (!parentApp) break;   // ancestor deleted → its forkedFrom is unreadable, stop
    cur = parentApp; curId = pid;
  }

  // ── Descendants: BFS over the app_forks event log (survives deletions) ──
  let directForkCount = 0;
  let descendantCount = 0;
  const queue: { ownerGaii: string; filename: string; id: string; depth: number }[] = [
    { ownerGaii: app.ownerGaii, filename, id: selfId, depth: 0 },
  ];
  let processed = 0;
  while (queue.length && nodes.size < MAX_NODES && processed++ < MAX_NODES) {
    const node = queue.shift()!;
    // Each child adds at most one node, so no more children are read than nodes can still be added.
    const room = MAX_NODES - nodes.size;
    const children = await storage.listAppForks(node.ownerGaii, node.filename, room);
    if (node.depth === 0) {
      directForkCount = children.length < room ? children.length : await storage.countAppForks(node.ownerGaii, node.filename);
    }
    for (const f of children) {
      const cid = idOf(f.childOwnerName, f.childFilename);
      addEdge(node.id, cid);
      if (!nodes.has(cid)) {
        descendantCount++;
        nodes.set(cid, {
          id: cid, owner: f.childOwnerName, filename: f.childFilename,
          status: await resolveAppStatus(storage, f.childOwnerName, f.childFilename),
          forkedAt: f.forkedAt, relation: 'descendant',
        });
        queue.push({ ownerGaii: f.childOwnerGaii, filename: f.childFilename, id: cid, depth: node.depth + 1 });
      }
    }
  }

  return { self: selfId, nodes: Array.from(nodes.values()), edges, descendantCount, directForkCount };
}

/** A refusal the caller renders: the envelope on REST, `CODE: message` on MCP. */
export interface LineageRefusal { ok: false; status: number; code: string; message: string }

/** One direct fork as GET .../forks lists it. */
export interface AppForkView {
  owner: string;
  filename: string;
  forked_at: string;
  forked_by: string;
  status: AppStatus;
  download_url: string;
}

/**
 * The app the two views describe, after the app read's own gates for this caller (a hidden app is the
 * missing app's 404, an app that needs a sign-in 401 or 403). `owner` is the raw owner segment.
 */
async function gatedApp(
  storage: Storage, config: AimeatConfig, owner: string, filename: string, reader: (appOwnerName: string) => AppReader,
): Promise<{ ok: true; app: AppRecord } | LineageRefusal> {
  const ownerName = localAccountName(owner);
  const notFound = `App "${filename}" not found for owner "${ownerName}"`;
  const app = await storage.getAppByOwnerName(ownerName, filename);
  if (!app) return { ok: false, status: 404, code: 'NOT_FOUND', message: notFound };
  // The latest row decides, as it does for the app read and the version list.
  const refusal = await appReadRefusal(storage, config, app, app, reader(app.ownerName), notFound);
  return refusal ? { ok: false, ...refusal } : { ok: true, app };
}

/**
 * GET /v1/apps/:owner/:filename/forks: the app's direct forks, newest first, each with its live
 * status. At most FORKS_MAX are listed; `count` is every fork ever recorded, and `truncated` says
 * whether the list stops short of it.
 */
export async function appForksView(
  storage: Storage, config: AimeatConfig, owner: string, filename: string, reader: (appOwnerName: string) => AppReader,
): Promise<{ ok: true; data: { owner: string; filename: string; count: number; truncated: boolean; forks: AppForkView[] } } | LineageRefusal> {
  const gated = await gatedApp(storage, config, owner, filename, reader);
  if (!gated.ok) return gated;
  const { app } = gated;
  const events = await storage.listAppForks(app.ownerGaii, filename, FORKS_MAX);
  const count = events.length < FORKS_MAX ? events.length : await storage.countAppForks(app.ownerGaii, filename);
  const forks = await Promise.all(events.map(async (f) => ({
    owner: f.childOwnerName,
    filename: f.childFilename,
    forked_at: f.forkedAt,
    forked_by: f.forkedByGaii,
    status: await resolveAppStatus(storage, f.childOwnerName, f.childFilename),
    download_url: `/v1/apps/${encodeURIComponent(f.childOwnerName)}/${encodeURIComponent(f.childFilename)}`,
  })));
  return { ok: true, data: { owner: app.ownerName, filename, count, truncated: count > forks.length, forks } };
}

/** GET /v1/apps/:owner/:filename/lineage and aimeat_app_manage action lineage: the app's fork tree. */
export async function appLineageView(
  storage: Storage, config: AimeatConfig, owner: string, filename: string, reader: (appOwnerName: string) => AppReader,
): Promise<{ ok: true; data: AppLineage } | LineageRefusal> {
  const gated = await gatedApp(storage, config, owner, filename, reader);
  if (!gated.ok) return gated;
  return { ok: true, data: await lineageOf(storage, gated.app) };
}
