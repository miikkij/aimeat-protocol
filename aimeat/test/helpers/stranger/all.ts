/**
 * @file test/helpers/stranger/all.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every kind the stranger suites ask about, by area. One area is one file of kinds, one
 *   suite and one file of answers under security/stranger-questions/. scripts/check-stranger-questions.ts
 *   reads this list, so a kind that is not here asks nothing as far as the check knows.
 * @structure strangerKinds
 * @usage for (const [area, kinds] of Object.entries(strangerKinds)) ...
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { Kind } from './kind.js';
import { coreKinds } from './kinds-core.js';
import { marketKinds } from './kinds-market.js';
import { moneyKinds } from './kinds-money.js';
import { networkKinds } from './kinds-network.js';
import { personalKinds } from './kinds-personal.js';
import { workKinds } from './kinds-work.js';

export const strangerKinds: Record<string, Kind[]> = {
    core: coreKinds, work: workKinds, market: marketKinds, money: moneyKinds, network: networkKinds, personal: personalKinds,
};
