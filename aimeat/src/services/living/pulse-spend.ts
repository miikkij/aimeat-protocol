/**
 * @file src/services/living/pulse-spend.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose permission the unattended living-document pulse spends the owner's AI under, and
 *   the owner's one press when that principal may not use the owner's AI itself.
 *
 *   WHY. The pulse calls completeForOwner, the owner's key and AI allowance, for every due config it
 *   finds (services/living/pulse.ts). POST /v1/ai/complete asks an agent or an app for ai:use first; a
 *   config is an ordinary memory record, so an app signed in with the default permissions (no ai:use)
 *   wrote one into a workspace of the owner and the next pulse spent the owner's AI for it
 *   (secaudit2026oct31w2 round 10, f-2026aug-ai-paths-3). The same holds for an agent without ai:use;
 *   AIMEAT's model doing a goal's work asks the same question of such an agent (goals-model-spend.ts).
 *
 *   WHO SPENDS. A config an agent or an ecosystem app holds in its own namespace: that holder. A config
 *   in the owner's own namespace: its latest writer of this owner from the memory write tally (an app
 *   grant is recorded as `eco:<app>#<owner>@<node>`, data-map/tally-writer.ts). The owner's own latest
 *   save, a config with no tally row, and a writer holding ai:use spend as before.
 *
 *   THE ONE PRESS (services/permission/approval-standard.ts). The pulse does not call the model for the config
 *   (the ledger says `derive-waiting`, the config's status carries `ai_spend_request`), and a request
 *   of kind `living-ai-spend` asks the owner in plain words; an agent of the owner holding ai:use may
 *   answer. Allow (publish-requests/internal/apply-living-ai-spend.ts): that writer may spend for this config,
 *   and the next pulse runs as before. Don't allow, or no answer before the request expires: the
 *   pulse keeps not calling the model for that writer's config, and does not ask again. The owner's own
 *   save of the config, or ai:use given to the writer, lets it run.
 *
 *   THE RECORD is service-owned (utils/reserved-keys.ts `living-spend-hold.`), one per config in the
 *   owner's GHII namespace: { spenders: { <principal>: { allowedAt?, allowedFor?, declinedAt?, waiting? } } }.
 * @structure LIVING_SPEND_HOLD_PREFIX · LIVING_AI_SCOPE · livingSpendHoldKey · livingConfigContent ·
 *   pulseSpender · spenderMayUseAi · livingSpendHold · forgetLivingSpender · forgetLivingSpenders ·
 *   allowLivingSpend
 * @usage
 *   const held = await livingSpendHold(deps, holder, configKey, title, cfg);   // before the model is called
 *   if (held) { ...skip the derive, note held.requestId... }
 * @version-history
 *   2026-12-26 -- spenderMayUseAi asks whether an agent holds ai:use now (agentHoldsWordNow), as the read side
 *     of the pulse does, not its stored list (security review portion 71, F-8096ca17b6). pulseSpender decides
 *     by the last writer only when every write before it is stored (portion 72, F-fb1a8841ab).
 *   v1.3.2 -- 2026-12-22 -- forgetLivingSpenders(): the answers of every account are cleared, for a removed
 *     agent and for an erased account; they stood in the account of the document's owner (security review
 *     portion 31, round 11).
 *   v1.3.1 -- 2026-12-22 -- forgetLivingSpender throws when its requests could not be closed, so the
 *     next start tries again.
 *   v1.3.0 -- 2026-12-22 -- forgetLivingSpender(): a removed agent leaves the owner's answers, so a new
 *     agent of the same name does not spend the owner's AI on them (security review portion 31).
 *   v1.2.0 -- 2026-11-08 -- The owner's allowance for a writer of another account holds for the config
 *     content the owner was asked about (livingConfigContent: everything but the pulse's own `status`),
 *     not for the writer: when that writer publishes other content, the next pulse holds again and asks
 *     the owner once more with one press, saying the document changed. An allowance stored before binds
 *     to the content in force at its first pulse after the update. The question says the writer's
 *     sections choose what of the owner's material is searched and copied (secaudit2026nov08 round 14,
 *     living-pulse-spend.ts:allowLivingSpend:allowance-bound-to-spender-not-config-content).
 *   v1.1.0 -- 2026-11-02 -- A member of another account who published over the owner's config is its
 *     latest writer (the publish records the publisher in the tally), and such a writer never spends the
 *     owner's AI without the owner's one press; the living pulse reads and asks nothing for it until
 *     then (spenderOfOtherAccount; secaudit2026nov02d round 13,
 *     publishDraft:cross-account-living-config-outside-pulse-spend-tally).
 *   v1.0.0 -- 2026-10-31 -- Initial (secaudit2026oct31w2 round 10, f-2026aug-ai-paths-3).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { canonicalJson } from '../../utils/memory-content.js';
import type { AimeatConfig } from '../../config.js';
import { appSlug, isGEAI, isSameOwner, localAccountName, parseGAII, parseGaiiLoose } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { agentHoldsWordNow } from '../../auth/effective-scopes.js';
import { logger } from '../../utils/logger.js';
import { settleWriteTally } from '../data-map/write-tally-buffer.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { fileAsk } from '../publish-requests/ask.js';
import { readPublishRequest, effectiveState, settleRequestsForRemovedAgent } from '../publish-requests/store.js';

/** The record, in the owner's GHII namespace. Service-owned (utils/reserved-keys.ts). */
export const LIVING_SPEND_HOLD_PREFIX = 'living-spend-hold.';
/** The word an agent or an app needs to use the owner's AI itself (auth/ai-gate.ts). */
export const LIVING_AI_SCOPE = 'ai:use';

