/**
 * @file src/services/schedule/system-fault-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When the node breaks, the node says so — to the people who run it, without asking
 *   the user to describe anything.
 *
 *   WHY THIS EXISTS. `INTERNAL_ERROR` is raised in 108 places. Every one of them was a dead end seen
 *   by one person and heard about by nobody: the user got "An unexpected error occurred", and the
 *   operators learned about it only if that person happened to write in. An agent in August 2026 hit
 *   an onboarding step it could not pass, invented three explanations, and its user waited six days
 *   for a human to relay the problem by email.
 *
 *   So the report is the node's own job, not the user's. The machine knows what it was doing better
 *   than the person could describe it, and asking someone to write a bug report is asking them to do
 *   our work at the exact moment we already failed them.
 *
 *   WHAT THE USER IS TOLD, and this is the point rather than a nicety: that it was not their doing,
 *   that it is already reported, and that they can carry on. Never a code, never a stack, never a
 *   request to go and tell someone.
 *
 *   NO CONSENT PROMPT, by the owner's decision on 2026-08-16: the report describes the SYSTEM, not
 *   the person. It carries the route, the code and the request id — never the body, never their
 *   content. What it does carry is `kind: 'system-fault'`, so an operator's inbox can tell it from a
 *   person's question on sight: a question wants an answer, this wants a fix and at most an
 *   acknowledgement.
 * @structure
 *   - FAULT_CODES — the error codes that mean "we broke", as opposed to a caller's mistake
 *   - reportSystemFault() — send one, deduplicated, fire-and-forget
 *   - reportJobFault() — the same message and the same deduplication for a failed core scheduled job
 *   - SYSTEM_FAULT_REPLY — the shape an operator's answer takes when they send one
 * @usage
 *   void reportSystemFault({ storage, config }, { code, route, method, requestId });
 *   void reportJobFault({ storage, config }, { jobId, jobName, error });
 * @version-history
 *   2026-12-14 — The once-an-hour memory keeps at most SEEN_MAX keys (expired first, then the oldest),
 *     and the route text goes into the message without backticks or line breaks, cut to 200
 *     characters (open item system-fault.ts:46).
 *   2026-10-16 — reportJobFault: a core scheduled job that ends in error sends the operator this
 *     message, one per job per hour, through the same deduplication (QA audit E4-03).
 *   v1.2.0 — 2026-10-09 — The forwarded caller message is redacted of credential-shaped text; for a
 *     500 it is already the sentence that replaced the exception text (secrets audit 2026-10-09, d4).
 *   v1.1.0 — 2026-09-24 — The report is the node's own message, so it does not count against the
 *     operator account's message limit (services/message-send-limit.ts).
 *   v1.0.0 — 2026-08-16 — Initial, from the review of what 2107 user-visible messages actually say.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { redactCredentialText } from '../../utils/redact-credentials.js';
import { findOperatorGhii } from '../operators.js';
import { sendDirectMessage } from '../message/send.js';
import { opsEvent } from '../node-admin/ops-events.js';
import { raiseOperatorAlert } from '../notifications/operator-alerts.js';

/**
 * The codes that mean the node failed, as opposed to a caller getting the call wrong.
 *
 * Deliberately short. A code belongs here only when NOTHING the caller could have done differently
 * would have avoided it — a permission refusal or a missing field is not a fault, it is the system
 * working. Adding a caller-error code here would bury the real ones under noise, which is the same
 * failure as not reporting at all.
 */
export const FAULT_CODES = new Set([
    'INTERNAL_ERROR',
    'INTERNAL',
    'UPDATE_FAILED',
    'IMPORT_FAILED',
    'ZIP_ERROR',
    'ENCRYPTION_NOT_CONFIGURED',
    // A core scheduled job (the node's own maintenance work) ended in error. No caller exists, so
    // nobody else could have caused it (reportJobFault).
    'JOB_FAILED',
]);

/** What an operator's reply says, when they choose to send one. Three things, always these three. */
export const SYSTEM_FAULT_REPLY = [
    'This was not caused by anything you did.',
    'It is a fault on our side and it is being corrected.',
    'Thank you for using AIMEAT and finding it — this is how the service gets better.',
].join(' ');

/**
 * One report per code+route per hour, per process.
 *
 * A failing route fails for everyone at once. Without this, one bad deploy writes a thousand
 * identical messages into the operator inbox and buries the second, different fault underneath —
 * which turns the channel we built for learning into the reason nobody reads it. A restart re-reports
 * once, on purpose: a fault that survives a restart is worth saying again.
 */
const seen = new Map<string, number>();
const WINDOW_MS = 60 * 60 * 1000;

export interface SystemFaultInput {
    code: string;
    route: string;
    method: string;
    requestId?: string;
    /** The message the caller was given, so the operator sees exactly what the user saw. */
    shown?: string;
}

