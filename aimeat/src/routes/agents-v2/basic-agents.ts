/**
 * @file src/routes/agents-v2/basic-agents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The button. One press, three working agents, nothing pasted and nothing restarted.
 *
 *     GET  /v1/agents/v2/basic-agents  — what the set is, and whether a daemon is there to serve it
 *     POST /v1/agents/v2/basic-agents  — create them, then offer them to the daemon already connected
 *
 *   WHY THE PRESS IS THE APPROVAL. Every other way into this account asks a person to approve a
 *   principal they did not create. Here the person IS creating them, on their own account, on the
 *   one surface that can do it — a consent screen after that would be asking them to confirm the
 *   thing they just did. So the press carries the whole authority, and it is gated by
 *   requireOwnerPrincipal(): not requireRole('owner'), which admits an agent JWT carrying the
 *   human's name, but the test for the account holder themselves. This changes the account.
 *
 *   WHY IT REFUSES WITHOUT A DAEMON. The agents are served by the owner's own `connect serve`. With
 *   no daemon connected there is nobody to hand them to, and creating three credentialless records
 *   the owner would then have to clean up is worse than saying so. Checked BEFORE anything is
 *   written, and the answer names the missing thing rather than reporting a failure.
 *
 *   WHY THE OFFER GOES OVER THE EXISTING SOCKET. The daemon builds its agent set at startup, so a
 *   new agent is invisible until a restart, and a restart drops everyone else — 49 other agents,
 *   measured on production 2026-08-31. The node therefore offers the enrolment on a socket the
 *   daemon is already holding, and the daemon attaches the new agents live.
 *
 *   WHAT IS NOT DECIDED HERE. What the agents ARE: that is data/basic-agents.ts, and this route
 *   creates whatever it says — the records, the scopes, the run modes AND the crew definitions.
 *
 *   WHY THE DEFINITION IS SEEDED BEFORE THE OFFER. crewaimeat's runtime refuses to start an agent
 *   with no definition, and publishing one needs a running runtime, so nobody downstream can break
 *   that circle: the definition has to be on the node before the daemon attaches the agent. Seed,
 *   then offer. And it is all or nothing — a seed failure deletes what this press created, because
 *   an agent with nothing to be is the state the seed exists to remove.
 *
 * @structure registerBasicAgentsRoutes(router, config, storage)
 * @usage registerBasicAgentsRoutes(router, config, storage);
 * @version-history
 *   2026-12-29 — A basic agent gets no permission above the most an agent may hold on this node
 *     (services/agent/node-scope-limit.ts; security review portion 92, L-1).
 *   2026-12-28 — A basic agent whose place another approval took during the press is skipped too,
 *     agent_limit, and the ones made before it get their definitions (security review portion 87).
 *   2026-12-27 — A basic agent past the account's number of agents is skipped, agent_limit (consumer accounts phase 6).
 *   2026-12-25 — Each agent is stored while its account stands (services/account/late-write.ts; security
 *     review portion 58, F-041e263869).
 *   2026-12-22 — A press that made no agents after all leaves no note of the defaults it gave, so the next
 *     press gives them again (place-agent-scopes.ts undoPlaceDefault; security review portion 31). A name
 *     whose removed agent is not all cleared is skipped, `removed_agent_not_cleared` (agent/free-name.ts).
 *   2026-12-13 — A press by a session on a personal access token records that token on each agent it
 *     offers, and revoking the token ends their credentials; a token revoked while they are written
 *     answers 401 and takes back what the press made (services/owner/pat-approvals.ts; security review M3).
 *   2026-11-05 — On a store place a basic agent gets the place's default when the owner's press makes it
 *     (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-10-19 — The GET gives each basic agent that exists as an agent record its `avatar`, null otherwise, read in services/agent/basic-agents.ts so aimeat_agent_basics_get answers it too.
 *   2026-10-18 — A new agent gets the node's classification.agent_clearance_default as its clearance (plan doc-mvdipuyqraas, L2.1).
 *   2026-10-18 — A basic agent is tagged `unlisted` when visibility.agent_listed_default is off (plan doc-mvcn6c7e4e5q, V5.8).
 *   2026-10-15 — Each basic agent runs pre_agent_registration (a refused one is skipped and named) and post_agent_registration (feature-list audit 89).
 *   v1.5.0 — 2026-10-12 — The GET asks agent:read from 4.0.0, the word of the fleet list.
 *   v1.4.0 — 2026-10-02 — A created basic agent carries its template's `taskStart`.
 *   v1.3.0 — 2026-09-08 — The grant, the offer and the read-back move to
 *     services/agent-enrolment-offer.ts. They lived here, so the one other path that creates an
 *     agent (an approved proposal) had none of it and produced records with no keys. The words this
 *     button uses stay this button's; only the sequence is shared.
 *   v1.2.0 — 2026-09-01 — The button seeds each agent's crew definition at creation, before the
 *     enrolment offer, and rolls back everything it created if any seed fails.
 *   v1.1.0 — 2026-08-31 — The GET moves to services/agent/basic-agents.ts and drops to requireAuth(), so a
 *     chat can ask what this account would get and hand the person the page to press it on. The POST
 *     is untouched: creating agents stays with the account holder in person.
 *   v1.0.0 — 2026-08-31 — Initial (Agent v2, V1).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, Storage } from '../../storage/interface.js';
import { requireAuth, requireOwnerPrincipal, requireScope } from '../../auth/middleware.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { success, error } from '../../middleware/envelope.js';
import { buildGAII } from '../../utils/gaii.js';
import { BASIC_AGENTS } from '../../data/basic-agents.js';
import { describeBasicAgents, requestBasicAgents, daemonPrincipals } from '../../services/agent/basic-agents.js';
import { crewSeedAuthored, type CrewCaller } from '../../services/crews/ops.js';
import { offerEnrolment } from '../../services/agent/enrolment-offer.js';
import { emitChange } from '../../services/event-bus.js';
import { executeHooks } from '../../services/hooks/hooks.js';
import { fireHook } from '../../utils/fire-hook.js';
import { recordAccountEvent } from '../../services/account/events.js';
import { logger } from '../../utils/logger.js';
import { agentListingTags } from '../../services/content-defaults.js';
import { newAgentClearance } from '../../services/agent/clearance.js';
import { applyPlaceDefault, undoPlaceDefault } from '../../services/agent/place-agent-scopes.js';
import { withinNodeLimit } from '../../services/agent/node-scope-limit.js';
import { approvingPat, patStillLive, endAgentApproval } from '../../services/owner/pat-approvals.js';
import { PAT_GONE } from '../../services/credentials/pat-gone.js';
import { patApprovalHooks } from '../agents/pat-approval-hooks.js';
import { removedNameRefusal } from '../../services/agent/free-name.js';
import { accountsNow } from '../../services/account/late-write.js';
import { AgentLimitError, agentLimitRefusal, storeNewAgent } from '../../services/agent/agent-limit.js';

// The capability name and the wait live with the sequence that uses them
// (services/agent/enrolment-offer.ts). Re-exported here because the migration route imported them
// from this file when this was the only place either existed.
export { ENROL_CAPABILITY, ENROL_INVOKE_TIMEOUT_MS } from '../../services/agent/enrolment-offer.js';

export function registerBasicAgentsRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // ── GET — what the set is, and whether it can be created right now ──
  //
  // agent:read, the word of the fleet list GET /v1/agents, from 4.0.0 (requireRestScope: counted with
  // a Deprecation header before it; ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-
  // mukaan, item 11). Not requireOwnerPrincipal() as the POST below: READING is not the act this
  // feature guards. Which of the owner's agents exist and hold a tunnel is what GET /v1/agents
  // answers under the same word. What an agent must not do is PRESS the button, and that gate is
  // untouched. Reading is what lets a chat say "open this page and press it", which is the whole
  // point of the tool surface over this.
  //
  // Scoped to req.auth.owner throughout, so no principal can read another account's state.
  router.get('/v1/agents/v2/basic-agents', requireAuth(), requireRestScope('agent:read'), async (req, res) => {
    // An app grant is consent to USE this account, and an ecosystem app is a different principal
    // class with its own onboarding. Neither has any business reading how this account's own agents
    // are set up, and refusing them here is what keeps this door narrower than the fleet listing.
    const roles = req.auth!.roles ?? [];
    if (roles.includes('app') || roles.includes('ecosystem')) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'This is for the account holder and their own agents. An app cannot read how your agents are set up.'));
      return;
    }
    // Each agent's `avatar` comes from the service, so aimeat_agent_basics_get answers it too.
    const view = await describeBasicAgents(config, storage, req.auth!.owner);
    res.json(success(config.nodeId, view, [
      { description: 'The owner presses this on their Agents page', method: 'GET', url: '/v1/profile?tab=agents' },
      { description: 'Create the ones that are missing (owner in person)', method: 'POST', url: '/v1/agents/v2/basic-agents' },
    ]));
  });

  // ── POST /request — an agent asks its owner for them ──
  //
  // The half of the chat path that does not create anything. It puts one line on the owner's open
  // items, where they already look, and that line retires itself once they press. `memory:write`
  // because an open item IS a memory record in the owner's namespace, which is the same permission
  // an agent needs to write one directly.
  router.post('/v1/agents/v2/basic-agents/request', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const roles = req.auth!.roles ?? [];
    if (roles.includes('app') || roles.includes('ecosystem')) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
        'This is for the account holder and their own agents. An app cannot ask for agents on your behalf.'));
      return;
    }
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 300) : undefined;
    const out = await requestBasicAgents(config, storage, req.auth!.owner, req.auth!.sub, note);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status));
      return;
    }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.json(success(config.nodeId, data, [
      { description: 'The owner presses this on their Agents page', method: 'GET', url: '/v1/profile?tab=agents' },
    ]));
    emitChange('open-items');
  });

  // ── POST — the button ──
  router.post('/v1/agents/v2/basic-agents', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const owner = req.auth!.owner;
    const account = await accountsNow(storage, `${owner}@${config.nodeId}`);

    // The precondition, before any write. There is nobody to serve these agents, so say that and
    // create nothing.
    const connected = daemonPrincipals(owner);
    if (connected.length === 0) {
      res.status(409).json(error(config.nodeId, 'NO_DAEMON',
        'Your connector is not running, so there is nothing to run these agents. Start it and press this again. Nothing was created.'));
      return;
    }

    // A session on a personal access token presses and stays able to; each agent this press offers
    // records the token, so revoking it ends their credentials and the enrolment refuses them once the
    // token is gone (services/owner/pat-approvals.ts). The person's own sign-in records null.
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
      return;
    }

    await storage.cleanupExpiredAgentEnrolmentGrants();

    const now = new Date().toISOString();
    const existing = await storage.getAgentsByOwner(owner);
    const byName = new Map(existing.map(a => [a.name, a]));

    const created: string[] = [];
    const reused: string[] = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    const toEnrol: string[] = [];

    for (const template of BASIC_AGENTS) {
      const have = byName.get(template.name);
      if (have) {
        if (have.enrolledAt) {
          // Already a working v2 agent. Not an error and not news — the owner pressed a button that
          // is meant to be safe to press twice.
          skipped.push({ name: template.name, reason: 'already_enrolled' });
          continue;
        }
        if (have.identityVersion !== 2) {
          // A v1 agent of the same name. Taking it over would move its credential model under it
          // without the owner asking, so it is left exactly as it is and named in the answer.
          skipped.push({ name: template.name, reason: 'name_taken_by_existing_agent' });
          continue;
        }
        // This press is now the agent's approval: it records who pressed (services/owner/pat-approvals.ts).
        await storage.updateAgent(have.gaii, { approvedByPat: viaPat });
        reused.push(template.name);
        toEnrol.push(template.name);
        continue;
      }

      // Extension hook: pre_agent_registration, as on every agent-creating route (feature-list
      // audit 89). A refused template is named in the answer and the others are still made.
      const hookResult = await executeHooks(config, storage, 'pre_agent_registration',
        { name: template.name, owner, display_name: template.displayName, via: 'basic_agents' });
      if (!hookResult.allowed) {
        skipped.push({ name: template.name, reason: 'refused_by_extension' });
        continue;
      }

      const gaii = buildGAII(template.name, owner, config.nodeId);
      if (await removedNameRefusal({ storage, config }, gaii)) {
        // A removed agent of the name is not all cleared yet: the next press makes this one.
        skipped.push({ name: template.name, reason: 'removed_agent_not_cleared' });
        continue;
      }
      if (await agentLimitRefusal({ storage, config }, { owner, name: template.name })) {
        skipped.push({ name: template.name, reason: 'agent_limit' });
        continue;
      }
      // The owner's press approves the agent, so on a store place it gets the place's default now
      // (services/agent/place-agent-scopes.ts; decision 8b of 2026-11-05).
      const defaultScopes = await applyPlaceDefault(storage, config, gaii, withinNodeLimit(config, template.scopes).scopes);
      const agent: AgentRecord = {
        name: template.name,
        owner,
        gaii,
        displayName: template.displayName,
        description: template.description,
        capabilities: [],
        // No key yet. The agent brings its own at enrolment and it is pinned there; an empty string
        // is the honest value for "nothing pinned", and every v2 door tests `identityVersion === 2`
        // together with a non-empty key before believing anything.
        publicKey: '',
        defaultScopes,
        trustScore: 50,
        morselBalance: 0,
        createdAt: now,
        lastSeen: now,
        mode: template.mode,
        // Whether its tasks start on their own: the template's answer, the owner's to change later.
        taskStart: template.taskStart,
        // `unlisted` too when new agents are listed nowhere (visibility.agent_listed_default, plan V5.8).
        ...agentListingTags(config, template.tags),
        ...newAgentClearance(config),
        runMode: template.runMode,
        identityVersion: 2,
        // The creation ledger: a person pressed a button on their own account.
        registeredBy: owner,
        approvedByPat: viaPat,
      };
      try {
        await storeNewAgent({ storage, config }, account, agent);
      } catch (err) {
        if (!(err instanceof AgentLimitError)) throw err;
        // Another approval took the last place since the question above: the agents already made go on.
        skipped.push({ name: template.name, reason: 'agent_limit' });
        continue;
      }
      fireHook(config, storage, 'post_agent_registration', { gaii, owner, via: 'basic_agents' });
      created.push(template.name);
      toEnrol.push(template.name);
    }

    if (toEnrol.length === 0) {
      res.json(success(config.nodeId, {
        created: [], reused: [], skipped, enrolled: [],
        message: 'Your basic agents are already here.',
      }));
      return;
    }

    // ── Give each of them something to BE, before anything tries to start them ──
    //
    // BEFORE THE OFFER, not after, and that ordering is the feature. crewaimeat's runtime refuses
    // to start an agent with no definition ("an agent with no definition has nothing to be"), so
    // the definition has to be on the node before the daemon attaches the agent and wakes it. Seed
    // then offer means the first start finds it; offer then seed would be a race against the very
    // thing that cannot happen without it.
    //
    // AND IT IS ALL OR NOTHING. An agent that exists with no definition is the state this whole
    // step removes; leaving one behind because the seed failed halfway would recreate it under a
    // different name. A failure here deletes what THIS press created — never a `reused` agent,
    // which the owner already had — and the answer says which ones could not be made.
    const seedCaller: CrewCaller = {
      principal: `${owner}@${config.nodeId}`,
      owner,
      scopes: ['memory:write'],
      roles: ['owner'],
      pipeline: 'rest.basic-agents.seed',
    };
    const seeded: string[] = [];
    const seedFailed: Array<{ name: string; reason: string }> = [];
    for (const name of toEnrol) {
      const template = BASIC_AGENTS.find(t => t.name === name)!;
      const record = (await storage.getAgentsByOwner(owner)).find(a => a.name === name);
      if (!record) { seedFailed.push({ name, reason: 'record_missing' }); continue; }
      const out = await crewSeedAuthored({ storage, config }, seedCaller, record, template.crewDef as unknown as Record<string, unknown>);
      if (out.ok) { seeded.push(name); continue; }
      // A reused agent that already carries a definition is not a failure: the owner has one, and
      // this path never replaces one. Anything else is.
      if (out.code === 'ALREADY_DEFINED') { seeded.push(name); continue; }
      seedFailed.push({ name, reason: out.code });
    }

    if (seedFailed.length > 0) {
      // Roll back only what this press made. A reused agent predates the press and is left alone.
      const rolledBack: string[] = [];
      for (const name of created) {
        try {
          await storage.deleteAgent(buildGAII(name, owner, config.nodeId));
          await undoPlaceDefault(storage, config, buildGAII(name, owner, config.nodeId));
          rolledBack.push(name);
        } catch (err) {
          logger.error('Basic-agents rollback failed; an agent may be left without a definition', {
            event: 'agent_v2.seed_rollback_failed', owner, name, error: String(err),
          });
        }
      }
      // No grant to clean up: it is minted below, after this gate, precisely so a seed failure has
      // nothing to undo but the records this press wrote.
      logger.warn('Basic-agents seed failed; nothing was created', {
        event: 'agent_v2.seed_failed', owner, failed: seedFailed.map(f => f.name).join(','),
      });
      res.status(502).json(error(config.nodeId, 'CREW_SEED_FAILED',
        'These agents could not be given anything to run, so none of them were made. Nothing changed.',
        undefined, { could_not_make: seedFailed, rolled_back: rolledBack, reused_left_alone: reused }));
      emitChange('agents');
      return;
    }

    // The token revoked while the agents were written: what this press made is taken back, as a failed
    // seed takes it back, and a reused agent keeps its record with its approval ended.
    if (viaPat && !await patStillLive(storage, viaPat)) {
      for (const name of created) {
        await storage.deleteAgent(buildGAII(name, owner, config.nodeId));
        await undoPlaceDefault(storage, config, buildGAII(name, owner, config.nodeId));
      }
      for (const name of reused) await endAgentApproval(storage, buildGAII(name, owner, config.nodeId), patApprovalHooks);
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', `${PAT_GONE}. Nothing was made.`));
      emitChange('agents');
      return;
    }

    // Mint the grant and hand it to the daemon over a socket it is already holding.
    // services/agent/enrolment-offer.ts owns that sequence, because the ONE other path that creates
    // an agent (an approved proposal) skipped it entirely and produced records with no keys.
    emitChange('agents');
    const enrolment = await offerEnrolment({ config, storage }, owner, toEnrol.map(name => {
      const template = BASIC_AGENTS.find(t => t.name === name)!;
      return {
        name,
        gaii: buildGAII(name, owner, config.nodeId),
        displayName: template.displayName,
        description: template.description,
        runMode: template.runMode,
        mode: template.mode,
        scopes: template.scopes,
      };
    }), { installId: typeof req.body?.install_id === 'string' ? req.body.install_id : undefined });

    if (!enrolment.ok) {
      // The words this button used stay this button's: it promises working agents from one press,
      // so its refusals say "press again" and name what this press created.
      const pressAgain = enrolment.message.replace(/try again/g, 'press again');
      res.status(enrolment.status).json(error(config.nodeId, enrolment.code, pressAgain,
        undefined, { created, reused, skipped, ...(enrolment.details ?? {}) }));
      return;
    }
    const { enrolled, served_by: target } = enrolment;

    for (const name of created) {
      void recordAccountEvent(storage, {
        ownerGhii: `${owner}@${config.nodeId}`,
        kind: 'agent_connected',
        actorGaii: owner,
        subject: buildGAII(name, owner, config.nodeId),
        link: '/v1/profile?tab=agents',
        data: { name },
      }, config);
    }

    logger.info('Basic agents created and enrolled', { event: 'agent_v2.basic_agents', owner, created: created.length, enrolled: enrolled.length });
    emitChange('agents');
    res.json(success(config.nodeId, {
      created, reused, skipped, enrolled, seeded,
      served_by: target,
    }, [
      { description: 'See them in your agents list', method: 'GET', url: '/v1/agents' },
    ]));
  });
}
