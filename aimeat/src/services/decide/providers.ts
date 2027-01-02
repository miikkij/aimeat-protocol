/**
 * @file src/services/decide/providers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A DECISION PROVIDER is a record, not a constant (ruling 2026-09-23, "the decision
 *   model has providers"). Every project that serves `POST /v1/systemone` can answer the node's
 *   questions, so the node holds each one as a record that says where it is, what it can carry and
 *   what it costs, and picks one per call.
 *
 *   THREE SOURCES, and none of them is a list in code the owner cannot extend:
 *   - `node`: the operator's. The configured provider (AIMEAT_DECIDE_BASE_URL and the key chain,
 *     TypeSafe's Jev unless pointed elsewhere) and any in AIMEAT_DECIDE_PROVIDERS.
 *   - `builtin`: the local examples the operator switches on (AIMEAT_DECIDE_BUILTIN_PROVIDERS), with
 *     limits measured on a development machine, not copied from the projects' pages.
 *   - `owner`: the owner's own address and key (Jouni ruled that they may). A memory record under
 *     the reserved `decide.` prefix, written by the owner in person only; its key sits in a record
 *     of its own on the credential list (services/secret/records.ts), so no generic door shows it.
 *
 *   SELECTION, STRONGEST FIRST: the rule's (or the call's), the agent's, the owner's default, the
 *   node's. The same order the keys follow, so nobody learns two.
 *
 *   CAPABILITY IS CHECKED BEFORE THE CALL. A rule needing 40 options on a provider that carries 20 is
 *   refused by name, in the provider's own numbers, rather than answered badly.
 *
 *   A LOCAL PROVIDER costs nothing and touches no allowance. It sends the key its model was started
 *   with, from a variable the operator sets: jeff always, laya and von when the variable is set, and
 *   none otherwise, as a keyless model expects (envKeyOf). It sits on loopback, or,
 *   for the operator's own, at an address the operator named in AIMEAT_DECIDE_PROVIDER_EGRESS (a
 *   container on the node's Docker network). safeFetch refuses a private address unless it is on that
 *   list or the operator allowed private egress everywhere; the refusal says so here rather than
 *   surfacing as a connection error. The scrubber stays on: "the data does not leave the
 *   machine" is a different sentence from "the data goes to TypeSafe in the USA", and each provider
 *   carries its own.
 * @structure
 *   DecisionProvider · ProviderAuth · ProviderLimits · BUILTIN_PROVIDERS · envKeyOf · takesNoOwnerKey · nodeProviders ·
 *   listProviders · ownerProvider · getProvider · selectProvider · providerViolations · assertProviderReachable ·
 *   putOwnerProvider · deleteOwnerProvider · readOwnerProviderKey · ownerProviderKeyState ·
 *   setOwnerProviderKey · confirmOwnerProviderKeyHosts · readProviderChoice ·
 *   planProviderChoice · writeProviderChoice · providerView
 * @usage
 *   const { provider, chosenBy } = await selectProvider(storage, config, { ownerGhii, agent, named });
 *   const problems = providerViolations(provider, state, questions);
 * @version-history
 *   2027-01-02 — assertOwnerProviderAllowed: an owner's provider follows the operator's host list (Core PACE-16).
 *   2026-12-28 — decisionModelRef: a decision model as the rules of the content name it (security review portion 89).
 *   2026-12-23 — The provider choice is written on its version, so two agents' choices made at the same moment
 *     both stay (security review portion 42, F-fc88ca3eb5).
 *   2026-12-23 — A key saved for a provider with no address to read is held, never stored without the mark
 *     that says so (ai/key-binding.ts; security review portion 31, D7).
 *   2026-12-22 — A stored record that names another id than its key is no provider, an address is text, and
 *     the key is opened for the address the request goes to (openStoredKey; security review portion 31).
 *   2026-12-22 — An owner's provider key goes only to the host it was saved for (services/ai/key-binding.ts):
 *     after a change of address it is held, auth.key_held says so, and the owner allows it
 *     (confirmOwnerProviderKeyHosts) or saves a key again (setOwnerProviderKey). A changed path keeps it, and
 *     a key stored before this is bound when the provider is saved (security review portion 31, F-e3659c17ab).
 *   2026-12-22 — An owner's provider key set or removed writes the ai_key_changed account event with
 *     `decide:<id>` as the provider and its title (security review portion 31, coherence C8).
 *   2026-11-04 — A new id is always claimed with createMemoryIfAbsent: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — The provider count reads at most MAX_OWNER_PROVIDERS + 1 rows (codebase analysis 2026-11-03, item C1).
 *   2026-10-18 — putOwnerProvider claims a new id with createMemoryIfAbsent and counts the account's
 *     providers after the claim, so MAX_OWNER_PROVIDERS is held on what is stored.
 *   v1.5.0 — 2026-10-09 — An operator's `env` auth names only a provider key variable
 *     (ai-provider-common.ts isProviderKeyEnvName); any upper-case name was taken (secrets audit 2026-10-09, S1).
 *   v1.4.1 — 2026-10-05 — An agent name is checked with isValidAgentName, the grammar agents have (secaudit 2026-10, M2).
 *   v1.4.0 — 2026-09-28 — The id rule, isObj, the loopback test and the egress list parser moved to
 *     services/ai-provider-common.ts (a pure move, System 2 plan V3), so System 2's provider records
 *     share them. Behaviour unchanged.
 *   v1.3.0 — 2026-09-24 — The built-in laya and von send AIMEAT_DECIDE_LAYA_KEY and
 *     AIMEAT_DECIDE_VON_KEY as their bearer, as jeff sends AIMEAT_DECIDE_JEFF_KEY. The two are
 *     `optional`: unset, the call carries no key, so a model started without one still answers.
 *     envKeyOf reads a provider's variable for service.ts and the view says `optional`;
 *     takesNoOwnerKey keeps the two counting as needing no key of the owner's.
 *   v1.2.1 — 2026-09-24 — A provider id is read once, trimmed and checked (providerIdOf), and the
 *     taken-id guard, the stored key, the provider's own key and delete all use that one
 *     (fb2dacf3f593): " typesafe" passed the guard as sent and was stored as the node's "typesafe".
 *     planProviderChoice checks a choice without writing it, so the settings door can check every
 *     field before it writes any (273435328c90).
 *   v1.2.0 — 2026-09-23 — The operator's egress list (AIMEAT_DECIDE_PROVIDER_EGRESS): the node's own
 *     providers at a listed origin are reached without AIMEAT_ALLOW_PRIVATE_EGRESS, and a listed
 *     origin that is not loopback (a container name) may still be `local`. An owner's provider never
 *     uses the list, so no person can point the node at an internal port.
 *   v1.1.0 — 2026-09-23 — `local` is checked, not taken on trust: a provider calling itself local
 *     must be on this machine, because `leaves: false` skips an app's data-map row, tells the person
 *     nothing left, and leaves the call out of the budget and the ledger. An operator provider may
 *     not take the node's key chain at an address of its own either.
 *   v1.0.0 — 2026-09-23 — Initial: decision providers (wish decision-providers-laya-locally-beside-jev).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import {
  assertHostsConfirmed, bindKey, heldKeysOf, keyHostsOf, openStoredKey, releaseHeldKeys, storedProvider, type HeldKey,
} from '../ai/key-binding.js';
import { encrypt, getEncryptionKey } from '../encryption.js';
import { updatePrivateRecord, upsertPrivateRecord } from '../record/private-record.js';
import { UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { recordAiKeyChanged } from '../ai/settings-trail.js';
import { assertProviderAllowed } from '../ai/call-guards.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { logger } from '../../utils/logger.js';
import { isValidAgentName } from '../../utils/gaii.js';
import {
  isObj, isLoopbackHost as LOOPBACK, PROVIDER_ID_RE, PROVIDER_ID_PROBLEM as ID_PROBLEM, providerIdOf, egressOriginsOf,
  isProviderKeyEnvName, PROVIDER_KEY_ENV_RULE,
} from '../ai/provider-common.js';
import { DecideError } from '../decide-record/errors.js';
import { estimateTokens, type JevQuestion, type LimitViolation } from './limits.js';
import { SYSTEMONE_ADAPTERS } from './internal/systemone-client.js';

export type ProviderKind = 'hosted' | 'local';
export type ProviderSource = 'node' | 'builtin' | 'owner';

/**
 * How the provider is authorised. `key`: for the node's configured provider, the key chain (the
 * agent's, the owner's, the node's); for an owner's provider, the key stored with it. `env`: the NAME
 * of a variable on this node (operator providers only). `none`: nothing is sent. `optional`, with
 * `env`: an unset variable sends no key instead of refusing the call (envKeyOf).
 */
