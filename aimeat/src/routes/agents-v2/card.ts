/**
 * @file src/routes/agents-v2/card.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an Agent v2 identity publishes about itself, in two documents with two authors.
 *
 *     GET /v1/agents/:gaii/card           — PUBLIC. The node's signed projection. No auth.
 *     GET /v1/agents/:gaii/card/extended  — the agent's own signed card, verbatim. Same owner only.
 *     GET /v1/agents/:gaii/jwks.json      — PUBLIC. The agent's key, which verifies the extended card.
 *     GET /v1/agents/:gaii/card/info      — the same split, as JSON, for a surface that renders it.
 *
 *   WHY TWO DOCUMENTS AND NOT ONE ENDPOINT THAT VARIES. The obvious design is one address that
 *   returns more to an authenticated reader, and it is a cache accident waiting to happen: anything
 *   in front of this node that keys on the URL will eventually hand an anonymous reader a response
 *   built for an owner. Two addresses cannot make that mistake, `/card` is cacheable by anyone, and
 *   this is also the shape A2A settled on (a public card plus an authenticated extended card).
 *
 *   WHY TWO SIGNERS. The stored `cardJws` is the agent's signature over the FULL card, and the agent
 *   is not present when a stranger reads the public one, so it cannot sign a subset on demand. The
 *   extended card is therefore served as the exact bytes that were verified at enrolment, and the
 *   public card is a projection the node signs with its own key — the one `/.well-known/aimeat`
 *   publishes. The two `kid`s are different keys saying different things, and that is correct: the
 *   agent's signature proves possession, the node's says "this agent exists here, with this key".
 *
 *   WHO SEES THE EXTENDED CARD. The owner in person, and any principal acting in that owner's name.
 *   Here `req.auth.owner` IS the right test — the question is "is this the same PERSON's side of the
 *   fence", not "which principal class is calling" — with federated sessions refused, because their
 *   `owner` claim is a remote node's name judged by a different node.
 *
 *   THE PATH TAKES A GAII, url-encoded. A bare agent name is ambiguous across owners on a shared
 *   node, and a public endpoint that guesses which `concierge` you meant is a public endpoint that
 *   sometimes hands out the wrong person's agent. Nobody has to build the string by hand: the card
 *   carries its own `cardUri` and `jwksUri`.
 *
 * @structure registerAgentCardRoutes(router, config, storage)
 * @usage registerAgentCardRoutes(router, config, storage);
 * @version-history
 *   2026-12-26 — A re-issued card is held to the size limits of an arriving card (security review U8).
 *   2026-12-16 — A stored card that names an earlier key than the agent's record (after a rekey, a
 *     device taking the agent over, the end of an approval) is not published: the card, the extended
 *     card, jwks.json and card/info answer 404 NOT_FOUND until the holder of the new key issues the
 *     card again with POST /v1/agents/:gaii/card (services/agent/card.ts cardFollowsKey). Before, the
 *     node went on vouching for the old key, and another node pinned it on first sight (security
 *     review portion 18, coherence C1).
 *   2026-12-16 — POST /v1/agents/:gaii/card refuses with 422 CARD_REJECTED a card whose owner, name,
 *     node, cardUri or jwksUri differ from the agent's record and this node's addresses
 *     (services/agent/card.ts cardIdentityDefects), so the node no longer signs a public card naming
 *     another owner or address (security review portion 18, F-e091deaa96). `:gaii` is read as
 *     Express 5 decoded it: `%25zz` answers 404, not 500 (F-5c3ebffd63).
 *   2026-12-03 — jwks.json lists the agent's pinned ML-DSA-65 key beside the Ed25519 key.
 *   2026-11-15 — The NOT_ENROLLED refusal says "this call", not "this door".
 *   2026-11-13 — cardUri, jwksUri and nodeKeyUri moved to services/agent-card.ts, so the enrolment
 *     offer service no longer imports a route file (structure programme 2026-11, unit 4).
 *   2026-10-21 — isSameOwnerReader asks isAnonymousPrincipal, so the minted anonymous token (which
 *     carries no anonymous claim) never reads an extended card (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.2.0 — 2026-10-19 — The public card (and /card/info's public half) carries `iconUrl`, the absolute
 *     address of the agent's avatar, when it has one (services/agent-avatar.ts).
 *   v1.1.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-08-31 — The public/extended split (spec chapter 4). `/card` becomes the node-signed
 *     public projection and `/card/extended` carries the agent's own bytes; `/card/info` answers with
 *     whichever half the reader is entitled to and says which it gave them. `requestedScopes`, the
 *     description and the webhook stop being world-readable.
 *   v1.0.0 — 2026-08-31 — Initial (Agent v2, V1).
 */
