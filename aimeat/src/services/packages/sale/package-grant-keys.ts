/**
 * @file services/packages/sale/package-grant-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node key a package grant is bound to (secaudit2026nov26; developer decision
 *   2026-11-28).
 *
 *   WHY. A grant named a node id only, and a pull was served to any request that verified with the key
 *   the peer table held for that id at the time of the pull. The peer table is not the author's: a
 *   different plain owner could register the id under a key of their own, through a grant of their own
 *   package with `node`, before the node registered, or after an operator removed the peer, and then
 *   pull the first author's private package with that key. The author's grant list showed nothing.
 *
 *   THE RULE. Each grant records the node's public key (`nodeKey` on PackageEntitlement):
 *   - a grant that names `node` ({ url, public_key }) is bound to that key;
 *   - a grant that changes a grant already bound keeps its key, unless it names `node`;
 *   - a new grant for an id that is a peer of this node copies that peer's key;
 *   - a new grant for an id that is not a peer, and a change to a grant bound to no key, is refused
 *     with NODE_KEY_REQUIRED until it names `node.public_key`.
 *   A seller changing a grant it did not make may not bind it to another key (GRANT_KEY_MISMATCH).
 *   The pull serves a grant only to a request verified with the grant's key (resolveNodeRead in
 *   package-entitlements.ts); the grant list shows a grant whose key is not the peer's key as needing a
 *   rebind (`keyState`, `needsRebind`).
 *
 *   WHAT MOVES A BOUND KEY. A key rotation the node signs with its old key (POST
 *   /v1/federation/key-exchange) moves every grant bound to the old key (moveGrantKeys). The author for
 *   their own grants, or an operator for every grant of the node, binds a node's grants to a new key in
 *   one call (rebindNodeGrants): POST /v1/package-entitlements/:nodeId/rebind, the MCP tool
 *   aimeat_package_entitlements { action: "rebind" }, and its CLI twin. With `url` the rebind also
 *   registers the node under that key, as a grant with `node` does; a fleet operator whose node lost
 *   its key removes the old peer and rebinds, one call per node.
 *
 *   GRANTS FROM BEFORE. The start step in package-grant-key-migration.ts binds each one on positive
 *   evidence only; the rest stay bound to no key, are not served, and are named on the Security page.
 * @structure GrantKeyState · GrantKeyView · grantKeyView() · grantKeyFor() · grantKeyMismatchMessage() ·
 *   rebindNodeGrants() · moveGrantKeys()
 * @usage
 *   const key = grantKeyFor(peers, nodeId, groupId, input.node, prev, othersGrant); if (!key.ok) return key;
 *   await moveGrantKeys(storage, nodeId, oldKey, newKey);   // after a signed key rotation
 * @version-history
 *   2026-12-25 — A rebind changes the key of the member rows that are still there; it put a removed node
 *     back into its group (security review portion 60, C4).
 *   2026-12-17 — grantKeyFor refuses GRANT_KEY_MISMATCH a key for another's grant that is bound to no key,
 *     as for one bound to another key: such a grant waits for its author's rebind (secaudit portion 28,
 *     F-1a53725d29); a claim's redeem counts as another's grant (F-b635c6bf69). A rebind and a rotation change
 *     each grant on its stored version (package-grant-shards.ts updateGrant, F-7a8f84936d).
 *   v1.1.0 — 2026-12-04 — A rotation and a rebind move the AIMEAT groups' member keys too, so a package
 *     distributed to the node later is bound to its current key.
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26).
 */
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import type { PackageEntitlement } from './package-entitlements.js';
import { listAllGrants, updateGrant } from '../../package-grants/package-grant-shards.js';
import { UNCHANGED } from '../../record-cas.js';
import { linkPackagePeer, type PeerLinkDeps } from '../peer/package-peer-register.js';
import { ed25519PublicKeyProblem } from '../../../auth/keypair.js';
import { logger } from '../../../utils/logger.js';

