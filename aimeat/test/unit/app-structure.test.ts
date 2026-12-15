/**
 * @file test/unit/app-structure.test.ts
 * @description The rules of the app plan and the structure steps, without a node: what a plan write
 *   accepts and refuses (services/app/plan.ts readPlanPatch, held to the node's own registries), and
 *   how the eight steps read a plan, a draft and a published app (services/app/structure.ts).
 * @version-history
 *   v1.4.0 — 2026-12-15 — The kit's nav values ("side", "bottom") are refused with their match in the plan.
 *   v1.3.0 — 2026-11-27 — The `frame` and `moments` choices: closed lists from the registry, moments as a
 *     sorted, deduplicated list (wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   v1.2.0 — 2026-10-30 — Layouts the AI drew (proposals); a layout or nav id is held to them where the plan is written.
 *   v1.1.0 — 2026-10-29 — A custom layout or nav with a note.
 *   v1.0.0 — 2026-10-29 — Initial (wish-sovelluksen-rakenne-ja-tila-sivu-luonnoksesta-asti-josta-voi).
 */
import { describe, it, expect } from 'vitest';
import { readPlanPatch, allowedChoiceValues, strayChoice, APP_PLAN_SPEC, type AppPlan } from '../../src/services/app/plan.js';
import { computeStructure, nextStep, STEP_IDS } from '../../src/services/app/structure.js';
import { LOOKS } from '../../src/data/atelier-looks.js';
import { UI_LAYOUT_PRESETS } from '../../src/services/app-ui/layouts.js';
import { APP_FRAMES, APP_MOMENTS } from '../../src/services/app-ui/registry.js';

const plan = (over: Partial<AppPlan> = {}): AppPlan => ({
  spec: APP_PLAN_SPEC, appId: 'alice/a.html', choices: {}, updatedBy: 'alice', updatedByPrincipal: 'alice@n',
  updatedAt: '2026-10-29T00:00:00Z', revision: 1, createdAt: '2026-10-29T00:00:00Z', ...over,
});
const base = { plan: null, app: null, hasDraft: false, specWritten: false, map: null, builders: 0, legalMissing: [] as string[] };
const state = (steps: ReturnType<typeof computeStructure>, id: string) => steps.find((s) => s.id === id)!.state;

