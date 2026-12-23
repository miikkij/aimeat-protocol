/**
 * @file test/unit/extension-ai-provider-charge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The charge of a call an extension serves (services/ai/extension-provider.ts), with the
 *   real extension run in its sandbox over a real SQLite storage.
 *   DENIAL: an amount the manifest prices and the action leaves out is not a charge of 0; the answer
 *   carries no charge, so the node prices the call as any other without one.
 *   KEPT: what the action counts is priced by the manifest, its own charge wins, and a price of 0 is 0.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-ai-provider-charge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38, F-aac3d756a9).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { extensionRunner } from '../../src/services/ai/extension-provider.js';
import type { AiOp } from '../../src/services/ai/types.js';
import type { AiProvider } from '../../src/services/ai/providers.js';

let node: AiUnitNode;
const NAME = 'charge-ai';
const manifest = `metadata:
  name: ${NAME}
  version: 1.0.0
  description: An AI service
  author: alice
provides:
  ai_provider:
    ops: [text, embed, transcribe]
    models:
      - { id: paid-1, name: Paid, price: { in_per_mtok: 1, out_per_mtok: 2, per_second: 0.01 } }
      - { id: free-1, name: Free, price: { in_per_mtok: 0, out_per_mtok: 0, per_second: 0 } }
    data_statement: "The text goes to the example service."
    hosts: [api.example-ai.com]
actions:
${['text', 'embed', 'transcribe'].map(op => `  - id: ai.${op}\n    method: POST\n    path: /ai.${op}\n    script: ai.js`).join('\n')}
`;
/** The action answers what the test asks for, in `input.answer`. */
const script = 'export default async function (ctx, input) { return input.answer; }';

beforeAll(async () => {
  node = await aiUnitNode({ nodeId: 'aimeat-ext-charge', settings: null });
  const built = buildExtensionRecordFromManifest(manifest, { 'ai.js': script }, node.config, 'alice', new Date().toISOString());
  if (!built.ok) throw new Error(built.message);
  await node.storage.createExtension({ ...built.record, status: 'active' });
}, 60_000);
afterAll(async () => { await node.close(); });

const run = async (op: AiOp, model: string, answer: Record<string, unknown>) => {
  const provider = { id: 'mine', type: 'extension', extension: NAME, title: 'Mine' } as unknown as AiProvider;
  const out = await extensionRunner(node.storage, node.config, node.owner, provider, undefined)(op, { model, answer } as never) as Record<string, unknown>;
  return op === 'transcribe' ? out.costUsd : (out.usage as Record<string, unknown> | undefined)?.costUsd;
};

describe('the charge of a call an extension serves', () => {
  it('DENIAL: a sound without a length, and a text without its token counts, is not a charge of 0', async () => {
    expect(await run('transcribe', 'paid-1', { text: 'hei' })).toBeUndefined();
    expect(await run('text', 'paid-1', { text: 'hei' })).toBeUndefined();
    expect(await run('text', 'paid-1', { text: 'hei', usage: { outputTokens: 500 } })).toBeUndefined();
    expect(await run('text', 'paid-1', { text: 'hei', usage: { inputTokens: 1000 } })).toBeUndefined();
    expect(await run('embed', 'paid-1', { embeddings: [[1]] })).toBeUndefined();
  });

  it('KEPT: a counted call has the manifest\'s price, the action\'s own charge wins, and a price of 0 is 0', async () => {
    expect(await run('transcribe', 'paid-1', { text: 'hei', durationSeconds: 30 })).toBeCloseTo(0.3, 9);
    expect(await run('text', 'paid-1', { text: 'hei', usage: { inputTokens: 1000, outputTokens: 500 } })).toBeCloseTo(0.002, 9);
    expect(await run('embed', 'paid-1', { embeddings: [[1]], usage: { inputTokens: 3 } })).toBeCloseTo(0.000003, 12);
    expect(await run('transcribe', 'paid-1', { text: 'hei', costUsd: 0.07 })).toBe(0.07);
    expect(await run('transcribe', 'free-1', { text: 'hei' })).toBe(0);
    expect(await run('text', 'free-1', { text: 'hei' })).toBe(0);
  });
});
