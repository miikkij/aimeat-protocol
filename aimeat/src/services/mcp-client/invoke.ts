/**
 * @file invoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE CHOKEPOINT. Every proxied call to a remote MCP server passes through
 *   `callRemoteTool`, whatever door it came in by: the gateway tools, a flattened tool, the REST
 *   route, an app or an extension. One implementation, so the access check, the attribution and the
 *   metering happen where they were written once.
 *
 *   EVERY FAILURE IS A RETURNED VALUE, not a thrown error at depth. A refusal carries a sentence a
 *   person can act on and the caller decides how to show it, because this runs behind five
 *   different doors and an exception thrown here surfaces as whatever each of them happens to do
 *   with it. The same rule the connections read path follows, for the same reason.
 *
 *   WHOSE CREDENTIAL, AND WHO THE FAR SIDE IS TOLD ABOUT, are two different questions.
 *   `callerIdentity` answers the first. The second is always answered: every proxied request
 *   carries a header naming the real caller, so a server that wants to audit the chain can, even
 *   when one stored credential is spent by several of the owner's agents.
 * @structure RemoteCallResult · callRemoteTool · listRemoteTools · toolCacheHash
 * @usage const r = await callRemoteTool({ storage, config, server, tool, args, caller, scopes });
 * @version-history
 *   2026-12-26 — A call by an app says which publisher's app it is, for the grant that decides it
 *     (security review portion 76).
 *   2026-12-25 — A 401, or a credential that does not open, marks only the credential the call spent, so
 *     a late answer about an old sign-in no longer marks the new one. A person who signed out while the
 *     renewal ran is answered as not signed in, and a server detached meanwhile is SERVER_DISABLED
 *     (security review portion 58, F-84ce316380, F-c8ad450975).
 *   2026-12-16 — A call's usage row names its server's id (meta.serverId), which a grant's call cap counts
 *     by (security review portion 21, coherence C3).
 *   2026-12-16 — A tool call the far side answers with a JSON-RPC error, or that times out, is that call's
 *     failure (TOOL_FAILED, 502): the shared server is not parked and nobody's pooled session is dropped,
 *     so one user of a node-wide or group server can no longer take its tools from everybody. A server
 *     that does not answer, an HTTP 401 or 403 and a tool listing park it as before (security review
 *     portion 21, F-16a3957368). A call admitted under a grant's call cap is held until its usage row is
 *     written, so calls sent at once no longer pass the cap together (F-9a36855def).
 *   2026-12-15 — The usage row's answerChars is counted by answerTextChars (models/answer-budget.ts), the
 *     count node tools use; this file's own copy is gone (coherence R7). Same numbers.
 *   2026-12-05 — A call this node did not send emits the `mcp-servers` change for its account, so the
 *     account's pages show it without a reload; the usage row carries the label's and the rules' names
 *     and which rule of the classification kept the content.
 *   2026-12-05 — The node as a gateway: an AI's arguments pass the classification before they are
 *     sent (classification/mcp-egress.ts; CLASSIFIED 403, CLASSIFICATION_BUSY 503), the usage row
 *     carries keyed digests of the arguments and the answer and the answer's size (call-digest.ts), and
 *     with mcp.remote_registry_only on a server outside the node's registry is not called or listed
 *     (registry-only.ts; REGISTRY_ONLY 403).
 *   2026-11-02 — A server that takes personal sign-ins (auth per-user-oauth on a node or group server)
 *     spends the caller's own sign-in from mcp_user_credentials and nothing shared; without one the
 *     call is refused SIGN_IN_REQUIRED (403) with the way to sign in, and a 401 from the far side
 *     parks that person's sign-in instead of the server.
 *   2026-10-20 — callTool takes the options as its second argument on the SDK v2 client; listTools() gathers every page (SDK v2 migration step 4a).
 *   2026-10-15 — A failed token renewal refuses the call with UPSTREAM_UNAUTHORIZED; refreshMcpOAuth
 *     has already parked the server in needs_reauth (feature-list audit #9).
 *   v1.9.0 — 2026-10-09 — A parked server's stored lastError and the log line carry the error through
 *     describeUpstreamError: the host and the status, never the endpoint or the upstream's body
 *     (secrets audit 2026-10-09, chapter 2).
 *   v1.8.0 — 2026-10-08 — A call answered 404 for its session (a restarted server) drops the pooled
 *     client and is made once more on a new session, as the MCP transport asks of a client. It was
 *     answered 502 and the server parked, so an agent's first call after any upstream restart failed.
 *   v1.7.0 — 2026-09-26 — A tool list refused as too large drops the list stored before, so no door
 *     answers from an older copy of it; MAX_TOOL_LIST_BYTES is 2 MB, since this node's own list
 *     measured 436,530 bytes; a list cut at the read ceiling (transport.ts MCP_RESPONSE_MAX_BYTES) is
 *     TOOL_LIST_TOO_LARGE, and a call answer cut there is RESPONSE_TOO_LARGE, 502, the server not
 *     parked (secaudit 2026-09, A2-2).
 *   v1.6.0 — 2026-09-24 — `ownerInPerson`: the door says whether the caller is the account holder in
 *     person, and only then does the server's owner pass without a scope. An app grant resolves to
 *     its owner's account and passed as them.
 *   v1.5.0 — 2026-09-24 — `scopes` is required and nothing is assumed when a door leaves it out:
 *     a missing list was read as mcp:use, which the capability door had never proved.
 *   v1.4.0 — 2026-09-24 — listRemoteTools refuses a tool list over MAX_TOOL_LIST_BYTES with
 *     TOOL_LIST_TOO_LARGE, parks the server with the reason, and stores nothing of it.
 *   v1.3.0 — 2026-09-17 — A 508 from the far side is LOOP_DETECTED, answered with 508, and does not
 *     park the server: only that call went round in a circle (hops.ts).
 *   v1.2.0 — 2026-09-16 — No morsel prices. The debit, its refund and the INSUFFICIENT refusal are
 *     gone, because morsels are a pacer and buy nothing; a stored morsel price reads as free.
 *   v1.1.0 — 2026-09-16 — Phase 6: a record naming a peer AIMEAT node is resolved to that peer's
 *     address on EVERY call, so a peering that ends or is demoted stops the calls with it.
 *   v1.0.0 — 2026-09-16 — Phase 1 of the MCP proxy.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type {
  McpServerRecord, McpServerCredential, RemoteToolSnapshot,
} from '../../models/mcp-server-schemas.js';
import { mcpClientPool } from './internal/pool.js';
import { openMcpCredential } from './credential.js';
import { resolveWireAddress, MCP_RESPONSE_MAX_BYTES } from './transport.js';
import { ResponseTooLargeError } from '../../utils/read-capped.js';
import { refreshMcpOAuth, refreshPersonalMcpOAuth } from './oauth.js';
import { takesPersonalSignIn } from '../../models/mcp-server-schemas.js';
import { resolveMcpAccess, applyLockedInput } from './grants.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { emitChange } from '../event-bus.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { describeUpstreamError } from './internal/upstream-error.js';
import { leaveToMcpServer } from '../classification/index.js';
import { callDigestKey, digestOf } from './internal/call-digest.js';
import { registryOnlyCallRefusal } from './internal/registry-only.js';
import { answerTextChars } from '../../models/answer-budget.js';

/**
 * How long a single tool call may take.
 *
 * Separate from the connect deadline: a handshake that stalls is a broken server, and a call that
 * stalls may be a server doing real work. This is the ceiling on how long one of our requests can
 * be held open by somebody else's slowness.
 */
