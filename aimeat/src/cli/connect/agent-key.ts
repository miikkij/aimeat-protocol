/**
 * @file agent-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connector half of Agent v2 identity: an agent's own Ed25519 key, the card it
 *   signs with it, and the short-lived credentials it mints from it.
 *
 *   WHAT CHANGES ON DISK. A v1 agent stores a ninety-day bearer at
 *   `<AIMEAT_HOME>/tokens/{agent}@{owner}.token`. A v2 agent stores a private key at
 *   `<AIMEAT_HOME>/keys/{agent}@{owner}.key` and no bearer at all. Both are worth protecting — a key
 *   is a credential — but the difference is what a copy is worth over time: the token file is three
 *   months of access to somebody's account, the key file mints one hour at a time from a node that
 *   can stop honouring it the moment the owner says so.
 *
 *   THE TWO DIRECTORIES ARE WHY BOTH PATHS RUN SIDE BY SIDE. `listAllTokens()` finds v1 agents and
 *   `listAllAgentKeys()` finds v2 ones; a daemon that restarts picks up both and neither knows about
 *   the other. Nothing in the v1 path reads this file.
 *
 *   THE CACHE. A minted token is held in memory until shortly before it expires, so a burst of calls
 *   is one signature rather than one per call, and a restart mints fresh. It is deliberately not
 *   written anywhere: a cached bearer on disk is the thing this whole path exists to remove.
 *
 * @structure
 *   - key store: storeAgentKey / getAgentKey / deleteAgentKey / listAllAgentKeys / hasAgentKey
 *   - own credential: isOwnCredential
 *   - crypto: generateAgentKey / signCompact
 *   - credentials: mintAgentToken / resolveToken
 * @usage
 *   const key = await generateAgentKey();
 *   const jws = await signCompact(card, key.privateKey, key.kid);
 *   const token = await resolveToken(agent, owner, nodeUrl);
 * @version-history
 *   2026-12-26 — storeAgentKey records the key as this machine's own credential unless `own: false`,
 *     and isOwnCredential says whether every credential file of an agent is recorded, so the node's
 *     word releases a held command only for a credential this machine wrote (security review U7,
 *     decision item 1; F-305a37f2d7, F-bc236e4794).
 *   2026-12-26 — mintAgentToken reads the node's answer with readText up to 64 kB and gives the fetch a
 *     15 s timeout (security review portion 74, F-3e24e21153). keyPath builds a path only from names
 *     that are one plain path segment (keychain.ts pathSegmentName; F-60fc9865b1).
 *   2026-12-25 — A node that answers AGENT_MOVED is not asked again with the same key, as for a key it
 *     no longer pins (security review portion 53, F-b486fc7b04).
 *   2026-12-03 — mintAgentToken sends assertion_pq: the same payload signed with the agent's ML-DSA-65
 *     key, derived from its Ed25519 seed, naming its public key as `pub` (services/identity/internal/pq-assertion.ts).
 *   2026-11-13 — getConfigDir comes from home-dir.ts, not config.ts, which imports this file
 *     (structure programme 2026-11, unit 4).
 *   v1.3.0 — 2026-10-11 — A key the node refuses as not pinned (`key_not_pinned`) is `KeyRefusedError`,
 *     resolveToken answers null for it, and the refusal is remembered for the life of the process:
 *     one request and one log line, however many calls name the agent. It was read as a failed
 *     attempt and minted again every 30 seconds.
 *   v1.2.0 — 2026-10-09 — storeAgentKey leaves the key file at 0600 and the home and keys/ at 0700 on
 *     every write, not only when it creates them, and the home holds a .gitignore of `*` (secrets
 *     audit 2026-10-09, S4).
 *   v1.1.0 — 2026-09-04 — `resolveToken` tells a failed mint apart from a missing credential:
 *     `MintFailedError` instead of the same null. They were one value, and on a live 62-identity
 *     fleet the node's mint budget ran out during the joining burst and twenty-two agents holding
 *     good keys were told "No stored token. Run: aimeat connect" and stopped for good.
 *   v1.0.0 — 2026-08-31 — Initial (Agent v2, V1).
 */
