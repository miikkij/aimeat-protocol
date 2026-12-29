/**
 * @file src/services/connector/registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's connectors as named, remembered machines.
 *
 *   WHAT WAS MISSING. A connector (`aimeat connect serve`) existed on the node only while its socket
 *   was open, as a group of agent sockets under an install id, which is a random UUID. So the node
 *   could not say "your laptop has been away for two days", an agent could not be ordered to a
 *   machine that was switched off, and no page could show a machine by a name a person recognises.
 *   Measured 2026-10-10: one account, 73 agents, and nothing anywhere that said which machine holds
 *   which.
 *
 *   ONE MEMORY RECORD PER OWNER, not a table. `agents.connectors.registry` in the owner's own namespace holds
 *   every connector of that owner and the placements that wait for one: a collection the owner reads
 *   as a unit, a few kilobytes, with a lifecycle of connect, rename and forget. Agent proposals are
 *   kept the same way (agents.proposals.<id>), for the same reason.
 *
 *   WHAT IS STORED AND WHAT IS READ LIVE. Stored: the id, the owner's name for it, the name the
 *   connector reported, when it was first and last seen, the run modes it presented, and the agents
 *   last seen on it. Read live at every listing: whether it is connected right now and which agents
 *   it holds right now (the tunnel roster). A listing never writes; the record is written when a
 *   connector connects or disconnects, when an agent enrols on one, and on rename and forget.
 *
 *   THE TRUST LEVEL IS THE INSTALL ID'S. The id and the reported name are unsigned headers
 *   (cli/connect/install-id.ts): they select among one owner's own machines and authenticate
 *   nothing. The enrolment grant remains the whole authority for giving a machine an agent's key.
 *
 *   A CONNECTOR WITH NO INSTALL ID is one older than 2026-09-01. It cannot be addressed, so it is
 *   not recorded; the routes that take no connector choice serve it as before.
 * @structure CONNECTORS_KEY · StoredConnector · ConnectorView · listConnectors() · connectorListAnswer() · findConnector() ·
 *   syncConnectors() · renameConnector() · forgetConnector() · setWanted() · clearWanted() · forgetPlacement() ·
 *   wantedInstalls() · recordPlacement() · liveConnectorOf() · principalsOnConnector() · mutateConnector() ·
 *   startConnectorRegistry()
 * @usage
 *   const rows = await listConnectors({ config, storage }, owner);
 *   const hit = await findConnector({ config, storage }, owner, 'Kotikone');
 * @version-history
 *   2026-12-29 — A row remembers the older agents that left it for another connector (`left`, `signed_in_before`).
 *   2026-12-29 — A connector that disconnects keeps every agent its connection held on its row.
 *   2026-12-29 — forgetConnector() deletes the row only; whether a connector may be removed, and the end
 *     of its agents' credentials, are services/agents/remove-computer.ts.
 *   2026-12-26 — `tunnel_enabled` is false from the moment the operator turns the tunnel off.
 *   2026-12-26 — mutateConnector() syncs with the live tunnel only when the record lacks the connector
 *     or the agent named, so a change that writes nothing leaves the row as it is.
 *   2026-12-22 — forgetPlacement(): a removed agent leaves the record, so a new agent of the same name is
 *     not ordered to its computer (security review portion 31).
 *   2026-12-21 — A connector's view lists its anchors in `anchors` and not in `agents`
 *     (services/agent-record/anchor.ts; crewfive recommendation 09).
 *   2026-12-20 — A connector's view says `runs_crews`: whether its program runs crew definitions,
 *     from its features (crews-record/crew-features.ts), so a page and an AI choose a computer for a crew
 *     agent that can run it (wish-linux-koneen-k-ytt-notto-toimii-ohjeilla-crewaimeat-oikeudet).
 *   2026-12-16 — The record is written on the version that was read (record-cas.ts updateRecord), and a
 *     change is re-applied when another process wrote meanwhile, so a program decision, a rename or a
 *     placement is no longer lost to a sync on another process (security review portion 21, F-b20b678bb6).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.3.0 — 2026-10-31 — A connector's row keeps the programs it may start for its agents and the
 *     owner's decision on each (connector-programs.ts), and the listing shows them with their age;
 *     a forgotten connector takes them with it (wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 *   v1.2.0 — 2026-10-14 — connectorListAnswer(): the list with `tunnel_enabled`, so a page and an
 *     AI can tell a node that takes no connectors from an owner who has none (orgnode.example,
 *     2026-10-14: the tunnel was off, the upgrade answered 502, and the page still offered the
 *     install commands).
 *   v1.1.0 — 2026-10-12 — A connector's row keeps what its crew runtime honours beyond its tools
 *     (`features`, from X-AIMEAT-Features), as it keeps the run modes
 *     (wish-sopimuspohjainen-agentti-kodista-luonnos-ehdottaa-sit-ja-koh).
 *   v1.0.0 — 2026-10-10 — Initial (wish-agentit-home-ruudusta-kuvaile-tilaa-ja-valitse-kone).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { connectedDaemons } from '../node/connected-daemons.js';
import { nodeContext } from '../node/context.js';
import { featureOff } from '../feature-switch/switch.js';
import { onTunnelSocketOpened, onTunnelSocketClosed, type TunnelSocketOpened, type TunnelSocketClosed } from '../tunnel-hooks/hooks.js';
import { INSTALL_NAME_MAX } from '../connect-tunnel/roster.js';
import { emitChange } from '../event-bus.js';
import { parseGAII, runAsNode } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { programViewsOf, type StoredAgentPrograms, type ProgramAsk, type ProgramView } from './programs-view.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { runsCrews } from '../crews-record/crew-features.js';
import { isAnchor } from '../agent-record/anchor.js';

/** Where an owner's connectors live, in the owner's own namespace. */
export const CONNECTORS_KEY = 'agents.connectors.registry';

