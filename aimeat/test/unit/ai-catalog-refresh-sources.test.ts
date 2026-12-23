/**
 * @file test/unit/ai-catalog-refresh-sources.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a catalogue refresh keeps when one of its three sources fails or answers wrongly
 *   (security review portion 38). The sources are a local HTTP stub in the sources' own JSON shapes;
 *   buildCatalog fetches, reads and merges them as the scheduled job does.
 *   DENIAL: a source that fails does not take its fields off a model another source lists; no models
 *   from a source that had some is a failure; one price field at zero, near zero, gone or absurdly
 *   large does not make a paid model free; the gap-filling source's date alone retires nothing.
 *   KEPT: a price cut arrives at once, a deep cut or a model that became free arrives when a second
 *   refresh says the same, the operator's correction applies at once, and a model that every source
 *   dropped, or whose own source gives a passed date, still retires.
 * @usage pnpm test -- ai-catalog-refresh-sources
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38, F-c34c69355e, F-4038a855e7,
 *     F-0f1b49df47, F-d0e3b21715).
 */
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildCatalog, type BuiltCatalog } from '../../src/services/ai/catalog/refresh.js';
import { writeCatalog } from '../../src/services/ai/catalog/store.js';
import { callCost } from '../../src/services/ai/catalog/price.js';
import type { CatalogModel } from '../../src/services/ai/catalog/types.js';

type Json = Record<string, unknown>;
type SourceKey = 'modelsDev' | 'openRouter' | 'liteLlm';

/** What each source answers now; null is HTTP 503. */
let serving: Record<SourceKey, unknown>;
let server: Server;
let config: AimeatConfig;
let savedEgress: string | undefined;

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const at = (days: number): string => new Date(T0 + days * DAY).toISOString();

/** models.dev: provider → models, with one text model of the caller's price. */
const modelsDev = (over: Json = {}, image: Json = {}): Json => ({
  anthropic: { models: { 'claude-a': { id: 'claude-a', name: 'Claude A', modalities: { input: ['text'], output: ['text'] }, cost: { input: 4, output: 20, cache_read: 0.4 }, limit: { context: 1000 }, ...over } } },
  xai: { models: { 'grok-image': { id: 'grok-image', name: 'Grok Image', modalities: { input: ['text'], output: ['image'] }, ...image } } },
});
const openRouter = (over: Json = {}): Json => ({
  data: [{ id: 'a/opus', name: 'Opus', architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: '0.000004', completion: '0.00002' }, ...over }],
});
/** LiteLLM: the picture's price only it knows, and a recording model only it lists. */
const liteLlm = (over: Json = {}, picture: Json = {}): Json => ({
  'xai/grok-image': { litellm_provider: 'xai', mode: 'image_generation', input_cost_per_image: 0.02, ...picture },
  'whisper-1': { litellm_provider: 'openai', mode: 'audio_transcription', input_cost_per_second: 0.0001 },
  ...over,
});

const build = (previous: CatalogModel[], day: number, over: Partial<AimeatConfig> = {}): Promise<BuiltCatalog> =>
  buildCatalog({ ...config, ...over }, previous, at(day));
const row = (b: { models: CatalogModel[] }, ref: string): CatalogModel | undefined => b.models.find(m => `${m.type}:${m.id}` === ref);
const price = (b: { models: CatalogModel[] }, ref: string): CatalogModel['price'] | undefined => row(b, ref)?.price;

