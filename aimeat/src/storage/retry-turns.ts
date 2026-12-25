/**
 * @file src/storage/retry-turns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which waiting rows one round of a retry list takes, for both storage providers
 *   (listOutboundForRetry and listInboundWithAttachments, direct messages). The lists took the oldest
 *   rows of the whole node, so one account with a window full of rows that can not be delivered kept
 *   every other person's rows out of each round (security review portion 59, F-de32764715).
 *
 *   THE RULE. The rows are divided by account, a person and everything that acts in their name. A round
 *   takes the same number of rows from each account, and what an account does not use goes to the
 *   others. The place where an account's rows start moves on from round to round, so each of its rows
 *   has its turn. With more accounts than places, the accounts take turns by groups.
 *
 *   NOTHING IS STORED. The caller counts its rounds, and every number here follows from that count and
 *   from how many accounts wait. Rounds that run beside new and delivered rows can visit a row a little
 *   earlier or later; no row is left out for good.
 * @structure retryTurn(accounts, round, limit)
 * @usage
 *   const { first, skip } = retryTurn(accounts, round, limit);
 *   // account number n (0-based, by name) belongs to this round when n >= first
 *   // row number r (0-based, by age) of an account with `n` rows has the turn ((r - skip) mod n)
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */

export interface RetryTurn {
  /** The first account of this round, by its number in name order; `limit` accounts from there take part. */
  first: number;
  /** How many of its oldest rows an account passes over, counted round its own list. */
  skip: number;
}

/** Where round number `round` (0, 1, 2 …) starts, for `accounts` accounts and a window of `limit` rows. */
export function retryTurn(accounts: number, round: number, limit: number): RetryTurn {
  const n = Math.max(0, Math.floor(round));
  if (accounts <= limit) return { first: 0, skip: n * Math.floor(limit / Math.max(1, accounts)) };
  // One row for each account of the group; every group has had a round before the next rows are taken.
  const groups = Math.ceil(accounts / limit);
  return { first: (n % groups) * limit, skip: Math.floor(n / groups) };
}