export interface ProviderAuth { type: 'key' | 'env' | 'none'; env?: string; optional?: boolean }

export interface ProviderLimits {
  /** Estimated tokens one request may carry, state and questions together. */
  contextTokens: number;
  /** Options one choice question may offer before answers degrade or are refused. */
  maxChoiceOptions: number;
  scoreLevels: { min: number; max: number };
}

export interface ProviderCapabilities {
  /** Whether a choice and a score answer carry `confidence`. Without it a rule's bands cannot cut. */
  confidence: boolean;
  /** Languages the CONTENT may be in; `*` for any. Questions are English on every provider. */
  languages: string[];
}

export interface DecisionProvider {
  id: string;
  title: string;
  kind: ProviderKind;
  source: ProviderSource;
  /** The full address of the System One endpoint, `…/v1/systemone`. */
  url: string;
  /** The model or checkpoint name sent in the request, and pinned in the record. */
  model: string;
  auth: ProviderAuth;
  limits: ProviderLimits;
  capabilities: ProviderCapabilities;
  /** USD per million input tokens. 0 for a local provider. */
  pricePerMtok: number;
  /** Whether the state leaves this machine. */
  leaves: boolean;
  /** Where the data goes, in one sentence the settings page and a data map can repeat. */
  dataStatement: string;
  /** For a built-in example: when and how its limits were measured. */
  measured?: string;
  /** The answer reshaper for a provider that deviates (SYSTEMONE_ADAPTERS in systemone-client.ts). */
  adapter?: string;
}

/** The provider's model as a rule of the content reads it (classification/external-ai.ts isLocalModelRef):
 *  `local:<model>` when the state stays on this machine, else `decide:<provider id>:<model>`. An owner
 *  names the ids, so an id alone never decides where the model runs. */
export function decisionModelRef(p: Pick<DecisionProvider, 'id' | 'model' | 'leaves'>): string {
  return p.leaves ? `decide:${p.id}:${p.model}` : `local:${p.model}`;
}

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const PROVIDER_PREFIX = 'decide.providers.';
/** The owner's own provider key. Under `decide.apikey.` so the credential list matches it by prefix. */
export const PROVIDER_KEY_PREFIX = 'decide.apikey.provider.';
export const PROVIDER_CHOICE_RECORD = 'decide.provider-choice';
const MAX_OWNER_PROVIDERS = 20;

const LOCAL_STATEMENT = 'The scrubbed state goes to a decision model on this machine and does not leave it.';

/**
 * The local examples an operator may switch on. The numbers are MEASURED, not taken from the
 * projects' pages: RTX 4090, 2026-09-23, 12 support tickets with a known topic per option count,
 * a known fact placed after growing filler for the context. The ports are the ones
 * tools/systemone gives them (docker/compose.yaml and systemone.ps1; its README says how to run them). `contextTokens` is in the node's own estimate
 * (a quarter of the JSON length), which counts more tokens than any of these models' tokenizers do.
 */