/** How long after a connector's first socket its agents are read: it attaches them after it opens. */
const SETTLE_MS = 2_000;

export interface StoredConnector {
  /** The install id the connector presents. */
  id: string;
  /** The owner's own name for it, or null when they have given none. */
  given_name: string | null;
  /** The name the connector reported (its host name unless the person set one), or null. */
  reported_name: string | null;
  first_seen: string;
  /** When it last connected or disconnected. */
  last_seen: string;
  /** The run modes it presented at its last connect; null from a connector that did not say. */
  run_modes: string[] | null;
  /**
   * What it said its crew runtime honours beyond its tools, the last time it said so
   * (X-AIMEAT-Features); null or absent from a connector that never said.
   */
  features?: string[] | null;
  /** Agent names last seen on it. */
  agents: string[];
  /**
   * Agent name → when the agent was first seen on another connector. An older agent
   * (identityVersion 1) may sign in on a second computer and keep the token of the first, so removing
   * this connector ends those sign-ins too (services/agents/remove-computer.ts).
   */
  left?: Record<string, string>;
  /** Agent name → the programs its connector last reported for it (connector-programs.ts). */
  programs?: Record<string, StoredAgentPrograms>;
  /** Program hash → the owner's decision on it, and the request that asked (connector-programs.ts). */
  program_asks?: Record<string, ProgramAsk>;
}

interface Registry {
  connectors: StoredConnector[];
  /** Agent name → the install id it was ordered to, until it enrols there. */
  wanted: Record<string, string>;
}

/** One connector as the owner reads it. */
export interface ConnectorView {
  id: string;
  /** The owner's name for it, else the reported one, else null. */
  name: string | null;
  reported_name: string | null;
  online: boolean;
  first_seen: string;
  last_seen: string;
  run_modes: string[] | null;
  /**
   * What its crew runtime honours beyond its tools, by name (`record_spaces`, `record_backfill`).
   * Null when the connector never said: that is not "nothing", and a caller then asks one of its
   * agents with GET /v1/agents/:name/crew/menu.
   */
  features: string[] | null;
  /**
   * Whether its program runs JSON crew definitions (crewaimeat), read from `features`
   * (services/crews-record/crew-features.ts). False for a computer that never said: an agent with a crew
   * definition ordered there would never start.
   */
  runs_crews: boolean;
  /** The owner's agents that live on it. A connector's anchor is not among them (`anchors`). */
  agents: string[];
  /**
   * The anchors that hold its connection: principals that take on the agents the owner approves for
   * it and do no work (services/agent-record/anchor.ts). The owner deletes one like an agent.
   */
  anchors: string[];
  /** Agents ordered to it that have no key yet. */
  waiting: string[];
  /**
   * Older agents that work on another computer now and whose earlier sign-in may still be on this one.
   * Removing this computer ends every sign-in of theirs, so they sign in again.
   */
  signed_in_before: string[];
  /**
   * The programs it may start for its agents, one row per program, with the owner's decision on
   * each. Null when it never reported any (a connector older than this list).
   */
  programs: ProgramView[] | null;
  /** When it last reported its programs, so the list shows its age. Null when it never did. */
  programs_reported_at: string | null;
}

