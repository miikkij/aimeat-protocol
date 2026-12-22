/**
 * @file test/unit/ai-functions/older-version-openness.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A version published closed stays closed for a caller outside the owner's side when a later
 *   version is open.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change prover, security review portion 33).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
vi.mock('../../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async () => ({ content: '{"upper":"HI"}', model: 'acme/private-model', usage: { costUsd: 0, totalTokens: 1 } })),
}));
import { functionNode, defOf, sessionOf, type FunctionNode, NODE } from './function-node.js';
import { runAiFunction } from '../../../src/services/ai-functions/run.js';
import { aiCallerOfPrincipal } from '../../../src/services/ai/caller-context.js';

const BOB = `bob@${NODE}`;
const FLOOR = { recipients: 'an AI provider in the EU', countries: ['EU'], training: false, retention: 'none', personalData: [] };
let n: FunctionNode;
beforeEach(async () => { n = functionNode(); await n.account('alice'); await n.account('bob'); });
afterEach(() => { n.close(); });

describe('a version published closed, after its author publishes a new version that is open', () => {
  it('does not give a stranger its instructions and its model', async () => {
    const owner = { payers: { allowed: ['owner'] } };
    await n.plant('alice', defOf({ name: 'price', prompt: 'SECRET MARGIN 37 PERCENT', ...owner, openness: { level: 'closed' }, floor: FLOOR }), { visibility: 'public' });
    const rec = await n.plant('alice', defOf({ name: 'price', version: '2.0.0', prompt: 'Say the public price.', ...owner }), { visibility: 'public' });
    const out = await runAiFunction({ storage: n.storage, config: n.config },
      { session: sessionOf(BOB), ai: aiCallerOfPrincipal(BOB), aiAllowed: true }, rec, { text: 'hi' }, { version: '1.0.0', dryRun: true });
    expect(out.version).toBe('1.0.0');
    expect(JSON.stringify(out.trace)).not.toContain('SECRET MARGIN');
    expect(out.model).toBe('hidden');
  });
});
