/**
 * @file src/routes/admin/backups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's backups over REST: the list and what runs now, make one, download one with a
 *   password, bring one here in parts, put one back, remove one. A backup holds the whole server: the
 *   database, the files, the node's key and its settings (services/node-backup/).
 *
 *   WHO. Every route is the operator's. An operator's agent holding operator:admin reads the list and
 *   makes a backup, which stays on the server. Downloading, bringing, restoring and removing are the
 *   operator's own acts: the file holds every person's data and the keys that open it, and a restore
 *   replaces everything.
 * @structure adminBackupsRouter
 * @usage router.use(adminBackupsRouter(config, storage)) in routes/admin.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — A file that cannot be used gets one status and code from download, upload and restore.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { Router, raw, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { createReadStream, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { fromNodeMachine } from '../../auth/loopback-pass.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS, boundedText } from '../../models/input-limits.js';
import { isOwnerInPerson, resolveIdentity } from '../../utils/gaii.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';
import { rawBodyBytes } from '../../utils/raw-body.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../../services/event-bus.js';
import { BackupFileError, backupFileAnswer, backupPasswordProblem, readBackupHeader, resealBackup, type BackupHeader } from '../../services/node-backup/container.js';
import { addUploadPart, backupPath, finishUpload, removeBackup, startUpload } from '../../services/node-backup/folder.js';
import { BACKUPS_DOMAIN, askRestore, backupsView, restartsItself, startBackup } from '../../services/node-backup/desk.js';
import { operatorTrail } from './operator-trail.js';

/** The largest part of an upload. A proxy in front of the server usually lets 64 MB through, some only 8. */
export const UPLOAD_PART_BYTES = 4 * 1024 * 1024;

const DownloadBody = z.object({ password: boundedText(INPUT_LIMITS.id).optional() });
/** `confirm` may be missing here: the answer then says which server's name to send. */
const RestoreBody = z.object({
    confirm: boundedText(INPUT_LIMITS.id).optional(), password: boundedText(INPUT_LIMITS.id).optional(), code: boundedText(INPUT_LIMITS.id).optional(),
});