const CALL_TIMEOUT_MS = 60_000;

/**
 * The most this node keeps of one server's tool list, measured as it would be stored.
 *
 * A hundred tools with their full schemas come to 100 to 200 KB, and a peer AIMEAT node is a server
 * too: this node's own list for an agent holding every word measured 436,530 bytes on 2026-09-26,
 * 83% of the 512 KB this ceiling was first set to, so about sixty more tools would have made a peer
 * impossible to attach. 2 MB holds that list four times over. Without a ceiling one attachment
 * decided how much this node stored and then served to every caller the server admits: a single
 * 8 MB description was cached and answered in full. listRemoteTools is the one place a list is
 * stored, so the ceiling holds for every door.
 *
 * It is asked of what the SDK has already read. The read itself stops at MCP_RESPONSE_MAX_BYTES
 * (transport.ts), and a list cut there is refused by the same name.
 */
const MAX_TOOL_LIST_BYTES = 2 * 1024 * 1024;

/** A proxied result. `ok: false` always carries `message`, and `message` is for a person. */
export type RemoteCallResult =
  | { ok: true; content: unknown; structuredContent?: unknown; isError: boolean }
  | { ok: false; code: RemoteCallRefusal; message: string };

export type RemoteCallRefusal =
  | 'SERVER_DISABLED'
  | 'NO_ENCRYPTION_KEY'
  | 'CREDENTIAL_UNREADABLE'
  | 'TRANSPORT_UNSUPPORTED'
  /** The record names a local process and this node does not run those at all. */
  | 'STDIO_DISABLED'
  /** It does run them, but nobody allowlisted this command. */
  | 'STDIO_NOT_ALLOWED'
  /** The record names a peer AIMEAT node this one has no active peering with. */
  | 'PEER_UNKNOWN'
  /** The peering exists but does not carry routing, which is member and genesis only. */
  | 'PEER_NOT_ROUTABLE'
  | 'UNREACHABLE'
  | 'UPSTREAM_UNAUTHORIZED'
  /** The owner's grant does not cover this tool, or its cap or its expiry ran out. */
  | 'NOT_GRANTED'
  /** The operator priced this in money, and a proxied call cannot take payment yet. */
  | 'PRICE_UNSUPPORTED'
  /** An AIMEAT on the far side refused the call because it had already passed through it (hops.ts). */
  | 'LOOP_DETECTED'
  /** The far side's tool list is larger than this node keeps (MAX_TOOL_LIST_BYTES). */
  | 'TOOL_LIST_TOO_LARGE'
  /** One answer passed what this node reads of one (MCP_RESPONSE_MAX_BYTES), so it was cut off. */
  | 'RESPONSE_TOO_LARGE'
  /**
   * The server takes a personal sign-in (auth per-user-oauth) and this person has not signed in, or
   * their sign-in no longer works. Only they can fix it, with their own account at the far side.
   */
  | 'SIGN_IN_REQUIRED'
  /** The arguments hold content the classification keeps on this node (classification/mcp-egress.ts). */
  | 'CLASSIFIED'
  /** The classification check itself failed (a policy or an agent could not be read), so nothing was sent. */
  | 'CLASSIFICATION_BUSY'
  /** The node takes only its operator's servers, and this one was attached by an account or a group. */
  | 'REGISTRY_ONLY'
  | 'TOOL_FAILED';

