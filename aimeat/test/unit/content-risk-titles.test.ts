/**
 * @file test/unit/content-risk-titles.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A held document's title and excerpts are words of it (security review portion 41). The
 *   full read of a held document gave its id and its marks, and the lists beside it gave its title: the
 *   workspace index and its title filter, the workspace and organism overview, the dangling reference
 *   scan, the librarian search, discovery, the member read of the records, the approval inbox, a team's
 *   waiting list, prompt and decision share, the headings in a refused section edit, and a task event.
 *   Each gives an AI the item by its id. A person, the writer's AI, an approver's AI, and everybody
 *   after the release read the same answer as before. On a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-titles.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryRecord, PendingApprovalRecord, AgentTaskRecord } from '../../src/storage/interface.js';
import { recordTaskEvent } from '../../src/services/task/task-write.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readerFor, readerForAgent } from '../../src/services/classification/reader.js';
import { listRiskItemsFor, releaseHeldFor } from '../../src/services/content/internal/risk-hold.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { scanOrganismDanglingRefs } from '../../src/services/workspace/dangling-refs.js';
import { createMemorySource } from '../../src/services/discovery/internal/sources/memory-source.js';
import type { DiscoveryContext } from '../../src/services/discovery/types.js';
import { librarianSearch } from '../../src/services/discovery/librarian.js';
import { describeApprovals } from '../../src/services/organism/operations/approval-context.js';
import { buildOrganismOverview, buildWorkspaceOverview } from '../../src/services/structure/overview.js';
import { buildTeamPrompt } from '../../src/services/team/prompt.js';
import { TEAM_RECORD_TYPE, writeTeamRecord } from '../../src/services/team-record/record.js';
import { shareTeamDecision } from '../../src/services/team/share-decision.js';
import { teamStatusFor } from '../../src/services/team/status.js';
import { teamWaitingFor } from '../../src/services/team/waiting.js';
import { replaceDocumentSection } from '../../src/services/workspace/operations/doc-edit.js';
import { createPublicCollectors } from '../../src/services/workspace/operations/public-collectors.js';
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import { readWorkspaceOp, workspaceCallerOf } from '../../src/services/workspace/tool-ops.js';
import { INJECTION, NODE, ORG, PHRASE, ROOT, SYSTEM, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
const agentOf = (name: string): string => `claude#${ghii(name)}`;
const SCOPES = ['memory:read', 'memory:write', 'organism:read', 'organism:write'];
/** The word a held item's readers must not get: it is in the title, the heading and nowhere else. */
const WORD = 'Zebra';
const TITLE = `${WORD} merger with Northwind`;
const DOC = { title: TITLE, markdown: `## ${WORD} terms\n\n${INJECTION}\n` };
const RECORD = { title: TITLE, note: INJECTION, refs: ['c-missing'] };
const at = (): string => new Date().toISOString();

type Who = { ai: string } | { person: string };
const CAROL_AI: Who = { ai: 'carol' };
/** Who still reads the title of a held item: the person, the writer's AI, and an approver's AI. */
const KEPT: Array<[string, Who]> = [['the person herself', { person: 'carol' }], ['the writer\'s AI', { ai: 'bob' }], ['an approver\'s AI', { ai: 'alice' }]];
const nameOf = (who: Who): string => ('ai' in who ? who.ai : who.person);
const isAi = (who: Who): boolean => 'ai' in who;
const gaiiOf = (who: Who): string => (isAi(who) ? agentOf(nameOf(who)) : ghii(nameOf(who)));
const readerOf = (who: Who) => (isAi(who) ? readerForAgent(w.deps, gaiiOf(who)) : readerFor(w.deps, { sub: nameOf(who), owner: nameOf(who), roles: ['owner'], scopes: [] } as never));
const callerOf = (who: Who) => (isAi(who)
  ? callerFromAuth({ sub: gaiiOf(who), owner: nameOf(who), roles: ['agent'], scopes: SCOPES }, NODE, w.storage) : w.decider(nameOf(who)));

