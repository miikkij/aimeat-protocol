/**
 * @file test/helpers/stranger/kinds-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "work": companies, teams, tasks, workflows, schedules, forms, agents and the other things people work with.
 *   Asked by test/e2e-stranger-work.ts. What a route or a tool of the area answers for is in
 *   security/stranger-questions/work.json when no kind asks it.
 * @structure workKinds
 * @usage await askKinds(w, workKinds);
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import type { Kind } from './kind.js';

export const workKinds: Kind[] = [];
