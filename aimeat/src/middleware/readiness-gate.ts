/**
 * @file readiness-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Middleware that checks agent readiness level before allowing operations.
 *   Readiness levels (basic/standard/full/expert) determine what the agent can do.
 *   Owners always bypass readiness gates. Onboarding is optional and only adds: an agent that
 *   never onboarded, one still onboarding, and one whose onboarding ended at "basic" (the level
 *   every agent starts at) all pass. A completed level above "basic" that is below the requirement,
 *   and the owner's active override below it, are refused.
 * @structure
 *   - readinessRefusal(storage, agentGaii, minLevel) -- the rule, for a surface without a request
 *   - requireReadiness(minLevel, config, storage) -- middleware factory over the same rule
 * @version-history
 *   v1.0.0 -- 2026-05-24 -- Initial creation for Governance Phase C
 *   v1.1.0 -- 2026-12-15 -- An agent whose onboarding ended at "basic" passes as an agent that never
 *     onboarded does; the middleware asks readinessRefusal, so the REST routes and the MCP task
 *     tools answer from one rule (finding F-f4bd769af8, the developer's decision of 2026-12-15).
 */

import type { Request, Response, NextFunction } from 'express';
import type { Storage } from '../storage/interface.js';
import type { AimeatConfig } from '../config.js';
import { error } from './envelope.js';

const LEVEL_ORDER = ['basic', 'standard', 'full', 'expert'] as const;
type ReadinessLevel = typeof LEVEL_ORDER[number];

/** The level every agent starts at. Ending onboarding here takes nothing away. */
const STARTING_LEVEL: ReadinessLevel = 'basic';

function levelIndex(level: string): number {
  const idx = LEVEL_ORDER.indexOf(level as ReadinessLevel);
  return idx >= 0 ? idx : 0;
}

/**
 * The same rule without an Express request, so a surface that has none can apply it.
 *
 * The MCP task tools had no readiness gate at all: an agent below the standard bar was refused by
 * POST /v1/agent-tasks/:id/events and wrote the same events freely through aimeat_task_event. The
 * gate was middleware, and middleware does not reach the MCP code path — which is what
 * aimeat/no-express-in-service exists to stop.
 *
 * Returns a refusal message, or null when the agent may proceed. A non-agent principal, an agent
 * with no onboarding record, one still onboarding, and one whose completed onboarding left it at the
 * starting level "basic" all pass. The owner's active override decides first, as before: at or above
 * the requirement it passes, below it it refuses, because that is the owner's own judgement.
 */
export async function readinessRefusal(
  storage: Storage,
  agentGaii: string,
  minLevel: ReadinessLevel,
): Promise<string | null> {
  const onboarding = await storage.getOnboarding(agentGaii);
  if (!onboarding || onboarding.status !== 'completed') return null;

  if (onboarding.readinessOverride) {
    const now = new Date().toISOString();
    if (onboarding.readinessOverride.expiresAt > now) {
      const level = onboarding.readinessOverride.level;
      return levelIndex(level) >= levelIndex(minLevel)
        ? null
        : `Agent readiness level '${minLevel}' required, current level is '${level}'.`;
    }
  }

  const effectiveLevel = onboarding.readinessLevel ?? STARTING_LEVEL;
  // Onboarding only adds: ending it at the starting level leaves the agent where an agent that never
  // onboarded is (F-f4bd769af8).
  if (effectiveLevel === STARTING_LEVEL) return null;
  return levelIndex(effectiveLevel) < levelIndex(minLevel)
    ? `Agent readiness level '${minLevel}' required, current level is '${effectiveLevel}'.`
    : null;
}

export function requireReadiness(
  minLevel: ReadinessLevel,
  config: AimeatConfig,
  storage: Storage,
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const isAgent = req.auth?.roles.includes('agent') ?? false;
    if (!isAgent) {
      next();
      return;
    }

    const refusal = await readinessRefusal(storage, req.auth!.sub, minLevel);
    if (refusal) {
      res.status(403).json(error(config.nodeId, 'READINESS_INSUFFICIENT', refusal));
      return;
    }

    next();
  };
}
