/**
 * @file presence.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Human (GHII) presence/availability tracker — the single source of
 *   truth for "is this person reachable right now". Holds three things in memory:
 *   (1) local online state derived from open portal SSE connections, (2) each
 *   owner's presence CONFIG (manual/auto, chosen status, visibility) cached from
 *   their `presence.config` memory key, and (3) a CACHE of remote owners' presence
 *   pushed to us by federation peers. Reads are ALWAYS local — a node renders
 *   presence straight from this structure, never fetching cross-node on demand.
 *
 *   Federation is CHANGE-DRIVEN, not polled: when a local owner's broadcastable
 *   status actually changes we mark it dirty; a flush loop (≤1/min) pushes the
 *   delta to active peers. An idle-but-online user therefore generates zero
 *   traffic. A peer receives a full snapshot once (on first flush after it goes
 *   active) and deltas thereafter; what a peer did not take is sent to it again. Only `visibility: 'everyone'` is federated —
 *   `contacts`/`nobody` never leave the home node (a remote `contacts` user reads
 *   as `unknown`). Stale remote entries are evicted when their source peer is no
 *   longer active, so a crashed home node's users drop network-wide without any
 *   per-user keepalive.
 * @structure
 *   - PresenceTracker class (module singleton `presence`)
 *   - markOnline/markOffline — called by the SSE transport on stream open/close
 *   - getConfig/setConfig — owner presence config (cached + persisted to memory)
 *   - getOwnStatus — the owner's own computed status (ignores visibility)
 *   - getVisible/getVisibleMany — viewer-scoped status for one/many targets
 *   - hiddenAgents (with presenceViewer) — the agents of a list whose last activity the viewer is not told
 *   - applyRemoteUpdates / getSnapshot — federation receive / snapshot
 *   - presenceSignString — canonical string signed/verified for peer pushes
 *   - init / flush — wire deps + start the throttled push loop
 * @usage import { presence } from './presence.js';
 * @version-history
 *   2026-12-28 — setConfig stores who sees the person only when the person said it, so a changed status
 *     no longer fixes the node's presence_default of that day (security review portion 87).
 *   2026-12-26 — A person who has not chosen is seen by whom AIMEAT_PRESENCE_DEFAULT says (consumer accounts phase 4).
 *   v1.0.0 — 2026-06-19 — Initial presence feature (local + federated, change-driven push).
 *   v1.1.0 — 2026-06-23 — Agent/app (GAII/GEAI) presence: a principal now reports its OWN liveness, not
 *     its owner's — a live connect-tunnel socket → available, recently-seen (lastSeen) → away, else
 *     offline (LOCAL principals only). Previously a GAII fell through to `unknown`.
 *   v1.2.0 — 2026-06-28 — Node-run system agents (Secretary/specialist) report liveness from their OWN
 *     usability via systemAgentLiveness (available/away/offline) instead of falling through to 'offline':
 *     they never open a tunnel or refresh lastSeen, so presence now reads their configured state.
 *   v1.3.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.4.0 — 2026-10-06 — A presence push names the peer it is for (audienceProof; secaudit 2026-10 follow-up, A7).
 *   v1.5.0 — 2026-10-25 — secaudit2026oct22: applyRemoteUpdates keeps an update only for a person homed
 *     on the pushing peer and only with a defined status; the others are ignored and logged once.
 *   2026-12-27 — A closed account and its agents read `unknown`, as an address nobody has, and peers are told
 *     `unknown` (consumer accounts phase 5).
 *   2026-12-26 — A local address whose account does not exist reads `unknown`, as one whose owner hides
 *     their presence: `offline` for the one and `unknown` for the other told them apart.
 *   2026-12-26 — setConfig changes the stored choice on its version, and the cache never goes back to an
 *     older one; a change that a peer did not answer 2xx for is sent to it again on the next round, and a
 *     withdrawn presence carries no time (security review portion 62, F-b103e8a03b and F-058a3fb423).
 *   2026-12-26 — With visibility.hide_unlisted_agents, an unlisted agent hidden from the viewer looks as an
 *     address nobody has (known/agent.ts).
 *   2026-12-25 — An agent's presence follows its owner's choice: getVisible answers it as it answers the
 *     owner's own, and hiddenAgents says which agents a list shows without a last_seen (Jouni, 2026-12-25).
 *   2026-12-23 — applyRemoteUpdates keeps at most REMOTE_MAX people of one peer, reads at most that many
 *     entries of one push, takes no overlong id and keeps only a time as `since` (security review portion 47).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { updateMemoryRecord } from '../record-cas.js';
import { sign } from '../../auth/keypair.js';
import { audienceProof } from '../signed-node-request.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { agentAddressHidden } from '../known/agent.js';
import { emitChange } from '../event-bus.js';
import { localAccountName, ownerGhiiOf, parseGaiiLoose, resolveIdentity } from '../../utils/gaii.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { nodeContext } from '../node/context.js';
import { logger } from '../../utils/logger.js';
import { ownerWithheld } from '../../storage/withheld.js';

export type RawStatus = 'available' | 'busy' | 'away' | 'offline';
export type VisibleStatus = RawStatus | 'unknown';
export type ManualStatus = 'available' | 'busy' | 'away' | 'invisible';
export type PresenceMode = 'auto' | 'manual';
export type Visibility = 'everyone' | 'contacts' | 'nobody';

export interface PresenceConfig {
  mode: PresenceMode;
  status: ManualStatus;
  visibility: Visibility;
}

export interface PresenceView {
  ghii: string;
  status: VisibleStatus;
  since: string | null;
}

/** Memory key under the owner's GHII namespace that stores their presence config. */
export const PRESENCE_CONFIG_KEY = 'presence.config';

