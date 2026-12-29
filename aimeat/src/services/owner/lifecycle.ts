/**
 * @file src/services/owner/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Deactivating and reactivating an owner account, as ONE operation (BR-04). This is
 *   the state between "active" and "erased" that the platform never had: the account and its
 *   knowledge remain, but nothing acting in its name authenticates and nothing new is minted.
 *   An organisation's identity provider needs exactly this — a person leaves, the directory says
 *   so, and their agents, tokens and app grants stop within the same request.
 *
 *   ORDER MATTERS: the flag is written FIRST, inside the transaction, so a crash mid-revocation
 *   leaves an account that refuses at the auth chokepoints (middleware asks `disabledAt` on every
 *   request) rather than one that looks active with half its credentials dead. The per-step
 *   tolerance mirrors owner-erasure.ts: a broken subsystem must not make an account impossible to
 *   deactivate, and what did not clear is reported rather than hidden.
 *
 *   WHAT EACH STEP ENDS: session rows carry the bare owner name for the owner's browser logins,
 *   the agents' 90-day device-auth JWTs, ecosystem-app tokens and /v1/auth/token mints alike, so
 *   revokeAllSessions(owner) ends all four families. PATs are resolved from storage per request,
 *   so the revoked flag is immediate. App-grant access tokens are asked per request via
 *   appGrantRevoked(). MCP OAuth tokens carry NO session row (issueJWT with two args): the access
 *   tokens end through each agent's credentialsValidAfter, set to the moment of the revocation
 *   (auth/agent-alive.ts), so they stay dead after a reactivation, and their refresh tokens are
 *   deleted here per agent GAII. Live connect-tunnel sockets were verified only at upgrade, and open
 *   MCP sessions at their start, so both are closed explicitly.
 *
 *   Reactivation clears the flag and nothing else: credentials revoked by deactivation stay dead,
 *   which is the difference between "the person is back" and "their old tokens are back".
 *
 *   BACKGROUND WORK carries no credential, so no step here touches it. The scheduler fire, the
 *   workflow trigger start and the unattended extension run ask the flag themselves
 *   (services/account/deactivated.ts, account/paused.ts) and skip while it is set; nothing is deleted, so reactivation
 *   resumes them (secaudit2026oct22).
 *
 * @structure
 *   - OwnerLifecycleResult: what was ended, so the caller can claim it truthfully
 *   - deactivateOwner(storage, name, by): flag + revoke everything, one transaction
 *   - revokeOwnerCredentials(storage, name, config): every credential, approved backup computer, home computer's
 *     permission and tunnel, no flag (a home move)
 *   - reactivateOwner(storage, name, { onlyClosedBy }): clear the flag (only a closing that party made)
 *   - resolveOperatorAgentName / OPERATOR_AGENT_REFUSAL: re-exported from operator-principal.ts
 * @usage const result = await deactivateOwner(storage, 'alice', 'operator-bob');
 * @version-history
 *   2026-12-29 — A closing takes an operator's own address off the list of the mailed compliance report
 *     (compliance-record/report-mail-list.ts; security review portion 90, C-3).
 *   2026-12-27 — A closing and an opening read the withheld content again (services/moderation/withheld.ts).
 *   2026-12-25 — revokeOwnerCredentials also ends each home computer's permission to act in the account, and
 *     answers which (security review, decisions of portions 53 and 54).
 *   2026-12-24 — revokeOwnerCredentials also ends the computers approved to back the account up: a home move left
 *     them, and such a computer still downloaded an export of the account (security review portion 53, C1).
 *   2026-12-24 — A deactivation closes the connections of the account's home computers.
 *   2026-12-23 -- The operator's deactivation refuses the last active operator inside its transaction
 *     (operators.ts keepAnotherOperator; change-prover, security review portion 45).
 *   2026-12-22 -- A revoked app grant takes the app's push devices (app-access/grant-end.ts) (security review portion 32).
 *   2026-12-23 -- The notice of a closing or an opening is kept for every linked server until it took it
 *     (security review portion 46).
 *   2026-12-15 -- deactivateOwner over a directory's closing makes the closing the new party's, as it
 *     did over a home node's, so the directory's next sync does not lift it (change-prover, m14).
 *   2026-12-15 -- reactivateOwner takes onlyClosedBy and answers whether the account is active: the
 *     organisation's directory lifts only a closing it made, so the operator's and the home node's
 *     closings hold against a directory sync (F-7d38c4ccf6).
 *   2026-12-15 -- A deactivation and a home move also end the account's MCP OAuth access tokens: each agent's
 *     credentialsValidAfter is set to the revocation's time, so a token from before stays refused after a
 *     reactivation, and after a move it no longer acts on the member account (F-8570b01269). Both also close
 *     the open MCP sessions of the account and its agents on every process, as an erasure does
 *     (accountSessionsClose; F-bca2930d95).
 *   2026-12-14 -- revokeOwnerCredentials(storage, name): the credential steps of a deactivation without the flag,
 *     for a home move, where the account stays open as a member account of the new home (pure extraction
 *     of steps 2 to 6 into revokeCredentialSteps; federation phase 4).
 *   2026-12-13 -- Deactivating and reactivating a person of this node tells the peers that may hold their
 *     member account (services/federation/member-account/notice.ts; federation phase 2). Closing again an
 *     account its home closed makes the closing this node's, so the home cannot lift it (change-prover).
 *   2026-11-26 — The operator's disable and enable acts tell the operator services that a covered account
 *     changed (services/operator-services-record/events.ts); OperatorTrail.config carries operatorServices.
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   2026-10-25 -- The header says where background work asks the flag (services/account-deactivated.ts; secaudit2026oct22).
 *   v1.3.0 — 2026-10-16 — Each tolerant step runs in a savepoint, and the flag is read back after the
 *     commit: on PostgreSQL one rejected statement had turned the COMMIT into a silent rollback of the
 *     flag and every revocation while the caller was told the account was disabled (QA audit E6-01).
 *   2026-10-16 — The operator's disable and enable acts take the actor and write the operator trail
 *     (recordOperatorAction): a usage row, a log line and a line on the person's feed, so a disabled and
 *     re-enabled account keeps a record of both and of who did them (QA audit E2-04).
 *   v1.2.0 — 2026-09-24 — The operator question moved to services/operator-principal.ts, which asks
 *     it of the PRINCIPAL on every door; resolveOperatorAgentName and OPERATOR_AGENT_REFUSAL are
 *     re-exported from there, and resolveOperatorName, which asked the account alone, is gone.
 *   v1.1.0 — 2026-09-24 — resolveOperatorAgentName and OPERATOR_AGENT_REFUSAL: an operator tool asks
 *     the account role first and then the exact word the operator ticked for this agent (security
 *     audit A8-1). The account role alone had armed every agent an operator connected.
 *   v1.0.0 — 2026-08-23 — Initial implementation (BR-04 phase 0).
 */
