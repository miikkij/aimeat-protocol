/**
 * @file src/services/content-review/report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report by somebody with an account: the flag (services/moderation/flags.ts) with a mark that
 *   says whether the reporter could read the target at that moment (reporter-read.ts). A moderator opens
 *   private content only on a report whose reporter could read it (decide.ts). POST /v1/flags and
 *   aimeat_flag_report both run this.
 *
 *   The answer to the reporter never carries the mark, nor whose content it is: it would say whether something
 *   exists that they may not read.
 * @structure ReportAnswer · reportContent()
 * @usage const out = await reportContent({ storage, config }, req.auth!.sub, { targetType, targetId, reason });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, A-9 and D-2).
 */
import type { AimeatConfig } from '../../config.js';
import type { FlagRecord, Storage } from '../../storage/interface.js';
import { createModerationFlag, type FlagCreateInput } from '../moderation/flags.js';
import { reporterCouldRead } from './reporter-read.js';

export type ReportAnswer =
    | { ok: true; flag: Omit<FlagRecord, 'contentOwner' | 'reporterCouldRead'>; hidden: boolean }
    | { ok: false; status: number; code: string; message: string };

/** File one report for `flaggedBy`, the caller's resolved identity. */
export async function reportContent(deps: { storage: Storage; config: AimeatConfig }, flaggedBy: string, input: FlagCreateInput): Promise<ReportAnswer> {
    const out = await createModerationFlag(deps, flaggedBy, input, { couldRead: target => reporterCouldRead(deps, target, flaggedBy) });
    if (!out.ok) return out;
    const flag = { ...out.flag };
    delete flag.contentOwner;
    delete flag.reporterCouldRead;
    return { ok: true, flag, hidden: out.hidden };
}