/** The choice of a person who has made none, on a node whose visibility.presence_default is untouched. */
export const DEFAULT_PRESENCE_CONFIG: PresenceConfig = {
  mode: 'auto',
  status: 'available',
  visibility: 'everyone',
};

const MODES = new Set<PresenceMode>(['auto', 'manual']);
const MANUAL_STATUSES = new Set<ManualStatus>(['available', 'busy', 'away', 'invisible']);
const VISIBILITIES = new Set<Visibility>(['everyone', 'contacts', 'nobody']);
/** The statuses a peer's push may carry: the four raw ones, and 'unknown' to withdraw an entry. */
const REMOTE_STATUSES = new Set<VisibleStatus>(['available', 'busy', 'away', 'offline', 'unknown']);

/** The most entries read from one peer's push, and the most people of one peer kept. */
export const REMOTE_MAX = 10_000;
/** The longest identity taken from a peer: a node id of 100 characters, a name and an agent name fit. */
const REMOTE_ID_MAX = 320;

const CONFIG_CACHE_TTL_MS = 30_000;
const FLUSH_INTERVAL_MS = 60_000; // "at most once a minute" per the federation design
const AGENT_RECENT_MS = 5 * 60_000;     // no live socket but seen within this → 'away' (amber)
const AGENT_SEEN_CACHE_TTL_MS = 15_000; // cache an agent's lastSeen briefly (avoid per-refresh DB hits)
const CHOICE_READ_CHUNK = 500;          // accounts per read of the presence choices

/** The viewer hiddenAgents compares with: the caller's own identity, or null for a caller who is not
 *  signed in (the shared anonymous identity included). */
export function presenceViewer(auth: Parameters<typeof resolveIdentity>[0] | null | undefined, nodeId: string): string | null {
  return auth && !isAnonymousPrincipal(auth) ? resolveIdentity(auth, nodeId) : null;
}

/** Canonical string that a node signs (and a receiver verifies) for a presence push. */
export function presenceSignString(fromNodeId: string, timestamp: string, updates: PresenceUpdate[]): string {
  return `${fromNodeId}|${timestamp}|${JSON.stringify(updates)}`;
}

export interface PresenceUpdate {
  ghii: string;
  status: VisibleStatus;
  since: string | null;
}

interface RemoteEntry {
  status: VisibleStatus;
  since: string | null;
  node: string;
  receivedAt: number;
}

/** A choice kept for CONFIG_CACHE_TTL_MS, with the time and version of the record it was read from. */
interface ConfigEntry { cfg: PresenceConfig; exp: number; at: string; version: number }
type ChoiceRecord = Pick<MemoryRecord, 'value' | 'version' | 'updatedAt'>;

