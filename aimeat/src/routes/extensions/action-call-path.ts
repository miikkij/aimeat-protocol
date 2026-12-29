/**
 * @file src/routes/extensions/action-call-path.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/extensions/:name/actions/:actionId answers 404 with the address an action is
 *   called at. That path has GET and PATCH only (read and patch the action's script, routes/extensions/
 *   crud.ts); a builder who posted an action call there got a bare 404 and no way forward (curated
 *   appdev pitfall callext-path). Nothing is read or written: the answer is the same for every name.
 * @structure actionCallPathRefusal(name, actionId) · registerExtensionActionCallPathRoute(router, config)
 * @usage registerExtensionActionCallPathRoute(router, config) in routes/extensions.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, G2).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import { requireAuth, requireAnyScope } from '../../auth/middleware.js';
import { error } from '../../middleware/envelope.js';

const PITFALL = 'callext-path';

/** The teaching 404: where the action is called, and the curated pitfall that says so. */
export function actionCallPathRefusal(name: string, actionId: string): {
  code: 'NOT_FOUND'; message: string; details: { call_url: string; pitfall: string; url: string };
} {
  const callUrl = `/v1/ext/${encodeURIComponent(name)}/${encodeURIComponent(actionId)}`;
  return {
    code: 'NOT_FOUND',
    message: `Actions are not called here: this path only reads (GET) and patches (PATCH) an action's script. `
      + `Call the action at POST ${callUrl} (an instance: /v1/ext/{name}/{instanceId}/{actionId}); `
      + 'from an app page, AIMEAT.data.action(name, actionId, input).',
    details: { call_url: callUrl, pitfall: PITFALL, url: `/v1/appdev/pitfalls/${PITFALL}` },
  };
}

export function registerExtensionActionCallPathRoute(router: Router, config: AimeatConfig): void {
  // Whoever may call an action (ext:invoke) or manage one (ext:write) is told where actions are called.
  router.post('/v1/extensions/:name/actions/:actionId', requireAuth(), requireAnyScope('ext:invoke', 'ext:write'), (req, res) => {
    const out = actionCallPathRefusal(req.params.name as string, req.params.actionId as string);
    res.status(404).json(error(config.nodeId, out.code, out.message, 404, out.details,
      [{ description: 'Call the action', method: 'POST', url: out.details.call_url }]));
  });
}