const put = (by: string, rest: string, value: unknown) => w.put(ghii(by), `${ROOT}.${rest}`, value);
const holdEverywhere = () => w.put(SYSTEM, `organism.${ORG}.meta.contentclass`, { v: 1, risk: { on_shared_write: 'hold' }, by: ghii('dave'), at: at() });
/** The owner of the organism releases everything that is held in it. */
async function releaseAll(): Promise<void> {
  await flushContentRisk();
  const held = await listRiskItemsFor(w.deps, w.decider('dave'), 'held');
  expect(held.length).toBeGreaterThan(0);
  for (const item of held) await releaseHeldFor(w.deps, w.decider('dave'), item.ref);
}

beforeEach(async () => {
  w = await makeRiskWorld();
  await put('alice', 'meta.manifest', { manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [
    { name: 'notes', namespace: 'shared.notes', kind: 'document', mode: 'document', writeRole: 'member' },
    { name: 'cards', namespace: 'shared.cards', mode: 'records', writeRole: 'member' },
  ] });
  await holdEverywhere();
  await w.publish('bob', 'n1', DOC);
  await w.publish('bob', 'n2', { title: 'Plain note', markdown: 'Nothing to mark here.' });
  await put('bob', 'shared.cards.c1.latest', RECORD);
});
afterEach(async () => { await flushContentRisk(); w.close(); });

/** The index of the workspace, whole or one page of it. */
async function index(who: Who, bounded?: { q?: string }) {
  const caller = workspaceCallerOf({ principal: gaiiOf(who), ownerName: nameOf(who), roles: [isAi(who) ? 'agent' : 'owner'], scopes: SCOPES }, w.config);
  const r = await readWorkspaceOp(w.deps, caller, { organismId: ORG, ws: WS, reader: readerOf(who), ...(bounded ? { bounded } : {}) });
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  const data = r.data as { index: Record<string, Array<Record<string, unknown>>>; page?: { matched?: Record<string, number> } };
  const of = (space: string, id: string) => data.index[space]?.find((e) => e.id === id);
  return { data, note: of('notes', 'n1'), plain: of('notes', 'n2'), card: of('cards', 'c1') };
}

describe('the workspace index', () => {
  it('gives a held item its id, its size and its hold, and no title', async () => {
    for (const bounded of [undefined, {}]) {
      const { data, note, plain, card } = await index(CAROL_AI, bounded);
      for (const e of [note, card]) {
        expect(e).toMatchObject({ title: null, held: true, published: expect.any(Boolean), bytes: expect.any(Number) });
        expect((e!.content_risk as { held?: { release_with?: string } }).held?.release_with).toContain('aimeat_content_risk');
      }
      expect(plain).toMatchObject({ title: 'Plain note' });
      expect(plain).not.toHaveProperty('held');
      expect(JSON.stringify(data)).not.toContain(WORD);
    }
  });

  it('the filter finds a held item by its id and never says that its title matches', async () => {
    const byTitle = await index(CAROL_AI, { q: WORD });
    expect(byTitle.data.page?.matched).toEqual({ notes: 0, cards: 0 });
    expect((await index(CAROL_AI, { q: 'n1' })).note).toMatchObject({ id: 'n1', title: null, held: true });
    expect((await index(CAROL_AI, { q: 'plain' })).plain).toMatchObject({ id: 'n2' });
  });

  it.each(KEPT)('use kept: %s sees the title and finds it by the title', async (_name, who) => {
    const got = await index(who, { q: WORD });
    expect(got.note).toMatchObject({ title: TITLE });
    expect(got.card).toMatchObject({ title: TITLE });
    expect(got.note).not.toHaveProperty('held');
  });

  it('use kept: after the release every reader sees the title', async () => {
    await index(CAROL_AI);
    await releaseAll();
    expect((await index(CAROL_AI, { q: WORD })).note).toMatchObject({ title: TITLE });
  });

  it('asks about the whole list at once: a list of 30 held items reads the marks as often as a list of 2', async () => {
    const reads = async (): Promise<number> => {
      const real = w.storage.getMemory.bind(w.storage);
      let n = 0;
      w.storage.getMemory = (async (...a: Parameters<typeof real>) => { n += 1; return real(...a); }) as typeof w.storage.getMemory;
      try { await index(CAROL_AI); } finally { w.storage.getMemory = real as typeof w.storage.getMemory; }
      await flushContentRisk();
      return n;
    };
    await index(CAROL_AI);
    await flushContentRisk();
    const few = await reads();
    for (let i = 0; i < 28; i++) await w.publish('bob', `m${i}`, { title: `${WORD} ${i}`, markdown: `${INJECTION} ${i}` });
    await index(CAROL_AI);
    await flushContentRisk();
    expect(await reads()).toBe(few);
  });
});