import { readFileSync, existsSync, unlinkSync, mkdirSync, readdirSync } from 'node:fs';
import { writePrivateFile, ensurePrivateDir } from '../../utils/private-file.js';
import { getConfigDir, prepareConnectorHome } from './home-dir.js';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CompactSign, importJWK, calculateJwkThumbprint, generateKeyPair, exportJWK } from 'jose';
import { getToken } from './keychain.js';
import { parseTokenFilename, pathSegmentName } from './keychain.js';
import { recordOwnCredential, isRecordedCredential, type CredentialKind } from './command-trust.js';
import { readText } from '../../utils/read-capped.js';
import { logger } from '../../utils/logger.js';
import { deriveNodeMlDsaKey, mlDsaJws } from '../../auth/node-pq-key.js';

/** The grant type the node's /v1/agents/v2/token accepts. Kept in step with routes/agents-v2/token.ts. */
export const AGENT_KEY_GRANT = 'urn:aimeat:params:oauth:grant-type:agent-key';

/** Mint a fresh token once fewer than this many seconds of the held one remain. */
const REFRESH_MARGIN_SECONDS = 300;
/** How long a signed assertion is valid. Long enough for one round trip and nothing else. */
const ASSERTION_LIFETIME_SECONDS = 60;
/** The most the token answer may be: a token and its lifetime in the standard envelope, as anchor.ts reads its answer. */
const MINT_ANSWER_MAX_BYTES = 64 * 1024;
/** How long a mint waits for the node's whole answer before the call is a failed mint (MintFailedError). */
const MINT_TIMEOUT_MS = 15_000;

function keysDir(): string {
  const dir = join(getConfigDir(), 'keys');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/** One plain path segment per name (keychain.ts pathSegmentName), so no name places a key elsewhere. */
function keyPath(agent: string, owner: string): string {
  return join(keysDir(), `${pathSegmentName(agent, 'agent')}@${pathSegmentName(owner, 'owner')}.key`);
}

export interface AgentKey {
  /** The private half, base64url. */
  privateKey: string;
  /** The public half, base64url — the `x` of the JWK the card carries. */
  publicKey: string;
  /** RFC 7638 thumbprint, named in the JWS header and in the card. */
  kid: string;
}

/** A fresh Ed25519 keypair for one agent, in the shape a card and an assertion both want. */
export async function generateAgentKey(): Promise<AgentKey> {
  const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  const priv = await exportJWK(pair.privateKey);
  const pub = await exportJWK(pair.publicKey);
  if (!priv.d || !pub.x) throw new Error('Key generation produced an unusable Ed25519 key');
  const kid = await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: pub.x }, 'sha256');
  return { privateKey: priv.d, publicKey: pub.x, kid };
}

/** Sign a JSON payload as a compact JWS with an agent's private key. */
export async function signCompact(payload: unknown, privateKeyBase64Url: string, publicKeyBase64Url: string, kid: string): Promise<string> {
  const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', d: privateKeyBase64Url, x: publicKeyBase64Url }, 'EdDSA');
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'EdDSA', kid })
    .sign(key);
}

/**
 * What is written to disk for one v2 agent: the key halves, their thumbprint, and WHICH IDENTITY ON
 * WHICH NODE they are for. No bearer.
 *
 * The identity is stored rather than derived because the assertion's audience is the node id, and an
 * assertion whose audience is wrong is refused. Deriving it from a filename would mean guessing.
 */
interface StoredKey { privateKey: string; publicKey: string; kid: string; gaii: string; nodeId: string }

/** A key on disk, with the identity it belongs to. */
export interface AgentKeyRecord extends AgentKey { gaii: string; nodeId: string }

/**
 * Write the agent's key, and record it as this machine's own credential (command-trust.ts) unless
 * `own` is false. An enrolment passes `own: false` when the identity whose socket carried the offer
 * holds a credential this machine did not write: the key is still the enrolled agent's, but the
 * node's word on that agent must not release a held command (security review U7, decision item 1).
 */
