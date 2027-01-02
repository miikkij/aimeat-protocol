/**
 * @file test/unit/ai-provider-key-header.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A provider may take its key in the api-key header (auth.header): what a record may say,
 *   and that every operation then sends the key in that header and nowhere else, while a provider
 *   without the setting is sent Authorization: Bearer as before.
 * @usage pnpm exec vitest run test/unit/ai-provider-key-header.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { nodeAiProviders, parseAiProvider, providerTarget, providerView } from '../../src/services/ai/providers.js';
import { embed, image, openAiChat, text, transcribeAudio } from '../../src/services/ai/gateway.js';
import { chatCompletionRaw, listModels, speechRaw } from '../../src/services/ai/openrouter.js';
import { keyOfTarget, type AiTarget } from '../../src/services/ai-record/types.js';
import { safeFetch } from '../../src/utils/url-validator.js';
import { startFakeAiProvider, type FakeAiProvider } from '../helpers/fake-ai-provider.js';

const cfg = (over: Record<string, unknown> = {}): AimeatConfig => ({
  securityProfile: 'local', openrouterInstanceKey: '', aiProviders: '', aiBuiltinProviders: '', aiProviderEgress: '',
  aiProviderTypes: '', aiFixedBaseUrlOverrides: '', aiProviderAllowlist: [], modelDefaultImage: '', modelDefaultStt: '',
  ...over,
} as unknown as AimeatConfig);
const owner = (raw: Record<string, unknown>) => parseAiProvider({ id: 'mine', title: 'Mine', ...raw }, 'owner', cfg(), { allowEnv: false });
const AT = { type: 'openai-compatible', baseUrl: 'https://models.example.com/openai/v1' };

describe('what a provider record may say about its key header', () => {
  it('an openai-compatible provider names api-key, and the view and the target carry it', () => {
    const p = owner({ ...AT, auth: { type: 'key', header: 'api-key' } }).provider!;
    expect(p.auth).toEqual({ type: 'key', header: 'api-key' });
    expect(providerView(p, true).auth).toMatchObject({ type: 'key', header: 'api-key', has_key: true });
    expect(providerTarget(p, cfg(), 'k').keyHeader).toBe('api-key');
  });

  it('without the field, and with bearer written out, nothing changes', () => {
    for (const auth of [{ type: 'key' }, { type: 'key', header: 'bearer' }, { type: 'key', header: null }]) {
      const p = owner({ ...AT, auth }).provider!;
      expect(p.auth).toEqual({ type: 'key' });
      expect(providerView(p, true).auth).not.toHaveProperty('header');
      expect(providerTarget(p, cfg(), 'k')).not.toHaveProperty('keyHeader');
    }
  });

  it('any other header name, a fixed type and a provider without a key are refused, naming why', () => {
    expect(owner({ ...AT, auth: { type: 'key', header: 'X-Auth' } }).problems.join(' ')).toMatch(/auth\.header: 'api-key'/);
    expect(owner({ ...AT, auth: { type: 'key', header: 'Host' } }).provider).toBeNull();
    expect(owner({ type: 'anthropic', auth: { type: 'key', header: 'api-key' } }).problems.join(' ')).toMatch(/only an openai-compatible or local/);
    expect(owner({ ...AT, auth: { type: 'none', header: 'api-key' } }).problems.join(' ')).toMatch(/without a key/);
  });

  it('the operator names it beside the variable that holds the key', () => {
    const [p] = nodeAiProviders(cfg({ aiProviders: JSON.stringify([
      { id: 'azure', title: 'Azure', ...AT, auth: { type: 'env', env: 'AIMEAT_AI_KEY_HOUSE', header: 'api-key' }, capabilities: { text: { enabled: true, model: 'd' } } },
    ]) }));
    expect(p.auth).toEqual({ type: 'env', env: 'AIMEAT_AI_KEY_HOUSE', header: 'api-key' });
  });
});

describe('every operation sends the key in the header the provider takes it in', () => {
  let stub: FakeAiProvider;
  const was = process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  beforeAll(async () => { process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true'; stub = await startFakeAiProvider(0); });
  afterAll(async () => {
    await stub.close();
    if (was === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS; else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = was;
  });
  beforeEach(() => stub.reset());

  const KEY = 'sk-in-its-own-header';
  const target = (keyHeader?: 'api-key'): AiTarget => ({ type: 'openai-compatible', baseUrl: stub.baseUrl, key: KEY, ...(keyHeader ? { keyHeader } : {}) });
  const signal = () => AbortSignal.timeout(10_000);
  // The stub answers what it can; the request it recorded is the evidence either way.
  const ops: Record<string, (t: AiTarget) => Promise<unknown>> = {
    text: t => text({ target: t, model: 'm', prompt: 'x', retries: 0 }),
    embed: t => embed({ target: t, model: 'm', input: ['x'] } as unknown as Parameters<typeof embed>[0]),
    image: t => image({ target: t, model: 'm', prompt: 'x' } as unknown as Parameters<typeof image>[0]),
    transcribe: t => transcribeAudio({ target: t, model: 'm', audio: { data: Buffer.from('a'), mime: 'audio/wav', filename: 'a.wav' } } as unknown as Parameters<typeof transcribeAudio>[0]),
    'chat through the gateway': t => openAiChat(t, 'm', { messages: [{ role: 'user', content: 'x' }] } as unknown as Parameters<typeof openAiChat>[2], signal()),
    'chat as it came': t => chatCompletionRaw(keyOfTarget(t), t.baseUrl, { model: 'm', messages: [] }, signal()),
    speech: t => speechRaw(keyOfTarget(t), t.baseUrl, { model: 'm', input: 'x' }, signal()),
    'the model list': t => listModels(keyOfTarget(t), t.baseUrl),
  };

  for (const [name, run] of Object.entries(ops)) {
    it(name, async () => {
      await run(target('api-key')).catch(() => undefined);
      const own = stub.requests[0];
      expect(own, 'the call reached the provider').toBeDefined();
      expect(own.headers['api-key']).toBe(KEY);
      expect(own.headers.authorization, 'the key is sent once').toBeUndefined();

      stub.reset();
      await run(target()).catch(() => undefined);
      expect(stub.requests[0].headers.authorization).toBe(`Bearer ${KEY}`);
      expect(stub.requests[0].headers['api-key']).toBeUndefined();
    });
  }

  it('a redirect to another origin does not take the key with it', async () => {
    const other = await startFakeAiProvider(0);
    try {
      stub.queue('models', { kind: 'text', status: 302, body: '', headers: { location: `${other.baseUrl}/models` } });
      await safeFetch(`${stub.baseUrl}/models`, { headers: { 'api-key': KEY } });
      expect(stub.requests[0].headers['api-key']).toBe(KEY);
      expect(other.requests, 'the redirect was followed').toHaveLength(1);
      expect(JSON.stringify(other.requests[0].headers)).not.toContain(KEY);
    } finally { await other.close(); }
  });
});
