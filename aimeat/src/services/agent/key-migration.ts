/**
 * @file src/services/agent/key-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Move existing v1 agents of one account onto a key and a card, through the account's
 *   connected connector: which agents would move, how many one press carries, and the move itself.
 *   POST /v1/agents/v2/migrate (the person) and the operator's act for one account
 *   (services/operator/owner-connector.ts) both run it, so the two decide alike. Why the move exists
 *   and what it leaves alone is written in routes/agents-v2/migrate.ts.
 * @structure MAX_CARDS_PER_SUBMIT · migrateBatchSize · migrationCandidates · MigrationAnswer · runMigration
 * @usage const r = await runMigration(config, storage, owner, ['worker'], '', async () => null);
 * @version-history
 *   2026-12-26 — The access token a press stands on and the operator who pressed are on the grant, not on
 *     the agents, so a connector that finishes after the press gave up gives a key with both (security
 *     review portion 73, F-0137bd5d27).
 *   v1.0.0 — 2026-12-25 — Moved unchanged out of routes/agents-v2/migrate.ts, so the MCP tool of the
 *     operator's act runs it too (security review, item E2.5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { credentialHealthForOwner } from './credential-health.js';
import { connectedDaemons } from '../node/connected-daemons.js';
import { enrolTarget, enrolCandidateOf, openEnrolmentGrant, enrolmentOfferFor, sendEnrolmentOffer } from './enrolment-offer.js';
import { emitChange } from '../event-bus.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { logger } from '../../utils/logger.js';
import { serviceKeyRefusal } from '../operator-services-record/service-key.js';
import { PAT_GONE } from '../credentials/pat-gone.js';

/**
 * How many cards POST /v1/agents/v2/enrol takes in one submission (routes/agents-v2/enrolment.ts,
 * which says why the press reads this number too).
 */
export const MAX_CARDS_PER_SUBMIT = 20;

/**
 * The per-CALL ceiling lives in config now (`AIMEAT_AGENT_MIGRATE_MAX_PER_PRESS`, default 50).
 *
 * It was a hard `const` here, and "more than this in one press is a mistake rather than a fleet"
 * is true of an API caller and false of a person looking at their own list: an account with 51
 * movable agents got TOO_MANY and nothing else, while the per-row button worked 51 times. The cap
 * stays, and the PRESS chunks itself against it — see the `next_batch` field on the response.
 */

/**
 * The codes the CONNECTOR raises about itself, as opposed to the node's own refusal passed through.
 *
 * cli/connect/enrolment.ts answers with one of these when the fault is on its side, and with the
 * NODE's code and message when this node said no. Without that distinction every refusal read as
 * "your connector refused", which on 2026-09-04 sent an owner to inspect a daemon for a card limit
 * that lives here.
 */
const CONNECTOR_SIDE_REFUSALS = new Set(['BAD_OFFER', 'CARD_BUILD_FAILED', 'SUBMIT_FAILED']);

/**
 * How many agents one press may actually carry.
 *
 * TWO CAPS SAT ON THIS JOURNEY AND DID NOT KNOW ABOUT EACH OTHER. The press batched to
 * `agentMigrateMaxPerPress` (50) and the enrol route refuses above `MAX_CARDS_PER_SUBMIT` (20), so
 * a fleet of fifty-one could not be moved by the button that exists to move it — refused in nought
 * seconds, reported as the connector's fault, and working perfectly at ten a time the whole while.
 *
 * A function rather than an expression inline in the handler, so the relationship can be asserted:
 * an invariant that lives in one line of a route has no seam, and this one is the reconciliation of
 * two numbers that will otherwise drift the day either moves.
 */
export function migrateBatchSize(configuredMaxPerPress: number): number {
  return Math.max(1, Math.min(configuredMaxPerPress, MAX_CARDS_PER_SUBMIT));
}

/**
 * Which of this owner's agents would move, and why.
 *
 * STUCK MEANS THE CREDENTIAL CANNOT SIGN IN — `dead`, `never` or `unreadable` — read through the
 * same function the Agents section shows, so the page that says twelve agents cannot sign in and
 * the button that fixes them cannot disagree about which twelve.
 *
 * An agent that is merely `expiring` is NOT included by default: it still works, and moving it is
 * the owner's call rather than something a button decides on their behalf. Naming it explicitly
 * moves it.
 */
