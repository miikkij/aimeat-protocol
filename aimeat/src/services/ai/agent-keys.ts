/**
 * @file src/services/ai/agent-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A key per agent, for both models, and a daily cap beside it.
 *
 *   WHY. An owner who runs several agents could not say "this one spends on its own account": every
 *   call in their name paid with their one key, so one agent's bill could not be told from
 *   another's, and a research agent could not be given a small, separate purse. A key per agent pins
 *   the spend, and the record of every call says which key paid.
 *
 *   WHERE IT LIVES. `decide.apikey.agent.<name>` (TypeSafe) and `openrouter.apikey.agent.<name>`
 *   (OpenRouter), in the OWNER's namespace, encrypted the way the owner's own keys are
 *   (services/encryption.ts), under reserved prefixes (utils/reserved-keys.ts) and on the credential
 *   list (services/secret/records.ts): no generic memory door reads or writes them, search does not
 *   show them, and an export carries `{ configured: true }` in their place.
 *
 *   THE ORDER, STRONGEST FIRST: the agent's own key, the owner's own key, the node's key. The decision
 *   record and the usage ledger both say which one paid (`agent` | `own` | `node`).
 *
 *   THE NODE NEVER SENDS A KEY TO AN AGENT. No function here returns a key to a route: the two
 *   read functions are called by the one place that makes the outbound call. For an agent that makes
 *   its own calls elsewhere (a crew on the owner's machine), the record may NAME the environment
 *   variable that holds the key there (`env`), the way aimeat_crew_llm_set refuses a provider block
 *   that carries a key: the credential stays on the machine that runs the agent.
 *
 *   THE CAP has the shape of the per-app cap: `openrouter.settings.agent_quotas.<name>.daily_usd`,
 *   checked against today's `per_agent` spend before a call, so one call may overshoot by its own
 *   cost and the next is refused. No cap set means the owner's daily budget is the only limit.
 *   A text call and a decision hold their estimate against the cap while they run (holdAgentCap), so
 *   the calls an agent sends side by side are counted together; the image, speech, transcription and
 *   embedding calls are checked against the spend and the calls in flight before they run.
 * @structure
 *   AgentAiModel · agentNameOf · agentKeyRecord · readAgentKey · writeAgentKey · clearAgentKey ·
 *   agentCapStanding · holdAgentCap · agentCapRefusal · addAgentSpend · writeAgentCap · agentAiView
 * @usage
 *   const agent = agentNameOf(caller.principal, caller.gaii);
 *   const key = agent ? await readAgentKey(storage, config, caller.gaii, agent, 'decide', url) : null;
 * @version-history
 *   2026-12-30 — agentToday counts an amount that is no number as nothing (security review portion 98, V3-11).
 *   2026-12-23 — holdAgentCapNow is gone: a decision reads the figures again and holds through
 *     decide/internal/call-hold.ts, with the budget and the allowance; an agent's decision key is stored with the
 *     host it is for, as its OpenRouter key is (security review portion 42).
 *   2026-12-22 — holdAgentCapNow: the cap is held on what is spent when the call starts, not when it was
 *     planned (services/ai/spend-mark.ts; security review portion 31, round 12).
 *   2026-12-22 — readAgentKey asks for the address the call goes to (security review portion 31).
 *   2026-12-22 — addAgentSpend keeps its sums in objects with no inherited names, so an app id such as
 *     `__proto__` is one more row (security review portion 31, F-0856a54d03).
 *   2026-12-22 — An OpenRouter key set for an agent is bound to OpenRouter, and a key set or removed
 *     writes its account event (security review portion 31, F-0ab4094c3f, C8).
 *   2026-12-16 — agentCapStanding and holdAgentCap: the cap counts the agent's calls in flight, each
 *     holding its estimate or the average of the agent's calls today, so calls sent side by side no
 *     longer all pass it; one call alone passes as before (security review portion 19, F-a30c7e0db6).
 *   v1.5.0 — 2026-11-04 — aiPayerOf and aiAskerOf read payerOfPrincipal and askerOf (services/caller-facts.ts),
 *     where the rule moved unchanged; routes and MCP tools read `caller.payer` (codebase analysis
 *     2026-11-03, item B1).
 *   v1.4.0 — 2026-11-02 — aiPayerOf: an ecosystem app is paid by its owner, as the owner's app
 *     `eco:<app>`; aiAskerOf names who asked (secaudit2026nov02d round 13).
 *   v1.3.0 — 2026-10-18 — writeAgentKey and writeAgentCap merge into the record as stored, on its
 *     version (updatePrivateRecord), so two changes at the same moment both persist
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.2.1 — 2026-10-05 — An agent name is checked with isValidAgentName, the grammar agents have (secaudit 2026-10, M2).
 *   v1.2.0 — 2026-10-03 — addAgentSpend splits an agent's spend by app or endpoint (`per_app`), so the
 *     owner's usage says what each agent spent on what.
 *   v1.1.0 — 2026-09-20 — aiPayerOf: an agent's text call is paid by its owner. The cap reads the
 *     owner's usage record only, because every call in an agent's name is metered there now.
 *   v1.0.0 — 2026-09-20 — Initial: decision rules on the node, and a key per agent.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { encrypt, getEncryptionKey } from '../encryption.js';
import { updatePrivateRecord } from '../record/private-record.js';
import { UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { parseGAII, isValidAgentName } from '../../utils/gaii.js';
import { nameMap } from '../../utils/name-map.js';
import { numberValue, objectValue } from '../../utils/stored-value.js';
import { payerOfPrincipal, askerOf, type AiPayer } from '../caller-facts.js';
import { recordAiKeyChanged } from './settings-trail.js';
import { OPENROUTER_HOST, decisionModelHosts, openDecisionModelKey, openStoredKey } from './key-binding.js';
import { markSpend, type SpendMark } from './spend-mark.js';

/** The two models an agent may hold a key for. */
export type AgentAiModel = 'decide' | 'openrouter';