export async function storeAgentKey(agent: string, owner: string, record: AgentKeyRecord, opts: { own?: boolean } = {}): Promise<void> {
  const doc: StoredKey = {
    privateKey: record.privateKey, publicKey: record.publicKey, kid: record.kid,
    gaii: record.gaii, nodeId: record.nodeId,
  };
  // 0600 in a 0700 folder on every write, not only when created, in a home git ignores (secrets
  // audit 2026-10-09, S4; home-dir.ts).
  prepareConnectorHome(getConfigDir());
  ensurePrivateDir(keysDir());
  writePrivateFile(keyPath(agent, owner), JSON.stringify(doc));
  if (opts.own !== false) recordOwnCredential('key', record.privateKey);
}

/**
 * True when this machine wrote the credential it serves the agent with: at least one of its key
 * (`keys/`) and its bearer (`tokens/`) is on disk, and every one that is has its hash in the machine's
 * record (command-trust.ts recordOwnCredential, adoptExistingCredentials). A file that cannot be read,
 * or a name that is not one path segment, is not own. Only the node's word on a held command asks
 * this (program-report.ts, enrolment.ts); serving the agent does not.
 */
export async function isOwnCredential(agent: string, owner: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  try {
    const present: Array<{ kind: CredentialKind; secret: string | null }> = [];
    if (hasAgentKey(agent, owner)) present.push({ kind: 'key', secret: (await getAgentKey(agent, owner))?.privateKey ?? null });
    const token = await getToken(agent, owner);
    if (token) present.push({ kind: 'token', secret: token });
    return present.length > 0 && present.every(p => p.secret !== null && isRecordedCredential(p.kind, p.secret, env));
  } catch (err) {
    logger.warn('agent-key: the credential of this agent could not be read, so it is not counted as this machine\'s own', { agent, owner, error: String(err) });
    return false;
  }
}

export async function getAgentKey(agent: string, owner: string): Promise<AgentKeyRecord | null> {
  const p = keyPath(agent, owner);
  if (!existsSync(p)) return null;
  try {
    const doc = JSON.parse(readFileSync(p, 'utf-8')) as StoredKey;
    if (!doc.privateKey || !doc.publicKey || !doc.kid || !doc.gaii || !doc.nodeId) return null;
    return { privateKey: doc.privateKey, publicKey: doc.publicKey, kid: doc.kid, gaii: doc.gaii, nodeId: doc.nodeId };
  } catch (err) {
    logger.warn('agent-key: unreadable key file, skip', { error: String(err) });
    return null;
  }
}

export function hasAgentKey(agent: string, owner: string): boolean {
  return existsSync(keyPath(agent, owner));
}

export async function deleteAgentKey(agent: string, owner: string): Promise<boolean> {
  const p = keyPath(agent, owner);
  if (!existsSync(p)) return false;
  unlinkSync(p);
  tokenCache.delete(`${agent}@${owner}`);
  refusedKeys.delete(`${agent}@${owner}`);
  return true;
}

export interface StoredAgentKey { agent: string; owner: string; key: AgentKeyRecord }

/**
 * Every v2 agent this machine holds a key for. The parallel of listAllTokens(): a restarting daemon
 * reads both directories and serves the union, so an owner with one of each does not have to know
 * which is which.
 */
export async function listAllAgentKeys(): Promise<StoredAgentKey[]> {
  let entries: string[];
  try {
    entries = readdirSync(keysDir());
  } catch (err) {
    logger.warn('agent-key: keys directory unreadable', { error: String(err) });
    return [];
  }
  const out: StoredAgentKey[] = [];
  for (const name of entries) {
    if (!name.endsWith('.key')) continue;
    // Same `{agent}@{owner}` grammar as the token files, so one parser answers for both.
    const parsed = parseTokenFilename(`${name.slice(0, -'.key'.length)}.token`);
    if (!parsed) continue;
    const key = await getAgentKey(parsed.agent, parsed.owner);
    if (!key) continue;
    out.push({ agent: parsed.agent, owner: parsed.owner, key });
  }
  return out;
}