/**
 * The HTTP status a refusal means, for every door that turns one into a response.
 *
 * WHY THIS EXISTS. Until 2026-09-16 every door answered 502 for every refusal, and 502 says the FAR
 * SIDE failed. So an agent whose grant did not cover a tool was told the server was broken, and the
 * sensible thing for it to do with a 502 is retry, or tell its person the server is down. Both are
 * wrong, and the E2E suite asserted the 502, which pinned the wrong answer in place.
 *
 * The four groups are four different people with four different things to do:
 *   403 — this node refuses THIS caller: a grant does not cover it, or the server is switched off.
 *   402 — it costs money. Kept at 402 while payment cannot be taken yet, because that is the status
 *         that stays true once it can, and a client should not have to learn it twice.
 *   503 — this node cannot serve it until whoever runs it, or owns the server, changes something.
 *   502 — the far side failed, or refused this node's credential. The only group that is its fault.
 *   508 — the call would go round in a circle. The status HTTP names for exactly that, and a client
 *         must not retry it: the same call comes back the same way every time.
 */
export function statusForRemoteRefusal(code: RemoteCallRefusal): number {
  switch (code) {
    case 'LOOP_DETECTED':
      return 508;
    case 'NOT_GRANTED':
    case 'SERVER_DISABLED':
    case 'SIGN_IN_REQUIRED':
    case 'CLASSIFIED':
    case 'REGISTRY_ONLY':
      return 403;
    case 'PRICE_UNSUPPORTED':
      return 402;
    case 'CLASSIFICATION_BUSY':
    case 'NO_ENCRYPTION_KEY':
    case 'CREDENTIAL_UNREADABLE':
    case 'TRANSPORT_UNSUPPORTED':
    case 'STDIO_DISABLED':
    case 'STDIO_NOT_ALLOWED':
    case 'PEER_UNKNOWN':
    case 'PEER_NOT_ROUTABLE':
      return 503;
    case 'UNREACHABLE':
    case 'UPSTREAM_UNAUTHORIZED':
    case 'TOOL_LIST_TOO_LARGE':
    case 'RESPONSE_TOO_LARGE':
    case 'TOOL_FAILED':
      return 502;
  }
}

export interface RemoteCallInput {
  storage: Storage;
  config: AimeatConfig;
  server: McpServerRecord;
  tool: string;
  args: Record<string, unknown>;
  /**
   * The exact principal that asked: a GHII, a GAII or a GEAI.
   *
   * Attribution AND, since phase 2, the subject of the grant lookup. The door above still decides
   * whether the caller may reach this server at all; what happens here is the narrowing the owner
   * wrote for this particular agent.
   */
  caller: string;
  /**
   * The `publisher/filename` of the hosted app that asks (callAuthority reads it from the session). The
   * app's caller name holds no publisher, so a grant written for one publisher's app is matched on this.
   */
  app?: string;
  /** What kind of principal it is, for the usage row. */
  callerKind?: 'owner' | 'agent' | 'app' | 'eco' | 'operator';
  /**
   * Every scope the calling session holds, so the grant check can answer the default case: a
   * caller that is not the server's own owner needs mcp:use. REQUIRED, with no default. It was
   * optional and read as mcp:use when missing, on the reasoning that every door had proved the word
   * already; the capability door proves only work:request, so an agent the owner never gave mcp:use
   * reached the owner's servers through any capability over one. A door states what the session
   * holds (auth/effective-scopes.ts heldScopes for an HTTP session), and nothing is assumed here.
   */
  scopes: string[];
  /**
   * True only when the door proved the caller is the account holder in person (callAuthority in
   * auth/effective-scopes.ts). Only then is the server's own owner spared the scope and any grant.
   * Left out, the caller is not the owner in person, which is every MCP session (an agent) and
   * every path with no session.
   */
  ownerInPerson?: boolean;
  /**
   * Entries for the request's `_meta`, which the MCP protocol carries beside the arguments. The one
   * use is `io.aimeat/mandate`: the check address of a mandate the calling agent shows to the far
   * side (services/mandate/present.ts). Never a credential, and never read back by this node.
   */
  requestMeta?: Record<string, unknown>;
}

/**
 * The hash the tool cache is compared on.
 *
 * Over the NAMES AND SCHEMAS ONLY, in sorted order. A server that reorders its tool list, or that
 * rewords a description, has not changed what any client can do — and telling every live session to
 * re-list because a full stop moved is noise that costs every one of them a round trip.
 */
export function toolCacheHash(tools: RemoteToolSnapshot[]): string {
  const material = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => `${t.name}:${JSON.stringify(t.inputSchema)}`)
    .join('\n');
  return createHash('sha256').update(material).digest('hex');
}

/**
 * What a call authenticates with, and the ciphertext it was opened from (null when none is stored).
 * The ciphertext is what a verdict of the far side is about: parkAndDescribe marks only that one.
 */
interface ResolvedCredential { credential: McpServerCredential | null; sealed: string | null }

/**
 * Open the stored credential, or say why not.
 *
 * `auth: 'none'` legitimately has no credential and is not a failure. Everything else that cannot
 * produce one is, and the server is parked rather than retried: a node with a rotated key answers
 * the owner "reconnect this", which is true and actionable, instead of failing every call forever.
 */
