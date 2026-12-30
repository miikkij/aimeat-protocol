/**
 * @file src/services/app-access/access-code.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of an app's access code. The code was compared with a plain `!==` in five
 *   places (the app read, POST .../open, the fork gate, the config read and the app-store purchase
 *   gate) and no wrong code was counted, so a four-digit code fell to the node's general request rate
 *   in about a minute (security review portion 22, F-b23b94a075, C4, Q2).
 *
 *   THE RULE. Each place asks appCodeMatches after it has passed the app's owner and the operator, so
 *   neither is ever counted. A wrong code counts against the caller and against the app, in fifteen
 *   minutes: past ten the caller is refused (`too-many`) until the window ends, the right code
 *   included; past ten on the app every check on it waits before the comparison (utils/guess-delay.ts),
 *   so guessing from many addresses slows and the right code still opens for everyone else. The
 *   caller is its network address as every rate limit counts it (an IPv6 address as its /64), or,
 *   for a call with no address (an MCP tool), its owner's account. A call that sends no code is no
 *   guess and is not counted. The comparison is of SHA-256 digests in constant time.
 * @structure APP_CODE_TRIES · AppCodeGuesser · AppCodeAnswer · appCodeMatches(app, offered, guesser)
 * @usage
 *   const answer = await appCodeMatches(app, code, limitCallerOf(req));
 *   if (answer === 'too-many') return res.status(429).json(error(nodeId, 'TOO_MANY_TRIES', APP_CODE_TOO_MANY));
 * @version-history
 *   2026-12-30 — The code is compared in its composed Unicode form (security review portion 98).
 *   2026-12-24 — A guess made through invoke counts to the caller's account (middleware/rate-limit.ts
 *     limitCallerOf; security review portion 53, F-b5e77c3180).
 *   2026-12-16 — Initial (security review portion 22, F-b23b94a075).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { AppRecord } from '../../storage/interface.js';
import { ipRateKey, type LimitCaller } from '../../middleware/rate-limit.js';
import { checkGuessedSecret } from '../../utils/guess-delay.js';

/** Wrong codes per caller, and per app, in APP_CODE_WINDOW_MS before the limit applies. */
export const APP_CODE_TRIES = 10;
const APP_CODE_WINDOW_MS = 15 * 60_000;
const APP_CODE_KIND = 'app-access-code';

/** The refusal text for a caller past its limit. */
export const APP_CODE_TOO_MANY = 'Too many wrong access codes. Wait 15 minutes and try again.';

/** Who guesses: the request's address, or the account of a call that has none. A route gives limitCallerOf(req). */
export type AppCodeGuesser = LimitCaller;

/** `none`: no code was sent; `match`: the right one; `wrong`: counted; `too-many`: the caller is past its limit. */
export type AppCodeAnswer = 'none' | 'match' | 'wrong' | 'too-many';

/** Of the composed Unicode form: two devices need not write a letter with a mark the same way. */
const digest = (s: string): Buffer => createHash('sha256').update(s.normalize('NFC'), 'utf8').digest();

/**
 * Whether `offered` is the access code of `app`, counted as the file header says. An app with no
 * code answers `match`. Ask it only for a caller the owner's and the operator's pass did not admit.
 */
export async function appCodeMatches(
  app: Pick<AppRecord, 'ownerName' | 'filename' | 'accessCode'>, offered: unknown, guesser: AppCodeGuesser,
): Promise<AppCodeAnswer> {
  if (!app.accessCode) return 'match';
  if (typeof offered !== 'string' || offered === '') return 'none';
  const callerKey = guesser.address ? `addr:${ipRateKey(guesser.address)}` : guesser.account ? `acct:${guesser.account}` : null;
  const code = app.accessCode;
  return checkGuessedSecret({
    kind: APP_CODE_KIND, windowMs: APP_CODE_WINDOW_MS,
    item: { key: `app:${app.ownerName}/${app.filename}`, limit: APP_CODE_TRIES },
    caller: callerKey ? { key: callerKey, limit: APP_CODE_TRIES } : null,
  }, () => timingSafeEqual(digest(offered), digest(code)));
}
