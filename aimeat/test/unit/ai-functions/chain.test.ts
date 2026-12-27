/**
 * @file test/unit/ai-functions/chain.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure parts of AI functions phase 2: the body kinds, `calls` and `limits` of a
 *   definition, the chain (declared calls, cycle, depth, ceiling, deadline, the lock that wins, an
 *   update plan's override), the invoke options and the check of a pasted result.
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import { describe, it, expect } from 'vitest';
import { checkDefinition, withDefaults, type AiFunctionDefinition, type AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';
import { addSpend, bodyChainOf, chainFromRef, chainRef, enterCall, registerChain, releaseChain, topChain } from '../../../src/services/ai-functions/chain.js';
import { functionOptionsOf } from '../../../src/services/ai-functions/invoke-options.js';
import { checkFunctionOutput, FunctionRunError } from '../../../src/services/ai-functions/run.js';

const io = {
  input: { type: 'object', properties: { text: { type: 'string' } } },
  output: { type: 'object', required: ['upper'], properties: { upper: { type: 'string' } } },
};
const base = { name: 'outer', version: '1.0.0', title: 'Outer', summary: 'Calls inner.', ...io };

const defOf = (over: Record<string, unknown>): AiFunctionDefinition => {
  const r = checkDefinition({ ...base, ...over });
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

describe('checkDefinition, phase 2', () => {
  it('takes a workflow body with a {run} output key and a lock', () => {
    const d = defOf({ body: { kind: 'workflow', workflow: 'shout', version: 3, output_key: 'fn.shout.{run}.out' }, calls: [{ function: 'aifn:alice/inner', version: '1.2.0' }] });
    expect(d.body).toEqual({ kind: 'workflow', workflow: 'shout', version: 3, outputKey: 'fn.shout.{run}.out' });
    expect(d.calls).toEqual([{ function: 'aifn:alice/inner', version: '1.2.0' }]);
    expect(d.limits).toEqual({ maxDepth: 4, timeoutMs: 120_000 });
  });

  it('takes an extension body', () => {
    expect(defOf({ body: { kind: 'extension', extension: 'alice/tools', action: 'shout' } }).body).toEqual({ kind: 'extension', extension: 'alice/tools', action: 'shout' });
  });

  it.each([
    [{ body: { kind: 'workflow', workflow: 'wf', version: 1, output_key: 'fn.out' } }, '{run}'],
    [{ body: { kind: 'workflow', workflow: 'wf', output_key: 'fn.{run}' } }, 'version'],
    [{ body: { kind: 'robot' } }, 'prompt, workflow or extension'],
    [{ prompt: 'x', calls: [{ function: 'aifn:a/bb', version: '1.0.0' }] }, 'workflow or an extension body'],
    [{ body: { kind: 'extension', extension: 'tools', action: 'y' }, calls: [{ function: 'aifn:a/bb', version: '1.0.0' }, { function: 'aifn:a/bb', version: '2.0.0' }] }, 'twice'],
    [{ body: { kind: 'extension', extension: 'tools', action: 'y' }, calls: [{ function: 'aifn:a/bb' }] }, 'version'],
    [{ prompt: 'x', limits: { maxDepth: 9 } }, 'maxDepth'],
    [{ prompt: 'x', limits: { timeoutMs: 10 } }, 'timeoutMs'],
    [{ prompt: 'x', limits: { maxCostUsdPerRun: 0 } }, 'maxCostUsdPerRun'],
  ])('refuses %j, naming %s', (over, words) => {
    const r = checkDefinition({ ...base, ...over });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(words);
  });

  it('reads a phase-1 version as one with no calls and the default limits', () => {
    const old = { ...defOf({ prompt: 'x' }) } as Partial<AiFunctionDefinition>;
    delete old.calls; delete old.limits;
    const d = withDefaults(old as AiFunctionDefinition);
    expect(d.calls).toEqual([]);
    expect(d.limits.maxDepth).toBe(4);
  });
});

const codeOf = (fn: () => unknown): string | undefined => {
  try { fn(); return undefined; } catch (err) { return err instanceof FunctionRunError ? err.code : 'OTHER'; }
};

describe('the chain', () => {
  const outer = defOf({ body: { kind: 'workflow', workflow: 'wf', version: 1, output_key: 'o.{run}' }, calls: [{ function: 'aifn:a/inner', version: '1.0.0' }], limits: { maxDepth: 1, maxCostUsdPerRun: 0.5 } });

  it('at the top, any function and the asked version', () => {
    expect(enterCall(topChain(), 'aifn:a/x', '2.0.0')).toBe('2.0.0');
  });

  it('inside a body: the declared call at its locked version, whatever was asked', () => {
    const inner = bodyChainOf(topChain(), 'aifn:a/outer', outer);
    expect(enterCall(inner, 'aifn:a/inner', '9.9.9')).toBe('1.0.0');
    expect(codeOf(() => enterCall(inner, 'aifn:a/other'))).toBe('CALL_NOT_DECLARED');
  });

  it('refuses a cycle', () => {
    const selfCalling = defOf({ body: { kind: 'extension', extension: 'tools', action: 'y' }, calls: [{ function: 'aifn:a/outer', version: '1.0.0' }] });
    const inner = bodyChainOf(topChain(), 'aifn:a/outer', selfCalling);
    expect(codeOf(() => enterCall(inner, 'aifn:a/outer'))).toBe('FUNCTION_CYCLE');
  });

  it('refuses past the depth the path allows', () => {
    const one = bodyChainOf(topChain(), 'aifn:a/outer', outer); // maxDepth 1: one level below
    const innerDef = defOf({ name: 'inner', body: { kind: 'extension', extension: 'tools', action: 'y' }, calls: [{ function: 'aifn:a/deep', version: '1.0.0' }] });
    expect(enterCall(one, 'aifn:a/inner')).toBe('1.0.0');
    const two = bodyChainOf(one, 'aifn:a/inner', innerDef);
    expect(codeOf(() => enterCall(two, 'aifn:a/deep'))).toBe('DEPTH_EXCEEDED');
  });

  it('refuses a call once the chain spent its ceiling, the lowest on the path', () => {
    const inner = bodyChainOf(topChain(), 'aifn:a/outer', outer);
    expect(inner.ceilingUsd).toBe(0.5);
    addSpend(inner, 0.6);
    expect(codeOf(() => enterCall(inner, 'aifn:a/inner'))).toBe('COST_CEILING');
  });

  it('refuses a call after the deadline', () => {
    const c = topChain({ timeoutMs: -1 });
    expect(codeOf(() => enterCall(c, 'aifn:a/x'))).toBe('FUNCTION_TIMEOUT');
  });

  it('an update plan\'s override wins over the lock', () => {
    const inner = bodyChainOf(topChain({ override: { 'aifn:a/inner': '2.0.0' } }), 'aifn:a/outer', outer);
    expect(enterCall(inner, 'aifn:a/inner')).toBe('2.0.0');
  });

  it('crosses a workflow run: the live chain by its id, else the snapshot with its own spend', () => {
    const inner = bodyChainOf(topChain(), 'aifn:a/outer', outer);
    const ref = chainRef(inner);
    registerChain(inner);
    expect(chainFromRef(ref)).toBe(inner);
    releaseChain(inner);
    const rebuilt = chainFromRef(ref);
    expect(rebuilt).not.toBe(inner);
    expect(enterCall(rebuilt, 'aifn:a/inner')).toBe('1.0.0');
  });
});

describe('the invoke options', () => {
  it('reads the three fields', () => {
    expect(functionOptionsOf({ dry_run: true, compare_version: '1.0.0' })).toEqual({ ok: true, value: { dryRun: true, compareVersion: '1.0.0' } });
    expect(functionOptionsOf({ check_output: { upper: 'A' } })).toEqual({ ok: true, value: { checkOutput: { upper: 'A' } } });
  });
  it.each([
    [{ dry_run: 'yes' }, 'dry_run'],
    [{ compare_version: 'latest' }, 'compare_version'],
    [{ check_output: 'x', dry_run: true }, 'runs nothing'],
    [{ check_output: 'x'.repeat(200_001) }, 'at most'],
  ])('refuses %j', (body, words) => {
    const r = functionOptionsOf(body as Record<string, unknown>);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(words);
  });
});

describe('checkFunctionOutput', () => {
  const rec: AiFunctionRecord = {
    spec: 'aimeat.ai-function/v1', name: 'outer', ownerGhii: 'alice@n', current: '1.0.0',
    versions: [{ version: '1.0.0', def: defOf({ prompt: 'x' }), publishedAt: '', publishedBy: 'alice@n' }], createdAt: '', updatedAt: '',
  };
  it('checks an object and text that holds one', () => {
    expect(checkFunctionOutput(rec, { upper: 'HI' })).toMatchObject({ valid: true, version: '1.0.0' });
    expect(checkFunctionOutput(rec, 'Here: {"upper":"HI"}')).toMatchObject({ valid: true, output: { upper: 'HI' } });
  });
  it('says what is wrong', () => {
    expect(checkFunctionOutput(rec, { lower: 'hi' }).valid).toBe(false);
    expect(checkFunctionOutput(rec, 'no json here').errors?.[0]).toContain('no JSON object');
    expect(checkFunctionOutput(rec, ['x']).valid).toBe(false);
  });
});
