/**
 * @file src/services/decide/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE path to the decision model (TARGET-080, AIMEAT.decide). Every door calls
 *   decideForOwner(): the REST route, the MCP tool and a run over many records. There is no second way
 *   to reach a decision provider, because a second way is where the scrubber or the record gets skipped.
 *
 *   THE PROVIDER (services/decide/providers.ts). TypeSafe's Jev is the node's configured provider and
 *   answers when nobody chose another. The rule's (or the call's) choice, the agent's, the owner's
 *   default and the node's are read in that order at step 1b, and what the chosen provider cannot
 *   carry is refused there, by name. A LOCAL provider costs nothing and skips the budget, the agent's
 *   cap, the ledger and the allowance; it sends only the key its model was started with, when the
 *   operator set one, and the scrubber runs for it all the same.
 *
 *   WHAT JEV IS. A model that takes a `state` and a map of typed questions (yes/no probability, pick
 *   one, score on a scale) and returns typed answers with probabilities. It writes no text. It is not
 *   a chat model, so it is not in the model picker and it does not share the completion path; it
 *   shares the MONEY: the same daily budget, the same per-app quota, the same per-person allowance on
 *   the node's key, the same ledger.
 *
 *   THE ORDER, AND WHY IT IS THIS ORDER. Every refusal happens before anything leaves the node:
 *     1. the operator switch, the request shape and limits (nothing read yet);
 *    1b. the provider, and what it can carry;
 *     2. an app caller, hosted here or an outside app, must have declared the provider in its data
 *        map's "what leaves the house", unless it is local and nothing leaves;
 *     3. the owner's AI allowlist and daily budget;
 *     4. SCRUB — state, instructions and criteria, choice option NAMES included, because an option
 *        called "Call Anna Virtanen" is personal data in the one place a builder would not look;
 *     5. the cache (the record table itself): an identical scrubbed question already answered;
 *     6. the key: the owner's own, then the node's if they have allowance left, which goes to the
 *        configured endpoint only; the hold of what the call may cost; then the per-key minute window;
 *     7. the call, retried the way TypeSafe's SDKs retry;
 *     8. put real option names back into the answers, meter, record.
 *   A decision that happened is always recorded; a record that failed to write is logged loudly and
 *   the answer is still returned, because the owner has paid for it.
 *
 *   ENGLISH. What we write for Jev (instructions, criteria) must be English; that is the app's design
 *   requirement, documented in the lib and the skill and not enforced here. Sending another language
 *   on purpose, to see what the model does, is allowed.
 *
 *   A DECISION RULE (services/decide/rules.ts). A call that names `rule` takes its questions,
 *   thresholds and bands from the owner's record and sends only the state: a caller that also sends
 *   questions, thresholds or bands is refused, because a rule somebody can override at call time is
 *   not a rule. The `use` lock and the rule's `sends` list are checked at step 1, before anything
 *   is read. The answers are then cut by the rule's thresholds and bands into an OUTCOME (act, ask,
 *   stop), and for an agent whose gate is on, an outcome under `act` becomes an item on the owner's
 *   list and `proceed: false` (services/decide/gate.ts).
 *
 *   THE KEY, STRONGEST FIRST: the agent's own (services/ai/agent-keys.ts), the owner's own, the
 *   node's. `key_source` and the record's keyScope say which one paid.
 * @structure
 *   DecideInput · DecideCaller · DecideResult · decideForOwner · canonicalJson · ruleCallerKind.
 *   The app a decision counts under is asking-app.ts, the option names there and back answers.ts, the holds call-hold.ts, the list, the numbers and
 *   the review register.ts (exported from here too).
 * @usage
 *   const r = await decideForOwner(storage, config, { gaii, principal, appId, isOwner }, { state, questions });
 *   const g = await decideForOwner(storage, config, caller, { state, rule: 'send-reply' });
 * @version-history
 *   2027-01-02 — An owner's provider outside the operator's host list is refused before the call (Core PACE-16).
 *   2026-12-28 — `models` on the caller: a decision is refused (CLASSIFIED) when the content read for it may not
 *     go to the provider that decides (decide/call-models.ts; security review portion 89).
 *   2026-12-24 — An answer that cannot be used is metered when the provider reported its usage; the caller gets
 *     the same PROVIDER_ERROR.
 *   2026-12-24 — An outside app (`eco:<app>`) declares the provider in its data map too, as a hosted app does.
 *   2026-12-24 — A key's minute window is named by an HMAC the key makes, not by a hash of the key (code
 *     scanning alert 1929).
 *   2026-12-23 — asking-app.ts: a decision is allowed, capped, held, counted and recorded under the app the
 *     credential names, as a completion is, and under a stated name only when it names none (coherence
 *     review of portion 42, C1).
 *   2026-12-23 — A cached answer is given in the caller's own option names (answers.ts). A decision holds its
 *     price against the owner's budget, the app's cap and the allowance too (call-hold.ts), and on the
 *     operator's key has its account's part of the minute (pacer.ts). Thresholds have a size limit. The
 *     register moved to register.ts (security review portion 42).
 *   2026-12-22 — The agent's cap is read again when a call was recorded since (holdAgentCapNow; security
 *     review portion 31, round 12).
 *   2026-12-22 — The stored keys are read for the address the decision goes to (services/ai/key-binding.ts).
 *   2026-12-22 — An app in custody is refused (423 APP_IN_CUSTODY), as its completions are, and the
 *     ledger names an ecosystem app as who asked (security review portion 31, C3, remark 14). A
 *     provider on an environment key asks the allowance before the call, and a spent OpenRouter key
 *     no longer stops a decision, which another vendor's key pays (C9). A provider key held after a
 *     change of address is refused with both addresses and `reason: 'KEY_HELD'` (F-e3659c17ab).
 *   2026-12-22 — A decision answered after its account was erased stores nothing and ends with
 *     ACCOUNT_GONE (ai/account-watch.ts), also when the provider refused it. What a call costs is settled in settlement.ts, which the key
 *     test uses too (security review portion 31).
 *   2026-12-16 — A decision is held against the asking agent's daily cap from the call until it is
 *     metered (ai/agent-keys.ts holdAgentCap), so decisions side by side no longer all pass the cap
 *     (security review portion 19, F-a30c7e0db6).
 *   2026-11-04 — The AI call limit is counted in the node's storage (requireAiCallTurnOnNode; codebase analysis 2026-11-03, HA stage 2).
 *   2026-10-27 -- The owner is told once when a bare allowlist entry lets another author's app in
 *     (ai/app-name-notice.ts; secaudit2026oct26).
 *   2026-10-25 — DecideCaller.readerAs: the agent a decision run reads as (runs.ts; secaudit2026oct22).
 *   2026-10-22 — DecideCaller.readsAll: whether the caller reads the owner's private records, which a
 *     decision run's keys and prefix and its run store follow (runs.ts; secaudit 2026-10, v83, v84).
 *     A single decision does not read it.
 *   2026-10-16 — The data map check reads as the node itself (NODE_READ), so the visibility gate on a private app's map does not refuse the app's own declaration (QA audit list review).
 *   v1.4.8 -- 2026-10-08 -- A provider's 404 is 422 PROVIDER_REJECTED, as a 400 is, not 502 (aiprov plan, A10).
 *   v1.4.7 -- 2026-10-07 -- A refusal of the node's own key is 424 INVALID_API_KEY too, not 502 PROVIDER_ERROR.
 *   v1.4.6 -- 2026-10-07 -- A provider's refusal of the owner's or the agent's key is 424 INVALID_API_KEY, not 401.
 *   v1.4.5 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     DecideCaller.limit 'exempt' is passed by a run's items, the classifier and the refinery.
 *   v1.4.4 — 2026-10-05 — The node's key asks nodeKeyStanding (ai-allowance.ts), the one answer every
 *     call on that key gets, with the operator's mode once an allowance is spent (secaudit 2026-10, AI-1).
 *   v1.4.3 — 2026-09-29 — strictScrub: the Content Classifier's calls scrub everything (TARGET-082 V3).
 *   v1.4.2 — 2026-09-29 — The decision's scrub record names the classes the owner allowed through.
 *   v1.4.1 — 2026-09-26 — A provider answer past the outbound ceiling (JEV_TOO_LARGE) is PROVIDER_ERROR
 *     502 with the client's sentence, which names the provider and the 4 MB limit (secaudit 2026-09, N3).
 *   v1.4.0 — 2026-09-25 — reviewDecision takes the reviewer as a principal and whether it is the
 *     owner in person, refuses a review by the principal that asked for the decision (OWN_DECISION,
 *     403) unless it is the owner in person, records the principal as `by`, and closes the owner's
 *     item as the AI's when an agent reviewed.
 *   v1.3.2 — 2026-09-24 — A provider's variable is read by envKeyOf (providers.ts): an optional one
 *     left unset sends no key, as the built-in laya and von expect; a required one is still refused.
 *   v1.3.1 — 2026-09-23 — The call carries the operator's listed origin for this provider, so a node's
 *     own local model is reached without opening private egress to every fetch.
 *   v1.3.0 — 2026-09-23 — Decision providers: the provider is chosen per call and checked for what
 *     it can carry before anything is read; the record, the result and the stats name it; a local
 *     provider needs no key and touches no money.
 *   v1.2.0 — 2026-09-20 — Decision rules: `rule` on the input, the outcome and the gate on the
 *     result and the record; a key per agent and a daily cap per agent; the list filters by rule and
 *     by principal; decisionStats for the quality view.
 *   v1.1.0 — 2026-09-19 — The app is named once (services/ai-app-id.ts) before the checks, the
 *     record and the list filter: Päätöspaja was recorded as both `paatospaja` and `paatospaja.html`.
 *   v1.0.0 — 2026-09-19 — Initial (TARGET-080).
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type {
  Storage, AiDecisionRow, AiDecisionAnswer, AiDecisionQuestion,
  AiDecisionKeyScope, AiDecisionOutcome,
} from '../../storage/interface.js';
import { assertAppAllowed, assertWithinBudget, AiCompletionError, PROVIDER_KEY_REFUSED_STATUS } from '../ai/completion.js';
import { watchAccount, type AccountWatch } from '../ai/account-watch.js';
import type { UnattendedWork } from '../ai/budget-hold.js';
import type { AiUseActor } from '../ai/use-reach.js';
import type { ModelsOfCall } from '../ai-record/models-of-call.js';
import { assertNodeMayPay, settleDecideCall } from './internal/settlement.js';
import { readProgramMap, NODE_READ } from '../compliance/data-map-access.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { decideAppOf, verifiedAppOf } from './asking-app.js';
import { createScrubber } from './scrub.js';
import { answersForCaller, optionNamesOf, scrubQuestions, toRecordAnswer } from './internal/answers.js';
import { holdDecision, readDecisionMoney, type DecisionCall, type DecisionMoney } from './internal/call-hold.js';
import { checkDecideRequest, DEFAULT_DECIDE_LIMITS, estimateTokens, type JevQuestion } from './limits.js';
import { callSystemOne, SystemOneError, type SystemOnePaid } from './internal/systemone-client.js';
import {
  selectProvider, decisionModelRef, providerViolations, assertOwnerProviderAllowed, assertProviderReachable,
  providerAllowOrigins, readOwnerProviderKey, ownerProviderKeyState, envKeyOf,
  type DecisionProvider, type ProviderChosenBy,
} from './providers.js';
import { takeSlot } from './internal/pacer.js';
import { readDecidePolicy, readOwnDecideKey } from './settings.js';
import { DecideError } from '../decide-record/errors.js';
import { agentNameOf, readAgentKey } from '../ai/agent-keys.js';
import { ruleForCaller, type RuleCallerKind } from './rules.js';
import { evaluateRule, fieldsOutside, type DecisionRule } from './internal/rule-validate.js';
import { gateSettingOf, gateApplies, openGateItem } from './gate.js';
import { requireAiCallTurnOnNode, type AiCallLimitMark } from '../account/limits.js';
import { noticeBareNameMatch } from '../ai/app-name-notice.js';
import { appInCustody, APP_IN_CUSTODY, APP_IN_CUSTODY_MESSAGE } from '../app-record/custody-gate.js';

/** How many characters of `subject` and `gates` a record keeps. */
const MAX_LABEL_CHARS = 500;
/** How many bytes of JSON the thresholds a caller states may have. */
const MAX_THRESHOLDS_BYTES = 16 * 1024;

