/**
 * @file test/unit/mcp-organism-agent-gate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node MCP's organism agent gate (mcp/organism-agent-gate.ts), on real SQLite storage
 *   through the node's own wrapper chain (mcp/tool-registrar.ts):
 *   - a tool that names the organism `organism` (secret shares, Design Book) refuses an agent the
 *     organism does not admit, as one that names it `organism_id` does, and its handler does not run;
 *   - every top-level input name the tool catalog uses for an organism id is one the gate reads;
 *   - a listed agent and the owner in person still reach the tool;
 *   - another account's agent is told the same of the private organism and of an id nobody has.
 *   The first test failed on the code before the fix (security review M15, F-eb86ccc3b2).
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-organism-agent-gate.test.ts
 * @version-history
 *   2026-12-29 — Stopping a follow passes the gate; following does not.
 *   2026-12-26 — The company tools, which only store the id.
 *   2026-12-25 — Strangers and the tools with a rule of their own; the organism is stored with the bare
 *     account names the node stores (consumer accounts phase 1, row 7).
 *   2026-12-15 — Initial (security review M15, F-eb86ccc3b2).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { toolRegistrar } from '../../src/mcp/tool-registrar.js';
import { ORGANISM_ARGUMENTS } from '../../src/mcp/organism-agent-gate.js';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../src/tool-catalog/definitions.js';

type AnyFn = (...args: unknown[]) => unknown;
type Answer = { isError?: boolean; content: Array<{ text: string }> };

const NODE = 'gate-test-node';
const ORG = 'org-gate-test';
const ALICE = `alice@${NODE}`;
const LISTED = `listed#alice@${NODE}`;
const UNLISTED = `other#alice@${NODE}`;
const config = { nodeId: NODE, mcp: {} } as unknown as AimeatConfig;

let storage: SqliteStorage;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const at = new Date().toISOString();
  await storage.createOrganism({
    id: ORG, name: 'Gate Org', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice',
    owners: ['alice'], admins: ['alice'], members: ['alice'], agentGaiis: [LISTED], agentAccess: 'listed', boardId: 'b1',
    joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
});
afterAll(() => { storage.close(); });

/** One tool registered through the node's chain for `principal`, and its final handler. */
function registered(name: string, principal: string): { tool: AnyFn; run: ReturnType<typeof vi.fn> } {
  let tool: AnyFn = () => undefined;
  const register = (...args: unknown[]) => { tool = args[args.length - 1] as AnyFn; return {}; };
  const run = vi.fn(async () => ({ content: [{ type: 'text', text: 'ran' }] }));
  toolRegistrar(register, {
    scopes: () => ['*'], principal: () => principal, roles: () => ['agent'],
    storage: storage as unknown as Storage, config, declareAnswerSize: false,
  })(name, { description: name }, run);
  return { tool, run };
}

