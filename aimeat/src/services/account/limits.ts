/**
 * @file src/services/account/limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How often one ACCOUNT may do an expensive thing, counted in the service every surface
 *   calls, so a REST route, an MCP tool and a scheduled run draw on one allowance.
 *
 *   WHY. The October 2026 audit found these limits on REST routes only (secaudit 2026-10, C5): a mail
 *   send, an emailed invitation and an AI call each had a path limiter, and the MCP tools that do the
 *   same work never pass the path, so an agent sent without one. The path limiter also counts per
 *   principal, so an owner with N agents had N allowances. Counted here, per owner GHII, an owner and
 *   every agent and app acting for them share one allowance. The pattern is services/message-record/send-limit.ts.
 *
 *   WHAT IS NOT COUNTED. Work the node does itself (an install set inviting the people it names)
 *   passes `exempt`; the caller says why.
 *
 *   AI CALLS. An AI call that a person or an agent starts directly (a REST route or an MCP tool) is
 *   counted in the AI service function both call, against `config.rateLimits.openrouter` (the number
 *   the REST path limiter had). Node-internal AI work (a schedule, a workflow step, a refinery batch,
 *   a classifier, a background job's run, a provider test's inner call) passes `limit: 'exempt'`,
 *   because it is not one request per call and the limit would break a batch. An extension's
 *   `ctx.ai.start` and `ctx.ai.fn` are paid by its installer and counted in a bucket of their own, per
 *   extension and calling account (rate_limits.extension_ai_call, takeExtensionAiCallOnNode): an action
 *   is a request anyone the extension admits can make, and counted against the installer's own
 *   allowance it let another account use up the installer's chat (Jouni, 2026-12-15; u005 lead). Only a
 *   chain's continuation is exempt, its first start having been counted.
 *   ACROSS PROCESSES. Each limiter has an `OnNode` form that counts in the node's storage
 *   (services/ephemeral-claims.ts) and a synchronous form that counts in this process (takeMailSend,
 *   takeInviteEmail, takeAiCall, requireAiCallTurn), with the same window, limit and answer; with no
 *   storage registered both count in one place. The services call the `OnNode` forms, so N processes of
 *   one node allow each limit once, not N times (codebase analysis 2026-11-03, high-availability
 *   report section 2d).
 *   A BLOCK OF MAIL SENDING. The usage watch can block an account's mail (usage-watch-record/steps-enforce.ts
 *   mailHold). A mail turn and an emailed-invitation turn are refused with ACTION_BLOCKED while it
 *   holds, before anything is counted, so every sender that takes a turn is held by the same block.
 * @structure MailHeldRefusal · MailTurn · mailRefusalStatus · AccountLimitRefusal · AccountLimiter · accountLimiter(kind, limit, sentence) ·
 *   MAIL_SEND_LIMIT · INVITE_EMAIL_LIMIT · mailSendLimit · inviteEmailLimit · takeMailSend · takeMailSendOnNode ·
 *   takeBookingMailOnNode · releaseBookingMailOnNode · takeInviteEmail · takeInviteEmailOnNode · takeInviteNameOnNode · AiCallLimitMark · AI_CALL_DEFAULT_LIMIT · takeAiCall ·
 *   takeAiCallOnNode · requireAiCallTurn · requireAiCallTurnOnNode · takeExtensionAiCallOnNode · retryAfterOf
 * @usage
 *   const turn = await takeMailSendOnNode(senderGhii);
 *   if (!turn.ok) return refuse(429, turn.code, turn.message);
 *   await requireAiCallTurnOnNode(config, gaii, opts.limit);   // throws AiCompletionError RATE_LIMITED 429
 * @version-history
 *   2026-12-26 — takeBookingMailOnNode: the confirmation mails of an account's companies share one limit and
 *     its mail block holds them (security review portion 79, F-7c1376479e). A mail that did not leave gives
 *     its turn back (releaseBookingMailOnNode).
 *   2026-12-24 — takeMailSend and takeInviteEmail, in both forms, refuse an account whose mail sending the
 *     usage watch blocks (security review, item 49.4; Jouni, 2026-12-24).
 *   2026-12-22 — takeInviteNameOnNode: an organism's named invitations and direct adds, which put a notice
 *     into another person's feed (services/invitations.ts; security review portion 37, F-cd8bb6df68).
 *   2026-12-15 — An extension's AI calls count in a bucket per extension and calling account
 *     (takeExtensionAiCallOnNode, rate_limits.extension_ai_call), no longer in the installer's own
 *     allowance; the installer still pays. accountLimiter takes what its count is keyed on (u005 lead).
 *   v1.3.0 — 2026-12-10 — The mail send and emailed-invitation limits are settings
 *     (rate_limits.mail_send, rate_limits.invite_email; config/usage-limits.ts), read on every call.
 *     MAIL_SEND_LIMIT and INVITE_EMAIL_LIMIT are their defaults.
 *   v1.2.0 — 2026-11-04 — The `OnNode` forms count in the node's storage, and the services call them
 *     (codebase analysis 2026-11-03, HA stage 2).
 *   v1.1.1 — 2026-10-06 — The header names the extension start as counted (secaudit 2026-10 follow-up, A5).
 *   v1.1.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *   v1.0.0 — 2026-10-05 — Initial (secaudit 2026-10, C5).
 */
