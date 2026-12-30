/**
 * @file ecosystem-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The GEAI (ecosystem application) onboarding router — a near-copy of the agent
 *   device-authorization flow (RFC 8628) in routes/agents.ts, minus tasks. An ecosystem app (or an
 *   owner-initiated start) says "hello integration"; the owner approves it from their portal and
 *   selects scopes + data-area allowlist; the connector picks up a long-lived GEAI credential once.
 *   Additive: it does not touch the agent/owner paths.
 * @structure
 *   - POST /v1/ecosystem-apps/hello      — start the handshake, pin the app's key (TOFU), enter pending
 *   - POST /v1/ecosystem-apps/token      — connector polls for the GEAI credential (one-time pickup)
 *   - GET  /v1/ecosystem-apps/pending    — owner lists pending requests
 *   - POST /v1/ecosystem-apps/:userCode/approve — owner approves/denies + selects scopes + data-areas
 *   - GET  /v1/ecosystem-apps            — owner lists their connected GEAIs
 *   - GET  /v1/ecosystem-apps/:app/data  — owner lists the memory the app wrote (its eco: namespace)
 *   - GET/PUT/DELETE /v1/ecosystem-apps/:app/automation/recipe — owner's per-app automation recipe (B4)
 *   - GET  /v1/ecosystem-apps/:app/advisories/pending — owner lists gated advisories awaiting approval (B7)
 *   - POST /v1/ecosystem-apps/:app/advisories/:id/approve — approve → deliver over the tunnel (B8)
 *   - POST /v1/ecosystem-apps/:app/advisories/:id/reject  — reject → drop the advisory (B7)
 *   - DELETE /v1/ecosystem-apps/:app     — owner HARD-DELETES a GEAI binding (row removed + recipe/
 *     eco-capability schedules/pending advisories cleaned up; deposited data preserved)
 * @usage app.use(ecosystemAppsRouter(config, storage, scheduler));
 * @version-history
 *   2026-12-30 — device_code is read as short text (security review portion 98, V7-E).
 *   2026-12-29 — An automation names no holder of a computer's connection: it does no work.
 *   2026-12-26 — POST /:userCode/approve answers 404 for a request that waits for another account, as for
 *     one that does not exist.
 *   2026-12-26 — GET /:app/automation answers its organisms through organismsSeenBy, the member-list rule of
 *     GET /v1/organisms (security review portion 73, F-924d222497).
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-26 — The token that waits for an approved app is sealed with the node's data key; when it does
 *     not open here, POST /token answers expired_token and says to connect the app again (security review, decision U3-6).
 *   2026-12-25 — A hello is stored only while the account it names stands (security review portion 58, C1).
 *   2026-12-25 — GET /pending and the approval say what a removed app of the same name left
 *     (`earlier_data`), and the approval deletes it when the owner asks (services/ecosystem/earlier-data.ts).
 *     GET /:app/data reads it too (security review portion 54).
 *   2026-12-25 — A hello is checked for the type and size of each field, names an account that exists, and
 *     waits in a list that one sender cannot fill for the others (services/ecosystem/hello-request.ts;
 *     security review portion 54).
 *   2026-12-25 — Approving a new key ends the credentials through endEcosystemAppCredentials, push targets
 *     included (security review portion 54, coherence C4).
 *   2026-12-25 — The proof with a same-key hello is taken once and may name this node (security review portion 53, F-7c859a0b0a).
 *   2026-12-22 — Approving a new key ends the push devices registered under the old one too (security review portion 32).
 *   2026-12-13 — An approval by a session on a personal access token records that token on the app
 *     (`approvedByPat`); revoking the token sets the app's status to 'revoked' and ends its sessions,
 *     and keeps its record and data. A token revoked while the approval is written answers 401 and
 *     stops what it gave. The person's own sign-in records null (services/owner/pat-approvals.ts; security
 *     review M3).
 *   v1.13.1 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-19 — GET /v1/ecosystem-apps and DELETE /v1/ecosystem-apps/:app admit the owner's own
 *     agent holding account:security as well as the owner, never an app grant or an ecosystem app,
 *     and run services/ecosystem/owner-apps.ts, which the MCP tools aimeat_ecosystem_app_list and
 *     aimeat_ecosystem_app_revoke run too (feature audit 2026-11-19, 4.4 item 2). The list and the
 *     removal moved there unchanged.
 *   2026-11-15 — A `memory` data area is accepted at hello and approve and left out of what is stored
 *     and shown: GET /pending, the approved binding and GET /v1/ecosystem-apps carry organism areas
 *     and any other area, never a memory one, since a GEAI's own namespace needs no grant and no gate
 *     reads a memory area (approvableDataAreas; audit 2026-11 L045).
 *   v1.13.0 — 2026-11-08 — A word outside every wildcard is granted only when the owner names it:
 *     GET /pending names them (`own_tick_scopes`), an approval without `scopes` grants the request
 *     without them unless the app already held them, and names the rest (`held_back_scopes`)
 *     (secaudit2026nov08 round 14, older item O5).
 *   v1.12.0 — 2026-11-08 — DELETE /v1/ecosystem-apps/:app answers `receivers_kept` (the receivers the
 *     app made, which keep working) and tells the owner (secaudit2026nov08 round 14, maker-lifecycle-not-surfaced).
 *   v1.11.0 — 2026-10-27 — A hello for an app already connected may carry `proof`, a signature by the
 *     pinned key (services/sign-in/device-return-proof.ts), and GET /pending says on a same-key reconnect
 *     whether it was proven (`key_proven`), so the owner sees a request that only names the app's
 *     public key (secaudit2026oct26, token-pickup-without-pinned-key-proof).
 *   v1.10.0 — 2026-10-25 — GET /pending says whether a request reconnects an app the owner already
 *     connected (`reconnect`) and whether its key differs from the pinned one (`key_changed`, with
 *     both fingerprints); approving a key change ends the sessions issued under the old key, as
 *     DELETE does, while a same-key reconnect keeps them (secaudit2026oct22,
 *     rehello-repins-live-binding-key).
 *   v1.9.0 — 2026-10-22 — Mounts the capability-approval routes (ecosystem-apps-capability-approvals.ts)
 *     and GET /v1/ecosystem-apps returns `capability_approvals` (secaudit 2026-10, r45).
 *   v1.8.0 — 2026-10-09 — The approval token carries `auth_time`, the start of the app's refresh chain.
 *     A refresh at POST /v1/auth/refresh now needs a signature by the key pinned here, and the chain
 *     ends a year after the approval (services/ecosystem-refresh.ts; secrets audit 2026-10-09, S-2).
 *   v1.7.1 — 2026-10-05 — The node's scope ceiling is exceedsCeiling (utils/scope-coverage.ts; secaudit 2026-10, C3).
 *   v1.7.0 — 2026-09-29 — GET /:app/data shows the app's records through presentMemories, the
 *     classification check and the credential mask in one call (TARGET-082 V4).
 *   v1.3.0 — 2026-08-15 — Delete ends the app's credentials, and approve writes the row that makes
 *     that possible. The approve path generated a sessionId, stamped it into the ninety-day JWT and
 *     never created the session, so there was nothing to revoke and isSessionRevoked() read the
 *     absence as permission: after the owner deleted an app its bearer kept writing memory for the
 *     rest of its TTL, with the card gone and DELETE answering 404. E2E test-quality audit finding
 *     A6.
 *   v1.2.0 — 2026-07-16 — Add GET /:app/automation composite (schedules + recipe + organisms + advisories)
 *     folding the automation card mount; the agent list stays a separate GET /v1/agents.
 *   v1.0.0 — 2026-06-14 — Created for ecosystem-apps foundation (chunk 1).
 *   v1.1.0 — 2026-06-15 — Add GET /v1/ecosystem-apps/:app/data — owner-scoped listing of the memory
 *     entries an ecosystem app wrote into its own eco: namespace (profile "Ecosystem apps" tab).
 *   v1.2.0 — 2026-06-15 — Persist the manifest's declared `capabilities` (+ optional `automation`
 *     hint) at hello, copy them onto the EcosystemApp at approve, and return them from
 *     GET /v1/ecosystem-apps — enables scheduling an app capability on a cadence.
 *   v1.3.0 — 2026-06-15 — Add the automation-recipe CRUD (feature B4): GET/PUT/DELETE
 *     /v1/ecosystem-apps/:app/automation/recipe — the per-(owner, app) "data published → run agents"
 *     rule. The downstream fields (organism/email/require_approval) are stored only (B5/B6/B7 defer).
 *   v1.4.0 — 2026-06-15 — B7/B8: advisory approval gate + delivery. Add GET
 *     /v1/ecosystem-apps/:app/advisories/pending and POST .../advisories/:id/approve|reject. Approve
 *     invokes the app's `deliver-advisory` capability over the connector tunnel; reject drops it. The
 *     pending list is owner-namespace memory (eco.<app>.advisory.pending.<id>) drained by
 *     ecosystem-automation-advisories.ts on task completion — reuses the existing surface, not a new inbox.
 *   v1.5.0 — 2026-06-16 — DELETE /v1/ecosystem-apps/:app is now a HARD DELETE: emit binding.revoked,
 *     remove the GEAI principal row (so the card disappears — no 'revoked' ghost), and clean up the
 *     app-owned automation config (recipe + eco-capability schedules + pending advisories). The
 *     owner's deposited insight data is preserved. Re-onboarding starts over from scratch. The router
 *     now takes the Scheduler to cancel the app's eco-capability cron jobs.
 *   v1.6.0 — 2026-06-16 — Persist + return the app's OWN bilingual Markdown `setup` guide ({ fi, en }):
 *     stored at /hello, copied onto the EcosystemApp at /approve, returned from GET /v1/ecosystem-apps.
 *     The portal renders it (locale-appropriate) as the app's own setup guidance in the card.
 */
