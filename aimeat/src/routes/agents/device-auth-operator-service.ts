/**
 * @file src/routes/agents/device-auth-operator-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approval half of the operator-service branch of POST /v1/agents/device-authorize
 *   (agents.operator_services). The decision is services/operator-services/eligibility.ts, made before
 *   the request is written; this runs after the request row exists, when the decision said approve.
 *   Here rather than in the service because approveDeviceAuth is a route module's.
 *
 *   THE ORDER, so no agent exists without its line and no line without its agent:
 *     1. reserve the person's line (`pending`, with a nonce) BEFORE anything is made. A person who
 *        turned the service off, or another approval in progress, stops it here.
 *     2. approveDeviceAuth() with the credential agent as the approver and the entry's PRESENT words
 *        as the most it passes on.
 *     3. complete the line to `active` with the proof of the agent that now exists (./proof.ts) and
 *        `given`. If the line is no longer our reservation (the person turned the service off while
 *        this ran), or the write fails: the agent this approval made or connected is removed, with the
 *        onboarding record and test task it created, the device-authorization row is denied, the
 *        reservation is cleared, and the service gets an error it can retry. The rollback reads the
 *        approval's own result (`existing`), never a flag taken before it.
 *     4. what the person has not been told (services/operator-services/notice.ts); the operator action
 *        and the trail.
 *
 *   WHAT A RE-APPROVAL GIVES. A new agent gets what was asked for (or the entry's words). An agent the
 *   service made before ends with (the entry's present words ∩ the words the request names, or all of
 *   the entry's when it names none) plus the words the person added themselves (what it held minus the
 *   previous given), and `given` becomes the first set: a widened entry reaches the agent when the
 *   service asks again, and a word the entry no longer gives never survives a re-approval (S8).
 *   approveDeviceAuth is called with `operatorService: true`, the one marker that lets it rotate the
 *   key of an agent an operator service made (S1). No place default and no "Allow always" word is
 *   added: the entry is the only source of the entry's words (S7).
 *
 *   THE PRIVATE-READ EXCEPTION. The entry's words are services/operator-services-record/entries.ts
 *   allowedScopes, where memory:read-as-owner passes only with the entry's `private_read_reason`; so
 *   the word reaches the agent only through that named exception, `given` records that the entry gave
 *   it (the person's view reads `set_by_operator.private_read` from it), a re-approval or the sweep
 *   takes it back with the entry, and the operator action and the trail name it.
 *
 *   REQUIRED. A required entry reserves over the person's earlier off (`requiredNow`), and that person
 *   gets the notice that it is required now instead of the first one. The operator's own switch for
 *   the account (`operator_off`) still stops the approval.
 *
 *   `hooks` is for the unit tests that force an interleaving (test/unit/operator-services-flow.test.ts).
 * @structure ProvisionHooks · ProvisionOutcome · dropOnboarding · rollBack · approveForOperatorService
 * @usage const r = await approveForOperatorService(config, storage, decision, authRequest, callerGaii, ua);
 * @version-history
 *   2026-12-23 — The notices moved to services/operator-services/notice.ts, which tells the terms that
 *     begin later too (F-b2100d2fd3); an approval that cannot be undone leaves a line that names its agent
 *     (security review portion 49).
 *   2026-12-16 — dropOnboarding sets the test task aside with the conditional end (storage
 *     endAgentTaskUnlessEnded) before removing it (security review portion 19, C3).
 *   v2.9.0 — 2026-11-27 — The English fallback bodies speak of the person's own account, as the locale texts
 *     do, not of "everyone here", which is false for an entry with named accounts.
 *   v2.8.0 — 2026-11-26 — Review round: the `operatorService` marker to approveDeviceAuth (S1), the
 *     re-approval gives the present entry words the request names (S8), a required entry's agent gets back
 *     what the approval set (S10), and an operator's switch during an approval answers NOT_APPROVED.
 *   v2.7.0 — 2026-11-26 — The notice's permission list leaves out the private read, which its own
 *     sentence states with the operator's reason.
 *   v2.6.0 — 2026-11-26 — Phase 2: the notice carries `required`, `private_read_reason`, `how_to_help` and
 *     their sentences (`off`, `private_read`, `help`); the notice that a service is required now; the
 *     operator's per-account switch stops an approval; the private read named in the audit and the trail.
 *   v2.5.0 — 2026-11-26 — The notice ends with whom to ask (`contact`, support@operators, the address the
 *     chat notice gives).
 *   v2.4.0 — 2026-11-26 — The write prefixes in the language's quotation marks (the `quoted` key), and
 *     `prefix_words` so the page quotes them in its own language.
 *   v2.3.0 — 2026-11-26 — The onboarding and its "Onboarding verification" test task that approveDeviceAuth
 *     starts are taken back for the service's agent (dropOnboarding), so no task waits in the person's list.
 *   v2.2.0 — 2026-11-26 — The notice carries the permission words (`scope_words`) and the operator's
 *     description, so the page says both in its own language; the description stands in a sentence of
 *     its own with a lead-in, and each write prefix is in quotation marks.
 *   v2.1.0 — 2026-11-26 — The notice's words in the person's language: notiftext.operator_service_on, or
 *     operator_service_on_fenced when the entry names write prefixes, with the description as `about`.
 *   v2.0.0 — 2026-11-26 — Reservation before the approval, completion with the proof, the rollback,
 *     the present words on a re-approval, and the notice marked only once stored (security review,
 *     D3, D5, D7).
 *   v1.0.0 — 2026-11-26 — Initial (wish-situatedai-koko-henkil-st-lle-ilman-henkil-kohtaisia-hyv-ksy).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, DeviceAuthorizationRecord, AgentRecord } from '../../storage/interface.js';
import { approveDeviceAuth } from './device-auth-approve.js';
import { buildGAII, ownerGhiiOf } from '../../utils/gaii.js';
import { recordOperatorAction } from '../../services/operator-record/access-audit.js';
import { recordTrailEvent } from '../../services/activity/place-trail.js';
import { removeAgent } from '../../services/agents/remove-agent.js';
import { closeMcpSessionsForGaii } from '../../mcp/session-registry.js';
import { ACCOUNT_NOTE, type ProvisionDecision } from '../../services/operator-services/eligibility.js';
import { reserve, complete, clearReservation, nameLiveAgent, readLine, type LedgerLine } from '../../services/operator-services-record/ledger.js';
import { proofOf } from '../../services/operator-services-record/proof.js';
import { recordSecurityIncident } from '../../services/security-incident.js';
import { announceOperatorServices } from '../../services/operator-services-record/events.js';
import { isRequired, privateReadGranted } from '../../services/operator-services-record/entries.js';
import { restoreRequiredControls } from '../../services/operator-services/required-restore.js';
import { tellPerson } from '../../services/operator-services/notice.js';
import { PRIVATE_READ_WORD } from '../../config/operator-services.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';

type Approve = Extract<ProvisionDecision, { kind: 'approve' }>;

/** Test hooks: a forced interleaving or a forced failure. */
export interface ProvisionHooks {
  afterReserve?: () => Promise<void>;
  afterApprove?: () => Promise<void>;
  /** Stands in for the completing write. */
  complete?: typeof complete;
}

