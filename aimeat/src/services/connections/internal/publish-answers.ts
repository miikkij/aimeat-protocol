/**
 * @file publish-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What every publish recipe and recorded write reads out of a provider's answer the
 *   same way: a refusal's own words under a limit, and what a request that ended without an answer
 *   means.
 *
 *   A LOST ANSWER IS NOT A REFUSAL. When no connection was made, nothing left this node and the same
 *   post may be sent again. When the request had left (a timeout, a closed connection, a 502 or 504
 *   from the provider's own gateway, a success whose body cannot be read), the provider may hold the
 *   post. That outcome is `unconfirmed`: it is recorded, it counts, and it is sent again only when
 *   the caller says so (publish-gate.ts).
 * @structure PROVIDER_ANSWER_MAX_BYTES · providerSaid · nothingWasSent · answerWasLost · lostAnswer · webAddress
 * @usage } catch (err) { return lostAnswer('X', err, posting); }
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 54).
 */
import { neverConnected } from '../../../utils/peer-fetch.js';
import { connectRefusal } from '../../../utils/outbound-connect-guard.js';
import { readText, OUTBOUND_READ_MAX_BYTES } from '../../../utils/read-capped.js';
import { logger } from '../../../utils/logger.js';
import type { PublishOutcome } from './publish-types.js';

/** A provider's answer here is a few kilobytes; a reply list is the largest, well under this. */
export const PROVIDER_ANSWER_MAX_BYTES = OUTBOUND_READ_MAX_BYTES;

/** A provider's own words, trimmed to something loggable and showable without dumping a page. */
export async function providerSaid(res: Response, max = 400): Promise<string> {
  try {
    return (await readText(res, PROVIDER_ANSWER_MAX_BYTES)).slice(0, max).replace(/\s+/g, ' ').trim();
  } catch (err) {
    // An unreadable body and an empty one would otherwise produce the same message, and the first
    // is a transport fault while the second is just a terse provider.
    logger.warn('connections: could not read a provider error body', { status: res.status, error: String(err) });
    return '';
  }
}

/** A certificate the connection was refused on: the request was never written to it. */
const CERTIFICATE = /^(CERT_|ERR_TLS_CERT|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED_CERT|UNABLE_TO_(GET_ISSUER|VERIFY_LEAF))/;

/** True when the request ended before anything of it reached the provider. */
export function nothingWasSent(err: unknown): boolean {
  if (neverConnected(err) || connectRefusal(err)) return true;
  // safeFetch's own refusal of an address (utils/url-validator.ts). One about a redirect comes after
  // the provider got the request.
  const message = (err as Error | undefined)?.message ?? '';
  if (message.startsWith('Fetch blocked:') && !message.includes('redirect')) return true;
  let e = err as { code?: unknown; cause?: unknown } | undefined;
  for (let depth = 0; depth < 4 && e && typeof e === 'object'; depth++) {
    if (typeof e.code === 'string' && CERTIFICATE.test(e.code)) return true;
    e = e.cause as typeof e;
  }
  return false;
}

/** A gateway in front of the provider answered that the provider itself did not: 502 and 504. */
export function answerWasLost(status: number): boolean {
  return status === 502 || status === 504;
}

/**
 * The outcome of a request that ended without a readable answer. `posting` is true from the moment
 * the request that makes the post public is sent; before it, or when nothing left this node, the
 * post is a plain failure and may be sent again. `notReached` is the sentence for that case.
 */
export function lostAnswer(platform: string, err: unknown, posting: boolean, notReached = `could not reach ${platform}`): PublishOutcome {
  const why = (err as Error | undefined)?.message ?? String(err);
  if (!posting || nothingWasSent(err)) return { ok: false, permanent: false, reason: `${notReached}: ${why}` };
  return {
    ok: false, permanent: false, unconfirmed: true,
    reason: `${platform} did not confirm the post (${why}), so it may be public. Look at the account before you send it again`,
  };
}

/** `value` when it is a web address a page can link to, or ''. */
export function webAddress(value: unknown): string {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : '';
}