type Refusal = { ok: false; status: number; code: string; message: string };

/** The same node id rule as a grant's (package-entitlements.ts). */
const NODE_RE = /^[a-z0-9][a-z0-9.-]{2,127}$/i;

/**
 * Whether a grant's key is the key its node is registered under. `bound`: it is, and the grant is
 * served. `needs_rebind`: the grant holds no key, or the node is registered under another key; it is
 * not served until it is rebound. `waiting_for_node`: no peer of that id yet; it is served once the
 * node registers under the grant's key.
 */
export type GrantKeyState = 'bound' | 'needs_rebind' | 'waiting_for_node';

/** What the grant list adds to each grant. */
export interface GrantKeyView { keyState: GrantKeyState; needsRebind: boolean }

export function grantKeyView(g: Pick<PackageEntitlement, 'nodeId' | 'nodeKey'>, peers: Map<string, PeerInfo>): GrantKeyView {
  const peerKey = peers.get(g.nodeId)?.publicKey;
  const keyState: GrantKeyState = !g.nodeKey ? 'needs_rebind' : !peerKey ? 'waiting_for_node' : peerKey === g.nodeKey ? 'bound' : 'needs_rebind';
  return { keyState, needsRebind: keyState === 'needs_rebind' };
}

/** The `public_key` of a grant's `node`, trimmed; empty when it is not a string. */
function keyOfNode(raw: unknown): string {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  return typeof o?.public_key === 'string' ? o.public_key.trim() : '';
}

const rebindRoute = (nodeId: string): string => `POST /v1/package-entitlements/${nodeId}/rebind`;

/** The refusal a pull gets when the node holds a grant here, bound to another key than the one it signed with. */
export function grantKeyMismatchMessage(nodeId: string, groupId: string): string {
  return `${nodeId}'s grant to ${groupId} is bound to another node key than the one this request was signed with. `
    + `The package's author or this repository's operator binds the node's grants to its current key (${rebindRoute(nodeId)}, or aimeat_package_entitlements { action: "rebind" }).`;
}

/**
 * The key a grant is bound to, decided before anything is written: the key `node` names, the key the
 * grant already holds, or the key of the peer under that id. A refusal names what to send.
 */
export function grantKeyFor(
  peers: Map<string, PeerInfo>, nodeId: string, groupId: string, rawNode: unknown,
  prev: PackageEntitlement | undefined, othersGrant: boolean,
): Refusal | { ok: true; nodeKey: string; via: 'grant' | 'peer' } {
  if (rawNode !== undefined && rawNode !== null) {
    const key = keyOfNode(rawNode);
    if (!key) {
      return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'node is { url, public_key }: the node\'s http(s) address and the public key its /.well-known/aimeat publishes.' };
    }
    // A grant the caller did not make keeps the key it holds, and one bound to no key waits for its
    // author's or an operator's rebind: a seller (or a claim code's holder) naming its own key bound
    // another's customer grant to a node of its choosing (secaudit portion 28, F-1a53725d29, F-b635c6bf69).
    if (othersGrant && prev && prev.nodeKey !== key) {
      return {
        ok: false, status: 409, code: 'GRANT_KEY_MISMATCH',
        message: `${nodeId}'s grant to ${groupId} is ${prev.nodeKey ? 'bound to another node key' : 'bound to no node key yet'}, and this request did not make that grant. `
          + `The package's author or an operator binds it to the node's key (${rebindRoute(nodeId)}); nothing was granted.`,
      };
    }
    return { ok: true, nodeKey: key, via: 'grant' };
  }
  if (prev?.nodeKey) return { ok: true, nodeKey: prev.nodeKey, via: 'grant' };
  if (prev) {
    return {
      ok: false, status: 400, code: 'NODE_KEY_REQUIRED',
      message: `${nodeId}'s grant to ${groupId} is bound to no node key: it was made before grants recorded one, and it is not served. `
        + `Send node: { url, public_key } with this grant (the node's address and the public key its /.well-known/aimeat publishes), `
        + `or bind the node's grants to its key with ${rebindRoute(nodeId)}. Nothing was changed.`,
    };
  }
  const peerKey = peers.get(nodeId)?.publicKey;
  if (peerKey) return { ok: true, nodeKey: peerKey, via: 'peer' };
  return {
    ok: false, status: 400, code: 'NODE_KEY_REQUIRED',
    message: `${nodeId} is not a peer of this node, so the grant has no node key to be bound to. Send node: { url, public_key } with the grant: `
      + 'the node\'s address and the public key its /.well-known/aimeat publishes. Nothing was granted.',
  };
}

