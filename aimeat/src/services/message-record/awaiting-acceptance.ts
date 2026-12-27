/**
 * @file src/services/message-record/awaiting-acceptance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The code a refused message carries when an earlier message of the sender waits for the
 *   recipient's answer (messages.one_until_accepted). The sending services answer it, and the delivery to
 *   another node reads it in that node's answer.
 * @structure AWAITING_ACCEPTANCE
 * @usage import { AWAITING_ACCEPTANCE } from '../message-record/awaiting-acceptance.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial: moved from services/message/account-limits.ts (consumer accounts phase 5).
 */
export const AWAITING_ACCEPTANCE = 'AWAITING_ACCEPTANCE';
