/**
 * @file src/middleware/relay-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The receiving half of relay control: can a node refuse a relay it does not want?
 *
 *   Until now it could not. `allowRouting` is read on the SENDER, when it decides whether to forward
 *   — so an operator who demoted a peer to stop it relaying achieved nothing, and Stage B measured
 *   exactly that on 2026-09-02. Both directions are enforced now and neither replaced the other:
 *   the sender still decides what IT relays outward, and this decides what arrives.
 *
 *   IT IS GLOBAL BECAUSE A RELAY TARGETS ANY PATH. `POST /v1/federation/route` on the relaying node
 *   turns into an ordinary HTTP call to any endpoint on the receiver, so there is no one route to
 *   put this on. It runs before every route and after the rate limiter, which is deliberate: a
 *   signature verification is work, and work done before the rate limiter is work an unlimited
 *   caller can spend for you.
 *
 *   WHAT IT DOES NOT DO. It does not authenticate the request. A relayed call still carries whatever
 *   credentials it carried, and every route's own auth still runs. This answers one question only:
 *   is this node willing to be relayed to by that peer.
 *
 *   THE MISSING-CLAIM CASE IS A SETTING, AND THE SETTING'S OWN WORDS SAY WHAT IT IS WORTH.
 *   `optional` (an explicit setting; the default is `required` from 3.20.0) lets a request through
 *   when it carries no claim at all, because a peer running older software sends none and refusing
 *   would break its relays. That is a migration position and not protection: a peer that does not
 *   want to be refused can simply omit the header. `required` is the protection. Between them sits the one
 *   thing `optional` CAN promise honestly — a peer that has ever presented a valid claim is
 *   remembered as able to sign one, and an unclaimed relay from that peer is refused from then on.
 *   So the downgrade is closed for every peer that has updated, and only genuinely old peers pass.
 *   `optional` goes in 4.0.0 (RELAY_CLAIM_OPTIONAL_REMOVED_IN): from that release effectiveRelayClaim
 *   answers `required` whatever the node or the peer says. Until then a peer can carry its own answer,
 *   read here before the node's (services/relay-claim-policy.ts), and an unclaimed relay let through
 *   answers with the Deprecation headers (services/deprecation.ts).
 * @structure relayGate(config, storage, peers) -> express.RequestHandler
 * @usage app.use(relayGate(config, storage, services.peers));
 * @version-history
 *   v1.4.0 — 2026-12-23 — A relay from a peer whose ML-DSA-65 key is pinned needs that signature too, and the claim's
 *     body and hop count are held to the request (security review portion 46, F-490f491028, F-374d6dbdd9).
 *   v1.3.0 — 2026-10-12 — An unclaimed relay let through by `optional` is counted and named on the
 *     response (noteDeprecatedUse); from 4.0.0 it is refused whatever the setting (Core 2026-11 FED-10).
 *   v1.2.1 — 2026-09-29 — The header says `required` is the default from 3.20.0. No code change.
 *   v1.2.0 — 2026-09-25 — An unclaimed relay is judged by the named peer's own relay-claim setting
 *     when it has one, and both kinds of relay are written down on the peer they name.
 *   v1.1.0 — 2026-09-17 — A claim that verifies is left on the request as `req.relay` (peer and
 *     caller), for POST /v1/federation/route to authenticate a multi-hop hop with. adf8aa1e5 stopped
 *     forwarding the caller's token to the next hop, rightly, since the peer could replay it against
 *     the node that issued it; but that hop's door still asked for a token, so every multi-hop relay
 *     ended as "no route". Nothing else reads the field: every other route's own auth still runs.
 *   v1.0.0 — 2026-09-03 — Initial (wish-vastaanottaja-voi-kieltaytya-relaysta).
 */
import type { RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { error } from './envelope.js';
import { logger } from '../utils/logger.js';
import {
  RELAY_HEADERS, claimsToBeRelayed, hasRelayClaim, verifyRelayClaim,
} from '../services/relay-claim.js';
import { effectiveRelayClaim, noteRelay, RELAY_CLAIM_OPTIONAL_REMOVED_IN } from '../services/relay-claim-policy.js';
import { noteDeprecatedUse } from '../services/deprecation.js';
import { pqPeerRefusal } from '../services/federation/pq-peer.js';
import type { PqSignedRequest } from '../auth/pq-request.js';

/**
 * What this gate proved about a relayed request, for the one route that may act on it.
 *
 * Set only after verifyRelayClaim() accepted the claim: an active peer this node lets route, a claim
 * written for this node, bound to this request's method and exact path, inside its window, signed
 * with the key pinned for that peer, and spent. Because the claim names the path, a `relay` on the
 * request is proof about THAT request-target and nothing wider; a claim for one endpoint arrives
 * here refused, not attached to another.
 *
 * Nearly every route ignores it, and must: a relayed call to an ordinary endpoint still carries
 * whatever credentials it carried and that route's own auth still runs. The multi-hop hop of
 * POST /v1/federation/route is the exception, and the only one, because the call it receives is a
 * peer relaying on someone else's behalf and there is no credential of THIS node that the caller
 * could have. See requireOwnerPrincipalOrVerifiedRelay() in routes/federation-sync/routing.ts.
 */
export interface VerifiedRelay {
  /** The peer that forwarded the request. */
  peer: string;
  /** The principal the relaying node was acting for, as signed in the claim. */
  caller: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      relay?: VerifiedRelay;
    }
  }
}

