/**
 * @file src/services/crews/tool-limit-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's notification when a tool limit of their crew definition (`tool_limits`)
 *   first refuses a call, once per published revision. The node sends it from the run rollup the
 *   agent's runtime writes, so the agent needs no `notifications:send` of its own. It goes to the
 *   bell and to push as the owner's settings say, never by email.
 *
 *   ONE NOTICE, NEVER TWO. A runtime from before this file sends its own notice with aimeat_notify.
 *   So the node notifies only for a run the runtime leaves to it, on two declarations:
 *     1. node to runtime: `node_features` of GET /v1/agents/:name/crew names `tool_limit_notice`;
 *     2. runtime to node: the run in `recent[]` carries `tool_limits_notice: {by: "node", revision}`,
 *        and the runtime then sends nothing itself.
 *   A run without the second field is the runtime's own to tell. Agreed with crewaimeat on
 *   2026-12-22 (spec doc-mxjmoayizfx0, section 12).
 *
 *   ONCE PER REVISION. What was told is a service record of the account (services/service-records.ts),
 *   which no agent and no app writes, changed on its version: two runs that end together give one
 *   notice. A run of a revision that is no longer live is not told: the owner has changed the
 *   definition since. `publishedAt` is part of what is remembered, because an agent made again under
 *   the same name starts its revisions from 1.
 *
 *   WHAT THE AGENT'S RECORDS MAY DECIDE. The rollup and the definition are both records the agent can
 *   write, and it may hold no `notifications:send`. So the words are the node's: a tool is named only
 *   when its id has the form of one (TOOL_ID), a notice whose tools have none points to the Crew tab
 *   instead, and an agent causes at most MAX_NOTICES_A_DAY of them, whatever revisions it writes.
 *
 *   A REMOVAL WHILE A NOTICE IS IN PROGRESS. The notice is written after the memory write has answered.
 *   An account erasure waits for the ones in progress and none starts until it is over
 *   (holdToolLimitNoticesForErasure). After the told record is written the agent must still exist,
 *   otherwise the record is removed again: removeAgent deletes the agent first and the record after.
 * @structure TOOL_LIMIT_NOTICE_FEATURE · NODE_CREW_FEATURES · isRunStatsKey() · tellToolLimitReached() ·
 *   forgetToolLimitNotice() · holdToolLimitNoticesForErasure()
 * @usage if (isRunStatsKey(evt.key)) await tellToolLimitReached({ storage, config }, evt.ownerGaii, evt.key);
 * @version-history
 *   v1.0.0 -- 2026-12-22 -- Initial (wish-ty-kalun-k-ytt-raja-tool-limits-solmun-puoli).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf, parseGAII } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { serviceRecords } from '../service-records.js';
import { RUN_STATS_KEY, recentRunsOf, toolLimitsOf } from './consumption.js';
import { asObject, unwrapEnvelope, type CrewDefEnvelope } from './def-envelope.js';
import { crewKeysFor } from './def-store.js';

/** What a runtime looks for in `node_features` before it leaves the notice to the node. */
export const TOOL_LIMIT_NOTICE_FEATURE = 'tool_limit_notice';

/** What this node does for a crew runtime, as GET /v1/agents/:name/crew declares it. */
export const NODE_CREW_FEATURES: readonly string[] = [TOOL_LIMIT_NOTICE_FEATURE];

/** The form of a tool id: `web`, `article_fetch`, `mcp:orders`. Anything else is not repeated to the owner. */
const TOOL_ID = /^[A-Za-z0-9_-]{1,40}(:[A-Za-z0-9_-]{1,40})?$/;
/** How many tools one notice names; the Crew tab has them all. */
const MAX_NAMED_TOOLS = 5;
/** How many of these notices one agent can cause in 24 hours. */
const MAX_NOTICES_A_DAY = 5;
const DAY_MS = 86_400_000;

/** The accounts whose erasure runs now, and the notices in progress an erasure waits for. */
// process-local: an erasure waits only for the notices this process is sending, as for every write buffer (services/erasure/holds.ts).
const erasing = new ErasureHolds();

/** The revision the owner was last told about, and when notices went out in the last 24 hours. One record per agent, by the agent's name. */
interface ToldRevision { revision: number; publishedAt: string; sent: string[] }

const parseTold = (v: unknown): ToldRevision | null => {
  const o = asObject(v);
  return o && typeof o.revision === 'number' && typeof o.publishedAt === 'string' && Array.isArray(o.sent)
    ? { revision: o.revision, publishedAt: o.publishedAt, sent: o.sent.filter((s): s is string => typeof s === 'string') } : null;
};
const toldRecords = (storage: Storage) => serviceRecords<ToldRevision>(storage, 'crew-tool-limit-told.', { parse: parseTold });

/** Whether a written key can be a run rollup: the check every memory write pays, so it reads nothing. */
export function isRunStatsKey(key: string): boolean {
  return key.startsWith('agents.') && key.endsWith('.statistics.custom.runs');
}

