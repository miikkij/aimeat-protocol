/**
 * @file src/services/usage-watch/internal/export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's findings out through the node's one security export (F1): a new
 *   finding, and an operator's correction, confirmation or dismissal of one, become a `finding`
 *   event of services/siem/siem-export.ts, in whatever shape and on whatever transport the
 *   operator chose there. Only while the watch's part `export` runs (A2).
 *
 *   What goes out are names, codes, counts and ids: the rule, its title, class and severity, the
 *   mode, the caller, the account, the source as the node keeps it (already shortened to the
 *   configured precision), the plain reason with its numbers, and the MITRE ATT&CK, ATLAS and OWASP
 *   LLM ids (F3). Never an evidence line: the finding's id is how a SOC asks for it.
 *
 *   A transport that stops delivering is itself recorded (H2): onSiemFailure becomes the signal
 *   `watch_config` with the code `export_failed`, which the rule uw-export-broken turns into a finding.
 * @structure findingFields · exportFinding · watchExportFailures
 * @version-history
 *   2026-12-24 — export_failed is signalled as an act of the node itself (security review, item 49.3).
 *   2026-12-23 — A finding stored without tags goes out without them (security review portion 49, F-542494f5c9).
 *   2026-12-23 — export_failed names the target with its scheme, host and port, and leaves out the path
 *     and query of its address (security review portion 45).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 4).
 */
import type { AimeatConfig } from '../../../config-types.js';
import { usageWatchPartsOn } from '../../../config/usage-watch.js';
import { onSiemFailure, siemEmit } from '../../siem/siem-export.js';
import type { WatchFinding } from '../../usage-watch-record/types.js';

export type FindingAct = 'new' | 'corrected' | 'confirmed' | 'dismissed';

/** The facts of a finding that leave the node. `finding_kind` is the brief's kind 1 to 12. */
export function findingFields(f: WatchFinding, act: FindingAct): Record<string, unknown> {
  const join = (v?: string[]) => (v?.length ? v.join(',') : undefined);
  const out: Record<string, unknown> = {
    act, id: f.id, rule: f.rule, finding_kind: f.kind, title: f.title, class: f.class, severity: f.severity,
    mode: f.mode, status: f.status, actor: f.actor, actor_kind: f.actor_kind, account: f.owner, source: f.source,
    reason: f.reason, count: f.count, window_s: f.params.window_s, threshold: f.params.threshold,
    first_at: f.first_at, last_at: f.last_at,
    // A finding stored before tags became optional can have none.
    attack: join(f.tags?.attack), atlas: join(f.tags?.atlas), owasp_llm: join(f.tags?.owasp_llm), appsensor: join(f.tags?.appsensor),
    known: f.known, own_automation: f.own_automation, incident: f.incident,
    corrected_class: f.corrected?.class,
  };
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === '') delete out[k];
  return out;
}

/** Send a finding out, when the watch's part `export` runs. Never throws. */
export function exportFinding(config: Pick<AimeatConfig, 'usageWatchMode' | 'usageWatchParts'>, f: WatchFinding, act: FindingAct): void {
  if (!usageWatchPartsOn(config).has('export')) return;
  siemEmit('finding', findingFields(f, act));
}

/**
 * Turn a failed export into a signal for the watch. `signal` is watchSignal, handed in so this module
 * does not import watch.ts. Answers the detach.
 */
export function watchExportFailures(signal: (s: { name: string; actor?: string; actorKind?: string; target?: string; code?: string; entry?: string }) => void): () => void {
  return onSiemFailure(f => signal({ name: 'watch_config', actor: 'node', actorKind: 'node', target: `${f.transport}:${f.endpoint} (${f.name})`, code: 'export_failed', entry: 'siem' }));
}
