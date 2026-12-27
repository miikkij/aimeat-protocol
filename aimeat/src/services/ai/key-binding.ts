/**
 * @file src/services/ai/key-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which hosts a stored AI provider key may be sent to: the hosts it was given for.
 *
 *   A provider key is stored under the provider's id (`ai.apikey.provider.<id>` for the owner's,
 *   `ai.apikey.agent.<agent>.<id>` for an agent's). The id says nothing about the address, so a
 *   provider whose address or type changed, or an extension whose new manifest named another host, was
 *   sent the key given for the old one (security review portion 31, F-e3659c17ab, F-203609c363). A key
 *   record therefore carries `hosts`, written when the key is set, and a key is read for a call only
 *   while every host the provider sends to is among them. Otherwise the key is HELD: it stays stored,
 *   nothing sends it, the provider's view says so (`auth.key_held`), and the owner sets a key again or
 *   confirms the new hosts (provider-store.ts confirmProviderKeyHosts).
 *
 *   A KEY STORED BEFORE THIS HAS NO `hosts` AND KEEPS WORKING. It belongs to the hosts its provider
 *   has now, so those are written on it before anything changes them. The provider's record can change
 *   through the memory API as well as through the settings, so the binding does not wait for a save:
 *   the node binds every key it holds once at its start (bind-stored-keys-once.ts), and a key that
 *   arrives later without its hosts (an import, a restored backup) is bound at its first use. A save of
 *   the provider, a change the migrated provider follows and a replaced or removed extension
 *   (bindExtensionProviderKeys) also bind what is still unbound, to the hosts from before the change.
 *
 *   A KEY WHOSE PROVIDER HAS NO ADDRESS TO READ is given for no host (`hosts: []`) and held. One found at
 *   the start of the node waits for the owner to allow the address the provider gets later. One the owner
 *   saves while there is no address carries `awaits_address` as well: it goes to the first address saved
 *   for the provider through its settings (bindAwaitingKeys), so the key first and the address after it
 *   needs no extra step. An address written by any other way does not bind it.
 *
 *   THE OLDER KEY (`openrouter.apikey`) has no provider id: the older settings record says where it goes.
 *   Its hosts are on the record itself, and olderKeyHosts answers them for a copy of it. A key that
 *   nothing tells the hosts of, in an account whose provider has moved before, gets an empty list: it
 *   is held until the owner allows the address.
 *
 *   THE HOSTS. A fixed type's host is the constant (services/ai-record/types.ts), whatever override or region
 *   the call uses: "anthropic" means Anthropic. A local or OpenAI-compatible provider's is the host and
 *   port of its address, so a changed path keeps the key. An extension's are its manifest's.
 *
 *   A DECISION PROVIDER of the owner's own keeps its key at `decide.apikey.provider.<id>` and follows the
 *   same rule through the same functions (services/decide/providers.ts).
 * @structure keyHostsOf · boundHostsOf · isKeyHeld · storedProvider · SendTo · openStoredKey ·
 *   decisionModelAddress · decisionModelHosts · heldDecisionModelKey · openDecisionModelKey · assertHostsConfirmed · releaseHeldKeys · bindKey ·
 *   keyGivenFor · providerKeyRecords · bindUnboundKeys · bindAwaitingKeys · olderKeyHosts · olderAgentKeyHosts ·
 *   bindOlderAgentKeys · bindExtensionProviderKeys · isKeyNowHeld · HeldKey · heldKeysOf ·
 *   heldKeyRefusal · PROVIDER_KEY_PREFIX · AGENT_KEY_PREFIX · OLDER_AGENT_KEY_PREFIX · OPENROUTER_HOST
 * @usage const key = await openStoredKey(storage, encKey, ownerGhii, `${PROVIDER_KEY_PREFIX}${p.id}`, p);
 * @version-history
 *   v1.6.0 — 2026-12-23 — The key of the node's configured decision model is bound to its host too: it followed
 *     the operator's change of address to another vendor (security review portion 42).
 *   v1.5.0 — 2026-12-23 — keyGivenFor and bindAwaitingKeys: a key saved while its provider has no address
 *     goes to the first address the provider's settings then get. heldKeyRefusal takes the words of what
 *     is held, so a key nothing says the address of is not refused as one whose address changed
 *     (security review portion 31, D7).
 *   v1.4.0 — 2026-12-22 — One function opens a stored key (openStoredKey) and asks for the address the
 *     request goes to; no readable host means held; a provider record that names another id than its key
 *     is no provider (storedProvider). Until now the key was compared with the provider record read again,
 *     which was not always the provider the call went to (security review portion 31).
 *   v1.3.0 — 2026-12-22 — Every kind of key is bound at its first use (it was an extension's only), and
 *     olderKeyHosts answers the hosts of the older key from the keys that hold a copy of it (change
 *     prover, 2026-12-22: a provider record moved through the memory API took an unbound key along).
 *   v1.2.0 — 2026-12-22 — The decision providers' keys follow the rule too: the check of a confirmation and
 *     the release of held keys are here (assertHostsConfirmed, releaseHeldKeys, from provider-store.ts).
 *   v1.1.0 — 2026-12-22 — heldKeyRefusal: the refusal of a held key names the reason `key-held`.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, F-e3659c17ab, F-203609c363, F-0ab4094c3f).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord, ExtensionRecord } from '../../storage/interface.js';
import { decrypt, getEncryptionKey } from '../encryption.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { findExtension } from '../component-address/address.js';
import { aiProviderDeclarationOf } from '../extension-record/ai-provider-declaration.js';
import { updatePrivateRecord } from '../record/private-record.js';
import { UNCHANGED } from '../record-cas.js';
import { DecideError } from '../decide-record/errors.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { isObj, providerIdOf } from './provider-common.js';
import { PROVIDER_PREFIX } from './providers.js';
import { FIXED_BASE_URLS, isFixedType } from '../ai-record/types.js';

export const PROVIDER_KEY_PREFIX = 'ai.apikey.provider.';
export const AGENT_KEY_PREFIX = 'ai.apikey.agent.';
export const OLDER_AGENT_KEY_PREFIX = 'openrouter.apikey.agent.';
/** Where a key set as an OpenRouter key goes. */
export const OPENROUTER_HOST = new URL(FIXED_BASE_URLS.openrouter).host;

