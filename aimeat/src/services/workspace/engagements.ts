/**
 * @file src/services/workspace/engagements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description First-class "contract engagement" records — the missing link between an agent's
 *   contract CAPABILITY (its `workspace-contract` + `contract.<id>` tags) and a workspace's derived
 *   "active here" (record traces). One engagement = (agent × contract × workspace) with an
 *   active/retired lifecycle, so contracts become visible on the agent view AND deactivatable from
 *   the workspace. Memory-backed (no new table — per docs/coding-guidelines/memory-contracts.md);
 *   the record is the source of truth an agent's processing loop obeys, making Retire a real
 *   off-switch even for a same-owner agent (which has no access grant to revoke).
 * @structure engagementKey / wsPrefix / readEngagement / listByWorkspace / retiredFromWorkspace /
 *   listByAgent / forgetAgentEngagements / activateEngagement / retireEngagement
 * @usage import { listByWorkspace, activateEngagement, retireEngagement } from './engagements.js';
 * @version-history
 *   2026-12-30 — Every read goes to the end of the rows (engagementsUnder); a limit of 20, 2000 or 5000 rows
 *     counted other accounts' rows too, and a retired agent then read as at work (security review
 *     portion 98, V1-11).
 *   2026-12-26 — forgetAgentEngagements() asks the time of the stored row, not of the listed one (portion 77).
 *   2026-12-22 — forgetAgentEngagements() takes `before`, for a retry (security review portion 31, round 10).
 *   v1.3.0 — 2026-12-22 — forgetAgentEngagements(): a removed agent's engagements go with it (security review portion 31).
 *   v1.0.0 — 2026-07-03 — Initial engagement object: activate/retire lifecycle + by-workspace/by-agent reads.
 *   v1.1.0 — 2026-10-12 — retiredFromWorkspace(): the one statement of when an agent is off a
 *     workspace, for the record push (Jouni, 2026-10-12, on a retired agent whose worker still
 *     started for every record).
 *   v1.0.1 — 2026-09-26 — The agent's owner comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.2.0 — 2026-12-11 — Every read keeps only the row held by the account its key names
 *     (heldByItsOwner): another account's copy of the key could retire someone else's agent.
 *   v1.2.1 — 2026-12-13 — heldByItsOwner also asks that the row's value names the agent its key
 *     names: a row an account stored under its own name, naming another person's agent, retired
 *     that agent from the workspace (F-a68a9fd9d4).
 */
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { objectValue, textValue } from '../../utils/stored-value.js';
import { parseGaiiLoose, localAccountName } from '../../utils/gaii.js';
import { deleteFrom } from '../record-cas.js';

/** The stored shape of one engagement (the `value` of the memory record). */
export interface WorkspaceEngagement {
  organism_id: string;
  ws: string;
  /** Full agent GAII, e.g. `web-researcher#happydude500001@node`. */
  agent: string;
  owner: string;       // the agent's owner (bare name)
  agentName: string;   // the agent's local name
  /** Contract id (from a `contract.<id>` tag); '' for the bare `workspace-contract` marker. */
  contract: string;
  state: 'active' | 'retired';
  adoptedAt: string;
  adoptedBy: string;   // owner who activated it
  retiredAt: string | null;
  retiredBy: string | null;
}

const NONE = '_none';                                   // key sentinel for the bare (no-id) contract
const sanitizeContract = (c?: string): string => (c && c.trim() ? c.trim() : '');
const contractSeg = (c: string): string => (c ? c : NONE);

/** Canonical key: `wsengage.{orgId}.{ws}.{owner}.{agentName}.{contract}`. Every segment is a single
 *  dot-free label (UUID orgId, ws-id, owner name, agent name, contract id all match `[a-z0-9._-]`
 *  without dots by convention), so a by-workspace prefix scan is exact. */
export function engagementKey(orgId: string, ws: string, owner: string, agentName: string, contract: string): string {
  return `wsengage.${orgId}.${ws}.${owner}.${agentName}.${contractSeg(contract)}`;
}