export interface DecideCaller {
  /** The resolved identity whose account pays and owns the record. */
  gaii: string;
  /** Who asked: the owner, their agent, or their app. Recorded as given. */
  principal: string;
  /** The app's own reference ("owner/filename.html") when an app-grant token asked. */
  appRef?: string;
  /** The app name the caller states. It counts only when the credential names no app (asking-app.ts). */
  appId?: string;
  /** The human owner acting directly. Only they may skip the scrubber without a policy saying so. */
  isOwner: boolean;
  /**
   * True when the caller reads the owner's private records as the owner does (owner-scope-read.ts
   * readsAsOwner: the owner in person, an app grant, an agent holding memory:read-as-owner). Set by
   * the REST route and the MCP tool from the caller, never read from a request body. A decision run
   * reads `keys` and `prefix`, and shows the runs of others, only to such a caller (runs.ts).
   */
  readsAll?: boolean;
  /**
   * The roles and scopes of an agent that started or resumed a decision run, so the run reads the
   * owner's records as that agent and its clearance and the labels' audience apply (runs.ts;
   * secaudit2026oct22). Set by the REST route and the MCP tool from the credential, never from a
   * body. Absent for the owner in person and an app grant, whose runs read as before.
   */
  readerAs?: { roles: readonly string[]; scopes: readonly string[] };
  /**
   * The app grant that asks, with its scopes, so a decision run over stored records (`keys`, `prefix`)
   * asks memory:read of it beside ai:use (services/ai/use-reach.ts). Set by the REST route and the MCP
   * tool from the credential, never from a body. Absent for the owner in person and an agent.
   */
  appActor?: AiUseActor;
  /** 'exempt' for node-internal work (an item of a run, the classifier, a refinery batch); absent,
   *  the decision counts against the account's AI call limit (services/account/limits.ts). Set by
   *  the code that builds the caller, never read from a request body. */
  limit?: AiCallLimitMark;
  /** The decision run this call is an item of. Such a call waits for the calls in flight instead of being
   *  refused for what they hold, and ends with the run (call-hold.ts). Never read from a request body. */
  work?: UnattendedWork;
  /** The models the stored content in the state may go to, from the read of it (decide/call-models.ts).
   *  Never read from a request body. */
  models?: ModelsOfCall;
}

