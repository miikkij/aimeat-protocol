/**
 * @file test/unit/workflow-check-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one check of a workflow keeps in memory and reads at most (services/workflow/internal/integrity-keys.ts and
 *   integrity-graph.ts). Counted, never measured by filling the memory:
 *   - a pair of record keys that the literal text decides is not kept, and every comparison counts to a limit;
 *   - a sub-workflow used by many steps is validated once for each of its versions, and its agents' offers are read once;
 *   - a check validates at most CHECK_MAX_VALIDATIONS definitions, says CHECK_TOO_LARGE past it, and refuses no save for it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-check-bounds.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-3e8daf6d77 and F-413964c26b).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyMatcher } from '../../src/services/workflow/internal/integrity.js';
import { workflowIntegrity } from '../../src/services/workflow/internal/integrity-graph.js';
import { checkWorkflow } from '../../src/services/workflow/integrity-check.js';
import { getWorkflow, validateWorkflow } from '../../src/services/workflow/store.js';
import { buildGAII } from '../../src/utils/gaii.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';
import { agentStep, aiStep, has, workflowUnit } from '../helpers/workflow-engine-unit.js';

const runs = (id: string, workflow: string): WorkflowStep => ({ id, description: id, required_to_function: 'none', action: { kind: 'workflow', workflow } } as WorkflowStep);
/** A step that reads a record nothing writes, so the check looks at the children's other versions. */
const looseReader = aiStep('use', { required_to_function: has('nobody.writes.this') });
const readsNone = async (): Promise<boolean> => false;

describe('the comparison of record keys', () => {
  it('keeps no pair that the literal text decides, however many are compared', () => {
    const m = new KeyMatcher();
    for (let i = 0; i < 5000; i++) {
      expect(m.meet(`in.${i}.{x}`, `out.${i}.{y}`)).toBe(false); // the start differs
      expect(m.meet(`{x}.${i}.a`, `{y}.${i}.b`)).toBe(false); // the end differs
      expect(m.meet(`plain.${i}`, `plain.${i}.x`)).toBe(false); // no variable in either
    }
    const kept = (m as unknown as { seen: Map<string, boolean> }).seen.size;
    expect(kept).toBe(0);
    expect(m.pairs).toBe(0);
    expect(m.exhausted).toBe(false);
  });

  it('counts those comparisons too: past the limit every answer is "may meet" and the matcher says so', () => {
    const m = new KeyMatcher(10, 1_000_000, 3);
    for (const i of [1, 2, 3]) expect(m.meet(`in.${i}`, `out.${i}`)).toBe(false);
    expect(m.exhausted).toBe(false);
    expect(m.meet('in.4', 'out.4')).toBe(true);
    expect(m.exhausted).toBe(true);
  });

  it('USE KEPT: a pair that was computed is answered from memory and computed once', () => {
    const m = new KeyMatcher();
    for (let i = 0; i < 3; i++) expect(m.meet('a.{x}.b.{y}', 'a.1.b.2')).toBe(true);
    expect(m.pairs).toBe(1);
  });
});