/** Coerce an arbitrary stored value into a valid PresenceConfig (per-field fallback to `unset`). */
export function normalizeConfig(value: unknown, unset: PresenceConfig = DEFAULT_PRESENCE_CONFIG): PresenceConfig {
  const v = (value && typeof value === 'object') ? value as Record<string, unknown> : {};
  return {
    mode: MODES.has(v.mode as PresenceMode) ? v.mode as PresenceMode : unset.mode,
    status: MANUAL_STATUSES.has(v.status as ManualStatus) ? v.status as ManualStatus : unset.status,
    visibility: VISIBILITIES.has(v.visibility as Visibility) ? v.visibility as Visibility : unset.visibility,
  };
}

/**
 * What a change stores. Who sees the person is stored only when they said it, now or before: a record
 * without it follows visibility.presence_default, which the reads fill in.
 */
function chosenConfig(stored: unknown, partial: Partial<PresenceConfig>): Omit<PresenceConfig, 'visibility'> & { visibility?: Visibility } {
  const before = (stored && typeof stored === 'object' ? stored : {}) as Partial<PresenceConfig>;
  const { mode, status } = normalizeConfig({ ...before, ...partial });
  const visibility = [partial.visibility, before.visibility].find(v => v !== undefined && VISIBILITIES.has(v));
  return { mode, status, ...(visibility ? { visibility } : {}) };
}

export class PresenceTracker {
  private config: AimeatConfig | null = null;
  private storage: Storage | null = null;
  private peers: Map<string, PeerInfo> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  // ── Local state ──
  private onlineCount = new Map<string, number>();   // ghii → # of open SSE streams
  private localRaw = new Map<string, RawStatus>();   // ghii → last computed raw status
  private localSince = new Map<string, string>();    // ghii → ISO time current raw status was entered
  private lastBroadcast = new Map<string, VisibleStatus>(); // ghii → last status pushed to peers
  private dirty = new Set<string>();                 // local ghiis with a pending delta
  private configCache = new Map<string, ConfigEntry>();
  private accountCache = new Map<string, number>();  // ghii of an account that exists → when to ask again
  private agentSeenCache = new Map<string, { lastSeen: string | null; exp: number }>(); // agent GAII → lastSeen

  // ── Remote (federated) cache ──
  private remote = new Map<string, RemoteEntry>();   // full ghii (owner@remoteNode) → entry
  private snapshottedPeers = new Set<string>();      // peer nodeIds we've sent a full snapshot to
  /** peer nodeId → the local ghiis whose state that peer has not answered 2xx for since it changed. Kept
   *  while the peer is listed, out of reach or not, so at most one entry per account and peer. */
  private unsent = new Map<string, Set<string>>();
  private flushing = false;

  /** Wire runtime deps and start the throttled flush loop. Idempotent. */
  init(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    this.config = config;
    this.storage = storage;
    this.peers = peers;
    if (!this.flushTimer) {
      this.flushTimer = setInterval(() => {
        this.flush().catch(err => logger.warn('Presence flush failed', { error: (err as Error).message }));
      }, FLUSH_INTERVAL_MS);
    }
  }

  stop(): void {
    if (this.flushTimer) { clearInterval(this.flushTimer); this.flushTimer = null; }
  }

  // ── Online tracking (called by the SSE transport) ──

  markOnline(ghii: string): void {
    if (!this.isLocalGhii(ghii)) return;
    this.onlineCount.set(ghii, (this.onlineCount.get(ghii) ?? 0) + 1);
    void this.recompute(ghii);
  }

  markOffline(ghii: string): void {
    if (!this.isLocalGhii(ghii)) return;
    const next = (this.onlineCount.get(ghii) ?? 0) - 1;
    if (next <= 0) this.onlineCount.delete(ghii);
    else this.onlineCount.set(ghii, next);
    void this.recompute(ghii);
  }

  private isOnline(ghii: string): boolean {
    return (this.onlineCount.get(ghii) ?? 0) > 0;
  }

