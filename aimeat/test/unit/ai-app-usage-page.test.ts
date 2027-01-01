/**
 * @file test/unit/ai-app-usage-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the screens of AI use by app say (public/js/services/ai-app-usage.js): the row that
 *   sums the apps past a day's 200 names has words and takes no limit, and a stored budget, app limit or
 *   app list that GET /v1/ai/settings finds wrong gets one sentence, with nothing said when none is. The
 *   words are read from the real locale files and the answer comes from the real route.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-app-usage-page.test.ts
 * @version-history
 *   2027-01-02 — The admin AI usage tab is off the list: no page opened it, and its file is removed.
 *   v1.2.0 — 2026-12-22 — The button asks the server to repair what is stored, so a valid value saved
 *     after the page was read stays; a list with only wrong entries blocks every app (round 5).
 *   v1.1.0 — 2026-12-22 — The draft of a limit that is not valid, and the save that clears a value no field shows.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { aiRouter } from '../../src/routes/ai.js';
import { assertAppAllowed } from '../../src/services/ai/call-guards.js';
import { OTHER_APPS as SERVER_NAME } from '../../src/services/ai/usage-record.js';

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const LOCALES = Object.fromEntries(['en', 'fi', 'es'].map(tag => [tag, JSON.parse(read(`locales/${tag}.json`)) as Record<string, unknown>]));
let lang = 'en';
const t = (key: string, vars: Record<string, unknown> = {}): string =>
  Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), String(LOCALES[lang]![key] ?? key));

vi.mock('/js/i18n.js', () => ({
  t: (k: string, v?: Record<string, unknown>) => t(k, v), tOr: (_k: string, f: string) => f,
  tn: (k: string) => t(k), tEn: (k: string) => k, getLocale: () => lang, onLocaleChange: () => () => {},
  localText: (v: unknown) => v,
}));
vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'owner-token' }), getNodeUrl: () => '' }));

// @ts-expect-error a browser module under public/ with no declaration file
const { appUsageName, appLimitsOf, capDraftsOf, limitProblems, repairWords, OTHER_APPS } = await import('../../public/js/services/ai-app-usage.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { appRow } = await import('../../public/views/profile/ai/rows.js');

type Problem = { field: string; words: string; fix?: { label: string; body: Record<string, unknown> } };
type VNode = { props?: Record<string, unknown> & { children?: unknown } };
/** Every node of what a render function returned, components not entered. */
const nodesOf = (v: unknown): VNode[] => Array.isArray(v) ? v.flatMap(nodesOf)
  : v && typeof v === 'object' ? [v as VNode, ...nodesOf((v as VNode).props?.children)] : [];
const wordsOf = (v: unknown): string => Array.isArray(v) ? v.map(wordsOf).join(' ')
  : v && typeof v === 'object' ? wordsOf((v as VNode).props?.children) : v == null || v === false ? '' : String(v);

beforeEach(() => { lang = 'en'; });

describe('the row of the apps a day has no row for', () => {
  it('has words in every language, and an app keeps its own name', () => {
    expect(OTHER_APPS).toBe(SERVER_NAME);
    for (const [tag, words] of [['en', 'Other apps'], ['fi', 'Muut sovellukset'], ['es', 'Otras aplicaciones']] as const) {
      lang = tag;
      expect(appUsageName(SERVER_NAME)).toBe(words);
      expect(appUsageName('notes.html')).toBe('notes.html');
    }
  });

  it('reads so on the page and has no limit field, where an app has one', () => {
    const ctx = { quotas: {}, caps: {}, setCap: () => {} };
    const row = (app: string) => appRow(ctx, { app, cost: 1, today: 0, calls: 3, tokens: 0, seconds: 0 }, true);
    const fields = (v: unknown) => nodesOf(v).filter(n => n.props?.type === 'number').length;
    expect(wordsOf(row(SERVER_NAME))).toContain('Other apps');
    expect(wordsOf(row(SERVER_NAME))).not.toContain(SERVER_NAME);
    expect(fields(row(SERVER_NAME))).toBe(0);
    expect(fields(row('notes.html'))).toBe(1);
  });

  it.each([
    'public/views/profile/ai/rows.js', 'public/views/profile/ai/page.js', 'public/views/profile/openrouter/budget-panel.js',
    'public/views/profile/landing-page.cards.js', 'public/views/profile/usage-tab.js',
  ])('%s names an app through appUsageName', (path) => {
    const code = read(path).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).toContain('appUsageName(');
    expect(code).not.toMatch(/label: app,|>\$\{(row\.)?app\}</);
  });
});