describe('the sub-workflows one check reads', () => {
  let u: ReturnType<typeof workflowUnit>;
  beforeEach(() => { u = workflowUnit(); });
  const saved = async (r: Promise<{ ok: boolean; errors?: string[] }>) => { const out = await r; expect(out.errors ?? []).toEqual([]); expect(out.ok).toBe(true); return out; };
  /** One check of workflow `id`, with every validation counted. */
  const check = async (id: string) => {
    const validate = vi.fn((n: string, d: Parameters<typeof validateWorkflow>[3], w?: Parameters<typeof validateWorkflow>[4]) => validateWorkflow(u.storage, u.config, n, d, w));
    const def = (await getWorkflow(u.storage, u.owner, id))!;
    const v = await validateWorkflow(u.storage, u.config, 'alice', def);
    const report = await workflowIntegrity({ storage: u.storage, config: u.config, validate }, { holderGhii: u.owner }, id, def, v.ok ? v.resolved ?? null : null, { mayRead: readsNone });
    return { report, validations: validate.mock.calls.length };
  };

  it('validates each version of a sub-workflow once, however many steps run it', async () => {
    for (let v = 1; v <= 6; v++) await saved(u.save('child', [aiStep('w', { action: { kind: 'ai', prompt: 'Write.', result_to_key: `out.v${v}` } })]));
    await saved(u.save('parent', [...Array.from({ length: 30 }, (_, i) => runs(`r${i}`, 'child')), looseReader]));
    const history = vi.spyOn(u.storage, 'listMemoryHistory');
    const { report, validations } = await check('parent');
    // Six versions: the one bound now and five earlier ones. Thirty steps times seven reads before.
    expect(validations).toBeLessThanOrEqual(7);
    expect(history.mock.calls.filter(c => c[1] === 'workflows.def.child').length).toBeLessThanOrEqual(1);
    expect(report.findings.some(f => f.code === 'CHECK_TOO_LARGE')).toBe(false);
    expect(report.findings.some(f => f.code === 'DANGLING_INPUT')).toBe(true);
  });

  it('stops at its limit with CHECK_TOO_LARGE, and the save goes through', async () => {
    for (let c = 0; c < 45; c++) await saved(u.save(`child${c}`, [aiStep('w', { action: { kind: 'ai', prompt: 'Write.', result_to_key: `out.c${c}` } })]));
    // Every child has ten earlier versions, each saved at a time of its own.
    const real = u.storage.listMemoryHistory.bind(u.storage);
    vi.spyOn(u.storage, 'listMemoryHistory').mockImplementation(async (owner, key, opts) => {
      const name = /^workflows\.def\.(child\d+)$/.exec(key)?.[1];
      if (!name) return real(owner, key, opts);
      const now = (await u.storage.getMemory(owner, key))!;
      return Array.from({ length: 10 }, (_, i) => ({ ...now, version: 100 + i, value: { ...(now.value as object), updatedAt: `2026-01-01T00:00:0${i}.000Z` } })) as never;
    });
    const out = await saved(u.save('parent', [...Array.from({ length: 45 }, (_, i) => runs(`r${i}`, `child${i}`)), looseReader])) as { integrity?: Array<{ code: string; severity: string }> };
    expect(out.integrity?.find(f => f.code === 'CHECK_TOO_LARGE')).toMatchObject({ severity: 'warning' });
    const { report, validations } = await check('parent');
    expect(validations).toBeLessThanOrEqual(400);
    expect(report.findings.filter(f => f.code === 'CHECK_TOO_LARGE')).toHaveLength(1);
    expect(report.findings.find(f => f.code === 'CHECK_TOO_LARGE')?.message).toContain('too many versions');
    // Nothing is said about keys it did not compare with everything.
    expect(report.findings.some(f => f.code === 'DANGLING_INPUT')).toBe(false);
  });

  it('reads one agent\'s offers once for the whole check', async () => {
    const offersKey = 'agents.bot.offers';
    await u.put(offersKey, { offers: [{ id: 'o', title: 'o', success_signal: has('out.bot'), required_to_function: 'none', deliverable: { location: { key: 'out.bot' } } }] }, buildGAII('bot', 'alice', u.config.nodeId));
    await saved(u.save('child', Array.from({ length: 10 }, (_, i) => agentStep(`w${i}`, { success_signal: has(`out.w${i}`) }))));
    await saved(u.save('parent', [runs('r1', 'child'), agentStep('own', { success_signal: has('out.own') })]));
    const def = await getWorkflow(u.storage, u.owner, 'parent');
    const validated = await validateWorkflow(u.storage, u.config, 'alice', def!);
    const read = vi.spyOn(u.storage, 'getMemory');
    const report = await checkWorkflow({ storage: u.storage, config: u.config }, u.owner, 'alice', 'parent', { mayRead: readsNone, validated });
    expect(report?.ok).toBe(true);
    expect(read.mock.calls.filter(c => c[1] === offersKey)).toHaveLength(1);
  });
});
