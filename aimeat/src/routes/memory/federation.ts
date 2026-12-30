/**
 * @file src/routes/memory/federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federated memory browsing routes: pull, push-home, list-home (federated sessions) + list-remote, pull-remote (home users). Extracted from src/routes/memory.ts to satisfy max-file-lines.
 *
 *   A pull WRITES a record here, into the caller's own namespace, so both pull doors write the way
 *   POST /v1/memory writes: memory:write before the far node is asked, the same key checks at the
 *   door, and then services/memory/write.ts writeMemoryRecord with the caller's own roles and scopes.
 * @version-history
 *   2026-12-30 — list-home and list-remote pass on how many records stayed on the other node (`withheld`).
 *   2026-12-22 — The refusal of an AI job's record names the job endpoints (reservedKeyRefusalText).
 *   2026-12-22 — The refusal of a reserved key says what writes an EXCHANGE listing, need or bid instead
 *     (reservedKeyRefusalText; security review portion 36, F-7e38adabc2).
 *   v1.14.0 — 2026-12-12 — push-home and list-home ask memory:read after the visitor check, as pull asks
 *     memory:write, so the peer's narrowed scope list reaches them (F-2549ad619a). A pulled record keeps
 *     only the text tags a write here accepts (pulledTags; F-db80c9f30b). Unit review 2026-12-10.
 *   v1.13.0 — 2026-11-21 — A pulled record gets its content risk marks at the intake point.
 *   v1.12.1 — 2026-10-21 — livePeerUrl takes the peer record's URL in every status the heartbeat sets and
 *     clears on its own (active, degraded, offline, unreachable: LIVENESS_RECOVERABLE), the same set the
 *     credential check keeps a visitor's session for. Refusing a degraded home peer was more than the
 *     record asked; the token's homeUrl claim is still never used.
 *   v1.12.0 — 2026-10-20 —pull, push-home and list-home dial only the URL of the visitor's ACTIVE home
 *     peer (livePeerUrl) and answer 400 FEDERATION_UNREACHABLE when there is none; they fell back to the
 *     token's homeUrl claim, so push-home still sent a signed record to an emergency-removed peer
 *     (secaudit 2026-10, federated-visitor-not-bound-to-live-peer).
 *   v1.11.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): memory:read on POST /v1/memory/list-remote. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.10.0 — 2026-10-06 — A push-home replicate carries a delivery proof: the home node and the send time (deliveryProof; secaudit 2026-10 last items, D3).
 *   v1.9.0 — 2026-10-06 — A memory-list request names the node it is for (audienceProof; secaudit 2026-10 follow-up, A7).
 *   v1.8.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.7.0 — 2026-09-29 — TARGET-082 review: push-home answers 403 CLASSIFIED with the label and why
 *     when the visitor's record may not leave, instead of NOT_FOUND for a record that is here.
 *   v1.6.0 — 2026-09-29 — push-home asks leaveToPeer before the record leaves (TARGET-082).
 *   v1.5.0 — 2026-09-25 — pull and pull-remote refuse a key only this node writes (`__redirect__`,
 *     `notif.`) before the far node is asked; the shared writer refused it only after the fetch.
 *   v1.4.0 — 2026-09-24 — pull and pull-remote store what the far node answered through
 *     writeMemoryRecord, after requireScope('memory:write') and the door's key checks (an ecosystem
 *     app's data areas, the keys the node trusts in the owner's namespace). They wrote with
 *     storage.setMemory and asked for nothing. Their session-kind check moved into a middleware
 *     ahead of the scope, so a session of the wrong kind still hears NOT_FEDERATED or NOT_HOME.
 *   v1.3.0 — 2026-09-24 — The visitor's home GHII comes from homeIdentityOf, and "is this a visitor"
 *     from isForeignPrincipal. verifyJWT now hands a visitor its home GHII as `owner`, so composing
 *     `${owner}@${homeNode}` here would have named it twice (secaudit 2026-09, F-1).
 *   v1.2.0 — 2026-09-08 — push-home signs the replicate payload with the node key, over the seven
 *     fields the receiving door verifies. It had sent none, so it could not land on a real node.
 *   v1.1.0 — 2026-08-10 — Security audit H-15: list-home and list-remote sign the peer memory-list request
 *     with this node's key, matching the verification the receiving end now performs.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/memory.ts (max-file-lines)
 */

