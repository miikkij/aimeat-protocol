/**
 * @file src/services/federation/network/directory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The network's directory of capabilities, which shows a capability only while its node is
 *   connected (federation phase C.3, R15; design Development doc-mxqd86thuof8).
 *
 *   HOW. At each sync (member.ts, every five minutes) a member tells its hub the capabilities it offers
 *   to the network: their id, name, summary and visibility (`network` or `tag:<t>`), never their content.
 *   The hub keeps the latest list per member (`dir.<network>.<member>`) with the time it came. Another
 *   member asks the hub with a signed request and gets the entries of the members its role shares the
 *   catalogue with (the rules' shareCatalogue between the two roles), a `tag:<t>` entry only when its own
 *   credential carries the tag, and only from members whose list came within DIRECTORY_FRESH_MS: a node
 *   that is off stops sending, and its capabilities leave the directory by themselves. The hub's own
 *   capabilities for the network are listed too, for the roles its side shares the catalogue with.
 *
 *   WHO READS IT. A member node asks its hubs for the people on it (GET /v1/federation/network-directory,
 *   aimeat_capabilities_list with `network: true`); the answer names the node of each capability, which
 *   the person's AI calls through its home with `node`.
 * @structure DIRECTORY_FRESH_MS · DIRECTORY_MAX · ownNetworkCapabilities() · keepMemberDirectory() ·
 *   directoryFor() · networkDirectory()
 * @usage
 *   await keepMemberDirectory(storage, network, member, items);   // the hub, POST .../directory
 *   const entries = await directoryFor(storage, config, network, member);   // the hub, GET .../directory
 * @version-history
 *   2026-12-30 — networkDirectory reads each entry of a hub's answer with clean() and leaves out one that
 *     does not fit; a summary that is no text reads as none (security review portion 98, V3-7).
 *   2026-12-27 — The list for the network leaves out what the node withholds (consumer accounts phase 5).
 *   2026-12-23 — The requests to the hub are signed whole (member-request.ts; security review portion 47).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { updateRecord } from '../../record-cas.js';
import { signMemberRequest } from './member-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { logger } from '../../../utils/logger.js';
import { cutText, dateValue, objectValue, textValue } from '../../../utils/stored-value.js';
import { INPUT_LIMITS } from '../../../models/input-limits.js';
import { relationBetween, type NetworkRules } from './documents.js';
import { NETWORK_GAII, isLiveMember, listMemberships, type HubMember, type HubNetwork } from './store.js';
import { hubSideFlags } from './admission.js';
import { NETWORK_VISIBILITY, TAG_VISIBILITY_RE, isNetworkVisibility } from './visibility-reach.js';

/** A member's list counts while it is newer than two sync rounds: past that, the node is taken as off. */
export const DIRECTORY_FRESH_MS = 10 * 60_000;
/** At most this many capabilities per member. */
export const DIRECTORY_MAX = 200;

export interface DirectoryItem { id: string; name: string; summary: string; visibility: string }
interface KeptList { at: string; items: DirectoryItem[] }

const keyOf = (network: string, member: string) => `dir.${network}.${member}`;

/** The entries that fit, of a member's list at the hub and of a hub's answer at a member. */
const clean = (raw: unknown): DirectoryItem[] => (Array.isArray(raw) ? raw : []).slice(0, DIRECTORY_MAX).flatMap(x => {
  const i = objectValue(x);
  if (!i || typeof i.id !== 'string' || typeof i.name !== 'string' || !isNetworkVisibility(i.visibility)) return [];
  return [{ id: cutText(i.id, 200), name: cutText(i.name, 200), summary: cutText(i.summary, 500) ?? '', visibility: String(i.visibility) }];
});

/** This node's active capabilities for a network or a tag, as a directory lists them. */
export async function ownNetworkCapabilities(storage: Storage): Promise<DirectoryItem[]> {
  const { capabilities } = await storage.listCapabilities({ networkVisible: true, status: 'active', leaveOutWithheld: true, perPage: DIRECTORY_MAX });
  return clean(capabilities.map(c => ({ id: c.id, name: c.name, summary: c.summary, visibility: c.visibility })));
}

/** The hub keeps `member`'s latest list for `network`, with the time it came. */
export async function keepMemberDirectory(storage: Storage, network: string, member: string, items: unknown): Promise<number> {
  const value: KeptList = { at: new Date().toISOString(), items: clean(items) };
  await updateRecord(storage, NETWORK_GAII, keyOf(network, member), v => v as KeptList | null, () => value, { tag: 'federation-directory', ttlHours: 24 });
  return value.items.length;
}

