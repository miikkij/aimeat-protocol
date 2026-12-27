/**
 * @file src/services/crews/runtime-presence.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a crew runtime runs an agent: the program on its computer that loads a JSON
 *   crew definition, checks it (`crew.validate`) and runs a trial (`crew.try`). Today that program is
 *   crewaimeat. The Crew tab, the crew routes and the `aimeat_crew_*` MCP tools ask this before they
 *   offer or ask anything, so an agent that no crew runtime will ever run is not offered a definition
 *   editor that cannot work.
 *
 *   WHAT WAS WRONG. Every agent had the Crew tab. The tab only knew whether the agent was on the
 *   tunnel, so an agent in a chat client over MCP read "not connected, start aimeat connect serve",
 *   and an agent that a plain connector held for Claude Code read "connected" while every check
 *   failed with CREW_RUNTIME_MISSING. Neither can ever run a crew definition.
 *
 *   THE EVIDENCE IS THE COMPUTER'S OWN WORD. A connector cannot see which program it hands its
 *   agents to; the program says what it does when it starts the connector (AIMEAT_RUNTIME_FEATURES,
 *   sent as X-AIMEAT-Features, kept on the computer's row in connector/registry.ts). A computer whose
 *   list names `crew_def` runs crew definitions. Until every crewaimeat sends that name, a list that
 *   names one of crewaimeat's own feature names is read as the same evidence: only crewaimeat sends
 *   them, and it has sent them since 2026-10-12. A computer that sent no list said nothing, and
 *   nothing is not read as yes.
 *
 *   WHICH COMPUTER. The one that holds the agent, or the one the agent was ordered to and has not
 *   enrolled on yet (registry.ts agentInstalls). An agent with no key and no order goes to whichever
 *   of the owner's computers connects next, so it counts as run when the owner has a computer that
 *   runs crews.
 *
 *   READ, NEVER STORED. An agent can move to another computer, and a computer can be updated; the
 *   answer is derived at every read from the registry record and the tunnel roster, so it cannot go
 *   stale.
 *   WHO SEES THE COMPUTER. `present` and `reason` go to everyone who reads the agent; the computer's
 *   name and id go only to the connector list's audience (callerSeesComputers), as the agent list's
 *   `install_id` does.
 * @structure CREW_DEF_FEATURE · runsCrews(features) · CrewRuntimeView · crewRuntimesFor() ·
 *   callerSeesComputers() · viewForReader() · crewRuntimeOf() · crewRuntimeAbsentRefusal()
 * @usage
 *   const of = await crewRuntimesFor({ config, storage }, owner);
 *   const view = of(agent);   // { present, reason, computer }
 * @version-history
 *   v1.4.0 -- 2026-12-20 -- The view carries `features`, what the runtime's program declared, so the
 *     Crew tab offers the run budget only to a runtime that says `run_budget`; an app grant and an
 *     ecosystem app get it empty, as they get no computer (change-prover run)
 *     (wish-agentin-crew-v-lilehti-n-ytt-ajojen-kulutuksen-ja-ajon-katon).
 *   v1.3.0 -- 2026-12-20 -- runsCrews and CREW_DEF_FEATURE moved unchanged to crew-features.ts, which
 *     the connector registry reads too; re-exported here.
 *   v1.2.0 -- 2026-12-20 -- A live connection that names no computer is read by the features it
 *     declared, as a named one is; it read "did not say" whatever it said.
 *   v1.1.0 -- 2026-12-20 -- The computer is left out for an app grant and an ecosystem app, which the
 *     connector list refuses (callerSeesComputers, viewForReader); an ecosystem app read the owner's
 *     computer names and install ids through `crew_runtime.computer` (change-prover run).
 *   v1.0.0 -- 2026-12-20 -- Initial (wish-crew-valikot-vain-koneelle-jolla-crewaimeat-ajaa-agenttia).
 */
import type { AgentRecord } from '../../storage/interface.js';
import { listConnectors, type ConnectorView, type RegistryContext } from '../connector/registry.js';
import { connectedDaemons } from '../node/connected-daemons.js';
import { nodeContext } from '../node/context.js';
import { runsCrews } from '../crews-record/crew-features.js';

// The decision on a computer's features lives in crew-features.ts; re-exported for the callers here.
export { CREW_DEF_FEATURE, runsCrews } from '../crews-record/crew-features.js';

/**
 * Why the answer is what it is:
 *   computer_runs_crews   the agent's computer said it runs crew definitions
 *   computer_waiting      the agent has no key yet, and a computer of the owner's that runs crews will take it
 *   computer_did_not_say  the agent is on a computer (or the tunnel) that never said it runs crew definitions
 *   no_computer           no computer holds the agent: it works in a chat client or over the API
 */
export type CrewRuntimeReason = 'computer_runs_crews' | 'computer_waiting' | 'computer_did_not_say' | 'no_computer';