const RECORD_BASE: Record<AgentAiModel, string> = { decide: 'decide.apikey', openrouter: 'openrouter.apikey' };
const SETTINGS_RECORD = 'openrouter.settings';
const ENV_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

/** A refusal a route maps to a status. No throw type of its own, so this module imports no service. */
export class AgentAiKeyError extends Error {
  constructor(public code: string, public status: number, message: string) { super(message); this.name = 'AgentAiKeyError'; }
}

/**
 * The agent's bare name when `principal` is one of THIS owner's agents, else null. The owner, an app
 * and an ecosystem app have no agent key: they resolve from the owner's key downwards.
 */
export function agentNameOf(principal: string, ownerGhii: string): string | null {
  const p = parseGAII(principal);
  if (!p || `${p.owner}@${p.node}` !== ownerGhii) return null;
  return p.agent;
}

/**
 * WHO PAYS FOR A TEXT CALL, AND IN WHOSE NAME IT WAS ASKED: payerOfPrincipal in services/caller-facts.ts, which
 * holds the rulings (an agent's call is paid by its owner, 2026-09-20; an ecosystem app's by its owner
 * as the owner's app `eco:<app>`, 2026-11-02). A request's and an MCP session's caller carry the answer
 * as `caller.payer` (services/caller-context.ts); this is the same answer for a path that holds only
 * the principal string (an AI job, a planner call).
 */
export function aiPayerOf(principal: string): AiPayer {
  return payerOfPrincipal(principal);
}

/** Who asked for a call, beside the payer: askerOf in services/caller-facts.ts. */
export function aiAskerOf(payer: string, who: { agent?: string; app?: string }): string {
  return askerOf(payer, who);
}

export function agentKeyRecord(model: AgentAiModel, agent: string): string {
  return `${RECORD_BASE[model]}.agent.${agent}`;
}

function assertAgentName(agent: string): void {
  if (!isValidAgentName(agent)) throw new AgentAiKeyError('INVALID_AGENT', 400, 'Not an agent name.');
}

function encryptionKeyOf(config: AimeatConfig): Buffer {
  const k = getEncryptionKey(config);
  if (!k) {
    throw new AgentAiKeyError('ENCRYPTION_NOT_CONFIGURED', 503,
      'Encryption key not configured. Set AIMEAT_ENCRYPTION_KEY or AIMEAT_TOTP_ENCRYPTION_KEY.');
  }
  return k;
}

/**
 * The agent's own key, decrypted, or null. For the one caller that makes the outbound call, which says
 * in `sendTo` the address of that call: a key given for another address is not answered
 * (services/ai/key-binding.ts).
 */
export async function readAgentKey(
  storage: Storage, config: AimeatConfig, ownerGhii: string, agent: string, model: AgentAiModel, sendTo: string,
): Promise<string | null> {
  const record = agentKeyRecord(model, agent);
  const encKey = () => encryptionKeyOf(config);
  return model === 'decide'
    ? openDecisionModelKey(storage, config, encKey, ownerGhii, record, sendTo, agent)
    : openStoredKey(storage, encKey, ownerGhii, record, { type: 'openai-compatible', baseUrl: sendTo });
}

