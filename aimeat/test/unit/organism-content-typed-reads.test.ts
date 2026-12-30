/**
 * @file test/unit/organism-content-typed-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The services that read an organism's content for all its members, over records whose
 *   fields are of a wrong type, stored as they are on a real SQLite store: the search, the check of
 *   broken references, the weekly report, the export and the import, the list of access requests, the
 *   structure timeline, the comments, and the app key prefixes of a data map. One such record leaves
 *   the others in the answer. The engagements and the access requests are read past other accounts'
 *   rows under the same prefix. Each has its kept use beside it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/organism-content-typed-reads.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-7, V1-8, V1-9, V1-11, V1-12, V1-13, V1-15).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { readerFor, type ContentReader } from '../../src/services/classification/reader.js';
import { searchOrganismContent } from '../../src/services/organism/operations/search.js';
import { listComments } from '../../src/services/organism/operations/comments.js';
import { commentPrefix } from '../../src/services/place/comment-thread.js';
import { scanOrganismDanglingRefs } from '../../src/services/workspace/dangling-refs.js';
import { collectWorkspace } from '../../src/services/workspace/operations/export.js';
import { restoreWorkspace } from '../../src/services/workspace/operations/import.js';
import { resolveDocumentSpace } from '../../src/services/workspace/operations/change-core.js';
import { archivePrefix, archiveTrimmedDecisions, decisionLogPrefix, readDecisionArchive } from '../../src/services/workspace/operations/decision-archive.js';
import { isPageStale } from '../../src/services/workspace/operations/opened.js';
import { decideAccessRequest } from '../../src/services/workspace/operations/access-decision.js';
import { engagementKey, listByAgent, listByWorkspace, readEngagement, retireEngagement, retiredFromWorkspace } from '../../src/services/workspace/engagements.js';
import { listWorkspaceAccessRequests } from '../../src/services/organism-read/workspace-access-requests.js';
import { directiveSummary } from '../../src/services/place/directives.js';
import { structureTimelineFor } from '../../src/services/structure/history-view.js';
import { prefixesOfMap } from '../../src/services/data-map-record/declared-key-prefixes.js';
import type { DataMap } from '../../src/services/data-map-record/data-map-types.js';
import { runTeamWeeklyReports } from '../../src/services/team/weekly-report.js';
import { TEAM_RECORD_TYPE, writeTeamRecord } from '../../src/services/team-record/record.js';
import { AT, NODE, ghii, memoryRow, organismOf } from './organism-content-test-kit.js';

const ORG = '0b1b2c3d-1111-4222-8333-944455556666';
const WS = 'ws-src';
const ROOT = `organism.${ORG}.w.${WS}`;
const WORDS = '我能吞下玻璃而不傷身體 مرحبا 👩‍👩‍👧 𠜎';
/** An object neither String() nor a template literal can read. */
const NO_TEXT = { toString: 1, valueOf: 1 };
/** Values of every type but the right one. */
const WRONG: Array<[string, unknown]> = [
  ['an object without a text form', NO_TEXT], ['a list of such objects', [NO_TEXT]], ['a number that is no number', Number.NaN],
  ['true', true], ['null', null], ['an empty text', ''],
];

let s: SqliteStorage;
let storage: Storage;
let config: AimeatConfig;
let reader: ContentReader;
let org: OrganismRecord;

const put = (owner: string, key: string, value: unknown, more = {}) => s.setMemory(memoryRow(owner, key, value, more));

