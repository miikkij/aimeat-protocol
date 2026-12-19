/**
 * @file src/services/usage-watch/config-signal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the usage watch when a settings change touches the watch itself, the refusal log
 *   or the security export: turning one of them off or narrowing it is how monitoring is evaded, and
 *   kind 12 of the brief (B5.12) asks the watch to notice. Called by the one function every settings
 *   change goes through (services/config/admin-view.ts changeNodeSettings and the reset beside it).
 *
 *   SWITCHING THE WATCH OFF LEAVES NO FINDING. Off means nothing is recorded (I4), and that holds for
 *   the change that switches it off too. That change is still written where every settings change is:
 *   the operator's log with the old and new value, and the security export's `operator` event.
 * @structure watchConfigChanges(actor, applied)
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { watchSignal } from './watch.js';

interface Applied { path: string; old_value: unknown; new_value: unknown }

const EXPORT_TARGETS = new Set(['security.siem_syslog', 'security.siem_otlp_url', 'security.siem_webhook_url']);
const WATCH_SETTINGS = new Set([
  'usage_watch.rule_settings', 'usage_watch.custom_rules', 'usage_watch.known_sources', 'usage_watch.retention_days',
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

/** Signal each change that touches the watch, the refusal log or the export. */
export function watchConfigChanges(actor: string, applied: readonly Applied[]): void {
  for (const a of applied) {
    const code = codeOf(a);
    if (code) watchSignal({ name: 'watch_config', actor, target: a.path, code, entry: 'config' });
  }
}
