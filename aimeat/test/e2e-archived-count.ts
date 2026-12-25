/**
 * @file test/e2e-archived-count.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The archived count an organism and a workspace overview show agrees with what the
 *   archive read lists (wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin, item 2). An
 *   overview said "412 archived" where aimeat_workspace_read with archived:'only' listed 80 records:
 *   the overview counted archived storage rows (each `.version.N` history row, a draft beside its
 *   published copy), the read lists records.
 *     Owner A has a workspace with two document spaces; n1 is published three times, n2 is a draft,
 *     p1 is published once, n3 stays active. A archives n1, n2 and p1 (seven storage rows, three
 *     records). The organism overview, the workspace overview and the archive read then say 3, read
 *     as A in person (REST), as A's agent over the node MCP, and through the CLI handlers. A refused
 *     archive by owner B (not a member) changes neither; B's reads are refused. Unarchiving n2 makes
 *     both say 2.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=archived-count
 * @version-history
 *   2026-12-25 — Owner B meets the private organism as a missing one, 404 (consumer accounts phase 1, row 7).
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE, test, assert, expectHiddenFromOther, json, finish } from './helpers/harness.js';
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

console.log('\n=== AIMEAT archived count E2E ===\n');
let A = { name: '', token: '' }, B = { name: '', token: '' };
let orgId = '', WS = '', agentToken = '';
const root = () => `organism.${orgId}.w.${WS}`;

/** "N archived" on the workspace's line of an overview's Markdown; 0 when the line names none. */
function archivedIn(markdown: string): number {
    const line = markdown.split('\n').find(l => / records · \d+ documents/.test(l) && /last activity/.test(l)) ?? '';
    const m = / · (\d+) archived · last activity/.exec(line);
    return m ? Number(m[1]) : 0;
}
/** The entries an archive read lists, per space and in all, from its `counts`. */
function listed(data: Body): { total: number; counts: Record<string, number> } {
    const counts = (data.counts ?? {}) as Record<string, number>;
    return { total: Object.values(counts).reduce((a, b) => a + b, 0), counts };
}
async function publish(space: string, namespace: string, id: string, title: string): Promise<void> {
    const d = await call(`/v1/organisms/${orgId}/workspace/drafts`, A.token, { ws: WS, space, id, value: { title, markdown: `# ${title}` } });
    assert(d.status === 200 || d.status === 201, `draft ${id}: ${show(d)}`);
    const p = await call(`/v1/organisms/${orgId}/publish`, A.token, { ws: WS, namespace, id });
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
    return { organism: archivedIn(ov.body.data.markdown), workspace: archivedIn(wov.body.data.markdown), read: listed(rd.body.data).total, ids };
}