/** A rebind's answer: what the route answers under `data`. */
export interface RebindResult { ok: true; data: RebindData }

export interface RebindData {
  node_id: string;
  public_key: string;
  /** The package groups whose grant for the node is now bound to `public_key`. */
  rebound: string[];
  /** Grants that were bound to `public_key` already. */
  unchanged: number;
  /** Whether the node is registered here under `public_key` (`matches`), under another key (`differs`), or not at all (`no_peer`). */
  peer_key: 'matches' | 'differs' | 'no_peer';
  peer_registered: boolean;
  peer_pending: boolean;
}

/**
 * Bind node `nodeId`'s grants to `publicKey`: the caller's own grants (packages whose author the
 * caller is), or every grant of the node for an operator. With `url` the node is registered under the
 * key first, as a grant with `node` registers it (linkPackagePeer, on a node in the repository role);
 * a peer of that id under another key is refused there and nothing is rebound.
 */
export async function rebindNodeGrants(
  deps: PeerLinkDeps & { repository?: boolean },
  caller: { owner: string; isOperator: boolean },
  input: { nodeId: string; publicKey: unknown; url?: unknown },
): Promise<Refusal | RebindResult> {
  const { storage, peers } = deps;
  const nodeId = input.nodeId;
  if (!NODE_RE.test(nodeId)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'node_id is a node id such as "aimeat-customer-001".' };
  if (deps.thisNodeId && nodeId.toLowerCase() === deps.thisNodeId.toLowerCase()) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'node_id names this node itself, which holds no grant.' };
  }
  const publicKey = typeof input.publicKey === 'string' ? input.publicKey.trim() : '';
  if (!publicKey) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'public_key is the node\'s Ed25519 public key, as its /.well-known/aimeat publishes it.' };
  const keyProblem = ed25519PublicKeyProblem(publicKey);
  if (keyProblem) return { ok: false, status: 400, code: 'INVALID_PEER_KEY', message: `${keyProblem} Nothing was rebound.` };
  const url = input.url === undefined || input.url === null || input.url === '' ? undefined : input.url;
  if (url !== undefined && typeof url !== 'string') return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'url is the node\'s http(s) address.' };
  if (url !== undefined && deps.repository !== true) {
    return { ok: false, status: 409, code: 'NOT_A_REPOSITORY', message: 'This node does not run the package repository role (federation.package_repository), so a rebind cannot register the node. Rebind without url, or ask the operator.' };
  }

  // The grants the caller decides: an operator's are every grant of the node, an author's those of
  // the packages whose author column is the caller (the rule of mayManage in package-entitlements.ts).
  const authorOf = new Map<string, string | undefined>();
  const mine: Array<{ groupId: string; grant: PackageEntitlement }> = [];
  for (const { groupId, grants } of await listAllGrants<PackageEntitlement>(storage)) {
    const grant = grants.find(g => g.nodeId === nodeId);
    if (!grant) continue;
    if (!caller.isOperator) {
      if (!authorOf.has(groupId)) authorOf.set(groupId, (await storage.listVersions(groupId, 1, 0)).versions[0]?.author);
      if (authorOf.get(groupId) !== caller.owner) continue;
    }
    mine.push({ groupId, grant });
  }
  if (!mine.length) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `${nodeId} holds no package grant ${caller.isOperator ? 'on this node' : 'of yours'}; nothing was rebound.` };
  }

  let peerRegistered = false;
  let peerPending = false;
  if (url !== undefined) {
    const link = await linkPackagePeer(deps, nodeId, { url, public_key: publicKey },
      { source: 'package-grant', by: caller.owner }, { pendingWhenUnreachable: true });
    if (!link.ok) return link;
    peerRegistered = link.registered;
    peerPending = link.pending;
  }

  const now = new Date().toISOString();
  const rebound: string[] = [];
  let unchanged = 0;
  for (const { groupId, grant } of mine) {
    if (grant.nodeKey === publicKey) { unchanged++; continue; }
    // On the grant's stored version (updateGrant): a group change between the list read and this write
    // keeps its dates, and this key is not lost to it (secaudit portion 28, F-7a8f84936d).
    const out = await updateGrant<PackageEntitlement>(storage, groupId, nodeId, cur =>
      (!cur || cur.nodeKey === publicKey ? UNCHANGED : { ...cur, nodeKey: publicKey, keyBoundAt: now, keyBoundVia: 'rebind', updatedAt: now }));
    if (out.changed) rebound.push(groupId); else unchanged++;
  }
  // The AIMEAT groups' member rows take the key too, so a package distributed to the node later is
  // bound to it: every group for an operator, the caller's own groups for an author.
  for (const m of await storage.listDistributionMembershipsOfNode(nodeId)) {
    if (m.nodeKey === publicKey) continue;
    if (!caller.isOperator) {
      const g = await storage.getDistributionGroup(m.groupId);
      if (!g || g.ownerKind !== 'account' || g.ownerRef !== caller.owner) continue;
    }
    // Only a row that is still there, with the key read above: writing the whole row back put a node
    // that was removed meanwhile into the group again (security review portion 60, C4).
    await storage.setDistributionMemberKeys(nodeId, m.nodeKey, publicKey, [m.groupId]);
  }
  const peerKey = peers.get(nodeId)?.publicKey;
  logger.info('Package grants rebound to a node key', { nodeId, by: caller.owner, operator: caller.isOperator, rebound: rebound.length, unchanged });
  return {
    ok: true,
    data: {
      node_id: nodeId, public_key: publicKey, rebound, unchanged,
      peer_key: !peerKey ? 'no_peer' : peerKey === publicKey ? 'matches' : 'differs',
      peer_registered: peerRegistered, peer_pending: peerPending,
    },
  };
}

