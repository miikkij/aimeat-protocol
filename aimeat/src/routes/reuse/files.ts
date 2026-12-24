/**
 * @file src/routes/reuse/files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/reuse/files/:token[/:file]: a file of a folder on somebody's own computer, for the
 *   account that took it. The address is the credential, for a day, and every download asks again whether
 *   the folder is shared with that account (services/folder-share/transfer.ts). The file passes through
 *   piece by piece and is always saved, never shown as a page of this origin: the person's program opens it.
 * @structure reuseFilesRouter(config, storage)
 * @usage router.use(reuseFilesRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { Router, type Request, type Response } from 'express';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AimeatConfig } from '../../config.js';
import { error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { describeDownload, openDownload } from '../../services/folder-share/transfer.js';
import type { Storage } from '../../storage/interface.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';
import { logger } from '../../utils/logger.js';

export function reuseFilesRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const deps = { config, storage };
    const serve = async (req: Request, res: Response): Promise<void> => {
        const token = String(req.params.token ?? '');
        const file = req.params.file === undefined ? undefined : String(req.params.file);
        res.setHeader('Cache-Control', 'private, no-store');
        // A question about the size asks nothing of the computer and counts nothing.
        const out: Awaited<ReturnType<typeof openDownload | typeof describeDownload>> = req.method === 'HEAD' ? await describeDownload(deps, token, file) : await openDownload(deps, token, file, { range: req.headers.range, ifRange: req.headers['if-range'] as string | undefined });
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        const d = out.data;
        res.status(d.partial ? 206 : 200);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Content-Disposition', attachmentDisposition(d.name));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('ETag', d.etag);
        res.setHeader('Content-Length', String(d.to - d.from + 1));
        if (d.partial) res.setHeader('Content-Range', `bytes ${d.from}-${d.to}/${d.size}`);
        const stream = 'stream' in d ? d.stream as Readable : null;
        if (!stream) { res.end(); return; }
        try {
            await pipeline(stream, res);
        } catch (err) {
            // The reader left, or the computer went away: the connection ends short of Content-Length, which the reader sees.
            logger.info('reuse: a download of a shared file ended early', { error: String(err) });
        }
    };
    const limit = rateLimit({ max: 600, windowMs: 60_000 });
    router.get('/v1/reuse/files/:token', limit, serve);
    router.get('/v1/reuse/files/:token/:file', limit, serve);
    return router;
}
