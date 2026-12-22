/**
 * @file test/unit/notebook-ai-held-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notebook AI features for a person whose only key is saved but held, because the address
 *   of its provider changed (services/ai/key-binding.ts):
 *   - the refusal keeps the code NO_OPENROUTER_KEY and says why in its details (reason KEY_HELD), on each
 *     route that answers it, so a page does not tell the person to add a key they have;
 *   - and when that provider is not in the person's list, a server key that can pay does, on the model
 *     the plan chooses (security review portion 31, F-e3659c17ab).
 *   The routes and the planner run for real; only the provider's transport is the test's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/notebook-ai-held-key.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 4).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerNet, aiUnitNode, onNodeKey, type AiUnitNode } from '../helpers/ai-unit-node.js';

vi.mock('../../src/utils/url-validator.js', async (real) => ({
  ...await real<object>(),
  validateOutboundUrl: async () => ({ valid: true }),
  safeFetch: (u: string, i?: RequestInit) => providerNet.fetch(u, i),
}));

import { librarianRouter } from '../../src/routes/librarian.js';
import { livingRouter } from '../../src/routes/living.js';
import { trackedResponsesRouter } from '../../src/routes/tracked-responses.js';
import { putOwnerAiProvider, setOwnerProviderKey } from '../../src/services/ai/provider-store.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { resolveOwnerModel } from '../../src/services/notebook/ai.js';

let node: AiUnitNode;
let n = 0;
afterEach(async () => { providerNet.reset(); await node.close(); });

const at = (baseUrl: string) => ({
  title: 'Alpha', type: 'openai-compatible', baseUrl, auth: { type: 'key' },
  capabilities: { text: { enabled: true, pool: true, model: 'stub/model' } },
});

async function start(config: Record<string, unknown> = {}): Promise<void> {
  node = await aiUnitNode({
    nodeId: `aimeat-notebook-held-${n++}`, settings: null,
    config: { encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', ...config },
    routers: (c, s) => [librarianRouter(c, s), livingRouter(c, s), trackedResponsesRouter(c, s, new Map())],
  });
  await putOwnerAiProvider(node.storage, node.config, node.owner, 'alpha', at('https://alpha.test/v1'));
  await setOwnerProviderKey(node.storage, node.config, node.owner, 'alpha', 'sk-alpha-key');
}
const move = () => putOwnerAiProvider(node.storage, node.config, node.owner, 'alpha', at('https://beta.test/v1'));

async function post(path: string, body: unknown): Promise<{ status: number; error?: { code: string; message: string; details?: Record<string, unknown> } }> {
  const r = await fetch(`${node.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json() as { error?: { code: string; message: string } }) };
}

describe('a person whose only key is held', () => {
  it.each([
    ['/v1/librarian/classify', { text: 'Buy oat milk.' }],
    ['/v1/librarian/plan', { text: 'Buy oat milk.' }],
    ['/v1/living/author', { need: 'A weekly summary.' }],
    ['/v1/tracked-responses/classify', { text: 'Please send the report.' }],
  ])('%s refuses with the code of a missing key and the reason of a held one', async (path, body) => {
    await start();
    await move();
    const r = await post(path, body);
    expect({ status: r.status, code: r.error?.code }).toEqual({ status: 400, code: 'NO_OPENROUTER_KEY' });
    expect(r.error?.details).toMatchObject({ reason: 'KEY_HELD', settingsUrl: expect.stringContaining('alpha') });
    expect(r.error?.message).not.toMatch(/Add your own key|No AI key/);
    expect(providerNet.sent).toEqual([]);
  });

  it('runs on the server\'s key when the held provider is not in the person\'s list, on the model the plan chooses', async () => {
    await start(onNodeKey(1));
    await loadCatalog(node.storage, node.config);
    const moved = at('https://beta.test/v1');
    await putOwnerAiProvider(node.storage, node.config, node.owner, 'alpha', { ...moved, capabilities: { text: { ...moved.capabilities.text, pool: false } } });
    const owner = await resolveOwnerModel(node.storage, node.config, node.owner, 'notebook:classify');
    expect(owner.model).toBeUndefined();
  });

  it('use kept: a person with no key at all reads the words of a missing key, with no reason of a held one', async () => {
    node = await aiUnitNode({ nodeId: `aimeat-notebook-held-${n++}`, settings: null, routers: (c, s) => [librarianRouter(c, s)] });
    const r = await post('/v1/librarian/classify', { text: 'Buy oat milk.' });
    expect({ status: r.status, code: r.error?.code }).toEqual({ status: 400, code: 'NO_OPENROUTER_KEY' });
    expect(r.error?.message).toMatch(/Add your own key/);
    expect(r.error?.details).toBeUndefined();
  });

  it('use kept: a key that goes where it was given for still names the person\'s model', async () => {
    await start();
    const owner = await resolveOwnerModel(node.storage, node.config, node.owner, 'notebook:classify');
    expect(owner.model).toContain('stub/model');
  });
});