  /** Only bare GHIIs (owner@node) hosted on THIS node are tracked for online state. */
  private isLocalGhii(ghii: string): boolean {
    if (ghii.includes('#')) return false; // GAII/chat-instance, not a human owner
    const { node } = parseGaiiLoose(ghii);
    return !!this.config && node === this.config.nodeId;
  }

  // ── Config ──

  /** The choice of a person who has made none: who sees them is the node's visibility.presence_default. */
  private unset(): PresenceConfig {
    return { ...DEFAULT_PRESENCE_CONFIG, visibility: this.config?.presenceDefault ?? DEFAULT_PRESENCE_CONFIG.visibility };
  }

  async getConfig(ghii: string): Promise<PresenceConfig> {
    const cached = this.configCache.get(ghii);
    if (cached && cached.exp > Date.now()) return cached.cfg;
    let rec: ChoiceRecord | null = null;
    if (this.storage) {
      try {
        rec = await this.storage.getMemory(ghii, PRESENCE_CONFIG_KEY);
      } catch (err) {
        // Not cached: choicesOf reads the same cache, and a default there would show a hidden agent.
        logger.warn('getConfig: defaults stand', { error: String(err) });
        return this.unset();
      }
    }
    return this.keepChoice(ghii, rec);
  }

  /**
   * Put a choice read from the store, or just written, in the cache, and answer the one that holds. A
   * read may end after a change that was stored while it ran, so an older record never replaces a newer
   * one that the cache still has. No record is the default choice.
   */
  private keepChoice(ghii: string, rec: ChoiceRecord | null): PresenceConfig {
    const now = Date.now();
    const at = rec?.updatedAt ?? '';
    const version = rec?.version ?? 0;
    const held = this.configCache.get(ghii);
    if (held && held.exp > now && (held.at > at || (held.at === at && held.version > version))) return held.cfg;
    const cfg = rec ? normalizeConfig(rec.value, this.unset()) : this.unset();
    this.configCache.set(ghii, { cfg, exp: now + CONFIG_CACHE_TTL_MS, at, version });
    return cfg;
  }

  /**
   * Merge a partial config into the STORED one, never into the cached copy, and recompute broadcast
   * state. Two changes at the same moment, in one process or two, both stay (updateMemoryRecord).
   */
  async setConfig(ghii: string, partial: Partial<PresenceConfig>): Promise<PresenceConfig> {
    if (!this.storage) return normalizeConfig({ ...this.unset(), ...partial });
    const written = await updateMemoryRecord(this.storage, ghii, PRESENCE_CONFIG_KEY, rec => ({
      value: chosenConfig(rec?.value, partial),
      visibility: 'private', tags: ['presence', 'settings'], ttlHours: null,
    }));
    this.keepChoice(ghii, written);
    await this.recompute(ghii);
    return normalizeConfig(written?.value, this.unset());
  }

  // ── Status computation ──

  private rawStatus(cfg: PresenceConfig, online: boolean): RawStatus {
    if (cfg.status === 'invisible') return 'offline';        // appear offline to everyone
    if (cfg.mode === 'manual') return cfg.status;            // available | busy | away
    return online ? 'available' : 'offline';                // auto
  }

  /** Recompute a local owner's status; mark dirty if the broadcastable value changed. */
  private async recompute(ghii: string): Promise<void> {
    if (!this.isLocalGhii(ghii)) return;
    const cfg = await this.getConfig(ghii);
    const raw = this.rawStatus(cfg, this.isOnline(ghii));
    if (raw !== this.localRaw.get(ghii)) {
      this.localRaw.set(ghii, raw);
      this.localSince.set(ghii, new Date().toISOString());
    }
    // Only `everyone` is federated; anything else broadcasts as `unknown` (tombstone).
    const broadcast: VisibleStatus = cfg.visibility === 'everyone' && !ownerWithheld(ghii) ? raw : 'unknown';
    if (broadcast !== this.lastBroadcast.get(ghii)) {
      this.lastBroadcast.set(ghii, broadcast);
      this.dirty.add(ghii);
      emitChange('presence');
    }
  }

