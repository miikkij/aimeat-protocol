/**
 * @file src/services/ecosystem/automation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ecosystem-app automation-recipe trigger (feature B4). Observed at the memory-write
 *   site (the same hook as the ecosystem event plane): when a memory key is written for an owner, this
 *   checks the owner's ENABLED automation recipes and, for every recipe whose `trigger.keyGlob` matches
 *   the written key, materialises an agent task for each configured agent so the owner's agents reason
 *   over the freshly published data. It reuses the Scheduler's materialiseAgentTask() wake fan-out — it
 *   does NOT invent a parallel task type. B5 (organism routing) is now enforced: the recipe's organism
 *   is resolved (id or name) to one the owner controls, the triggered agent is attached to it (the same
 *   `agentGaiis` grant the owner makes by hand via POST /organisms/:id/agents) so it passes the workspace
 *   gate, and the task is stamped with the recipe provenance + organism + email/approval toggles so the
 *   completion hook (B6, in agent-tasks.ts) can email the owner. B7 (approval) is still deferred.
 *
 *   Best-effort + fully isolated: a recipe/agent failure is logged and never propagates, so a recipe
 *   problem can never break a memory write.
 * @structure
 *   - runAutomationRecipesForWrite(storage, config, namespace, key, writtenBy) — the entry point hooked into PUT memory
 *   - RECIPE_TASKS_PER_HOUR — the most tasks one recipe starts in an hour
 *   - resolveAndGrantOrganism(...) — B5: resolve the organism + attach the agent for report routing
 *   - matchesKeyGlob(glob, key) — the tiny prefix/`*` matcher (reuses the workflow globToRegExp)
 * @usage import { runAutomationRecipesForWrite } from './automation.js';
 * @version-history
 *   2026-12-29 — No recipe starts for a read-only or deactivated account.
 *   2026-12-25 — A recipe's agent goes on the list as it is stored at the write (putAgentOnList), so a list
 *     changed meanwhile keeps its change (security review portion 58, coherence C3).
 *   2026-12-25 — A recipe's agent is listed only while its account stands (security review portion 58, C1).
 *   2026-12-25 — A recipe starts at most RECIPE_TASKS_PER_HOUR tasks an hour, none on what its own run
 *     wrote (into the owner's space included), and the task names the writer (security review portion 54,
 *     F-d31214f42f).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   2026-09-28 — An organism that admits only listed agents is not auto-attached to; the owner lists the agent.
 *   v1.0.0 — 2026-06-15 — Created for ecosystem-app automation recipes (feature B4): data-published →
 *     materialise an agent task per configured agent.
 *   v1.1.0 — 2026-06-15 — B5 organism routing: resolve the recipe organism, grant the agent access,
 *     and stamp the task with recipe provenance + organism + email/approval (consumed by B6).
 *   v1.1.1 — 2026-09-26 — The writer's account comes from localAccountOf, so a write by a visitor from
 *     another node fires no recipe of the local namesake (secaudit 2026-09, F-1).
 */
import type { Storage, OrganismRecord, EcoAutomationRecipe } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { globToRegExp } from '../workflow/signal-eval.js';
import { nodeContext } from '../node/context.js';
import { localAccountOf, buildGAII, parseGEAI } from '../../utils/gaii.js';
import { accountsNow } from '../account/late-write.js';
import { pausedAccountSkip } from '../account/paused.js';
import { logger } from '../../utils/logger.js';
import { windowCounter } from '../ephemeral-claims.js';
import { notify } from '../notify.js';
import { agentAccessOf } from '../place/agent-access.js';
import { putAgentOnList } from '../organism-agents/attach.js';

/** A recipe's keyGlob matches a written key using the same glob grammar the event plane uses. */
export function matchesKeyGlob(glob: string, key: string): boolean {
  if (!glob) return false;
  try {
    return globToRegExp(glob).test(key);
  } catch (err) {
    logger.warn('ecosystem-automation: suppressed failure, continuing', { error: String(err) });
    return false;
  }
}

