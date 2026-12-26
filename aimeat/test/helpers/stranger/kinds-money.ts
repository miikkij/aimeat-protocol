/**
 * @file test/helpers/stranger/kinds-money.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "money": invoices, checkouts, offerings, agreements, customer checks, documents to sign and the other things of trade and duty.
 *   Asked by test/e2e-stranger-money.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/money.json when no kind asks it.
 * @structure moneyKinds
 * @usage await askKinds(w, moneyKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { Kind } from './kind.js';
import { bookKinds } from './kinds-money-books.js';
import { dutyKinds } from './kinds-money-duty.js';
import { tradeKinds } from './kinds-money-trade.js';

export const moneyKinds: Kind[] = [...bookKinds, ...dutyKinds, ...tradeKinds];