export interface DecideInput {
  state: unknown;
  /** The questions, unless `rule` names the owner's decision rule that holds them. */
  questions?: Record<string, JevQuestion>;
  /** The id of one of the owner's decision rules. With it, the caller sends only the state. */
  rule?: string;
  /**
   * The decision provider to ask (services/decide/providers.ts). Beside a rule that names its own,
   * it is refused. Without it: the agent's, the owner's default, the node's.
   */
  provider?: string;
  /** Set only so that a caller who sends bands beside a rule is refused rather than ignored. */
  bands?: unknown;
  /**
   * The owner trying a rule on its sample. A try is a real, paid, recorded decision, but it is not
   * one of the RULE's decisions: counted among them it would flatter or spoil the quality numbers
   * with a state the owner wrote to get a known answer. No door takes this from a request body.
   */
  trial?: boolean;
  /** What the decision is about: a memory key, a record id. Lets the owner ask "what was decided about X". */
  subject?: string;
  /** What the answer gates, in the caller's words ("send the reply", "archive the thread"). */
  gates?: string;
  /** The thresholds in force, exactly as the caller will apply them. A 0.72 means nothing without them. */
  thresholds?: Record<string, unknown>;
  /** Extra person names to scrub, beyond the node's contacts (a CRM record's own contact list). */
  names?: string[];
  /** The caller says this content is public and needs no scrubbing. Honoured per DecidePolicy. */
  publicContent?: boolean;
  /** Reuse an identical earlier decision. Default true. */
  cache?: boolean;
  /**
   * Scrub every class whatever the owner allows, and never skip the scrub. The Content Classifier
   * sets it (TARGET-082 V3): content judged for its sensitivity is exactly what must not leave as it
   * is. No door takes it from a request body.
   */
  strictScrub?: boolean;
}

export interface DecideResult {
  decision_id: string;
  model: string;
  answers: Record<string, AiDecisionAnswer>;
  cached: boolean;
  scrub: { removed: Record<string, number>; total: number; skipped: boolean };
  usage: { input_tokens: number; cost_usd: number };
  key_source: AiDecisionKeyScope;
  request_id: string | null;
  /** Which provider answered, where it ran, and which choice picked it. */
  provider: { id: string; kind: 'hosted' | 'local'; chosen_by: ProviderChosenBy };
  /** Present when a decision rule ran. */
  rule?: { id: string; version: number };
  /** What the rule's thresholds and bands made of the answers. */
  outcome?: AiDecisionOutcome;
  /** The weakest certainty among the thresholded answers, which the bands cut. Null when the model
   *  gave no certainty at all: the bands have nothing to cut, so the outcome is `ask`. When only some
   *  of them had one, this is the weakest of those, and the outcome is at most `ask`. */
  result?: number | null;
  /** Per thresholded question: did its answer reach its floor. */
  passed?: Record<string, boolean>;
  bands?: { act: number; ask: number };
  /** Whether the agent's gate held it to this rule, and the owner's item when it stopped the action. */
  gate?: { on: boolean; stopped: boolean; task?: string };
  /**
   * May the caller go ahead with what the rule decides. False only when the gate is on and the
   * outcome is under the act band; an ungated caller reads `outcome` and decides for itself.
   */
  proceed?: boolean;
}