/**
 * B5 — resolve the recipe's `organism` (an id or a name) to one the owner can write to, and ensure
 * the triggered agent is attached so it passes the organism's workspace membership gate in its own
 * right (the same `agentGaiis` grant the owner makes manually via POST /organisms/:id/agents).
 *
 * Resolution: try the value as an organism id first; else match by name among the organisms the
 * owner created or is an active member of. The owner must be creator/admin/member (we only attach an
 * agent the owner already controls to an organism the owner already belongs to — no privilege jump).
 *
 * Best-effort: any failure is logged and returns the resolved record (or null) without throwing —
 * the organism is still passed to the agent in its task, and a contract-driven agent can write via
 * the owner's credentials even if the auto-attach didn't happen.
 */
async function resolveAndGrantOrganism(
  storage: Storage,
  ownerGhii: string,
  ownerName: string,
  organismRef: string,
  agentGaii: string,
): Promise<OrganismRecord | null> {
  try {
    const accounts = await accountsNow(storage, null, [agentGaii]);
    // Organism membership/creator is keyed by the bare owner name (per CLAUDE.md), but historic
    // records may store the full GHII — accept either form when checking control.
    const ownerForms = new Set([ownerName, ownerGhii]);
    let org = await storage.getOrganism(organismRef);
    if (!org) {
      // Fall back to a name lookup among the owner's own organisms (created or member of).
      const mine = await storage.listOrganisms({ member: ownerName, perPage: 200 }).catch(() => [] as OrganismRecord[]);
      org = mine.find(o => o.name === organismRef || o.id === organismRef) ?? null;
    }
    if (!org) {
      logger.warn('automation recipe organism not found — passing the ref to the agent anyway', { organismRef, owner: ownerName });
      return null;
    }
    // The owner must control this organism before we attach their agent to it.
    const controls = async (of: OrganismRecord): Promise<boolean> => {
      if (ownerForms.has(of.creatorGhii) || of.admins.some(a => ownerForms.has(a)) || of.members.some(m => ownerForms.has(m))) return true;
      for (const form of ownerForms) {
        const membership = await storage.getMembership(of.id, form).catch(err => { logger.warn('resolveAndGrantOrganism: continuing after a suppressed failure', { error: String(err) }); return null; });
        if (membership && membership.status === 'active') return true;
      }
      return false;
    };
    if (!(await controls(org))) {
      logger.warn('automation recipe organism not owned/joined by the recipe owner — not attaching the agent', { organism: org.id, owner: ownerName });
      return org;
    }
    // Where the organism admits only listed agents, the list is a grant only a person makes, in the
    // Agents section; an automation recipe does not add to it. The task still names the organism, and
    // the agent's writes there are refused until the owner lists it.
    if (!org.agentGaiis.includes(agentGaii) && agentAccessOf(org) === 'listed') {
      logger.warn('automation recipe organism admits only listed agents — not attaching the agent', { organism: org.id, agentGaii });
      return org;
    }
    if (!org.agentGaiis.includes(agentGaii)) {
      const { id } = org;
      const listed = await putAgentOnList(storage, accounts, {
        organismId: id, agentGaii,
        mayStay: async () => { const now = await storage.getOrganism(id); return !!now && controls(now); },
      });
      if (listed) logger.info('automation recipe attached agent to organism for report routing', { organism: id, agentGaii });
      else logger.warn('automation recipe owner left the organism meanwhile — not attaching the agent', { organism: id, owner: ownerName });
    }
    return org;
  } catch (err) {
    logger.error('automation recipe organism resolution/grant failed', { organismRef, owner: ownerName, error: String(err) });
    return null;
  }
}

/**
 * The most agent tasks one recipe starts in an hour. Each task is a paid run of an agent, and a write by
 * any program that may write the trigger's keys starts one, so the number has to have an end. An app that
 * publishes a few keys a day is far below it; an agent that gets more than this is hours behind.
 */