  /** The owner's own status (visibility never hides it from themselves). */
  async getOwnStatus(ghii: string): Promise<PresenceView> {
    const cfg = await this.getConfig(ghii);
    const raw = this.rawStatus(cfg, this.isOnline(ghii));
    return { ghii, status: raw, since: this.localSince.get(ghii) ?? null };
  }

  /** Viewer-scoped status of a single target. */
  async getVisible(viewerGhii: string, targetGhii: string): Promise<PresenceView> {
    if (viewerGhii === targetGhii) return this.getOwnStatus(targetGhii);
    if (ownerWithheld(targetGhii) || !(await this.accountStands(targetGhii))) return { ghii: targetGhii, status: 'unknown', since: null };

    // An agent/app principal (GAII/GEAI, has '#') reports its OWN liveness, not its owner's: a connected
    // tunnel socket → available; recently seen → away; else offline. Only LOCAL principals are knowable.
    // Who is told it is its owner's choice, as for the owner themselves.
    if (targetGhii.includes('#')) {
      const owner = ownerGhiiOf(targetGhii);
      if (ownerGhiiOf(viewerGhii) !== owner && this.isLocalGhii(owner)) {
        const cfg = (await this.choicesOf([owner])).get(owner);
        if (!cfg || !(await this.choiceAdmits(viewerGhii, owner, cfg))) return { ghii: targetGhii, status: 'unknown', since: null };
        if (cfg.status === 'invisible') return { ghii: targetGhii, status: 'offline', since: null };
      }
      // An unlisted agent hidden from this viewer looks as an address nobody has (known/agent.ts).
      if (this.config && this.storage && await agentAddressHidden(this.storage, this.config, targetGhii, { principal: viewerGhii })) {
        return { ghii: targetGhii, status: 'offline', since: null };
      }
      return this.getAgentStatus(targetGhii);
    }

    if (this.isLocalGhii(targetGhii)) {
      const cfg = await this.getConfig(targetGhii);
      if (!(await this.choiceAdmits(viewerGhii, targetGhii, cfg))) return { ghii: targetGhii, status: 'unknown', since: null };
      return { ghii: targetGhii, status: this.rawStatus(cfg, this.isOnline(targetGhii)), since: this.localSince.get(targetGhii) ?? null };
    }

    // Remote target — read straight from the federated cache.
    const r = this.remote.get(targetGhii);
    if (!r || !this.isPeerActive(r.node)) return { ghii: targetGhii, status: 'unknown', since: null };
    return { ghii: targetGhii, status: r.status, since: r.since };
  }

  async getVisibleMany(viewerGhii: string, targets: string[]): Promise<PresenceView[]> {
    return Promise.all(targets.map(t => this.getVisible(viewerGhii, t)));
  }

  /**
   * Of `gaiis`, the agents whose last activity `viewer` is not told: their owner chose who sees their
   * presence, and the viewer is not among them, or the owner chose to look offline. A surface that
   * shows an agent's last_seen or its online state asks this first. `viewer` is the caller's identity
   * (presenceViewer), null for a caller who is not signed in. The owner and the owner's own agents are
   * told everything; an owner who never chose is seen by everyone.
   */
  async hiddenAgents(viewer: string | null, gaiis: readonly string[]): Promise<Set<string>> {
    const own = viewer ? ownerGhiiOf(viewer) : null;
    const owners = [...new Set(gaiis.map(ownerGhiiOf))].filter(o => o !== own && this.isLocalGhii(o));
    const choices = await this.choicesOf(owners);
    const hiding = new Set<string>();
    await Promise.all(owners.map(async (owner) => {
      const cfg = choices.get(owner);
      if (!cfg || cfg.status === 'invisible' || !(await this.choiceAdmits(viewer, owner, cfg))) hiding.add(owner);
    }));
    return new Set(gaiis.filter(g => hiding.has(ownerGhiiOf(g))));
  }

  /**
   * False for an address of this node that no account has: neither the identity record nor the owner record
   * is there. An agent the node keeps stands without either. Only a yes is cached, so a new account shows at once.
   */
  private async accountStands(target: string): Promise<boolean> {
    const ghii = ownerGhiiOf(target);
    if (!this.storage || !this.isLocalGhii(ghii) || (this.accountCache.get(ghii) ?? 0) > Date.now()) return true;
    try {
      if (!(await this.storage.getGHII(ghii)) && !(await this.storage.getOwner(localAccountName(ghii)))) return target.includes('#') && !!(await this.storage.getAgent(target));
    } catch (err) {
      logger.warn('presence: the account could not be read; its presence is shown as before', { error: String(err) });
      return true;
    }
    this.accountCache.set(ghii, Date.now() + CONFIG_CACHE_TTL_MS);
    return true;
  }