async function resolveCredential(
  storage: Storage, config: AimeatConfig, server: McpServerRecord,
  /** The person the call is for. Read only on a server that takes personal sign-ins. */
  ownerGhii?: string,
): Promise<ResolvedCredential | { refusal: RemoteCallResult }> {
  if (takesPersonalSignIn(server)) return resolvePersonalCredential(storage, config, server, ownerGhii);
  if (server.auth === 'none' || !server.credential) return { credential: null, sealed: server.credential ?? null };

  // Renew BEFORE the call rather than after a 401. A token that dies mid-flight costs a failed
  // call and a parked server, and the owner is told to reconnect something that only needed a
  // renewal. Single-flight inside, and a no-op when the token has time left or never expires.
  const fresh = await refreshMcpOAuth(storage, config, server);
  // The renewal failed and the row is already in needs_reauth. The call is refused rather than
  // sent on the old token: a success on it would set the row back to active (feature-list audit #9).
  if (fresh === 'renewal-failed') {
    return {
      refusal: {
        ok: false,
        code: 'UPSTREAM_UNAUTHORIZED',
        message: `The sign-in to "${server.slug}" could not be renewed. Sign in to it again.`,
      },
    };
  }
  // Detached while the renewal waited for the far side: no row is left to call on.
  if (fresh === 'removed') {
    return {
      refusal: {
        ok: false,
        code: 'SERVER_DISABLED',
        message: `"${server.slug}" was detached while this call was starting, so nothing was sent to it.`,
      },
    };
  }
  if (fresh === null) {
    await storage.setMcpServerStatus(
      server.id, 'needs_reauth', 'The stored credential could not be opened.', server.credential,
    );
    return {
      refusal: {
        ok: false,
        code: 'CREDENTIAL_UNREADABLE',
        message: `The credential for "${server.slug}" cannot be read any more. Connect it again.`,
      },
    };
  }
  const row = fresh;
  if (!row.credential) return { credential: null, sealed: null };

  const opened = openMcpCredential(row.credential, config);
  if (opened === 'no-key') {
    return {
      refusal: {
        ok: false,
        code: 'NO_ENCRYPTION_KEY',
        message: 'This node has no encryption key configured, so it cannot open the stored '
          + 'credential. Set AIMEAT_ENCRYPTION_KEY.',
      },
    };
  }
  if (opened === null) {
    await storage.setMcpServerStatus(
      server.id, 'needs_reauth', 'The stored credential could not be opened.', row.credential,
    );
    return {
      refusal: {
        ok: false,
        code: 'CREDENTIAL_UNREADABLE',
        message: `The credential for "${server.slug}" cannot be read any more. Connect it again.`,
      },
    };
  }
  return { credential: opened, sealed: row.credential };
}

/**
 * The credential for a server that takes personal sign-ins: the one this person signed in with.
 *
 * NO FALLBACK TO ANYTHING SHARED. A person who has not signed in is refused with the way to sign
 * in, rather than handed somebody else's account at the far side, which is the whole defect this
 * mode exists to remove. A dead or unreadable sign-in parks that person's row only.
 */
async function resolvePersonalCredential(
  storage: Storage, config: AimeatConfig, server: McpServerRecord, ownerGhii: string | undefined,
): Promise<ResolvedCredential | { refusal: RemoteCallResult }> {
  const signIn = (why: string): { refusal: RemoteCallResult } => ({
    refusal: {
      ok: false,
      code: 'SIGN_IN_REQUIRED',
      message: `${why} Sign in to "${server.slug}" with your own account: aimeat_mcp_authorize with server "${server.slug}" `
        + 'gives the address to open.',
    },
  });
  const row = ownerGhii ? await storage.getMcpUserCredential(server.id, ownerGhii) : undefined;
  const notSignedIn = `Everyone signs in to "${server.slug}" with their own account, and you have not yet.`;
  if (!ownerGhii || !row) return signIn(notSignedIn);
  if (row.status === 'needs_reauth') return signIn('Your sign-in no longer works.');

  const fresh = await refreshPersonalMcpOAuth(storage, config, server, row);
  if (fresh === 'renewal-failed') return signIn('Your sign-in could not be renewed.');
  // They signed out while the renewal waited: the answer of a person who is not signed in.
  if (fresh === 'removed') return signIn(notSignedIn);
  const sealed = fresh ? fresh.credential : row.credential;
  const opened = fresh ? openMcpCredential(sealed, config) : null;
  if (opened === 'no-key') {
    return {
      refusal: {
        ok: false,
        code: 'NO_ENCRYPTION_KEY',
        message: 'This node has no encryption key configured, so it cannot open the stored '
          + 'credential. Set AIMEAT_ENCRYPTION_KEY.',
      },
    };
  }
  if (!opened) {
    await storage.setMcpUserCredentialStatus(server.id, ownerGhii, 'needs_reauth', 'The stored credential could not be opened.', sealed);
    return signIn('Your stored sign-in cannot be read any more.');
  }
  return { credential: opened, sealed };
}

