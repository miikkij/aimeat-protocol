/**
 * @file apps-backup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Owner app-catalog backup endpoints:
 *   GET  /v1/apps/backup          — streamed ZIP of every app (every version) + own cortex extensions;
 *                                   ?to=storage keeps it as a private storage file and answers JSON
 *   POST /v1/apps/backup/inspect  — parse an uploaded backup, report contents/conflicts, write NOTHING
 *   POST /v1/apps/backup/restore  — selectively restore (per-app versions + conflict mode)
 *   Inspect holds the uploaded ZIP under a short-lived token so restore does
 *   not need a second upload; restore also accepts { zip_base64 } directly.
 *   Mirrors the organism import hardening: safeUnzip + ZIP_REJECTED (422) +
 *   security-incident quarantine. Export: the owner, or a principal holding app:write.
 *   Inspect and restore: owner role required; restore always writes to the caller's own
 *   account regardless of the backup's source owner.
 * @structure appsBackupRouter(config, storage) — mount BEFORE appsRouter.
 * @version-history
 *   2026-12-26 — Inspect holds the uploaded archive, not its unpacked content: one per account, in a
 *     bounded total; one archive is unpacked at a time; inspect and restore together take 30 calls a
 *     minute from a caller (services/app/backup-held.ts; security review portion 63, F-24094596f3).
 *   2026-12-25 — The inspection says under which name an extension is restored when its plain name belongs
 *     to another account (`stored_as`).
 *   2026-12-06 — The backup download is named through attachmentDisposition.
 *   2026-10-16 — POST /v1/apps/backup/restore passes the node config and the operator answer, so the
 *     restore applies the app quota, the cortex checks and the carried moderation state (QA audit F10b-01).
 *   v1.1.0 — 2026-09-27 — GET /v1/apps/backup takes requireScope('app:write') instead of the owner
 *     role, so an agent the owner trusts with apps may export (developer decision 2026-09-27), and
 *     ?to=storage writes the ZIP as backups/apps-<owner>-<date>.zip (exportAppsBackupToStorage).
 *     Inspect and restore stay owner-only.
 *   v1.0.3 — 2026-09-24 — The caller's owner claim is shortened with localAccountName, which keeps a
 *     visitor's home GHII whole (secaudit 2026-09, F-1).
 *   v1.0.2 — 2026-09-16 — The three doors refuse a federated session: the owner bucket came from the
 *     owner NAME, which a visitor shares with the local account of the same name.
 *   v1.0.1 — 2026-09-12 — The owner bucket comes from resolveGhii(storage, owner, config); the
 *     `${owner}@${config.nodeId}` this composed by hand is what the helper composes now.
 *     wish-identity-gate-sees-resolveghii.
 *   v1.0.0 — 2026-06-12 — Initial: app-catalog backup export + selective import
 */
import { Router, raw } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole, requireScope, requireLocalSession } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { attachmentDisposition } from '../utils/file-download-headers.js';
import { callerOf } from '../middleware/caller.js';
import { resolveIdentity, localAccountName } from '../utils/gaii.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { ZipSecurityError } from '../services/compression/safe-zip.js';
import { recordSecurityIncident } from '../services/security-incident.js';
import { exportAppsBackup, exportAppsBackupToStorage } from '../services/apps-backup-export.js';
import {
  parseAppsBackup, inspectAppsBackup, restoreAppsBackup,
  type AppSelection, type ExtSelection,
} from '../services/apps-backup-import.js';
import { dropExpired, holdArchive, oneAtATime, type HeldArchive } from '../services/app/backup-held.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { randomBytes } from 'node:crypto';
import { logger } from '../utils/logger.js';

// The uploaded archives: inspect → token → restore without re-uploading the ZIP. One per account, in a
// bounded total (services/app/backup-held.ts).
const TOKEN_TTL_MS = 30 * 60 * 1000;
const backupCache = new Map<string, HeldArchive>();

