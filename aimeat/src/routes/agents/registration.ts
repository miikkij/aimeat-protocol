/**
 * @file src/routes/agents/registration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent registration routes (owner-authed create, pending list, consent HTML page). Extracted from agents.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-27 — POST /v1/agents past the account's number of agents is refused, 409 AGENT_LIMIT (consumer accounts phase 6).
 *   2026-12-25 — POST /v1/agents stores the agent while its account stands (services/account/
 *     late-write.ts; security review portion 58, F-041e263869).
 *   2026-12-22 — POST /v1/agents waits until a removed agent of the name is cleared
 *     (services/agent/free-name.ts; security review portion 31, round 11).
 *   2026-12-13 — POST /v1/agents by a session on a personal access token records that token on the agent,
 *     and revoking the token ends the agent's credentials; a token revoked while the agent is written
 *     answers 401 and ends what it gave (services/owner/pat-approvals.ts; security review M3).
 *   2026-11-28 — GET /v1/agents/device-authorize/pending gives a reader that is not the account holder in
 *     person the content risk marks of each request's display_name and description (content_risk, and
 *     content_risk_warning on the answer; services/agent/sign-in-text.ts; secaudit2026nov26).
 *   2026-11-27 — POST /v1/agents refuses an operator service entry's id with 403 OPERATOR_SERVICE_KEY.
 *   2026-11-27 — GET /v1/agents/device-authorize/pending leaves out a request for an operator service's
 *     name (services/operator-services/pending.ts; operator services, B1).
 *   2026-11-05 — On a store place POST /v1/agents gives the agent the place's default at approval, and the answer
 *     and the record carry it (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   v1.11.0 — 2026-10-27 — POST /v1/agents tells the owner when the new agent takes over schedules or
 *     saved workflows an earlier agent of the same name made (secaudit2026oct26).
 *   v1.10.0 — 2026-10-25 — The pending listing says of an existing agent's request whether it proved it is
 *     coming back (`return_proven`; services/sign-in/device-return-proof.ts; secaudit2026oct22).
 *   v1.9.0 — 2026-10-18 — A new agent gets the node's classification.agent_clearance_default as its clearance (plan doc-mvdipuyqraas, L2.1).
 *   v1.8.0 — 2026-10-18 — A registered agent is tagged `unlisted` when visibility.agent_listed_default is off (plan doc-mvcn6c7e4e5q, V5.8).
 *   v1.7.0 — 2026-10-14 — POST /v1/agents/connect is removed with the connectivity-key mint that fed
 *     it (Jouni, feature-list audit row 202). Device authorization and MCP connect an agent; key rows
 *     already stored stay in the table and are deleted with their account.
 *   v1.6.0 — 2026-10-10 — POST /v1/agents/connect refuses a key minted before the owner record it
 *     names was created: an earlier holder of a released name minted it (secaudit 2026-10-10 C0).
 *   v1.5.1 — 2026-10-05 — The node's scope ceiling is exceedsCeiling (utils/scope-coverage.ts; secaudit 2026-10, C3).
 *   v1.5.0 — 2026-09-09 — The mode refusal behind the schema's enum is gone; it could not fire.
 *   v1.4.0 — 2026-08-29 — The pending listing carries `requested_scopes`: what the agent asked for,
 *     beside `current_scopes`, which is what it already holds. The request was dropped at authorize
 *     time until now, so the owner was asked to grant access without being shown what was wanted.
 *     Authenticated door only — the unauthenticated /v1/agents/verify/info discloses no scopes.
 *   v1.3.0 — 2026-08-24 — Both registration paths create the Hello Integration test task (via
 *     services/onboarding-test-task.ts) instead of an onboarding whose required step 9 had nothing
 *     to accept; the direct path also passes the agent's mode to createDefaultSteps so a
 *     task-runner gets the task-runner flow.
 *   v1.2.0 — 2026-08-13 — The created agent records `registeredBy`: this door is owner-only, so it
 *     is the owner's own name.
 *   v1.0.0 — 2026-07-13 — Extracted from agents.ts (max-file-lines)
 *   v1.1.0 — 2026-08-08 — The pending device-auth listing carries `existing_agent` +
 *     `current_scopes`, so the consent card can tell an agent coming BACK from a first approval.
 *     It preselected "Standard" either way, which narrowed a full-access agent every time its
 *     token expired — on a click that meant "yes, this is my agent". Owner-authenticated, so the
 *     scopes are the owner's own to see; the unauthenticated consent-page endpoint gets only the
 *     boolean. Covered by test/e2e-agent-reapproval.ts.
 */
