/**
 * @file src/services/decide/key-test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Does this TypeSafe key work?" answered with one real, tiny call (TARGET-080).
 *
 *   Two askers. The OWNER asks about the key that would pay for them (their own, else the node's);
 *   the OPERATOR asks about the node's key. Both get the same answer shape: it worked, which model
 *   answered, and TypeSafe's request id, or the reason in words they can act on.
 *
 *   THE CALL IS FIXED TEXT ABOUT NOTHING. It carries no one's data, so there is nothing to scrub, and
 *   it is not a decision about anything, so it leaves no decision record. It is still a paid call on
 *   somebody's key, so it is metered like any other: on the owner's budget when the owner asked, from
 *   their allowance too when the node's key paid, and in the log when the operator asked about the
 *   node's key.
 * @structure testDecideKey(storage, config, { gaii, which })
 * @usage const r = await testDecideKey(storage, config, { gaii, which: 'mine' });
 * @version-history
 *   2026-12-24 — A test answered in a form the node cannot use is metered when the provider reported its usage.
 *   2026-12-22 — The stored keys are read for the address the test calls (services/ai/key-binding.ts).
 *   v1.1.3 — 2026-12-22 — On a node that gives no allowance the test runs on the node's key as before,
 *     and nothing is debited; it is refused only when an allowance was given and is spent.
 *   v1.1.2 — 2026-12-22 — A test the node's key pays is debited from the account's allowance, and
 *     refused 402 when the allowance is spent, as a decision is (settlement.ts). A test answered after
 *     its account was erased leaves no usage row (security review portion 31).
 *   v1.1.1 — 2026-09-23 — Through the generic System One client (systemone-client.ts).
 *   v1.1.0 — 2026-09-20 — `which: 'agent'`: the key that would pay for one agent.
 *   v1.0.0 — 2026-09-19 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { getTodayUsage } from '../ai/completion.js';
import { watchAccount } from '../ai/account-watch.js';
import { assertNodeMayPay, settleDecideCall } from './internal/settlement.js';
import { logger } from '../../utils/logger.js';
import { callSystemOne, SystemOneError, type SystemOnePaid } from './internal/systemone-client.js';
import { readOwnDecideKey } from './settings.js';
import { readAgentKey } from '../ai/agent-keys.js';
import { DecideError } from '../decide-record/errors.js';

const PROBE = {
  state: 'The sky over the harbour was clear and blue all afternoon.',
  questions: { sky: { type: 'noul' as const, instructions: 'The text says the sky was clear.' } },
};

export interface KeyTestResult {
  ok: boolean;
  key_source: 'agent' | 'own' | 'node';
  model?: string;
  request_id?: string | null;
  code?: string;
  message?: string;
}

/**
 * `which: 'mine'` tests the key that pays for this owner (own, else the node's). `which: 'node'`
 * tests the node's key; the route decides who may ask for that.
 */
export async function testDecideKey(
  storage: Storage, config: AimeatConfig, opts: { gaii: string; which: 'mine' | 'node' | 'agent'; agent?: string },
): Promise<KeyTestResult> {
  if (!config.decideEnabled) {
    throw new DecideError('DECIDE_DISABLED', 503, 'The operator has turned the decision model off on this node.');
  }
  // `agent` tests the key that would pay for THAT agent, down the same order a real call takes:
  // its own, the owner's, the node's. The answer's key_source says which one it was.
  const url = config.decideBaseUrl;
  const agentKey = opts.which === 'agent' && opts.agent ? await readAgentKey(storage, config, opts.gaii, opts.agent, 'decide', url) : null;
  const own = !agentKey && opts.which !== 'node' ? await readOwnDecideKey(storage, config, opts.gaii, url) : null;
  const key = agentKey ?? own ?? config.decideInstanceKey.trim();
  const scope: 'agent' | 'own' | 'node' = agentKey ? 'agent' : own ? 'own' : 'node';
  if (!key) {
    return {
      ok: false, key_source: scope, code: 'NO_API_KEY',
      message: opts.which === 'node'
        ? 'This node has no TypeSafe key. Set decide.instance_key (AIMEAT_TYPESAFE_INSTANCE_KEY).'
        : 'No TypeSafe key is set: neither your own nor the node\'s.',
    };
  }

  // The node's key pays for this account's test: a spent allowance is refused 402. An account that was
  // never given one, on a node that gives none, still learns whether the key works.
  const standing = scope === 'node' && opts.which !== 'node' ? await assertNodeMayPay(storage, config, opts.gaii, 'decide-test') : null;

  const account = watchAccount(storage, opts.gaii);
  const meter = async ({ model, usage }: SystemOnePaid): Promise<void> => {
    await settleDecideCall(storage, config, account, opts.gaii, {
      scope, noAllowance: standing?.unlimited, usageToday: await getTodayUsage(storage, opts.gaii), source: 'ai-decide-test',
      costUsd: (usage.input_tokens / 1_000_000) * config.decidePricePerMtok, tokens: usage.input_tokens,
      appId: 'decide-key-test', model, provider: 'typesafe', promptTokens: usage.input_tokens, completionTokens: usage.output_tokens,
    });
  };
  try {
    // The key chain belongs to the configured provider, so that is the one tested.
    const res = await callSystemOne({
      url, key, providerName: 'TypeSafe',
      request: { model: config.decideModel, state: PROBE.state, questions: PROBE.questions },
      policy: { maxRetries: 0 },
    });
    if (opts.which !== 'node') await meter(res);
    else {
      logger.info('[decide] operator tested the node key', { model: res.model, requestId: res.requestId, inputTokens: res.usage.input_tokens });
    }
    return { ok: true, key_source: scope, model: res.model, request_id: res.requestId };
  } catch (e) {
    if (!(e instanceof SystemOneError)) throw e;
    if (e.paid && opts.which !== 'node') await meter(e.paid);
    const refused = e.code === 'JEV_UNAUTHORIZED' || e.code === 'JEV_FORBIDDEN';
    return {
      ok: false, key_source: scope, code: refused ? 'INVALID_API_KEY' : e.code, request_id: e.requestId,
      message: refused
        ? 'TypeSafe refused the key. Check that it was copied whole and that the TypeSafe account has credit.'
        : `TypeSafe did not answer the test: ${e.message}`,
    };
  }
}