/**
 * Set the agent's key, or the NAME of the environment variable that holds it where the agent runs,
 * or both. `apiKey: null` forgets the key and keeps the name; `env: null` forgets the name.
 */
export async function writeAgentKey(
  storage: Storage, config: AimeatConfig, ownerGhii: string, agent: string, model: AgentAiModel,
  input: { apiKey?: unknown; env?: unknown }, acting: { by?: string } = {},
): Promise<void> {
  assertAgentName(agent);
  const key = agentKeyRecord(model, agent);
  // The input is checked and the key encrypted first, from the input alone.
  let encrypted: string | null | undefined;
  if (input.apiKey !== undefined) {
    if (input.apiKey === null || input.apiKey === '') encrypted = null;
    else {
      if (typeof input.apiKey !== 'string' || input.apiKey.trim().length < 8 || input.apiKey.length > 512 || /\s/.test(input.apiKey.trim())) {
        throw new AgentAiKeyError('INVALID_BODY', 400, 'api_key must be the key as issued: one token, no spaces.');
      }
      encrypted = encrypt(input.apiKey.trim(), encryptionKeyOf(config));
    }
  }
  let env: string | null | undefined;
  if (input.env !== undefined) {
    if (input.env === null || input.env === '') env = null;
    else {
      if (typeof input.env !== 'string' || !ENV_RE.test(input.env)) {
        throw new AgentAiKeyError('INVALID_BODY', 400, 'key_env is the NAME of an environment variable (for example TYPESAFE_API_KEY), never the key itself.');
      }
      env = input.env;
    }
  }

  // Merged into the record as stored, on its version (services/record/private-record.ts), so a key and an
  // environment name set at the same moment both persist. A record left with neither is emptied on
  // its version and then removed, unless another write gave it one of the two meanwhile.
  let hadKey = false;
  const stored = await updatePrivateRecord(storage, ownerGhii, key, (cur) => {
    hadKey = !!cur?.encrypted;
    if (!cur && encrypted == null && env == null) return UNCHANGED;
    const next: { encrypted?: string; env?: string; set_at?: string; hosts?: string[] } = { ...(cur ?? {}) };
    if (encrypted === null) { delete next.encrypted; delete next.set_at; delete next.hosts; }
    else if (encrypted !== undefined) {
      next.encrypted = encrypted;
      next.set_at = new Date().toISOString();
      // The page asks for the text model's OpenRouter key, so OpenRouter is where it goes and nowhere
      // else (services/ai/key-binding.ts; security review portion 31, F-0ab4094c3f).
      // A decision model key goes to the node's configured one, the only address it is ever opened for.
      next.hosts = model === 'openrouter' ? [OPENROUTER_HOST] : decisionModelHosts(config);
    }
    if (env === null) delete next.env;
    else if (env !== undefined) next.env = env;
    return next.encrypted || next.env ? next : {};
  }, ['ai', 'secret', 'agent']);
  if (stored && !stored.encrypted && !stored.env) {
    const now = (await storage.getMemory(ownerGhii, key))?.value as { encrypted?: string; env?: string } | undefined;
    if (now && !now.encrypted && !now.env) await storage.deleteMemory(ownerGhii, key);
  }
  if (encrypted || (encrypted === null && hadKey)) {
    await recordAiKeyChanged(storage, ownerGhii, { action: encrypted ? 'set' : 'removed', provider: model, agent, by: acting.by });
  }
  emitChange('agents', ownerGhii);
}

export async function clearAgentKey(
  storage: Storage, ownerGhii: string, agent: string, model: AgentAiModel, acting: { by?: string } = {},
): Promise<boolean> {
  const key = agentKeyRecord(model, agent);
  const rec = await storage.getMemory(ownerGhii, key);
  if (!rec) return false;
  await storage.deleteMemory(ownerGhii, key);
  // A record that held only the name of a variable was no key.
  if ((rec.value as { encrypted?: unknown } | null)?.encrypted) {
    await recordAiKeyChanged(storage, ownerGhii, { action: 'removed', provider: model, agent, by: acting.by });
  }
  emitChange('agents', ownerGhii);
  return true;
}

type Spend = { cost_usd: number; calls: number; tokens: number };
/** `per_app` splits one agent's spend by the app it called for, or by the endpoint when no app was
 *  named, so the owner sees what the agent spent on what. Absent on records written before it. */
