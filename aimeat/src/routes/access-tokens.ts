/**
 * @file access-tokens.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Owner-created Personal Access Tokens (PATs) for agents. The owner mints a
 *   reusable, revocable Bearer token in profile > access-tab, granting either selected agent
 *   scopes (a scoped, sandboxed test GAII) or — when explicitly chosen — full owner / operator
 *   access. Agents exchange the token for a short access JWT to act on the owner's behalf
 *   (e.g. drive/verify a webapp they built). Only the SHA-256 hash of the raw token is stored.
 * @structure accessTokensRouter() — GET /v1/access/overview (owner, or account:security) +
 *   POST/GET/DELETE /v1/access/tokens (owner) + POST /v1/auth/token/exchange (token is the auth).
 * @usage app.use(accessTokensRouter(config, storage));
 * @version-history
 * 2026-12-30 - expires_in over ten years is refused with the limit (utils/expiry.ts; security review portion 98).
 * 2026-12-13 - DELETE also ends what a session on the revoked tokens approved: an agent's credentials,
 *   an app grant, an ecosystem app (services/owner/pat-approvals.ts). Their data stays (security review M3).
 * 2026-12-13 - A token made by a session that runs on a token is part of that token: it never expires
 *   after it, and DELETE revokes it with it, at any depth. Before, a Full token's session made Full
 *   tokens that kept working after the person revoked the first one (security review M3).
 * 2026-12-05 - POST /v1/access/tokens takes `preset` (services/scope/token-presets.ts): its words and its
 *   lifetime when the body names none; the overview answers token_presets and token_scopes
 *   (wish-p-syavain-joka-saa-vain-julkaista-paketit).
 * 2026-10-25 - The exchanged JWT carries the `pat` claim (the PAT's id), so revoking the PAT ends the
 *   JWT at the next request instead of at its expiry (secaudit2026oct22, exchanged-pat-jwt-outlives-revoke).
 * v1.3.1 - 2026-10-05 - The node's scope ceiling is exceedsCeiling (utils/scope-coverage.ts; secaudit 2026-10, C3).
 * v1.3.0 - 2026-09-29 - The exchanged JWT carries the `via: 'pat'` claim, so classification reads it as
 *   an AI (TARGET-082 V4). Roles and scopes are unchanged.
 * v1.2.0 - 2026-09-05 - The overview carries the sign-in state, the open sessions grouped, the
 *   accounts connected elsewhere and the base package (AccessTabService v2), and opens to a principal
 *   holding account:security as well as the owner, so aimeat_access_list on the connector and CLI
 *   surfaces answers through this door with the agent's own credential.
 * v1.1.0 - 2026-07-16 - Add GET /v1/access/overview: the Access tab's 6-request mount folded into one
 *   composite (AccessTabService, Phase 4). Owner-gated; individual endpoints stay for interactive refresh.
 * v1.0.0 - 2026-06-03 - Initial (plan 2026-06-03-agent-access-tokens).
 */
import { Router } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole, requireRoleOrScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { issueJWT } from '../auth/jwt.js';
import { buildGAII } from '../utils/gaii.js';
import { LIFETIME_MAX_SECONDS } from '../utils/expiry.js';
import { hashToken } from '../services/owner/session.js';
import { resolvePat, patParentOf, revokePatAndChildren } from '../services/owner/access-token.js';
import { patApprovalHooks } from './agents/pat-approval-hooks.js';
import { createAccessTabService } from '../services/db/access-tab-db-service.js';
import { ACCOUNT_SECURITY_SCOPE, exceedsCeiling } from '../utils/scope-coverage.js';
import { presetById, TOKEN_PRESETS } from '../services/scope/token-presets.js';
import { isOperatorCaller } from '../services/operator/override.js';

