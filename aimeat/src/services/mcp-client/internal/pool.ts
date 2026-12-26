/**
 * @file pool.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One live MCP client per remote server, reused across calls and closed when it goes
 *   idle.
 *
 *   WHY POOLED. Connecting costs a full MCP handshake — initialize, initialized, and an SSE stream
 *   opened and held. Paying that per tool call would make every proxied call two round trips slower
 *   than it needs to be, and would open and abandon a stream each time.
 *
 *   WHY SWEPT. A live client holds a socket and an open SSE stream against somebody else's server.
 *   This node already learned the other half of this lesson on its own MCP surface, where a session
 *   held a whole McpServer with hundreds of Zod graphs and production sat at about 1 GB of heap
 *   after four hours until an idle sweeper was added. The same shape, pointing the other way.
 *
 *   THE KEY IS (serverId, identity), NOT serverId. Under `per-user-oauth` two people reach the same
 *   server with two different tokens, and a pool keyed on the server alone would hand the second
 *   person the first person's session. That is not a performance bug; it is the whole ownership
 *   model failing quietly.
 *
 *   CLOSE, NEVER EXIT. Measured 2026-09-16: calling process.exit under a live SSE stream aborts on
 *   Windows with a libuv assertion, while ten open/list/close cycles run clean in 88 ms. Shutdown
 *   closes every entry and waits.
 * @structure McpClientPool — acquire · invalidate · eraOf · closeAll · size
 * @usage const client = await pool.acquire(server, credential, identity);
 * @version-history
 *   v1.4.0 — 2026-11-02 — invalidate takes an identity, so one person's sign-in on a shared server
 *     drops that person's client only.
 *   v1.3.1 — 2026-10-21 — A failed version probe (SDK EraNegotiationFailed) is answered with one
 *     more connect on the 2025 handshake, instead of failing the call: a single reset socket during
 *     the probe made the server unreachable at once (incident mcp-client-invoke, 2026-10-21).
 *   v1.3.0 — 2026-10-20 — A Streamable HTTP server (kind http or aimeat) is connected with version
 *     negotiation: 2026-07-28 when it serves it, the 2025 handshake when not; the era it answered is
 *     kept per server and identity for an hour, so a reconnect skips the probe. stdio and SSE keep
 *     the 2025 handshake (SDK v2 migration step 9).
 *   2026-10-20 — The MCP client is the SDK v2 client package (@modelcontextprotocol/client), with the 2025 handshake it keeps by default (SDK v2 migration step 4a).
 *   v1.2.0 — 2026-10-09 — The transport's sealed env and headers are opened at the connect and
 *     nowhere else (transport-secrets.ts; secrets audit 2026-10-09, chapter 2).
 *   v1.1.0 — 2026-09-17 — The node id reaches the transport, for the loop-brake header.
 *   v1.0.0 — 2026-09-16 — Phase 1 of the MCP proxy.
 */
import { Client, SdkError, SdkErrorCode, type PriorDiscovery } from '@modelcontextprotocol/client';
import type { McpServerRecord, McpServerCredential } from '../../../models/mcp-server-schemas.js';
import type { AimeatConfig } from '../../../config.js';
import { buildTransport, MCP_CONNECT_TIMEOUT_MS } from '../transport.js';
import { openTransportSecrets } from '../transport-secrets.js';
import { logger } from '../../../utils/logger.js';

/** How long a client may sit unused before the sweeper closes it. */
const IDLE_MS = 5 * 60_000;
/** How often the sweeper looks. */
const SWEEP_MS = 30_000;
/** How long the era a server answered is trusted before the next connect asks again. */
const PRIOR_TTL_MS = 60 * 60_000;
/** The transports that negotiate the MCP revision: Streamable HTTP, to any server or to a peer node. */
const NEGOTIATING_KINDS = new Set<McpServerRecord['transport']['kind']>(['http', 'aimeat']);

/**
 * Whether a connect failed in the version probe itself (the SDK's EraNegotiationFailed: the probe
 * request died on the network, or the server answered it with nothing usable), rather than on a
 * refused credential, a timeout or the server's own refusal, which keep their own errors.
 */
