/**
 * @file provider-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an owner's AI providers and their keys live, and the one migration from the
 *   setting every owner had before providers existed (System 2 plan, V3; plan file 04, sections 3
 *   and 6). The records' shape and checks are services/ai/providers.ts.
 *
 *   KEYS. The owner's key for a provider is `ai.apikey.provider.<id>`, an agent's is
 *   `ai.apikey.agent.<agent>.<id>`, both encrypted (services/encryption.ts), both under the reserved
 *   `ai.apikey.` prefix and on the credential list (services/secret/records.ts), so no general memory
 *   endpoint reads or writes them. A key is set on the web page, in the owner's own session, never
 *   over MCP: a key given in a chat stays in that chat's history on a service the node does not
 *   control. An agent's legacy OpenRouter key (`openrouter.apikey.agent.<name>`) is still read.
 *
 *   THE LAZY MIGRATION (plan 04, section 6). The first time an owner's providers are read, the
 *   legacy `openrouter.settings` + `openrouter.apikey` become a provider record `ai.providers.<id>`
 *   (`openrouter`, `lmstudio` or `custom`) and its key record. Nothing is deleted: the legacy records
 *   stay and the budget fields stay in them. Until the new settings page lands, the legacy page is
 *   what owners edit, so the migrated record FOLLOWS the legacy records: it remembers the versions it
 *   was written from and is written again when either changes. An owner who edits the provider
 *   through PUT /v1/ai/providers/:id takes it over, and the legacy records no longer touch it.
 *   An owner on the node's key with no setting of their own gets no record: they have no provider.
 *   What cannot be decided (an owner's loopback address on a public node) is kept with a `problem`
 *   the owner sees, and never throws.
 * @structure
 *   PROVIDER_KEY_PREFIX · agentProviderKeyRecord · readOwnerProviderKey · readAgentProviderKey ·
 *   providersForOwner · syncLegacyProvider · putOwnerAiProvider · deleteOwnerAiProvider ·
 *   setOwnerProviderKey · deleteOwnerProviderKey · ownerKeyIds · setAgentProviderKey ·
 *   agentProviderKeys · providerViewWithKeys · aiProvidersView · knownProviderIds · persistHealth
 * @version-history
 *   2026-12-27 — The older settings record's address loses its trailing slashes in one pass: 200 kB of
 *     slashes held the node for 52 seconds (CodeQL js/polynomial-redos).
 *   2026-12-23 — A key saved while its provider has no address goes to the first address saved for the
 *     provider here (key-binding.ts bindAwaitingKeys; security review portion 31, D7).
 *   2026-12-22 — A key is read for the provider the call was planned with, never for the record read again,
 *     and the keys of an id the owner and the node both have belong to the owner's provider in the view,
 *     the confirmation and an agent's keys (security review portion 31).
 *   2026-12-22 — Calls that move the older settings at the same moment write the provider once; with more
 *     than ten at once one failed on the writes of the others.
 *   2026-12-22 — A provider removed with its keys writes the account event of each removed key.
 *   2026-12-22 — A key goes only to the hosts it was given for (key-binding.ts): a provider moved to
 *     another address or type is not sent it until the owner sets it again or confirms
 *     (confirmProviderKeyHosts), and the view says so in auth.key_held. A key the owner sets or removes
 *     ends the legacy key, which came back at the next change of the budget. An agent's OpenRouter key
 *     is no longer sent to a migrated provider at another address. The limit of 20 providers holds on
 *     saves sent side by side, one capability is changed on the record as stored
 *     (updateOwnerProviderCapability), and every key and provider change writes its account event
 *     (security review portion 31: F-b59ec4d154, F-e3659c17ab, F-0ab4094c3f, F-0e9d23d4d1, F-6fd820fed0, C8).
 *   2026-12-22 — providerViewWithKeys, for every answer that shows a provider after a change; the event
 *     of a key change names the provider's title; an agent's held key says so in agentProviderKeys.
 *   2026-12-22 — The migrated provider moves with its keys bound first and the old provider removed last,
 *     so requests side by side never bind a key to the new address, and a copy of the older key goes only
 *     where the providers that held it sent it. A held key an agent has for a provider of the node is
 *     shown and can be confirmed. An app is told that a key is held, never which agents have one.
 *   2026-11-07 — aiProvidersView: routing.agent_model, the asked agent's own text model.
 *   2026-11-04 — The provider count reads at most MAX_OWNER_PROVIDERS rows (codebase analysis 2026-11-03, item C1).
 *   v1.4.1 — 2026-11-01 — free_model reads freeModelOf/freeLastResortOf: none in eu-only (ai.region_mode); openrouter_region carries the mode.
 *   v1.4.0 — 2026-10-31 — aiProvidersView carries openrouter_region: the operator's region, what the
 *     person may choose and what applies to them now (ai/openrouter-region.ts regionView).
 *   v1.3.1 — 2026-10-25 — An extension provider's view finds the owner's own extension first
 *     (services/component-address.ts; owner namespaces wish, secaudit2026oct22).
 *   v1.3.0 — 2026-10-25 — aiProvidersView carries free_model: whether the node's key has a free model,
 *     the operator's default for it as the last resort, and what applies to this account
 *     (secaudit2026oct22 follow-up).
 *   v1.2.3 — 2026-10-18 — deleteOwnerAiProvider's reset of the legacy address and persistHealth write
 *     onto the record as stored, on its version (updatePrivateRecord)
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.2.2 — 2026-10-13 — deleteOwnerAiProvider removes the legacy records also for a provider the
 *     owner took over from the migration, when they still describe it: until now the next read
 *     migrated them into it again, so the deleted provider came back with the old key paying.
 *   v1.2.1 — 2026-10-12 — aiProvidersView reads which providers have a key AFTER the migration, so the
 *     first read after the legacy setting gained a key says has_key (the AI page reads the connection
 *     from this view since node 4.0.0 removed GET /v1/openrouter/settings).
 *   v1.0.1 — 2026-10-05 — An agent name is checked with isValidAgentName, the grammar agents have (secaudit 2026-10, M2).
 *   v1.0.0 — 2026-09-28 — Initial (V3 of the System 2 plan).
 *   v1.1.0 — 2026-09-28 — catalogCheck and model_status from the model catalogue (V4); an extension
 *     provider is checked against its extension when saved (assertOwnExtensionProvider, V6).
 *   v1.2.0 — 2026-09-28 — The migrated provider carries the legacy page's fine-tuning as its text and
 *     vision `params`, where the AI page shows it (AI roles).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { encrypt, getEncryptionKey } from '../encryption.js';
import { upsertPrivateRecord, updatePrivateRecord } from '../record/private-record.js';
import { UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { agentKeyRecord } from './agent-keys.js';
import { recordAiKeyChanged, recordAiSettingsApplied } from './settings-trail.js';
import {
  PROVIDER_KEY_PREFIX, AGENT_KEY_PREFIX, bindKey, bindUnboundKeys, bindOlderAgentKeys, boundHostsOf, heldKeysOf, isKeyHeld, keyHostsOf,
  olderAgentKeyHosts, olderKeyHosts, openStoredKey, providerKeyRecords, storedProvider, assertHostsConfirmed, releaseHeldKeys,
  bindAwaitingKeys, keyGivenFor,
} from './key-binding.js';
import { resolveModelFor, type ModelRole } from './model-defaults.js';
import { logger } from '../../utils/logger.js';
import { freeLastResortOf, freeModelOf, regionView } from './openrouter-region.js';
import { isValidAgentName, localAccountName } from '../../utils/gaii.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';
import { findExtension } from '../component-address/address.js';
import { isObj, isLoopbackHost, providerIdOf, PROVIDER_ID_PROBLEM } from './provider-common.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { clearHealth } from './internal/health.js';
import {
  parseAiProvider, nodeAiProviders, ownerProviderRecords, fixedBaseUrlOf, typeAllowed, providerView,
  PROVIDER_PREFIX, MAX_OWNER_PROVIDERS, TYPE_CAPABILITIES, NODE_OPENROUTER_ID, readProviderParams,
  type AiProvider, type CapabilityHealth, type ProviderCapabilityConfig,
} from './providers.js';
import { readRouting, type RoutingDefaults, type RoutingRules } from './routing.js';
import { catalogModel, catalogModels } from '../ai-catalog/store.js';
import { servesCapability } from '../ai-catalog/price.js';
import { assertOwnExtensionProvider } from './internal/extension-provider.js';
import { aiProviderDeclarationOf } from '../extension-record/ai-provider-declaration.js';
import { FIXED_BASE_URLS, isFixedType, type AiCapability } from '../ai-record/types.js';
import { nodeOpenRouterKey } from './node-openrouter-key.js';

export { PROVIDER_KEY_PREFIX };
const LEGACY_SETTINGS = 'openrouter.settings';
const LEGACY_KEY = 'openrouter.apikey';
const SPEC = 'aimeat.ai-provider/v1';

export const agentProviderKeyRecord = (agent: string, providerId: string): string => `${AGENT_KEY_PREFIX}${agent}.${providerId}`;

function encKeyOf(config: AimeatConfig): Buffer {
  const k = getEncryptionKey(config);
  if (!k) throw new AiCompletionError('ENCRYPTION_NOT_CONFIGURED', 503, 'Encryption key not configured. Set AIMEAT_ENCRYPTION_KEY or AIMEAT_TOTP_ENCRYPTION_KEY.');
  return k;
}

/**
 * The owner's key for the provider a call is about to go to, decrypted, or null: none is set, or the
 * one that is was given for another address than `p` names (key-binding.ts openStoredKey). `p` is the
 * provider the request is made with. Never logged, never returned by an endpoint.
 */
