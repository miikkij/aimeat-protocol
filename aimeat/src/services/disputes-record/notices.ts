/**
 * @file src/services/disputes-record/notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is told about a dispute of work, and when. The person whose agent did the work is told
 *   when a dispute opens and when it goes to the operator, once each: a provider who heard nothing lost
 *   the whole refund when the timeout resolved the dispute after 30 days. On work between two servers the
 *   provider is told by their own server, which holds a copy of the dispute. The operators are told when
 *   a dispute needs them: a refund that timed out and cannot be taken back, or one the other server never
 *   answered. Every notice goes through notify(), so the person's own notification settings hold. A
 *   notice that fails is a line in the server log and never undoes the move it tells about.
 * @structure tellProvider · tellOperators
 * @usage await tellProvider({ storage, config }, work, dispute, 'dispute_opened', me);
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-660079f455).
 */
import type { AimeatConfig } from '../../config.js';
import type { DisputeRecord, Storage, WorkRecord } from '../../storage/interface.js';
import { notify } from '../notify.js';
import { listOperatorGhiis } from '../operators.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The most of a requester's words a notice repeats; the page and the tool show the whole text. */
const REASON_CHARS = 300;

/**
 * Tell the person whose agent did the work of `dispute` that it opened or went to the operator. Nobody
 * is told when that person made the move, or when they are a person of another server, which tells them.
 */
export async function tellProvider(deps: Deps, work: WorkRecord, dispute: DisputeRecord, what: 'dispute_opened' | 'dispute_escalated', actor: string): Promise<void> {
  const to = ownerGhiiOf(work.providerGaii);
  if (to === actor || !to.endsWith(`@${deps.config.nodeId}`)) return;
  const reason = dispute.reason.length > REASON_CHARS ? `${dispute.reason.slice(0, REASON_CHARS)}…` : dispute.reason;
  const vars = { code: work.trackingCode, reason };
  const words = what === 'dispute_opened'
    ? {
      title: `Your delivery ${work.trackingCode} is disputed`,
      body: `The requester wrote: "${reason}" Ask your AI to show the dispute and to answer it. After 7 days it goes to the operator, and after 30 days the requester gets the morsels back.`,
    }
    : {
      title: `The dispute about ${work.trackingCode} is with the operator`,
      body: `The operator decides it now. You can still add your view, deliver again or offer a part: ask your AI. Without a decision the requester gets the morsels back when the dispute is 30 days old.`,
    };
  try {
    await notify(deps.storage, to, { type: what, wordsBy: null, ...words, i18n: { key: what, vars }, link: '/v1/profile?tab=work' });
  } catch (err) {
    logger.warn('disputes: the provider could not be told about a dispute', { dispute: dispute.id, what, error: (err as Error).message });
  }
}

/** Tell every operator about a dispute that needs them. The link opens its ruling on the admin Work page. */
export async function tellOperators(deps: Deps, disputeId: string, notice: { type: string; title: string; body: string; i18n?: { key: string; vars: Record<string, string | number> } }): Promise<void> {
  try {
    for (const ghii of await listOperatorGhiis(deps.storage, deps.config)) {
      await notify(deps.storage, ghii, { ...notice, wordsBy: null, link: `/v1/admin?tab=work&dispute=${encodeURIComponent(disputeId)}` });
    }
  } catch (err) {
    logger.warn('disputes: the operators could not be told about a dispute', { dispute: disputeId, error: (err as Error).message });
  }
}
