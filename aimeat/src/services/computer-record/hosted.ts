/**
 * @file src/services/computer-record/hosted.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of a hosted computer: a connector that the operator runs for one account, such
 *   as an agent computer the person bought. It says which order it belongs to, which connector it is and
 *   which anchor key it holds, and which agents have a key on it.
 *
 *   WHERE. In the account's service namespace (services/service-records.ts), one record for each order, under
 *   the operator's own reference of the order. The connector list (`agents.connectors.registry`) is in the
 *   owner's own namespace, which the owner and their agents write, so it cannot say what the operator
 *   ordered. The record goes with the account's erasure, and the account's export carries it.
 *
 *   WHO WRITES. services/operator/hosted-computers.ts, and for `held` the connector list (connector/registry.ts)
 *   through noteHeld(). The connector list, the crew proposals and the program decisions read it.
 *
 *   WHICH AGENTS (`held`). An agent and the public key it had when it enrolled on the computer or was connected
 *   from it. While the agent still has that key, its private half is on the computer's disk, whatever the
 *   owner's own list says and wherever the key connects from, so ending the computer ends it.
 *
 *   A REMOVED ORDER KEEPS ITS RECORD, so a call sent again for the same reference finds that it ended and
 *   does not make a second computer.
 * @structure HostedComputer · HOSTED_REF · hostedComputerRecords() · liveHostedComputers() ·
 *   isHostedComputer() · everyHostedComputer() · heldOn() · noteHeld()
 * @usage const hosted = await liveHostedComputers({ storage, config }, owner);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 */
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, Storage } from '../../storage/interface.js';
import { isServiceNamespace, ownerOfServiceNamespace, serviceRecords, type ServiceRecords } from '../service-records.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { localAccountOf } from '../../utils/gaii.js';

type Deps = { storage: Storage; config: AimeatConfig };

export interface HostedComputer {
  /** The operator's own reference of the order. */
  ref: string;
  /** The install id its connector presents. This node makes it, and the operator writes it on the computer. */
  connector_id: string;
  /** The name of the anchor that holds its connection. A replaced key gets an anchor of a new name. */
  anchor: string;
  /** The anchor's Ed25519 public key, the `x` of its JWK. */
  public_key: string;
  /** The name the computer started with. The person may rename it in their list. */
  name: string | null;
  /** One text from the operator that the person reads on the computer, for example about an open bill. */
  notice: string | null;
  /** When the anchor of `public_key` was made. Null while the work of a call is unfinished. */
  made_at: string | null;
  /** The anchors whose credentials a call has yet to end: a replacement or an end that has not finished. */
  replaced: string[];
  /** Every earlier key of this order with its anchor. A key that ended is never taken again. */
  past: Array<{ anchor: string; key: string }>;
  /** The agents seen on it, each with the public key it had there (see the header). */
  held: Array<{ name: string; key: string }>;
  created_at: string;
  updated_at: string;
  /** When the order ended, or null while it runs. */
  removed_at: string | null;
}

/** An order reference: letters, digits, dot, hyphen and underscore, at most 80 characters. */
export const HOSTED_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const PREFIX = 'hosted-computers.';

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** A stored value as a record, or null for one that is not a hosted computer. */
function parse(v: unknown): HostedComputer | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Partial<HostedComputer>;
  if (!text(o.ref) || !text(o.connector_id) || !text(o.anchor) || !text(o.public_key)) return null;
  return {
    ref: o.ref!, connector_id: o.connector_id!, anchor: o.anchor!, public_key: o.public_key!,
    name: text(o.name), notice: text(o.notice), made_at: text(o.made_at),
    replaced: Array.isArray(o.replaced) ? o.replaced.filter(n => typeof n === 'string') : [],
    past: Array.isArray(o.past) ? o.past.filter(p => text(p?.anchor) && text(p?.key)).map(p => ({ anchor: p.anchor, key: p.key })) : [],
    held: Array.isArray(o.held) ? o.held.filter(h => text(h?.name) && text(h?.key)).map(h => ({ name: h.name, key: h.key })) : [],
    created_at: String(o.created_at ?? ''), updated_at: String(o.updated_at ?? ''), removed_at: text(o.removed_at),
  };
}

export const hostedComputerRecords = (storage: Storage): ServiceRecords<HostedComputer> =>
  serviceRecords<HostedComputer>(storage, PREFIX, { parse, ownNamespaceWithoutServiceOne: null });

/** The hosted computers of one account whose order runs, and the ones whose end has not finished: keys on them may still work. */
export async function liveHostedComputers({ storage, config }: Deps, owner: string): Promise<HostedComputer[]> {
  return (await hostedComputerRecords(storage).list(`${owner}@${config.nodeId}`)).map(r => r.value).filter(c => !c.removed_at || c.replaced.length > 0);
}

/** Whether this connector of the account is one the operator runs for it. */
export async function isHostedComputer(deps: Deps, owner: string, connectorId: string): Promise<boolean> {
  return (await liveHostedComputers(deps, owner)).some(c => c.connector_id === connectorId);
}

/** The names of these agents of the account whose present key is on the computer. */
export function heldOn(computer: HostedComputer, agents: readonly Pick<AgentRecord, 'name' | 'publicKey'>[]): string[] {
  const now = new Map(agents.map(a => [a.name, a.publicKey]));
  return computer.held.filter(h => now.get(h.name) === h.key).map(h => h.name);
}

/** The record has nothing to change, or its order ended. */
class NothingToNote extends Error {}

/**
 * Write down that these agents have their present key on the connector, when the operator runs it for the
 * account. An agent whose key changed since is on it no more, and leaves the record.
 */
export async function noteHeld({ storage, config }: Deps, owner: string, connectorId: string, names: readonly string[]): Promise<void> {
  const ghii = `${owner}@${config.nodeId}`;
  const records = hostedComputerRecords(storage);
  const order = names.length ? (await records.list(ghii)).find(r => r.value.connector_id === connectorId && !r.value.removed_at) : undefined;
  if (!order) return;
  const agents = await loadOwnerAgents(storage, owner);
  const here = agents.filter(a => names.includes(a.name) && a.name !== order.value.anchor && a.publicKey).map(a => ({ name: a.name, key: a.publicKey }));
  try {
    await records.update(ghii, order.key, (live) => {
      if (!live || live.removed_at) throw new NothingToNote();
      const still = new Set(heldOn(live, agents));
      const held = [...live.held.filter(h => still.has(h.name) && !here.some(x => x.name === h.name)), ...here].sort((a, b) => a.name.localeCompare(b.name));
      if (JSON.stringify(held) === JSON.stringify(live.held)) throw new NothingToNote();
      return { ...live, held };
    }, { existingOnly: true });
  } catch (err) {
    if (!(err instanceof NothingToNote)) throw err;
  }
}

/** Every hosted computer on this node with its account, the ended orders included, by account and reference. */
export async function everyHostedComputer({ storage, config }: Deps): Promise<Array<{ owner: string; computer: HostedComputer }>> {
  const out: Array<{ owner: string; computer: HostedComputer }> = [];
  for (const row of (await storage.listAllMemory({ prefix: PREFIX, archived: 'include' })).items) {
    if (!isServiceNamespace(row.ownerGaii)) continue;
    const ghii = ownerOfServiceNamespace(row.ownerGaii);
    const owner = ghii?.endsWith(`@${config.nodeId}`) ? localAccountOf(ghii) : null;
    const computer = parse(row.value);
    if (owner && computer) out.push({ owner, computer });
  }
  return out.sort((a, b) => a.owner.localeCompare(b.owner) || a.computer.ref.localeCompare(b.computer.ref));
}