/** JSON with object keys sorted at every depth, so equal values hash equally. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

const sha256 = (s: string): string => `sha256:${createHash('sha256').update(s).digest('hex')}`;

/** The name of a provider key's minute window (pacer.ts): the same for equal keys, and it holds nothing of the key. */
const windowOfKey = (key: string): string => `hmac:${createHmac('sha256', key).update('decide-minute-window').digest('hex')}`;

/** The person names this node knows for the owner: their accepted contacts' display names. */
async function knownNamesFor(storage: Storage, gaii: string): Promise<string[]> {
  const names: string[] = [];
  try {
    const contacts = (await storage.listContacts(gaii, { state: 'accepted' })).slice(0, 500);
    const records = await Promise.all(contacts.map(c => storage.getGHII(c.contactId).catch((err: unknown) => {
      logger.warn('[decide] one contact could not be read for the scrubber', { contact: c.contactId, error: String(err) });
      return null;
    })));
    for (const r of records) {
      const n = r?.displayName?.trim();
      if (n && n.length >= 3) names.push(n);
    }
  } catch (err) {
    // The pattern detectors still run; only the contact names are missing, and the log says so.
    logger.warn('[decide] could not read contact names for the scrubber', { gaii, error: String(err) });
  }
  return names;
}

/**
 * An app must have said, in its data map, where the data goes when it leaves the machine: a row
 * naming the provider. A local provider sends nothing off the machine, so there is nothing to declare.
 * An outside app says it in the same document, at `owner/eco:<app>`, which its own token may write.
 */
async function assertDeclaredInDataMap(storage: Storage, config: AimeatConfig, caller: DecideCaller, provider: DecisionProvider): Promise<void> {
  const app = verifiedAppOf(caller);
  if (!app || !provider.leaves) return;
  const outside = app.startsWith('eco:');
  const appRef = outside ? `${localAccountName(caller.gaii)}/${app}` : app;
  const where = outside ? ` Send the whole map with PUT /v1/datamap/apps/${appRef}; the app's own token may write it.` : '';
  // The node's own check, so the app's visibility does not apply: a private app declares too.
  const result = await readProgramMap(storage, config, NODE_READ, appRef, new Date().toISOString());
  if ('refusal' in result) {
    throw new DecideError('DATAMAP_REQUIRED', 403,
      `This app has no data map this node can read, so it may not send data to the decision model. ${result.refusal.message}`);
  }
  const leaves = result.dataMap?.leaves ?? [];
  const typesafe = provider.id === 'typesafe';
  const host = URL.canParse(provider.url) ? new URL(provider.url).host.toLowerCase() : '';
  const names = (s: string): boolean => typesafe
    ? /typesafe|\bjev\b/i.test(s)
    : s.toLowerCase().includes(provider.id) || s.toLowerCase().includes(provider.title.toLowerCase()) || (!!host && s.toLowerCase().includes(host));
  if (!leaves.some(l => names(`${l.to} ${l.what}`))) {
    throw new DecideError('DATAMAP_REQUIRED', 403, (typesafe
      ? 'Before this app can ask the decision model, its data map must say what goes to TypeSafe: add a "leaves" row whose "to" names TypeSafe (for example { what: "scrubbed text of the record being judged", to: "TypeSafe (decision model, USA)", recallable: false }).'
      : `Before this app can ask the decision provider '${provider.id}', its data map must say what goes there: add a "leaves" row whose "to" names '${provider.title}' or ${host}.`) + where);
  }
}

/**
 * The bands a caller states go into the record as they are. They are a few numbers per question, and were
 * stored whatever their size (security review portion 42, F-97a0217c93).
 */
function assertThresholdsFit(thresholds: unknown): void {
  if (thresholds === undefined || thresholds === null) return;
  if (estimateTokens(thresholds) * 4 > MAX_THRESHOLDS_BYTES) {
    throw new DecideError('INVALID_REQUEST', 400,
      `thresholds are the numbers your answers are held to, at most ${MAX_THRESHOLDS_BYTES / 1024} kB. Keep anything longer in a memory record.`);
  }
}

/** Whether the call waits, and for which calls (call-hold.ts): an item of a run, or the node's own work. */
function waitOf(caller: DecideCaller, account: AccountWatch): DecisionCall['wait'] {
  if (caller.work) return { work: caller.work };
  return caller.limit === 'exempt' ? { work: { account, ended: async () => false }, beside: true } : undefined;
}

/** What the operator's key may still pay, for the hold (call-hold.ts). */
type NodeMoney = NonNullable<DecisionMoney['node']>;

/**
 * Which key pays, strongest first: the agent's own, the owner's own, then the node's while the
 * owner's allowance lasts. With none of the three, the answer is an instruction, not a bare error.
 */
async function resolveDecideKey(
  storage: Storage, config: AimeatConfig, gaii: string, agent: string | null, sendTo: string,
): Promise<{ key: string; scope: AiDecisionKeyScope; node?: NodeMoney }> {
  const agentKey = agent ? await readAgentKey(storage, config, gaii, agent, 'decide', sendTo) : null;
  if (agentKey) return { key: agentKey, scope: 'agent' };
  const own = await readOwnDecideKey(storage, config, gaii, sendTo);
  if (own) return { key: own, scope: 'own' };
  const nodeKey = config.decideInstanceKey.trim();
  if (!nodeKey) {
    throw new DecideError('NO_API_KEY', 400, agent
      ? `No TypeSafe key is set for this call. The owner sets one for the agent "${agent}" on the agent's page (Profile, Agents, ${agent}, AI keys), or their own under Settings, AI models, Decision model, and tests it there. Then run this again.`
      : 'No TypeSafe key is set. Add your own under Settings, AI models, Decision model and press Test, or ask the operator to give the node one.');
  }
  // The same answer as every other call on the node's key: the allowance, then the operator's mode
  // and daily limits once it is spent (ai-allowance.ts nodeKeyStanding; secaudit 2026-10, AI-1).
  const standing = await assertNodeMayPay(storage, config, gaii, 'decide');
  return { key: nodeKey, scope: 'node', node: { which: 'decide', standing } };
}