import type { RateLimitTier } from '../../config-types.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { rateTakeOf, type RateTake } from '../rate-buckets.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { windowCounter } from '../ephemeral-claims.js';
import { USAGE_LIMIT_DEFAULTS, usageLimit } from '../../config/usage-limits.js';
import { holdMessage, mailHold } from '../usage-watch-record/steps-enforce.js';

/** The answer when the account has used its allowance for this window. */
export interface AccountLimitRefusal {
  ok: false;
  code: 'RATE_LIMITED';
  /** Whole seconds until the window ends: the value a Retry-After carries. */
  retryAfterSec: number;
  message: string;
}

export type AccountTurn = { ok: true; account: string } | AccountLimitRefusal;

/** The answer while a step of the usage watch blocks the account's mail sending. */
export interface MailHeldRefusal {
  ok: false;
  code: 'ACTION_BLOCKED';
  /** A block ends when the operator says or its time is over, never by waiting out a window. */
  retryAfterSec?: undefined;
  message: string;
}

/** A turn of a mail or of an emailed invitation. */
export type MailTurn = AccountTurn | MailHeldRefusal;

/** The HTTP status of a refused mail turn: 403 for a block, 429 for a used allowance. */
export const mailRefusalStatus = (refused: AccountLimitRefusal | MailHeldRefusal): 403 | 429 => (refused.code === 'ACTION_BLOCKED' ? 403 : 429);

/** The refusal when the usage watch blocks this principal's mail sending, or null. */
export function mailHeld(principal: string): MailHeldRefusal | null {
  const hold = mailHold(principal);
  return hold ? { ok: false, code: 'ACTION_BLOCKED', message: holdMessage(hold) } : null;
}

/**
 * A limiter for one kind of act. Called, it counts one against the principal's account across every
 * process of the node, in the node's storage (services/ephemeral-claims.ts windowCounter, under
 * `kind`), and answers the turn or the refusal with `sentence(max, seconds)` as its message. `here`
 * counts the same way in this process's memory, which is also where the node-wide form counts when
 * no storage is registered, so the two forms share one count there.
 *
 * The window is the one services/rate-buckets.ts keeps: it starts at the first call and a call after
 * its end starts a new one. The key names the window and the limit, so a changed number starts a new
 * count (the operator can change the AI call limit while the node runs, config/overrides.ts).
 */
export interface AccountLimiter {
  (principal: string): Promise<AccountTurn>;
  here(principal: string): AccountTurn;
  /** Give back one turn the node-wide form counted, for an act that did not happen. */
  release(principal: string): Promise<void>;
}

export function accountLimiter(
  kind: string,
  limitOrRead: { windowMs: number; max: number } | (() => { windowMs: number; max: number }),
  sentence: (max: number, retryAfterSec: number) => string,
  /** What the count is keyed on: the principal's account, unless a limiter keys a bucket of its own. */
  accountOf: (principal: string) => string = ownerGhiiOf,
): AccountLimiter {
  const counter = windowCounter(kind);
  // Read on every call, so a limit the operator saves takes effect on the next one.
  const read = typeof limitOrRead === 'function' ? limitOrRead : () => limitOrRead;
  const keyOf = (account: string, limit: { windowMs: number; max: number }): string => `${limit.windowMs}:${limit.max}:${account}`;
  // A window ends when now passes its end (rate-buckets.ts): staleBefore now.
  const answer = (account: string, c: { count: number; expiresAt: number }, now: number, max: number): AccountTurn =>
    turnOf(account, rateTakeOf(c.count, c.expiresAt, max, now), max, sentence);
  const onNode = async (principal: string): Promise<AccountTurn> => {
    const account = accountOf(principal);
    const limit = read();
    const now = Date.now();
    return answer(account, await counter.bump(keyOf(account, limit), { windowMs: limit.windowMs, now, staleBefore: now }), now, limit.max);
  };
  return Object.assign(onNode, {
    here(principal: string): AccountTurn {
      const account = accountOf(principal);
      const limit = read();
      const now = Date.now();
      return answer(account, counter.here.bump(keyOf(account, limit), { windowMs: limit.windowMs, now, staleBefore: now }), now, limit.max);
    },
    release: (principal: string): Promise<void> => counter.release(keyOf(accountOf(principal), read())),
  });
}

