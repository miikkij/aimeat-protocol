/**
 * @file allowance-notice.ts
 * @description The notification a person gets when the AI money the node's key gives them is nearly
 *   used up, and when it is used up (services/ai/allowance.ts debitAllowance). Without it the first
 *   sign was a refused call, and an agent that works unattended met it with nobody reading.
 *
 *   ONCE PER THRESHOLD. debitAllowance gives the record before and after the one write that charged
 *   the call, and that write is made on the version it read, so of calls that settle at the same
 *   moment one passes the threshold. More money bought later can pass it again.
 *
 *   NOT IN 'limits' MODE. There the operator's key goes on paying within the daily limits, so
 *   nothing stops when the allowance ends.
 * @structure LOW_SHARE · tellAllowanceCrossed()
 * @usage await tellAllowanceCrossed(storage, config, gaii, { left, limit }, { left, limit }, monthly);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { freeLastResortOf, freeModelOf } from './openrouter-region.js';
import { readRouting } from './routing.js';

/** Below this share of the allowance, a person is told that little is left. The sign-in pill uses the same share. */
const LOW_SHARE = 0.1;

/** An allowance at one moment, in USD: what is left, and what that is a part of. */
export interface AllowanceLevel { left: number; limit: number }

const isLow = (a: AllowanceLevel): boolean => a.limit > 0 && a.left < a.limit * LOW_SHARE;

/** Tell the person when this charge took their allowance past a threshold. */
export async function tellAllowanceCrossed(
  storage: Storage, config: AimeatConfig, gaii: string, before: AllowanceLevel, after: AllowanceLevel,
  monthly: boolean,
): Promise<void> {
  if (config.aiNodeKeyWhenSpent === 'limits') return;
  const spent = before.left > 0 && after.left <= 0;
  if (!spent && !(after.left > 0 && isLow(after) && !isLow(before))) return;
  const account = ownerGhiiOf(gaii);
  const common = { link: '/v1/profile?tab=ai', existingAccountOnly: true };
  if (!spent) {
    const left = after.left.toFixed(2);
    await notify(storage, account, {
      ...common, type: 'ai_allowance_low', title: 'Your AI allowance is running low',
      body: `$${left} is left. Your AI settings show how to go on when it is used up.`,
      i18n: { key: 'ai_allowance_low', vars: { left } },
    });
  } else {
    const rules = (await readRouting(storage, account)).owner.rules;
    const free = !!freeModelOf(config).trim() && (rules.freeModelLastResort ?? freeLastResortOf(config));
    const what = monthly ? 'This month\'s AI amount is used up. It is full again on the first day of next month.' : 'Your AI allowance is used up.';
    const then = free
      ? 'Until then, a free model answers where one can, and its answers are less good.'
      : 'Work that needs AI stops until then, your agents\' work included.';
    await notify(storage, account, {
      ...common, type: 'ai_allowance_spent', title: 'Your AI allowance is used up',
      body: `${what} ${then} In your AI settings you can use your own key.`,
      i18n: { key: `ai_allowance_spent${monthly ? '_month' : ''}${free ? '_free' : ''}` },
    });
  }
  emitChange('notifications', account);
}