/** The part of a provider that decides where its key goes: a stored record or a parsed provider. */
export interface KeyDestination { type?: unknown; baseUrl?: unknown; extension?: unknown }

/**
 * The hosts this provider sends its key to, sorted, or null when nothing says (an extension that is
 * not installed or declares no AI provider, an address that does not read).
 */
export async function keyHostsOf(storage: Storage, ownerGhii: string, p: KeyDestination): Promise<string[] | null> {
  const type = typeof p.type === 'string' ? p.type : '';
  if (type === 'extension') {
    const name = typeof p.extension === 'string' ? p.extension : '';
    // The owner's own first, as the provider's run finds it (extension-provider.ts).
    const ext = name ? await findExtension(storage, name, localAccountName(ownerGhii), 'manage') : null;
    const decl = ext ? aiProviderDeclarationOf(ext) : null;
    return decl ? [...new Set(decl.hosts)].sort() : null;
  }
  const url = isFixedType(type) ? FIXED_BASE_URLS[type] : p.baseUrl;
  return typeof url === 'string' && URL.canParse(url) ? [new URL(url).host.toLowerCase()] : null;
}

/** The hosts written on a key record, or null for a key stored before keys carried them. */
export const boundHostsOf = (value: unknown): string[] | null =>
  (isObj(value) && Array.isArray(value.hosts) ? value.hosts.filter((h): h is string => typeof h === 'string') : null);

/**
 * Whether a stored key may not be sent to `hosts`: it was given for others, or there is no address to
 * read. A key stored before keys carried their hosts is not held for an address that reads.
 */
export function isKeyHeld(value: unknown, hosts: string[] | null): boolean {
  if (!hosts?.length) return true;
  const bound = boundHostsOf(value);
  return !!bound && !hosts.every(h => bound.includes(h));
}

