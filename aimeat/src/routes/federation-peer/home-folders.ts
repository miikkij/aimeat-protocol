/**
 * @file src/routes/federation-peer/home-folders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The HTTP endpoints of folders shared from a person's own computer (services/folder-share/).
 *   A home computer answers the AIMEAT it joined, and its person decides on their own page what is shared.
 *   The files are downloaded from the joined AIMEAT with GET /v1/reuse/files (routes/reuse/files.ts).
 * @structure
 *   On the home computer, for its person and their agents:
 *   - GET    /v1/home-folders              the folders the person picked, and what is shared
 *   - GET    /v1/home-folders/:id/files    what one folder holds
 *   - PATCH  /v1/home-folders/:id          say or change its terms, and share it
 *   - DELETE /v1/home-folders/:id          end the share
 *   On the home computer, for the AIMEAT it joined (signed):
 *   - GET    /v1/federation/shared-folders[/:folder/files[/:file]]
 *   On the AIMEAT it joined, from the computer (signed):
 *   - POST   /v1/federation/shared-folders/changed
 * @usage registerHomeFolderRoutes(router, config, storage, peers);
 * @version-history
 *   v1.0.1 — 2026-12-25 — The signed routes are declared with their whole path, which the route checks read.
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { requireAuth, requireLocalSession, requireScope } from '../../auth/middleware.js';
import type { AimeatConfig } from '../../config.js';
import { callerOf } from '../../middleware/caller.js';
import { error, success } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { HomeFolderChangeSchema } from '../../models/home-folder-schemas.js';
import { validateBody } from '../../models/schemas.js';
import type { PeerInfo } from '../../services/federation.js';
import { changeFolder, endFolder, folderFiles, folderShares, type FolderChange } from '../../services/folder-share/home.js';
import { syncFolders } from '../../services/folder-share/lists.js';
import { answerFolderAsk } from '../../services/folder-share/wire.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const whole = (v: unknown): number | undefined => (typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : undefined);
/** The signature is over the address; the message says nothing more. */
const NothingMore = z.object({}).strict();

export function registerHomeFolderRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const deps = { config, storage };
  const me = (req: Request) => callerOf(req, config.nodeId, storage);
  const send = (res: Response, out: Awaited<ReturnType<typeof folderShares>>): void => {
    if (out.ok) res.json(success(config.nodeId, out.data));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };

  router.get('/v1/home-folders', requireAuth(), requireLocalSession(), requireScope('storage:read'), async (req, res) => {
    send(res, await folderShares(deps, me(req)));
  });
  router.get('/v1/home-folders/:id/files', requireAuth(), requireLocalSession(), requireScope('storage:read'), async (req, res) => {
    send(res, await folderFiles(deps, me(req), String(req.params.id ?? ''), { q: text(req.query.q), from: whole(req.query.from), limit: whole(req.query.limit) }));
  });
  router.patch('/v1/home-folders/:id', requireAuth(), requireLocalSession(), requireScope('storage:write'), validateBody(HomeFolderChangeSchema, config.nodeId), async (req, res) => {
    send(res, await changeFolder(deps, me(req), String(req.params.id ?? ''), req.body as FolderChange));
  });
  router.delete('/v1/home-folders/:id', requireAuth(), requireLocalSession(), requireScope('storage:write'), async (req, res) => {
    send(res, await endFolder(deps, me(req), String(req.params.id ?? '')));
  });

  // A file of any size is asked in pieces, so the limit is above what one fast connection asks in a minute.
  const asked = [rateLimit({ max: 6000, windowMs: 60_000 }), acceptCredential('shared-folders', { config, storage, peers, from: 'joined' })];
  const answer = async (req: Request, res: Response): Promise<void> => {
    const out = await answerFolderAsk(deps, req.originalUrl);
    if (!out.ok) res.status(out.status).json(error(config.nodeId, out.code, out.message));
    else if ('bytes' in out) res.type('application/octet-stream').send(out.bytes);
    else res.json(success(config.nodeId, out.json));
  };
  // FOLDERS_PATH and FOLDERS_CHANGED_PATH of the contract, written out: the route checks read the source text.
  router.get('/v1/federation/shared-folders', ...asked, answer);
  router.get('/v1/federation/shared-folders/:folder/files', ...asked, answer);
  router.get('/v1/federation/shared-folders/:folder/files/:file', ...asked, answer);

  router.post('/v1/federation/shared-folders/changed', rateLimit({ max: 120, windowMs: 60_000 }), validateBody(NothingMore, config.nodeId), acceptCredential('shared-folders', { config, storage, peers, from: 'home' }), (req, res) => {
    const peer = credentialOf(req, 'shared-folders');
    // The list is asked for over the connection, which may take a while for a large folder.
    syncFolders(deps, peer).catch((err: unknown) => logger.warn('folder-share: the folders of a home computer were not read', { peer: peer.nodeId, error: String(err) }));
    res.status(202).json(success(config.nodeId, { heard: true }));
  });
}
