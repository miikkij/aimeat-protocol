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
 *   v1.0.0 -- 2026-12-05 -- Initial: team-workflows and directory-groups.
 */
import type { SandboxDemo } from './client.js';
import { directoryGroupsDemo } from './directory-groups.js';
import { teamWorkflowsDemo } from './team-workflows.js';

/** Every demo, in the order `--demo all` runs them. */
export const SANDBOX_DEMOS: readonly SandboxDemo[] = [teamWorkflowsDemo, directoryGroupsDemo];

/** The demos a `--demo` argument names: `all`, or one name. Null when the name is not on the list. */
export function demosNamed(name: string): SandboxDemo[] | null {
    if (name === 'all') return [...SANDBOX_DEMOS];
    const one = SANDBOX_DEMOS.find(d => d.name === name);
    return one ? [one] : null;
}