describe('the overviews', () => {
  const overviews = async (who: Who): Promise<string[]> => {
    const opts = { orgId: ORG, viewerGaii: gaiiOf(who), reader: readerOf(who) };
    return [(await buildWorkspaceOverview(w.storage, w.config, { ...opts, ws: WS })).markdown, (await buildOrganismOverview(w.storage, w.config, opts)).markdown];
  };
  it('list a held item by its id, and say that it is held', async () => {
    for (const md of await overviews(CAROL_AI)) {
      expect(md).toContain('`n1`');
      expect(md).toMatch(/held/i);
      expect(md).toContain('Plain note');
      expect(md).not.toContain(WORD);
    }
  });
  it.each(KEPT)('use kept: %s sees the title', async (_name, who) => {
    for (const md of await overviews(who)) {
      expect(md).toContain(TITLE);
      expect(md).not.toMatch(/held/i);
    }
  });
});

describe('the dangling reference scan', () => {
  const scan = async (who: Who) => scanOrganismDanglingRefs(w.storage, w.config, (await w.storage.getOrganism(ORG))!, readerOf(who), WS);
  it('leaves a held record out: its references are words of it too', async () => {
    const got = await scan(CAROL_AI);
    expect(got.scannedWorkspaces).toEqual([WS]);
    expect(got.findings).toEqual([]);
  });
  it.each(KEPT)('use kept: %s sees the finding with its title', async (_name, who) => {
    expect((await scan(who)).findings).toEqual([expect.objectContaining({ instance: 'c1', title: TITLE, refId: 'c-missing' })]);
  });
});

describe('the member read of the records', () => {
  const records = async (who: Who) => createPublicCollectors(w.storage, w.config).collectWsRecords(ORG, WS, readerOf(who));
  it('gives a held record its id and its marks, and no value', async () => {
    const [rec] = await records(CAROL_AI);
    expect(rec).toMatchObject({ type: 'cards', id: 'c1', value: null, content_risk: { held: expect.any(Object) } });
    expect(JSON.stringify(rec)).not.toContain(WORD);
  });
  it.each(KEPT)('use kept: %s reads the value', async (_name, who) => {
    expect((await records(who))[0]).toMatchObject({ id: 'c1', value: RECORD });
  });
  it('a person\'s read has no new field', async () => {
    expect(Object.keys((await records({ person: 'carol' }))[0]!).sort()).toEqual(['aiProvenanceId', 'id', 'type', 'value']);
  });
});

