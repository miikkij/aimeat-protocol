/**
 * @file test/e2e-stranger-market.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger is told of the closed things of area "market": exactly what they are told of
 *   things that do not exist, over REST and MCP. The kinds are test/helpers/stranger/kinds-market.ts, the
 *   method is test/helpers/stranger/kind.ts and test/e2e-stranger-answers.ts.
 * @structure one test per kind · alice's own writes
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-stranger-market
 *   STRANGER_KINDS=<name>,<name> keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { finish } from './helpers/harness.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { marketKinds } from './helpers/stranger/kinds-market.js';
import { openWorld } from './helpers/stranger/world.js';

console.log('\n=== What a stranger is told of a closed thing and of a made-up one: market ===\n');

const w = await openWorld('sk');
await askKinds(w, marketKinds);
await askWritesAsOwner(w, marketKinds);

finish();
