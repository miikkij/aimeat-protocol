/**
 * @file src/services/node-admin/node-state-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the node's own state once a minute in each process and tells what changed: one
 *   keyed read of the database with the readiness probe's deadline (routes/health.ts), and the mail
 *   transport's last result (services/email/transport-health.ts). A change is one operations event
 *   `node_state` (ops-events.ts), and a change for the worse is the operator alert `node_degraded`
 *   (services/notifications/operator-alerts.ts).
 *
 *   WHAT IT CANNOT DO. A process whose database is down cannot store a bell notification or read who
 *   the operators are, so that alert reaches nobody from this node; the event still leaves to the
 *   targets that take `ops`. A node that is down entirely tells nothing: an outside monitor that
 *   reads GET /v1/health/ready is what notices that.
 * @structure checkNodeState · startNodeStateWatch · stopNodeStateWatch
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { mailTransportHealth } from '../email/transport-health.js';
import { raiseOperatorAlert } from '../notifications/operator-alerts.js';
import { opsEvent } from './ops-events.js';

const CHECK_MS = 60_000;
const STORAGE_PROBE_MS = 2000;
type Part = 'storage' | 'mail';

// process-local: each process checks its own database connection and its own mail transport.
let timer: ReturnType<typeof setInterval> | null = null;
// process-local: what this process last saw of each part, so only a change is told.
const failing = new Map<Part, boolean>();

async function storageAnswers(storage: Storage): Promise<boolean> {
    let probe: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            storage.getOwner('__health_probe__'),
            new Promise((_, reject) => { probe = setTimeout(() => reject(new Error('no answer')), STORAGE_PROBE_MS); }),
        ]);
        return true;
    } catch (err) {
        logger.debug('node state: the database probe got no answer', { error: String(err) });
        return false;
    } finally {
        clearTimeout(probe);
    }
}

/** The mail transport fails when its newest result is a failure: none sent since. */
function mailFails(): boolean {
    const h = mailTransportHealth();
    return !!h.lastFailure && (!h.lastSentAt || h.lastFailure.at > h.lastSentAt);
}

/**
 * Read the node's state once and tell what changed since the last read. Answers the parts that
 * changed, for a test.
 */
export async function checkNodeState(ctx: { storage: Storage; config: AimeatConfig }): Promise<Array<{ part: Part; failing: boolean }>> {
    const now: Record<Part, boolean> = { storage: !(await storageAnswers(ctx.storage)), mail: mailFails() };
    const changed: Array<{ part: Part; failing: boolean }> = [];
    for (const part of ['storage', 'mail'] as const) {
        const was = failing.get(part) ?? false;
        if (was === now[part]) continue;
        failing.set(part, now[part]);
        changed.push({ part, failing: now[part] });
        opsEvent('node_state', now[part] ? 'failed' : 'ok', part);
        if (!now[part]) { logger.info('node state: a part works again', { part }); continue; }
        logger.warn('node state: a part of the node stopped working', { part });
        void raiseOperatorAlert(ctx, 'node_degraded', {
            type: 'security_node_degraded',
            title: part === 'storage' ? 'This server\'s database stopped answering' : 'This server\'s mail transport fails',
            body: part === 'storage'
                ? 'A read of the database got no answer within two seconds. Requests fail until it answers again. Check the database server.'
                : 'The newest mail this server tried to send was refused or did not leave. Verification codes, invitations and alerts by email do not arrive until it works. The admin Email page shows the error.',
            link: part === 'mail' ? '/v1/admin?tab=email' : '/v1/admin?tab=security',
            i18n: { key: part === 'storage' ? 'node_degraded_storage' : 'node_degraded_mail' },
        });
    }
    return changed;
}

/** Read the node's state now and once a minute. */
export function startNodeStateWatch(storage: Storage, config: AimeatConfig): void {
    if (timer) return;
    const ctx = { storage, config };
    // process-local: each process reads its own state once a minute and tells its own changes.
    timer = setInterval(() => { void checkNodeState(ctx).catch(err => logger.warn('node state: the check failed', { error: String(err) })); }, CHECK_MS);
    timer.unref?.();
}

export function stopNodeStateWatch(): void {
    if (timer) { clearInterval(timer); timer = null; }
    failing.clear();
}
