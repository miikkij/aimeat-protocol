/**
 * @file src/services/agent/card.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The crypto half of the Agent v2 card: read a compact JWS, verify it against the key
 *   it carries, and publish that key as a JWKS.
 *
 *   TWO VERIFICATIONS THAT LOOK ALIKE AND ARE NOT.
 *     - At ENROLMENT the node has no key yet, so the card is verified against the key INSIDE it.
 *       That proves possession of the private half and nothing else: it says "whoever wrote this
 *       document holds this key", which is exactly what TOFU pinning needs and exactly what it is
 *       worth. The owner's button press is the authority; the signature is the binding.
 *     - AFTERWARDS the node has the pinned key, and that is the one to verify against. Verifying a
 *       later card against its own embedded key again would let anyone with a keypair replace the
 *       agent's identity, which is the whole hole this file exists to keep shut.
 *   `verifyCardJws` therefore takes the expected key explicitly, and the caller says which case it
 *   is in. There is no default, because the default would be the wrong one half the time.
 *
 *   WHY THE RAW JWS IS KEPT. What is served at /v1/agents/:name/card is the exact bytes that were
 *   verified. A re-serialisation of a parse of them is a different document with the same meaning,
 *   and a signature is over bytes.
 *
 * @structure
 *   - cardUri / jwksUri / nodeKeyUri — where this node serves a card, its key set and the node key
 *   - cardIdentityDefects — the card's identity and addresses held to the owner and this node
 *   - cardFollowsKey — whether the stored card names the key on the agent's record
 *   - jwkThumbprint / ed25519Jwk / base64KeyToJwkX — key shapes
 *   - readCardJws — parse a compact JWS without trusting it
 *   - verifyCardJws — verify against a NAMED key
 *   - buildJwks — the published key set
 *   - publicCardProjection / signWithNodeKey — the public half, and who signs it
 * @usage
 *   const read = readCardJws(jws);
 *   const ok = await verifyCardJws(jws, read.card.publicKey);
 * @version-history
 *   2026-12-26 — readCardJws holds an arriving card to a size (`arriving`, CARD_LIMITS); a stored one is
 *     read whatever its size (security review U8, F-8c0e93be04).
 *   2026-12-16 — cardFollowsKey: a stored card whose key is not the record's is not published, so a key
 *     change stops the node vouching for the old key until the new holder issues the card again
 *     (security review portion 18, coherence C1).
 *   2026-12-16 — cardIdentityDefects: the owner, node and identity checks the enrolment route makes,
 *     plus cardUri and jwksUri held to this node's own addresses; the card re-issue asks it, so the
 *     node no longer signs a public card naming another owner, name, node or address (security
 *     review portion 18, F-e091deaa96).
 *   2026-11-13 — cardUri, jwksUri and nodeKeyUri moved here unchanged from routes/agents-v2/card.ts, so
 *     the enrolment offer service no longer imports a route file (structure programme 2026-11, unit 4).
 *   v1.2.0 — 2026-10-19 — The public projection carries `iconUrl`, the absolute address of the agent's
 *     avatar, when the caller passes one (services/agent-avatar.ts; the avatar is public by design).
 *   v1.1.0 — 2026-08-31 — The public projection and its signer. Two documents, two authors: the
 *     agent signs the full card, the node signs the public subset, and the two `kid`s are different
 *     keys saying different things on purpose.
 *   v1.0.0 — 2026-08-31 — Initial (Agent v2, V1).
 */
import { CompactSign, compactVerify, importJWK, calculateJwkThumbprint, decodeProtectedHeader, type JWK } from 'jose';
import { validateAgentCard, type AgentCard, type AgentCardKey, type CardDefect, type RunMode } from '../../models/agent-card.js';
import { buildGAII } from '../../utils/gaii.js';

