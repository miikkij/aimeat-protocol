/**
 * @file src/services/owner/internal/erasure-holds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The write buffers an erasure holds for its length (services/owner/erasure.ts eraseOwner).
 *   Each buffer takes a row on a request and writes it later: while held, the account's waiting rows are
 *   dropped, a write in progress answers first so the cascade reaches it, and no new row of the account
 *   is kept until the cascade has run (register finding f-2026-11-13-write-buffers-and-erasure).
 * @structure holdWriteBuffersForErasure
 * @usage const releases: Array<() => void> = []; try { await holdWriteBuffersForErasure(account, storage, releases); … } finally { for (const r of releases) r(); }
 * @version-history
 *   v1.2.0 — 2026-12-24 — The operator services' read lines (operator-services/read-log.ts; security review, item 49.5).
 *   v1.1.0 — 2026-12-22 — The tool limit notices (services/crews/tool-limit-notice.ts).
 *   v1.0.0 — 2026-12-16 — Moved out of services/owner/erasure.ts by pure extraction, when that file
 *     passed the 800-line limit; the order of the holds is unchanged.
 */
import type { Storage } from '../../../storage/interface.js';
import { holdTelemetryForErasure } from '../../activity/telemetry-buffer.js';
import { holdConsentAuditForErasure } from '../../consent-audit/audit-buffer.js';
import { holdUsageForErasure } from '../../usage/usage-buffer.js';
import { holdWriteTallyForErasure } from '../../value/write-tally-buffer.js';
import { holdValueSignalsForErasure } from '../../value/signal-buffer.js';
import { holdDataCountsForErasure } from '../../value/data-buffer.js';
import { holdScopeUseForErasure } from '../../scope/use.js';
import { holdStandingUseForErasure } from '../../ai-standing/use.js';
import { holdServiceReadsForErasure } from '../../operator-services/read-log.js';
import { holdAgentRefusalsForErasure } from '../../agent-record/refusals.js';
import { holdCallTimingsForErasure } from '../../telemetry/call-timing.js';
import { holdPartyActivityForErasure } from '../../parties/activity.js';
import { holdReceiverLogsForErasure } from '../../receivers/deliveries.js';
import { holdWriteClassificationForErasure } from '../../classification/classify-on-write.js';
import { holdContentIntakeForErasure } from '../../content/intake.js';
import { holdContentRiskForErasure } from '../../content/risk-intake.js';
import { holdVisibilityForErasure } from '../../visibility/visibility-counter.js';
import { holdBehaviourForErasure } from '../../visibility/behaviour-counter.js';
import { holdToolLimitNoticesForErasure } from '../../crews/tool-limit-notice.js';

/**
 * Hold every write buffer for the account, pushing each release into `releases` as it is taken, so the
 * caller's `finally` releases the ones taken even when a later hold throws.
 */
export async function holdWriteBuffersForErasure(
  account: { name: string; ghii: string }, storage: Storage, releases: Array<() => void>,
): Promise<void> {
  releases.push(await holdConsentAuditForErasure(account));
  releases.push(await holdUsageForErasure(account));
  releases.push(await holdWriteTallyForErasure(account));
  releases.push(await holdValueSignalsForErasure(account));
  releases.push(await holdDataCountsForErasure(account));
  releases.push(await holdScopeUseForErasure(account));
  releases.push(await holdStandingUseForErasure(account));
  releases.push(await holdServiceReadsForErasure(account));
  releases.push(await holdAgentRefusalsForErasure(account));
  releases.push(await holdCallTimingsForErasure(account));
  releases.push(await holdPartyActivityForErasure(account));
  releases.push(await holdReceiverLogsForErasure(account));
  releases.push(await holdWriteClassificationForErasure(account));
  releases.push(await holdContentIntakeForErasure(account));
  releases.push(await holdContentRiskForErasure(account));
  releases.push(await holdTelemetryForErasure(account));
  releases.push(await holdVisibilityForErasure(account));
  releases.push(await holdBehaviourForErasure(account, storage));
  releases.push(await holdToolLimitNoticesForErasure(account));
}
