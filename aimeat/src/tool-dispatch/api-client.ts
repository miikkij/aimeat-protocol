/**
 * @file api-client.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description HTTP client for AIMEAT node API with automatic auth header injection.
 * @structure Wraps fetch, response-envelope handling, and stored-token based client
 *   construction. `Transport` is the pluggable seam: the default transport does a
 *   direct `fetch` with `Connection: close` (one-shot CLI behavior); the serve
 *   daemon swaps in a tunnel transport (`ConnectTunnelClient.forward`) so every
 *   MCP tool call flows over the single persistent WS without per-tool changes.
 * @usage Imported by `aimeat connect` subcommands and MCP tools.
 * @version-history
 *   2026-12-29 -- A call to a model route whose own limit is longer (services/ai/turn-timeout.ts
 *     routeWaitMs) waits that long, directly and through the transport; every other call keeps its limit.
 *     Such a call was stopped at 120 or 30 seconds while the node went on (security review portion 92, I-1).
 *   2026-12-26 -- A request that leaves the process reads at most TOOL_ANSWER_MAX_BYTES (64 MiB) of the
 *     answer and ends after TOOL_CALL_TIMEOUT_MS (120 s), answered as ANSWER_TOO_LARGE or NODE_TIMEOUT:
 *     a node that never answered, or sent an endless body, held `aimeat connect call` for ever
 *     (security review U7, decision item 3, coherence C4).
 *   2026-12-25 -- `delete` takes an optional body: DELETE /v1/agents/:name/identities names the entry in
 *     one (security review, item E1.1).
 *   2026-11-27 -- A node-relative path with a dot segment is refused before it is sent
 *     (utils/same-origin-path.ts hasDotSegment; secaudit2026nov26).
 *   2026-11-04 -- `setFetch` replaces `setNodeHeaders`: the node's own dispatcher sends its
 *     requests in process (services/request-injector.ts) and needs no header of its own; nothing
 *     else called `setNodeHeaders` (codebase analysis 2026-11-03, item D-j).
 *   v1.8.0 -- 2026-10-12 -- `setNodeHeaders`: headers sent only on a direct node-relative request.
 *     The node's loopback dispatcher sends its loopback pass there (auth/loopback-pass.ts), so a
 *     session bound to the MCP endpoint keeps reaching the REST routes from 4.0.0.
 *   v1.7.0 -- 2026-09-24 -- A CURRENT credential, and a dead one is not sent again every few seconds
 *     (production refusal log L-3). A client that knows whose credential it carries asks
 *     `resolveToken` at send time on the direct path (a key mints, a stored bearer is read), instead
 *     of the value it was built with, which for a migrated agent was the stray bearer beside its key.
 *     A credential the node answered 401 is held back by ./refused-credentials.ts, which the next
 *     process reads too. `fromConfig` asks `resolveToken` as well, so a key-only primary works.
 *   v1.6.0 -- 2026-09-07 -- ONE mint per credential, not one per call. Removing v1.3.0's string
 *     comparison left nothing in its place: a genuinely unpermitted agent minted on EVERY refusal,
 *     for ever, against a 60-a-minute IP-keyed door — the budget that took 22 agents down in
 *     agent-key.ts v1.1.0. A credential refused after its own retry is marked, and the mark is the
 *     token itself, so any change of credential re-arms it with no timer.
 *   v1.5.0 -- 2026-09-07 -- The retry asks the right store. v1.4.0 paired `forgetCachedToken`
 *     (agent-key.ts's mint cache) with `keychain.getToken` (the stored-bearer FILE), which that
 *     cache has nothing to do with -- so a v2 agent, holding a key and no bearer, got null back and
 *     skipped the retry, and a v1 agent got the identical string and skipped it too. Third version
 *     of this retry and the third way of not firing, which is why it now has a test that counts
 *     dispatches instead of a reading of the source: test/unit/connect-scope-retry.test.ts, seven
 *     cases, two of which fail on the v1.4.0 pairing. `resolveToken` is the pair `forgetCachedToken`
 *     exists for, and it is what local-server.ts and acp/index.ts already call. Its MintFailedError
 *     is caught here: a refusal handed back as an exception is a worse answer than the refusal.
 *   v1.4.0 -- 2026-09-07 -- The SCOPE_DENIED retry, done the way v1.3.0 could not. `send()` is now
 *     a guard around `dispatch()`, so the ONE retry sits in front of both the tunnel and the direct
 *     fetch rather than after the transport's early return. The anti-amplification guard is a single
 *     attempt per call, never a token-string comparison: a fresh JWT differs in `iat` and `jti`
 *     every time, so that comparison could not fire. A client that does not know whose credential
 *     it holds skips the retry and returns the refusal unchanged. Asked for by crewaimeat on
 *     2026-09-06, after an owner granted a scope three times in one evening and the only thing that
 *     made it take effect was killing the shared serve daemon.
 *   v1.3.0 -- 2026-09-06 -- A SCOPE_DENIED retry was added here and removed the same day. It sat
 *     AFTER the transport branch, which returns first, so it could not run on the tunnel -- the path
 *     the bug was reported on -- and where it did run it re-minted on every refused call, because a
 *     fresh JWT is never the same string as the one it replaces. A stale pin is replaced by
 *     re-attaching on the tunnel (tunnel-client.ts), which is where the node's copy actually lives.
 *   v1.10.0 — 2026-09-01 — `lastStatus`: the HTTP status of the most recent call. The loopback
 *     dispatcher behind /v1/invoke needs it to hand back the SAME refusal the target route
 *     gave; without it every refusal came back as 400. Additive — nothing else reads it.
 *   v1.9.4 — 2026-05-28 — Update connector guidance and close one-shot CLI HTTP connections.
 *   v2.0.0 — 2026-06-10 — Phase 4: Transport seam (direct fetch default, tunnel override).
 *   v2.1.0 — 2026-08-01 — TARGET-058 Phase 11b: ApiResponse models `meta`. It always arrived; not
 *     being in the type is why every tool handler dropped meta.provenance without anyone noticing.
 */
