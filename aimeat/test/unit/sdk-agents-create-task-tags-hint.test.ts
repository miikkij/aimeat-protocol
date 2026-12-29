/**
 * @file test/unit/sdk-agents-create-task-tags-hint.test.ts
 * @description When createTask leaves out `tags`, its console line says how an app finds its own tasks
 *   again: an app marker in the title or in scope, which are stored (registry entry
 *   app/createtask-has-no-tags-field, aimeat-agents 1.5.2). The returned task and its ignored_fields
 *   stay as sdk-agents-create-task-ignored.test.ts holds them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-agents-create-task-tags-hint.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: () => void;
let agents: any;
let answer: Record<string, unknown>;

beforeAll(async () => {
  restore = installGlobals({});
  const session = {
    jwt: 'test', owner: 'alice', ghii: 'alice@node-1',
    fetch: async (path: string, opts: any = {}) => {
      if ((opts.method || 'GET').toUpperCase() === 'POST' && path === '/v1/agents/helper/tasks') {
        return { ok: true, data: { task: { id: 't-1', status: 'queued' }, ...answer } };
      }
      return { ok: false, error: { code: 'NOT_FOUND', message: 'no route ' + path } };
    },
  };
  // The browser globals come from installGlobals (phaser-stub.mjs), not from a DOM lib in the test types.
  const g = globalThis as any;
  g.window.AIMEAT = { auth: { getSession: () => session } };
  await import(new URL('../../src/static/sdk-libs/agents/index.js', import.meta.url).href);
  agents = g.window.AIMEAT.agents;
});
afterAll(() => restore());
beforeEach(() => { answer = {}; });

describe('createTask: the tags warning names what is stored', () => {
  it('names the title marker and scope when tags was left out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const task = await agents.createTask('helper', { description: 'sort the inbox', tags: ['inbox'] }, { allowDuplicate: true });
    expect(task.ignored_fields).toEqual(['tags']);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('not stored on the task: tags');
    expect(line).toContain('carry an app marker in title or scope');
    warn.mockRestore();
  });

  it('a field other than tags gets the line as before, without the marker advice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = { ignored_fields: ['colour'] };
    await agents.createTask('helper', { description: 'file the receipts' }, { allowDuplicate: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toBe('[aimeat-agents] createTask: not stored on the task: colour');
    warn.mockRestore();
  });

  it('a task whose every field was stored warns nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await agents.createTask('helper', { title: '[my-app] Deep dive', description: 'answer the mail', scope: [{ name: 'app', value: 'my-app' }] }, { allowDuplicate: true });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
