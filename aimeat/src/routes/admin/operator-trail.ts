/**
 * @file src/routes/admin/operator-trail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator trail of an admin route whose act has no service function of its own. A route
 *   calls it after the act, with the session that asked for it, so each line names the exact principal:
 *   the operator in person, or the operator's agent. The records themselves are services/operator-record/access-audit.ts.
 * @structure OperatorTrail · operatorTrail(config, storage)
 * @usage
 *   const trail = operatorTrail(config, storage);
 *   trail.node(req.auth!, 'maintenance', 'on', { message });
 *   await trail.account(req.auth!, msm.registeredBy, { area: 'msm', action: 'delete', subject: name });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-337154b7e4 and the others of the trail).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { resolveIdentity } from '../../utils/gaii.js';
import {
  operatorActor, recordOperatorAction, recordOperatorNodeAct, type OperatorAction, type OperatorNodeAct,
} from '../../services/operator-record/access-audit.js';

/** The request's verified session, `req.auth`. */
type Session = Parameters<typeof resolveIdentity>[0];

export interface OperatorTrail {
  /** An act on the node itself: the operator's usage history, the log and the monitoring export. */
  node(session: Session, area: string, action: string, meta?: OperatorNodeAct['meta']): void;
  /**
   * An act in the account of `whose` (an account name or any principal of the account): the same, and a
   * line on that person's account feed. Nothing for the operator's own account.
   */
  account(session: Session, whose: string, act: Pick<OperatorAction, 'area' | 'action' | 'subject' | 'data'>): Promise<void>;
}

export function operatorTrail(config: AimeatConfig, storage: Storage): OperatorTrail {
  const actor = (session: Session) => operatorActor(resolveIdentity(session, config.nodeId));
  return {
    node(session, area, action, meta) {
      recordOperatorNodeAct({ ...actor(session), area, action, ...(meta ? { meta } : {}) });
    },
    async account(session, whose, act) {
      await recordOperatorAction(storage, config, {
        ...actor(session), ownerOf: whose.includes('@') ? whose : `${whose}@${config.nodeId}`, ...act,
      });
    },
  };
}