beforeAll(async () => {
  server = createServer((req, res) => {
    const body = serving[(req.url ?? '/').slice(1) as SourceKey];
    if (body === null) { res.statusCode = 503; res.end(); return; }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', () => ok()));
  const { port } = server.address() as { port: number };
  savedEgress = process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
  const url = (k: SourceKey): string => `http://127.0.0.1:${port}/${k}`;
  config = {
    nodeId: 'unit-node', aiCatalogRefresh: 'weekly',
    aiCatalogSources: JSON.stringify({ modelsDev: url('modelsDev'), openRouter: url('openRouter'), liteLlm: url('liteLlm') }),
  } as unknown as AimeatConfig;
});
afterAll(() => {
  server.close();
  if (savedEgress === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS;
  else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = savedEgress;
});
beforeEach(() => { serving = { modelsDev: modelsDev(), openRouter: openRouter(), liteLlm: liteLlm() }; });

describe('F-c34c69355e: a source that fails does not take its fields away', () => {
  it('DENIAL: the picture price only the failed source knew stays, and so does the source', async () => {
    const before = await build([], 0);
    expect(price(before, 'xai:grok-image')?.perImage).toBe(0.02);
    serving.liteLlm = null;
    const after = await build(before.models, 7);
    expect(row(after, 'xai:grok-image')).toMatchObject({ status: 'active', price: { perImage: 0.02 }, sources: ['models.dev', 'litellm'] });
    await writeCatalog(new SqliteStorage(':memory:'), config, after.models, { snapshot: 'catalog@t', refreshedAt: at(7), origin: 'refresh', sources: {}, sizes: {} });
    expect(callCost({ type: 'xai', model: 'grok-image', images: 1 })).toMatchObject({ costUsd: 0.02, costSource: 'catalog' });
  });

  it('DENIAL: when the first-ranked source fails, its values stay over the gap-filling source\'s', async () => {
    serving.liteLlm = liteLlm({ 'claude-a': { litellm_provider: 'anthropic', mode: 'chat', input_cost_per_token: 0.000009, output_cost_per_token: 0.00009 } });
    const before = await build([], 0);
    serving.modelsDev = null;
    const after = await build(before.models, 7);
    expect(row(after, 'anthropic:claude-a')).toMatchObject({ name: 'Claude A', price: { inPerMtok: 4, outPerMtok: 20 }, sources: ['models.dev', 'litellm'] });
  });

  it('DENIAL: a model that was already missing does not come back because a source failed', async () => {
    const before = await build([], 0);
    serving.openRouter = openRouter({ id: 'a/other' });
    const missing = await build(before.models, 7);
    expect(row(missing, 'openrouter:a/opus')).toMatchObject({ status: 'retiring', missingSince: at(7) });
    serving.openRouter = null;
    const after = await build(missing.models, 14);
    expect(row(after, 'openrouter:a/opus')).toMatchObject({ status: 'retiring', missingSince: at(7) });
  });

  it('KEPT: the sources that answer still update their own values', async () => {
    const before = await build([], 0);
    serving.liteLlm = null;
    serving.modelsDev = modelsDev({ cost: { input: 3, output: 15, cache_read: 0.3 } });
    const after = await build(before.models, 7);
    expect(price(after, 'anthropic:claude-a')).toEqual({ inPerMtok: 3, outPerMtok: 15, cacheReadPerMtok: 0.3 });
    expect(row(after, 'openai:whisper-1')?.status).toBe('active');
  });
});

describe('F-4038a855e7: an answer with no models is no answer', () => {
  it('DENIAL: {} from a source that had models is a failure of that source, and its models stay', async () => {
    const before = await build([], 0);
    serving.liteLlm = {};
    const after = await build(before.models, 7);
    expect(after.sources.liteLlm.error).toMatch(/no models/);
    expect(after.answered).toBe(2);
    expect(row(after, 'openai:whisper-1')).toMatchObject({ status: 'active' });
    expect(row(after, 'openai:whisper-1')?.missingSince).toBeUndefined();
  });

  it('DENIAL: one row with a date that does not convert does not fail the whole source', async () => {
    const good = openRouter().data as Json[];
    serving.openRouter = { data: [{ ...good[0], id: 'a/odd', created: 1e300 }, ...good] };
    const built = await build([], 0);
    expect(built.sources.openRouter).toEqual({ count: 2 });
    expect(row(built, 'openrouter:a/odd')?.released).toBeUndefined();
    expect(row(built, 'openrouter:a/opus')).toBeDefined();
  });

  it('KEPT: a source that never had a model and answers with none is an answer', async () => {
    serving.liteLlm = {};
    const built = await build([], 0);
    expect(built.sources.liteLlm).toEqual({ count: 0 });
    expect(built.answered).toBe(3);
  });
});

describe('F-0f1b49df47: a paid price stays paid, field by field', () => {
  it.each([
    ['input at zero, output as it was', { input: 0, output: 20, cache_read: 0.4 }],
    ['input at zero, output near zero', { input: 0, output: 0.000001, cache_read: 0.4 }],
    ['the output price gone', { input: 4, cache_read: 0.4 }],
    ['the cache-read price at zero', { input: 4, output: 20, cache_read: 0 }],
    ['a price no model has', { input: 1e303, output: 20, cache_read: 0.4 }],
  ])('DENIAL: %s keeps the earlier price', async (_what, cost) => {
    const before = await build([], 0);
    serving.modelsDev = modelsDev({ cost });
    const after = await build(before.models, 7);
    expect(price(after, 'anthropic:claude-a')).toEqual({ inPerMtok: 4, outPerMtok: 20, cacheReadPerMtok: 0.4 });
  });

  it('DENIAL: a picture and a recording priced at zero keep their price', async () => {
    const before = await build([], 0);
    serving.liteLlm = liteLlm({ 'whisper-1': { litellm_provider: 'openai', mode: 'audio_transcription', input_cost_per_second: 0 } }, { input_cost_per_image: 0 });
    const after = await build(before.models, 7);
    expect(price(after, 'xai:grok-image')?.perImage).toBe(0.02);
    expect(price(after, 'openai:whisper-1')?.transcriptionPerSecond).toBe(0.0001);
  });

  it('DENIAL: a price no model has is left out of a new model', async () => {
    serving.modelsDev = modelsDev({ cost: { input: 1e303, output: 5e9 } });
    expect(price(await build([], 0), 'anthropic:claude-a')).toEqual({});
  });

  it('DENIAL: a zero from one source is not taken while another source lists a price', async () => {
    serving.liteLlm = liteLlm({ 'claude-a': { litellm_provider: 'anthropic', mode: 'chat', input_cost_per_token: 0.000004, output_cost_per_token: 0.00002 } });
    let now = await build([], 0);
    serving.modelsDev = modelsDev({ cost: { input: 0, output: 0, cache_read: 0.4 } });
    for (const day of [7, 14, 21]) now = await build(now.models, day);
    expect(price(now, 'anthropic:claude-a')).toMatchObject({ inPerMtok: 4, outPerMtok: 20 });
  });

  it('DENIAL: two refreshes within the same day are not two answers', async () => {
    const before = await build([], 0);
    serving.modelsDev = modelsDev({ cost: { input: 0, output: 0, cache_read: 0 } });
    const first = await build(before.models, 7);
    const again = await build(first.models, 7.1);
    expect(price(again, 'anthropic:claude-a')).toMatchObject({ inPerMtok: 4, outPerMtok: 20 });
  });

  it('KEPT: a price cut and a price rise arrive in one refresh', async () => {
    const before = await build([], 0);
    serving.modelsDev = modelsDev({ cost: { input: 1, output: 40, cache_read: 0.1 } });
    expect(price(await build(before.models, 7), 'anthropic:claude-a')).toEqual({ inPerMtok: 1, outPerMtok: 40, cacheReadPerMtok: 0.1 });
  });

  it('KEPT: a model that became free is free after a second refresh that says the same', async () => {
    const before = await build([], 0);
    serving.modelsDev = modelsDev({ cost: { input: 0, output: 0, cache_read: 0 } });
    const first = await build(before.models, 7);
    expect(price(first, 'anthropic:claude-a')).toMatchObject({ inPerMtok: 4, outPerMtok: 20 });
    const second = await build(first.models, 14);
    expect(price(second, 'anthropic:claude-a')).toEqual({ inPerMtok: 0, outPerMtok: 0, cacheReadPerMtok: 0 });
  });

  it('KEPT: a price that comes back clears the doubt', async () => {
    const before = await build([], 0);
    serving.modelsDev = modelsDev({ cost: { input: 0, output: 20, cache_read: 0.4 } });
    const first = await build(before.models, 7);
    serving.modelsDev = modelsDev();
    const second = await build(first.models, 14);
    expect(row(second, 'anthropic:claude-a')).toEqual({ ...row(before, 'anthropic:claude-a'), seenAt: at(14) });
  });

  it('KEPT: the operator\'s correction applies at once, zero included, and so does taking it back', async () => {
    const before = await build([], 0);
    const free = await build(before.models, 1, { aiPriceOverrides: '{"anthropic:claude-a": {"inPerMtok": 0, "outPerMtok": 900}}' } as Partial<AimeatConfig>);
    expect(price(free, 'anthropic:claude-a')).toMatchObject({ inPerMtok: 0, outPerMtok: 900 });
    const back = await build(free.models, 2);
    expect(price(back, 'anthropic:claude-a')).toMatchObject({ inPerMtok: 4, outPerMtok: 20 });
  });
});

describe('F-d0e3b21715: the gap-filling source\'s date alone retires nothing', () => {
  it.each([['a passed date', '2026-11-15'], ['a date half a year back', '2026-01-01']])('DENIAL: %s leaves a model another source lists', async (_what, date) => {
    serving.liteLlm = liteLlm({}, { deprecation_date: date });
    const built = await build([], 0);
    expect(row(built, 'xai:grok-image')).toMatchObject({ status: 'retiring', retiresAt: date, price: { perImage: 0.02 } });
    serving.modelsDev = null;
    expect(row(await build(built.models, 7), 'xai:grok-image')?.status).toBe('retiring');
  });

  it('KEPT: a model only that source lists retires on its date', async () => {
    serving.liteLlm = liteLlm({ 'whisper-1': { litellm_provider: 'openai', mode: 'audio_transcription', input_cost_per_second: 0.0001, deprecation_date: '2026-11-15' } });
    expect(row(await build([], 0), 'openai:whisper-1')?.status).toBe('retired');
  });

  it('KEPT: the date retires a model the other source marks as deprecated', async () => {
    serving.modelsDev = modelsDev({}, { status: 'deprecated' });
    serving.liteLlm = liteLlm({}, { deprecation_date: '2026-11-15' });
    expect(row(await build([], 0), 'xai:grok-image')?.status).toBe('retired');
  });

  it('KEPT: OpenRouter\'s own date retires its model, and a model every source dropped retires after 28 days', async () => {
    serving.openRouter = openRouter({ expiration_date: '2026-11-15' });
    const built = await build([], 0);
    expect(row(built, 'openrouter:a/opus')?.status).toBe('retired');
    serving.liteLlm = { 'xai/grok-image': liteLlm()['xai/grok-image'] };
    const gone = await build(built.models, 7);
    expect(row(gone, 'openai:whisper-1')?.status).toBe('retiring');
    expect(row(await build(gone.models, 35), 'openai:whisper-1')?.status).toBe('retired');
  });
});

describe('u007 note 12: a price for one direction only', () => {
  it('DENIAL: the direction without a price is not counted as free', async () => {
    serving.modelsDev = modelsDev({ cost: { input: 4 } });
    const built = await build([], 0);
    await writeCatalog(new SqliteStorage(':memory:'), config, built.models, { snapshot: 'catalog@t', refreshedAt: at(0), origin: 'refresh', sources: {}, sizes: {} });
    expect(callCost({ type: 'anthropic', model: 'claude-a', promptTokens: 1000, completionTokens: 1e6 }).costUsd).toBeGreaterThan(1);
    expect(callCost({ type: 'anthropic', model: 'claude-a', promptTokens: 1e6, completionTokens: 0 })).toMatchObject({ costUsd: 4, costSource: 'catalog' });
  });
});