describe('the organism agent gate', () => {
  it('ATTACK: refuses an unlisted agent on a tool that names the organism `organism`, and the tool does not run', async () => {
    for (const name of ['aimeat_secret_share_create', 'aimeat_designbook_kit_default']) {
      const { tool, run } = registered(name, UNLISTED);
      const out = await tool({ organism: ORG }, {}) as Answer;
      expect(out.isError).toBe(true);
      expect(out.content[0].text).toMatch(/^AGENT_NOT_ADMITTED: /);
      expect(run).not.toHaveBeenCalled();
    }
  });

  it('still refuses an unlisted agent on a tool that names it `organism_id`', async () => {
    const { tool, run } = registered('aimeat_organism_overview', UNLISTED);
    const out = await tool({ organism_id: ORG }, {}) as Answer;
    expect(out.content[0].text).toMatch(/^AGENT_NOT_ADMITTED: /);
    expect(run).not.toHaveBeenCalled();
  });

  it('USE: a listed agent and the owner in person reach the tool, whichever name the organism has', async () => {
    for (const who of [LISTED, ALICE]) {
      for (const input of [{ organism: ORG }, { organism_id: ORG }]) {
        const { tool, run } = registered('aimeat_secret_share_create', who);
        const out = await tool(input, {}) as Answer;
        expect(out.isError).toBeFalsy();
        expect(run).toHaveBeenCalledTimes(1);
      }
    }
  });

  it('ATTACK: another account\'s agents are told of the private organism exactly what they are told of an id nobody has', async () => {
    for (const who of [`x#bob@${NODE}`, `y#carol@${NODE}`]) {
      for (const field of ['organism', 'organism_id']) {
        const { tool, run } = registered(field === 'organism' ? 'aimeat_secret_share_create' : 'aimeat_organism_overview', who);
        const real = await tool({ [field]: ORG }, {}) as Answer;
        const made = await tool({ [field]: 'org-nobody-has' }, {}) as Answer;
        expect(real).toEqual(made);
        expect(real.content[0].text).toMatch(/^NOT_FOUND: /);
        expect(run).not.toHaveBeenCalled();
      }
    }
  });

  it('USE: a tool with a rule of its own for an unknown organism runs for a stranger, and still refuses the owner\'s unlisted agent', async () => {
    for (const name of ['aimeat_designbook_kit', 'aimeat_trail_list', 'aimeat_skill_list', 'aimeat_organism_join', 'aimeat_company_create', 'aimeat_company_update']) {
      const field = name === 'aimeat_designbook_kit' ? 'organism' : 'organism_id';
      const stranger = registered(name, `x#bob@${NODE}`);
      await stranger.tool({ [field]: ORG }, {});
      await stranger.tool({ [field]: 'org-nobody-has' }, {});
      expect(stranger.run).toHaveBeenCalledTimes(2);
      const own = registered(name, UNLISTED);
      const out = await own.tool({ [field]: ORG }, {}) as Answer;
      expect(out.content[0].text).toMatch(/^AGENT_NOT_ADMITTED: /);
      expect(own.run).not.toHaveBeenCalled();
    }
  });

  it('USE: stopping a follow runs for an agent the organism does not admit and for an id nobody has', async () => {
    for (const who of [UNLISTED, `x#bob@${NODE}`]) {
      for (const organism_id of [ORG, 'org-nobody-has']) {
        const { tool, run } = registered('aimeat_workspace_follow', who);
        const out = await tool({ organism_id, follow: false }, {}) as Answer;
        expect(out.isError, `${who} at ${organism_id}: ${out.content[0].text}`).toBeFalsy();
        expect(run).toHaveBeenCalledTimes(1);
      }
    }
  });

  it('ATTACK: following, and `follow: false` on another tool, are refused as before', async () => {
    for (const [name, input] of [
      ['aimeat_workspace_follow', {}], ['aimeat_workspace_follow', { follow: true }], ['aimeat_workspace_follow', { follow: 'false' }],
      ['aimeat_workspace_follows', { follow: false }], ['aimeat_workspace_read', { follow: false }],
    ] as const) {
      const barred = registered(name, UNLISTED);
      expect((await barred.tool({ organism_id: ORG, ...input }, {}) as Answer).content[0].text).toMatch(/^AGENT_NOT_ADMITTED: /);
      expect(barred.run).not.toHaveBeenCalled();
      const stranger = registered(name, `x#bob@${NODE}`);
      expect((await stranger.tool({ organism_id: ORG, ...input }, {}) as Answer).content[0].text).toMatch(/^NOT_FOUND: /);
      expect(stranger.run).not.toHaveBeenCalled();
    }
  });

  it('reads every top-level input name the catalog uses for an organism id', () => {
    const names = new Set<string>();
    for (const def of CLI_FALLBACK_TOOL_DEFINITIONS) {
      for (const [field, spec] of Object.entries(def.input ?? {})) {
        if (/organism/.test(field) && (spec as { type?: string }).type === 'string') names.add(field);
      }
    }
    expect(names.size).toBeGreaterThan(0);
    expect([...names].filter(n => !ORGANISM_ARGUMENTS.includes(n))).toEqual([]);
  });
});
