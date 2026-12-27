/**
 * @file src/services/federation/peer-actions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The copies of a peer's actions this node holds: how they are told apart from this node's
 *   own, how a catalogue sync is stored, and how they go. A copy carries the tag `federated:<node>`, and
 *   `expiring:<node>` while the peer is in its de-peering grace.
 *
 *   WHO SENT IT IS NEVER THE SENDER'S WORD. The tag names the node whose signature was verified, and a
 *   peer's own tags with those prefixes are left out, so no action is listed as another node's.
 *
 *   HOW A WITHDRAWN ACTION GOES. A sync without `since_timestamp` is the peer's whole catalogue, so a
 *   copy that is not in it is deleted. The scheduled syncs are incremental and say nothing of a
 *   withdrawal, so once a day this node answers `resync_required`, and a sender of this version sends
 *   its whole catalogue next time (sync-scheduler.ts). An older sender does so when it restarts.
 *
 *   A COPY LIVES AS LONG AS ITS PEER SYNCS. An action that did not change is in no incremental sync, so
 *   each sync renews the copies that are half way to STALE_ACTION_DAYS. What the hourly sweep takes are
 *   the copies of a peer that stopped sharing or stopped answering.
 * @structure isPeerAction · peerActionSource · readPeerAction · storePeerCatalogue ·
 *   forgetCatalogueSync · expirePeerActions · removePeerActions · sweepPeerActions
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved out of routes/federation-sync/catalogue-trust.ts with the shape check,
 *     the maximum per peer and the three ways a copy goes (security review portion 48).
 */
import type { AimeatConfig } from '../../config.js';
import type { ActionRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { actionPricingFromPeer } from '../catalogue/action-pacing.js';
import { onePeerAtATime } from './peer-store-turn.js';

const FEDERATED = 'federated:';
const EXPIRING = 'expiring:';

/** What one action of a peer may hold. The local publish limits (models/schemas.ts ActionPublishSchema)
 *  with room above them, because a cortex and an older node store actions that schema never read. */
const LIMITS = { id: 256, provider: 512, name: 512, description: 20_000, category: 200, tags: 60, tag: 200, wholeKb: 256 } as const;

/** How often a peer is asked for its whole catalogue, and how long a copy nobody renewed is kept. */
const FULL_SYNC_EVERY_MS = 24 * 3_600_000;
export const STALE_ACTION_DAYS = 30;

const isMark = (tag: string): boolean => tag.startsWith(FEDERATED) || tag.startsWith(EXPIRING);

/** Whether this action is a copy of another node's, which this node lists and never sends on as its own. */
export function isPeerAction(action: Pick<ActionRecord, 'tags'>): boolean {
  return (action.tags ?? []).some(isMark);
}

/** The node a copy came from, or null for this node's own action. */
export function peerActionSource(action: Pick<ActionRecord, 'tags'>): string | null {
  const mark = (action.tags ?? []).find(isMark);
  return mark ? mark.slice(mark.indexOf(':') + 1) : null;
}

const heldFrom = (nodeId: string) => (a: ActionRecord): boolean => a.tags.includes(`${FEDERATED}${nodeId}`) || a.tags.includes(`${EXPIRING}${nodeId}`);
const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** An action a sync did not store, named with the reason, as the answer's `rejected` lists it. */
export interface RejectedAction { id: string; provider_gaii: string; reason: string }

/** One action as the peer `sourceNode` sent it, as this node stores it, or why it does not. */
export function readPeerAction(sourceNode: string, raw: unknown, now: string): { action: ActionRecord } | { rejected: RejectedAction } {
  const a = plainObject(raw) ? raw : {};
  const short = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 200) : '');
  const refuse = (reason: string) => ({ rejected: { id: short(a.id), provider_gaii: short(a.provider_gaii), reason } });

  if (!text(a.id, LIMITS.id) || !text(a.provider_gaii, LIMITS.provider) || !text(a.display_name, LIMITS.name)) {
    return refuse('An action has an id, a provider_gaii and a display_name, each as text of an ordinary length.');
  }
  // A peer speaks for its own providers only: the signature proves which node sent the catalogue, not
  // who provides each action (audit 2026-11 M130).
  if (parseGaiiLoose(a.provider_gaii).node !== sourceNode) {
    return refuse(`The provider ${short(a.provider_gaii)} is not on ${sourceNode}, the node that signed this catalogue. A node lists only its own providers' actions.`);
  }
  const description = a.description ?? '';
  if (typeof description !== 'string' || description.length > LIMITS.description) return refuse(`The description is text of at most ${LIMITS.description} characters.`);
  if (a.category !== undefined && a.category !== null && !(typeof a.category === 'string' && a.category.length <= LIMITS.category)) return refuse('The category is a short text.');
  const tags = a.tags ?? [];
  if (!Array.isArray(tags) || tags.length > LIMITS.tags || tags.some(t => typeof t !== 'string' || t.length > LIMITS.tag)) {
    return refuse(`The tags are a list of at most ${LIMITS.tags} short texts.`);
  }
  for (const schema of [a.input_schema, a.output_schema]) {
    if (schema !== undefined && schema !== null && !plainObject(schema)) return refuse('The input and output schemas are objects.');
  }
  if (Buffer.byteLength(JSON.stringify(a), 'utf8') > LIMITS.wholeKb * 1024) return refuse(`One action is at most ${LIMITS.wholeKb} kB with its schemas.`);

  const created = typeof a.created_at === 'string' ? Date.parse(a.created_at) : NaN;
  return {
    action: {
      id: `${sourceNode}:${a.id}`,
      providerGaii: a.provider_gaii,
      displayName: `[${sourceNode}] ${a.display_name}`,
      description,
      category: (a.category as string | null | undefined) ?? undefined,
      inputSchema: (a.input_schema as Record<string, unknown> | null | undefined) ?? {},
      outputSchema: (a.output_schema as Record<string, unknown> | null | undefined) ?? {},
      // The pacing amount per use: toll_morsels from a 4.x peer, base_morsels from a 3.x peer. A
      // morsel is pacing, not a price.
      pricing: actionPricingFromPeer(a.pricing),
      // The peer's own `federated:` and `expiring:` tags are left out: the first such tag is what the
      // listings name as the source, and `federate:` is this node's owners' word for sending on.
      tags: [...(tags as string[]).filter(t => !isMark(t) && !t.startsWith('federate:')), `${FEDERATED}${sourceNode}`],
      semantic: plainObject(a.semantic) ? a.semantic as ActionRecord['semantic'] : undefined,
      createdAt: Number.isNaN(created) ? now : new Date(created).toISOString(),
      updatedAt: now,
    },
  };
}

