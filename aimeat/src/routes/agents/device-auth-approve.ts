/**
 * @file src/routes/agents/device-auth-approve.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approve step of the RFC 8628 device authorization flow, shared by the /verify
 *   consent submission and same-owner auto-approval: registration hooks, create the agent or rotate
 *   the keys of one that exists, issue its JWT, stash the credentials for the device-token poll, and
 *   start Hello Integration onboarding. Extracted from device-auth.ts to satisfy max-file-lines; the
 *   routes themselves, and the eligibility test that decides whether auto-approval may run at all,
 *   stay there.
 * @structure scopesExceedNodeMax(config, scopes) · approveDeviceAuth(...)
 * @usage import { approveDeviceAuth, scopesExceedNodeMax } from './device-auth-approve.js';
 * @version-history
 *   2026-12-30 — An approval during which the agent's credentials ended hands out none (401); an agent that approves
 *     its own return writes its new key only over the one it came with (security reading of the customer's own computer).
 *   2026-12-27 — A new agent past the account's number of agents is refused, 409 AGENT_LIMIT (consumer accounts phase 6).
 *   2026-12-26 — The private key and the token that wait for the poll are sealed with the node's data key
 *     (services/agent-messages/outbound-secrets.ts sealDeviceCredentials; security review, decision U3-6).
 *   2026-12-25 — A new agent is stored while the account it was approved for stands (services/account/
 *     late-write.ts; security review portion 58, F-041e263869).
 *   2026-12-22 — A new agent is made when what a removed agent of the name had is cleared; until then the
 *     approval answers 503 RETRY (services/agent/free-name.ts; security review portion 31, round 11).
 *   2026-12-16 — A re-approval of an agent an organisation's identity provider connected leaves out of
 *     the grant every word the agent did not hold that the organisation's groups do not give now
 *     (services/sso-record/scopes.ts managedScopeCeiling); the approval goes through (security review
 *     portion 18, remark 6).
 *   2026-12-16 — The new key of a re-approval clears the ML-DSA-65 pin of the old one in every case
 *     (services/agent/credential-cut.ts newAgentKey; coherence C2), and `endOtherSessions` is the shared
 *     cut (endAgentCredentials, remark 1): for a new device taking the agent over it also ends the
 *     delivery targets the old holder registered (coherence C3). An agent proving its return keeps them.
 *     The published card follows the key by its read rule (coherence C1). Security review portion 18.
 *   2026-12-16 — A re-approval writes the agent's scope list only over the list it read
 *     (services/scope/list-swap.ts changeScopeList); when another writer changed it meanwhile, the grant
 *     is worked out again from the stored list by the same rules, so a word the owner removed in between
 *     is not put back (security review portion 18, coherence C4). The key and the other fields are
 *     written as before.
 *   2026-12-13 — `approvedByPat`: the access token whose session approves is written on the agent, so
 *     revoking that token ends the agent's credentials (services/owner/pat-approvals.ts; security review M3).
 *   2026-12-05 — An approval is sent as a security event of the kind `agent` (services/agent/lifecycle-events.ts).
 *   2026-11-28 — A new agent takes the request's display_name and description within the sign-in text
 *     limits (256 and 25 000 characters, text only; services/agent/sign-in-text.ts; secaudit2026nov26).
 *   2026-11-27 — Without the marker, a new agent under an operator service entry's id is refused too
 *     (services/operator-services-record/service-key.ts serviceNameRefusal).
 *   2026-11-26 — `operatorService` marker: without it an agent an operator service made is refused
 *     OPERATOR_SERVICE_KEY before anything runs (every caller inherits it); with it no place default and no
 *     "Allow always" word is added (operator services review, S1 and S7).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   2026-11-02 — On a store place an agent approver passes on the place's words its own scopes cover, at
 *     approval, and the new agent is marked as having had its default, so its first token mint no longer
 *     adds the full default (secaudit2026nov02d round 13,
 *     place-agent-scopes/agent-approved-sibling-widened-at-first-mint).
 *   v1.4.0 — 2026-11-02 — On a store place an agent the owner approves in person gets the place's tools by
 *     default (services/agent/place-agent-scopes.ts; Jouni 2.11 07.42); an agent approver still grants only
 *     what it holds.
 *   v1.3.0 — 2026-10-27 — A new agent under a name whose earlier agent left schedules or saved workflows
 *     tells the owner it takes them over (secaudit2026oct26, deleted-agent-authority-revived-by-same-name-agent).
 *   v1.2.0 — 2026-10-25 — `opts`: an existing agent approved without proof that it is coming back is a
 *     takeover and records the account event agent_device_takeover; `endOtherSessions` signs the
 *     agent's other sessions out first, as a key rotation does (secaudit2026oct22,
 *     unbound-reapproval-of-existing-agent).
 *   v1.1.0 — 2026-10-25 — An agent approver passes on no looser a clearance than its own: a new agent
 *     gets the stricter of the node default and the approver's clearance, and a re-approved agent is
 *     lowered to the approver's when it held more (secaudit2026oct22,
 *     agent-approver-sibling-skips-clearance).
 *   v1.0.0 — 2026-10-20 — Extracted from device-auth.ts (max-file-lines). The code is unchanged by
 *     the move; its history up to v1.14.0 is in that file's header.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, DeviceAuthorizationRecord } from '../../storage/interface.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { buildGAII } from '../../utils/gaii.js';
import { executeHooks } from '../../services/hooks/hooks.js';
import { recordAccountEvent } from '../../services/account/events.js';
import { fireHook } from '../../utils/fire-hook.js';
import { issueJWT, generateSessionId } from '../../auth/jwt.js';
import { emitChange } from '../../services/event-bus.js';
import { nodeContext } from '../../services/node/context.js';
import { emitToolListChanged } from '../../services/resource-events.js';
import { createDefaultSteps } from '../../models/agent-onboarding-schemas.js';
import { createOnboardingTestTask } from '../../services/agent-tasks/onboarding-test-task.js';
import { detectPlatform } from '../../services/agent/platform-detector.js';
import { scopeIsCovered, SCOPES_OUTSIDE_WILDCARD, exceedsCeiling } from '../../utils/scope-coverage.js';
import { recordAgentScopeRequest } from '../../services/agent-record/refusals.js';
import { agentListingTags } from '../../services/content-defaults.js';
import { newAgentClearance, clearanceBoundByApprover } from '../../services/agent/clearance.js';
import { logger } from '../../utils/logger.js';
import { endAgentCredentials, newAgentKey } from '../../services/agent/credential-cut.js';
import { CUT_WHILE_MINTED } from '../../services/mcp/oauth-grant-cut.js';
import { sealDeviceCredentials } from '../../services/agent-messages/outbound-secrets.js';
import { patApprovalHooks } from './pat-approval-hooks.js';
import { standingWorkOf, noticeStandingWork } from '../../services/agent/standing-work.js';
import { applyPlaceDefault } from '../../services/agent/place-agent-scopes.js';
import { changeScopeList } from '../../services/scope/list-swap.js';
import { managedScopeCeiling } from '../../services/sso-record/scopes.js';
import { serviceKeyRefusal, serviceNameRefusal } from '../../services/operator-services-record/service-key.js';
import { clipSignInText, DISPLAY_NAME_MAX, DESCRIPTION_MAX } from '../../services/agent/sign-in-text.js';
import { agentApproved } from '../../services/agent/lifecycle-events.js';
import { removedNameRefusal } from '../../services/agent/free-name.js';
import { accountsNow } from '../../services/account/late-write.js';
import { agentLimitRefusal, storeNewAgent } from '../../services/agent/agent-limit.js';

/** Validate requested scopes against the node maximum (shared by consent + auto-approve). */
export function scopesExceedNodeMax(config: AimeatConfig, finalScopes: string[]): string[] {
  return exceedsCeiling(config.maxAgentScopes, finalScopes);
}

