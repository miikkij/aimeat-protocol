/**
 * @file test/unit/ai-fallback-price.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a picture on the owner's paid key costs when the answer
 *   names no charge and no tokens, and the first provider in the plan is on this machine (security review portion 38, round 1).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-fallback-price.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, jsonAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { generateForOwner } from '../../src/services/ai/image.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { putOwnerAiProvider, setOwnerProviderKey } from '../../src/services/ai/provider-store.js';

const encryptionKey = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
/** What a call on the owner's own OpenAI key holds for this picture. */
const HELD_USD = 0.04;
let node: AiUnitNode;
let n = 0;

const routing = (image: string[]) => node.record('ai.routing.owner', {
  version: 1, defaults: { image }, rules: { onlyTested: false, fallbackMayLeaveMachine: true },
});
const picture = () => generateForOwner(node.storage, node.config, node.owner, { prompt: 'A cat', caller: 'owner' } as never);
const hosts = () => providerNet.sent.map(c => new URL(c.url).hostname);

beforeEach(async () => {
  providerNet.reset();
  node = await aiUnitNode({ nodeId: `aimeat-fallback-price-${n++}`, settings: null, config: { encryptionKey, aiProviders: JSON.stringify([
    { id: 'here', type: 'local', title: 'On this machine', baseUrl: 'http://127.0.0.1:11434/v1', auth: { type: 'none' }, capabilities: { image: { enabled: true, model: 'sd-local' } } },
  ]) } as never });
  await loadCatalog(node.storage, node.config);
  providerNet.answer = (call) => (new URL(call.url).hostname === '127.0.0.1' ? jsonAnswer({ error: { message: 'down' } }, 503)
    : jsonAnswer({ created: 1, data: [{ b64_json: PNG }] }));
  await putOwnerAiProvider(node.storage, node.config, node.owner, 'mine', {
    title: 'mine', type: 'openai', auth: { type: 'key' }, capabilities: { image: { enabled: true, pool: true, model: 'gpt-image-2' } },
  } as never);
  await setOwnerProviderKey(node.storage, node.config, node.owner, 'mine', 'sk-mine');
});
afterEach(async () => { await node.close(); });

describe('a picture on a paid key whose answer counts nothing', () => {
  it('CONTROL: alone, the call costs what it held', async () => {
    await routing(['mine']);
    await picture();
    expect(hosts()).toEqual(['api.openai.com']);
    expect(node.ledger.at(-1)).toMatchObject({ costUsd: HELD_USD, priceRef: 'estimate' });
  });

  it('as the fallback of a local provider, the same call costs the same', async () => {
    await routing(['here', 'mine']);
    await picture();
    expect(hosts()).toEqual(['127.0.0.1', 'api.openai.com']);
    expect(node.ledger.at(-1)).toMatchObject({ costUsd: HELD_USD, priceRef: 'estimate' });
  });
});