export const readOwnerProviderKey = (
  storage: Storage, config: AimeatConfig, ownerGhii: string, p: Pick<AiProvider, 'id' | 'type' | 'baseUrl' | 'extension'>,
): Promise<string | null> => openStoredKey(storage, () => encKeyOf(config), ownerGhii, `${PROVIDER_KEY_PREFIX}${p.id}`, p);

/**
 * An agent's own key for this provider, or null. Its record for the provider's id first. An OpenRouter
 * key the agent holds, for the id `openrouter` or in the older record `openrouter.apikey.agent.<name>`,
 * applies to an OpenRouter provider at OpenRouter's fixed address. The older record alone also goes to
 * the owner's migrated provider at another address, which is where it went before providers existed,
 * and only when it was set before a key carried its hosts (security review portion 31, F-0ab4094c3f).
 * A key given for another address is held (key-binding.ts).
 */
export async function readAgentProviderKey(
  storage: Storage, config: AimeatConfig, ownerGhii: string, agent: string, p: AiProvider,
): Promise<string | null> {
  if (!isValidAgentName(agent)) return null;
  const read = (key: string, bindTo?: () => Promise<string[]>) => openStoredKey(storage, () => encKeyOf(config), ownerGhii, key, p, bindTo);
  const own = await read(agentProviderKeyRecord(agent, p.id));
  if (own) return own;
  const atOpenRouter = p.type === 'openrouter' && p.baseUrl === fixedBaseUrlOf(config, 'openrouter');
  if (!atOpenRouter && !p.legacy) return null;
  if (atOpenRouter && p.id !== 'openrouter') {
    const byType = await read(agentProviderKeyRecord(agent, 'openrouter'));
    if (byType) return byType;
  }
  // It goes to OpenRouter and to the migrated provider, so its first use at one binds it to both.
  return read(agentKeyRecord('openrouter', agent), async () => {
    const migrated = p.legacy ? p : (await ownerProviderRecords(storage, config, ownerGhii)).find(o => o.legacy);
    return olderAgentKeyHosts(migrated ? await keyHostsOf(storage, ownerGhii, migrated) ?? [] : []);
  });
}

/**
 * The ids the owner has a key set for: a held one does not count. One whose provider is not stored
 * counts as set, and no call sends it (openStoredKey needs a provider to send it to).
 */
export async function ownerKeyIds(storage: Storage, ownerGhii: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const { key } of await storage.listMemoryMeta(ownerGhii, { prefix: PROVIDER_KEY_PREFIX })) {
    const id = key.slice(PROVIDER_KEY_PREFIX.length);
    const [rec, provider] = await Promise.all([storage.getMemory(ownerGhii, key), storedProvider(storage, ownerGhii, PROVIDER_PREFIX, id)]);
    if (rec && (provider === null || (provider && !isKeyHeld(rec.value, await keyHostsOf(storage, ownerGhii, provider))))) out.add(id);
  }
  return out;
}

// ── the migration ─────────────────────────────────────────────────────────────────────────────────

type LegacyName = 'openrouter' | 'lmstudio' | 'custom';
const LEGACY_DEFAULT_URL: Record<LegacyName, string> = {
  openrouter: FIXED_BASE_URLS.openrouter, lmstudio: 'http://localhost:1234/v1', custom: '',
};
const ROLE_OF: Partial<Record<AiCapability, ModelRole>> = { text: 'chat', vision: 'vision', image: 'image', transcription: 'stt' };