function isProbeFailure(err: unknown): boolean {
  return err instanceof SdkError && err.code === SdkErrorCode.EraNegotiationFailed;
}

interface Entry {
  client: Client;
  lastUsed: number;
  /** Held so a second caller arriving mid-handshake waits rather than opening a second client. */
  connecting: Promise<Client> | null;
}

export class McpClientPool {
  private readonly entries = new Map<string, Entry>();
  private readonly priors = new Map<string, { at: number; prior: PriorDiscovery }>();
  private sweeper: NodeJS.Timeout | null = null;

  /**
   * `identity` is whose credential this client is holding: an owner's GHII under `per-user-oauth`,
   * or the fixed string `node` when everyone spends the same stored credential. It is part of the
   * key, never merely recorded — see the file header.
   */
  private key(serverId: string, identity: string): string {
    return `${serverId}::${identity}`;
  }

  async acquire(
    server: McpServerRecord,
    credential: McpServerCredential | null,
    identity: string,
    /**
     * Only a `stdio` record reads this, and it decides whether a PROCESS starts. Optional so the
     * http and sse paths are unchanged, and a missing one is a refusal rather than a default: an
     * unanswered question about running a program is a no.
     */
    config?: Pick<AimeatConfig, 'mcpStdioEnabled' | 'mcpStdioAllowedCommands' | 'nodeId' | 'encryptionKey' | 'totpSecretEncryptionKey'>,
  ): Promise<Client> {
    const key = this.key(server.id, identity);
    const existing = this.entries.get(key);
    if (existing) {
      // A handshake already in flight: wait for it. Without this, a burst of calls on a cold server
      // opens one client per call and abandons all but the last.
      if (existing.connecting) return existing.connecting;
      existing.lastUsed = Date.now();
      return existing.client;
    }

    const negotiates = NEGOTIATING_KINDS.has(server.transport.kind);
    // A Streamable HTTP server is asked whether it speaks 2026-07-28 (server/discover) and the
    // handshake falls back to initialize when it does not. stdio and the old SSE transport keep the
    // plain 2025 handshake (decision 2026-10-20, MCP migration plan step 9).
    const newClient = (negotiate: boolean) => new Client(
      { name: 'aimeat', version: '1.0.0' },
      { capabilities: {}, ...(negotiate ? { versionNegotiation: { mode: 'auto' as const } } : {}) },
    );
    // The transport's env and headers are sealed at rest (transport-secrets.ts) and opened only
    // here, for the connect. Without a config there is no key, and a sealed value is left out.
    const openTransport = () => buildTransport(
      { ...server, transport: openTransportSecrets(server.transport, config ?? { encryptionKey: null, totpSecretEncryptionKey: null }, server.id) },
      credential, config,
    );
    let client = newClient(negotiates);
    const connecting = (async () => {
      const known = negotiates ? this.priors.get(key) : undefined;
      const prior = known && Date.now() - known.at < PRIOR_TTL_MS ? known.prior : undefined;
      try {
        await client.connect(openTransport(), { timeout: MCP_CONNECT_TIMEOUT_MS, ...(prior ? { prior } : {}) });
        if (negotiates) this.rememberEra(key, client);
      } catch (err) {
        // A verdict that no longer holds (the server changed revision) must not fail every later
        // connect: forget it, and the next connect asks again.
        this.priors.delete(key);
        if (!negotiates || !isProbeFailure(err)) throw err;
        // THE PROBE FAILED, NOT THE SERVER. One server/discover request that dies on the network
        // (a reset socket under load) failed the whole connect, where the 2025 handshake alone would
        // have been tried (incident 2026-10-21, mcp-client-invoke red in 2 of 4 gate runs). Connect
        // once more the way this pool did before negotiation existed. A real outage fails here as it
        // always did, and no verdict is kept, so the next connect asks the version again.
        logger.warn('mcp-client: the version probe failed, connecting with the 2025 handshake', { server: server.id, error: (err as Error).message });
        // The client never connected; closing it releases what the failed probe left open.
        await client.close().catch((closeErr) => logger.debug('mcp-client: closing the client of a failed probe failed', { server: server.id, error: String(closeErr) }));
        client = newClient(false);
        await client.connect(openTransport(), { timeout: MCP_CONNECT_TIMEOUT_MS });
      }
      const entry = this.entries.get(key);
      if (entry) { entry.client = client; entry.connecting = null; }
      return client;
    })();

    this.entries.set(key, { client, lastUsed: Date.now(), connecting });
    this.startSweeper();

    try {
      return await connecting;
    } catch (err) {
      // A failed handshake must not leave a dead entry behind, or every later call on this server
      // is handed a client that will never answer.
      this.entries.delete(key);
      throw err;
    }
  }