/** The value of the provider record `<prefix><id>`: null when there is none, undefined when the one there names another id and so is no provider. */
export async function storedProvider(storage: Storage, ownerGhii: string, prefix: string, id: string): Promise<Record<string, unknown> | null | undefined> {
  const rec = await storage.getMemory(ownerGhii, `${prefix}${id}`);
  if (!rec) return null;
  return isObj(rec.value) && providerIdOf(rec.value.id) === id ? rec.value : undefined;
}

/** The address a request is about to go to: the provider the call was planned with, never one read again. */
export interface SendTo { type: string; baseUrl: string; extension?: string | undefined }

const plainKey = (value: unknown, encKey: () => Buffer): string | null =>
  (isObj(value) && typeof value.encrypted === 'string' && value.encrypted ? decrypt(value.encrypted, encKey()) : null);

/**
 * THE ONE FUNCTION THAT OPENS A STORED AI KEY FOR A REQUEST. It answers the key only when the key was
 * given for every host of `sendTo`, the address the request itself goes to, and null otherwise: no key,
 * a held one, or no readable host. A caller has no form without the address, and no other file decrypts
 * these records (test/unit/ai-key-exact-address.test.ts reads the source for it).
 *
 * A key with no hosts yet is bound here, at its first use, to the hosts it is about to be sent to;
 * `bindTo` answers other ones for a key that goes to more than one provider (olderAgentKeyHosts). The
 * record as the binding left it decides, so of two first uses side by side with two addresses one gets
 * the key. `encKey` answers the node's encryption key or refuses in the caller's own words.
 */
export async function openStoredKey(
  storage: Storage, encKey: () => Buffer, ownerGhii: string, recordKey: string, sendTo: SendTo, bindTo?: () => Promise<string[]>,
): Promise<string | null> {
  const rec = await storage.getMemory(ownerGhii, recordKey);
  const hosts = rec ? await keyHostsOf(storage, ownerGhii, sendTo) : null;
  // A record without a key in it (only the name of an environment variable) has nothing to bind.
  if (!rec || !hosts || isKeyHeld(rec.value, hosts) || !isObj(rec.value) || !rec.value.encrypted) return null;
  const value = boundHostsOf(rec.value) ? rec.value : await bindKey(storage, ownerGhii, recordKey, bindTo ? await bindTo() : hosts);
  return boundHostsOf(value) && !isKeyHeld(value, hosts) ? plainKey(value, encKey) : null;
}

/** The node's configured decision model as a key destination: the one address the operator's environment names. */
export const decisionModelAddress = (config: AimeatConfig): SendTo => ({ type: 'openai-compatible', baseUrl: config.decideBaseUrl });

/** The hosts a key saved now for the configured decision model is given for; empty when its address does not read. */
export const decisionModelHosts = (config: AimeatConfig): string[] =>
  (URL.canParse(config.decideBaseUrl) ? [new URL(config.decideBaseUrl).host.toLowerCase()] : []);

/**
 * What to say when a stored key of the decision model (the value of its record) was given for another host
 * than the model has now, or undefined when it is not held. `agent` is the agent whose own key it is.
 */
export function heldDecisionModelKey(config: AimeatConfig, value: unknown, agent?: string): HeldKey | undefined {
  const hosts = decisionModelHosts(config);
  if (!isObj(value) || !value.encrypted || !hosts.length || !isKeyHeld(value, hosts)) return undefined;
  const givenFor = boundHostsOf(value) ?? [];
  return {
    given_for: givenFor, sends_to: hosts, own: !agent, agents: agent ? [agent] : [],
    message: `This server's decision model moved to ${hosts.join(', ')}. The saved key was given for ${givenFor.join(', ') || 'no address'}, so it is not sent there. `
      + (agent
        ? `The owner saves the key of the agent "${agent}" again on the agent's page (Profile, Agents, ${agent}, AI keys), or removes it.`
        : 'Save the key again under Settings, AI models, Decision model, or remove it.'),
  };
}