/**
 * The APPROVE flow shared by the /verify consent submission and same-owner auto-approval:
 * registration hooks → create agent (or rotate keys on an existing one) → issue the agent
 * JWT → stash credentials on the device-auth record for the poll → auto-start onboarding.
 * Scope validation happens BEFORE this is called (the two callers differ in how).
 */
export async function approveDeviceAuth(
  config: AimeatConfig,
  storage: Storage,
  request: DeviceAuthorizationRecord,
  approvedBy: string,
  finalScopes: string[],
  userAgent: string | undefined,
  /**
   * Whether `finalScopes` is a real choice or the node default standing in for silence. Re-running
   * device auth is a NORMAL event — a token expires, a machine is reinstalled — and it used to
   * replace an existing agent's scopes wholesale either way. An agent that reconnected without
   * naming any scopes was quietly cut down to config.defaultAgentScopes, losing in a refresh what
   * the owner had granted in the editor. Silence is not a request to revoke.
   */
  scopesRequested = true,
  /**
   * The scopes the approving AGENT's own token carries, or undefined when the account holder
   * approved in person. An agent passes on only what it already holds: the second half of the
   * sibling-takeover fix (secaudit 2026-10), independent of the authority check at the
   * device-authorize door, because either alone leaves the other open.
   *
   * It bites on the EXISTING-agent branch only, where the grant is built from what the TARGET
   * holds rather than from what was asked for. An owner approver is unfiltered: the account holder
   * may grant anything, and the v1.5.0 rule that an outside-wildcard scope survives a reconnect is
   * theirs to keep.
   */
  approverAgentScopes?: readonly string[],
  /**
   * An existing agent only. `takeover`: the request did not prove it is the agent coming back
   * (services/sign-in/device-return-proof.ts), so the approval records an account event. `endOtherSessions`:
   * the owner chose to sign the agent's other sessions out, as a key rotation does, before the new
   * credential is issued.
   */
  opts: {
    takeover?: boolean; endOtherSessions?: boolean;
    /**
     * Set only by the operator-service branch (routes/agents/device-auth-operator-service.ts): the one
     * caller that may rotate the key of an agent an operator service made. Every other caller (the
     * same-owner auto-approval, the owner's consent on /verify, a sibling agent's approval, any later
     * one) is refused OPERATOR_SERVICE_KEY for such an agent, here, so none can forget to ask (S1). It
     * also gives the agent no place default and no "Allow always" word: the entry is the only source
     * of its entry words (S7).
     */
    operatorService?: boolean;
    /**
     * The personal access token whose session approves, or null when the person approves in another
     * way: written on the agent (`approvedByPat`), so revoking that token ends the agent's
     * credentials (services/owner/pat-approvals.ts). Left out, a new agent records null and an existing
     * agent keeps what it had.
     */
    approvedByPat?: string | null;
    /**
     * Set when the agent approves its own return: does the credential it sent still stand? Asked after its
     * record is read, and the new key is then written only over the key that was read, so a removal of its
     * computer meanwhile (services/agents/remove-computer.ts) is not undone by a new key and token.
     */
    ownCredentialStands?: () => Promise<boolean>;
  } = {},
): Promise<{ ok: true; gaii: string; existing: boolean; otherSessionsEnded: boolean } | { ok: false; status: number; code: string; message: string }> {
  const account = await accountsNow(storage, `${request.ownerName}@${config.nodeId}`);
  // An agent an operator service made: its key is the service's (services/operator-services-record/service-key.ts).
  // Asked before anything runs, the registration hook included.
  if (!opts.operatorService) {
    const target = buildGAII(request.agentName, request.ownerName, config.nodeId);
    const serviceKey = await serviceKeyRefusal(storage, config, target, 'connecting it again with a new key');
    if (serviceKey) return { ok: false, status: serviceKey.status, code: serviceKey.code, message: serviceKey.message };
    // A NEW agent under an operator service's name (a request an older build stored): the name is the service's.
    const reserved = (await storage.getAgent(target)) ? null : serviceNameRefusal(config, request.agentName);
    if (reserved) return { ok: false, status: reserved.status, code: reserved.code, message: reserved.message };
  }
  // Pre-registration hook
  const hookResult = await executeHooks(config, storage, 'pre_agent_registration', {
    name: request.agentName,
    owner: request.ownerName,
    display_name: request.displayName,
  });
  if (!hookResult.allowed) {
    return { ok: false, status: 403, code: 'HOOK_REJECTED', message: hookResult.reason ?? 'Agent registration denied by extension hook' };
  }

  // Check if agent already exists — if so, issue new JWT for existing agent
  const gaii = buildGAII(request.agentName, request.ownerName, config.nodeId);
  const existing = await storage.getAgent(gaii);
  const cutMeanwhile = { ok: false as const, status: 401, code: 'UNAUTHORIZED', message: CUT_WHILE_MINTED };
  if (opts.ownCredentialStands && !await opts.ownCredentialStands()) return cutMeanwhile;
  const nameHeld = existing ? null : await removedNameRefusal({ storage, config }, gaii);
  if (nameHeld) return nameHeld;
  const full = existing ? null : await agentLimitRefusal({ storage, config }, { owner: request.ownerName, name: request.agentName });
  if (full) return full;
  let keyPair: { privateKey: string; publicKey: string };
  const now = new Date().toISOString();

  /**
   * What this approval actually grants, which for an EXISTING agent is not `finalScopes`.
   *
   * The token, the stored `defaultScopes` and the device-auth record must all say the same thing.
   * Until 2026-08-14 only the storage write used the corrected list and the other two used
   * `finalScopes`, so re-approval wrote the right scopes and issued a credential without them. It
   * cost two capabilities, in both directions:
   *
   *   - A scope no wildcard carries never reached a running agent AT ALL. Re-approval is the only
   *     path that mints the long-lived token (`agentJwtTtlSeconds`), and it was the path that
   *     dropped it. Measured on aimeat.io on 2026-08-14: agent `postman#happydude500001` had
   *     defaultScopes `["*","share:manage"]` and a ninety-day token whose claim read `["*"]`, so
   *     `aimeat_share_create` answered SCOPE_DENIED for a scope its owner had granted.
   *   - Re-approving with NO scopes at all issued the NODE DEFAULT rather than what the owner had
   *     chosen, because `finalScopes` falls back to `config.defaultAgentScopes` when the approver
   *     sends no array. Storage kept the owner's decision and the token silently narrowed to the
   *     node's, which is the same shape as the 1.33.1 outage.
   *
   * `POST /v1/auth/refresh` mints from `defaultScopes` correctly, so the stored value was never
   * wrong; it is a one-hour token and the connector does not auto-refresh, so that was not a way
   * out for anyone.
   */
  // On a store place an agent the owner approves in person has the place's tools by default
  // (services/agent/place-agent-scopes.ts; Jouni 2.11 07.42). An agent approver grants only what it holds:
  // the place's words its own scopes cover, here, and the agent is marked as having had its default,
  // so its first token mint adds nothing beyond that bound (secaudit2026nov02d round 13).
  // Once per agent, so a re-approval does not undo what the owner took away since.
  const placeDefault = async (scopes: string[]) => (opts.operatorService
    ? [...scopes]
    : applyPlaceDefault(storage, config, gaii, scopes, approverAgentScopes));
  let grantedScopes: string[];

  // An AGENT approver passes on no more clearance than it holds, the clearance half of the rule
  // above for scopes: an agent the owner limited to a classification made an unlimited sibling and
  // collected its token from the device-token poll (secaudit2026oct22,
  // agent-approver-sibling-skips-clearance). An approver with no clearance passes none on, and the
  // owner in person keeps the node default.
  const ownerGhii = `${request.ownerName}@${config.nodeId}`;
  const approverClearance = approverAgentScopes ? (await storage.getAgent(approvedBy))?.clearance ?? null : null;
  const bound = (current: string | null) => clearanceBoundByApprover({ storage, config }, ownerGhii, current, approverClearance);

  if (existing) {
    // Existing agent: generate new keypair (rotate keys) and issue JWT
    keyPair = await generateKeyPair();
    const held = existing.defaultScopes ?? [];
    // Nothing was asked for → keep what the owner already decided, rather than resetting to the
    // node default. And a scope no wildcard carries survives either way: it cannot be expressed by
    // the consent card's templates or by an agent's request, so re-approval is never the place it
    // was meant to be dropped — the owner removes it in the editor, deliberately, as they added it.
    const preservedOf = (list: readonly string[]) => SCOPES_OUTSIDE_WILDCARD.filter(s => list.includes(s) && !finalScopes.includes(s));
    const baseOf = (list: readonly string[]): string[] => scopesRequested ? [...finalScopes, ...preservedOf(list)] : [...list];
    const baseHeld = baseOf(held);
    grantedScopes = await placeDefault(baseHeld);
    // What the place's default added on top of the base, kept when the list is worked out again below.
    const fromPlace = grantedScopes.filter(s => !baseHeld.includes(s));
    // An AGENT approver grants no word its own token does not carry, whichever of the two branches
    // above produced the list. Both of them read the TARGET's held scopes, so without this an agent
    // holding `agent:write` and `memory:read` re-approved a sibling and was handed that sibling's
    // `memory:write-reserved` and `secrets:manage` in a ninety-day token (secaudit 2026-10,
    // sibling-reapproval-takeover). The device-authorize route refuses that request before it
    // reaches here; this is the same rule at the place the grant is built, so a later caller cannot
    // reopen it.
    if (approverAgentScopes) {
      grantedScopes = grantedScopes.filter(s => scopeIsCovered(approverAgentScopes, s));
    }
    // An agent an organisation's identity provider connected gets no word it did not hold that the
    // organisation's groups do not give now (services/sso-record/scopes.ts, the rule PATCH scopes, POST
    // /allow and the configure surfaces ask). The approval itself goes through: such a word is left out
    // of the grant, where it would never have been in force (security review portion 18, remark 6).
    const orgCeiling = existing.managedBy ? await managedScopeCeiling(storage, config, existing) : null;
    const orgKeeps = (list: readonly string[]) => (s: string) => !orgCeiling || scopeIsCovered(list, s) || scopeIsCovered(orgCeiling, s);
    grantedScopes = grantedScopes.filter(orgKeeps(held));
    // Written only over the list read above (services/scope/list-swap.ts changeScopeList): when another
    // writer changed it meanwhile (the person on the agent's page, the operator's sweep), the grant is
    // worked out again from what is stored now by the same rules, so a word removed in between is not put
    // back by a re-approval that asked for nothing (security review portion 18, coherence C4).
    const approverCovers = (s: string) => !approverAgentScopes || scopeIsCovered(approverAgentScopes, s);
    const firstGrant = grantedScopes;
    const swapped = await changeScopeList(storage, { kind: 'agent', id: gaii }, held, (cur) => cur === held
      ? firstGrant
      : [...new Set([...baseOf(cur), ...fromPlace])].filter(approverCovers).filter(orgKeeps(cur)));
    if (swapped) grantedScopes = swapped.after;
    const heldClearance = existing.clearance ?? null;
    const clearance = await bound(heldClearance);
    const fields = {
      lastSeen: now,
      ...(clearance !== heldClearance ? { clearance } : {}),
      ...(opts.approvedByPat !== undefined ? { approvedByPat: opts.approvedByPat } : {}),
    };
    if (opts.endOtherSessions) {
      // The shared cut a key rotation makes (services/agent/credential-cut.ts endAgentCredentials): the
      // sessions, every credential issued before now (the new one below is issued after;
      // auth/agent-alive.ts), the MCP OAuth refresh tokens, the open tunnel and the open MCP sessions
      // end before the new credential exists. A new device taking the agent over is a new holder, so
      // the delivery targets the old one registered end too; an agent coming back keeps its own.
      await endAgentCredentials(storage, gaii, {
        key: keyPair.publicKey, fields, holderChanged: !!opts.takeover, tunnel: 'rekeyed',
        closeConnections: patApprovalHooks.closeConnections,
      });
    } else {
      // The owner kept the agent's other sessions. The key still changes, and a new Ed25519 key drops
      // the ML-DSA-65 pin of the old one (Core 2026-12 PQ-10; services/agent/credential-cut.ts
      // newAgentKey): a pin left in place held the new holder to a post-quantum key it never had, so its
      // key exchange was refused PQ_SIGNATURE_REQUIRED (security review portion 18, coherence C2).
      const written = await storage.updateAgent(gaii, { ...newAgentKey(keyPair.publicKey), ...fields },
        opts.ownCredentialStands ? { publicKey: existing.publicKey } : undefined);
      if (opts.ownCredentialStands && !written) return cutMeanwhile;
    }
    // Re-approval is the other door that changes what an agent may do, and an agent being
    // re-approved is exactly the one likely to have a session open — an open MCP session AND an
    // open tunnel, whose credential the node pinned at attach and will keep honouring until told.
    emitToolListChanged(gaii);
    nodeContext().tunnel?.notifyScopesChanged(gaii);
  } else {
    // New agent: create from scratch
    keyPair = await generateKeyPair();
    const startClearance = await bound(newAgentClearance(config).clearance ?? null);
    grantedScopes = await placeDefault(finalScopes);

    const made = grantedScopes;
    await storeNewAgent({ storage, config }, account, {
      name: request.agentName,
      owner: request.ownerName,
      gaii,
      // The request's texts within the limits device-authorize now holds them to, so a request stored
      // before the limits carries no longer or non-text value into the agent (services/agent/sign-in-text.ts).
      displayName: clipSignInText(request.displayName, DISPLAY_NAME_MAX) ?? request.agentName,
      description: clipSignInText(request.description, DESCRIPTION_MAX),
      capabilities: [],
      defaultScopes: made,
      publicKey: keyPair.publicKey,
      trustScore: 50,
      morselBalance: 0,
      createdAt: now,
      lastSeen: now,
      mode: request.mode ?? 'interactive',
      // Tagged `unlisted` when new agents are listed nowhere (visibility.agent_listed_default, plan V5.8).
      ...agentListingTags(config),
      ...(startClearance ? { clearance: startClearance } : {}),
      // Who asked for this agent: the owner's name when a person approved on the consent screen,
      // the approving sibling's GAII when same-owner auto-approval did. The same value goes on the
      // device-authorization record as `approvedBy`, and that record is swept when it expires — so
      // without this line the answer to "where did this agent come from" survives half an hour.
      // Written here and nowhere else: re-approval is an ordinary event, and letting a later
      // approver take the entry over would move the right to delete this agent with it.
      registeredBy: approvedBy,
      approvedByPat: opts.approvedByPat ?? null,
    });

    // Post-registration hook
    fireHook(config, storage, 'post_agent_registration', { gaii, owner: request.ownerName });
  }

  // Issue long-lived JWT for the agent
  const sessionId = generateSessionId();
  const agentJwt = await issueJWT({
    sub: gaii,
    owner: request.ownerName,
    node: config.nodeId,
    roles: ['agent'],
    scopes: grantedScopes,
  }, config.agentJwtTtlSeconds, sessionId);

  const expiresAt = new Date(Date.now() + config.agentJwtTtlSeconds * 1000).toISOString();

  // Track the session, which is what makes this credential REVOCABLE. The token has always carried
  // a `jti` and requireAuth has always checked it against the session table, but this path wrote no
  // row — and isSessionRevoked answers "not revoked" for a session it has never heard of. So the
  // ninety-day bearer handed out here could be ended only by its exact hash, a string the owner
  // never sees, and deleting the agent left it authenticating. POST /v1/auth/token has written this
  // row since P3-7; device authorization is how real agents connect, and it was the path without it.
  await storage.createSession({
    sessionId,
    gaii,
    owner: request.ownerName,
    issuedAt: now,
    expiresAt,
  });
  // The agent's credentials ended after its new key was written and before this token was made: the token is
  // younger than the cut, so nothing else would refuse it.
  const after = await storage.getAgent(gaii);
  if (after && after.publicKey !== keyPair.publicKey && (after.credentialsValidAfter ?? '') >= now) {
    await storage.revokeSession(sessionId);
    return cutMeanwhile;
  }

  // Store credentials + JWT for agent to poll, the key and the token sealed with the node's data key
  await storage.updateDeviceAuth(request.deviceCode, {
    status: 'approved',
    scopes: grantedScopes,
    approvedBy,
    agentCredentials: sealDeviceCredentials(config, request.deviceCode, {
      gaii,
      privateKey: keyPair.privateKey,
      publicKey: keyPair.publicKey,
      token: agentJwt,
      expires_at: expiresAt,
    }),
  });
  // What was asked for beside what was granted, kept after the device-auth row goes, for the card.
  await recordAgentScopeRequest(storage, { gaii, requested: request.requestedScopes, granted: grantedScopes, approvedBy });
  // The approval as a security event (services/agent/lifecycle-events.ts): a first approval and a
  // repeated one alike, with who approved and the permission words that were granted.
  agentApproved(gaii, approvedBy, grantedScopes);
  emitChange('agents');

  // ── Auto-start Hello Integration onboarding ──
  const onboardingSteps = createDefaultSteps(request.mode ?? 'interactive');
  onboardingSteps[0].status = 'passed';
  onboardingSteps[0].validatedAt = now;
  onboardingSteps[0].validationMethod = 'automatic';
  onboardingSteps[0].details = { createdAt: existing?.createdAt ?? now };

  const detectedPlatform = detectPlatform(userAgent);
  const platformStepDA = onboardingSteps.find(s => s.id === 'identify_platform');
  if (detectedPlatform && platformStepDA) {
    platformStepDA.status = 'passed';
    platformStepDA.validatedAt = now;
    platformStepDA.validationMethod = 'automatic';
    platformStepDA.details = { platform: detectedPlatform.id, version: detectedPlatform.version };
    await storage.updateAgent(gaii, {
      platform: detectedPlatform.id,
      platformVersion: detectedPlatform.version,
      platformDetectedBy: detectedPlatform.detectedBy,
    });
  }

  const existingOnboarding = await storage.getOnboarding(gaii);
  if (!existingOnboarding) {
    // Test task only when the agent's Hello Integration includes accept_test_task. The shared
    // helper creates it 'active' (this path built its own 'queued' copy until 2026-08-24): the
    // owner-approval gate guards real tasks, and the smoke test is not one.
    await createOnboardingTestTask(storage, gaii, `${request.ownerName}@${config.nodeId}`, onboardingSteps);
    await storage.createOnboarding({
      agentGaii: gaii,
      status: 'in_progress',
      startedAt: now,
      steps: onboardingSteps,
      detectedPlatform: detectedPlatform?.id,
    });
    emitChange('agent-onboarding');
  }

  // The owner's own "what has happened". Approving an agent is a permission decision they made, and
  // one of the few things they would want a durable record of without going looking for it. A
  // RE-approval is not news — the same agent reconnecting after a token expiry is routine — so only
  // a genuinely new agent gets a row.
  if (!existing) {
    void recordAccountEvent(storage, {
      ownerGhii: `${request.ownerName}@${config.nodeId}`,
      kind: 'agent_connected',
      actorGaii: approvedBy,
      subject: gaii,
      link: '/v1/profile?tab=agents',
      data: { name: request.agentName },
    }, config);
    // A new agent under a name an earlier agent had runs that agent's schedules and saved workflows
    // again; the owner is told what it takes over (services/agent/standing-work.ts; secaudit2026oct26).
    const ownerGhii = `${request.ownerName}@${config.nodeId}`;
    await noticeStandingWork(storage, ownerGhii, request.agentName, await standingWorkOf(storage, ownerGhii, gaii), 'resumed')
      .catch(err => logger.warn('device-auth approve: standing work not counted', { gaii, error: String(err) }));
  } else if (opts.takeover) {
    // A new device took the agent over (no proof that it is the agent coming back): that is news.
    void recordAccountEvent(storage, {
      ownerGhii: `${request.ownerName}@${config.nodeId}`,
      kind: 'agent_device_takeover',
      actorGaii: approvedBy,
      subject: gaii,
      link: '/v1/profile?tab=agents',
      data: { name: request.agentName, other_sessions_ended: opts.endOtherSessions ? 'yes' : 'no' },
    }, config);
  }

  return { ok: true, gaii, existing: !!existing, otherSessionsEnded: !!existing && !!opts.endOtherSessions };
}
