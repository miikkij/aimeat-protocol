/**
 * @file crew-def-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Zod validation for the DECLARATIVE crew-def documents an app manifest may carry
 *   under `cortex.agents` (Agent-Bundled Apps, Slice 1). A crew-def is the crewaimeat crew_def
 *   JSON shape (agents/tasks/tool-names/llm-profile/skills) — DATA, never code. The node only
 *   VALIDATES it at app publish and routes a pointer (app_id) to the owner's own fleet; execution
 *   and tool/skill allow-listing are the fleet's job (crewaimeat forge_catalog). Shared contract:
 *   crewaimeat Internal workspace, plan doc "Agent-Bundled Apps — self-hosted (own-fleet)".
 * @structure
 *   - CrewDefSchema / CortexAgentsSchema — the document + the manifest carrier array
 *   - validateCortexAgents() — publish-gate helper returning readable errors (fail-loud)
 *   - slugifyAppId() / deployedAgentName() — the shared deployed-name derivation
 * @usage
 *   const check = validateCortexAgents(req.body.cortex?.agents);
 *   if (!check.ok) return res.status(400).json(error(..., check.errors.join('; ')));
 * @version-history
 *   2026-12-26 — ownProposedAgentName(): the name when another app's agent has the cut name.
 *   v1.2.0 — 2026-11-11 — `scopes` and `description` beside agent_name are validated (they passed
 *     through unchecked), proposedAgentName() is the name an approved proposal gives the agent, and
 *     crewDefHash() identifies one definition so a later version of the app can be told apart.
 *   v1.1.1 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.1.0 — 2026-09-20 — A tool id may carry ONE ':' so a decision rule can be named
 *     (`decide:<rule>`). The charset refused it, and that form is what the Crew tab offers.
 *   v1.0.0 — 2026-07-16 — Initial creation (Agent-Bundled Apps Slice 1, node side)
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { INPUT_LIMITS } from './input-limits.js';
import { trimEndOf, trimOf } from '../utils/trim-end.js';

/**
 * One crew member. `tools`/`skills` are NAMES resolved fleet-side against the vetted
 * forge_catalog / local skills dir — the node validates only shape + a safe charset.
 *
 * THE COLON IS A SELECTOR, and exactly one of them is allowed. A few tools take a parameter
 * rather than being one fixed thing: `decide` is every decision rule this agent may run, and
 * `decide:sort-a-message` is one of them. Both are rows in the Crew tab's picker and both are
 * documented in the node's own `aimeat-decide` skill, but the charset here admitted only the
 * first — so a crew-def that reached this schema through an app manifest was refused for using
 * the syntax the node told it to use. The part after the colon is a rule id, whose own charset
 * (RULE_ID_RE, services/decide/internal/rule-validate.ts) is a subset of what is allowed here; the
 * FLEET still resolves the name, and this remains a shape-and-charset check only.
 */
const CrewAgentSchema = z.object({
  role: z.string().min(1).max(256),
  goal: z.string().min(1).max(4000),
  backstory: z.string().max(8000).optional().default(''),
  tools: z.array(z.string().max(INPUT_LIMITS.id).regex(/^[a-z0-9_-]{1,64}(:[a-z0-9_-]{1,64})?$/,
    "tool names are lowercase alphanumeric with _ or -, optionally with one ':' and a selector (for example decide:sort-a-message)")).max(16).optional(),
  skills: z.array(z.string().min(1).max(128)).max(20).optional(),
  allow_delegation: z.boolean().optional(),
});

/** One crew task. `agent` references a CrewAgentSchema role; `context` references earlier task ids. */
const CrewTaskSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  description: z.string().min(1).max(10_000),
  expected_output: z.string().min(1).max(4000),
  agent: z.string().min(1).max(256),
  context: z.array(z.string().min(1).max(128)).max(20).optional(),
  async: z.boolean().optional(),
});

/**
 * A self-contained declarative crew-def (crewaimeat crew_def.py shape). Unknown top-level
 * keys are passed through so crewaimeat can extend the schema without breaking older nodes;
 * every KNOWN field is validated strictly. `agent_name` is capped at 32 chars so the fleet's
 * deployed name (`<agent_name>-<slug(app_id)>`, ≤64) still fits the node's agent-name limit.
 */