export type ProvisionOutcome = { ok: true; gaii: string } | { ok: false; status: number; code: string; message: string };

const RETRY ='The agent could not be set up this time and nothing was kept. Ask again.';

/**
 * The Hello Integration onboarding and its test task that approveDeviceAuth starts for every new
 * agent, taken back for an operator service's agent: a service does not onboard through a person's
 * account, and its "Onboarding verification" task would wait in the person's list with nobody to do
 * it. Only the test task the onboarding record names is removed. Never throws: a leftover is the
 * old behaviour, not a fault.
 */
async function dropOnboarding(storage: Storage, gaii: string): Promise<void> {
  try {
    const onboarding = await storage.getOnboarding(gaii);
    const testTaskId = onboarding?.steps?.find((s) => s.id === 'accept_test_task')?.details?.testTaskId;
    // The test task is created active, and a delete takes only a task that is not running: it is
    // set aside (declined) first, then removed with its events.
    if (typeof testTaskId === 'string') {
      await storage.endAgentTaskUnlessEnded(testTaskId, 'declined', new Date().toISOString());
      await storage.deleteAgentTask(testTaskId);
    }
    if (onboarding) await storage.deleteOnboarding(gaii);
    emitChange('agent-onboarding');
  } catch (err) {
    logger.warn('operator services: the onboarding of the service\'s agent was not taken back', { gaii, error: String(err) });
  }
}