beforeEach(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE };
  s = new SqliteStorage(':memory:');
  storage = s as unknown as Storage;
  await s.createOrganism(organismOf(ORG, 'alice', ['bob', 'carol'], { type: 'team' } as Partial<OrganismRecord>));
  for (const [name, role] of [['alice', 'creator'], ['bob', 'member'], ['carol', 'member']]) {
    await s.createOwner({ name: name!, displayName: name!, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await s.createGHII({ username: name!, nodeId: NODE, ghii: ghii(name!), displayName: name!, ownerName: name!, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT });
    await s.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: AT } as OrganismMembershipRecord);
  }
  await put('alice', `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Garden', createdBy: 'alice' }] });
  await put('alice', `${ROOT}.meta.manifest`, { objectTypes: [{ name: 'notes', namespace: 'notes', mode: 'records' }] });
  await put('alice', `${ROOT}.notes.a.latest`, { title: `garden ${WORDS}`, refs: ['gone-1'] });
  org = (await s.getOrganism(ORG))!;
  reader = readerFor({ storage, config }, { sub: 'alice', owner: 'alice', roles: ['owner'] } as never);
});
afterEach(() => s.close());

const search = async () => (await searchOrganismContent(storage, config, org, ghii('alice'), 'garden', undefined, { reader })).results;
const brokenRefs = async () => (await scanOrganismDanglingRefs(storage, config, org, reader)).findings;
const collect = () => collectWorkspace(storage, config, { orgId: ORG, ws: WS, exporterGaii: ghii('alice'), callerSub: 'alice', exportedAt: AT, isOrgManager: true, reader });
const IMPORTER = { principal: ghii('alice'), targetGaii: ghii('alice'), owner: 'alice', roles: ['owner'], scopes: ['*'] };
const restore = (data: unknown) => restoreWorkspace(storage, config, {
  orgId: ORG, importerGaii: ghii('alice'), importerOwner: 'alice', caller: IMPORTER, data: data as never, images: new Map(),
});

describe('the title of a record (V1-8)', () => {
  it.each(WRONG)('a title that is %s: the search and the reference check answer, the record under its id', async (_n, title) => {
    await put('bob', `${ROOT}.notes.b.latest`, { title, text: 'garden', refs: ['gone-2'] });
    const hits = await search();
    expect(hits.map(h => [h.id, h.title]).sort()).toEqual([['a', `garden ${WORDS}`], ['b', 'b']]);
    expect((await brokenRefs()).map(f => [f.title, f.refId]).sort()).toEqual([['b', 'gone-2'], [`garden ${WORDS}`, 'gone-1']]);
  });

  it('kept: title, name, label, summary, id in this order, and a number is a title', async () => {
    await put('bob', `${ROOT}.notes.b.latest`, { name: 'by name', label: 'l', text: 'garden', refs: ['x-1'] });
    await put('bob', `${ROOT}.notes.c.latest`, { label: 'by label', summary: 's', text: 'garden', refs: ['x-1'] });
    await put('bob', `${ROOT}.notes.d.latest`, { summary: 'by summary', text: 'garden', refs: ['x-1'] });
    await put('bob', `${ROOT}.notes.e.latest`, { title: 2027, name: 'n', text: 'garden', refs: ['x-1'] });
    await put('bob', `${ROOT}.notes.f.latest`, { title: { fi: 'x' }, name: 'the name', text: 'garden', refs: ['x-1'] });
    const titles = { a: `garden ${WORDS}`, b: 'by name', c: 'by label', d: 'by summary', e: '2027', f: 'the name' };
    expect(Object.fromEntries((await search()).map(h => [h.id, h.title]))).toEqual(titles);
    expect(Object.fromEntries((await brokenRefs()).map(f => [f.instance, f.title]))).toEqual(titles);
  });

  it.each([
    ['a name that is no text', { objectTypes: [{ name: NO_TEXT, namespace: 'other' }, null, 5, { name: 'notes', namespace: 'notes', mode: NO_TEXT }] }],
    ['a list that is no list', { objectTypes: { a: 1 } }],
  ])('a manifest with %s ends neither read', async (_n, manifest) => {
    await put('alice', `${ROOT}.meta.manifest`, manifest, { version: 2 });
    const declared = Array.isArray(manifest.objectTypes);
    expect((await search()).map(h => h.id)).toEqual(declared ? ['a'] : []);
    expect((await brokenRefs()).map(f => f.refId)).toEqual(declared ? ['gone-1'] : []);
  });

  it('the weekly report names the other decisions of the week', async () => {
    const now = Date.parse(AT) + 3_600_000;
    await writeTeamRecord(storage, config, ORG, {
      type: TEAM_RECORD_TYPE, names: { en: 'Garden' }, language: 'en', kind: 'team', workspaces: { shared: 'ws-s', decisions: 'ws-d', waiting: 'ws-w' },
      skill: null, leadsPending: [], createdBy: 'alice', createdAt: AT, updatedAt: AT,
    } as never, null, 'alice');
    await put('bob', `organism.${ORG}.w.ws-d.shared.decisions.d1`, { title: NO_TEXT, decision: 'Buy the shed' });
    await put('bob', `organism.${ORG}.w.ws-d.shared.decisions.d2`, { title: `Seeds ${WORDS}` });
    await put('bob', `organism.${ORG}.w.ws-d.shared.decisions.d3`, { title: NO_TEXT, decision: NO_TEXT });
    expect(await runTeamWeeklyReports(storage, config, now)).toEqual({ teams: 1, reported: 1 });
    const notice = (await s.listMemory(ghii('alice'), { prefix: 'notif.' })).map(r => JSON.stringify(r.value)).join();
    expect(notice).toContain('Buy the shed');
    expect(notice).toContain(`Seeds ${WORDS}`);
  });
});

describe('a picture address in a document (V1-7)', () => {
  const page = (address: string) => ({ title: 'Page', markdown: `![a](${address}) ${WORDS}` });

  it.each(['/v1/storage/50%_off.png', '/v1/storage/%', '/v1/pub/bob@n/%E0%A4%A'])('%s: the workspace is exported whole and imported again', async (address) => {
    await put('bob', `${ROOT}.notes.b.latest`, page(address));
    const { json } = await collect();
    expect(json.objects.map(o => o.id).sort()).toEqual(['a', 'b']);
    const { ws } = await restore(json);
    expect((await s.getMemory(ghii('alice'), `organism.${ORG}.w.${ws}.notes.b.latest`))?.value).toEqual(page(address));
  });

  it('kept: a picture with a coded name is found, packed and named again', async () => {
    const key = `${ROOT}.img.kuva ä.png`;
    await s.createStorageFile({ key, ownerGaii: ghii('alice'), mimeType: 'image/png', size: 3, visibility: 'private', data: Buffer.from('png'), createdAt: AT });
    await put('bob', `${ROOT}.notes.b.latest`, page(`/v1/storage/${encodeURIComponent(key)}`));
    const { json, images } = await collect();
    expect(json.images.map(i => i.key)).toEqual([key]);
    expect(images.size).toBe(1);
    const done = await restoreWorkspace(storage, config, {
      orgId: ORG, importerGaii: ghii('alice'), importerOwner: 'alice', caller: IMPORTER, data: json, images,
    });
    const text = ((await s.getMemory(ghii('alice'), `organism.${ORG}.w.${done.ws}.notes.b.latest`))?.value as { markdown: string }).markdown;
    expect(text).toContain(`/v1/storage/${encodeURIComponent(`organism.${ORG}.w.${done.ws}.img.kuva ä.png`)}`);
  });
});

describe('an archive (V1-5)', () => {
  const deep = (levels: number) => { let v: unknown = 'x'; for (let i = 0; i < levels; i++) v = [v]; return v; };

  it('a stored record nested too deep stays out of the export and is named, and the others are in it', async () => {
    await put('bob', `${ROOT}.notes.deep.latest`, { title: 't', list: deep(300) });
    const { json } = await collect();
    expect(json.objects.map(o => o.id)).toEqual(['a']);
    expect(json.leftOut.map(l => [l.key, l.label])).toEqual([[`${ROOT}.notes.deep.latest`, 'too-deep']]);
  });

  it('kept: a record of the deepest nesting is exported and restored as it was', async () => {
    const value = { title: 't', list: deep(199) };
    await put('bob', `${ROOT}.notes.b.latest`, value);
    const done = await restore((await collect()).json);
    expect((await s.getMemory(ghii('alice'), `organism.${ORG}.w.${done.ws}.notes.b.latest`))?.value).toEqual(value);
  });

  it('a comment, a row space and a name of another form end neither the export nor the import', async () => {
    await put('alice', `${ROOT}.meta.manifest`, {
      name: NO_TEXT, objectTypes: [null, 5, { backing: 'rows', name: NO_TEXT }, { name: 'notes', namespace: 'notes', mode: 'records' }],
    }, { version: 2 });
    await put('bob', `${commentPrefix(ORG, WS, 'notes', 'a')}c1`, { id: 'c1', body: NO_TEXT, createdAt: AT });
    const { json } = await collect();
    expect(json.name).toBe(WS);
    const done = await restore(json);
    expect((await s.getMemory(ghii('alice'), `organism.${ORG}.w.${done.ws}.notes.a.latest`))?.value).toMatchObject({ refs: ['gone-1'] });
  });

  describe('the manifest of an archive takes the types every other manifest write is held to', () => {
    const GOOD = { name: 'notes', namespace: 'notes', mode: 'document', maxVersions: 5 };
    const restored = async (manifest: unknown) => {
      const { json } = await collect();
      const done = await restore({ ...json, manifest });
      const stored = (await s.getMemory(ghii('alice'), `organism.${ORG}.w.${done.ws}.meta.manifest`))?.value;
      return { ws: done.ws, stored, said: (done.skipped ?? []).filter(k => k.key.endsWith('.meta.manifest')).map(k => k.reason).join() };
    };
    const spaceOf = (ws: string) => resolveDocumentSpace({ storage, config } as never, ORG, ws, 'notes');

    it.each([
      ['a list that is an object', { a: 1 }], ['a list that is a text', 'notes'], ['a list that is a number', 7],
    ])('%s is left out and named, and the workspace answers', async (_n, objectTypes) => {
      const r = await restored({ manifestVersion: '1.0', name: 'Garden', objectTypes });
      expect(r.stored).toEqual({ manifestVersion: '1.0', name: 'Garden', id: ORG });
      expect(r.said).toContain('objectTypes');
      expect(await spaceOf(r.ws)).toMatchObject({ code: 'NOT_A_DOCUMENT_SPACE' });
    });

    it.each([
      ['null', null], ['a number', 5], ['a list', [GOOD]], ['a name that is no text', { ...GOOD, name: NO_TEXT }], ['a namespace that is a list', { ...GOOD, namespace: ['notes'] }],
      ['a mode that is no word', { ...GOOD, mode: NO_TEXT }], ['index fields that are no list', { name: 'rows', namespace: 'rows', backing: 'rows', indexOn: 'day' }],
      ['limits that are no numbers', { name: 'rows', namespace: 'rows', backing: 'rows', retention: { maxDays: '30' } }],
    ])('a space that is %s is left out, and the others are kept', async (_n, entry) => {
      const r = await restored({ name: WORDS, objectTypes: [entry, GOOD] });
      expect(r.stored).toEqual({ name: WORDS, objectTypes: [GOOD], id: ORG });
      expect(r.said).toContain('objectTypes[0]');
      expect(await spaceOf(r.ws)).toEqual({ name: 'notes', namespace: 'notes' });
    });

    it('kept: an older manifest without the fields asked for now, and fields of its own, is restored as it was', async () => {
      const manifest = { name: WORDS, summary: 's', own: { any: [1, null] }, objectTypes: [GOOD, { name: 'x', namespace: 'x', color: 5 }], policy: { agentAutonomy: 'L3' } };
      const r = await restored(manifest);
      expect(r.stored).toEqual({ ...manifest, id: ORG });
      expect(r.said).toBe('');
    });

    it.each([['a text', 'manifest'], ['a list', [1]]])('a manifest that is %s is no export of a workspace, and nothing is written', async (_n, manifest) => {
      const before = (await s.listAllMemory({ prefix: 'organism.' })).total;
      await expect(restored(manifest)).rejects.toThrow(/Unrecognised workspace export/);
      expect((await s.listAllMemory({ prefix: 'organism.' })).total).toBe(before);
    });
  });

  it('a record nested too deep is left out and named, and the others are restored', async () => {
    const { json } = await collect();
    json.objects.push({ ...json.objects[0]!, id: 'deep', value: { title: 't', list: deep(5000) } });
    const done = await restore(json);
    expect(done.skipped?.map(k => k.key)).toEqual([`organism.${ORG}.w.${done.ws}.notes.deep.latest`]);
    expect((await s.getMemory(ghii('alice'), `organism.${ORG}.w.${done.ws}.notes.a.latest`))?.value).toMatchObject({ refs: ['gone-1'] });
  });

  it('a readme or a manifest nested too deep refuses the archive, and nothing is written', async () => {
    const before = (await s.listAllMemory({ prefix: 'organism.' })).total;
    const { json } = await collect();
    await expect(restore({ ...json, readme: { text: deep(5000) } })).rejects.toThrow(/200 levels/);
    expect((await s.listAllMemory({ prefix: 'organism.' })).total).toBe(before);
  });
});

describe('two more records of the node read by the type of each field', () => {
  it('the archived decisions: a row of another form is left out or read as empty, and the others are listed', async () => {
    const row = { id: 'gate-1', ts: AT, summary: `approved ${WORDS}`, refs: ['r1'] };
    await put('bob', `${archivePrefix(ORG)}2026-11`, { month: '2026-11', rows: [null, 5, { id: 'gate-2', ts: AT, summary: NO_TEXT, refs: [NO_TEXT, 'r2'] }, { id: NO_TEXT, ts: AT }, row] });
    await put('carol', `${archivePrefix(ORG)}2026-12`, { month: '2026-12', rows: 'none' });
    expect((await readDecisionArchive(storage, ORG)).map(r => [r.id, r.summary, r.refs, r.by])).toEqual([
      ['gate-2', '', ['r2'], ghii('bob')], ['gate-1', row.summary, ['r1'], ghii('bob')],
    ]);
  });

  it('a trim beside a part of another form archives the rows, and the part keeps what it held', async () => {
    const key = `${archivePrefix(ORG)}2026-12`;
    await put('bob', key, { month: '2026-12', rows: [null, { id: 'old', ts: AT, summary: 's', refs: [] }] });
    const log = memoryRow('bob', `${decisionLogPrefix(ORG)}gate-9`, { summary: 'approved', refs: [] });
    expect(await archiveTrimmedDecisions(storage, ORG, [log])).toBe(1);
    expect(((await s.getMemory(ghii('bob'), key))?.value as { rows: unknown[] }).rows).toMatchObject([null, { id: 'old' }, { id: 'gate-9' }]);
  });

  it.each(WRONG.slice(0, 5))('a page whose opened day is %s counts from its last change', (_n, day) => {
    const now = Date.parse(AT);
    expect(isPageStale(day as never, AT, now)).toBe(false);
    expect(isPageStale(day as never, '2020-01-01T00:00:00Z', now)).toBe(true);
    expect(isPageStale('2026-11-30', '2020-01-01T00:00:00Z', now)).toBe(false);
  });
});

describe('the access requests of a workspace (V1-9)', () => {
  const key = (name: string) => `${ROOT}.access.request.${name}`;

  it.each([...WRONG, ['a text', 'please'], ['fields of wrong types', { requester: NO_TEXT, message: NO_TEXT, createdAt: 5, status: NO_TEXT }]])(
    'a request that is %s: it reads as one without words, and the others are in the answer', async (_n, value) => {
      await put('bob', key('bob'), value);
      await put('carol', key('carol'), { requester: 'carol', message: WORDS, createdAt: AT, status: 'pending' });
      const got = await listWorkspaceAccessRequests(storage, ORG, WS);
      expect(got.map(r => [r.requester, r.message, r.createdAt, r.status])).toEqual([['bob', '', undefined, undefined], ['carol', WORDS, AT, 'pending']]);
    });

  it('the requester is the account that holds the row, and the words are cut as a request\'s are', async () => {
    await put('bob', key('bob'), { requester: 'carol', message: `${'x'.repeat(999)}${'𠜎'.repeat(500)}`, createdAt: AT });
    const [got] = await listWorkspaceAccessRequests(storage, ORG, WS);
    expect(got!.requester).toBe('bob');
    expect(got!.message).toBe('x'.repeat(999));
  });

  it('kept: a request an agent filed is the person\'s, beside one the person filed', async () => {
    await put(`claude#bob@${NODE}`, key('bob'), { requester: 'bob', message: 'from the agent', createdAt: AT, status: 'pending' });
    await put('bob', key('bob'), { requester: 'bob', message: 'in person', createdAt: AT, status: 'denied' });
    const got = await listWorkspaceAccessRequests(storage, ORG, WS);
    expect(got.map(r => [r.requester, r.message, r.status]).sort()).toEqual([['bob', 'from the agent', 'pending'], ['bob', 'in person', 'denied']]);
  });

  it('other accounts\' rows at the same keys do not push a request out of the answer', async () => {
    for (let i = 0; i < 1100; i++) await put(`a${i}`, key(`a-${i}`), { requester: 'x' });
    await put('carol', key('carol'), { requester: 'carol', message: 'mine', status: 'pending' });
    expect((await listWorkspaceAccessRequests(storage, ORG, WS)).map(r => r.requester)).toEqual(['carol']);
  });

  it('a decision reaches the request though 25 other accounts hold a row at its key', async () => {
    for (let i = 10; i < 35; i++) await put(`a${i}`, key('carol'), { requester: 'carol' });
    await put('carol', key('carol'), { requester: 'carol', message: 'mine', status: 'pending' });
    await decideAccessRequest({ storage, config }, { orgId: ORG, ws: WS, wsName: 'Garden', creator: 'alice', requester: 'carol', decision: 'deny', decidedBy: 'alice' });
    expect((await s.getMemory(ghii('carol'), key('carol')))?.value).toMatchObject({ status: 'denied', message: 'mine' });
  });
});

