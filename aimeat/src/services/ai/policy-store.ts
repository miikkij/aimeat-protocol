/**
 * @file policy-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the model policy's inputs live and how they are read and written (System 2
 *   plan, V2): the owner's `ai.policy.models` memory record, the operator's recommended list
 *   (AIMEAT_AI_RECOMMENDED_MODELS, editable on the Config tab) and an app's own `models=` list from
 *   its published `<meta name="aimeat-ai">`. The decision itself is services/ai/policy.ts.
 *
 *   ONE WRITER. writeOwnerAiPolicy() is what the owner's route (PUT /v1/ai/policy) and the confirmed
 *   proposal of `aimeat_ai_policy_set` both call, so the validation and the record shape are written
 *   once. The key is under the reserved `ai.policy.` prefix, so no app and no delegated write reaches it
 *   through the memory API.
 * @structure
 *   - POLICY_KEY — the owner's record
 *   - recommendedModelsOf(config) — the operator's list, parsed once per value
 *   - readOwnerAiPolicy / writeOwnerAiPolicy — the owner's record
 *   - appModelsOf(storage, payer, appRef) — an app's own list, cached for a minute
 *   - setOwnerAiPolicy() — the owner writes; an agent proposes and confirms with a token
 *   - policyView() — what GET /v1/ai/policy and the MCP tool show
 * @version-history
 *   v1.5.0 — 2026-12-22 — A change that leaves `apps` or `agents` out keeps the lists stored when the
 *     write lands, in a save and in a proposal; `ifUpdatedAt` refuses the owner's save made from a policy
 *     that another save replaced (security review portion 31).
 *   v1.4.0 — 2026-12-22 — The policy is written on its version; a confirmed proposal whose policy the
 *     owner changed meanwhile answers a new proposal (F-f37e6fda39). policyView: an app reads its own
 *     rules only (F-e3d4f08a66, F-a47f62498a). appAiMetaOf: an app the payer may not open answers as a
 *     missing one, unless the app itself calls (F-92d99a101c; security review portion 31).
 *   v1.1.1 — 2026-11-20 — appAddress adds `.html` through htmlFilenameOf (services/app-record/app-ref.ts); a `.htm` app keeps its file.
 *   v1.1.0 — 2026-11-19 — An applied change writes the ai_settings_changed account event, naming the
 *     agent that applied it with its confirm token (settings-trail.ts; feature audit 2026-11-19, 2.3).
 *   v1.0.0 — 2026-09-28 — Initial (V2 of the System 2 plan).
 *   v1.1.0 — 2026-09-28 — appAiMetaOf(): the app's prefer.* and local.* beside its models (V5).
 *   v1.3.0 — 2026-11-07 — policyView(): `operator`, the operator's allowed models and lock (Jouni, 2026-11-07).
 *   v1.2.0 — 2026-09-28 — appAiMetaOf(): the app's address and its declared AI roles (roles.ts).
 */
