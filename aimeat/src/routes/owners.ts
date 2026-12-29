/**
 * @file src/routes/owners.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Owner (GHII human account) routes — registration of new owners with keypair
 *   generation, first-owner operator bootstrap, pre-registration extension hooks, and owner
 *   profile/trust surfacing.
 *
 * @structure
 *   - ownersRouter(config, storage): builds the owners router
 *   - POST /v1/owners: validates name, runs pre_owner_registration hook, creates owner + keypair
 *
 * @version-history
 *   2026-12-29 — GET /v1/owners/:name and the trust figures leave out the holder of a computer's connection.
 *   2026-12-28 — DELETE /v1/owners/:name refuses a choice for a file name that is no app of the account
 *     (APP_NOT_FOUND), and takes a receiver written with this server's id (security review portion 88).
 *   2026-12-28 — With visibility.hide_accounts_from_strangers on, the public profile and the trust route answer a
 *     stranger as for a name nobody has (services/known/account.ts; security review portion 87).
 *   2026-12-27 — A repeated delete of an account answers `already_deleted` (consumer accounts phase 7).
 *   2026-12-27 — GET /v1/owners/:name and the trust route answer for a closed account as for a name nobody
 *     has (consumer accounts phase 5).
 *   2026-12-26 — A new account's name is asked of services/account-name/account-name.ts (registration.protect_names).
 *   2026-12-26 — GET /v1/owners/:ownerName@:node/trust counts only the agents the caller may know of
 *     (visibility.hide_unlisted_agents; services/known/agent.ts).
 *   2026-12-25 — DELETE /v1/owners/:name answers `provider_access_left`: the connected accounts whose access
 *     the node could not end at the provider (security review, decisions of portions 53 and 54).
 *   2026-12-24 — DELETE /v1/owners/:name of one's own account asks for a confirmation: the password, or a
 *     recent sign-in when the account has none, and a code too with two-step sign-in on
 *     (services/owner/erasure-confirmation.ts). A session alone erased the account. GET /v1/owners/:name/erasure (owners/erasure.ts) says before it
 *     what goes and what stays (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 *   2026-12-23 — DELETE /v1/owners/:name says when goose keeps its copy of the account's conversations (security review portion 42).
 *   2026-12-23 — The operator half of DELETE /v1/owners/:name calls eraseOwnerByOperator, the erase of
 *     the admin route and the MCP tool: the operator's request no longer counts as the person's
 *     confirmation about legal records (security review portion 45, coherence C1).
 *   2026-12-15 — The EMAIL_REQUIRED message is a plain sentence; the route and field to use are in
 *     `details` and a hint (check:plain-language).
 *   2026-12-15 — POST /v1/owners counts against the registration limiter its two sibling routes share,
 *     answers 400 EMAIL_REQUIRED when the node requires a confirmed email (it takes no address), and
 *     asks the pre_owner_registration hook after the name checks, as they do (F-1996b0b73e, coherence
 *     N3). Its rows are written by createAccountRows, the one writer of the other routes (coherence R1):
 *     with a welcome bonus of 0 no 0-amount ledger line is written. GET /v1/owners/:name@:node/trust
 *     answers 404 for a :node that is not this node (F-c95b13dfb8).
 *   2026-12-08 — DELETE /v1/owners/:name takes `apps` (per app: delete, operator, or { give }) and
 *     `legal_records_consent` (services/app/transfer/, app space phase 3); GET /v1/me/erasure-plan
 *     (routes/apps/transfer.ts) says beforehand what it does to each app and why.
 *   2026-12-05 — The approvals export of an account and of an organism is mounted beside the data
 *     export, whose queue and download link it uses (routes/owners/approvals-export.ts).
 *   2026-11-26 — The data export as a background job is mounted beside the JSON export (owners/exports.ts).
 *   2026-11-19 — eraseOwner takes the config: the erasure removes each app as the owner's delete does.
 *   2026-10-27 — The operator claim reads fromNodeMachine(req) for the setup code (secaudit2026oct26).
 *   2026-10-27 — The operator claim reads requestFromThisMachine (no forwarding header, a loopback Host) (secaudit2026oct26).
 *   2026-10-23 — The operator claim reads the request's socket address: a loopback base URL waives the
 *     setup code only for a request from loopback (secaudit2026oct22).
 *   2026-10-21 — GET /v1/owners/:name asks isAnonymousPrincipal: the minted anonymous token read the
 *     anonymous account as itself, with roles and agent roster (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-19 — The agent roster on GET /v1/owners/:name carries each agent's `avatar` (services/agent-avatar.ts), one batched read.
 *   2026-10-16 — POST /v1/owners takes `setupCode`: the first account on a node whose base URL is not
 *     loopback needs the one-time setup code (claimOperatorSetupCode) and is refused 403
 *     SETUP_CODE_REQUIRED / SETUP_CODE_INVALID without it (Jouni, 2026-10-16).
 *   2026-10-16 — The owner row, the profile row and the welcome bonus are written in one transaction
 *     (QA audit E6-02).
 *   2026-10-15 — POST /v1/owners/:name/recover is removed: it replaced the Ed25519 owner key, whose sign-in was removed in 4.0.0, and nothing called it (feature-list audit 171).
 *   2026-10-15 — The registration hooks go through ownerRegistrationRefusal / announceOwnerRegistered, the
 *     helpers every account-creating route uses (feature-list audit 89).
 *   2026-10-15 — Who becomes operator is createdAccountIsOperator (feature-list audit 19).
 *   v1.8.0 — 2026-10-12 — The POST /v1/owners answer's next action is the password sign-in (POST /v1/ghii/login), not the owner-key sign-in that node 4.0.0 removes. What the route stores is unchanged.
 *   v1.7.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail. The operator routes ask requireOperator (askOperator with operator:admin) (secaudit 2026-10, C2).
 *   v1.6.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.6.0 — 2026-09-14 — DELETE /v1/owners/:name is behind requireLocalSession as well.
 *     requireOwnerPrincipal admits a federated login — roles ['owner'], the local part of the
 *     visitor's HOME name — and the name comparison then matched the LOCAL account, so a visitor
 *     from any peer could erase the account of whoever here shares their name.
 *   v1.5.1 — 2026-09-13 — GET /v1/owners/:name no longer treats a federated session as the account
 *     whose name it carries: a visitor from another node gets the public card, not the local
 *     namesake's roles and agent roster, and is never read as this node's operator.
 *   v1.5.0 — 2026-08-18 — Registration-mode gate (open|invite|closed): POST /v1/owners is a direct door, 403 REGISTRATION_CLOSED when the node is invite-only or closed.
 *   v1.4.0 — 2026-08-17 — Writes the account_created row at account creation, for the same reason
 *     v1.2.0 writes the track marker: an account made through this door opened on an empty feed,
 *     because only POST /v1/ghii recorded it.
 *   v1.3.0 — 2026-08-11 — Security audit H-1/H-7: DELETE /v1/owners/:name is behind
 *     requireOwnerPrincipal(). Its own check answers "is this a DIFFERENT owner", which every one
 *     of the owner's machine principals passes, because req.auth.owner holds the human's account
 *     name on an agent, ecosystem and app-grant token alike.
 *   v1.2.0 — 2026-08-07 — Writes onboarding.track at account creation (remake phase 0) so the
 *     programmatic door produces the same cohort marker as POST /v1/ghii.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-07-16 — GDPR export hoists owner-invariant reads out of the per-agent loop
 *     (boards+posts+flags loaded once; per-agent getGHIIByOwner re-fetch dropped) — was O(agents×boards)
 */