describe('the engagements past other accounts\' rows (V1-11)', () => {
  const agent = `worker#zoe@${NODE}`;
  const retire = () => retireEngagement(storage, NODE, { orgId: ORG, ws: WS, agentGaii: agent, contract: 'c1', by: 'zoe' });

  it('2,100 rows of others under the workspace: the agent taken off it is still off it', async () => {
    for (let i = 0; i < 2100; i++) await put('bob', engagementKey(ORG, WS, 'carol', `a${i}`, ''), { agent: 'x' });
    await retire();
    const all = await listByWorkspace(storage, ORG, WS);
    expect(all.map(e => e.agent)).toEqual([agent]);
    expect(retiredFromWorkspace(all, agent)).toBe(true);
  });

  it('5,100 rows of others on the node: the agent\'s own engagement is on its page', async () => {
    for (let i = 0; i < 5100; i++) await put('bob', `wsengage.0.${i}`, { agent: 'x' });
    await retire();
    expect((await listByAgent(storage, 'zoe', 'worker')).map(e => e.state)).toEqual(['retired']);
  });

  it('25 other accounts at the engagement\'s own key: it is read', async () => {
    for (let i = 10; i < 35; i++) await put(`a${i}`, engagementKey(ORG, WS, 'zoe', 'worker', 'c1'), { agent });
    await retire();
    expect((await readEngagement(storage, ORG, WS, agent, 'c1'))?.state).toBe('retired');
  });

  it.each(WRONG)('a value or a field that is %s counts for nothing and ends no read', async (_n, bad) => {
    await put('bob', engagementKey(ORG, WS, 'bob', 'one', ''), bad);
    await put('bob', engagementKey(ORG, WS, 'bob', 'two', ''), { agent: `two#bob@${NODE}`, owner: bad, agentName: bad, state: bad, contract: bad });
    await retire();
    expect((await listByWorkspace(storage, ORG, WS)).map(e => e.agent)).toContain(agent);
    expect(await listByAgent(storage, 'zoe', 'worker')).toHaveLength(1);
  });
});

