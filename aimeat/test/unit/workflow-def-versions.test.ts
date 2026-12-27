import { describe, it, expect } from 'vitest';
import { describeDefChange, defInputOf } from '../../src/services/workflow-record/def-versions.js';
import type { WorkflowDef } from '../../src/models/workflow-schemas.js';

// What one version of a workflow changed against the one before it, as step ids and setting names.

function def(extra: Partial<WorkflowDef> = {}): WorkflowDef {
  return {
    id: 'wf', title: { en_US: 'Digest' }, description: 'd', trigger: { kind: 'manual' }, vars: [],
    steps: [
      { id: 'fetch', agent: 'a', offer: 'o', description: 'x', timeout_min: 10 },
      { id: 'write', agent: 'a', offer: 'o', after: ['fetch'], description: 'x', timeout_min: 10 },
    ],
    on_step_fail: 'inspect', createdBy: 'o@n', createdAt: 't', updatedAt: 't', ...extra,
  };
}

describe('describeDefChange', () => {
  it('names nothing when the two definitions say the same, whatever the order of their fields', () => {
    const a = def();
    const b = def({ steps: [{ timeout_min: 10, description: 'x', offer: 'o', agent: 'a', id: 'fetch' }, a.steps[1]!], updatedAt: 'later' });
    expect(describeDefChange(a, b)).toEqual({ stepsAdded: [], stepsRemoved: [], stepsChanged: [], trigger: false, settings: [] });
  });

  it('names the steps added, removed and changed by id', () => {
    const a = def();
    const b = def({ steps: [{ ...a.steps[0]!, timeout_min: 30 }, { id: 'publish', agent: 'a', offer: 'o', after: ['fetch'], description: 'x' }] });
    const c = describeDefChange(a, b);
    expect(c.stepsAdded).toEqual(['publish']);
    expect(c.stepsRemoved).toEqual(['write']);
    expect(c.stepsChanged).toEqual(['fetch']);
  });

  it('a new condition on a step is a change to that step', () => {
    const a = def();
    const b = def({ steps: [a.steps[0]!, { ...a.steps[1]!, when: { kind: 'deterministic', key: 'k', op: 'exists' } }] });
    expect(describeDefChange(a, b).stepsChanged).toEqual(['write']);
  });

  it('names a changed trigger and the settings that differ', () => {
    const a = def();
    const b = def({ trigger: { kind: 'schedule', cron: '0 7 * * *' }, maxCostUsd: 0.5, parallel: true, title: { en_US: 'Weekly digest' } });
    const c = describeDefChange(a, b);
    expect(c.trigger).toBe(true);
    expect(c.settings.sort()).toEqual(['maxCostUsd', 'parallel', 'title']);
  });

  it('who saved it and when are not a change', () => {
    const a = def();
    const b = def({ savedBy: { kind: 'owner', id: 'o@n' } as never, updatedAt: 'later', authority: 2 } as Partial<WorkflowDef>);
    expect(describeDefChange(a, b)).toEqual({ stepsAdded: [], stepsRemoved: [], stepsChanged: [], trigger: false, settings: [] });
  });
});

describe('defInputOf', () => {
  it('gives back what the author wrote and none of what the node stamped', () => {
    const d = def({ maxCostUsd: 1, parallel: true, savedBy: { kind: 'owner', id: 'o@n' } as never, authority: 2 } as Partial<WorkflowDef>);
    const body = defInputOf(d);
    expect(Object.keys(body).sort()).toEqual(['description', 'maxCostUsd', 'on_step_fail', 'parallel', 'steps', 'title', 'trigger', 'vars']);
    expect(body.steps).toEqual(d.steps);
  });
});