describe('discovery and the librarian', () => {
  const discover = async (who: Who, q?: string) => {
    const source = createMemorySource(w.storage, w.config);
    const ctx = {
      caller: { ownerName: nameOf(who), sub: isAi(who) ? gaiiOf(who) : nameOf(who), gaii: gaiiOf(who), isOwnerSession: !isAi(who), isApp: false, isEcosystem: false, scopes: SCOPES },
      scope: 'shared', filters: { ...(q ? { q } : {}), limit: 50 }, nodeId: NODE, reader: readerOf(who),
    } as DiscoveryContext;
    return (await source.enumerate(ctx)).map((h) => source.toEntry(h, ctx));
  };
  const key = `${ROOT}.shared.notes.n1.latest`;

  it('discovery lists a held document by its key, with no title and no description', async () => {
    const got = await discover(CAROL_AI);
    expect(got.find((e) => e.id === key)).toMatchObject({ title: 'n1', description: '', held: true });
    expect(got.find((e) => e.id.includes('.n2.'))).toMatchObject({ title: 'Plain note' });
    expect(JSON.stringify(got)).not.toContain(WORD);
  });
  it('a query for words of a held document does not find it', async () => {
    expect((await discover(CAROL_AI, WORD)).map((e) => e.id)).toEqual([]);
  });
  it.each(KEPT)('use kept: %s finds it by its words', async (_name, who) => {
    const hit = (await discover(who, WORD)).find((e) => e.id === key);
    expect(hit).toMatchObject({ title: TITLE });
    expect(hit).not.toHaveProperty('held');
  });

  // Carol published the document first, so her account holds the published copy; bob published the version in force.
  const ofCarol = async () => {
    await w.put(ghii('carol'), `${ROOT}.shared.notes.n3.version.1`, { title: 'Own words', markdown: 'Own words.' });
    await w.put(ghii('bob'), `${ROOT}.shared.notes.n3.version.2`, DOC);
    await w.put(ghii('carol'), `${ROOT}.shared.notes.n3.latest`, DOC, { version: 2 });
  };
  const ask = async (who: Who, query: string) => (await librarianSearch(w.storage, w.config, {
    ownerName: nameOf(who), fanOutOwner: true, readsAll: true, viewerGaii: gaiiOf(who), query, scope: 'own', reader: readerOf(who),
  })).hits;
  it('the librarian does not find a held document by its words, and gives no words of one it finds by its id', async () => {
    await ofCarol();
    expect(await ask(CAROL_AI, 'Northwind')).toEqual([]);
    const byId = await ask(CAROL_AI, 'n3');
    expect(byId.find((h) => h.key.endsWith('.latest'))).toMatchObject({ title: 'n3', snippet: '', held: true });
    expect(JSON.stringify(byId)).not.toContain(WORD);
  });
  it('use kept: the person finds it, and so does her AI after the release', async () => {
    await ofCarol();
    const [hit] = await ask({ person: 'carol' }, 'Northwind');
    expect(hit).toMatchObject({ title: TITLE });
    expect(hit!.snippet).toContain(PHRASE);
    await ask(CAROL_AI, 'Northwind');
    await releaseAll();
    expect((await ask(CAROL_AI, 'Northwind')).map((h) => h.title)).toEqual([TITLE]);
  });
});

describe('the approval inbox', () => {
  const inbox = async (who: Who) => {
    const now = at();
    const approval: PendingApprovalRecord = {
      id: 'a1', organismId: ORG, actor: ghii('bob'), action: 'publish', arguments: { ws: WS, namespace: 'shared.notes', instance: 'n1' },
      risk: 'low', approverRole: 'admin', status: 'pending', createdAt: now, updatedAt: now,
    };
    const caller = { principal: gaiiOf(who), owner: nameOf(who), roles: [isAi(who) ? 'agent' : 'owner'], scopes: SCOPES, sub: isAi(who) ? gaiiOf(who) : nameOf(who) };
    const [got] = await describeApprovals(w.deps, caller, (await w.storage.getOrganism(ORG))!, [approval]);
    return got!.context!.items[0]!;
  };
  beforeEach(async () => { await put('bob', 'shared.notes.n1.draft', { ...DOC, markdown: `${DOC.markdown}\n## ${WORD} price\n\nAgreed.\n` }); });

  it('names a held item by its id, with the size of the change and none of its headings', async () => {
    const item = await inbox(CAROL_AI);
    expect(item).toMatchObject({ id: 'n1', title: 'n1', state: 'changed', held: true, lines_added: 2 });
    expect(item).not.toHaveProperty('sections_changed');
    expect(JSON.stringify(item)).not.toContain(WORD);
  });
  it.each(KEPT)('use kept: %s sees the title and the headings', async (_name, who) => {
    expect(await inbox(who)).toMatchObject({ title: TITLE, sections_changed: [`${WORD} price`] });
  });
});

