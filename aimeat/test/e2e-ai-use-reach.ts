/**
 * @file test/e2e-ai-use-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `ai:use` alone lets an app and an agent read and replace in the person's space, and
 *   the uses of AI calls that need no other permission (services/ai/use-reach.ts; security review
 *   portion 33: F-c06a8d99f2, F-2ab1206f01, F-3b733d9785, F-c71e16ab30, F-ced6cc1a44).
 *
 *   The provider is scripted and answers with the prompt and the bytes it was sent, so each case shows
 *   what reached the model. A refused call is followed by a read of the content it named and by the
 *   count of provider requests.
 *
 *   - Phase 1, an app with ai:use alone: refused the person's stored files as a document, an audio
 *     recording, a reference picture and a job's audio; the same calls work with storage:read, with a
 *     data: URL, and for the picture the app made itself.
 *   - Phase 2, a picture's key: the person's file stays when the app or the agent lacks storage:write,
 *     the app's own picture is replaced, and the keys of apps and pages are refused to everybody.
 *   - Phase 3, a job's result key: the person's record stays when the caller lacks memory:write; a new
 *     key and the job's own earlier answer are written.
 *   - Phase 4, an agent over MCP and REST: its cap holds for a job in its owner's space and the spend is
 *     counted on it; it cannot write a stored job, and it lists, reads and cancels its own.
 *   - Phase 5, the person signed in does all of it.
 *
 *   WHY IT OWNS ITS SERVER. One AI job slot, and a provider on loopback.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-use-reach
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33).
 */
import { startAiStubNode, stopAiStubNode, type AiStubNode } from './helpers/ai-provider-stub-node.js';
import { startFakeAiProvider, chatJson, imageJson, transcriptionJson, type StubRoute } from './helpers/fake-ai-provider.js';
import { suitePort } from './helpers/free-port.js';
import { harness, assert, auth, sleep, json as call, appGrantToken, NODE_ID } from './helpers/purpose-kit.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';

// Block 30100, shared with e2e-mcp-ai-tools and e2e-ai-image-references: a lane runs one suite at a time.
const PORT = String(suitePort(30100, process.env.E2E_BASE ?? `http://localhost:${process.env.AIMEAT_TEST_PORT ?? '40251'}`));
const BASE = `http://localhost:${PORT}`;

/** A PNG signature and IHDR header: enough for the node's sniffer, and distinct per tag. */
const png = (tag: number): Buffer => Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR', 'latin1'),
    Buffer.from([0, 0, 4, 0, 0, 0, 4, 0, 8, 6, 0, 0, 0, tag, tag, tag]),
]);

const h = harness('What ai:use alone reads and replaces');
const get = (path: string, token: string) => call(path, { headers: auth(token) }, BASE);
const post = (path: string, token: string, body: unknown) => call(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) }, BASE);

