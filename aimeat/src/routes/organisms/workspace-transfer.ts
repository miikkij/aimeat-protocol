/**
 * @file src/routes/organisms/workspace-transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backup and restore, for one workspace and for a whole organism: the two export doors
 *   that hand back a base64 ZIP, and the two import doors that build a NEW workspace or organism
 *   from one. Pure extraction from workspace-ops.ts, which crossed the 800-line ceiling; the
 *   handlers are unchanged from the day they moved.
 * @structure registerOrganismWorkspaceTransferRoutes(router, config, storage, H)
 * @usage
 *   import { registerOrganismWorkspaceTransferRoutes } from './organisms/workspace-transfer.js';
 *   registerOrganismWorkspaceTransferRoutes(router, config, storage, H);
 * @version-history
 *   2026-12-26 -- POST .../workspace/import answers 410 ACCOUNT_GONE when the importer's account is erased
 *     while the workspace is restored (security review portion 59).
 *   2026-12-15 -- GET .../workspace/export makes the export in the owner's name, as aimeat_workspace_transfer does
 *     on the node MCP: an agent's own identity left the manifest out, and the import refused that ZIP.
 *   2026-12-13 -- POST .../workspace/import answers a limit the restore refused with its own status and
 *     code (413 QUOTA_EXCEEDED, 413 ROW_TOO_LARGE, 400 INVALID_INPUT), as a direct write of the same
 *     item does, instead of 400 IMPORT_FAILED (security audit 2026-12-13).
 *   2026-12-06 -- Both exports are named through attachmentDisposition: an organism or workspace name
 *     with a letter outside Latin-1 answered 500.
 *   2026-11-15 -- POST /v1/organisms/import takes `people` (none | invite), `team` and `preview`
 *     (services/team/transfer.ts, team setup T12).
 *   2026-11-13 -- GET /v1/organisms/:id/export asks services/organism-read/member.ts
 *     organismForActiveMember, the read and the rule aimeat_organism_export asks; the answers are
 *     unchanged (structure programme 2026-11, unit 2b).
 *   2026-10-20 -- Both exports carry the CALLER's resolved principal (`callerSub`), so an ecosystem
 *     app is held to its owner-granted read data-areas even where the bundle reads as the member's
 *     owner GHII; both imports carry the session's own facts (`caller`), so the restore can apply
 *     the write rules the archive's keys and levels would otherwise skip (secaudit 2026-10).
 *   2026-10-15 -- Both exports say when they reached a limit: `truncated` in the base64 answer and
 *     the X-Aimeat-Export-Truncated header on the binary download; the bundles now carry the row
 *     spaces and the imports restore them (feature-list audit #68).
 *   v1.0.0 -- 2026-09-06 -- Extracted from workspace-ops.ts (max-file-lines).
 *   v1.1.0 -- 2026-09-29 -- Both exports pass the caller's classification reader (TARGET-082).
 *   v1.2.0 -- 2026-09-29 -- TARGET-082 review: the base64 answers of both exports carry `left_out`,
 *     what the classification kept out, as the bundle's own JSON does.
 *   v1.3.0 -- 2026-12-16 -- Both imports file the restore under the caller's owner (holderOf), as the
 *     node MCP tools do and as a new workspace is held; an agent's restore was held by the agent here
 *     (security review portion 15, F-2c0686b4f4, decided as recommended 2026-12-15). The trail
 *     keeps the agent as the one who did it.
 */