import type { AimeatConfig } from '../../config.js';
import type { AiCapability } from '../ai-record/types.js';
import type { AppAiRole } from '../app-record/ai-roles.js';
import type { AppRecord, Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { isSameAccount } from '../../utils/same-account.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { updatePrivateRecord } from '../record/private-record.js';
import { mayOpenApp } from '../app-access/access.js';
import { accountAppReader, hiddenFromReader } from '../app-access/read-gate.js';
import {
  assertStillAsProposed, ChangedSinceProposal, confirmedState, proposalToken, PROPOSAL_REFUSAL,
  type ProposalRefusal, type SettingsActor,
} from './settings-proposal.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { allowedModelsOf, modelsLocked } from './node-model-rules.js';
import { recordAiSettingsApplied } from './settings-trail.js';
import {
  normaliseOwnerPolicy, readOwnerPolicy, withStoredLists, parseRecommendedModels, isModelRef,
  type OwnerAiPolicy, type RecommendedModels,
} from './policy.js';
import { htmlFilenameOf } from '../app-record/app-ref.js';

/** The owner's model policy. Under the reserved `ai.policy.` prefix (utils/reserved-keys.ts). */
export const POLICY_KEY = 'ai.policy.models';

let recommendedCache: { raw: string; models: RecommendedModels } | null = null;

/**
 * The operator's recommended models. Parsed once per distinct value, because the Config tab can
 * change it while the node runs and every AI call reads it. A malformed entry is left out and
 * logged once; the node never fails a call over the operator's typo.
 */
export function recommendedModelsOf(config: AimeatConfig): RecommendedModels {
  const raw = config.aiRecommendedModels ?? '';
  if (recommendedCache?.raw === raw) return recommendedCache.models;
  const { models, problems } = parseRecommendedModels(raw);
  if (problems.length) logger.warn('[ai] AIMEAT_AI_RECOMMENDED_MODELS has entries the node left out', { problems });
  recommendedCache = { raw, models };
  return models;
}

export async function readOwnerAiPolicy(storage: Storage, gaii: string): Promise<OwnerAiPolicy> {
  return readOwnerPolicy((await storage.getMemory(gaii, POLICY_KEY))?.value);
}

/**
 * Validate and store the owner's policy. Throws AI_POLICY_INVALID with every problem at once, so an
 * AI fixing its call gets them all in one answer. Nothing is written when anything is wrong.
 */
export async function writeOwnerAiPolicy(
  storage: Storage, gaii: string, input: unknown, check?: (stored: OwnerAiPolicy) => void,
): Promise<OwnerAiPolicy> {
  const r = normaliseOwnerPolicy(input);
  if ('problems' in r) {
    throw new AiCompletionError('AI_POLICY_INVALID', 400,
      `The model policy was not saved: ${r.problems.map(p => `${p.field} ${p.message}`).join('; ')}.`,
      { problems: r.problems });
  }
  // On the record's version. A list for single apps or agents that the input leaves out stays as it is
  // stored now. `check` stops a write made against a policy that is no longer there: a confirmed
  // proposal (ChangedSinceProposal), or a save that names the version it was made from.
  let written = r.policy;
  await updatePrivateRecord(storage, gaii, POLICY_KEY, cur => {
    const stored = readOwnerPolicy(cur ?? undefined);
    check?.(stored);
    written = withStoredLists(input, r.policy, stored);
    return { ...written };
  }, ['ai', 'policy']);
  emitChange('memory', gaii);
  return written;
}

/** The save names the policy it was made from (its `updatedAt`, null for none), and that one is gone. */
function assertReadVersion(ifUpdatedAt: string | null, stored: OwnerAiPolicy): void {
  if ((stored.updatedAt ?? null) === ifUpdatedAt) return;
  throw new AiCompletionError('VERSION_CONFLICT', 409,
    'The model policy changed after it was read. Nothing was saved. Read it again (GET /v1/ai/policy), then save.',
    { updatedAt: stored.updatedAt ?? null });
}

/** What a proposal shows of the stored policy: all of it but the time it was saved. */
function policyShown(policy: OwnerAiPolicy): Omit<OwnerAiPolicy, 'updatedAt'> {
  const { updatedAt: _at, ...shown } = policy;
  void _at;
  return shown;
}

const APP_MODELS_TTL_MS = 60_000;
/** The app as read: its meta, and what decides who may open it (mayReadAppMeta). */
interface CachedApp { at: number; meta: AppAiMeta | undefined; app?: Pick<AppRecord, 'ownerName' | 'filename' | 'access' | 'operatorHidden'> }
const appModelsCache = new Map<string, CachedApp>();

/** `owner/file.html`, `file.html` or `file`, as the owner's account and the stored file name. */
function appAddress(payerGaii: string, appRef: string): { owner: string; filename: string } | null {
  const ref = appRef.trim();
  if (!ref || ref.length > 300 || /[\s:?#]/.test(ref)) return null;
  const slash = ref.indexOf('/');
  const owner = slash > 0 ? ref.slice(0, slash) : localAccountName(payerGaii);
  const file = slash > 0 ? ref.slice(slash + 1) : ref;
  if (!owner || !file || file.includes('/')) return null;
  return { owner, filename: htmlFilenameOf(file) };
}

/**
 * The app's own `models=` list from its published meta, or undefined when the app declares none or
 * no such app is published. Read for a minute from memory: an app record carries the whole file, and
 * every AI call from an app would otherwise read it.
 */
export async function appModelsOf(
  storage: Storage, payerGaii: string, appRef: string | undefined, opts: AppMetaOptions = {},
): Promise<string[] | undefined> {
  return (await appAiMetaOf(storage, payerGaii, appRef, opts))?.models;
}

export interface AppMetaOptions {
  /** The app is named by its own grant (`verifiedApp`), not by a field of the call: the caller is the
   *  app, so what it declares is its own and no gate is asked. */
  verified?: boolean;
}

/**
 * May this account read what the app declares: the app read's own gates (services/app-access/read-gate.ts),
 * for the account in person and with no operator pass. A hidden app and one opened to people the account
 * is not among answer as an app that is not there.
 */
export async function accountMayOpenApp(
  storage: Storage, accountGhii: string, app: Pick<AppRecord, 'ownerName' | 'filename' | 'access' | 'operatorHidden'>,
): Promise<boolean> {
  const owner = localAccountName(accountGhii);
  if (isSameAccount(owner, app.ownerName)) return true;
  if (await hiddenFromReader(app, app.ownerName, accountAppReader({ sub: accountGhii, owner }, owner))) return false;
  // The node's own content setting admits every account of the node, so only the app's setting decides.
  return mayOpenApp(storage, {}, app, { sub: accountGhii, owner });
}

/** What an app's aimeat-ai meta says about its AI calls: its own models, its order of preference per
 *  capability, and the capabilities it wants answered on this machine only (plan 11, section 9). */
export interface AppAiMeta {
  models?: string[];
  prefer?: Partial<Record<AiCapability, string[]>>;
  local?: AiCapability[];
  /** The app's address, `<owner>/<file>.html`: what an owner's binding of its roles is keyed by. */
  address?: string;
  /** The AI roles the app declares (app-ai-roles.ts). */
  roles?: AppAiRole[];
}

/**
 * The app's meta for its AI calls, read for a minute from memory like appModelsOf. An app the payer may
 * not open answers as one that is not there, unless the app itself is calling (`opts.verified`): a call
 * names any app in `app_id`, and a refusal would otherwise tell what another account's restricted app
 * declares (F-92d99a101c).
 */
export async function appAiMetaOf(
  storage: Storage, payerGaii: string, appRef: string | undefined, opts: AppMetaOptions = {},
): Promise<AppAiMeta | undefined> {
  if (!appRef) return undefined;
  const addr = appAddress(payerGaii, appRef);
  if (!addr) return undefined;
  const { meta, app } = await readAppMeta(storage, addr);
  if (app && !opts.verified && !await accountMayOpenApp(storage, payerGaii, app)) return {};
  return meta;
}

/** The app's meta and what decides who may open it, kept for a minute. */
async function readAppMeta(storage: Storage, addr: { owner: string; filename: string }): Promise<CachedApp> {
  const key = `${addr.owner}/${addr.filename}`;
  const hit = appModelsCache.get(key);
  if (hit && Date.now() - hit.at < APP_MODELS_TTL_MS) return hit;
  let meta: AppAiMeta | undefined;
  let found: CachedApp['app'];
  try {
    const app = await storage.getAppByOwnerName(addr.owner, addr.filename);
    if (app) found = { ownerName: app.ownerName, filename: app.filename, access: app.access, operatorHidden: app.operatorHidden };
    const posture = app?.manifest?.aiPosture;
    const models = Array.isArray(posture?.models) ? posture.models.filter(isModelRef) : [];
    meta = {
      ...(models.length ? { models } : {}),
      ...(posture?.prefer && typeof posture.prefer === 'object' ? { prefer: posture.prefer } : {}),
      ...(Array.isArray(posture?.local) && posture.local.length ? { local: posture.local } : {}),
      ...(app ? { address: key } : {}),
      ...(Array.isArray(posture?.roles) && posture.roles.length ? { roles: posture.roles } : {}),
    };
  } catch (err) {
    // An unreadable app is an app with no list of its own; the owner's policy still applies.
    logger.warn('[ai] could not read an app\'s declared models', { app: key, error: String(err) });
    meta = undefined;
  }
  if (appModelsCache.size > 2000) appModelsCache.clear();
  const entry: CachedApp = { at: Date.now(), meta, ...(found ? { app: found } : {}) };
  appModelsCache.set(key, entry);
  return entry;
}

/** Who changes the policy: the owner in person, or an agent of theirs proposing and confirming. */
export type PolicyActor = SettingsActor;

export type PolicySetResult =
  | { mode: 'applied'; policy: OwnerAiPolicy }
  | { mode: 'proposal'; refused?: ProposalRefusal; current: OwnerAiPolicy; proposed: Omit<OwnerAiPolicy, 'updatedAt'>; confirm_token: string; expires_in_seconds: number; instructions: string };

const POLICY_ACTION = 'ai_policy';

/**
 * Change the owner's model policy. The owner in person writes at once. An agent proposes first and
 * gets a token bound to the exact change; the same call again with the token applies it, within ten
 * minutes (the pattern of aimeat_operator_ai_config, services/operator-record/confirm.ts). The AI shows the
 * proposal to the owner between the two calls, so a loosening or a tightening the owner never saw
 * does not happen by one tool call. A policy the owner changed after the proposal is not replaced: the
 * answer is a new proposal with `refused` (settings-proposal.ts).
 *
 * `apps` or `agents` left out of the input keeps the stored lists; `{}` clears them. `opts.ifUpdatedAt`
 * is the `updatedAt` of the policy the owner's save was made from: when another save came between, this
 * one answers 409 VERSION_CONFLICT. Without it the owner's save always applies.
 */
export async function setOwnerAiPolicy(
  storage: Storage, gaii: string, input: unknown, actor: PolicyActor, opts: { ifUpdatedAt?: string | null } = {},
): Promise<PolicySetResult> {
  if (actor.kind === 'owner') {
    const { ifUpdatedAt } = opts;
    const policy = await writeOwnerAiPolicy(storage, gaii, input,
      ifUpdatedAt === undefined ? undefined : stored => assertReadVersion(ifUpdatedAt, stored));
    await recordAiSettingsApplied(storage, gaii, null, 'model rules');
    return { mode: 'applied', policy };
  }

  const r = normaliseOwnerPolicy(input);
  if ('problems' in r) {
    throw new AiCompletionError('AI_POLICY_INVALID', 400,
      `The model policy was not proposed: ${r.problems.map(p => `${p.field} ${p.message}`).join('; ')}.`,
      { problems: r.problems });
  }
  // The token binds to what was asked, not to the moment it was normalised. A list left out is not in
  // it: what stays is part of the state the token holds, so a changed one answers a new proposal.
  const given = input as Record<string, unknown>;
  const change: Partial<OwnerAiPolicy> = { ...r.policy };
  delete change.updatedAt;
  if (given.apps === undefined) delete change.apps;
  if (given.agents === undefined) delete change.agents;
  const propose = async (refused?: ProposalRefusal): Promise<PolicySetResult> => {
    const current = await readOwnerAiPolicy(storage, gaii);
    return {
      mode: 'proposal',
      ...(refused ? { refused } : {}),
      current,
      proposed: policyShown(withStoredLists(input, r.policy, current)),
      confirm_token: await proposalToken(actor.principal, POLICY_ACTION, change, policyShown(current)),
      expires_in_seconds: 600,
      instructions: 'Show this change to the owner. To apply EXACTLY this policy, call again with the same policy plus confirm_token. Any change to the policy invalidates the token.',
    };
  };
  if (!actor.confirmToken) return propose();
  const seen = await confirmedState(actor.confirmToken, actor.principal, POLICY_ACTION, change);
  let policy: OwnerAiPolicy;
  try {
    policy = await writeOwnerAiPolicy(storage, gaii, input, stored => assertStillAsProposed(seen, policyShown(stored)));
  } catch (e) {
    if (e instanceof ChangedSinceProposal) return propose(PROPOSAL_REFUSAL);
    throw e;
  }
  // The owner confirmed in the chat, outside the node: the row is the person's record of who applied it.
  await recordAiSettingsApplied(storage, gaii, actor.principal, 'model rules');
  return { mode: 'applied', policy };
}

export interface PolicyView<P = OwnerAiPolicy> {
  policy: P;
  recommended: RecommendedModels;
  operator: { allowed: string[]; locked: boolean };
}

/** The policy as an app reads it: the mode, the list when it covers apps, and the app's own list. */
export type AppPolicyView = Pick<OwnerAiPolicy, 'version' | 'mode' | 'allow' | 'apps' | 'updatedAt'> & { appliesTo: Pick<OwnerAiPolicy['appliesTo'], 'apps'> };

/**
 * What GET /v1/ai/policy and aimeat_ai_policy_set show: the owner's record, the node's list, and the
 * operator's rules that bind everybody (node-model-rules.ts). `app` is the calling app or ecosystem app:
 * it reads what binds it, and nothing about the owner's other apps and agents (F-e3d4f08a66,
 * F-a47f62498a), as appRolesView does for the roles.
 */
export async function policyView(storage: Storage, config: AimeatConfig, gaii: string): Promise<PolicyView>;
export async function policyView(storage: Storage, config: AimeatConfig, gaii: string, app: string | undefined): Promise<PolicyView<OwnerAiPolicy | AppPolicyView>>;
export async function policyView(
  storage: Storage, config: AimeatConfig, gaii: string, app?: string,
): Promise<PolicyView<OwnerAiPolicy | AppPolicyView>> {
  const policy = await readOwnerAiPolicy(storage, gaii);
  const shown = app === undefined ? policy : {
    version: policy.version, mode: policy.mode,
    allow: policy.appliesTo.apps ? policy.allow : [],
    appliesTo: { apps: policy.appliesTo.apps },
    apps: Object.hasOwn(policy.apps, app) ? { [app]: policy.apps[app] } : {},
    ...(policy.updatedAt ? { updatedAt: policy.updatedAt } : {}),
  };
  return {
    policy: shown, recommended: recommendedModelsOf(config),
    operator: { allowed: allowedModelsOf(config), locked: modelsLocked(config) },
  };
}
