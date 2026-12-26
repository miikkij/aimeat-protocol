/**
 * @file test/helpers/stranger/kinds-personal-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds of area "personal" that one person keeps for themselves: a chat, an AI model
 *   registered as a chat instance, a consent, a share, a notification, an open item, an AI provider and
 *   its jobs, a decision provider with its rules, runs and decisions, a file sent in parts, a memory
 *   record, a file and a context by their key, an organism as a key or a prompt names it, and the words
 *   of a private note. The things between people are kinds-personal.ts, which joins these in.
 *
 *   No AI provider is called: alice's providers point at the stub of test/helpers/fake-ai-provider.ts.
 * @structure onlyTools · madeLike · stub · ownKinds
 * @usage import { ownKinds } from './kinds-personal-2.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { randomUUID } from 'node:crypto';
import { assert } from '../harness.js';
import { chatJson, startFakeAiProvider } from '../fake-ai-provider.js';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism } from './kinds-core.js';
import type { World } from './world.js';

/** pick() for the tools `which` names: another tool with the same argument is another area's question. */
export const onlyTools = (which: RegExp, names: string[], more: (w: World, id: string, tool: string) => Record<string, unknown> = () => ({})): Kind['args'] =>
    (w, props, id, tool) => {
        const a = which.test(tool) ? pick(props, id, names) : null;
        return a && { ...a, ...Object.fromEntries(Object.entries(more(w, id, tool)).filter(([k]) => k in props)) };
    };

const turned = (s: string) => s.split('').reverse().join('');
/** An id of the same shape that names nothing: a new uuid, or the last part of the id turned round. */
export const madeLike = (real: string): string => {
    const made = real.replace(/[0-9a-f]{8}-[0-9a-f-]{27}$|[0-9A-Za-z]+$/, (end) => (end.length === 36 ? randomUUID() : turned(end)));
    assert(made !== real, `no made-up id from ${real}`);
    return made;
};

let provider: Promise<string> | null = null;
/** The base URL of the stub, started once: it answers a chat and a decision, and records nothing the suite reads. */
const stub = (): Promise<string> => (provider ??= startFakeAiProvider(0).then((s) => {
    s.setDefault('chat', () => chatJson('ok', { model: 'box/model' }));
    s.setDefault('other', (r) => ({ kind: 'json', body: {
        model: 'judge-1', usage: { input_tokens: 10, output_tokens: 2 },
        answers: Object.fromEntries(Object.keys((r.json?.questions ?? {}) as object).map((id) => [id, { type: 'noul', noul: 0.9 }])),
    } }));
    return s.baseUrl;
}));

const box = (baseUrl: string, title: string) => ({
    title, type: 'openai-compatible', baseUrl, auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'box/model', pool: true } },
});
const saveBox = async (w: World, id: string) => {
    await w.post(`/v1/ai/providers/${id}`, w.alice.token, box(await stub(), `Box ${w.word}`), 'PUT');
    await w.post(`/v1/ai/providers/${id}/key`, w.alice.token, { api_key: `sk-${w.word}` }, 'PUT');
};
const judge = (baseUrl: string, title: string) => ({
    title, kind: 'local', url: `${new URL(baseUrl).origin}/v1/systemone`, model: 'judge-1', auth: { type: 'key' },
});
const saveJudge = async (w: World, id: string) =>
    w.post(`/v1/ai/decide/providers/${id}`, w.alice.token, { ...judge(await stub(), `Judge ${w.word}`), api_key: `ts-${w.word}` }, 'PUT');
/** The one judge that the rules, the runs and the decisions of alice use. */
const theJudge = async (w: World): Promise<string> => {
    const id = `judge${w.S}`;
    if (!w.memo.has('judge')) { await saveJudge(w, id); w.memo.set('judge', id); }
    return id;
};
const rule = (id: string, title: string) => ({
    id, title, use: 'agent', decides: 'whether a refund goes out without a person', sends: ['draft'],
    questions: { good: { type: 'noul', instructions: 'The draft answers the question.' } },
    thresholds: { good: 0.5 }, bands: { act: 0.85, ask: 0.5 }, gate: false, sample: { draft: 'Thank you.' },
});