export interface RegistryContext { config: AimeatConfig; storage: Storage }

type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

const ghiiOf = (ctx: RegistryContext, owner: string) => `${owner}@${ctx.config.nodeId}`;

/** The stored value as a registry, a fresh copy each time it is read. */
function parseRegistry(stored: unknown): Registry {
  const value = (stored ?? {}) as Partial<Registry>;
  return {
    connectors: Array.isArray(value.connectors) ? value.connectors.filter(c => c && typeof c.id === 'string') : [],
    wanted: value.wanted && typeof value.wanted === 'object' ? { ...value.wanted } : {},
  };
}

async function readRegistry(ctx: RegistryContext, owner: string): Promise<Registry> {
  return parseRegistry((await ctx.storage.getMemory(ghiiOf(ctx, owner), CONNECTORS_KEY))?.value);
}

/**
 * One change to an owner's record at a time. The record is read, changed and written back, and a
 * connect, a disconnect and an enrolment can land in the same second. The chain orders the changes
 * of this process; the write is made on the version that was read (record-cas.ts updateRecord), so
 * a change another process wrote meanwhile is read again and the change re-applied over it, instead
 * of being overwritten (security review portion 21, F-b20b678bb6). `change` may run more than once.
 */
const chains = new Map<string, Promise<unknown>>();
function mutate<T>(ctx: RegistryContext, owner: string, change: (reg: Registry) => { write: boolean; result: T } | Promise<{ write: boolean; result: T }>): Promise<T> {
  const key = `${ctx.config.nodeId}\n${owner}`;
  const run = async (): Promise<T> => {
    let result!: T;
    await updateRecord(ctx.storage, ghiiOf(ctx, owner), CONNECTORS_KEY, parseRegistry, async (reg) => {
      const out = await change(reg);
      result = out.result;
      return out.write ? reg : UNCHANGED;
    }, { tag: 'agent-connectors', visibility: 'owner' });
    return result;
  };
  const next = (chains.get(key) ?? Promise.resolve()).then(run, run);
  // eslint-disable-next-line aimeat/no-silent-catch -- the failure goes to this change's own caller through `next`; the chain only has to stay unbroken for the change after it
  chains.set(key, next.catch(() => undefined));
  return next;
}

/** The owner's own agent names held by a live daemon. A principal of another node or owner is not one. */
function agentNamesOf(ctx: RegistryContext, owner: string, principals: readonly string[]): string[] {
  const out: string[] = [];
  for (const p of principals) {
    const parsed = parseGAII(p);
    if (parsed && parsed.owner === owner && parsed.node === ctx.config.nodeId) out.push(parsed.agent);
  }
  return out;
}

/** The owner's connected daemons that can be addressed, with the agent names each holds. */
function liveConnectors(ctx: RegistryContext, owner: string) {
  return connectedDaemons(owner)
    .filter(d => !!d.installId)
    .map(d => ({ id: d.installId as string, name: d.name, runModes: d.runModes, features: d.features, agents: agentNamesOf(ctx, owner, d.principals) }));
}