/**
 * The key for this provider. The key chain above belongs to the node's configured provider; an
 * owner's provider has its own key; an operator's names a variable; a local one needs none.
 */
async function resolveProviderKey(
  storage: Storage, config: AimeatConfig, gaii: string, agent: string | null, provider: DecisionProvider,
): Promise<{ key: string | null; scope: AiDecisionKeyScope; node?: NodeMoney }> {
  if (provider.auth.type === 'none') return { key: null, scope: 'none' };
  if (provider.auth.type === 'env') {
    // The operator's variable. An optional one left unset sends no key; a required one is refused.
    const key = envKeyOf(provider);
    // It spends as the node's, so the allowance answers first. A local model costs nothing.
    const standing = key && provider.kind !== 'local' ? await assertNodeMayPay(storage, config, gaii, 'provider') : null;
    return key ? { key, scope: 'node', ...(standing ? { node: { which: 'provider', standing } } : {}) } : { key: null, scope: 'none' };
  }
  if (provider.source === 'owner') {
    const key = await readOwnerProviderKey(storage, config, gaii, provider);
    // Saved for another host than the provider sends to now: the way on is to allow it, not to add one.
    const held = key ? undefined : (await ownerProviderKeyState(storage, gaii, provider)).held;
    if (held) {
      throw new DecideError('NO_API_KEY', 400, held.message,
        { provider: provider.id, reason: 'KEY_HELD', given_for: held.given_for, sends_to: held.sends_to });
    }
    if (!key) throw new DecideError('NO_API_KEY', 400, `Your decision provider '${provider.id}' has no key. The owner adds it with PUT /v1/ai/decide/providers/${provider.id} and an api_key.`);
    return { key, scope: 'own' };
  }
  return resolveDecideKey(storage, config, gaii, agent, provider.url);
}

function mapProviderError(e: SystemOneError, scope: AiDecisionKeyScope, provider: DecisionProvider): DecideError {
  const details = {
    provider: provider.id, provider_status: e.status, request_id: e.requestId,
    ...(e.code === 'JEV_INVALID' ? { provider_detail: e.detail } : {}),
  };
  const name = provider.id === 'typesafe' ? 'TypeSafe' : provider.title;
  switch (e.code) {
    case 'JEV_UNAUTHORIZED':
    case 'JEV_FORBIDDEN':
      if (scope === 'agent') return new DecideError('INVALID_API_KEY', PROVIDER_KEY_REFUSED_STATUS, `${name} refused this agent's key. The owner checks it on the agent's page.`, details);
      return scope === 'own'
        ? new DecideError('INVALID_API_KEY', PROVIDER_KEY_REFUSED_STATUS, `${name} refused your key. Check it in AI settings.`, details)
        : new DecideError('INVALID_API_KEY', PROVIDER_KEY_REFUSED_STATUS, `${name} refused this node's key. The operator has been told in the log.`, details);
    case 'JEV_RATE_LIMITED':
      return new DecideError('RATE_LIMITED', 429, `${name} is limiting requests right now. Try again shortly.`, details);
    // A 404 (no such model or address) repeats on every retry, as a 400 does (aiprov plan, A10).
    case 'JEV_INVALID':
    case 'JEV_BAD_REQUEST':
    case 'JEV_NOT_FOUND':
      return new DecideError('PROVIDER_REJECTED', 422, `${name} refused the request: ${e.message}`, details);
    // The provider did answer, with more than the node reads. The client's sentence names the
    // provider and the ceiling; the code stays the one every provider failure has on every road.
    case 'JEV_TOO_LARGE':
      return new DecideError('PROVIDER_ERROR', 502, e.message, details);
    default:
      return new DecideError('PROVIDER_ERROR', 502, `The decision model did not answer: ${e.message}`, details);
  }
}

/**
 * Ask the decision model, on behalf of one owner. Throws DecideError (or AiCompletionError from the
 * shared budget checks) before anything is sent when the call may not happen.
 */
