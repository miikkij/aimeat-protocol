/**
 * @file src/services/decide/bind-stored-keys-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The keys stored before a key carried its hosts, bound once at the start of the node.
 *
 *   A provider key goes only to the hosts it was given for (key-binding.ts), and a key saved before
 *   2026-12-22 has none written on it. It is bound at its first use, but until then a provider record
 *   changed through the memory API takes the unused key along to its new address. This step closes that
 *   time: before the node answers its first request, every stored key without hosts gets the hosts its
 *   provider sends to at that moment. That is where the key goes today, so every key keeps paying and
 *   nobody has to do anything.
 *
 *   EVERY KIND. The owner's key and their agents' keys for an AI provider (their own, an extension's,
 *   the node's), a decision provider's key, the older key `openrouter.apikey` and the agents' older
 *   keys. The older ones follow the rules of the migration (provider-store.ts bindLegacyKeys).
 *
 *   NO ADDRESS TO READ. A key whose provider names none (the provider is gone, the extension is not
 *   installed) is given for no host and counted: nothing sends it today, and when its provider gets an
 *   address the key is held until the owner allows that address, as after a change of address (the AI
 *   models page, PUT /v1/ai/providers/:id/key, aimeat_ai_provider_key_allow). Until 2026-12-23 it was
 *   left unbound, and its first use bound it to whatever address the provider had by then. Only a key
 *   that arrives after this step without hosts, from a restored backup, is still bound at its first use.
 *
 *   A key that has its hosts is never touched, so a run that stopped in the middle goes on from where
 *   it was, and a key set or allowed meanwhile stays as the owner left it.
 * @structure BIND_STORED_AI_KEYS_KEY · BIND_DECISION_MODEL_KEYS_KEY · bindDecisionModelKeysOnce · bindStoredAiKeysOnce
 * @usage await bindStoredAiKeysOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.2.0 — 2026-12-23 — bindDecisionModelKeysOnce: the keys of the node's configured decision model (security
 *     review portion 42).
 *   v1.1.1 — 2026-12-23 — An agent's OpenRouter key goes to OpenRouter when the account has no provider of
 *     that id: a call uses it at the node's OpenRouter provider (provider-store.ts readAgentProviderKey).
 *   v1.1.0 — 2026-12-23 — A key whose provider has no address to read is held until the owner allows one;
 *     it was left for its first use to bind (security review portion 31, D7).
 *   v1.0.1 — 2026-12-22 — A key of an id that the owner and the node both have is bound to the owner's
 *     provider, which a call uses first; it was bound to the node's and then held (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, the key kept its old address only from its first use).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { ownerProvider, PROVIDER_KEY_PREFIX as DECISION_KEY_PREFIX } from './providers.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import {
  AGENT_KEY_PREFIX, OLDER_AGENT_KEY_PREFIX, PROVIDER_KEY_PREFIX, bindKey, boundHostsOf, decisionModelHosts, keyHostsOf, storedProvider,
  type KeyDestination,
} from '../ai/key-binding.js';
import { isObj } from '../ai/provider-common.js';
import { bindLegacyKeys } from '../ai/provider-store.js';
import { nodeAiProviders, PROVIDER_PREFIX } from '../ai/providers.js';

export const BIND_STORED_AI_KEYS_KEY = 'migrations.ai-keys-bound-to-hosts.v1';
export const BIND_DECISION_MODEL_KEYS_KEY = 'migrations.decision-model-keys-bound-to-host.v1';

/** How many accounts are read and written side by side. */
const ACCOUNTS_AT_ONCE = 16;

const OLDER_KEY = 'openrouter.apikey';
const isOlder = (key: string): boolean => key === OLDER_KEY || key.startsWith(OLDER_AGENT_KEY_PREFIX);

/** A stored key with nothing written on it about where it may go. */
const isUnbound = (r: MemoryRecord): boolean => isObj(r.value) && !!r.value.encrypted && !boundHostsOf(r.value);

const DECISION_MODEL_KEY = 'decide.apikey';

/**
 * The same for the keys of the node's configured decision model (`decide.apikey` and the agents'
 * `decide.apikey.agent.<name>`): each gets the host that model has now, which is where it goes today. A
 * step of its own, because a node may have run the one below before these keys carried a host.
 */