/** The names in `names` leave the row `rec` because another connector holds them. */
function leaveRow(rec: StoredConnector, names: readonly string[], now: string): boolean {
  const gone = rec.agents.filter(n => names.includes(n));
  if (!gone.length) return false;
  rec.agents = rec.agents.filter(n => !names.includes(n));
  rec.left = { ...rec.left, ...Object.fromEntries(gone.map(n => [n, now])) };
  return true;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Bring the record up to what the tunnel shows now: every connected connector is recorded with what
 * it reported and the agents it holds, and `closed` (a connector that just disconnected) gets its
 * last-seen time and the agents its connection held. Those are written here because an agent attached
 * after the connection opened is in no earlier sync, and removing the connector ends the keys of the
 * agents on its row. An agent lives on one machine, so a name seen on one connector leaves the others.
 */
export function syncConnectors(ctx: RegistryContext, owner: string, closed?: { id: string; agents: readonly string[] }): Promise<void> {
  return mutate(ctx, owner, (reg) => {
    const now = new Date().toISOString();
    const live = liveConnectors(ctx, owner);
    let write = false;
    for (const d of live) {
      let rec = reg.connectors.find(c => c.id === d.id);
      if (!rec) {
        rec = { id: d.id, given_name: null, reported_name: d.name, first_seen: now, last_seen: now, run_modes: d.runModes, agents: [] };
        reg.connectors.push(rec);
      }
      const agents = [...new Set([...rec.agents, ...d.agents])].sort();
      const reported = d.name ?? rec.reported_name;
      const modes = d.runModes ?? rec.run_modes;
      // A connected connector is always written: its last-seen time is this moment.
      rec.agents = agents;
      for (const n of d.agents) if (rec.left && Object.hasOwn(rec.left, n)) delete rec.left[n];
      rec.reported_name = reported;
      rec.run_modes = modes;
      rec.features = d.features ?? rec.features ?? null;
      rec.last_seen = now;
      write = true;
      for (const other of reg.connectors) {
        if (other.id === d.id) continue;
        if (leaveRow(other, d.agents, now)) write = true;
      }
    }
    const rec = closed && reg.connectors.find(c => c.id === closed.id);
    if (closed && rec) {
      const liveElsewhere = new Set(live.filter(d => d.id !== closed.id).flatMap(d => d.agents));
      const held = closed.agents.filter(n => !liveElsewhere.has(n) && !rec.agents.includes(n));
      if (held.length) {
        rec.agents = [...rec.agents, ...held].sort();
        for (const other of reg.connectors) if (other !== rec) leaveRow(other, held, now);
        write = true;
      }
      if (!live.some(d => d.id === closed.id)) { rec.last_seen = now; write = true; }
    }
    return { write, result: undefined };
  });
}

/**
 * The owner's connectors, connected ones first, then by name. Live state is read from the tunnel,
 * so a connector that connected a moment ago is listed before the record has caught up.
 */
export async function listConnectors(ctx: RegistryContext, owner: string): Promise<ConnectorView[]> {
  const reg = await readRegistry(ctx, owner);
  const live = liveConnectors(ctx, owner);
  // The read scope's copy when a composite opened one (the overview, the Home's agents band).
  const agents = await loadOwnerAgents(ctx.storage, owner);
  const exists = new Set(agents.map(a => a.name));
  const byName = new Map(agents.map(a => [a.name, a]));
  const keyless = new Set(agents.filter(a => !a.enrolledAt && !a.publicKey).map(a => a.name));
  const anchorNames = new Set(agents.filter(a => isAnchor(a)).map(a => a.name));
  const now = new Date().toISOString();
  const liveNames = new Map<string, string>();
  for (const d of live) for (const n of d.agents) liveNames.set(n, d.id);

  const ids = [...new Set([...reg.connectors.map(c => c.id), ...live.map(d => d.id)])];
  const rows: ConnectorView[] = ids.map((id) => {
    const rec = reg.connectors.find(c => c.id === id);
    const d = live.find(x => x.id === id);
    const reported = d?.name ?? rec?.reported_name ?? null;
    const held = new Set([...(rec?.agents ?? []), ...(d?.agents ?? [])]);
    // An agent seen live on another connector has moved there; a deleted agent is no longer anybody's.
    const heldHere = [...held].filter(n => exists.has(n) && (liveNames.get(n) ?? id) === id).sort();
    const here = heldHere.filter(n => !anchorNames.has(n));
    const reports = Object.values(rec?.programs ?? {});
    return {
      id,
      name: rec?.given_name ?? reported,
      reported_name: reported,
      online: !!d,
      first_seen: rec?.first_seen ?? now,
      last_seen: d ? now : (rec?.last_seen ?? now),
      run_modes: d?.runModes ?? rec?.run_modes ?? null,
      features: d?.features ?? rec?.features ?? null,
      runs_crews: runsCrews(d?.features ?? rec?.features ?? null),
      agents: here,
      anchors: heldHere.filter(n => anchorNames.has(n)),
      signed_in_before: Object.entries({
        // Seen live on another connector and not yet taken off this row.
        ...Object.fromEntries((rec?.agents ?? []).filter(n => (liveNames.get(n) ?? id) !== id).map(n => [n, new Date().toISOString()])),
        ...rec?.left,
      }).filter(([n, since]) => {
        const a = byName.get(n);
        // A sign-in that ended after the agent left this computer is not on it any more.
        return !!a && a.identityVersion !== 2 && !heldHere.includes(n) && !(a.credentialsValidAfter && a.credentialsValidAfter > since);
      }).map(([n]) => n).sort(),
      waiting: Object.entries(reg.wanted).filter(([n, want]) => want === id && keyless.has(n)).map(([n]) => n).sort(),
      programs: rec?.programs ? programViewsOf(rec.programs, rec.program_asks, here) : null,
      programs_reported_at: reports.length ? reports.map(p => p.reported_at).sort().at(-1) ?? null : null,
    };
  });
  return rows.sort((x, y) => Number(y.online) - Number(x.online) || (x.name ?? x.id).localeCompare(y.name ?? y.id));
}

/**
 * The answer GET /v1/agents/v2/connectors and aimeat_connector_list give. `tunnel_enabled` says
 * whether this node takes connectors at all: with the forward tunnel off a connector's tunnel
 * upgrade is refused, no connector is ever listed, and the page must ask the operator instead of
 * showing the install commands. The running tunnel and the setting (connect_tunnel.enabled) both have
 * to be there: turning the setting off closes the tunnel at once, and turning it on starts one only at
 * the next start.
 */
export async function connectorListAnswer(ctx: RegistryContext, owner: string): Promise<{
  connectors: ConnectorView[]; online: number; tunnel_enabled: boolean;
}> {
  const connectors = await listConnectors(ctx, owner);
  return { connectors, online: connectors.filter(c => c.online).length, tunnel_enabled: nodeContext().tunnel !== null && !featureOff(ctx.config, 'connectTunnel') };
}

/**
 * One connector by its id, or by a name: the owner's name for it or the one it reported, compared
 * without case. Null when there is none; 'ambiguous' when a name fits more than one.
 */
export async function findConnector(ctx: RegistryContext, owner: string, idOrName: string): Promise<ConnectorView | null | 'ambiguous'> {
  const wanted = idOrName.trim();
  if (!wanted) return null;
  const rows = await listConnectors(ctx, owner);
  const byId = rows.find(c => c.id === wanted);
  if (byId) return byId;
  const lower = wanted.toLowerCase();
  const byName = rows.filter(c => c.name?.toLowerCase() === lower || c.reported_name?.toLowerCase() === lower);
  if (byName.length > 1) return 'ambiguous';
  return byName[0] ?? null;
}

/**
 * The owner names one of their connectors, addressed by its id or by its present name. Two
 * connectors with one name could not be told apart, so a name another one carries is refused.
 */
export async function renameConnector(
  ctx: RegistryContext, owner: string, idOrName: string, name: unknown,
): Promise<{ ok: true; connector: ConnectorView } | Fail> {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!clean || clean.length > INSTALL_NAME_MAX) {
    return fail(400, 'INVALID_INPUT', `A connector name is 1 to ${INSTALL_NAME_MAX} characters.`);
  }
  const hit = await findConnector(ctx, owner, idOrName);
  if (hit === 'ambiguous') return fail(409, 'AMBIGUOUS_CONNECTOR', 'More than one of your connectors has that name. Name it by its id.');
  if (!hit) return fail(404, 'NOT_FOUND', 'You have no such connector.');
  const id = hit.id;
  const rows = await listConnectors(ctx, owner);
  if (rows.some(c => c.id !== id && c.name?.toLowerCase() === clean.toLowerCase())) {
    return fail(409, 'NAME_TAKEN', `Another of your connectors is already called "${clean}".`);
  }
  await syncConnectors(ctx, owner);
  await mutate(ctx, owner, (reg) => {
    const rec = reg.connectors.find(c => c.id === id);
    if (!rec) return { write: false, result: undefined };
    rec.given_name = clean;
    return { write: true, result: undefined };
  });
  const after = (await listConnectors(ctx, owner)).find(c => c.id === id);
  if (!after) return fail(404, 'NOT_FOUND', 'You have no such connector.');
  logger.info('Connector renamed', { event: 'connector.renamed', owner, id });
  return { ok: true, connector: after };
}

