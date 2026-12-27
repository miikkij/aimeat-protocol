/**
 * @file src/services/app-record/tools-readable.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which tools of an app an account may read the description of, for the skill check
 *   (services/skill/tool-fields.ts). The rule is tools-manifest-reach.ts toolsReadableBy, which hands
 *   itself over here when it loads: it asks who may develop an app, and that reads organisms and
 *   workspaces, whose writes read the skills. An import from the skill check would close a run-time
 *   import cycle (check:import-cycles).
 *
 *   WITH NO RULE HANDED OVER, an account reads its own app's tools and no other's.
 * @structure setToolsReadable(fn) · toolsReadableByAccount(storage, config, app, tools, account)
 * @usage const shown = await toolsReadableByAccount(storage, config, { ownerName, filename }, tools, 'alice');
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (Jouni, 2026-12-27).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';

type Named = { name?: unknown };
type Rule = (
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, app: { ownerName: string; filename: string }, tools: Named[], account: string | null,
) => Promise<Named[]>;

// process-local: nothing breaks with a second process; every process hands the same function over as it loads.
let rule: Rule | null = null;

/** Called once by tools-manifest-reach.ts, as it loads. */
export function setToolsReadable(fn: Rule): void { rule = fn; }

/** The tools of the app that `account` (an account name of this node, or null for nobody) may read the description of. */
export async function toolsReadableByAccount<T extends Named>(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, app: { ownerName: string; filename: string }, tools: T[], account: string | null,
): Promise<T[]> {
  if (account === app.ownerName) return tools;
  return rule ? await rule(storage, config, app, tools, account) as T[] : [];
}