  /** Whether the choice of a local account (`owner`) lets `viewer` see its presence. */
  private async choiceAdmits(viewer: string | null, owner: string, cfg: PresenceConfig): Promise<boolean> {
    if (cfg.visibility === 'everyone') return true;
    if (cfg.visibility === 'nobody') return false;
    // contacts — visible only to owners the target has a conversation with
    return viewer !== null && this.isContact(owner, viewer);
  }

  /** The presence choices of many local accounts, in one read for those the cache does not hold. An
   *  account whose choice could not be read has no entry, and its agents are not shown. */
  private async choicesOf(owners: readonly string[]): Promise<Map<string, PresenceConfig>> {
    const out = new Map<string, PresenceConfig>();
    const now = Date.now();
    const missing: string[] = [];
    for (const owner of owners) {
      const cached = this.configCache.get(owner);
      if (cached && cached.exp > now) out.set(owner, cached.cfg);
      else missing.push(owner);
    }
    for (let i = 0; i < missing.length; i += CHOICE_READ_CHUNK) {
      const chunk = missing.slice(i, i + CHOICE_READ_CHUNK);
      try {
        // An archived choice still holds, as the getMemory of getConfig reads it.
        const rows = this.storage ? await this.storage.listMemoryForOwners(chunk, { prefix: PRESENCE_CONFIG_KEY, archived: 'include' }) : [];
        const stored = new Map(rows.filter(r => r.key === PRESENCE_CONFIG_KEY).map(r => [r.ownerGaii, r]));
        // A choice saved while this read ran is the newer one, and keepChoice answers it.
        for (const owner of chunk) out.set(owner, this.keepChoice(owner, stored.get(owner) ?? null));
      } catch (err) { logger.warn('presence: the choices could not be read; those agents are shown without a time', { owners: chunk.length, error: String(err) }); }
    }
    return out;
  }

  /** Liveness of an agent/app principal (GAII/GEAI). LOCAL only — a remote node owns its principals'
   *  state, so a remote GAII is `unknown` (presence reads are always local). */
  private async getAgentStatus(gaii: string): Promise<PresenceView> {
    const { node } = parseGaiiLoose(gaii);
    if (!this.config || node !== this.config.nodeId) return { ghii: gaii, status: 'unknown', since: null };

    // A live tunnel socket is the strongest "running right now" signal (in-memory, no DB).
    if (nodeContext().tunnel?.isConnected(gaii)) return { ghii: gaii, status: 'available', since: null };

    // No socket: recently-seen (last heartbeat/activity) → away; otherwise offline.
    const lastSeen = await this.getAgentLastSeen(gaii);
    if (lastSeen && Date.now() - new Date(lastSeen).getTime() < AGENT_RECENT_MS) {
      return { ghii: gaii, status: 'away', since: lastSeen };
    }
    return { ghii: gaii, status: 'offline', since: lastSeen };
  }

  private async getAgentLastSeen(gaii: string): Promise<string | null> {
    const cached = this.agentSeenCache.get(gaii);
    if (cached && cached.exp > Date.now()) return cached.lastSeen;
    let lastSeen: string | null = null;
    if (this.storage) {
      try { lastSeen = (await this.storage.getAgent(gaii))?.lastSeen ?? null; } catch (err) { logger.warn('getVisibleMany: none', { error: String(err) }); }
    }
    this.agentSeenCache.set(gaii, { lastSeen, exp: Date.now() + AGENT_SEEN_CACHE_TTL_MS });
    return lastSeen;
  }

  private async isContact(targetGhii: string, viewerGhii: string): Promise<boolean> {
    if (!this.storage) return false;
    try {
      const convs = await this.storage.listConversations(targetGhii);
      return convs.some(c => c.peerGhii === viewerGhii);
    } catch (err) {
      logger.warn('presence: suppressed failure, continuing', { error: String(err) });
      return false;
    }
  }