import type { Router, Request, Response, RequestHandler } from 'express';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { peerFetch, type PeerAnswer } from '../../utils/peer-fetch.js';
import { homeIdentityOf, isForeignPrincipal, resolveIdentity } from '../../utils/gaii.js';
import { appMayWriteKey, isServerWrittenKey, reservedKeyRefusalText, serverWrittenKeyRefusal } from '../../utils/reserved-keys.js';
import { logger } from '../../utils/logger.js';
import { writeMemoryRecord } from '../../services/memory/write.js';
import { ecoMayWriteKey } from '../../services/ecosystem-record/access.js';
import { emitResourceUpdated, emitResourceListChanged } from '../../services/resource-events.js';
import { sign } from '../../auth/keypair.js';
import { audienceProof, deliveryProof } from '../../services/signed-node-request.js';
import type { MemoryRouteCtx } from './shared.js';
import { systemReader } from '../../services/classification/reader.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { LIVENESS_RECOVERABLE } from '../../services/federation.js';
import { contentRiskAfterWrite } from '../../services/content/risk-intake.js';

/** The tags a record pulled from another node is stored with: the text tags POST /v1/memory accepts
 *  (at most 20, each at most 64 characters), the source tag last among them. The peer's answer is
 *  stored in the person's own namespace, so a tag no write here accepts would reach their tag filter
 *  and their apps (unit review 2026-12-10, F-db80c9f30b). */
export function pulledTags(remote: unknown, sourceNode: string): string[] {
  const source = `pulled-from:${sourceNode}`;
  const text = Array.isArray(remote)
    ? remote.filter((t): t is string => typeof t === 'string').map(t => t.trim().slice(0, 64)).filter(t => !!t && t !== source)
    : [];
  return [...[...new Set(text)].slice(0, 19), source];
}

