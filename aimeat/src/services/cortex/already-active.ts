/**
 * @file src/services/cortex/already-active.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer to activating a cortex that is already active, shared by POST
 *   /v1/cortex/:name/activate and the MCP tool aimeat_cortex_activate. Activation is idempotent and
 *   loads no code, and builders activated an active cortex expecting their new code to run (curated
 *   appdev pitfall cortex-register-reactivate). The answer keeps its message and adds that no new
 *   code was loaded and how new code is shipped.
 * @structure alreadyActiveAnswer(name, activatedAt)
 * @usage res.json(success(config.nodeId, alreadyActiveAnswer(extension.name, activatedAt)));
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, G2).
 */

const PITFALL = 'cortex-register-reactivate';

/** The already-active answer: the earlier fields unchanged, plus code_loaded, next, pitfall and url. */
export function alreadyActiveAnswer(name: string, activatedAt: string | undefined): {
  name: string; status: 'active'; activated_at: string | undefined; message: string;
  code_loaded: false; next: string; pitfall: string; url: string;
} {
  return {
    name,
    status: 'active',
    activated_at: activatedAt,
    message: 'Extension is already active',
    code_loaded: false,
    next: `No new code was loaded: activating an active cortex does nothing, and deactivate then activate brings no new code either. `
      + `Ship new code with PUT /v1/cortex/${encodeURIComponent(name)} (over MCP, aimeat_cortex_install with update: true), which `
      + 'replaces the cortex in place and runs its init again.',
    pitfall: PITFALL,
    url: `/v1/appdev/pitfalls/${PITFALL}`,
  };
}
