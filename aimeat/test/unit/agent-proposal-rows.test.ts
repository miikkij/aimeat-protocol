/**
 * @file test/unit/agent-proposal-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A waiting agent proposal on the lists where the person approves it with one press
 *   (Settings > Agents: views/profile/agents/new-agent-panel.js; the home's agents block:
 *   views/home/agents-band.js; "Waiting for you": views/shared/waiting-band.js, in both of its row
 *   forms), and the press that makes an agent of the person's own draft
 *   (js/services/agent-draft.js startAgent, the panel's Create).
 *
 *   The row says when the agent would work and what it may reach; the approval names the permissions the
 *   row showed; the answer says which schedule was made, or why none was. An agent of the person's own
 *   draft is not approved with permissions the page did not show, nor with another agent's proposal.
 *
 *   The pages run on a small stand-in for preact/hooks with the English words of locales/en.json; the
 *   calls to the node are what the tests read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-proposal-rows.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askedSchedule } from '../../src/services/schedule/proposal-schedule.js';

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

/** What the stand-in node answers, and what it was asked. */
const node = vi.hoisted(() => ({
  sent: [] as Array<{ path: string; body: any }>,
  waiting: [] as any[],
  propose: null as any,
  approve: null as any,
}));
vi.mock('preact/hooks', () => hooks.api);
vi.mock('/js/i18n.js', async () => {
  const { readFileSync } = await import('node:fs');
  const flat: Record<string, string> = {};
  const walk = (o: any, p = '') => { for (const [k, v] of Object.entries(o)) { const f = p ? `${p}.${k}` : k; if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, f); else flat[f] = v as string; } };
  walk(JSON.parse(readFileSync(new URL('../../locales/en.json', import.meta.url), 'utf8')));
  const t = (k: string, vars: Record<string, unknown> = {}) => Object.entries(vars).reduce((s, [n, v]) => s.replaceAll(`{${n}}`, String(v)), flat[k] ?? k);
  return { t, tOr: (k: string, f: string) => flat[k] ?? f, getLocale: () => 'en', getLang: () => 'en' };
});
vi.mock('/js/api.js', () => {
  const get = async (path: string) => (path.startsWith('/v1/agents/v2/agent-proposals') ? { ok: true, data: { proposals: node.waiting } } : { ok: true, data: {} });
  const post = async (path: string, body: unknown) => {
    node.sent.push({ path, body });
    const answer = path.endsWith('/approve') ? node.approve : path.endsWith('/agent-proposals') ? node.propose : { };
    if (answer instanceof Error) throw answer;
    return { ok: true, data: answer };
  };
  return { api: get, apiGet: get, apiPost: post, apiPut: post, apiPatch: post, apiDelete: post };
});
vi.mock('/js/display-prefs.js', async (original) => ({ ...(await original() as object), resolvedTimeZone: () => 'Europe/Helsinki' }));

/** Every element of a page's answer, wherever a prop holds one. */
function all(x: Any, out: Any[] = []): Any[] {
  if (Array.isArray(x)) for (const y of x) all(y, out);
  else if (x && typeof x === 'object' && x.props) { out.push(x); for (const v of Object.values(x.props)) if (v && typeof v === 'object') all(v, out); }
  return out;
}
const textOf = (x: Any): string => (Array.isArray(x) ? x.map(textOf).join('') : x && typeof x === 'object' && x.props ? textOf(x.props.children) + textOf(x.props.sub) + textOf(x.props.desc) : typeof x === 'string' ? x : '');
const button = (page: Any, words: string) => all(page).find((e) => e.props.onClick && textOf(e.props.children).trim() === words);
const approveCalls = () => node.sent.filter((c) => c.path.endsWith('/approve'));

async function settle(draw: () => unknown): Promise<Any> {
  let out: unknown;
  for (let i = 0; i < 8; i++) { out = hooks.render(draw); await new Promise((r) => setTimeout(r, 0)); }
  return out;
}

const PROPOSAL = {
  id: 'p1', name: 'tidy', display_name: 'Tidy', purpose: 'Keeps the shared notes in order.', state: 'proposed',
  proposed_by: 'helper#alice@node.test', by_person: false, scopes: ['memory:read'], crew_def: { agents: [{}] },
  schedule: '* * * * *', holds: ['memory:read', 'memory:write', 'storage:read'], place_default: false, beyond_place: [],
};
const RUNNING = { attached: true, schedule: { id: 's1', cron: '* * * * *', timezone: 'Europe/Helsinki' } };