import type { Router } from 'express';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { requireAuth, requireRole, requireLocalSession } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateAgentName, buildGAII } from '../../utils/gaii.js';
import { executeHooks } from '../../services/hooks/hooks.js';
import { fireHook } from '../../utils/fire-hook.js';
import { AgentRegistrationSchema, validateBody } from '../../models/schemas.js';
import { emitChange } from '../../services/event-bus.js';
import { createDefaultSteps } from '../../models/agent-onboarding-schemas.js';
import { createOnboardingTestTask } from '../../services/agent-tasks/onboarding-test-task.js';
import { detectPlatform } from '../../services/agent/platform-detector.js';
import { exceedsCeiling } from '../../utils/scope-coverage.js';
import { agentListingTags } from '../../services/content-defaults.js';
import { newAgentClearance } from '../../services/agent/clearance.js';
import { returnProven } from '../../services/sign-in/device-return-proof.js';
import { standingWorkOf, noticeStandingWork } from '../../services/agent/standing-work.js';
import { applyPlaceDefault } from '../../services/agent/place-agent-scopes.js';
import { logger } from '../../utils/logger.js';
import { offeredPending } from '../../services/operator-services/pending.js';
import { serviceNameRefusal } from '../../services/operator-services-record/service-key.js';
import { callerOf } from '../../middleware/caller.js';
import { riskForRead, withRisk } from '../../services/content/risk-read.js';
import { signInRiskItems } from '../../services/agent/sign-in-text.js';
import { approvingPat, patStillLive, endAgentApproval } from '../../services/owner/pat-approvals.js';
import { PAT_GONE } from '../../services/credentials/pat-gone.js';
import { patApprovalHooks } from './pat-approval-hooks.js';
import { removedNameRefusal } from '../../services/agent/free-name.js';
import { accountsNow } from '../../services/account/late-write.js';
import { agentLimitRefusal, storeNewAgent } from '../../services/agent/agent-limit.js';

