/**
 * @file src/routes/agents-v2/migrate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Move existing v1 agents onto a key and a card, in one press.
 *
 *     GET  /v1/agents/v2/migrate  which agents would move, and whether anything can right now
 *     POST /v1/agents/v2/migrate  move them
 *
 *   THE CASE THIS EXISTS FOR. Twelve agents on production hold a device credential that has run
 *   out. Nothing said so until the Agents section started reading it, and there was no way to fix
 *   one except deleting it and connecting a new one, which loses its name, its tags, its trust
 *   score and every task filed against it. This keeps the agent and replaces the credential.
 *
 *   IT IS THE ENROLMENT PATH, POINTED AT ROWS THAT ALREADY EXIST. The same grant, the same offer
 *   over the socket the daemon is already holding, the same cards, the same route answering them.
 *   The connector needs no new code: an offer is an offer. What is new is one flag on the grant
 *   saying these agents are v1, which is what lets the enrol route accept them and write
 *   `identityVersion: 2` in the same update that pins the key.
 *
 *   A FAILED MIGRATION LEAVES THE AGENT EXACTLY AS IT WAS. Nothing is written before the daemon
 *   answers: no pre-marking, no placeholder, no half-migrated row. If the daemon is not there, the
 *   call refuses before writing the grant. If it answers badly, the grant is spent and the agents
 *   are untouched — pressing again makes a new grant, which is the behaviour a person expects from
 *   a button that did not work.
 *
 *   WHAT IT WILL NOT DO. It does not delete, rename or re-scope anything, and it does not touch an
 *   agent that has already moved. It also does not decide FOR the owner which agents are stuck:
 *   the GET says what it would do and the POST does exactly that.
 *
 * @structure registerAgentV2MigrateRoutes(router, config, storage)
 * @usage registerAgentV2MigrateRoutes(router, config, storage);
 * @version-history
 *   2026-12-13 — An agent the press did not move gets its earlier token mark back, on a failed and on a
 *     partial migration (change-prover run).
 *   2026-12-13 — A migration press records the access token whose session pressed on each agent it
 *     offers (null for the person's own sign-in), so revoking that token ends the keys it gave
 *     (services/owner/pat-approvals.ts; security review M3).
 *   2026-11-26 — An agent an operator service made, required or not, is skipped with the reason and
 *     never moved (services/operator-services/service-key.ts, OPERATOR_SERVICE_KEY).
 *   2026-11-13 — cardUri and jwksUri come from services/agent-card.ts, where they moved from ./card.ts
 *     (structure programme 2026-11, unit 4).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.2.1 — 2026-10-13 — The move is forwarded by a daemon principal that holds agent:write when the
 *     daemon has one (services/agent-enrolment-offer.ts enrolTarget), as POST /v1/agents/v2/enrol asks
 *     that word from 4.0.0.
 *   v1.2.0 — 2026-10-12 — The GET asks agent:read from 4.0.0, the word of the fleet list.
 *   v1.1.0 — 2026-10-02 — The offer carries the node's public key, as the basic-agents offer does.
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, post-audit item 4).
 */
import type { Router } from 'express';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { requireAuth, requireOwnerPrincipal, requireScope } from '../../auth/middleware.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { success, error } from '../../middleware/envelope.js';
import { credentialHealthForOwner } from '../../services/agent/credential-health.js';
import { connectedDaemons } from '../../services/basic-agents.js';
import { enrolTarget } from '../../services/agent/enrolment-offer.js';
import { nodeContext } from '../../services/node/context.js';
import { emitChange } from '../../services/event-bus.js';
import { ENROL_CAPABILITY } from './basic-agents.js';
import { MAX_CARDS_PER_SUBMIT } from './enrolment.js';
import { cardUri, jwksUri } from '../../services/agent/card.js';
import { logger } from '../../utils/logger.js';
import { serviceKeyRefusal } from '../../services/operator-services/service-key.js';
import { approvingPat, PAT_GONE } from '../../services/owner/pat-approvals.js';

/** The same wait the basic-agents button allows: keypairs, signatures and one round trip. */
const ENROL_INVOKE_TIMEOUT_MS = 45_000;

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
async function candidates(
  storage: Storage, config: AimeatConfig, owner: string, named: string[] | null,
): Promise<{ movable: AgentRecord[]; skipped: Array<{ name: string; reason: string }> }> {
  const all = await storage.getAgentsByOwner(owner);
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
    // (services/operator-services/service-key.ts): skipped, with the reason.
    const serviceKey = await serviceKeyRefusal(storage, config, agent.gaii, 'moving it to a key of your own');
    if (serviceKey) {
      skipped.push({ name: agent.name, reason: serviceKey.message });
      continue;
    }
    movable.push(agent);
  }
  return { movable, skipped };
}

