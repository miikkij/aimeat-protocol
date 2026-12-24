/**
 * @file test/unit/workflow-timer-installed-copy.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of a new time on a workflow's timer (services/schedule/workflow-timer.ts) names a way that
 *   works: for the installed copy of a workspace workflow, a draft with a new trigger and a publish; for a person's own
 *   workflow, a save.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-timer-installed-copy.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { isWorkflowTimer, workflowTimerRefusal } from '../../src/services/schedule/workflow-timer.js';
import { schedIdFor } from '../../src/services/workflow/lifecycle.js';
import { getWorkflow, saveWorkflow } from '../../src/services/workflow/store.js';
import { ORG, WS, questionStep, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

const CLOCK = { kind: 'schedule', cron: '0 7 1 1 *' };
type Unit = Awaited<ReturnType<typeof workflowTeamUnit>>;
const timerOf = (t: Unit, id: string) => ({
  id: schedIdFor(id, t.ghii('alice')), type: 'workflow', ownerScope: t.ghii('alice'), cron: CLOCK.cron, input: { workflowId: id },
}) as never;

describe('the refusal of a new time on a workflow\'s timer', () => {
  it('a workspace workflow: names the draft and the publish with its ids, and they change the time', async () => {
    const t = await workflowTeamUnit({ alice: 'creator' });
    const publish = async (trigger: Record<string, unknown>) => {
      const d = await t.draft('alice', 'digest', { steps: [questionStep('ask', { owner: 'alice' })], trigger });
      expect(d.ok ? '' : JSON.stringify(d)).toBe('');
      expect((await t.publish('alice', 'digest')).ok).toBe(true);
    };
    await publish(CLOCK);
    const id = t.installedId('digest');
    const message = (await workflowTimerRefusal(t.storage, timerOf(t, id)))?.message ?? '';
    expect(message).toContain('aimeat_workflow_publish');
    expect(message).toContain(`id "digest", organism_id "${ORG}", ws "${WS}"`);
    expect(message, 'the installed copy takes no save, so its own id is not named').not.toContain(id);
    // The way it names: a draft with another trigger, published. The timer then belongs to no clock.
    await publish({ kind: 'manual' });
    expect((await getWorkflow(t.storage, t.ghii('alice'), id))?.trigger?.kind).toBe('manual');
    expect(await isWorkflowTimer(t.storage, timerOf(t, id))).toBe(false);
  });

  it('a person\'s own workflow: names the save alone', async () => {
    const t = await workflowTeamUnit({ alice: 'creator' });
    const step = { ...questionStep('ask', { owner: 'alice' }), by: undefined };
    const saved = await saveWorkflow(t.storage, t.config, t.ghii('alice'), 'alice', 'mine',
      { title: 'Mine', description: 'My own', vars: [], on_step_fail: 'inspect', steps: [step], trigger: CLOCK } as never, t.ghii('alice'));
    expect(saved.ok ? '' : JSON.stringify(saved)).toBe('');
    const message = (await workflowTimerRefusal(t.storage, timerOf(t, 'mine')))?.message ?? '';
    expect(message).toContain('"mine"');
    expect(message).toContain('aimeat_workflow_save');
    expect(message).not.toContain('aimeat_workflow_publish');
  });
});
