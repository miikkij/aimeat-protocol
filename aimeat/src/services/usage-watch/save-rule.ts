/**
 * @file src/services/usage-watch/save-rule.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Save one rule of the operator's own to usage_watch.custom_rules, for the route and the MCP
 *   tool that import a rule. The list is read in the turn that saves it (services/config/apply.ts), so two
 *   rules saved at the same time are both kept. A rule with the same id is replaced.
 * @structure saveCustomRule(deps, caller, rule)
 * @usage const r = await saveCustomRule({ config, storage, provenance }, req.auth!, out.rule);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the route and the tool had a copy each, which read the list before the
 *     turn and answered a refused rule without its reason (security review portion 50, C4).
 */
import { changeNodeSettings, type ConfigViewDeps } from '../config/admin-view.js';
import type { SwitchCaller } from '../classification-run/switch.js';

const PATH = 'usage_watch.custom_rules';

export async function saveCustomRule(
  deps: ConfigViewDeps, caller: SwitchCaller, rule: { id: string },
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }> {
  const withRule = (): unknown[] => {
    const current = Array.isArray(deps.config.usageWatchCustomRules) ? deps.config.usageWatchCustomRules : [];
    return [...current.filter((r) => (r as { id?: unknown } | null)?.id !== rule.id), rule];
  };
  const r = await changeNodeSettings(deps, caller, [{ path: PATH, value: withRule }]);
  if (!r.ok) {
    const reasons = (r.details as { errors?: Array<{ reason?: string }> } | undefined)?.errors;
    return { ...r, message: reasons?.[0]?.reason ?? r.message };
  }
  return { ok: true };
}