/**
 * A 401/403 from the far side means the credential is missing or dead, not that the address is wrong.
 *
 * THE STATUS FIRST, THE WORDS SECOND. The SDK's StreamableHTTPError and SseError carry the HTTP
 * status as a number in `.code`, and their message is whatever the far side wrote in the body. Until
 * 2026-09-16 only the message was read, and an AIMEAT node's own /v1/mcp answers 401 with "Authentication
 * required", which contains neither "401" nor "unauthorized". So a server that only needed a token
 * was parked as NOT ANSWERING, and its owner was told the address was wrong when it was right.
 * Found by attaching a sandbox node to itself, not by any test, because every test server here
 * either accepted the call or refused with a message that happened to say "unauthorized".
 */
function isUnauthorized(err: unknown): boolean {
  const status = httpStatusOf(err);
  if (status === 401 || status === 403) return true;
  const m = err instanceof Error ? err.message : String(err);
  return /\b401\b|\b403\b|unauthori[sz]ed|forbidden|authentication required/i.test(m);
}

/**
 * Ask a server what it can do, and cache the answer.
 *
 * Returns the tools and whether the list actually CHANGED, because the caller uses that to decide
 * whether to tell our own clients to re-list. A refresh that found the same twelve tools must not
 * wake every session.
 */
export async function listRemoteTools(
  storage: Storage, config: AimeatConfig, server: McpServerRecord, identity = 'node',
): Promise<
  | { ok: true; tools: RemoteToolSnapshot[]; changed: boolean }
  | { ok: false; code: RemoteCallRefusal; message: string }
> {
  // A server outside the node's registry is not asked anything while the node takes only its own.
  const outside = registryOnlyCallRefusal(config, server);
  if (outside) return outside;

  // On a server that takes personal sign-ins the identity is the person whose sign-in lists them.
  const person = identity === 'node' ? undefined : identity;
  const resolved = await resolveCredential(storage, config, server, person);
  if ('refusal' in resolved) return resolved.refusal as { ok: false; code: RemoteCallRefusal; message: string };

  const wire = await resolveWireAddress(storage, server);
  if (!wire.ok) return wire;

  try {
    const client = await mcpClientPool.acquire(wire.server, resolved.credential, identity, config);
    const listed = await client.listTools();
    const tools: RemoteToolSnapshot[] = listed.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
      ...(t.annotations ? { annotations: t.annotations as Record<string, unknown> } : {}),
    }));
    // Refused before anything is stored, and the server parked with the reason the way a failed
    // look parks it. The client is kept: the server answers, only its list is more than we keep.
    const bytes = Buffer.byteLength(JSON.stringify(tools), 'utf8');
    if (bytes > MAX_TOOL_LIST_BYTES) {
      return refuseToolList(storage, server, `"${server.slug}" lists ${Math.ceil(bytes / 1024)} KB of tools, and this node `
        + `keeps at most ${MAX_TOOL_LIST_BYTES / 1024} KB of one server's list, so nothing was stored.`);
    }
    const hash = toolCacheHash(tools);
    const changed = hash !== server.toolCacheHash;
    await storage.setMcpServerToolCache(server.id, tools, hash);
    await storage.touchMcpServerOk(server.id);
    return { ok: true, tools, changed };
  } catch (err) {
    // The read stopped at its own ceiling: the list is larger than this node reads at all.
    if (isResponseTooLarge(err)) {
      return refuseToolList(storage, server, `"${server.slug}" answered its tool list with more than `
        + `${MCP_RESPONSE_MAX_BYTES / 1024 / 1024} MB at once, which is more than this node reads of one answer, so nothing was stored.`);
    }
    return { ok: false, ...(await parkAndDescribe(storage, server, err, resolved.sealed, person)) };
  }
}

/**
 * A tool list refused as too large: the server is parked with the reason, and the list stored
 * before goes too. A server whose list grew past the ceiling was otherwise served from its older
 * copy by every door that answers from the cache (the REST tools door, the gateway, the flattened
 * tools) until somebody detached it.
 */
async function refuseToolList(
  storage: Storage, server: McpServerRecord, message: string,
): Promise<{ ok: false; code: 'TOOL_LIST_TOO_LARGE'; message: string }> {
  await storage.setMcpServerToolCache(server.id, [], '');
  await storage.setMcpServerStatus(server.id, 'unreachable', message);
  return { ok: false, code: 'TOOL_LIST_TOO_LARGE', message };
}

/**
 * The far side answered 404 to a request that carried a session id: it no longer holds that session
 * (a restart, or the session expired). The SDK carries the HTTP status in `.code`, as it does for 401.
 */
function isSessionGone(err: unknown): boolean {
  return httpStatusOf(err) === 404;
}

/**
 * The HTTP status a client error carries. The SDK v2 client's SdkHttpError carries it in `.status`
 * (its `.code` is the SDK's own error code, a string); SseError, and the v1 errors this code was
 * written against, carry it as a number in `.code`. Undefined when the error is not an HTTP answer.
 */
function httpStatusOf(err: unknown): number | undefined {
  const e = err as { status?: unknown; code?: unknown } | null;
  if (typeof e?.status === 'number') return e.status;
  return typeof e?.code === 'number' ? e.code : undefined;
}

/**
 * The far side answered this one request with a JSON-RPC error (the SDK's ProtocolError: a negative
 * numeric `code` and no HTTP status), or the SDK gave up waiting for its answer (SdkError
 * REQUEST_TIMEOUT). Neither is an HTTP refusal or a transport that does not connect.
 */