const toasts: Array<{ text: string; error: boolean }> = [];
const showToast = (text: string, error = false) => { toasts.push({ text, error: !!error }); };

/** A proposal as GET /v1/home/waiting lists it (services/home/waiting.ts). */
const waitingItem = (p: Any) => ({
  kind: 'agent_proposal', id: p.id, group: 'decide', from: 'Helper', from_kind: 'agent', subject: p.display_name, detail: p.purpose,
  ...(p.schedule ? { schedule: p.schedule } : {}), holds: p.holds, place_default: p.place_default, beyond_place: p.beyond_place,
  href: `/v1/home?new-agent=1&proposal=${p.id}`,
  decide: { approve: { method: 'POST', url: `/v1/agents/v2/agent-proposals/${p.id}/approve` }, decline: { method: 'POST', url: `/v1/agents/v2/agent-proposals/${p.id}/decline` } },
});
const waitingList = (stacked: boolean) => async (list: Any[]) => {
  const { WaitingRows } = await import('../../public/views/shared/waiting-band.js' as string);
  const draw = () => WaitingRows({ data: { items: list.map(waitingItem) }, stacked });
  return { draw, said: async () => textOf(await settle(draw)) };
};

/** The lists, each as: open it with these proposals, and what it says after a press. */
const LISTS = [
  ['"Waiting for you", under group names', waitingList(false)],
  ['"Waiting for you", stacked', waitingList(true)],
  ['the home\'s agents block', async (list: Any[]) => {
    const { AgentsBand } = await import('../../public/views/home/agents-band.js' as string);
    const draw = () => AgentsBand({ data: { proposals: list, connectors: [] }, navigate: () => {} });
    return { draw, said: async () => textOf(await settle(draw)) };
  }],
  ['Settings > Agents', async (list: Any[]) => {
    node.waiting = list;
    const Panel = (await import('../../public/views/profile/agents/new-agent-panel.js' as string)).default;
    const draw = () => Panel({ session: {}, showToast, agents: [], open: false, setOpen: () => {} });
    return { draw, said: async () => toasts.map((x) => x.text).join(' ') };
  }],
] as const;

beforeEach(() => {
  hooks.reset();
  vi.stubGlobal('window', { location: new URL('https://node.test/'), addEventListener() {}, removeEventListener() {}, dispatchEvent() {} });
  node.sent = []; node.waiting = []; node.propose = null; node.approve = RUNNING; toasts.length = 0;
});
afterEach(() => { vi.unstubAllGlobals(); });

describe.each(LISTS)('a waiting proposal in %s', (_name, open) => {
  it('says when the agent would work and what it may reach, before the press', async () => {
    const { draw } = await open([PROPOSAL]);
    const words = textOf(await settle(draw));
    expect(words).toContain('On a schedule, every minute');
    // Every family of `holds`, not only the ones the proposer asked.
    const { areaLine } = await import('../../public/js/consent-vocab.js' as string);
    const { t } = await import('/js/i18n.js' as string);
    expect(words).toContain(areaLine(PROPOSAL.holds, t));
  });

  it('says nothing of a schedule when the proposal names none', async () => {
    const { draw } = await open([{ ...PROPOSAL, schedule: null }]);
    expect(textOf(await settle(draw))).not.toContain('On a schedule');
  });

  it('approves in one press, naming the permissions the row showed, and still makes the schedule', async () => {
    const { draw } = await open([PROPOSAL]);
    await button(await settle(draw), 'Approve')!.props.onClick();
    expect(approveCalls()).toHaveLength(1);
    expect(approveCalls()[0].body).toMatchObject({ seen_scopes: PROPOSAL.holds, timezone: 'Europe/Helsinki' });
    expect(askedSchedule(approveCalls()[0].body, PROPOSAL)).toEqual({ ok: true, asked: { cron: '* * * * *', timezone: 'Europe/Helsinki' } });
  });

  it('names the schedule that was made', async () => {
    const { draw, said } = await open([{ ...PROPOSAL, schedule: '0 7 * * 1-5' }]);
    node.approve = { attached: true, schedule: { id: 's1', cron: '0 7 * * 1-5', timezone: 'Europe/Helsinki' } };
    await button(await settle(draw), 'Approve')!.props.onClick();
    const words = await said();
    expect(words).toContain('Tidy is running.');
    expect(words).toContain('weekdays at 07:00');
  });

  it('says why no schedule was made', async () => {
    const { draw, said } = await open([PROPOSAL]);
    node.approve = { attached: true, schedule: { problem: { code: 'TOO_OFTEN', message: 'The shortest interval here is 15 minutes.' } } };
    await button(await settle(draw), 'Approve')!.props.onClick();
    const words = await said();
    expect(words).toContain('Tidy is running.');
    expect(words).toContain('The shortest interval here is 15 minutes.');
  });

  it('keeps its buttons after a refused approval, so the person can approve the new list', async () => {
    const { draw, said } = await open([PROPOSAL]);
    node.approve = Object.assign(new Error('The proposal now also asks for exchange:write.'), { code: 'SCOPES_CHANGED' });
    await button(await settle(draw), 'Approve')!.props.onClick();
    expect(await said()).toContain('exchange:write');
    expect(button(await settle(draw), 'Approve')).toBeTruthy();
  });
});