export async function decideForOwner(
  storage: Storage, config: AimeatConfig, callerIn: DecideCaller, inputIn: DecideInput,
): Promise<DecideResult> {
  // One app, one cap, one row in the register (decideAppOf): the allowlist, the notice, the budget, the
  // hold, the record and the usage row below all read this name.
  const caller: DecideCaller = { ...callerIn, appId: decideAppOf(callerIn) };
  // 1 ── switch, shape, limits
  if (!config.decideEnabled) {
    throw new DecideError('DECIDE_DISABLED', 503, 'The operator has turned the decision model off on this node.');
  }
  // POST /v1/ai/decide, the rule try route and aimeat_decide all arrive here: one count per account,
  // before anything is read, sent or recorded.
  await requireAiCallTurnOnNode(config, caller.gaii, caller.limit);
  // The model answers after a while, and the account can be erased meanwhile (ai/account-watch.ts).
  const account = watchAccount(storage, caller.gaii);
  const limits = {
    ...DEFAULT_DECIDE_LIMITS,
    maxRequestTokens: config.decideMaxRequestTokens,
    maxChoiceOptions: config.decideMaxChoiceOptions,
  };
  // A named rule brings the questions, the thresholds and what it gates. The caller brings the state.
  const agent = agentNameOf(caller.principal, caller.gaii);
  const rule = inputIn.rule !== undefined ? await loadRule(storage, caller, agent, inputIn) : null;
  const input: DecideInput = rule
    ? { ...inputIn, questions: rule.questions, thresholds: rule.thresholds, gates: rule.decides }
    : inputIn;
  const questions = input.questions as Record<string, JevQuestion>;
  const violations = checkDecideRequest(input.state, questions, limits);
  if (violations.length) {
    throw new DecideError('INVALID_REQUEST', 400, violations.map(v => v.message).join(' '), { violations });
  }
  assertThresholdsFit(input.thresholds);
  // Held to one length here, for the callers that do not go through the REST route (MCP, a run).
  const subject = input.subject?.slice(0, MAX_LABEL_CHARS) ?? null;
  const gates = input.gates?.slice(0, MAX_LABEL_CHARS) ?? null;

  // 1b ── the provider, strongest choice first, and what it can carry, before anything is read
  const { provider, chosenBy } = await selectProvider(storage, config, {
    ownerGhii: caller.gaii, agent,
    named: rule?.provider ?? inputIn.provider ?? null,
    namedBy: rule?.provider ? 'rule' : 'call',
  });
  // The content of the state may go only to some models: refused here, a stored answer of it included.
  if (caller.models && !caller.models.allows(decisionModelRef(provider))) {
    throw new DecideError('CLASSIFIED', 403, `The rules of the content in this state do not let the decision provider "${provider.title}" read it. Leave that content out, or choose a provider the rules allow.`, { provider: provider.id });
  }
  const cannot = providerViolations(provider, input.state, questions);
  if (cannot.length) {
    throw new DecideError('PROVIDER_CANNOT_CARRY', 400, cannot.map(v => v.message).join(' '), { provider: provider.id, violations: cannot });
  }
  const local = provider.kind === 'local';

  // 2 ── an app must have declared where its data goes
  await assertDeclaredInDataMap(storage, config, caller, provider);

  // 3 ── the owner's allowlist and budget, the same money as a completion. A local provider costs
  //      nothing, so neither the budget nor the agent's cap has anything to say about it.
  const prefsRec = await storage.getMemory(caller.gaii, 'openrouter.settings');
  const prefs = (prefsRec?.value as Record<string, unknown>) ?? {};
  assertAppAllowed(prefs, caller.appId, caller.gaii);
  // An app in custody makes no AI call until it is given on, the decision model included
  // (services/app-record/custody-gate.ts, as completion.ts asks it). By the name as given: the budget's
  // name (canonicalAiAppId) has no `.html`, and the app's identity is kept under its file name.
  const custodyRef = callerIn.appRef ?? callerIn.appId;
  if (custodyRef && await appInCustody(storage, config.nodeId, custodyRef)) throw new DecideError(APP_IN_CUSTODY, 423, APP_IN_CUSTODY_MESSAGE);
  // Another author's app let in by its file name alone: the owner is told once (secaudit2026oct26).
  if (caller.appId) void noticeBareNameMatch(storage, caller.gaii, prefs, caller.appId);
  // An item of a run and the node's own work wait for the calls in flight; one that asks hears at once.
  const wait = waitOf(caller, account);
  const { money, refusal } = await readDecisionMoney({ storage }, caller.gaii, agent, 0);
  let dailyBudgetUsd = 0;
  if (!local) {
    dailyBudgetUsd = assertWithinBudget(money.usage, prefs, caller.appId, caller.gaii);
    // The cap reached by what is spent, or by what the calls in flight hold for one that does not wait.
    if (refusal && !(wait && money.agentCap && money.agentCap.spentUsd < money.agentCap.capUsd)) {
      throw new DecideError('AGENT_QUOTA_EXHAUSTED', 402, refusal);
    }
  }

  // 4 ── scrub
  const policy = await readDecidePolicy(storage, caller.gaii);
  const skipScrub = !inputIn.strictScrub && input.publicContent === true && (caller.isOwner || policy.allowPublicOptOut);
  const scrubber = skipScrub ? null : createScrubber({
    knownNames: [...(await knownNamesFor(storage, caller.gaii)), ...(input.names ?? []).filter(n => typeof n === 'string')],
    allow: inputIn.strictScrub ? [] : policy.allow,
  });
  const state = scrubber ? scrubber.value(input.state) : input.state;
  const { sent, optionBack } = scrubQuestions(questions, scrubber);
  const scrubReport = scrubber ? scrubber.report() : { removed: {}, total: 0, allowed: [] };

  const model = provider.model;
  const stateJson = canonicalJson(state);
  // The configured provider keeps the cache key it always had, so an owner who changed nothing
  // keeps their cache; any other provider's answers are cached apart from it.
  const cacheScope = provider.source === 'node' && provider.id === config.decideProviderId ? model : `${provider.id}\n${model}`;
  const cacheKey = sha256(`${cacheScope}\n${stateJson}\n${canonicalJson(sent)}`);
  const stateHash = sha256(stateJson);
  const base = {
    id: randomUUID(), ownerGhii: caller.gaii, principal: caller.principal,
    appId: caller.appId ?? null, subject, cacheKey,
    createdAt: new Date().toISOString(),
  };
  const recordCommon = {
    spec: 'aimeat.decision/v1' as const, provider: provider.id, providerKind: provider.kind,
    questions: sent as Record<string, AiDecisionQuestion>,
    thresholds: input.thresholds ?? null, gates, subject,
    // `allowed` names the classes the owner let through, so "0 removed" is not read as "none
    // found" (incident 2026-09-27: an address left while the record said nothing was removed).
    stateHash, scrub: { removed: scrubReport.removed as Record<string, number>, total: scrubReport.total, allowed: scrubReport.allowed },
    ...(policy.storeState ? { scrubbedState: state } : {}),
    ...(rule ? { bands: rule.bands } : {}),
  };
  // What the rule makes of a set of answers, a cached set included: the thresholds may have been
  // tuned since the answers were first given, and the outcome is always today's rule's.
  const judge = (answers: Record<string, AiDecisionAnswer>) =>
    judgeByRule(storage, caller, agent, rule, { decisionId: base.id, subject: base.subject, answers, trial: input.trial === true });

  // 5 ── the cache is the record table
  if (input.cache !== false && config.decideCacheHours > 0) {
    const since = new Date(Date.now() - config.decideCacheHours * 3_600_000).toISOString();
    const hit = await storage.findCachedAiDecision(caller.gaii, cacheKey, since);
    // In this call's own option names; an answer that cannot be told in them is asked for anew.
    const answers = hit ? answersForCaller(hit.record, optionBack) : null;
    if (hit && answers) {
      const j = await judge(answers);
      const row: AiDecisionRow = {
        ...base, model: hit.model, ...j.columns, keyScope: hit.keyScope, provider: provider.id, providerKind: provider.kind,
        record: {
          ...recordCommon, model: hit.model, answers, ...optionNamesOf(answers, optionBack),
          usage: { inputTokens: 0, costUsd: 0 }, requestId: hit.record.requestId,
          keyScope: hit.keyScope, cachedFrom: hit.id, ...j.record,
        },
      };
      await writeRecord(storage, row);
      return {
        decision_id: row.id, model: hit.model, answers, cached: true,
        scrub: { ...recordCommon.scrub, skipped: skipScrub },
        usage: { input_tokens: 0, cost_usd: 0 }, key_source: hit.keyScope, request_id: hit.record.requestId,
        provider: { id: provider.id, kind: provider.kind, chosen_by: chosenBy },
        ...j.result,
      };
    }
  }

  // 6 ── the key, and what the call may cost, held until it is metered (call-hold.ts): of the decisions
  //      sent side by side, each sees the ones still running. A local provider costs nothing.
  assertOwnerProviderAllowed(provider, config);
  assertProviderReachable(provider, config);
  const { key, scope, node } = await resolveProviderKey(storage, config, caller.gaii, agent, provider);
  const estimateUsd = (estimateTokens({ state, questions: sent }) / 1_000_000) * provider.pricePerMtok;
  if (money.agentCap) money.agentCap.holdUsd = Math.max(money.agentCap.holdUsd, estimateUsd);
  const held = local ? { money, release: () => {} } : await holdDecision({ storage, config }, {
    gaii: caller.gaii, agent, prefs, dailyBudgetUsd, estimateUsd,
    ...(caller.appId ? { appId: caller.appId } : {}), ...(wait ? { wait } : {}),
  }, node ? { ...money, node } : money);

  // Meters what the provider says it used, for an answer the node can use and for one it cannot. A local
  // provider is free and touches no ledger. It throws ACCOUNT_GONE when the account was erased meanwhile.
  const meter = async ({ model: answeredBy, usage }: SystemOnePaid): Promise<number> => {
    const costUsd = local ? 0 : (usage.input_tokens / 1_000_000) * provider.pricePerMtok;
    // An ecosystem app is the asker in the ledger too.
    const verifiedApp = verifiedAppOf(caller);
    await settleDecideCall(storage, config, account, caller.gaii, {
      scope: local ? 'none' : scope, usageToday: held.money.usage, source: 'ai-decide',
      costUsd, tokens: usage.input_tokens, appId: caller.appId, model: answeredBy, provider: provider.id,
      promptTokens: usage.input_tokens, completionTokens: usage.output_tokens,
      ...(agent ? { agent } : {}), ...(verifiedApp ? { verifiedApp } : {}),
    });
    return costUsd;
  };

  const answers: Record<string, AiDecisionAnswer> = {};
  let res;
  let costUsd: number;
  try {
    // The minute window for that key (a keyless provider's window is its address). The operator's key and
    // model serve every account, so each account that asks has a part of the minute (pacer.ts).
    const shared = scope === 'node' || (scope === 'none' && provider.source !== 'owner');
    const minute = key ? windowOfKey(key) : sha256(`${provider.id}\n${provider.url}`);
    const waitMs = takeSlot(minute, config.decideRequestsPerMinute, Date.now(),
      shared ? { account: caller.gaii, background: !!caller.work } : undefined);
    if (waitMs > 0) {
      throw new DecideError('RATE_LIMITED', 429,
        `This node has sent its minute's worth of decisions on this key. Try again in ${Math.ceil(waitMs / 1000)} s.`,
        { retry_after_ms: waitMs });
    }

    // 7 ── the call
    try {
      res = await callSystemOne({
        url: provider.url, key, request: { model, state, questions: sent },
        allowOrigins: providerAllowOrigins(provider, config),
        providerName: provider.id === 'typesafe' ? 'TypeSafe' : provider.title,
        ...(provider.adapter ? { adapter: provider.adapter } : {}),
      });
    } catch (e) {
      // An answer that cannot be used was still paid for when the provider reported its usage.
      if (e instanceof SystemOneError && e.paid) await meter(e.paid);
      else await account.mustBeThere();
      if (e instanceof SystemOneError) {
        if (scope === 'node' && (e.code === 'JEV_UNAUTHORIZED' || e.code === 'JEV_FORBIDDEN')) {
          logger.error('[decide] a provider refused the node key', { provider: provider.id, requestId: e.requestId });
        }
        throw mapProviderError(e, scope, provider);
      }
      throw e;
    }

    // 8 ── real names back, meter, record.
    for (const [id, a] of Object.entries(res.answers)) answers[id] = toRecordAnswer(a, optionBack.get(id));
    // Erased while the model worked: this throws, so no open item and no decision is stored either.
    costUsd = await meter(res);
  } finally {
    // The spend is metered (or nothing was spent): the hold ends, and a call planned before that reads again.
    held.release();
  }

  const j = await judge(answers);
  const inputTokens = res.usage.input_tokens;
  const row: AiDecisionRow = {
    ...base, model: res.model, ...j.columns, keyScope: scope, provider: provider.id, providerKind: provider.kind,
    record: {
      ...recordCommon, model: res.model, answers, ...optionNamesOf(answers, optionBack),
      usage: { inputTokens, costUsd }, requestId: res.requestId, keyScope: scope, ...j.record,
    },
  };
  await writeRecord(storage, row);

  return {
    decision_id: row.id, model: res.model, answers, cached: false,
    scrub: { ...recordCommon.scrub, skipped: skipScrub },
    usage: { input_tokens: inputTokens, cost_usd: costUsd }, key_source: scope, request_id: res.requestId,
    provider: { id: provider.id, kind: provider.kind, chosen_by: chosenBy },
    ...j.result,
  };
}