export const CrewDefSchema = z.object({
  agent_name: z.string().max(INPUT_LIMITS.id).regex(/^[a-z0-9][a-z0-9-]{2,31}$/,
    'agent_name must be 3-32 lowercase alphanumeric characters with hyphens'),
  // What the agent is for, in one or two sentences. The owner reads it on the proposal.
  description: z.string().max(2000).optional(),
  // The permissions the agent's job needs. A proposal asks the owner for these, capped by what the
  // proposer may grant; `*` and the exact-grant scopes are left out (services/app/agent-propose.ts).
  scopes: z.array(z.string().min(1).max(64)).max(40).optional(),
  readme_md: z.string().max(20000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  llm_profile: z.string().min(1).max(64).optional(),
  tags: z.array(z.string().min(1).max(64)).max(20).optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  offers: z.array(z.unknown()).max(20).optional(),
  skills: z.array(z.string().min(1).max(128)).max(20).optional(),
  agents: z.array(CrewAgentSchema).min(1).max(10),
  tasks: z.array(CrewTaskSchema).min(1).max(20),
  process: z.enum(['sequential', 'hierarchical']).optional(),
  signals: z.record(z.string(), z.unknown()).optional(),
}).passthrough().superRefine((doc, ctx) => {
  // At least one task must inject the runtime prompt, or the deployed agent drifts
  // (contract §1: build_domain MUST inject ctx.prompt).
  if (!doc.tasks.some(t => t.description.includes('{{ctx.prompt}}'))) {
    ctx.addIssue({
      code: 'custom',
      path: ['tasks'],
      message: 'at least one task description must inject {{ctx.prompt}}',
    });
  }
  // Referential integrity: every task.agent names a declared agent role; every
  // context entry references an EARLIER task's id (a DAG, no forward/unknown refs).
  const roles = new Set(doc.agents.map(a => a.role));
  const seenTaskIds = new Set<string>();
  doc.tasks.forEach((t, i) => {
    if (!roles.has(t.agent)) {
      ctx.addIssue({
        code: 'custom',
        path: ['tasks', i, 'agent'],
        message: `task references unknown agent role "${t.agent}"`,
      });
    }
    for (const ref of t.context ?? []) {
      if (!seenTaskIds.has(ref)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tasks', i, 'context'],
          message: `context references "${ref}" which is not the id of an earlier task`,
        });
      }
    }
    if (t.id) seenTaskIds.add(t.id);
  });
});

export type CrewDef = z.infer<typeof CrewDefSchema>;

/** The manifest carrier: `cortex.agents` is a list of crew-defs with unique agent_names. */
export const CortexAgentsSchema = z.array(CrewDefSchema).max(5).superRefine((agents, ctx) => {
  const seen = new Set<string>();
  agents.forEach((a, i) => {
    if (seen.has(a.agent_name)) {
      ctx.addIssue({
        code: 'custom',
        path: [i, 'agent_name'],
        message: `duplicate agent_name "${a.agent_name}"`,
      });
    }
    seen.add(a.agent_name);
  });
});

/**
 * Publish-gate validation. Returns the parsed crew-defs on success, or every problem as a
 * readable `path: message` list on failure — the publish route surfaces these verbatim so a
 * malformed agents[] never reaches a fleet (fail-loud, contract §5).
 */
export function validateCortexAgents(agents: unknown):
  { ok: true; agents: CrewDef[] } | { ok: false; errors: string[] } {
  const parsed = CortexAgentsSchema.safeParse(agents);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(i => `cortex.agents${i.path.length ? '.' + i.path.join('.') : ''}: ${i.message}`),
    };
  }
  return { ok: true, agents: parsed.data };
}

/**
 * The shared slug rule (contract §3.4): lowercase, every run of chars outside [a-z0-9]
 * collapses to a single '-', trimmed. Both node and fleet derive the SAME deployed name
 * from it — change only in lockstep with crewaimeat's app_deploy.
 */
export function slugifyAppId(appId: string): string {
  return trimOf(appId.toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-');
}

/**
 * The fleet's deployed-agent name for a crew-def deployed from an app:
 * `<agent_name>-<slug(app_id)>`, truncated to the node's 64-char agent-name cap
 * (trailing hyphens trimmed after the cut).
 */
export function deployedAgentName(agentName: string, appId: string): string {
  return trimEndOf(`${agentName}-${slugifyAppId(appId)}`.slice(0, 64), '-');
}

/**
 * The name an agent gets when its owner approves it as a proposal: the deployed name, cut to the 40
 * characters a proposal allows. It differs from deployedAgentName() whenever that one is longer
 * than 40, so a reader that looks for an agent by name asks for both.
 */
export function proposedAgentName(agentName: string, appId: string): string {
  return trimEndOf(deployedAgentName(agentName, appId).slice(0, 40), '-');
}

/**
 * The name for a bundled agent whose proposed name an agent of ANOTHER app has: the cut at 40
 * characters can give two apps one name. The end is a hash of the app's id, so it is the same each time.
 */
export function ownProposedAgentName(name: string, appId: string): string {
  return `${trimEndOf(name.slice(0, 31), '-')}-${createHash('sha256').update(appId).digest('hex').slice(0, 8)}`;
}

/** JSON with every object's keys in order, so two equal definitions give the same text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().filter(k => obj[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * A short identifier of one crew-def as the app's manifest holds it. An agent made from the
 * definition records it, and a different value later means the app now declares another version.
 */
export function crewDefHash(def: unknown): string {
  return createHash('sha256').update(stableJson(def)).digest('hex').slice(0, 16);
}