/** Per process: when each peer last sent its whole catalogue here. After a restart, and in each process
 *  of a node that runs several, a peer is asked for it once more, which costs one full sync. */
// process-local: a second process asks the peer for one more full catalogue; nothing is stored wrong.
const lastFullSync = new Map<string, number>();
const syncKey = (config: Pick<AimeatConfig, 'nodeId'>, sourceNode: string): string => `${config.nodeId} ${sourceNode}`;

export interface StoredCatalogue {
  synced: number;
  updated: number;
  /** Copies this whole catalogue no longer names, deleted here. */
  removed: number;
  rejected: RejectedAction[];
  /** Whether the peer is asked to send its whole catalogue next time. */
  resyncRequired: boolean;
}

/**
 * Store the catalogue `sourceNode` signed. `full` is a sync that names no earlier one: the peer's whole
 * catalogue. A new action past federation.catalogue_max_per_peer is not stored and is named in
 * `rejected`; one already held is always renewed, so the limit never freezes what is here. Two syncs of one
 * peer are stored one after the other, or each would count the room without the other's (PeerStoreBusy).
 */
export function storePeerCatalogue(
  deps: { config: AimeatConfig; storage: Storage }, sourceNode: string, actions: readonly unknown[], full: boolean,
): Promise<StoredCatalogue> {
  return onePeerAtATime(deps.config, 'actions', sourceNode, () => storeCatalogue(deps, sourceNode, actions, full));
}

