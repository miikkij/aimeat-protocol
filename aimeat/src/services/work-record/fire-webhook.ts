/**
 * @file fire-webhook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sends a work item's change to the address its requester gave, and keeps the log of the
 *     last ones.
 * @structure WebhookLogEntry · webhookLog · MAX_WEBHOOK_LOG · fireWebhook
 * @usage import { WebhookLogEntry } from '../work-record/fire-webhook.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from work/lifecycle.ts unchanged (folder boundaries, phase 4).
 */
import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';

/** Webhook delivery log entry (in-memory, recent deliveries only). */
export interface WebhookLogEntry {
    url: string;
    trackingCode: string;
    event: string;
    attempt: number;
    status: 'success' | 'failed' | 'retrying';
    httpStatus?: number;
    error?: string;
    timestamp: string;
}

export const webhookLog: WebhookLogEntry[] = [];

const MAX_WEBHOOK_LOG = 500;

/**
 * Webhook POST with exponential backoff (§10.7).
 * Retries up to maxRetries times with delays: 1s, 2s, 4s, 8s, 16s, ...
 */
export function fireWebhook(url: string, payload: Record<string, unknown>, maxRetries: number): void {
    const body = JSON.stringify(payload);
    const event = (payload.event as string) ?? 'unknown';
    const trackingCode = (payload.tracking_code as string) ?? '';
    const doFetch = (attempt: number) => {
        // safeFetch validates the URL AND re-validates every redirect hop (throws `Fetch blocked: …` on a
        // blocked host/hop), so a caller-supplied webhook URL cannot 3xx-bounce to an internal target.
        // A blocked URL surfaces in the .catch below alongside network errors (both = a failed delivery).
        safeFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            signal: AbortSignal.timeout(10_000),
        }).then(resp => {
            const entry: WebhookLogEntry = {
                url, trackingCode, event, attempt,
                status: resp.ok ? 'success' : 'failed',
                httpStatus: resp.status,
                timestamp: new Date().toISOString(),
            };
            if (!resp.ok && attempt < maxRetries) {
                entry.status = 'retrying';
            }
            webhookLog.push(entry);
            if (webhookLog.length > MAX_WEBHOOK_LOG) webhookLog.splice(0, webhookLog.length - MAX_WEBHOOK_LOG);
            if (!resp.ok && attempt < maxRetries) {
                const delay = Math.pow(2, attempt - 1) * 1000;
                setTimeout(() => doFetch(attempt + 1), delay);
            }
        }).catch(err => {
            const entry: WebhookLogEntry = {
                url, trackingCode, event, attempt,
                status: attempt < maxRetries ? 'retrying' : 'failed',
                error: String(err),
                timestamp: new Date().toISOString(),
            };
            webhookLog.push(entry);
            if (webhookLog.length > MAX_WEBHOOK_LOG) webhookLog.splice(0, webhookLog.length - MAX_WEBHOOK_LOG);
            logger.warn(`Webhook delivery failed (attempt ${attempt}/${maxRetries})`, { url, error: String(err) });
            if (attempt < maxRetries) {
                const delay = Math.pow(2, attempt - 1) * 1000;
                setTimeout(() => doFetch(attempt + 1), delay);
            }
        });
    };
    doFetch(1);
}