export const BUILTIN_PROVIDERS: Readonly<Record<string, Omit<DecisionProvider, 'source'>>> = Object.freeze({
  laya: {
    id: 'laya', title: 'Laya (local, multilingual)', kind: 'local',
    url: 'http://127.0.0.1:8801/v1/systemone', model: 'multilingual', auth: { type: 'env', env: 'AIMEAT_DECIDE_LAYA_KEY', optional: true },
    limits: { contextTokens: 1024, maxChoiceOptions: 20, scoreLevels: { min: 2, max: 10 } },
    capabilities: { confidence: true, languages: ['*'] },
    pricePerMtok: 0, leaves: false, dataStatement: LOCAL_STATEMENT,
    measured: 'laya 0.3.7, multilingual checkpoint, 2026-09-23: reads 1024 tokens and drops the rest without an error, so the node refuses a longer state; 12/12 right at 5 and at 20 options, 9/12 at 60; confidence on every answer type; Finnish content 5/6 at 5 options and 4/6 at 20; about 21 ms a call. Started with a key, it wants that bearer: AIMEAT_DECIDE_LAYA_KEY must match LAYA_API_KEY; with the variable unset, the call carries no key.',
    adapter: 'laya',
  },
  von: {
    id: 'von', title: 'von (local)', kind: 'local',
    url: 'http://127.0.0.1:8802/v1/systemone', model: 'von-1.1.0', auth: { type: 'env', env: 'AIMEAT_DECIDE_VON_KEY', optional: true },
    limits: { contextTokens: 4700, maxChoiceOptions: 20, scoreLevels: { min: 2, max: 10 } },
    capabilities: { confidence: true, languages: ['en'] },
    pricePerMtok: 0, leaves: false, dataStatement: LOCAL_STATEMENT,
    measured: 'von-sdk 1.1.1, 2026-09-23: a fact at the end is read at 4700 tokens, weaker at 9400 and lost at 18800, with no error; 12/12 right at 5 options, 11/12 at 20, 8/12 at 60; confidence on choice and score; no Finnish (0/6); about 46 ms a call once the weights are loaded (the first call took 47 s). Started with a key, it wants that bearer: AIMEAT_DECIDE_VON_KEY must match VON_API_KEY; with the variable unset, the call carries no key.',
  },
  jeff: {
    id: 'jeff', title: 'jeff (local, GLiFormer)', kind: 'local',
    url: 'http://127.0.0.1:8803/v1/systemone', model: 'gliformer-large-v1', auth: { type: 'env', env: 'AIMEAT_DECIDE_JEFF_KEY' },
    limits: { contextTokens: 5000, maxChoiceOptions: 60, scoreLevels: { min: 2, max: 10 } },
    capabilities: { confidence: true, languages: ['en'] },
    pricePerMtok: 0, leaves: false, dataStatement: LOCAL_STATEMENT,
    measured: 'jeff 0.1.0 with gliformer-large-v1, 2026-09-23: refuses a state over 20000 characters (HTTP 422); 12/12 right at 5 options, 11/12 at 20, 12/12 at 60 with a mean confidence of 0.43; confidence on choice and score; Finnish content 5/6 at 5 options and 3/6 at 20; about 56 ms a call. It wants a bearer key: AIMEAT_DECIDE_JEFF_KEY must match JEFF_API_KEYS.',
  },
});

/**
 * The key a provider with `env` auth sends: its variable's value on this node, trimmed. Null when it
 * sends none: any other auth, or an `optional` variable left unset. A required variable left unset is
 * refused here, before anything is sent. `key` auth is the key chain's (service.ts), never this.
 */
export function envKeyOf(p: DecisionProvider, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (p.auth.type !== 'env') return null;
  const key = (env[p.auth.env ?? ''] ?? '').trim();
  if (key || p.auth.optional) return key || null;
  throw new DecideError('NO_API_KEY', 503, `The operator named ${p.auth.env} as the key for the decision provider '${p.id}', and it is not set on this node.`);
}

/**
 * Whether a provider answers without a key of the owner's: `none`, or an optional variable of the
 * operator's (the built-in laya and von, set or not). Read from a record or from its view, so the
 * settings view and the availability answer agree on what an owner needs.
 */
export function takesNoOwnerKey(auth: { type?: unknown; optional?: unknown } | null | undefined): boolean {
  return auth?.type === 'none' || (auth?.type === 'env' && auth.optional === true);
}

/** What the node's configured provider is: the one every owner had before providers existed. */
function configuredProvider(config: AimeatConfig): DecisionProvider {
  const local = config.decideProviderKind === 'local';
  return {
    id: config.decideProviderId, title: config.decideProviderId === 'typesafe' ? 'TypeSafe Jev' : config.decideProviderId,
    kind: local ? 'local' : 'hosted', source: 'node', url: config.decideBaseUrl, model: config.decideModel,
    auth: { type: local ? 'none' : 'key' },
    limits: { contextTokens: config.decideMaxRequestTokens, maxChoiceOptions: config.decideMaxChoiceOptions, scoreLevels: { min: 2, max: 10 } },
    capabilities: { confidence: true, languages: ['*'] },
    pricePerMtok: local ? 0 : config.decidePricePerMtok,
    leaves: !local,
    dataStatement: local ? LOCAL_STATEMENT
      : config.decideProviderId === 'typesafe'
        ? 'The scrubbed state goes to TypeSafe in the USA, which answers the questions and keeps nothing it is not required to.'
        : `The scrubbed state goes to ${new URL(config.decideBaseUrl).host}, outside this machine.`,
  };
}

/**
 * The operator's egress list, as origins. An entry that is not an http(s) address, carries a path or
 * credentials, or names a link-local address is left out and logged, so a typo cannot widen the list.
 */
export function providerEgressOrigins(config: AimeatConfig): string[] {
  return egressOriginsOf(config.decideProviderEgress, 'decide', 'AIMEAT_DECIDE_PROVIDER_EGRESS');
}

/**
 * The origins this one provider's call may reach although they are private: its own, when the
 * operator listed it and the provider is the node's. Never an owner's, whatever the list says.
 */
export function providerAllowOrigins(provider: DecisionProvider, config: AimeatConfig): string[] {
  if (provider.source === 'owner' || !URL.canParse(provider.url)) return [];
  const origin = new URL(provider.url).origin;
  return providerEgressOrigins(config).includes(origin) ? [origin] : [];
}

// providerIdOf, the id rule, isObj, the loopback test and the egress list parser live in
// services/ai/provider-common.ts since v1.4.0: System 2's provider records use the same ones.

/**
 * Read one provider record from untrusted input: the operator's JSON or an owner's request body.
 * Returns the record or the list of what is wrong with it. `allowEnv` is the operator's privilege:
 * an owner naming a variable of this node would have the node send its secret to the owner's address.
 * `egress` is the operator's list, passed for the operator's own records only.
 */