type PerAgent = Record<string, Spend & { per_app?: Record<string, Spend> }>;

/**
 * Today's spend and calls by one agent, from the OWNER's usage record: every call in an agent's name,
 * a decision or a text completion, is paid and metered there (aiPayerOf), so one cap covers both.
 */
async function agentToday(storage: Storage, ownerGhii: string, agent: string): Promise<{ spent: number; calls: number }> {
  const day = new Date().toISOString().slice(0, 10);
  const rec = await storage.getMemory(ownerGhii, `ai-usage.${ownerGhii}.${day}`);
  // The two amounts this needs, read as parseUsageRecord reads them: what is no amount counts as nothing.
  // That reader is in usage-record.ts, which imports this file.
  const all = objectValue(objectValue(rec?.value)?.per_agent);
  const mine = all && Object.hasOwn(all, agent) ? objectValue(all[agent]) : undefined;
  return { spent: numberValue(mine?.cost_usd, 0) ?? 0, calls: numberValue(mine?.calls, 0) ?? 0 };
}

/**
 * Where an agent's daily cap stands for one call: read before the call, and what the call holds
 * against the cap while it runs (holdAgentCap). `holdUsd` is the call's own estimate or the average
 * cost of the agent's calls today, whichever is larger.
 */
export interface AgentCapStanding {
  key: string; agent: string; capUsd: number; spentUsd: number; holdUsd: number;
  /** Taken before `spentUsd` was read (services/ai/spend-mark.ts). */
  mark: SpendMark;
}

// process-local: the estimates of a capped agent's calls in flight, held per process as the node-key
// holds are (services/ai/node-key-hold.ts); a second process does not see this one's calls in flight.
const heldByAgent = new Map<string, number>();

const capHitMessage = (agent: string, spent: number, held: number, cap: number): string =>
  `Daily AI cap for agent "${agent}" hit ($${spent.toFixed(4)}${held > 0 ? ` spent and $${held.toFixed(4)} held by calls still running` : ''} / $${cap}). `
  + 'The owner raises it on the agent\'s page.';

/**
 * The agent's cap standing for a call, and the refusal when today's spend and the calls in flight
 * already reach it. No cap set, or no agent: nothing to hold.
 */
export async function agentCapStanding(
  storage: Storage, ownerGhii: string, agent: string | null | undefined, estimateUsd = 0,
): Promise<{ refusal: string | null; standing?: AgentCapStanding }> {
  if (!agent) return { refusal: null };
  const prefs = ((await storage.getMemory(ownerGhii, SETTINGS_RECORD))?.value as Record<string, unknown>) ?? {};
  const cap = agentCapOf(prefs, agent);
  if (cap === null) return { refusal: null };
  const mark = markSpend(ownerGhii);
  const { spent, calls } = await agentToday(storage, ownerGhii, agent);
  const key = `${ownerGhii}\n${agent}`;
  const held = heldByAgent.get(key) ?? 0;
  const standing: AgentCapStanding = {
    key, agent, capUsd: cap, spentUsd: spent, mark,
    holdUsd: Math.max(Number.isFinite(estimateUsd) && estimateUsd > 0 ? estimateUsd : 0, calls > 0 ? spent / calls : 0),
  };
  return { refusal: spent + held >= cap ? capHitMessage(agent, spent, held, cap) : null, standing };
}

/**
 * Hold one call's estimate against the agent's cap while it runs. Synchronous, so the check and the
 * hold are one step: of calls sent at the same moment, each sees the ones before it. A call starts
 * while today's spend and the calls in flight are under the cap, so one call alone may still pass
 * the cap by its own cost, as before, and the calls side by side no longer all pass together
 * (security review portion 19, F-a30c7e0db6). The release ends the hold; call it once the call is
 * settled or failed.
 */
export function holdAgentCap(s: AgentCapStanding | undefined): { refusal: string } | { release: () => void } {
  if (!s) return { release: () => {} };
  const held = heldByAgent.get(s.key) ?? 0;
  if (s.spentUsd + held >= s.capUsd) return { refusal: capHitMessage(s.agent, s.spentUsd, held, s.capUsd) };
  heldByAgent.set(s.key, held + s.holdUsd);
  let done = false;
  return {
    release: () => {
      if (done) return;
      done = true;
      const left = (heldByAgent.get(s.key) ?? 0) - s.holdUsd;
      if (left > 1e-12) heldByAgent.set(s.key, left); else heldByAgent.delete(s.key);
    },
  };
}