/** The provider record the legacy records describe, or null when they describe no provider of the owner's own. */
function legacyRecord(
  config: AimeatConfig, settings: MemoryRecord | null, key: MemoryRecord | null, existing?: AiProvider,
): Record<string, unknown> | null {
  const prefs = isObj(settings?.value) ? settings.value : {};
  const name: LegacyName = prefs.provider === 'lmstudio' || prefs.provider === 'custom' ? prefs.provider : 'openrouter';
  const baseUrl = stripTrailingSlashes(typeof prefs.baseUrl === 'string' && prefs.baseUrl.trim() ? prefs.baseUrl.trim() : LEGACY_DEFAULT_URL[name]);
  const hasKey = isObj(key?.value) && typeof key.value.encrypted === 'string' && !!key.value.encrypted;
  const atOpenRouter = baseUrl === FIXED_BASE_URLS.openrouter;
  // The owner set or removed this provider's key themselves (endLegacyKey): the provider stays, with
  // its key as they left it, whatever the legacy records say about a key.
  const ownKey = existing?.id === name && existing.legacy?.ownKey === true;
  // On the node's key with nothing of their own: no provider. They use the node's.
  if (name === 'openrouter' && atOpenRouter && !hasKey && !ownKey) return null;

  const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname.toLowerCase() : '';
  // The types the node already gave these settings (services/ai-record/types.ts adapterTypeOf): LM Studio on
  // this machine is `local`; a custom address is `openai-compatible` wherever it is, because nothing
  // in the setting said its data stays here.
  const type = name === 'openrouter' && atOpenRouter ? 'openrouter'
    : name === 'lmstudio' && isLoopbackHost(host) ? 'local' : 'openai-compatible';
  let problem: string | undefined;
  if (!baseUrl || !URL.canParse(baseUrl)) problem = 'The saved AI provider has no usable address. Set one on the AI models page.';
  else if (isLoopbackHost(host) && config.securityProfile === 'public') {
    problem = 'Your saved AI provider is on this public node\'s own machine, which an owner\'s provider cannot be. Your own computer connects through the desktop app.';
  } else if (!isLoopbackHost(host) && new URL(baseUrl).protocol !== 'https:') {
    // The legacy page accepted http only on this machine (routes/openrouter.ts validateProviderUrl).
    problem = 'The saved AI provider is outside this machine and not on https.';
  }
  const capabilities: Partial<Record<AiCapability, ProviderCapabilityConfig>> = {};
  // The fine-tuning the legacy page set for every call is this provider's default for text now, where
  // the AI models page shows it (AI roles, 2026-09-28).
  const params = readProviderParams({
    temperature: prefs.temperature, top_p: prefs.top_p, max_tokens: prefs.max_tokens,
    reasoning: isObj(prefs.reasoning) ? (prefs.reasoning.enabled === false ? 'off' : prefs.reasoning.effort) : undefined,
  }, 'params', []);
  for (const c of TYPE_CAPABILITIES[type]) {
    if (c === 'files' || c === 'embed') continue;
    const role = ROLE_OF[c];
    const model = role ? resolveModelFor(config, prefs, role) : undefined;
    capabilities[c] = { enabled: true, pool: false, ...(model ? { model } : {}), ...(params && (c === 'text' || c === 'vision') ? { params } : {}) };
  }
  // A migrated provider worked before the migration, so it starts as tested. Its health is kept
  // when the record is written again.
  const at = new Date().toISOString();
  const health = existing?.health ?? {
    byCapability: Object.fromEntries(Object.keys(capabilities).map(c => [c, { status: 'ok', lastOkAt: at } as CapabilityHealth])),
  };
  return {
    spec: SPEC, id: name,
    title: name === 'openrouter' ? 'OpenRouter' : name === 'lmstudio' ? 'LM Studio' : 'Custom provider',
    type, ...(type === 'openrouter' ? {} : { baseUrl }),
    // OpenRouter always needed a key; the other two worked without one.
    auth: { type: hasKey || name === 'openrouter' || (ownKey && existing.auth.type === 'key') ? 'key' : 'none' },
    capabilities, health,
    legacy: { settingsVersion: settings?.version ?? null, keyVersion: key?.version ?? null, provider: name, ...(ownKey ? { ownKey: true } : {}) },
    ...(problem ? { problem } : {}),
    updatedAt: at,
  };
}

/** The versions of the older settings and the older key a migrated provider was written from. */
const legacyVersions = (record: Record<string, unknown>): unknown[] =>
  (isObj(record.legacy) ? [record.legacy.settingsVersion ?? null, record.legacy.keyVersion ?? null] : []);

async function removeProvider(storage: Storage, ownerGhii: string, id: string, onlyLegacyKey: boolean): Promise<void> {
  await storage.deleteMemory(ownerGhii, `${PROVIDER_PREFIX}${id}`);
  const k = await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`);
  if (k && (!onlyLegacyKey || (isObj(k.value) && k.value.legacy === true))) await storage.deleteMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`);
}

/**
 * Keep the migrated provider in step with the legacy records. Returns the owner's providers as they
 * are after it. Writes only when something changed, so a call pays for one list read.
 *
 * SIDE BY SIDE. Two requests can move the provider at the same moment, and either can stop in the
 * middle. So the order is: the hosts are written on the keys, then the new key and the new provider,
 * and the old provider is removed last. A request that reads the providers at any moment finds the old
 * one or the new one, and one that finds neither finds the hosts on the older key itself. Until
 * 2026-12-22 the old one was removed first, and a second request bound the key to the new address.
 */
export async function syncLegacyProvider(
  storage: Storage, config: AimeatConfig, ownerGhii: string,
  legacy: { settings: MemoryRecord | null; key: MemoryRecord | null }, owned: AiProvider[],
): Promise<AiProvider[]> {
  // More than one while a move is under way, or after one that stopped before its last step.
  const marked = owned.filter(p => p.legacy);
  const followed = (settings: MemoryRecord | null) => marked.find(p => p.id === legacyIdOf(settings)) ?? marked[0];
  const asRead = legacyRecord(config, legacy.settings, legacy.key, followed(legacy.settings));
  const idRead = asRead ? String(asRead.id) : null;
  if (!marked.length && (!asRead || owned.some(p => p.id === idRead) || owned.length >= MAX_OWNER_PROVIDERS)) return owned;
  if (marked.length === 1 && marked[0].id === idRead && marked[0].legacy?.settingsVersion === (legacy.settings?.version ?? null)
    && marked[0].legacy?.keyVersion === (legacy.key?.version ?? null)) return owned;

  // Something changed. The step is decided on the two older records as they are stored now.
  const [settings, storedKey] = await Promise.all([storage.getMemory(ownerGhii, LEGACY_SETTINGS), storage.getMemory(ownerGhii, LEGACY_KEY)]);
  const linked = followed(settings);
  const { key, hosts } = await boundLegacyKey(storage, ownerGhii, storedKey, marked, owned, legacyRecord(config, settings, storedKey, linked));
  const next = legacyRecord(config, settings, key, linked);
  const nextId = next ? String(next.id) : null;
  const left = marked.filter(p => p.id !== nextId);
  const rest = owned.filter(p => !left.includes(p));
  const dropLeft = async (): Promise<void> => {
    for (const p of left) {
      // Read again: an owner who saved it meanwhile took it over, and then it is theirs and stays.
      const now = (await storage.getMemory(ownerGhii, `${PROVIDER_PREFIX}${p.id}`))?.value;
      if (isObj(now) && isObj(now.legacy)) await removeProvider(storage, ownerGhii, p.id, true);
    }
  };
  // The owner made or took over a provider with this id: it is theirs, and the legacy records no longer write it.
  if (!next || !nextId || rest.some(p => p.id === nextId && !p.legacy)) {
    await dropLeft();
    return rest;
  }

  const sameKey = !!linked && linked.legacy?.keyVersion === (key?.version ?? null);
  const copyKey = `${PROVIDER_KEY_PREFIX}${nextId}`;
  const encrypted = isObj(key?.value) ? key.value.encrypted : undefined;
  const syncKey = async (): Promise<void> => {
    if (typeof encrypted === 'string' && encrypted) {
      // The same ciphertext under the same node key: copied, never decrypted here. A key the owner set
      // on the provider themselves has no legacy mark and is left. So is a copy that is there with its
      // hosts, which the owner may have allowed a new address meanwhile.
      await updatePrivateRecord(storage, ownerGhii, copyKey, cur => (cur && (cur.legacy !== true || (cur.encrypted === encrypted && boundHostsOf(cur)))
        ? UNCHANGED : { encrypted, set_at: new Date().toISOString(), legacy: true, hosts }), ['ai', 'secret']);
      return;
    }
    const k = await storage.getMemory(ownerGhii, copyKey);
    if (k && isObj(k.value) && k.value.legacy === true) await storage.deleteMemory(ownerGhii, copyKey);
  };
  // A new provider gets its key before its record, so a call beside this one never finds it without.
  const isNew = !linked || linked.id !== nextId;
  if (isNew) await syncKey();
  // The record on its version: an owner who saved the provider, or set or removed its key, since it was
  // read keeps what they wrote, and no legacy key is written over it. Health written meanwhile stays.
  const ownKeyWhenRead = !isNew && linked.legacy?.ownKey === true;
  let ours = false;
  await updatePrivateRecord(storage, ownerGhii, `${PROVIDER_PREFIX}${nextId}`, cur => {
    ours = !cur || (isObj(cur.legacy) && (cur.legacy.ownKey === true) === ownKeyWhenRead);
    // Another request wrote this step already: writing it again only makes the others' writes collide.
    const written = !!cur && JSON.stringify(legacyVersions(cur)) === JSON.stringify(legacyVersions(next));
    return ours && !written ? { ...next, ...(cur?.health ? { health: cur.health } : {}) } : UNCHANGED;
  }, ['ai', 'provider']);
  // Copied again only when the legacy key itself changed: a change of the budget or of an agent's cap
  // in the settings record never writes a key (F-b59ec4d154).
  if (ours && !isNew && !sameKey && !ownKeyWhenRead) await syncKey();
  await dropLeft();
  if (!ours) return ownerProviderRecords(storage, config, ownerGhii);
  logger.info('[ai] the owner\'s legacy AI setting was written as a provider record', { owner: ownerGhii, provider: nextId, first: !linked });
  const parsed = parseAiProvider(next, 'owner', config, { allowEnv: false, stored: true }).provider;
  return parsed ? [...rest.filter(p => p.id !== nextId), parsed] : rest;
}

