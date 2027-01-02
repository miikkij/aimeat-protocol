/**
 * @file src/middleware/retry-after.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every JSON answer that refuses a request over a rate limit (429 RATE_LIMITED) carries a
 *   `Retry-After` header (Core 2027-01 HTTP-06). The shared limiter and the services that count with
 *   accountLimiter set it themselves. A limit that a service counts in another way answers through a
 *   plain refusal { status, code, message }, and the header was left out on each of those routes. Here it
 *   is added once, for all of them and for the next one.
 *
 *   THE SECONDS are the ones the refusal names in `error.details` (retry_after_sec, retry_after_seconds).
 *   A refusal that names none is a limit by the minute or a full waiting list, and says 60.
 *   A 429 with another code is left as it is unless it names its seconds: a full list that waits for a
 *   person's decision does not open at a time anyone can name.
 * @structure RETRY_AFTER_DEFAULT_SECONDS · retryAfterOfBody(body) · retryAfterHeader()
 * @usage app.use(retryAfterHeader());   // after the request id, before every limiter
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import type { NextFunction, Request, Response } from 'express';

/** What a refusal that names no time says: the length of a limit counted by the minute. */
export const RETRY_AFTER_DEFAULT_SECONDS = 60;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The seconds a 429 answer with this body should carry, or null when it should carry none. */
export function retryAfterOfBody(body: unknown): number | null {
  if (!isRecord(body)) return null;
  // The node's envelope has { error: { code, details } }; a commerce protocol answers { code } at the top.
  const refusal = isRecord(body.error) ? body.error : body;
  const details = isRecord(refusal.details) ? refusal.details : {};
  const named = [details.retry_after_sec, details.retry_after_seconds].find(v => typeof v === 'number' && Number.isFinite(v));
  if (typeof named === 'number') return Math.max(1, Math.ceil(named));
  return typeof refusal.code === 'string' && refusal.code.toUpperCase() === 'RATE_LIMITED' ? RETRY_AFTER_DEFAULT_SECONDS : null;
}

export function retryAfterHeader() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const originalJson = res.json.bind(res);
    res.json = (body: unknown): Response => {
      if (res.statusCode === 429 && !res.headersSent && !res.getHeader('Retry-After')) {
        const seconds = retryAfterOfBody(body);
        if (seconds !== null) res.setHeader('Retry-After', String(seconds));
      }
      return originalJson(body);
    };
    next();
  };
}