/**
 * Undo what an approval made: the agent this approval made or connected (the same record: its createdAt
 * did not change since), its onboarding record and its test task. The account's feed line may stay.
 * An agent the person made in the meantime under the name has another createdAt and is left alone.
 */
async function rollBack(storage: Storage, config: AimeatConfig, account: string, agentName: string, made: AgentRecord | null): Promise<void> {
  const live = made ? await storage.getAgent(made.gaii) : null;
  if (!live || live.createdAt !== made!.createdAt) return;
  const { tasks } = await storage.listAgentTasks(live.gaii);
  for (const t of tasks) await storage.deleteAgentTask(t.id);
  await storage.deleteOnboarding(live.gaii);
  const out = await removeAgent({ storage, config, closeMcpSessions: closeMcpSessionsForGaii },
    { owner: account, principal: account, ownerInPerson: true }, agentName, { operatorServiceLine: 'leave' });
  if (!out.ok) throw new Error(`the agent ${live.gaii} could not be removed: ${out.message}`);
}

/** Approve one request the operator-service decision approved. */
export async function approveForOperatorService(
  config: AimeatConfig, storage: Storage, d: Approve, request: DeviceAuthorizationRecord, callerGaii: string,
  userAgent: string | undefined, hooks: ProvisionHooks = {},
): Promise<ProvisionOutcome> {
  const account = request.ownerName;
  const id = d.entry.id;
  const gaii = buildGAII(request.agentName, account, config.nodeId);
  const nonce = randomUUID();

  // 1. The reservation, before anything is made.
  // A required entry reserves over the person's earlier off; the operator's own switch still holds.
  const r = await reserve(storage, config.nodeId, id, account, gaii, nonce, callerGaii, isRequired(d.entry), d.existing);
  if (r.outcome === 'removed' || r.outcome === 'operator_off') return { ok: false, status: 409, code: 'NOT_APPROVED', message: ACCOUNT_NOTE };
  if (r.outcome === 'busy') return { ok: false, status: 409, code: 'BUSY', message: 'Another request for this account is being approved. Ask again in a moment.' };
  const reservation = r.after!;
  await hooks.afterReserve?.();

  // 2. The approval. What it gives an agent the service made before: the entry's present words the
  //    request names, or all of them when it names none (d.scopes, decided in eligibility.ts), plus what
  //    the person added themselves. A widened entry reaches the agent at its next request; a narrowed one
  //    takes the word back (S8).
  const present = d.entry.allowedScopes;
  const heldBefore = d.existing ? (await storage.getAgent(gaii))?.defaultScopes ?? [] : [];
  const prevGiven = r.before?.given ?? present;
  const personAdded = heldBefore.filter((w) => !prevGiven.includes(w));
  const entryWords = d.scopes.filter((w) => present.includes(w));
  // A service's agent goes through no person's onboarding: what approveDeviceAuth starts for an agent
  // that had none is taken back right after it (dropOnboarding), so no test task waits in the list.
  const hadOnboarding = !!(await storage.getOnboarding(gaii));
  let result: Awaited<ReturnType<typeof approveDeviceAuth>>;
  try {
    result = await approveDeviceAuth(
      config, storage, request, callerGaii,
      d.existing ? [...new Set([...entryWords, ...personAdded])] : d.scopes, userAgent, true,
      d.existing ? [...new Set([...present, ...personAdded])] : present,
      // The one branch that may connect a service's agent again with a new key (S1).
      { operatorService: true },
    );
  } catch (err) {
    await clearReservation(storage, config.nodeId, id, account, nonce, r.before);
    throw err;
  }
  if (!result.ok) {
    await clearReservation(storage, config.nodeId, id, account, nonce, r.before);
    return result;
  }
  await hooks.afterApprove?.();
  if (!hadOnboarding) await dropOnboarding(storage, result.gaii);

  // 3. Completion with the proof of the agent that exists now.
  const made = await storage.getAgent(result.gaii);
  const given = (result.existing ? entryWords : d.scopes).filter((w) => made?.defaultScopes?.includes(w));
  let completed = false;
  try {
    completed = !!made && (await (hooks.complete ?? complete)(storage, config.nodeId, id, account, nonce, proofOf(made), given)).ok;
  } catch (err) {
    logger.error('operator services: the ledger line could not be completed; the approval is rolled back', { service: id, account, error: String(err) });
  }
  if (!completed) {
    // The line is no longer our reservation (the person turned the service off), or the write failed.
    // The device-authorization row first, so no poll collects the credential, then the agent.
    await storage.updateDeviceAuth(request.deviceCode, { status: 'denied', agentCredentials: undefined });
    // Turned off meanwhile: by the person, or by the operator's switch for this account.
    const lineNow = await readLine(storage, config.nodeId, id, account);
    const turnedOff = lineNow?.state === 'removed' || !!lineNow?.operator_off;
    // An agent connected again whose line could not be completed goes too: its key was rotated, and a
    // line that does not name its new key would never prove it the service's again.
    const restore: LedgerLine | null = result.existing
      ? { gaii: reservation.gaii, at: reservation.at, state: 'ended', ...(reservation.told_at ? { told_at: reservation.told_at } : {}) }
      : r.before;
    try {
      // The agent first: while it lives the reservation names it as the service's (./proof.ts), so no
      // moment and no stop of the process leaves a live agent that no line and no fence knows.
      await rollBack(storage, config, account, request.agentName, made);
      await clearReservation(storage, config.nodeId, id, account, nonce, restore);
    } catch (err) {
      if (made) {
        await nameLiveAgent(storage, config.nodeId, id, account, nonce, made.gaii, proofOf(made), given)
          .catch((e: unknown) => logger.error('operator services: the line does not name the agent an approval left', { service: id, account, error: String(e) }));
      }
      await recordSecurityIncident(storage, config, {
        type: 'operator_service', code: 'ROLLBACK_INCOMPLETE', actorGhii: ownerGhiiOf(callerGaii), source: 'operator_service_provision',
        detail: `An approval of the operator service ${id} for ${account}@${config.nodeId} could not be completed, and undoing it failed: ${String(err)}. `
          + 'The next request or the sweep at the next start clears the reservation; remove the agent on the person\'s Agents page if it is still there.',
      });
    }
    return turnedOff
      ? { ok: false, status: 409, code: 'NOT_APPROVED', message: ACCOUNT_NOTE }
      : { ok: false, status: 503, code: 'RETRY', message: RETRY };
  }

  // A required entry: what the person set before it became required is put back as this approval set it (S10).
  if (isRequired(d.entry) && made) await restoreRequiredControls(storage, config, made, { by: callerGaii });

  // 4. The notice, the operator action, the trail line, the event.
  const held = made?.defaultScopes ?? [];
  const scopes = held.join(', ');
  // The private read, named wherever the approval is recorded: the word the entry gave (`given`) and
  // the reason every covered person is told.
  const privateRead = privateReadGranted(d.entry) && given.includes(PRIVATE_READ_WORD);
  await tellPerson(storage, config, d.entry, account, held, { requiredNow: d.requiredNow });
  await recordOperatorAction(storage, config, {
    operatorGhii: ownerGhiiOf(callerGaii), actorGaii: callerGaii, ownerOf: `${account}@${config.nodeId}`,
    area: 'operator-service', action: result.existing ? 'reconnect' : 'provision', subject: id,
    data: { scopes, ...(privateRead ? { private_read: PRIVATE_READ_WORD, private_read_reason: d.entry.private_read_reason ?? '' } : {}),
      ...(isRequired(d.entry) ? { required: 'true' } : {}) },
  });
  recordTrailEvent({
    actor: callerGaii, code: 'POST /v1/agents/device-authorize', target: result.gaii, event: 'agent.approved',
    detail: `The operator service ${id} set up the agent of ${account}@${config.nodeId} with ${scopes}.`
      + (privateRead ? ` It reads the person's private records (${PRIVATE_READ_WORD}), as the operator gave it.` : ''),
  });
  await announceOperatorServices(storage, config);
  return { ok: true, gaii: result.gaii };
}