/**
 * Refuse, accept, or decide by policy — for every inbound request that says it was relayed.
 *
 * A request carrying neither header is not a relay and is not this gate's business; it is passed on
 * untouched, which is nearly all traffic and costs one property read.
 */
export function relayGate(
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo>,
): RequestHandler {
  return (req, res, next) => {
    const headers = req.headers as Record<string, string | string[] | undefined>;
    const claimed = hasRelayClaim(headers);
    if (!claimed && !claimsToBeRelayed(headers)) { next(); return; }

    // ── A relay with no proof ──
    if (!claimed) {
      const from = req.headers[RELAY_HEADERS.forwardedFrom];
      const fromNode = (Array.isArray(from) ? from[0] : from) ?? '';
      // The name is unauthenticated, so it decides nothing on its own. It is used for four things:
      // telling the operator who still has to update, writing that down on the peer it names (at most
      // every ten minutes, see services/relay-claim-policy.ts), reading that peer's own setting, and
      // looking up whether that peer has ALREADY proved it can sign — which it cannot have faked,
      // because the pin was written from a verified claim.
      const named = [...peers.values()].find(p => p.nodeId === fromNode);
      if (named) noteRelay(storage, named, false);
      const knownSigner = !!named?.relayClaimAt;
      // Read per request, not once at construction: `federation.relay_claim` is a MUTABLE setting,
      // and PUT /v1/admin/config writes it straight into this object; a peer's own answer is read
      // from the live peer the same way. An operator who turns the gate up means now.
      const mode = effectiveRelayClaim(config, named);
      const required = mode === 'required';
      if (required || knownSigner) {
        logger.warn('relay: refused a relayed request that carried no claim', {
          from: fromNode || '(unnamed)', path: req.originalUrl, mode, peerSetting: named?.relayClaim ?? null, knownSigner,
        });
        res.status(403).json(error(config.nodeId, 'RELAY_CLAIM_REQUIRED',
          knownSigner && !required
            ? `${fromNode} has relayed to this node with a signed claim before, so a relayed request from it without one is refused. This is about the link between our two nodes, not about the caller you are relaying for.`
            : `This node accepts relayed requests only with a signed relay claim in ${RELAY_HEADERS.claim} and ${RELAY_HEADERS.signature}. This is about the link between our two nodes, not about the caller you are relaying for.`));
        return;
      }
      // Let through, and say so once per request, so an operator can see who still needs to update
      // before they turn the setting up.
      logger.warn('relay: a relayed request carried no claim and was allowed by policy', {
        from: fromNode || '(unnamed)', path: req.originalUrl,
        setting: named?.relayClaim === 'optional' ? 'peer relay_claim=optional' : 'federation.relay_claim=optional',
      });
      // The removal named on the response and in the deprecation counter (Core 2026-11 HTTP-07).
      noteDeprecatedUse({
        kind: 'relay_claim_optional', removedIn: RELAY_CLAIM_OPTIONAL_REMOVED_IN,
        notice: 'A relayed request without a signed relay claim was let through because relay_claim is optional.',
      }, { from: fromNode || '(unnamed)' });
      next();
      return;
    }

    // ── A relay with a claim: it is checked, whatever the setting says ──
    //
    // `optional` never means "unchecked". A claim that is present and wrong is a refusal in both
    // modes: the caller is telling us who it is, and a node that shrugged at a bad proof would be
    // teaching relays that signing badly is as good as signing.
    void (async () => {
      try {
        const check = await verifyRelayClaim({ storage, config, peers }, headers, req.method, req.originalUrl, {
          // The bytes as they came: server.ts keeps them beside every relay claim, with or without an
          // ML-DSA-65 signature; or the body itself where a path is parsed raw (the payment provider webhooks).
          rawBody: (req as PqSignedRequest).rawBody ?? (Buffer.isBuffer(req.body) ? req.body : undefined),
          // Once the peer's ML-DSA-65 key is pinned, a relay without that signature is refused, as on every
          // other endpoint (services/federation/pq-peer.ts). The pin is made there, by a request the peer
          // sent for itself: a relay carries somebody else's request and makes no pin.
          peerRefusal: async (peer) => (peer.pqPublicKey ? pqPeerRefusal(req as PqSignedRequest, peer, { storage }) : null),
          // An upload to a presigned address is a stream its own route reads, with its own one-time token:
          // nothing here can compare its bytes, so what covers the body is not asked of it.
          ...(req.path.startsWith('/v1/upload/') ? { bodyUnread: true, peerRefusal: undefined } : {}),
        });
        if (!check.ok) {
          logger.warn('relay: refused a relayed request', { code: check.code, path: req.originalUrl });
          res.status(check.status).json(error(config.nodeId, check.code, check.message));
          return;
        }
        // What was proved, handed to the one route that may act on it (see VerifiedRelay above).
        req.relay = { peer: check.peer.nodeId, caller: typeof check.claim.caller === 'string' ? check.claim.caller : '' };
        // Remember that this peer can sign (once) and when it last did (at most every ten minutes).
        // Fire and forget: measuring a peer's capability must never fail the request it was measured
        // on, and the next valid claim writes it again if this one did not land.
        noteRelay(storage, check.peer, true);
        next();
      } catch (err) {
        // A gate that throws must refuse, not fall open. This is the one path where "something went
        // wrong" and "the caller is allowed" would otherwise be the same outcome.
        logger.warn('relay: the claim check failed unexpectedly', { path: req.originalUrl, error: String(err) });
        res.status(403).json(error(config.nodeId, 'RELAY_CLAIM_INVALID',
          'That relay claim could not be checked, so it was not accepted.'));
      }
    })();
  };
}
