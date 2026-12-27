/**
 * @file test/unit/mcp-skill-get-fault.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_skill_get catches the error of each ref it tries and answers the last one's
 *   text. Through the node's tool chain (mcp/tool-registrar.ts), a storage failure in that read is
 *   answered INTERNAL_ERROR with the request id, never the database driver's own text, and a skill
 *   that does not exist still answers its own sentence. The first test failed on the code before the
 *   fix: the answer was the driver's message (security review M15, open item u005).
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-skill-get-fault.test.ts
 * @version-history
 *   2026-12-15 — Initial (security review M15, open item u005).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/services/schedule/system-fault-report.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/schedule/system-fault-report.js')>();
  return { ...real, reportSystemFault: vi.fn(async () => undefined) };
});

import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { toolRegistrar } from '../../src/mcp/tool-registrar.js';
import { registerSkillsTools } from '../../src/mcp/skills.js';

type Answer = { isError?: boolean; content: Array<{ text: string }> };
const NODE = 'skill-fault-node';
const AGENT = `claude#alice@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'http://localhost:40999', mcp: {} } as unknown as AimeatConfig;

/** aimeat_skill_get registered through the node's chain over `storage`, and its final handler. */
function skillGet(storage: Storage): (input: Record<string, unknown>) => Promise<Answer> {
  const handlers = new Map<string, (input: Record<string, unknown>, extra: unknown) => Promise<Answer>>();
  const capture = (...args: unknown[]) => { handlers.set(args[0] as string, args[args.length - 1] as never); return {}; };
  const registerTool = toolRegistrar(capture, {
    scopes: () => ['*'], principal: () => AGENT, roles: () => ['agent'], storage, config, declareAnswerSize: false,
  });
  registerSkillsTools({ registerTool } as unknown as McpServer, storage, config, () => AGENT, () => undefined, () => undefined, ['*']);
  return (input) => handlers.get('aimeat_skill_get')!(input, {});
}

describe('aimeat_skill_get when the read fails inside the node', () => {
  it('ATTACK: a storage failure answers INTERNAL_ERROR, not the driver\'s text', async () => {
    const real = new SqliteStorage(':memory:');
    const failing = new Proxy(real, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop === 'getMemory') {
          return () => Promise.reject(Object.assign(new Error('SQLITE_CORRUPT: database disk image is malformed (memory.value_json of alice@skill-fault-node)'), { name: 'SqliteError', code: 'SQLITE_CORRUPT' }));
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as Storage;
    const out = await skillGet(failing)({ ref: 'user:alice/notes' });
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/^INTERNAL_ERROR: The server could not finish this request\./);
    expect(JSON.stringify(out)).not.toContain('SQLITE_CORRUPT');
    real.close();
  });

  it('USE: a skill that does not exist still answers its own sentence', async () => {
    const storage = new SqliteStorage(':memory:');
    const out = await skillGet(storage as unknown as Storage)({ ref: 'user:alice/notes' });
    expect(out.isError).toBe(true);
    expect(out.content[0].text).not.toMatch(/^INTERNAL_ERROR/);
    expect(out.content[0].text.length).toBeGreaterThan(0);
    storage.close();
  });
});