export const RECIPE_TASKS_PER_HOUR = 200;
const HOUR_MS = 60 * 60 * 1000;
const recipeTasks = windowCounter('eco-recipe-tasks');

/**
 * Take one of the recipe's tasks for this hour. False when they are used up; the first refusal of the
 * hour tells the owner. The data that came is saved either way.
 */
async function takeRecipeTask(storage: Storage, ownerGhii: string, recipe: EcoAutomationRecipe): Promise<boolean> {
  const { count } = await recipeTasks.bump(`${recipe.owner}|${recipe.app}`, { windowMs: HOUR_MS });
  if (count <= RECIPE_TASKS_PER_HOUR) return true;
  if (count === RECIPE_TASKS_PER_HOUR + 1) {
    logger.warn('automation recipe reached its number of tasks for this hour', { owner: recipe.owner, app: recipe.app, max: RECIPE_TASKS_PER_HOUR });
    await notify(storage, ownerGhii, {
      type: 'eco_recipe_paused',
      title: `The automation of ${recipe.app} started ${RECIPE_TASKS_PER_HOUR} agent tasks in an hour and waits now`,
      body: `New data that fits the automation of ${recipe.app} is saved, and it starts no agent until the hour has passed. If you did not expect this much data, look at the automation on the Outside apps page and at the program that writes the data.`,
      link: '/v1/profile?tab=ecosystem',
      i18n: { key: 'eco_recipe_paused', vars: { app: recipe.app, max: RECIPE_TASKS_PER_HOUR } },
    });
  }
  return false;
}

/** Whether the writer is an agent of this recipe that has a task of the recipe open: its own run wrote the key. */
async function writtenByOwnRun(storage: Storage, recipe: EcoAutomationRecipe, writer: string, agentsByName: Map<string, string>): Promise<boolean> {
  if (!(recipe.agents ?? []).some(name => agentsByName.get(name) === writer)) return false;
  for (const status of ['active', 'queued']) {
    const { tasks } = await storage.listAgentTasks(writer, { status, perPage: 500 });
    if (tasks.some(t => t.automation?.recipeId === recipe.id)) return true;
  }
  return false;
}

/** The task's first sentences: where the data came from. Only the app's own write is said to be the app's. */
function whatWasWritten(app: string, writer: string, ownerGhii: string, key: string): string {
  if (parseGEAI(writer)?.app === app) {
    return `The connected app "${app}" just published fresh data at memory key \`${key}\` (owner ${ownerGhii}).`;
  }
  return `${writer === ownerGhii ? 'Your owner' : `\`${writer}\``} just wrote data at memory key \`${key}\` (owner ${ownerGhii}), ` +
    `which starts the automation of the connected app "${app}". The data is from that writer, not from the app.`;
}

/**
 * Observe a successful memory write and fire any matching automation recipes for the writer's owner.
 * `namespace` is where the key landed, `writtenBy` who wrote it (an agent may write into its owner's
 * space); without it the namespace stands for the writer.
 *
 * ANY WRITER STARTS A RECIPE, by its key: the owner, or an agent that brings the app's data, may be the
 * one who writes it. The task names the writer, so the agent does not take another program's data for
 * the app's.
 *
 * WHAT STOPS IT. The writer is never woken by its own write; what an agent of the recipe writes while
 * the recipe's task is open wakes nobody (writtenByOwnRun); and RECIPE_TASKS_PER_HOUR bounds the rest,
 * loops through another recipe included. Recipes are owner-scoped, so no other owner's write matches.
 * All work is best-effort.
 */
