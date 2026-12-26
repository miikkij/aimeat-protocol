/**
 * @file test/e2e-stranger-personal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger is told of the closed things of area "personal": exactly what they are told of
 *   things that do not exist, over REST and MCP. The kinds are test/helpers/stranger/kinds-personal.ts, the
 *   method is test/helpers/stranger/kind.ts and test/e2e-stranger-answers.ts.
 * @structure one test per kind · alice's own writes
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-stranger-personal
 *   STRANGER_KINDS=<name>,<name> keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { finish } from './helpers/harness.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { personalKinds } from './helpers/stranger/kinds-personal.js';
import { openWorld } from './helpers/stranger/world.js';

console.log('\n=== What a stranger is told of a closed thing and of a made-up one: personal ===\n');

const w = await openWorld('sp');
await askKinds(w, personalKinds);
await askWritesAsOwner(w, personalKinds);

finish();
