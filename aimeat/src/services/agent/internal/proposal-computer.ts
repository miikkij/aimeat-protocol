/**
 * @file src/services/agent/internal/proposal-computer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the owner's computers a proposed agent is for, and what to say when nothing on it
 *   would start the agent. Moved out of proposals.ts.
 * @structure chooseComputer()
 * @usage const computer = await chooseComputer(ctx, owner, input); if (!computer.ok) return computer;
 * @version-history
 *   v1.0.0 — 2026-12-29 — Moved from proposals.ts. A crew file is refused on a computer the operator runs
 *     for the account (consumer accounts phase 9).
 */
import { findConnector, listConnectors, type RegistryContext } from '../../connector/registry.js';
import type { CrewDefWarning } from '../../crews/def-warnings.js';

type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

/** The computer a proposal names, or none; refused when the name is nobody's, or the computer cannot take the agent. */
export async function chooseComputer(
  ctx: RegistryContext, owner: string, input: { connector?: unknown; crew_file?: unknown; crew_def?: unknown },
): Promise<{ ok: true; installId: string | null; connectorName: string | null; warnings: CrewDefWarning[] } | Fail> {
  // WHICH MACHINE, when the proposer says. Resolved now to the install id, so the owner approves a
  // machine and not a name that could mean another one by then. A name nobody has is refused
  // before anything is written, and the refusal lists what there is to choose from.
  let installId: string | null = null;
  let connectorName: string | null = null;
  let chosenRunsCrews = false;
  const askedConnector = typeof input.connector === 'string' ? input.connector.trim() : '';
  if (askedConnector) {
    const hit = await findConnector(ctx, owner, askedConnector);
    if (hit === 'ambiguous') {
      return fail(400, 'AMBIGUOUS_CONNECTOR',
        `More than one of this account's connectors is called "${askedConnector}". Name it by its id (GET /v1/agents/v2/connectors).`);
    }
    if (!hit) {
      const known = (await listConnectors(ctx, owner)).map(c => c.name ?? c.id);
      return fail(400, 'UNKNOWN_CONNECTOR', known.length
        ? `This account has no connector called "${askedConnector}". It has: ${known.join(', ')}.`
        : `This account has no connector yet, so none can be named. Leave connector out, and the agent goes to the first one that connects.`);
    }
    if (hit.hosted && input.crew_file === true) {
      return fail(400, 'HOSTED_COMPUTER', `${hit.name ?? 'That computer'} is kept by the people who run this server, and nobody puts a crew file on it. Send crew_def, a definition the agent reads from this server, or name the person's own computer.`);
    }
    installId = hit.id;
    connectorName = hit.name;
    chosenRunsCrews = hit.runs_crews;
  }
  // A definition runs only where crewaimeat runs it: said now, so the owner does not approve an agent
  // nothing will ever start (seen on a Linux computer with the connector alone, 2026-12-20).
  const computerWarnings: CrewDefWarning[] = [];
  if (input.crew_def) {
    if (installId && !chosenRunsCrews) {
      computerWarnings.push({
        code: 'COMPUTER_RUNS_NO_CREWS',
        message: `The computer ${connectorName ?? installId} has not said that it runs crew definitions, so nothing on it will start this agent. Choose a computer that runs crewaimeat, or install crewaimeat on this one by its README (github.com/miikkij/crewaimeat).`,
      });
    } else if (!installId && !(await listConnectors(ctx, owner)).some(c => c.runs_crews)) {
      computerWarnings.push({
        code: 'NO_CREW_COMPUTER',
        message: 'None of your computers has said that it runs crew definitions, so this agent waits until one does. Install crewaimeat on a computer by its README (github.com/miikkij/crewaimeat); it connects the computer itself.',
      });
    }
  }
  return { ok: true, installId, connectorName, warnings: computerWarnings };
}