import { raw, type Request, type Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import type { VerifiedToken } from '../../auth/jwt.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { callerOf } from '../../middleware/caller.js';
import { emitChange } from '../../services/event-bus.js';
import { AccountGoneError } from '../../services/account/late-write.js';
import { exportWorkspace } from '../../services/workspace/operations/export.js';
import { readerFor } from '../../services/classification/reader.js';
import { importWorkspace, RestoreRefused } from '../../services/workspace/operations/import.js';
import { WorkspaceRowError } from '../../services/workspace-rows/row-space.js';
import { exportOrganism } from '../../services/organism/operations/export.js';
import { importOrganism, previewOrganismImport } from '../../services/organism/operations/import.js';
import { parseTransferOptions } from '../../services/team/transfer.js';
import { ZipSecurityError } from '../../services/compression/safe-zip.js';
import { recordSecurityIncident } from '../../services/security-incident.js';
import type { ImportCaller } from '../../services/workspace/operations/import-gates.js';
import type { OrganismHelpers } from './shared.js';
import { organismForActiveMember } from '../../services/organism-read/member.js';

export function registerOrganismWorkspaceTransferRoutes(router: Router, config: AimeatConfig, storage: Storage, H: OrganismHelpers): void {
  const { memberRole, findWsEntry, bareOwner } = H;

  /** The person a restore goes under: the owner of the caller, as aimeat_workspace_transfer and
   *  aimeat_organism_import file it and as a new workspace is held (services/workspace/provision.ts).
   *  An agent's restore is its owner's; the trail keeps the agent as the one who did it. */
  const holderOf = (req: Request): string => callerOf(req, config.nodeId, storage).ownerGhii;

  /** The session's own facts, which the restore's write rules read (services/workspace/operations/import-gates.ts). */
  const importCaller = (req: Request): ImportCaller => {
    const auth = req.auth! as VerifiedToken;
    const principal = resolveIdentity(auth, config.nodeId);
    return {
      principal, targetGaii: holderOf(req), owner: String(auth.owner ?? ''),
      roles: auth.roles ?? [], scopes: auth.scopes ?? [],
      ...(auth.federated !== undefined ? { federated: auth.federated } : {}),
      ...(auth.app ? { app: auth.app } : {}),
    };
  };

  /* ── GET /v1/organisms/:id/workspace/export?ws= — download a full-fidelity ZIP backup of a
   * workspace (workspace.json + images/). The workspace creator (or an org admin) only. ── */
  router.get('/v1/organisms/:id/workspace/export', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const ws = typeof req.query.ws === 'string' ? req.query.ws : undefined;
    const organism = await storage.getOrganism(id);
    if (!organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }
    if (!ws) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ws is required')); return; }
    const role = await memberRole(req, organism, id);
    if (!role) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism')); return; }
    const entry = await findWsEntry(id, ws);
    if (!entry) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Workspace not found')); return; }
    const createdBy = entry.createdBy ?? bareOwner(entry.ownerGaii);
    if (createdBy !== (req.auth!.owner as string) && role !== 'creator' && role !== 'admin') {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the workspace creator or an org admin can export')); return;
    }
    // The export is made in the owner's name, as the node MCP tool makes it: an agent's own identity
    // left the workspace's manifest out, so the import refused the CLI's ZIP (the developer's decision of
    // 2026-12-15). Who called is kept as callerSub.
    const { buffer, filename, leftOut, truncated } = await exportWorkspace(storage, config, {
      orgId: id, ws, exporterGaii: callerOf(req, config.nodeId, storage).ownerGhii,
      callerSub: resolveIdentity(req.auth!, config.nodeId), exportedAt: new Date().toISOString(),
      isOrgManager: role === 'creator' || role === 'admin',
      reader: readerFor({ storage, config }, req.auth),
    });
    // Programmatic/MCP callers can request the ZIP as base64 JSON (size-capped to keep it out of an
    // agent's context); the UI downloads the binary directly. What the classification kept out is in
    // workspace.json `leftOut` either way, and in the JSON answer as `left_out`. A limit the export
    // reached is in workspace.json `truncated`, in the JSON answer as `truncated`, and on the binary
    // download as the X-Aimeat-Export-Truncated header (feature-list audit #68).
    if (req.query.format === 'base64') {
      if (buffer.length > 1_500_000) {
        res.status(413).json(error(config.nodeId, 'TOO_LARGE', 'This workspace is too big to send in one piece. Download it from the page instead.'));
        return;
      }
      res.json(success(config.nodeId, { filename, size_bytes: buffer.length, zip_base64: buffer.toString('base64'), ...(leftOut.length ? { left_out: leftOut } : {}), ...(truncated.length ? { truncated } : {}) }));
      return;
    }
    if (truncated.length) res.setHeader('X-Aimeat-Export-Truncated', 'true');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', attachmentDisposition(filename));
    res.send(buffer);
  });

  /* ── POST /v1/organisms/:id/workspace/import — restore a workspace ZIP as a NEW workspace in this
   * organism. Body is the raw ZIP (Content-Type application/zip). Member of the target org only;
   * the importer becomes the new workspace's creator. ── */
  router.post('/v1/organisms/:id/workspace/import', requireAuth(), requireScope('organism:write'),
    // Raw-parse the body EXCEPT application/json (which the global json parser handles → { zip_base64 }).
    raw({ type: (r) => !/application\/json/i.test(r.headers['content-type'] || ''), limit: '64mb' }),
    async (req, res) => {
    const id = req.params.id as string;
    const organism = await storage.getOrganism(id);
    if (!organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }
    if (!(await memberRole(req, organism, id))) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism')); return; }
    const b64 = (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) ? (req.body as { zip_base64?: string }).zip_base64 : undefined;
    const buf = Buffer.isBuffer(req.body) ? req.body : (typeof b64 === 'string' ? Buffer.from(b64, 'base64') : null);
    if (!buf || buf.length === 0) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Send the workspace ZIP as the raw body (Content-Type: application/zip) or JSON { zip_base64 }')); return; }
    try {
      const result = await importWorkspace(storage, config, { orgId: id, importerGaii: holderOf(req), importerOwner: req.auth!.owner as string, caller: importCaller(req), zip: buf });
      emitChange('organisms');
      res.status(201).json(success(config.nodeId, result));
    } catch (e) {
      if (e instanceof ZipSecurityError) {
        const inc = await recordSecurityIncident(storage, config, { type: 'zip_import', code: e.code, actorGhii: resolveIdentity(req.auth!, config.nodeId), actorName: req.auth!.owner as string, detail: e.message, source: 'workspace_import', blob: buf });
        res.status(422).json(error(config.nodeId, 'ZIP_REJECTED', `Upload rejected by safety checks (${e.code}) and quarantined for review (incident ${inc.id}).`));
        return;
      }
      // A limit the restore refused before anything was written answers with the status and code a
      // direct write of the same item gets: a memory ceiling, a section index past its bounds, a row
      // over the limit for one row or past the row quotas (security audit 2026-12-13, F-8c0ad3864f).
      if (e instanceof AccountGoneError) throw e; // 410 from the global error handler
      if (e instanceof RestoreRefused) { res.status(e.status).json(error(config.nodeId, e.code, e.message)); return; }
      if (e instanceof WorkspaceRowError) { res.status(e.statusCode).json(error(config.nodeId, e.code, e.message)); return; }
      res.status(400).json(error(config.nodeId, 'IMPORT_FAILED', (e as Error).message || 'Could not import the workspace'));
    }
  });

  /* ── GET /v1/organisms/:id/export — download a ZIP backup of the WHOLE organism (settings + all
   * its workspaces). Any ACTIVE MEMBER (membership keyed by the bare owner name — org agents in
   * agentGaiis don't qualify): the bundle contains only what the member can already read live, so
   * the gate matches the read model instead of silently 403ing members the UI shows the button to.
   * ?format=base64 for a size-capped JSON payload. ── */
  router.get('/v1/organisms/:id/export', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const ownerName = req.auth!.owner as string | undefined;
    // The read and the active-member rule: services/organism-read/member.ts, which aimeat_organism_export asks too.
    const gate = await organismForActiveMember(storage, id, { owner: ownerName });
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only an active member of the organism can export it'));
      return;
    }
    // Export as the member's owner GHII — a member reads the whole organism live, and the per-creator
    // registry + records are GHII-owned (an agent-session GAII used to yield a near-empty bundle).
    // `callerSub` is who is actually asking: the owner identity above is the READ identity, and
    // deciding workspace access with it skipped the ecosystem data-area gate (secaudit 2026-10).
    const { buffer, filename, leftOut, truncated } = await exportOrganism(storage, config, {
      orgId: id, exporterGaii: `${ownerName}@${config.nodeId}`,
      callerSub: resolveIdentity(req.auth!, config.nodeId), exportedAt: new Date().toISOString(),
      reader: readerFor({ storage, config }, req.auth),
    });
    if (req.query.format === 'base64') {
      if (buffer.length > 1_500_000) { res.status(413).json(error(config.nodeId, 'TOO_LARGE', 'This organism is too big to send in one piece. Download it from the page instead.')); return; }
      res.json(success(config.nodeId, { filename, size_bytes: buffer.length, zip_base64: buffer.toString('base64'), ...(leftOut.length ? { left_out: leftOut } : {}), ...(truncated.length ? { truncated } : {}) }));
      return;
    }
    if (truncated.length) res.setHeader('X-Aimeat-Export-Truncated', 'true');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', attachmentDisposition(filename));
    res.send(buffer);
  });

  /* ── POST /v1/organisms/import — restore an organism bundle ZIP as a NEW organism (the importer
   * becomes its creator). Body is the raw ZIP (application/zip) or JSON { zip_base64 }. ── */
  // Same word the sibling workspace/import door has always carried, and the one
  // aimeat_organism_import publishes.
  router.post('/v1/organisms/import', requireAuth(), requireRole('agent'), requireScope('organism:write'),
    raw({ type: (r) => !/application\/json/i.test(r.headers['content-type'] || ''), limit: '128mb' }),
    async (req, res) => {
    const b64 = (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) ? (req.body as { zip_base64?: string }).zip_base64 : undefined;
    const buf = Buffer.isBuffer(req.body) ? req.body : (typeof b64 === 'string' ? Buffer.from(b64, 'base64') : null);
    if (!buf || buf.length === 0) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Send the organism ZIP as the raw body (Content-Type: application/zip) or JSON { zip_base64 }')); return; }
    // The importer's choices (services/team/transfer.ts, team setup T12): from the query with a raw
    // ZIP, or beside zip_base64 in a JSON body. `preview` reads organism.json and makes nothing.
    const jsonBody = (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) ? req.body as Record<string, unknown> : {};
    const pick = (k: string) => jsonBody[k] ?? req.query[k];
    const options = parseTransferOptions({ people: pick('people'), team: pick('team') });
    const preview = pick('preview') === true || pick('preview') === 'true';
    try {
      if (preview) {
        res.json(success(config.nodeId, await previewOrganismImport(config, buf, options)));
        return;
      }
      const result = await importOrganism(storage, config, { importerGaii: holderOf(req), importerOwner: req.auth!.owner as string, caller: importCaller(req), zip: buf, options });
      emitChange('organisms');
      res.status(201).json(success(config.nodeId, result));
    } catch (e) {
      if (e instanceof ZipSecurityError) {
        const inc = await recordSecurityIncident(storage, config, { type: 'zip_import', code: e.code, actorGhii: resolveIdentity(req.auth!, config.nodeId), actorName: req.auth!.owner as string, detail: e.message, source: 'organism_import', blob: buf });
        res.status(422).json(error(config.nodeId, 'ZIP_REJECTED', `Upload rejected by safety checks (${e.code}) and quarantined for review (incident ${inc.id}).`));
        return;
      }
      res.status(400).json(error(config.nodeId, 'IMPORT_FAILED', (e as Error).message || 'Could not import the organism'));
    }
  });

}
