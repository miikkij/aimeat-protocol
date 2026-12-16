/**
 * @file test/e2e-cli-routes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch handlers (the ones behind /local/call/<tool> and the connector MCP) of
 *   four tools answer what the node MCP tool of the same name answers, each through a route both
 *   surfaces share. Each claim runs the handler as itself against the test node, reads the result back
 *   as the reader who needs it, and refuses a second principal. Found by the CLI surface lane on
 *   2026-12-15 (wish-cli-surface-lane-the-mcp-suites-run-through-the-cli-handlers).
 *
 *     1. aimeat_ai_job_start stores the job under the account, as the node MCP tool does: the owner
 *        reads it and its answer, the agent reads and lists it, a sibling agent and another owner
 *        read nothing and stop nothing. A transcription reads the owner's audio.
 *    1c. A job an agent stored under its own identity (a REST start without owner_scope) stays
 *        readable to that agent and becomes readable to its owner; a sibling still reads nothing.
 *     2. aimeat_app_space_read by path answers the file's details and its text, as the node MCP tool
 *        does; another owner is refused.
 *     3. aimeat_knowledge_get answers the entries with their values, as the node MCP tool does;
 *        another owner's agent finds no package.
 *     4. aimeat_app_manage action seo with no field reads the app's search status, as the node MCP
 *        tool does, and changes nothing; another owner finds no app.
 *     5. aimeat_app_manage settings, aimeat_app_get, aimeat_app_list and aimeat_app_draft_publish name
 *        where the app is listed with `listing` and carry no `parked`; another owner changes nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=cli-routes
 * @version-history
 *   2026-12-16 — 5 and 5b: the app answers name the listing with `listing` alone.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — 3b, 4b: the two new routes refuse an agent of the owner without the word (403) and
 *     answer the rightful caller.
 *   2026-12-15 — Initial.
 */
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { startFakeAiProvider, transcriptionJson } from './helpers/fake-ai-provider.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { sameJson } from './helpers/same-json.js';