  private isPeerActive(nodeId: string): boolean {
    const peer = this.peers?.get(nodeId) ?? [...(this.peers?.values() ?? [])].find(p => p.nodeId === nodeId);
    return !!peer && peer.status === 'active';
  }

  // ── Federation: receive ──

  /**
   * Apply a batch of presence updates pushed by a peer node. Answers how many it took and how many it
   * left out for size: past REMOTE_MAX entries in one push or people of one peer, or an id over
   * REMOTE_ID_MAX. What is left out reads as "unknown" here; the rest of the push stands.
   */
  applyRemoteUpdates(fromNode: string, updates: PresenceUpdate[]): { applied: number; leftOut: number } {
    if (!Array.isArray(updates)) return { applied: 0, leftOut: 0 };
    let changed = false;
    let dropped = 0;
    let applied = 0;
    let leftOut = Math.max(0, updates.length - REMOTE_MAX);
    let held = 0;
    for (const e of this.remote.values()) if (e.node === fromNode) held++;
    for (const u of updates.slice(0, REMOTE_MAX)) {
      if (!u || typeof u.ghii !== 'string') continue;
      if (u.ghii.length > REMOTE_ID_MAX) { leftOut++; continue; }
      // Never accept a remote claim about a local owner.
      if (this.isLocalGhii(u.ghii)) continue;
      // A peer reports its own people only, with one of the defined statuses (secaudit2026oct22).
      // getSnapshot and buildDelta on the sending node push only that node's owners, so an update
      // naming a person of a third node, or another status word, is not from an honest peer.
      if (parseGaiiLoose(u.ghii).node !== fromNode || !REMOTE_STATUSES.has(u.status)) { dropped += 1; continue; }
      if (u.status === 'unknown') {
        if (this.remote.delete(u.ghii)) { changed = true; held--; }
      } else {
        if (!this.remote.has(u.ghii)) {
          if (held >= REMOTE_MAX) { leftOut++; continue; }
          held++;
        }
        // An ISO time, or no time: the text goes to every viewer's page.
        const since = typeof u.since === 'string' && u.since.length <= 40 && Number.isFinite(Date.parse(u.since)) ? u.since : null;
        this.remote.set(u.ghii, { status: u.status, since, node: fromNode, receivedAt: Date.now() });
        changed = true;
      }
      applied++;
    }
    if (leftOut > 0) logger.warn('Presence push: entries past the size this node keeps of one peer were left out', { fromNode, applied, leftOut });
    if (dropped > 0) logger.warn('Presence push: updates for people of another node, or with an undefined status, were ignored', { fromNode, dropped });
    if (changed) emitChange('presence');
    return { applied, leftOut };
  }

  // ── Federation: push ──

  /** Full snapshot of currently-broadcastable local owners (sent once per peer). */
  getSnapshot(): PresenceUpdate[] {
    const out: PresenceUpdate[] = [];
    for (const [ghii, status] of this.lastBroadcast) {
      if (status === 'unknown') continue;
      out.push({ ghii, status, since: this.localSince.get(ghii) ?? null });
    }
    return out;
  }

  /** What a peer is told of these accounts now. One whose presence peers are not told has no time either. */
  private stateOf(ghiis: Iterable<string>): PresenceUpdate[] {
    return [...ghiis].map(ghii => {
      const status = this.lastBroadcast.get(ghii) ?? 'unknown';
      return { ghii, status, since: status === 'unknown' ? null : this.localSince.get(ghii) ?? null };
    });
  }