export function parseProvider(
  raw: unknown, source: ProviderSource, opts: { allowEnv: boolean; egress?: readonly string[] },
): { provider: DecisionProvider; problems: [] } | { provider: null; problems: string[] } {
  const problems: string[] = [];
  if (!isObj(raw)) return { provider: null, problems: ['A provider is an object.'] };
  const id = providerIdOf(raw.id) ?? '';
  if (!id) problems.push(ID_PROBLEM);
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 80) : id;
  const kind = raw.kind === 'local' ? 'local' : raw.kind === 'hosted' ? 'hosted' : null;
  if (!kind) problems.push("kind: 'hosted' or 'local'.");
  // Text alone is an address: a list of one reads as its item, and the key check would not see it.
  const u = typeof raw.url === 'string' && URL.canParse(raw.url) ? new URL(raw.url) : null;
  const url = u && (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.toString() : '';
  if (!url) problems.push('url: the full http(s) address of the /v1/systemone endpoint, with no credentials in it.');
  if (url && kind === 'hosted' && url.startsWith('http:')) problems.push('url: a hosted provider is reached over https.');
  // LOCAL MEANS THIS MACHINE, and the word is load-bearing rather than descriptive: `leaves` is
  // taken from it, and `leaves: false` is what skips an app's data-map row, states to the person
  // that nothing left the machine, and leaves the call out of the budget and the ledger. Declared
  // and not checked, `kind: 'local'` with a remote address made all four of those untrue at once.
  // The one exception is the operator's own: an origin they listed in AIMEAT_DECIDE_PROVIDER_EGRESS,
  // which is how a container on the node's own Docker network (http://laya:8000) is named. The
  // operator runs that container, so the operator answers for the word.
  const listed = source !== 'owner' && !!u && !!opts.egress?.includes(u.origin);
  if (url && kind === 'local' && u && !LOOPBACK(u.hostname.toLowerCase()) && !listed) {
    problems.push(`url: a local provider is on this machine (127.0.0.1, localhost or ::1); ${u.hostname} is somewhere else, so it is 'hosted'.`);
  }
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!MODEL_RE.test(model)) problems.push('model: the model or checkpoint name the provider expects, up to 128 characters.');

  const a = isObj(raw.auth) ? raw.auth : { type: raw.auth };
  let auth: ProviderAuth = { type: 'none' };
  if (a.type === 'none' || a.type === undefined) auth = { type: 'none' };
  else if (a.type === 'key') auth = { type: 'key' };
  else if (a.type === 'env' && opts.allowEnv && isProviderKeyEnvName(a.env)) auth = { type: 'env', env: a.env };
  // Never a variable of the node itself (secrets audit 2026-10-09, S1): ai-provider-common.ts.
  else if (a.type === 'env' && opts.allowEnv) problems.push(PROVIDER_KEY_ENV_RULE);
  else problems.push(opts.allowEnv
    ? "auth: { type: 'none' }, { type: 'key' } or { type: 'env', env: 'VARIABLE_NAME' }."
    : "auth: { type: 'none' } or { type: 'key' } with the key sent as api_key.");

  const l = isObj(raw.limits) ? raw.limits : {};
  const int = (v: unknown, lo: number, hi: number, dflt: number): number | null => {
    if (v === undefined) return dflt;
    return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
  };
  const contextTokens = int(l.contextTokens ?? l.context_tokens, 64, 1_000_000, 1024);
  const maxChoiceOptions = int(l.maxChoiceOptions ?? l.max_choice_options, 2, 10_000, 20);
  const sl = isObj(l.scoreLevels ?? l.score_levels) ? (l.scoreLevels ?? l.score_levels) as Record<string, unknown> : {};
  const minLevels = int(sl.min, 2, 100, 2);
  const maxLevels = int(sl.max, 2, 100, 10);
  if (contextTokens === null) problems.push('limits.context_tokens: a whole number from 64 to 1000000.');
  if (maxChoiceOptions === null) problems.push('limits.max_choice_options: a whole number from 2 to 10000.');
  if (minLevels === null || maxLevels === null || (minLevels ?? 0) > (maxLevels ?? 0)) problems.push('limits.score_levels: { min, max }, 2 ≤ min ≤ max ≤ 100.');

  const c = isObj(raw.capabilities) ? raw.capabilities : {};
  const languages = Array.isArray(c.languages) && c.languages.every(x => typeof x === 'string' && /^(\*|[a-z]{2,3})$/.test(x))
    ? (c.languages as string[]).slice(0, 50) : ['*'];
  const price = raw.pricePerMtok ?? raw.price_per_mtok ?? 0;
  if (typeof price !== 'number' || !(price >= 0 && price <= 1000)) problems.push('price_per_mtok: USD per million input tokens, 0 to 1000.');
  if (kind === 'local' && typeof price === 'number' && price > 0) problems.push('price_per_mtok: a local provider costs nothing; leave it 0.');

  const adapter = raw.adapter === undefined || raw.adapter === null ? undefined : raw.adapter;
  if (adapter !== undefined && (typeof adapter !== 'string' || !(adapter in SYSTEMONE_ADAPTERS))) {
    problems.push(`adapter: one of ${Object.keys(SYSTEMONE_ADAPTERS).join(', ')}, or leave it out.`);
  }

  if (problems.length || !kind || contextTokens === null || maxChoiceOptions === null || minLevels === null || maxLevels === null) {
    return { provider: null, problems };
  }
  const leaves = kind === 'hosted';
  return {
    provider: {
      id, title, kind, source, url, model, auth,
      limits: { contextTokens, maxChoiceOptions, scoreLevels: { min: minLevels, max: maxLevels } },
      capabilities: { confidence: c.confidence !== false, languages },
      pricePerMtok: kind === 'local' ? 0 : price as number,
      leaves,
      dataStatement: leaves ? `The scrubbed state goes to ${new URL(url).host}, outside this machine.` : LOCAL_STATEMENT,
      ...(typeof adapter === 'string' ? { adapter } : {}),
    },
    problems: [],
  };
}

