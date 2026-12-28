/**
 * @file src/routes/prompts/atelier-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/prompts/build-app-atelier-2: the build specification of Atelier 2, for a new app that
 *   keeps records. The bare address answers its first part, which is the whole text a builder reads before the
 *   app is open; the other sections are read one at a time.
 *
 *   A module of its own beside ../prompts-atelier.ts, because the two specifications change apart.
 * @structure registerAtelier2Prompt(router, config, storage)
 * @usage registerAtelier2Prompt(router, config, storage);   // BEFORE /v1/prompts/:tier
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import type { Request, Response, Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { sendPlainText } from '../../middleware/plain-text.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { ATELIER_2_SECTIONS, atelier2Piece, atelier2PieceIds, buildAtelier2SpecToken } from '../../services/builder/atelier-2-prompt.js';

/** Public, as the first specification is: build guidance, not a secret. ?format=txt answers plain text. */
export function registerAtelier2Prompt(router: Router, config: AimeatConfig, storage: Storage): void {
  // Who reads the Design Book's map in section `book`: the signed-in caller, else nobody.
  const readerOf = (req: Request): string | null =>
    req.auth && !isAnonymousPrincipal(req.auth) ? resolveIdentity(req.auth, config.nodeId) : null;

  const send = async (req: Request, res: Response, id: string): Promise<void> => {
    const piece = await atelier2Piece(id, config, storage, readerOf(req));
    if (!piece) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `The Atelier 2 build specification has no section "${id}". It has: ${atelier2PieceIds().join(', ')}.`));
      return;
    }
    if (req.query.format === 'txt') { sendPlainText(res, piece.text); return; }
    res.json(success(config.nodeId, { id: 'build-app-atelier-2/' + piece.id, prompt: piece.text, spec_token: buildAtelier2SpecToken() }, [
      { description: 'The working app to copy first', method: 'GET', url: '/v1/app-templates/shell-records' },
      { description: 'One section by id', method: 'GET', url: '/v1/prompts/build-app-atelier-2/sections/{id}' },
      { description: 'Publish the finished app (pass spec_token)', method: 'POST', url: '/v1/apps' },
    ]));
  };

  router.get('/v1/prompts/build-app-atelier-2/sections', (_req, res) => {
    res.json(success(config.nodeId, { sections: [{ id: 'start', when: 'The whole text to read before the app is open.' }, ...ATELIER_2_SECTIONS], spec_token: buildAtelier2SpecToken() }, [
      { description: 'One section by id', method: 'GET', url: '/v1/prompts/build-app-atelier-2/sections/{id}' },
    ]));
  });
  router.get('/v1/prompts/build-app-atelier-2/sections/:id', (req, res) => send(req, res, req.params.id as string));
  router.get('/v1/prompts/build-app-atelier-2', (req, res) => send(req, res, typeof req.query.part === 'string' && req.query.part ? req.query.part : 'start'));
}
