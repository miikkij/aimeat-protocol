/**
 * @file src/services/connector/program-decision.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's decision on one program of one connector: recorded on the connector's row,
 *   and the connector told over its tunnel so it acts at once instead of at its next start.
 *
 *   Its own file so the approval request's applier (publish-decisions/internal/apply-connector-program.ts) and
 *   the direct route (connector-programs.ts) record a decision the same way, without an import cycle
 *   through the request store.
 *
 *   THE MACHINE DECIDES WHAT RUNS. The node sends no command: the delivery names the connector and
 *   nothing else, and each agent on it reports again and reads the decisions back
 *   (cli/connect/program-report.ts), acting only on a hash it holds itself.
 * @structure PROGRAMS_DECIDED · recordProgramDecision · tellConnector
 * @usage await recordProgramDecision(ctx, owner, installId, hash, 'allowed');
 * @version-history
 *   v1.2.0 — 2026-12-17 — A decision keeps the agent whose report filed the question (ProgramAsk.agent;
 *     decision 2026-12-17, F-9a22ea9dc4).
 *   2026-12-29 — No program is allowed on a computer the operator runs for the account (consumer accounts phase 9).
 *   v1.1.0 — 2026-12-16 — The decisions are kept within PROGRAM_ASKS_MAX (programs-view.ts
 *     boundProgramAsks; security review portion 21, F-9fedb13a90).
 *   v1.0.0 — 2026-10-31 — Initial (wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { mutateConnector, principalsOnConnector } from './registry.js';
import { isHostedComputer } from '../computer-record/hosted.js';
import { boundProgramAsks } from './programs-view.js';
import { emitChange, emitDelivery } from '../event-bus.js';
import { logger } from '../../utils/logger.js';

/** The delivery kind a connector hears when the owner decided on one of its programs. */
export const PROGRAMS_DECIDED = 'connector.programs_decided';

type Ctx = { config: AimeatConfig; storage: Storage };

/** Tell every agent on the connector, so each reports again and reads its decision back. */
export function tellConnector(owner: string, installId: string): void {
  const at = Date.now();
  for (const target of principalsOnConnector(owner, installId)) {
    emitDelivery({ target, kind: PROGRAMS_DECIDED, id: `connector-programs/${installId}/${at}`, payload: { type: PROGRAMS_DECIDED, event: PROGRAMS_DECIDED, connector: installId } });
  }
}

/**
 * Record the owner's decision on the programs under `hash` on connector `installId`, and tell the
 * connector. False when the connector is not the owner's, reports no programs under that hash, or is a
 * hosted computer and the decision is to allow.
 */
export async function recordProgramDecision(
  ctx: Ctx, owner: string, installId: string, hash: string, decision: 'allowed' | 'declined',
): Promise<boolean> {
  // The operator decides what runs on a computer it keeps for the account (computer-record/hosted.ts).
  if (decision === 'allowed' && await isHostedComputer(ctx, owner, installId)) return false;
  const done = await mutateConnector(ctx, owner, installId, (rec) => {
    if (!Object.values(rec.programs ?? {}).some(p => p.hash === hash)) return { write: false, result: false };
    // The agent whose report filed the question stays with the decision that answers it (F-9a22ea9dc4).
    const agent = rec.program_asks?.[hash]?.agent ?? null;
    rec.program_asks = boundProgramAsks({ ...(rec.program_asks ?? {}), [hash]: { decision, decided_at: new Date().toISOString(), request_id: null, agent } }, rec.programs ?? {});
    return { write: true, result: true };
  });
  if (!done) return false;
  logger.info('Connector program decided', { event: 'connector.program_decided', owner, connector: installId, hash, decision });
  tellConnector(owner, installId);
  emitChange('agents');
  return true;
}
