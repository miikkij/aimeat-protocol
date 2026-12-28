/**
 * @file src/services/organism-transfer/export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Export a whole organism as one ZIP — its settings + every workspace the exporter can
 *   read, each under workspaces/{ws}/ (workspace.json + images/), plus a top-level organism.json.
 *   Reuses collectWorkspace() so a workspace is captured identically whether exported alone or in a
 *   bundle. organism.json names the people (identity, role, lead) and a team's setup
 *   (services/team/transfer.ts); the board is not exported. On import the importer becomes the new
 *   organism's creator and chooses whether the people are invited.
 * @structure ORG_EXPORT_VERSION; exportOrganism(storage, config, { orgId, exporterGaii, callerSub, exportedAt })
 * @version-history
 *   2026-12-28 -- organism.json carries `aiPermission`, the permission to use AI that holds for the whole
 *     organism (security review portion 88).
 *   2026-12-17 -- An export is signalled to the usage watch (kind 11; services/usage-watch/watch.ts).
 *   2026-11-15 -- organism.json carries `people` and, for a team, `team` (team setup T12).
 *   2026-10-20 -- `callerSub`, the caller's resolved principal, goes to every workspace's collection.
 *     The bundle reads as the member's owner GHII, so without it an ecosystem app's workspace read
 *     gate never ran and a GEAI exported workspaces outside its owner-granted read data-areas
 *     (secaudit 2026-10, organism-export:owner-identity-drops-geai-data-area-gate).
 *   2026-10-15 -- organism.json and the result carry `truncated` ({ ws, what, namespace?, exported,
 *     total }): a workspace whose export reached a limit is named (feature-list audit #68).
 *   v1.1.0 -- 2026-06-24 -- Secretary P5 (S-B): add `skeleton` mode (strip every workspace's objects +
 *     images, keeping only schema/purpose/structure — content-free, safe to publish) and an optional
 *     top-level `templateJson` (use-case template metadata: specialists + extension deps + scope presets).
 *     Default behaviour (full bundle, no template.json) is unchanged.
 *   v1.0.0 -- 2026-06-09 -- Initial: organism bundle export (settings + all workspaces).
 *   v1.0.1 -- 2026-06-13 -- archiver v8: archiver('zip') -> new ZipArchive()
 *   v1.2.0 -- 2026-07-10 -- Aggregate the per-creator workspace registry across all members
 *     (listOrganismWorkspaceEntries) — reading only the exporter's own record made exports empty
 *     for any exporter who didn't personally create the workspaces.
 *   v1.2.1 -- 2026-09-26 -- The exporter's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.3.0 -- 2026-09-29 -- The caller passes a classification reader, which every workspace's
 *     collection passes (TARGET-082).
 *   v1.4.0 -- 2026-09-29 -- TARGET-082 review: organism.json and the result carry `leftOut`, what the
 *     classification kept out of every workspace ({ ws, key, label, reason }).
 */
import { ZipArchive } from 'archiver';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { collectWorkspace, type ExportTruncation } from '../workspace/operations/export.js';
import { listOrganismWorkspaceEntries } from '../workspace/meta.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { permissionToCarry } from '../ai-permission/carry.js';
import { teamTransferOf } from '../team/transfer.js';
import type { ContentReader } from '../classification/reader.js';
import type { LeftOut } from '../classification-answer/exits.js';
import { watchSignal } from '../usage-watch/watch.js';

export const ORG_EXPORT_VERSION = '1.0';

export async function exportOrganism(
  storage: Storage,
  config: AimeatConfig,
  opts: {
    orgId: string;
    /** The identity the bundle READS as: the member's owner GHII, so a member's bundle is not empty. */
    exporterGaii: string;
    /** The CALLER's resolved principal, which decides what an ecosystem app may collect. */
    callerSub: string;
    exportedAt: string; reader: ContentReader;
  },
): Promise<{ buffer: Buffer; filename: string; workspaces: number; leftOut: Array<LeftOut & { ws: string }>; truncated: Array<ExportTruncation & { ws: string }> }> {
  const { orgId, exporterGaii, callerSub, exportedAt, reader } = opts;
  const org = await storage.getOrganism(orgId);
  if (!org) throw new Error('Organism not found');

  // The registry is per-creator (one record per member who created workspaces) — aggregate across
  // all members, or a promoted admin / transferred creator exports an empty bundle.
  const wss = await listOrganismWorkspaceEntries(storage, orgId);

  // SECURITY (C-5): an org manager (creator/admin) reads every workspace live, so their bundle
  // carries every workspace. For everyone else collectWorkspace decides per workspace and throws on
  // the ones they cannot read, which the loop below already skips.
  const membership = await storage.getMembership(orgId, localAccountName(exporterGaii));
  const isOrgManager = membership?.status === 'active'
    && (membership.role === 'creator' || membership.role === 'admin');

  const orgJson: Record<string, unknown> = {
    aimeatOrganismExport: ORG_EXPORT_VERSION,
    exportedAt,
    source: { organismId: orgId, nodeId: config.nodeId },
    organism: {
      name: org.name, description: org.description, type: org.type,
      joinPolicy: org.joinPolicy, visibility: org.visibility, interests: org.interests,
    },
    workspaces: [] as Array<{ ws: string; name: string; folder: string }>,
    // Who was in it, in which role, and a team's setup (services/team/transfer.ts, team setup T12).
    // The import invites people only when the importer chooses so; the roster is the members'
    // own view of the organism, which every active member reads.
    ...(membership?.status === 'active' ? await teamTransferOf(storage, config, org) : {}),
  };
  // The permission to use AI that holds for the whole organism; each workspace.json has its own.
  const permission = await permissionToCarry(storage, orgId, null, localAccountName(exporterGaii));
  if (permission) orgJson.aiPermission = permission;

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);
  });

  let count = 0;
  // What the classification kept out, across every workspace (each workspace.json names its own too).
  const leftOut: Array<LeftOut & { ws: string }> = [];
  // What a workspace's export did not carry in full because a limit was reached (feature-list audit #68).
  const truncated: Array<ExportTruncation & { ws: string }> = [];
  for (const w of wss) {
    try {
      const { json, images } = await collectWorkspace(storage, config, { orgId, ws: w.id, exporterGaii, callerSub, exportedAt, isOrgManager, reader });
      leftOut.push(...json.leftOut.map(l => ({ ws: w.id, ...l })));
      truncated.push(...(json.truncated ?? []).map(t => ({ ws: w.id, ...t })));
      const folder = `workspaces/${w.id}`;
      for (const [name, data] of images) archive.append(data, { name: `${folder}/${name}` });
      archive.append(JSON.stringify(json, null, 2), { name: `${folder}/workspace.json` });
      (orgJson.workspaces as Array<{ ws: string; name: string; folder: string }>).push({ ws: w.id, name: json.name, folder });
      count++;
    } catch (err) { logger.warn('exportOrganism: skip a workspace the exporter cant read', { error: String(err) }); }
  }

  orgJson.leftOut = leftOut;
  orgJson.truncated = truncated;
  archive.append(JSON.stringify(orgJson, null, 2), { name: 'organism.json' });
  archive.finalize();
  const buffer = await done;
  const safe = String(org.name).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 40) || 'organism';
  const prefix = 'organism';
  // A whole shared place taken out is an act the usage watch counts per caller (kind 11).
  watchSignal({ name: 'organism_exported', actor: callerSub, target: `organism:${orgId}`, entry: 'export', n: count, code: 'organism' });
  return { buffer, filename: `${prefix}-${safe}.zip`, workspaces: count, leftOut, truncated };
}