describe('the answers to a directive (V1-11)', () => {
  it('1,100 rows of others under the prefix: a member\'s answer is counted', async () => {
    await put('alice', `organism.${ORG}.meta.directive`, { text: 'Add each offer.' });
    for (let i = 0; i < 1100; i++) await put('mallory', `directive.answer.${ORG}.a${String(i).padStart(4, '0')}`, { answer: 'declined' });
    await put('bob', `directive.answer.${ORG}.${WS}`, { answer: 'scheduled' });
    expect((await directiveSummary(storage, ORG))?.answers).toEqual({ scheduled: 1, 'every-use': 0, declined: 0 });
  });
});

describe('the structure timeline (V1-12)', () => {
  const good = { value: { fingerprint: { workspaces: [{ id: 'w1', name: 'Open', totalRecords: 1, totalDocuments: 0, spaces: [] }], memberCount: 2, agentCount: 0 }, _diff: 'x', _event: 'x' } };

  it.each([
    ['an object', { a: 1 }], ['a text', 'abc'], ['a list with no workspaces', [null, 5, 'x', { id: NO_TEXT }]],
  ])('workspaces that are %s: the other versions are shown, pruned', async (_n, workspaces) => {
    const shown = await structureTimelineFor([good, { value: { fingerprint: { workspaces, memberCount: 1, agentCount: 0 }, _diff: 'y' } }], async () => false);
    expect(shown).toHaveLength(2);
    expect(shown[0]!.value).toMatchObject({ fingerprint: { workspaces: [{ id: 'w1', totalRecords: 0, spaces: [] }] } });
  });
});