  /** Throttled push loop: snapshot new peers, push deltas to all active peers, evict stale remotes. A
   *  round that is due while one still runs is left out: what changed waits for the round after it. */
  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try { await this.flushRound(); } finally { this.flushing = false; }
  }

  private async flushRound(): Promise<void> {
    if (!this.config || !this.storage || !this.peers) return;

    const activePeers = [...this.peers.values()].filter(
      p => p.status === 'active' && p.peerMode !== 'private',
    );
    const activeIds = new Set(activePeers.map(p => p.nodeId));

    // Forget peers that went away so a re-peer triggers a fresh snapshot.
    for (const id of [...this.snapshottedPeers]) {
      if (!activeIds.has(id)) this.snapshottedPeers.delete(id);
    }

    // Every change since the last round is owed to each listed peer until that peer has taken it. A peer
    // out of reach keeps its list: it may still show what it heard before, and a snapshot does not name
    // the people whose presence is no longer told.
    const listed = new Set([...this.peers.values()].map(p => p.nodeId));
    for (const id of [...this.unsent.keys()]) if (!listed.has(id)) this.unsent.delete(id);
    for (const id of activeIds) if (!this.unsent.has(id)) this.unsent.set(id, new Set());
    for (const owed of this.unsent.values()) for (const ghii of this.dirty) owed.add(ghii);
    this.dirty.clear();

    // Evict cached remotes whose source peer is no longer active.
    for (const [ghii, entry] of [...this.remote]) {
      if (!activeIds.has(entry.node)) this.remote.delete(ghii);
    }

    // Memory audit 2026-08-17: these maps used to keep one entry per owner who had EVER
    // opened a stream. An owner who is offline, at the default raw status, with no pending
    // delta, is indistinguishable from one we never saw — drop the state and let a future
    // connect rebuild it. Entries an active peer has not taken wait for their delta to go out first;
    // one owed only to a peer out of reach goes, and that peer is told "unknown" when it is back.
    const waiting = [...activeIds].map(id => this.unsent.get(id)!);
    for (const [ghii, raw] of [...this.localRaw]) {
      if (raw === 'offline' && !this.isOnline(ghii) && !waiting.some(owed => owed.has(ghii))) {
        this.localRaw.delete(ghii);
        this.localSince.delete(ghii);
        this.lastBroadcast.delete(ghii);
      }
    }
    const nowMs = Date.now();
    for (const [k, v] of [...this.configCache]) {
      if (v.exp <= nowMs) this.configCache.delete(k);
    }
    for (const [k, v] of [...this.agentSeenCache]) {
      if (v.exp <= nowMs) this.agentSeenCache.delete(k);
    }

    if (activePeers.length === 0) return;

    const nodeKey = await this.storage.getNodeKey();
    for (const peer of activePeers) {
      const owed = this.unsent.get(peer.nodeId)!;
      // A new peer is owed the snapshot. A push that got no answer may have arrived, so what it named
      // stays owed too.
      if (!this.snapshottedPeers.has(peer.nodeId)) for (const u of this.getSnapshot()) owed.add(u.ghii);
      const sent = [...owed];
      // The state of now, not of the first try. A change made while the push runs is in `dirty`.
      if (sent.length > 0 && !(await this.pushToPeer(peer, this.stateOf(sent), nodeKey?.privateKey))) continue;
      for (const ghii of sent) owed.delete(ghii);
      this.snapshottedPeers.add(peer.nodeId);
    }
  }

  private async pushToPeer(peer: PeerInfo, updates: PresenceUpdate[], privateKey?: string): Promise<boolean> {
    if (!this.config) return false;
    try {
      const check = await validateOutboundUrl(peer.url);
      if (!check.valid) return false;
      const timestamp = new Date().toISOString();
      const signed = presenceSignString(this.config.nodeId, timestamp, updates);
      const signature = privateKey ? await sign(privateKey, signed) : undefined;
      // The node it is for, with a second signature a peer on an older version ignores (A7).
      const audience = privateKey ? await audienceProof(privateKey, signed, peer.nodeId) : {};
      const resp = await peerFetch(`${peer.url}/v1/federation/presence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from_node_id: this.config.nodeId, timestamp, updates, signature, ...audience }),
      }, { timeoutMs: this.config.federationTimeoutMs ?? 5_000 });
      if (!resp.ok) throw new Error(resp.message);
      return resp.status >= 200 && resp.status < 300;
    } catch (err) {
      logger.warn('presence: suppressed failure, continuing', { error: String(err) });
      return false; // peer health is tracked by the federation heartbeat, not here
    }
  }
}

/** Module singleton — imported by the SSE transport, presence routes, and federation. */
export const presence = new PresenceTracker();