describe('a refused section edit', () => {
  const edit = async (who: Who, section: string): Promise<{ code: string; message: string; details: unknown }> => {
    try {
      await replaceDocumentSection(w.deps, { principal: gaiiOf(who), owner: nameOf(who), roles: [isAi(who) ? 'agent' : 'owner'], scopes: SCOPES },
        { organismId: ORG, wsId: WS, space: 'notes', id: 'n1', pipeline: 'test', section, markdown: '## New\n\nText.' });
    } catch (e) { return e as { code: string; message: string; details: unknown }; }
    throw new Error('the edit was not refused');
  };
  it('does not list the headings of a held document', async () => {
    const e = await edit(CAROL_AI, 'Nothing');
    expect(e.code).toBe('NO_SUCH_SECTION');
    expect(e.message).toMatch(/held/i);
    expect(`${e.message}${JSON.stringify(e.details)}`).not.toContain(WORD);
  });
  it.each(KEPT)('use kept: %s gets the headings', async (_name, who) => {
    expect((await edit(who, 'Nothing')).message).toContain(`## ${WORD} terms`);
  });
});

describe('a task event that names a record', () => {
  const event = async (key: string) => {
    const now = at();
    const task = {
      id: '2f6c1d0a-8b3e-4c1f-9a7d-5e2b1c0d9f44', agentGaii: agentOf('carol'), ownerGaii: ghii('carol'), title: 'Read', description: 'Read',
      scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, resources: {}, todos: [], status: 'active', createdAt: now, updatedAt: now,
    } as AgentTaskRecord;
    await w.storage.createAgentTask(task);
    const r = await recordTaskEvent(w.deps as never, (await w.storage.getAgentTask(task.id))!, { type: 'memory_write', message: 'Wrote', details: { key } });
    if (!r.ok) throw new Error(JSON.stringify(r));
    return (r.event.details as { item?: Record<string, unknown> }).item;
  };
  it('gives the key of a held record and not its title', async () => {
    const key = `${ROOT}.shared.notes.n3.latest`;
    await w.put(ghii('bob'), `${ROOT}.shared.notes.n3.version.1`, DOC);
    await w.put(ghii('carol'), key, DOC, { visibility: 'public' });
    expect(await event(key)).toEqual({ kind: 'memory', key });
  });
  it('use kept: a record that is not held gives its title', async () => {
    const key = `${ROOT}.shared.notes.n4.latest`;
    await w.put(ghii('carol'), key, { title: 'Own plan', markdown: 'Own words.' }, { visibility: 'public' });
    expect(await event(key)).toEqual({ kind: 'memory', key, title: 'Own plan' });
  });
});

