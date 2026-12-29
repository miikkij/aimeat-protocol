/**
 * @file test/e2e-mcp-skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP Skills extension (io.modelcontextprotocol/skills, SEP-2640) on the 2026-07-28
 *   code path (mcp/skills-extension.ts, services/skill/mcp-entries.ts).
 *
 *   HAPPY PATH: server/discover advertises the extension; skills/list names alice's own skill at
 *   skill://user/<alice>/<name>/SKILL.md with its frontmatter, every file with a SHA-256 digest and
 *   size that match the bytes resources/read returns, a private cache hint, and the node library's
 *   entry points; a skill the owner linked to the agent comes first; skills/get answers the same
 *   entry; a republish changes the digest at once (the entry cache is keyed by version); at the size
 *   of production (more than 100 listed skills) the listing comes in pages of 100 with a cursor, and
 *   the pages together hold every skill once; a skill with `mcp_list: "false"` is served and not
 *   listed until it is linked; the usage report `skill` counts the loads of each surface.
 *   FAILURE MODES: another owner's agent finds alice's private skill neither in its listing nor at
 *   its address (skills/get -32602, resources/read refused); an agent without memory:read lists
 *   nothing but still reads a node skill at its address, as GET /v1/skills and /v1/skills/:name
 *   decide; a malformed address is refused; a 2025-era session is not offered the extension.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-mcp-skills
 * @version-history
 *   v1.1.0 — 2026-12-30 — The mark that keeps a skill off the list, and the usage report `skill`.
 *   v1.0.0 — 2026-11-29 — Initial (wish-skills-over-mcp-noden-skillit-mcp-n-skills-laajennuksena).
 */
import { createHash } from 'node:crypto';
import { BASE, test, assert, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, mcpRpc, type McpAgent } from './helpers/mcp-session.js';

const MODERN = '2026-07-28';
const SKILLS = 'io.modelcontextprotocol/skills';

const sha = (text: string) => `sha256:${createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')}`;

/** One JSON-RPC answer; `isError` when the request was refused (a JSON-RPC error, no result). */
interface Answer { status: number; body: any; chars: number; isError: boolean }

let rpcId = 0;
/** One modern POST with the per-request envelope. */
async function modern(token: string, method: string, params: Record<string, unknown> = {}): Promise<Answer> {
    // resources/read names its uri in Mcp-Name, as tools/call names its tool; without it the handler
    // refuses the request before any access rule runs.
    const name = method === 'resources/read' && typeof params.uri === 'string' ? params.uri : undefined;
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${token}`,
            'MCP-Protocol-Version': MODERN,
            'Mcp-Method': method,
            ...(name ? { 'Mcp-Name': name } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params: { ...params, _meta: {
            'io.modelcontextprotocol/protocolVersion': MODERN,
            'io.modelcontextprotocol/clientCapabilities': {},
            'io.modelcontextprotocol/clientInfo': { name: 'e2e-mcp-skills', version: '1.0.0' },
        } } }),
    });
    const text = await res.text();
    const dataLine = text.split('\n').find(l => l.startsWith('data:'));
    let body: any;
    try { body = JSON.parse(dataLine ? dataLine.slice(5) : text); } catch { body = { _raw: text.slice(0, 300) }; }
    return { status: res.status, body, chars: text.length, isError: !!body?.error && body?.result === undefined };
}

/** Every page of skills/list, following nextCursor. */
async function listAll(token: string): Promise<{ skills: any[]; pages: Answer[] }> {
    const skills: any[] = [];
    const pages: Answer[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
        const page = await modern(token, 'skills/list', cursor ? { cursor } : {});
        assert(page.body?.result, `skills/list: ${JSON.stringify(page.body).slice(0, 300)}`);
        pages.push(page);
        skills.push(...page.body.result.skills);
        cursor = page.body.result.nextCursor;
        if (!cursor) return { skills, pages };
    }
    throw new Error('skills/list did not end in 20 pages');
}

async function publish(ownerToken: string, name: string, description: string, files: Record<string, string> = {}, frontmatter = ''): Promise<void> {
    const md = `---\nname: ${name}\ndescription: ${description}\n${frontmatter}---\n\n# ${name}\n\nSteps for the e2e-mcp-skills suite.\n`;
    for (let attempt = 0; ; attempt++) {
        const res = await fetch(`${BASE}/v1/skills`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ skill_md: md, files }),
        });
        if (res.status === 429 && attempt < 6) { await new Promise(r => setTimeout(r, 1500)); continue; }
        assert(res.status === 201, `publish ${name}: ${res.status} ${(await res.text()).slice(0, 200)}`);
        return;
    }
}