function isOneCallsFailure(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown } | null;
  if (typeof e?.status === 'number') return false;
  return (typeof e?.code === 'number' && e.code < 0) || e?.code === 'REQUEST_TIMEOUT';
}

/** The guarded fetch's ceiling was hit (transport.ts, utils/read-capped.ts), not the network. */
function isResponseTooLarge(err: unknown): boolean {
  return err instanceof ResponseTooLargeError || (err as { code?: unknown } | null)?.code === 'RESPONSE_TOO_LARGE';
}

/**
 * Turn a thrown transport error into a parked server and a sentence.
 *
 * The status matters as much as the message: `needs_reauth` is a thing the owner can fix and the
 * panel renders as a button, while `unreachable` is somebody else's outage and ages the server out
 * of discovery without detaching it. Reporting both as "error" would make them the same to a reader
 * and the wrong one actionable.
 */
async function parkAndDescribe(
  storage: Storage, server: McpServerRecord, err: unknown,
  /** The ciphertext the call authenticated with (ResolvedCredential.sealed); a 401 marks that one. */
  spent: string | null,
  /** The person whose own sign-in the call spent, on a server that takes personal sign-ins. */
  person?: string,
  /** True for one tools/call (callRemoteTool); false for a tool listing, which is about the server. */
  oneCall = false,
): Promise<{ code: RemoteCallRefusal; message: string }> {
  const raw = err instanceof Error ? err.message : String(err);

  // The stdio policy attaches its own code, because "this node does not run local processes" and
  // "nobody allowlisted that command" are fixed in two different places.
  const tagged = (err as { code?: unknown }).code;
  if (tagged === 'STDIO_DISABLED' || tagged === 'STDIO_NOT_ALLOWED') {
    return { code: tagged, message: raw };
  }
  if (/cannot run a local MCP server|peer AIMEAT node/i.test(raw)) {
    return { code: 'TRANSPORT_UNSUPPORTED', message: raw };
  }
  // 508 is an AIMEAT on the far side saying this call has already passed through it (hops.ts). The
  // SERVER is not parked and its client is kept: it answers every other call, and only this one went
  // round in a circle. httpStatusOf reads the status wherever the SDK put it, as for 401.
  if (httpStatusOf(err) === 508) {
    return {
      code: 'LOOP_DETECTED',
      // One sentence for both refusals the far side sends with 508: a circle, and a chain too long.
      message: `Calling "${server.slug}" would send this call round in a circle, or through more servers than one call should need, so it was stopped.`,
    };
  }
  // The answer passed what this node reads of one (transport.ts). The server did answer, so it is
  // not parked and its client is kept: only this one answer was more than this node takes.
  if (isResponseTooLarge(err)) {
    return {
      code: 'RESPONSE_TOO_LARGE',
      message: `"${server.slug}" answered with more than ${MCP_RESPONSE_MAX_BYTES / 1024 / 1024} MB at once, which is more than this node reads of one answer.`,
    };
  }
  // What is stored and logged from here on: no endpoint, no upstream body (upstream-error.ts). An
  // upstream that echoes the request's headers would otherwise put the Bearer in the log.
  const told = describeUpstreamError(err);
  // ONE CALL'S OWN FAILURE (security review portion 21, F-16a3957368). A tool call the far side
  // answered with a JSON-RPC error, or one that ran past CALL_TIMEOUT_MS, says something about that
  // call (the tool it named, its arguments, how long its work takes), and the caller chose those. The
  // server's row is shared by everybody a node-wide or group server admits, so such a failure parks
  // nothing and drops nobody's session: the words in the far side's message are never read as a
  // credential problem either. A server that does not answer, an HTTP 401 or 403 on its credential
  // and the tool listing (the operator's probe, the attach and the refresh) still park it.
  if (oneCall && isOneCallsFailure(err)) {
    logger.info('mcp-client: one call failed at the far side; the server is not parked', { server: server.slug, error: told });
    return {
      code: 'TOOL_FAILED',
      message: `"${server.slug}" did not complete this call. Check the tool name and its arguments, or try again later.`,
    };
  }
  if (isUnauthorized(err) && person && takesPersonalSignIn(server)) {
    // One person's account at the far side refused: their sign-in is parked, and the server, which
    // everybody else still reaches with their own, stays as it is. Only the sign-in this call spent:
    // one stored while the call was under way was never refused.
    const marked = await storage.setMcpUserCredentialStatus(server.id, person, 'needs_reauth', told, spent ?? undefined);
    await mcpClientPool.invalidate(server.id, person);
    if (!marked && await storage.getMcpUserCredential(server.id, person)) {
      return {
        code: 'SIGN_IN_REQUIRED',
        message: `"${server.slug}" did not accept the sign-in this call used, and you have signed in again since. Try the call again.`,
      };
    }
    return {
      code: 'SIGN_IN_REQUIRED',
      message: `"${server.slug}" did not accept your sign-in. Sign in again: aimeat_mcp_authorize with server "${server.slug}".`,
    };
  }
  if (isUnauthorized(err)) {
    const marked = await storage.setMcpServerStatus(server.id, 'needs_reauth', told, spent);
    await mcpClientPool.invalidate(server.id);
    if (!marked && await storage.getMcpServer(server.id)) {
      return {
        code: 'UPSTREAM_UNAUTHORIZED',
        message: `"${server.slug}" did not accept the key this call used, and it has been connected again since. Try the call again.`,
      };
    }
    return {
      code: 'UPSTREAM_UNAUTHORIZED',
      // Two different sentences, because they are two different fixes: a server with no credential
      // at all needs one given to it, and a server whose credential was refused needs a new one.
      message: server.credential
        ? `"${server.slug}" did not accept the key this node holds for it. Connect it again.`
        : `"${server.slug}" answered, and it needs a token or a sign-in first.`,
    };
  }
  await storage.setMcpServerStatus(server.id, 'unreachable', told);
  await mcpClientPool.invalidate(server.id);
  // The reason is logged rather than returned: an upstream error string can carry the endpoint,
  // and the endpoint is the one thing this whole design keeps away from callers. Logged as the host
  // and the status only, for the same reason.
  logger.warn('mcp-client: a remote server could not be reached', { server: server.slug, error: told });
  return { code: 'UNREACHABLE', message: `"${server.slug}" could not be reached.` };
}