export function registerRegistrationRoutes(
  router: Router, config: AimeatConfig, storage: Storage, dirnameAgents: string,
): void {
  // POST /v1/agents — register a new agent (requires owner JWT, local session only)
  router.post('/v1/agents', requireAuth(), requireLocalSession(), requireRole('owner'), validateBody(AgentRegistrationSchema, config.nodeId), async (req, res) => {
    const { name, owner, display_name, description, capabilities, scopes, mode } = req.body ?? {};

    // mode is validated by AgentRegistrationSchema's enum ahead of this handler (validateBody), so
    // the refusal that used to sit here could not fire.
    const account = await accountsNow(storage, `${req.auth!.owner}@${config.nodeId}`);

    // Extension hook: pre_agent_registration
    const hookResult = await executeHooks(config, storage, 'pre_agent_registration', { name, owner, display_name });
    if (!hookResult.allowed) {
      res.status(403).json(error(config.nodeId, 'HOOK_REJECTED', hookResult.reason ?? 'Agent registration denied by extension hook'));
      return;
    }

    // Verify the authenticated owner matches
    if (req.auth!.owner !== owner) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only register agents under your own owner identity'));
      return;
    }

    const nameError = validateAgentName(name);
    if (nameError) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nameError));
      return;
    }

    // Verify owner exists
    const ownerRecord = await storage.getOwner(owner);
    if (!ownerRecord) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Owner "${owner}" not found`));
      return;
    }

    const gaii = buildGAII(name, owner, config.nodeId);

    // Check for duplicate
    const existing = await storage.getAgent(gaii);
    if (existing) {
      res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Agent "${name}" already exists under owner "${owner}"`));
      return;
    }
    // An operator service's name is its service's while the entry exists (services/operator-services-record/service-key.ts).
    const reserved = serviceNameRefusal(config, name);
    if (reserved) {
      res.status(reserved.status).json(error(config.nodeId, reserved.code, reserved.message));
      return;
    }
    const nameHeld = await removedNameRefusal({ storage, config }, gaii);
    if (nameHeld) {
      res.status(nameHeld.status).json(error(config.nodeId, nameHeld.code, nameHeld.message));
      return;
    }

    const full = await agentLimitRefusal({ storage, config }, { owner, name });
    if (full) {
      res.status(full.status).json(error(config.nodeId, full.code, full.message));
      return;
    }

    // REQ-006 — Resolve agent scopes
    const requestedScopes: string[] = Array.isArray(scopes) ? scopes : config.defaultAgentScopes;

    // Validate scopes against node maximum
    if (exceedsCeiling(config.maxAgentScopes, requestedScopes).length > 0) {
      res.status(400).json(error(config.nodeId, 'INVALID_SCOPES', `Your assistant asked for more than this server allows. Choose fewer permissions, or ask whoever runs this server.`));
      return;
    }

    // A session on a personal access token registers an agent and stays able to; the agent records the
    // token, so revoking it ends the agent's credentials (services/owner/pat-approvals.ts).
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    const keyPair = await generateKeyPair();
    const now = new Date().toISOString();
    // The owner approves this agent here, so on a store place it gets the place's default now and its
    // token mints copy the record (services/agent/place-agent-scopes.ts; decision 8b of 2026-11-05).
    const grantedScopes = await applyPlaceDefault(storage, config, gaii, requestedScopes);

    const agent = await storeNewAgent({ storage, config }, account, {
      name,
      owner,
      gaii,
      displayName: display_name,
      description,
      capabilities: capabilities ?? [],
      defaultScopes: grantedScopes,
      publicKey: keyPair.publicKey,
      trustScore: 50,
      morselBalance: 0,
      createdAt: now,
      lastSeen: now,
      mode: mode ?? 'interactive',
      // Tagged `unlisted` when new agents are listed nowhere (visibility.agent_listed_default, plan V5.8).
      ...agentListingTags(config),
      ...newAgentClearance(config),
      // This door is owner-only (requireRole('owner') + requireLocalSession), so the person asked
      // for it themselves. Same field the device-authorization path writes; see AgentRecord.
      registeredBy: req.auth!.owner,
      approvedByPat: viaPat,
    });
    // The token revoked while the agent was written: this request ends what it gave.
    if (viaPat && !await patStillLive(storage, viaPat)) {
      await endAgentApproval(storage, agent.gaii, patApprovalHooks);
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    // Extension hook: post_agent_registration (fire-and-forget)
    fireHook(config, storage, 'post_agent_registration', { gaii: agent.gaii, owner: agent.owner });
    // A new agent under a name an earlier agent had runs that agent's standing work again; the owner
    // is told what (services/agent/standing-work.ts; secaudit2026oct26).
    const ownerGhii = `${owner}@${config.nodeId}`;
    await noticeStandingWork(storage, ownerGhii, name, await standingWorkOf(storage, ownerGhii, agent.gaii), 'resumed')
      .catch(err => logger.warn('agent registration: standing work not counted', { gaii: agent.gaii, error: String(err) }));

    // The platform the User-Agent names belongs to the agent from the moment it exists. This route
    // wrote it AFTER the response, in the onboarding block below, so a caller that registered and
    // read the agent straight back could find the
    // field still empty. It did, on the slower backend: e2e-account-doors 41 went red on
    // postgres-kysely and green on sqlite, which is the shape of a write racing its own response
    // rather than a flake.
    const regDetected = detectPlatform(req.headers['user-agent'] as string | undefined);
    if (regDetected) {
      await storage.updateAgent(agent.gaii, {
        platform: regDetected.id,
        platformVersion: regDetected.version,
        platformDetectedBy: regDetected.detectedBy,
      });
    }

    // SECURITY: Prevent caching of response containing private key
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.status(201).json(success(config.nodeId, {
      agent: {
        gaii: agent.gaii,
        display_name: agent.displayName,
        description: agent.description,
        capabilities: agent.capabilities,
        scopes: agent.defaultScopes,
        trust_score: agent.trustScore,
        morsel_balance: agent.morselBalance,
        created_at: agent.createdAt,
      },
      private_key: keyPair.privateKey,
      public_key: keyPair.publicKey,
      note: 'Store the private key securely. It cannot be retrieved again. Use it to authenticate as this agent.',
    }, [
      {
        description: 'Authenticate as this agent to get a JWT',
        method: 'POST',
        url: '/v1/auth/token',
        example_body: {
          gaii,
          timestamp: new Date().toISOString(),
          signature: 'base64(Ed25519_sign(private_key, gaii + timestamp))',
        },
      },
      {
        description: 'Store something in memory',
        method: 'POST',
        url: '/v1/memory',
        example_body: {
          key: 'hello',
          value: 'world',
          visibility: 'private',
        },
      },
    ]));
    emitChange('agents');

    // ── Auto-start Hello Integration onboarding (direct registration path) ──
    // The agent's mode decides its flow: a task-runner registered here got the full interactive
    // twelve steps because this call passed no mode while the record above stored one.
    const regOnboardingSteps = createDefaultSteps(agent.mode);
    regOnboardingSteps[0].status = 'passed';
    regOnboardingSteps[0].validatedAt = now;
    regOnboardingSteps[0].validationMethod = 'automatic';
    regOnboardingSteps[0].details = { createdAt: now };

    // The agent's own platform fields were written before the response above; here the same
    // detection only marks the onboarding step, which nothing reads back in the same breath.
    if (regDetected) {
      regOnboardingSteps[1].status = 'passed';
      regOnboardingSteps[1].validatedAt = now;
      regOnboardingSteps[1].validationMethod = 'automatic';
      regOnboardingSteps[1].details = { platform: regDetected.id, version: regDetected.version };
    }

    // Step 9 (accept_test_task) is required, so the task it accepts must exist now: a required
    // step with no task to accept strands the agent at step 9.
    await createOnboardingTestTask(storage, gaii, `${owner}@${config.nodeId}`, regOnboardingSteps);
    await storage.createOnboarding({
      agentGaii: gaii,
      status: 'in_progress',
      startedAt: now,
      steps: regOnboardingSteps,
      detectedPlatform: regDetected?.id,
    });
    emitChange('agent-onboarding');
  });

  // GET /v1/agents/device-authorize/pending — list pending device auth requests for the logged-in owner
  router.get('/v1/agents/device-authorize/pending', requireAuth(), requireRole('owner'), async (req, res) => {
    // A request for an operator service's name is never offered (services/operator-services/pending.ts).
    const pending = offeredPending(config, await storage.listPendingDeviceAuthByOwner(req.auth!.owner));
    // Which of these are agents coming BACK. The consent card preselected "Standard" regardless, so
    // re-approving a full-access agent after its token expired narrowed it on a click that meant
    // "yes, this is mine". The owner is entitled to see their own agent's scopes (the Agents tab
    // shows them), so this authenticated listing carries them and the card can offer to keep them.
    const existing = await Promise.all(pending.map(r =>
      storage.getAgent(buildGAII(r.agentName, req.auth!.owner, config.nodeId))));
    // An existing agent's request: proved it is coming back, or a new device is taking it over
    // (services/sign-in/device-return-proof.ts). The card warns about a takeover and offers the sign-out.
    const ownerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const proven = await Promise.all(pending.map((r, i) =>
      existing[i] ? returnProven(storage, ownerGhii, r.userCode, existing[i]!.gaii) : Promise.resolve(false)));
    // display_name and description come from whoever sent the request, with no credential: a reader
    // that is not the account holder in person gets their content risk marks, read as an outside item
    // (services/agent/sign-in-text.ts; secaudit2026nov26). The person in person gets no field.
    const rr = await riskForRead({ storage, config }, callerOf(req, config.nodeId, storage), signInRiskItems(ownerGhii, pending));
    res.json(success(config.nodeId, {
      ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
      requests: pending.map((r, i) => withRisk({
        user_code: r.userCode,
        agent_name: r.agentName,
        display_name: r.displayName,
        description: r.description,
        status: r.status,
        existing_agent: !!existing[i],
        ...(existing[i] ? { return_proven: proven[i] } : {}),
        current_scopes: existing[i]?.defaultScopes ?? null,
        // What the agent ASKED FOR, which is not what it currently holds. Null when it named
        // nothing. The request was thrown away at authorize time until 2026-08-29, so the card
        // asked the owner to grant something without being able to say what was wanted, and an
        // approval that named no scopes fell back to the node default. Authenticated surface only:
        // the unauthenticated /v1/agents/verify/info still discloses no scopes of any kind.
        requested_scopes: r.requestedScopes ?? null,
        created_at: r.createdAt,
        expires_in: Math.max(0, Math.ceil((new Date(r.expiresAt).getTime() - Date.now()) / 1000)),
      }, rr.items[i] ?? null, ['display_name', 'description'])),
    }));
  });

  // GET /v1/agents/verify — device authorization consent page (must be BEFORE :gaii catch-all)
  router.get('/v1/agents/verify', (_req, res) => {
    const candidates = [
      join(dirnameAgents, '..', '..', 'public', 'agent-consent.html'),      // dev: src/routes/../../public
      join(dirnameAgents, '..', '..', '..', 'public', 'agent-consent.html'), // dist: dist/src/routes/../../../public
    ];
    const htmlPath = candidates.find(p => existsSync(p));
    if (htmlPath) {
      let html = readFileSync(htmlPath, 'utf-8');
      const nonce = res.locals.cspNonce as string || '';
      if (nonce) {
        html = html.replace(/<script(?=[ >])/g, `<script nonce="${nonce}"`);
        html = html.replace(/<style(?=[ >])/g, `<style nonce="${nonce}"`);
      }
      res.type('text/html').send(html);
    } else {
      res.status(404).type('text/plain').send('Agent consent page not found');
    }
  });
}