import { Router, type Request, type Response } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage, EcoAuthorizationRecord, EcoDataAreaGrant, EcosystemAppRecord, EcoAutomationRecipe } from '../storage/interface.js';
import type { Scheduler } from '../services/scheduler.js';
import { requireAuth, requireRole, requireRoleOrScope } from '../auth/middleware.js';
import { callerOf } from '../middleware/caller.js';
import { listOwnerEcosystemApps, revokeOwnerEcosystemApp } from '../services/ecosystem/owner-apps.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { validateAppName, validateOwnerName, buildGEAI, generateUserCode } from '../utils/gaii.js';
import { exceedsCeiling, ACCOUNT_SECURITY_SCOPE } from '../utils/scope-coverage.js';
import { issueJWT, generateSessionId } from '../auth/jwt.js';
import { validateEcoManifest } from '../models/ecosystem-manifest.js';
import { accountsNow } from '../services/account/late-write.js';
import { emitChange } from '../services/event-bus.js';
import { pendingPrefix, pendingAdvisoryViews } from '../services/ecosystem/automation-advisories.js';
import { registerEcosystemAdvisoryRoutes } from './ecosystem-apps-advisories.js';
import { registerEcoCapabilityApprovalRoutes } from './ecosystem-apps-capability-approvals.js';
import { readerFor } from '../services/classification/reader.js';
import { presentMemories } from '../services/classification/present-memory.js';
import { organismsSeenBy } from '../services/organism/operations/privacy.js';
import { ecoHelloProofVerifies, markReturnProven, returnProven, spendReturnProof } from '../services/sign-in/device-return-proof.js';
import { reconnectView } from './ecosystem-apps-reconnect.js';
import { approvalScopes, ownTickWords } from '../services/ecosystem/own-tick-scopes.js';
import { approvableDataAreas } from '../services/ecosystem-record/access.js';
import { approvingPat, patStillLive, endEcosystemAppApproval } from '../services/owner/pat-approvals.js';
import { endEcosystemAppCredentials } from '../services/agent/credential-cut.js';
import { sealAppCredentials, openAppCredentials } from '../services/agent-messages/outbound-secrets.js';
import { INPUT_LIMITS, isBoundedText } from '../models/input-limits.js';
import { helloMayWait, helloRefusal } from '../services/ecosystem/hello-request.js';
import { clearRemovalNote, earlierDataChoice, earlierDataOf, EARLIER_DATA_CHOICES, REMOVED_NOTE_KEY } from '../services/ecosystem/earlier-data.js';
import { limitCallerKey } from '../middleware/rate-limit.js';
import { serialByKey } from '../utils/serial-by-key.js';
import { patApprovalHooks } from './agents/pat-approval-hooks.js';
import { withoutAnchors } from '../services/agent-record/anchor.js';

