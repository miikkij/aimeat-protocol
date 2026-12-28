/**
 * @file src/services/live/public-workspace-hearing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Does a stream that follows a workspace's public share hear one change? The SSE
 *   transport (routes/sse.ts) asks this for a stream whose ticket names the workspace in
 *   `workspaces`, and for an event whose ChangeEvent.publishedKey names the published copy written or
 *   deleted. It hears it when the workspace's share is open to anyone with the link (no password, no
 *   sign-in) and opens that record or page now: the rule GET …/workspace/public/records and the public
 *   documents read apply (services/workspace/share.ts isDocPublicAt, the space's row read from the end
 *   of the key as services/place/record-key.ts spaceRowAt reads it).
 *
 *   WHY. A visitor's stream carried the public counters only, so a page open without an account (the
 *   Experience Center, any public catalogue built on workspace records) could not hear that its records
 *   changed, and kept showing the old text until a reload. The project rule is that live data arrives
 *   as an event, never by polling, and that a visitor the stream cannot reach gets a ticket for what
 *   that visitor may read (wish-experience-center-markdown-ilman-varavastausta-ja-avoin-sivu).
 *
 *   WHAT IT TELLS. The domain name `workspace:<organism>/<ws>` and its timing, only for a record the
 *   visitor can already read, and never for a draft, a version row, a meta record or a closed space,
 *   because publishedKey is set for a published copy alone (services/event-bus.ts). A record the
 *   classification reader would keep back from a visitor still makes the domain sound; the visitor's
 *   read that follows answers what it answered before.
 *
 *   COST. The organism, the share and the manifest are read once per workspace per HEARING_TTL_MS for the whole
 *   process, not per stream, so a burst of writes with many visitors open costs two reads: the
 *   streams that ask at the same moment wait for one read (services/cache.ts), and an entry that is
 *   not asked for goes away.
 * @structure hearsPublicWorkspaceChange(storage, config, organismId, ws, publishedKey) · HEARING_TTL_MS
 * @usage if (await hearsPublicWorkspaceChange(storage, config, evt.organismId, ws, evt.publishedKey)) queue(evt.domain);
 * @version-history
 *   2026-12-28 — The organism's owners are held, because it is kept from the public when all of them are closed
 *     (security review portion 85, B-2).
 *   2026-12-27 — A stream hears nothing of an organism kept from the public (consumer accounts phase 5).
 *   2026-12-22 — The kept copy is an entry of services/cache.ts. Streams that asked at one moment each
 *     read for themselves, and an entry was never removed (security review portion 32, F-0d4cbbc33f).
 *   v1.0.0 — 2026-12-11 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ResolvedShare } from '../../routes/organisms/share-types.js';
import { readShareMetaOf, shareIsOpen, isDocPublicAt } from '../workspace/share.js';
import { readWorkspaceMetaRecord } from '../place/meta-read.js';
import { spacePrefixesOf, spaceRowAt } from '../place/record-key.js';
import { organismWithheld } from '../place/withheld.js';
import type { OrganismRecord } from '../../storage/interface.js';
import { cached } from '../cache.js';

/** How long one workspace's share and manifest are trusted: a share closed is heard within this. */
export const HEARING_TTL_MS = 30_000;

type SpaceOf = { name: string; nsPrefix: string };
type Known = { organism: Pick<OrganismRecord, 'id' | 'owners' | 'creatorGhii'> | null; share: ResolvedShare; spaces: SpaceOf[]; prefixes: string[] };

/** The share and spaces of a followed workspace, kept HEARING_TTL_MS for every stream of this process. */
function readWorkspace(storage: Storage, config: AimeatConfig, organismId: string, ws: string): Promise<Known> {
  return cached(`live:public-workspace:${config.nodeId}:${organismId}/${ws}`, HEARING_TTL_MS, () => readFresh(storage, config, organismId, ws));
}

async function readFresh(storage: Storage, config: AimeatConfig, organismId: string, ws: string): Promise<Known> {
  const organism = await storage.getOrganism(organismId);
  const share = await readShareMetaOf(storage, config, organismId, ws);
  const manifest = (await readWorkspaceMetaRecord(storage, organismId, ws, 'meta.manifest', config.nodeId))?.value as
    { objectTypes?: Array<Record<string, unknown>> } | undefined;
  const objectTypes = manifest?.objectTypes ?? [];
  const root = `organism.${organismId}.w.${ws}`;
  const spaces: SpaceOf[] = [];
  for (const ot of objectTypes) {
    if (typeof ot.name === 'string' && typeof ot.namespace === 'string') spaces.push({ name: ot.name, nsPrefix: `${root}.${ot.namespace}.` });
  }
  return { organism, share, spaces, prefixes: spacePrefixesOf(root, objectTypes) };
}

/**
 * True when a stream following `organismId/ws`'s public share hears the change that wrote or deleted
 * the published copy at `publishedKey`. False for a key outside that workspace, a share that is not
 * open to anyone, a space or record the share does not open, and a key that is not a published copy.
 */
export async function hearsPublicWorkspaceChange(
  storage: Storage, config: AimeatConfig, organismId: string, ws: string, publishedKey: string,
): Promise<boolean> {
  if (!publishedKey.startsWith(`organism.${organismId}.w.${ws}.`)) return false;
  const w = await readWorkspace(storage, config, organismId, ws);
  // Asked of the state in memory at every change, so an account that is closed or opened counts at once.
  if (!w.organism || organismWithheld(w.organism)) return false;
  if (!shareIsOpen(w.share)) return false;
  for (const s of w.spaces) {
    const row = spaceRowAt(publishedKey, s.nsPrefix, w.prefixes);
    if (row) return row.copy === 'latest' && isDocPublicAt(w.share, s.name, row.id);
  }
  return false;
}