/** Who is asking, for the rule's `use` lock: the owner in person, one of their agents, or an app. */
function callerKindOf(caller: DecideCaller, agent: string | null): RuleCallerKind {
  if (caller.isOwner) return 'owner';
  return agent && !caller.appRef ? 'agent' : 'app';
}

/** The same answer for a door that holds only the caller (a run, the rules list). */
export function ruleCallerKind(caller: DecideCaller): RuleCallerKind {
  return callerKindOf(caller, agentNameOf(caller.principal, caller.gaii));
}

/**
 * The rule a call named, after the three refusals that need nothing but the request: the rule is not
 * there or not for this kind of caller, the caller sent what the rule fixes, the state carries a
 * field the rule does not list.
 */
async function loadRule(storage: Storage, caller: DecideCaller, agent: string | null, input: DecideInput): Promise<DecisionRule> {
  if (typeof input.rule !== 'string' || !input.rule) {
    throw new DecideError('INVALID_REQUEST', 400, 'rule is the id of one of the owner\'s decision rules.');
  }
  const fixed = (['questions', 'thresholds', 'bands', 'gates'] as const).filter(f => input[f] !== undefined);
  if (fixed.length) {
    throw new DecideError('RULE_FIXES_QUESTIONS', 400,
      `A call that names a rule sends only the state: the rule holds the ${fixed.join(', ')}. Leave ${fixed.length === 1 ? 'it' : 'them'} out, or ask without a rule.`);
  }
  const rule = await ruleForCaller(storage, caller.gaii, input.rule, callerKindOf(caller, agent));
  // A rule that names its provider fixes it, the way it fixes its questions. One that names none
  // leaves the choice to the call, the agent, the owner and the node, in that order.
  if (rule.provider && input.provider !== undefined && input.provider !== rule.provider) {
    throw new DecideError('RULE_FIXES_QUESTIONS', 400,
      `The rule '${rule.id}' runs on the decision provider '${rule.provider}'. Leave provider out, or ask without a rule.`);
  }
  const extra = fieldsOutside(rule.sends, input.state);
  if (extra.length) {
    throw new DecideError('STATE_OUTSIDE_RULE', 400,
      `The rule '${rule.id}' takes a state with these fields only: ${rule.sends.join(', ')}. Not allowed: ${extra.join(', ')}.`);
  }
  return rule;
}

