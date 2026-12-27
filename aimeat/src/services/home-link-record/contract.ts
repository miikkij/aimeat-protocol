/**
 * @file src/services/home-link-record/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the two ends of a home computer's connection agree on: the addresses, the text a
 *   home computer signs to ask to join, the frames' limits, the reasons a connection is refused, and
 *   the requests a home computer answers through the connection.
 *
 *   THE HOME COMPUTER CHECKS THE LIST ITSELF (homeAnswers). A peer with a public address answers its
 *   whole REST API to anyone; a home computer answers only what a federation peer asks, only from the
 *   node it joined, and never with a caller's sign-in: Authorization and Cookie do not cross.
 * @structure addresses · join request · homeAnswers · REQUEST_HEADERS · limits · refusal and close codes
 * @usage if (!homeAnswers(method, path, headers)) answer 404;
 * @version-history
 *   2026-12-26 — MAX_WAITING_BYTES (security review, portion 80).
 *   v1.1.0 — 2026-12-24 — A home computer answers for its shared folders.
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */

/** The WebSocket a joined home computer opens. */
export const HOME_SOCKET_PATH = '/v1/home-computers/socket';
/** The page where the account holder allows the computer. */
export const HOME_APPROVE_PATH = '/v1/home-computers/approve';
/** The purpose the socket's signed headers name. */
export const HOME_SOCKET_PURPOSE = 'home-computer-socket';

/** How long a home computer's request to join can be approved. */
export const JOIN_WINDOW_MS = 15 * 60_000;

/** What a home computer signs with its node key to ask to join; the approval page carries it. */
export interface JoinRequest {
  /** The node it asks to join. */
  to: string;
  node_id: string;
  public_key: string;
  /** The computer's name as the person will see it. */
  name: string;
  at: string;
  signature: string;
}

/** The text of a join request's signature. */
export function joinRequestText(r: Omit<JoinRequest, 'signature'>): string {
  return `aimeat-home-join:v1\n${JSON.stringify([r.to, r.node_id, r.public_key, r.name, r.at])}`;
}

/** The request as one URL parameter. */
export function encodeJoinRequest(r: JoinRequest): string {
  return Buffer.from(JSON.stringify([r.to, r.node_id, r.public_key, r.name, r.at, r.signature]), 'utf8').toString('base64url');
}