console.log('\n=== MCP Skills extension (2026-07-28) E2E ===\n');

const run = Date.now().toString(36);
const ALPHA = `e2e${run}alpha`;
const BETA = `e2e${run}beta`;
const GUIDE = '# Guide\n\nThe first version of the guide.\n';
let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let agent: McpAgent;
let bobAgent: McpAgent;
let noReadAgent: McpAgent;
let alphaUri = '';
let guideUri = '';
let nodeUri = '';

await test('Setup: alice publishes two private skills and links one to her agent; bob has an agent', async () => {
    alice = await registerOwner(BASE, `mcpsk${run}a`);
    bob = await registerOwner(BASE, `mcpsk${run}b`);
    agent = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
    noReadAgent = await makeAgent(BASE, alice, ['memory:write']);
    bobAgent = await makeAgent(BASE, bob, ['memory:read', 'memory:write']);
    await publish(alice.token, ALPHA, 'Use when the e2e suite asks for alpha. Reads the guide.', { 'references/guide.md': GUIDE });
    await publish(alice.token, BETA, 'Use when the e2e suite asks for beta.');
    const link = await fetch(`${BASE}/v1/agents/${agent.name}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
        body: JSON.stringify({ ref: `user:${alice.name}/${BETA}` }),
    });
    assert(link.status === 200, `link beta: ${link.status} ${(await link.text()).slice(0, 200)}`);
    alphaUri = `skill://user/${alice.name}/${ALPHA}/SKILL.md`;
    guideUri = `skill://user/${alice.name}/${ALPHA}/references/guide.md`;
});

await test('server/discover advertises the Skills extension', async () => {
    const r = await modern(agent.token, 'server/discover');
    assert(r.status === 200, `discover ${r.status}`);
    assert(r.body.result?.capabilities?.extensions?.[SKILLS] !== undefined, `extensions: ${JSON.stringify(r.body.result?.capabilities?.extensions)}`);
});

await test('skills/list names alice\'s skill with its frontmatter, digests, and a private cache hint', async () => {
    const r = await modern(agent.token, 'skills/list');
    const result = r.body?.result;
    assert(result, `skills/list: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert(result.ttlMs === 60_000 && result.cacheScope === 'private', `cache hint ${result.ttlMs} ${result.cacheScope}`);
    const alpha = result.skills.find((s: any) => s.uri === alphaUri);
    assert(alpha, `alpha not listed; uris: ${result.skills.slice(0, 5).map((s: any) => s.uri).join(', ')}`);
    assert(alpha.frontmatter?.name === ALPHA && alpha.frontmatter.description.startsWith('Use when the e2e suite asks for alpha'), `frontmatter ${JSON.stringify(alpha.frontmatter)}`);
    const guide = alpha.resources.find((f: any) => f.uri === guideUri);
    assert(guide && guide.digest === sha(GUIDE) && guide.size === Buffer.byteLength(GUIDE), `guide entry ${JSON.stringify(guide)}`);
    assert(alpha.resources.some((f: any) => f.uri === alphaUri && /^sha256:[0-9a-f]{64}$/.test(f.digest)), 'SKILL.md is in its own resources');
    const node = result.skills.find((s: any) => s.uri.startsWith('skill://node/'));
    assert(node, 'no node library skill listed');
    nodeUri = node.uri;
});

await test('the skill the owner linked to this agent comes first', async () => {
    const r = await modern(agent.token, 'skills/list');
    assert(r.body?.result?.skills?.[0]?.uri === `skill://user/${alice.name}/${BETA}/SKILL.md`, `first: ${r.body?.result?.skills?.[0]?.uri}`);
});

await test('skills/get answers the same entry, and resources/read the bytes its digests name', async () => {
    const g = await modern(agent.token, 'skills/get', { uri: alphaUri });
    assert(g.body?.result?.skill?.uri === alphaUri, `skills/get: ${JSON.stringify(g.body).slice(0, 300)}`);
    const read = await modern(agent.token, 'resources/read', { uri: guideUri });
    const content = read.body?.result?.contents?.[0];
    assert(content?.text === GUIDE, `guide text: ${JSON.stringify(read.body).slice(0, 300)}`);
    assert(content.mimeType === 'text/markdown', `mimeType ${content.mimeType}`);
    const md = await modern(agent.token, 'resources/read', { uri: alphaUri });
    const mdText = md.body?.result?.contents?.[0]?.text ?? '';
    assert(mdText.includes(`name: ${ALPHA}`), `SKILL.md: ${mdText.slice(0, 200)}`);
    const mdEntry = g.body.result.skill.resources.find((f: any) => f.uri === alphaUri);
    assert(mdEntry.digest === sha(mdText), 'the SKILL.md digest matches the bytes read');
});

await test('a republish changes the listed digest at once', async () => {
    const next = '# Guide\n\nThe second version of the guide.\n';
    await publish(alice.token, ALPHA, 'Use when the e2e suite asks for alpha. Reads the guide.', { 'references/guide.md': next });
    const g = await modern(agent.token, 'skills/get', { uri: alphaUri });
    const guide = g.body?.result?.skill?.resources?.find((f: any) => f.uri === guideUri);
    assert(guide?.digest === sha(next), `digest after republish ${guide?.digest}`);
});

await test('FAILURE: another owner\'s agent finds alice\'s private skill neither listed nor at its address', async () => {
    const { skills } = await listAll(bobAgent.token);
    assert(!skills.some((s: any) => s.uri.includes(`/user/${alice.name}/`)), 'bob\'s agent lists alice\'s skill');
    const g = await modern(bobAgent.token, 'skills/get', { uri: alphaUri });
    assert(g.isError && g.body.error.code === -32602, `skills/get: ${JSON.stringify(g.body).slice(0, 300)}`);
    const read = await modern(bobAgent.token, 'resources/read', { uri: guideUri });
    // The refusal is the access rule's (resource not found), not a header refusal (-32020).
    assert(read.isError && read.body.error.code !== -32020, `resources/read: ${JSON.stringify(read.body).slice(0, 300)}`);
    assert(!JSON.stringify(read.body).includes('version of the guide'), 'the guide text reached bob\'s agent');
});

await test('FAILURE: without memory:read the listing is empty, and a node skill is still read at its address', async () => {
    const r = await modern(noReadAgent.token, 'skills/list');
    assert(Array.isArray(r.body?.result?.skills) && r.body.result.skills.length === 0, `listing: ${JSON.stringify(r.body).slice(0, 300)}`);
    const g = await modern(noReadAgent.token, 'skills/get', { uri: nodeUri });
    assert(g.body?.result?.skill?.uri === nodeUri, `node skill: ${JSON.stringify(g.body).slice(0, 300)}`);
});

await test('a skill that asks to stay off the list is not listed, is served, and is listed once linked', async () => {
    const quiet = `e2e${run}quiet`;
    await publish(alice.token, quiet, 'Use when the e2e suite asks for quiet.', {}, 'metadata:\n  mcp_list: "false"\n');
    const uri = `skill://user/${alice.name}/${quiet}/SKILL.md`;
    const listed = async () => (await listAll(agent.token)).skills.map((s: any) => s.uri);
    const before = await listed();
    assert(before.includes(alphaUri) && !before.includes(uri), 'the quiet skill is on the list');
    assert(!before.includes('skill://node/aimeat-decide/SKILL.md'), 'a node skill with the mark is on the list');
    const read = await modern(agent.token, 'resources/read', { uri });
    assert(read.body?.result?.contents?.[0]?.text?.includes(`name: ${quiet}`), `served: ${JSON.stringify(read.body).slice(0, 200)}`);
    const link = await fetch(`${BASE}/v1/agents/${agent.name}/skills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
        body: JSON.stringify({ ref: `user:${alice.name}/${quiet}` }),
    });
    assert(link.status === 200, `link quiet: ${link.status}`);
    assert((await listed()).includes(uri), 'a linked skill is not on the list');
});

await test('the usage report names each skill the agents loaded, on every surface, and no list, file or page', async () => {
    const counted = `e2e${run}counted`;
    const onPage = `e2e${run}page`;
    await publish(alice.token, counted, 'Use when the e2e suite counts loads.', { 'references/guide.md': GUIDE });
    await publish(alice.token, onPage, 'Use when the e2e suite opens a page.');
    const uri = `skill://user/${alice.name}/${counted}/SKILL.md`;
    // No load: the listing, one entry, a reference file, a manifest, a person's own session.
    await modern(agent.token, 'skills/list');
    await modern(agent.token, 'skills/get', { uri });
    const file = await modern(agent.token, 'resources/read', { uri: uri.replace('SKILL.md', 'references/guide.md') });
    assert(file.body?.result?.contents?.[0]?.text === GUIDE, 'the reference file is read');
    const rest = (token: string, name: string, q: string) => fetch(`${BASE}/v1/skills/${name}?scope=user&owner=${alice.name}${q}`, { headers: { Authorization: `Bearer ${token}` } });
    assert((await rest(agent.token, counted, '&manifest_only=true')).status === 200, 'the manifest is read');
    assert((await rest(alice.token, onPage, '')).status === 200, 'the owner reads the skill');
    // Three loads: at the address, with the tool, and over REST, which the connector's tool calls.
    assert((await modern(agent.token, 'resources/read', { uri })).body?.result, 'the skill is read at its address');
    const session = await openSession(BASE, agent.token, 'e2e-mcp-skills-usage');
    const got = await mcpRpc(session, 'tools/call', { name: 'aimeat_skill_get', arguments: { ref: `user:${alice.name}/${counted}` } });
    assert(got?.result && !got.result.isError, `aimeat_skill_get: ${JSON.stringify(got).slice(0, 200)}`);
    assert((await rest(agent.token, counted, '')).status === 200, 'the skill is read over REST');

    const report = async (token: string): Promise<any[]> => {
        const res = await fetch(`${BASE}/v1/usage/summary?report=skill&series=false`, { headers: { Authorization: `Bearer ${token}` } });
        const body: any = await res.json();
        assert(res.status === 200, `report: ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
        return body.data.groups;
    };
    const of = (rows: any[], name: string) => rows.find(r => JSON.stringify(r).includes(`skill:${alice.name}/${name}"`));
    const rows = await report(alice.token);
    const row = of(rows, counted);
    assert(row?.calls === 3, `loads of the counted skill: ${JSON.stringify(row)}`);
    assert(row.last_bucket === new Date().toISOString().slice(0, 10), `last_bucket ${row.last_bucket}`);
    assert(!of(rows, onPage), 'a skill the person opened is counted');
    assert(!JSON.stringify(rows).includes('aimeat_skill_get'), 'a tool is in the skill report');
    assert(!JSON.stringify(await report(bob.token)).includes(alice.name), 'bob\'s report names alice\'s skill');
});

await test('FAILURE: a malformed or traversing address is refused', async () => {
    for (const uri of [`skill://user/${alice.name}/${ALPHA}/../${BETA}/SKILL.md`, 'skill://nowhere/x/SKILL.md', `skill://user/${alice.name}/SKILL.md`]) {
        const g = await modern(agent.token, 'skills/get', { uri });
        assert(g.isError, `${uri}: ${JSON.stringify(g.body).slice(0, 200)}`);
    }
});

await test('FAILURE: a 2025-era session is not offered the extension', async () => {
    const session = await openSession(BASE, agent.token, 'e2e-mcp-skills-legacy');
    const init = await mcpRpc({ ...session, sessionId: undefined }, 'initialize', {
        protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e-mcp-skills-legacy', version: '1.0.0' },
    });
    assert(init?.result?.capabilities, `initialize: ${JSON.stringify(init).slice(0, 300)}`);
    assert(init.result.capabilities.extensions?.[SKILLS] === undefined, `legacy extensions: ${JSON.stringify(init.result.capabilities.extensions)}`);
});

await test('at production size the listing comes in pages of 100, each skill once', async () => {
    // aimeat.io listed 98 skills for one account on 2026-11-29; 110 more entry points make two pages.
    for (let i = 0; i < 110; i++) await publish(alice.token, `e2e${run}s${i}x`, `Use when the e2e suite asks for bulk skill ${i}.`);
    const { skills, pages } = await listAll(agent.token);
    assert(pages.length >= 2, `pages ${pages.length}`);
    assert(pages[0].body.result.skills.length === 100 && typeof pages[0].body.result.nextCursor === 'string', `first page ${pages[0].body.result.skills.length}`);
    const uris = skills.map((s: any) => s.uri);
    assert(new Set(uris).size === uris.length, 'a skill was listed twice');
    const bulk = uris.filter((u: string) => u.includes(`/e2e${run}s`));
    assert(bulk.length === 110, `bulk skills listed ${bulk.length}`);
    console.log(`     pages ${pages.length}, skills ${skills.length}, largest page ${Math.max(...pages.map(p => p.chars))} characters`);
});

finish();