export async function migrationCandidates(
  storage: Storage, config: AimeatConfig, owner: string, named: string[] | null,
): Promise<{ movable: AgentRecord[]; skipped: Array<{ name: string; reason: string }> }> {
  const all = await loadOwnerAgents(storage, owner);
  const health = await credentialHealthForOwner(storage, config, all);
  const movable: AgentRecord[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];

  const wanted = named
    ? all.filter(a => named.includes(a.name))
    : all.filter(a => {
      const state = health[a.gaii]?.state;
      return state === 'dead' || state === 'never' || state === 'unreadable';
    });

  if (named) {
    for (const name of named) {
      if (!all.some(a => a.name === name)) skipped.push({ name, reason: 'No agent of that name on this account.' });
    }
  }

  for (const agent of wanted) {
    if (agent.identityVersion === 2 && agent.enrolledAt) {
      skipped.push({ name: agent.name, reason: 'Already has its own key and card.' });
      continue;
    }
    // A migration replaces the key an operator service holds for its agent, required or not
    // (services/operator-services-record/service-key.ts): skipped, with the reason.
    const serviceKey = await serviceKeyRefusal(storage, config, agent.gaii, 'moving it to a key of your own');
    if (serviceKey) {
      skipped.push({ name: agent.name, reason: serviceKey.message });
      continue;
    }
    movable.push(agent);
  }
  return { movable, skipped };
}

/** An answer the two migration routes send as they got it: this account's POST and the operator's. */
export interface MigrationAnswer { status: number; body: unknown }

/**
 * Move `named` agents of `owner` (or, with `named` null, every agent that cannot sign in) onto a key,
 * through the owner's connected connector. POST /v1/agents/v2/migrate and the operator's act for one
 * account (services/operator/owner-connector.ts) both run this, so the two decide alike. `approvalMark` answers the
 * access token whose session pressed (null for a person's own sign-in or the operator; false when that
 * token is gone), asked only once a connector is known to be there. `pressedBy` is the exact principal of
 * an operator who pressed for the owner; the enrolment records the operator's act from it
 * (routes/agents-v2/enrolment.ts), because the connector can finish the move after this answered.
 */
