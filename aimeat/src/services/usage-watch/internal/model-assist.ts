/**
 * @file src/services/usage-watch/internal/model-assist.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A model's second view of a finding (C4), when the operator switches it on
 *   (usage_watch.model_assist; off by default, and the demo profile keeps it off: decision 4 of
 *   2026-12-17, the demo node sends no data to an outside AI). The rules decide; the model only adds
 *   a view beside the finding: the class it would give, how sure it is and why, for the operator to
 *   read. It never changes the class, the severity or a step (C6: the watch works without it).
 *
 *   WHAT THE MODEL READS. The rule's title and reason, the class and severity the rules gave, the
 *   count and the window, the kind of caller, and each evidence line's stream, act, status, code and
 *   outcome. Never an address, an account, an agent's name, a user agent or a target: the model judges
 *   the shape of the acts, not who did them (G3, G7). An act is a route pattern, never the path as it
 *   was sent, which can hold a name or the caller's own text (act-shape.ts).
 *
 *   HOW OFTEN. At most VIEWS_PER_HOUR calls an hour in one process, because an unidentified caller can
 *   cause a finding and every call uses the operator's own allowance. A finding past the limit stays as
 *   the rules made it, and the log says once an hour that views were left out.
 *
 *   WHO PAYS. The node's first operator, on their own AI allowance and under their AI rules
 *   (completeForOwner, the same path the content risk model takes). A finding of low severity, or
 *   one already harmless, is not sent. A model that fails or answers nonsense leaves the finding as
 *   the rules made it; the fault is counted and logged once.
 * @structure assessFinding · promptFor · parseView
 * @version-history
 *   v1.1.0 — 2026-12-23 — Security review portion 49: the model reads the route pattern and never the raw
 *     path (F-b14fb0a40f), and at most VIEWS_PER_HOUR views are asked for in an hour (F-a3df5233ff).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 6).
 */
import type { AimeatConfig } from '../../../config-types.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { completeForOwner } from '../../ai/completion.js';
import { listOperatorGhiis } from '../../operators.js';
import { rateBuckets } from '../../rate-buckets.js';
import { parseJsonAnswer } from '../../refinery-record/message.js';
import { actShape, codeShape } from './act-shape.js';
import { updateFinding } from '../findings-store.js';
import { CLASSES, SEVERITY_RANK, type WatchClass, type WatchFinding } from '../../usage-watch-record/types.js';

// process-local: a count for this process's log only; a second process logs its own first fault.
let faults = 0;

/** The views one process asks a model for in an hour. */
export const VIEWS_PER_HOUR = 30;
const takeView = rateBuckets(3_600_000);
// process-local: the hour this process has already logged as full.
let saidUntil = 0;

/** The words the model reads: the shape of the acts, and nobody's name or address. */
export function promptFor(f: WatchFinding): string {
  const lines = f.evidence.slice(0, 20).map(e => `- ${e.stream} ${actShape(e.act)} status=${e.status || '-'} code=${codeShape(e.code)} outcome=${e.outcome || '-'}`);
  return [
    'You review one finding of a web service\'s usage watch. Rules found a pattern of acts by one caller or one network.',
    'Judge only from the acts below. Classes: attack (trying to break in or take over), malicious (using the service to harm others),',
    'suspicious (unusual, worth a look), harmless (a misconfigured client, a monitor, normal use).',
    `Rule: ${f.title}. Reason: ${f.reason}`,
    `The rules said: class ${f.class}, severity ${f.severity}. Caller kind: ${f.actor_kind || 'unknown'}. Acts counted: ${f.count} in ${f.params.window_s} seconds.`,
    'Acts:', ...lines,
    'Answer with JSON only: {"class": "attack|malicious|suspicious|harmless", "confidence": 0.0 to 1.0, "why": "one sentence"}',
  ].join('\n');
}

/** The model's view from its answer, or null for an answer the watch cannot read. */
export function parseView(text: string): { class: WatchClass; confidence: number; why: string } | null {
  const j = parseJsonAnswer(text);
  if (!j) return null;
  const cls = String(j.class ?? '');
  const confidence = Number(j.confidence);
  if (!CLASSES.includes(cls as WatchClass) || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  return { class: cls as WatchClass, confidence: Math.round(confidence * 100) / 100, why: String(j.why ?? '').slice(0, 300) };
}

/** Ask the model for its view of a new finding and keep it beside the finding. Never throws. */
export async function assessFinding(config: AimeatConfig, storage: Storage, f: WatchFinding): Promise<void> {
  if (!config.usageWatchModelAssist) return;
  if (f.class === 'harmless' || SEVERITY_RANK[f.severity] < SEVERITY_RANK.medium) return;
  try {
    const [payer] = await listOperatorGhiis(storage, config);
    if (!payer) return;
    const taken = takeView(config.nodeId, VIEWS_PER_HOUR);
    if (!taken.ok) {
      if (taken.resetAt !== saidUntil) logger.warn('usage-watch: the hour\'s limit of model views is used up; later findings stay as the rules made them', { limit: VIEWS_PER_HOUR, again_in_s: taken.retryAfterSec });
      saidUntil = taken.resetAt;
      return;
    }
    const r = await completeForOwner(storage, config, payer, { prompt: promptFor(f), temperature: 0, appId: 'usagewatch', caller: 'owner' });
    const view = parseView(r.content);
    if (!view) { faults++; if (faults === 1) logger.warn('usage-watch: the model\'s view could not be read', { finding: f.id }); return; }
    await updateFinding(storage, config.nodeId, config.usageWatchRetentionDays, f.id, cur => ({ ...cur, model: { ...view, model: r.model, at: new Date().toISOString() } }));
  } catch (err) {
    faults++;
    if (faults === 1 || faults % 100 === 0) logger.warn('usage-watch: the model\'s view failed; the finding stays as the rules made it', { finding: f.id, error: String(err), faults });
  }
}