/**
 * Call one tool on one remote server.
 *
 * The caller has ALREADY decided this principal may do this: access is resolved before this is
 * reached, by the door that knows who is asking. What happens here is the call itself, its
 * attribution and its measurement.
 */
export async function callRemoteTool(input: RemoteCallInput): Promise<RemoteCallResult> {
  const { storage, config, server, tool, args, caller } = input;
  const started = Date.now();

  // The owner is who this is FOR, whoever asked. An agent's call is its owner's usage, the way
  // every other meter in this node collapses a principal to the human it acts for.
  const ownerGhii = server.ownerGhii ?? ownerGhiiOf(caller);

  // What the row says beside the outcome: the digests and what the classification found. Names,
  // codes and digests only; never an argument, an answer, an address or a credential.
  // The server's id, so a grant's call cap counts this server's calls and not another server's of the
  // same slug (grants.ts countRecentCalls; coherence C3).
  const meta: Record<string, unknown> = { serverId: server.id };
  // A call held under its grant's call cap is released when its row is written (grants.ts), in the
  // same synchronous step, so the next call counts it in the row or in the hold and never in neither.
  let releaseHold: (() => void) | undefined;
  const record = (outcome: 'ok' | 'refused' | 'error', reason = '', answerChars = 0): void => {
    recordUsageCall({
      ownerGhii,
      actorGaii: caller,
      actorKind: input.callerKind ?? 'owner',
      surface: 'mcp-remote',
      // slug/tool, never the endpoint: a usage row is read by people and exported.
      coordinate: `${server.slug}/${tool}`,
      outcome,
      reason,
      durationMs: Date.now() - started,
      answerChars,
      meta,
    });
    // A call this node did not send is something the account's pages show, so they read again.
    if (outcome === 'refused') emitChange('mcp-servers', ownerGhii);
    releaseHold?.();
    releaseHold = undefined;
  };

  if (!server.enabled || server.status === 'disabled') {
    record('refused', 'SERVER_DISABLED');
    return {
      ok: false,
      code: 'SERVER_DISABLED',
      message: `"${server.slug}" is switched off.`,
    };
  }

  // The node takes only its operator's servers: one an account or a group attached is not called.
  const outside = registryOnlyCallRefusal(config, server);
  if (outside) {
    meta.detail = outside.message;
    record('refused', outside.code);
    return outside;
  }

  // The owner's narrowing, before anything is spent. A refusal here is `refused` and not `error` in
  // the usage stream on purpose: the system worked, and what it recorded is a demand signal saying
  // which agent wanted which tool it could not have.
  const access = await resolveMcpAccess({
    storage, server, grantee: caller, tool, app: input.app,
    // Required by the type. A caller the compiler never saw (a script, a test) that leaves it out
    // holds nothing, and is refused like one that holds nothing, rather than breaking the call.
    scopes: input.scopes ?? [],
    ownerInPerson: input.ownerInPerson === true,
    // This call is made now, so under a call cap it is held until its row is written (record()).
    hold: true,
  });
  if (!access.allowed) {
    record('refused', access.code);
    return { ok: false, code: 'NOT_GRANTED', message: access.message };
  }
  releaseHold = access.release;
  // The grant's fixed arguments WIN over what the caller sent. "Only in project SUPPORT" is not a
  // suggestion, and a caller supplying its own project must not steer out of the fence.
  const effectiveArgs = applyLockedInput(args, access.lockedInput);

  // The operator's price, when there is one. Refused BEFORE anything reaches the far side, so a call
  // this node cannot take payment for is never made for free by accident.
  const digestKey = await digestKeyFor(storage, config);
  if (digestKey) {
    const d = digestOf(digestKey, effectiveArgs);
    meta.argsDigest = d.digest;
    if (d.cut) meta.argsDigestCut = true;
  }

  const unpaid = priceRefusal(server);
  if (unpaid) {
    record('refused', unpaid.code);
    return unpaid;
  }

  // The classification, at the third place content leaves the node (classification/mcp-egress.ts):
  // an AI's arguments are read with the detection rules, and what the classification keeps here is
  // not sent. Before the credential is opened, so a stopped call spends no token renewal.
  if (config.mcpRemoteClassificationCheck) {
    const verdict = await leaveToMcpServer({ storage, config }, {
      caller, ownerInPerson: input.ownerInPerson === true, app: input.callerKind === 'app',
      scopes: input.scopes ?? [], server: server.slug, tool, args: effectiveArgs,
    });
    if (verdict.label) meta.label = verdict.label;
    if (verdict.rules) meta.rules = verdict.rules;
    // The names as they were at the call, so a page says them without reading the policy again.
    if (verdict.labelName) meta.labelName = verdict.labelName;
    if (verdict.ruleNames) meta.ruleNames = verdict.ruleNames;
    // The rule time budget skipped a rule, so the call went without every rule having read it.
    if (!verdict.stopped && verdict.unchecked) meta.unchecked = true;
    if (verdict.stopped && verdict.because) meta.because = verdict.because;
    if (verdict.stopped) {
      // The sentence the owner reads in their trail: the reason, the label and the rule, no content.
      meta.detail = verdict.message;
      record('refused', verdict.code);
      return { ok: false, code: verdict.code, message: verdict.message };
    }
  }

  const personal = takesPersonalSignIn(server);
  const resolved = await resolveCredential(storage, config, server, ownerGhii);
  if ('refusal' in resolved) {
    const refusal = resolved.refusal as { ok: false; code: RemoteCallRefusal; message: string };
    record('refused', refusal.code);
    return refusal;
  }

  // Whose pooled client: the person's own on a server that takes personal sign-ins, because two
  // people's sessions there hold two different accounts at the far side.
  const identity = personal || server.callerIdentity === 'per-user-oauth' ? ownerGhii : 'node';

  // A peer node is an address this node looks up rather than one somebody typed, and the peering
  // is re-read on every call so a demoted or ended relationship stops the calls with it.
  const wire = await resolveWireAddress(storage, server);
  if (!wire.ok) {
    record('refused', wire.code);
    return { ok: false, code: wire.code, message: wire.message };
  }

  try {
    const callOnce = async () => {
      const client = await mcpClientPool.acquire(wire.server, resolved.credential, identity, config);
      return client.callTool({ name: tool, arguments: effectiveArgs, ...(input.requestMeta ? { _meta: input.requestMeta } : {}) }, { timeout: CALL_TIMEOUT_MS });
    };
    let result: Awaited<ReturnType<typeof callOnce>>;
    try {
      result = await callOnce();
    } catch (err) {
      // 404 on a session is the far side saying it no longer knows it: a restarted server. The MCP
      // transport says the client then starts a new session, so the pooled client goes and the call
      // is made once more on a fresh one. Anything else, or a second failure, is described below.
      if (!isSessionGone(err)) throw err;
      await mcpClientPool.invalidate(server.id, personal ? identity : undefined);
      result = await callOnce();
    }
    await storage.touchMcpServerOk(server.id);

    // isError true is the TOOL saying no, which is a successful proxy of an unsuccessful call. The
    // distinction matters in the usage stream: 'error' there means OUR system failed.
    const isError = result.isError === true;
    if (digestKey) {
      const d = digestOf(digestKey, {
        content: result.content,
        ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
      });
      meta.resultDigest = d.digest;
      if (d.cut) meta.resultDigestCut = true;
    }
    record(isError ? 'refused' : 'ok', isError ? 'TOOL_REFUSED' : '', answerTextChars(result.content));
    return {
      ok: true,
      content: result.content,
      ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
      isError,
    };
  } catch (err) {
    const described = await parkAndDescribe(storage, server, err, resolved.sealed, personal ? ownerGhii : undefined, true);
    record('error', described.code);
    return { ok: false, ...described };
  }
}