/** Every provider the operator made available: the configured one, their extras, the switched-on examples. */
export function nodeProviders(config: AimeatConfig): DecisionProvider[] {
  const out: DecisionProvider[] = [configuredProvider(config)];
  const seen = new Set(out.map(p => p.id));
  if (config.decideProviders.trim()) {
    let list: unknown;
    try { list = JSON.parse(config.decideProviders); } catch (err) {
      logger.error('[decide] AIMEAT_DECIDE_PROVIDERS is not JSON; no extra providers are offered', { error: String(err) });
      list = [];
    }
    const egress = providerEgressOrigins(config);
    for (const raw of Array.isArray(list) ? list : []) {
      const p = parseProvider(raw, 'node', { allowEnv: true, egress });
      if (!p.provider) { logger.error('[decide] an operator provider was refused', { problems: p.problems }); continue; }
      // THE KEY CHAIN BELONGS TO ONE ADDRESS. `auth: { type: 'key' }` means the agent's key, then
      // the owner's, then the NODE's, and config/decide.ts has promised since it was written that
      // the node's key goes to `decideBaseUrl`'s host and nowhere else. An extra provider naming
      // `key` with an address of its own would quietly break that promise, so it is refused here
      // and the operator is told to name a variable instead (`auth: { type: 'env', env: … }`).
      if (p.provider.auth.type === 'key' && p.provider.url !== config.decideBaseUrl) {
        logger.error('[decide] an operator provider asked for the node key chain at another address', {
          provider: p.provider.id,
          fix: "give it auth { type: 'env', env: 'ITS_OWN_VARIABLE' }, or point AIMEAT_DECIDE_BASE_URL at it",
        });
        continue;
      }
      if (seen.has(p.provider.id)) continue;
      seen.add(p.provider.id);
      out.push(p.provider);
    }
  }
  for (const id of config.decideBuiltinProviders.split(',').map(s => s.trim()).filter(Boolean)) {
    const b = BUILTIN_PROVIDERS[id];
    if (!b || seen.has(id)) continue;
    seen.add(id);
    out.push({ ...b, source: 'builtin' });
  }
  return out;
}

/**
 * The owner's own providers, as stored. A record that no longer parses, or that names another id than
 * its key, is no provider: it is skipped and logged.
 */
async function ownerProviders(storage: Storage, ownerGhii: string): Promise<DecisionProvider[]> {
  const rows = await storage.listMemory(ownerGhii, { prefix: PROVIDER_PREFIX });
  const out: DecisionProvider[] = [];
  for (const r of rows) {
    const p = parseProvider(r.value, 'owner', { allowEnv: false });
    if (p.provider && r.key === `${PROVIDER_PREFIX}${p.provider.id}`) out.push(p.provider);
    else logger.warn('[decide] an owner provider record no longer parses or names another id', { owner: ownerGhii, key: r.key, problems: p.problems });
  }
  return out;
}

/** One provider of the owner's own, whether or not the node has one of that id too; null when there is none. */
export async function ownerProvider(storage: Storage, ownerGhii: string, id: string): Promise<DecisionProvider | null> {
  const stored = PROVIDER_ID_RE.test(id) ? await storedProvider(storage, ownerGhii, PROVIDER_PREFIX, id) : undefined;
  return stored ? parseProvider(stored, 'owner', { allowEnv: false }).provider : null;
}