const STAMP = Date.now().toString(36).slice(-6);
const auth = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { 'Content-Type': 'application/json', ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const short = (v: unknown) => String(JSON.stringify(v)).slice(0, 400);

/** Run the CLI dispatch handler of `tool` as `token` against the test node. */
async function cli(tool: string, token: string, input: Record<string, unknown>): Promise<any> {
    const def = CONNECT_CLI_TOOLS.find(t => t.name === tool);
    assert(def !== undefined, `${tool} is not in the CLI dispatch table`);
    return def.handler({ client: new AimeatClient(BASE, token), config: { node_url: BASE, agent: 'e2e', owner: '' }, agentPath: 'e2e' }, input);
}

console.log('\n=== CLI handlers over shared routes E2E ===\n');

const owner = await registerOwner(BASE, `clro${STAMP}`);
const other = await registerOwner(BASE, `clrx${STAMP}`);
const stub = await startFakeAiProvider(0);

try {
    // ── 1. AI jobs ──
    const aimed = await json('/v1/memory', auth(owner.token, {
        method: 'POST',
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: stub.baseUrl, model: 'stub/cli-routes', sttModel: 'stub/cli-routes-stt', daily_budget_usd: 5 } }),
    }));
    assert(aimed.status === 201, `AI settings: ${aimed.status} ${short(aimed.body)}`);
    const starter = await makeAgent(BASE, owner, ['ai:use', 'memory:read', 'memory:write', 'memory:read-as-owner'], `clrst${STAMP}`);
    const sibling = await makeAgent(BASE, owner, ['ai:use', 'memory:read'], `clrsb${STAMP}`);
    const outsider = await makeAgent(BASE, other, ['ai:use', 'memory:read', 'memory:read-as-owner'], `clrou${STAMP}`);

    /** The job as the owner reads it over REST, once it is done or failed. */
    const ownerWaits = async (id: string): Promise<any> => {
        for (let i = 0; i < 150; i++) {
            const r = await json(`/v1/ai/jobs/${id}`, auth(owner.token));
            assert(r.status === 200, `the owner reads the job ${id}: ${r.status} ${short(r.body?.error)}`);
            if (r.body.data.state === 'done' || r.body.data.state === 'failed') return r.body.data;
            await sleep(100);
        }
        throw new Error(`job ${id} never finished`);
    };

    await test('1a. ai_job_start over the CLI: the job is the account\'s, the owner reads it and its answer, the agent reads and lists it', async () => {
        const key = `clr.job.${STAMP}`;
        const started = await cli('aimeat_ai_job_start', starter.token, { prompt: 'Say hello.', result_key: key });
        assert(started.ok === true && typeof started.data?.job_id === 'string', `start: ${short(started)}`);
        const id = started.data.job_id as string;
        const job = await ownerWaits(id);
        assert(job.owner === owner.ghii && job.created_by === starter.gaii, `stored under the account, started by the agent: owner ${job.owner}, created_by ${job.created_by}`);
        assert(job.state === 'done', `the job ends done: ${job.state} ${short(job.error)}`);
        const answer = await json(`/v1/memory/${encodeURIComponent(key)}`, auth(owner.token));
        assert(answer.status === 200 && answer.body.data.value === 'The stub provider answered.', `the owner reads the answer in their own memory: ${answer.status} ${short(answer.body?.data?.value)}`);
        const got = await cli('aimeat_ai_job_get', starter.token, { job_id: id });
        assert(got.ok === true && got.data.id === id && got.data.state === 'done', `the agent reads its job: ${short(got)}`);
        const listed = await cli('aimeat_ai_job_list', starter.token, { state: 'all' });
        assert(listed.ok === true && listed.data.jobs.some((j: any) => j.id === id), `the agent lists its job: ${short(listed)}`);
        // The node MCP tool reads the same job the same way.
        const s = await openSession(BASE, starter.token, 'clr-jobs');
        const viaMcp = await callTool(s, 'aimeat_ai_job_get', { job_id: id });
        assert(!viaMcp.isError && viaMcp.data.id === id && viaMcp.data.owner === owner.ghii, `the node MCP tool reads it: ${viaMcp.text.slice(0, 300)}`);
    });

    await test('1b. A sibling agent and another owner read nothing and stop nothing; the job keeps running', async () => {
        stub.reset();
        const key = `clr.held.${STAMP}`;
        const started = await cli('aimeat_ai_job_start', starter.token, { prompt: 'A long one.', result_key: key });
        assert(started.ok === true, `start: ${short(started)}`);
        const id = started.data.job_id as string;
        for (const [who, token] of [['the sibling', sibling.token], ['another owner\'s agent', outsider.token]] as const) {
            const got = await cli('aimeat_ai_job_get', token, { job_id: id });
            assert(got.ok === false && got.error?.code === 'NOT_FOUND', `${who} reads the job: ${short(got)}`);
            const stop = await cli('aimeat_ai_job_cancel', token, { job_id: id });
            assert(stop.ok === false && stop.error?.code === 'NOT_FOUND', `${who} stops the job: ${short(stop)}`);
            const listed = await cli('aimeat_ai_job_list', token, { state: 'all' });
            assert(listed.ok === true && !listed.data.jobs.some((j: any) => j.id === id), `${who} lists the job: ${short(listed)}`);
        }
        const job = await ownerWaits(id);
        assert(job.state === 'done', `the refused stops left the job running to done: ${job.state}`);
    });

    await test('1c. A transcription over the CLI reads the owner\'s audio and lands the transcript in the owner\'s memory', async () => {
        const audioKey = `clr-audio/${STAMP}.webm`;
        const audio = Buffer.from(`RIFF-cli-routes-${STAMP}`);
        const up = await json('/v1/storage', auth(owner.token, { method: 'POST', body: JSON.stringify({ key: audioKey, mime_type: 'audio/webm', visibility: 'private', data: audio.toString('base64') }) }));
        assert(up.status === 201, `upload: ${up.status} ${short(up.body?.error)}`);
        stub.queue('transcriptions', transcriptionJson({ text: 'The pier opens in May.', language: 'en', usage: { seconds: 3, cost: 0.0001 } }));
        const key = `clr.transcript.${STAMP}`;
        const started = await cli('aimeat_ai_job_start', starter.token, { op: 'transcribe', audio_key: audioKey, language: 'en', result_key: key });
        assert(started.ok === true, `start: ${short(started)}`);
        const job = await ownerWaits(started.data.job_id);
        assert(job.state === 'done', `the job ends done: ${job.state} ${short(job.error)}`);
        assert(stub.lastRequest('transcriptions')!.bytes.includes(audio), 'the provider got the owner\'s audio');
        const text = await json(`/v1/memory/${encodeURIComponent(key)}`, auth(owner.token));
        assert(text.status === 200 && text.body.data.value === 'The pier opens in May.', `the owner reads the transcript: ${text.status} ${short(text.body?.data?.value)}`);
    });

    await test('1d. A job an agent stored under its own identity (REST without owner_scope) stays the agent\'s, and its owner reads it too', async () => {
        const key = `clr.own.${STAMP}`;
        const r = await json('/v1/ai/jobs', auth(starter.token, { method: 'POST', body: JSON.stringify({ prompt: 'Say hello.', result_key: key }) }));
        assert(r.status === 202, `start: ${r.status} ${short(r.body?.error)}`);
        const id = r.body.data.job_id as string;
        const job = await ownerWaits(id);
        assert(job.owner === starter.gaii && job.state === 'done', `stored under the agent as before: ${job.owner} ${job.state}`);
        const mine = await json(`/v1/memory/${encodeURIComponent(key)}`, auth(starter.token));
        assert(mine.status === 200, `the answer is in the agent's own memory as before: ${mine.status}`);
        const agentReads = await cli('aimeat_ai_job_get', starter.token, { job_id: id });
        assert(agentReads.ok === true && agentReads.data.id === id, `the agent reads it: ${short(agentReads)}`);
        const ownerList = await json('/v1/ai/jobs?state=all', auth(owner.token));
        assert(ownerList.status === 200 && ownerList.body.data.jobs.some((j: any) => j.id === id), `the owner lists it: ${short(ownerList.body)}`);
        const siblingReads = await cli('aimeat_ai_job_get', sibling.token, { job_id: id });
        assert(siblingReads.ok === false && siblingReads.error?.code === 'NOT_FOUND', `a sibling reads it: ${short(siblingReads)}`);
        const refused = await json('/v1/ai/jobs', auth(owner.token, { method: 'POST', body: JSON.stringify({ prompt: 'x', result_key: 'clr.bad', owner_scope: 'yes' }) }));
        assert(refused.status === 400 && refused.body.error?.code === 'INVALID_BODY', `owner_scope must be a boolean: ${refused.status} ${short(refused.body)}`);
    });

    // ── 2. App space: a file read by path ──
    const page = (f: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="aimeat-app" content="${f}"><title>Routes</title></head>`
        + '<body><h1>A small page about lingonberries</h1><p>Lingonberries grow in pine forests across the north. They ripen in late August, and a careful picker leaves the unripe ones for the birds and the next week.</p></body></html>';
    const FILE = `clr${STAMP}.html`;
    const pub = await json('/v1/apps', auth(owner.token, { method: 'POST', body: JSON.stringify({ filename: FILE, mime_type: 'text/html', content: b64(page(FILE)), name: 'Routes', description: 'A page.' }) }));
    assert(pub.status === 201, `publish: ${pub.status} ${short(pub.body?.error)}`);
    const builder = await makeAgent(BASE, owner, ['app:read', 'app:write', 'memory:read'], `clrbd${STAMP}`);

    await test('2. app_space_read by path over the CLI answers the file\'s details and text, as the node MCP tool does', async () => {
        const html = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(owner.name)}/${encodeURIComponent(FILE)}?mode=inline`)).text();
        const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(html);
        const appId = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
        assert(/^app_/.test(appId), `no stable id: ${appId}`);
        const up = await json(`/v1/apps/${appId}/space/files`, auth(owner.token, { method: 'POST', body: JSON.stringify({ path: 'notes/hello.txt', content: 'hello', mime_type: 'text/plain' }) }));
        assert(up.status === 201, `upload: ${up.status} ${short(up.body?.error)}`);
        const r = await cli('aimeat_app_space_read', owner.token, { app_id: appId, path: 'notes/hello.txt' });
        assert(r.ok === true && r.data.path === 'notes/hello.txt' && r.data.size === 5 && r.data.mime_type === 'text/plain' && r.data.text === 'hello' && r.data.side === 'live',
            `the CLI read: ${short(r)}`);
        assert(typeof r.data.url === 'string' && r.data.url.endsWith(`/v1/apps/${appId}/space/files/notes/hello.txt`), `the file's address: ${r.data.url}`);
        const bytes = await fetch(`${BASE}${new URL(r.data.url).pathname}`, { headers: { Authorization: `Bearer ${owner.token}` } });
        assert(bytes.status === 200 && (await bytes.text()) === 'hello', `the address serves the bytes: ${bytes.status}`);
        const s = await openSession(BASE, builder.token, 'clr-space');
        const viaMcp = await callTool(s, 'aimeat_app_space_read', { app_id: appId, path: 'notes/hello.txt' });
        assert(!viaMcp.isError, `the node MCP tool: ${viaMcp.text.slice(0, 300)}`);
        assert(sameJson(viaMcp.data, r.data), `the two answers differ: MCP ${viaMcp.text.slice(0, 300)} CLI ${short(r.data)}`);
        const missing = await cli('aimeat_app_space_read', owner.token, { app_id: appId, path: 'notes/none.txt' });
        assert(missing.ok === false && missing.error?.code === 'NOT_FOUND', `a missing file: ${short(missing)}`);
        const stranger = await cli('aimeat_app_space_read', other.token, { app_id: appId, path: 'notes/hello.txt' });
        assert(stranger.ok === false && stranger.data?.text === undefined, `another owner reads the file: ${short(stranger)}`);
    });

    // ── 3. Knowledge package entries ──
    const writer = await makeAgent(BASE, owner, ['memory:read', 'memory:write'], `clrkw${STAMP}`);
    const stranger = await makeAgent(BASE, other, ['memory:read', 'memory:write', 'memory:read-as-owner'], `clrks${STAMP}`);
    let packageId = '';

    await test('3. knowledge_get over the CLI answers the entries with their values, as the node MCP tool does', async () => {
        const made = await cli('aimeat_knowledge_create', writer.token, {
            package: { name: `Routes notes ${STAMP}`, content_type: 'research', tags: ['e2e'], entries: [{ key: 'summary', title: 'Summary', value: { text: `Three findings ${STAMP}.` } }] },
        });
        assert(made.ok === true && typeof made.data?.package_id === 'string', `create: ${short(made)}`);
        const id = made.data.package_id as string;
        const r = await cli('aimeat_knowledge_get', writer.token, { package_id: id });
        assert(r.ok === true && r.data.package_id === id && r.data.manifest?.name === `Routes notes ${STAMP}`, `the CLI read: ${short(r)}`);
        const entry = (r.data.entries ?? []).find((e: any) => String(e.key).endsWith('/summary'));
        assert(entry && entry.value?.text === `Three findings ${STAMP}.`, `the entry and its value: ${short(r.data.entries)}`);
        const s = await openSession(BASE, writer.token, 'clr-knowledge');
        const viaMcp = await callTool(s, 'aimeat_knowledge_get', { package_id: id });
        assert(!viaMcp.isError && sameJson(viaMcp.data, r.data), `the two answers differ: MCP ${viaMcp.text.slice(0, 300)} CLI ${short(r.data)}`);
        const refused = await cli('aimeat_knowledge_get', stranger.token, { package_id: id });
        assert(refused.ok === false && refused.error?.code === 'NOT_FOUND' && !JSON.stringify(refused).includes(`Three findings ${STAMP}`), `another owner's agent: ${short(refused)}`);
        packageId = id;
    });

    await test('3b. GET /v1/knowledge/{id}/entries is refused to an agent of the owner without memory:read; the writer reads it', async () => {
        const unread = await makeAgent(BASE, owner, ['ai:use'], `clrkn${STAMP}`);
        const noWord = await json(`/v1/knowledge/${encodeURIComponent(packageId)}/entries`, auth(unread.token));
        assert(noWord.status === 403 && noWord.body.error?.code === 'SCOPE_DENIED' && !JSON.stringify(noWord.body).includes(`Three findings ${STAMP}`),
            `an agent without memory:read: ${noWord.status} ${short(noWord.body)}`);
        const own = await json(`/v1/knowledge/${encodeURIComponent(packageId)}/entries`, auth(writer.token));
        assert(own.status === 200 && JSON.stringify(own.body.data).includes(`Three findings ${STAMP}`), `the writer: ${own.status} ${short(own.body)}`);
    });

    // ── 4. App search status ──
    await test('4. app_manage seo with no field over the CLI reads the search status, as the node MCP tool does, and changes nothing', async () => {
        const before = await json(`/v1/apps/${encodeURIComponent(owner.name)}/${encodeURIComponent(FILE)}/audit?limit=50`, auth(owner.token));
        assert(before.status === 200, `audit before: ${before.status} ${short(before.body?.error)}`);
        const r = await cli('aimeat_app_manage', owner.token, { action: 'seo', filename: FILE });
        assert(r.ok === true && r.data.filename === FILE && typeof r.data.state === 'string' && typeof r.data.own_words === 'number' && typeof r.data.own_words_min === 'number',
            `the CLI read: ${short(r)}`);
        const s = await openSession(BASE, builder.token, 'clr-seo');
        const viaMcp = await callTool(s, 'aimeat_app_manage', { action: 'seo', filename: FILE });
        assert(!viaMcp.isError, `the node MCP tool: ${viaMcp.text.slice(0, 300)}`);
        for (const k of ['state', 'own_words', 'own_words_min', 'note'] as const) {
            assert(sameJson(viaMcp.data[k], r.data[k]), `${k} differs: MCP ${JSON.stringify(viaMcp.data[k])}, CLI ${JSON.stringify(r.data[k])}`);
        }
        const after = await json(`/v1/apps/${encodeURIComponent(owner.name)}/${encodeURIComponent(FILE)}/audit?limit=50`, auth(owner.token));
        assert(sameJson(after.body.data?.entries ?? after.body.data, before.body.data?.entries ?? before.body.data), 'a read wrote to the app\'s audit log');
        const refused = await cli('aimeat_app_manage', other.token, { action: 'seo', filename: FILE });
        assert(refused.ok === false && refused.error?.code === 'NOT_FOUND', `another owner: ${short(refused)}`);
    });

    await test('4b. GET /v1/apps/me/{filename}/seo is refused to an agent of the owner without app:write; the owner reads it', async () => {
        const noWord = await json(`/v1/apps/me/${encodeURIComponent(FILE)}/seo`, auth(sibling.token));
        assert(noWord.status === 403 && noWord.body.error?.code === 'SCOPE_DENIED', `an agent without app:write: ${noWord.status} ${short(noWord.body)}`);
        const own = await json(`/v1/apps/me/${encodeURIComponent(FILE)}/seo`, auth(owner.token));
        assert(own.status === 200 && own.body.data?.filename === FILE && typeof own.body.data?.state === 'string', `the owner: ${own.status} ${short(own.body)}`);
    });

    // ── 5. Where an app is listed ──
    // An AI read the older `parked: true` on an app listed to signed-in people and told the person it
    // was "parked". The CLI answers name the listing with `listing` alone, as the node MCP answers do;
    // REST keeps `parked` for its older clients.
    const ownList = async (): Promise<any> => {
        const r = await json('/v1/apps?own=true&limit=200', auth(owner.token));
        assert(r.status === 200, `the owner's list: ${r.status} ${short(r.body?.error)}`);
        return (r.body.data.apps as any[]).find(a => a.filename === FILE);
    };
    await test('5. Over the CLI, settings, app_get, app_list and draft_publish name a community listing with listing alone', async () => {
        const set = await cli('aimeat_app_manage', owner.token, { action: 'settings', filename: FILE, listing: 'community' });
        assert(set.ok === true && set.data.listing === 'community' && !('parked' in set.data), `settings: ${short(set)}`);
        const row = await ownList();
        assert(row?.listing === 'community' && row?.parked === true, `REST reads it back, parked kept for older clients: ${short(row)}`);
        const got = await cli('aimeat_app_get', owner.token, { owner: owner.name, filename: FILE });
        assert(got.ok === true && got.data.app.listing === 'community' && !('parked' in got.data.app), `app_get: ${short(got)}`);
        const listed = await cli('aimeat_app_list', owner.token, { own: true });
        const mine = (listed.data?.apps ?? []).find((a: any) => a.filename === FILE);
        assert(listed.ok === true && mine?.listing === 'community' && !('parked' in mine), `app_list: ${short(mine ?? listed)}`);
        const saved = await cli('aimeat_app_draft_save', owner.token, { owner: owner.name, filename: FILE, content: b64(page(FILE)) });
        assert(saved.ok === true, `draft_save: ${short(saved)}`);
        const published = await cli('aimeat_app_draft_publish', owner.token, { owner: owner.name, filename: FILE });
        assert(published.ok === true && published.data.listing === 'community' && !('parked' in published.data), `draft_publish: ${short(published)}`);
        const after = await ownList();
        assert(after?.listing === 'community' && after?.version_number === published.data.version_number, `the new version keeps the listing: ${short(after)}`);
    });

    await test('5b. Another owner cannot change the listing over the CLI, and it stays as it was', async () => {
        const refused = await cli('aimeat_app_manage', other.token, { action: 'settings', filename: FILE, owner: owner.name, listing: 'listed' });
        assert(refused.ok === false, `another owner changed the listing: ${short(refused)}`);
        const row = await ownList();
        assert(row?.listing === 'community', `the listing stays: ${short(row)}`);
    });
} finally {
    await stub.close();
}

finish();