/**
 * The older key and the hosts it may go to, and those hosts written on every key that has none yet: on
 * the older key itself, on the copies and the agents' keys of the providers that follow the settings
 * (`marked`), and on the agents' older keys. `next` is where the settings point now, which decides only
 * for an account whose key no provider has held.
 */
async function boundLegacyKey(
  storage: Storage, ownerGhii: string, key: MemoryRecord | null, marked: AiProvider[], owned: AiProvider[], next: Record<string, unknown> | null,
): Promise<{ key: MemoryRecord | null; hosts: string[] }> {
  const before = new Set<string>();
  for (const p of marked) {
    const at = await keyHostsOf(storage, ownerGhii, p) ?? [];
    await bindUnboundKeys(storage, ownerGhii, p.id, at);
    for (const h of at) before.add(h);
  }
  // Moved before, when a provider follows the settings now or the owner has taken over the one that did:
  // where the settings point today then says nothing about the keys from before.
  const movedBefore = marked.length > 0 || owned.some(p => p.id !== next?.id && Object.hasOwn(LEGACY_DEFAULT_URL, p.id));
  const unknownGoesTo = movedBefore ? [...before] : next ? await keyHostsOf(storage, ownerGhii, next) ?? [] : [];
  await bindOlderAgentKeys(storage, ownerGhii, unknownGoesTo);
  if (!key || !isObj(key.value) || !key.value.encrypted) return { key, hosts: [] };
  const hosts = await olderKeyHosts(storage, ownerGhii, key) ?? unknownGoesTo;
  if (boundHostsOf(key.value) || !hosts.length) return { key, hosts };
  await bindKey(storage, ownerGhii, LEGACY_KEY, hosts);
  return { key: await storage.getMemory(ownerGhii, LEGACY_KEY), hosts };
}