type Deps = { storage: Storage; config: AimeatConfig };
/**
 * `allowedFor` is the content the owner allowed (livingConfigContent) when the writer is of another
 * account: a later publish of other content by that writer asks again. An allowance stored before
 * this field binds to the content in force at its first pulse after the update.
 */
interface SpenderState { allowedAt?: string; allowedFor?: string; declinedAt?: string; waiting?: { requestId: string; at: string } }
interface Hold { spenders: Record<string, SpenderState> }

export const livingSpendHoldKey = (configKey: string): string => `${LIVING_SPEND_HOLD_PREFIX}${configKey}`;
const parseHold = (v: unknown): Hold => {
  const s = (v && typeof v === 'object' ? (v as { spenders?: unknown }).spenders : null);
  return { spenders: s && typeof s === 'object' ? { ...(s as Record<string, SpenderState>) } : {} };
};
const ownerGhiiOf = (deps: Deps, holder: string) => `${localAccountName(holder)}@${deps.config.nodeId}`;

/**
 * What a config says, as one hash: everything but `status`, which the pulse itself rewrites on every
 * run. Its sections, charter and title decide what of the owner's material is searched and copied and
 * what the owner's AI is asked, so the owner's allowance holds for this content and no other.
 */
export function livingConfigContent(value: unknown): string {
  const rest = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => k !== 'status'))
    : value;
  return 'sha256:' + createHash('sha256').update(canonicalJson(rest ?? null)).digest('hex');
}

/** An agent or app principal of `owner` on this node: `name#owner@node` or `eco:name#owner@node`. */
function ownPrincipal(principal: string, owner: string, nodeId: string): boolean {
  if (!principal.includes('#')) return false;
  const p = parseGaiiLoose(principal);
  return p.owner === owner && p.node === nodeId;
}

/**
 * The principal whose permission a config's AI spend runs under, or null for the owner's own. An
 * agent- or app-held config: its holder. A config in the owner's namespace: its latest writer in the
 * write tally when that is not the owner: an agent or app of the owner, or a member of another
 * account who published over the config in a shared workspace (services/workspace/operations/gate.ts records
 * the publisher; secaudit2026nov02d round 13). Throws when the config's waiting writes cannot be stored.
 */
export async function pulseSpender(deps: Deps, holder: string, key: string): Promise<string | null> {
  if (holder.includes('#')) return holder;
  await settleWriteTally({ ownerGaii: holder, key });
  const rows = await deps.storage.listMemoryWriteTally({ ownerGaii: holder, key });
  const latest = rows.reduce<typeof rows[number] | null>((a, r) => (!a || r.lastAt > a.lastAt ? r : a), null);
  return !latest || latest.writerPrincipal === holder ? null : latest.writerPrincipal;
}

/** True when `spender` is a principal of another account than the config's holder (or of another node). */
export function spenderOfOtherAccount(deps: Deps, holder: string, spender: string): boolean {
  return !(spender === holder || ownPrincipal(spender, localAccountName(holder), deps.config.nodeId)
    || (!spender.includes('#') && isSameOwner(spender, holder)));
}

/**
 * Does `spender` hold ai:use now: an agent by its record, an ecosystem app by its record, an app grant
 * by its live grants. A principal of another account than `holder` never does: its words reach its own
 * account's AI, not this owner's.
 */