import { hasDotSegment } from '../utils/same-origin-path.js';
import { readBodyCapped } from '../utils/read-capped.js';
import { longWaitOption } from '../utils/long-wait-dispatcher.js';
import { routeWaitMs } from '../services/ai/turn-timeout.js';

/**
 * The most of one node answer this client reads. A tool may answer with a whole stored file in base64,
 * so the limit is far above any envelope; it exists so an endless body ends (security review U7, item 3).
 */
export const TOOL_ANSWER_MAX_BYTES = 64 * 1024 * 1024;

/** How long one call waits for the node's whole answer, headers and body together. */
export const TOOL_CALL_TIMEOUT_MS = 120_000;

/** The read and time limits of one request that leaves the process. */
export interface ClientLimits { maxBytes: number; timeoutMs: number }

/** "64 MiB" for a byte count, as a refusal names the limit. */
function mib(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MiB`;
}

export interface ApiResponse {
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string; details?: unknown };
  /**
   * The envelope's `meta` slot. It has always ARRIVED — every transport here returns the parsed
   * envelope whole — but it was not in this type, so every `resp.data ?? resp` in a tool handler
   * dropped it and nothing complained.
   *
   * That matters because `meta.provenance` is the ONE carrier the AI-provenance work froze for a
   * response that IS a piece of generated content (22-frozen-vocabulary.md §A4). `GET /v1/memory/:key`
   * serves the whole record there, and a crew reading its own content back through the connector got
   * only `ai_provenance_id` — the pointer, not the statement. TARGET-058 Phase 11b.
   */
  meta?: Record<string, unknown>;
}

/**
 * Pluggable request transport. `path` is always node-relative (`/v1/...`);
 * absolute URLs never reach a transport (they go direct — see `send()`).
 * Returns the HTTP status and the parsed (envelope) body. `timeoutMs` is given only for a route that
 * allows its work longer than the transport's own limit.
 */
export interface Transport {
  request(method: string, path: string, opts?: { body?: unknown; query?: Record<string, string>; timeoutMs?: number }): Promise<{ status: number; body: unknown }>;
}

export interface CredentialHooks {
  resolveToken(agent: string, owner: string, nodeUrl: string): Promise<string | null>;
  forgetCachedToken(agent: string, owner: string): void;
  refusedCredential(token: string): ApiResponse | null;
  noteCredentialAnswer(token: string, status: number, body: unknown): void;
}

export class AimeatClient {
  private baseUrl: string;
  private token: string | null = null;
  private transport: Transport | null = null;

  constructor(baseUrl: string, token?: string, identity?: { agent: string; owner: string }, private readonly credentials?: CredentialHooks) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token ?? null;
    this.agent = identity?.agent ?? null;
    this.owner = identity?.owner ?? null;
  }


  /**
   * Whose credential this client carries. Needed to re-mint after a SCOPE_DENIED; a client that
   * does not know it simply skips the retry and returns the refusal, which is the old behaviour.
   */
  private agent: string | null;
  private owner: string | null;

  /** Name the identity on a client built by hand (the serve daemon builds one per registered agent). */
  setIdentity(agent: string, owner: string): void { this.agent = agent; this.owner = owner; }

  /**
   * The HTTP status of the most recent call, or 0 before the first one.
   *
   * `send()` returns the parsed envelope and nothing else, which is what every caller wants and is
   * why it was written that way. One caller needs more: the loopback dispatcher behind
   * `/v1/invoke` has to hand back the SAME refusal the target route gave, and a refusal without
   * its status is not the same refusal — it reported 400 where the route said 403, so a caller
   * could not tell "you are not allowed" from "you asked wrongly". Recording it here is additive:
   * nothing else reads it, and no existing call changes shape.
   */
  lastStatus = 0;

  /** Route subsequent requests through `t` (e.g. the tunnel). `null` restores direct fetch. */
  setTransport(t: Transport | null): void { this.transport = t; }
  hasTransport(): boolean { return this.transport !== null; }

  /**
   * The fetch this client's direct requests use: the platform's own unless one is set. The node's own
   * dispatcher (services/node/invoke.ts) sets the in-process fetch of services/request/injector.ts,
   * so its requests reach the node's routes with no socket; what is sent and read is unchanged.
   */
  private fetchImpl: ((url: string, init: RequestInit) => Promise<Response>) | null = null;

  /** Set the fetch above. `null` restores the platform's fetch. */
  setFetch(fetchImpl: ((url: string, init: RequestInit) => Promise<Response>) | null): void { this.fetchImpl = fetchImpl; }

  /**
   * The limits of a request sent with the platform's fetch, to another process. The in-process fetch
   * of the node's own dispatcher (setFetch) reaches this node's own routes and has no such limit here.
   */
  private limits: ClientLimits = { maxBytes: TOOL_ANSWER_MAX_BYTES, timeoutMs: TOOL_CALL_TIMEOUT_MS };

  /** Change the limits above (a call through the serve daemon for a tool with `waitMs`; a test uses small ones). */
  setLimits(limits: ClientLimits): void { this.limits = { ...limits }; }

  private headers(token: string | null): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json', Connection: 'close' };
    if (token) h['Authorization'] = `Bearer ${token}`;
    return h;
  }

  /**
   * The credential to send now. A client that knows whose it carries asks the credential store at
   * send time: a key mints (cached until near expiry), a stored bearer is read from its file. The
   * value the client was built with is only the fallback, because a long-lived client, or one built
   * from a stored bearer that has since been replaced by a key, would otherwise send a credential
   * nobody can renew for as long as it lives.
   */
  private async currentToken(): Promise<string | null> {
    if (!this.agent || !this.owner || !this.credentials) return this.token;
    try {
      const fresh = await this.credentials.resolveToken(this.agent, this.owner, this.baseUrl);
      if (fresh) this.token = fresh;
    } catch (err) {
      // A mint that failed this second (agent-key.ts MintFailedError) is not a missing credential:
      // this call goes with the one held, and the next call asks again.
      console.error(`[connect] ${this.agent}@${this.owner}: no fresh credential right now (${String(err)}); using the one held`);
    }
    return this.token;
  }

  /**
   * Single dispatch point for every verb. Node-relative paths go through the
   * transport when one is set; absolute URLs (presigned uploads etc.) and the
   * default case use direct fetch with `Connection: close`.
   */
  private async send(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    const first = await this.dispatch(method, path, body);
    if (!this.isScopeDenied(first)) return first;

    // ONE MINT PER CREDENTIAL, NOT ONE PER CALL. Removing the old string-comparison guard left
    // nothing in its place, and the shape that leaves is worse than the one it replaced: an agent
    // that genuinely lacks a word is refused for ever, and every refusal dropped the cache and
    // minted again. `POST /v1/agents/v2/token` is rateLimit({ max: 60, windowMs: 60_000 }) and
    // takes no credential, so it is keyed by IP — one polling agent missing one scope spends the
    // whole machine's mint budget and takes every other identity behind that address down with it.
    // That is not hypothetical: agent-key.ts v1.1.0 records a 62-identity fleet whose budget ran
    // out during a joining burst, and twenty-two agents holding good keys stopped for good.
    //
    // The guard is the token itself, and it is exact. A refusal is worth ONE fresh credential:
    // the retry exists to pick up a grant made after the token was minted. If the FRESH token is
    // refused too, the record really does lack the word and no further mint can change that — so
    // that token is marked, and every later call carrying it returns the refusal without minting.
    // The mark is a token string, so it stops matching the moment the credential changes for any
    // reason at all (expiry, a `scopes_changed` push, a re-attach), and the retry re-arms itself
    // with no timer and nothing to tune.
    if (this.token && this.token === this.refusedAfterRetry) return first;

    // SCOPE_DENIED means the node compared our token's scopes against the agent's record and
    // refused. The record is the truth and the token is a snapshot, so a refusal on THIS code is
    // by definition a stale credential — the only remedy is a fresh one. Reported 2026-09-06:
    // an owner granted a scope three times in one evening and the only thing that made it take
    // effect was killing the shared serve daemon, because the mint is cached for `expires_in`.
    //
    // ONE retry, gated by a flag and never by comparing the two token strings. The version that
    // shipped and was removed on 2026-09-06 used that comparison as its anti-amplification guard,
    // and it can never fire: a freshly minted JWT differs from its predecessor in `iat` and `jti`
    // every single time. It also sat AFTER the transport branch below, so on the tunnel — the path
    // the bug was reported on — it never ran at all. This sits in front of BOTH paths.
    if (!this.agent || !this.owner || !this.credentials) return first;
    this.credentials.forgetCachedToken(this.agent, this.owner);

    // resolveToken, NOT keychain.getToken. They are different stores, and pairing the wrong one
    // with `forgetCachedToken` is why this could not fire: the cache that was just dropped belongs
    // to agent-key.ts, and `keychain.getToken` reads the stored-bearer FILE, which it does not
    // touch. So a v2 agent -- a key on disk and no bearer at all, which is what a migrated fleet
    // runs on -- got null back and the retry was skipped, and a v1 agent got the identical string
    // and it was skipped too. Measured in test/unit/connect-scope-retry.test.ts: one dispatch, both
    // shapes. `resolveToken` is what every other credential consumer in the daemon already calls
    // (local-server.ts, acp/index.ts) and what `forgetCachedToken` exists to invalidate: it mints
    // for a key-holder and reads the file for a bearer, so this line does not have to know which.
    //
    // A v1 agent still does not retry, and that is right rather than a leftover -- a stored bearer
    // cannot be re-minted, so a second attempt would carry the same refused token. The connector
    // says so on `scopes_changed`: an ADDED permission needs `aimeat connect` re-run.
    let fresh: string | null;
    try {
      fresh = await this.credentials.resolveToken(this.agent, this.owner, this.baseUrl);
    } catch {
      // A mint that failed is not a credential that does not exist (MintFailedError). Either way the
      // answer to THIS call is the refusal the node already gave: the caller asked whether it may do
      // something and it may not, and handing that back as an exception would be a worse answer than
      // the refusal itself.
      return first;
    }
    if (!fresh || fresh === this.token) return first;
    this.token = fresh;
    const second = await this.dispatch(method, path, body);
    // Marked only when the FRESH credential is refused too. A retry that succeeds leaves nothing
    // behind, so a later refusal — a permission removed and granted again, say — is retried on its
    // own merits rather than being suppressed by a mark from an unrelated call.
    if (this.isScopeDenied(second)) this.refusedAfterRetry = fresh;
    return second;
  }

  /**
   * The credential that was minted in answer to a scope refusal and refused again. While the client
   * still holds exactly this token there is nothing a new mint could add, so the retry above stands
   * down. Any change of token clears it by ceasing to match.
   */
  private refusedAfterRetry: string | null = null;

  /** True when the node refused this call for a scope the token does not carry. */
  private isScopeDenied(r: ApiResponse): boolean {
    return this.lastStatus === 403 && r?.ok === false && r?.error?.code === 'SCOPE_DENIED';
  }

  /** One attempt. Node-relative paths go through the transport when one is set. */
  private async dispatch(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    // A handler builds its path from the caller's values, and encodeURIComponent leaves `.` and `..`,
    // which the URL parser then removes: `/v1/ext/../auth/refresh` reached another route than the one
    // the tool names (utils/same-origin-path.ts, secaudit2026nov26). Refused here, for every tool and
    // every transport, before anything is sent.
    if (!path.startsWith('http') && hasDotSegment(path)) {
      this.lastStatus = 400;
      return { ok: false, error: { code: 'INVALID_INPUT', message: 'A value may not be "." or "..": the request would reach another route than this tool\'s.' } };
    }
    // How long the route itself allows, when that is longer than an ordinary call's limit.
    const routeWait = path.startsWith('http') ? null : routeWaitMs(path.split('?')[0]);
    if (this.transport && !path.startsWith('http')) {
      const r = await this.transport.request(method, path, { body, ...(routeWait ? { timeoutMs: routeWait } : {}) });
      this.lastStatus = r.status;
      return r.body as ApiResponse;
    }
    const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
    // Only a client that knows whose credential it carries (the connector's own, for one agent)
    // resolves it now and keeps the refusal record. A client built with just a bearer sends that
    // bearer, as before: the node's own loopback dispatcher (services/node/invoke.ts) uses this
    // class with a caller's token, and must neither read nor write a connector home.
    const own = !path.startsWith('http') && !!this.agent && !!this.owner && !!this.credentials;
    const token = own ? await this.currentToken() : this.token;
    // A credential the node refused is answered here, with no request, until its hold passes.
    const held = own && token ? this.credentials!.refusedCredential(token) : null;
    if (held) {
      this.lastStatus = 401;
      return held as ApiResponse;
    }
    // The node's own dispatcher sets an in-process fetch (setFetch); every other client uses the
    // platform's, and this stays the one outbound call of the client.
    const fetch = this.fetchImpl ?? globalThis.fetch;
    const init: RequestInit = {
      method,
      headers: this.headers(token),
      body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
    };
    let answer: ApiResponse;
    if (this.fetchImpl) {
      // The node's own routes, in process: read as before.
      const res = await fetch(url, init);
      this.lastStatus = res.status;
      answer = await res.json() as ApiResponse;
      if (own && token) this.credentials!.noteCredentialAnswer(token, res.status, answer);
      return answer;
    }
    // Another process (a node, the serve daemon): one signal for the request and the body, so a node
    // that sends its headers and then stalls ends too, and the body is read under the byte limit as
    // it arrives (utils/read-capped.ts). Both are answered as an envelope, not thrown: a caller that
    // catches a throw and tries again elsewhere (tool-call.ts callThroughServeDaemon) would send a
    // write twice.
    const { maxBytes } = this.limits;
    const timeoutMs = Math.max(this.limits.timeoutMs, routeWait ?? 0);
    let status: number;
    let bytes: Buffer | null;
    try {
      const res = await fetch(url, { ...init, ...longWaitOption(timeoutMs), signal: AbortSignal.timeout(timeoutMs) });
      status = res.status;
      bytes = await readBodyCapped(res, maxBytes);
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name !== 'TimeoutError' && name !== 'AbortError') throw err;
      this.lastStatus = 504;
      return { ok: false, error: { code: 'NODE_TIMEOUT', message: `${new URL(url).host} did not answer within ${Math.round(timeoutMs / 1000)} seconds, so the call was stopped. The node may still have done the work: read the result back before you call again.` } };
    }
    if (bytes === null) {
      this.lastStatus = 502;
      return { ok: false, error: { code: 'ANSWER_TOO_LARGE', message: `The answer from ${new URL(url).host} passed ${mib(maxBytes)}, so this client stopped reading it. Ask for less (a smaller limit or page), or fetch a large file from its download address.` } };
    }
    this.lastStatus = status;
    answer = JSON.parse(bytes.toString('utf-8')) as ApiResponse;
    if (own && token) this.credentials!.noteCredentialAnswer(token, status, answer);
    return answer;
  }

  async get(path: string): Promise<ApiResponse> { return this.send('GET', path); }
  async post(path: string, body?: unknown): Promise<ApiResponse> { return this.send('POST', path, body); }
  async put(path: string, body?: unknown): Promise<ApiResponse> { return this.send('PUT', path, body); }
  async patch(path: string, body?: unknown): Promise<ApiResponse> { return this.send('PATCH', path, body); }
  async delete(path: string, body?: unknown): Promise<ApiResponse> { return this.send('DELETE', path, body); }

  getBaseUrl(): string { return this.baseUrl; }
  getTokenValue(): string | null { return this.token; }
  setToken(t: string): void { this.token = t; }
}