/** The same for an account nobody has read yet, at the start of the node (bind-stored-keys-once.ts). */
export async function bindLegacyKeys(storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<void> {
  const owned = await ownerProviderRecords(storage, config, ownerGhii);
  const [settings, key] = await Promise.all([storage.getMemory(ownerGhii, LEGACY_SETTINGS), storage.getMemory(ownerGhii, LEGACY_KEY)]);
  await boundLegacyKey(storage, ownerGhii, key, owned.filter(p => p.legacy), owned, legacyRecord(config, settings, key));
}

/**
 * Every provider this owner may use: the node's first, then their own, with the legacy setting
 * migrated on the way. `legacy` is passed by a caller that has already read the two records.
 */
export async function providersForOwner(
  storage: Storage, config: AimeatConfig, ownerGhii: string,
  legacy?: { settings: MemoryRecord | null; key: MemoryRecord | null },
): Promise<{ node: AiProvider[]; owner: AiProvider[] }> {
  // Each read inside its own async function, so a storage that throws before returning a promise
  // rejects this call rather than leaving a sibling's rejection unhandled.
  const [owned, settings, key] = await Promise.all([
    ownerProviderRecords(storage, config, ownerGhii),
    (async () => legacy ? legacy.settings : storage.getMemory(ownerGhii, LEGACY_SETTINGS))(),
    (async () => legacy ? legacy.key : storage.getMemory(ownerGhii, LEGACY_KEY))(),
  ]);
  return { node: nodeAiProviders(config), owner: await syncLegacyProvider(storage, config, ownerGhii, { settings, key }, owned) };
}

// ── the owner's writes ────────────────────────────────────────────────────────────────────────────

/** The host allowlist for an address that is not a fixed type's. */
function assertHostAllowed(config: AimeatConfig, p: AiProvider): void {
  // An extension provider has no address; its manifest's hosts are checked by assertOwnExtensionProvider.
  if (isFixedType(p.type) || p.type === 'extension' || config.aiProviderAllowlist.length === 0) return;
  const host = new URL(p.baseUrl).hostname.toLowerCase();
  if (!config.aiProviderAllowlist.includes(host)) {
    throw new AiCompletionError('PROVIDER_NOT_ALLOWED', 403, `AI provider host "${host}" is not in this node's allowlist. Ask the operator to allow it.`);
  }
}

/**
 * Each capability's model against the model catalogue (plan 11, section 4). A model the catalogue
 * knows and that lacks the capability is a problem, named with models of that type that have it; a
 * model the catalogue does not know yet is a warning only, because a new model is often offered
 * before the next refresh lists it. A local or openai-compatible provider's models are not catalogued.
 */
export function catalogCheck(p: AiProvider): { problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  for (const [c, cfg] of Object.entries(p.capabilities) as [AiCapability, ProviderCapabilityConfig][]) {
    if (!cfg?.enabled || !cfg.model || !isFixedType(p.type)) continue;
    const known = catalogModels([p.type]);
    if (!known.length) continue;
    const m = catalogModel(p.type, cfg.model);
    if (!m) { warnings.push(`capabilities.${c}.model: ${p.type}:${cfg.model} is not in the model catalogue yet; the provider decides whether it serves ${c}.`); continue; }
    if (!servesCapability(m, c)) {
      const can = known.filter(x => x.status !== 'retired' && servesCapability(x, c)).slice(0, 8).map(x => x.id);
      problems.push(`capabilities.${c}.model: ${p.type}:${cfg.model} does not serve ${c}.${can.length ? ` These ${p.type} models do: ${can.join(', ')}.` : ''}`);
    } else if (m.status === 'retired') {
      warnings.push(`capabilities.${c}.model: ${p.type}:${cfg.model} is retired in the model catalogue.`);
    }
  }
  return { problems, warnings };
}

/** The agent that acts for the owner in a write (account:security); absent, the person does. */
export interface ActingFor { by?: string }

/** An owner's provider as a save sends it, read and held to every rule of a save, or the refusal. */
export async function checkOwnerProvider(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawId: string, body: unknown,
): Promise<{ id: string; provider: AiProvider }> {
  const id = providerIdOf(rawId);
  if (!id) throw new AiCompletionError('INVALID_PROVIDER', 400, PROVIDER_ID_PROBLEM, { problems: [PROVIDER_ID_PROBLEM] });
  if (nodeAiProviders(config).some(n => n.id === id) || id === NODE_OPENROUTER_ID) {
    throw new AiCompletionError('PROVIDER_ID_TAKEN', 409, `'${id}' is one of this node's providers. Give yours another id.`);
  }
  const raw = isObj(body) ? { ...body, id } : body;
  if (isObj(raw)) { delete raw.health; delete raw.legacy; delete raw.problem; }
  const p = parseAiProvider(raw, 'owner', config, { allowEnv: false });
  if (!p.provider) throw new AiCompletionError('INVALID_PROVIDER', 400, p.problems.join(' '), { problems: p.problems });
  if (!typeAllowed(config, p.provider.type)) {
    throw new AiCompletionError('AI_PROVIDER_TYPE_NOT_ALLOWED', 403, `This node does not allow ${p.provider.type} providers. Ask the operator (AIMEAT_AI_PROVIDER_TYPES).`);
  }
  // An extension provider (V6): the owner's own extension, declaring the ops its capabilities need,
  // with hosts the operator's allowlist covers. Its models are the manifest's; catalogCheck reads
  // only the fixed types.
  if (p.provider.type === 'extension') await assertOwnExtensionProvider(storage, config, ownerGhii, p.provider);
  const checked = catalogCheck(p.provider);
  if (checked.problems.length) {
    throw new AiCompletionError('INVALID_PROVIDER', 400, checked.problems.join(' '), { problems: checked.problems });
  }
  assertHostAllowed(config, p.provider);
  return { id, provider: p.provider };
}

/**
 * The owner adds or replaces a provider of their own. An id the node uses is refused, so a name
 * means one provider. Writing takes over a migrated provider: the legacy records stop writing it.
 * When the hosts it sends to change, the keys stored for it stay with the hosts they were given for
 * and are not sent to the new ones until the owner sets or confirms them (key-binding.ts).
 */
export async function putOwnerAiProvider(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawId: string, body: unknown, acting: ActingFor = {},
): Promise<AiProvider> {
  const { id, provider } = await checkOwnerProvider(storage, config, ownerGhii, rawId, body);
  const key = `${PROVIDER_PREFIX}${id}`;
  const existing = await storage.getMemory(ownerGhii, key);
  const tooMany = () => new AiCompletionError('TOO_MANY_PROVIDERS', 409, `An account holds at most ${MAX_OWNER_PROVIDERS} AI providers of its own.`);
  // Read at most one past the ceiling: both comparisons below (>= and >) need nothing beyond it.
  const held = async () => (await storage.listMemoryMeta(ownerGhii, { prefix: PROVIDER_PREFIX, limit: MAX_OWNER_PROVIDERS + 1 })).length;
  if (!existing && await held() >= MAX_OWNER_PROVIDERS) throw tooMany();
  if (existing && isObj(existing.value)) {
    // Before the address changes, so a key stored without its hosts is bound to the ones it had.
    const before = await keyHostsOf(storage, ownerGhii, existing.value) ?? [];
    const after = await keyHostsOf(storage, ownerGhii, provider) ?? [];
    if (before.join() !== after.join()) await bindUnboundKeys(storage, ownerGhii, id, before);
    if (!before.length && after.length) await bindAwaitingKeys(storage, ownerGhii, id, after);
  }
  const { source: _s, dataStatement: _d, leaves: _l, ...stored } = provider;
  void _s; void _d; void _l;
  let byCapability: AiProvider['health']['byCapability'] = {};
  // The owner's own save always applies. The health of what they had tested is taken from the record as
  // stored, and a capability whose model changed is untested again.
  const valueOver = (cur: unknown): Record<string, unknown> => {
    const before = cur ? parseAiProvider(cur, 'owner', config, { allowEnv: false, stored: true }).provider : null;
    byCapability = {};
    for (const [c, cfg] of Object.entries(provider.capabilities) as [AiCapability, ProviderCapabilityConfig][]) {
      const old = before?.health.byCapability[c];
      if (old && before?.capabilities[c]?.model === cfg.model) byCapability[c] = old;
    }
    return {
      spec: SPEC, ...stored, ...(isFixedType(provider.type) ? { baseUrl: undefined } : {}),
      health: { byCapability }, updatedAt: new Date().toISOString(),
    };
  };
  let created = false;
  if (!existing) {
    // A new id is claimed and the account's providers are counted after the claim, the new one
    // included, so saves sent side by side do not pass the limit together: a claim past it is removed
    // and refused (F-0e9d23d4d1; the form of services/decide/providers.ts putOwnerProvider). A claim
    // that finds the id taken meanwhile goes on as a replace.
    const now = new Date().toISOString();
    created = !!await storage.createMemoryIfAbsent({
      key, ownerGaii: ownerGhii, value: valueOver(null), visibility: 'private', tags: ['ai', 'provider'],
      ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    if (created && await held() > MAX_OWNER_PROVIDERS) {
      await storage.deleteMemory(ownerGhii, key);
      throw tooMany();
    }
  }
  if (!created) await updatePrivateRecord(storage, ownerGhii, key, valueOver, ['ai', 'provider']);
  clearHealth(ownerGhii, id);
  await recordAiSettingsApplied(storage, ownerGhii, acting.by ?? null, 'provider');
  emitChange('ai-providers', ownerGhii);
  return { ...provider, health: { byCapability } };
}

/**
 * Change one capability of an owner's provider on the record as stored, on its version, and leave
 * everything else in it (F-6fd820fed0): the owner may have changed the address or switched another
 * capability off since the caller read it. `change` gets the capability as stored now and answers the
 * new one; it may throw to refuse. A capability whose model changed is untested again. The change
 * takes over a migrated provider, as a save does. Answers the provider as stored, or null when it is gone.
 */
export async function updateOwnerProviderCapability(
  storage: Storage, config: AimeatConfig, ownerGhii: string, id: string, capability: AiCapability,
  change: (cur: ProviderCapabilityConfig | undefined) => ProviderCapabilityConfig,
): Promise<AiProvider | null> {
  const stored = await updatePrivateRecord(storage, ownerGhii, `${PROVIDER_PREFIX}${id}`, cur => {
    if (!cur) return UNCHANGED;
    const caps = isObj(cur.capabilities) ? cur.capabilities : {};
    const before = isObj(caps[capability]) ? caps[capability] as unknown as ProviderCapabilityConfig : undefined;
    const next = change(before);
    const health = isObj(cur.health) && isObj(cur.health.byCapability) ? { ...cur.health.byCapability } : {};
    if (before?.model !== next.model) delete health[capability];
    const { legacy: taken, ...rest } = cur;
    // The migrated provider is in the pool for everything it serves (route-plan.ts inPool). Without its
    // mark each capability says so itself, so the other ones stay in use.
    const changed: Record<string, unknown> = { ...caps, [capability]: next };
    const capabilities = !isObj(taken) ? changed : Object.fromEntries(Object.entries(changed)
      .map(([c, v]) => [c, isObj(v) && v.enabled !== false && v.model ? { ...v, pool: true } : v]));
    return { ...rest, capabilities, health: { byCapability: health }, updatedAt: new Date().toISOString() };
  }, ['ai', 'provider']);
  if (!stored) return null;
  clearHealth(ownerGhii, id);
  emitChange('ai-providers', ownerGhii);
  return parseAiProvider(stored, 'owner', config, { allowEnv: false, stored: true }).provider;
}

/** The id of the provider the legacy settings record describes (legacyRecord's name), whether or not it has a key. */
function legacyIdOf(settings: MemoryRecord | null): LegacyName {
  const p = isObj(settings?.value) ? settings.value.provider : undefined;
  return p === 'lmstudio' || p === 'custom' ? p : 'openrouter';
}

/**
 * Remove an owner's provider, its key and its agents' keys for it. A migrated provider is removed at
 * its source as well (the legacy key, and the legacy address set back to the default), or the next
 * read would migrate it again. So is a provider the owner took over from the migration: the write
 * took the migration's mark off it, and the legacy records still describe it.
 */
export async function deleteOwnerAiProvider(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawId: string, acting: ActingFor = {},
): Promise<boolean> {
  const id = providerIdOf(rawId);
  const rec = id ? await storage.getMemory(ownerGhii, `${PROVIDER_PREFIX}${id}`) : null;
  if (!id || !rec) return false;
  const wasLegacy = isObj(rec.value) && isObj(rec.value.legacy);
  // The keys the provider takes with it, a held one too: each is a key change of its own on the trail.
  let ownKey = !!await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`);
  const agents: string[] = [];
  await removeProvider(storage, ownerGhii, id, false);
  for (const m of await storage.listMemoryMeta(ownerGhii, { prefix: AGENT_KEY_PREFIX })) {
    if (!m.key.endsWith(`.${id}`)) continue;
    await storage.deleteMemory(ownerGhii, m.key);
    agents.push(m.key.slice(AGENT_KEY_PREFIX.length, -(id.length + 1)));
  }
  const s = await storage.getMemory(ownerGhii, LEGACY_SETTINGS);
  // Until 2026-10-13 only a provider with the mark was removed at its source, so deleting one the
  // owner had changed brought it back on the next read, with the legacy key paying again.
  if (wasLegacy || legacyIdOf(s) === id) {
    if (await storage.getMemory(ownerGhii, LEGACY_KEY)) {
      await storage.deleteMemory(ownerGhii, LEGACY_KEY);
      ownKey = true;
    }
    // Onto the settings as stored, on the record's version: a budget or an agent cap written while
    // the agent keys above were removed stays.
    if (s && isObj(s.value)) {
      await updatePrivateRecord(storage, ownerGhii, LEGACY_SETTINGS, cur => (cur ? { ...cur, provider: 'openrouter', baseUrl: '' } : UNCHANGED),
        stored => stored?.tags ?? ['openrouter', 'settings']);
    }
  }
  clearHealth(ownerGhii, id);
  const gone = { action: 'removed' as const, provider: id, title: titleIn(rec.value), by: acting.by };
  if (ownKey) await recordAiKeyChanged(storage, ownerGhii, gone);
  for (const agent of agents) await recordAiKeyChanged(storage, ownerGhii, { ...gone, agent });
  await recordAiSettingsApplied(storage, ownerGhii, acting.by ?? null, 'provider');
  emitChange('ai-providers', ownerGhii);
  return true;
}

/**
 * The owner sets or removes the key of a provider the legacy records describe: its key is the owner's
 * from now on (`legacy.ownKey`) and the legacy key goes, so nothing copies the old key over their
 * choice again (F-b59ec4d154). Until 2026-12-22 the legacy key stayed, and the next change of the
 * budget or of an agent's cap brought it back. The provider still follows the legacy settings for its
 * models and stays in the pool, so its calls go where they went.
 */
async function endLegacyKey(storage: Storage, ownerGhii: string, id: string): Promise<void> {
  let linked = false;
  await updatePrivateRecord(storage, ownerGhii, `${PROVIDER_PREFIX}${id}`, cur => {
    linked = !!cur && isObj(cur.legacy);
    return cur && isObj(cur.legacy) && cur.legacy.ownKey !== true ? { ...cur, legacy: { ...cur.legacy, ownKey: true } } : UNCHANGED;
  }, stored => stored?.tags ?? ['ai', 'provider']);
  if (!linked && legacyIdOf(await storage.getMemory(ownerGhii, LEGACY_SETTINGS)) !== id) return;
  if (await storage.getMemory(ownerGhii, LEGACY_KEY)) await storage.deleteMemory(ownerGhii, LEGACY_KEY);
}

/** The title a provider's record or the provider itself has, for the event of a key change. */
const titleIn = (provider: unknown): string | undefined => (isObj(provider) && typeof provider.title === 'string' ? provider.title : undefined);

/** Set the key of one of the owner's providers, for the hosts the provider sends to now. On the web
 *  page, in the owner's own session only. */
export async function setOwnerProviderKey(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawId: string, apiKey: unknown, acting: ActingFor = {},
): Promise<void> {
  const id = providerIdOf(rawId);
  const provider = id ? await storedProvider(storage, ownerGhii, PROVIDER_PREFIX, id) : undefined;
  if (!id || !provider) {
    throw new AiCompletionError('NOT_FOUND', 404, 'No provider of yours has that id.');
  }
  if (typeof apiKey !== 'string' || apiKey.trim().length < 4 || apiKey.length > 512 || /\s/.test(apiKey.trim())) {
    throw new AiCompletionError('INVALID_BODY', 400, 'api_key: one token as the provider issued it, no spaces.');
  }
  const encrypted = encrypt(apiKey.trim(), encKeyOf(config));
  const givenFor = await keyGivenFor(storage, ownerGhii, provider);
  await endLegacyKey(storage, ownerGhii, id);
  await upsertPrivateRecord(storage, ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`,
    { encrypted, set_at: new Date().toISOString(), ...givenFor }, ['ai', 'secret']);
  clearHealth(ownerGhii, id);
  await recordAiKeyChanged(storage, ownerGhii, { action: 'set', provider: id, title: titleIn(provider), by: acting.by });
  emitChange('ai-providers', ownerGhii);
}

export async function deleteOwnerProviderKey(
  storage: Storage, ownerGhii: string, rawId: string, acting: ActingFor = {},
): Promise<boolean> {
  const id = providerIdOf(rawId);
  if (!id || !(await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`))) return false;
  await endLegacyKey(storage, ownerGhii, id);
  await storage.deleteMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`);
  clearHealth(ownerGhii, id);
  await recordAiKeyChanged(storage, ownerGhii, {
    action: 'removed', provider: id, title: titleIn((await storage.getMemory(ownerGhii, `${PROVIDER_PREFIX}${id}`))?.value), by: acting.by,
  });
  emitChange('ai-providers', ownerGhii);
  return true;
}

/**
 * The provider an id names for this owner's keys: their own, which a call uses first (route-plan.ts),
 * else the node's. The operator can add a provider with an id that an owner already has.
 */
async function providerNamed(storage: Storage, ownerGhii: string, id: string, config?: AimeatConfig): Promise<Record<string, unknown> | undefined> {
  return await storedProvider(storage, ownerGhii, PROVIDER_PREFIX, id)
    ?? (config && nodeAiProviders(config).find(p => p.id === id)) as unknown as Record<string, unknown> | undefined;
}

/** Of a provider's key records, the ones its calls send: a provider of the node never sends the owner's own. */
const keysSentBy = (ofTheNode: boolean, id: string, records: MemoryRecord[]): MemoryRecord[] =>
  (ofTheNode ? records.filter(r => r.key !== `${PROVIDER_KEY_PREFIX}${id}`) : records);

/**
 * The owner confirms that the keys held for a provider, their own and their agents', may go to the
 * hosts it sends to now (key-binding.ts). `rawHosts` are the hosts the owner was shown: when the
 * provider names others by now, the refusal says which, and nothing changes. A provider of the node is
 * named with `config`: there the held keys are the ones the owner's agents have for it, and the owner
 * allows them after the operator changed its address. Answers whether a key was released.
 */
export async function confirmProviderKeyHosts(
  storage: Storage, ownerGhii: string, rawId: string, rawHosts: unknown, acting: ActingFor = {}, config?: AimeatConfig,
): Promise<boolean> {
  const id = providerIdOf(rawId);
  const provider = id ? await providerNamed(storage, ownerGhii, id, config) : undefined;
  if (!id || !provider) throw new AiCompletionError('NOT_FOUND', 404, 'No provider you can use has that id.');
  const hosts = await keyHostsOf(storage, ownerGhii, provider) ?? [];
  assertHostsConfirmed(rawHosts, hosts, 'GET /v1/ai/providers');
  const records = keysSentBy(provider.source === 'node', id, await providerKeyRecords(storage, ownerGhii, id));
  if (!await releaseHeldKeys(storage, ownerGhii, records, hosts)) return false;
  // The older key this one is a copy of may go there too, so that a later copy of it is not held again.
  const copied = records.find(r => r.key === `${PROVIDER_KEY_PREFIX}${id}`)?.value;
  if (isObj(copied) && copied.legacy === true) {
    await updatePrivateRecord(storage, ownerGhii, LEGACY_KEY, cur => (cur && cur.encrypted === copied.encrypted
      ? { ...cur, hosts: [...new Set([...(boundHostsOf(cur) ?? []), ...hosts])].sort() } : UNCHANGED), stored => stored?.tags ?? ['ai', 'secret']);
  }
  clearHealth(ownerGhii, id);
  await recordAiKeyChanged(storage, ownerGhii, { action: 'confirmed', provider: id, title: titleIn(provider), by: acting.by });
  emitChange('ai-providers', ownerGhii);
  return true;
}

/**
 * Set (a string) or forget (null) an agent's own key for one of the providers its owner can use.
 * The agent's page, the owner in person (routes/agent-ai-keys.ts). The key pays for that agent's
 * calls to that provider before the owner's own key.
 */
export async function setAgentProviderKey(
  storage: Storage, config: AimeatConfig, ownerGhii: string, agent: string, rawId: string, apiKey: unknown, acting: ActingFor = {},
): Promise<void> {
  const id = providerIdOf(rawId);
  if (!isValidAgentName(agent)) throw new AiCompletionError('INVALID_AGENT', 400, 'Not an agent name.');
  const known = id ? await providerNamed(storage, ownerGhii, id, config) : undefined;
  if (!id || !known) throw new AiCompletionError('UNKNOWN_PROVIDER', 400, `providers.${rawId}: not a provider you can use. GET /v1/ai/providers lists them.`);
  const record = agentProviderKeyRecord(agent, id);
  if (apiKey === null || apiKey === '') {
    if (!(await storage.getMemory(ownerGhii, record))) return;
    await storage.deleteMemory(ownerGhii, record);
  } else {
    if (typeof apiKey !== 'string' || apiKey.trim().length < 8 || apiKey.length > 512 || /\s/.test(apiKey.trim())) {
      throw new AiCompletionError('INVALID_BODY', 400, `providers.${id}.api_key must be the key as issued: one token, no spaces.`);
    }
    const givenFor = await keyGivenFor(storage, ownerGhii, known);
    await upsertPrivateRecord(storage, ownerGhii, record,
      { encrypted: encrypt(apiKey.trim(), encKeyOf(config)), set_at: new Date().toISOString(), ...givenFor }, ['ai', 'secret', 'agent']);
  }
  clearHealth(ownerGhii, id);
  await recordAiKeyChanged(storage, ownerGhii, {
    action: apiKey === null || apiKey === '' ? 'removed' : 'set', provider: id, title: titleIn(known), agent, by: acting.by,
  });
  emitChange('agents', ownerGhii);
}

/**
 * The providers an agent holds a key of its own for: never a key, only which ones and when, and
 * `held` when the provider's address changed after the key was given, so the key is not sent. With
 * `config` it says so for the node's providers too.
 */
export async function agentProviderKeys(
  storage: Storage, ownerGhii: string, agent: string, config?: AimeatConfig,
): Promise<Record<string, { set_at: string | null; held?: true }>> {
  if (!isValidAgentName(agent)) return {};
  const prefix = `${AGENT_KEY_PREFIX}${agent}.`;
  const out: Record<string, { set_at: string | null; held?: true }> = {};
  for (const r of await storage.listMemory(ownerGhii, { prefix })) {
    const id = r.key.slice(prefix.length);
    if (!providerIdOf(id)) continue;
    const provider = await providerNamed(storage, ownerGhii, id, config);
    // With no address to read there is nothing to allow, so the provider's problem says it, not `held`.
    const hosts = provider ? await keyHostsOf(storage, ownerGhii, provider) : null;
    const held = !!hosts && isKeyHeld(r.value, hosts);
    out[id] = { set_at: isObj(r.value) && typeof r.value.set_at === 'string' ? r.value.set_at : null, ...(held ? { held } : {}) };
  }
  return out;
}

/**
 * A provider's view with its keys, from `records` (providerKeyRecords: the owner's key for it and their
 * agents'): `has_key` for one that may be sent, `key_held` for those held for another address
 * (key-binding.ts). Every answer that shows a provider after a change uses it, so none says that a
 * provider with a stored key has none.
 */
export async function providerViewWithKeys(
  storage: Storage, ownerGhii: string, p: AiProvider, records: MemoryRecord[],
): Promise<Record<string, unknown>> {
  const sent = keysSentBy(p.source === 'node', p.id, records);
  const held = sent.length ? heldKeysOf(p.id, p.title, sent, await keyHostsOf(storage, ownerGhii, p)) : undefined;
  const v = providerView(p, !held?.own && records.some(r => r.key === `${PROVIDER_KEY_PREFIX}${p.id}`));
  return held ? { ...v, auth: { ...(v.auth as Record<string, unknown>), key_held: held } } : v;
}

/**
 * What GET /v1/ai/providers and aimeat_ai_providers show: every provider the owner can use with
 * whether a key is set (never the key), and the routing. `agent` adds that agent's own list.
 * `forApp`: a hosted or ecosystem app asks. It learns whether the owner's own key is held, and nothing
 * about the keys of the owner's agents, whose names are not its business.
 */
export async function aiProvidersView(
  storage: Storage, config: AimeatConfig, ownerGhii: string, agent?: string, opts: { forApp?: boolean } = {},
): Promise<{
  providers: Record<string, unknown>[];
  routing: { defaults: RoutingDefaults; rules: RoutingRules; agent_defaults?: RoutingDefaults; agent_model?: string };
  limits: { max_owner_providers: number };
  free_model: { available: boolean; model: string | null; node_default: boolean; in_effect: boolean };
  openrouter_region: Record<string, unknown>;
}> {
  const [{ node, owner }, routing] = await Promise.all([
    providersForOwner(storage, config, ownerGhii), readRouting(storage, ownerGhii, agent),
  ]);
  // After the migration, which may have just written the migrated provider's key copy: read in
  // parallel, the first read after the legacy setting gained a key said it had none.
  const [ownKeys, agentKeys] = await Promise.all([
    storage.listMemory(ownerGhii, { prefix: PROVIDER_KEY_PREFIX }),
    opts.forApp ? [] : storage.listMemory(ownerGhii, { prefix: AGENT_KEY_PREFIX }),
  ]);
  // The keys of an id the owner and the node both have belong to the owner's provider (providerNamed).
  const withKeys = (p: AiProvider): Promise<Record<string, unknown>> => providerViewWithKeys(storage, ownerGhii, p,
    p.source === 'node' && owner.some(o => o.id === p.id) ? [] : [
      ...ownKeys.filter(r => r.key === `${PROVIDER_KEY_PREFIX}${p.id}`), ...agentKeys.filter(r => r.key.endsWith(`.${p.id}`)),
    ]);
  // Each capability's model with its catalogue status, so an owner sees a model that is retiring or
  // retired where it is used (plan 06, section 6). A model the catalogue does not know says nothing.
  const withStatus = async (p: AiProvider): Promise<Record<string, unknown>> => {
    const v = await withKeys(p);
    const caps: Record<string, unknown> = {};
    for (const [c, cfg] of Object.entries(p.capabilities)) {
      const m = cfg?.model ? catalogModel(p.type, cfg.model) : undefined;
      caps[c] = m ? { ...cfg, model_status: m.status, ...(m.retiresAt ? { model_retires_at: m.retiresAt } : {}) } : cfg;
    }
    return { ...v, capabilities: caps };
  };
  // An extension provider shows its manifest's own statement of where the data goes, its hosts, its
  // ops and its models (plan 08, section 5): the owner reads them before relying on it.
  const views = await Promise.all([...owner, ...node].map(async (p) => {
    const v = await withStatus(p);
    if (p.type !== 'extension' || !p.extension) return v;
    // The owner's own first (services/component-address/address.ts), as the provider's run reads it.
    const ext = await findExtension(storage, p.extension, localAccountName(ownerGhii), 'manage');
    const decl = ext ? aiProviderDeclarationOf(ext) : null;
    return decl
      ? { ...v, data_statement: decl.dataStatement, extension_provider: { hosts: decl.hosts, ops: decl.ops, models: decl.models } }
      : { ...v, problem: `The extension '${p.extension}' is not installed or no longer declares provides.ai_provider.` };
  }));
  return {
    providers: views,
    routing: {
      defaults: routing.owner.defaults, rules: routing.owner.rules,
      ...(routing.agent ? { agent_defaults: routing.agent } : {}),
      ...(routing.agentModel ? { agent_model: routing.agentModel } : {}),
    },
    limits: { max_owner_providers: MAX_OWNER_PROVIDERS },
    // The free model as the last resort on the node's key (route-plan.ts): whether this node has a
    // key and a free model for it, the operator's default, and what applies to this account now.
    free_model: {
      // In eu-only (ai.region_mode) there is none: the free router does not run in the EU.
      available: !!nodeOpenRouterKey(config) && !!freeModelOf(config),
      model: freeModelOf(config) || null,
      node_default: freeLastResortOf(config),
      in_effect: !!freeModelOf(config) && (routing.owner.rules.freeModelLastResort ?? freeLastResortOf(config)),
    },
    // Where OpenRouter calls are processed: eu, us or any (ai/openrouter-region.ts).
    openrouter_region: regionView(config, routing.owner.rules),
  };
}

/** The ids of every provider the owner can use, for checking a routing change. */
export async function knownProviderIds(storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<Set<string>> {
  const { node, owner } = await providersForOwner(storage, config, ownerGhii);
  return new Set([...owner, ...node].map(p => p.id));
}

/** Write one capability's health into the owner's record, when its status changed. Best effort. */
export async function persistHealth(
  storage: Storage, ownerGhii: string, id: string, capability: AiCapability, health: CapabilityHealth,
): Promise<void> {
  try {
    // Onto the provider as stored, on the record's version: the owner's save of the provider, or
    // another capability's health written at the same moment, stays.
    await updatePrivateRecord(storage, ownerGhii, `${PROVIDER_PREFIX}${id}`, cur => {
      if (!cur) return UNCHANGED;
      const h = isObj(cur.health) && isObj(cur.health.byCapability) ? cur.health.byCapability : {};
      return { ...cur, health: { byCapability: { ...h, [capability]: health } } };
    }, stored => stored?.tags ?? ['ai', 'provider']);
  } catch (err) {
    logger.warn('[ai] a provider\'s health could not be written; the process still knows it', { owner: ownerGhii, provider: id, error: String(err) });
  }
}
