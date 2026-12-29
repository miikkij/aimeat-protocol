/**
 * @file test/unit/agents-page-change-time.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The time of scheduled work, changed on the Agents page: the work this AIMEAT does by itself
 *   (views/agents-hub/hub-server-work.js) and an agent's routine (views/agents-hub/hub-routines.js).
 *   A timetable the form has no choice for ("every 30 min") is shown in words and kept until the person
 *   chooses a time; a timetable the form can show starts from that time.
 *
 *   The forms run on a small stand-in for preact/hooks; what they send to the node is what the tests read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agents-page-change-time.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Any = any;
const hooks = vi.hoisted(() => {
  let cells: any[] = [];
  let at = 0;
  let due: Array<() => void> = [];
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const cell = (make: () => any) => { const i = at++; return (cells[i] ??= make()); };
  return {
    reset: () => { cells = []; due = []; },
    render: (component: () => any) => { at = 0; due = []; const out = component(); for (const run of due) run(); return out; },
    api: {
      useState: (init: unknown) => {
        const c = cell(() => ({ v: typeof init === 'function' ? (init as any)() : init }));
        return [c.v, (v: unknown) => { c.v = typeof v === 'function' ? (v as any)(c.v) : v; }];
      },
      useRef: (v: unknown) => cell(() => ({ current: v })),
      useCallback: (fn: any) => { cell(() => ({})); return fn; },
      useMemo: (make: any) => { cell(() => ({})); return make(); },
      useEffect: (fn: any, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.deps = deps; due.push(fn); } },
      useContext: () => null, useReducer: () => [null, () => {}], useLayoutEffect: () => {}, useErrorBoundary: () => [null, () => {}],
      useId: () => 'id', useImperativeHandle: () => {}, useDebugValue: () => {},
    },
  };
});
const node = vi.hoisted(() => ({ patches: [] as any[], crons: [] as string[], jobs: [] as any[] }));
vi.mock('preact/hooks', () => hooks.api);
vi.mock('/js/services/schedules.js', () => ({
  getSchedule: async () => ({ data: { schedule: { input: { prompt: 'Read the calendar.' } } } }),
  updateSchedule: async (_id: string, patch: unknown) => { node.patches.push(patch); },
  setScheduleCron: async (_id: string, cron: string) => { node.crons.push(cron); },
  listAgentSchedules: async () => ({ data: { managed: node.jobs } }),
  setScheduleEnabled: async () => {}, triggerSchedule: async () => ({}), deleteSchedule: async () => {}, createSchedule: async () => ({}), createAgentSchedule: async () => ({}),
}));
vi.mock('/js/services/memory.js', () => ({ getMemory: async () => ({ data: { value: '' } }) }));

function all(x: Any, out: Any[] = []): Any[] {
  if (Array.isArray(x)) for (const y of x) all(y, out);
  else if (x && typeof x === 'object' && x.props) { out.push(x); for (const v of Object.values(x.props)) if (v && typeof v === 'object') all(v, out); }
  return out;
}
const textOf = (x: Any): string => (Array.isArray(x) ? x.map(textOf).join('') : x && typeof x === 'object' && x.props ? textOf(x.props.children) : typeof x === 'string' ? x : '');
const button = (page: Any, words: string) => all(page).find((e) => e.props.onClick && textOf(e.props.children).trim() === words);
const when = (page: Any) => all(page).find((e) => e.props.setOften);
async function settle(draw: () => unknown): Promise<Any> {
  let out: unknown;
  for (let i = 0; i < 6; i++) { out = hooks.render(draw); await new Promise((r) => setTimeout(r, 0)); }
  return out;
}
/** The one nested component of a page that is named so, drawn on its own. */
async function inner(page: Any, name: string) {
  const el = all(page).find((e) => typeof e.type === 'function' && e.type.name === name)!;
  hooks.reset();
  return () => el.type(el.props);
}

async function changeForm(cron: string) {
  hooks.reset();
  const { HubServerWork } = await import('../../public/views/agents-hub/hub-server-work.js' as string);
  const work = { id: 's1', name: 'Calendar', cron, enabled: true, output_key: 'out', latest: null, sources: [], made_by: null, next_run_at: null };
  const page = () => HubServerWork({ work, onChanged: () => {}, onGone: () => {} });
  await button(await settle(page), 'Change')!.props.onClick();
  return inner(await settle(page), 'ChangeForm');
}
beforeEach(() => { node.patches = []; node.crons = []; node.jobs = []; });

describe('"Change" on the work this AIMEAT does by itself', () => {
  it.each(['*/30 * * * *', '0 8,14 * * *', '0 9 1 * *'])('keeps the timetable %s when only the instructions change', async (cron) => {
    const form = await changeForm(cron);
    all(await settle(form)).find((e) => e.props.grow)!.props.onInput('Read the calendar and the mail.');
    await button(await settle(form), 'Save')!.props.onClick();
    expect(node.patches).toEqual([{ prompt: 'Read the calendar and the mail.' }]);
  });

  it('says the timetable the form has no choice for, and chooses none', async () => {
    const page = await settle(await changeForm('*/30 * * * *'));
    expect(textOf(page)).toContain('profile.scheduler.words.everyNMin');
    expect(when(page).props.often).toBe('');
  });

  it('usage: moves such a timetable to a simple one when the person chooses it', async () => {
    const form = await changeForm('*/30 * * * *');
    when(await settle(form)).props.setOften('daily');
    when(await settle(form)).props.setAt('9.15');
    await button(await settle(form), 'Save')!.props.onClick();
    expect(node.patches).toEqual([{ cron: '15 9 * * *' }]);
  });

  it('usage: changes the time of a timetable the form can show', async () => {
    const form = await changeForm('0 8 * * 3');
    const page = await settle(form);
    expect(when(page).props).toMatchObject({ often: 'weekly', at: '8.00', day: '3' });
    when(page).props.setAt('10.30');
    await button(await settle(form), 'Save')!.props.onClick();
    expect(node.patches).toEqual([{ cron: '30 10 * * 3' }]);
  });
});

describe('"Change the time" on an agent\'s routine', () => {
  const routine = async (cron: string) => {
    hooks.reset();
    node.jobs = [{ id: 'r1', cron, enabled: true, displayName: 'Report', input: {} }];
    const { HubRoutines } = await import('../../public/views/agents-hub/hub-routines.js' as string);
    const form = await inner(await settle(() => HubRoutines({ name: 'helper' })), 'Routine');
    await button(await settle(form), 'Change the time')!.props.onClick();
    return form;
  };

  it('starts from the routine\'s own time', async () => {
    expect(when(await settle(await routine('30 14 * * 5'))).props).toMatchObject({ often: 'weekly', at: '14.30', day: '5' });
  });

  it('does not replace a timetable it cannot show before the person chooses one', async () => {
    const form = await routine('*/30 * * * *');
    const page = await settle(form);
    expect(when(page).props.often).toBe('');
    expect(button(page, 'Save the time')!.props.disabled).toBe(true);
    when(page).props.setOften('hourly');
    await button(await settle(form), 'Save the time')!.props.onClick();
    expect(node.crons).toEqual(['0 * * * *']);
  });
});
