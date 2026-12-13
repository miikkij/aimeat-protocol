/**
 * @file test/e2e-chat-library-calls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A chat over MCP reads a library's guide with aimeat_invoke and gets every call with its
 *   arguments, and a guess at the library's file or a /v1/libs path is answered with the capability that
 *   returns the guide.
 *
 *   WHY. A chat setting up an organisation place read the aimeat-organism guide and found writeDraft,
 *   publish, revertToDraft, deleteObject, saveReadme and search named with no arguments, then asked
 *   aimeat_invoke for GET /v1/libs/<name> and got NO_SUCH_CAPABILITY with nothing that led to the guide.
 *   Cases:
 *     1. route:GET /v1/library-packs/{id} through aimeat_invoke answers the organism guide with
 *        writeDraft's arguments and answer, publish's answer, and the changelog;
 *     2. the data and storage guides give their calls' arguments too;
 *     3. a guess at the served file (route:GET /v1/libs/aimeat-organism.js) is refused with the guide's
 *        capability and the input that runs it, and running that input answers the guide;
 *     4. a guess at a /v1/libs route with no library named gets the same capability, a placeholder id
 *        and the list capability;
 *     5. a near miss that has nothing to do with a library keeps the general answer.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=chat-library-calls
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const GUIDE = 'route:GET /v1/library-packs/{id}';
const LIST = 'route:GET /v1/library-packs';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

const alice = await registerOwner(BASE, `liba${Date.now().toString(36)}`);
const agent = await makeAgent(BASE, alice, ['memory:read', 'organism:read']);
const chat: McpSession = await openSession(BASE, agent.token, 'chat-library-calls');

/** One library's guide through aimeat_invoke, as the chat runs it. */
async function guide(id: string): Promise<{ ai_doc: string; changelog: Array<{ version: string }> }> {
    const r = await callTool(chat, 'aimeat_invoke', { capability: GUIDE, input: { path: { id } } });
    assert(!r.isError, `invoke ${GUIDE} for ${id}: ${r.text.slice(0, 300)}`);
    const pack = r.data?.result?.pack;
    assert(pack && typeof pack.ai_doc === 'string', `no pack.ai_doc for ${id}: ${r.text.slice(0, 300)}`);
    return pack;
}

await test('1. the organism guide through aimeat_invoke gives writeDraft its arguments and answer, and the changelog', async () => {
    const pack = await guide('aimeat-organism');
    for (const call of [
        'writeDraft(orgId, wsId, namespace, id, value, { embedId?',
        'publish(orgId, wsId, namespace, id) makes that draft the published version → { published: true, namespace, id, version }',
        'revertToDraft(orgId, wsId, namespace, id)',
        'deleteObject(orgId, wsId, namespace, id)',
        'saveReadme(orgId, wsId, readme)',
        'search(orgId, q)',
        'createWorkspace(orgId, name, manifest, schemas?, readme?)',
    ]) assert(pack.ai_doc.includes(call), `the guide does not give "${call}"`);
    assert(Array.isArray(pack.changelog) && pack.changelog.some(c => c.version === '1.7.0'), `changelog: ${JSON.stringify(pack.changelog).slice(0, 200)}`);
});

await test('2. the data and storage guides give their calls\' arguments', async () => {
    const data = await guide('aimeat-data');
    for (const call of ['getEntry(key, { agent?, ownerScope? })', 'search(query, { visibility?', 'delete(key, { ownerScope? })'])
        assert(data.ai_doc.includes(call), `aimeat-data does not give "${call}"`);
    const storage = await guide('aimeat-storage');
    for (const call of ['download(key) → a Blob', 'metadata(key) → { contentType', 'enableDropZone(selectorOrElement, {'])
        assert(storage.ai_doc.includes(call), `aimeat-storage does not give "${call}"`);
});

await test('3. a guess at the library file names the guide capability with its input, and that input runs', async () => {
    const r = await callTool(chat, 'aimeat_invoke', { capability: 'route:GET /v1/libs/aimeat-organism.js', input: {} });
    assert(r.isError && r.data?.code === 'NO_SUCH_CAPABILITY', `expected NO_SUCH_CAPABILITY: ${r.text.slice(0, 300)}`);
    assert(String(r.data.message).includes(GUIDE), `the message does not name ${GUIDE}: ${r.data.message}`);
    assert(r.data.details?.did_you_mean?.[0] === GUIDE, `did_you_mean: ${JSON.stringify(r.data.details?.did_you_mean)}`);
    const run = r.data.details?.run;
    assert(run?.capability === GUIDE && run?.input?.path?.id === 'aimeat-organism', `run: ${JSON.stringify(run)}`);
    const again = await callTool(chat, 'aimeat_invoke', run);
    assert(!again.isError && String(again.data?.result?.pack?.ai_doc ?? '').includes('writeDraft(orgId, wsId, namespace, id, value'),
        `running the named input: ${again.text.slice(0, 300)}`);
});

await test('4. a /v1/libs guess with no library named gets the guide and the list capability', async () => {
    const r = await callTool(chat, 'aimeat_invoke', { capability: 'route:GET /v1/libs/{name}', input: { path: { name: 'x' } } });
    assert(r.isError && r.data?.code === 'NO_SUCH_CAPABILITY', `expected NO_SUCH_CAPABILITY: ${r.text.slice(0, 300)}`);
    assert(JSON.stringify(r.data.details?.did_you_mean) === JSON.stringify([GUIDE, LIST]), `did_you_mean: ${JSON.stringify(r.data.details?.did_you_mean)}`);
    assert(r.data.details?.run?.input?.path?.id === '<library id>', `run: ${JSON.stringify(r.data.details?.run)}`);
    const list = await callTool(chat, 'aimeat_invoke', { capability: LIST, input: {} });
    const ids = (list.data?.result?.packs ?? []).map((p: { id: string }) => p.id);
    assert(!list.isError && ids.includes('aimeat-organism'), `the list capability: ${list.text.slice(0, 300)}`);
});

await test('5. a near miss with no library in it keeps the general answer', async () => {
    const r = await callTool(chat, 'aimeat_invoke', { capability: 'aimeat_memory_wrte', input: {} });
    assert(r.isError && r.data?.code === 'NO_SUCH_CAPABILITY', `expected NO_SUCH_CAPABILITY: ${r.text.slice(0, 300)}`);
    assert(!String(r.data.message).includes('library'), `a memory near miss was answered about libraries: ${r.data.message}`);
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
if (failed > 0) process.exit(1);