/**
 * The key of the node's configured decision model (`decide.apikey`, an agent's `decide.apikey.agent.<name>`).
 * It is opened only for a request to the address the operator's environment names (`decideBaseUrl`), and only
 * while that address has the host the key was given for: an operator who points the node at another vendor's
 * decision model does not send that vendor the keys the accounts saved for the first one. A held key is
 * refused in words and never passed over, so a call does not move to another key without the owner knowing.
 */
export async function openDecisionModelKey(
  storage: Storage, config: AimeatConfig, encKey: () => Buffer, ownerGhii: string, recordKey: string, sendTo: string, agent?: string,
): Promise<string | null> {
  if (sendTo !== config.decideBaseUrl) return null;
  const key = await openStoredKey(storage, encKey, ownerGhii, recordKey, decisionModelAddress(config));
  if (key) return key;
  const held = heldDecisionModelKey(config, (await storage.getMemory(ownerGhii, recordKey))?.value, agent);
  if (held) throw new DecideError('NO_API_KEY', 400, held.message, { reason: 'KEY_HELD', given_for: held.given_for, sends_to: held.sends_to });
  return null;
}

/**
 * Refuse a confirmation that does not name exactly the hosts the provider sends to now. `rawHosts` are
 * the ones the owner was shown; `listedBy` is the endpoint that listed them.
 */
export function assertHostsConfirmed(rawHosts: unknown, hosts: string[], listedBy: string): void {
  if (!Array.isArray(rawHosts) || !rawHosts.length || !rawHosts.every(h => typeof h === 'string')) {
    throw new AiCompletionError('INVALID_BODY', 400, `confirm_hosts: the addresses to allow, as auth.key_held.sends_to lists them (${listedBy}).`);
  }
  const asked = [...new Set((rawHosts as string[]).map(h => h.trim().toLowerCase()))].sort();
  if (asked.join() !== hosts.join()) {
    throw new AiCompletionError('KEY_HOSTS_CHANGED', 409,
      `This provider now sends to ${hosts.join(', ') || 'no address'}, not to the address you confirmed. Look at it again before you allow it.`, { sends_to: hosts });
  }
}

/** Let the held keys among `records` go to `hosts`. Answers whether one was held. */
export async function releaseHeldKeys(storage: Storage, ownerGhii: string, records: MemoryRecord[], hosts: string[]): Promise<boolean> {
  let released = false;
  for (const rec of records) {
    if (!isKeyHeld(rec.value, hosts)) continue;
    await updatePrivateRecord(storage, ownerGhii, rec.key, cur => (cur ? { ...cur, hosts } : UNCHANGED), stored => stored?.tags ?? ['ai', 'secret']);
    released = true;
  }
  return released;
}

/** Write the hosts on a key that has none. Answers the key record's value as it is stored after it. */
export async function bindKey(storage: Storage, ownerGhii: string, key: string, hosts: string[]): Promise<unknown> {
  return updatePrivateRecord(storage, ownerGhii, key,
    cur => (!cur || boundHostsOf(cur) ? UNCHANGED : { ...cur, hosts }), stored => stored?.tags ?? ['ai', 'secret']);
}

/** What a key being saved now carries about where it may go: the hosts of the provider, or the mark that it waits for its first address. */
export async function keyGivenFor(storage: Storage, ownerGhii: string, p: KeyDestination): Promise<{ hosts: string[]; awaits_address?: true }> {
  const hosts = await keyHostsOf(storage, ownerGhii, p);
  return hosts?.length ? { hosts } : { hosts: [], awaits_address: true };
}

/** The key records of one provider: the owner's, then its agents'. */
export async function providerKeyRecords(storage: Storage, ownerGhii: string, id: string): Promise<MemoryRecord[]> {
  const own = await storage.getMemory(ownerGhii, `${PROVIDER_KEY_PREFIX}${id}`);
  const agents = (await storage.listMemory(ownerGhii, { prefix: AGENT_KEY_PREFIX })).filter(r => r.key.endsWith(`.${id}`));
  return [...(own ? [own] : []), ...agents];
}