export function adminBackupsRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const trail = operatorTrail(config, storage);
    const list = [{ description: 'Read the backups and what runs now.', method: 'GET', url: '/v1/admin/backups' }];

    /** The operator themselves, or their own token. Their agent makes backups and does not take them away. */
    const inPerson = (req: Request, res: Response, next: NextFunction) => {
        if (isOwnerInPerson(req.auth)) { next(); return; }
        res.status(403).json(error(config.nodeId, 'PERSON_REQUIRED',
            'A backup holds every person\'s data and the keys that open it, so the operator downloads, brings, restores and removes backups in person, on the Maintenance page or with a token of their own.'));
    };
    const notFound = (res: Response) => res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'There is no such backup in the backup folder.', undefined, undefined, list));
    /** What is wrong with a file, answered as the restore answers it. Any other error is thrown on. */
    const unusable = (res: Response, err: unknown) => {
        if (!(err instanceof BackupFileError)) throw err;
        const { status, code, message } = backupFileAnswer(err);
        res.status(status).json(error(config.nodeId, code, message, undefined, undefined, list));
    };

    router.get('/v1/admin/backups', requireAuth(), requireOperator(storage), async (_req, res) => {
        res.json(success(config.nodeId, { ...await backupsView(config), restarts_itself: restartsItself(), upload_part_bytes: UPLOAD_PART_BYTES }));
    });

    router.post('/v1/admin/backups', requireAuth(), requireOperator(storage), async (req, res) => {
        const out = startBackup(config);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, undefined, undefined, list)); return; }
        trail.node(req.auth!, 'backup', 'make', { backup: out.id });
        res.status(202).json(success(config.nodeId, { started: true, id: out.id }, list));
    });

    // The file as it is when it has a password already; otherwise the body gives one and the file gets
    // it on the way out, because it holds the keys of the server.
    router.post('/v1/admin/backups/:id/download', requireAuth(), requireOperator(storage), inPerson, validateBody(DownloadBody, config.nodeId), async (req, res) => {
        const id = req.params.id as string;
        const path = backupPath(config, id);
        if (!path) { notFound(res); return; }
        let header: BackupHeader;
        try { header = (await readBackupHeader(path)).header; } catch (err) { unusable(res, err); return; }
        const { password } = req.body as z.infer<typeof DownloadBody>;
        const problem = header.encrypted ? null : backupPasswordProblem(password);
        if (problem) {
            res.status(400).json(error(config.nodeId, 'PASSWORD_REQUIRED', problem));
            return;
        }
        trail.node(req.auth!, 'backup', 'download', { backup: id });
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', attachmentDisposition(id));
        res.setHeader('Cache-Control', 'no-store');
        try {
            if (header.encrypted) {
                res.setHeader('Content-Length', String(statSync(path).size));
                await pipeline(createReadStream(path), res);
            } else await resealBackup(path, res, password as string);
        } catch (err) {
            // The answer has begun, so it can only be cut: a cut file is refused by the restore.
            logger.warn('node backup: a download did not finish', { backup: id, error: String(err) });
            res.destroy();
        }
    });

    router.post('/v1/admin/backups/uploads', requireAuth(), requireOperator(storage), inPerson, (_req, res) => {
        res.status(201).json(success(config.nodeId, { upload_id: startUpload(config), part_bytes: UPLOAD_PART_BYTES }));
    });

    router.put('/v1/admin/backups/uploads/:id', requireAuth(), requireOperator(storage), inPerson,
        raw({ type: () => true, limit: UPLOAD_PART_BYTES }), async (req, res) => {
            const part = rawBodyBytes(req.body);
            const offset = Number(req.query.offset);
            if (!part || !Number.isSafeInteger(offset) || offset < 0) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `Send a part of the file as the request body (at most ${UPLOAD_PART_BYTES} bytes), with ?offset= the number of bytes sent before it.`));
                return;
            }
            const out = await addUploadPart(config, req.params.id as string, offset, part);
            if ('problem' in out) {
                res.status(out.problem === 'NO_SUCH_UPLOAD' ? 404 : 409).json(error(config.nodeId, out.problem,
                    out.problem === 'NO_SUCH_UPLOAD' ? 'There is no such upload. Start a new one.' : `The server has ${out.size} bytes of the file. Send the part that begins there.`, undefined, { size: out.size }));
                return;
            }
            res.json(success(config.nodeId, out));
        });

    router.post('/v1/admin/backups/uploads/:id/finish', requireAuth(), requireOperator(storage), inPerson, async (req, res) => {
        try {
            const id = await finishUpload(config, req.params.id as string);
            if (!id) { res.status(404).json(error(config.nodeId, 'NO_SUCH_UPLOAD', 'There is no such upload. Start a new one.')); return; }
            trail.node(req.auth!, 'backup', 'upload', { backup: id });
            emitChange(BACKUPS_DOMAIN);
            res.status(201).json(success(config.nodeId, { id }, list));
        } catch (err) { unusable(res, err); }
    });

    router.post('/v1/admin/backups/:id/restore', requireAuth(), requireOperator(storage), inPerson, validateBody(RestoreBody, config.nodeId), async (req, res) => {
        const id = req.params.id as string;
        const session = req.auth!;
        const out = await askRestore(config, {
            id, ...req.body as z.infer<typeof RestoreBody>,
            from_this_machine: fromNodeMachine(req), asked_by: resolveIdentity(session, config.nodeId),
        }, () => trail.node(session, 'backup', 'restore', { backup: id }));
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, undefined, undefined, list)); return; }
        res.status(202).json(success(config.nodeId, { checking: true, id: out.id, restarts_itself: restartsItself() }, list));
    });

    router.delete('/v1/admin/backups/:id', requireAuth(), requireOperator(storage), inPerson, (req, res) => {
        const id = req.params.id as string;
        if (!removeBackup(config, id)) { notFound(res); return; }
        trail.node(req.auth!, 'backup', 'remove', { backup: id });
        emitChange(BACKUPS_DOMAIN);
        res.json(success(config.nodeId, { removed: id }));
    });

    return router;
}
