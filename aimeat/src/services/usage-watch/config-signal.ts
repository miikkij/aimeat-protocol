/**
 * @file src/services/usage-watch/config-signal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the usage watch when a settings change touches the watch itself, the refusal log
 *   or the security export: turning one of them off or narrowing it is how monitoring is evaded, and
 *   kind 12 of the brief (B5.12) asks the watch to notice. Called for every live settings change, whoever
 *   made it: a save (services/config/settings-trail.ts), a reset (DELETE /v1/admin/config/:path) and a
 *   value the Consul watch brings (services/config/consul-watch.ts, actor `consul`). It only records;
 *   the change stands. The listed event targets send the same signal themselves
 *   (services/node-admin/event-targets/service.ts).
 *
 *   SWITCHING THE WATCH OFF LEAVES NO FINDING. Off means nothing is recorded (I4), and that holds for
 *   the change that switches it off too. That change is still written where every settings change is:
 *   the operator's log with the old and new value, and the security export's `operator` event.
 * @structure watchConfigChanges(actor, applied) · watchConfigReset(actor, path, running, nothingBelow)
 * @version-history
 *   v1.1.0 — 2026-12-24 — A change of usage_watch.auto_steps, usage_watch.step_policy or
 *     usage_watch.model_assist is signalled, and a reset that takes a monitoring receiver away too
 *     (security review, item 49.3; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { watchSignal } from './watch.js';

interface Applied { path: string; old_value: unknown; new_value: unknown }

const EXPORT_TARGETS = new Set(['security.siem_syslog', 'security.siem_otlp_url', 'security.siem_webhook_url']);
const WATCH_SETTINGS = new Set([
  'usage_watch.rule_settings', 'usage_watch.custom_rules', 'usage_watch.known_sources', 'usage_watch.retention_days',
  'usage_watch.auto_steps', 'usage_watch.step_policy', 'usage_watch.model_assist',
  'security.ip_precision_v4', 'security.ip_precision_v6', 'usage_watch.mode',
]);
const words = (v: unknown) => new Set(String(v ?? '').split(',').map(s => s.trim()).filter(Boolean));

/** What one change means for the watch: off, narrowed, changed, or nothing. */
function codeOf(a: Applied): string | null {
  const empty = (v: unknown) => v === '' || v === null || v === undefined;
  if (a.path === 'security.auth_log_path' && empty(a.new_value) && !empty(a.old_value)) return 'log_off';
  if (EXPORT_TARGETS.has(a.path) && empty(a.new_value) && !empty(a.old_value)) return 'export_off';
  if (a.path === 'security.siem_events') {
    // An empty list sends the default kinds; a named list that drops one of them narrows the export.
    const before = words(a.old_value); const after = words(a.new_value);
    const dropped = after.size > 0 && ['refusal', 'operator', 'incident'].some(k => (before.size === 0 || before.has(k)) && !after.has(k));
    return dropped ? 'export_off' : null;
  }
  if (a.path === 'usage_watch.parts') {
    const before = words(a.old_value); const after = words(a.new_value);
    const all = ['track', 'assess', 'act', 'export'];
    const was = before.size ? before : new Set(all);
    const is = after.size ? after : new Set(all);
    return all.some(p => was.has(p) && !is.has(p)) ? 'disabled' : 'changed';
  }
  if (WATCH_SETTINGS.has(a.path)) return 'changed';
  return null;
}

/**
 * Signal each change that touches the watch, the refusal log or the export. `actorKind: 'node'` says the
 * actor is a source of the node's settings and no account.
 */
export function watchConfigChanges(actor: string, applied: readonly Applied[], actorKind?: 'node'): void {
  for (const a of applied) {
    const code = codeOf(a);
    if (code) watchSignal({ name: 'watch_config', actor, ...(actorKind ? { actorKind } : {}), target: a.path, code, entry: 'config' });
  }
}

/**
 * Signal a reset: the saved value is gone and the setting returns to what lies under it. `nothingBelow`
 * says that no environment, file or Consul value does, so a monitoring receiver in use is taken away.
 */
export function watchConfigReset(actor: string, path: string, running: unknown, nothingBelow: boolean): void {
  const old_value = EXPORT_TARGETS.has(path) && nothingBelow ? running : undefined;
  watchConfigChanges(actor, [{ path, old_value, new_value: undefined }]);
}