describe('the words after a press, in the toast of the page', () => {
  /** The two lists of the home, given the toast function of the page that draws them. */
  const drawn = async (list: string, items: Any[]) => {
    if (list === 'agents') {
      const { AgentsBand } = await import('../../public/views/home/agents-band.js' as string);
      return () => AgentsBand({ data: { proposals: items, connectors: [] }, showToast });
    }
    const { WaitingRows } = await import('../../public/views/shared/waiting-band.js' as string);
    return () => WaitingRows({ data: { items: items.map((p) => (p.kind ? p : waitingItem(p))) }, showToast });
  };

  // The row goes when the list is read again, about a second after the press; the page's toast stays.
  it.each(['agents', 'waiting'])('%s: the approval says the words of Settings > Agents there', async (list) => {
    const draw = await drawn(list, [PROPOSAL]);
    await button(await settle(draw), 'Approve')!.props.onClick();
    const { approvedWords } = await import('../../public/js/services/agent-proposal.js' as string);
    expect(toasts).toEqual([{ text: approvedWords(RUNNING, 'Tidy').text, error: false }]);
    expect(toasts[0].text).toContain('every minute');
  });

  it.each(['agents', 'waiting'])('%s: a schedule that was not saved is said as a failure', async (list) => {
    const draw = await drawn(list, [PROPOSAL]);
    node.approve = { attached: true, schedule: { problem: { code: 'TOO_OFTEN', message: 'The shortest interval here is 15 minutes.' } } };
    await button(await settle(draw), 'Approve')!.props.onClick();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ error: true, text: expect.stringContaining('15 minutes') });
  });

  it.each(['agents', 'waiting'])('%s: a decline is said there too', async (list) => {
    const draw = await drawn(list, [PROPOSAL]);
    await button(await settle(draw), 'Decline')!.props.onClick();
    expect(toasts).toHaveLength(1);
    expect(toasts[0].error).toBe(false);
  });

  it.each(['agents', 'waiting'])('%s: a refusal stays in the row with its buttons, and is no toast', async (list) => {
    const draw = await drawn(list, [PROPOSAL]);
    node.approve = Object.assign(new Error('The proposal now also asks for exchange:write.'), { code: 'SCOPES_CHANGED' });
    await button(await settle(draw), 'Approve')!.props.onClick();
    expect(textOf(await settle(draw))).toContain('exchange:write');
    expect(button(await settle(draw), 'Approve')).toBeTruthy();
    expect(toasts).toEqual([]);
  });

  it('waiting: the other kinds say theirs there too', async () => {
    const draw = await drawn('waiting', [{ kind: 'agent_task', id: 't1', group: 'decide', from: 'Helper', subject: 'Sort', href: '/v1/profile', decide: { approve: { method: 'POST', url: '/v1/tasks/t1/start' } } }]);
    await button(await settle(draw), 'Start')!.props.onClick();
    const { t } = await import('/js/i18n.js' as string);
    expect(toasts).toEqual([{ text: t('home.waiting.done.started'), error: false }]);
    expect(toasts[0].text).toMatch(/^Started/);
  });
});