/** Hello-integration request codes expire after 30 minutes (parallel to device-auth). */
const ECO_AUTH_EXPIRY_MS = 1_800_000;

/** Validate a list of requested scopes against the node's ceiling (mirror of agents.ts:318-330). */
function scopesWithinCeiling(requested: string[], ceiling: string[]): string[] {
  return exceedsCeiling(ceiling, requested);
}

export function ecosystemAppsRouter(config: AimeatConfig, storage: Storage, scheduler: Scheduler): Router {
  const router = Router();

  // The list and the removal admit the account holder and the holder's own agents; never an app
  // grant or an ecosystem app, which are themselves keys on that list. False when it refused.
  const ownerOrOwnAgent = (req: Request, res: Response): boolean => {
    const caller = callerOf(req, config.nodeId, storage);
    if (caller.kind === 'owner' || caller.kind === 'agent') return true;
    res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'This is for the account holder and their own agents.'));
    return false;
  };

  // Did the person `owner`, or an agent of theirs, send this request? A hello needs no credential.
  const isFromAccount = (req: Request, owner: string): boolean => {
    if (!req.auth || req.auth.anonymous) return false;
    const caller = callerOf(req, config.nodeId, storage);
    return (caller.kind === 'owner' || caller.kind === 'agent') && caller.owner === owner;
  };

  // ── POST /v1/ecosystem-apps/hello — start the "hello integration" handshake ──
  // Bidirectional: works whether the ecosystem app dials in or the owner initiates from AIMEAT.
  // The body is identical either way: who the owner is, the app's global name, and the app's
  // verification key (pinned TOFU here). Returns RFC-8628-style codes.
  router.post('/v1/ecosystem-apps/hello', async (req, res) => {
    const { owner, app, display_name, description, public_key, scopes, data_areas, bound_ref, manifest } = req.body ?? {};

    if (!owner) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'owner is required'));
      return;
    }
    if (!app) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'app is required'));
      return;
    }
    if (!public_key) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'public_key is required (pinned TOFU at first connect)'));
      return;
    }
    const refusal = (typeof owner === 'string' ? validateOwnerName(owner) : 'owner must be text')
      || (typeof app === 'string' ? validateAppName(app) : 'app must be text')
      || helloRefusal(req.body);
    if (refusal) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', refusal));
      return;
    }
    // A row is written only for an account that exists, as at device authorization. This tells nobody
    // more than GET /v1/owners/:name, which answers 404 for such a name to anyone.
    const account = await accountsNow(storage, owner);
    if (!await storage.getOwner(owner)) {
      res.status(404).json(error(config.nodeId, 'NO_ACCOUNT',
        `There is no account called "${owner}" on this node. Name the person by their account name.`));
      return;
    }

    await storage.cleanupExpiredEcoAuth();

    // A hello for an app already connected under this key may prove it holds that key; the pending
    // row says whether it did (secaudit2026oct26, token-pickup-without-pinned-key-proof). The proof
    // names this node (v2) or no node (v1), and is taken once, as an agent's return proof is.
    const live = req.body.proof ? await storage.getEcosystemAppByOwnerAndApp(owner, app) : null;
    const proven = !!live && live.publicKey === public_key
      && await ecoHelloProofVerifies(public_key, owner, app, req.body.proof, Date.now(), config.nodeId)
      && await spendReturnProof(storage, `${owner}@${config.nodeId}`, req.body.proof);
    // What the account itself sends, or an app it already approved, is not counted against the strangers.
    const own = proven || isFromAccount(req, owner);

    const deviceCode = randomBytes(32).toString('hex');
    let userCode = generateUserCode();
    let attempts = 0;
    while (await storage.getEcoAuthByUserCode(userCode) && attempts < 10) {
      userCode = generateUserCode();
      attempts++;
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + ECO_AUTH_EXPIRY_MS);

    // Static compatibility validation: if a manifest is provided, validate it now so the owner
    // approves a known-good integration. Optional (back-compat): no manifest ⇒ no validation gate.
    const requestedScopes = Array.isArray(scopes) ? scopes : config.defaultEcoScopes;
    const validationResult = manifest !== undefined
      ? validateEcoManifest(app, requestedScopes, manifest, config.maxEcoScopes)
      : undefined;

    // Persist the app's declared capabilities (+ optional automation hint) from the manifest so they
    // carry forward to the EcosystemApp record at approval — the eco-capability scheduler needs them.
    const manifestObj = (manifest && typeof manifest === 'object') ? manifest as Record<string, unknown> : undefined;
    const capabilities = Array.isArray(manifestObj?.capabilities)
      ? (manifestObj!.capabilities as EcosystemAppRecord['capabilities'])
      : undefined;
    const automation = (manifestObj?.automation && typeof manifestObj.automation === 'object')
      ? (manifestObj.automation as EcosystemAppRecord['automation'])
      : undefined;
    // The app's OWN bilingual Markdown setup guide ({ fi, en }) — stored verbatim, rendered to the
    // owner in the app card. Carries forward to the EcosystemApp record at approval like automation.
    const setup = (manifestObj?.setup && typeof manifestObj.setup === 'object')
      ? (manifestObj.setup as EcosystemAppRecord['setup'])
      : undefined;

    const row: EcoAuthorizationRecord = {
      deviceCode,
      userCode,
      ownerName: owner,
      app,
      displayName: display_name,
      description,
      status: 'pending',
      publicKey: public_key,
      scopes: Array.isArray(scopes) ? scopes : undefined,
      // A `memory` area is accepted and not kept: no gate reads one (approvableDataAreas, L045).
      dataAreas: Array.isArray(data_areas) ? approvableDataAreas(data_areas as EcoDataAreaGrant[]) : undefined,
      boundRef: bound_ref,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      pollInterval: 5,
      validationResult,
      capabilities,
      automation,
      setup,
    };
    // Counted and written in one queue per account, so hellos sent together count one another.
    const waits = await serialByKey(`eco-hello ${owner}`, async () => {
      if (!own && !await helloMayWait(storage, { owner, sender: limitCallerKey(req), windowMs: ECO_AUTH_EXPIRY_MS })) return false;
      await account.write(() => storage.createEcoAuth(row));
      return true;
    });
    if (!waits) {
      res.status(429).json(error(config.nodeId, 'RATE_LIMITED', 'Too many pending ecosystem-app requests for this owner'));
      return;
    }
    if (proven) await markReturnProven(storage, `${owner}@${config.nodeId}`, userCode, live!.geai);

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const verificationUri = `${baseUrl}/v1/profile#ecosystem-apps`;

    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.json(success(config.nodeId, {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: verificationUri,
      verification_uri_complete: `${verificationUri}?code=${userCode}`,
      expires_in: Math.floor(ECO_AUTH_EXPIRY_MS / 1000),
      interval: 5,
      validation: validationResult ? { ok: validationResult.ok, checks: validationResult.checks } : null,
      user_instructions: `Ask the AIMEAT owner "${owner}" to approve this integration in their portal ` +
        `(Settings & Controls > Outside apps) using the code ${userCode}. Poll POST /v1/ecosystem-apps/token ` +
        `with the device_code until approved.`,
    }, [
      { description: 'Poll for the credential once approved', method: 'POST', url: '/v1/ecosystem-apps/token' },
    ]));
    emitChange('ecosystem-apps');
  });

  // ── POST /v1/ecosystem-apps/token — connector polls for the GEAI credential ──
  router.post('/v1/ecosystem-apps/token', async (req, res) => {
    const { device_code, grant_type } = req.body ?? {};

    if (grant_type !== 'urn:ietf:params:oauth:grant-type:device_code') {
      res.status(400).json({ error: 'unsupported_grant_type', error_description: 'Only device_code grant type is supported.' });
      return;
    }
    if (!isBoundedText(device_code, INPUT_LIMITS.secret)) {
      res.status(400).json({ error: 'invalid_request', error_description: 'device_code is required, as text.' });
      return;
    }

    const request = await storage.getEcoAuthByDeviceCode(device_code);
    if (!request) {
      res.status(400).json({ error: 'invalid_grant', error_description: 'Unknown device code.' });
      return;
    }

    if (new Date(request.expiresAt) <= new Date()) {
      if (request.status === 'pending') await storage.updateEcoAuth(device_code, { status: 'expired' });
      res.status(400).json({ error: 'expired_token', error_description: 'This authorization request has expired.' });
      return;
    }

    // Poll-interval enforcement (slow_down) — mirror of the agent path.
    if (request.lastPolledAt) {
      const elapsed = Date.now() - new Date(request.lastPolledAt).getTime();
      if (elapsed < request.pollInterval * 1000) {
        await storage.updateEcoAuth(device_code, {
          pollInterval: request.pollInterval + 5,
          lastPolledAt: new Date().toISOString(),
        });
        res.status(400).json({ error: 'slow_down', error_description: `Polling too frequently. Wait ${request.pollInterval + 5} seconds between requests.` });
        return;
      }
    }
    await storage.updateEcoAuth(device_code, { lastPolledAt: new Date().toISOString() });

    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');

    switch (request.status) {
      case 'pending':
        res.status(400).json({ error: 'authorization_pending', error_description: 'The owner has not yet approved this request.' });
        return;
      case 'denied':
        res.status(400).json({ error: 'access_denied', error_description: 'The owner denied this authorization request.' });
        return;
      case 'approved': {
        if (!request.appCredentials) {
          res.status(400).json({ error: 'expired_token', error_description: 'Credentials have already been retrieved.' });
          return;
        }
        // Sealed when the node has a data key. Opened before the row is cleared, so a refusal takes nothing away.
        const creds = openAppCredentials(config, device_code, request.appCredentials);
        if (!creds) {
          res.status(400).json({ error: 'expired_token', error_description: 'This node cannot open the credentials of this approval any more. Connect the app again.' });
          return;
        }
        await storage.updateEcoAuth(device_code, { appCredentials: null as unknown as undefined });
        res.json({
          access_token: creds.token,
          token: creds.token,
          token_type: 'Bearer',
          geai: creds.geai,
          app: request.app,
          owner: request.ownerName,
          expires_at: creds.expires_at,
          publicKey: creds.publicKey,
          scopes: request.scopes ?? config.defaultEcoScopes,
          morselBalance: 0,
        });
        return;
      }
      default:
        res.status(400).json({ error: 'expired_token', error_description: 'This authorization request has expired.' });
    }
  });

  // ── GET /v1/ecosystem-apps/pending — owner lists pending hello requests ──
  router.get('/v1/ecosystem-apps/pending', requireAuth(), requireRole('owner'), async (req, res) => {
    const pending = await storage.listPendingEcoAuthByOwner(req.auth!.owner);
    // Whether each request reconnects an app this owner already has, and whether its key differs
    // from the pinned one: approving such a request replaces the key of a working connection, so the
    // owner is told before pressing approve (secaudit2026oct22, rehello-repins-live-binding-key).
    const connected = new Map<string, string>();
    for (const app of new Set(pending.map(r => r.app))) {
      const live = await storage.getEcosystemAppByOwnerAndApp(req.auth!.owner, app);
      if (live) connected.set(app, live.publicKey ?? '');
    }
    // A same-key reconnect says whether it signed with the pinned key (`key_proven`).
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const proven = await Promise.all(pending.map(r => connected.get(r.app) === r.publicKey
      ? returnProven(storage, ownerGhii, r.userCode, buildGEAI(r.app, r.ownerName, config.nodeId)) : Promise.resolve(undefined)));
    // An app that is not connected now can carry the name of one the owner removed, and then it reads
    // what that one stored: the owner is told before the approval (services/ecosystem/earlier-data.ts).
    const earlier = await Promise.all(pending.map(r => connected.has(r.app) ? null
      : earlierDataOf(storage, buildGEAI(r.app, r.ownerName, config.nodeId), r.publicKey)));
    res.json(success(config.nodeId, {
      requests: pending.map((r, i) => ({
        ...reconnectView(connected.get(r.app), r.publicKey),
        ...(proven[i] !== undefined ? { key_proven: proven[i] } : {}),
        ...(earlier[i] ? { earlier_data: earlier[i] } : {}),
        user_code: r.userCode,
        app: r.app,
        display_name: r.displayName,
        description: r.description,
        requested_scopes: r.scopes ?? config.defaultEcoScopes,
        // The requested words outside every wildcard: the owner ticks each one (older item O5).
        own_tick_scopes: ownTickWords(r.scopes ?? config.defaultEcoScopes),
        // A row stored before 2026-11-15 can still hold a `memory` area; it is not shown (L045).
        requested_data_areas: approvableDataAreas(r.dataAreas ?? []),
        status: r.status,
        // Static-validation outcome: 'validated' | 'failed' | 'none' (no manifest submitted).
        validation: r.validationResult ? (r.validationResult.ok ? 'validated' : 'failed') : 'none',
        validation_checks: r.validationResult?.checks ?? [],
        created_at: r.createdAt,
        expires_in: Math.max(0, Math.ceil((new Date(r.expiresAt).getTime() - Date.now()) / 1000)),
      })),
    }));
  });

  // ── POST /v1/ecosystem-apps/:userCode/approve — owner approve/deny + scope/area selection ──
  router.post('/v1/ecosystem-apps/:userCode/approve', requireAuth(), requireRole('owner'), async (req, res) => {
    const userCode = req.params.userCode as string;
    const { action, scopes, data_areas } = req.body ?? {};

    const request = await storage.getEcoAuthByUserCode(userCode);
    // A request that waits for another account answers as one that does not exist. The words help the
    // person who opened their own request while signed in as somebody else.
    if (!request || request.ownerName !== req.auth!.owner) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Authorization request not found. A request can be approved only by the account it names: check which account you are signed in with.'));
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json(error(config.nodeId, 'ALREADY_PROCESSED', `This request has already been ${request.status}`));
      return;
    }
    if (new Date(request.expiresAt) <= new Date()) {
      await storage.updateEcoAuth(request.deviceCode, { status: 'expired' });
      res.status(410).json(error(config.nodeId, 'EXPIRED', 'This authorization request has expired'));
      return;
    }

    if (action === 'deny') {
      await storage.updateEcoAuth(request.deviceCode, { status: 'denied' });
      res.json(success(config.nodeId, { status: 'denied' }));
      emitChange('ecosystem-apps');
      return;
    }
    if (action !== 'approve') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'action must be "approve" or "deny"'));
      return;
    }
    const earlierChoice = earlierDataChoice(req.body.earlier_data);
    if (!earlierChoice) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `earlier_data must be one of: ${EARLIER_DATA_CHOICES.join(', ')}`));
      return;
    }

    // Compatibility gate: a submitted-but-failed manifest blocks approval (the app must fix + re-hello).
    if (request.validationResult && !request.validationResult.ok) {
      const failed = request.validationResult.checks.filter(c => !c.ok).map(c => c.name).join(', ');
      res.status(409).json(error(config.nodeId, 'VALIDATION_FAILED', `This app and the node do not agree on ${failed}. The app needs to correct its description file and connect again.`));
      return;
    }

    // Owner may narrow the requested scopes/areas; fall back to what the app asked for, then defaults.
    // Without a body list, a word outside every wildcard is granted only when the app already held
    // it; the rest wait for the owner's own tick (services/ecosystem/own-tick-scopes.ts, older item O5).
    const existing = await storage.getEcosystemAppByOwnerAndApp(request.ownerName, request.app);
    const { scopes: finalScopes, heldBack } = approvalScopes(Array.isArray(scopes) ? scopes : undefined,
      request.scopes ?? config.defaultEcoScopes, existing?.scopes);
    // Never a `memory` area: the node enforces none, so none is stored as approved (L045).
    const finalAreas: EcoDataAreaGrant[] = approvableDataAreas(Array.isArray(data_areas)
      ? (data_areas as EcoDataAreaGrant[])
      : (request.dataAreas ?? []));

    const invalid = scopesWithinCeiling(finalScopes, config.maxEcoScopes);
    if (invalid.length > 0) {
      res.status(400).json(error(config.nodeId, 'INVALID_SCOPES', `Your assistant asked for more than this server allows. Choose fewer permissions, or ask whoever runs this server.`));
      return;
    }

    const geai = buildGEAI(request.app, request.ownerName, config.nodeId);
    // The app brings its OWN verification key (submitted at hello, pinned TOFU). Unlike agents, the
    // node does not mint a keypair — the connector signs with the app's own private half. A
    // re-approval after a fresh hello re-pins whatever key that hello carried (key rotation).
    const appPublicKey = request.publicKey ?? existing?.publicKey ?? '';
    const now = new Date().toISOString();
    // A session on a personal access token approves as the owner and stays able to; the record keeps
    // the token, so revoking it stops the app (services/owner/pat-approvals.ts). The person's own sign-in
    // records null, which also clears an earlier token's mark.
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'The access token this session runs on is revoked or expired'));
      return;
    }

    // An app that is connected now has no earlier data: what is there is its own.
    if (existing && earlierChoice === 'delete') {
      res.status(409).json(error(config.nodeId, 'APP_CONNECTED',
        'This app is connected now, so what it stored does not belong to an earlier app. Remove the app first, or approve it and keep the data.',
        undefined, { app: request.app, earlier_data: 'keep' }));
      return;
    }
    // What a removed app of this name left: deleted before the new app has a record, when the owner said
    // so. The storage deletes nothing while a record exists.
    const earlierData = existing ? null : await earlierDataOf(storage, geai, appPublicKey);
    const earlierDeleted = !!earlierData && earlierChoice === 'delete' && await storage.deleteRemovedEcosystemAppData(geai);

    if (existing) {
      // A new key is a new holder: the owner approved replacing the key of a working connection (the
      // pending row said so), so the credentials issued under the old key end here, as DELETE ends
      // them. A reconnect with the same key (the yearly re-approval) keeps them (secaudit2026oct22,
      // rehello-repins-live-binding-key).
      if (existing.publicKey && appPublicKey !== existing.publicKey) {
        await endEcosystemAppCredentials(storage, request.ownerName, geai, { tunnel: 'rekeyed', ...patApprovalHooks });
      }
      // Re-approval: re-pin the key + refresh the grant rather than duplicating the principal.
      await storage.updateEcosystemApp(geai, {
        publicKey: appPublicKey,
        scopes: finalScopes,
        dataAreas: finalAreas,
        // Null, not left out: the approval states the whole binding, and PostgreSQL keeps a field that is left out.
        boundRef: request.boundRef ?? null,
        status: 'active',
        // Re-pin the capability contract + the app's setup guide from the (re-)hello manifest, when present.
        capabilities: request.capabilities ?? existing.capabilities,
        automation: request.automation ?? existing.automation,
        setup: request.setup ?? existing.setup,
        lastSeen: now,
        approvedByPat: viaPat,
      });
    } else {
      await storage.createEcosystemApp({
        app: request.app,
        owner: request.ownerName,
        geai,
        displayName: request.displayName ?? request.app,
        description: request.description,
        publicKey: appPublicKey,
        scopes: finalScopes,
        dataAreas: finalAreas,
        boundRef: request.boundRef,
        status: 'active',
        morselBalance: 0,
        capabilities: request.capabilities,
        automation: request.automation,
        setup: request.setup,
        createdAt: now,
        lastSeen: now,
        approvedByPat: viaPat,
      });
      if (earlierData && !earlierDeleted) await clearRemovalNote(storage, geai);
    }

    const sessionId = generateSessionId();
    const geaiJwt = await issueJWT({
      sub: geai,
      owner: request.ownerName,
      node: config.nodeId,
      roles: ['ecosystem'],
      scopes: finalScopes,
      eco_app: request.app,
      // The owner's approval starts the chain of refreshes; it ends ECO_REAPPROVAL_SECONDS later
      // (services/ecosystem/refresh.ts), and the app is approved again.
      auth_time: Math.floor(Date.now() / 1000),
    }, config.ecoJwtTtlSeconds, sessionId);
    const expiresAt = new Date(Date.now() + config.ecoJwtTtlSeconds * 1000).toISOString();

    // The session row the token's sessionId refers to. Without it there is nothing to revoke, and
    // isSessionRevoked() answers "not revoked" for a session it has never heard of — so the missing
    // row read as permission (docs/pitfalls.md §21). That is why deleting an ecosystem app left its
    // ninety-day credential authenticating on every route: the card went, the token did not.
    // device-auth.ts:197 writes the same row for the same reason, and this was the path without it.
    await storage.createSession({
      sessionId,
      gaii: geai,
      owner: request.ownerName,
      issuedAt: new Date().toISOString(),
      expiresAt,
    });

    await storage.updateEcoAuth(request.deviceCode, {
      status: 'approved',
      scopes: finalScopes,
      dataAreas: finalAreas,
      approvedBy: req.auth!.owner,
      appCredentials: sealAppCredentials(config, request.deviceCode, {
        geai,
        publicKey: appPublicKey,
        token: geaiJwt,
        expires_at: expiresAt,
      }),
    });
    // The token revoked while this approval was written: the revoke may have read the outside apps
    // before this one was marked, so this request stops what it gave.
    if (viaPat && !await patStillLive(storage, viaPat)) {
      await endEcosystemAppApproval(storage, geai, patApprovalHooks);
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'The access token this session runs on is revoked or expired'));
      emitChange('ecosystem-apps');
      return;
    }

    res.json(success(config.nodeId, {
      status: 'approved',
      geai,
      app: request.app,
      existing_app: !!existing,
      // The words outside every wildcard the app asked for and did not get: name them in `scopes` to grant them.
      held_back_scopes: heldBack,
      // What a removed app of this name had left: the new app reads it, or it was deleted here.
      ...(earlierData ? { earlier_data: { ...earlierData, deleted: earlierDeleted } } : {}),
    }));
    emitChange('ecosystem-apps');
  });

  // ── GET /v1/ecosystem-apps — owner lists their connected GEAIs ──
  // The owner, or the owner's own agent holding account:security (aimeat_ecosystem_app_list): an
  // outside app is a key to the account, read where the Access page's keys are read.
  router.get('/v1/ecosystem-apps', requireAuth(), requireRoleOrScope('owner', ACCOUNT_SECURITY_SCOPE), async (req, res) => {
    if (!ownerOrOwnAgent(req, res)) return;
    res.json(success(config.nodeId, {
      ecosystem_apps: await listOwnerEcosystemApps(storage, req.auth!.owner),
    }, [
      { description: 'Connect a new ecosystem app', method: 'POST', url: '/v1/ecosystem-apps/hello' },
    ]));
  });

  // ── GET /v1/ecosystem-apps/:app/data — owner lists the memory this app wrote ──
  // An ecosystem app deposits under its OWN eco: namespace (resolveIdentity returns the GEAI sub
  // verbatim). This owner-scoped endpoint reads that namespace so the owner can see exactly what a
  // connected app has written for them. Generic: any connected app uses the same route.
  router.get('/v1/ecosystem-apps/:app/data', requireAuth(), requireRole('owner'), singleQuery(config.nodeId, 'prefix', 'visibility'), async (req, res) => {
    const app = req.params.app as string;
    const owner = req.auth!.owner;

    // Data of an app you connected, or of one you removed that left something behind.
    const geai = buildGEAI(app, owner, config.nodeId);
    if (!await storage.getEcosystemAppByOwnerAndApp(owner, app) && !await earlierDataOf(storage, geai, undefined)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Ecosystem app "${app}" not found under owner "${owner}"`));
      return;
    }

    const prefix = req.query.prefix as string | undefined;
    const visibility = req.query.visibility as string | undefined;

    // What this reader may see, with credential records masked: the one presentation of a memory
    // value (TARGET-082). Hidden records are not counted in `total` either.
    const records = await presentMemories(readerFor({ storage, config }, req.auth), (await storage.listMemory(geai, { prefix, visibility })).filter(r => r.key !== REMOVED_NOTE_KEY));
    // Newest first by updatedAt (fall back to createdAt), then cap to a sane limit.
    records.sort((a, b) => {
      const ta = new Date(a.updatedAt ?? a.createdAt ?? 0).getTime();
      const tb = new Date(b.updatedAt ?? b.createdAt ?? 0).getTime();
      return tb - ta;
    });
    const total = records.length;
    const items = records.slice(0, 200).map((r) => ({
      key: r.key,
      value: r.value,
      visibility: r.visibility,
      tags: r.tags,
      version: r.version,
      updated_at: r.updatedAt,
      created_at: r.createdAt,
    }));

    res.json(success(config.nodeId, { items, total }));
  });

  // ── Automation recipe (feature B4): per-(owner, app) "data published → run agents" rule ──
  // Owner config only (like the rest of the ecosystem tab). Keyed by the bare owner name + app.

  /** Map a stored recipe to its API shape. */
  function recipeToApi(r: EcoAutomationRecipe) {
    return {
      id: r.id,
      app: r.app,
      trigger: r.trigger,
      agents: r.agents,
      organism: r.organism ?? null,
      email: !!r.email,
      require_approval: !!r.requireApproval,
      enabled: r.enabled,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    };
  }

  /**
   * Default trigger keyGlob from the app's automation hint, else a sane fallback. Prefers
   * `produces_key` (the deposit KEY PREFIX, e.g. `feedback.stats`) over `produces` (a SCHEMA ref,
   * e.g. `feedback-stats@1`, which is NOT a deposit key and won't match the recipe trigger).
   */
  function defaultKeyGlob(appRecord: EcosystemAppRecord): string {
    const schedulable = appRecord.automation?.schedulable ?? [];
    const entry = schedulable.find(s => s.produces_key) ?? schedulable.find(s => s.produces);
    const base = entry?.produces_key ?? entry?.produces;
    if (base) {
      // Turn a bare key prefix into a glob (leave it alone if it already contains a wildcard).
      return base.includes('*') ? base : `${base}.*`;
    }
    return `eco.${appRecord.app}.*`;
  }

  // ── GET /v1/ecosystem-apps/:app/automation — the automation card mount in ONE call: this app's
  // eco-capability schedules + the recipe + the owner's organisms (deploy target) + pending advisories.
  // Folds four of the card's five reads in one read scope; the agent list stays a separate GET /v1/agents
  // (its `domain_capabilities` shape drives recipe-agent selection). Owner. Registered before
  // /automation/recipe (a more-specific literal path — no shadow, 3 segments vs 4).
  router.get('/v1/ecosystem-apps/:app/automation', requireAuth(), requireRole('owner'), async (req, res) => {
    const app = req.params.app as string;
    const owner = req.auth!.owner as string;
    const ownerGhii = `${owner}@${config.nodeId}`;

    const record = await storage.getEcosystemAppByOwnerAndApp(owner, app);
    if (!record) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Ecosystem app "${app}" not found under owner "${owner}"`));
      return;
    }

    const [recipe, advItems, organisms, schedJobs] = await Promise.all([
      storage.getAutomationRecipe(owner, app),
      storage.listMemory(ownerGhii, { prefix: pendingPrefix(app) }),
      storage.listOrganisms({ member: owner }),
      storage.listScheduledJobs({ ownerScope: ownerGhii }),
    ]);

    const advisories = pendingAdvisoryViews(advItems);
    const schedules = schedJobs.filter((j) => j.type === 'eco-capability' && (j.input as { app?: string })?.app === app);

    res.json(success(config.nodeId, {
      schedules,
      recipe: recipe ? recipeToApi(recipe) : null,
      organisms: await organismsSeenBy(storage, organisms, req.auth),
      advisories,
    }));
  });

  // ── GET /v1/ecosystem-apps/:app/automation/recipe — the recipe (or null) ──
  router.get('/v1/ecosystem-apps/:app/automation/recipe', requireAuth(), requireRole('owner'), async (req, res) => {
    const app = req.params.app as string;
    const owner = req.auth!.owner;
    const recipe = await storage.getAutomationRecipe(owner, app);
    res.json(success(config.nodeId, { recipe: recipe ? recipeToApi(recipe) : null }));
  });

  // ── PUT /v1/ecosystem-apps/:app/automation/recipe — upsert the recipe ──
  router.put('/v1/ecosystem-apps/:app/automation/recipe', requireAuth(), requireRole('owner'), async (req, res) => {
    const app = req.params.app as string;
    const owner = req.auth!.owner;
    const { agents, organism, email, require_approval, enabled, trigger } = req.body ?? {};

    // The app must be one the owner actually connected.
    const appRecord = await storage.getEcosystemAppByOwnerAndApp(owner, app);
    if (!appRecord) {
      res.status(404).json(error(config.nodeId, 'ECO_APP_NOT_FOUND', `Ecosystem app "${app}" not found under owner "${owner}"`));
      return;
    }

    if (!Array.isArray(agents) || agents.some(a => typeof a !== 'string')) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'agents must be an array of agent names'));
      return;
    }
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'enabled must be a boolean'));
      return;
    }

    // Every named agent must be one of the owner's agents.
    const ownerAgents = withoutAnchors(await storage.getAgentsByOwner(owner));
    const knownNames = new Set(ownerAgents.map(a => a.name));
    const unknown = (agents as string[]).filter(a => !knownNames.has(a));
    if (unknown.length > 0) {
      res.status(400).json(error(config.nodeId, 'UNKNOWN_AGENT', `These are not your agents: ${unknown.join(', ')}. Check the names, or pick from your own.`));
      return;
    }

    // Resolve the trigger keyGlob: explicit body value wins, else the app's automation hint, else default.
    let keyGlob: string;
    if (trigger && typeof trigger === 'object' && typeof trigger.keyGlob === 'string' && trigger.keyGlob.trim()) {
      keyGlob = trigger.keyGlob.trim();
    } else {
      keyGlob = defaultKeyGlob(appRecord);
    }

    const existing = await storage.getAutomationRecipe(owner, app);
    const now = new Date().toISOString();
    const recipe: EcoAutomationRecipe = {
      id: existing?.id ?? randomUUID(),
      owner,
      app,
      trigger: { kind: 'data-published', keyGlob },
      agents: agents as string[],
      organism: organism ?? null,
      email: !!email,
      requireApproval: !!require_approval,
      enabled: enabled === undefined ? true : enabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const saved = await storage.upsertAutomationRecipe(recipe);
    res.json(success(config.nodeId, { recipe: recipeToApi(saved) }, [
      { description: 'Read this automation recipe', method: 'GET', url: `/v1/ecosystem-apps/${app}/automation/recipe` },
    ]));
    emitChange('ecosystem-apps');
  });

  // ── DELETE /v1/ecosystem-apps/:app/automation/recipe — delete the recipe ──
  router.delete('/v1/ecosystem-apps/:app/automation/recipe', requireAuth(), requireRole('owner'), async (req, res) => {
    const app = req.params.app as string;
    const owner = req.auth!.owner;
    const deleted = await storage.deleteAutomationRecipe(owner, app);
    if (!deleted) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No automation recipe for app "${app}"`));
      return;
    }
    res.json(success(config.nodeId, { deleted: true, app }));
    emitChange('ecosystem-apps');
  });
  // Advisory approval gate + delivery — moved to ecosystem-apps-advisories.ts (max-file-lines).
  registerEcosystemAdvisoryRoutes(router, config, storage);
  // Another account's capability over this owner's app: the owner's one-press answer.
  registerEcoCapabilityApprovalRoutes(router, config, storage);


  // ── DELETE /v1/ecosystem-apps/:app — owner HARD-DELETES a GEAI binding ──
  // The app leaves the list for good; what goes with it is REMOVAL_TAKES in services/ecosystem/owner-apps.ts.
  // We (1) tell the app FIRST so its side drops the binding, (2) remove the principal row so the
  // card vanishes from the list (no lingering 'revoked' ghost), and (3) clean up the app-owned
  // automation config (recipe + eco-capability schedules + pending advisories). The owner's
  // DEPOSITED insight data (e.g. feedback.stats.*) is the owner's refined data and is PRESERVED.
  // The owner, or the owner's own agent holding account:security (aimeat_ecosystem_app_revoke). The
  // steps and what stays are services/ecosystem/owner-apps.ts revokeOwnerEcosystemApp.
  router.delete('/v1/ecosystem-apps/:app', requireAuth(), requireRoleOrScope('owner', ACCOUNT_SECURITY_SCOPE), async (req, res) => {
    if (!ownerOrOwnAgent(req, res)) return;
    const out = await revokeOwnerEcosystemApp({ storage, config, scheduler }, req.auth!.owner, req.params.app as string);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, out.data));
    emitChange('ecosystem-apps');
  });

  return router;
}
