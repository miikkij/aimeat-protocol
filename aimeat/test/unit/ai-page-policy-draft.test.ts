/**
 * @file test/unit/ai-page-policy-draft.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the AI models page sends when a person saves the model policy
 *   (public/views/profile/ai/policy-draft.js), through the real PUT /v1/ai/policy: the lists for single
 *   apps and agents set in a chat stay, and a policy changed after the page read it is not replaced.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-page-policy-draft.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, FX2).
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { aiPolicyRouter } from '../../src/routes/ai-policy.js';

// @ts-expect-error a browser module under public/ with no declaration file
const { policyBase, policyBody, policyDraftOf, policyModels } = await import('../../public/views/profile/ai/policy-draft.js');

let node: AiUnitNode;
beforeEach(async () => {
  node = await aiUnitNode({ nodeId: 'node-test', settings: null, routers: (config, storage) => [aiPolicyRouter(config, storage)] });
});
afterEach(() => node.close());

const send = async (method: string, body?: unknown) => {
  const res = await fetch(`${node.base}/v1/ai/policy`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json() as { data?: { policy?: Record<string, unknown> }; error?: { code?: string } };
  return { status: res.status, code: json.error?.code, policy: json.data?.policy ?? {} };
};
const LISTS = { apps: { 'bob/tool.html': { allow: ['openai:tool'] } }, agents: { scout: { allow: ['openai:scout'] } } };

describe('the model policy saved on the AI models page', () => {
  it('keeps the lists for single apps and agents that were set in a chat', async () => {
    await send('PUT', { policy: { mode: 'open', ...LISTS } });
    const draft = { ...policyDraftOf((await send('GET')).policy), mode: 'custom', allow: 'openai:one,\n openai:two \n' };
    expect(policyModels(draft)).toEqual(['openai:one', 'openai:two']);
    expect((await send('PUT', policyBody(draft))).status).toBe(200);
    expect((await send('GET')).policy).toMatchObject({ mode: 'custom', allow: ['openai:one', 'openai:two'], ...LISTS });
  });

  it('does not replace a policy that changed meanwhile, and saves on the next press', async () => {
    await send('PUT', { policy: { mode: 'open', ...LISTS } });
    const draft = { ...policyDraftOf((await send('GET')).policy), mode: 'recommended' };
    // Saved on another millisecond than the one the page read, or the two times would be equal.
    await new Promise(r => { setTimeout(r, 5); });
    const agents = { painter: { allow: ['openai:painter'] } };
    await send('PUT', { policy: { mode: 'open', agents } });
    expect(await send('PUT', policyBody(draft))).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    const now = (await send('GET')).policy;
    expect(now).toMatchObject({ mode: 'open', agents });
    expect((await send('PUT', policyBody({ ...draft, base: policyBase(now) }))).status).toBe(200);
    expect((await send('GET')).policy).toMatchObject({ mode: 'recommended', apps: LISTS.apps, agents });
  });

  it('use kept: the first policy of an account, and whose calls it covers', async () => {
    const first = policyDraftOf((await send('GET')).policy);
    expect(first).toMatchObject({ mode: 'open', allow: '', appliesTo: { owner: true, chat: true, agents: true, apps: true } });
    expect((await send('PUT', policyBody({ ...first, mode: 'recommended', appliesTo: { ...first.appliesTo, owner: false } }))).status).toBe(200);
    expect((await send('GET')).policy).toMatchObject({ mode: 'recommended', appliesTo: { owner: false, chat: true } });
  });
});
