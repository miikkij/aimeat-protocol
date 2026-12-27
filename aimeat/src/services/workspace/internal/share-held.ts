/**
 * @file src/services/workspace/internal/share-held.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which published pages that a share opens are held from AIs for their content risk marks.
 *   The hold keeps the words from an AI until somebody who runs the workspace releases them; a share
 *   gives the page to people with the link, and the hold does not stop it. So the answer of the share
 *   call names those pages, and the person or the agent that shares them knows before the link goes out.
 *   It informs and decides nothing: the share is stored first, with or without held pages.
 * @structure HELD_SHARE_NOTE · HELD_SHARE_LISTED · heldPagesOf()
 * @usage const held = await heldPagesOf(deps, orgId, ws, objectTypes, opens);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { memoryPartsOf } from '../../content-record/risk-holder.js';
import { listKept, workspaceRiskKey } from '../../content-record/risk-store.js';
import { heldRecords } from '../../content/risk-titles.js';
import { systemOwnerOf } from '../../place/shared-profile-key.js';
import { spaceRowAt } from '../../place/record-key.js';

/** The most pages one answer names; the count says how many there are. */
export const HELD_SHARE_LISTED = 50;

/** What the answer says beside the pages, for the agent that tells the person. */
export const HELD_SHARE_NOTE = 'These shared pages have content that is held from AIs for its content risk marks. The share is on, and people with the link read them. Look at the marks with aimeat_content_risk before you give the link out; whoever runs the workspace releases a page or bins it.';

/**
 * The published pages of the declared spaces that `opens` says the share opens and that are held now from
 * an AI of someone outside. The candidates are the stored holds of the workspace, so a workspace that
 * holds nothing costs one read; each one's record is then asked again, because an entry can be older than
 * the words that are published.
 */
export async function heldPagesOf(
  deps: { storage: Storage; config: AimeatConfig }, orgId: string, ws: string,
  objectTypes: ReadonlyArray<Record<string, unknown>>, opens: (space: string, id: string) => boolean,
): Promise<Array<{ space: string; id: string }>> {
  const { storage, config } = deps;
  const kept = await listKept(storage, systemOwnerOf(config.nodeId), workspaceRiskKey(orgId, ws));
  const spaces = objectTypes.flatMap((o) => (typeof o.name === 'string' && typeof o.namespace === 'string' && o.namespace
    ? [{ name: o.name, prefix: `organism.${orgId}.w.${ws}.${o.namespace}.` }] : []));
  const prefixes = spaces.map((s) => s.prefix);
  const found = new Map<MemoryRecord, { space: string; id: string }>();
  for (const entry of kept) {
    if (entry.marks.hold?.status !== 'held' || entry.marks.binned) continue;
    const at = memoryPartsOf(entry.id);
    if (!at?.holder || !at.key.endsWith('.latest')) continue;
    // A page of a space declared inside another belongs to the inner one, as the public read decides (spaceRowAt).
    const page = spaces.flatMap((s) => {
      const row = spaceRowAt(at.key, s.prefix, prefixes);
      return row ? [{ space: s.name, id: row.id }] : [];
    }).find((p) => opens(p.space, p.id));
    const rec = page ? await storage.getMemory(at.holder, at.key) : null;
    if (page && rec) found.set(rec, page);
  }
  if (!found.size) return [];
  const held = await heldRecords(deps, { principal: '', ownerGhii: '', inPerson: false }, [...found.keys()]);
  return [...found].filter(([rec]) => held.has(rec)).map(([, page]) => page);
}