export function registerAgentV2MigrateRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // ── GET — what would happen. agent:read from 4.0.0, like the basic-agents preview: which of your
  //    own agents are stuck is what GET /v1/agents?include=credentials answers under the same word
  //    (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 11).
  router.get('/v1/agents/v2/migrate', requireAuth(), requireRestScope('agent:read'), async (req, res) => {
    const owner = req.auth!.owner;
    const roles = req.auth!.roles ?? [];
    if (roles.includes('app') || roles.includes('ecosystem')) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'This is about how this account\'s own agents sign in, which is not an app\'s business.'));
      return;
    }
    const { movable, skipped } = await candidates(storage, config, owner, null);
    const daemons = connectedDaemons(owner);

    res.json(success(config.nodeId, {
      would_move: movable.map(a => ({ name: a.name, gaii: a.gaii, identity_version: a.identityVersion ?? 1 })),
      skipped,
      daemons: daemons.map(d => ({ install_id: d.installId, principals: d.principals.length })),
      // Written for a person to hear, and it is the sentence the button's page shows.
      next_step: movable.length === 0
        ? 'Every agent on this account can sign in. There is nothing to move.'
        : daemons.length === 0
          ? `${movable.length} agent(s) cannot sign in. Start your connector (aimeat connect serve), then press again — the move happens over the connection it holds.`
          : `${movable.length} agent(s) cannot sign in, and your connector is running. Pressing moves them to their own key; they keep their name, tags, trust and history.`,
    }));
  });

  // ── POST — do it.
  //
  // requireOwnerPrincipal(), not requireRole('owner'): this replaces the credential of every agent
  // it touches, and `req.auth.owner` carries the human's name on an agent token too. The same gate
  // the basic-agents button takes, for the same reason.
  router.post('/v1/agents/v2/migrate', requireAuth(), requireOwnerPrincipal(), requireScope('agent:write'), async (req, res) => {
    const owner = req.auth!.owner;
    const named = Array.isArray(req.body?.agents)
      ? (req.body.agents as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      : null;

    // AN EMPTY `agents` IS A CALLER'S MISTAKE, NOT A REQUEST. It cannot mean "move nothing" —
    // nobody presses a button for that — and it must not silently mean "move everything", which is
    // the opposite of what a caller naming a subset asked for. It arrives when a list was built
    // wrong: the fleet page passed its click handler straight through and sent the MouseEvent as
    // the name, which filtered away to nothing here and came back as NOTHING_TO_MIGRATE — a
    // sentence about the agents that is really about the request. Say which it is.
    if (named && named.length === 0) {
      logger.info('migrate: refused before asking a daemon', {
        event: 'migrate.refused', owner, code: 'NO_AGENTS_NAMED',
        rawAgents: Array.isArray(req.body?.agents) ? (req.body.agents as unknown[]).length : 0,
      });
      res.status(400).json(error(config.nodeId, 'NO_AGENTS_NAMED',
        'This asked to move a list of agents, and the list was empty. Name at least one agent, or ask for no list at all to move every agent that cannot sign in.',
        undefined, { field: 'agents', received: [] }));
      return;
    }

    const { movable, skipped } = await candidates(storage, config, owner, named);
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
      res.status(409).json(error(config.nodeId, 'NOTHING_TO_MIGRATE',
        refuse('NOTHING_TO_MIGRATE', 'None of those agents needs moving. Open the Agents page to see which ones would.'),
        undefined, { skipped }));
      return;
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
    const askedFor = typeof req.body?.install_id === 'string' ? req.body.install_id.trim() : '';
    const chosen = askedFor ? daemons.find(d => d.installId === askedFor) : daemons[0];
    if (!chosen) {
      res.status(409).json(error(config.nodeId, 'NO_DAEMON',
        refuse('NO_DAEMON', askedFor
          ? 'That connector is not connected right now. Start it, or leave install_id out to use whichever one is.'
          : 'Your connector is not running, so there is nothing here to hold the new keys. Start it with `aimeat connect serve` and press again.',
        { daemons: daemons.length, askedFor: askedFor || null }),
        undefined, { would_move: batch.map(a => a.name) }));
      return;
    }

    // This press is the approval the new keys come from: each agent records the access token whose
    // session pressed, or null for the person's own sign-in. Revoking that token ends their
    // credentials, and the enrolment refuses them once the token is gone (services/owner/pat-approvals.ts).
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }
    const marksBefore = new Map(batch.map(a => [a.gaii, a.approvedByPat ?? null]));
    for (const a of batch) await storage.updateAgent(a.gaii, { approvedByPat: viaPat });
    // An agent that did not move keeps its old key, so it keeps the mark it had: a later revoke of
    // this token must not end an approval the person gave in another way.
    const restoreMarks = async (gaiis: string[]) => {
      for (const g of gaiis) await storage.updateAgent(g, { approvedByPat: marksBefore.get(g) ?? null });
    };

    const grantId = randomBytes(16).toString('hex');
    await storage.createAgentEnrolmentGrant({
      id: grantId,
      owner,
      agents: batch.map(a => a.name),
      // The one thing that makes this different from the button: these rows are still v1.
      kind: 'migrate',
      createdBy: owner,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + config.agentEnrolmentGrantTtlSeconds * 1000).toISOString(),
      usedAt: null,
      usedBy: null,
    });

    // The key lets the connector prove the node by its card at its own address (enrolment.ts).
    const nodeKey = await storage.getNodeKey();
    const offer = {
      grant_id: grantId,
      node_url: config.baseUrl,
      node_id: config.nodeId,
      node_public_key: nodeKey?.publicKey ?? null,
      owner,
      enrol_url: '/v1/agents/v2/enrol',
      token_url: '/v1/agents/v2/token',
      agents: batch.map(a => ({
        name: a.name,
        gaii: a.gaii,
        display_name: a.displayName ?? a.name,
        description: a.description ?? '',
        run_mode: a.runMode ?? null,
        mode: a.mode ?? null,
        // What the record already grants. The migration changes how the agent proves who it is and
        // nothing about what it may do.
        scopes: a.defaultScopes ?? [],
        card_url: cardUri(config.baseUrl, a.gaii),
        jwks_url: jwksUri(config.baseUrl, a.gaii),
      })),
    };

    let enrolResult: { ok: boolean; result: unknown };
    try {
      enrolResult = await nodeContext().tunnel!.invokeOnPrincipal(
        await enrolTarget(storage, chosen),
        { capability: ENROL_CAPABILITY, input: offer, caller: `${owner}@${config.nodeId}` },
        ENROL_INVOKE_TIMEOUT_MS,
      );
    } catch (err) {
      const code = (err as { code?: string }).code ?? 'ENROL_FAILED';
      logger.warn('migrate: the daemon did not complete the enrolment', { owner, grantId, error: String(err) });
      await restoreMarks(batch.map(a => a.gaii));
      res.status(502).json(error(config.nodeId, code,
        'Your connector did not finish the move. Nothing changed: the agents are exactly as they were. Check that it is up to date and press again.',
        undefined, { would_move: batch.map(a => a.name) }));
      return;
    }

    if (!enrolResult.ok) {
      logger.warn('migrate: the enrolment was refused', { owner, grantId, result: enrolResult.result });
      await restoreMarks(batch.map(a => a.gaii));
      // NAME THE PARTY THAT ACTUALLY REFUSED. This said "your connector refused the move" whatever
      // came back, and the refusal a real owner hit had been made HERE — the enrol route's own card
      // limit — so the sentence sent them to look at a daemon that had done nothing wrong.
      const refusal = enrolResult.result as { code?: string; message?: string } | null;
      const fromThisNode = !!refusal?.code && !CONNECTOR_SIDE_REFUSALS.has(refusal.code);
      res.status(502).json(error(config.nodeId, 'ENROL_REFUSED',
        fromThisNode
          ? `This node would not accept the cards your connector sent${refusal?.message ? `: ${refusal.message}` : '.'} Nothing changed: the agents are exactly as they were.`
          : 'Your connector refused the move. Nothing changed: the agents are exactly as they were.',
        undefined, { detail: enrolResult.result, would_move: batch.map(a => a.name) }));
      return;
    }

    // Read the truth back rather than believing the answer: the daemon reports what it submitted,
    // and what MOVED is what the enrol route wrote.
    const after = await storage.getAgentsByOwner(owner);
    const moved = batch
      .filter(a => after.find(x => x.gaii === a.gaii)?.identityVersion === 2)
      .map(a => a.name);
    const stillStuck = batch.map(a => a.name).filter(n => !moved.includes(n));
    await restoreMarks(batch.filter(a => stillStuck.includes(a.name)).map(a => a.gaii));

    // NO ACCOUNT EVENT. The kinds are a closed union and adding one is a locale key in three
    // languages plus a call site — worth it for something a person needs told about without asking,
    // and this is a thing they just pressed and are reading the answer to. The change is on the
    // agent record, on the Agents section, and in the log.
    if (moved.length > 0) emitChange('agents');
    logger.info('migrate: agents moved to a key and card', { owner, moved, grantId, installId: chosen.installId });

    res.json(success(config.nodeId, {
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
  });
}