/**
 * Whether this key, read for the provider when its call was planned, is held for `hosts` now. An
 * extension provider's run asks it with the manifest it is about to run, because the extension may have
 * been replaced since (extension-provider.ts). A key that no record holds any more was replaced or
 * removed by the owner after the plan: nothing says it may go to these hosts, so it is held.
 */
export async function isKeyNowHeld(
  storage: Storage, config: AimeatConfig, ownerGhii: string, id: string, key: string, hosts: string[],
): Promise<boolean> {
  const encKey = getEncryptionKey(config);
  if (!encKey) return false;
  const same = (await providerKeyRecords(storage, ownerGhii, id)).filter(r => {
    const enc = isObj(r.value) ? r.value.encrypted : undefined;
    return typeof enc === 'string' && !!enc && decrypt(enc, encKey) === key;
  });
  return same.every(r => isKeyHeld(r.value, hosts));
}

/** Bind the provider's keys that carry no hosts to `hosts`, before its address changes. */
export async function bindUnboundKeys(storage: Storage, ownerGhii: string, id: string, hosts: string[]): Promise<void> {
  for (const rec of await providerKeyRecords(storage, ownerGhii, id)) {
    if (!boundHostsOf(rec.value)) await bindKey(storage, ownerGhii, rec.key, hosts);
  }
}

/** The provider's settings get their first address: the keys saved while there was none (keyGivenFor) go to it. */
export async function bindAwaitingKeys(storage: Storage, ownerGhii: string, id: string, hosts: string[]): Promise<void> {
  for (const rec of await providerKeyRecords(storage, ownerGhii, id)) {
    if (!isObj(rec.value) || rec.value.awaits_address !== true) continue;
    await updatePrivateRecord(storage, ownerGhii, rec.key, cur => {
      if (!cur || cur.awaits_address !== true || boundHostsOf(cur)?.length) return UNCHANGED;
      const { awaits_address: _waited, ...rest } = cur;
      void _waited;
      return { ...rest, hosts };
    }, stored => stored?.tags ?? ['ai', 'secret']);
  }
}

/**
 * The hosts the older key (`key`, the record `openrouter.apikey`) was given for: the ones on the record
 * and the ones on every provider key that holds a copy of it. A copy is the same ciphertext, and one
 * stored before keys carried their hosts went where its provider sends. Null when neither says, which
 * is a key no provider has held.
 */
export async function olderKeyHosts(storage: Storage, ownerGhii: string, key: MemoryRecord): Promise<string[] | null> {
  const encrypted = isObj(key.value) ? key.value.encrypted : undefined;
  const own = boundHostsOf(key.value);
  const known = new Set(own ?? []);
  let held = !!own;
  for (const copy of await storage.listMemory(ownerGhii, { prefix: PROVIDER_KEY_PREFIX })) {
    if (!isObj(copy.value) || copy.value.encrypted !== encrypted) continue;
    held = true;
    const provider = boundHostsOf(copy.value) ? null
      : await storedProvider(storage, ownerGhii, PROVIDER_PREFIX, copy.key.slice(PROVIDER_KEY_PREFIX.length));
    for (const h of boundHostsOf(copy.value) ?? await keyHostsOf(storage, ownerGhii, provider ?? {}) ?? []) known.add(h);
  }
  return held ? [...known].sort() : null;
}

/** Where an agent's older OpenRouter key goes: OpenRouter, and the migrated provider at `hosts`. */
export const olderAgentKeyHosts = (hosts: string[]): string[] => [...new Set([OPENROUTER_HOST, ...hosts])].sort();

/**
 * The older record of an agent's OpenRouter key (`openrouter.apikey.agent.<name>`, services/agent/
 * ai-keys.ts) also went to the owner's migrated provider. Before that provider's address changes, the
 * records with no hosts are bound to OpenRouter and to the address they went to until now.
 */
export async function bindOlderAgentKeys(storage: Storage, ownerGhii: string, hosts: string[]): Promise<void> {
  for (const rec of await storage.listMemory(ownerGhii, { prefix: OLDER_AGENT_KEY_PREFIX })) {
    if (!isObj(rec.value) || !rec.value.encrypted || boundHostsOf(rec.value)) continue;
    await bindKey(storage, ownerGhii, rec.key, olderAgentKeyHosts(hosts));
  }
}