describe('"Waiting for you": what stays as it was', () => {
  it('sends nothing with a decline, nor with the yes of another kind', async () => {
    const { WaitingRows } = await import('../../public/views/shared/waiting-band.js' as string);
    const task = { kind: 'agent_task', id: 't1', group: 'decide', from: 'Helper', subject: 'Sort', href: '/v1/profile', decide: { approve: { method: 'POST', url: '/v1/tasks/t1/start' } } };
    const draw = () => WaitingRows({ data: { items: [waitingItem(PROPOSAL), task] } });
    await button(await settle(draw), 'Decline')!.props.onClick();
    await button(await settle(draw), 'Start')!.props.onClick();
    expect(node.sent).toEqual([
      { path: '/v1/agents/v2/agent-proposals/p1/decline', body: {} },
      { path: '/v1/tasks/t1/start', body: {} },
    ]);
    const words = textOf(await settle(draw));
    expect(words).toContain('Declined.');
    expect(button(await settle(draw), 'Approve')).toBeUndefined();
  });
});

describe('making an agent of the person\'s own draft', () => {
  const draft = {
    name: 'news', displayName: 'News', purpose: 'Gathers the news every morning.', reach: 'readonly',
    crewDef: { agent_name: 'news', agents: [{ name: 'a', tools: [] }], tasks: [{ id: 't', agent: 'a', description: '{{ctx.prompt}}' }] },
  };
  const mine = (extra: Any = {}) => ({ id: 'p9', name: 'news', proposed_by: 'alice', scopes: ['memory:read', 'storage:read', 'catalogue:read', 'social:read', 'memory:write'], ...extra });
  const start = async () => (await import('../../public/js/services/agent-draft.js' as string)).startAgent(draft, { when: 'clock', cron: '0 7 * * *' });

  it('approves in the same press and names the list it approves', async () => {
    node.propose = { proposal: mine({ scope_check: { checked: true, added: [] } }), already_waiting: false };
    await expect(start()).resolves.toMatchObject({ attached: true });
    expect(approveCalls()[0].body).toMatchObject({ seen_scopes: mine().scopes, schedule: '0 7 * * *', timezone: 'Europe/Helsinki' });
  });

  it('does not approve a permission the runtime added and the page did not show', async () => {
    node.propose = { proposal: mine({ scopes: [...mine().scopes, 'exchange:write'], scope_check: { checked: true, added: ['exchange:write'] } }), already_waiting: false };
    await expect(start()).rejects.toThrow(/permissions/);
    expect(approveCalls()).toHaveLength(0);
  });

  it('approves an added permission that the page showed, and one the place gives every agent', async () => {
    node.propose = { proposal: mine({ scopes: [...mine().scopes, 'storage:read'], scope_check: { checked: true, added: ['storage:read'] } }) };
    await start();
    const added = mine({ scopes: [...mine().scopes, 'work:read'], scope_check: { checked: true, added: ['work:read'] } });
    node.propose = { proposal: added };
    node.waiting = [{ ...added, state: 'proposed', holds: added.scopes, place_default: true, beyond_place: [] }];
    await start();
    expect(approveCalls()).toHaveLength(2);
  });

  it('does not approve what another agent already proposed under the same name', async () => {
    node.propose = { proposal: mine({ proposed_by: 'helper#alice@node.test' }), already_waiting: true };
    await expect(start()).rejects.toThrow(/News|news/);
    expect(approveCalls()).toHaveLength(0);
  });

  it('approves the person\'s own waiting proposal on a second press', async () => {
    node.propose = { proposal: mine(), already_waiting: true };
    await expect(start()).resolves.toMatchObject({ attached: true });
  });

  it('Settings > Agents: Create does not approve another agent\'s waiting proposal either', async () => {
    const Panel = (await import('../../public/views/profile/agents/new-agent-panel.js' as string)).default;
    const draw = () => Panel({ session: {}, showToast, agents: [], open: true, setOpen: () => {}, draft: DRAFT_FORM });
    node.propose = { proposal: mine({ proposed_by: 'helper#alice@node.test' }), already_waiting: true };
    await button(await settle(draw), 'Create agent')!.props.onClick();
    expect(node.sent.some((c) => c.path.endsWith('/agent-proposals'))).toBe(true);
    expect(approveCalls()).toHaveLength(0);
    node.propose = { proposal: mine({ scope_check: { checked: true, added: [] } }), already_waiting: false };
    await button(await settle(draw), 'Create agent')!.props.onClick();
    expect(approveCalls()).toHaveLength(1);
  });
});
const DRAFT_FORM = { name: 'news', purpose: 'Gathers the news every morning.' };
