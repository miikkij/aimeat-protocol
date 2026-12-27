/**
 * @file src/mcp/tool-registrar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The wrapper chain every node MCP tool is registered through, as one function, so
 *   mcp/index.ts and the tests build the same chain.
 *
 *   ORDER, from the SDK inward to the tool's own handler:
 *     0. declared answer size (mcp/declared-answer-size.ts) adds the size of a text answer the
 *        client may pass to the model to the tool's `_meta`; it changes the entry in tools/list and
 *        leaves the handler as it is. Not on the chat surface (`declareAnswerSize: false`).
 *     0a. others' text notice (mcp/others-text-notice.ts) marks a finished answer that holds text
 *        another account wrote, as its last block. Nearest the SDK, so it reads the whole answer.
 *     0b. AI permission notice (mcp/ai-permission-notice.ts) adds to the finished answer what was left
 *        out of it because of the permission written down for the material.
 *     1. next step (mcp/error-next-step.ts) appends what to do next to every failing result.
 *     1b. area rate limit (mcp/area-rate-limit.ts) counts a tool of a limited area (memory, work,
 *        boards, flags, appeals, catalogue) against the same limit as its REST path, and answers
 *        RATE_LIMITED over it without running the tool. Inside the next step, so the refusal says
 *        what to do next.
 *     2. fault (mcp/tool-fault.ts) logs, reports and answers a throw or a caught internal error.
 *        Inside the next step, so the fault answer also says what to do next.
 *     3. usage (mcp/tool-usage-wrap.ts) records the call; it sees a throw before the fault wrapper
 *        answers it, so the usage row keeps the error class.
 *     4. organism agent gate (mcp/organism-agent-gate.ts) refuses an agent an organism does not admit,
 *        so the refusal is measured and carries a next step.
 *     4b. member node forward (mcp/member-node-forward.ts) sends a call for another node where the
 *     5. organism agent gate (mcp/organism-agent-gate.ts) refuses an agent an organism does not admit,
 *        and answers a private organism the caller has no relation to as a missing one, so the
 *        refusal is measured and carries a next step.
 *     5b. member node forward (mcp/member-node-forward.ts) sends a call for another node where the
 *        person has a member account there, and adds the other nodes' findings to aimeat_discover.
 *        Inside the gate, which passes an organism this node does not hold, and outside the app
 *        reference, so the other node reads an app name as it was sent.
 *     5. app reference (mcp/app-ref-input.ts) turns an app named without `.html` into its stored
 *        filename in the input; innermost, so the gates see the call as sent and only the handler
 *        sees the rewritten value.
 *   A registrar wrapper applied first is the one nearest the handler, so the calls below read inside out.
 * @structure toolRegistrar(register, deps)
 * @usage const measuredTool = toolRegistrar(originalTool, { scopes: () => scopes, principal: () => agentGaii, storage, config });
 * @version-history
 *   2026-12-27 — The tool wrapper gets the storage: it refuses a write for a read-only account (consumer accounts
 *     phase 7).
 *   2026-12-25 — The deferred-scope notice is gone: every word a tool names is enforced.
 *   2026-12-25 — The others' text notice (mcp/others-text-notice.ts), nearest the SDK.
 *   2026-12-25 — The organism agent gate gets the config, roles and scopes of the call (consumer accounts
 *     phase 1, row 7).
 *   2026-12-24 — The AI permission notice (mcp/ai-permission-notice.ts), nearest the SDK.
 *   2026-12-14 — The area rate limit (mcp/area-rate-limit.ts), inside the next step (coherence C-7).
 *   2026-12-13 — The member node forward (mcp/member-node-forward.ts), between the organism agent gate and
 *     the app reference (federation phase 3).
 *   2026-11-25 — The declared answer size (mcp/declared-answer-size.ts), nearest the SDK.
 *   2026-11-20 — The app reference wrapper (mcp/app-ref-input.ts), nearest the handler.
 *   2026-10-16 — Moved out of mcp/index.ts, with the fault wrapper added (QA audit E1-01, D2-01, F5-02, E2-02, E5-01).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { wrapToolHandler } from './tool-usage-wrap.js';
import { withOrganismAgentGate } from './organism-agent-gate.js';
import { withErrorNextStep } from './error-next-step.js';
import { withToolFault } from './tool-fault.js';
import { withAppRefInput } from './app-ref-input.js';
import { withMemberNodeForward } from './member-node-forward.js';
import { withDeclaredAnswerSize } from './declared-answer-size.js';
import { withAreaRateLimit } from './area-rate-limit.js';
import { withPermissionNotice } from './ai-permission-notice.js';
import { withOthersTextNotice } from './others-text-notice.js';
import { aloneInOrganism } from '../services/organism/operations/alone.js';
import { declaredResultChars } from '../models/answer-budget.js';
import { ownerGhiiOf } from '../utils/gaii.js';

type AnyFn = (...args: unknown[]) => unknown;

export interface ToolRegistrarDeps {
  scopes: () => readonly string[];
  principal: () => string;
  /** The roles of this request's token, for the area rate limit's role multiplier (mcp/area-rate-limit.ts). */
  roles?: () => readonly string[];
  storage: Storage;
  config: AimeatConfig;
  /**
   * False leaves the declared answer size out of the tools' `_meta`. The node's own chat surface
   * passes false: its model call carries the listed tools on every round, the node chat reads a
   * tool result itself, and the list has a size it must stay under (mcp/chat-tool-text.ts).
   */
  declareAnswerSize?: boolean;
}

export function toolRegistrar(register: AnyFn, deps: ToolRegistrarDeps): AnyFn {
  const declared = deps.declareAnswerSize === false
    ? register
    : withDeclaredAnswerSize(register, () => declaredResultChars(deps.config));
  const marked = withOthersTextNotice(declared, {
    owner: () => ownerGhiiOf(deps.principal()),
    alone: (organismId, owner) => aloneInOrganism(deps.storage, owner, organismId),
  });
  const noticed = withPermissionNotice(marked);
  const stepped = withErrorNextStep(noticed);
  const limited = withAreaRateLimit(stepped, { principal: deps.principal, roles: deps.roles });
  const faulted = withToolFault(limited, { storage: deps.storage, config: deps.config, principal: deps.principal });
  const gated = withOrganismAgentGate(wrapToolHandler(faulted, deps.principal, deps.storage), deps.principal, deps.storage, { config: deps.config, roles: deps.roles, scopes: deps.scopes });
  const forwarded = withMemberNodeForward(gated, { principal: deps.principal, scopes: deps.scopes, config: deps.config });
  return withAppRefInput(forwarded, deps.principal, { storage: deps.storage, config: deps.config });
}