async function storeCatalogue(
  { config, storage }: { config: AimeatConfig; storage: Storage }, sourceNode: string, actions: readonly unknown[], full: boolean,
): Promise<StoredCatalogue> {
  const out: StoredCatalogue = { synced: 0, updated: 0, removed: 0, rejected: [], resyncRequired: false };
  const key = syncKey(config, sourceNode);
  if (full) lastFullSync.set(key, Date.now());
  else out.resyncRequired = Date.now() - (lastFullSync.get(key) ?? 0) >= FULL_SYNC_EVERY_MS;

  const address = (a: Pick<ActionRecord, 'id' | 'providerGaii'>): string => `${a.providerGaii}\u0000${a.id}`;
  const held = new Map((await storage.listActions()).filter(heldFrom(sourceNode)).map(a => [address(a), a]));
  const named = new Set<string>();
  const max = config.federationCatalogueMaxPerPeer;
  const now = new Date().toISOString();

  // What a whole catalogue no longer names goes first, so it takes no room from what replaced it.
  const read = actions.map(raw => readPeerAction(sourceNode, raw, now));
  for (const r of read) if ('action' in r) named.add(address(r.action));
  if (full) {
    for (const [at, a] of held) {
      if (named.has(at)) continue;
      if (await storage.deleteAction(a.id, a.providerGaii)) out.removed++;
      held.delete(at);
    }
  } else {
    // The peer syncs, so what it did not change still stands. A copy in its grace is left to run out.
    const renewBefore = Date.now() - STALE_ACTION_DAYS * 12 * 3_600_000;
    for (const [at, a] of held) {
      if (named.has(at) || !a.tags.includes(`${FEDERATED}${sourceNode}`) || Date.parse(a.updatedAt) >= renewBefore) continue;
      await storage.updateAction(a.id, a.providerGaii, { updatedAt: now });
    }
  }

  for (const r of read) {
    if ('rejected' in r) { out.rejected.push(r.rejected); continue; }
    const { action } = r;
    const at = address(action);
    if (held.has(at)) {
      await storage.updateAction(action.id, action.providerGaii, {
        displayName: action.displayName, description: action.description, category: action.category,
        inputSchema: action.inputSchema, outputSchema: action.outputSchema, pricing: action.pricing,
        tags: action.tags, updatedAt: now, ...(action.semantic ? { semantic: action.semantic } : {}),
      });
      out.updated++;
      continue;
    }
    if (max > 0 && held.size >= max) {
      out.rejected.push({ id: action.id.slice(sourceNode.length + 1), provider_gaii: action.providerGaii,
        reason: `This node keeps at most ${max} actions of one server, and it holds that many of ${sourceNode}. Its operator changes the limit in federation.catalogue_max_per_peer.` });
      continue;
    }
    try {
      held.set(at, await storage.createAction(action));
      out.synced++;
    } catch (err) {
      logger.warn('POST /v1/federation/catalogue-sync: skip if race condition', { error: String(err) });
    }
  }
  return out;
}

/** Asks `nodeId` for its whole catalogue at its next sync: its link here ended, so the copies are going. */
export function forgetCatalogueSync(config: Pick<AimeatConfig, 'nodeId'>, nodeId: string): void {
  lastFullSync.delete(syncKey(config, nodeId));
}

/** The grace begins: every copy of `nodeId`'s actions leaves the listings and runs out with it. Answers how many. */
export async function expirePeerActions(storage: Storage, nodeId: string): Promise<number> {
  const live = `${FEDERATED}${nodeId}`;
  let expired = 0;
  for (const a of (await storage.listActions()).filter(x => x.tags.includes(live))) {
    await storage.updateAction(a.id, a.providerGaii, {
      tags: [...a.tags.filter(t => t !== live), `${EXPIRING}${nodeId}`],
      // The grace is counted from here by the hourly sweep (sweepPeerActions).
      updatedAt: new Date().toISOString(),
    });
    expired++;
  }
  return expired;
}

/** Delete every copy of `nodeId`'s actions, in the grace or not. Answers how many went. */
export async function removePeerActions(storage: Storage, nodeId: string): Promise<number> {
  let removed = 0;
  for (const a of (await storage.listActions()).filter(heldFrom(nodeId))) {
    if (await storage.deleteAction(a.id, a.providerGaii)) removed++;
  }
  return removed;
}

/** The hourly sweep: copies whose de-peering grace ended, and copies nobody renewed for STALE_ACTION_DAYS. */
export async function sweepPeerActions(storage: Storage, graceCutoff: Date, now: Date = new Date()): Promise<number> {
  const staleCutoff = now.getTime() - STALE_ACTION_DAYS * 24 * 3_600_000;
  let removed = 0;
  for (const a of await storage.listActions()) {
    if (!isPeerAction(a)) continue;
    const at = new Date(a.updatedAt).getTime();
    const expiring = a.tags.some(t => t.startsWith(EXPIRING));
    if (at >= (expiring ? graceCutoff.getTime() : staleCutoff)) continue;
    if (await storage.deleteAction(a.id, a.providerGaii)) removed++;
  }
  return removed;
}