import type { Storage } from '../../storage/interface.js';
import { endAppGrant } from '../app-access/grant-end.js';
import { logger } from '../../utils/logger.js';
import type { AimeatConfig } from '../../config.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { keepAnotherOperator, LastOperatorError } from '../operators.js';
import { announceOperatorServices } from '../operator-services-record/events.js';
import { nodeContext } from '../node/context.js';
import { closeHomeComputersOf } from '../home-link-record/registry.js';
import { inSavepoint } from '../record/tolerant-step.js';
import { keepAccountNotices } from '../federation/member-account/notice.js';
import { emitAccountSessionsClose } from '../event-bus.js';
import { forgetAllComputers } from '../backup-computers/ops.js';
import { endEveryHomeAccount } from '../home-link/account-access.js';
import { refreshWithheld } from '../moderation/withheld.js';
import { takeEndedOperatorOffReportMail } from '../compliance-record/report-mail-list.js';
import { currentNodeId } from '../../utils/gaii.js';
import { isOperatorAccount } from '../../utils/operator-account.js';

// The operator tools import the question from here; its one home is operator-principal.ts.
export { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../operator/principal.js';

export interface OwnerLifecycleResult {
  sessionsRevoked: number;
  patsRevoked: number;
  grantsRevoked: number;
  /** Steps that did NOT complete (label per failed step); empty when everything cleared. */
  incomplete: string[];
}

/** Run one revocation step, recording a failure instead of letting it block the deactivation. The
 *  savepoint is what makes "continuing" true on PostgreSQL: without it the first statement the
 *  database rejected marked the transaction failed, and the COMMIT undid the flag and every
 *  revocation while this function returned normally (QA audit E6-01). */
async function step(storage: Storage, label: string, fn: () => Promise<void>, incomplete: string[]): Promise<void> {
  try {
    await inSavepoint(storage, fn);
  } catch (err) {
    incomplete.push(label);
    logger.warn('deactivateOwner: step failed, continuing', { step: label, error: String(err) });
  }
}

/** Steps 2 to 6 of a deactivation: every credential family acting in the owner's name. */
async function revokeCredentialSteps(
  storage: Storage, name: string, incomplete: string[],
): Promise<{ sessionsRevoked: number; patsRevoked: number; grantsRevoked: number }> {
  let sessionsRevoked = 0;
  let patsRevoked = 0;
  let grantsRevoked = 0;

  // 2. Session rows: owner logins, agent device-auth JWTs, ecosystem apps, /v1/auth/token.
  await step(storage, 'sessions', async () => { sessionsRevoked = await storage.revokeAllSessions(name); }, incomplete);

  // 3. PATs — resolved from storage per request, so revoked means now.
  await step(storage, 'pats', async () => {
    for (const pat of await storage.listPats(name)) {
      if (await storage.revokePat(pat.id, name)) patsRevoked++;
    }
  }, incomplete);

  // 4. App grants — their access tokens are asked per request via appGrantRevoked().
  await step(storage, 'app_grants', async () => {
    for (const grant of await storage.listAppGrantsByOwner(name)) {
      if (grant.revoked) continue;
      await endAppGrant(storage, grant);
      grantsRevoked++;
    }
  }, incomplete);

  // 5. In-flight device authorizations: an approval mid-flight must not mint a fresh 90-day JWT
  //    for a deactivated account.
  await step(storage, 'device_auth', async () => { await storage.deleteDeviceAuthByOwner(name); }, incomplete);

  //    Same reasoning for an unspent Agent v2 enrolment grant: it is a live permission to hand a
  //    daemon credentials in this account's name, and deactivation has to end it too.
  await step(storage, 'agent_enrolment_grants', async () => { await storage.deleteAgentEnrolmentGrantsByOwner(name); }, incomplete);

  // 6. MCP OAuth tokens, per agent GAII: the refresh tokens are deleted, and the access tokens, which
  //    carry no session row, end through the agent's credentialsValidAfter (auth/agent-alive.ts), as a
  //    key rotation ends them. The disabledAt check refused them only while the flag stood, so after a
  //    reactivation or a home move a token from before still worked until its expiry (F-8570b01269).
  //    The agent's key stays: after a reactivation it signs in and connects again, and every
  //    credential issued from then on counts.
  await step(storage, 'mcp_oauth_refresh', async () => {
    const at = new Date().toISOString();
    for (const agent of await storage.getAgentsByOwner(name)) {
      await storage.deleteOAuthRefreshTokensByGaii(agent.gaii);
      await storage.updateAgent(agent.gaii, { credentialsValidAfter: at });
    }
  }, incomplete);

  return { sessionsRevoked, patsRevoked, grantsRevoked };
}

/**
 * End every credential that acts in an owner's name without closing the account: what a
 * deactivation ends, the live connector tunnels included, and no flag. A home move uses it, where
 * the account stays open as a member account of the new home and is reached only through it
 * (services/identity/move-home.ts). MCP OAuth access tokens carry no session row: they end through
 * each agent's credentialsValidAfter, and their refresh tokens are deleted. The open MCP sessions close.
 * With `config`, which both moves pass, the computers approved to back the account up end too, with the
 * export they ask for, and so does the permission of each home computer to act in the account
 * (services/home-link/account-access.ts; `homeComputersEnded` names those computers). Neither is in
 * revokeCredentialSteps: a closed account keeps both, refused while it is closed, and they work again
 * after (services/backup-computers-record/standing.ts).
 */
export async function revokeOwnerCredentials(storage: Storage, name: string, config?: AimeatConfig): Promise<OwnerLifecycleResult & { homeComputersEnded: string[] }> {
  const incomplete: string[] = [];
  let counts = { sessionsRevoked: 0, patsRevoked: 0, grantsRevoked: 0 };
  let homeComputersEnded: string[] = [];
  await storage.transaction(async () => { counts = await revokeCredentialSteps(storage, name, incomplete); });
  if (config) {
    try {
      const ghii = (await storage.getGHIIByOwner(name))?.ghii;
      if (ghii) await forgetAllComputers({ storage, config }, ghii);
    } catch (err) {
      incomplete.push('backup_computers');
      logger.warn('revokeOwnerCredentials: the approved backup computers were not all removed', { owner: name, error: String(err) });
    }
    try {
      const ghii = (await storage.getGHIIByOwner(name))?.ghii;
      if (ghii) homeComputersEnded = await endEveryHomeAccount({ storage }, ghii);
    } catch (err) {
      incomplete.push('home_computers');
      logger.warn('revokeOwnerCredentials: not every home computer lost its permission in the account', { owner: name, error: String(err) });
    }
  }
  try {
    nodeContext().tunnel?.closeForOwner(name);
  } catch (err) {
    incomplete.push('tunnels');
    logger.warn('revokeOwnerCredentials: tunnel close failed', { owner: name, error: String(err) });
  }
  await closeOpenMcpSessions(storage, name, incomplete);
  return { ...counts, incomplete, homeComputersEnded };
}

/**
 * Close the open MCP sessions of the account and its agents on every process of the node, as an
 * erasure does (services/owner/erasure.ts, the accountErased event). An open session verified its
 * credential at the start and kept getting the notifications sent to its principal until the idle
 * sweep (F-bca2930d95). A service does not import src/mcp/, so the session registry hears the
 * accountSessionsClose event. After the commit: a close is not a storage write and cannot roll back.
 */
async function closeOpenMcpSessions(storage: Storage, name: string, incomplete: string[]): Promise<void> {
  try {
    const ghii = (await storage.getGHIIByOwner(name))?.ghii;
    if (ghii) emitAccountSessionsClose(ghii);
  } catch (err) {
    incomplete.push('mcp_sessions');
    logger.warn('owner lifecycle: the open MCP sessions were not told to close', { owner: name, error: String(err) });
  }
}

/**
 * Deactivate an owner: set the flag, then end every credential family acting in their name.
 * The caller has already decided this is allowed (operator door or SCIM with a managedBy match).
 * Throws if the owner does not exist. Idempotent: deactivating a deactivated account re-runs the
 * revocations (harmless) and keeps the ORIGINAL disabledAt. `keepAnOperator` is the operator's own act:
 * it throws LastOperatorError when the account is the last active operator.
 */
export async function deactivateOwner(storage: Storage, name: string, by: string, opts: { keepAnOperator?: boolean } = {}): Promise<OwnerLifecycleResult> {
  const owner = await storage.getOwner(name);
  if (!owner) throw new Error(`Owner not found: ${name}`);

  const incomplete: string[] = [];
  let sessionsRevoked = 0;
  let patsRevoked = 0;
  let grantsRevoked = 0;

  await storage.transaction(async () => {
    if (opts.keepAnOperator) await keepAnotherOperator(storage, name);
    // 1. The flag, FIRST. From this write on, the auth middleware refuses every request in this
    //    owner's name regardless of how the steps below fare.
    if (!owner.disabledAt) {
      await storage.updateOwner(name, { disabledAt: new Date().toISOString(), disabledBy: by });
    } else if ((owner.disabledBy?.startsWith('federation:') && !by.startsWith('federation:'))
      || (owner.disabledBy?.startsWith('sso:') && !by.startsWith('sso:'))) {
      // A member account the person's home closed, or an account a directory closed, closed again
      // here by this node's own side: the closing becomes this node's, so the home's 'reactivated'
      // notice (services/federation/member-account/notice.ts) and the directory's `active: true`
      // (services/sso/scim-users.ts, reactivateOwner onlyClosedBy) no longer lift it. The original
      // disabledAt stays (change-prover, secaudit m14).
      await storage.updateOwner(name, { disabledBy: by });
    }

    // 2. to 6. Every credential family (revokeCredentialSteps).
    ({ sessionsRevoked, patsRevoked, grantsRevoked } = await revokeCredentialSteps(storage, name, incomplete));
  });

  // The flag is what every auth chokepoint asks, so the caller may say "disabled" only when it is
  // stored. Read it back after the commit: a COMMIT the database executed as a rollback returns no
  // error, and this read is what turns that into one instead of a false success (QA audit E6-01).
  const after = await storage.getOwner(name);
  if (!after?.disabledAt) {
    throw new Error(`The account ${name} could not be deactivated: the change did not reach the database. Nothing was revoked; try again, and if it repeats, check the database log.`);
  }

  //    What the account made public goes with it, on a node that hides a closed account's content.
  await refreshWithheld();

  // 7. Live connect-tunnel sockets verified their bearer only at upgrade — close them now.
  //    Outside the transaction: a socket close is not a storage write and cannot roll back.
  try {
    nodeContext().tunnel?.closeForOwner(name);
    // The home computers of the account stay joined and connect again when it is active again.
    closeHomeComputersOf(name);
  } catch (err) {
    incomplete.push('tunnels');
    logger.warn('deactivateOwner: tunnel close failed', { owner: name, error: String(err) });
  }
  //    And the open MCP sessions of the account and its agents, on every process.
  await closeOpenMcpSessions(storage, name, incomplete);

  // 8. The peers that may hold this person's member account close it too (federation phase 2). Only
  //    on the first closing. The notice is kept until each took it; the sending is not awaited: closing
  //    an account here never waits on another node.
  if (!owner.disabledAt) await keepAccountNotices(null, name, 'deactivated', owner.managedBy);

  // 9. An operator's own address leaves the list that gets the compliance report by e-mail, on the first
  //    closing only: an address the other operators added again after it stays (Jouni, 2026-12-29).
  if (!owner.disabledAt && isOperatorAccount(owner)) {
    try {
      const node = currentNodeId() ?? (await storage.getGHIIByOwner(name))?.nodeId;
      if (node) await takeEndedOperatorOffReportMail(storage, node, name, 'closed');
    } catch (err) {
      incomplete.push('compliance_report_mail');
      logger.error('deactivateOwner: whether the closed operator still gets the compliance report by e-mail is not known; look at the list on the admin Compliance page', { owner: name, error: String(err) });
    }
  }

  return { sessionsRevoked, patsRevoked, grantsRevoked, incomplete };
}

/**
 * Reactivate a deactivated owner. Clears the flag only: every credential revoked by deactivation
 * stays revoked, so the person signs in fresh and their agents reconnect through device
 * authorization as usual.
 *
 * `onlyClosedBy` lifts only a closing that party made (OwnerRecord.disabledBy): an organisation's
 * directory (`sso:<connection>`) re-enables what it switched off, and a closing by the operator or by
 * the person's home node stays (F-7d38c4ccf6). Without it, any closing is lifted, as the operator's
 * enable does. Answers whether the account is active afterwards.
 */
export async function reactivateOwner(storage: Storage, name: string, opts: { onlyClosedBy?: string } = {}): Promise<boolean> {
  const owner = await storage.getOwner(name);
  if (!owner) throw new Error(`Owner not found: ${name}`);
  if (!owner.disabledAt) return true;
  if (opts.onlyClosedBy !== undefined && owner.disabledBy !== opts.onlyClosedBy) return false;
  await storage.updateOwner(name, { disabledAt: null, disabledBy: null });
  await refreshWithheld();
  await keepAccountNotices(null, name, 'reactivated', owner.managedBy);
  return true;
}

export type OperatorLifecycleResult =
  | { ok: true; result?: OwnerLifecycleResult }
  | { ok: false; status: number; code: string; message: string };

/** Who did an operator act, for the operator trail: the operator in person, or their agent. */
export interface OperatorTrail {
  config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow' | 'operatorServices'>;
  /** The exact principal that acted (resolveIdentity of the caller). */
  actorGaii: string;
}

async function writeTrail(storage: Storage, trail: OperatorTrail | undefined, by: string, target: string, action: 'disable' | 'enable'): Promise<void> {
  if (!trail) return;
  await recordOperatorAction(storage, trail.config, {
    operatorGhii: `${by}@${trail.config.nodeId}`, actorGaii: trail.actorGaii,
    ownerOf: `${target}@${trail.config.nodeId}`, area: 'account', action,
  });
}

/** The operator's disable act with ITS refusals — never yourself, the target must exist, and never the
 *  last active operator — shared by the HTTP route and the MCP tool. */
export async function deactivateOwnerByOperator(storage: Storage, target: string, by: string, trail?: OperatorTrail): Promise<OperatorLifecycleResult> {
  if (target === by) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'You cannot deactivate your own account' };
  if (!(await storage.getOwner(target))) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Owner not found: ${target}` };
  let result: OwnerLifecycleResult;
  try {
    result = await deactivateOwner(storage, target, by, { keepAnOperator: true });
  } catch (err) {
    if (err instanceof LastOperatorError) return { ok: false, status: err.status, code: err.code, message: err.message };
    throw err;
  }
  await writeTrail(storage, trail, by, target, 'disable');
  if (trail) await announceOperatorServices(storage, trail.config);
  return { ok: true, result };
}

/** The operator's enable act, same shape. `by` is the operator's account name, for the trail. */
export async function reactivateOwnerByOperator(storage: Storage, target: string, by?: string, trail?: OperatorTrail): Promise<OperatorLifecycleResult> {
  if (!(await storage.getOwner(target))) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Owner not found: ${target}` };
  await reactivateOwner(storage, target);
  if (by) await writeTrail(storage, trail, by, target, 'enable');
  if (trail) await announceOperatorServices(storage, trail.config);
  return { ok: true };
}