/** What the caller's role is given toward `role` by the rules, and whether that shares the catalogue. */
const shares = (rules: Pick<NetworkRules, 'roles'>, from: string, to: string): boolean => !!relationBetween(rules as NetworkRules, from, to)?.flags.shareCatalogue;

const visibleTo = (item: DirectoryItem, tags: readonly string[]): boolean =>
  item.visibility === NETWORK_VISIBILITY || (TAG_VISIBILITY_RE.test(item.visibility) && tags.includes(item.visibility.slice(4)));

/** The directory as the hub answers it to `caller`, a live member of `network`. */
export async function directoryFor(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, network: HubNetwork, caller: HubMember, now = Date.now(),
): Promise<Array<DirectoryItem & { node: string; node_url: string; seen_at: string }>> {
  const out: Array<DirectoryItem & { node: string; node_url: string; seen_at: string }> = [];
  const callerTags = caller.tags ?? [];
  for (const m of network.members.filter(x => x.nodeId !== caller.nodeId && isLiveMember(x, now))) {
    if (!shares(network, caller.role, m.role)) continue;
    const kept = (await storage.getMemory(NETWORK_GAII, keyOf(network.id, m.nodeId)))?.value as KeptList | null | undefined;
    if (!kept || now - Date.parse(kept.at) > DIRECTORY_FRESH_MS) continue;
    for (const item of kept.items) if (visibleTo(item, callerTags)) out.push({ ...item, node: m.nodeId, node_url: m.nodeUrl, seen_at: kept.at });
  }
  // The hub's own capabilities, for a member whose role the hub's side shares the catalogue with.
  const role = network.roles.find(r => r.id === caller.role);
  if (role && hubSideFlags(role).flags.shareCatalogue) {
    const at = new Date(now).toISOString();
    for (const item of await ownNetworkCapabilities(storage)) if (visibleTo(item, callerTags)) out.push({ ...item, node: config.nodeId, node_url: config.baseUrl, seen_at: at });
  }
  return out;
}

/** The member's side of a sync: tell the hub this node's capabilities for the network. Never throws. */
export async function sendOwnDirectory(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs'> }, m: { network: string; hub: string; hubUrl: string },
): Promise<void> {
  try {
    const items = await ownNetworkCapabilities(deps.storage);
    const url = `${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/directory`;
    const body = JSON.stringify({ network: m.network, capabilities: items });
    const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'POST', url, body });
    const sent = await peerFetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
    }, { timeoutMs: deps.config.federationTimeoutMs });
    if (!sent.ok || sent.status >= 400) logger.warn('The hub did not take this node\'s directory', { network: m.network, status: sent.ok ? sent.status : 0 });
  } catch (err) {
    logger.warn('This node\'s directory could not be sent', { network: m.network, error: (err as Error).message });
  }
}

/** The directory of every network this node belongs to, as its hubs answer it now; for the people on this node. */
export async function networkDirectory(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs'> },
): Promise<{ entries: Array<Record<string, unknown>>; networks: Array<{ network: string; hub: string; ok: boolean }> }> {
  const entries: Array<Record<string, unknown>> = [];
  const networks: Array<{ network: string; hub: string; ok: boolean }> = [];
  for (const m of await listMemberships(deps.storage)) {
    if (Date.parse(m.expiresAt) <= Date.now()) continue;
    const url = `${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/directory`;
    const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'GET', url });
    const got = await peerFetch(url, { headers }, { timeoutMs: deps.config.federationTimeoutMs });
    const list = got.ok && got.status === 200 ? (got.json as { data?: { entries?: unknown } } | undefined)?.data?.entries : null;
    networks.push({ network: m.network, hub: m.hub, ok: Array.isArray(list) });
    if (!Array.isArray(list)) continue;
    for (const e of list.slice(0, 1000)) {
      const [item] = clean([e]);
      const from = objectValue(e);
      const node = textValue(from?.node, INPUT_LIMITS.id);
      if (!item || !node || node === deps.config.nodeId) continue;
      entries.push({ network: m.network, hub: m.hub, node, ...item, seen_at: dateValue(from?.seen_at), live: true });
    }
  }
  return { entries, networks };
}