  /**
   * Drop a server's clients now: the credential was replaced, the record was edited, or the far
   * side answered 401 and the next call must re-handshake rather than reuse a session it has
   * already rejected.
   */
  async invalidate(serverId: string, identity?: string): Promise<void> {
    // With an identity, only that person's client goes: one person's new or dead sign-in on a shared
    // server (per-user-oauth) is no reason to drop everybody else's session.
    const match = (key: string): boolean => identity === undefined
      ? key.startsWith(`${serverId}::`)
      : key === this.key(serverId, identity);
    // An edited record or a replaced credential may reach a different server: ask its era again.
    for (const key of this.priors.keys()) if (match(key)) this.priors.delete(key);
    for (const [key, entry] of this.entries) {
      if (!match(key)) continue;
      this.entries.delete(key);
      // eslint-disable-next-line aimeat/no-silent-catch -- A close that fails is a socket the far side already dropped, which is the state we were asking for. The entry is out of the map before this runs, so there is nothing left to fix and nothing an operator could act on.
      await entry.client.close().catch(() => {});
    }
  }

  /**
   * Keep the era a server answered, per (server, identity), so a reconnect after the idle sweep
   * skips the server/discover probe: the SDK adopts a modern verdict with zero round trips and runs
   * initialize directly on a legacy one. Per identity because the SDK says a verdict is reused only
   * within one authorization context.
   */
  private rememberEra(key: string, client: Client): void {
    const discover = client.getDiscoverResult();
    const prior: PriorDiscovery = client.getProtocolEra() === 'modern' && discover ? { kind: 'modern', discover } : { kind: 'legacy' };
    this.priors.set(key, { at: Date.now(), prior });
  }

  /** The era a server answered, for the tests. */
  eraOf(serverId: string, identity: string): PriorDiscovery['kind'] | undefined {
    return this.priors.get(this.key(serverId, identity))?.prior.kind;
  }

  private startSweeper(): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_MS);
    // Never hold the process open for a cache.
    this.sweeper.unref?.();
  }

  private async sweep(): Promise<void> {
    const cutoff = Date.now() - IDLE_MS;
    for (const [key, entry] of this.entries) {
      if (entry.connecting || entry.lastUsed > cutoff) continue;
      this.entries.delete(key);
      // eslint-disable-next-line aimeat/no-silent-catch -- Same as invalidate(): the entry is already out of the map, and a close that fails means the socket went first. Logging it would report a tidy-up of something that tidied itself.
      await entry.client.close().catch(() => {});
    }
    if (!this.entries.size && this.sweeper) {
      clearInterval(this.sweeper);
      this.sweeper = null;
    }
  }

  /** Shutdown. Closes every client and waits, because exiting under a live stream aborts. */
  async closeAll(): Promise<void> {
    if (this.sweeper) { clearInterval(this.sweeper); this.sweeper = null; }
    const all = [...this.entries.values()];
    this.entries.clear();
    // eslint-disable-next-line aimeat/no-silent-catch -- Shutdown. One unclosable socket must not stop the others from closing, and the process is going anyway; a throw here would abort the shutdown half-done.
    await Promise.all(all.map((e) => e.client.close().catch(() => {})));
    logger.debug('mcp-client: pool closed', { clients: all.length });
  }

  /** For the operator overview and the tests. */
  get size(): number {
    return this.entries.size;
  }
}

/**
 * The node's pool. One per process, because the point is reuse across requests and a per-request
 * pool would be a cache that never hits.
 */
export const mcpClientPool = new McpClientPool();
