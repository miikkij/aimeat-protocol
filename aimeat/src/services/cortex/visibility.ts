/**
 * @file src/services/cortex/visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A cortex library's visibility and the publish gate in front of it (plan
 *   doc-mvcn6c7e4e5q, V4). A public cortex is listed and readable by every account on the node
 *   (canSeeCortex, services/cortex/lifecycle.ts): its manifest, prompts, ontology and component map.
 *   It becomes public three ways: the manifest's own `metadata.visibility: public` on an install
 *   (POST /v1/cortex, aimeat_cortex_install, a cortex ZIP), the same on the create branch of the
 *   upsert (PUT /v1/cortex/:name, update:true, a ZIP under a new name), and POST
 *   /v1/cortex/:name/visibility. An agent without publish:public (an app grant too when the gate
 *   covers apps) gets the cortex at `private`, and the owner a request to approve.
 *
 *   setCortexVisibility() is the body of POST /v1/cortex/:name/visibility, moved here so an approved
 *   request runs the same write as the owner's own change.
 *
 *   THE BOARDS OF A CORTEX OPEN WITH IT where its visibility decides for its parts, posts included. The
 *   answer of the change and the publish request name each board that opens and the number of its posts, so
 *   nobody opens one unseen (Jouni, 2026-12-28).
 * @structure CortexGateAsk · cortexPublishAsk · fileCortexAsk · cortexAskedFields · setCortexVisibility
 * @usage
 *   const ask = cortexPublishAsk(deps, input.publishGate, undefined, ext.visibility);   // before the first write
 *   if (ask) ext.visibility = 'private';
 *   const asked = ask ? await fileCortexAsk(deps, input.publishGate, ask, record) : {};
 * @version-history
 *   2026-12-28 — setCortexVisibility answers the parts that stayed closed and the boards that opened, runs
 *     when no redeploy or activation does, and closes the public parts of a private cortex. The publish
 *     request names the boards (security review portion 87, C-1 and C-4).
 *   2026-12-26 — The parts move only where cortex.private_parts is on or the cortex carries the mark, and
 *     private on a private cortex without the mark closes them (Jouni, 2026-12-25).
 *   2026-12-25 — A change of visibility moves the seed data, prompts, ontologies, actions and boards the
 *     cortex's activation made (services/cortex/parts.ts).
 *   2026-12-22 — A change of visibility reaches the cortex's entry in the capability registry (security
 *     review portion 33, F-14d54b2334).
 *   2026-12-14 — The gate may be the answer a cortex ZIP's upload address carried (DoorGate): an app
 *     grant's address names the owner, and the PUT alone read it as the owner in person.
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4).
 */
import { isDeepStrictEqual } from 'node:util';
import type { AimeatConfig } from '../../config.js';
import type { Storage, CortexExtensionRecord } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import type { CapOptions } from '../classification/audience-cap.js';
import { cortexOneAtATime } from './one-at-a-time.js';
import { boardsThatOpen, moveCortexParts, visibilityDecidesParts, type CortexBoardOpened, type PartKeptClosed } from './parts.js';
import type { PublishAsk } from '../publish-requests/ask.js';
import {
  fileAskForDoor, doorPublishAsk, type DoorAsk, type DoorGate, type PublishNotAsked, type PublishRequestedBody,
} from '../publish-requests/door.js';

export type CortexGateAsk = Extract<PublishAsk, { kind: 'ask' | 'refused' }>;
type Ctx = { storage: Storage; config: AimeatConfig };

/**
 * Ask the gate when a cortex is to become public from `from` (nothing, on an install). Null: go ahead.
 * The gate is the door's caller, or the answer a ZIP upload's address carried (door.ts DoorGate).
 */
export function cortexPublishAsk(ctx: Ctx, gate: DoorGate | undefined, from: string | undefined, to: unknown): CortexGateAsk | null {
  if (!gate || !isRaiseToPublic(from, to)) return null;
  const ask = doorPublishAsk(ctx, gate);
  return ask.kind === 'allowed' ? null : ask;
}