// ── Credentials ──────────────────────────────────────────────────────────────

interface CachedToken { token: string; expiresAtMs: number }
const tokenCache = new Map<string, CachedToken>();

/**
 * Keys the node refused as not pinned, for the life of this process: `agent@owner` → that key's id.
 *
 * A VERDICT IS REMEMBERED. Every loopback call that names an agent resolves its token, so without
 * this a refused key cost one request and one log line per call: a runtime reading its roster as
 * that agent sent one every 30 seconds, and the start logged the refusal twice 6 ms apart (the
 * shared-socket attempt, then the private one). Measured by a two-connector run on 2026-10-11.
 * In memory only: a restart asks the node once more, which is the right time to ask again.
 */
const refusedKeys = new Map<string, string>();

/**
 * Exchange the agent's key for a short-lived credential. One signed assertion, one POST, one token.
 * Throws with the node's own message on a refusal — the caller (the tunnel client's getToken) turns
 * a null or a throw into the "run aimeat connect" guidance, and a wrong answer here should not look
 * like a network blip.
 *
 * The answer is read up to 64 kB and within `timeoutMs` (15 s): a node that sends more, or does not
 * finish, gives a throw, which resolveToken turns into MintFailedError, so one node cannot fill the
 * daemon's memory or hold every call of its agent (security review portion 74, F-3e24e21153).
 */
