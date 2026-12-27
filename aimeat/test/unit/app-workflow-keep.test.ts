/**
 * @file test/unit/app-workflow-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The published apps whose workflows delete earlier output or read a list or a loop condition
 *   from a record keep doing it (services/app/workflow-keep-migration.ts, scope-needs.ts rule
 *   'workflow-records'; security review portion 39, F-540bfd58ab, F-7ceb6034d2): the once-only step gives
 *   memory:delete and memory:read to the apps whose code saves such a workflow and whose sign-in does not
 *   ask for them, on the allowance and the live grants, and nothing to any other app.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-workflow-keep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { keepWorkflowRecordsForAppsOnce, APP_WORKFLOW_KEEP_KEY } from '../../src/services/app/workflow-keep-migration.js';
import { readAppScopeAllowance, writeAppScopeAllowance, APP_SCOPE_ALLOWANCE_SPEC } from '../../src/services/app-record/scope-allowance-store.js';
import { undeclaredScopeNeeds } from '../../src/services/app/scope-needs.js';
import { readAccountEvents } from '../../src/services/account/events.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';

const NODE_ID = 'aimeat-app-workflow-keep';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE_ID}`;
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
const page = (code: string, scopes = 'workflow:write'): string =>
    `<html><head><meta name="aimeat-scopes" content="${scopes}"><script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`;
const allowance = (app: string) => readAppScopeAllowance(storage, `${OWNER}/${app}`);

const FRESH = "await AIMEAT.workflows.save('daily', { title: 'Daily', fresh: true, steps });";
const FRESH_SET = "const def = { steps }; def.fresh = true; session.fetch('/v1/workflows/daily', { method: 'PUT', body: JSON.stringify(def) });";
const LIST = "await AIMEAT.workflows.save('each', { steps: [{ id: 'one', for_each: { from_key: 'orders.open', as: 'order', max: 5 } }] });";
const LOOP = "await AIMEAT.workflows.save('loop', { steps, loops: [{ id: 'l', kind: 'while', first: 'a', last: 'b', while: { kind: 'deterministic', key: 'draft.state', op: 'exists' } }] });";
const PLAIN = "await AIMEAT.workflows.save('plain', { fresh: false, steps }); while (busy) { await wait(); }";
const ELSEWHERE = 'const cache = { fresh: true, from_key: 1 }; for_each(items); show(cache);';

beforeAll(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
    for (const [f, code] of Object.entries({ fresh: FRESH, freshset: FRESH_SET, list: LIST, loop: LOOP, plain: PLAIN, elsewhere: ELSEWHERE })) {
        await publish(`${f}.html`, page(code));
    }
    await publish('declares.html', page(FRESH + LIST, 'workflow:write memory:read memory:delete'));
    await publish('removed.html', page(FRESH));
    await writeAppScopeAllowance(storage, { spec: APP_SCOPE_ALLOWANCE_SPEC, appId: `${OWNER}/removed.html`, words: [], removed: ['memory:delete'], evidence: [], at: past });
    await storage.createAppGrant({
        grantId: 'g-fresh', app: `${OWNER}/fresh.html`, appName: 'fresh.html', appOrigin: 'https://x.node.test', owner: OWNER, gaii: GHII,
        scopes: ['workflow:write'], refreshTokenHash: null, createdAt: past, lastUsedAt: null, revoked: false,
    } as never);
}, 60_000);

describe('the publish check', () => {
    const missing = (code: string) => undeclaredScopeNeeds(page(code), [], { publish: true }).missing;
    it('names memory:read to an app whose workflow reads a list or a condition, and memory:delete to none', () => {
        expect([LIST, LOOP].map(missing)).toEqual([['memory:read'], ['memory:read']]);
        // Whether fresh needs memory:delete depends on the whole definition, so the save says it.
        for (const code of [FRESH, FRESH_SET, PLAIN, ELSEWHERE]) expect(missing(code), code).toEqual([]);
    });
});

describe('the once-only step', () => {
    it('gives each app the words its workflows need, and nothing to another app', async () => {
        const startedAt = new Date().toISOString();
        await publish('later.html', page(FRESH), new Date(Date.now() + 1000).toISOString());
        const r = await keepWorkflowRecordsForAppsOnce(storage, config, { existedBefore: startedAt });
        expect(r.ran).toBe(true);
        expect(r.apps.map(a => [a.appId.split('/')[1], a.words]).sort()).toEqual([
            ['fresh.html', ['memory:delete']], ['freshset.html', ['memory:delete']], ['list.html', ['memory:read']], ['loop.html', ['memory:read']],
        ]);
        expect((await storage.getAppGrant('g-fresh'))!.scopes).toEqual(['workflow:write', 'memory:delete']);
        // A word the app's owner removed is not given back.
        expect((await allowance('removed.html'))!.words).toEqual([]);
        for (const app of ['plain.html', 'elsewhere.html', 'declares.html', 'later.html']) expect(await allowance(app), app).toBeNull();
    });

    it('tells the owner and the operator, and runs once', async () => {
        const kept = (await readAccountEvents(storage, GHII)).filter(e => e.kind === 'app_scope_words_kept');
        expect(kept.map(e => e.subject)).toEqual([APP_WORKFLOW_KEEP_KEY]);
        const { items } = await listSecurityIncidents(storage, config);
        expect(items.find(i => i.type === 'scope_words_kept')!.detail).toContain(`${OWNER}/fresh.html (memory:delete)`);
        await publish('second.html', page(FRESH));
        expect((await keepWorkflowRecordsForAppsOnce(storage, config)).ran).toBe(false);
        expect(await allowance('second.html')).toBeNull();
    });
});