/**
 * Delete one connector's row and, unless `keepOrders`, the orders that wait for it: an agent that was
 * waiting for this connector is then offered to whichever of the owner's connectors connects next. With
 * `keepOrders` it goes on waiting for the removed one until the owner moves it. Called by
 * services/agents/remove-computer.ts, which decides whether the connector may go and ends the
 * credentials of the agents on it before the row is deleted.
 */
export function forgetConnector(ctx: RegistryContext, owner: string, id: string, opts: { keepOrders: boolean }): Promise<void> {
  return mutate(ctx, owner, (reg) => {
    reg.connectors = reg.connectors.filter(c => c.id !== id);
    if (!opts.keepOrders) for (const [name, want] of Object.entries(reg.wanted)) if (want === id) delete reg.wanted[name];
    return { write: true, result: undefined };
  });
}

/** An agent is ordered to one connector: until it enrols, only that connector is offered it. */
export function setWanted(ctx: RegistryContext, owner: string, agentName: string, installId: string): Promise<void> {
  return mutate(ctx, owner, (reg) => {
    if (reg.wanted[agentName] === installId) return { write: false, result: undefined };
    reg.wanted[agentName] = installId;
    return { write: true, result: undefined };
  });
}

/** Take back an order, for an agent that was not made after all. */
export function clearWanted(ctx: RegistryContext, owner: string, agentName: string): Promise<void> {
  return mutate(ctx, owner, (reg) => {
    if (!(agentName in reg.wanted)) return { write: false, result: undefined };
    delete reg.wanted[agentName];
    return { write: true, result: undefined };
  });
}