/**
 * Before an extension's code or manifest is replaced, or the extension is uninstalled: the keys of its
 * owner's providers that it serves are bound to the hosts the installed manifest names. Answers the
 * ids of those providers. An extension that declares no AI provider costs nothing.
 */
export async function bindExtensionProviderKeys(storage: Storage, nodeId: string, ext: ExtensionRecord | null): Promise<string[]> {
  const decl = ext ? aiProviderDeclarationOf(ext) : null;
  if (!ext?.installedBy || !decl) return [];
  const ownerGhii = `${ext.installedBy}@${nodeId}`;
  const ids: string[] = [];
  for (const rec of await storage.listMemory(ownerGhii, { prefix: PROVIDER_PREFIX })) {
    const v = isObj(rec.value) ? rec.value : {};
    if (v.type !== 'extension' || typeof v.extension !== 'string') continue;
    if ((await findExtension(storage, v.extension, ext.installedBy, 'manage'))?.name !== ext.name) continue;
    const id = rec.key.slice(PROVIDER_PREFIX.length);
    await bindUnboundKeys(storage, ownerGhii, id, [...new Set(decl.hosts)].sort());
    ids.push(id);
  }
  if (ids.length) logger.info('[ai] the keys of an extension\'s AI providers are bound to its hosts', { extension: ext.name, owner: ownerGhii, providers: ids });
  return ids;
}

/** A stored key that is not sent, because its provider now sends to other hosts. Never the key. */
export interface HeldKey {
  /** The hosts the held keys were given for; empty when nothing says. */
  given_for: string[];
  /** The hosts the provider sends to now: what the owner confirms. */
  sends_to: string[];
  /** Whether the owner's own key is held. */
  own: boolean;
  /** The agents whose key for this provider is held. */
  agents: string[];
  message: string;
}

const heldKeyMessage = (title: string, sendsTo: string[]): string =>
  `The address of ${title} changed. The saved key was given for another address, so it is not sent to ${sendsTo.join(', ')}. `
  + 'Set the key again, or confirm on the AI models page that the saved key may be used there.';

/**
 * The refusal of a call whose saved key is held: the code of a missing key, with the provider named in
 * `rejected` as `key-held`, so the words beside it say to allow the key and not to add one
 * (ai-fix-words.ts, reason KEY_HELD). `message` is the held key's own (heldKeysOf), when it was read.
 */
export const heldKeyRefusal = (
  p: { id: string; title: string }, sendsTo: string[], message = heldKeyMessage(p.title, sendsTo),
): AiCompletionError => {
  return new AiCompletionError('NO_API_KEY', 400, message, { rejected: [{ provider: p.id, title: p.title, reason: 'key-held', message }] });
};

/**
 * What is held for this provider among its key records, or undefined when nothing is. `ownRecord` is the
 * record of the owner's own key, which a decision provider keeps elsewhere (services/decide/providers.ts).
 */
export function heldKeysOf(
  id: string, title: string, records: MemoryRecord[], hosts: string[] | null, ownRecord = `${PROVIDER_KEY_PREFIX}${id}`,
): HeldKey | undefined {
  const held = records.filter(r => isKeyHeld(r.value, hosts));
  // With no address to read there is nothing to allow: the provider's own `problem` line says why.
  if (!held.length || !hosts?.length) return undefined;
  const agents = held.filter(r => r.key.startsWith(AGENT_KEY_PREFIX))
    .map(r => r.key.slice(AGENT_KEY_PREFIX.length, -(id.length + 1)));
  const givenFor = [...new Set(held.flatMap(r => boundHostsOf(r.value) ?? []))].sort();
  return {
    given_for: givenFor, sends_to: hosts, own: held.some(r => r.key === ownRecord), agents,
    message: givenFor.length ? heldKeyMessage(title, hosts)
      : `Nothing says for which address the saved key of ${title} was given, so it is not sent to ${hosts.join(', ')}. `
        + 'Set the key again, or confirm on the AI models page that the saved key may be used there.',
  };
}
