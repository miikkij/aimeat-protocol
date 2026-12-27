/**
 * @file src/services/content/internal/risk-label.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of an item's classification label (services/classification), for every kind of
 *   item the content risk marks know. Two places ask the classification before the item's words go on:
 *   the model half of the check (risk-core.ts), which sends them to an AI provider, and the list of the
 *   person who decides (risk-excerpts.ts wordsOf), which shows them. One function gives both the same
 *   address, so a kind of item cannot be asked in one of them and missed in the other: the check once
 *   asked for memory records and files alone, and a comment, a row or a board post of a place whose
 *   label keeps content from AI went to the model.
 *
 *   A message to a person or to an agent has no label, and content read live from an outside service has
 *   none either: `none`. An item whose address cannot be worked out answers `unknown`, and nobody
 *   passes its words on.
 * @structure LabelAddress · labelAddressOf
 * @usage const a = await labelAddressOf(deps, subject); if (a.target) await reader.useForAi([a.target], …);
 * @version-history
 *   v1.0.1 — 2026-12-23 — A row's label is looked up at the space's namespace (classification/row-address.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41): the row's part moved from risk-excerpts.ts.
 */
import type { Storage, ContentLabelTarget } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { fileTarget, memoryTarget, rowTarget, fileAddressOf } from '../../classification/labels.js';
import { boardPostTarget } from '../../classification/containers.js';
import { readWorkspaceManifest } from '../../place/meta-read.js';
import type { RiskSubject } from '../../content-record/risk-store.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Where an item's label is read: its address, no label for this kind (`none`), or not to be found (`unknown`). */
export type LabelAddress = { target: ContentLabelTarget } | { target?: undefined; none: true } | { target?: undefined; unknown: true };

/** Does the workspace's manifest declare a space with this namespace? */
async function hasRowSpace(deps: Deps, org: string, ws: string, namespace: string): Promise<boolean> {
  const manifest = await readWorkspaceManifest(deps.storage, org, ws, deps.config.nodeId);
  const types = (manifest?.objectTypes ?? []) as Array<{ name?: unknown; namespace?: unknown }>;
  return types.some((t) => (t.namespace ?? t.name) === namespace);
}

/** The label address of one item. `holder`: who holds its memory record, when the caller has read it. */
export async function labelAddressOf(deps: Deps, s: RiskSubject, holder?: string): Promise<LabelAddress> {
  switch (s.kind) {
    case 'memory':
    case 'comment': {
      const owner = holder || (s.kind === 'memory' && s.owner) || (await deps.storage.getMemoryByKeysAnyOwner([s.key]))[0]?.ownerGaii;
      return owner ? { target: memoryTarget(owner, s.key) } : { unknown: true };
    }
    case 'file': return { target: await fileAddressOf(deps.storage, fileTarget(s.owner, s.key)) };
    // A row whose space the manifest no longer names is not read by anybody: its words are not passed on.
    case 'row': return await hasRowSpace(deps, s.org, s.ws, s.space) ? { target: rowTarget(s.org, s.ws, s.space, s.id) } : { unknown: true };
    case 'board': {
      const board = await deps.storage.getBoard(s.boardId);
      return board ? { target: boardPostTarget(board, s.id) } : { unknown: true };
    }
    case 'dm': case 'agent-message': case 'external': return { none: true };
  }
}