import type { Router, Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { isValidGAII, isForeignPrincipal } from '../../utils/gaii.js';
import {
  readCardJws, verifyCardJws, publicCardProjection, signWithNodeKey, jwkThumbprint, base64KeyToJwkX,
  cardUri, jwksUri, nodeKeyUri, cardIdentityDefects, cardFollowsKey, type PublicAgentCard,
} from '../../services/agent/card.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { emitChange } from '../../services/event-bus.js';
import { getNodeCryptoKeys } from '../../auth/jwt.js';
import type { AgentCard } from '../../models/agent-card.js';
import { logger } from '../../utils/logger.js';
import { readAvatarsOrEmpty } from '../../services/agent/avatar.js';

/**
 * Is this reader on the same side of the fence as the agent's owner?
 *
 * `req.auth.owner` carries the human's account name on every principal that acts for them, which is
 * exactly the question here. Federated sessions are refused: their `owner` is a remote node's name,
 * and a name that means one person here and another somewhere else is not an answer.
 */
function isSameOwnerReader(req: Request, agent: AgentRecord): boolean {
  const auth = req.auth;
  if (!auth || isAnonymousPrincipal(auth) || isForeignPrincipal(auth)) return false;
  return auth.owner === agent.owner;
}

export function registerAgentCardRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  /** Resolve `:gaii` to a carded agent, answering the caller when it cannot. */
  async function loadCarded(req: Request, res: Parameters<Parameters<Router['get']>[1]>[1]): Promise<{ gaii: string; agent: AgentRecord; card: AgentCard } | null> {
    // Express 5 has already decoded the parameter; a second decode threw a URIError (500) on `%25zz`.
    const gaii = req.params.gaii as string;
    if (!isValidGAII(gaii)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'The path must be a full agent identity (agent#owner@node), url-encoded.'));
      return null;
    }
    const agent = await storage.getAgent(gaii);
    // One answer for "no such agent" and "that agent has no card": a public endpoint that
    // distinguishes them tells an unauthenticated caller which names exist.
    if (!agent || !agent.cardJws) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No published card for that agent.'));
      return null;
    }
    const read = readCardJws(agent.cardJws);
    if (!read.ok || !read.card) {
      res.status(500).json(error(config.nodeId, 'CARD_UNREADABLE', 'The stored card cannot be read.'));
      return null;
    }
    // The agent's key changed since this card was signed: the card names a key the agent no longer
    // holds, so it is not published, with the same answer as no card (services/agent/card.ts
    // cardFollowsKey). The holder of the new key issues it again with POST below.
    if (!cardFollowsKey(agent, read.card)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No published card for that agent.'));
      return null;
    }
    return { gaii, agent, card: read.card };
  }

  /**
   * The projection plus, when the node can sign, its signature. The fallback is deliberate and
   * narrow: if the node's keys are not usable from here the document is still true and still worth
   * serving, so it goes out unsigned rather than 500-ing, and the caller can tell which it got
   * because one is a JWS and the other is JSON.
   */
  async function projectionOf(card: AgentCard, gaii: string): Promise<{ projection: PublicAgentCard; jws: string | null }> {
    // The avatar is public by design (services/agent/avatar.ts); a card answers for any reader, so
    // its address is absolute.
    const avatar = (await readAvatarsOrEmpty(storage, [gaii], logger.warn.bind(logger), 'GET /v1/agents/:gaii/card')).get(gaii);
    const iconUrl = avatar ? `${config.baseUrl.replace(/\/+$/, '')}${avatar.url}` : undefined;
    const projection = publicCardProjection(card, nodeKeyUri(config.baseUrl), iconUrl);
    try {
      const { privateKey } = getNodeCryptoKeys();
      const nodeKey = await storage.getNodeKey();
      if (!nodeKey?.publicKey) return { projection, jws: null };
      const kid = await jwkThumbprint(base64KeyToJwkX(nodeKey.publicKey));
      return { projection, jws: await signWithNodeKey(projection, privateKey, kid) };
    } catch (err) {
      // Not silent: an unsigned public card is a weaker document than the one this node promises,
      // and an operator has to be able to find out that it is serving them.
      logger.warn('Public agent card served unsigned: the node key was not usable', { error: String(err) });
      return { projection, jws: null };
    }
  }

  // ── GET /v1/agents/:gaii/card — the PUBLIC card ──
  /**
   * POST /v1/agents/:gaii/card — the agent re-issues its OWN card.
   *
   * WHY THIS HAD TO EXIST. `cardJws` was written in exactly one place, the enrolment route, and
   * never again. The connector signs `skills: []` at enrolment with a comment saying the runtime
   * declares them later — and nothing ever did, so `aimeat_agent_capabilities_report` updated the
   * agent record while the signed card went on asserting nothing, for ever. A card that cannot
   * follow what it describes is a card that stops being true and never says so.
   *
   * WHO RE-SIGNS, AND WHY IT IS THE CONNECTOR. The card is signed by the AGENT's key, which lives
   * on the connector; the node cannot re-issue alone. The alternative considered and rejected was a
   * card carrying a pointer with the mutable half read live — that breaks the one property the card
   * exists for, which is that a stranger can verify it against the published JWKS WITHOUT asking
   * this node. A pointer makes the interesting half unverifiable and leaves the signature asserting
   * only the boring half.
   *
   * IT IS A RE-ISSUE, NOT AN ENROLMENT, and that is the whole security argument. No grant is
   * needed because nothing new is being admitted: the caller is already authenticated as this
   * agent, and the card must be signed by the key ALREADY ON RECORD. A card carrying a different
   * key is refused and pointed at enrolment, so this door can change what an agent SAYS and never
   * who it IS.
   *
   * `issuedAt` moves, deliberately. Nothing pins the card — the A2A trust-on-first-use pin holds
   * `keyX` and `kid`, and `cardUri` is re-read on every sighting (services/a2a/foreign.ts) — so a
   * re-issue under the same key is invisible to a peer that has met this agent before. Checked
   * against that code rather than assumed.
   */
  router.post('/v1/agents/:gaii/card', requireAuth(), requireScope('agent:write'), async (req, res) => {
    // As Express 5 decoded it, once (see loadCarded).
    const gaii = req.params.gaii as string;
    const agent = await storage.getAgent(gaii);
    if (!agent) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
      return;
    }
    // SELF ONLY. An owner cannot re-issue on an agent's behalf either: they do not hold the key, so
    // a card they submitted would have to be signed by something else, and then it is not this
    // agent's card. Same-owner is not enough here; it has to be the agent itself.
    if (req.auth!.sub !== agent.gaii) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'An agent re-issues its own card. Nobody else holds the key it is signed with.'));
      return;
    }
    if (!agent.cardJws || !agent.publicKey) {
      res.status(409).json(error(config.nodeId, 'NOT_ENROLLED',
        'This agent has no card yet. Enrol it first: enrolment admits a key, and this call only replaces what a card says.',
        undefined, undefined,
        [{ description: 'Enrol this agent, which admits its key', method: 'POST', url: '/v1/agents/v2/enrol' }]));
      return;
    }

    const read = readCardJws(req.body?.card, { arriving: true });
    if (!read.ok) {
      res.status(422).json(error(config.nodeId, 'CARD_REJECTED',
        'That card could not be read. The details say which part.', undefined, { defects: read.defects },
        [{ description: 'The card this agent is serving now, for comparison', method: 'GET', url: `/v1/agents/${encodeURIComponent(gaii)}/card` }]));
      return;
    }
    const card = read.card!;
    if (card.gaii !== agent.gaii) {
      res.status(422).json(error(config.nodeId, 'CARD_REJECTED',
        'That card names a different agent than the one it was sent for. Send it to that agent instead.', undefined,
        { card_names: card.gaii, sent_for: agent.gaii },
        [{ description: 'Read the card this agent is serving now', method: 'GET', url: `/v1/agents/${encodeURIComponent(agent.gaii)}/card` }]));
      return;
    }
    // WHO AND WHERE MAY NOT CHANGE HERE EITHER. The node signs the public projection of the card's
    // name, owner, node, cardUri and jwksUri, so they are held to the record and this node by the
    // rule services/agent/card.ts states once (cardIdentityDefects).
    const identityDefects = cardIdentityDefects(card, agent.owner, config.nodeId, config.baseUrl);
    if (identityDefects.length > 0) {
      res.status(422).json(error(config.nodeId, 'CARD_REJECTED',
        'That card changes the name, owner, node or addresses of the agent. Send it again with those parts unchanged.',
        undefined, { defects: identityDefects },
        [{ description: 'The card this agent is serving now, for comparison', method: 'GET', url: `/v1/agents/${encodeURIComponent(agent.gaii)}/card/info` }]));
      return;
    }
    // THE KEY MAY NOT CHANGE HERE. Enrolment is where a key is admitted, and it is grant-gated for
    // exactly that reason; letting this door take a new one would make it a second, ungated way to
    // become somebody else.
    const onRecord = Buffer.from(agent.publicKey, 'base64').toString('base64url');
    if (card.publicKey.x !== onRecord) {
      res.status(409).json(error(config.nodeId, 'KEY_CHANGED',
        'That card contains a different key. A new key is a new identity: re-enrol instead of re-issuing.'));
      return;
    }
    if (!await verifyCardJws(req.body.card as string, card.publicKey)) {
      res.status(422).json(error(config.nodeId, 'CARD_UNSIGNED',
        'That card is not signed by the key it contains. Sign it with the same key the card names, then send it again.',
        undefined, undefined,
        [{ description: 'The key this node holds for you', method: 'GET', url: `/v1/agents/${encodeURIComponent(agent.gaii)}/jwks.json` }]));
      return;
    }

    const issuedAt = new Date().toISOString();
    await storage.updateAgent(agent.gaii, { cardJws: req.body.card as string, cardIssuedAt: issuedAt });
    emitChange('agents');
    res.json(success(config.nodeId, {
      gaii: agent.gaii,
      card_issued_at: issuedAt,
      skills: Array.isArray(card.skills) ? card.skills.length : 0,
    }));
  });

  router.get('/v1/agents/:gaii/card', async (req, res) => {
    const found = await loadCarded(req, res);
    if (!found) return;
    const { projection, jws } = await projectionOf(found.card, found.agent.gaii);
    if (jws) { res.type('application/jose').send(jws); return; }
    res.json(projection);
  });

  // ── GET /v1/agents/:gaii/card/extended — the agent's OWN card, verbatim ──
  router.get('/v1/agents/:gaii/card/extended', async (req, res) => {
    const found = await loadCarded(req, res);
    if (!found) return;
    if (!isSameOwnerReader(req, found.agent)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'The full card is for this agent\'s own account. Read the public card instead, at the address without /extended.'));
      return;
    }
    // The exact bytes that were verified at enrolment. A signature is over bytes, so re-serialising
    // a parse of the payload would produce a document with the same meaning and a broken signature.
    res.set('Cache-Control', 'no-store');
    res.type('application/jose').send(found.agent.cardJws);
  });

  // ── GET /v1/agents/:gaii/jwks.json — the key that verifies the EXTENDED card ──
  router.get('/v1/agents/:gaii/jwks.json', async (req, res) => {
    const found = await loadCarded(req, res);
    if (!found) return;
    // The key is republished from the PINNED card rather than rebuilt from AgentRecord.publicKey,
    // for one reason: the card is what a verifier checks, so the key set has to be the one that
    // verifies it. Reading the two from two sources is how they come to disagree.
    const { kty, crv, x, kid } = found.card.publicKey;
    // And the agent's ML-DSA-65 key once it is pinned (services/identity/internal/pq-assertion.ts), as a JWK of
    // kty AKP (draft-ietf-cose-dilithium), so a verifier of its hybrid assertions finds both keys here.
    const pq = found.agent.pqPublicKey
      ? [{ kty: 'AKP', alg: 'ML-DSA-65', pub: Buffer.from(found.agent.pqPublicKey, 'base64').toString('base64url'), use: 'sig' }]
      : [];
    res.json({ keys: [{ kty, crv, x, kid, use: 'sig', alg: 'EdDSA' }, ...pq] });
  });

  // ── GET /v1/agents/:gaii/card/info — the same split, as JSON ──
  // A convenience for rendering. Anything DECIDING whether to trust the agent reads a JWS and a key
  // set. `extended` says which half the reader was given, so a surface never has to guess whether a
  // missing field is absent or withheld.
  router.get('/v1/agents/:gaii/card/info', async (req, res) => {
    const found = await loadCarded(req, res);
    if (!found) return;
    const extended = isSameOwnerReader(req, found.agent);
    const card = extended ? found.card : (await projectionOf(found.card, found.agent.gaii)).projection;
    if (extended) res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, {
      extended,
      card,
      card_url: cardUri(config.baseUrl, found.gaii),
      extended_card_url: `${cardUri(config.baseUrl, found.gaii)}/extended`,
      jwks_url: jwksUri(config.baseUrl, found.gaii),
      node_key_url: nodeKeyUri(config.baseUrl),
      enrolled_at: extended ? (found.agent.enrolledAt ?? null) : undefined,
    }, [
      { description: 'The public card, signed by this node', method: 'GET', url: `/v1/agents/${encodeURIComponent(found.gaii)}/card` },
      { description: 'The key that verifies the agent\'s own card', method: 'GET', url: `/v1/agents/${encodeURIComponent(found.gaii)}/jwks.json` },
    ]));
  });
}