/**
 * The rule's verdict on a set of answers, and the gate. Without a rule every part is empty, so the
 * two call sites spread it without asking.
 */
async function judgeByRule(
  storage: Storage, caller: DecideCaller, agent: string | null, rule: DecisionRule | null,
  d: { decisionId: string; subject: string | null; answers: Record<string, AiDecisionAnswer>; trial: boolean },
): Promise<{
  columns: Pick<AiDecisionRow, 'rule' | 'ruleVersion' | 'outcome'>;
  record: { gate?: { on: true; stopped: boolean; task?: string } };
  result: Pick<DecideResult, 'rule' | 'outcome' | 'result' | 'passed' | 'bands' | 'gate' | 'proceed'>;
}> {
  if (!rule) return { columns: { rule: null, ruleVersion: null, outcome: null }, record: {}, result: {} };
  const e = evaluateRule(rule, d.answers);
  // Only an agent is gated: an app's own code reads the outcome, and the owner is who a gate asks.
  const on = callerKindOf(caller, agent) === 'agent' && gateApplies(await gateSettingOf(storage, caller.gaii, agent as string), rule);
  const stopped = on && e.outcome !== 'act';
  const task = stopped
    ? await openGateItem(storage, caller.gaii, { rule, agentGaii: caller.principal, outcome: e.outcome, decisionId: d.decisionId, subject: d.subject, answers: d.answers })
    : undefined;
  return {
    columns: d.trial ? { rule: null, ruleVersion: null, outcome: null } : { rule: rule.id, ruleVersion: rule.version, outcome: e.outcome },
    record: on ? { gate: { on: true, stopped, ...(task ? { task } : {}) } } : {},
    result: {
      rule: { id: rule.id, version: rule.version }, outcome: e.outcome, result: e.result, passed: e.passed,
      bands: rule.bands, gate: { on, stopped, ...(task ? { task } : {}) }, proceed: !stopped,
    },
  };
}

/** A decision that happened is recorded; a failure to record is logged, never thrown at the payer. */
async function writeRecord(storage: Storage, row: AiDecisionRow): Promise<void> {
  try {
    await storage.createAiDecision(row);
    // The owner's open page lists recent decisions; it hears about this one without polling.
    emitChange('ai-decisions', row.ownerGhii);
  } catch (err) {
    logger.error('[decide] decision record failed to write: a decision was made and is not on the register', {
      id: row.id, gaii: row.ownerGhii, requestId: row.record.requestId, error: String(err),
    });
  }
}

export { DecideError, AiCompletionError };
// The register of what was decided (register.ts), under the names its callers have always imported here.
export {
  listDecisions, decisionStats, decisionStatsFor, getDecision, reviewDecision, type DecisionReviewer,
} from './internal/register.js';