/** The tools of the live definition whose limit a run left to the node reached, with their limits. */
function reachedTools(rollup: unknown, live: CrewDefEnvelope): Array<[string, number]> {
  const limits = asObject(live.doc.tool_limits);
  if (!limits) return [];
  const reached = new Set<string>();
  for (const run of recentRunsOf(rollup)) {
    const left = asObject(run.tool_limits_notice);
    if (left?.by !== 'node' || left.revision !== live.revision) continue;
    for (const id of Object.keys(toolLimitsOf(run) ?? {})) reached.add(id);
  }
  return Object.entries(limits)
    .filter((e): e is [string, number] => reached.has(e[0]) && Number.isSafeInteger(e[1]));
}

/**
 * Tell the owner that a tool limit was reached, when the rollup just written says so and they have
 * not been told about this revision. True when a notice was sent.
 */
export function tellToolLimitReached(deps: NoticeDeps, agentGaii: string, key: string): Promise<boolean> {
  if (erasing.covers(agentGaii)) return Promise.resolve(false);
  return erasing.track(tell(deps, agentGaii, key));
}

type NoticeDeps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };

async function tell({ storage, config }: NoticeDeps, agentGaii: string, key: string): Promise<boolean> {
  const agent = parseGAII(agentGaii);
  // The rollup counts only in the namespace of the agent it is about, on this node.
  if (!agent || agent.node !== config.nodeId || key !== RUN_STATS_KEY(agent.agent)) return false;
  const [rollup, liveRec] = await Promise.all([
    storage.getMemory(agentGaii, key),
    storage.getMemory(agentGaii, crewKeysFor(agent.agent).base),
  ]);
  const live = liveRec ? unwrapEnvelope(liveRec.value, agent.agent) : null;
  if (!rollup || !live || live.revision < 1) return false;
  const reached = reachedTools(rollup.value, live);
  if (!reached.length) return false;

  const owner = ownerGhiiOf(agentGaii);
  const told = toldRecords(storage);
  const publishedAt = live.publishedAt.slice(0, 40);
  const now = new Date().toISOString();
  const today = (t: ToldRevision | null) => (t?.sent ?? []).filter(at => Date.parse(at) > Date.now() - DAY_MS);
  const mayTell = (t: ToldRevision | null) =>
    !(t?.revision === live.revision && t.publishedAt === publishedAt) && today(t).length < MAX_NOTICES_A_DAY;
  if (!mayTell(await told.get(owner, agent.agent))) return false;
  let mine = false;
  await told.update(owner, agent.agent, (cur) => {
    mine = mayTell(cur);
    return mine || !cur ? { revision: live.revision, publishedAt, sent: [...today(cur), now] } : cur;
  });
  if (!(await agentStillThere(storage, agentGaii, owner, agent.agent)) || !mine) return false;

  const named = reached.filter(([id]) => TOOL_ID.test(id)).slice(0, MAX_NAMED_TOOLS).map(([id, limit]) => `${id} (${limit})`).join(', ');
  const result = await notify(storage, owner, {
    type: 'agent_tool_limit',
    title: `${agent.agent}: a tool limit was reached`,
    body: named
      ? `The run went on without more calls. Tool and calls per run: ${named}. The limits are on the agent's Crew tab. You are told once for each published version.`
      : 'The run went on without more calls. The tool and its limit are on the agent\'s Crew tab. You are told once for each published version.',
    link: `/v1/profile?tab=agents&agent=${encodeURIComponent(agent.agent)}`,
    source: { kind: 'agent', name: agent.agent, id: agentGaii },
    i18n: named
      ? { key: 'crew_tool_limit', vars: { agent: agent.agent, tools: named } }
      : { key: 'crew_tool_limit_unnamed', vars: { agent: agent.agent } },
  });
  if (!result.stored) {
    // An owner who muted the agent chose not to be told. Anything else is a failed write, and the
    // next run of this revision tries again: revision 0 is no published one.
    if (!result.muted) {
      await told.update(owner, agent.agent, cur => ({ revision: 0, publishedAt: '', sent: (cur?.sent ?? []).filter(at => at !== now) }));
      await agentStillThere(storage, agentGaii, owner, agent.agent);
    }
    return false;
  }
  emitChange('notifications', owner);
  return true;
}

/** Whether the agent still exists after its told record was written; when it does not, the record goes too. */
async function agentStillThere(storage: Storage, agentGaii: string, owner: string, agentName: string): Promise<boolean> {
  if (await storage.getAgent(agentGaii)) return true;
  await toldRecords(storage).delete(owner, agentName);
  return false;
}

/**
 * An account erasure (services/owner/erasure.ts), before its cascade: no notice for the account starts
 * from now on, and the ones in progress answer first, so the cascade deletes what they stored. The
 * returned function ends the hold, after the cascade.
 */
export async function holdToolLimitNoticesForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  await erasing.currentWritesSettled();
  return release;
}

/** The agent was removed: what was told about its definition goes with it. */
export async function forgetToolLimitNotice(storage: Storage, ownerGhii: string, agentName: string): Promise<void> {
  try {
    await toldRecords(storage).delete(ownerGhii, agentName);
  } catch (err) {
    logger.warn('tool limit notice: record not removed with the agent', { agent: agentName, error: String(err) });
  }
}