export async function mintAgentToken(
  nodeUrl: string, key: AgentKeyRecord, opts: { timeoutMs?: number } = {},
): Promise<{ token: string; expiresInSeconds: number }> {
  const now = Math.floor(Date.now() / 1000);
  const assertion = await signCompact({
    sub: key.gaii,
    aud: key.nodeId,
    iat: now,
    exp: now + ASSERTION_LIFETIME_SECONDS,
    jti: randomUUID(),
  }, key.privateKey, key.publicKey, key.kid);
  // The post-quantum half: the same payload signed with the agent's ML-DSA-65 key, derived from its
  // Ed25519 seed, which names its public key in `pub` so the node can pin it on first sight
  // (services/identity/internal/pq-assertion.ts). The node requires it once pinned.
  const pq = deriveNodeMlDsaKey(Buffer.from(key.privateKey, 'base64url').toString('base64'));
  const assertionPq = mlDsaJws(pq, { kid: pq.kid, pub: pq.publicJwk.pub }, assertion.split('.')[1]);

  const res = await fetch(`${nodeUrl.replace(/\/+$/, '')}/v1/agents/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify({ grant_type: AGENT_KEY_GRANT, assertion, assertion_pq: assertionPq }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? MINT_TIMEOUT_MS),
  });
  const text = await readText(res, MINT_ANSWER_MAX_BYTES);
  let body: { access_token?: string; expires_in?: number; error?: { code?: string; message?: string; details?: { reason?: string } } } | null;
  // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer: the node did not send JSON, and the status below is what the caller needs
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok || !body?.access_token) {
    const message = body?.error?.message ?? `Token exchange failed (${res.status})`;
    const refusedKey = res.status === 401 && body?.error?.details?.reason === 'key_not_pinned';
    // The agent moved with its person, and signs in on the new home from now on.
    const movedAway = res.status === 403 && body?.error?.code === 'AGENT_MOVED';
    if (refusedKey || movedAway) throw new KeyRefusedError(key.gaii, message);
    throw new Error(message);
  }
  return { token: body.access_token, expiresInSeconds: body.expires_in ?? 3600 };
}

/**
 * The node no longer accepts this key: no key is pinned for the agent, or another one is, or the
 * agent moved with its person to another node (403 AGENT_MOVED).
 *
 * A VERDICT, NOT A FAILED ATTEMPT. The owner moved the agent to another connector, or it was
 * enrolled again somewhere else, and no later attempt with this key can succeed. Its own type for
 * the reason MintFailedError has one: the caller's next move differs. A connector whose agent had
 * moved away read this as a passing failure, reported the agent as reachable over direct HTTP and
 * minted again every 30 seconds for as long as it ran (measured by a two-connector run,
 * 2026-10-11). Only a node that says `key_not_pinned` or `AGENT_MOVED` produces it, so against an
 * older node the connector behaves as it did.
 */
export class KeyRefusedError extends Error {
  constructor(public readonly gaii: string, message: string) {
    super(message);
    this.name = 'KeyRefusedError';
  }
}

/**
 * A credential could not be minted right now, and the key is fine.
 *
 * Its own type because the caller's next move depends on the difference: no credential at all is
 * terminal and needs a person, while a mint that failed is transient and needs another attempt.
 * Collapsing the two into `null` is what left twenty-two agents down holding good keys.
 */
export class MintFailedError extends Error {
  constructor(public readonly agent: string, public readonly cause: unknown) {
    super(`Could not mint a credential for ${agent} right now.`);
    this.name = 'MintFailedError';
  }
}

/**
 * The token to use for this agent right now.
 *
 * A v2 agent (one with a key on disk) mints, and holds the result in memory until shortly before it
 * expires. A v1 agent reads its stored bearer, exactly as before. Every caller in the daemon goes
 * through here so neither has to know which kind it is holding.
 *
 * TWO WAYS TO COME BACK EMPTY, AND THEY ARE NOT THE SAME NEWS. Null means there is no credential:
 * no key, no stored bearer, and no amount of waiting will produce one. A throw means there IS a
 * credential and it could not be used this second — the node was busy, the network blinked. Callers
 * must keep them apart, because the remedy for the first is a person and the remedy for the second
 * is a few seconds.
 */
export async function resolveToken(agent: string, owner: string, nodeUrl: string): Promise<string | null> {
  const key = await getAgentKey(agent, owner);
  if (!key) return getToken(agent, owner);

  const cacheKey = `${agent}@${owner}`;
  // A key the node already refused as not pinned is not presented again: no request, no log line.
  // Matched on the key's own id, so a new key for the same agent (a later enrolment) is tried.
  if (refusedKeys.get(cacheKey) === key.kid) return null;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - Date.now() > REFRESH_MARGIN_SECONDS * 1000) return cached.token;

  try {
    const minted = await mintAgentToken(nodeUrl, key);
    tokenCache.set(cacheKey, { token: minted.token, expiresAtMs: Date.now() + minted.expiresInSeconds * 1000 });
    return minted.token;
  } catch (err) {
    // THE ONE REFUSAL THAT IS NULL: the node said this key is not the agent's any more. That is "no
    // credential, and waiting will not produce one", which is what null means to every caller.
    if (err instanceof KeyRefusedError) {
      refusedKeys.set(cacheKey, key.kid);
      logger.warn('agent-key: the node no longer accepts this agent\'s key; it moved to another connector or was enrolled again', { agent, owner });
      return null;
    }
    // THROWN, NOT NULL. A key-holder that could not mint right now is not an agent with no
    // credential, and returning the same value for both told the tunnel client the wrong story: it
    // stopped for good with "No stored token. Run: aimeat connect" while the key on disk was
    // perfectly good, and it never tried again. Measured on a real fleet on 2026-09-04 — the node's
    // per-minute mint budget was spent by other traffic, 22 agents went down, and none came back
    // without a restart. The one call that legitimately answers null is the v1 path above, where
    // there genuinely is no file.
    logger.warn('agent-key: could not mint a credential', { agent, error: String(err) });
    throw new MintFailedError(agent, err);
  }
}

/**
 * Hold a credential the node has just handed us — the one enrolment returns. Without this the
 * daemon would immediately sign a second assertion for a token it is already holding.
 */
export function cacheToken(agent: string, owner: string, token: string, expiresInSeconds: number): void {
  tokenCache.set(`${agent}@${owner}`, { token, expiresAtMs: Date.now() + expiresInSeconds * 1000 });
}

/** Drop a cached credential — after a revocation, or when an agent is removed. */
export function forgetCachedToken(agent: string, owner: string): void {
  tokenCache.delete(`${agent}@${owner}`);
}