describe('what a plan write accepts', () => {
  it('takes every look and every layout preset the node serves, so a new one is valid with no change', () => {
    expect(allowedChoiceValues('look')).toEqual(LOOKS.map((l) => l.id));
    expect(allowedChoiceValues('layout')).toEqual([...UI_LAYOUT_PRESETS.map((p) => p.id), 'custom']);
    for (const l of LOOKS) expect(readPlanPatch({ choices: { look: { value: l.id } } }).ok, l.id).toBe(true);
  });
  it('refuses a value the node does not offer, naming the ones it does', () => {
    const r = readPlanPatch({ choices: { look: { value: 'teleport' } } });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toContain('flat');
    // A layout or nav value in the id form may name an option the AI drew, so the plan as written decides.
    expect(strayChoice(plan({ choices: { nav: { value: 'teleport', by: 'ai', state: 'done', at: '' } } }))).toContain('bottom-bar');
  });
  it('names the plan\'s match for the kit\'s own nav values, which the kit handbook writes', () => {
    const side = strayChoice(plan({ choices: { nav: { value: 'side', by: 'ai', state: 'done', at: '' } } }));
    expect(side).toMatch(/^"side" is the Atelier kit's AIMEAT\.atelier\.app\(\{ nav: 'side' \}\), not a nav mode of the plan\. In the plan it is frame "tool" with nav "rail"\./);
    expect(strayChoice(plan({ choices: { nav: { value: 'bottom', by: 'ai', state: 'done', at: '' } } }))).toContain('In the plan it is nav "bottom-bar".');
    expect(strayChoice(plan({ choices: { nav: { value: 'teleport', by: 'ai', state: 'done', at: '' } } }))).not.toContain('Atelier kit');
    // The match it names is accepted.
    expect(strayChoice(plan({ choices: { nav: { value: 'rail', by: 'ai', state: 'done', at: '' }, frame: { value: 'tool', by: 'ai', state: 'done', at: '' } } }))).toBeNull();
  });
  it('refuses a choice key that does not exist and a state that is neither waiting nor done', () => {
    expect(readPlanPatch({ choices: { colour: { value: 'red' } } }).ok).toBe(false);
    expect(readPlanPatch({ choices: { look: { value: 'flat', state: 'maybe' } } }).ok).toBe(false);
  });
  it('reads null and an empty string as clearing a field, and leaves out what was not sent', () => {
    const r = readPlanPatch({ purpose: '', now: null, choices: { look: null } });
    expect(r.ok && r.patch).toEqual({ purpose: null, now: null, choices: { look: null } });
  });
  it('holds a genre to the Design Book id form and the data statement to its shape', () => {
    expect(readPlanPatch({ choices: { genre: 'nightfloor' } }).ok).toBe(true);
    expect(readPlanPatch({ choices: { genre: 'Not An Id!' } }).ok).toBe(false);
    expect(readPlanPatch({ data: { summary: 'x', personalData: 'maybe' } }).ok).toBe(false);
  });
  it('takes a custom layout or nav only with a note, and the refusal of an unknown one names custom', () => {
    // Cold Opus runs of a 3D game reached for "single" and "agent-decides" and had no value to write.
    expect(strayChoice(plan({ choices: { layout: { value: 'single', by: 'ai', state: 'done', at: '' } } }))).toContain('"custom"');
    expect(readPlanPatch({ choices: { layout: { value: 'Agent decides!' } } }).ok).toBe(false);
    expect(readPlanPatch({ choices: { layout: { value: 'custom' } } }).ok).toBe(false);
    expect(readPlanPatch({ choices: { nav: { value: 'custom', note: 'One screen; the cube turns by drag.' } } }).ok).toBe(true);
  });
});

describe('the frame and the moments', () => {
  it('a frame is one of the registry\'s frames; another value is refused, naming them', () => {
    expect(allowedChoiceValues('frame')).toEqual([...APP_FRAMES]);
    const r = readPlanPatch({ choices: { frame: { value: 'stage' } } });
    expect(r.ok && r.patch.choices?.frame).toEqual({ value: 'stage' });
    const bad = readPlanPatch({ choices: { frame: { value: 'theatre' } } });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.message).toContain('reading');
    expect(readPlanPatch({ choices: { frame: { value: 'custom', note: 'x' } } }).ok).toBe(false);
  });
  it('moments is a list, stored sorted and without repeats', () => {
    const r = readPlanPatch({ choices: { moments: { value: 'propose:draft, ask:signIn,propose:draft', note: 'Sign-in first.' } } });
    expect(r.ok && r.patch.choices?.moments).toEqual({ value: 'ask:signIn,propose:draft', note: 'Sign-in first.' });
    const all = readPlanPatch({ choices: { moments: [...APP_MOMENTS].reverse().join(',') } });
    expect(all.ok && all.patch.choices?.moments?.value).toBe([...APP_MOMENTS].sort().join(','));
  });
  it('moments refuses an unknown id and more than twelve, and takes the empty string as none', () => {
    const bad = readPlanPatch({ choices: { moments: { value: 'ask:signIn,ask:telepathy' } } });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.message).toContain('ask:telepathy');
    expect(!bad.ok && bad.message).toContain('handoff:prompt');
    expect(readPlanPatch({ choices: { moments: Array(13).fill('ask:signIn').join(',') } }).ok).toBe(false);
    const none = readPlanPatch({ choices: { moments: { value: '' } } });
    expect(none.ok && none.patch.choices?.moments).toEqual({ value: '' });
  });
  it('a frame or moments the person chose and the AI has not built makes the layout step in progress', () => {
    const waiting = computeStructure({ ...base, plan: plan({ choices: { frame: { value: 'stage', by: 'owner', state: 'waiting', at: '' } } }) });
    const layout = waiting.find((s) => s.id === 'layout')!;
    expect(layout.state).toBe('progress');
    expect(layout.detail.frame).toMatchObject({ value: 'stage', by: 'owner' });
    // The AI's own moments, built at once, leave the layout step where layout and nav put it.
    const ai = computeStructure({ ...base, plan: plan({ choices: { moments: { value: 'ask:signIn', by: 'ai', state: 'done', at: '', note: 'Members only.' } } }) });
    expect(state(ai, 'layout')).toBe('optional');
    expect(computeStructure(base).find((s) => s.id === 'layout')!.detail).not.toHaveProperty('frame');
  });
});

