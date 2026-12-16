/**
 * @file test/e2e-archived-count-scale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The archive read and the overviews' archived count list every archived record of a
 *   workspace whose active rows fill one read window (WORKSPACE_READ_ROWS, 5000), the size a
 *   production workspace reaches (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   The loader read active and archived rows together in one window of 5000 rows, in key order, and
 *   kept the archived ones afterwards, so an archived record whose key sorts after the 5000th active
 *   row was left out of aimeat_workspace_read archived:'only' and of the "N archived" an overview
 *   shows, with nothing to say so.
 *     Owner A has a workspace with one document space. ACTIVE active records (more than 5000) go
 *     straight into the server's database, as e2e-production-size does, because writing them through
 *     HTTP would measure the write path. Three records whose keys sort after all of them are written
 *     and archived through the real routes: zz1 published twice, zz2 a draft, zz3 published once.
 *     The archive read and both overviews then say 3, read as A in person (REST), as A's agent over
 *     the node MCP and through the CLI handlers. The active read still stops at its window and says
 *     truncated. Owner B (not a member) is refused the archive and the read, and A's counts stay 3.
 *     On the in-memory backend the suite skips, since a second handle opens a different database.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=archived-count-scale
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-16 — Initial.
 */
import { createStorage, type StorageProvider } from '../src/storage/storage-factory.js';
import type { Storage, MemoryRecord } from '../src/storage/interface.js';
import { WORKSPACE_READ_ROWS } from '../src/services/workspace/content.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { pinnedSqlitePath, serverDbUrl } from './helpers/server-db.js';
import { BASE, test, assert, json, finish, skip } from './helpers/harness.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(path: string, token: string, body?: unknown): Promise<Answer> {
    const r = await json<Body>(path, {
        method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: r.body ?? {}, text: JSON.stringify(r.body ?? null) };
}
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 400)}`;
const stamp = Date.now() % 10_000_000;
/** Past one read window, so the archived records' keys sort after the window's last row. */
const ACTIVE = Number(process.env.ARCHIVED_SCALE_ACTIVE ?? WORKSPACE_READ_ROWS + 100);

console.log('\n=== AIMEAT archived count at production size E2E ===\n');

const provider = (process.env.AIMEAT_STORAGE ?? process.env.AIMEAT_DB ?? 'sqlite') as StorageProvider;
const sqlitePath = pinnedSqlitePath();
const dbUrl = serverDbUrl();
const reachable = (provider === 'sqlite' && !!sqlitePath) || (provider === 'postgres-kysely' && !!dbUrl);
const storage: Storage | null = reachable ? await createStorage({ provider, sqlitePath, dbUrl }) : null;
let A = { name: '', ghii: '', token: '' }, B = { name: '', token: '' };
let orgId = '', WS = '', agentToken = '';
const root = () => `organism.${orgId}.w.${WS}`;
const needDb = () => { if (!storage) skip(`the ${provider} backend keeps its data inside the server process`); };

/** "N archived" on the workspace's line of an overview's Markdown; 0 when the line names none. */
function archivedIn(markdown: string): number {
    const line = markdown.split('\n').find(l => / records · \d+ documents/.test(l) && /last activity/.test(l)) ?? '';
    const m = / · (\d+) archived · last activity/.exec(line);
    return m ? Number(m[1]) : 0;
}
/** The entries an archive read lists, in all, from its `counts`. */
function listed(data: Body): number {
    return Object.values((data.counts ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0);
}
async function publish(id: string, title: string): Promise<void> {
    const d = await call(`/v1/organisms/${orgId}/workspace/drafts`, A.token, { ws: WS, space: 'notes', id, value: { title, markdown: `# ${title}` } });
    assert(d.status === 200 || d.status === 201, `draft ${id}: ${show(d)}`);
    const p = await call(`/v1/organisms/${orgId}/publish`, A.token, { ws: WS, namespace: 'shared.notes', id });
    assert(p.status === 200 || p.status === 201, `publish ${id}: ${show(p)}`);
}
const cli = (name: string, token: string, input: Record<string, unknown>) => {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    assert(!!tool, `${name} is not in the CLI dispatch table`);
    return tool!.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input) as Promise<any>;
};
/** The REST reads as A in person: the organism overview, the workspace overview, the archive read. */
async function restCounts(token: string): Promise<{ organism: number; workspace: number; read: number; ids: string[] }> {
    const ov = await call(`/v1/organisms/${orgId}/overview`, token);
    assert(ov.status === 200, `organism overview: ${show(ov)}`);
    const wov = await call(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}`, token);
    assert(wov.status === 200, `workspace overview: ${show(wov)}`);
    const rd = await call(`/v1/organisms/${orgId}/workspace/index?ws=${WS}&archived=only`, token);
    assert(rd.status === 200, `archive read: ${show(rd)}`);
    const ids = Object.values((rd.body.data.index ?? {}) as Record<string, Body[]>).flat().map(e => e.id as string).sort();
    return { organism: archivedIn(ov.body.data.markdown), workspace: archivedIn(wov.body.data.markdown), read: listed(rd.body.data), ids };
}

await test('Setup: A\'s organism and workspace with a document space, A\'s agent, owner B outside it', async () => {
    needDb();
    const a = await registerOwner(BASE, `acs${stamp}`);
    const b = await registerOwner(BASE, `bcs${stamp}`);
    A = { name: a.name, ghii: a.ghii, token: a.token }; B = { name: b.name, token: b.token };
    const o = await call('/v1/organisms', A.token, { name: `Archive scale ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism: ${show(o)}`);
    orgId = o.body.data.organism.id;
    const w = await call(`/v1/organisms/${orgId}/workspaces`, A.token, { name: 'Development', manifest: { objectTypes: [
        { name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', kind: 'document', writeRole: 'member', versioned: true },
    ] } });
    assert(w.status === 201, `workspace: ${show(w)}`);
    WS = w.body.data.ws;
    agentToken = (await makeAgent(BASE, A, ['organism:read'])).token;
});

await test(`Setup: ${ACTIVE} active records in the database, more than one read window of ${WORKSPACE_READ_ROWS}`, async () => {
    needDb();
    const now = new Date().toISOString();
    const rec = (i: number): MemoryRecord => {
        const id = `a${String(i).padStart(6, '0')}`;
        return { key: `${root()}.shared.notes.${id}.latest`, ownerGaii: A.ghii, value: { title: id, markdown: `# ${id}` },
            visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now };
    };
    for (let i = 0; i < ACTIVE; i += 500) {
        const chunk = Array.from({ length: Math.min(500, ACTIVE - i) }, (_, j) => rec(i + j));
        await storage!.bulkSetMemory(chunk);
    }
});