describe('a stored budget or app limit that is not valid', () => {
  let node: AiUnitNode;
  let n = 0;
  afterEach(() => node.close());
  /** What GET /v1/ai/settings answers for a stored record that holds `stored`. */
  async function answerFor(stored: Record<string, unknown>): Promise<Record<string, unknown>> {
    node = await aiUnitNode({ nodeId: `aimeat-usage-page-${n++}`, settings: stored, routers: (config, storage) => [aiRouter(config, storage)] });
    const r = await fetch(`${node.base}/v1/ai/settings`);
    return (await r.json() as { data: Record<string, unknown> }).data;
  }
  const ALL = ['daily_budget_usd', 'app_quotas', 'app_allowlist'];

  /** Save this body on the same node, as the page does, and read the settings again. */
  async function save(body: unknown): Promise<{ status: number; settings: Record<string, unknown>; said: string }> {
    const r = await fetch(`${node.base}/v1/ai/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const answer = await r.json();
    const now = await fetch(`${node.base}/v1/ai/settings`);
    return { status: r.status, settings: (await now.json() as { data: Record<string, unknown> }).data, said: repairWords(answer) };
  }
  const stored = async (): Promise<Record<string, unknown>> => (await node.storage.getMemory(node.owner, 'openrouter.settings'))!.value as Record<string, unknown>;

  it('says nothing when every stored value is valid', async () => {
    const answer = await answerFor({ app_quotas: { notes: { daily_usd: 1 }, drafts: null }, app_allowlist: ['notes'] });
    expect(limitProblems(answer, ALL)).toEqual([]);
    expect(appLimitsOf(answer)).toEqual({ notes: { daily_usd: 1 }, drafts: null });
    expect(capDraftsOf(answer)).toEqual({ notes: '1', drafts: '' });
  });

  it('gives one sentence for each, in every language, and names the app', async () => {
    const answer = await answerFor({ daily_budget_usd: '5', app_quotas: { notes: { daily_usd: 'five' }, mail: { daily_usd: 1 } }, app_allowlist: 'notes' });
    for (const tag of ['en', 'fi', 'es']) {
      lang = tag;
      const said = limitProblems(answer, ALL) as Problem[];
      expect(said.map(p => p.field)).toEqual(ALL);
      expect(said[1]!.words).toContain(': notes.');
      expect(said[1]!.words).not.toContain('mail');
      const all = JSON.stringify(said.map(p => [p.words, p.fix?.label]).concat([[repairWords({}), repairWords({ data: { repaired: ['app_quotas'] } })]]));
      expect(all).not.toMatch(/app_|_usd|aipage|\{/);
    }
    // The apps' limits and the budget stand in two places, and each says its own.
    expect(limitProblems(answer)).toHaveLength(2);
    expect(limitProblems(answer, ['daily_budget_usd'])).toHaveLength(1);
  });

  it('a limit that is not a number is an empty field, and the next save clears it', async () => {
    const answer = await answerFor({ app_quotas: {
      notes: { daily_usd: 'two' }, mail: { daily_usd: 1 }, minus: { daily_usd: -1 }, bare: 3, extra: { daily_usd: 2, weekly_usd: 9 }, '  ': { daily_usd: 1 },
    } });
    const drafts = capDraftsOf(answer) as Record<string, string>;
    // A negative limit stops the app today, and 0 does the same.
    expect(drafts).toEqual({ notes: '', mail: '1', minus: '0', bare: '', extra: '2' });
    const body = Object.fromEntries(Object.entries(drafts).filter(([, v]) => v !== '').map(([app, v]) => [app, { daily_usd: Number(v) }]));
    const { status, settings } = await save({ app_quotas: body });
    expect(status).toBe(200);
    expect(settings.problems).toBeUndefined();
    expect(settings.app_quotas).toEqual({ mail: { daily_usd: 1 }, minus: { daily_usd: 0 }, extra: { daily_usd: 2 } });
  });

  it('a list that is no list has the save that removes it, and nothing that applies changes', async () => {
    const answer = await answerFor({ app_allowlist: 'notes' });
    expect(() => assertAppAllowed({ app_allowlist: 'notes' }, 'mail')).not.toThrow();
    const [problem] = limitProblems(answer) as Problem[];
    expect(problem!.words).toContain('changes nothing that applies now');
    expect(problem!.fix).toMatchObject({ label: 'Remove the list', body: { repair: ['app_allowlist'] } });
    const { status, settings, said } = await save(problem!.fix!.body);
    expect({ status, problems: settings.problems }).toEqual({ status: 200, problems: undefined });
    expect(said).toBe('The values that are not valid are removed.');
    expect((await stored()).app_allowlist).toBeNull();
    expect(() => assertAppAllowed({ app_allowlist: null }, 'mail')).not.toThrow();
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['a list that is no list', { app_allowlist: 'notes' }, { app_allowlist: ['notes', 'mail'] }],
    ['a list with a wrong entry', { app_allowlist: ['notes', 7] }, { app_allowlist: ['maps'] }],
    ['limits that are no limits', { app_quotas: 'notes' }, { app_quotas: { notes: { daily_usd: 1 } } }],
    ['a limit that is not a number', { app_quotas: { notes: { daily_usd: 'two' } } }, { app_quotas: { notes: { daily_usd: 1 }, mail: {} } }],
  ])('%s: what was saved after the page was read stays when the button is pressed', async (_name, old, saved) => {
    const [problem] = limitProblems(await answerFor(old)) as Problem[];
    // Another screen, or an agent of the owner, saves a valid value while this page is open.
    expect((await save(saved)).status).toBe(200);
    const { status, settings, said } = await save(problem!.fix!.body);
    expect({ status, problems: settings.problems }).toEqual({ status: 200, problems: undefined });
    expect(await stored()).toMatchObject(saved);
    expect(said).toBe('Nothing was removed. The settings were corrected after you opened this page, and the page now shows what is saved.');
  });

  it('a list with only wrong entries is said to block every app, in every language, and still blocks it after the button', async () => {
    const answer = await answerFor({ app_allowlist: ['', 7] });
    const sentences = [['en', 'blocks every app'], ['fi', 'estää kaikki sovellukset'], ['es', 'bloquea todas las aplicaciones']] as const;
    for (const [tag, blocks] of sentences) {
      lang = tag;
      expect((limitProblems(answer) as Problem[])[0]!.words).toContain(blocks);
    }
    lang = 'en';
    const [problem] = limitProblems(answer) as Problem[];
    expect(problem!.words).not.toContain('other names');
    expect((await save(problem!.fix!.body)).settings.problems).toBeUndefined();
    expect((await stored()).app_allowlist).toEqual([]);
    expect(() => assertAppAllowed({ app_allowlist: [] }, 'notes')).toThrow(/not in your AI allowlist/);
  });

  it('a list with a wrong entry still applies: the save keeps its names, and does not open the AI to every app', async () => {
    const answer = await answerFor({ app_allowlist: ['notes', '', 7, 'notes', 'x'.repeat(301)] });
    const [problem] = limitProblems(answer) as Problem[];
    expect(problem!.fix).toMatchObject({ label: 'Remove the wrong entries', body: { repair: ['app_allowlist'] } });
    const { status, settings } = await save(problem!.fix!.body);
    expect({ status, problems: settings.problems }).toEqual({ status: 200, problems: undefined });
    expect((await stored()).app_allowlist).toEqual(['notes', 'notes']);
    expect(() => assertAppAllowed({ app_allowlist: ['notes'] }, 'notes')).not.toThrow();
    for (const list of [answer.app_allowlist, (await stored()).app_allowlist]) {
      expect(() => assertAppAllowed({ app_allowlist: list }, 'mail')).toThrow(/not in your AI allowlist/);
    }
    // Past the node's ceiling the person shortens the list; the page has no save for it.
    const long = limitProblems({ app_allowlist: Array.from({ length: 1001 }, (_, i) => `app${i}`), problems: [{ field: 'app_allowlist' }] }) as Problem[];
    expect(long[0]!.fix).toBeUndefined();
    expect(long[0]!.words).toContain('1000');
  });

  it('limits that are not an object of limits give no rows, and have the save that removes them', async () => {
    const answer = await answerFor({ app_quotas: 'notes' });
    expect(appLimitsOf(answer)).toEqual({});
    const [problem] = limitProblems(answer) as Problem[];
    expect(problem!.fix).toMatchObject({ label: 'Remove the limits', body: { repair: ['app_quotas'] } });
    const after = await save(problem!.fix!.body);
    expect({ status: after.status, problems: after.settings.problems, quotas: after.settings.app_quotas }).toEqual({ status: 200, problems: undefined, quotas: {} });
    const shown = appRow({ quotas: { notes: { daily_usd: 'five' } } }, { app: 'notes', cost: 0, today: 0, calls: 0 }, false);
    expect(wordsOf(shown)).not.toContain('NaN');
    expect(wordsOf(shown)).toContain(String(LOCALES.en!['aipage.noCap']));
  });
});
