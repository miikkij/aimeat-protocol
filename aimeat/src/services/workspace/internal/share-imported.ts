/**
 * @file src/services/workspace/internal/share-imported.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which pages that a share opens to anyone, or opens once they are published, were imported from material its maker
 *   shares with fewer people. An import into a workspace that is open already keeps the material's
 *   content out of the page (services/reuse/internal/import-steps.ts heldFromPage). A page that was
 *   imported before the workspace was opened has it, so the answer of the share call names those pages.
 *   It informs and decides nothing: the share is stored first (Jouni, 2026-12-29).
 *
 *   A PAGE OF AN IMPORT has the field `material` in its value. A dataset of an open catalogue is open
 *   data. A file of a shared folder is never shared with everyone. A data package has the audience that
 *   the package service recorded, as it is now; one that is withdrawn or gone counts as shared with fewer.
 * @structure IMPORTED_SHARE_NOTE · IMPORTED_SHARE_LISTED · importedPagesOf()
 * @usage const imported = await importedPagesOf(deps, orgId, ws, objectTypes, opens);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, B-3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { recordedAudiencesOf } from '../../datapackage-record/audience-record.js';
import { spaceRowAt } from '../../place/record-key.js';

/** The most pages one answer names; the count says how many there are. */
export const IMPORTED_SHARE_LISTED = 50;
/** The most published pages, and the most drafts, of imports that are read for one answer. */
const READ_MAX = 5000;

/** What the answer says beside the pages, for the agent that tells the person. */
export const IMPORTED_SHARE_NOTE = 'These pages were imported from material that its maker shares with fewer people than everyone, and they show some of its content. When the workspace is open, anyone with the link reads them; one marked waiting is not published yet, and publishing it opens it. Tell the person before they give the link out. To keep a page out, share it with shared: false.';

interface Material { id?: unknown; package?: unknown; closed?: unknown }

/**
 * The pages of the declared spaces that `opens` says the share opens to anyone, that came from material
 * with fewer readers than everyone, and that show some of it. `waiting` marks one that is not published
 * yet: nobody outside reads it now, and publishing it opens it, whoever approves that later.
 */
export async function importedPagesOf(
  deps: { storage: Storage; config: AimeatConfig }, orgId: string, ws: string,
  objectTypes: ReadonlyArray<Record<string, unknown>>, opens: (space: string, id: string) => boolean,
): Promise<Array<{ space: string; id: string; waiting?: true }>> {
  const { storage, config } = deps;
  const root = `organism.${orgId}.w.${ws}.`;
  const spaces = objectTypes.flatMap((o) => (typeof o.name === 'string' && typeof o.namespace === 'string' && o.namespace
    ? [{ name: o.name, prefix: `${root}${o.namespace}.` }] : []));
  if (!spaces.length) return [];
  const prefixes = spaces.map((s) => s.prefix);
  const pages = new Map<string, { space: string; id: string; waiting: boolean; pkg: { ownerGhii: string; name: string } | null }>();
  // Every import writes its receipt's id under `receipt`, so only the pages that have the field are read.
  const [published, drafts] = await Promise.all((['.latest', '.draft'] as const).map((copy) =>
    storage.listAllMemoryByKeyShape(root, copy, { valueContains: '"receipt"', limit: READ_MAX })));
  // The published pages come first, so a page with a draft beside it is named once, as published.
  for (const row of [...published!, ...drafts!]) {
    const material = (row.value as { material?: Material } | null)?.material;
    if (!material || typeof material.id !== 'string' || material.closed === true) continue;
    const of = /^pkg:([^/@]+)\/([^/@]+)$/.exec(typeof material.package === 'string' && material.id.startsWith('pkg:') ? material.package : '');
    if (!/^(pkg|folder):/.test(material.id)) continue;
    const page = spaces.flatMap((s) => {
      const at = spaceRowAt(row.key, s.prefix, prefixes);
      return at ? [{ space: s.name, id: at.id }] : [];
    }).find((p) => opens(p.space, p.id));
    if (!page) continue;
    const at = `${page.space}/${page.id}`;
    if (!pages.has(at)) pages.set(at, { ...page, waiting: row.key.endsWith('.draft'), pkg: of ? { ownerGhii: `${of[1]}@${config.nodeId}`, name: of[2]! } : null });
  }
  if (!pages.size) return [];
  const packages = [...pages.values()].flatMap((p) => (p.pkg ? [p.pkg] : []));
  const audiences = packages.length ? await recordedAudiencesOf(storage, config.nodeId, packages) : null;
  return [...pages.values()].filter(({ pkg }) => {
    const now = pkg ? audiences?.get(`${pkg.ownerGhii}|${pkg.name}`) : undefined;
    return !now || now.visibility !== 'public' || !!now.withdrawnAt;
  }).map(({ space, id, waiting }) => ({ space, id, ...(waiting ? { waiting: true as const } : {}) }));
}