/**
 * A key rotation the node signed with its old key (POST /v1/federation/key-exchange): every grant of
 * `nodeId` bound to `fromKey` is bound to `toKey`. A grant bound to any other key, or to none, stays
 * as it is. Returns how many grants moved.
 */
export async function moveGrantKeys(storage: Storage, nodeId: string, fromKey: string, toKey: string): Promise<number> {
  if (!fromKey || !toKey || fromKey === toKey) return 0;
  const now = new Date().toISOString();
  let moved = 0;
  for (const { groupId, grants } of await listAllGrants<PackageEntitlement>(storage)) {
    const grant = grants.find(g => g.nodeId === nodeId);
    if (!grant || grant.nodeKey !== fromKey) continue;
    // On the grant's stored version (updateGrant), so a group change at the same moment keeps its
    // dates and this rotation alike (secaudit portion 28, F-7a8f84936d).
    const out = await updateGrant<PackageEntitlement>(storage, groupId, nodeId, cur =>
      (cur && cur.nodeKey === fromKey ? { ...cur, nodeKey: toKey, keyBoundAt: now, keyBoundVia: 'rotation', updatedAt: now } : UNCHANGED));
    if (out.changed) moved++;
  }
  // The AIMEAT groups' member rows under the old key move with the grants (services/packages/distribution/).
  await storage.setDistributionMemberKeys(nodeId, fromKey, toKey);
  return moved;
}