/** The request a URL parameter carries, or null when it is not one. */
export function decodeJoinRequest(text: string): JoinRequest | null {
  if (typeof text !== 'string' || text.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  let parts: unknown;
  // eslint-disable-next-line aimeat/no-silent-catch -- not JSON is one of the ways a request is malformed: null is the answer
  try { parts = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')); } catch { return null; }
  if (!Array.isArray(parts) || parts.length !== 6 || parts.some(p => typeof p !== 'string' || !p)) return null;
  const [to, node_id, public_key, name, at, signature] = parts as string[];
  return { to, node_id, public_key, name, at, signature };
}

/** A computer's name: one line of visible characters. */
export function computerNameOk(name: string): boolean {
  return name.trim() === name && name.length >= 1 && name.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(name);
}

const SEG = '[^/?]+';
/** The requests a peer sends to a node with the tier `home`. */
const ANSWERED: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ['GET', /^\/\.well-known\/aimeat$/],
  // The link itself, and what each end offers.
  ['POST', /^\/v1\/federation\/(ping|heartbeat|key-exchange|presence|catalogue-sync|trust-advisory|account-notice|membership-notice)$/],
  ['GET', /^\/v1\/federation\/(service-summary|node-card|templates|packages)$/],
  // Messages and their attachments.
  ['POST', /^\/v1\/federation\/(message|message\/receipt|message\/reaction|storage\/grant)$/],
  ['GET', new RegExp(`^/v1/download/${SEG}$`)],
  // Calls to the actions its agents offer.
  ['POST', /^\/v1\/federation\/work$/],
  ['GET', new RegExp(`^/v1/actions/${SEG}/${SEG}$`)],
  ['GET', new RegExp(`^/v1/agents/${SEG}$`)],
  // Published packages and publications, each with its own signed request.
  ['GET', new RegExp(`^/v1/federation/packages/${SEG}/attestation$`)],
  ['GET', new RegExp(`^/v1/packages/${SEG}/export$`)],
  ['POST', new RegExp(`^/v1/federation/publications/${SEG}/${SEG}/(query|feedback|ack|notify|revoke)$`)],
  ['POST', /^\/v1\/federation\/publication-notice$/],
  ['GET', new RegExp(`^/v1/federation/person/${SEG}/log$`)],
  // The folders the person shares, a page of one's list, and a piece of one file (services/folder-share/).
  ['GET', new RegExp(`^/v1/federation/shared-folders(/${SEG}/files(/${SEG})?)?$`)],
];
/** What a person of the joined node may read here through a relayed call (POST /v1/federation/route). */
const RELAYED: readonly RegExp[] = [/^\/v1\/(catalogue|actions|agents|apps)(\/[^?]*)?$/];

/** Does a home computer answer this request when it arrives through its connection? */
export function homeAnswers(method: string, pathWithQuery: string, headers: ReadonlyArray<readonly [string, string]>): boolean {
  const path = pathWithQuery.split('?', 1)[0];
  // Decoded separators and dot segments would name another route than the one matched here.
  if (!path.startsWith('/') || path.length > 2048 || /%2f|%5c|%2e|\\|\/\.\.?(\/|$)|\/\//i.test(path)) return false;
  const m = method.toUpperCase();
  if (ANSWERED.some(([verb, re]) => verb === m && re.test(path))) return true;
  return m === 'GET' && headers.some(([k]) => k.toLowerCase() === 'x-relay-claim') && RELAYED.some(re => re.test(path));
}

/** The request headers that cross the connection. */
const REQUEST_HEADERS = new Set([
  'accept', 'accept-language', 'content-type', 'idempotency-key', 'x-request-id',
  'x-source-node', 'x-timestamp', 'x-audience', 'x-audience-signature', 'x-nonce', 'x-signature',
  'x-aimeat-pq-signature', 'x-aimeat-pq-timestamp', 'x-forwarded-from',
]);
/** The headers of `list` that cross the connection; a sign-in header is not one of them. */
export function requestHeaders(list: ReadonlyArray<readonly [string, string]>): Array<[string, string]> {
  return list.filter(([k]) => REQUEST_HEADERS.has(k.toLowerCase()) || /^x-relay-[a-z-]+$/i.test(k)).map(([k, v]) => [k.toLowerCase(), v]);
}

/** The most one request's body may be. */
export const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
/** One piece of an answer's body. */
export const CHUNK_BYTES = 256 * 1024;
/** The most of one answer that may wait for a reader; past it the answer is ended. */
export const MAX_UNREAD_BYTES = 16 * 1024 * 1024;
/** Requests one connection carries at a time. */
export const MAX_IN_FLIGHT = 64;
/** The most of the requests that may wait in memory for a computer to read them: four of the largest. */
export const MAX_WAITING_BYTES = 4 * MAX_REQUEST_BYTES;
/** How often the joined node pings, and how long either end waits before it ends a silent connection. */
export const PING_MS = 30_000;
export const SILENT_MS = 80_000;

/** Why the joined node ends an open connection: a WebSocket close code of the private range. */
export const CLOSE = {
  /** The computer was removed: it does not connect again. */
  removed: 4401,
  /** The server turned home computers off, or the account is not active: it tries again, slowly. */
  paused: 4403,
  /** The computer opened a newer connection. */
  replaced: 4409,
} as const;

/** The refusals of the socket's upgrade the home computer acts on. */
export const SOCKET_REFUSAL = {
  notApproved: 'HOME_NOT_APPROVED',
  off: 'HOME_COMPUTERS_OFF',
  paused: 'HOME_COMPUTER_PAUSED',
} as const;