/** Where this node serves an agent's card and key set. Used by the routes and by the enrolment offer. */
export function cardUri(baseUrl: string, gaii: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/v1/agents/${encodeURIComponent(gaii)}/card`;
}
export function jwksUri(baseUrl: string, gaii: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/v1/agents/${encodeURIComponent(gaii)}/jwks.json`;
}
/** Where the key that signs the PUBLIC projection is published. Already served, not a new endpoint. */
export function nodeKeyUri(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/.well-known/aimeat`;
}

/**
 * What a card says about WHO the agent is and WHERE it lives, held to what this node knows. A card's
 * `gaii`, `name`, `owner`, `node`, `cardUri` and `jwksUri` are claims like every other field in it,
 * and the node signs the public projection of them (publicCardProjection), so a card that names
 * another owner, another node or an address the agent controls would go out under this node's key.
 *
 * `owner` is the account the card must belong to (the grant's owner at enrolment, the record's owner
 * at a re-issue). The identity is resolved by the node itself from the card's name, that owner and
 * this node; `cardUri` and `jwksUri` must be the addresses this node serves for that identity.
 * Empty when everything matches.
 */
export function cardIdentityDefects(card: AgentCard, owner: string, nodeId: string, baseUrl: string): CardDefect[] {
  const defects: CardDefect[] = [];
  if (card.owner !== owner) {
    defects.push({ field: 'owner', reason: 'The card names a different owner than the account this agent belongs to.' });
  }
  if (card.node !== nodeId) {
    defects.push({ field: 'node', reason: `The card is for node "${card.node}", not this one.` });
  }
  const expectedGaii = buildGAII(card.name, owner, nodeId);
  if (card.gaii !== expectedGaii) {
    defects.push({ field: 'gaii', reason: 'The card\'s identity does not match its own name, owner and node.' });
  }
  if (card.cardUri !== cardUri(baseUrl, expectedGaii)) {
    defects.push({ field: 'cardUri', reason: 'Must be the address this node serves the agent\'s card at.' });
  }
  if (card.jwksUri !== jwksUri(baseUrl, expectedGaii)) {
    defects.push({ field: 'jwksUri', reason: 'Must be the address this node serves the agent\'s key set at.' });
  }
  return defects;
}

/**
 * Does the stored card name the key on the agent's record? A key change (a rekey, a device taking the
 * agent over, the end of an approval) writes a new key and cannot write a new card: the card is signed
 * by the agent's own key, which the node does not hold. A card that names an earlier key is not
 * published (routes/agents-v2/card.ts), because the node would vouch, under its own key, for a key
 * nobody may use as the agent any more, and another node would pin it on first sight
 * (services/a2a/foreign.ts). The holder of the new key publishes a card again with POST
 * /v1/agents/:gaii/card, which takes a card whose key is the record's.
 */
export function cardFollowsKey(agent: { publicKey?: string | null }, card: Pick<AgentCard, 'publicKey'>): boolean {
  return !!agent.publicKey && card.publicKey.x === base64KeyToJwkX(agent.publicKey);
}

/** The RFC 7638 thumbprint of an Ed25519 public key given as raw base64url. */
export async function jwkThumbprint(xBase64Url: string): Promise<string> {
  return calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: xBase64Url }, 'sha256');
}

/** An Ed25519 verification JWK from the raw public key, base64url. */
export function ed25519Jwk(xBase64Url: string, kid: string): JWK {
  return { kty: 'OKP', crv: 'Ed25519', x: xBase64Url, kid, use: 'sig', alg: 'EdDSA' };
}

/**
 * The base64 an AgentRecord.publicKey holds, as the base64url a JWK wants. Agent and owner keys have
 * been stored base64 since the first release; the JWK encoding is base64url. One conversion, in one
 * place, so no route has to remember which of the two it is holding.
 */
export function base64KeyToJwkX(publicKeyBase64: string): string {
  return Buffer.from(publicKeyBase64, 'base64').toString('base64url');
}

export interface ReadCardResult {
  ok: boolean;
  /** Present only when the JWS parsed AND the payload is a well-formed card. */
  card?: AgentCard;
  /** Everything wrong, in the machine-readable shape the enrolment route returns verbatim. */
  defects: CardDefect[];
  /** The JWS protected header's `kid`, when the header parsed. */
  kid?: string;
}

/**
 * What a card may hold when it arrives. The card is kept as it was sent and is read with the agent's
 * record in every list of agents. A real card is a few kB.
 */
const CARD_LIMITS = { jwsChars: 64_000, listItems: 200, itemChars: 256, nameChars: 256, descriptionChars: 10_000 } as const;

/** What an arriving card holds too much of, or holds as something other than text. */
function cardSizeDefects(card: AgentCard): CardDefect[] {
  const defects: CardDefect[] = [];
  for (const field of ['skills', 'modalities', 'requestedScopes'] as const) {
    if (card[field].length > CARD_LIMITS.listItems || card[field].some(item => item.length > CARD_LIMITS.itemChars)) {
      defects.push({ field, reason: `At most ${CARD_LIMITS.listItems} items of at most ${CARD_LIMITS.itemChars} characters each.` });
    }
  }
  for (const [field, max] of [['displayName', CARD_LIMITS.nameChars], ['description', CARD_LIMITS.descriptionChars]] as const) {
    const value: unknown = card[field];
    if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > max)) {
      defects.push({ field, reason: `If present, text of at most ${max} characters.` });
    }
  }
  return defects;
}

/**
 * Parse a compact JWS and validate its payload as a card. NOTHING here is trusted: no signature is
 * checked, so the result is "what this document claims", to be verified next.
 *
 * `arriving`: the card is about to be stored, so it is held to CARD_LIMITS. A stored card is read
 * without it, whatever its size.
 */
export function readCardJws(jws: unknown, opts: { arriving?: boolean } = {}): ReadCardResult {
  if (typeof jws !== 'string' || jws.trim() === '') {
    return { ok: false, defects: [{ field: 'card', reason: 'Required: the card as a compact JWS string.' }] };
  }
  if (opts.arriving && jws.length > CARD_LIMITS.jwsChars) {
    return { ok: false, defects: [{ field: 'card', reason: `At most ${CARD_LIMITS.jwsChars} characters; this one has ${jws.length}. Name fewer skills, or describe them more briefly.` }] };
  }
  const parts = jws.split('.');
  if (parts.length !== 3) {
    return { ok: false, defects: [{ field: 'card', reason: 'Not a compact JWS: expected three dot-separated segments.' }] };
  }
  let header: { alg?: string; kid?: string };
  try {
    header = decodeProtectedHeader(jws) as { alg?: string; kid?: string };
  } catch {
    // The exception IS the answer: an unreadable header means this is not a card.
    return { ok: false, defects: [{ field: 'card', reason: 'The JWS protected header is not readable.' }] };
  }
  if (header.alg !== 'EdDSA') {
    return { ok: false, defects: [{ field: 'card.alg', reason: 'The JWS must be signed with EdDSA (Ed25519).' }], kid: header.kid };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
  } catch {
    // The exception IS the answer: a payload that is not JSON cannot be a card.
    return { ok: false, defects: [{ field: 'card', reason: 'The JWS payload is not JSON.' }], kid: header.kid };
  }
  const validated = validateAgentCard(payload);
  if (!validated.ok) return { ok: false, defects: validated.defects, kid: header.kid };
  if (header.kid && header.kid !== validated.card!.publicKey.kid) {
    return {
      ok: false,
      defects: [{ field: 'card.kid', reason: 'The JWS header names a different key than the card carries.' }],
      kid: header.kid,
    };
  }
  const tooLarge = opts.arriving ? cardSizeDefects(validated.card!) : [];
  if (tooLarge.length > 0) return { ok: false, defects: tooLarge, kid: header.kid };
  return { ok: true, card: validated.card, defects: [], kid: header.kid };
}

/**
 * Verify a compact JWS against a NAMED Ed25519 key. False on anything at all — a bad signature, a
 * key that will not import, an algorithm that is not EdDSA. A verification failure is not an
 * exceptional condition here; it is one of the two answers, and the caller has a refusal for it.
 */
export async function verifyCardJws(jws: string, key: Pick<AgentCardKey, 'x'>): Promise<boolean> {
  try {
    const publicKey = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: key.x }, 'EdDSA');
    await compactVerify(jws, publicKey, { algorithms: ['EdDSA'] });
    return true;
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- false here means "did not verify", which is an answer
    return false;
  }
}

/** The published key set for one agent: exactly the key its card is signed with. */
export function buildJwks(xBase64Url: string, kid: string): { keys: JWK[] } {
  return { keys: [ed25519Jwk(xBase64Url, kid)] };
}

// ── The public projection ────────────────────────────────────────────────────

/**
 * The `spec` of a public card. DELIBERATELY not `aimeat.agent-card/v1`.
 *
 * A public card is a different document with a different author. The agent's card is signed by the
 * agent and says "I am this, and I hold this key"; the public card is a subset signed by the NODE
 * and says "this agent exists here, with this key". Giving both the same `spec` would invite a
 * reader to validate one against the other's schema and to mistake the node's word for the agent's.
 */
export const AGENT_CARD_PUBLIC_SPEC = 'aimeat.agent-card-public/v1';

/**
 * What anyone may read about an agent without being its owner: enough to find it, address it and
 * verify anything it later signs. Everything an owner would not publish about their own agent —
 * what it ASKED to be allowed to do, its description, its webhook — is absent, and absent by
 * construction rather than by a caller remembering to strip it.
 */
export interface PublicAgentCard {
  spec: typeof AGENT_CARD_PUBLIC_SPEC;
  gaii: string;
  name: string;
  owner: string;
  node: string;
  displayName?: string;
  runtime: { platform: string; version?: string };
  runMode: RunMode;
  skills: string[];
  modalities: string[];
  publicKey: AgentCardKey;
  jwksUri: string;
  cardUri: string;
  /** Where the key that signed THIS document is published, so the projection verifies on its own. */
  nodeKeyUri: string;
  /**
   * The absolute address of the agent's avatar (GET /v1/agents/:gaii/avatar.svg), absent when it has
   * none. Not part of the agent's own signed card: the node reads it from the `agent.avatar` record,
   * which is public by design (services/agent/avatar.ts), as the A2A card's field of the same name.
   */
  iconUrl?: string;
  issuedAt: string;
}

/**
 * The public half of a card. A pure function of the agent's own card, so the same projection serves
 * the public endpoint here and the A2A card an exporter will need later — one decision about what is
 * public, in one place, rather than one per surface.
 *
 * `skills` passes through whole. There is no mechanism today for an owner to mark one skill private,
 * so every skill an agent declares is public; when that mechanism exists, this is the line it
 * changes and nothing else has to move.
 */
export function publicCardProjection(card: AgentCard, nodeKeyUri: string, iconUrl?: string): PublicAgentCard {
  return {
    spec: AGENT_CARD_PUBLIC_SPEC,
    gaii: card.gaii,
    name: card.name,
    owner: card.owner,
    node: card.node,
    ...(card.displayName ? { displayName: card.displayName } : {}),
    runtime: card.runtime,
    runMode: card.runMode,
    skills: card.skills,
    modalities: card.modalities,
    publicKey: card.publicKey,
    jwksUri: card.jwksUri,
    cardUri: card.cardUri,
    nodeKeyUri,
    ...(iconUrl ? { iconUrl } : {}),
    issuedAt: card.issuedAt,
  };
}

/**
 * Sign a projection with the NODE's own key — the one `/.well-known/aimeat` publishes and federation
 * already verifies with. Not a new key and not a hierarchy: the node has exactly one signing
 * identity, and this is it saying "this agent exists here".
 *
 * The agent cannot sign this. Its signature is over the full card's bytes and the agent is not
 * present when somebody reads the public one, so a subset it never signed can only carry the
 * signature of whoever produced the subset.
 */
export async function signWithNodeKey(payload: unknown, privateKey: CryptoKey, kid: string): Promise<string> {
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'EdDSA', typ: 'aimeat-agent-card-public+jws', kid })
    .sign(privateKey);
}