/** File the request once the cortex exists at the level it kept. */
export async function fileCortexAsk(
  ctx: Ctx, gate: DoorGate | undefined, ask: CortexGateAsk | null,
  record: CortexExtensionRecord,
): Promise<DoorAsk> {
  if (!gate || ask?.kind !== 'ask' || record.visibility === 'public') return {};
  const boards = await boardsThatOpen(ctx, record);
  return fileAskForDoor(ctx, gate, ask.requester, {
    kind: 'cortex',
    // The manifest version: a kept version never takes other bytes, so new content is a new version.
    target: { name: record.name, version: record.version },
    title: `the cortex library ${record.name}`, name: record.name,
    change: { field: 'visibility', from: record.visibility, to: 'public' },
    ...(boards.length ? { opens: boards.map(b => ({ kind: 'board' as const, ...b })) } : {}),
  }, record.visibility);
}

/**
 * What an install answer adds for a filed request, the same on REST, MCP and the ZIP upload:
 * `publish_request`, and a PUBLISH_NOT_ASKED entry after the manifest's own warnings.
 */
export function cortexAskedFields(asked: DoorAsk | undefined, warnings: string[] | undefined): {
  warnings?: Array<string | PublishNotAsked>; publish_request?: PublishRequestedBody;
} {
  const all = [...(warnings ?? []), ...(asked?.warnings ?? [])];
  return {
    ...(warnings !== undefined || all.length ? { warnings: all } : {}),
    ...(asked?.publishRequest ? { publish_request: asked.publishRequest } : {}),
  };
}

/**
 * Set a cortex's visibility. The caller has already decided it may (the owner, or an operator). The
 * cortex's entry in the capability registry (`cortex:<name>`, services/capabilities/aggregator.ts) goes
 * with it at once: it carries the same description, exports and prompt text. A cortex that was public
 * already leaves the entry as it is, so an entry the owner hid on its own stays hidden.
 *
 * Where the visibility decides for the parts too (parts.ts visibilityDecidesParts), what its activation
 * made moves with it. A cortex without the mark is private while its parts are public, so setting it to
 * private closes them although the record said private already. Private always closes what is public, and
 * writes nothing when all is closed. They move before the record says so, so a change that fails halfway
 * is made again by the same request. A change to public asks parts.ts partsPublicRefusal first. `by` is who
 * asked, for the audit of a classification label that keeps a part closed.
 *
 * It runs when no redeploy, activation or deactivation of the cortex does (one-at-a-time.ts), so
 * the parts it moves are the ones the cortex has.
 */
export async function setCortexVisibility(
  ctx: Ctx, name: string, visibility: 'public' | 'private', by?: CapOptions['by'],
): Promise<CortexVisibilitySet | null> {
  const found = await ctx.storage.getCortexExtension(name);
  return found ? cortexOneAtATime(ctx, found, () => setUnderLock(ctx, name, visibility, by)) : null;
}

/** The record after the change; going public, also the parts that stayed closed and the boards that opened. */
export type CortexVisibilitySet = CortexExtensionRecord & { partsKeptClosed?: PartKeptClosed[]; boardsOpened?: CortexBoardOpened[] };

async function setUnderLock(
  ctx: Ctx, name: string, visibility: 'public' | 'private', by: CapOptions['by'],
): Promise<CortexVisibilitySet | null> {
  const before = await ctx.storage.getCortexExtension(name);
  const decides = !!before && visibilityDecidesParts(ctx.config, before);
  const moved = decides && (before.visibility !== visibility || visibility === 'private')
    ? await moveCortexParts(ctx, before, visibility, by) : null;
  const artifacts = before?.activationArtifacts;
  const written = moved && artifacts && !isDeepStrictEqual(moved.writtenAt, artifacts.partsWrittenAt ?? {})
    ? { activationArtifacts: { ...artifacts, partsWrittenAt: moved.writtenAt } } : {};
  const updated = await ctx.storage.updateCortexExtension(name, { visibility, ...(decides ? { partsFollowVisibility: true } : {}), ...written });
  if (updated && before?.visibility !== visibility) {
    const entry = await ctx.storage.getCapability(`cortex:${name}`);
    if (entry?.source.type === 'cortex' && entry.visibility !== visibility) {
      await ctx.storage.updateCapability(entry.id, { visibility, updatedAt: new Date().toISOString() });
    }
  }
  emitChange('cortex');
  return updated && {
    ...updated,
    ...(moved?.keptClosed.length ? { partsKeptClosed: moved.keptClosed } : {}),
    ...(moved?.boardsOpened.length ? { boardsOpened: moved.boardsOpened } : {}),
  };
}