/** Prefix for every engagement of one workspace. */
export function wsPrefix(orgId: string, ws: string): string {
  return `wsengage.${orgId}.${ws}.`;
}

/** Resolve owner + local name from a full agent GAII (or a bare `owner/name` we already split). */
function ownerNameOf(agentGaii: string, fallbackOwner: string): { owner: string; agentName: string } {
  const p = parseGaiiLoose(agentGaii);
  return { owner: agentGaii.includes('@') ? localAccountName(agentGaii) : fallbackOwner, agentName: p.agent || agentGaii };
}

/**
 * Whether a stored engagement is held by the account its key and its value name. The key lies in no
 * one's own key space, so any account can store a row under another person's engagement key; such a
 * row could mark that person's agent retired, and the node then stopped sending it the workspace's
 * records (services/connect-tunnel/push.ts). Only the owner's own row, or its agent's, is read.
 *
 * The value must name the agent the key names, too: an account's row under its OWN name whose value
 * named another person's agent passed the holder check, and the readers match an engagement to an
 * agent by the value's `agent` (retiredFromWorkspace), so the row retired that agent (F-a68a9fd9d4).
 * Every row writeEngagement stores names the same owner and agent name in its key and in its value.
 */
function heldByItsOwner(r: { key: string; ownerGaii: string; value: unknown }): boolean {
  const [, , , owner, agentName] = r.key.split('.');
  const v = objectValue(r.value);
  if (!owner || !agentName || localAccountName(r.ownerGaii) !== owner) return false;
  if ((v?.owner && v.owner !== owner) || (v?.agentName && v.agentName !== agentName)) return false;
  if (typeof v?.agent !== 'string' || !v.agent) return true;
  const named = ownerNameOf(v.agent, owner);
  return named.owner === owner && named.agentName === agentName;
}

/**
 * The engagements stored under a prefix, each from its owner's own row and only when it names its agent:
 * a value of another form states nothing. The place is the one its key names. Read to the end, because the
 * rows of other accounts under the prefix are left out only after the read, and a limit counted them.
 */
async function engagementsUnder(storage: Storage, prefix: string): Promise<Array<{ key: string; value: WorkspaceEngagement }>> {
  const { items } = await listAllMemoryPages(storage, { prefix });
  return items.filter(heldByItsOwner).flatMap(r => {
    const v = objectValue(r.value);
    const [, organism_id, ws] = r.key.split('.');
    return v && textValue(v.agent, INPUT_LIMITS.id) ? [{ key: r.key, value: { ...v, organism_id, ws } as unknown as WorkspaceEngagement }] : [];
  });
}

/** Read one engagement by its coordinates, or null. */
export async function readEngagement(
  storage: Storage, orgId: string, ws: string, agentGaii: string, contract: string, fallbackOwner = '',
): Promise<WorkspaceEngagement | null> {
  const { owner, agentName } = ownerNameOf(agentGaii, fallbackOwner);
  const key = engagementKey(orgId, ws, owner, agentName, sanitizeContract(contract));
  return (await engagementsUnder(storage, key)).find(r => r.key === key)?.value ?? null;
}

/** Every engagement declared in one workspace (active + retired), each from its owner's own row. */
export async function listByWorkspace(storage: Storage, orgId: string, ws: string): Promise<WorkspaceEngagement[]> {
  return (await engagementsUnder(storage, wsPrefix(orgId, ws))).map(r => r.value);
}

/**
 * Whether an agent has been taken off a workspace: it has at least one engagement there and every
 * one of them is retired. An agent with no engagement there was never stated on the workspace and
 * is not retired from it, and one active contract beside a retired one keeps it at work. The same
 * rule as the crew runtime's own gate (aimeat-crewai `_engagement_gate`), decided here for what
 * the node sends: a retired agent is not sent that workspace's records
 * (services/connect-tunnel/push.ts).
 */
export function retiredFromWorkspace(engagements: readonly WorkspaceEngagement[], agentGaii: string): boolean {
  const mine = engagements.filter(e => e.agent === agentGaii);
  return mine.length > 0 && mine.every(e => e.state === 'retired');
}

