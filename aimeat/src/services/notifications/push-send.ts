/**
 * @file src/services/notifications/push-send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One web push to one device, and what a failed one does to the device's registration.
 *   Both senders use it: a person's own devices (services/notifications/push.ts) and the devices of a personal node
 *   (services/personal-node/mailbox-notification.ts).
 *
 *   web-push builds, encrypts and signs the request (generateRequestDetails); the request leaves
 *   through safeFetch, so the address is checked when the socket opens, a redirect is not followed,
 *   and the exchange has a deadline and a ceiling on the reply. The library's own sendNotification has
 *   none of these, and the endpoint is an address the account chose.
 * @structure
 *   - PUSH_SEND_TIMEOUT_MS, PUSH_REPLY_MAX_BYTES, PUSH_FAILING_MIN_MS
 *   - PushSendError: `statusCode` and `body` of a refusal, `unreached` when nothing answered at all
 *   - sendWebPush(webpush, target, wire, ttlSeconds)
 *   - settlePushFailure(err, maxFailures, device): what happens to the registration
 * @usage
 *   try { await sendWebPush(webpush, sub, wire, 86400); } catch (err) { await settlePushFailure(err, max, device); }
 * @version-history
 *   v1.0.1 -- 2026-12-23 -- A push that meets a kept connection the push service has closed is sent once
 *     more. The notice was lost, and the device got a failure it had not earned.
 *   v1.0.0 -- 2026-12-22 -- Initial (security review portion 32, F-bdb03560f2, F-c2ad8746e3; coherence C6).
 */
import type { WebPushError } from 'web-push';
import { readBodyPrefix } from '../../utils/read-capped.js';
import { isStaleConnection } from '../../utils/stale-connection.js';
import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';

/** The whole exchange with a push service, connection and reply together. */
export const PUSH_SEND_TIMEOUT_MS = 10_000;
/** The part of a refusal that is read. Push services answer with a short JSON reason. */
export const PUSH_REPLY_MAX_BYTES = 4 * 1024;
/**
 * How long a person's device must have failed without one delivery before the count removes it. An
 * outage of a push service, or a wrong AIMEAT_VAPID_SUBJECT on this node, fails every device of that
 * service, and a removed device tells its person nothing: their notices only stop.
 */
export const PUSH_FAILING_MIN_MS = 7 * 24 * 3600_000;

export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }

/** What this module needs of the web-push library, with the VAPID details already set on it. */
export type WebPushBuilder = Pick<typeof import('web-push'), 'generateRequestDetails'>;

/** A push that was not accepted. `statusCode` and `body` carry the names web-push's own error uses. */
export class PushSendError extends Error implements Partial<Pick<WebPushError, 'statusCode' | 'body'>> {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly body?: string,
    /** No connection was made: this node's network or the name service, which says nothing about the device. */
    readonly unreached = false,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'PushSendError';
  }
}

/** The system codes of a connection that never left this node or found no address. */
const UNREACHED_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH']);

function isUnreached(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; depth < 4 && e && typeof e === 'object'; depth++) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === 'string' && UNREACHED_CODES.has(code)) return true;
    if (typeof message === 'string' && message.includes('DNS resolution')) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** Send `wire` to one device. Resolves when the push service accepted it, throws PushSendError otherwise. */
export async function sendWebPush(
  webpush: WebPushBuilder, target: PushTarget, wire: string, ttlSeconds: number,
): Promise<void> {
  let resp: Response;
  try {
    const request = webpush.generateRequestDetails(
      { endpoint: target.endpoint, keys: { p256dh: target.keys.p256dh, auth: target.keys.auth } }, wire, { TTL: ttlSeconds },
    );
    // web-push speaks TLS only, whatever the endpoint's scheme says; fetch would speak plain HTTP.
    if (new URL(request.endpoint).protocol !== 'https:') throw new Error('A push endpoint has an https address');
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      // fetch sets the length of the body itself.
      if (name.toLowerCase() !== 'content-length') headers[name] = String(value);
    }
    // One deadline for both tries.
    const signal = AbortSignal.timeout(PUSH_SEND_TIMEOUT_MS);
    const post = () => safeFetch(request.endpoint, {
      method: 'POST', headers, body: new Uint8Array(request.body), maxRedirects: 0, signal,
    });
    // The push service closes a kept connection after some idle seconds, and a push that leaves on it
    // at that moment is lost. It is sent once more; a second reset is a failure of the service.
    resp = await post().catch((err: unknown) => {
      if (!isStaleConnection(err)) throw err;
      return post();
    });
  } catch (err) {
    const cause = (err as { cause?: { message?: string } }).cause?.message;
    throw new PushSendError(`${String(err)}${cause ? ` (${cause})` : ''}`, undefined, undefined, isUnreached(err), { cause: err });
  }
  if (resp.ok) {
    await resp.body?.cancel().catch((err: unknown) => { logger.debug('push: the reply of an accepted push was not closed', { error: String(err) }); });
    return;
  }
  // A reply that breaks off or passes the deadline still leaves the status, which decides what follows.
  const body = await readBodyPrefix(resp, PUSH_REPLY_MAX_BYTES).then(b => b.toString('utf8')).catch((err: unknown) => {
    logger.debug('push: the reason of a refusal was not read', { status: resp.status, error: String(err) });
    return '';
  });
  throw new PushSendError('Received unexpected response code', resp.status, body);
}

export type PushFailureOutcome = 'gone' | 'worn-out' | 'kept';

/**
 * What a failed push does to the device: 404 and 410 say the registration is gone, so it is removed;
 * every other failure counts, and a device that failed `maxFailures` times in a row is removed.
 * `count` stores one more failure and answers how many in a row that makes.
 */
export async function settlePushFailure(
  err: unknown, maxFailures: number,
  device: { remove(): Promise<unknown>; count(): Promise<{ failures: number; since: string | null }> },
): Promise<{ outcome: PushFailureOutcome; failures: number | null }> {
  const statusCode = (err as { statusCode?: number }).statusCode;
  if (statusCode === 404 || statusCode === 410) {
    await device.remove();
    return { outcome: 'gone', failures: null };
  }
  const { failures, since } = await device.count();
  if (failures >= maxFailures && (!since || Date.now() - Date.parse(since) >= PUSH_FAILING_MIN_MS)) {
    await device.remove();
    return { outcome: 'worn-out', failures };
  }
  return { outcome: 'kept', failures };
}
