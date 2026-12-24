/**
 * @file src/utils/home-route.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of a home computer that joined this node, and how a request reaches it.
 *
 *   A person's own computer has no address on the internet. It keeps one WebSocket open to the node
 *   it joined (services/home-link/), and that node sends its requests through it. So that every
 *   federation call site keeps working with a peer URL, such a peer gets a URL no DNS answers:
 *   `https://hc-<16 hex>.home.invalid` (RFC 2606 keeps `.invalid` out of the DNS). peerFetch and a
 *   safeFetch with `toPeer` hand a request for such a host to the open connection; any other fetch to
 *   it fails, and while the connection is closed every request fails.
 *
 *   The other half is on the home computer: ownHomeHost() is the host it is known by at the node it
 *   joined, which auth/own-host.ts accepts as its own name and federationBaseUrl() states to that node.
 * @structure homeHostOf · homeIdOf · homeUrlOf · setHomeTransport · homeFetch · setOwnHomeLink · ownHomeHost · federationBaseUrl
 * @usage const id = homeIdOf(peer.url); if (id) res = await homeFetch(url, init);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */

const HOME_HOST_RE = /^hc-([0-9a-f]{16})\.home\.invalid$/;

/** The id part of a home computer's host. */
export const HOME_ID_RE = /^hc_([0-9a-f]{16})$/;

/** `hc_<16 hex>` (the record's id) as the host the computer answers at. */
export function homeHostOf(id: string): string {
  const m = HOME_ID_RE.exec(id);
  if (!m) throw new Error('Not a home computer id');
  return `hc-${m[1]}.home.invalid`;
}

/** The peer URL of a home computer. */
export function homeUrlOf(id: string): string {
  return `https://${homeHostOf(id)}`;
}

/** The home computer a URL names, or null for every other URL. A port, a user or plain http is another URL. */
export function homeIdOf(url: string | null | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const u = new URL(url);
  const m = HOME_HOST_RE.exec(u.hostname);
  return m && u.protocol === 'https:' && !u.port && !u.username && !u.password ? `hc_${m[1]}` : null;
}

export interface HomeRequest {
  method: string;
  /** The path with its query. */
  path: string;
  headers: Array<[string, string]>;
  body: Uint8Array;
  signal?: AbortSignal | null;
}

/** One request through a home computer's open connection. Rejects when it could not be answered. */
export type HomeTransport = (request: HomeRequest) => Promise<Response>;

// process-local: the connections this process holds. Another process of the node answers "not connected",
// and a message for the computer waits in the retry job until a process that holds the connection sends it.
const open = new Map<string, HomeTransport>();

/** File the transport of a connected home computer. Returns the function that removes this one. */
export function setHomeTransport(id: string, transport: HomeTransport): () => void {
  open.set(id, transport);
  return () => { if (open.get(id) === transport) open.delete(id); };
}

/** Whether this process holds the computer's connection. */
export function homeConnected(id: string): boolean {
  return open.has(id);
}

function bytesOf(body: unknown): Uint8Array {
  if (body === undefined || body === null) return new Uint8Array(0);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return body;
  throw new TypeError('fetch failed', { cause: new Error('A request to a home computer carries text or bytes.') });
}

/** fetch() for a URL homeIdOf() accepts. Fails as fetch does, with the reason as the error's cause. */
export async function homeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const id = homeIdOf(url);
  const transport = id ? open.get(id) : undefined;
  if (!transport) throw new TypeError('fetch failed', { cause: new Error('The home computer is not connected.') });
  const u = new URL(url);
  init.signal?.throwIfAborted();
  return transport({
    method: (init.method ?? 'GET').toUpperCase(), path: `${u.pathname}${u.search}`,
    headers: [...new Headers(init.headers).entries()], body: bytesOf(init.body), signal: init.signal,
  });
}

/** What a joined home computer keeps for itself: its host there, and the node it joined. */
interface OwnHomeLink { host: string; joinedNodeId: string }

// process-local: read from the stored link by each process that holds it (services/home-link/join.ts).
const own = new Map<string, OwnHomeLink>();

/** Set or clear the host `nodeId` is known by at the node it joined. */
export function setOwnHomeLink(nodeId: string, link: OwnHomeLink | null): void {
  if (link) own.set(nodeId, link); else own.delete(nodeId);
}

/** The host this home computer is known by at the node it joined, or null. */
export function ownHomeHost(nodeId: string | undefined): string | null {
  return nodeId ? own.get(nodeId)?.host ?? null : null;
}

/**
 * The base URL this node states to `toNodeId` in a message it will call back on. A joined home
 * computer gives the node it joined its home address, because nothing else reaches it from there.
 */
export function federationBaseUrl(config: { nodeId: string; baseUrl: string }, toNodeId: string | null | undefined): string {
  const link = own.get(config.nodeId);
  return link && toNodeId === link.joinedNodeId ? `https://${link.host}` : config.baseUrl;
}