const RECORD = '/v1/memory/{key}';
/** The writes that would make the made-up record exist, or end the real one, for the questions after them: each names a key of its own. */
const RECORD_WRITES = ['post', 'put', 'patch', 'bulk', 'import', 'copy', 'schema', 'cors', 'bulkdelete'];
const FILE = '/v1/memory/files/{key}';

export const ownKinds: Kind[] = [
    {
        name: 'chat',
        make: async (w) => ({ real: (await w.post('/v1/chat/threads', w.alice.token, { title: `Closed chat ${w.word}` })).thread.id, made: randomUUID() }),
        under: (p) => p.startsWith('/v1/chat/threads/{id}'), params: (_w, id) => ({ id }), args: () => null,
        read: (_w, id) => `/v1/chat/threads/${id}`,
    },
    {
        name: 'chat instance',
        make: async (w) => {
            const real: string = (await w.post('/v1/chat-instances', w.alice.token, { platform: 'claude', app_name: w.word })).chat_instance.id;
            return { real, made: real.replace(w.word, `nosuch${w.S}`) };
        },
        under: (p) => p === '/v1/chat-instances/{id}', params: (_w, id) => ({ id }), args: () => null,
        fill: () => ({ 'PUT /v1/chat-instances/{id}': { body: { app_name: 'x' } } }),
        read: (_w, id) => `/v1/chat-instances/${encodeURIComponent(id)}`,
    },
    {
        name: 'consent',
        make: async (w) => {
            const c = await w.post('/v1/consent', w.alice.token, { data_pattern: `notes.${w.word}.*`, recipient: `${w.dave.name}@${w.nodeId}`, purpose: w.word, scope: 'local' });
            await w.post('/v1/memory', w.alice.token, { key: `notes.${w.word}.a`, value: { a: 1 }, visibility: 'private' });
            const real: string = c.id ?? c.consent?.id ?? c.consent_id;
            return { real, made: madeLike(real) };
        },
        under: (p) => p.startsWith('/v1/consent/{id}') || p === '/v1/consent/audit', params: (_w, id) => ({ id }),
        fill: (_w, id) => ({ 'GET /v1/consent/audit': { query: { consent_id: id } } }),
        args: onlyTools(/^aimeat_consent_revoke$/, ['consent_id']),
        read: (_w, id) => `/v1/consent/${id}`,
    },
    {
        name: 'share',
        make: async (w) => {
            const group: string = (await w.post('/v1/groups', w.alice.token, { name: `Shared with ${w.word}`, description: 'x', members: [] })).group.id;
            const real: string = (await w.post(`/v1/groups/${group}/shares`, w.alice.token, { key_pattern: `notes.${w.word}`, note: w.word })).share.id;
            return { real, made: randomUUID() };
        },
        under: (p) => p === '/v1/shares/{shareId}', params: (_w, id) => ({ shareId: id }),
        args: onlyTools(/^aimeat_share_revoke$/, ['share_id']), read: () => '/v1/shares',
    },
    {
        name: 'notification',
        make: async (w) => {
            await w.post('/v1/notifications', w.alice.token, { title: `A notice, ${w.word}.`, body: w.word });
            const list = (await w.get('/v1/notifications?limit=20', w.alice.token)).body.data;
            const real: string = (list.notifications ?? list.items)[0].id;
            return { real, made: madeLike(real) };
        },
        under: (p) => p === '/v1/notifications/{id}/answered', params: (_w, id) => ({ id }), args: () => null,
        read: () => '/v1/notifications?limit=20',
    },
    {
        name: 'open item',
        make: async (w) => {
            const real: string = (await w.post('/v1/open-items', w.alice.token, { title: `Closed item ${w.word}`, detail: w.word })).item.id;
            return { real, made: madeLike(real) };
        },
        under: (p) => p === '/v1/open-items/{id}', params: (_w, id) => ({ id }), body: () => ({ status: 'working' }), args: () => null,
        read: () => '/v1/open-items',
    },
    {
        name: 'AI provider',
        make: async (w) => {
            await saveBox(w, `box${w.S}`);
            return { real: `box${w.S}`, made: `nobox${w.S}` };
        },
        under: (p, m) => p.startsWith('/v1/ai/providers/{id}/') || (p === '/v1/ai/providers/{id}' && m === 'delete')
            || ['/v1/ai/complete', '/v1/ai/embed', '/v1/ai/image', '/v1/ai/stream', '/v1/ai/speak', '/v1/ai/jobs'].includes(p) && m === 'post',
        params: (_w, id) => ({ id }), query: () => ({ json: '1' }),
        body: (_w, id) => ({ provider: id }),
        fill: (w, id) => ({
            'PUT /v1/ai/providers/{id}/key': { body: { api_key: 'sk-other' } },
            'PUT /v1/ai/providers/{id}/model': { body: { capability: 'text', model: 'box/other' } },
            'POST /v1/ai/providers/{id}/test': { body: { capability: 'text', accept_cost: true } },
            'POST /v1/ai/stream': { body: { app_id: 'notes', provider: id, messages: [{ role: 'user', content: 'x' }] } },
            'POST /v1/ai/speak': { body: { app_id: 'notes', provider: id, input: 'x' } },
            'POST /v1/ai/jobs': { body: { provider: id, prompt: 'x', result_key: `job.${w.S}` } },
        }),
        blind: [{ what: /^POST \/v1\/ai\/jobs$/, why: 'The job is queued for both, and the provider is looked up when the job runs.' }],
        args: onlyTools(/^aimeat_ai_/, ['provider'], () => ({ hosts: ['127.0.0.1'], capability: 'text', model: 'box/other', accept_cost: true })),
        read: () => '/v1/ai/providers',
    },
    {
        name: 'AI provider saved again',
        make: async (w) => {
            await saveBox(w, `second${w.S}`);
            return { real: `second${w.S}`, made: `nosecond${w.S}` };
        },
        under: (p, m) => p === '/v1/ai/providers/{id}' && m === 'put',
        params: (_w, id) => ({ id }), args: () => null,
        fill: () => ({ 'PUT /v1/ai/providers/{id}': { body: box('http://127.0.0.1:9/v1', 'Mine') } }),
        read: () => '/v1/ai/providers',
    },
    {
        name: 'AI job',
        make: async (w) => {
            await saveBox(w, `jobs${w.S}`);
            const job = await w.post('/v1/ai/jobs', w.alice.token, { prompt: w.word, result_key: `result.${w.S}`, provider: `jobs${w.S}`, model: 'box/model' });
            const real: string = job.job_id ?? job.job?.id ?? job.id;
            for (let i = 0; i < 40; i++) {
                const now = (await w.get(`/v1/ai/jobs/${real}`, w.alice.token)).body.data;
                if (['done', 'failed'].includes(now.state ?? now.job?.state)) break;
                await new Promise((r) => setTimeout(r, 250));
            }
            return { real, made: madeLike(real) };
        },
        under: (p) => p.startsWith('/v1/ai/jobs/{id}'), params: (_w, id) => ({ id }),
        args: onlyTools(/^aimeat_ai_job_/, ['job_id']),
        read: (_w, id) => `/v1/ai/jobs/${id}`,
    },
    {
        name: 'decision provider',
        make: async (w) => {
            const id = `ajudge${w.S}`;
            await saveJudge(w, id);
            await w.post('/v1/ai/decide', w.alice.token, { provider: id, state: { text: w.word }, questions: { fits: { type: 'noul', instructions: 'Does it fit?' } } });
            return { real: id, made: `nojudge${w.S}` };
        },
        under: (p, m) => (p.startsWith('/v1/ai/decide/providers/{id}') && !(p.endsWith('{id}') && m === 'put')) || p === '/v1/ai/decisions',
        params: (_w, id) => ({ id }), query: (_w, id) => ({ provider: id }), body: () => ({ api_key: 'ts-other' }),
        args: () => null, read: () => '/v1/ai/decide/providers',
    },
    {
        name: 'decision provider saved again',
        make: async (w) => {
            await saveJudge(w, `bjudge${w.S}`);
            return { real: `bjudge${w.S}`, made: `nobjudge${w.S}` };
        },
        under: (p, m) => p === '/v1/ai/decide/providers/{id}' && m === 'put', params: (_w, id) => ({ id }),
        fill: () => ({ 'PUT /v1/ai/decide/providers/{id}': { body: judge('http://127.0.0.1:9', 'Mine') } }),
        args: () => null, read: () => '/v1/ai/decide/providers',
    },
    {
        name: 'decision',
        make: async (w) => {
            const d = await w.post('/v1/ai/decide', w.alice.token, {
                provider: await theJudge(w), state: { text: `one ${w.word}` }, questions: { fits: { type: 'noul', instructions: 'Does it fit?' } },
            });
            return { real: d.decision_id, made: madeLike(d.decision_id) };
        },
        under: (p) => p.startsWith('/v1/ai/decisions/{id}'), params: (_w, id) => ({ id }),
        args: onlyTools(/^aimeat_decision_/, ['decision_id'], () => ({ outcome: 'confirmed' })),
        read: (_w, id) => `/v1/ai/decisions/${id}`,
    },
    {
        name: 'decision run',
        make: async (w) => {
            const r = await w.post('/v1/ai/decide/runs', w.alice.token, {
                provider: await theJudge(w), questions: { fits: { type: 'noul', instructions: 'Does it fit?' } }, items: [{ subject: w.word, state: { text: w.word } }],
            });
            const real: string = r.id ?? r.run?.id ?? r.run_id;
            for (let i = 0; i < 40; i++) {
                const now = (await w.get(`/v1/ai/decide/runs/${real}`, w.alice.token)).body.data;
                if (!['queued', 'running'].includes(now.state ?? now.status ?? now.run?.state ?? now.run?.status)) break;
                await new Promise((res) => setTimeout(res, 250));
            }
            return { real, made: madeLike(real) };
        },
        under: (p) => p.startsWith('/v1/ai/decide/runs/{id}'), params: (_w, id) => ({ id }),
        args: onlyTools(/^aimeat_decide_run$/, ['run_id', 'id']),
        read: (_w, id) => `/v1/ai/decide/runs/${id}`,
    },
    {
        name: 'decision rule',
        make: async (w) => {
            const id = `rule-${w.S}`;
            await w.post(`/v1/ai/decide/rules/${id}`, w.alice.token, { ...rule(id, `Rule ${w.word}`), provider: await theJudge(w) }, 'PUT');
            return { real: id, made: `norule-${w.S}` };
        },
        under: (p, m) => p.startsWith('/v1/ai/decide/rules/{id}') && !(p.endsWith('{id}') && m === 'put'),
        params: (_w, id) => ({ id }), body: () => ({ state: { draft: 'x' } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_decide_rules' ? pick(props, id, ['rule_id'])
            : tool === 'aimeat_decide_rule_propose' ? { rule: rule(id, 'Mine'), reason: 'x' } : null),
        read: (_w, id) => `/v1/ai/decide/rules/${id}`,
    },
    {
        name: 'decision rule saved again',
        make: async (w) => {
            const id = `srule-${w.S}`;
            await w.post(`/v1/ai/decide/rules/${id}`, w.alice.token, { ...rule(id, `Rule ${w.word}`), provider: await theJudge(w) }, 'PUT');
            return { real: id, made: `nosrule-${w.S}` };
        },
        under: (p, m) => p === '/v1/ai/decide/rules/{id}' && m === 'put', params: (_w, id) => ({ id }),
        fill: (_w, id) => ({ 'PUT /v1/ai/decide/rules/{id}': { body: rule(id, 'Mine') } }),
        args: () => null, read: (_w, id) => `/v1/ai/decide/rules/${id}`,
    },
    ...['approve', 'decline'].map((answer): Kind => ({
        name: `decision rule proposal to ${answer}`,
        make: async (w) => {
            const p = await w.post('/v1/ai/decide/rule-proposals', w.aliceAgent.token, { rule: rule(`${answer}-${w.S}`, `Proposed ${w.word}`), reason: w.word });
            return { real: p.proposal_id, made: madeLike(p.proposal_id) };
        },
        under: (p) => p === `/v1/ai/decide/rule-proposals/{id}/${answer}`, params: (_w, id) => ({ id }), args: () => null,
        read: () => '/v1/open-items',
    })),
    {
        name: 'file sent in parts',
        make: async (w) => {
            const real: string = (await w.post('/v1/storage/upload/init', w.alice.token, {
                key: `parts/${w.word}.bin`, mime_type: 'application/octet-stream', chunk_size: 1024 * 1024, total_chunks: 1, visibility: 'private',
            })).upload_id;
            return { real, made: madeLike(real) };
        },
        under: (p) => p.startsWith('/v1/storage/upload/{id}'), params: (_w, id) => ({ id, chunk: '0' }), args: () => null,
        read: () => '/v1/memory/files',
    },
    {
        // The same key stands in alice's own memory and in her agent's, and the caller names either.
        name: 'record by its key',
        make: async (w) => {
            const key = `mine.${w.S}`;
            for (const token of [w.alice.token, w.aliceAgent.token]) {
                await w.post('/v1/memory', token, { key, value: { a: w.word }, visibility: 'private' });
                await w.post('/v1/memory', token, { key, value: { a: `${w.word} again` }, visibility: 'private' });
            }
            for (const token of [w.alice.token, w.aliceAgent.token]) {
                await w.post('/v1/memory/bulk', token, { entries: RECORD_WRITES.map((op) => ({ key: `${key}.${op}`, value: { a: w.word } })) });
            }
            await w.post(`/v1/memory/${key}/schema`, w.alice.token, { schema: { type: 'object', description: w.word }, apply_to: 'exact', schema_mode: 'open' }, 'PUT');
            await w.post(`/v1/memory/cors/${key}`, w.alice.token, { allowed_origins: ['https://alice.example'] }, 'PUT');
            return { real: key, made: `none.${w.S}` };
        },
        under: (p, m) => (p.startsWith(RECORD) && !p.endsWith('/restore')) || ['/v1/memory/history/{key}', '/v1/memory/cors/{key}', '/v1/memory/export', '/v1/memory/copy'].includes(p)
            || (p === '/v1/memory') || (['/v1/memory/bulk', '/v1/memory/import', '/v1/memory/bulk-delete'].includes(p) && m === 'post'),
        params: (_w, id) => ({ key: id }),
        query: (w) => ({ agent: w.aliceAgent.gaii }),
        fill: (w, id) => {
            const agent = w.aliceAgent.gaii;
            const entries = (op: string) => [{ key: `${id}.${op}`, value: { a: 'x' } }];
            return {
                'GET /v1/memory': { query: { prefix: id } }, 'GET /v1/memory/export': { query: { prefix: id } },
                'POST /v1/memory': { body: { key: `${id}.post`, value: { a: 'x' }, agent } },
                'PUT /v1/memory/{key}': { params: { key: `${id}.put` }, body: { value: { a: 'x' }, version: 1 } },
                'PATCH /v1/memory/{key}': { params: { key: `${id}.patch` }, body: { patch: { a: 'x' } } },
                'POST /v1/memory/bulk': { body: { entries: entries('bulk'), mode: 'skip', agent } }, 'POST /v1/memory/import': { body: { entries: entries('import'), mode: 'skip', agent } },
                'POST /v1/memory/bulk-delete': { body: { keys: [`${id}.bulkdelete`], agent } },
                'POST /v1/memory/copy': { body: { source_gaii: agent, key: `${id}.copy` } },
                'GET /v1/memory/{key}/schema': { query: { account: w.alice.name } }, 'DELETE /v1/memory/{key}/schema': { query: { apply_to: 'exact', account: w.alice.name } },
                'PUT /v1/memory/{key}/schema': { params: { key: `${id}.schema` }, body: { schema: { type: 'object' }, apply_to: 'exact', schema_mode: 'open' } },
                'PUT /v1/memory/cors/{key}': { params: { key: `${id}.cors` }, body: { allowed_origins: ['https://bob.example'] } },
            };
        },
        args: (_w, props, id, tool) => (/^aimeat_memory_(read|delete|history|hands)$/.test(tool) ? { ...pick(props, id, ['key']), ...('owner_scope' in props ? { owner_scope: true } : {}) }
            : tool === 'aimeat_memory_list' ? { prefix: id, owner_scope: true } : null),
        read: (_w, id) => `/v1/memory/${id}`,
        blind: [
            { what: /^POST \/v1\/memory\/copy$/, why: 'It copies a public record, so a private one is missing there for its owner too.' },
            { what: /^PUT \/v1\/memory\/\{key\}\/schema$/, why: 'A person may lock the structure of a key before they write it, so both answer that the schema is set.' },
        ],
    },
    {
        name: 'deleted record',
        make: async (w) => {
            const key = `gone.${w.S}`;
            await w.post('/v1/memory', w.alice.token, { key, value: { a: w.word }, visibility: 'private' });
            await w.post(`/v1/memory/${key}`, w.alice.token, undefined, 'DELETE');
            return { real: key, made: `nogone.${w.S}` };
        },
        under: (p) => p === '/v1/memory/{key}/restore', params: (_w, id) => ({ key: id }),
        args: onlyTools(/^aimeat_memory_restore$/, ['key'], () => ({ owner_scope: true })),
        read: () => '/v1/memory/deleted',
    },
    {
        // Whose memory is asked: an agent of alice's, and an agent she does not have.
        name: 'agent of alice\'s as whose memory is read',
        make: async (w) => {
            const key = `ofagent.${w.S}`;
            await w.post('/v1/memory', w.aliceAgent.token, { key, value: { a: w.word }, visibility: 'private' });
            await w.post('/v1/memory', w.aliceAgent.token, { key: `${key}.b`, value: { a: w.word }, visibility: 'private' });
            await w.post(`/v1/memory/${key}.b`, w.aliceAgent.token, undefined, 'DELETE');
            return { real: w.aliceAgent.name, made: `n${turned(w.aliceAgent.name.slice(1))}` };
        },
        under: (p, m) => m === 'get' && ['/v1/memory', '/v1/memory/deleted', '/v1/memory/export', '/v1/memory/{key}', '/v1/home/agents', '/v1/prompts/build-app/agent/{name}'].includes(p),
        params: (w, id) => ({ key: `ofagent.${w.S}`, name: id }),
        query: (w, id) => ({ agent: `${id}#${w.aliceAt}`, owner: `${id}#${w.aliceAt}` }),
        fill: (_w, id) => ({ 'GET /v1/home/agents': { query: { agent: id } } }),
        args: () => null, read: (w) => `/v1/memory?agent=${encodeURIComponent(w.aliceAgent.gaii)}&prefix=ofagent.${w.S}`,
    },
    {
        name: 'context',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, {
                key: `context.trip${w.S}`, visibility: 'private',
                value: { title: `Trip ${w.word}`, summary: w.word, tags: ['trip'], core: `Closed core ${w.word}.`, references: [] },
            });
            return { real: `trip${w.S}`, made: `notrip${w.S}` };
        },
        under: (p) => p === '/v1/memory/context-check/{slug}', params: (_w, id) => ({ slug: id }),
        args: onlyTools(/^aimeat_context_check$/, ['context']),
        read: (w) => `/v1/memory/context.trip${w.S}`,
    },
    {
        name: 'file by its key',
        make: async (w) => {
            const key = `mine/${w.S}.txt`;
            await w.post('/v1/storage', w.alice.token, { key, data: Buffer.from(w.word).toString('base64'), mime_type: 'text/plain', visibility: 'private' });
            return { real: key, made: `none/${w.S}.txt` };
        },
        under: (p, m) => p.startsWith(FILE) || p === '/v1/storage/{key}/visibility' || (p === '/v1/ai/transcribe' && m === 'post'),
        params: (_w, id) => ({ key: id }),
        fill: (_w, id) => ({
            'PATCH /v1/memory/files/{key}/visibility': { body: { visibility: 'owner' } }, 'PATCH /v1/storage/{key}/visibility': { body: { visibility: 'owner' } },
            'PATCH /v1/memory/files/{key}': { body: { tags: ['x'] } }, 'POST /v1/ai/transcribe': { body: { storage_key: id } },
        }),
        args: () => null, read: (_w, id) => `/v1/storage/${encodeURIComponent(id)}`,
    },
    {
        // A key under `organism.<id>.` is read and written by that organism's members only.
        name: 'organism in a memory key',
        make: async (w) => {
            const real = await makeOrganism(w, `Keyed ${w.word}`, CLOSED);
            const made = await w.post(`/v1/organisms/${real}/workspaces`, w.alice.token, { name: `Keyed work ${w.word}`, manifest: {
                manifestVersion: '1.0', name: `Keyed work ${w.word}`, kind: 'project', status: 'active',
                objectTypes: [{ name: 'request', description: w.word, schemaRef: 'schema:request@1', namespace: 'shared.requests', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: false, mode: 'records' }],
            } });
            w.memo.set('keyedWork', made.workspace?.id ?? made.id ?? made.ws);
            await w.post('/v1/memory', w.alice.token, { key: `organism.${real}.note`, value: { a: w.word } });
            await w.post(`/v1/memory/organism.${real}.note/schema`, w.alice.token, { schema: { type: 'object', description: w.word }, apply_to: 'exact', schema_mode: 'open' }, 'PUT');
            return { real, made: randomUUID() };
        },
        under: (p, m) => p.startsWith(RECORD) || ['/v1/memory/history/{key}', '/v1/memory/cors/{key}', '/v1/memory/copy'].includes(p) || (p === '/v1/memory')
            || (['/v1/memory/bulk', '/v1/memory/import', '/v1/memory/bulk-delete'].includes(p) && m === 'post')
            || ['/v1/prompts/ai-instructions', '/v1/home/agents/choices/spaces'].includes(p),
        params: (_w, id) => ({ key: `organism.${id}.note` }),
        query: (w, id) => ({ organism: id, organism_id: id, workspace_id: w.memo.get('keyedWork') ?? '' }),
        fill: (_w, id) => {
            const key = `organism.${id}.note`;
            const entries = [{ key, value: { a: 'x' } }];
            return {
                'GET /v1/memory': { query: { prefix: `organism.${id}.` } },
                'POST /v1/memory': { body: { key, value: { a: 'x' } } },
                'PUT /v1/memory/{key}': { body: { value: { a: 'x' }, version: 1 } }, 'PATCH /v1/memory/{key}': { body: { patch: { a: 'x' } } },
                'POST /v1/memory/bulk': { body: { entries } }, 'POST /v1/memory/import': { body: { entries } }, 'POST /v1/memory/bulk-delete': { body: { keys: [key] } },
                'POST /v1/memory/copy': { body: { source_gaii: _w.aliceAt, key } },
                'PUT /v1/memory/{key}/schema': { body: { schema: { type: 'object' }, apply_to: 'exact', schema_mode: 'open' } },
                'PUT /v1/memory/cors/{key}': { body: { allowed_origins: ['https://bob.example'] } },
            };
        },
        args: (_w, props, id, tool) => (/^aimeat_memory_(read|delete|history|hands|restore|write)$/.test(tool)
            ? { ...pick(props, `organism.${id}.note`, ['key']), ...('owner_scope' in props ? { owner_scope: true } : {}), ...('value' in props ? { value: { a: 'x' } } : {}) }
            : tool === 'aimeat_memory_list' ? { prefix: `organism.${id}.` } : null),
        read: (_w, id) => `/v1/memory/organism.${id}.note`,
        blind: [
            { what: /^POST \/v1\/memory\/bulk$/, why: 'A bulk write takes no organism key, and says so before it looks the organism up.' },
            { what: /^PUT \/v1\/memory\/cors\/\{key\}$/, why: 'It looks the key up in the caller\'s own memory, where no organism record is.' },
        ],
        designed: [
            { what: /^(person|agent|signed out): (GET|DELETE) \/v1\/memory\/\{key\}\/schema$/, why: 'services/schema-lock/shown.ts: "READING ONE LOCK by its key is not narrowed: a program that writes a record needs its shape, also without a sign-in, and it names the key already". The delete names the lock that the read shows.' },
        ],
    },
    {
        // Everybody asks on a record and a file of their own, which stand under the same key.
        name: 'organism as an audience',
        make: async (w) => {
            for (const token of [w.alice.token, w.bob.token, w.carolAgent.token]) {
                await w.post('/v1/memory', token, { key: `shown.${w.S}`, value: { a: 1 }, visibility: 'private' });
                await w.post('/v1/storage', token, { key: `shown/${w.S}.txt`, data: 'eA==', mime_type: 'text/plain', visibility: 'private' });
            }
            return { real: await makeOrganism(w, `Shown to ${w.word}`, CLOSED), made: randomUUID() };
        },
        under: (p, m) => (m === 'post' && ['/v1/memory', '/v1/memory/bulk', '/v1/memory/files', '/v1/storage', '/v1/storage/upload/init'].includes(p))
            || (m === 'put' && p === RECORD) || (m === 'patch' && [RECORD, '/v1/memory/files/{key}/visibility', '/v1/storage/{key}/visibility'].includes(p)),
        params: (w) => ({ key: `shown/${w.S}.txt` }), body: (_w, id) => ({ visibility: `organism:${id}` }),
        fill: (w, id) => {
            const visibility = `organism:${id}`;
            const file = { key: `shown/${w.S}.b.txt`, mime_type: 'text/plain', visibility };
            const record = { params: { key: `shown.${w.S}` } };
            return {
                'POST /v1/memory': { body: { key: `shown.${w.S}.b`, value: { a: 1 }, visibility } }, 'POST /v1/memory/bulk': { body: { entries: [{ key: `shown.${w.S}.c`, value: { a: 1 }, visibility }] } },
                'PUT /v1/memory/{key}': { ...record, body: { value: { a: 2 }, visibility, version: 1 } }, 'PATCH /v1/memory/{key}': { ...record, body: { patch: { a: 3 }, visibility } },
                'POST /v1/memory/files': { body: { ...file, content: 'eA==' } }, 'POST /v1/storage': { body: { ...file, data: 'eA==' } },
                'POST /v1/storage/upload/init': { body: { ...file, chunk_size: 1024 * 1024, total_chunks: 1 } },
            };
        },
        args: (w, props, id, tool) => (/^aimeat_(memory_write|storage_upload)$/.test(tool) && 'visibility' in props
            ? { key: `shown.${w.S}.t`, visibility: `organism:${id}`, ...('value' in props ? { value: { a: 1 } } : {}), ...('content' in props ? { content: 'x' } : {}), ...('data' in props ? { data: 'eA==' } : {}) } : null),
        read: (_w, id) => `/v1/organisms/${id}`,
    },
    {
        name: 'generator project',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, { key: `generator.gen${w.S}.project`, value: { name: w.word }, visibility: 'private' });
            return { real: `gen${w.S}`, made: `nogen${w.S}` };
        },
        under: (p) => p === '/v1/openrouter/complete', params: () => ({}), body: (_w, id) => ({ projectId: id, prompt: 'x', model: 'no/model' }), args: () => null,
        read: (w) => `/v1/memory/generator.gen${w.S}.project`,
    },
    {
        // Last: by now every closed thing of the suite holds the word, and a search by a stranger finds none of them.
        name: 'words of a closed thing',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, { key: `words.${w.S}`, value: { text: `Closed words, ${w.word}.` }, visibility: 'owner', tags: [w.word] });
            return { real: w.word, made: `gravelmoss${w.S}` };
        },
        under: (p, m) => m === 'get' && ['/v1/memory/discover', '/v1/memory'].includes(p), params: () => ({}),
        query: (_w, id) => ({ q: id, tags: id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_memory_list' ? { tags: [id] } : tool === 'aimeat_discover' ? { mode: 'find', q: id, scope: 'all' }
            : /^aimeat_(memory_search|contact_list|help_find)$/.test(tool) ? pick(props, id, ['query', 'q', 'question']) : null),
        read: (w) => `/v1/memory/words.${w.S}`,
        blind: [{ what: /^GET \/v1\/memory\/discover$/, why: 'It lists records that are open to everybody, and leaves a private one out for its owner too.' }],
    },
];
