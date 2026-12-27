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
 *   2026-12-25 — Which agents move and the move itself are services/agent/key-migration.ts, moved there
 *     unchanged (security review, item E2.5).
 *   2026-12-21 — The POST's work after its own checks is runMigration(), exported unchanged, so the node
 *     operator's route for one account (routes/admin/owner-connector.ts) runs the same move.
 *   2026-12-16 — The grant, the offer and the call to the connector are services/agent/enrolment-offer.ts
 *     (openEnrolmentGrant, enrolmentOfferFor with enrolCandidateOf, sendEnrolmentOffer), which attach and
 *     move use; this route built them by hand (security review portion 18, remark 10). The answers and
 *     the read-back are unchanged.
 *   2026-12-13 — An agent the press did not move gets its earlier token mark back, on a failed and on a
 *     partial migration (change-prover run).
 *   2026-12-13 — A migration press records the access token whose session pressed on each agent it
 *     offers (null for the person's own sign-in), so revoking that token ends the keys it gave
 *     (services/owner/pat-approvals.ts; security review M3).
 *   2026-11-26 — An agent an operator service made, required or not, is skipped with the reason and
 *     never moved (services/operator-services-record/service-key.ts, OPERATOR_SERVICE_KEY).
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
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOwnerPrincipal, requireScope } from '../../auth/middleware.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { success, error } from '../../middleware/envelope.js';
import { connectedDaemons } from '../../services/node/connected-daemons.js';
import { migrationCandidates, runMigration } from '../../services/agent/key-migration.js';
import { logger } from '../../utils/logger.js';
import { approvingPat } from '../../services/owner/pat-approvals.js';

export { migrateBatchSize } from '../../services/agent/key-migration.js';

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
    const { movable, skipped } = await migrationCandidates(storage, config, owner, null);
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

    const askedFor = typeof req.body?.install_id === 'string' ? req.body.install_id.trim() : '';
    const r = await runMigration(config, storage, owner, named, askedFor, () => approvingPat(storage, req.auth));
    res.status(r.status).json(r.body);
  });
}
