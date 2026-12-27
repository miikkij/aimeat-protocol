/**
 * @file src/services/privacy-proof/internal/classification-since.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Since when the classification of an account's content has been on without a break, as far
 *   as the node's records show. A call made while it is off gets no classification rank, so the proof's
 *   count of confidential calls says nothing about the days before that time (facts.ts).
 *
 *   TWO SWITCHES DECIDE IT. The account's own says since when it has been on (classification/policy.ts
 *   levelOnSince). The node's mode is off, owner or all, and each change of it is a row of the
 *   classification audit log (config/classification-switch.ts recordSwitchChange). The days are read
 *   backwards from now, one stretch of one mode at a time: `all` was on for everybody, `owner` was on
 *   from the time the account's own switch says, and `off` ends the reading.
 *
 *   WHAT THE RECORDS DO NOT SHOW. The audit log keeps its rows for the days the node's policy says, so an
 *   older change is not known, and neither is the time before the oldest row that is kept. A mode an
 *   operator changed in the node's environment, with a restart, leaves no row.
 * @structure classificationSince(deps, ownerGhii, coversFrom, now)
 * @usage const since = await classificationSince({ storage, config }, ghii, '2026-11-01', new Date());
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-03084b4f5b).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { CLASSIFICATION_MODE_PATH } from '../../config/classification-switch.js';
import { listClassificationAuditMerged } from '../../classification/audit.js';
import { levelOnSince, policyHome, readNodePolicy } from '../../classification/policy.js';

const DAY_MS = 86_400_000;
const later = (a: string, b: string | null): string => (b !== null && b > a ? b : a);

/**
 * The time, or null when classification is off for the account now, or when no record says it was ever
 * off. `coversFrom` is the first day the figures cover: a log that keeps its rows for a shorter time
 * than that cannot show the days before its oldest row.
 */
export async function classificationSince(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'classificationMode'> }, ownerGhii: string, coversFrom: string, now: Date,
): Promise<string | null> {
  const { storage, config } = deps;
  let mode: string = config.classificationMode;
  if (mode !== 'all' && mode !== 'owner') return null;
  const home = policyHome(config.nodeId, 'owner', ownerGhii);
  const own = levelOnSince(await storage.getMemory(home.owner, home.key));
  if (mode === 'owner' && own === null) return null;

  // Newest first. 1000 is the most one read answers, and a node changes this switch a few times a year.
  const changes = await listClassificationAuditMerged(storage, {
    scope: `system@${config.nodeId}`, action: 'changed', keyPrefix: CLASSIFICATION_MODE_PATH, limit: 1000,
  });
  for (const change of changes) {
    if (change.key !== CLASSIFICATION_MODE_PATH) continue;
    if (mode === 'owner' && own !== null && own > change.lastAt) return own;
    // `purpose` is `<from> → <to>`: the mode of the stretch before this change.
    mode = (change.purpose ?? '').split(' ')[0];
    const wasOn = mode === 'all' || (mode === 'owner' && own !== null && own <= change.lastAt);
    if (!wasOn) return change.lastAt;
  }
  // The oldest known stretch: on for everybody with no record of a break, or since the account's own switch.
  const since = mode === 'owner' ? own : null;

  const keptDays = (await readNodePolicy(storage, config.nodeId)).auditRetentionDays;
  if (keptDays === null) return since;
  const oldestKept = new Date(now.getTime() - keptDays * DAY_MS).toISOString();
  return oldestKept.slice(0, 10) > coversFrom ? later(oldestKept, since) : since;
}
