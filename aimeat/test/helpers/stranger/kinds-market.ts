/**
 * @file test/helpers/stranger/kinds-market.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "market": extensions, capabilities, packages for sale, templates, Cultivar parts, Design Book parts, themes and the other things people make for others.
 *   Asked by test/e2e-stranger-market.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/market.json when no kind asks it.
 * @structure marketKinds
 * @usage await askKinds(w, marketKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { Kind } from './kind.js';

export const marketKinds: Kind[] = [];