/**
 * Report one fault to whoever runs this node. Never throws and never blocks the response: a failure
 * to report a failure must not become a second failure the user waits on.
 */
export async function reportSystemFault(
    deps: { storage: Storage; config: AimeatConfig },
    input: SystemFaultInput,
): Promise<void> {
    if (!FAULT_CODES.has(input.code)) return;
    const route = plainRoute(input.route);
    if (!firstInWindow(`${input.code} ${input.method} ${route}`)) return;

    const body = [
        `The node answered **${input.code}** on \`${input.method} ${route}\`.`,
        '',
        // What the caller saw: for a 500 that is the sentence middleware/internal-error-text.ts put
        // in place of the exception text. Redacted again, for a code answered on another status.
        input.shown ? `The caller was shown: "${redactCredentialText(input.shown)}"` : '',
        input.requestId ? `Request id: \`${input.requestId}\`` : '',
        '',
        'Reported by the node itself. Nobody was asked to write this, and no user content is in it.',
    ].filter(Boolean).join('\n');
    await sendToOperator(deps, input.code, `Fault: ${input.code} on ${route}`, body);
}

export interface JobFaultInput {
    jobId: string;
    jobName: string;
    /** The error the run ended with. Redacted of credential-shaped text before it is sent. */
    error: string;
}

/**
 * Report a failed core scheduled job to whoever runs this node: the same message kind and the same
 * one-per-hour window as a failed request, keyed by the job id. A job that fails every five minutes
 * sends one message an hour, and a second failing job still gets its own. Never throws.
 */
export async function reportJobFault(
    deps: { storage: Storage; config: AimeatConfig },
    input: JobFaultInput,
): Promise<void> {
    if (!firstInWindow(`JOB_FAILED ${input.jobId}`)) return;
    // For a monitoring that takes the kind `ops`, and as an operator alert when the operators switched
    // it on (it is off by default, because the message below already reaches them).
    opsEvent('job_failed', 'failed', input.jobId, { job: input.jobName });
    void raiseOperatorAlert(deps, 'job_failed', {
        type: 'security_job_failed', title: `The scheduled job ${input.jobName} failed`,
        body: 'The job keeps its schedule and runs again at its next time. The Scheduler tab of the admin page lists its runs.',
        link: '/v1/admin?tab=scheduler', i18n: { key: 'job_failed', vars: { job: input.jobName } },
    });
    const body = [
        `The scheduled job **${input.jobName}** (\`${input.jobId}\`) ended in error.`,
        '',
        `Error: "${redactCredentialText(input.error)}"`,
        '',
        'The job keeps its schedule and runs again at its next time. The Scheduler tab of the admin page lists its runs.',
        '',
        'Reported by the node itself. Nobody was asked to write this, and no user content is in it.',
    ].join('\n');
    await sendToOperator(deps, 'JOB_FAILED', `Fault: scheduled job ${input.jobId} failed`, body);
}

/** The most keys the window remembers. Past it, keys whose hour has passed go first, then the oldest. */
export const SEEN_MAX = 1000;

/** True for the first report of this key in the window; records it. The memory is bounded (SEEN_MAX). */
function firstInWindow(key: string): boolean {
    const now = Date.now();
    const last = seen.get(key);
    if (last !== undefined && now - last < WINDOW_MS) return false;
    if (last === undefined && seen.size >= SEEN_MAX) {
        for (const [k, at] of seen) if (now - at >= WINDOW_MS) seen.delete(k);
        // A Map keeps insertion order, so the first key is the one seen longest ago.
        while (seen.size >= SEEN_MAX) seen.delete(seen.keys().next().value as string);
    }
    seen.delete(key);
    seen.set(key, now);
    return true;
}

/** Text that came from a request, made safe for one Markdown code span and a subject line. */
function plainRoute(route: string): string {
    return route.replace(/[`\r\n\t]/g, ' ').slice(0, 200);
}

async function sendToOperator(
    deps: { storage: Storage; config: AimeatConfig }, code: string, subject: string, body: string,
): Promise<void> {
    try {
        const operator = await findOperatorGhii(deps.storage, deps.config);
        if (!operator) return;   // a node with no operator has nobody to tell.

        // Local delivery only: sender and recipient are the same operator on this node, so the
        // federation peer map is never consulted.
        await sendDirectMessage({ storage: deps.storage, config: deps.config, peers: new Map() }, {
            senderGhii: operator,
            recipientGhii: operator,
            subject,
            body,
            kind: 'system-fault',
            skipContactGate: true,
            // The node writes this, not the operator: a burst of faults must not use up, or be
            // refused by, the operator's own message limit.
            sendLimit: 'exempt',
        });
    } catch (err) {
        // The report is best-effort by design. If it cannot be sent the user is unaffected, and a
        // silent catch here is the one place it is correct: the alternative is a failure to report a
        // failure surfacing as a third failure.
        logger.warn('system-fault report could not be sent', { code, error: String(err) });
    }
}

