/**
 * @file test/unit/skill-load-usage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which skill was loaded (services/skill/load-usage.ts) and the report that answers it.
 *   Held here: the coordinate of each scope, without a version; that only an answer with SKILL.md is
 *   a load; the row's reader, surface and author; and that the reports `skill` and `tool`, which read
 *   one cut, each leave out the other's rows, in a person's report and in the node's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-load-usage.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { holdsInstructions, recordSkillLoad, skillCoordinate } from '../../src/services/skill/load-usage.js';
import { flushUsageBuffer, initUsageBuffer, recordUsageCall, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { readUsageReport } from '../../src/services/usage/usage-read.js';

const NODE = 'node-a';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;

describe('what a load is', () => {
  it.each([
    ['node:aimeat-writing', 'skill:node:aimeat-writing'],
    ['node:aimeat-writing@1.2.0', 'skill:node:aimeat-writing'],
    ['user:bob/notes', 'skill:bob/notes'],
    ['ws:org-1/ws-abc/team-guide', 'skill:ws:org-1/ws-abc/team-guide'],
  ])('%s is recorded as %s', (ref, coordinate) => {
    expect(skillCoordinate(ref)).toBe(coordinate);
  });

  it('a text that is no skill ref has no coordinate', () => {
    expect(skillCoordinate('not a ref')).toBeNull();
  });

  it('only an answer that holds SKILL.md is one', () => {
    expect(holdsInstructions({ 'SKILL.md': '# Notes' })).toBe(true);
    expect(holdsInstructions({ 'references/guide.md': 'x' })).toBe(false);
    expect(holdsInstructions({})).toBe(false);
  });
});

describe('the rows and the report', () => {
  let storage: Storage;
  beforeEach(() => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    resetUsageBuffer();
    initUsageBuffer(storage, 3_600_000);
  });
  afterEach(() => { resetUsageBuffer(); });

  it('names the reader, the skill, and the author when it is somebody else', async () => {
    recordSkillLoad({ ref: 'user:bob/notes', principal: AGENT, nodeId: NODE });
    recordSkillLoad({ ref: 'user:alice/own', principal: AGENT, nodeId: NODE });
    await flushUsageBuffer();
    const rows = await storage.listUsageCalls({ ownerGhii: ALICE, limit: 10 });
    const of = (coordinate: string) => rows.find(r => r.coordinate === coordinate);
    expect(of('skill:bob/notes')).toMatchObject({ surface: 'skill', actorGaii: AGENT, actorKind: 'agent', counterpartyGhii: `bob@${NODE}`, outcome: 'ok' });
    expect(of('skill:alice/own')).toMatchObject({ surface: 'skill', counterpartyGhii: '' });
  });

  it.each(['owner', 'node'] as const)('the reports skill and tool leave out each other\'s rows (%s)', async scope => {
    recordUsageCall({ ownerGhii: ALICE, actorGaii: AGENT, actorKind: 'agent', surface: 'mcp', coordinate: 'aimeat_skill_get', outcome: 'ok' });
    recordSkillLoad({ ref: 'node:aimeat-writing', principal: AGENT, nodeId: NODE });
    recordSkillLoad({ ref: 'node:aimeat-writing', principal: AGENT, nodeId: NODE });
    await flushUsageBuffer();
    const names = async (report: string) => {
      const r = await readUsageReport(storage, { report, scope, ownerGhii: ALICE });
      return { rows: JSON.stringify(r.groups), calls: r.totals.calls, last: r.groups[0]?.last_bucket };
    };
    const skill = await names('skill');
    expect(skill.rows).toContain('skill:node:aimeat-writing');
    expect(skill.rows).not.toContain('aimeat_skill_get');
    expect(skill.calls).toBe(2);
    expect(skill.last).toBe(new Date().toISOString().slice(0, 10));
    const tool = await names('tool');
    expect(tool.rows).toContain('aimeat_skill_get');
    expect(tool.rows).not.toContain('skill:node:');
    expect(tool.calls).toBe(1);
  });
});