import { Router } from 'express';
import { appsNotHeld, readErasureChoices } from '../services/app/transfer/erasure-plan.js';
import { appsMissingLegalConsent, LegalRecordsConsentRequired } from '../services/app/transfer/erasure-apps.js';
import type { AimeatConfig } from '../config.js';
import type { AgentRecord, Storage } from '../storage/interface.js';
import { generateKeyPair } from '../auth/keypair.js';
import { fromNodeMachine } from '../auth/loopback-pass.js';
import { requireAuth, requireOwnerPrincipal, requireLocalSession } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { accountNameRefusal, accountNameTaken } from '../services/account-name/account-name.js';
import { isForeignPrincipal, resolveIdentity } from '../utils/gaii.js';
import { calculateTrustScore } from '../services/trust/trust.js';
import { OwnerRegistrationSchema, validateBody } from '../models/schemas.js';
import { registrationRefusal, createdAccountIsOperator, ownerRegistrationRefusal, announceOwnerRegistered, createAccountRows, SetupCodeRefusedError } from '../services/owner/provisioning.js';
import { registrationLimit } from './owners/registration-limit.js';
import { emitChange } from '../services/event-bus.js';
import { eraseOwner } from '../services/owner/erasure.js';
import { eraseOwnerByOperator } from '../services/owner/operator-erase.js';
import { confirmErasure, unknownReceivers, type ConfirmationInput } from '../services/owner/erasure-confirmation.js';
import { callerOf } from '../middleware/caller.js';
import { erasedChatNote } from '../services/chat/threads.js';
import type { AccessLeft } from '../services/connections/end-at-provider.js';
import { logger } from '../utils/logger.js';
import { registerOwnerExportRoute } from './owners/export.js';
import { registerOwnerExportJobRoutes } from './owners/exports.js';
import { registerApprovalsExportRoutes } from './owners/approvals-export.js';
import { registerOwnerErasureRoutes } from './owners/erasure.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { readAvatarsOrEmpty } from '../services/agent/avatar.js';
import { accountHiddenFrom } from '../services/known/account.js';
import { agentAskerOf, agentHiddenFrom } from '../services/known/agent.js';
import { ownerWithheld } from '../storage/withheld.js';
import { withoutAnchors } from '../services/agent-record/anchor.js';