export async function runAutomationRecipesForWrite(
  storage: Storage,
  config: AimeatConfig,
  namespace: string,
  key: string,
  writtenBy?: string,
): Promise<void> {
  const writerIdentity = writtenBy ?? namespace;
  // The account on this node the key landed in. A writer from another node has none here, so its write
  // fires no recipe of the local account that shares its name.
  const owner = namespace.includes('@') ? localAccountOf(namespace) : null;
  if (!owner) return;

  let recipes;
  try {
    recipes = await storage.listAutomationRecipesByOwner(owner);
  } catch (err) {
    logger.error('automation recipe lookup failed', { owner, key, error: String(err) });
    return;
  }
  if (!recipes.length) return;

  const matching = recipes.filter(r => r.enabled && r.trigger?.kind === 'data-published' && matchesKeyGlob(r.trigger.keyGlob, key));
  if (!matching.length || await pausedAccountSkip(storage, owner)) return;

  const scheduler = nodeContext().scheduler;
  if (!scheduler) {
    logger.warn('automation recipe matched but scheduler unavailable — cannot wake agents', { owner, key });
    return;
  }

  const ownerGhii = `${owner}@${config.nodeId}`;
  // Resolve the owner's agents once (name → GAII), so an unknown agent name is skipped, not a crash.
  let agentsByName: Map<string, string>;
  try {
    const agents = await storage.getAgentsByOwner(owner);
    agentsByName = new Map(agents.map(a => [a.name, a.gaii]));
  } catch (err) {
    logger.error('automation recipe agent lookup failed', { owner, key, error: String(err) });
    return;
  }

  for (const recipe of matching) {
    try {
      if (await writtenByOwnRun(storage, recipe, writerIdentity, agentsByName)) continue;
    } catch (err) {
      logger.error('automation recipe: the writer\'s tasks could not be read, so no task starts', { owner, recipe: recipe.id, key, error: String(err) });
      continue;
    }
    for (const agentName of recipe.agents ?? []) {
      try {
        const agentGaii = agentsByName.get(agentName) ?? buildGAII(agentName, owner, config.nodeId);
        // Skip unknown agents (not one of the owner's) and self-writes (loop guard).
        if (!agentsByName.has(agentName)) {
          logger.warn('automation recipe names an unknown agent — skipping', { owner, recipe: recipe.id, agentName });
          continue;
        }
        if (agentGaii === writerIdentity) continue;
        if (!await takeRecipeTask(storage, ownerGhii, recipe)) break;

        // B5 — organism routing: resolve the recipe's organism and ensure the agent can write
        // its report there. We pass the organism through to the task regardless of whether the
        // auto-attach succeeded (the agent's workspace contract performs the actual write).
        let organismRef: string | null = recipe.organism ?? null;
        if (organismRef) {
          const org = await resolveAndGrantOrganism(storage, ownerGhii, owner, organismRef, agentGaii);
          if (org) organismRef = org.id; // prefer the canonical id once resolved
        }

        const organismHint = organismRef
          ? ` Write your report and any \`support-advisory@1\` records into the "${organismRef}" organism ` +
            `(use the workspace your contract assigns). You have been granted access to it.`
          : '';
        const description =
          `${whatWasWritten(recipe.app, writerIdentity, ownerGhii, key)} Read it and produce your analysis/advisories.${organismHint}`;

        const scope = [
          { name: 'recipe', value: recipe.id, type: 'text' as const, description: `Automation recipe for ${recipe.app}` },
          { name: 'source_key', value: key, type: 'memory_key' as const },
          ...(organismRef ? [{ name: 'organism', value: organismRef, type: 'text' as const, description: 'Where to write the report' }] : []),
        ];

        await scheduler.materialiseAgentTask({
          owner: ownerGhii,
          agentGaii,
          agentName,
          parentRef: recipe.id,
          title: `Process ${recipe.app} data: ${key}`,
          description,
          scope,
          resources: { memoryKeys: [key] },
          automation: {
            recipeId: recipe.id,
            app: recipe.app,
            organism: organismRef,
            email: !!recipe.email,
            requireApproval: !!recipe.requireApproval,
          },
        });
        logger.info('automation recipe materialised agent task', { owner, recipe: recipe.id, agentName, key });
      } catch (err) {
        // Never let one agent/recipe failure break the write or the other agents.
        logger.error('automation recipe task materialisation failed', { owner, recipe: recipe.id, agentName, key, error: String(err) });
      }
    }
  }
}