export async function spenderMayUseAi(deps: Deps, spender: string, holder?: string): Promise<boolean> {
  if (holder && spenderOfOtherAccount(deps, holder, spender)) return false;
  if (isGEAI(spender)) {
    const eco = await deps.storage.getEcosystemApp(spender).catch((err: unknown) => {
      logger.warn('living pulse: the ecosystem app record was not read; its app grants decide', { spender, error: String(err) });
      return null;
    });
    if (eco) return (eco.status === 'approved' || eco.status === 'active') && scopeIsCovered(eco.scopes, LIVING_AI_SCOPE);
    // An app grant is named by the slug of its app (callerPrincipal): any live grant of the owner for an
    // app of that slug holding ai:use lets it spend, as that app could call POST /v1/ai/complete itself.
    const slug = parseGaiiLoose(spender).agent;
    const grants = await deps.storage.listAppGrantsByOwner(localAccountName(spender));
    return grants.some(g => !g.revoked && appSlug(g.app) === slug && scopeIsCovered(g.scopes, LIVING_AI_SCOPE));
  }
  // The permissions the agent holds now, as every request of it reads them (an organisation's groups,
  // an operator service's terms), not its stored list (security review portion 71, F-8096ca17b6).
  if (parseGAII(spender)) return agentHoldsWordNow(deps.storage, spender, [LIVING_AI_SCOPE]);
  return true;
}

/** The owner's answers by config key: every config's, or those whose key starts with `configKey`. */
async function holdsOf(deps: Deps, ownerGhii: string, configKey = ''): Promise<Map<string, Hold>> {
  const rows = await deps.storage.listMemory(ownerGhii, { prefix: livingSpendHoldKey(configKey) });
  return new Map(rows.map(r => [r.key.slice(LIVING_SPEND_HOLD_PREFIX.length), parseHold(r.value)]));
}

async function writeHold(deps: Deps, ownerGhii: string, configKey: string, mutate: (cur: Hold) => Hold | typeof UNCHANGED): Promise<void> {
  await updateRecord(deps.storage, ownerGhii, livingSpendHoldKey(configKey), parseHold, mutate, { tag: 'living', visibility: 'private' });
}

/** The name a person reads for a writer: an agent's or an app's own name, never the whole identity. */
const nameOf = (principal: string) => parseGaiiLoose(principal).agent || localAccountName(principal) || principal;

/**
 * Whether the pulse must not call the model for this config now. null: it may (the owner's own, a
 * writer with ai:use, or one the owner allowed). Otherwise the request that asks the owner (filed now
 * when none waits), or `declined` when the owner said no. Never throws: a failure reads as held.
 */
export async function livingSpendHold(
  deps: Deps, holder: string, configKey: string, title: string,
  /** The config value the pulse runs: an allowance of a writer of another account holds for its content. */
  cfg: unknown,
): Promise<{ requestId: string | null; declined: boolean } | null> {
  try {
    const spender = await pulseSpender(deps, holder, configKey);
    if (!spender || await spenderMayUseAi(deps, spender, holder)) return null;
    const ownerGhii = ownerGhiiOf(deps, holder);
    let state = (await holdsOf(deps, ownerGhii, configKey)).get(configKey)?.spenders[spender] ?? {};
    // A writer of another account: the allowance holds for the content the owner was asked about.
    // Another publish of theirs is a new question (secaudit2026nov08 round 14).
    const otherAccount = spenderOfOtherAccount(deps, holder, spender);
    const content = otherAccount ? livingConfigContent(cfg) : undefined;
    let changed = false;
    if (state.allowedAt) {
      if (!otherAccount || state.allowedFor === content) return null;
      if (!state.allowedFor) {
        // Allowed before the allowance named its content: it holds for what is in force now.
        await writeHold(deps, ownerGhii, configKey, cur => (cur.spenders[spender]?.allowedAt && !cur.spenders[spender]!.allowedFor
          ? { spenders: { ...cur.spenders, [spender]: { ...cur.spenders[spender], allowedFor: content } } } : UNCHANGED));
        return null;
      }
      changed = true;
      state = {};
    }
    if (state.declinedAt) return { requestId: null, declined: true };
    if (state.waiting) {
      const request = await readPublishRequest(deps.storage, ownerGhii, state.waiting.requestId);
      const now = request ? effectiveState(request) : 'outdated';
      if (now === 'approved') return null;
      if (now === 'awaiting_owner') return { requestId: state.waiting.requestId, declined: false };
      // Declined, expired or gone: the owner's answer is no, and the pulse does not ask again.
      await writeHold(deps, ownerGhii, configKey, cur => ({ spenders: { ...cur.spenders, [spender]: { declinedAt: new Date().toISOString() } } }));
      return { requestId: null, declined: true };
    }
    const who = nameOf(spender);
    const kind = isGEAI(spender) ? 'app' : spender.includes('#') ? 'agent' : 'person';
    const filed = await fileAsk(deps, localAccountName(holder), { principal: spender, kind, sub: spender }, {
      kind: 'living-ai-spend',
      target: { key: configKey, holder, spender, ...(content ? { content } : {}) },
      title: `the living document "${title}" refreshing itself with your AI`,
      name: title,
      change: { field: 'living.ai.spend', from: null, to: 'allowed' },
      approval: {
        approver: 'owner',
        asks: `let the living document "${title}" refresh itself with your AI, at your cost`,
        why: (changed ? `${who} changed this living document after you allowed it. ` : '')
          + `${who} set up this living document, and ${who} does not have the permission to use your AI, so it may not spend your AI allowance or your key itself. `
          + (otherAccount ? `${who}'s sections choose what of your material the document searches and copies into the workspace. ` : '')
          + 'If you do not allow it, the document is not refreshed by the AI. Nothing is spent.',
        approve_scope: LIVING_AI_SCOPE,
        i18n: { key: changed ? 'approval_living_ai_spend_changed' : 'approval_living_ai_spend', vars: { writer: who, document: title } },
      },
    });
    if (!filed.ok) return { requestId: null, declined: false };
    const requestId = filed.request.id;
    await writeHold(deps, ownerGhii, configKey, cur => ({ spenders: { ...cur.spenders, [spender]: { waiting: { requestId, at: new Date().toISOString() } } } }));
    return { requestId, declined: false };
  } catch (err) {
    logger.warn('living pulse: whether the config may use the owner\'s AI could not be decided; the model is not called', { key: configKey, error: String(err) });
    return { requestId: null, declined: false };
  }
}

