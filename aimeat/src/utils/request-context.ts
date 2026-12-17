/**
 * @file src/utils/request-context.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The per-request context every log line and every response envelope reads: the
 *   request id and the caller. An AsyncLocalStorage opened by middleware/request-id.ts. A leaf
 *   module, so the logger (utils/logger.ts) and the envelope (middleware/envelope.ts) read it
 *   without a cycle, and a test that replaces the logger module still has it.
 * @structure RequestContext · RequestScope · CredentialIds · requestContext · currentRequestId() ·
 *   onRequestPath() · currentCredentialIds() · noteHeldNotOnToken() · heldNotOnTokenFor()
 * @usage const id = currentRequestId(); // undefined outside an HTTP request
 * @version-history
 *   2026-12-17 — RequestContext.client: the address and user agent, for the usage watch
 *     (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 *   2026-12-15 — CredentialIds.mcp_grant: the MCP OAuth grant an access token was minted under, so a
 *     presigned upload URL minted with it ends when the grant ends (F-fedea8f2e4).
 *   2026-12-14 — RequestContext.heldNotOnToken: the permissions the request's agent holds and its token
 *     does not carry, so a refusal tells the agent to renew its token (services/permission-ask.ts).
 *   2026-12-13 — RequestContext.credentialIds and currentCredentialIds(): the session, app grant and
 *     personal access token ids of the request's credential, so a presigned upload URL minted in the
 *     request ends with that credential (services/upload/token.ts; f-portionm2-presign-after-revoke).
 *   2026-12-05 — RequestContext.aiContentRank, the rank of the stored content the request gave to a model (privacy proof).
 *   2026-12-03 — RequestContext.signedRequest and SignedRequestView, for the ML-DSA-65 request signature.
 *   2026-11-04 — RequestScope: whether the request is still being answered, and the request memo of
 *     principal reads (services/request-memo.ts). onRequestPath() answers whether a storage call is
 *     made for a request still being answered (the PostgreSQL request-path statement limit) (codebase
 *     analysis 2026-11-03, items C2 and C8).
 *   2026-10-16 — Moved out of utils/logger.ts; currentRequestId() added (QA audit E1-05, F5-09).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** One cached answer of the request memo: when it was read, and the read itself. */
export interface RequestMemoEntry { at: number; value: Promise<unknown> }

/**
 * The life of one HTTP request, as the code it runs sees it. middleware/request-id.ts opens it and
 * closes it when the response is finished or the connection closed. Work the request started and
 * left running (a job nobody waits for, a timer) still sees the scope, but closed: from then on it is
 * background work, and it reads storage as background work does.
 */
export interface RequestScope {
  /** True while the request is being answered. */
  open: boolean;
  /** The request memo (services/request/memo.ts): per storage, key → entry. Dropped on every write. */
  memo?: WeakMap<object, Map<string, RequestMemoEntry>>;
}

export interface RequestContext {
  requestId?: string;
  /** The caller's principal. middleware/request-id.ts makes it a getter over req.auth. */
  gaii?: string;
  /**
   * Set a header on this request's HTTP response, while it has not been sent. Lets a service that
   * accepts a deprecated form say so on the response without taking the Express response
   * (services/deprecation.ts). Absent outside an HTTP request.
   */
  setHeader?: (name: string, value: string) => void;
  /** The request's life and its memo. Absent outside an HTTP request. */
  scope?: RequestScope;
  /**
   * The request as a node-to-node check reads it, for the ML-DSA-65 signature over the whole request
   * (auth/pq-request.ts): read when the check runs, after the body was parsed. Absent outside an HTTP request.
   */
  signedRequest?: () => SignedRequestView;
  /**
   * The highest classification rank of the stored content this request gave to a model so far
   * (services/classification/ai-use-rank.ts). Absent until content was given.
   */
  aiContentRank?: number;
  /**
   * The ids of the credential this request carries, read from req.auth when asked
   * (middleware/request-id.ts makes it a getter). A credential the node mints inside the request
   * (a presigned upload URL) carries them, so it ends when that credential is signed out or revoked.
   * Absent outside an HTTP request, and undefined while the request carries no credential.
   */
  readonly credentialIds?: CredentialIds;
  /**
   * The permissions the request's agent holds on its record now and its token does not carry: what its
   * person allowed after the token was issued, or what a token made narrower on purpose leaves out.
   * auth/effective-scopes.ts notes it; services/permission-ask.ts reads it, so a refusal tells the
   * agent to renew its token instead of sending its person to allow a permission already allowed.
   * `renewable` is false for a token made from a personal access token, which POST /v1/auth/refresh
   * does not renew. Absent outside an HTTP request and when the token carries everything.
   */
  heldNotOnToken?: HeldNotOnToken;
  /**
   * The client as the network shows it: the address (after the node's trust_proxy rule) and the user
   * agent. Read by the usage watch when a call is recorded inside the request (services/usage-watch/),
   * which cuts the address to the operator's precision before anything keeps it. Absent outside an
   * HTTP request.
   */
  readonly client?: { ip: string; ua: string };
}

/** See RequestContext.heldNotOnToken. */
export interface HeldNotOnToken { principal: string; words: string[]; renewable: boolean }

/** Note, for the request this code runs for, the permissions its agent holds and its token does not carry. */
export function noteHeldNotOnToken(entry: HeldNotOnToken): void {
  const store = requestContext.getStore();
  if (store?.scope?.open) store.heldNotOnToken = entry;
}

/** What noteHeldNotOnToken() noted for `principal` in the request being answered, else null. */
export function heldNotOnTokenFor(principal: string): HeldNotOnToken | null {
  const store = requestContext.getStore();
  const entry = store?.scope?.open ? store.heldNotOnToken : undefined;
  return entry && entry.principal === principal ? entry : null;
}

/**
 * The revocable ids a node credential names: the session row (`jti`), the app grant and the personal
 * access token it was made from. auth/credential-revoked.ts asks storage about each one it holds.
 */
export interface CredentialIds {
  sessionId?: string;
  app_grant?: string;
  pat?: string;
  /** The MCP OAuth grant an access token was minted under (services/mcp/oauth-grant-lineage.ts). */
  mcp_grant?: string;
}

/** The parts of an arriving request a request signature covers (the same shape as auth/pq-request.ts PqSignedRequest). */
export interface SignedRequestView {
  method: string;
  originalUrl: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody?: Buffer;
  body?: unknown;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

/**
 * True when the code runs for an HTTP request that is still being answered: not at boot, not in a
 * sweep or a scheduled job, and not in work a request left running after its response.
 */
export function onRequestPath(): boolean {
  return requestContext.getStore()?.scope?.open === true;
}

/**
 * The id of the HTTP request this code runs under, or undefined outside one. The response envelope
 * and the X-Request-Id header carry the same id, so an id a caller reports is the id on the log lines.
 */
export function currentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId;
}

/**
 * The revocable ids of the credential the HTTP request this code runs under carries, with only the
 * ids it holds; undefined outside a request, or when the credential names none (an owner-key token
 * with no session, an MCP OAuth token minted before its grant was named, the anonymous identity).
 */
export function currentCredentialIds(): CredentialIds | undefined {
  const ids = requestContext.getStore()?.credentialIds;
  if (!ids) return undefined;
  const out: CredentialIds = {
    ...(ids.sessionId ? { sessionId: ids.sessionId } : {}),
    ...(ids.app_grant ? { app_grant: ids.app_grant } : {}),
    ...(ids.pat ? { pat: ids.pat } : {}),
    ...(ids.mcp_grant ? { mcp_grant: ids.mcp_grant } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}
