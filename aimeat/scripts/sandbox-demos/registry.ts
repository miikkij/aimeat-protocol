/**
 * @file scripts/sandbox-demos/registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of sandbox demos: what `pnpm sandbox --demo <name>` runs and lists, and what
 *   test/e2e-sandbox-demos.ts runs against the E2E node so a demo cannot go stale. A new demo is a
 *   module beside this one that exports a SandboxDemo, and one line here.
 * @structure SANDBOX_DEMOS · demosNamed()
 * @usage
 *   import { SANDBOX_DEMOS, demosNamed } from './sandbox-demos/registry.js';
 *   demosNamed('all');              // every demo, in order
 *   demosNamed('team-workflows');   // that one; null for a name that is not on the list
 * @version-history
 *   v1.1.0 -- 2026-12-09 -- SANDBOX_ONLY_DEMOS: a demo that needs the sandbox's own model stand-in (game-pipeline)
 *     is run by its name and listed, and is not in `all` nor in the E2E node's run.
 *   v1.0.0 -- 2026-12-05 -- Initial: team-workflows and directory-groups.
 */
import type { SandboxDemo } from './client.js';
import { directoryGroupsDemo } from './directory-groups.js';
import { teamWorkflowsDemo } from './team-workflows.js';
import { gamePipelineDemo } from './game-pipeline.js';

/** Every demo, in the order `--demo all` runs them. */
export const SANDBOX_DEMOS: readonly SandboxDemo[] = [teamWorkflowsDemo, directoryGroupsDemo];

/** Demos that need the sandbox's completion stand-in (scripts/lib/fake-mail-server.ts), which the E2E node lacks: by name only. */
export const SANDBOX_ONLY_DEMOS: readonly SandboxDemo[] = [gamePipelineDemo];

/** The demos a `--demo` argument names: `all`, or one name. Null when the name is not on the list. */
export function demosNamed(name: string): SandboxDemo[] | null {
    if (name === 'all') return [...SANDBOX_DEMOS];
    const one = SANDBOX_DEMOS.find(d => d.name === name) ?? SANDBOX_ONLY_DEMOS.find(d => d.name === name);
    return one ? [one] : null;
}
