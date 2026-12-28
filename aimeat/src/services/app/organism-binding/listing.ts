/**
 * @file src/services/app/organism-binding/listing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app listing tells about each app's identity and organism (app space phase 4,
 *   Development doc-mxf77ak15bjx §3.1): its stable id, the organism it belongs to with whether the
 *   viewer manages it, and its custody. Read for a whole page at once: one read of the page's owners'
 *   identities and one read per organism named, never a read per app.
 *
 *   WHO SEES CUSTODY. That an app waits for someone to answer for it is told to its owner, the
 *   operator and the members of its organism; anyone else sees the app as it serves.
 *
 *   WHO SEES THE ORGANISM. A private organism is named (id and name) to its members and managers, the
 *   app's owner and the operator, as the organism's own read answers; a listed or public one to anyone.
 * @structure ListingFacts · listingFactsOf
 * @usage const facts = await listingFactsOf(storage, nodeId, apps, { principal, owner, operator });
 * @version-history
 *   v1.1.1 — 2026-12-28 — `team_use` reads the teams of the page's apps, not of every app in use on the node
 *     (security review portion 88, F-3).
 *   v1.1.0 — 2026-12-24 — `team_use` for a signed-in viewer: whether teams use the app, and how many.
 *   v1.0.1 — 2026-12-17 — A private organism is named only to a reader who may see it: GET /v1/apps
 *     gave its id and name to every reader, anonymous included (security review portion 24, coherence C4).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import { isActiveMember, managesOrganism } from '../../app-rights/organism-gate.js';
import { appUse, stateOf, useKey, type ToolState } from '../../team-record/tools-store.js';

export interface ListingFacts {
  stable_id: string;
  organism?: { id: string; name: string; manages: boolean };
  custody?: string;
  /** For a signed-in viewer: none while no team uses it, and how many teams do. */
  team_use?: { state: ToolState; teams: number };
  /** With `withSpace` (the operator's Apps page): the space's figures, its last read and its unused mark. */
  space?: { bytes: number; keys: number; files: number; rows: number; last_read_at: string | null; unused_at: string | null };
}

/**
 * Per app (`<ownerGhii> <filename>`), what the listing adds. An app without a stable id yet (never
 * published since the id came) has no entry.
 */
export async function listingFactsOf(
  storage: Storage, nodeId: string, apps: Array<{ ownerGaii: string; filename: string }>,
  viewer: { principal: string; owner: string; operator: boolean },
  opts: { withSpace?: boolean } = {},
): Promise<Map<string, ListingFacts>> {
  const out = new Map<string, ListingFacts>();
  if (!apps.length) return out;
  const wanted = new Set(apps.map(a => `${a.ownerGaii} ${a.filename}`));
  const identities = (await storage.listAppIdentitiesOfOwners([...new Set(apps.map(a => a.ownerGaii))], 5000))
    .filter(id => wanted.has(`${id.ownerGhii} ${id.filename}`));
  const totals = opts.withSpace ? new Map((await storage.appSpaceTotalsFor(identities.map(i => i.appId))).map(t => [t.appId, t])) : null;
  // `principal` is empty for the shared anonymous account and a visitor of another node; `owner` is not.
  const use = viewer.principal ? await appUse(storage, { apps: identities.map(i => i.appId) }) : null;
  const organisms = new Map<string, { record: OrganismRecord; manages: boolean; member: boolean } | null>();
  for (const id of identities) {
    const key = `${id.ownerGhii} ${id.filename}`;
    const facts: ListingFacts = { stable_id: id.appId };
    if (use) { const used = use.get(useKey(id.ownerGhii, id.filename)); facts.team_use = { state: stateOf(used), teams: used?.teams.length ?? 0 }; }
    if (totals) {
      const t = totals.get(id.appId);
      facts.space = {
        bytes: t?.bytes ?? 0, keys: t?.keys ?? 0, files: t?.files ?? 0, rows: t?.rows ?? 0,
        last_read_at: id.lastReadAt ?? null, unused_at: id.unusedAt ?? null,
      };
    }
    if (id.organismId) {
      if (!organisms.has(id.organismId)) {
        const record = await storage.getOrganism(id.organismId);
        organisms.set(id.organismId, record ? {
          record,
          manages: !!viewer.principal && await managesOrganism(storage, record, viewer.principal, nodeId),
          member: !!viewer.owner && await isActiveMember(storage, record, viewer.owner),
        } : null);
      }
    }
    const own = !!viewer.owner && id.ownerGhii === `${viewer.owner}@${nodeId}`;
    if (id.organismId) {
      const o = organisms.get(id.organismId);
      // The organism's own read rule: a private organism is named to its members, its managers, the
      // app's owner and the operator; anybody else gets the app without it (security review portion
      // 24, coherence C4; decided 2026-12-17: no public organisation badge).
      if (o && (o.record.visibility !== 'private' || own || viewer.operator || o.member || o.manages)) {
        facts.organism = { id: o.record.id, name: o.record.name || o.record.id, manages: o.manages };
      }
    }
    const member = !!(id.organismId && organisms.get(id.organismId)?.member);
    if (id.custody && (own || viewer.operator || member)) facts.custody = id.custody;
    out.set(key, facts);
  }
  return out;
}
