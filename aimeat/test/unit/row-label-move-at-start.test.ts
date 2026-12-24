/**
 * @file test/unit/row-label-move-at-start.test.ts
 * @description The start waits for the move of the row labels that another process runs, and the
 *   operator is told when the node opens before the labels are at their address (security review
 *   portion 51, F-fe85d26e6d). Every test goes through the start chain the node runs.
 * @usage pnpm vitest run test/unit/row-label-move-at-start.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { ContentLabelRow } from '../../src/storage/interface.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';
import { claimOnceOnlyStep } from '../../src/services/once-only-step.js';
import { ROW_ADDRESS_STEP_KEY } from '../../src/services/classification/row-address-move.js';
import { SECURITY_INCIDENT_PREFIX, securityOwner } from '../../src/services/security-incident.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const T = '2026-10-01T00:00:00.000Z';
const TYPE = 'row_label_move_unfinished';

let storage: SqliteStorage;
let config: AimeatConfig;
beforeEach(() => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, classificationMode: 'all' };
});
afterEach(() => { vi.restoreAllMocks(); storage.close(); });

/** alice's organism o1 with one row space, called "log" and stored under `ops.log`, and a labelled row. */
async function labelledRow(): Promise<void> {
  await storage.createOrganism({
    id: 'o1', name: 'Org', description: '', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
    admins: [], members: [], agentGaiis: [], boardId: '', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 3, appealsEnabled: false },
    memoryNamespace: 'organism.o1', createdAt: T, updatedAt: T,
  } as never);
  const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: T, updatedAt: T });
  await storage.createMembership({ id: 'm1', organismId: 'o1', ghii: 'alice', role: 'creator', status: 'active', joinedAt: T } as never);
  await put('organism.o1.meta.workspaces', { workspaces: [{ id: 'ws1', name: 'One', createdAt: T, createdBy: 'alice' }] });
  await put('organism.o1.w.ws1.meta.manifest', { manifestVersion: '1', name: 'One', kind: 'project', objectTypes: [{ name: 'log', namespace: 'ops.log', backing: 'rows' }] });
  await storage.putContentLabel({
    id: 'l1', kind: 'row', scope: 'organism:o1', key: 'ws1/log/r1', ownerGaii: null, label: 'luottamuksellinen', source: 'human', locked: true,
    suggestion: null, justification: null, humanSaid: null, history: [{ at: T, by: ALICE, source: 'human', action: 'set', from: 'sisainen', to: 'luottamuksellinen' }],
    setBy: ALICE, updatedAt: T,
  } as ContentLabelRow);
}
const labelAtAddress = async () => (await storage.getContentLabel({ kind: 'row', scope: 'organism:o1', key: 'ws1/ops.log/r1' }))?.label;
const incidents = async () => (await storage.listMemory(securityOwner(NODE), { prefix: SECURITY_INCIDENT_PREFIX }))
  .map(r => r.value as { type: string; status: string; params?: unknown }).filter(i => i.type === TYPE);

describe('the start and the move of the row labels', () => {
  it('moves the labels before it answers, and records nothing', async () => {
    await labelledRow();
    await runOnceOnlyKeepSteps(storage, config);
    expect(await labelAtAddress()).toBe('luottamuksellinen');
    expect(await incidents()).toEqual([]);
  });

  it('waits for the other process that runs the move', async () => {
    await labelledRow();
    const claim = await claimOnceOnlyStep(storage, `system@${NODE}`, ROW_ADDRESS_STEP_KEY);
    let finished = false;
    const other = new Promise<void>(resolve => setTimeout(resolve, 700)).then(async () => {
      finished = true;
      await claim!.finish({ at: new Date().toISOString(), since: claim!.ruleSince, moved: 1, exceptions: 0, unclear: 0 });
    });
    await runOnceOnlyKeepSteps(storage, config);
    expect(finished).toBe(true);
    await other;
    expect(await incidents()).toEqual([]);
  });

  it('opens and tells the operator when the move fails', async () => {
    await labelledRow();
    vi.spyOn(storage, 'putContentLabel').mockRejectedValue(new Error('connection lost'));
    await expect(runOnceOnlyKeepSteps(storage, config)).resolves.toBeUndefined();
    expect(await incidents()).toMatchObject([{ type: TYPE, status: 'open', params: {} }]);
  });

  it('starts at once on a node with no row labels, also while another process holds the step', async () => {
    await claimOnceOnlyStep(storage, `system@${NODE}`, ROW_ADDRESS_STEP_KEY);
    const wait = vi.spyOn(globalThis, 'setTimeout');
    await runOnceOnlyKeepSteps(storage, config);
    expect(wait.mock.calls.filter(([, ms]) => ms === 500)).toEqual([]);
    expect(await incidents()).toEqual([]);
  });

  it('the Security page has a name and a sentence for it in every language', () => {
    for (const tag of ['en', 'fi', 'es']) {
      const all = JSON.parse(readFileSync(new URL(`../../locales/${tag}.json`, import.meta.url), 'utf8')) as {
        admin: { security: { incidents: { type: Record<string, string>; detail: Record<string, string> } } };
      };
      expect(typeof all.admin.security.incidents.type[TYPE], tag).toBe('string');
      expect(typeof all.admin.security.incidents.detail[TYPE], tag).toBe('string');
    }
  });
});