export function accessTokensRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const accessDb = createAccessTabService(storage, config);

  /* ── GET /v1/access/overview — the whole Access page in ONE call: consent, public key, the apps'
   * grants, the tokens, sharing groups, agent defaults, and since 2026-09-05 the sign-in state, the
   * open sessions grouped, the accounts connected elsewhere and the base package. The owner reads it,
   * and so does a principal the owner ticked account:security for (the MCP tool's road in): the word
   * is outside every wildcard, so "full access" does not open this door. `owner` is the account name
   * every principal in the person's name carries, which is exactly the account the answer is about. ── */
  router.get('/v1/access/overview', requireAuth(), requireRoleOrScope('owner', ACCOUNT_SECURITY_SCOPE), async (req, res) => {
    const owner = req.auth!.owner as string;
    const data = await accessDb.overview(owner, `${owner}@${config.nodeId}`, req.auth!.sessionId, { isOperator: await isOperatorCaller(storage, req.auth) });
    res.json(success(config.nodeId, data));
  });

  // POST /v1/access/tokens — create a personal access token (owner only)
  router.post('/v1/access/tokens', requireAuth(), requireRole('owner'), async (req, res) => {
    const owner = req.auth!.owner;
    const isOperator = req.auth!.roles.includes('operator');
    const { label, scopes, grant_owner, grant_operator, read_owner_data, preset: presetId } = req.body ?? {};
    let { expires_in } = req.body ?? {};

    if (!label || typeof label !== 'string' || label.length > 120) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'label is required (max 120 chars)'));
      return;
    }

    // A preset names the task (services/scope/token-presets.ts): its words when the body names none,
    // and its lifetime when the body names none. Words the body names win, so a person may change a
    // preset's ticks before making the token.
    const preset = presetId === undefined ? null : presetById(presetId);
    if (presetId !== undefined && !preset) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `preset must be one of: ${TOKEN_PRESETS.map((p) => p.id).join(', ')}`));
      return;
    }
    if (preset && expires_in === undefined) expires_in = preset.expires_in;

    const grantOwner = grant_owner === true;
    const grantOperator = grant_operator === true;
    // Accepted for compatibility and recorded, but nothing reads it: no gate, route or
    // service ever consulted this flag, so a token minted with it behaves exactly like one
    // minted without. The control that offered it was removed from the form on 2026-08-09
    // rather than wired up — `?owner_scope=true` is the real mechanism and is gated per
    // principal, and switching this on would have silently widened every token already
    // stored with it true.
    const readOwnerData = read_owner_data === true;

    // Only an operator may mint an operator token.
    if (grantOperator && !isOperator) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only an operator can create an operator-level token'));
      return;
    }

    // Scopes required + validated only for scoped tokens (owner/operator bypass scopes).
    let tokenScopes: string[] = [];
    if (!grantOwner && !grantOperator) {
      tokenScopes = Array.isArray(scopes) ? scopes.filter((s: unknown): s is string => typeof s === 'string') : preset ? [...preset.scopes] : [];
      if (tokenScopes.length === 0) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'At least one scope is required for a scoped token'));
        return;
      }
      // Validate against the node maximum — same rule as agent provisioning.
      if (exceedsCeiling(config.maxAgentScopes, tokenScopes).length > 0) {
        res.status(400).json(error(config.nodeId, 'INVALID_SCOPES', `Your assistant asked for more than this server allows. Choose fewer permissions, or ask whoever runs this server.`));
        return;
      }
    }

    // Optional absolute expiry.
    let expiresAt: string | null = null;
    if (expires_in != null && expires_in !== '') {
      const secs = parseInt(String(expires_in), 10);
      if (isNaN(secs) || secs <= 0) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'expires_in must be a positive number of seconds'));
        return;
      }
      if (secs > LIFETIME_MAX_SECONDS) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `expires_in may be at most ${LIFETIME_MAX_SECONDS} seconds (ten years). Leave it out for a token that does not expire.`));
        return;
      }
      expiresAt = new Date(Date.now() + secs * 1000).toISOString();
    }

    // A session that runs on a personal access token makes a token that is part of that one: it
    // records it, never expires after it, and is revoked with it (patParentOf, revokePatAndChildren).
    // Making one stays possible; it no longer outlives the person's revoke of the first token.
    const parent = await patParentOf(storage, req.auth!, expiresAt);
    if ('refused' in parent) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'The access token this session runs on is revoked or expired'));
      return;
    }
    expiresAt = parent.expiresAt;

    const id = randomUUID();
    // Owner/operator tokens act as the owner; scoped tokens get a dedicated sandboxed GAII.
    const gaii = (grantOwner || grantOperator)
      ? `${owner}@${config.nodeId}`
      : buildGAII(`apptester-${id.slice(0, 8)}`, owner, config.nodeId);

    const rawToken = 'aimeat_pat_' + randomBytes(32).toString('hex');
    const now = new Date().toISOString();

    await storage.createPat({
      id, tokenHash: hashToken(rawToken), label, owner,
      scopes: tokenScopes, grantOwner, grantOperator, readOwnerData, gaii,
      createdAt: now, expiresAt, lastUsedAt: null, revoked: false, parentId: parent.parentId,
    });
    // The first token revoked while this one was being written: the revoke's walk may have read the
    // list before this row existed, so this request ends what it made.
    if (parent.parentId) {
      const now2 = await storage.getPatById(parent.parentId);
      if (!now2 || now2.revoked) {
        await storage.revokePat(id, owner);
        res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'The access token this session runs on is revoked or expired'));
        return;
      }
    }

    // SECURITY: the raw token is shown only once; never cache it.
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.status(201).json(success(config.nodeId, {
      id,
      token: rawToken,
      label,
      gaii,
      scopes: tokenScopes,
      grant_owner: grantOwner,
      grant_operator: grantOperator,
      read_owner_data: readOwnerData,
      expires_at: expiresAt,
      exchange_url: '/v1/auth/token/exchange',
      note: 'Shown only once. Agents exchange it at POST /v1/auth/token/exchange (Authorization: Bearer <token>) for a short access token.',
    }));
  });

  // GET /v1/access/tokens — list the owner's active tokens (never the raw token)
  router.get('/v1/access/tokens', requireAuth(), requireRole('owner'), async (req, res) => {
    const pats = await storage.listPats(req.auth!.owner);
    res.json(success(config.nodeId, {
      tokens: pats.map((p) => ({
        id: p.id,
        label: p.label,
        gaii: p.gaii,
        scopes: p.scopes,
        grant_owner: p.grantOwner,
        grant_operator: p.grantOperator,
        read_owner_data: p.readOwnerData,
        created_at: p.createdAt,
        last_used_at: p.lastUsedAt,
        expires_at: p.expiresAt,
      })),
      total: pats.length,
    }));
  });

  // DELETE /v1/access/tokens/:id — revoke a token
  router.delete('/v1/access/tokens/:id', requireAuth(), requireRole('owner'), async (req, res) => {
    const id = req.params.id as string;
    // The tokens a session on this one made are revoked with it (services/owner/access-token.ts), and what
    // those sessions approved ends: an agent, an app grant, an ecosystem app (services/owner/pat-approvals.ts).
    const ok = await revokePatAndChildren(storage, id, req.auth!.owner, patApprovalHooks);
    if (!ok) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Token not found or already revoked'));
      return;
    }
    res.json(success(config.nodeId, { revoked: true, id }));
  });

  // POST /v1/auth/token/exchange — exchange a PAT (the token is the auth) for a short access JWT
  router.post('/v1/auth/token/exchange',
    rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })),
    async (req, res) => {
      const authHeader = req.headers.authorization;
      const raw = (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null)
        || (typeof req.body?.token === 'string' ? req.body.token : null);
      if (!raw) {
        res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'Provide the access token as a Bearer header or body.token'));
        return;
      }

      const r = await resolvePat(storage, raw);
      if (!r) {
        res.status(401).json(error(config.nodeId, 'INVALID_TOKEN', 'Invalid, revoked, or expired access token'));
        return;
      }
      await storage.touchPat(r.patId, new Date().toISOString());

      const includeScopes = r.roles.includes('agent');
      const token = await issueJWT({
        sub: r.sub,
        owner: r.owner,
        node: config.nodeId,
        roles: r.roles,
        ...(includeScopes ? { scopes: r.scopes } : {}),
        // The mark the auth middleware sets on a raw PAT, carried into the JWT made from it, so the
        // session reads as the raw PAT does (reader-kind.ts, docsign). It grants nothing.
        via: 'pat',
        // The PAT row this JWT stands on: credentialRevoked reads it on every request, so revoking
        // the PAT ends this JWT at once (secaudit2026oct22, exchanged-pat-jwt-outlives-revoke).
        pat: r.patId,
      }, config.accessTtlSeconds);

      res.set('Cache-Control', 'no-store');
      res.json(success(config.nodeId, {
        access_token: token,
        token_type: 'Bearer',
        expires_in: config.accessTtlSeconds,
        identity: { sub: r.sub, owner: r.owner, roles: r.roles, ...(includeScopes ? { scopes: r.scopes } : {}) },
      }));
    });

  return router;
}
