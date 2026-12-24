/**
 * @file e2e-classified-copies.ts
 * @description A copy of classified content, and what the public hash lookup says when several accounts
 *   state something about the same bytes, over REST and the MCP tool (security review portion 51:
 *   F-15a2b6b136, F-7f50abd347, F-e2e0461187). A file marked with its provenance keeps its label, so an
 *   agent that may not read the file cannot make a copy it may read; a memory copy whose place has a
 *   lower label a person set is refused with nothing copied, and works once the label is raised; and
 *   many statements by one account do not hide the first one by another.
 *   The finer cases are in test/unit/classification-copies.test.ts and
 *   storage-conformance-provenance-hash.test.ts.
 * @structure Setup: classification on, two people, an agent · Phase 1: the marked copy of a file ·
 *   Phase 2: a memory copy · Phase 3: the hash lookup
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=classified-copies
 * @version-history
 *   v1.1.0 — 2026-12-24 — A file an agent may not read is absent for a shared collection too (content reuse).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { takeOffAudienceCaps } from './helpers/classification-caps.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now().toString(36);
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
const call = (method: Method, path: string, token?: string, body?: unknown) => json(path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data).slice(0, 300)}`;

function chunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
}
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
const PAGE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from([0, 9, 9, 9, 255]))), chunk('IEND', Buffer.alloc(0))]);

async function run(): Promise<void> {
    console.log('\n=== Copies of classified content, and the hash lookup ===\n');
    const op = await registerOwner(BASE, `ccop${stamp}`);
    const alice = await registerOwner(BASE, `ccalice${stamp}`);
    const bob = await registerOwner(BASE, `ccbob${stamp}`);
    const on = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'classification.mode', value: 'all' }] });
    assert(on.status === 200, `classification on: ${show(on)}`);
    await takeOffAudienceCaps(BASE, op.token);
    const agent = await makeAgent(BASE, alice, ['*'], `ccbot${stamp}`);
    const session = await openSession(BASE, agent.token);

    const label = async (token: string, target: Record<string, string>, name: string) => {
        const r = await call('PUT', '/v1/classification/label', token, { ...target, label: name });
        assert(r.status === 200 && r.body.data.applied === true, `label ${JSON.stringify(target)}: ${show(r)}`);
    };
    const store = async (key: string) => {
        const r = await call('POST', '/v1/storage', agent.token, { key, data: PAGE.toString('base64'), mime_type: 'image/png', visibility: 'private' });
        assert(r.status === 201, `store ${key}: ${show(r)}`);
    };
    const fileStatus = async (token: string, key: string) => (await call('GET', `/v1/storage/${key}?mode=handle`, token)).status;

    console.log('Phase 1: a file marked with its provenance');
    const declared = await call('POST', '/v1/provenance', agent.token, {
        level: 'ai-generated', humanInvolvement: 'none', mediaKind: 'image', mediaType: 'image/png', content: PAGE.toString('base64'), generator: { model: 'some/model' },
    });
    assert(declared.status === 201, `declare: ${show(declared)}`);
    const record = declared.body.data.id as string;
    await test('1. the marked copy has the file\'s label, so the agent\'s limit covers both, on REST and MCP', async () => {
        await store('cc/one.png');
        await store('cc/two.png');
        for (const key of ['cc/one.png', 'cc/two.png']) await label(alice.token, { kind: 'file', key, owner: agent.gaii }, 'luottamuksellinen');
        const rest = await call('POST', '/v1/provenance/embed', agent.token, { storage_key: 'cc/one.png', provenance_ids: [record] });
        assert(rest.status === 200 && rest.body.data.storage_key === 'cc/one.marked.png', `embed: ${show(rest)}`);
        const tool = await callTool(session, 'aimeat_provenance_embed', { storage_key: 'cc/two.png', provenance_ids: [record] });
        assert(!tool.isError, `tool embed: ${tool.text.slice(0, 300)}`);
        assert(await fileStatus(agent.token, 'cc/one.marked.png') === 200, 'before the limit the agent reads its copy');
        const limit = await call('PATCH', `/v1/agents/${agent.name}/clearance`, alice.token, { clearance: 'sisainen' });
        assert(limit.status === 200, `clearance: ${show(limit)}`);
        for (const key of ['cc/one.png', 'cc/one.marked.png', 'cc/two.png', 'cc/two.marked.png']) {
            assert(await fileStatus(agent.token, key) === 404, `${key} is hidden from the agent now`);
        }
    });
    await test('2. a file the agent may not read is absent for embed too, and no copy is written', async () => {
        expectRefusal(await call('POST', '/v1/provenance/embed', agent.token, { storage_key: 'cc/one.png', provenance_ids: [record], output_key: 'cc/leak.png' }), 404, 'NOT_FOUND');
        const tool = await callTool(session, 'aimeat_provenance_embed', { storage_key: 'cc/one.png', provenance_ids: [record], output_key: 'cc/leak.png' });
        assert(tool.isError && /NOT_FOUND|not found/i.test(tool.text), `tool: ${tool.text.slice(0, 300)}`);
        assert(await fileStatus(agent.token, 'cc/leak.png') === 404, 'nothing was written');
    });
    await test('3. designed use: a file with no limit in its way is marked as before', async () => {
        await store('cc/plain.png');
        const r = await call('POST', '/v1/provenance/embed', agent.token, { storage_key: 'cc/plain.png', provenance_ids: [record] });
        assert(r.status === 200 && await fileStatus(agent.token, 'cc/plain.marked.png') === 200, `embed: ${show(r)}`);
    });
    await test('3b. a file the agent may not read is absent for a shared collection too, on REST and MCP, and nothing is shared', async () => {
        const works = [{ title: 'Page', file: 'cc/one.png' }];
        expectRefusal(await call('POST', '/v1/reuse/share', agent.token, { name: `leak-${stamp}`, license: 'CC0-1.0', visibility: 'private', works }), 404, 'FILE_NOT_FOUND');
        const tool = await callTool(session, 'aimeat_reuse', { action: 'share', name: `leak-${stamp}`, license: 'CC0-1.0', visibility: 'private', works });
        assert(tool.isError && tool.text.includes('FILE_NOT_FOUND'), `tool: ${tool.text.slice(0, 300)}`);
        assert((await call('GET', `/v1/datapackages/${alice.name}/leak-${stamp}`, alice.token)).status === 404, 'nothing was shared');
    });

    console.log('Phase 2: a memory copy');
    await test('4. a copy to a place with a lower label a person set is refused, nothing is copied, and it works once the label is raised', async () => {
        const key = `cc.plan.${stamp}`;
        const put = async (token: string, value: string, visibility: string) => {
            const r = await call('POST', '/v1/memory', token, { key, value, visibility });
            assert(r.status === 201, `write: ${show(r)}`);
        };
        await put(alice.token, 'the plan of alice', 'public');
        await label(alice.token, { kind: 'memory', key }, 'sisainen');
        await put(bob.token, 'the note of bob', 'private');
        await label(bob.token, { kind: 'memory', key }, 'julkinen');
        const copy = () => call('POST', '/v1/memory/copy', bob.token, { source_gaii: `${alice.name}@${NODE_ID}`, key });
        const bobs = async () => (await call('GET', `/v1/memory/${encodeURIComponent(key)}`, bob.token)).body.data;
        expectRefusal(await copy(), 403, 'CLASSIFIED');
        assert(JSON.stringify(await bobs()).includes('the note of bob'), 'bob\'s own record is unchanged');
        await label(bob.token, { kind: 'memory', key }, 'sisainen');
        const now = await copy();
        assert(now.status === 200, `copy: ${show(now)}`);
        assert(JSON.stringify(await bobs()).includes('the plan of alice'), 'the copy is there');
    });

    console.log('Phase 3: several statements about the same bytes');
    await test('5. the first statement stays in the public answer beside 22 of another account, and the answer counts them', async () => {
        const text = `A published text ${stamp}`;
        const state = async (token: string, key: string): Promise<string> => {
            const w = await call('POST', '/v1/memory', token, { key, value: text, visibility: 'public' });
            assert(w.status === 201, `publish ${key}: ${show(w)}`);
            const d = await call('POST', '/v1/provenance', token, { level: 'ai-generated', humanInvolvement: 'none', content: text, attachToMemoryKey: key, generator: { model: 'some/model' } });
            assert(d.status === 201, `declare: ${show(d)}`);
            return d.body.data.id;
        };
        const first = await state(alice.token, `cc.text.${stamp}`);
        for (let i = 0; i < 22; i++) await state(bob.token, `cc.same.${stamp}.${i}`);
        const r = await call('GET', `/v1/provenance/by-hash/${createHash('sha256').update(text).digest('hex')}`);
        assert(r.status === 200, `by-hash: ${show(r)}`);
        assert(r.body.data.records[0]?.id === first, `alice's statement is first: ${JSON.stringify(r.body.data.records.map((x: any) => x.id)).slice(0, 200)}`);
        assert(r.body.data.total === 23 && r.body.data.records.length < 10, `a few of each account of 23: ${r.body.data.records.length} of ${r.body.data.total}`);
    });
}

await run();
finish();
