/**
 * @file src/routes/help/tours.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/prompts/tours/sections and /sections/:id — the guided tours of this node's own
 *   pages, the HTTP half of aimeat_handbook_get { tier: "tours" | "tours/<id>" }. The connector's MCP
 *   tool and the CLI dispatch call these; the node's own MCP tool reads the same service
 *   (services/handbooks/page-tours.ts), so the interfaces cannot answer differently. Public, like the page
 *   code and the locale files the tours come from.
 * @structure registerToursPrompt(router, config)
 * @usage registerToursPrompt(router, config);   // BEFORE /v1/prompts/:tier
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import { success, error } from '../../middleware/envelope.js';
import { sendPlainText } from '../../middleware/plain-text.js';
import { pageTourParts, pageTourPiece, pageTourPieceIds } from '../../services/handbooks/page-tours.js';

export function registerToursPrompt(router: Router, config: AimeatConfig): void {
  router.get('/v1/prompts/tours/sections', (_req, res) => {
    res.json(success(config.nodeId, { parts: pageTourParts(config.baseUrl) }, [
      { description: 'One part by id', method: 'GET', url: '/v1/prompts/tours/sections/{id}' },
    ]));
  });

  router.get('/v1/prompts/tours/sections/:id', (req, res) => {
    const id = req.params.id as string;
    const piece = pageTourPiece(id, config.baseUrl);
    if (!piece) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND',
        'The guided tours have no part "' + id + '". They have: ' + pageTourPieceIds().join(', ')
        + ' (aimeat_handbook_get tiers "tours" and "tours/<id>").'));
      return;
    }
    if (req.query.format === 'txt') {
      sendPlainText(res, piece.text);
      return;
    }
    res.json(success(config.nodeId, { id: piece.id === 'start' ? 'tours' : 'tours/' + piece.id, kind: 'part', prompt: piece.text }, [
      { description: 'The list of parts', method: 'GET', url: '/v1/prompts/tours/sections' },
    ]));
  });
}
