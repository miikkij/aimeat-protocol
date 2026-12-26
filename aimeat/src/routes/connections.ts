/**
 * @file connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST surface for outbound connections (TARGET-057): a principal's own accounts at
 *   external services, and the delegations an app owner grants over a shared channel.
 *
 *   NOTHING HERE RETURNS A CREDENTIAL. `toPublic()` is the only projection any response uses, and it
 *   carries provider, label and status. Not scopes: an app cannot know what a provider's scope names
 *   mean, so it asks a capability question and gets a yes or no (decision K1).
 *
 *   ABSENT AND NOT-YOURS ANSWER IDENTICALLY. Every lookup compares `principal` against
 *   resolveIdentity() and 404s on a mismatch with the same body as a genuinely missing row —
 *   otherwise the difference between the two answers enumerates other people's connections.
 *
 *   THE CALLBACK IS THE ONE UNAUTHENTICATED ROUTE, and it must be: the provider redirects a browser
 *   to it. Its gates are the single-use `state`, which names whose connection it will be and is
 *   consumed before the code is exchanged, and the round's browser binding, which names the one
 *   browser that may finish it (routes/connections-callback.ts).
 * @structure connectionsRouter(config, storage):
 *   GET    /v1/connections/providers            -- discovery (enabled providers + capabilities)
 *   POST   /v1/connections/start                -- begin an authorization
 *   GET    /v1/connections/callback             -- provider redirect (unauthenticated by necessity)
 *   GET    /v1/connections/callback/:issuer     -- the same, for the answers of one federated instance
 *   GET    /v1/connections                      -- the caller's own connections
 *   DELETE /v1/connections/:id                  -- revoke at the provider, then locally
 *   POST   /v1/connections/:id/delegations      -- grant an app one named action over a channel
 *   GET    /v1/connections/:id/delegations      -- what has been granted over it
 *   PATCH  /v1/connections/delegations/:did     -- the one-gesture stop
 *   GET    /v1/connections/delegations/:did/quota -- allowance left, BEFORE anything is refused
 * @usage app.use(connectionsRouter(config, storage));
 * @version-history
 *   2026-12-25 — An own client and a delegation are stored only while the account that asked stands
 *     (security review portion 58, C1).
 *   2026-12-25 — GET /v1/connections/providers says `connections_enabled`; POST /read/sendAs works from a send
 *     connection and answers the verified `addresses` and the `primary` one, as aimeat_mail_aliases does.
 *   2026-12-25 — A post that waits keeps its file's digest; the waiting posts are read and answered in
 *     connections/waiting.ts (security review, decisions of portions 53 and 54).
 *   2026-12-25 — GET /v1/connections answers while connections are switched off, with
 *     `connections_enabled` (security review, decisions of portions 53 and 54).
 *   2026-12-25 — Security review portion 54: a delegated publish finishes in finishPublish, the function an
 *     own publish uses; `retry_unconfirmed` sends an item whose outcome is not known again; a removal works
 *     while connections are switched off; the metrics ask publishedItemOf, as the replies do; a round comes
 *     back to the address of its own provider (/v1/connections/callback/:issuer).
 *   2026-11-21 — POST /v1/connections/:id/read/:resource carries content_risk to an AI reader.
 *   2026-10-31 — A round started in the owner's browser over https is bound with the `__Host-` cookie (browserRoundBinding; secaudit2026oct31w2 round 10, W2-19).
 *   2026-10-29 — A delegation is bound to one author's app (bound_app on its view); an app by another author on one named by file name alone answers 202 with the channel owner's pending question (secaudit2026oct26 round 8c, delegated-publish/app-id-not-bound-to-caller).
 *   2026-10-27 — A delegated publish passes only for the delegation's app (its signed grant or eco id), a person who uses that app or their agents, and the channel owner; any other caller is 403 DELEGATION_NOT_FOR_CALLER naming the app to use (secaudit2026oct26, delegated-publish/app-id-not-bound-to-caller).
 *   2026-10-25 — An (app id, action) belongs to one channel: a delegation for a pair another channel holds is 409 DELEGATION_IN_USE, the 201 reads its own row back, and a delegated publish of a pair held on two channels is 409 DELEGATION_AMBIGUOUS (secaudit2026oct22, h50/connections-delegation-lookup-unscoped).
 *   2026-10-16 — POST /v1/connections/:id/read/:resource answers 403 READ_AS_OWNER_REQUIRED, with the MCP
 *     mail tools' sentence (readAsOwnerRefusal), when an agent reads its owner's mailbox without
 *     connections:read-as-owner; it answered 404 for a connection GET /v1/connections had listed (Jouni, 2026-10-16).
 *   2026-10-16 — GET /v1/connections/attempts lists the owner's items too for an agent on
 *     connections:read-as-owner, each marked `holder` (Jouni, 2026-10-16).
 *   2026-10-15 — GET /v1/connections lists an agent's owner's connections on connections:use, and
 *     POST /v1/connections/:id/read reads them on connections:read-as-owner (feature-list audit 128).
 *   v1.9.0 — 2026-10-15 — POST /start takes `account` (which Facebook Page), and the delegated
 *     publish hands the recipe the node's public address for a provider that fetches the file.
 *   v1.8.0 — 2026-10-09 — POST /start binds the round to the owner's browser when the owner starts it
 *     from a page of this node (an httpOnly SameSite=Lax cookie on the callback path); any other
 *     caller gets the node's confirmation page as authorize_url, with owner_confirms: true. The
 *     callback moved to routes/connections-callback.ts and refuses a browser the round was not bound
 *     to (secrets audit 2026-10-09, chapter 2).
 *   v1.7.2 — 2026-10-05 — The file's workspace binding goes to fileTarget, so a workspace file leaves under its organism's classification (secaudit 2026-10, DATA-4).
 *     explainReadThrough moved to routes/connections-read-through.ts unchanged (max-file-lines).
 *   v1.7.1 — 2026-09-29 — The delegated publish's CLASSIFIED refusal is refuseClassified(): a plain sentence and the way forward, the key and label in details.
 *   v1.7.0 — 2026-09-29 — POST /publish passes the stored file through the classification leave()
 *     on both paths before an attempt opens; a file that may not leave its organism is 403 CLASSIFIED.
 *   v1.6.0 — 2026-09-28 — POST /read/attachment with `store: true` stores the attachment as a private
 *     file of the owner (up to the node's per-file limit) and answers its key; routes/connections-attachment.ts.
 *   v1.5.0 — 2026-09-26 —An agent refused the read door is told the word it lacks and that its owner
 *     gives it on the agent's page (explainReadThrough, which the app's sentence moved into). Still
 *     SCOPE_DENIED (secaudit 2026-09, A5-1).
 *   v1.4.0 — 2026-09-26 — An app refused the read door is told the word it lacks and how an app gets
 *     it: connections:read-through in its <meta name="aimeat-scopes">, approved by the owner in the
 *     consent window. Still SCOPE_DENIED, with the word in the WWW-Authenticate challenge.
 *   v1.3.0 — 2026-09-24 — SECURITY (audit A5-1): reading THROUGH a connection takes its own word,
 *     connections:read-through. It rode connections:use, which the owner is told publishes and
 *     sends, so an app granted publishing could search the owner's mailbox and fetch attachments.
 *     The connection list admits the new word too, so an app granted reading can name a connection.
 *   v1.2.0 — 2026-09-24 — The callback redirects through safeRedirectPath, so a return address a
 *     browser resolves to another site lands on the access page instead.
 *   v1.1.0 — 2026-08-02 — A publish to one's OWN connection runs through the shared runOwnPublish(),
 *     so the scheduler (schedules kind 'connections-publish') takes the identical idempotency-gated
 *     path rather than a second copy of it.
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1e.
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { refuseClassified } from '../middleware/refusals.js';
import { requireAuth, requireScope, requireAnyScope } from '../auth/middleware.js';
import { explainReadThrough } from './connections-read-through.js';
import { ownerGhiiOf, resolveIdentity } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';
import { accountsNow } from '../services/account/late-write.js';
import { buildOutboundProviders, listProviderMeta, findProvider } from '../services/connections/providers.js';
import { requireEncryptionKey, sealCredential } from '../services/connections/credential.js';
import { connectionHoldersOf, listUsableConnections, requireUsableConnection, readAsOwnerRefusal, CONNECTIONS_READ_AS_OWNER_SCOPE, toPublicConnection, toPublicClient } from '../services/connections/access.js';
import { startAuthorization, type ConnectContext } from '../services/connections/oauth.js';
import { answerConnectCallback, connectCallbackPath } from './connections-callback.js';
import { browserCanBind, browserRoundBinding } from '../middleware/oauth-round-cookie.js';
import { callerOf } from '../middleware/caller.js';
import { revokeConnection, ensureFreshCredential } from '../services/connections/refresh.js';
import { readResource, statusOfReadRefusal } from '../services/connections/read.js';
import { aliasSource, verifiedAliases } from '../services/connections/send-mail.js';
import { answerStoredAttachment } from './connections-attachment.js';
import { attachCredential } from '../services/connections/attach.js';
import { quotaStatus, openPublish, type StoredFileRecord } from '../services/connections/publish-gate.js';
import { delegationCallerDecision } from '../services/connections/delegation-caller.js';
import { bindOnSave, delegationView } from '../services/connections/delegation-binding.js';
import { readMetrics, toStoredSample } from '../services/connections/metrics.js';
import { runOwnPublish, finishPublish, dailyLimitOf } from '../services/connections/publish-run.js';
import { listPublishHistory, attemptOf, publishedItemOf } from '../services/connections/history.js';
import { readerFor } from '../services/classification/reader.js';
import { fileTarget } from '../services/classification/labels.js';
import type { ConnectionMode, ModerationMode, PublishAttempt } from '../models/connection-schemas.js';
import { withOutsideRisk } from '../services/connections/outside-content.js';

// The projection and the two access sentences live in services/connections/access.ts, so the MCP
// door cannot carry a second copy of them. `toPublic` stays as the local name every handler below
// already uses.
const toPublic = toPublicConnection;

/** An attempt for the one who made it: what it holds to be sent from later, and who approved it, stay here. */
const withoutPost = ({ post: _post, ...attempt }: PublishAttempt): Omit<PublishAttempt, 'post'> => attempt;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function connectionsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const providers = buildOutboundProviders(config);
  const resolve = (req: Request): string => resolveIdentity(req.auth!, config.nodeId);
  /** Whose connections the caller may name or read (services/connections/access.ts connectionHoldersOf). */
  const holdersOf = (req: Request, purpose: 'name' | 'read'): string[] =>
    connectionHoldersOf(resolve(req), `${req.auth!.owner}@${config.nodeId}`, req.auth!.scopes, purpose);
  /** The channels that hold a delegation for this app id and action. */
  const delegationChannels = async (appId: string, action: string): Promise<Set<string>> =>
    new Set((await storage.listDelegations()).filter(d => d.appId === appId && d.action === action).map(d => d.connectionId));

  /**
   * Build the service context, or explain why not. A missing encryption key is a hard stop rather
   * than a degraded mode: storing someone's token in the clear because a key was absent is worse
   * than refusing to store it.
   */
  function ctx(res: Response): ConnectContext | null {
    const key = requireEncryptionKey(config);
    if (!key) {
      res.status(503).json(error(
        config.nodeId, 'NO_ENCRYPTION_KEY',
        'This node has no encryption key configured, so it cannot hold an account credential. Set AIMEAT_ENCRYPTION_KEY.',
      ));
      return null;
    }
    return { config, storage, providers, key };
  }

  /** Capability gate. Returns false and answers when connections are switched off on this node. */
  function capabilityOn(res: Response): boolean {
    if (config.connectionsEnabled) return true;
    res.status(503).json(error(
      config.nodeId, 'CONNECTIONS_DISABLED',
      'Outbound connections are not enabled on this node (AIMEAT_CONNECTIONS_ENABLED).',
    ));
    return false;
  }

  /** A publish that did not happen, with the attempt and the public part when there is one. */
  function refusePublish(res: Response, status: number, out: { code: string; reason: string; attemptId?: string; url?: string }): void {
    const details = out.attemptId ? { attempt_id: out.attemptId, ...(out.url ? { url: out.url } : {}) } : undefined;
    res.status(out.code === 'PUBLISH_BUSY' ? 503 : status).json(error(config.nodeId, out.code, out.reason, undefined, details));
  }

  // ── GET /v1/connections/providers ──
  // Discovery. Disabled providers are omitted, but the reason is available to an operator through
  // the node's own config rather than leaking configuration state to every caller. It answers while
  // connections are switched off, as the list does: AIMEAT.connect's panel reads the two together.
  router.get('/v1/connections/providers', requireAuth(), (_req: Request, res: Response) => {
    res.json(success(config.nodeId, { providers: listProviderMeta(providers), connections_enabled: config.connectionsEnabled }, [
      { description: 'Start connecting an account', method: 'POST', url: '/v1/connections/start' },
    ]));
  });

  // ── History and reach ────────────────────────────────────────────────────────
  //
  // Registered before /v1/connections/:id so a literal segment is never eaten by the id parameter.
  //
  // WHAT THIS IS FOR. The ledger that stops double posts already recorded everything ever published
  // through this node, and nothing could read it. A person running accounts needs to see what went
  // out, where it landed, and how it did — otherwise "publish" is a write-only hole.

  /**
   * The caller's history, and the owner's too for an agent on connections:read-as-owner (each item
   * says whose). Scoped by the query, so there is nothing to filter afterwards.
   */
  router.get('/v1/connections/attempts', requireAuth(), requireAnyScope('connections:read', 'connections:use'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    // services/connections/history.ts, which the MCP tool calls too (2026-10-15).
    res.json(success(config.nodeId, { attempts: await listPublishHistory(storage, holdersOf(req, 'read'), limit) }));
  });

  /** One item's whole series, oldest first, so a curve can be drawn rather than a single number. */
  router.get('/v1/connections/attempts/:id/metrics', requireAuth(), requireAnyScope('connections:read', 'connections:use'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    // Whose items these may be is the history's own answer, so an agent on connections:read-as-owner
    // reads the numbers of the items it reads the replies of.
    const attempt = await attemptOf(storage, holdersOf(req, 'read'), req.params.id as string);
    // Absent and not-yours answer alike, as everywhere else in this file.
    if (!attempt) {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'no such published item of yours'));
    }
    res.json(success(config.nodeId, { samples: await storage.listPublishMetrics(attempt.id) }));
  });

  /**
   * Ask the platform how an item is doing, now, and keep the answer.
   *
   * A POST because it has effects: it spends a request at the provider and, on X, actual money.
   * Nothing in this node schedules it — a reading happens because a person asked for one. A timer
   * that refreshes a dashboard would be a standing bill nobody agreed to.
   */
  router.post('/v1/connections/attempts/:id/metrics', requireAuth(), requireScope('connections:use'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const item = await publishedItemOf(storage, holdersOf(req, 'read'), req.params.id as string);
    if (!item.ok) return res.status(item.status).json(error(config.nodeId, item.code, item.reason));
    const { attempt, externalRef, connection } = item;
    const provider = findProvider(providers, connection.provider);
    if (!provider) {
      return res.status(400).json(error(config.nodeId, 'PROVIDER_GONE', 'that provider is no longer available'));
    }

    const key = requireEncryptionKey(config);
    if (!key) {
      return res.status(503).json(error(config.nodeId, 'NO_ENCRYPTION_KEY', 'this server cannot read stored credentials'));
    }
    const ctx: ConnectContext = { config, storage, providers, key };
    const fresh = await ensureFreshCredential(ctx, connection.id);
    if (!fresh.ok) {
      return res.status(400).json(error(config.nodeId, fresh.code, fresh.reason));
    }

    const out = await readMetrics({
      provider, connection, credential: fresh.credential, externalRef,
    });
    if (!out.ok) {
      // 409 rather than 502 when the platform simply will not tell an author this: nothing is
      // broken and nothing is worth retrying, which a 5xx would invite.
      return res.status(out.permanent ? 409 : 502).json(
        error(config.nodeId, out.permanent ? 'NOT_MEASURABLE' : 'METRICS_UNAVAILABLE', out.reason));
    }

    const stored = toStoredSample(attempt.id, out.sample);
    await storage.addPublishMetric(stored);
    res.json(success(config.nodeId, { sample: stored }));
  });

  // ── The caller's OWN app credentials at a provider ───────────────────────────
  //
  // Registered BEFORE /v1/connections/:id so a literal path segment is never eaten by the id
  // parameter. `clients` would otherwise be a perfectly valid connection id as far as the router is
  // concerned, and the bug only appears once someone actually calls it.
  //
  // WHAT THIS IS FOR. Without it, every user of a node reaches a provider through one registration:
  // the node's. To LinkedIn or X they are one application, sharing one rate limit, one reputation
  // and, on X, one bill, because pay-per-use charges the app rather than the member. A principal
  // who brings their own app spends their own allowance and carries their own name.
  // The projection (toPublicClient) lives in services/connections/access.ts since 2026-09-05, so the
  // Access page's composite read carries the same shape without a second copy of it.

  router.get('/v1/connections/clients', requireAuth(), requireScope('connections:read'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const principal = resolve(req);
    const rows = await storage.listPrincipalProviderClients(principal);
    const clients = await Promise.all(rows.map(async (r) =>
      toPublicClient(r, await storage.countConnectionsByProviderClient(r.id))));
    res.json(success(config.nodeId, { clients }));
  });

  router.put('/v1/connections/clients', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const principal = resolve(req);
    const account = await accountsNow(storage, principal);
    const body = req.body as {
      provider?: unknown; client_id?: unknown; client_secret?: unknown; tenant?: unknown;
    };
    const providerId = typeof body.provider === 'string' ? body.provider : '';
    const clientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
    const clientSecret = typeof body.client_secret === 'string' ? body.client_secret.trim() : '';
    const tenant = typeof body.tenant === 'string' ? body.tenant.trim() : '';

    const provider = findProvider(providers, providerId);
    if (!provider) {
      return res.status(404).json(error(config.nodeId, 'UNKNOWN_PROVIDER', `There is no service called "${providerId}" here. Check the name, or see which ones are available.`));
    }
    // An attach-only provider has no authorization round, so a client id means nothing to it. Taking
    // one and storing it would be accepting a secret this node can never use.
    if (provider.credentialShape !== 'oauth2') {
      return res.status(400).json(error(config.nodeId, 'NOT_AN_OAUTH_PROVIDER',
        `${provider.id} is connected by supplying a credential, not by registering an app`));
    }
    if (!clientId || !clientSecret) {
      return res.status(400).json(error(config.nodeId, 'INVALID_CLIENT',
        'both client_id and client_secret are required'));
    }
    // A tenant goes into a URL PATH, so it is checked here rather than at the point it is
    // interpolated: 'common', 'organizations', 'consumers', or a directory GUID. Refused rather
    // than silently corrected, because a wrong tenant fails at Microsoft with a message about the
    // application and names nothing the person can act on — the correction would just move the
    // confusion further away.
    if (tenant && !/^[A-Za-z0-9-]{1,64}$/.test(tenant)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_TENANT',
        'tenant is your Entra directory: "common", "organizations", "consumers", or the directory id (a GUID). It is on the app registration\'s Overview page as "Directory (tenant) ID".'));
    }

    const key = requireEncryptionKey(config);
    if (!key) {
      return res.status(503).json(error(config.nodeId, 'NO_ENCRYPTION_KEY',
        'This server is not set up to keep secrets safely yet. Whoever runs it can switch that on.'));
    }

    const stored = await account.write(() => storage.upsertPrincipalProviderClient({
      id: randomUUID(),
      provider: provider.id,
      instance: null,
      principal,
      clientId,
      // Sealed exactly like a user token. It is the caller's secret, not the node's, and a table
      // that holds one in the clear teaches the next one to do the same.
      clientSecret: sealCredential({ shape: 'oauth2', accessToken: clientSecret }, key),
      tenant: tenant || null,
      registeredAt: new Date().toISOString(),
    }));

    // EXISTING CONNECTIONS ARE NOT RETARGETED. Each one remembers the client that minted its token
    // and can only be refreshed by that one. Silently repointing them here would break every
    // connection made before this moment, on its next renewal, hours later.
    const count = await storage.countConnectionsByProviderClient(stored.id);
    logger.info('connections: a principal registered their own client', {
      principal, provider: provider.id,
    });
    res.json(success(config.nodeId, { client: toPublicClient(stored, count) }, [
      { description: 'Connect an account with it', method: 'POST', url: '/v1/connections/start' },
    ]));
  });

  router.delete('/v1/connections/clients/:provider', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const principal = resolve(req);
    const providerId = req.params.provider as string;

    const existing = await storage.getPrincipalProviderClient(providerId, principal);
    // Absent and not-yours are the same 404: the lookup is scoped to the principal, so a row that
    // belongs to someone else is simply not found rather than found and then denied.
    if (!existing) {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'no client of yours for that provider'));
    }

    // REFUSED WHILE ANYTHING STILL DEPENDS ON IT. Those connections can only be refreshed by this
    // client; deleting it would leave them working until their token expires and then failing with
    // an error nobody could trace back to this moment. Saying so now beats a mystery next week.
    const count = await storage.countConnectionsByProviderClient(existing.id);
    if (count > 0) {
      return res.status(409).json(error(config.nodeId, 'CLIENT_IN_USE',
        `${count} connected account(s) were made with this app and can only be renewed by it. Disconnect them first.`));
    }

    await storage.deletePrincipalProviderClient(providerId, principal);
    res.json(success(config.nodeId, { deleted: true }));
  });

  // ── GET /v1/connections ── the caller's own, never anyone else's.
  //
  // `connections:use` and `connections:read-through` are accepted alongside `connections:read`
  // because a granted app holds one of those and never the first, and an app that may publish to a
  // connection, or read through one, has to be able to NAME it. Building a test app against this
  // capability is what surfaced it: the publish verb existed with no way to reach a connection id,
  // which is a permission that cannot be exercised.
  //
  // Safe because the projection is the gate, not the scope: toPublic() is the ONLY thing that ever
  // leaves this route, and it carries provider, account label and status — decision K1's answer to
  // "what may an app know" — while the credential and the provider's own scope vocabulary never
  // appear in it.
  router.get('/v1/connections', requireAuth(), requireAnyScope('connections:read', 'connections:use', 'connections:read-through'), async (req: Request, res: Response) => {
    // Answered with connections switched off too, and the answer says so: a person sees what the node
    // still holds and takes it away (Jouni, 2026-12-25). Nothing is used by listing it.
    // The caller's own, and an agent's owner's on the words for it (feature-list audit 128).
    res.json(success(config.nodeId, {
      connections: await listUsableConnections(storage, holdersOf(req, 'name')),
      connections_enabled: config.connectionsEnabled,
    }));
  });

  // ── POST /v1/connections/start ──
  router.post('/v1/connections/start', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const c = ctx(res);
    if (!c) return;

    const provider = str(req.body?.provider);
    if (!provider) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'provider is required'));
      return;
    }
    const mode: ConnectionMode = req.body?.mode === 'shared' ? 'shared' : 'personal';
    // The owner on a page of this node binds the round to this browser now. Anyone else (an agent,
    // a CLI) gets the node's confirmation page, where the owner confirms in their own browser
    // (middleware/oauth-round-cookie.ts; secrets audit 2026-10-09, chapter 2).
    const inBrowser = browserCanBind(req, callerOf(req, config.nodeId, storage).inPerson);
    const result = await startAuthorization(c, {
      principal: resolve(req),
      provider,
      instance: str(req.body?.instance) || undefined,
      // Which page, for a provider whose one sign-in reaches several (Facebook).
      account: str(req.body?.account) || undefined,
      mode,
      returnUrl: str(req.body?.return_url),
      ...(inBrowser ? browserRoundBinding(req, res, connectCallbackPath(config)) : {}),
    });
    if (!result.ok) {
      // The reason travels with the refusal. "Disabled" alone leaves an operator nothing to act on.
      res.status(result.code === 'UNKNOWN_PROVIDER' ? 404 : 400)
        .json(error(config.nodeId, result.code, result.reason));
      return;
    }
    res.json(success(config.nodeId, {
      authorize_url: inBrowser ? result.authorizeUrl : result.approvalUrl,
      state: result.state,
      owner_confirms: !inBrowser,
    }));
  });

  // ── POST /v1/connections/attach ──
  // The other half of connecting: a provider with no authorization round, where the user supplies a
  // credential instead. It existed as a provider entry before it existed as a route, which meant
  // Bluesky was advertised in discovery with no way to connect it — the same "the gate is
  // decorative" failure the YouTube case is asserted against.
  router.post('/v1/connections/attach', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const c = ctx(res);
    if (!c) return;
    const provider = str(req.body?.provider);
    if (!provider) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'provider is required'));
      return;
    }
    const raw = (req.body?.fields && typeof req.body.fields === 'object' ? req.body.fields : {}) as Record<string, unknown>;
    const fields: Record<string, string> = {};
    for (const k of Object.keys(raw)) if (typeof raw[k] === 'string') fields[k] = raw[k];

    const result = await attachCredential(c, {
      principal: resolve(req),
      provider,
      mode: req.body?.mode === 'shared' ? 'shared' : 'personal',
      fields,
    });
    if (!result.ok) {
      res.status(result.code === 'UNKNOWN_PROVIDER' ? 404 : 400)
        .json(error(config.nodeId, result.code, result.reason));
      return;
    }
    // The supplied secret is not echoed anywhere in this response, and toPublic() has no field for
    // it at any level.
    res.status(result.created ? 201 : 200)
      .json(success(config.nodeId, { connection: toPublic(result.connection), created: result.created }));
  });

  // ── GET /v1/connections/callback ──
  // Unauthenticated BY NECESSITY: the provider redirects a browser here and that browser may carry
  // no session. Its gates are the single-use state and the round's browser binding; see
  // routes/connections-callback.ts.
  const answerCallback = answerConnectCallback(config, storage, providers);
  router.get('/v1/connections/callback', (req: Request, res: Response) => answerCallback(req, res, {
    state: str(req.query.state), code: str(req.query.code), providerError: str(req.query.error), iss: str(req.query.iss), callbackTag: '',
  }));
  // The address of one instance's own answers (services/connections/internal/issuer.ts).
  router.get('/v1/connections/callback/:issuer', (req: Request, res: Response) => answerCallback(req, res, {
    state: str(req.query.state), code: str(req.query.code), providerError: str(req.query.error), iss: str(req.query.iss), callbackTag: str(req.params.issuer),
  }));

  // ── DELETE /v1/connections/:id ──
  // Asks no switch: a person takes their account away whether or not the node uses connections now.
  router.delete('/v1/connections/:id', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    const c = ctx(res);
    if (!c) return;
    const id = req.params.id as string;
    const conn = await storage.getConnection(id);
    // Identical answer for absent and not-yours: the difference between them is an enumeration.
    if (!conn || conn.principal !== resolve(req)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such connection'));
      return;
    }
    const result = await revokeConnection(c, id);
    if (!result.ok) {
      res.status(400).json(error(config.nodeId, result.code, result.reason));
      return;
    }
    // told_provider is reported honestly: the local credential is always gone, but whether the
    // provider was reachable to be told is a fact the owner may want to act on.
    res.json(success(config.nodeId, { revoked: true, told_provider: result.toldProvider }));
  });

  // ── POST /v1/connections/publish ──
  // Gate, then credential, then recipe, then record the outcome. The gate has already written the
  // attempt by the time anything leaves the node, which is what makes a retry safe.
  router.post('/v1/connections/publish', requireAuth(), requireScope('connections:use'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const c = ctx(res);
    if (!c) return;
    const principal = resolve(req);
    const storageKey = str(req.body?.storage_key);
    const caption = typeof req.body?.caption === 'string' ? req.body.caption : '';
    const params = (req.body?.params && typeof req.body.params === 'object' ? req.body.params : {}) as Record<string, unknown>;
    const connectionId = str(req.body?.connection_id);
    const appId = str(req.body?.app_id);
    const action = str(req.body?.action);
    // Only the literal true: a post that may be public is sent again on the caller's own word.
    const retryUnconfirmed = req.body?.retry_unconfirmed === true;
    const reader = readerFor({ storage, config }, req.auth);

    if (!connectionId && !(appId && action)) {
      res.status(400).json(error(
        config.nodeId, 'INVALID_INPUT',
        'either connection_id (your own account) or app_id + action (a delegated channel) is required',
      ));
      return;
    }

    // A publish to one's OWN connection goes through runOwnPublish, which is the SAME path the
    // scheduler takes. Two copies of "open the gate, refresh, call the recipe, record" is how one of
    // them eventually skips the gate, and skipping the gate publishes the same video twice.
    if (connectionId) {
      const out = await runOwnPublish(c, { publisher: principal, connectionId, storageKey, caption, params, reader, retryUnconfirmed });
      if (!out.ok) {
        // A failure AFTER an attempt was opened is a 502 (the provider's answer); one before it is
        // the caller's own input.
        refusePublish(res, out.classified ? 403 : out.notFound ? 404 : out.attemptId ? 502 : 400, out);
        return;
      }
      // Waiting states are honest outcomes, not errors: `held` is moderation and `queued` is a spent
      // allowance. Reporting either as a failure teaches a caller to retry, which makes both worse.
      res.json(success(config.nodeId, { attempt: withoutPost(out.attempt), replay: out.replay, url: out.url }));
      return;
    }

    // The delegated path: an app acting over someone else's shared channel. Different gate, because
    // the interesting constraints (per-user cap, moderation, fixed parameters) live on a delegation.
    // The delegation is found by app id and action, which channel owners type; a pair held on two
    // channels (written before a second one was refused) publishes nowhere rather than through
    // whichever row the store returns first (secaudit2026oct22, h50/connections-delegation-lookup-unscoped).
    if ((await delegationChannels(appId, action)).size > 1) {
      res.status(409).json(error(config.nodeId, 'DELEGATION_AMBIGUOUS',
        `More than one channel has given app "${appId}" the action "${action}", so it is not clear which one to publish on. Ask the channel owners to give the app distinct ids.`));
      return;
    }
    // The body's app id names the delegation; the signed token says whether the caller is that app,
    // one of its users, or the channel owner (secaudit2026oct26, delegated-publish/app-id-not-bound-to-caller).
    const caller = await delegationCallerDecision({ storage, config }, req.auth!, appId, action);
    if (caller.kind === 'refuse') {
      res.status(403).json(error(config.nodeId, caller.refusal.code, caller.refusal.reason));
      return;
    }
    // An app by another author on a delegation named by file name alone waits for the channel owner (round 8c).
    if (caller.kind === 'pending') return void res.status(202).json(success(config.nodeId, { approval_request: caller.pending }));
    let file: { bytes: Buffer; mimeType: string; name: string } | null = null;
    let record: StoredFileRecord | null = null;
    if (storageKey) {
      const stored = await storage.getStorageFile(principal, storageKey);
      if (!stored) {
        res.status(404).json(error(config.nodeId, 'NO_SUCH_FILE', `You have no file saved under "${storageKey}". Check the name, or upload it first.`));
        return;
      }
      // Leaving for an outside service, checked before the gate writes an attempt (TARGET-082).
      const { left } = await reader.leave([storageKey], k => fileTarget(principal, k, stored.workspaceRef), { kind: 'external', to: `app:${appId}/${action}` });
      if (left.length) {
        res.status(403).json(refuseClassified(config, { thing: 'file', done: 'published', details: { storage_key: storageKey, label: left[0]!.label, reason: left[0]!.reason } }));
        return;
      }
      record = stored;
      file = { bytes: stored.data, mimeType: stored.mimeType, name: storageKey.split('/').pop() ?? storageKey };
    }

    const gate = await openPublish(
      storage, { publisher: principal, appId, action, storageKey, caption, params, retryUnconfirmed, file: record }, { sharedDailyLimit: dailyLimitOf(c) },
    );
    if (!gate.ok) {
      refusePublish(res, gate.code === 'NOT_FOUND' ? 404 : 400, gate);
      return;
    }
    // The same last half as the own path: credential, recipe, record, and the address of the answer.
    const out = await finishPublish(c, gate, { caption, file });
    if (!out.ok) {
      // The channel owner's account could not be used (400), or the provider answered no (502).
      refusePublish(res, out.stage === 'account' ? 400 : 502, out);
      return;
    }
    res.json(success(config.nodeId, { attempt: withoutPost(out.attempt), replay: out.replay, url: out.url }));
  });

  // ── POST /v1/connections/:id/delegations ──
  // Granting an app ONE named action over a channel, with the parameters it may not choose already
  // decided. This is deliberately not "let this app use my connection".
  router.post('/v1/connections/:id/delegations', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const account = await accountsNow(storage, resolve(req));
    const id = req.params.id as string;
    const conn = await storage.getConnection(id);
    if (!conn || conn.principal !== resolve(req)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such connection'));
      return;
    }
    if (conn.mode !== 'shared') {
      res.status(400).json(error(
        config.nodeId, 'NOT_A_SHARED_CHANNEL',
        'Only a shared channel can be delegated. A personal connection is used by its owner alone.',
      ));
      return;
    }
    const appId = str(req.body?.app_id);
    const action = str(req.body?.action);
    if (!appId || !action) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'app_id and action are required'));
      return;
    }
    const provider = findProvider(providers, conn.provider);
    if (provider && !provider.capabilities.includes(action)) {
      res.status(400).json(error(
        config.nodeId, 'UNKNOWN_ACTION',
        `${conn.provider} cannot do "${action}". Choose one of these instead: ${provider.capabilities.join(', ')}`,
      ));
      return;
    }

    const raw = req.body?.per_user_limit as { count?: unknown; window_hours?: unknown } | undefined;
    const perUserLimit = raw && typeof raw.count === 'number' && raw.count > 0
      ? { count: raw.count, windowHours: typeof raw.window_hours === 'number' && raw.window_hours > 0 ? raw.window_hours : 24 }
      : null;
    // 'hold' is the default and stays the default: content published under the owner's name on
    // their own channel is exactly the case where a preview is worth the friction.
    const moderation: ModerationMode = req.body?.moderation === 'auto' ? 'auto' : 'hold';
    // One (app id, action) belongs to one channel: the publish finds its delegation by that pair
    // alone, so a second channel's delegation for it would make the publish land on either.
    const held = await delegationChannels(appId, action);
    held.delete(id);
    if (held.size > 0) {
      res.status(409).json(error(config.nodeId, 'DELEGATION_IN_USE',
        `App id "${appId}" already has the action "${action}" on another channel. Give this app a different app id for your channel.`));
      return;
    }
    const now = new Date().toISOString();

    await account.write(() => storage.upsertDelegation({
      id: randomUUID(),
      connectionId: id,
      appId,
      action,
      fixed: (req.body?.fixed && typeof req.body.fixed === 'object' ? req.body.fixed : {}) as Record<string, unknown>,
      perUserLimit,
      moderation,
      enabled: req.body?.enabled !== false,
      createdAt: now,
      updatedAt: now,
    }));
    // Read back from THIS channel's rows, never by the pair alone.
    const stored = (await storage.listDelegations(id)).find(d => d.appId === appId && d.action === action);
    // Bound to one author's app when it is made (secaudit2026oct26 round 8c, services/connections/delegation-binding.ts).
    if (stored) await bindOnSave(storage, config.nodeId, ownerGhiiOf(conn.principal), stored);
    res.status(201).json(success(config.nodeId, { delegation: stored && await delegationView(storage, config.nodeId, stored) }));
  });

  // ── GET /v1/connections/:id/delegations ──
  router.get('/v1/connections/:id/delegations', requireAuth(), requireScope('connections:read'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const id = req.params.id as string;
    const conn = await storage.getConnection(id);
    if (!conn || conn.principal !== resolve(req)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such connection'));
      return;
    }
    res.json(success(config.nodeId, { delegations: await Promise.all((await storage.listDelegations(id)).map(d => delegationView(storage, config.nodeId, d))) }));
  });

  // ── PATCH /v1/connections/delegations/:did ── the one-gesture stop.
  router.patch('/v1/connections/delegations/:did', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const did = req.params.did as string;
    const delegation = await storage.getDelegation(did);
    const conn = delegation ? await storage.getConnection(delegation.connectionId) : undefined;
    if (!delegation || !conn || conn.principal !== resolve(req)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such delegation'));
      return;
    }
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'enabled (boolean) is required'));
      return;
    }
    await storage.setDelegationEnabled(did, req.body.enabled);
    res.json(success(config.nodeId, { delegation: await storage.getDelegation(did) }));
  });

  // ── GET /v1/connections/delegations/:did/quota ──
  // Readable BEFORE anything is refused. A ceiling a person only meets by hitting it is
  // indistinguishable from a broken feature.
  router.get('/v1/connections/delegations/:did/quota', requireAuth(), requireScope('connections:read'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const did = req.params.did as string;
    const delegation = await storage.getDelegation(did);
    const conn = delegation ? await storage.getConnection(delegation.connectionId) : undefined;
    if (!delegation || !conn || conn.principal !== resolve(req)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such delegation'));
      return;
    }
    const provider = findProvider(providers, conn.provider);
    const status = await quotaStatus(storage, did, provider?.sharedDailyLimit ?? null, conn);
    res.json(success(config.nodeId, { quota: status, per_user_limit: delegation.perUserLimit }));
  });

  /**
   * Read something from a connected account.
   *
   * The direction this surface never had. Everything before it writes OUT: this is the one that
   * brings a person's own data home from wherever it lives behind somebody's OAuth.
   *
   * POST rather than GET even though it reads, and that is not a mistake. It spends a request at
   * the provider against a rate limit the person owns, the parameters are a body rather than a
   * query string because a mail search is one, and nothing that costs somebody else's allowance
   * belongs behind a URL a browser will prefetch.
   *
   * `connections:read-through`, neither `connections:read` nor `connections:use`. Reading the LIST
   * of connections is knowing what you attached, publishing and sending through one is `use`, and
   * reading what is IN one (a mailbox, its attachments, its send-as addresses) is a third favour
   * with its own sentence on the consent screen. It rode `use` until 2026-09-24, so an app the owner
   * allowed to publish could search their mail (security audit A5-1).
   */
  router.post('/v1/connections/:id/read/:resource', requireAuth(), explainReadThrough, requireScope('connections:read-through'), async (req: Request, res: Response) => {
    if (!capabilityOn(res)) return;
    const principal = resolve(req);
    // Absent and not-yours answer alike, as everywhere else in this file. An agent reads its owner's
    // connection on connections:read-as-owner (feature-list audit 128).
    const connection = await requireUsableConnection(storage, holdersOf(req, 'read'), req.params.id as string);
    if (!connection) {
      // The owner's mailbox, which GET /v1/connections lists to this agent on connections:use, is not
      // "no such connection": the refusal names the missing permission, as the MCP mail tools do.
      const refusal = await readAsOwnerRefusal(storage, principal, `${req.auth!.owner}@${config.nodeId}`, req.auth!.scopes, req.params.id as string);
      if (refusal) {
        return res.status(403).json(error(config.nodeId, refusal.code, refusal.message, undefined, { scope: CONNECTIONS_READ_AS_OWNER_SCOPE }));
      }
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such connection of yours'));
    }

    const key = requireEncryptionKey(config);
    if (!key) {
      return res.status(503).json(error(config.nodeId, 'NO_ENCRYPTION_KEY', 'this server cannot read stored credentials'));
    }

    const ctx: ConnectContext = { config, storage, providers, key };
    const params = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    if (req.params.resource === 'attachment' && params.store === true) {
      return answerStoredAttachment(req, res, config, storage, ctx, connection.id, principal, params);
    }
    // The alias list is read from the mailbox, so a send connection's is read through its reading sibling.
    const aliases = req.params.resource === 'sendAs';
    const source = aliases ? await aliasSource(ctx, connection) : connection;
    if ('code' in source) return res.status(source.status).json(error(config.nodeId, source.code, source.message));
    const out = await readResource(ctx, source.id, req.params.resource as string, params as Record<string, unknown>);

    if (!out.ok) return res.status(statusOfReadRefusal(out.code)).json(error(config.nodeId, out.code, out.message));

    // Mail is content from outside, read live: its content risk marks travel with it to an AI reader.
    res.json(success(config.nodeId, await withOutsideRisk({ storage, config }, callerOf(req, config.nodeId, storage),
      { ref: `${req.params.id as string}:${out.resource}`, content: out.data },
      { provider: out.provider, resource: out.resource, data: out.data, ...(aliases ? verifiedAliases(out.data) : {}) })));
  });

  return router;
}