export async function bindDecisionModelKeysOnce(storage: Storage, config: AimeatConfig): Promise<{ ran: boolean; bound: number }> {
  const hosts = decisionModelHosts(config);
  // An address that does not read says nothing about where the keys go: the next start tries again.
  if (!hosts.length) return { ran: false, bound: 0 };
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, BIND_DECISION_MODEL_KEYS_KEY);
  if (!claim) return { ran: false, bound: 0 };
  try {
    const unbound = (await storage.listAllMemory({ prefix: DECISION_MODEL_KEY, archived: 'include' })).items
      .filter(r => (r.key === DECISION_MODEL_KEY || r.key.startsWith(`${DECISION_MODEL_KEY}.agent.`)) && isUnbound(r));
    for (let i = 0; i < unbound.length; i += ACCOUNTS_AT_ONCE) {
      await Promise.all(unbound.slice(i, i + ACCOUNTS_AT_ONCE).map(r => bindKey(storage, r.ownerGaii, r.key, hosts)));
    }
    if (unbound.length) logger.info('[ai] the stored keys of the decision model are bound to the address it has now', { bound: unbound.length, hosts });
    await claim.finish({ at: new Date().toISOString(), bound: unbound.length });
    return { ran: true, bound: unbound.length };
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** Bind every stored AI key that has no hosts to the hosts its provider has now. Runs once on a node. */
export async function bindStoredAiKeysOnce(
  storage: Storage, config: AimeatConfig,
): Promise<{ ran: boolean; bound: number; unknown: number }> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, BIND_STORED_AI_KEYS_KEY);
  if (!claim) return { ran: false, bound: 0, unknown: 0 };
  try {
    const unbound = async (): Promise<MemoryRecord[]> => {
      const lists = await Promise.all([PROVIDER_KEY_PREFIX, AGENT_KEY_PREFIX, DECISION_KEY_PREFIX, OLDER_KEY]
        .map(prefix => storage.listAllMemory({ prefix, archived: 'include' })));
      return lists.flatMap(l => l.items).filter(isUnbound);
    };
    const before = await unbound();
    const nodeProviders = new Map(nodeAiProviders(config).map(p => [p.id, p]));

    // The provider a key is for is the one a call uses it with. The owner's key belongs to the owner's
    // own provider and to no other. An agent's goes to the owner's provider of that id, which a call
    // finds first, else to the node's: the operator may have added an id the owner already had.
    const destination = async (r: MemoryRecord): Promise<KeyDestination> => {
      if (r.key.startsWith(DECISION_KEY_PREFIX)) {
        return { baseUrl: (await ownerProvider(storage, r.ownerGaii, r.key.slice(DECISION_KEY_PREFIX.length)))?.url };
      }
      // `ai.apikey.agent.<agent>.<id>`: neither an agent's name nor a provider's id has a dot in it.
      const ofAnAgent = r.key.startsWith(AGENT_KEY_PREFIX);
      const id = ofAnAgent ? r.key.slice(r.key.lastIndexOf('.') + 1) : r.key.slice(PROVIDER_KEY_PREFIX.length);
      const stored = await storedProvider(storage, r.ownerGaii, PROVIDER_PREFIX, id);
      if (stored || !ofAnAgent) return stored ?? {};
      // An agent's `openrouter` key pays at any OpenRouter provider at the fixed address, whatever its id.
      return nodeProviders.get(id) ?? (id === 'openrouter' ? { type: 'openrouter' } : {});
    };

    let unknown = 0;
    const byOwner = new Map<string, MemoryRecord[]>();
    for (const r of before) byOwner.set(r.ownerGaii, [...(byOwner.get(r.ownerGaii) ?? []), r]);
    const bindAccount = async ([owner, records]: [string, MemoryRecord[]]): Promise<void> => {
      // The older keys first: a copy of the older key in a migrated provider is bound with it.
      if (records.some(r => isOlder(r.key))) await bindLegacyKeys(storage, config, owner);
      for (const r of records) {
        // An older key the migration could bind has its hosts by now, and bindKey leaves it as it is.
        const hosts = isOlder(r.key) ? null : await keyHostsOf(storage, owner, await destination(r));
        const stored = await bindKey(storage, owner, r.key, hosts ?? []);
        if (!boundHostsOf(stored)?.length) unknown++;
      }
    };
    // Accounts side by side, because the node waits for this step; one account's keys in order.
    const accounts = [...byOwner];
    for (let i = 0; i < accounts.length; i += ACCOUNTS_AT_ONCE) {
      await Promise.all(accounts.slice(i, i + ACCOUNTS_AT_ONCE).map(bindAccount));
    }

    const bound = before.length - unknown;
    if (before.length) logger.info('[ai] the stored AI keys are bound to the addresses they go to now; one whose provider has none waits for the owner', { bound, unknown });
    await claim.finish({ at: new Date().toISOString(), bound, unknown });
    return { ran: true, bound, unknown };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
