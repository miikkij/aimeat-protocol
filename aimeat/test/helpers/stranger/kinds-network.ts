/**
 * @file test/helpers/stranger/kinds-network.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "network": servers, connections, secrets, sign-in, ecosystem apps, computers and the other things that link an account to something outside it.
 *   Asked by test/e2e-stranger-network.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/network.json when no kind asks it.
 * @structure networkKinds
 * @usage await askKinds(w, networkKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { Kind } from './kind.js';

export const networkKinds: Kind[] = [];