/**
 * The node's digest key when the setting is on, or null. A key that cannot be read or made costs the
 * row its digests and never the call.
 */
async function digestKeyFor(storage: Storage, config: AimeatConfig): Promise<Buffer | null> {
  if (!config.mcpRemoteDigests) return null;
  try {
    return await callDigestKey(storage, config.nodeId);
  } catch (err) {
    logger.warn('mcp-client: the digest key could not be read; this call is recorded without digests', { error: String(err) });
    return null;
  }
}

/**
 * Refuse a call this node cannot take payment for, or say nothing.
 *
 * FREE UNLESS THE OPERATOR SAID OTHERWISE, and an owner's own server is never priced at all: a
 * person does not bill themselves.
 *
 * NO MORSELS, EVER. Phase 4 charged a morsel price here with debitBalance, and that treated morsels
 * as money, which CLAUDE.md says they are not: a morsel is a pacer and buys nothing. Ruled again on
 * 2026-09-16. A row stored with a morsel price before that ruling reads as FREE rather than as an
 * error, because refusing every call on it would punish the owners for the operator's old setting;
 * normalizeMcpPrice stops a new one from being written.
 *
 * MONEY is refused by name until a proxied call can go through the shared metered rail, which is
 * where real money moves on this node: a contract the owner accepted, a budget, a receipt, a payout.
 * A second path to move it here would be the parallel mechanism this project keeps deleting.
 */
function priceRefusal(
  server: McpServerRecord,
): { ok: false; code: 'PRICE_UNSUPPORTED'; message: string } | null {
  const price = server.ownership === 'node' ? server.price : null;
  // The stored value may predate the money-only type, so the unit is read as the plain string it is.
  if (!price || (price.unit as string) !== 'money' || price.perCall <= 0) return null;
  return {
    ok: false,
    code: 'PRICE_UNSUPPORTED',
    message: `"${server.slug}" has a price per call, and this node cannot take payment for it yet. `
      + 'Whoever runs this node can make it free until it can.',
  };
}