/** Every provider this owner may use: the node's first, then their own. */
export async function listProviders(storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<DecisionProvider[]> {
  return [...nodeProviders(config), ...(await ownerProviders(storage, ownerGhii))];
}

export async function getProvider(storage: Storage, config: AimeatConfig, ownerGhii: string, id: string): Promise<DecisionProvider | null> {
  const node = nodeProviders(config).find(p => p.id === id);
  return node ?? ownerProvider(storage, ownerGhii, id);
}

/** The provider an owner who chose none gets. */
export function nodeDefaultProvider(config: AimeatConfig): DecisionProvider {
  const all = nodeProviders(config);
  return all.find(p => p.id === config.decideDefaultProvider.trim()) ?? all[0];
}

export interface ProviderChoice { default: string | null; agents: Record<string, string> }

export async function readProviderChoice(storage: Storage, ownerGhii: string): Promise<ProviderChoice> {
  return choiceOf((await storage.getMemory(ownerGhii, PROVIDER_CHOICE_RECORD))?.value);
}

/** A stored choice as it reads; what is no choice is an empty one. */
function choiceOf(v: unknown): ProviderChoice {
  const o = isObj(v) ? v : {};
  const agents = isObj(o.agents)
    ? Object.fromEntries(Object.entries(o.agents).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : {};
  return { default: typeof o.default === 'string' ? o.default : null, agents };
}

type ChoiceInput = { default?: unknown; agents?: unknown };

/** `current` with the owner's input applied, or the refusal. `known` are the providers this owner can use now. */
function withChoice(current: ProviderChoice, input: ChoiceInput, known: ReadonlySet<string>): ProviderChoice {
  const check = (v: unknown, field: string): string | null => {
    if (v === null) return null;
    if (typeof v !== 'string' || !known.has(v)) {
      throw new DecideError('UNKNOWN_PROVIDER', 400, `${field}: '${String(v)}' is not a decision provider you can use. Known: ${[...known].join(', ')}.`);
    }
    return v;
  };
  const next: ProviderChoice = { default: current.default, agents: { ...current.agents } };
  if (input.default !== undefined) next.default = check(input.default, 'provider');
  if (input.agents !== undefined) {
    if (!isObj(input.agents)) throw new DecideError('INVALID_BODY', 400, 'agent_providers: { "<agent name>": "<provider id>" | null }.');
    for (const [agent, id] of Object.entries(input.agents)) {
      if (!isValidAgentName(agent)) throw new DecideError('INVALID_BODY', 400, `agent_providers: '${agent}' is not an agent name.`);
      const v = check(id, `agent_providers.${agent}`);
      if (v === null) delete next.agents[agent]; else next.agents[agent] = v;
    }
  }
  return next;
}

const knownProviderIds = async (storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<Set<string>> =>
  new Set((await listProviders(storage, config, ownerGhii)).map(p => p.id));

/**
 * The choice the owner's input would leave, checked and not written, or the refusal. Every id named
 * must be a provider this owner can use now, so a choice never points at nothing. The settings door
 * asks this before it writes anything (settings.ts writeDecideSettings).
 */
export async function planProviderChoice(
  storage: Storage, config: AimeatConfig, ownerGhii: string, input: ChoiceInput,
): Promise<ProviderChoice> {
  return withChoice(await readProviderChoice(storage, ownerGhii), input, await knownProviderIds(storage, config, ownerGhii));
}

/**
 * The owner sets their default, or one agent's provider. `null` removes the choice. Checked as
 * planProviderChoice checks it, and applied to the choice as it is stored, on its version: two agents
 * whose provider is chosen at the same moment both keep theirs.
 */
export async function writeProviderChoice(
  storage: Storage, config: AimeatConfig, ownerGhii: string, input: ChoiceInput,
): Promise<ProviderChoice> {
  const known = await knownProviderIds(storage, config, ownerGhii);
  const stored = await updatePrivateRecord(storage, ownerGhii, PROVIDER_CHOICE_RECORD,
    cur => ({ ...withChoice(choiceOf(cur), input, known), updatedAt: new Date().toISOString() }), ['decide', 'provider']);
  emitChange('ai-decisions', ownerGhii);
  return choiceOf(stored);
}

export type ProviderChosenBy = 'call' | 'rule' | 'agent' | 'owner' | 'node';

/**
 * Which provider answers this call. Strongest first: the one the rule (or the call) names, the one
 * the owner set for this agent, the owner's default, the node's. A name that no longer resolves is a
 * refusal that says which choice named it, never a quiet fall to the next.
 */
export async function selectProvider(
  storage: Storage, config: AimeatConfig,
  q: { ownerGhii: string; agent: string | null; named?: string | null; namedBy?: 'call' | 'rule' },
): Promise<{ provider: DecisionProvider; chosenBy: ProviderChosenBy }> {
  const resolve = async (id: string, by: ProviderChosenBy): Promise<{ provider: DecisionProvider; chosenBy: ProviderChosenBy }> => {
    const p = await getProvider(storage, config, q.ownerGhii, id);
    if (!p) {
      const who = by === 'rule' ? 'The rule names' : by === 'call' ? 'This call names' : by === 'agent' ? 'The owner set for this agent' : 'The owner\'s default is';
      throw new DecideError('UNKNOWN_PROVIDER', 400, `${who} the decision provider '${id}', which does not exist on this node. GET /v1/ai/decide/providers lists the ones there are; the owner changes the choice with PUT /v1/ai/decide/settings.`);
    }
    return { provider: p, chosenBy: by };
  };
  if (q.named) return resolve(q.named, q.namedBy ?? 'call');
  const choice = await readProviderChoice(storage, q.ownerGhii);
  if (q.agent && choice.agents[q.agent]) return resolve(choice.agents[q.agent], 'agent');
  if (choice.default) return resolve(choice.default, 'owner');
  return { provider: nodeDefaultProvider(config), chosenBy: 'node' };
}

/**
 * What this provider cannot carry, in its own numbers, before anything is sent. The node's own
 * limits (checkDecideRequest) are checked first; these are the provider's, and usually tighter.
 */
export function providerViolations(provider: DecisionProvider, state: unknown, questions: Record<string, JevQuestion>): LimitViolation[] {
  const out: LimitViolation[] = [];
  // The name the settings page shows, so the refusal and the screen say the same thing; the id is on
  // the violation for a program.
  const name = `The provider "${provider.title}"`;
  const who = { provider: provider.id, providerTitle: provider.title };
  for (const [id, q] of Object.entries(questions ?? {})) {
    if (q.type === 'choice' && isObj(q.criteria)) {
      const n = Object.keys(q.criteria).length;
      if (n > provider.limits.maxChoiceOptions) {
        out.push({ question: id, code: 'PROVIDER_CANNOT_CARRY', what: 'options', limit: provider.limits.maxChoiceOptions, count: n, ...who,
          message: `${name} takes ${provider.limits.maxChoiceOptions} options; choice question '${id}' has ${n}. Use a provider that takes more, or ask about the options in stages.` });
      }
    }
    if (q.type === 'score' && Array.isArray(q.criteria)) {
      const n = q.criteria.length;
      const { min, max } = provider.limits.scoreLevels;
      if (n < min || n > max) {
        out.push({ question: id, code: 'PROVIDER_CANNOT_CARRY', what: 'levels', limit: max, count: n, ...who,
          message: `${name} takes score questions of ${min} to ${max} levels; '${id}' has ${n}.` });
      }
    }
  }
  // Said in characters, as the settings page says it: the node's token estimate is a quarter of the length.
  const tokens = estimateTokens({ state, questions });
  if (Number.isFinite(tokens) && tokens > provider.limits.contextTokens) {
    out.push({ code: 'PROVIDER_CANNOT_CARRY', what: 'length', limit: provider.limits.contextTokens * 4, count: tokens * 4, ...who,
      message: `${name} reads about ${provider.limits.contextTokens * 4} characters; this request is about ${tokens * 4}. Send the fields the questions need, or use a provider that reads more.` });
  }
  return out;
}


/**
 * A provider on loopback is reachable when the operator listed its address (the node's own providers
 * only) or allowed private egress everywhere. Said here, by name, rather than left to safeFetch's
 * refusal, which reads as a network fault.
 */
export function assertProviderReachable(provider: DecisionProvider, config?: AimeatConfig): void {
  if (!URL.canParse(provider.url)) return;
  if (config && providerAllowOrigins(provider, config).length) return;
  const host = new URL(provider.url).hostname.toLowerCase();
  if (!LOOPBACK(host)) return;
  if (process.env.AIMEAT_ALLOW_PRIVATE_EGRESS === 'true' || process.env.AIMEAT_DEV_MODE === 'true') return;
  throw new DecideError('PRIVATE_EGRESS_REQUIRED', 503, provider.source === 'owner'
    ? `The decision provider '${provider.id}' is at ${host}, on the node's own machine. This node does not send an owner's provider there; a public node reaches only the local models its operator runs.`
    : `The decision provider '${provider.id}' is at ${host}, on this machine. The operator lets the node reach it by adding ${new URL(provider.url).origin} to AIMEAT_DECIDE_PROVIDER_EGRESS.`);
}

/**
 * An owner's provider may point only at a host the operator's AIMEAT_AI_PROVIDER_ALLOWLIST names, by the
 * rule every AI key's address follows (ai/call-guards.ts assertProviderAllowed); an empty list limits
 * nothing. Asked when the provider is saved and before each call, so one saved before the list was set
 * sends neither its key nor the question. A provider of the node is the operator's own choice.
 */
export function assertOwnerProviderAllowed(provider: Pick<DecisionProvider, 'source' | 'url'>, config: AimeatConfig): void {
  if (provider.source !== 'owner') return;
  try { assertProviderAllowed(config, provider.url); }
  catch (e) {
    if (e instanceof AiCompletionError) throw new DecideError(e.code, e.status, e.message);
    throw e;
  }
}

/** An owner's provider, as far as its key needs it: the record it is stored under and where it goes. */
type KeyedProvider = Pick<DecisionProvider, 'id' | 'title' | 'url'>;

/** The host this provider sends its key to, by the rule every provider key follows (ai/key-binding.ts). */
const keyHostOf = (storage: Storage, ownerGhii: string, url: unknown): Promise<string[] | null> =>
  keyHostsOf(storage, ownerGhii, { baseUrl: url });

/** The node's encryption key, or the refusal every key of a decision provider meets without one. */
function encryptionKeyOf(config: AimeatConfig): NonNullable<ReturnType<typeof getEncryptionKey>> {
  const encKey = getEncryptionKey(config);
  if (!encKey) throw new DecideError('ENCRYPTION_NOT_CONFIGURED', 503, 'Encryption key not configured. Set AIMEAT_ENCRYPTION_KEY or AIMEAT_TOTP_ENCRYPTION_KEY.');
  return encKey;
}

/**
 * The key of an owner's own provider, decrypted, or null: none is saved, or the saved one was given for
 * another host than `p.url`, where the request goes, and is held (ownerProviderKeyState). Never logged,
 * never in an answer.
 */
export const readOwnerProviderKey = (storage: Storage, config: AimeatConfig, ownerGhii: string, p: KeyedProvider): Promise<string | null> =>
  openStoredKey(storage, () => encryptionKeyOf(config), ownerGhii, `${PROVIDER_KEY_PREFIX}${p.id}`, { type: 'openai-compatible', baseUrl: p.url });

/** What is held for this provider when its key was saved for another host than it sends to now. */
async function heldKeyOf(storage: Storage, ownerGhii: string, p: KeyedProvider, rec: MemoryRecord | null | undefined): Promise<HeldKey | undefined> {
  return rec ? heldKeysOf(p.id, p.title, [rec], await keyHostOf(storage, ownerGhii, p.url), rec.key) : undefined;
}

/** Whether one of the owner's own providers has a key it may send, and what is held when it is not sent. */
export async function ownerProviderKeyState(storage: Storage, ownerGhii: string, p: KeyedProvider): Promise<{ hasKey: boolean; held?: HeldKey }> {
  const rec = await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${p.id}`);
  const held = await heldKeyOf(storage, ownerGhii, p, rec);
  return { hasKey: !!rec && !held, ...(held ? { held } : {}) };
}

/** A provider key as the owner sends it, checked. */
function ownKeyOf(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length < 4 || raw.length > 512 || /\s/.test(raw.trim())) {
    throw new DecideError('INVALID_PROVIDER', 400, 'api_key: one token as the provider issued it, no spaces.');
  }
  return raw.trim();
}

/** Store a checked key, bound to the host the provider sends to, and write the account event. */
async function storeOwnerProviderKey(
  storage: Storage, ownerGhii: string, p: KeyedProvider, key: string, encKey: Buffer, acting: { by?: string },
): Promise<void> {
  const hosts = await keyHostOf(storage, ownerGhii, p.url);
  await upsertPrivateRecord(storage, ownerGhii, `${PROVIDER_KEY_PREFIX}${p.id}`,
    { encrypted: encrypt(key, encKey), set_at: new Date().toISOString(), hosts: hosts ?? [] }, ['decide', 'secret']);
  await recordAiKeyChanged(storage, ownerGhii, { action: 'set', provider: `decide:${p.id}`, title: p.title, by: acting.by });
}

/** One of the owner's own providers as stored, or the 404 of the key endpoint. */
async function ownProviderOf(storage: Storage, ownerGhii: string, rawId: string): Promise<DecisionProvider> {
  const id = providerIdOf(rawId);
  const p = id ? await ownerProvider(storage, ownerGhii, id) : null;
  if (!p) throw new DecideError('NOT_FOUND', 404, 'No decision provider of yours has that id.');
  return p;
}

/** Set the key of one of the owner's own providers, without sending the whole provider again. */
export async function setOwnerProviderKey(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawId: string, apiKey: unknown, acting: { by?: string } = {},
): Promise<void> {
  const p = await ownProviderOf(storage, ownerGhii, rawId);
  if (p.auth.type !== 'key') throw new DecideError('INVALID_PROVIDER', 400, `The decision provider '${p.id}' takes no key. Save it with auth { type: 'key' } first.`);
  await storeOwnerProviderKey(storage, ownerGhii, p, ownKeyOf(apiKey), encryptionKeyOf(config), acting);
  emitChange('ai-decisions', ownerGhii);
}

/**
 * The owner confirms that the key held for a provider of theirs may go to the host it sends to now.
 * `rawHosts` are the hosts the owner was shown; when the provider names another by now, the refusal says
 * which and nothing changes. Answers whether a key was released.
 */
export async function confirmOwnerProviderKeyHosts(
  storage: Storage, ownerGhii: string, rawId: string, rawHosts: unknown, acting: { by?: string } = {},
): Promise<boolean> {
  const p = await ownProviderOf(storage, ownerGhii, rawId);
  const hosts = await keyHostOf(storage, ownerGhii, p.url) ?? [];
  assertHostsConfirmed(rawHosts, hosts, 'GET /v1/ai/decide/providers');
  const rec = await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${p.id}`);
  if (!await releaseHeldKeys(storage, ownerGhii, rec ? [rec] : [], hosts)) return false;
  await recordAiKeyChanged(storage, ownerGhii, { action: 'confirmed', provider: `decide:${p.id}`, title: p.title, by: acting.by });
  emitChange('ai-decisions', ownerGhii);
  return true;
}

/**
 * The owner adds or replaces a provider of their own. An id the node already uses is refused, so a
 * name always means one address. `api_key` is stored encrypted beside it and never read back.
 */
export async function putOwnerProvider(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawId: string, body: unknown, acting: { by?: string } = {},
): Promise<DecisionProvider> {
  // The id is read once, here, and every line below sees that one (providerIdOf).
  const id = providerIdOf(rawId);
  if (!id) throw new DecideError('INVALID_PROVIDER', 400, ID_PROBLEM, { problems: [ID_PROBLEM] });
  const raw = isObj(body) ? { ...body, id } : body;
  const p = parseProvider(raw, 'owner', { allowEnv: false });
  if (!p.provider) throw new DecideError('INVALID_PROVIDER', 400, p.problems.join(' '), { problems: p.problems });
  if (nodeProviders(config).some(n => n.id === id)) {
    throw new DecideError('PROVIDER_ID_TAKEN', 409, `'${id}' is one of this node's providers. Give yours another id.`);
  }
  assertOwnerProviderAllowed(p.provider, config);
  const key = `${PROVIDER_PREFIX}${id}`;
  const existing = await storage.getMemory(ownerGhii, key);
  const tooMany = () => new DecideError('TOO_MANY_PROVIDERS', 409, `An account holds at most ${MAX_OWNER_PROVIDERS} decision providers of its own.`);
  // Read at most one past the ceiling: both comparisons below (>= and >) need nothing beyond it.
  const held = async () => (await storage.listMemoryMeta(ownerGhii, { prefix: PROVIDER_PREFIX, limit: MAX_OWNER_PROVIDERS + 1 })).length;
  if (!existing && await held() >= MAX_OWNER_PROVIDERS) {
    throw tooMany();
  }
  const apiKey = (body as Record<string, unknown>).api_key;
  if (p.provider.auth.type === 'key') {
    const hasKey = typeof apiKey === 'string' || !!(await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`));
    if (!hasKey) throw new DecideError('INVALID_PROVIDER', 400, "auth is 'key', so send the provider's key as api_key.");
  }
  const newKey = apiKey === undefined ? null : { key: ownKeyOf(apiKey), encKey: encryptionKeyOf(config) };
  const { source: _s, dataStatement: _d, ...stored } = p.provider;
  void _s; void _d;
  const providerValue = () => ({ spec: 'aimeat.decision-provider/v1', ...stored, updatedAt: new Date().toISOString() });
  let created = false;
  if (!existing) {
    // A new id is claimed (createMemoryIfAbsent) and the account's providers are counted after the
    // claim, the new one included, so the limit holds on what is stored when two adds run at once:
    // a claim past the limit is removed again and refused. A claim that finds the id taken meanwhile
    // goes on as a replace, as a request that read it would have.
    const now = new Date().toISOString();
    created = !!await storage.createMemoryIfAbsent({
      key, ownerGaii: ownerGhii, value: providerValue() as Record<string, unknown>, visibility: 'private', tags: ['decide', 'provider'],
      ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    if (created && await held() > MAX_OWNER_PROVIDERS) {
      await storage.deleteMemory(ownerGhii, key);
      throw tooMany();
    }
  }
  // A key stored before the binding belongs to the address the provider has until this write.
  // With no address to read there, nothing says where the key went: it is held until the owner allows it.
  if (existing) {
    const hostsBefore = await keyHostOf(storage, ownerGhii, isObj(existing.value) ? existing.value.url : null) ?? [];
    await bindKey(storage, ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`, hostsBefore);
  }
  if (newKey) await storeOwnerProviderKey(storage, ownerGhii, p.provider, newKey.key, newKey.encKey, acting);
  if (!created) await upsertPrivateRecord(storage, ownerGhii, key, providerValue(), ['decide', 'provider']);
  emitChange('ai-decisions', ownerGhii);
  return p.provider;
}

/** Remove an owner's provider and its key. A choice that named it is cleared with it. */
export async function deleteOwnerProvider(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawId: string, acting: { by?: string } = {},
): Promise<boolean> {
  const id = providerIdOf(rawId);
  const rec = id ? await storage.getMemory(ownerGhii, `${PROVIDER_PREFIX}${id}`) : null;
  if (!id || !rec) return false;
  await storage.deleteMemory(ownerGhii, `${PROVIDER_PREFIX}${id}`);
  if (await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`)) {
    await storage.deleteMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`);
    const title = (rec.value as { title?: unknown } | null)?.title;
    await recordAiKeyChanged(storage, ownerGhii, {
      action: 'removed', provider: `decide:${id}`, ...(typeof title === 'string' ? { title } : {}), by: acting.by,
    });
  }
  // Only the choices that name this provider as the record is stored: one changed meanwhile stays.
  await updatePrivateRecord(storage, ownerGhii, PROVIDER_CHOICE_RECORD, (cur) => {
    const { default: chosen, agents } = choiceOf(cur);
    if (chosen !== id && !Object.values(agents).includes(id)) return UNCHANGED;
    return {
      default: chosen === id ? null : chosen, agents: Object.fromEntries(Object.entries(agents).filter(([, v]) => v !== id)),
      updatedAt: new Date().toISOString(),
    };
  }, ['decide', 'provider']);
  emitChange('ai-decisions', ownerGhii);
  return true;
}

/** A provider as an endpoint shows it: never a key, only whether one is set, and what is held. */
export function providerView(p: DecisionProvider, hasKey?: boolean, held?: HeldKey): Record<string, unknown> {
  return {
    id: p.id, title: p.title, kind: p.kind, source: p.source, url: p.url, model: p.model,
    auth: {
      type: p.auth.type, ...(p.auth.env ? { env: p.auth.env } : {}), ...(p.auth.optional ? { optional: true } : {}),
      ...(p.source === 'owner' && p.auth.type === 'key' ? { has_key: !!hasKey && !held, ...(held ? { key_held: held } : {}) } : {}),
    },
    limits: { context_tokens: p.limits.contextTokens, max_choice_options: p.limits.maxChoiceOptions, score_levels: p.limits.scoreLevels },
    capabilities: p.capabilities,
    price_per_mtok: p.pricePerMtok,
    leaves: p.leaves,
    data_statement: p.dataStatement,
    ...(p.measured ? { measured: p.measured } : {}),
    ...(p.adapter ? { adapter: p.adapter } : {}),
  };
}

/** The providers door and the settings view share this: every provider, with who chose what. */
export async function providersView(storage: Storage, config: AimeatConfig, ownerGhii: string, agent?: string | null): Promise<{
  providers: Record<string, unknown>[]; default: string; node_default: string; agents: Record<string, string>; this_agent?: string;
}> {
  const [all, choice] = await Promise.all([listProviders(storage, config, ownerGhii), readProviderChoice(storage, ownerGhii)]);
  const keys = new Map((await storage.listMemory(ownerGhii, { prefix: PROVIDER_KEY_PREFIX })).map(r => [r.key.slice(PROVIDER_KEY_PREFIX.length), r]));
  const nodeDefault = nodeDefaultProvider(config).id;
  const effective = choice.default ?? nodeDefault;
  return {
    providers: await Promise.all(all.map(async p => providerView(p, keys.has(p.id),
      p.source === 'owner' ? await heldKeyOf(storage, ownerGhii, p, keys.get(p.id)) : undefined))),
    default: effective,
    node_default: nodeDefault,
    agents: choice.agents,
    ...(agent ? { this_agent: choice.agents[agent] ?? effective } : {}),
  };
}
