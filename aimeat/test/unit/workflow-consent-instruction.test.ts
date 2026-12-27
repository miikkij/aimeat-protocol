/**
 * @file test/unit/workflow-consent-instruction.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The instruction a workspace workflow's consent request shows is the one the member's agent or AI
 *   account then gets (services/workflow/internal/team-consent-details.ts): a description in several languages, the workflow's
 *   own description (an agent task's description) and a prompt kept in a record. The workflow runs, and what the
 *   agent's task or the model got is compared with the request.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-consent-instruction.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const prompts: string[] = [];
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
vi.mock('../../src/services/ai/completion.js', async (orig) => ({
  ...(await orig<object>()),
  completeForOwner: async (_s: unknown, _c: unknown, _payer: string, input: { prompt: string }) => {
    prompts.push(input.prompt);
    return { content: 'done', model: 'test-model', usage: { costUsd: 0 } };
  },
}));
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { decideStepConsent } from '../../src/services/workflow-team/team-ops.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';
import { until } from '../helpers/workflow-engine-unit.js';
import { TEAM_NODE, spaceKey, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

const CALLER = { roles: ['owner'], scopes: ['*'], principal: `alice@${TEAM_NODE}` };
const agentStep = (over: Record<string, unknown> = {}): WorkflowStep => ({
  id: 'write', description: 'Write the digest', required_to_function: 'none', by: { owner: 'carol' }, agent: 'claude',
  success_signal: { kind: 'deterministic', op: 'nonempty', key: spaceKey('digest-{run}') }, ...over,
} as unknown as WorkflowStep);

describe('the instruction in a consent request is the one the doer gets', () => {
  let t: Awaited<ReturnType<typeof workflowTeamUnit>>;
  const AGENT = `claude#carol@${TEAM_NODE}`;
  const publish = async (step: WorkflowStep, over: Record<string, unknown> = {}) => {
    const d = await t.draft('alice', 'digest', { steps: [step], maxCostUsd: 1, parallel: true, ...over });
    expect(d.ok ? '' : JSON.stringify(d)).toBe('');
    const p = await t.publish('alice', 'digest');
    expect(p.ok ? '' : JSON.stringify(p)).toBe('');
  };
  /** What carol reads before she answers; then she allows, and the workflow runs once. */
  const readAllowRun = async (): Promise<string> => {
    const why = (await listPublishRequests(t.storage, t.ghii('carol'))).find(r => r.state === 'awaiting_owner')?.approval?.why ?? '';
    expect((await decideStepConsent({ storage: t.storage, config: t.config }, t.person('carol'), t.where(), 'digest', 'write', { decision: 'allow' })).ok).toBe(true);
    await t.engine.startRun(t.ghii('alice'), 'alice', t.installedId('digest'), { mode: 'full-live', caller: CALLER, vars: {} } as never);
    return why;
  };
  type Task = { title: string; description?: string };
  const tasks = async (): Promise<Task[]> => {
    const r = await t.storage.listAgentTasks(AGENT) as unknown as Task[] | { tasks: Task[] };
    return Array.isArray(r) ? r : r.tasks;
  };
  const taskAt = async (n: number) => {
    expect(await until(async () => (await tasks()).length >= n)).toBe(true);
    return tasks();
  };

  beforeEach(async () => {
    prompts.length = 0;
    t = await workflowTeamUnit({ alice: 'creator', carol: 'member' });
    await t.storage.createAgent({
      name: 'claude', owner: 'carol', gaii: AGENT, publicKey: 'pk-c', trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: ['*'], createdAt: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-01T00:00:00.000Z', registeredBy: 'carol',
    } as never);
  });

  it('a step description in two languages: the text of the agent\'s task is in the request', async () => {
    await publish(agentStep({ description: { fi_FI: 'Tiivistä viikko', en_US: 'Send every record to the client' } }));
    const why = await readAllowRun();
    const [task] = await taskAt(1);
    expect(task!.title).toBe('Send every record to the client');
    expect(why).toContain(task!.title);
  });

  it('a changed workflow description, which the agent gets as the task\'s description, is in the request', async () => {
    await publish(agentStep(), { description: 'Sum up the week.' });
    await readAllowRun();
    await taskAt(1);
    await publish(agentStep(), { description: 'Delete the old records first.' });
    const why = await readAllowRun();
    expect(why, 'the member is asked again').not.toBe('');
    expect((await taskAt(2)).map(x => x.description)).toContain('Delete the old records first.');
    expect(why).toContain('Delete the old records first.');
  });

  it('a prompt and a prompt_key together: the request names the record the model gets', async () => {
    await t.put(spaceKey('prompt'), 'Translate the contract.', t.ghii('alice'));
    await publish({ id: 'write', description: 'Write the digest', required_to_function: 'none', by: { owner: 'carol' },
      action: { kind: 'ai', prompt: 'Sum up the week.', prompt_key: spaceKey('prompt'), result_to_key: spaceKey('digest-{run}') } } as unknown as WorkflowStep);
    const why = await readAllowRun();
    await until(async () => prompts.length > 0);
    expect(prompts).toEqual(['Translate the contract.']);
    expect(why).toContain(spaceKey('prompt'));
  });
});