function turnOf(account: string, counted: RateTake, max: number, sentence: (max: number, retryAfterSec: number) => string): AccountTurn {
  if (counted.ok) return { ok: true, account };
  return { ok: false, code: 'RATE_LIMITED', retryAfterSec: counted.retryAfterSec, message: sentence(max, counted.retryAfterSec) };
}

/** Mail sent out through a connected account or the node's own sender: the default of
 *  rate_limits.mail_send (AIMEAT_RL_MAIL_SEND), per account and on every surface. */
export const MAIL_SEND_LIMIT = USAGE_LIMIT_DEFAULTS.mailSend;

/** Invitations sent by email (an organism's, an app member list's): the default of
 *  rate_limits.invite_email (AIMEAT_RL_INVITE_EMAIL). */
export const INVITE_EMAIL_LIMIT = USAGE_LIMIT_DEFAULTS.inviteEmail;

/** The mail send limit the node runs now: the operator's number, or the default. */
export const mailSendLimit = (): { windowMs: number; max: number } => usageLimit('mailSend');
/** The emailed-invitation limit the node runs now. */
export const inviteEmailLimit = (): { windowMs: number; max: number } => usageLimit('inviteEmail');

const mailSentence = (max: number, s: number): string =>
  `This account has sent ${max} emails in the last minute, which is the most one account may send. Try again in ${s} seconds. The node's operator sets this number (rate_limits.mail_send).`;
const inviteSentence = (max: number, s: number): string =>
  `This account has sent ${max} email invitations in the last ten minutes, which is the most one account may send. Try again in ${s} seconds. The node's operator sets this number (rate_limits.invite_email).`;

const mailLimiter = accountLimiter('limit:mail-send', mailSendLimit, mailSentence);
const inviteLimiter = accountLimiter('limit:invite-email', inviteEmailLimit, inviteSentence);
const inviteNameLimiter = accountLimiter('limit:invite-name', () => usageLimit('inviteName'), (max, s) =>
  `This account has invited or added ${max} people by name in the last ten minutes, which is the most one account may. Try again in ${s} seconds. The node's operator sets this number (rate_limits.invite_name).`);

/** One mail sent, counted in this process only. The services count with takeMailSendOnNode. */
export const takeMailSend = (principal: string): MailTurn => mailHeld(principal) ?? mailLimiter.here(principal);
/** One mail sent, counted across every process of the node. */
export const takeMailSendOnNode = async (principal: string): Promise<MailTurn> => mailHeld(principal) ?? mailLimiter(principal);

const bookingMailLimiter = accountLimiter('limit:booking-mail', mailSendLimit, (_max, s) =>
  `This company has sent all the confirmation emails it may send in a minute. Try again in ${s} seconds.`);
/**
 * One booking confirmation link mailed for a company of this account, over all of its companies. The
 * number is rate_limits.mail_send and the count is a bucket of its own, because a visitor with no account
 * starts these mails: counted with the account's own, a stranger could use up the owner's mail. The words
 * go to that visitor, so they say nothing about the account. A refused turn leaves no count, and a mail
 * that did not leave gives its turn back with releaseBookingMailOnNode: the count is the mails sent.
 */
export async function takeBookingMailOnNode(ownerGhii: string): Promise<MailTurn> {
  const held = mailHeld(ownerGhii);
  if (held) return held;
  const turn = await bookingMailLimiter(ownerGhii);
  if (!turn.ok) await bookingMailLimiter.release(ownerGhii);
  return turn;
}
/** Give back the turn of a booking confirmation mail that did not leave. */
export const releaseBookingMailOnNode = (ownerGhii: string): Promise<void> => bookingMailLimiter.release(ownerGhii);

/** One emailed invitation, counted in this process only. The services count with takeInviteEmailOnNode. */
export const takeInviteEmail = (principal: string): MailTurn => mailHeld(principal) ?? inviteLimiter.here(principal);
/** One emailed invitation, counted across every process of the node. */
export const takeInviteEmailOnNode = async (principal: string): Promise<MailTurn> => mailHeld(principal) ?? inviteLimiter(principal);
/** One person invited to an organism by name or added to it directly, counted across every process of the node. */
export const takeInviteNameOnNode = (principal: string): Promise<AccountTurn> => inviteNameLimiter(principal);