/** Every engagement of one agent, across all organisms/workspaces (by-agent index is a filtered scan over
 *  every engagement of the node, to the end; the by-workspace read is the hot path). */
export async function listByAgent(storage: Storage, owner: string, agentName: string): Promise<WorkspaceEngagement[]> {
  return (await engagementsUnder(storage, 'wsengage.')).map(r => r.value).filter(v => v.owner === owner && v.agentName === agentName);
}

/**
 * Remove a removed agent's engagements, active and retired, in every workspace
 * (services/agent/internal/forget-agent-grants.ts). They name the agent by an address a new agent of the same name
 * has too: an active one put the new agent at work in the workspace, and a retired one kept the
 * workspace's records from it. With `before`, one written after that time stays.
 */
export async function forgetAgentEngagements(storage: Storage, ownerGhii: string, agentName: string, before?: string): Promise<void> {
  const owner = localAccountName(ownerGhii);
  for (const r of await storage.listMemory(ownerGhii, { prefix: 'wsengage.' })) {
    const [, , , keyOwner, keyAgent] = r.key.split('.');
    if (keyOwner === owner && keyAgent === agentName) await deleteFrom(storage, ownerGhii, r.key, before);
  }
}

/** Activate (adopt) — create or flip an engagement to `active`. Preserves the original `adoptedAt`
 *  when re-activating a retired one so the "served since" date stays meaningful. */
export async function activateEngagement(
  storage: Storage, nodeId: string,
  { orgId, ws, agentGaii, contract, by }: { orgId: string; ws: string; agentGaii: string; contract?: string; by: string },
): Promise<WorkspaceEngagement> {
  const c = sanitizeContract(contract);
  const { owner, agentName } = ownerNameOf(agentGaii, by);
  const existing = await readEngagement(storage, orgId, ws, agentGaii, c, by);
  const now = new Date().toISOString();
  const value: WorkspaceEngagement = {
    organism_id: orgId, ws, agent: agentGaii, owner, agentName, contract: c,
    state: 'active',
    adoptedAt: existing?.adoptedAt || now,
    adoptedBy: existing?.adoptedBy || by,
    retiredAt: null, retiredBy: null,
  };
  await writeEngagement(storage, nodeId, owner, value);
  return value;
}

/** Retire — flip an engagement to `retired` (kept as history: who worked here, until when). Creates a
 *  retired record even if none existed, so an agent that started working BEFORE this feature (no prior
 *  `active` engagement, only record traces) can still be retired from the workspace. */
export async function retireEngagement(
  storage: Storage, nodeId: string,
  { orgId, ws, agentGaii, contract, by }: { orgId: string; ws: string; agentGaii: string; contract?: string; by: string },
): Promise<WorkspaceEngagement> {
  const c = sanitizeContract(contract);
  const { owner, agentName } = ownerNameOf(agentGaii, by);
  const existing = await readEngagement(storage, orgId, ws, agentGaii, c, by);
  const now = new Date().toISOString();
  const value: WorkspaceEngagement = {
    organism_id: orgId, ws, agent: agentGaii, owner, agentName, contract: c,
    state: 'retired',
    adoptedAt: existing?.adoptedAt || now,
    adoptedBy: existing?.adoptedBy || by,
    retiredAt: now, retiredBy: by,
  };
  await writeEngagement(storage, nodeId, owner, value);
  return value;
}

/** Persist an engagement record under the agent-owner's GHII (private — access is mediated by the
 *  engagement routes, never a raw memory read). */
async function writeEngagement(storage: Storage, nodeId: string, owner: string, value: WorkspaceEngagement): Promise<void> {
  const now = value.state === 'retired' ? (value.retiredAt as string) : value.adoptedAt;
  await storage.setMemory({
    key: engagementKey(value.organism_id, value.ws, value.owner, value.agentName, value.contract),
    ownerGaii: `${owner}@${nodeId}`,
    value,
    visibility: 'private',
    tags: ['workspace-engagement'],
    ttlHours: null,
    version: 1,
    createdAt: value.adoptedAt,
    updatedAt: now,
  });
}