/**
 * Take a removed agent out of the answer for every config of this owner, and close its request that still
 * waits (services/agent/internal/forget-agent-grants.ts): a new agent of the same name that writes the config is
 * a new question. A document the removed agent set up is asked about once more at its next pulse, as one
 * whose removed writer held ai:use is.
 */
export async function forgetLivingSpender(deps: Deps, ownerGhii: string, spender: string): Promise<void> {
  await settleSpender(deps, ownerGhii, spender);
  await forgetLivingSpenders(deps, who => who === spender);
}

const settleSpender = (deps: Deps, holderGhii: string, spender: string) =>
  settleRequestsForRemovedAgent(deps, holderGhii, 'living-ai-spend', { spender }, nameOf(spender), spender);

/**
 * Take every principal `gone` names out of the answers of EVERY account: a member of another account who
 * published over a shared document is asked about in the document owner's account. A removed agent asks
 * this through forgetLivingSpender, an account erasure for the person, their agents and their apps
 * (services/owner/internal/erasure-shared-records.ts). Answers how many answers went. Throws when one could not be
 * cleared; its request is closed before its answer goes, so the next try finds what is left.
 */
export async function forgetLivingSpenders(deps: Deps, gone: (principal: string) => boolean): Promise<number> {
  let n = 0;
  for (const row of (await listAllMemoryPages(deps.storage, { prefix: LIVING_SPEND_HOLD_PREFIX })).items) {
    const spenders = Object.keys(parseHold(row.value).spenders).filter(gone);
    if (!spenders.length) continue;
    for (const spender of spenders) await settleSpender(deps, row.ownerGaii, spender);
    await writeHold(deps, row.ownerGaii, row.key.slice(LIVING_SPEND_HOLD_PREFIX.length), cur => (Object.keys(cur.spenders).some(gone)
      ? { spenders: Object.fromEntries(Object.entries(cur.spenders).filter(([who]) => !gone(who))) } : UNCHANGED));
    n += spenders.length;
  }
  return n;
}

/**
 * The owner allowed `spender` to spend for this config (apply-living-ai-spend.ts). `content` is the
 * config content the request asked about (livingConfigContent), named when the writer is of another
 * account; the allowance holds for that content only.
 */
export async function allowLivingSpend(
  deps: Deps, holder: string, configKey: string, spender: string, requestId: string, content?: string,
): Promise<boolean> {
  const ownerGhii = ownerGhiiOf(deps, holder);
  if (!(await deps.storage.getMemory(holder, configKey))) return false;
  let changed = false;
  await writeHold(deps, ownerGhii, configKey, cur => {
    const s = cur.spenders[spender];
    if (s?.allowedAt) return UNCHANGED;
    if (s?.waiting && s.waiting.requestId !== requestId) return UNCHANGED;
    changed = true;
    return { spenders: { ...cur.spenders, [spender]: { allowedAt: new Date().toISOString(), ...(content ? { allowedFor: content } : {}) } } };
  });
  return changed;
}