type Answer = { status: number; body: any };
/** The refusal under test: the status, the code and the permission it names. */
function refusedFor(r: Answer, word: string, what: string): void {
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `${what}: expected 403 SCOPE_DENIED, got ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const named = r.body.error.details?.required_scopes;
    assert(JSON.stringify(named) === JSON.stringify([word]), `${what}: names ${word}, got ${JSON.stringify(named)}`);
}

(async () => {
    const fake = await startFakeAiProvider(0);
    fake.setDefault('chat', (req) => chatJson(((req.json?.messages as Array<{ content: unknown }>) ?? [])
        .map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n'),
    { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, cost: 0.02 } }));
    fake.setDefault('transcriptions', (req) => transcriptionJson({ text: `heard ${/AUDIO-[A-Z]+/.exec(req.body)?.[0] ?? 'nothing'}` }));
    let drawn = 100;
    fake.setDefault('images', () => imageJson({ b64: png(++drawn % 250).toString('base64'), cost: 0.01 }));
    const heard = (route: StubRoute): number => fake.requestsFor(route).length;

    let node: AiStubNode | undefined;
    try {
        // No node key: a call alice's provider cannot serve is refused here and never sent to a real provider.
        node = await startAiStubNode(PORT, BASE, {
            AIMEAT_OPENROUTER_INSTANCE_KEY: '', AIMEAT_AI_FIXED_BASEURL_OVERRIDES: JSON.stringify({ openai: fake.baseUrl }),
        });
        const stamp = Date.now().toString(36).slice(-6);
        await registerOwner(BASE, `aurop${stamp}`);   // the first account is the operator
        const alice = await registerOwner(BASE, `auralice${stamp}`);

        const putFile = async (key: string, data: Buffer, mime: string): Promise<void> => {
            const r = await post('/v1/storage', alice.token, { key, data: data.toString('base64'), mime_type: mime, visibility: 'private' });
            assert(r.status === 201, `store ${key} ${r.status}: ${JSON.stringify(r.body?.error)}`);
        };
        const bytesOf = async (key: string): Promise<Buffer> => {
            const res = await fetch(`${BASE}/v1/storage/${key.split('/').map(encodeURIComponent).join('/')}`, { headers: auth(alice.token) });
            assert(res.status === 200, `read ${key}: ${res.status}`);
            return Buffer.from(await res.arrayBuffer());
        };
        const putRecord = async (key: string, value: unknown): Promise<void> => {
            const r = await post('/v1/memory', alice.token, { key, value, visibility: 'private' });
            assert(r.status === 201, `record ${key} ${r.status}: ${JSON.stringify(r.body?.error)}`);
        };
        const record = async (key: string, token = alice.token): Promise<any> => {
            const r = await get(`/v1/memory/${encodeURIComponent(key)}`, token);
            return r.status === 200 ? r.body.data.value : `status ${r.status}`;
        };
        const waitJob = async (token: string, id: string): Promise<any> => {
            for (let i = 0; i < 150; i++) {
                const r = await get(`/v1/ai/jobs/${id}`, token);
                if (r.status === 200 && ['done', 'failed', 'cancelled'].includes(r.body.data.state)) return r.body.data;
                await sleep(120);
            }
            throw new Error(`job ${id} did not finish`);
        };
        const runJob = async (token: string, body: Record<string, unknown>): Promise<any> => {
            const r = await post('/v1/ai/jobs', token, body);
            assert(r.status === 202, `job start ${r.status}: ${JSON.stringify(r.body?.error)}`);
            return waitJob(token, r.body.data.job_id);
        };

        const on = (model: string) => ({ enabled: true, model, pool: true });
        const own = await call('/v1/ai/providers/reach', {
            method: 'PUT', headers: auth(alice.token), body: JSON.stringify({
                title: 'Reach', type: 'openai-compatible', baseUrl: fake.baseUrl, auth: { type: 'none' },
                capabilities: { text: on('stub/reach'), transcription: on('stub/reach-stt'), image: on('stub/reach-image') },
            }),
        }, BASE);
        assert(own.status === 200, `provider ${own.status}: ${JSON.stringify(own.body?.error)}`);
        // An openai-compatible provider reads no files; type openai does, and its fixed address is the stub here.
        const reader = await call('/v1/ai/providers/reader', {
            method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ title: 'Reader', type: 'openai', capabilities: { files: on('gpt-5.4') } }),
        }, BASE);
        assert(reader.status === 200, `file provider ${reader.status}: ${JSON.stringify(reader.body?.error)}`);
        const readerKey = await call('/v1/ai/providers/reader/key', { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ api_key: 'sk-stub-reader' }) }, BASE);
        assert(readerKey.status === 200, `file provider key ${readerKey.status}: ${JSON.stringify(readerKey.body?.error)}`);
        const routing = await call('/v1/ai/routing', { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ routing: { rules: { onlyTested: false } } }) }, BASE);
        assert(routing.status === 200, `routing ${routing.status}: ${JSON.stringify(routing.body?.error)}`);
        const CONTRACT = Buffer.from('%PDF-1.4 FILE-SECRET');
        await putFile('docs/contract.pdf', CONTRACT, 'application/pdf');
        await putFile('docs/voice.mp3', Buffer.from('ID3 AUDIO-SECRET pad'), 'audio/mpeg');
        await putFile('pics/logo.png', png(1), 'image/png');
        await putRecord('notes.private', 'RECORD-SECRET');

        const htmlFor = (scope: string) => `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="${scope}"></head><body><script>1</script></body></html>`;
        const appOf = (file: string, scope: string) => appGrantToken(alice, file, scope, htmlFor(scope), BASE);
        const only = await appOf('only.html', 'ai:use');
        const other = await appOf('other.html', 'ai:use');
        const reads = await appOf('reads.html', 'ai:use storage:read');
        const writes = await appOf('writes.html', 'ai:use storage:write memory:write');

        const complete = (token: string, files: unknown) => post('/v1/ai/complete', token, { prompt: 'Repeat the file.', files });
        const draw = (token: string, body: Record<string, unknown> = {}) => post('/v1/ai/image', token, { prompt: 'A harbour.', ...body });

        console.log('\nPhase 1: the stored files an AI call reads');

        await h.test('1a. REFUSED: an app with ai:use alone names the person\'s document, recording, reference picture and a job\'s audio; the provider gets nothing', async () => {
            const before = [heard('chat'), heard('transcriptions'), heard('images')];
            refusedFor(await complete(only, [{ storage_key: 'docs/contract.pdf' }]), 'storage:read', 'document');
            refusedFor(await post('/v1/ai/transcribe', only, { storage_key: 'docs/voice.mp3' }), 'storage:read', 'recording');
            refusedFor(await draw(only, { reference_images: [{ storage_key: 'pics/logo.png' }] }), 'storage:read', 'reference picture');
            refusedFor(await post('/v1/ai/jobs', only, { op: 'transcribe', audio_key: 'docs/voice.mp3', result_key: 'only.heard' }), 'storage:read', 'job audio');
            // The answer does not say whether the key exists.
            refusedFor(await complete(only, [{ storage_key: 'docs/none.txt' }]), 'storage:read', 'a key that is not there');
            assert(JSON.stringify([heard('chat'), heard('transcriptions'), heard('images')]) === JSON.stringify(before), 'the provider got no request');
            assert(await record('only.heard') === 'status 404', 'no answer was written');
        });

        await h.test('1b. KEPT: the same calls with storage:read reach the model', async () => {
            const doc = await complete(reads, [{ storage_key: 'docs/contract.pdf' }]);
            assert(doc.status === 200, `document ${doc.status}: ${JSON.stringify(doc.body?.error)}`);
            assert(fake.lastRequest('chat')!.body.includes(CONTRACT.toString('base64')), 'the document reached the model');
            const audio = await post('/v1/ai/transcribe', reads, { storage_key: 'docs/voice.mp3' });
            assert(audio.status === 200 && JSON.stringify(audio.body.data).includes('AUDIO-SECRET'), `recording ${audio.status}: ${JSON.stringify(audio.body)}`);
            const ref = await draw(reads, { reference_images: [{ storage_key: 'pics/logo.png' }] });
            assert(ref.status === 200 && ref.body.data.reference_count === 1, `reference ${ref.status}: ${JSON.stringify(ref.body?.error)}`);
            const job = await runJob(reads, { op: 'transcribe', audio_key: 'docs/voice.mp3', result_key: 'reads.heard' });
            assert(job.state === 'done' && String(await record('reads.heard')).includes('AUDIO-SECRET'), `job ${JSON.stringify(job.error)}`);
        });

        let mine = '';
        await h.test('1c. KEPT with ai:use alone: a document in the request, and the picture the app made itself as the next reference', async () => {
            const inline = await complete(only, [{ data_url: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 INLINE').toString('base64')}` }]);
            assert(inline.status === 200, `data: URL ${inline.status}: ${JSON.stringify(inline.body?.error)}`);
            const first = await draw(only);
            assert(first.status === 200, `picture ${first.status}: ${JSON.stringify(first.body?.error)}`);
            mine = first.body.data.storage_key;
            const next = await draw(only, { reference_images: [{ storage_key: mine }] });
            assert(next.status === 200 && next.body.data.reference_count === 1, `own reference ${next.status}: ${JSON.stringify(next.body?.error)}`);
            refusedFor(await draw(other, { reference_images: [{ storage_key: mine }] }), 'storage:read', 'another app\'s picture');
        });

        console.log('\nPhase 2: the key a picture is stored at');

        await h.test('2a. REFUSED: an app without storage:write names the key of the person\'s file; the file stays and the provider gets nothing', async () => {
            const before = heard('images');
            refusedFor(await draw(only, { storage_key: 'pics/logo.png' }), 'storage:write', 'the person\'s file');
            assert(heard('images') === before, 'the provider got no request');
            assert((await bytesOf('pics/logo.png')).equals(png(1)), 'the file is unchanged');
        });

        await h.test('2b. KEPT with ai:use alone: a new key, and the same key again for the app\'s own picture', async () => {
            const first = await draw(only, { storage_key: 'covers/today.png' });
            assert(first.status === 200 && first.body.data.storage_key === 'covers/today.png', `new key ${first.status}: ${JSON.stringify(first.body?.error)}`);
            const old = await bytesOf('covers/today.png');
            const again = await draw(only, { storage_key: 'covers/today.png' });
            assert(again.status === 200, `same key ${again.status}: ${JSON.stringify(again.body?.error)}`);
            assert(!(await bytesOf('covers/today.png')).equals(old), 'the new picture replaced the old one');
            refusedFor(await draw(other, { storage_key: 'covers/today.png' }), 'storage:write', 'another app');
        });

        await h.test('2c. KEPT: an app with storage:write replaces the person\'s file', async () => {
            await putFile('pics/second.png', png(2), 'image/png');
            const r = await draw(writes, { storage_key: 'pics/second.png' });
            assert(r.status === 200, `${r.status}: ${JSON.stringify(r.body?.error)}`);
            assert(!(await bytesOf('pics/second.png')).equals(png(2)), 'the file holds the new picture');
        });

        await h.test('2d. REFUSED to everybody: a key that belongs to an app\'s own space, before the provider is paid', async () => {
            const before = heard('images');
            const key = 'apps/icons/only.html';
            const direct = await post('/v1/storage', alice.token, { key, data: png(3).toString('base64'), mime_type: 'image/png', visibility: 'private' });
            assert(direct.status === 403 && direct.body.error?.code === 'FORBIDDEN', `upload ${direct.status} ${JSON.stringify(direct.body.error)}`);
            const picture = await draw(alice.token, { storage_key: key });
            assert(picture.status === 403 && picture.body.error?.code === 'FORBIDDEN', `picture ${picture.status} ${JSON.stringify(picture.body.error)}`);
            assert(heard('images') === before, 'the provider got no request');
        });

        console.log('\nPhase 3: the record a job\'s answer replaces');

        await h.test('3a. REFUSED: an app without memory:write names the person\'s record as result_key; the record stays', async () => {
            const before = heard('chat');
            refusedFor(await post('/v1/ai/jobs', only, { prompt: 'x', result_key: 'notes.private' }), 'memory:write', 'result_key');
            assert(heard('chat') === before, 'the provider got no request');
            assert(await record('notes.private') === 'RECORD-SECRET', 'the record is unchanged');
        });

        await h.test('3b. KEPT with ai:use alone: a new key, and the same key the next day', async () => {
            for (const day of ['MONDAY', 'TUESDAY']) {
                const job = await runJob(only, { prompt: day, result_key: 'only.daily' });
                assert(job.state === 'done' && String(await record('only.daily')).includes(day), `${day}: ${JSON.stringify(job.error)}`);
            }
        });

        await h.test('3c. KEPT: an app with memory:write replaces the person\'s record', async () => {
            await putRecord('notes.second', 'old');
            const job = await runJob(writes, { prompt: 'NEW-VALUE', result_key: 'notes.second' });
            assert(job.state === 'done' && String(await record('notes.second')).includes('NEW-VALUE'), JSON.stringify(job.error));
        });

        await h.test('3d. REFUSED at the write: the person writes the key while the app\'s job waits', async () => {
            fake.queue('chat', { kind: 'hold' });
            const started = await post('/v1/ai/jobs', only, { prompt: 'LATE', result_key: 'only.late' });
            assert(started.status === 202, `start ${started.status}`);
            const before = Date.now();
            while (!fake.requests.some(q => q.body.includes('LATE')) && Date.now() - before < 10_000) await sleep(50);
            await putRecord('only.late', 'the person\'s own');
            fake.releaseHeld();
            const job = await waitJob(only, started.body.data.job_id);
            assert(job.state === 'failed' && job.error.code === 'SCOPE_DENIED', `state ${job.state} ${JSON.stringify(job.error)}`);
            assert(await record('only.late') === 'the person\'s own', 'the person\'s record stays');
        });

        console.log('\nPhase 4: an agent');

        let agent!: McpAgent, free!: McpAgent, s!: McpSession, sf!: McpSession;
        const setCap = async (name: string, daily: number | null): Promise<void> => {
            const r = await call(`/v1/agents/${name}/ai-keys`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ daily_usd: daily }) }, BASE);
            assert(r.status === 200 && r.body.data.daily_usd === daily, `cap ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data?.daily_usd)}`);
        };
        const spentBy = async (name: string): Promise<number> => (await get(`/v1/agents/${name}/ai-keys`, alice.token)).body.data.spent_today_usd;
        /** A job over MCP lives in the owner's space, so the agent reads it with the tool. */
        const toolJob = async (session: McpSession, args: Record<string, unknown>): Promise<any> => {
            const started = await callTool(session, 'aimeat_ai_job_start', args);
            assert(!started.isError, `start: ${started.text}`);
            for (let i = 0; i < 150; i++) {
                const r = await callTool(session, 'aimeat_ai_job_get', { job_id: started.data.job_id });
                assert(!r.isError, `get: ${r.text}`);
                if (['done', 'failed', 'cancelled'].includes(r.data.state)) return r.data;
                await sleep(120);
            }
            throw new Error('the job did not finish');
        };

        await h.test('4a. The agent\'s daily cap holds for a job in its owner\'s space, and its spend is counted on it', async () => {
            agent = await makeAgent(BASE, alice, ['ai:use', 'memory:read', 'memory:write', 'storage:read'], `capped${stamp}`);
            free = await makeAgent(BASE, alice, ['ai:use', 'memory:read', 'memory:write'], `free${stamp}`);
            s = await openSession(BASE, agent.token, 'reach-capped');
            sf = await openSession(BASE, free.token, 'reach-free');
            await setCap(agent.name, 0.01);
            const first = await toolJob(s, { prompt: 'FIRST', result_key: 'agent.first' });
            assert(first.state === 'done', `the first job runs: ${JSON.stringify(first.error)}`);
            assert(await spentBy(agent.name) >= 0.02, `the spend is counted on the agent, got ${await spentBy(agent.name)}`);
            const before = heard('chat');
            const second = await toolJob(s, { prompt: 'SECOND', result_key: 'agent.second' });
            assert(second.state === 'failed' && second.error.code === 'AGENT_QUOTA_EXHAUSTED', `past the cap: ${JSON.stringify(second.error)}`);
            assert(heard('chat') === before, 'the provider got no request past the cap');
            const direct = await post('/v1/ai/complete', agent.token, { prompt: 'DIRECT' });
            assert(direct.status === 402 && direct.body.error?.code === 'AGENT_QUOTA_EXHAUSTED', `the direct call is refused too, got ${direct.status} ${JSON.stringify(direct.body?.error)}`);
        });

        await h.test('4b. KEPT: another agent of the same owner runs, the capped one runs again when the cap is raised, and the owner reads both answers', async () => {
            const f = await toolJob(sf, { prompt: 'FREE-RUN', result_key: 'agent.free' });
            assert(f.state === 'done' && String(await record('agent.free')).includes('FREE-RUN'), JSON.stringify(f.error));
            await setCap(agent.name, null);
            const again = await toolJob(s, { prompt: 'RAISED', result_key: 'agent.first' });
            assert(again.state === 'done' && String(await record('agent.first')).includes('RAISED'), JSON.stringify(again.error));
        });

        await h.test('4c. REFUSED over MCP: the owner\'s own record as result_key, with the address where the owner allows it', async () => {
            const r = await callTool(s, 'aimeat_ai_job_start', { prompt: 'x', result_key: 'notes.private' });
            assert(r.isError && /SCOPE_DENIED/.test(r.text) && /memory:write-as-owner/.test(r.text) && r.text.includes('/v1/allow?'), r.text);
            assert(await record('notes.private') === 'RECORD-SECRET', 'the record is unchanged');
        });

        await h.test('4d. REFUSED: the agent writes, patches or copies over a stored job of its own; the job runs as it was started', async () => {
            fake.queue('chat', { kind: 'hold' });
            const running = await post('/v1/ai/jobs', agent.token, { prompt: 'RUNNING', result_key: 'agent.own.a' });
            const waiting = await post('/v1/ai/jobs', agent.token, { prompt: 'WAITING', result_key: 'agent.own.b' });
            assert(running.status === 202 && waiting.status === 202, `starts ${running.status} ${waiting.status}`);
            const id = waiting.body.data.job_id as string;
            const key = `ai.jobs.${id}`;
            const stored = await record(key, agent.token);
            assert(stored?.state === 'queued', `the agent still reads its stored job: ${JSON.stringify(stored)}`);
            const forged = { ...stored, started_by: undefined, input_keys: ['notes.private'] };
            const reserved = (r: Answer, what: string): void => assert(r.status === 403 && r.body.error?.code === 'RESERVED_KEY', `${what}: ${r.status} ${JSON.stringify(r.body?.error)}`);
            reserved(await post('/v1/memory', agent.token, { key, value: forged }), 'write');
            reserved(await call(`/v1/memory/${key}`, { method: 'PATCH', headers: auth(agent.token), body: JSON.stringify({ patch: { started_by: null, input_keys: ['notes.private'] } }) }, BASE), 'patch');
            // A copy keeps the key, so the source is a public record at the same kind of key in another space.
            const src = await post('/v1/memory', alice.token, { key: 'ai.jobs.forged-copy', value: forged, visibility: 'public' });
            assert(src.status === 201, `source ${src.status}: ${JSON.stringify(src.body?.error)}`);
            reserved(await post('/v1/memory/copy', agent.token, { source_gaii: `${alice.name}@${NODE_ID}`, key: 'ai.jobs.forged-copy' }), 'copy');
            assert(await record('ai.jobs.forged-copy', agent.token) === 'status 404', 'nothing was copied');
            const tool = await callTool(s, 'aimeat_memory_write', { key, value: forged });
            assert(tool.isError && /RESERVED_KEY/.test(tool.text), `tool: ${tool.text}`);
            assert(JSON.stringify(await record(key, agent.token)) === JSON.stringify(stored), 'the stored job is unchanged');

            const list = await get('/v1/ai/jobs?state=queued', agent.token);
            assert(list.body.data.jobs.some((j: { id: string }) => j.id === id), 'the agent lists its job');
            const stop = await post(`/v1/ai/jobs/${id}/cancel`, agent.token, {});
            assert(stop.status === 200 && stop.body.data.state === 'cancelled', `cancel ${stop.status}: ${JSON.stringify(stop.body?.error)}`);
            fake.releaseHeld();
            const done = await waitJob(agent.token, running.body.data.job_id);
            assert(done.state === 'done', `the running job ends: ${JSON.stringify(done.error)}`);
            assert(!fake.requests.some(q => q.body.includes('RECORD-SECRET')), 'the owner\'s record reached no model');
        });

        console.log('\nPhase 5: the person signed in');

        await h.test('5. KEPT: the person reads a stored file into a call, stores a picture over a file, and an answer over a record', async () => {
            const doc = await complete(alice.token, [{ storage_key: 'docs/contract.pdf' }]);
            assert(doc.status === 200, `document ${doc.status}: ${JSON.stringify(doc.body?.error)}`);
            const pic = await draw(alice.token, { storage_key: 'pics/logo.png' });
            assert(pic.status === 200 && !(await bytesOf('pics/logo.png')).equals(png(1)), `picture ${pic.status}: ${JSON.stringify(pic.body?.error)}`);
            const job = await runJob(alice.token, { prompt: 'BY-HAND', input_keys: ['notes.private'], result_key: 'notes.private' });
            const value = String(await record('notes.private'));
            assert(job.state === 'done' && value.includes('BY-HAND') && value.includes('RECORD-SECRET'), `job ${JSON.stringify(job.error)}`);
        });
    } catch (err) {
        await h.test('the suite runs to its end', async () => { throw err; });
    } finally {
        if (node) await stopAiStubNode(node);
        await fake.close();
    }
    h.finish();
})();
