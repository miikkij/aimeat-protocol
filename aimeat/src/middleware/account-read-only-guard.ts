/**
 * @file src/middleware/account-read-only-guard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses a writing request in the name of an account the operator keeps read only
 *   (services/account/read-only.ts): 403 ACCOUNT_READ_ONLY with what stays open, and for the person and their
 *   own agents the operator's reason.
 *   Every principal of the account is refused: the person, their agents, their apps and their tokens. A
 *   request that only reads costs no storage read. MCP calls are held in the tool wrapper instead
 *   (mcp/tool-usage-wrap.ts), where the tool is known.
 *
 *   A storage error refuses the request with the error, as it does where the sign-in is read.
 * @structure accountReadOnlyGuard(nodeId, storage)
 * @usage app.use(accountReadOnlyGuard(config.nodeId, () => storage)); after optionalAuth
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import type { NextFunction, Request, Response } from 'express';
import type { Storage } from '../storage/interface.js';
import { openWhenReadOnly, readOnlyRefusal } from '../services/account/read-only.js';
import { isGEAI, resolveIdentity } from '../utils/gaii.js';
import { error } from './envelope.js';
import { isMcpEndpoint } from './mcp-endpoints.js';

export function accountReadOnlyGuard(nodeId: string, storage: () => Pick<Storage, 'getOwner'> | null) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const auth = req.auth;
    const store = storage();
    if (!auth || auth.anonymous || !store || isMcpEndpoint(req.path) || openWhenReadOnly(req.method, req.path, req.body)) {
      next();
      return;
    }
    const refused = await readOnlyRefusal(store, resolveIdentity(auth, nodeId), !auth.roles?.includes('app') && !isGEAI(auth.sub));
    if (refused) res.status(403).json(error(nodeId, refused.code, refused.message, 403, refused.details));
    else next();
  };
}