/**
 * Take a removed agent out of the record: the connector it was ordered to, its place on every connector
 * and the programs reported for it (services/agent/internal/forget-agent-grants.ts). A new agent of the same name
 * was ordered to the removed one's computer. The owner's decision on a program stays: it is on the
 * program itself, whichever agent runs it.
 */
export function forgetPlacement(ctx: RegistryContext, owner: string, agentName: string): Promise<void> {
  return mutate(ctx, owner, (reg) => {
    let write = false;
    if (Object.hasOwn(reg.wanted, agentName)) { delete reg.wanted[agentName]; write = true; }
    for (const rec of reg.connectors) {
      if (rec.agents.includes(agentName)) { rec.agents = rec.agents.filter(n => n !== agentName); write = true; }
      if (rec.left && Object.hasOwn(rec.left, agentName)) { delete rec.left[agentName]; write = true; }
      if (rec.programs && Object.hasOwn(rec.programs, agentName)) { delete rec.programs[agentName]; write = true; }
    }
    return { write, result: undefined };
  });
}

/**
 * Agent name → the install id of the connector that holds it, or, for an agent with no key yet,
 * the one it was ordered to. Built from listConnectors(), so the agent list and the connector list
 * cannot name two connectors for one agent. An agent the node cannot place is absent.
 */
export async function agentInstalls(ctx: RegistryContext, owner: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of await listConnectors(ctx, owner)) {
    for (const n of c.waiting) out[n] = c.id;
    for (const n of c.agents) out[n] = c.id;
  }
  return out;
}

/** Agent name → the install id each waiting agent was ordered to. */
export async function wantedInstalls(ctx: RegistryContext, owner: string): Promise<Record<string, string>> {
  return (await readRegistry(ctx, owner)).wanted;
}

/** These agents enrolled on this connector: they live there now, and wait for nothing. */
export function recordPlacement(ctx: RegistryContext, owner: string, agentNames: readonly string[], installId: string | null): Promise<void> {
  return mutate(ctx, owner, (reg) => {
    let write = false;
    for (const name of agentNames) {
      if (name in reg.wanted) { delete reg.wanted[name]; write = true; }
    }
    if (installId) {
      const now = new Date().toISOString();
      let rec = reg.connectors.find(c => c.id === installId);
      if (!rec) {
        rec = { id: installId, given_name: null, reported_name: null, first_seen: now, last_seen: now, run_modes: null, agents: [] };
        reg.connectors.push(rec);
        write = true;
      }
      for (const other of reg.connectors) {
        if (other.id !== installId) { if (leaveRow(other, agentNames, now)) write = true; continue; }
        const kept = [...new Set([...other.agents, ...agentNames])].sort();
        if (!sameList(kept, other.agents)) { other.agents = kept; write = true; }
        for (const n of agentNames) if (other.left && Object.hasOwn(other.left, n)) { delete other.left[n]; write = true; }
      }
    }
    return { write, result: undefined };
  });
}

