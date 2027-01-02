/**
 * @file src/services/moderation/public-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report from somebody without an account: the address of what they saw, or its kind and id,
 *   and why. It joins the same queue as every other report (services/moderation/flags.ts).
 *
 *   WHAT IT NEVER DOES. It never hides anything by itself (countingFlags leaves out `visitor:` reports), and
 *   its answer never says whether the content exists, is private, or was reported before: the same words
 *   and a random reference every time.
 *
 *   WHAT IT KEEPS. The report and the random reference. No network address and no name are stored.
 *
 *   A MESSAGE is not reported here. Only a person who received it can report it, signed in, because nobody
 *   else can know what it says.
 *
 *   FLOODING. The route limits one network address; this limits the whole node to DAY_MAX reports a day and
 *   one target to PER_TARGET waiting reports. Past the second the report is not stored, because the target is
 *   in front of the moderators already.
 * @structure PublicReportInput · receivePublicReport()
 * @usage const out = await receivePublicReport({ storage, config }, req.body);
 * @version-history
 *   v1.1.0 — 2026-12-28 — An extension or a cortex is stored by its stored name, whichever of its names was
 *     given; a name that several have waits for a moderator to say which (security review portion 85, H-2).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 6).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { FLAG_REASONS, FLAG_TARGET_ID_MAX, FLAG_TARGET_TYPES } from '../../models/tool-input-vocabulary.js';
import { PUBLIC_REPORT_TEXT_MAX } from '../../models/moderation-schemas.js';
import { accountLimiter } from '../account/limits.js';
import { targetNamed } from './component-target.js';
import { createModerationFlag, VISITOR_REPORTER } from './flags.js';
import type { Refusal } from './review.js';
import { targetOfLink, type Target, type TargetType } from './target.js';
import { tellStaffOfReport } from './tell-staff.js';

export interface PublicReportInput { url?: unknown; type?: unknown; id?: unknown; reason?: unknown; description?: unknown }

const DAY_MS = 86_400_000;
export const DAY_MAX = 1000;
export const PER_TARGET = 20;

const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): Refusal => ({ ok: false, status, code, message, ...(details ? { details } : {}) });
const dayPace = accountLimiter('limit:public-reports', { windowMs: DAY_MS, max: DAY_MAX },
    () => 'This server received its most reports without an account for today. Write to the contact address on the terms page, or try again tomorrow.', () => 'node');

/** Take in one report. `reference` is what the reporter may quote to the people who run the node. */
export async function receivePublicReport(deps: { storage: Storage; config: AimeatConfig }, input: PublicReportInput): Promise<{ ok: true; reference: string } | Refusal> {
    const { storage, config } = deps;
    if (!config.publicReports) return refuse(404, 'NOT_FOUND', 'This server takes a report from a signed-in account: POST /v1/flags. The terms page names the address to write to without one.');
    const { url, type, id, reason, description } = input;
    if (typeof reason !== 'string' || !(FLAG_REASONS as readonly string[]).includes(reason)) return refuse(400, 'VALIDATION_ERROR', `reason is one of: ${FLAG_REASONS.join(', ')}.`);
    if (description !== undefined && (typeof description !== 'string' || description.length > PUBLIC_REPORT_TEXT_MAX)) return refuse(400, 'VALIDATION_ERROR', `description is text of at most ${PUBLIC_REPORT_TEXT_MAX} characters.`);

    let target: Target | null = null;
    let unclear = false;
    if (typeof url === 'string' && url.trim()) {
        if (url.length > FLAG_TARGET_ID_MAX) return refuse(400, 'VALIDATION_ERROR', `url is at most ${FLAG_TARGET_ID_MAX} characters.`);
        target = await targetOfLink(storage, config, url);
        if (!target) return refuse(400, 'VALIDATION_ERROR', 'url is the web address of what you report, starting with https://.');
    } else if (typeof type === 'string' && typeof id === 'string' && id.trim()) {
        if (type === 'message') return refuse(400, 'SIGN_IN_TO_REPORT', 'A message is reported by a person who received it, signed in: POST /v1/flags.');
        if (!(FLAG_TARGET_TYPES as readonly string[]).includes(type)) return refuse(400, 'VALIDATION_ERROR', `type is one of: ${FLAG_TARGET_TYPES.filter(t => t !== 'message').join(', ')}.`);
        // A name that several extensions or cortexes have is stored as it came, and the moderator says which one it is.
        const named = await targetNamed(storage, type, id, config, { name: null });
        target = { type: type as TargetType, id: named.id };
        unclear = named.several.length > 0;
    }
    if (!target) return refuse(400, 'VALIDATION_ERROR', 'Say what you report: url, its web address, or type and id.');

    const turn = await dayPace('node');
    if (!turn.ok) return refuse(429, 'RATE_LIMITED', turn.message, { retry_after_sec: turn.retryAfterSec });
    const reference = randomBytes(8).toString('hex');
    const waiting = (await storage.getFlagsByTarget(target.type, target.id)).filter(f => f.status === 'active' && f.flaggedBy.startsWith(VISITOR_REPORTER));
    if (waiting.length < PER_TARGET) {
        // `staff`: an organism that takes no reports from its members does not decide whether the node hears of illegal content.
        const made = await createModerationFlag(deps, `${VISITOR_REPORTER}${reference}`,
            { targetType: target.type, targetId: target.id, reason, ...(typeof description === 'string' && description.trim() ? { description: description.trim() } : {}) }, { staff: true, unclear });
        if (!made.ok) return refuse(made.status, made.code, made.message);
        void tellStaffOfReport(deps);
    }
    return { ok: true, reference };
}