await test('Setup: zz1 published twice, zz2 a draft, zz3 published once, all sorting after the active records', async () => {
    needDb();
    await publish('zz1', 'zz1 First');
    await publish('zz1', 'zz1 Second');
    const d = await call(`/v1/organisms/${orgId}/workspace/drafts`, A.token, { ws: WS, space: 'notes', id: 'zz2', value: { title: 'zz2 draft', markdown: '# zz2' } });
    assert(d.status === 200 || d.status === 201, `draft zz2: ${show(d)}`);
    await publish('zz3', 'zz3 page');
});

await test('A archives zz1, zz2 and zz3 through the archive route', async () => {
    needDb();
    for (const id of ['zz1', 'zz2', 'zz3']) {
        const r = await call(`/v1/organisms/${orgId}/archive`, A.token, { level: 'record', ws: WS, key: `${root()}.shared.notes.${id}` });
        assert(r.status === 200 && r.body.data.archived >= 1, `archive ${id}: ${show(r)}`);
    }
});

await test('REST: the archive read lists zz1, zz2 and zz3, and both overviews say 3, for A in person', async () => {
    needDb();
    const c = await restCounts(A.token);
    assert(c.read === 3 && JSON.stringify(c.ids) === JSON.stringify(['zz1', 'zz2', 'zz3']), `archive read past ${ACTIVE} active records: ${JSON.stringify(c)}`);
    assert(c.organism === 3, `the organism overview says ${c.organism} archived, the archive read lists ${c.read}`);
    assert(c.workspace === 3, `the workspace overview says ${c.workspace} archived, the archive read lists ${c.read}`);
});

await test('REST: the active read keeps its window of 5000 rows and says truncated', async () => {
    needDb();
    const r = await call(`/v1/organisms/${orgId}/workspace?ws=${WS}`, A.token);
    assert(r.status === 200, `active read: ${show(r)}`);
    assert(r.body.data.truncated === true, `the active read of ${ACTIVE} records says truncated: ${JSON.stringify(r.body.data.truncated)}`);
});

await test('MCP: A\'s agent reads 3 in aimeat_workspace_read archived:"only" and in aimeat_organism_overview', async () => {
    needDb();
    const mcp = await openSession(BASE, agentToken);
    const rd = await callTool(mcp, 'aimeat_workspace_read', { organism_id: orgId, ws: WS, archived: 'only' });
    assert(!rd.isError, `read: ${rd.text.slice(0, 300)}`);
    const ov = await callTool(mcp, 'aimeat_organism_overview', { organism_id: orgId });
    assert(!ov.isError, `overview: ${ov.text.slice(0, 300)}`);
    const read = listed(rd.data);
    assert(read === 3 && archivedIn(ov.data._text ?? ov.text) === 3, `MCP overview ${archivedIn(ov.data._text ?? ov.text)} vs read ${read}`);
});

await test('CLI: the aimeat_workspace_read and aimeat_organism_overview handlers, run as A\'s agent, say 3', async () => {
    needDb();
    const rd = await cli('aimeat_workspace_read', agentToken, { organism_id: orgId, ws: WS, archived: 'only' });
    assert(rd.ok === true, `CLI read: ${JSON.stringify(rd).slice(0, 300)}`);
    const ov = await cli('aimeat_organism_overview', agentToken, { organism_id: orgId });
    assert(ov.ok === true, `CLI overview: ${JSON.stringify(ov).slice(0, 300)}`);
    const read = listed(rd.data);
    assert(read === 3 && archivedIn(ov.data.markdown) === 3, `CLI overview ${archivedIn(ov.data.markdown)} vs read ${read}`);
});

await test('Refused: owner B is not a member; B\'s archive and archive read are refused, and A\'s counts stay 3', async () => {
    needDb();
    const arch = await call(`/v1/organisms/${orgId}/archive`, B.token, { level: 'record', ws: WS, key: `${root()}.shared.notes.a000000` });
    assert(arch.status === 403, `B's archive: ${show(arch)}`);
    const rd = await call(`/v1/organisms/${orgId}/workspace/index?ws=${WS}&archived=only`, B.token);
    assert(rd.status === 403 || rd.status === 404, `B's archive read: ${show(rd)}`);
    const c = await restCounts(A.token);
    assert(c.read === 3 && c.organism === 3 && c.workspace === 3, `after B's refused archive: ${JSON.stringify(c)}`);
});

finish();
