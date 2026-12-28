/**
 * @file src/services/agent/agent-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many agents one account may have (agents.max_per_account, or the number the operator
 *   gave the account), and the one write that stores a new agent within it.
 *
 *   WHAT IS COUNTED. Every agent of the account but the three kinds the node makes by itself: the chat
 *   agent, the app agent and the agents of the operator's own services. A computer's anchor
 *   (agent-record/anchor.ts) does no work, so anchors are counted among themselves, against the same number.
 *
 *   WHAT IS REFUSED. Only a new agent. One that exists is never taken away when the number goes down, and
 *   connecting it again or giving it a new key is no new agent. An operator's account has no limit, as
 *   with the extensions of an account (quota/install-quotas.ts).
 *
 *   ONE EXCEPTION. A home move that the old home confirmed (identity/move-new.ts) brings every agent the
 *   person has, also past the number, and the next new one is refused. The old home has ended the person's
 *   sign-ins by then, so a refusal would leave them without a home on either node. A move the person signs
 *   alone with their move key is refused before it writes anything (agentsLimitRefusal).
 *
 *   ASKED TWICE. agentLimitRefusal() before a code path writes anything, and storeNewAgent() again in the
 *   transaction of the write, under a lock of the account: two requests can both pass the first question at
 *   the last free place, and the hold accountsNow() takes on the account is a shared one on PostgreSQL.
 * @structure AGENT_LIMIT · AgentLimitError · countedAgents() · agentLimitRefusal() · agentsLimitRefusal() ·
 *   storeNewAgent() · storeApprovedAgent()
 * @usage
 *   const full = await agentLimitRefusal({ storage, config }, { owner, name });
 *   if (full) return refuse(full.status, full.code, full.message);
 *   const agent = await storeNewAgent({ storage, config }, account, record);   // throws AgentLimitError
 * @version-history
 *   v1.0.1 — 2026-12-28 — storeNewAgent takes back the note of the default permissions when it stores no
 *     agent, so the next approval of the name gives them; storeApprovedAgent is the part the app agent of a
 *     verified address shares (security review portion 87).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AgentRecord } from '../../storage/types/identity.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { AccountGoneError, type AccountsNow } from '../account/late-write.js';
import { isAnchor } from '../agent-record/anchor.js';
import { CHAT_AGENT_NAME } from '../agent-record/chat-agent-name.js';
import { serviceNameRefusal } from '../operator-services-record/service-key.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { undoPlaceDefault } from './place-agent-scopes.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Named = Pick<AgentRecord, 'name' | 'tags'>;

export const AGENT_LIMIT = 'AGENT_LIMIT';

/** The agent every verified account gets for its apps (routes/ghii/web-verify.ts). */
const APP_AGENT_NAME = 'app';

/** The account has as many agents as it may have. Nothing was stored. */
export class AgentLimitError extends Error {
  readonly code = AGENT_LIMIT;
  /** Read by the global error handler (middleware/fallback-handlers.ts) and by mcp/tool-fault.ts. */
  readonly status = 409;
  readonly answerCode = AGENT_LIMIT;
  constructor(message: string) {
    super(message);
    this.name = 'AgentLimitError';
  }
}

/** Whether the node makes this agent by itself, so the person's number does not count it. */
const madeByNode = (config: AimeatConfig, name: string): boolean =>
  name === CHAT_AGENT_NAME || name === APP_AGENT_NAME || serviceNameRefusal(config, name) !== null;

/** The agents the limit counts, or the anchors, which it counts by themselves. */
export function countedAgents(config: AimeatConfig, agents: readonly Named[], anchors = false): number {
  return agents.filter(a => isAnchor(a) === anchors && !madeByNode(config, a.name)).length;
}

interface AgentLimitRefused { ok: false; status: number; code: typeof AGENT_LIMIT; message: string }

/** Why the account may not get these new agents together, or null when it may. A name it has already is not counted. */
export async function agentsLimitRefusal(deps: Deps, owner: string, names: readonly string[]): Promise<AgentLimitRefused | null> {
  const { storage, config } = deps;
  const { agentsMaxPerAccount: max } = await limitsFor(deps, `${owner}@${config.nodeId}`);
  if (!(max > 0)) return null;
  const has = await loadOwnerAgents(storage, owner);
  const known = new Set(has.map(a => a.name));
  const adds = new Set(names.filter(n => !known.has(n) && !madeByNode(config, n))).size;
  const held = countedAgents(config, has);
  if (adds === 0 || held + adds <= max || isOperatorAccount(await storage.getOwner(owner))) return null;
  return {
    ok: false, status: 409, code: AGENT_LIMIT,
    message: `This account has ${held} agents, and it may have ${max}, so ${adds} more do not fit. Nothing was changed. Bring fewer agents, `
      + 'or remove some on the Agents page, and then try again. The operator of this node sets the limit.',
  };
}

/** Why the account may not get this new agent, or null when it may. An agent the account has already is not asked about. */
export async function agentLimitRefusal(
  deps: Deps, agent: { owner: string; name: string; tags?: string[] },
): Promise<AgentLimitRefused | null> {
  const { storage, config } = deps;
  const { agentsMaxPerAccount: max } = await limitsFor(deps, `${agent.owner}@${config.nodeId}`);
  if (!(max > 0) || madeByNode(config, agent.name)) return null;
  const anchor = isAnchor(agent);
  const held = countedAgents(config, await loadOwnerAgents(storage, agent.owner), anchor);
  if (held < max || isOperatorAccount(await storage.getOwner(agent.owner))) return null;
  const what = anchor ? 'computer connections' : 'agents';
  return {
    ok: false, status: 409, code: AGENT_LIMIT,
    message: `This account has ${held} ${what}, and it may have ${max}. Nothing was created. Remove one you no longer need on the Agents page, `
      + 'and then try again. The operator of this node sets the limit.',
  };
}

/**
 * Store a new agent while its account stands and has room for it. Throws AccountGoneError or
 * AgentLimitError, with nothing stored and no note of its default permissions (storeApprovedAgent).
 */
export async function storeNewAgent(deps: Deps, account: AccountsNow, agent: AgentRecord): Promise<AgentRecord> {
  return storeApprovedAgent(deps, account, agent, async () => {
    const { agentsMaxPerAccount } = await limitsFor(deps, `${agent.owner}@${deps.config.nodeId}`);
    if (agentsMaxPerAccount > 0) await deps.storage.lockAppSpaceWrites(`agents:${agent.owner}`);
    const full = await agentLimitRefusal(deps, agent);
    if (full) throw new AgentLimitError(full.message);
  });
}

/**
 * Store an agent whose approval noted that it had the node's default permissions (place-agent-scopes.ts
 * applyPlaceDefault), while its account stands. `room` is asked in the same transaction. When nothing is
 * stored, the note is taken back once the transaction is over: the next approval of the name gives them.
 * The note of an agent that exists stays. The app agent of a verified address, which no limit counts, is
 * stored with this alone (routes/ghii/web-verify.ts).
 */
export async function storeApprovedAgent(deps: Deps, account: AccountsNow, agent: AgentRecord, room?: () => Promise<void>): Promise<AgentRecord> {
  try {
    return await account.write(async () => {
      await room?.();
      return deps.storage.createAgent(agent);
    });
  } catch (err) {
    if ((err instanceof AgentLimitError || err instanceof AccountGoneError) && !await deps.storage.getAgent(agent.gaii)) {
      await undoPlaceDefault(deps.storage, deps.config, agent.gaii);
    }
    throw err;
  }
}
