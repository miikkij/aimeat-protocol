/**
 * @file src/services/schedule/extension-job-off.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Why a scheduled job waits: its account is deactivated or read only, or it is an
 *   `extension` job and the operator turned extensions off (extensions.enabled). The scheduler skips the fire, as it does for a deactivated account, instead of
 *   recording a failure that would tell the owner about a fault and pause the job. The job keeps its
 *   place and runs again when the feature is on; one set to run once is turned off when its time passes
 *   (services/schedule/failures.ts, oneShotSkippedReason).
 * @structure jobWaits(storage, config, job) · extensionJobOff(storage, config, job)
 * @usage
 *   const waits = await jobWaits(this.storage, this.config, job); // the sentences for the skip, or null
 * @version-history
 *   2026-12-29 — jobWaits() answers for the account's state too, so the scheduler imports no account file.
 *   2026-12-27 — The description names the one-shot schedule (security review portion U8). No code change;
 *     extensionOff() is imported from feature-switch/shipped.ts.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U8, F-869a10c7e8).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ScheduledJobRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { accountPauseOf, pauseSentence } from '../account/paused.js';
import { extensionOff } from '../feature-switch/shipped.js';
import { findExtension } from '../component-address/address.js';

/** Why this job does not run now, or null. `once` is the same for the owner of a job whose one time passed. */
export async function jobWaits(storage: Storage, config: AimeatConfig, job: ScheduledJobRecord): Promise<{ says: string; once: string } | null> {
  const pause = await accountPauseOf(storage, job.ownerScope);
  if (pause) return { says: pauseSentence(pause), once: `The account was ${pause.state === 'deactivated' ? 'deactivated' : 'read only'} at that time.` };
  const off = await extensionJobOff(storage, config, job);
  return off ? { says: off, once: off } : null;
}

/** Why this job does not run now, or null: extensions are off and the job's extension is not one the node ships. */
export async function extensionJobOff(storage: Storage, config: AimeatConfig, job: ScheduledJobRecord): Promise<string | null> {
  if (job.type !== 'extension' || !job.extensionName || config.extensionsEnabled !== false) return null;
  const ext = await findExtension(storage, job.extensionName, localAccountName(job.ownerScope ?? ''), 'manage');
  return ext ? (await extensionOff(storage, config, ext))?.message ?? null : null;
}