await test('Setup: A\'s organism and workspace with two document spaces, A\'s agent, owner B outside it', async () => {
    const a = await registerOwner(BASE, `arc${stamp}`);
    const b = await registerOwner(BASE, `arb${stamp}`);
    A = { name: a.name, token: a.token }; B = { name: b.name, token: b.token };
    const o = await call('/v1/organisms', A.token, { name: `Archive count ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism: ${show(o)}`);
    orgId = o.body.data.organism.id;
    const w = await call(`/v1/organisms/${orgId}/workspaces`, A.token, { name: 'Development', manifest: { objectTypes: [
        { name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', kind: 'document', writeRole: 'member', versioned: true },
        { name: 'pages', schemaRef: 'schema:pages@1', namespace: 'shared.pages', kind: 'document', writeRole: 'member', versioned: true },
    ] } });
    assert(w.status === 201, `workspace: ${show(w)}`);
    WS = w.body.data.ws;
    agentToken = (await makeAgent(BASE, A, ['organism:read'])).token;
});

await test('Setup: n1 published three times, n2 a draft, p1 and n3 published once', async () => {
    for (const t of ['First', 'Second', 'Third']) await publish('notes', 'shared.notes', 'n1', `n1 ${t}`);
    const d = await call(`/v1/organisms/${orgId}/workspace/drafts`, A.token, { ws: WS, space: 'notes', id: 'n2', value: { title: 'n2 draft', markdown: '# n2' } });
    assert(d.status === 200 || d.status === 201, `draft n2: ${show(d)}`);
    await publish('pages', 'shared.pages', 'p1', 'p1 page');
    await publish('notes', 'shared.notes', 'n3', 'n3 stays');
});

await test('A archives n1, n2 and p1: more rows than records are archived', async () => {
    let rows = 0;
    for (const key of [`${root()}.shared.notes.n1`, `${root()}.shared.notes.n2`, `${root()}.shared.pages.p1`]) {
        const r = await call(`/v1/organisms/${orgId}/archive`, A.token, { level: 'record', ws: WS, key });
        assert(r.status === 200 && r.body.data.archived >= 1, `archive ${key}: ${show(r)}`);
        rows += r.body.data.archived as number;
    }
    // n1: its published copy and three version rows; the count the overview showed before was these rows.
    assert(rows > 3, `the archive flagged ${rows} rows; the test needs history rows to tell rows from records`);
});

await test('REST: the organism overview, the workspace overview and the archive read all say 3 for A in person', async () => {
    const c = await restCounts(A.token);
    assert(c.read === 3 && JSON.stringify(c.ids) === JSON.stringify(['n1', 'n2', 'p1']), `archive read: ${JSON.stringify(c)}`);
    assert(c.organism === c.read, `the organism overview says ${c.organism} archived, the archive read lists ${c.read}`);
    assert(c.workspace === c.read, `the workspace overview says ${c.workspace} archived, the archive read lists ${c.read}`);
});

await test('MCP: A\'s agent reads the same number in aimeat_organism_overview and aimeat_workspace_read archived:"only"', async () => {
    const mcp = await openSession(BASE, agentToken);
    const ov = await callTool(mcp, 'aimeat_organism_overview', { organism_id: orgId });
    assert(!ov.isError, `overview: ${ov.text.slice(0, 300)}`);
    const rd = await callTool(mcp, 'aimeat_workspace_read', { organism_id: orgId, ws: WS, archived: 'only' });
    assert(!rd.isError, `read: ${rd.text.slice(0, 300)}`);
    const read = listed(rd.data).total;
    assert(read === 3 && archivedIn(ov.data._text ?? ov.text) === read, `overview ${archivedIn(ov.data._text ?? ov.text)} vs read ${read}`);
});

await test('CLI: the aimeat_organism_overview and aimeat_workspace_read handlers, run as A\'s agent, agree', async () => {
    const ov = await cli('aimeat_organism_overview', agentToken, { organism_id: orgId });
    assert(ov.ok === true, `CLI overview: ${JSON.stringify(ov).slice(0, 300)}`);
    const rd = await cli('aimeat_workspace_read', agentToken, { organism_id: orgId, ws: WS, archived: 'only' });
    assert(rd.ok === true, `CLI read: ${JSON.stringify(rd).slice(0, 300)}`);
    const read = listed(rd.data).total;
    assert(read === 3 && archivedIn(ov.data.markdown) === read, `CLI overview ${archivedIn(ov.data.markdown)} vs read ${read}`);
});

await test('Refused: owner B is not a member; B\'s archive, overview and read are refused, and A\'s counts stay 3', async () => {
    const arch = await call(`/v1/organisms/${orgId}/archive`, B.token, { level: 'record', ws: WS, key: `${root()}.shared.notes.n3` });
    expectHiddenFromOther(arch, `B's archive: ${show(arch)}`);
    const ov = await call(`/v1/organisms/${orgId}/overview`, B.token);
    assert(ov.status === 403 || ov.status === 404, `B's overview: ${show(ov)}`);
    const rd = await call(`/v1/organisms/${orgId}/workspace/index?ws=${WS}&archived=only`, B.token);
    assert(rd.status === 403 || rd.status === 404, `B's archive read: ${show(rd)}`);
    const c = await restCounts(A.token);
    assert(c.read === 3 && c.organism === 3 && c.workspace === 3, `after B's refused archive: ${JSON.stringify(c)}`);
});

await test('Unarchive n2: the overviews and the archive read both say 2', async () => {
    const r = await call(`/v1/organisms/${orgId}/unarchive`, A.token, { level: 'record', ws: WS, key: `${root()}.shared.notes.n2` });
    assert(r.status === 200, `unarchive n2: ${show(r)}`);
    const c = await restCounts(A.token);
    assert(c.read === 2 && JSON.stringify(c.ids) === JSON.stringify(['n1', 'p1']) && c.organism === 2 && c.workspace === 2, `after the unarchive: ${JSON.stringify(c)}`);
});

finish();