export function registerFederationRoutes(router: Router, ctx: MemoryRouteCtx): void {
  const { config, storage, peers, resolve, stats, onDirectoryChange } = ctx;

  /**
   * The key checks POST /v1/memory makes at its own door before the shared writer runs: an ecosystem
   * app's data areas, and the keys the node trusts in the owner's namespace, which an app grant
   * writes into. Neither depends on the value, so both are asked before the far node is.
   */
  async function pullKeyRefusal(req: Request, key: string): Promise<{ code: string; message: string } | null> {
    // A key only this node writes (`__redirect__`, a `notif.` notification) is nobody's to pull in,
    // whoever asks: refused here, before the far node is asked for it.
    if (isServerWrittenKey(key)) return serverWrittenKeyRefusal(key);
    if (req.auth!.roles.includes('ecosystem') && !(await ecoMayWriteKey(storage, resolveIdentity(req.auth!, config.nodeId), key))) {
      return { code: 'DATA_AREA_DENIED', message: `Write to "${key}" is not permitted by this app's data-area allowlist` };
    }
    if (!appMayWriteKey(req.auth!.roles, key)) {
      return { code: 'RESERVED_KEY', message: reservedKeyRefusalText(key) };
    }
    return null;
  }

  /**
   * The address of a visitor's home node: the URL of the peer record the operator approved, and
   * nothing else. The three visitor routes fell back to the token's `homeUrl` claim when the peer
   * was gone from the registry, so after an emergency de-peer push-home still sent the visitor's
   * record, signed with this node's key, to the removed peer's address (secaudit 2026-10,
   * federated-visitor-not-bound-to-live-peer). The credential check refuses such a visitor first
   * (auth/visitor-peer.ts); this is the same rule where the address is chosen. A peer the heartbeat
   * marked degraded, offline or unreachable (LIVENESS_RECOVERABLE) is still the operator's approved
   * peer and is dialled, as before; a removed peer, or one in a status only an operator sets, is
   * not. Answers the caller and returns null when there is no such peer.
   */
  function livePeerUrl(res: Response, homeNode: string): string | null {
    const peer = peers?.get(homeNode);
    if (peer?.url && LIVENESS_RECOVERABLE.has(peer.status)) return peer.url;
    res.status(400).json(error(config.nodeId, 'FEDERATION_UNREACHABLE',
      `Your home node ${homeNode} is no longer an active peer of this node. Sign in on your home node instead.`));
    return null;
  }

  /**
   * Store what the far node answered in the caller's own namespace here, through the writer every
   * memory door uses: the memory:write gate, the credential records, the keys only the node writes,
   * the schema locks, the ceilings and the version. A refusal is answered here, and false returned.
   */
  async function storePulled(
    req: Request, res: Response, target: string, key: string, value: unknown, tags: string[], pipeline: string,
  ): Promise<boolean> {
    const written = await writeMemoryRecord({
      storage, config, peers, emitResourceUpdated, emitResourceListChanged, onDirectoryChange, stats,
      fromAgent: req.auth!.roles.includes('agent'),
      ownerName: req.auth!.owner,
    }, {
      principal: target,
      targetGaii: target,
      scopes: req.auth!.scopes ?? [],
      roles: req.auth!.roles,
      federated: isForeignPrincipal(req.auth),
    }, { key, value, visibility: 'private', tags, ttlHours: null, pipeline });
    if (!written.ok) {
      res.status(written.status).json(error(config.nodeId, written.code, written.message, written.status, written.details));
      return false;
    }
    // A record pulled from another node is content from outside: its risk marks are written beside it.
    contentRiskAfterWrite({ storage, config }, { kind: 'memory', owner: target, key }, { point: 'intake' });
    return true;
  }

  /**
   * Sign a peer-to-peer memory-list request with this node's key. The receiving node verifies it
   * against the key it already holds for us (audit H-15): the inventory it answers with names every
   * key a person owns, and the `requesting_node` field alone never proved anything, because the
   * federation directory publishes every node id. Returns the body to POST, signature included.
   */
  async function signedListBody(gaii: string, audienceNode: string): Promise<Record<string, unknown>> {
    const timestamp = new Date().toISOString();
    const body: Record<string, unknown> = { requesting_node: config.nodeId, gaii, timestamp };
    const nodeKey = await storage.getNodeKey();
    if (nodeKey) {
      const signed = JSON.stringify({ requesting_node: config.nodeId, gaii, timestamp });
      body.signature = await sign(nodeKey.privateKey, signed);
      // The node it is for, with a second signature a peer on an older version ignores (A7).
      Object.assign(body, await audienceProof(nodeKey.privateKey, signed, audienceNode));
    }
    return body;
  }

  /**
   * A peer answer that arrived: the transport refusals (unreachable, a redirect, a timeout, an answer
   * over the ceiling) throw, so each route's catch answers them with the 502 a failed fetch got.
   */
  function arrived(out: PeerAnswer): Extract<PeerAnswer, { ok: true }> {
    if (!out.ok) throw new Error(out.message);
    return out;
  }

  /** The parsed JSON body of a peer answer; a body that is not JSON throws, as response.json() did. */
  function jsonOf(out: Extract<PeerAnswer, { ok: true }>): unknown {
    if (out.json === undefined) throw new Error('The answer is not JSON.');
    return out.json;
  }

  /** A peer's answer to a memory-list request, as list-home and list-remote hand it to the person: the
   *  entries, and how many records that node kept because of their classification, when it says so. */
  function listingOf(out: Extract<PeerAnswer, { ok: true }>, sourceNode: string): Record<string, unknown> {
    const data = (jsonOf(out) as { data?: { entries?: unknown[]; total?: number; withheld?: { count?: unknown; reason?: unknown } } })?.data;
    const kept = data?.withheld;
    return {
      entries: data?.entries ?? [], total: data?.total ?? 0, source_node: sourceNode,
      ...(typeof kept?.count === 'number' ? { withheld: { count: kept.count, reason: String(kept.reason ?? '') } } : {}),
    };
  }

  /**
   * Which kind of session a pull door is for, answered before the scope: a session of the wrong
   * kind is told the door is not its own, whatever words it carries.
   */
  const visitorsOnly: RequestHandler = (req, res, next) => {
    if (!isForeignPrincipal(req.auth)) {
      res.status(400).json(error(config.nodeId, 'NOT_FEDERATED', 'This endpoint is only available for federated sessions'));
      return;
    }
    next();
  };
  const homeSessionsOnly: RequestHandler = (req, res, next) => {
    if (isForeignPrincipal(req.auth)) {
      res.status(400).json(error(config.nodeId, 'NOT_HOME', 'This endpoint is only available for home sessions'));
      return;
    }
    next();
  };

  // ── /v1/memory/pull — Copy a memory entry from home node to local (federated sessions) ──
  // It writes a record here, so it costs memory:write, the word the visitor's scope list carries
  // only when this node's peer record grants it.
  router.post('/v1/memory/pull', requireAuth(), visitorsOnly, requireScope('memory:write'), async (req, res) => {
    const { key } = req.body ?? {};
    if (!key || typeof key !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'key is required'));
      return;
    }
    const keyRefusal = await pullKeyRefusal(req, key);
    if (keyRefusal) {
      res.status(403).json(error(config.nodeId, keyRefusal.code, keyRefusal.message));
      return;
    }

    const homeNode = req.auth!.homeNode;
    const homeUrl = req.auth!.homeUrl;
    if (!homeNode || !homeUrl) {
      res.status(400).json(error(config.nodeId, 'FEDERATION_ERROR', 'Federated session missing homeNode or homeUrl'));
      return;
    }

    // Construct the owner's GHII on the home node
    const ownerGhii = homeIdentityOf(req.auth!);

    // The home URL is the active peer record's, never the token's claim (livePeerUrl).
    const resolvedUrl = livePeerUrl(res, homeNode);
    if (!resolvedUrl) return;

    // SSRF protection
    const urlCheck = await validateOutboundUrl(resolvedUrl);
    if (!urlCheck.valid) {
      logger.warn(`Memory pull blocked: ${urlCheck.reason} (homeNode=${homeNode}, url=${resolvedUrl})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Cannot reach home node: ${urlCheck.reason}`));
      return;
    }

    const fetchUrl = `${resolvedUrl.replace(/\/+$/, '')}/v1/memory/${encodeURIComponent(ownerGhii)}/${encodeURIComponent(key)}`;

    try {
      const response = arrived(await peerFetch(fetchUrl, {
        method: 'GET',
        headers: {
          'X-Source-Node': config.nodeId,
          'Accept': 'application/json',
        },
      }, { timeoutMs: config.federationTimeoutMs }));

      if (response.status < 200 || response.status >= 300) {
        res.status(response.status).json(error(config.nodeId, 'FEDERATION_PULL_FAILED',
          `Home node returned ${response.status}: ${response.text.slice(0, 200)}`));
        return;
      }

      const remoteData = jsonOf(response) as { data?: { value?: unknown; tags?: unknown } };
      const value = remoteData?.data?.value;

      if (value === undefined) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key "${key}" not found on home node`));
        return;
      }

      // Store locally with private visibility and one pulled-from tag
      const uniqueTags = pulledTags(remoteData?.data?.tags, homeNode);
      if (!(await storePulled(req, res, resolve(req), key, value, uniqueTags, 'memory.pull'))) return;

      res.json(success(config.nodeId, {
        pulled: true,
        key,
        source_node: homeNode,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Memory pull error: ${message} (homeNode=${homeNode}, key=${key})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Failed to reach home node: ${message}`));
    }
  });

  // ── /v1/memory/push-home — Save local memory entry to home node (federated sessions) ──
  // memory:read, as pull asks memory:write: the visitor's scope list, narrowed by the peer record,
  // reaches every door a visitor has (unit review 2026-12-10, F-2549ad619a).
  router.post('/v1/memory/push-home', requireAuth(), visitorsOnly, requireScope('memory:read'), async (req, res) => {
    const { key } = req.body ?? {};
    if (!key || typeof key !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'key is required'));
      return;
    }

    const homeNode = req.auth!.homeNode;
    const homeUrl = req.auth!.homeUrl;
    if (!homeNode || !homeUrl) {
      res.status(400).json(error(config.nodeId, 'FEDERATION_ERROR', 'Federated session missing homeNode or homeUrl'));
      return;
    }

    // Read the local entry
    const localGhii = resolve(req);
    const record = await storage.getMemory(localGhii, key);
    if (!record) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key "${key}" not found locally`));
      return;
    }
    // The visitor's own record, leaving for their home node: the classification component's leave
    // for federation decides first (TARGET-082). The visitor named the key, so a record that stays
    // is said as that, with its label and why, rather than as missing (TARGET-082 review).
    const { left } = await systemReader({ storage, config }, `system@${config.nodeId}`)
      .leave([record], r => memoryTarget(r.ownerGaii, r.key), { kind: 'federation', peer: homeNode });
    if (left.length) {
      res.status(403).json(error(config.nodeId, 'CLASSIFIED',
        `"${key}" is ${left[0]!.reason}, so it is not sent to another node.`, 403, { label: left[0]!.label }));
      return;
    }

    // The home URL is the active peer record's, never the token's claim (livePeerUrl).
    const resolvedUrl = livePeerUrl(res, homeNode);
    if (!resolvedUrl) return;

    // SSRF protection
    const urlCheck = await validateOutboundUrl(resolvedUrl);
    if (!urlCheck.valid) {
      logger.warn(`Memory push-home blocked: ${urlCheck.reason} (homeNode=${homeNode}, url=${resolvedUrl})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Cannot reach home node: ${urlCheck.reason}`));
      return;
    }

    const replicateUrl = `${resolvedUrl.replace(/\/+$/, '')}/v1/federation/replicate`;

    try {
      const payload: Record<string, unknown> = {
        source_node: config.nodeId,
        gaii: homeIdentityOf(req.auth!),
        key,
        value: record.value,
        visibility: record.visibility,
        version: record.version,
        timestamp: record.updatedAt,
        tags: record.tags ?? [],
      };
      // Signed over the same seven fields the receiving door verifies (federation-sync/messaging.ts,
      // P1-11) and services/memory/replication.ts signs. Until 2026-09-08 this door sent no
      // signature at all, so a push-home could never land on a real node; the receiving door's
      // answer is 401 "Missing signature on replication request". Found by e2e-federated-session.
      const nodeKey = await storage.getNodeKey();
      if (nodeKey) {
        const signed = JSON.stringify({
          source_node: payload.source_node, gaii: payload.gaii, key, value: record.value,
          visibility: record.visibility, version: record.version, timestamp: record.updatedAt,
        });
        payload.signature = await sign(nodeKey.privateKey, signed);
        // The timestamp is the record's update time, so the send time and the home node go in the
        // delivery proof (secaudit 2026-10 last items, D3).
        Object.assign(payload, await deliveryProof(nodeKey.privateKey, signed, homeNode));
      }

      const response = arrived(await peerFetch(replicateUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Source-Node': config.nodeId,
        },
        body: JSON.stringify(payload),
      }, { timeoutMs: config.federationTimeoutMs }));

      if (response.status < 200 || response.status >= 300) {
        res.status(response.status).json(error(config.nodeId, 'FEDERATION_PUSH_FAILED',
          `Home node returned ${response.status}: ${response.text.slice(0, 200)}`));
        return;
      }

      res.json(success(config.nodeId, {
        pushed: true,
        key,
        target_node: homeNode,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Memory push-home error: ${message} (homeNode=${homeNode}, key=${key})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Failed to reach home node: ${message}`));
    }
  });

  // ── /v1/memory/list-home — List memories on home node (federated sessions) ──
  router.post('/v1/memory/list-home', requireAuth(), visitorsOnly, requireScope('memory:read'), async (req, res) => {
    const homeNode = req.auth!.homeNode;
    const homeUrl = req.auth!.homeUrl;
    if (!homeNode || !homeUrl) {
      res.status(400).json(error(config.nodeId, 'FEDERATION_ERROR', 'Federated session missing homeNode or homeUrl'));
      return;
    }

    const ownerGhii = homeIdentityOf(req.auth!);

    // The home URL is the active peer record's, never the token's claim (livePeerUrl).
    const resolvedUrl = livePeerUrl(res, homeNode);
    if (!resolvedUrl) return;

    const urlCheck = await validateOutboundUrl(resolvedUrl);
    if (!urlCheck.valid) {
      logger.warn(`Memory list-home blocked: ${urlCheck.reason} (homeNode=${homeNode}, url=${resolvedUrl})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Cannot reach home node: ${urlCheck.reason}`));
      return;
    }

    const fetchUrl = `${resolvedUrl.replace(/\/+$/, '')}/v1/federation/memory/list`;

    try {
      const response = arrived(await peerFetch(fetchUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Source-Node': config.nodeId,
        },
        body: JSON.stringify(await signedListBody(ownerGhii, homeNode)),
      }, { timeoutMs: config.federationTimeoutMs }));

      if (response.status < 200 || response.status >= 300) {
        res.status(response.status).json(error(config.nodeId, 'FEDERATION_LIST_FAILED',
          `Home node returned ${response.status}: ${response.text.slice(0, 200)}`));
        return;
      }

      res.json(success(config.nodeId, listingOf(response, homeNode)));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Memory list-home error: ${message} (homeNode=${homeNode})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Failed to reach home node: ${message}`));
    }
  });

  // ── /v1/memory/list-remote — List memories on a remote peer node (home users) ──
  router.post('/v1/memory/list-remote', requireAuth(), requireRestScope('memory:read'), async (req, res) => {
    if (isForeignPrincipal(req.auth)) {
      res.status(400).json(error(config.nodeId, 'NOT_HOME', 'This endpoint is only available for home sessions'));
      return;
    }

    const { peer_node_id } = req.body ?? {};
    if (!peer_node_id || typeof peer_node_id !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'peer_node_id is required'));
      return;
    }

    if (!peers) {
      res.status(503).json(error(config.nodeId, 'FEDERATION_UNAVAILABLE', 'Federation is not configured'));
      return;
    }

    const peer = peers.get(peer_node_id) ?? [...peers.values()].find(p => p.nodeId === peer_node_id);
    if (!peer || peer.status !== 'active') {
      res.status(404).json(error(config.nodeId, 'PEER_NOT_FOUND', `Peer node "${peer_node_id}" is not an active peer`));
      return;
    }

    const urlCheck = await validateOutboundUrl(peer.url);
    if (!urlCheck.valid) {
      logger.warn(`Memory list-remote blocked: ${urlCheck.reason} (peer=${peer_node_id}, url=${peer.url})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Cannot reach peer node: ${urlCheck.reason}`));
      return;
    }

    const gaii = resolve(req);
    const fetchUrl = `${peer.url.replace(/\/+$/, '')}/v1/federation/memory/list`;

    try {
      const response = arrived(await peerFetch(fetchUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Source-Node': config.nodeId,
        },
        body: JSON.stringify(await signedListBody(gaii, peer_node_id)),
      }, { timeoutMs: config.federationTimeoutMs }));

      if (response.status < 200 || response.status >= 300) {
        res.status(response.status).json(error(config.nodeId, 'FEDERATION_LIST_FAILED',
          `Peer node returned ${response.status}: ${response.text.slice(0, 200)}`));
        return;
      }

      res.json(success(config.nodeId, listingOf(response, peer.nodeId)));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Memory list-remote error: ${message} (peer=${peer_node_id})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Failed to reach peer node: ${message}`));
    }
  });

  // ── /v1/memory/pull-remote — Pull a specific key from a remote peer node (home users) ──
  // It writes a record here, so it costs memory:write, as POST /v1/memory does.
  router.post('/v1/memory/pull-remote', requireAuth(), homeSessionsOnly, requireScope('memory:write'), async (req, res) => {
    const { peer_node_id, key } = req.body ?? {};
    if (!peer_node_id || typeof peer_node_id !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'peer_node_id is required'));
      return;
    }
    if (!key || typeof key !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'key is required'));
      return;
    }
    const keyRefusal = await pullKeyRefusal(req, key);
    if (keyRefusal) {
      res.status(403).json(error(config.nodeId, keyRefusal.code, keyRefusal.message));
      return;
    }

    if (!peers) {
      res.status(503).json(error(config.nodeId, 'FEDERATION_UNAVAILABLE', 'Federation is not configured'));
      return;
    }

    const peer = peers.get(peer_node_id) ?? [...peers.values()].find(p => p.nodeId === peer_node_id);
    if (!peer || peer.status !== 'active') {
      res.status(404).json(error(config.nodeId, 'PEER_NOT_FOUND', `Peer node "${peer_node_id}" is not an active peer`));
      return;
    }

    const urlCheck = await validateOutboundUrl(peer.url);
    if (!urlCheck.valid) {
      logger.warn(`Memory pull-remote blocked: ${urlCheck.reason} (peer=${peer_node_id}, url=${peer.url})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Cannot reach peer node: ${urlCheck.reason}`));
      return;
    }

    const gaii = resolve(req);
    const fetchUrl = `${peer.url.replace(/\/+$/, '')}/v1/memory/${encodeURIComponent(gaii)}/${encodeURIComponent(key)}`;

    try {
      const response = arrived(await peerFetch(fetchUrl, {
        method: 'GET',
        headers: {
          'X-Source-Node': config.nodeId,
          'Accept': 'application/json',
        },
      }, { timeoutMs: config.federationTimeoutMs }));

      if (response.status < 200 || response.status >= 300) {
        res.status(response.status).json(error(config.nodeId, 'FEDERATION_PULL_FAILED',
          `Peer node returned ${response.status}: ${response.text.slice(0, 200)}`));
        return;
      }

      const remoteData = jsonOf(response) as { data?: { value?: unknown; tags?: unknown } };
      const value = remoteData?.data?.value;

      if (value === undefined) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Memory key "${key}" not found on peer node`));
        return;
      }

      const uniqueTags = pulledTags(remoteData?.data?.tags, peer.nodeId);
      if (!(await storePulled(req, res, gaii, key, value, uniqueTags, 'memory.pull-remote'))) return;

      res.json(success(config.nodeId, {
        pulled: true,
        key,
        source_node: peer.nodeId,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Memory pull-remote error: ${message} (peer=${peer_node_id}, key=${key})`);
      res.status(502).json(error(config.nodeId, 'FEDERATION_PROXY_ERROR', `Failed to reach peer node: ${message}`));
    }
  });
}
