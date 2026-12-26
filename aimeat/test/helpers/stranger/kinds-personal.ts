/**
 * @file test/helpers/stranger/kinds-personal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "personal": messages, contacts, chats, notes, shares, AI settings, memory beside the plain key and the other things one person keeps.
 *   Asked by test/e2e-stranger-personal.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/personal.json when no kind asks it.
 * @structure personalKinds
 * @usage await askKinds(w, personalKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { Kind } from './kind.js';

export const personalKinds: Kind[] = [];