export function ownersRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // POST /v1/owners — register a new owner (no auth required)
  // The registration limiter POST /v1/ghii and register-web count against, one counter for the three
  // (routes/owners/registration-limit.ts; F-1996b0b73e).
  router.post('/v1/owners', registrationLimit(config), validateBody(OwnerRegistrationSchema, config.nodeId), async (req, res) => {
    const { name, display_name } = req.body ?? {};

    // Registration mode: this is a direct door, refused in 'invite' and 'closed'.
    const modeRefusal = registrationRefusal(config, 'direct');
    if (modeRefusal) {
      res.status(403).json(error(config.nodeId, 'REGISTRATION_CLOSED', modeRefusal));
      return;
    }

    const nameError = accountNameRefusal(config, name);
    if (nameError) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nameError));
      return;
    }

    if (await accountNameTaken(storage, config, name)) {
      res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Owner name "${name}" is already registered`));
      return;
    }

    // Email gate, as POST /v1/ghii and register-web ask it: with AIMEAT_EMAIL_CONFIRMATION_REQUIRED an
    // account cannot be created without an address to confirm, and this route takes none, so it
    // sends the caller to the route that does (F-1996b0b73e).
    if (config.emailConfirmationRequired) {
      // The sentence is for the person; the route and the field to use are in details and the hint.
      res.status(400).json(error(config.nodeId, 'EMAIL_REQUIRED',
        'To make an account here, you need an email address we can confirm. Register with your email address instead, or sign in with Google, Microsoft or Casdoor.',
        400,
        { register_at: 'POST /v1/ghii', field: 'email' },
        [{ description: 'Register with an email address', method: 'POST', url: '/v1/ghii' }]));
      return;
    }

    // Extension hook: pre_owner_registration, the same gate every account-creating route asks, and
    // asked last as they ask it, so an extension sees only a name the node would take (coherence N3).
    const hookRefusal = await ownerRegistrationRefusal(storage, config, { name, displayName: display_name, via: 'direct' });
    if (hookRefusal) {
      res.status(403).json(error(config.nodeId, 'HOOK_REJECTED', hookRefusal));
      return;
    }

    const keyPair = await generateKeyPair();

    // Check if this is the first real owner — they get operator role
    // Skip the "anonymous" system owner when counting
    // The one rule every account-creating route asks (feature-list audit 19).
    const roles = ['owner'];
    if (await createdAccountIsOperator(storage)) roles.push('operator');

    // The owner row, the GHII profile and the welcome bonus commit together or not at all
    // (createAccountRows, the one writer every account-creating route calls; QA audit E6-02). An account
    // that would become the operator of a node others can reach that has no operator needs the one-time
    // setup code from the start log (`setupCode`); createAccountRows refuses without it, before any row
    // (Jouni, 2026-10-16).
    const ghii = `${name}@${config.nodeId}`;
    const now = new Date().toISOString();
    let owner: Awaited<ReturnType<typeof createAccountRows>>['owner'];
    try {
      ({ owner } = await createAccountRows(storage, config, {
        name,
        displayName: display_name,
        publicKey: keyPair.publicKey,
        roles,
        createdAt: now,
      }, {
        ghii,
        username: name,
        nodeId: config.nodeId,
        displayName: display_name ?? name,
        bio: '',
        avatar: '',
        locale: 'en',
        verificationLevel: 0,
        totpEnabled: false,
        morselBalance: config.welcomeBonus,
        createdAt: now,
        updatedAt: now,
      }, { setupCode: req.body?.setupCode, fromLoopback: fromNodeMachine(req) }));
    } catch (err) {
      if (err instanceof SetupCodeRefusedError) {
        res.status(403).json(error(config.nodeId, err.code, err.message));
        return;
      }
      throw err;
    }

    // Which onboarding path this account was created on (05-mittaus.md). BOTH creation doors write
    // it — an account created through this programmatic one and left untracked would be missing
    // from every cohort rather than counted in the wrong one, which is the harder bug to notice.
    void import('../services/onboarding/funnel.js')
      .then(m => m.recordTrack(storage, config, owner.name))
      .catch(err => logger.warn('owners register: track marker failed', { error: String(err) }));

    // The first row in this person's record. BOTH creation doors write it, for the same reason the
    // track marker above is on both: an account created through this programmatic door would open
    // on an empty feed, which reads as broken rather than as new. Fire-and-forget — a feed row must
    // never be able to fail a registration.
    void import('../services/account/events.js')
      .then(m => m.recordAccountEvent(storage, {
        ownerGhii: ghii, kind: 'account_created', actorGaii: ghii, link: '/v1/home',
      }, config))
      .catch(err => logger.warn('owners register: first feed row failed', { error: String(err) }));

    // The operator's welcome into the new mailbox. Same fire-and-forget contract as above.
    void import('../services/welcome/message.js')
      .then(m => m.sendOperatorWelcome(storage, config, owner.name))
      .catch(err => logger.warn('owners register: welcome message failed', { error: String(err) }));

    // Extension hook: post_owner_registration (fire-and-forget)
    announceOwnerRegistered(storage, config, owner, 'direct');

    // SECURITY: Prevent caching of response containing private key
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.status(201).json(success(config.nodeId, {
      owner: {
        name: owner.name,
        display_name: owner.displayName,
        roles: owner.roles,
        created_at: owner.createdAt,
      },
      private_key: keyPair.privateKey,
      public_key: keyPair.publicKey,
      note: 'SECURITY: Store the private key securely. It cannot be retrieved again. Consider client-side key generation for enhanced security.',
    }, [
      {
        description: 'Sign in with your user name and password to get a session token',
        method: 'POST',
        url: '/v1/ghii/login',
        example_body: {
          username: name,
          password: '<your password>',
        },
      },
      {
        description: 'Register your first agent',
        method: 'POST',
        url: '/v1/agents',
        example_body: {
          name: 'my-agent',
          owner: name,
          display_name: 'My AI Agent',
        },
      },
    ]));
    emitChange('owners');
  });

  // GET /v1/owners/:name — public owner profile. The AGENT ROSTER (GAIIs) and ROLES (which would
  // disclose who the operators are) are NOT public — only the owner themselves (a real signed-in
  // principal) or an operator sees them; the shared anonymous identity and other users get the
  // minimal public card.
  router.get('/v1/owners/:name', async (req, res) => {
    const owner = await storage.getOwner(req.params.name);
    if (!owner) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Owner not found: ${req.params.name}`));
      return;
    }

    // A session from another node carries the LOCAL PART of somebody else's account as `owner`, so
    // the name alone made a visitor the local namesake here and showed them its roles and agent
    // roster (security-development-dna invariant 11c). A federated session is
    // never this account and never this node's operator.
    const local = !!req.auth && !isAnonymousPrincipal(req.auth) && !isForeignPrincipal(req.auth);
    const isSelf = local && req.auth!.owner === owner.name;
    // isOperatorCaller, the question the MCP tools ask: the operator's agent holding operator:admin
    // passes too. A read of the profile card writes no operator trail; asked only when not self.
    const privileged = isSelf || (local && await isOperatorCaller(storage, req.auth));
    if (!privileged && (ownerWithheld(owner.name) || await accountHiddenFrom(storage, config, owner.name, agentAskerOf(req.auth, config.nodeId)))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Owner not found: ${req.params.name}`));
      return;
    }
    const agents = privileged ? withoutAnchors(await storage.getAgentsByOwner(owner.name)) : [];
    const avatars = await readAvatarsOrEmpty(storage, agents.map(a => a.gaii), logger.warn.bind(logger), 'GET /v1/owners/:name');

    res.json(success(config.nodeId, {
      name: owner.name,
      display_name: owner.displayName,
      created_at: owner.createdAt,
      ...(privileged ? {
        roles: owner.roles,
        agents: agents.map(a => ({ gaii: a.gaii, display_name: a.displayName, avatar: avatars.get(a.gaii) ?? null, trust_score: a.trustScore })),
      } : {}),
    }));
  });

  // GET /v1/owners/:ownerName@:node/trust — owner trust profile (Tier 0)
  router.get('/v1/owners/:ownerName@:node/trust', async (req, res) => {
    const ownerName = (req.params as Record<string, string>).ownerName;
    // The trust of a person on another node is that node's to say: the local account that shares the
    // name is someone else, so a :node that is not this node answers as an unknown owner. The route read
    // the name alone and gave the local namesake's figures under the other node's name (F-c95b13dfb8).
    const nodePart = (req.params as Record<string, string>).node;
    if (nodePart !== config.nodeId) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Owner not found on this node: ${ownerName}@${nodePart}. Ask that person's own node for their trust.`));
      return;
    }
    const owner = await storage.getOwner(ownerName);
    const asker = agentAskerOf(req.auth, config.nodeId);
    if (!owner || ownerWithheld(owner.name) || await accountHiddenFrom(storage, config, owner.name, asker)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Owner not found: ${ownerName}`));
      return;
    }

    // The figures count the agents this caller may know of: with visibility.hide_unlisted_agents on, an
    // unlisted one is in neither the number nor the score (services/known/agent.ts).
    const agents: AgentRecord[] = [];
    for (const agent of withoutAnchors(await storage.getAgentsByOwner(ownerName))) {
      if (!(await agentHiddenFrom(storage, config, agent, asker))) agents.push(agent);
    }
    let totalDeliveries = 0, successfulDeliveries = 0, totalTrust = 0;
    for (const agent of agents) {
      const trust = await calculateTrustScore(agent.gaii, storage);
      totalDeliveries += trust.totalDeliveries;
      successfulDeliveries += trust.successfulDeliveries;
      totalTrust += trust.score;
    }

    const avgTrust = agents.length > 0 ? Math.round(totalTrust / agents.length) : 50;
    const successRate = totalDeliveries > 0 ? successfulDeliveries / totalDeliveries : 1;
    const ageDays = Math.floor((Date.now() - new Date(owner.createdAt).getTime()) / 86_400_000);

    res.json(success(config.nodeId, {
      owner: ownerName,
      node: (req.params as Record<string, string>).node,
      trust_score: avgTrust,
      agents: agents.length,
      success_rate: Math.round(successRate * 100) / 100,
      total_deliveries: totalDeliveries,
      successful_deliveries: successfulDeliveries,
      age_days: ageDays,
      components: {
        delivery_reliability: Math.round(successRate * 40),
        agent_reputation: Math.min(30, agents.length * 10),
        account_age: Math.min(20, ageDays),
        dispute_history: 10,
      },
    }));
  });

  // GDPR export lives in its own file (max-file-lines); mounted here so the route table is
  // still one list.
  registerOwnerExportRoute(router, config, storage);
  registerOwnerExportJobRoutes(router, config, storage);
  // The approvals export uses the same export queue and download link (routes/owners/approvals-export.ts).
  registerApprovalsExportRoutes(router, config, storage);
  // What the delete below would do, read before it (routes/owners/erasure.ts).
  registerOwnerErasureRoutes(router, config, storage);

  // DELETE /v1/owners/:name — GDPR delete (cascade) (account holder or operator)
  // The check below says which ACCOUNT may be erased; requireOwnerPrincipal says which of that
  // account's principals may ask. Erasing everything the person owns is the person's decision.
  //
  // AND requireLocalSession says which NODE may ask. A federated login mints `owner` as the local
  // part of the visitor's HOME name, with roles ['owner'], so requireOwnerPrincipal admitted a
  // visitor called `alice` and the name comparison below matched the LOCAL alice: a visitor from
  // any peer could erase the account of whoever here shares their name. Found by the AI triage of
  // 2026-09-13; the same question is answered the same way in routes/contacts.ts.
  router.delete('/v1/owners/:name', requireAuth(), requireLocalSession(), requireOwnerPrincipal(), async (req, res) => {
    const name = req.params.name as string;
    // The operator half asks isOperatorCaller, as the MCP tools do.
    const own = req.auth!.owner === name;
    if (!own && !(await isOperatorCaller(storage, req.auth))) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only delete your own account'));
      return;
    }

    const owner = await storage.getOwner(name);
    if (!owner) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Owner not found: ${name}`));
      return;
    }

    // The whole erasure lives in one service function, in one transaction, so a failure between
    // steps cannot leave the account half-deleted and a second door can reach it. GAP-001.
    // The person's choice per app and, where apps.legal_records asks for it, their confirmation
    // (services/app/transfer/erasure-apps.ts). A choice the body does not make follows the app's users.
    const body = (req.body ?? {}) as { apps?: unknown; legal_records_consent?: unknown };
    const choices = readErasureChoices(body.apps);
    if (typeof choices === 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', choices));
      return;
    }
    // A mistyped file name would leave its app to the default, which can be deletion.
    const missingApps = await appsNotHeld(storage, `${name}@${config.nodeId}`, choices);
    if (missingApps.length) {
      res.status(400).json(error(config.nodeId, 'APP_NOT_FOUND', `This account has no app named ${missingApps.join(', ')}. Nothing was deleted.`, 400, { apps: missingApps }));
      return;
    }
    // `accessLeft`: with the accounts for the person, without them for an operator (connections/end-at-provider.ts).
    const answer = (agentsDeleted: number, deletionLog: string[], accessLeft: Array<Partial<AccessLeft>>, alreadyDeleted = false): void => {
      res.json(success(config.nodeId, {
        deleted: true,
        owner: name,
        agents_deleted: agentsDeleted,
        deletion_log: deletionLog,
        provider_access_left: accessLeft,
        ...(alreadyDeleted ? { already_deleted: true } : {}),
        ...erasedChatNote(deletionLog),
      }));
      emitChange('owners');
    };

    // The operator's request is the operator's erase, which writes the operator trail and never takes
    // the person's confirmation from the operator's body (services/owner/operator-erase.ts, coherence C1).
    if (!own) {
      const r = await eraseOwnerByOperator(storage, config, name, req.auth!.owner, resolveIdentity(req.auth!, config.nodeId), { activeToo: true, apps: choices });
      if (r.ok) answer(r.agentsDeleted, r.deletionLog, r.accessLeft, r.alreadyDeleted);
      else res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details));
      return;
    }

    // Before the confirmation, so a mistyped name does not spend a code.
    const unknown = await unknownReceivers({ storage, config }, choices, name);
    if (unknown.length) {
      res.status(400).json(error(config.nodeId, 'APP_RECEIVER_NOT_FOUND', `An app cannot be given to ${unknown.join(', ')}: no other account here has that name. Nothing was deleted.`, 400, { accounts: unknown }));
      return;
    }

    const c = body.legal_records_consent as { exported?: unknown; accepts_duty?: unknown } | undefined;
    const legalConsent = c && typeof c === 'object' ? { exported: c.exported === true, accepts_duty: c.accepts_duty === true } : null;
    const consentRequired = (e: LegalRecordsConsentRequired): void => {
      res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, { apps: e.apps }));
    };
    const missing = await appsMissingLegalConsent({ storage, config }, { name, ghii: `${name}@${config.nodeId}`, choices, consent: legalConsent });
    if (missing.length) {
      consentRequired(new LegalRecordsConsentRequired(missing));
      return;
    }

    // One's own account: a session alone is not enough for an act nobody can take back, whoever holds it
    // (services/owner/erasure-confirmation.ts). Refused before anything is written.
    const confirmed = await confirmErasure({ storage, config }, callerOf(req, config.nodeId, storage), req.auth!.sessionId, name, body as ConfirmationInput);
    if (!confirmed.ok) {
      if (confirmed.details.retry_after_seconds) res.set('Retry-After', String(confirmed.details.retry_after_seconds));
      res.status(confirmed.status).json(error(config.nodeId, confirmed.code, confirmed.message, confirmed.status, confirmed.details));
      return;
    }

    let erased: Awaited<ReturnType<typeof eraseOwner>>;
    try {
      erased = await eraseOwner(storage, config.nodeId, name, config, { apps: choices, legalConsent });
    } catch (err) {
      if (err instanceof LegalRecordsConsentRequired) {
        consentRequired(err);
        return;
      }
      throw err;
    }
    answer(erased.agentsDeleted, erased.deletionLog, erased.accessLeft);
  });

  return router;
}