export async function runMigration(
  config: AimeatConfig, storage: Storage, owner: string, named: string[] | null, askedFor: string,
  approvalMark: () => Promise<string | null | false>, pressedBy?: string,
): Promise<MigrationAnswer> {
    const out = (status: number, body: unknown): MigrationAnswer => ({ status, body });
    const { movable, skipped } = await migrationCandidates(storage, config, owner, named);
    // A REFUSAL THE OWNER SEES LEAVES A TRACE. Only the two enrolment failures were logged, so the
    // three refusals BEFORE the daemon is even asked happened in silence: a person pressed, read a
    // sentence, and there was nothing on the node to say which of the three it had been or what it
    // had counted. One of those was hit on 2026-09-03 against a live connector with sixteen movable
    // agents and could not be explained afterwards, because nothing had written down what the route
    // saw. `named` and the counts are the whole diagnosis.
    const refuse = (code: string, message: string, extra?: Record<string, unknown>) => {
      logger.info('migrate: refused before asking a daemon', {
        event: 'migrate.refused', owner, code,
        named: named ?? 'all-stuck', movable: movable.length, skipped: skipped.length, ...extra,
      });
      return message;
    };
    if (movable.length === 0) {
      return out(409, error(config.nodeId, 'NOTHING_TO_MIGRATE',
        refuse('NOTHING_TO_MIGRATE', 'None of those agents needs moving. Open the Agents page to see which ones would.'),
        undefined, { skipped }));
    }
    // ONE PRESS TAKES A BATCH, AND SAYS WHAT IS LEFT. The cap bounds this CALL; the page presses
    // again while `next_batch` is non-zero. Refusing outright is right for a caller that named a
    // thousand agents itself and wrong for a person who simply has a fleet, and only the second one
    // ever happens through the button. Named agents are honoured in the order given, so a caller
    // driving this itself gets a deterministic sequence rather than a shuffled one.
    // AND THE BATCH CANNOT EXCEED WHAT THE OTHER END TAKES. `MAX_CARDS_PER_SUBMIT` is the enrol
    // route's own bound, and until 2026-09-04 nothing here knew about it: this batched to fifty, the
    // connector built fifty cards, and the enrol route refused them in nought seconds. The owner was
    // told "your connector refused the move" — the wrong party for a refusal made on this node — and
    // fifty-one agents could not be moved by the button that exists to move them, while ten at a
    // time worked throughout. Read rather than kept in step: two numbers a person has to reconcile
    // are two numbers that disagree the day one of them changes.
    const cap = migrateBatchSize(config.agentMigrateMaxPerPress);
    const total = movable.length;
    const batch = movable.slice(0, cap);
    const deferred = movable.slice(cap).map(a => a.name);

    // REFUSE BEFORE WRITING. With no connector there is nobody to generate the keys, and a grant
    // written now would be a spent-looking record with nothing behind it.
    const daemons = connectedDaemons(owner);
    const chosen = askedFor ? daemons.find(d => d.installId === askedFor) : daemons[0];
    if (!chosen) {
      return out(409, error(config.nodeId, 'NO_DAEMON',
        refuse('NO_DAEMON', askedFor
          ? 'That connector is not connected right now. Start it, or leave install_id out to use whichever one is.'
          : 'Your connector is not running, so there is nothing here to hold the new keys. Start it with `aimeat connect serve` and press again.',
        { daemons: daemons.length, askedFor: askedFor || null }),
        undefined, { would_move: batch.map(a => a.name) }));
    }

    // This press is the approval the new keys come from. The grant carries the access token whose session
    // pressed, or null for the person's own sign-in, and the enrolment writes it on the agent together
    // with the key. Revoking that token ends their credentials, and the enrolment refuses them once the
    // token is gone (services/owner/pat-approvals.ts). Nothing is written on the agents here: one that did
    // not move keeps its old key and the approval that key stands on, and one whose connector finishes
    // after this press gave up still gets this press's (security review portion 73).
    const viaPat = await approvalMark();
    if (viaPat === false) {
      return out(401, error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
    }

    // The grant and the offer the enrolment offer builds (services/agent/enrolment-offer.ts). The one
    // thing that makes this different from the button: these rows are still v1, so the grant's kind is
    // 'migrate'. Each agent's scopes are what its record already grants: the migration changes how the
    // agent proves who it is and nothing about what it may do.
    const ctx = { config, storage };
    const grantId = await openEnrolmentGrant(ctx, owner, batch.map(a => a.name), 'migrate', { by: pressedBy, approvedByPat: viaPat });
    const offer = await enrolmentOfferFor(ctx, owner, grantId, batch.map(a => enrolCandidateOf(a)));

    let enrolResult: { ok: boolean; result: unknown };
    try {
      enrolResult = await sendEnrolmentOffer(config, await enrolTarget(storage, chosen), owner, offer);
    } catch (err) {
      const code = (err as { code?: string }).code ?? 'ENROL_FAILED';
      logger.warn('migrate: the daemon did not complete the enrolment', { owner, grantId, error: String(err) });
      // The grant is still open for a few minutes, so a slow connector can finish after this answer.
      return out(502, error(config.nodeId, code,
        'Your connector has not finished the move. It may still finish in the next minutes. Look at your agents before you press again, and check that the connector is running and up to date.',
        undefined, { would_move: batch.map(a => a.name) }));
    }

    if (!enrolResult.ok) {
      logger.warn('migrate: the enrolment was refused', { owner, grantId, result: enrolResult.result });
      // NAME THE PARTY THAT ACTUALLY REFUSED. This said "your connector refused the move" whatever
      // came back, and the refusal a real owner hit had been made HERE — the enrol route's own card
      // limit — so the sentence sent them to look at a daemon that had done nothing wrong.
      const refusal = enrolResult.result as { code?: string; message?: string } | null;
      const fromThisNode = !!refusal?.code && !CONNECTOR_SIDE_REFUSALS.has(refusal.code);
      return out(502, error(config.nodeId, 'ENROL_REFUSED',
        fromThisNode
          ? `This node would not accept the cards your connector sent${refusal?.message ? `: ${refusal.message}` : '.'} Nothing changed: the agents are exactly as they were.`
          : 'Your connector refused the move. Nothing changed: the agents are exactly as they were.',
        undefined, { detail: enrolResult.result, would_move: batch.map(a => a.name) }));
    }

    // Read the truth back rather than believing the answer: the daemon reports what it submitted,
    // and what MOVED is what the enrol route wrote.
    const after = await loadOwnerAgents(storage, owner);
    const moved = batch
      .filter(a => after.find(x => x.gaii === a.gaii)?.identityVersion === 2)
      .map(a => a.name);
    const stillStuck = batch.map(a => a.name).filter(n => !moved.includes(n));

    // NO ACCOUNT EVENT. The kinds are a closed union and adding one is a locale key in three
    // languages plus a call site — worth it for something a person needs told about without asking,
    // and this is a thing they just pressed and are reading the answer to. The change is on the
    // agent record, on the Agents section, and in the log.
    if (moved.length > 0) emitChange('agents');
    logger.info('migrate: agents moved to a key and card', { owner, moved, grantId, installId: chosen.installId });

    return out(200, success(config.nodeId, {
      moved,
      still_stuck: stillStuck,
      skipped,
      install_id: chosen.installId,
      // WHAT IS LEFT, so the page can press again rather than the person pressing per row. Zero
      // means the fleet is done. `deferred` names them, because a caller driving this itself
      // should not have to re-derive the list the node already has.
      next_batch: deferred.length,
      deferred,
      total_movable: total,
      next_step: stillStuck.length === 0
        ? 'Done. Those agents sign themselves in with their own key now, and nothing else about them changed.'
        : `${moved.length} moved. ${stillStuck.length} did not, and are exactly as they were — press again, or read the connector's log.`,
    }));
}