export interface CrewRuntimeView {
  /** True when a crew runtime runs the agent, or will when the agent starts. */
  present: boolean;
  reason: CrewRuntimeReason;
  /** The computer the answer is about, by its id and the owner's name for it; null when there is none. */
  computer: { id: string; name: string | null } | null;
  /**
   * The feature names the program on that computer declared (X-AIMEAT-Features), verbatim; empty when
   * it declared none or there is no computer. A page offers a field the runtime acts on only when its
   * name is here (`run_budget`: the definition's run budget, crews/internal/consumption.ts).
   */
  features: string[];
}

const computerOf = (c: ConnectorView) => ({ id: c.id, name: c.name });
const featuresOf = (f: readonly string[] | null | undefined): string[] => (Array.isArray(f) ? f.filter((x): x is string => typeof x === 'string') : []);

/** No key yet: the agent has never enrolled on a computer. */
const keyless = (a: AgentRecord) => !a.enrolledAt && !a.publicKey;

/**
 * Read the owner's computers once, and answer the function that gives one agent its view. The
 * computers come from one memory record and the tunnel roster (registry.ts listConnectors), so a
 * list of any length costs one read.
 */
export async function crewRuntimesFor(ctx: RegistryContext, owner: string): Promise<(agent: AgentRecord) => CrewRuntimeView> {
  const computers = await listConnectors(ctx, owner);
  const holder = new Map<string, ConnectorView>();
  for (const c of computers) {
    for (const n of c.waiting) holder.set(n, c);
    for (const n of c.agents) holder.set(n, c);
  }
  const crewComputer = computers.find(c => runsCrews(c.features)) ?? null;
  const tunnel = nodeContext().tunnel;
  // A connection that names no computer (a connector older than install ids) is not in the registry,
  // but it still said what its program does: the agents it holds are read by that.
  const unnamedFeatures = new Map<string, readonly string[] | null>();
  for (const d of connectedDaemons(owner)) {
    if (d.installId) continue;
    for (const p of d.principals) unnamedFeatures.set(p, d.features ?? null);
  }
  return (agent) => {
    const c = holder.get(agent.name);
    if (c) {
      return runsCrews(c.features)
        ? { present: true, reason: 'computer_runs_crews', computer: computerOf(c), features: featuresOf(c.features) }
        : { present: false, reason: 'computer_did_not_say', computer: computerOf(c), features: featuresOf(c.features) };
    }
    if (keyless(agent) && crewComputer) {
      return { present: true, reason: 'computer_waiting', computer: computerOf(crewComputer), features: featuresOf(crewComputer.features) };
    }
    // On the tunnel through a connector that names no computer: read what that connection said.
    if (tunnel?.isConnected(agent.gaii)) {
      const said = unnamedFeatures.get(agent.gaii);
      return runsCrews(said)
        ? { present: true, reason: 'computer_runs_crews', computer: null, features: featuresOf(said) }
        : { present: false, reason: 'computer_did_not_say', computer: null, features: featuresOf(said) };
    }
    return { present: false, reason: 'no_computer', computer: null, features: [] };
  };
}

/**
 * Whether a caller may read which computer holds an agent: the audience of the connector list
 * (GET /v1/agents/v2/connectors), the owner and the owner's own agents. How an account's computers
 * are set up is not an app grant's or an ecosystem app's to read, so for them the view keeps
 * `present` and `reason` and loses the computer.
 */
export function callerSeesComputers(roles: readonly string[]): boolean {
  return !roles.some(r => r === 'app' || r === 'ecosystem');
}

/**
 * The view as this reader may have it: without the computer, and without what the computer's program
 * declared (the connector list carries the same `features`), for a reader who may not see computers.
 */
export function viewForReader(view: CrewRuntimeView, seesComputers: boolean): CrewRuntimeView {
  return seesComputers ? view : { ...view, computer: null, features: [] };
}

/** One agent's view. */
export async function crewRuntimeOf(ctx: RegistryContext, agent: AgentRecord): Promise<CrewRuntimeView> {
  return (await crewRuntimesFor(ctx, agent.owner))(agent);
}

/**
 * The refusal for asking an agent's crew runtime when none runs the agent. It says what the person
 * can do: install crewaimeat on the computer, or move the agent to a computer that has it.
 */
export function crewRuntimeAbsentRefusal(agent: AgentRecord, seen: CrewRuntimeView, seesComputers = true) {
  const view = viewForReader(seen, seesComputers);
  const who = agent.displayName ?? agent.name;
  const where = view.computer?.name ? `the computer "${view.computer.name}"` : 'its computer';
  const message = view.reason === 'no_computer'
    ? `${who} does not run on a computer of yours, so no crew runtime can check or run a crew definition for it. A crew definition needs crewaimeat: make the agent for a computer that runs crewaimeat in Settings & Controls > Agents.`
    : `${who} runs on ${where}, which has not said it runs crew definitions. Install or update crewaimeat on that computer and start it again, or move the agent to a computer that runs crewaimeat.`;
  return { ok: false as const, status: 409, code: 'CREW_RUNTIME_ABSENT', message, details: { crew_runtime: view } };
}
