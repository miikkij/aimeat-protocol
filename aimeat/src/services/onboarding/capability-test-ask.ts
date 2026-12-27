/**
 * @file src/services/onboarding/capability-test-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Asking an agent to take its capability test: the agent gets the test as a task, which
 *   wakes it as any task does. One function behind POST /v1/agents/:name/hello-test/request and
 *   aimeat_hello_test { action: "request" }.
 *
 *   WHO. The owner in person, and another agent of the owner holding agent:write (Jouni, 2026-12-25;
 *   it was the owner's alone). The text of the task is the node's own (HELLO_TEST_TASK), so the ask
 *   gives the agent no other work. The agent itself needs no ask: it starts its test with "start".
 * @structure CapabilityTestAskOutcome · askForCapabilityTest(deps, caller, identifier)
 * @usage const out = await askForCapabilityTest({ storage, config }, caller, 'worker');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Extracted from routes/agents/hello-test.ts, with the agent caller added
 *     (security review, item E1.3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { agentGaiiFromIdentifier } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';
import { readerFor } from '../classification/reader.js';
import { createTask } from '../task/task-write.js';
import { siblingActRefusal } from '../agent/sibling-act.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import { HELLO_TEST_TASK } from './capability-test.js';

export type CapabilityTestAskOutcome =
  | { ok: true; taskId: string; agentName: string }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/** Give the agent `identifier` names its capability test as a task. */
export async function askForCapabilityTest(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, identifier: string,
): Promise<CapabilityTestAskOutcome> {
  const { storage, config } = deps;
  const agentGaii = agentGaiiFromIdentifier(identifier, caller.owner, config.nodeId);
  const refused = await siblingActRefusal(deps, caller, agentGaii, ['agent:write'], {
    what: 'Asking an agent to take its capability test',
    own: 'An agent does not ask itself: it takes the test by starting it (aimeat_hello_test, action "start").',
  });
  if (refused) return { ...refused, details: refused.details ? { ...refused.details } : undefined };

  const agent = await storage.getAgent(agentGaii);
  if (!agent) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Agent '${identifier}' not found` };

  const made = await createTask(deps, {
    agent, agentGaii, agentName: agent.name, actor: caller.principal,
    creator: { gaii: caller.principal, sub: caller.auth.sub, owner: agent.owner, reader: readerFor(deps, caller.auth) },
    body: HELLO_TEST_TASK,
  });
  if (!made.ok) return { ok: false, status: made.status ?? 400, code: made.code, message: made.message };
  // A request that is already open answers the same task, and nothing new happened to tell about.
  if (!made.deduplicated) await recordAgentAct(deps, caller, { act: 'hello_test_asked', name: agent.name, subject: agentGaii });
  return { ok: true, taskId: made.task.id, agentName: agent.name };
}
