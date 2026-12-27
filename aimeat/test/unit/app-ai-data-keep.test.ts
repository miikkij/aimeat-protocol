/**
 * @file test/unit/app-ai-data-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two once-only steps that keep the uses of ai:use from before 2026-12-22 working, and
 *   the publish check that reads the same calls.
 *
 *   An AI call that reads a stored file, or stores its answer over a file or a record that exists, asks
 *   the permission of that content beside ai:use since then (services/ai/use-reach.ts).
 *
 *   - A published app whose code makes such calls and does not ask for the permission gets it on its
 *     allowance and its live grants (services/app/ai-data-keep-migration.ts): storage:read for a stored
 *     file, storage:write for a picture's key, memory:write for a job's result key.
 *   - Nothing for an app without such a call, one that declares the permission, one whose owner removed
 *     it, or one published after the step began. An app that names memory records gets no memory:read:
 *     an AI call reads those on ai:use alone, as before.
 *   - An ai or function schedule an app or an agent made before stores its answer as before until its
 *     input changes (services/schedule/ai-read.ts keepAiScheduleWordsOnce).
 *   - A record the person writes between the check and the write is not replaced
 *     (services/schedule/ai-job.ts writeScheduleAnswer).
 *   - Both steps run once per node.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-ai-data-keep.test.ts
 * @version-history
 *   2026-12-24 — The step of its own that keeps memory:read for the apps and the app schedules that name
 *     records as AI input (services/app/ai-record-keep-migration.ts; F-a2e515a103).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33, F-c06a8d99f2, F-2ab1206f01, F-3b733d9785).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { keepAiDataForAppsOnce, APP_AI_DATA_KEEP_KEY } from '../../src/services/app/ai-data-keep-migration.js';
import { keepAiRecordsForAppsOnce, APP_AI_RECORD_KEEP_KEY } from '../../src/services/app/ai-record-keep-migration.js';
import { readAppScopeAllowance, writeAppScopeAllowance, APP_SCOPE_ALLOWANCE_SPEC } from '../../src/services/app-record/scope-allowance-store.js';
import { undeclaredScopeNeeds } from '../../src/services/app/scope-needs.js';
import { readAccountEvents } from '../../src/services/account/events.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { aiScheduleAnswerRefusal, aiScheduleFireViewer, aiScheduleInputRefusal, keepAiScheduleWordsOnce, keepAppAiScheduleRecordsOnce } from '../../src/services/schedule/ai-read.js';
import { writeScheduleAnswer } from '../../src/services/schedule/ai-job.js';
import { scheduleActor, type ScheduleActor } from '../../src/services/schedule/actor.js';

const NODE_ID = 'aimeat-app-ai-data-keep';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE_ID}`;
const AGENT = `helper#${GHII}`;
const AI_ONLY = '<meta name="aimeat-scopes" content="ai:use">';
const past = new Date(Date.now() - 3_600_000).toISOString();

let storage: Storage;
let config: AimeatConfig;

async function publish(filename: string, html: string, createdAt = past): Promise<void> {
    const data = Buffer.from(html);
    await storage.createApp({
        ownerGaii: GHII, ownerName: OWNER, filename, versionNumber: 1,
        manifest: { name: filename.replace('.html', ''), description: 'd', version: '1.0.0', author: OWNER, category: 'tool', tags: [] } as never,
        mimeType: 'text/html', size: data.length, data, createdAt,
    });
}
async function grant(id: string, app: string, scopes: string[]): Promise<void> {
    await storage.createAppGrant({
        grantId: id, app: `${OWNER}/${app}`, appName: app, appOrigin: 'https://x.node.test', owner: OWNER, gaii: GHII,
        scopes, refreshTokenHash: null, createdAt: past, lastUsedAt: null, revoked: false,
    } as never);
}
const page = (code: string, meta = AI_ONLY): string =>
    `<html><head>${meta}<script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`;
const allowance = (app: string) => readAppScopeAllowance(storage, `${OWNER}/${app}`);

const FILE = "const a = await AIMEAT.ai.complete({ prompt: 'Read it.', files: [{ storage_key: k }] });";
const FILE_REST = "session.fetch('/v1/ai/transcribe', { method: 'POST', body: JSON.stringify({ storage_key: k }) });";
const PICTURE = "await AIMEAT.ai.image({ prompt: p, storage_key: 'covers/' + id + '.png' });";
const JOB = "await AIMEAT.ai.job.start({ prompt: 'Summarise.', input_keys: ['notes.today'], result_key: 'report.latest' });";
const AUDIO_JOB = "await AIMEAT.ai.job.start({ op: 'transcribe', audio_key: k, result_key: 'heard.' + id });";
const PLAIN = "await AIMEAT.ai.complete({ prompt: 'Say hello.' });";

beforeAll(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
    await storage.createAgent({
        name: 'helper', owner: OWNER, gaii: AGENT, publicKey: 'pk-helper', trustScore: 50, morselBalance: 0, capabilities: [],
        defaultScopes: ['ai:use', 'schedule:write', 'memory:read-as-owner'], createdAt: past, lastSeen: past,
    } as never);

    await publish('file.html', page(FILE));
    await grant('g-file', 'file.html', ['ai:use']);
    await publish('filerest.html', page(FILE_REST));
    await publish('picture.html', page(PICTURE));
    await publish('job.html', page(JOB));
    await grant('g-job', 'job.html', ['ai:use']);
    await publish('audiojob.html', page(AUDIO_JOB));
    await publish('plain.html', page(PLAIN));
    await publish('declares.html', page(FILE, '<meta name="aimeat-scopes" content="ai:use storage:read">'));
    await publish('default.html', page(`${FILE} ${JOB}`, ''));
    await publish('removed.html', page(FILE));
    await writeAppScopeAllowance(storage, {
        spec: APP_SCOPE_ALLOWANCE_SPEC, appId: `${OWNER}/removed.html`, words: [], removed: ['storage:read'], evidence: [], at: past,
    });
}, 60_000);

describe('the publish check reads an AI call that names a stored file', () => {
    it('names storage:read for a stored audio file, and nothing for a call without one', () => {
        expect(undeclaredScopeNeeds(page(FILE_REST), [], { publish: true }).missing).toContain('storage:read');
        expect(undeclaredScopeNeeds(page(AUDIO_JOB), [], { publish: true }).missing).toContain('storage:read');
        const plain = undeclaredScopeNeeds(page(PLAIN), [], { publish: true }).missing;
        for (const word of ['storage:read', 'storage:write', 'memory:write', 'memory:read']) expect(plain).not.toContain(word);
        expect(undeclaredScopeNeeds(page(FILE_REST, '<meta name="aimeat-scopes" content="ai:use storage:read">'), [], { publish: true }).missing).not.toContain('storage:read');
    });
});

describe('the data permissions of published apps whose AI calls name stored content', () => {
    it('gives each app the permission its calls ask, and to nothing else', async () => {
        const startedAt = new Date().toISOString();
        await publish('fresh.html', page(FILE), new Date(Date.now() + 1000).toISOString());
        const r = await keepAiDataForAppsOnce(storage, config, { existedBefore: startedAt });
        expect(r.ran).toBe(true);
        expect(r.apps.map(a => [a.appId.split('/')[1], [...a.words].sort()]).sort()).toEqual([
            ['audiojob.html', ['memory:write', 'storage:read']],
            ['file.html', ['storage:read']],
            ['filerest.html', ['storage:read']],
            ['job.html', ['memory:write']],
            ['picture.html', ['storage:read', 'storage:write']],
        ]);
        expect((await storage.getAppGrant('g-file'))!.scopes).toEqual(['ai:use', 'storage:read']);
        expect((await storage.getAppGrant('g-job'))!.scopes).toEqual(['ai:use', 'memory:write']);
        expect((await allowance('removed.html'))!.words).toEqual([]);
        for (const app of ['plain.html', 'declares.html', 'default.html', 'fresh.html']) expect(await allowance(app), app).toBeNull();
    });

    it('tells the owner on the feed and the operator on the Security page', async () => {
        const kept = (await readAccountEvents(storage, GHII)).filter(e => e.kind === 'app_scope_words_kept');
        expect(kept.map(e => e.subject)).toEqual([APP_AI_DATA_KEEP_KEY]);
        const { items } = await listSecurityIncidents(storage, config);
        expect(items.find(i => i.type === 'scope_words_kept')!.detail).toContain(`${OWNER}/file.html (storage:read)`);
    });

    it('runs once', async () => {
        await publish('later.html', page(FILE));
        expect((await keepAiDataForAppsOnce(storage, config)).ran).toBe(false);
        expect(await allowance('later.html')).toBeNull();
    });
});

describe('memory:read for the published apps whose AI calls name records', () => {
    const DECIDE = "const o = { questions, keys: ['deals.q3'] }; await AIMEAT.decide.run.start(o);";
    const DECIDE_ITEMS = 'await AIMEAT.decide.run.start({ questions, items });';
    const SCHEDULE = "await session.fetch('/v1/schedules', { method: 'POST', body: JSON.stringify({ kind: 'ai', prompt: p, input_keys: ['notes.today'] }) });";

    it('gives memory:read to each app whose calls name a record, and to nothing else', async () => {
        await publish('decides.html', page(DECIDE));
        await publish('rows.html', page(DECIDE_ITEMS));
        await publish('timed.html', page(SCHEDULE));
        await publish('reader.html', page(JOB, '<meta name="aimeat-scopes" content="ai:use memory:read">'));
        await publish('refused.html', page(JOB));
        await writeAppScopeAllowance(storage, {
            spec: APP_SCOPE_ALLOWANCE_SPEC, appId: `${OWNER}/refused.html`, words: [], removed: ['memory:read'], evidence: [], at: past,
        });
        const startedAt = new Date().toISOString();
        await publish('newjob.html', page(JOB), new Date(Date.now() + 1000).toISOString());
        const r = await keepAiRecordsForAppsOnce(storage, config, { existedBefore: startedAt });
        expect(r.apps.map(a => [a.appId.split('/')[1], a.words]).sort()).toEqual([
            ['decides.html', ['memory:read']], ['job.html', ['memory:read']], ['timed.html', ['memory:read']],
        ]);
        // The live grant holds it, beside the word the earlier step gave the app.
        expect((await storage.getAppGrant('g-job'))!.scopes).toEqual(['ai:use', 'memory:write', 'memory:read']);
        expect((await allowance('job.html'))!.words).toEqual(expect.arrayContaining(['memory:write', 'memory:read']));
        expect((await allowance('refused.html'))!.words).toEqual([]);
        for (const app of ['rows.html', 'reader.html', 'newjob.html', 'plain.html']) expect(await allowance(app), app).toBeNull();
        expect((await readAccountEvents(storage, GHII)).map(e => e.subject)).toContain(APP_AI_RECORD_KEEP_KEY);
        expect((await keepAiRecordsForAppsOnce(storage, config)).ran).toBe(false);
    });

    it('the publish answer names it for the call itself', () => {
        for (const code of [JOB, SCHEDULE, "AIMEAT.decide.run.start({ questions, prefix: 'deals.' })"]) {
            expect(undeclaredScopeNeeds(page(code), [], { publish: true }).missing, code).toContain('memory:read');
        }
        expect(undeclaredScopeNeeds(page(DECIDE_ITEMS), [], { publish: true }).missing).not.toContain('memory:read');
    });
});

describe('the answer of a schedule an app or an agent made', () => {
    const job = (id: string, by: Partial<ScheduledJobRecord>, outputKey: string, over: Partial<ScheduledJobRecord> = {}): ScheduledJobRecord => ({
        id, name: id, type: 'ai', cron: '0 5 * * *', enabled: true, input: { prompt: 'x', outputKey }, createdAt: past, updatedAt: past,
        ownerScope: GHII, createdBy: GHII, ...by, ...over,
    } as ScheduledJobRecord);
    const byAgent = { createdBy: AGENT, createdByAgent: true };
    const byApp = { createdBy: GHII, createdByAgent: true, createdByApp: 'g-sched' };
    const refusal = async (j: ScheduledJobRecord, key: string) => {
        const actor = await scheduleActor(storage, j) as Extract<ScheduleActor, { ok: true }>;
        expect(actor.ok).toBe(true);
        return aiScheduleAnswerRefusal(storage, config, j, actor, GHII, key, await storage.getMemory(GHII, key));
    };
    const put = async (key: string, tags: string[] = []): Promise<void> => {
        const now = new Date().toISOString();
        await storage.setMemory({ key, ownerGaii: GHII, value: 'mine', visibility: 'private', tags, ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    };

    it('a schedule made before keeps storing over the person\'s record until its input changes; a new one does not', async () => {
        await grant('g-sched', 'plain.html', ['ai:use']);
        await put('notes.private');
        const before = [
            job('s-agent', byAgent, 'notes.private'), job('s-app', byApp, 'notes.private'),
            job('s-fn', byAgent, 'notes.private', { type: 'function' }), job('s-owner', {}, 'notes.private'),
        ];
        for (const j of before) await storage.createScheduledJob(j);
        const step = await keepAiScheduleWordsOnce(storage, config, { existedBefore: new Date().toISOString() });
        expect(step.ran).toBe(true);
        expect([...step.ids].sort()).toEqual(['s-agent', 's-app', 's-fn']);
        expect((await keepAiScheduleWordsOnce(storage, config)).ran).toBe(false);

        for (const j of before) expect(await refusal(j, 'notes.private'), j.id).toBeNull();
        expect(await refusal({ ...before[0], input: { prompt: 'changed', outputKey: 'notes.private' } }, 'notes.private')).toContain('memory:write-as-owner');
        expect(await refusal(job('s-new-agent', byAgent, 'notes.private'), 'notes.private')).toContain('memory:write-as-owner');
        expect(await refusal(job('s-new-app', byApp, 'notes.private'), 'notes.private')).toContain('memory:write');
    });

    it('a new key and the schedule\'s own earlier answer need no further permission', async () => {
        await put('sched.answer', ['scheduler', 'ai-output']);
        for (const by of [byAgent, byApp]) {
            expect(await refusal(job('s-new', by, 'sched.answer'), 'sched.answer')).toBeNull();
            expect(await refusal(job('s-new', by, 'sched.none'), 'sched.none')).toBeNull();
        }
    });

    /** The store, with `act` done once at the moment an answer is about to land. */
    const storeWith = (act: () => Promise<void>): Storage => {
        let done = false;
        return new Proxy(storage, {
            get(target, name) {
                const value = Reflect.get(target, name, target) as unknown;
                if (typeof value !== 'function') return value;
                if (name !== 'createMemoryIfAbsent' && name !== 'setMemoryIfVersion' && name !== 'setMemory') return value.bind(target);
                return async (...args: unknown[]) => {
                    if (!done) { done = true; await act(); }
                    return (value as (...a: unknown[]) => unknown).apply(target, args);
                };
            },
        });
    };
    const store = async (j: ScheduledJobRecord, key: string, over: Storage) => {
        const actor = await scheduleActor(storage, j) as Extract<ScheduleActor, { ok: true }>;
        const writer = { principal: actor.principal, targetGaii: GHII, scopes: [...actor.scopes], roles: [...actor.roles], ...(actor.appRef ? { app: actor.appRef } : {}) };
        return writeScheduleAnswer({ storage: over, config }, { job: j, actor, writer }, {
            key, value: 'the answer', visibility: 'private', tags: ['scheduler', 'ai-output'], ttlHours: null, authorisingScope: 'ai:use', ownerScoped: true, pipeline: `schedule:${j.id}`,
        });
    };

    it('a record the person writes between the check and the write stays, and the answer is refused', async () => {
        for (const [i, by] of [byAgent, byApp].entries()) {
            const key = `late.new.${i}`;
            const r = await store(job('s-late', by, key), key, storeWith(() => put(key)));
            expect(r).toMatchObject({ ok: false, message: expect.stringContaining('already holds a record') });
            expect((await storage.getMemory(GHII, key))!.value).toBe('mine');

            // The earlier answer there is replaced by the person's own record in the same moment.
            const again = `late.again.${i}`;
            await put(again, ['scheduler', 'ai-output']);
            const r2 = await store(job('s-late', by, again), again, storeWith(async () => {
                await storage.setMemory({ ...(await storage.getMemory(GHII, again))!, value: 'mine now', tags: [] });
            }));
            expect(r2.ok).toBe(false);
            expect((await storage.getMemory(GHII, again))!.value).toBe('mine now');
        }
    });

    it('an answer that may replace the record lands although another write came between', async () => {
        await put('late.owner');
        expect(await store(job('s-late-owner', {}, 'late.owner'), 'late.owner', storeWith(async () => {
            await storage.setMemory({ ...(await storage.getMemory(GHII, 'late.owner'))!, value: 'in between' });
        }))).toEqual({ ok: true });
        expect((await storage.getMemory(GHII, 'late.owner'))!.value).toBe('the answer');
    });

    it('the save asks the same of whoever saves the schedule', async () => {
        const input = { prompt: 'x', outputKey: 'notes.private' };
        const saver = { identity: GHII, owner: OWNER, isOwnerSession: false, scopes: ['ai:use', 'schedule:write'] };
        expect(await aiScheduleInputRefusal(storage, { ...saver, isApp: true, appGrant: 'g-sched' }, GHII, input, config))
            .toMatchObject({ status: 403, code: 'SCOPE_DENIED' });
        expect(await aiScheduleInputRefusal(storage, { ...saver, identity: AGENT, roles: ['agent'] }, GHII, input, config))
            .toMatchObject({ status: 403, code: 'SCOPE_DENIED' });
        expect(await aiScheduleInputRefusal(storage, { ...saver, isOwnerSession: true }, GHII, input, config)).toBeNull();
        expect(await aiScheduleInputRefusal(storage, { ...saver, isApp: true, appGrant: 'g-sched' }, GHII, { ...input, outputKey: 'sched.fresh' }, config)).toBeNull();
        // An app names the person's record as an AI input with memory:read beside ai:use.
        const names = { prompt: 'x', inputKeys: ['notes.private'] };
        expect(await aiScheduleInputRefusal(storage, { ...saver, isApp: true, appGrant: 'g-sched' }, GHII, names, config))
            .toMatchObject({ status: 403, code: 'SCOPE_DENIED', message: expect.stringContaining('memory:read') });
        expect(await aiScheduleInputRefusal(storage, { ...saver, scopes: ['ai:use', 'memory:read'], isApp: true, appGrant: 'g-sched' }, GHII, names, config)).toBeNull();
    });

    it('a schedule an app made before keeps reading its records until its input changes; a new one asks memory:read', async () => {
        const input = { prompt: 'x', inputKeys: ['notes.private'] };
        const viewerOf = async (j: ScheduledJobRecord) =>
            (await aiScheduleFireViewer(storage, config, j, await scheduleActor(storage, j) as Extract<ScheduleActor, { ok: true }>))?.lacks?.record;
        const old = job('r-app', byApp, 'x', { input });
        await storage.createScheduledJob(old);
        await storage.createScheduledJob(job('r-agent', byAgent, 'x', { input }));
        const step = await keepAppAiScheduleRecordsOnce(storage, config, { existedBefore: new Date().toISOString() });
        expect(step.ids).toContain('r-app');
        expect(step.ids).not.toContain('r-agent');
        expect(await viewerOf(old)).toBeUndefined();
        expect(await viewerOf({ ...old, input: { prompt: 'x', inputKeys: ['notes.other'] } })).toBe('memory:read');
        expect(await viewerOf(job('r-new', byApp, 'x', { input }))).toBe('memory:read');
    });
});