describe('layouts the AI drew for the app', () => {
  const sketch = [{ height: 's', cells: [{ w: 'full', label: 'Vuoro', tone: 'ink' }] }, { height: 'l', cells: [{ w: 'main', label: 'Kuutio', tone: 'sun' }, { w: 'side', label: 'Kerrokset' }] }];
  const option = (id: string) => ({ id, name: 'Lauta ja kerrokset', note: 'Kuutio isona, kerrokset vieressä.', sketch });

  it('takes up to four options with a sketch, and a choice of one in the same write', () => {
    const r = readPlanPatch({ proposals: { layout: [option('board-layers'), option('board-only')] }, choices: { layout: { value: 'board-layers' } } });
    expect(r.ok).toBe(true);
    const written = plan({ proposals: r.ok ? (r.patch.proposals as AppPlan['proposals']) : {}, choices: { layout: { value: 'board-layers', by: 'owner', state: 'waiting', at: '' } } });
    expect(strayChoice(written)).toBeNull();
  });
  it('refuses a preset id, a sketch that does not draw, five options and a key that takes none', () => {
    expect(readPlanPatch({ proposals: { layout: [option('dashboard')] } }).ok).toBe(false);
    expect(readPlanPatch({ proposals: { layout: [{ ...option('a-b'), sketch: [{ height: 'xl', cells: [{ w: 'full' }] }] }] } }).ok).toBe(false);
    expect(readPlanPatch({ proposals: { layout: [{ ...option('a-b'), sketch: [{ height: 'l', cells: [{ w: 'wide' }] }] }] } }).ok).toBe(false);
    expect(readPlanPatch({ proposals: { layout: ['a', 'b', 'c', 'd', 'e'].map((c) => option(`opt-${c}`)) } }).ok).toBe(false);
    expect(readPlanPatch({ proposals: { look: [option('a-b')] } }).ok).toBe(false);
  });
  it('a choice of an option the plan does not hold is refused, and the step names the chosen option', () => {
    expect(strayChoice(plan({ proposals: { layout: [option('board-only')] }, choices: { layout: { value: 'board-layers', by: 'owner', state: 'waiting', at: '' } } }))).toContain('board-only');
    const p = plan({ proposals: { layout: [option('board-layers')] }, choices: { layout: { value: 'board-layers', by: 'owner', state: 'waiting', at: '', note: 'Kerrokset alle.' } } });
    const layout = computeStructure({ ...base, plan: p }).find((s) => s.id === 'layout')!;
    expect(layout.state).toBe('progress');
    expect(layout.detail.layout).toMatchObject({ value: 'board-layers', name: 'Lauta ja kerrokset', note: 'Kerrokset alle.', proposal: true });
  });
});

describe('the eight steps', () => {
  it('are always the same eight, in the order a person meets them', () => {
    expect(computeStructure(base).map((s) => s.id)).toEqual([...STEP_IDS]);
  });
  it('before anything: purpose and data are missing and point the person at the purpose first', () => {
    const s = computeStructure(base);
    expect(state(s, 'purpose')).toBe('missing');
    expect(state(s, 'data')).toBe('missing');
    expect(state(s, 'layout')).toBe('optional');
    expect(state(s, 'build')).toBe('missing');
    expect(state(s, 'requirements')).toBe('later');
    expect(nextStep(s)).toBe('purpose');
  });
  it('a person\'s choice that waits makes the step in progress; built, it is fine', () => {
    const waiting = computeStructure({ ...base, plan: plan({ choices: { look: { value: 'flat', by: 'owner', state: 'waiting', at: '' } } }) });
    expect(state(waiting, 'look')).toBe('progress');
    const built = computeStructure({ ...base, plan: plan({ choices: { look: { value: 'flat', by: 'owner', state: 'done', at: '' } } }) });
    expect(state(built, 'look')).toBe('fine');
  });
  it('personal data in the plan says a privacy notice comes at the publish', () => {
    const s = computeStructure({ ...base, plan: plan({ purpose: 'p', data: { summary: 's', personalData: 'yes' } }) });
    expect(s.find((x) => x.id === 'requirements')!.detail.personal).toBe(true);
    expect(nextStep(s)).toBe('layout');
  });
  it('a published app reads its listing, its legal pages and its open AI Act questions', () => {
    // Community is stored as parked + community (appListingOf).
    const app = { versionNumber: 3, parked: true, community: true, forkable: true, manifest: { description: 'd' } } as never;
    const s = computeStructure({ ...base, app, map: { declared: true, rows: 2, personal: 1, aiUnanswered: 2, usesAi: true }, legalMissing: ['privacy'] });
    expect(s.find((x) => x.id === 'visibility')!.detail.listing).toBe('community');
    expect(state(s, 'requirements')).toBe('missing');
    expect(s.find((x) => x.id === 'requirements')!.detail).toMatchObject({ legalMissing: ['privacy'], aiUnanswered: 2 });
    expect(state(s, 'build')).toBe('fine');
  });
  // The store answers forkable undefined for an app nobody opened for forking; settings and the app
  // list read that as false, and this step read it as true (a real build, 2026-11-08).
  it('reads forkable as the store and the settings read it: undefined is not forkable', () => {
    const closed = computeStructure({ ...base, app: { versionNumber: 1, manifest: { description: 'd' } } as never });
    expect(closed.find((x) => x.id === 'visibility')!.detail.forkable).toBe(false);
    const open = computeStructure({ ...base, app: { versionNumber: 1, forkable: true, manifest: { description: 'd' } } as never });
    expect(open.find((x) => x.id === 'visibility')!.detail.forkable).toBe(true);
  });
});