export function appsBackupRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // Same canonicalization as appsRouter — apps live in the owner's GHII bucket.
  const canonicalOwner = async (req: Express.Request): Promise<{ owner: string; ownerGhii: string }> => {
    const rawOwner = req.auth!.owner;
    const owner = localAccountName(rawOwner);
    const ownerGhii = await resolveGhii(storage, owner, config);
    return { owner, ownerGhii };
  };

  // Each call may carry 128 MB and unpack 300 MB; before the body is read. One count for both.
  const unpackLimit = rateLimit({ windowMs: 60_000, max: 30 });

  // Raw ZIP body for inspect (JSON bodies pass through the global parser instead)
  const zipBody = raw({ type: (r) => !/application\/json/i.test(r.headers['content-type'] || ''), limit: '128mb' });

  const readZipBody = (req: Request): Buffer | null => {
    if (Buffer.isBuffer(req.body)) return req.body.length > 0 ? req.body : null;
    const b64 = (req.body as { zip_base64?: string } | undefined)?.zip_base64;
    return typeof b64 === 'string' && b64.length > 0 ? Buffer.from(b64, 'base64') : null;
  };

  const zipRejected = async (req: Request, res: Response, e: ZipSecurityError, buf: Buffer, source: string) => {
    const inc = await recordSecurityIncident(storage, config, {
      type: 'zip_import', code: e.code,
      actorGhii: resolveIdentity(req.auth!, config.nodeId), actorName: req.auth!.owner as string,
      detail: e.message, source, blob: buf,
    });
    res.status(422).json(error(config.nodeId, 'ZIP_REJECTED',
      `Upload rejected by safety checks (${e.code}) and quarantined for review (incident ${inc.id}).`));
  };

  // ── GET /v1/apps/backup — streamed ZIP of the caller's whole catalog ──
  // The owner, or an agent the owner gave app:write (decided 2026-09-27). The bucket is the OWNER's
  // (canonicalOwner), never the agent's GAII. `?to=storage` keeps the ZIP as the owner's private
  // storage file and answers JSON, for a caller that cannot take a download.
  router.get('/v1/apps/backup', requireAuth(), requireLocalSession(), requireScope('app:write'), async (req, res) => {
    const to = req.query.to;
    if (to !== undefined && to !== 'storage') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'to must be "storage", or left out to download the ZIP'));
      return;
    }
    const { owner, ownerGhii } = await canonicalOwner(req);
    if (to === 'storage') {
      try {
        const stored = await exportAppsBackupToStorage(storage, config, ownerGhii, owner);
        if (!stored.ok) {
          res.status(stored.status).json(error(config.nodeId, stored.code, stored.message));
          return;
        }
        const body = {
          storage_key: stored.storage_key, size_bytes: stored.size_bytes,
          apps: stored.apps, versions: stored.versions, extensions: stored.extensions,
        };
        res.json(success(config.nodeId, body, [
          { description: 'Download the backup', method: 'GET', url: `/v1/storage/${body.storage_key}` },
        ]));
      } catch (e) {
        logger.error('Apps backup export to storage failed', { error: (e as Error).message, owner });
        res.status(500).json(error(config.nodeId, 'EXPORT_FAILED', 'Could not build the backup archive'));
      }
      return;
    }
    const exportedAt = new Date().toISOString();
    const date = exportedAt.slice(0, 10);
    const safeOwner = owner.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 40) || 'owner';

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', attachmentDisposition(`aimeat-apps-${safeOwner}-${date}.zip`));
    try {
      await exportAppsBackup(storage, config, { owner, ownerGhii, exportedAt }, res);
      res.end();
    } catch (e) {
      logger.error('Apps backup export failed', { error: (e as Error).message, owner });
      if (!res.headersSent) {
        res.removeHeader('Content-Disposition');
        res.status(500).json(error(config.nodeId, 'EXPORT_FAILED', 'Could not build the backup archive'));
      } else {
        res.destroy();
      }
    }
  });

  // ── POST /v1/apps/backup/inspect — parse + report, write nothing ──
  router.post('/v1/apps/backup/inspect', requireAuth(), requireLocalSession(), requireRole('owner'), unpackLimit, zipBody, async (req, res) => {
    const buf = readZipBody(req);
    if (!buf) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'Send the backup ZIP as the raw body (Content-Type: application/zip) or JSON { zip_base64 }'));
      return;
    }
    const { ownerGhii } = await canonicalOwner(req);
    try {
      const isOperator = await callerOf(req, config.nodeId, storage).operator();
      const inspection = await oneAtATime(ownerGhii, async () => inspectAppsBackup(storage, ownerGhii, await parseAppsBackup(buf), isOperator));
      const token = randomBytes(16).toString('hex');
      holdArchive(backupCache, token, { zip: buf, ownerGhii, expires: Date.now() + TOKEN_TTL_MS });
      res.json(success(config.nodeId, {
        backup_token: token,
        expires_in_seconds: TOKEN_TTL_MS / 1000,
        ...inspection,
      }));
    } catch (e) {
      if (e instanceof ZipSecurityError) { await zipRejected(req, res, e, buf, 'apps_backup_inspect'); return; }
      res.status(400).json(error(config.nodeId, 'INVALID_BACKUP', (e as Error).message || 'Could not parse the backup'));
    }
  });

  // ── POST /v1/apps/backup/restore — selective restore ──
  router.post('/v1/apps/backup/restore', requireAuth(), requireLocalSession(), requireRole('owner'), unpackLimit, async (req, res) => {
    const body = (req.body ?? {}) as {
      backup_token?: string;
      zip_base64?: string;
      selections?: AppSelection[];
      extensions?: ExtSelection[];
    };
    const { owner, ownerGhii } = await canonicalOwner(req);

    let zip: Buffer | null = null;
    if (typeof body.backup_token === 'string') {
      dropExpired(backupCache);
      const cached = backupCache.get(body.backup_token);
      if (cached && cached.ownerGhii === ownerGhii) zip = cached.zip;
    }
    if (!zip && typeof body.zip_base64 === 'string' && body.zip_base64.length > 0) zip = Buffer.from(body.zip_base64, 'base64');
    if (!zip) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'Provide a valid backup_token from /v1/apps/backup/inspect (or zip_base64). A token ends after 30 minutes, when you inspect another backup, '
        + 'and earlier when many large backups are open on this node; inspect the backup again for a new one.'));
      return;
    }

    const selections = Array.isArray(body.selections) ? body.selections : [];
    const extSelections = Array.isArray(body.extensions) ? body.extensions : [];
    if (selections.length === 0 && extSelections.length === 0) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'selections is empty — nothing to restore'));
      return;
    }
    for (const s of selections) {
      if (s.conflict !== undefined && !['skip', 'append', 'copy'].includes(s.conflict)) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `Invalid conflict mode "${String(s.conflict)}" for "${s.filename}"`));
        return;
      }
    }

    // The app quota, the cortex ceiling and the namespace rule apply as on a publish and an install
    // (QA audit F10b-01); the operator may restore an extension into any namespace, as they may install one.
    const isOperator = await callerOf(req, config.nodeId, storage).operator();
    // Unpacked and restored in one turn, so the content is in memory once and only for that time.
    const archive = zip;
    const done = await oneAtATime(ownerGhii, async () => {
      const parsed = await parseAppsBackup(archive).catch((e: Error) => e);
      if (parsed instanceof Error) return parsed;
      return restoreAppsBackup(storage, { owner, ownerGhii, parsed, selections, extensions: extSelections, config, isOperator });
    });
    if (done instanceof ZipSecurityError) { await zipRejected(req, res, done, archive, 'apps_backup_restore'); return; }
    if (done instanceof Error) {
      res.status(400).json(error(config.nodeId, 'INVALID_BACKUP', done.message || 'Could not parse the backup'));
      return;
    }
    res.json(success(config.nodeId, done));
  });

  return router;
}