/** The agent's daily cap in USD, or null when the owner set none. */
function agentCapOf(prefs: Record<string, unknown>, agent: string): number | null {
  const q = (prefs.agent_quotas as Record<string, { daily_usd?: unknown }> | undefined)?.[agent]?.daily_usd;
  return typeof q === 'number' && Number.isFinite(q) && q >= 0 ? q : null;
}

/**
 * Why this agent may not spend right now, or null. A message rather than a throw, so the two callers
 * (the completion path and the decision path) raise it as their own error type. The cap is the
 * OWNER's setting, read from the owner's record whoever the payer is.
 */
export async function agentCapRefusal(
  storage: Storage, ownerGhii: string, agent: string | null | undefined,
): Promise<string | null> {
  return (await agentCapStanding(storage, ownerGhii, agent)).refusal;
}

/** The `per_agent` map with one call added. Pure: the usage writer stores what this returns. */
export function addAgentSpend(
  perAgent: PerAgent | undefined, agent: string | null | undefined,
  call: { costUsd: number; tokens: number; app?: string },
): PerAgent {
  // Keyed by names a caller wrote (utils/name-map.ts), here and in `per_app`.
  const out: PerAgent = nameMap(perAgent);
  if (!agent) return out;
  const add = (s: Spend | undefined): Spend => ({
    cost_usd: (s?.cost_usd ?? 0) + call.costUsd, calls: (s?.calls ?? 0) + 1, tokens: (s?.tokens ?? 0) + call.tokens,
  });
  const e = out[agent];
  const perApp = nameMap(e?.per_app);
  if (call.app) perApp[call.app] = add(perApp[call.app]);
  out[agent] = { ...add(e), ...(Object.keys(perApp).length ? { per_app: perApp } : {}) };
  return out;
}

/** Set or clear (`null`) one agent's daily cap, inside the owner's AI settings record. */
export async function writeAgentCap(storage: Storage, ownerGhii: string, agent: string, dailyUsd: unknown): Promise<void> {
  assertAgentName(agent);
  if (dailyUsd !== null && (typeof dailyUsd !== 'number' || !Number.isFinite(dailyUsd) || dailyUsd < 0 || dailyUsd > 10_000)) {
    throw new AgentAiKeyError('INVALID_BODY', 400, 'daily_usd is a number from 0 to 10000, or null for no cap of its own.');
  }
  // Merged into the owner's AI settings as stored, on the record's version (services/record/private-record.ts):
  // the budget, the model routing and every other agent's cap are fields of the same record.
  await updatePrivateRecord(storage, ownerGhii, SETTINGS_RECORD, (cur) => {
    const prefs = { ...(cur ?? {}) };
    const quotas = { ...((prefs.agent_quotas as Record<string, unknown>) ?? {}) };
    if (dailyUsd === null) delete quotas[agent]; else quotas[agent] = { daily_usd: dailyUsd };
    prefs.agent_quotas = quotas;
    return prefs;
  }, (stored) => (stored?.tags as string[] | undefined) ?? ['ai', 'settings']);
  emitChange('agents', ownerGhii);
}

export interface AgentAiKeyView { has_key: boolean; key_env: string | null; set_at: string | null }

/** What the agent's page and the agent itself may see: never a key, only whether one is set. */
export async function agentAiView(
  storage: Storage, ownerGhii: string, agent: string,
): Promise<{ decide: AgentAiKeyView; openrouter: AgentAiKeyView; daily_usd: number | null; spent_today_usd: number }> {
  const [d, o, prefsRec] = await Promise.all([
    storage.getMemory(ownerGhii, agentKeyRecord('decide', agent)),
    storage.getMemory(ownerGhii, agentKeyRecord('openrouter', agent)),
    storage.getMemory(ownerGhii, SETTINGS_RECORD),
  ]);
  const view = (v: unknown): AgentAiKeyView => {
    const r = (v ?? {}) as { encrypted?: unknown; env?: unknown; set_at?: unknown };
    return {
      has_key: typeof r.encrypted === 'string' && !!r.encrypted,
      key_env: typeof r.env === 'string' ? r.env : null,
      set_at: typeof r.set_at === 'string' ? r.set_at : null,
    };
  };
  return {
    decide: view(d?.value), openrouter: view(o?.value),
    daily_usd: agentCapOf((prefsRec?.value as Record<string, unknown>) ?? {}, agent),
    spent_today_usd: (await agentToday(storage, ownerGhii, agent)).spent,
  };
}