/**
 * What an AI service is told about the limit. `'exempt'` is node-internal work (see the file
 * header); absent, the service counts the call against the account.
 */
export type AiCallLimitMark = 'exempt';

/** The number config.ts gives `rateLimits.openrouter` when AIMEAT_RL_OPENROUTER is unset; used only
 *  when a caller hands in a config without the tier (a partial config in a unit test). */
export const AI_CALL_DEFAULT_LIMIT = { windowMs: 60_000, max: 30 } as const;

/** The config shape the AI call limit reads: only the one tier. */
export interface AiCallLimitConfig { rateLimits?: { openrouter?: RateLimitTier } }

/**
 * Count one AI call, started on a request, against the principal's account. The limit is
 * `config.rateLimits.openrouter` (AIMEAT_RL_OPENROUTER, 30 a minute by default).
 */
export function takeAiCall(config: AiCallLimitConfig, principal: string): AccountTurn {
  return aiCallLimiter(config).here(principal);
}

/** takeAiCall counted across every process of the node, under the same limit and in the same count. */
export function takeAiCallOnNode(config: AiCallLimitConfig, principal: string): Promise<AccountTurn> {
  return aiCallLimiter(config)(principal);
}

const aiCallSentence = (m: number, s: number): string =>
  `This account has started ${m} AI calls in the last minute, which is the most one account may start. Try again in ${s} seconds.`;

/** The limiter for the configured AI call limit. Its key names the window and the limit, so a new
 *  number (the operator can change it while the node runs, config/overrides.ts) starts a new count. */
function aiCallLimiter(config: AiCallLimitConfig): AccountLimiter {
  const { windowMs, max } = config.rateLimits?.openrouter ?? AI_CALL_DEFAULT_LIMIT;
  return accountLimiter('limit:ai-call', { windowMs, max }, aiCallSentence);
}

/** The refusal requireAiCallTurn throws. */
function aiCallRefusal(turn: AccountLimitRefusal): AiCompletionError {
  return new AiCompletionError(turn.code, 429, turn.message, { retry_after_sec: turn.retryAfterSec });
}

/**
 * The AI services' own question: count the call unless it is `'exempt'`, and throw the refusal as
 * AiCompletionError RATE_LIMITED 429 with `details.retry_after_sec`, which every AI route and MCP
 * tool already answers. Called before anything is written or spent. Counts in this process only; the
 * services ask requireAiCallTurnOnNode.
 */
export function requireAiCallTurn(
  config: AiCallLimitConfig, principal: string, mark: AiCallLimitMark | undefined,
): void {
  if (mark === 'exempt') return;
  const turn = takeAiCall(config, principal);
  if (!turn.ok) throw aiCallRefusal(turn);
}

/** requireAiCallTurn counted across every process of the node. */
export async function requireAiCallTurnOnNode(
  config: AiCallLimitConfig, principal: string, mark: AiCallLimitMark | undefined,
): Promise<void> {
  if (mark === 'exempt') return;
  const turn = await takeAiCallOnNode(config, principal);
  if (!turn.ok) throw aiCallRefusal(turn);
}

const extensionAiSentence = (m: number, s: number): string =>
  `This extension has started ${m} AI calls for your account in the last minute, which is the most it may start for one account. Try again in ${s} seconds. The node's operator sets this number (rate_limits.extension_ai_call).`;

const extensionAiLimiter = accountLimiter('limit:ai-call-extension', () => usageLimit('extensionAiCall'), extensionAiSentence, key => key);

/**
 * Count one AI call an extension starts, in the bucket of that extension and the calling account
 * (rate_limits.extension_ai_call), never in the installer's own allowance: the installer still pays,
 * but a caller cannot use up the installer's chat (Jouni, 2026-12-15). `installerGhii` is whose
 * extension it is, `caller` the principal that invoked the action; the caller's account is the key, so
 * an account's agents share one bucket per extension.
 */
export function takeExtensionAiCallOnNode(installerGhii: string, extName: string, caller: string): Promise<AccountTurn> {
  return extensionAiLimiter(`${ownerGhiiOf(installerGhii)}\u0000${extName}\u0000${ownerGhiiOf(caller)}`);
}

/** The Retry-After seconds of an AI call refusal, for the route that answers it; undefined otherwise. */
export function retryAfterOf(e: unknown): number | undefined {
  if (!(e instanceof AiCompletionError) || e.code !== 'RATE_LIMITED') return undefined;
  const s = e.details?.retry_after_sec;
  return typeof s === 'number' ? s : undefined;
}