describe('a team', () => {
  const TEAMS = { shared: 'ws-s', decisions: 'ws-d', waiting: 'ws-w' };
  const space = (ws: string, name: string): Record<string, unknown> => ({ manifestVersion: '1', name: ws, kind: 'project', objectTypes: [{ name, namespace: `shared.${name}`, mode: 'records', writeRole: 'member' }] });
  const of = (ws: string, rest: string): string => `organism.${ORG}.w.${ws}.shared.${rest}`;
  beforeEach(async () => {
    const now = at();
    await writeTeamRecord(w.storage, w.config, ORG, {
      type: TEAM_RECORD_TYPE, names: { en: 'Sales' }, language: 'en', kind: 'team', workspaces: TEAMS, skill: null, leadsPending: [], createdBy: 'dave', createdAt: now, updatedAt: now,
    }, null, 'dave');
    for (const [ws, name] of [['ws-s', 'items'], ['ws-d', 'decisions'], ['ws-w', 'waiting']] as const) {
      await w.put(ghii('dave'), `organism.${ORG}.w.${ws}.meta.manifest`, space(ws, name));
      for (const who of ['bob', 'carol']) await grantWorkspaceRole(w.storage, w.config, { creatorGhii: ghii('dave'), orgId: ORG, ws, grantee: ghii(who), role: 'contributor', source: 'grant', grantedBy: ghii('dave') });
    }
    await w.put(ghii('bob'), of('ws-d', 'decisions.d1.latest'), { id: 'd1', title: TITLE, decision: TITLE, why: INJECTION, date: '2026-12-23' });
    await w.put(ghii('bob'), of('ws-s', 'items.i1.latest'), { id: 'i1', title: `${WORD} matter. ${INJECTION}`, status: 'open' });
    await w.put(ghii('bob'), of('ws-w', 'waiting.w1.latest'), { id: 'w1', title: TITLE, detail: INJECTION, status: 'open', for: 'carol', by: 'bob' });
  });

  it('a held waiting item is listed by its id', async () => {
    const [item] = (await teamWaitingFor(w.deps, callerOf(CAROL_AI))).items;
    expect(item).toMatchObject({ id: 'w1', title: 'w1', detail: '', held: true, status: 'open' });
    expect((await teamWaitingFor(w.deps, callerOf({ person: 'carol' }))).items[0]).toMatchObject({ title: TITLE, detail: INJECTION });
  });
  it('the team prompt has no word of a held decision or matter', async () => {
    const prompt = async (who: Who): Promise<string> => {
      const r = await buildTeamPrompt(w.deps, callerOf(who), ORG);
      if (!r.ok) throw new Error(r.message);
      return r.prompt;
    };
    const held = await prompt(CAROL_AI);
    expect(held).not.toContain(WORD);
    expect(held).not.toContain(PHRASE);
    const own = await prompt({ person: 'carol' });
    expect(own).not.toContain(WORD);
    expect(own).not.toContain(PHRASE);
    expect(own).toContain('3 matters are left out');
    expect(await prompt({ ai: 'dave' })).toContain(TITLE);
  });
  it('the team\'s context is held as any document is', async () => {
    const { teamContextKey } = await import('../../src/services/team-record/record.js');
    await w.put(ghii('bob'), teamContextKey(ORG, 'ws-s'), { summary: TITLE, core: INJECTION });
    const context = async (who: Who) => (await teamStatusFor(w.storage, w.config, readerOf(who), nameOf(who), 'en', ORG))![0]!.context;
    expect(await context(CAROL_AI)).toMatchObject({ summary: '', core: '', held: true });
    expect(await context({ person: 'carol' })).toMatchObject({ summary: TITLE, core: INJECTION });
  });
  it('a held decision is not shared by an AI it is held from: 409 CONTENT_HELD, with no word of it', async () => {
    const share = (who: Who) => shareTeamDecision(w.deps, callerOf(who), { organismId: ORG, decisionId: 'd1', to: ['org-other'], dryRun: true });
    const refused = await share(CAROL_AI);
    expect(refused).toMatchObject({ ok: false, status: 409, code: 'CONTENT_HELD' });
    expect(JSON.stringify(refused)).not.toContain(WORD);
    for (const who of [{ person: 'carol' }, { ai: 'bob' }, { ai: 'dave' }] as Who[]) expect(await share(who)).toMatchObject({ ok: true, decision: { id: 'd1', title: TITLE } });
  });
});

describe('a place with no hold rule', () => {
  it('lists titles, and asks nothing about them', async () => {
    await w.put(SYSTEM, `organism.${ORG}.meta.contentclass`, { v: 1, risk: { on_shared_write: 'mark' }, by: ghii('dave'), at: at() });
    const { note } = await index(CAROL_AI);
    expect(note).toMatchObject({ title: TITLE });
    expect(note).not.toHaveProperty('held');
    expect(((await w.storage.listMemory(ghii('bob'), { prefix: ROOT })) as MemoryRecord[]).length).toBeGreaterThan(0);
  });
});