describe('the app key prefixes of a data map (V1-13)', () => {
  it.each([['an object', { a: 1 }], ['a number', 5], ['a list of others', [null, 5, { what: NO_TEXT, where: 'owner-memory-private' }, { what: 'x.*', where: NO_TEXT }]]])(
    'rows that are %s give the app\'s own prefix only', (_n, held) => {
      expect(prefixesOfMap('quiz', { held } as unknown as DataMap)).toEqual(['apps.quiz.']);
    });

  it('kept: a good row beside them gives its prefix', () => {
    expect(prefixesOfMap('quiz', { held: [null, { what: 'scores.*', where: 'owner-memory-private' }] } as unknown as DataMap)).toEqual(['apps.quiz.', 'scores.']);
  });
});

describe('the comments of a document (V1-15)', () => {
  it.each(WRONG)('a time that is %s: every comment is listed, those with a time in their order', async (_n, createdAt) => {
    const prefix = commentPrefix(ORG, WS, 'notes', 'a');
    await put('alice', `${prefix}c1`, { id: 'c1', body: WORDS, createdAt: '2026-12-02T00:00:00.000Z' });
    await put('alice', `${prefix}c2`, { id: 'c2', body: 'y', createdAt });
    await put('alice', `${prefix}c3`, { id: 'c3', body: 'z', createdAt: '2026-12-01T00:00:00.000Z' });
    const ids = (await listComments(storage, reader, ORG, WS, 'notes', 'a')).map(c => c.id);
    expect(ids.filter(id => id !== 'c2')).toEqual(['c3', 'c1']);
    expect(ids).toContain('c2');
  });

  it.each(WRONG)('an id, an author, a target and a body that are %s: the comment reads with its row\'s own', async (_n, bad) => {
    const prefix = commentPrefix(ORG, WS, 'notes', 'a');
    await put('alice', `${prefix}c1`, { id: 'c1', author: ghii('alice'), space: 'notes', instanceId: 'a', body: WORDS, createdAt: '2026-12-02T00:00:00.000Z' });
    await put('bob', `${prefix}c2`, { id: bad, author: bad, space: bad, instanceId: bad, body: bad });
    const got = await listComments(storage, reader, ORG, WS, 'notes', 'a');
    expect(got.every(c => [c.id, c.author, c.space, c.instanceId, c.body, c.createdAt].every(v => typeof v === 'string'))).toBe(true);
    expect(got.find(c => c.id === 'c1')).toMatchObject({ body: WORDS, author: ghii('alice'), space: 'notes', instanceId: 'a' });
    expect(got).toHaveLength(2);
  });
});