/**
 * The connected connector that holds this principal right now, by its install id: the machine an
 * agent runs on. Null when no addressable connector of the owner carries it.
 */
export function liveConnectorOf(owner: string, principal: string): string | null {
  return connectedDaemons(owner).find(d => !!d.installId && d.principals.includes(principal))?.installId ?? null;
}

/** The principals a connected connector holds right now: whom to tell that its programs changed. */
export function principalsOnConnector(owner: string, installId: string): string[] {
  return connectedDaemons(owner).find(d => d.installId === installId)?.principals ?? [];
}

/**
 * One change to one connector's stored row, in the owner's one-at-a-time queue. `change` answers
 * whether to write and what to return; a connector the owner does not have answers null.
 *
 * The record is synced with the live tunnel first only when it lacks the connector, or lacks `agent`
 * on it: an agent attached to a socket that was already open gives no socket event. A sync writes the
 * row of every live connector, so one before every change was a write even when nothing changed.
 * `change` reads whether a sync ran: then the record moved, also when `change` itself writes nothing.
 */
export async function mutateConnector<T>(
  ctx: RegistryContext, owner: string, installId: string,
  change: (rec: StoredConnector, synced: boolean) => { write: boolean; result: T },
  agent?: string,
): Promise<T | null> {
  let synced = false;
  const run = () => mutate<{ found: boolean; result: T | null }>(ctx, owner, (reg) => {
    const rec = reg.connectors.find(c => c.id === installId);
    if (!rec || (!synced && agent && !rec.agents.includes(agent))) return { write: false, result: { found: false, result: null } };
    const out = change(rec, synced);
    return { write: out.write, result: { found: true, result: out.result } };
  });
  const first = await run();
  if (first.found) return first.result;
  await syncConnectors(ctx, owner);
  synced = true;
  return (await run()).result;
}

const scheduled = new Map<string, ReturnType<typeof setTimeout>>();

function onOpened(ctx: RegistryContext, info: TunnelSocketOpened): void {
  // An ecosystem app's socket is not a connector that holds agent keys, and a connector with no
  // install id cannot be addressed.
  if (info.principal.startsWith('eco:') || !info.installId) return;
  if (info.nodeId !== ctx.config.nodeId) return;
  const key = `${info.nodeId}\n${info.owner}`;
  if (scheduled.has(key)) return;
  const timer = setTimeout(() => {
    scheduled.delete(key);
    runAsNode(ctx.config.nodeId, () => {
      void syncConnectors(ctx, info.owner)
        .then(() => emitChange('agents'))
        .catch(err => logger.warn('Connector registry: sync on connect failed', { event: 'connector.sync_failed', owner: info.owner, error: String(err) }));
    });
  }, SETTLE_MS);
  timer.unref?.();
  scheduled.set(key, timer);
}

function onClosed(ctx: RegistryContext, info: TunnelSocketClosed): void {
  const id = info.installId;
  if (info.principal.startsWith('eco:') || !id) return;
  if (info.nodeId !== ctx.config.nodeId) return;
  // A socket's close event arrives as no node, so this runs as this node, like the timer above.
  runAsNode(ctx.config.nodeId, () => {
    void syncConnectors(ctx, info.owner, { id, agents: agentNamesOf(ctx, info.owner, info.principals) })
      .then(() => emitChange('agents'))
      .catch(err => logger.warn('Connector registry: sync on disconnect failed', { event: 'connector.sync_failed', owner: info.owner, error: String(err) }));
  });
}

/** Record connectors as they connect and disconnect. Called once at start, after the tunnel manager exists. */
export function startConnectorRegistry(ctx: RegistryContext): () => void {
  const offOpen = onTunnelSocketOpened(info => onOpened(ctx, info));
  const offClose = onTunnelSocketClosed(info => onClosed(ctx, info));
  return () => {
    offOpen();
    offClose();
    for (const t of scheduled.values()) clearTimeout(t);
    scheduled.clear();
  };
}
