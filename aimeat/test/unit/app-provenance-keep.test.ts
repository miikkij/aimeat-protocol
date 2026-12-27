/**
 * @file test/unit/app-provenance-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The published apps that state how their content was made keep doing it, and the publish
 *   check names the permission to a new one (services/app/provenance-keep-migration.ts,
 *   scope-needs.ts rule 'provenance-declare'; security review portion 38, F-716234f5ea).
 *
 *   An app that carried `ai_provenance` in a write needed no permission until 2026-12-23. The once-only
 *   step gives provenance:write to each app whose code does it and whose sign-in does not ask for it: on
 *   its allowance and its live grants, and nothing else. An app that only passes on the id of a record
 *   the node made, or reads a record, gets nothing, because it needs nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-provenance-keep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { keepProvenanceForAppsOnce, APP_PROVENANCE_KEEP_KEY } from '../../src/services/app/provenance-keep-migration.js';
import { readAppScopeAllowance, writeAppScopeAllowance, APP_SCOPE_ALLOWANCE_SPEC } from '../../src/services/app-record/scope-allowance-store.js';
import { undeclaredScopeNeeds } from '../../src/services/app/scope-needs.js';
import { readAccountEvents } from '../../src/services/account/events.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';

const NODE_ID = 'aimeat-app-provenance-keep';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE_ID}`;
const WORD = 'provenance:write';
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
const page = (code: string, scopes = 'memory:write'): string =>
    `<html><head>${scopes ? `<meta name="aimeat-scopes" content="${scopes}">` : ''}<script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`;
const allowance = (app: string) => readAppScopeAllowance(storage, `${OWNER}/${app}`);

const IN_BODY = "session.fetch('/v1/memory', { method: 'POST', body: JSON.stringify({ key: k, value: v, ai_provenance: { level: 'assisted' } }) });";
const QUOTED = "const body = { \"key\": k, \"value\": v, \"ai_provenance\": { \"level\": \"original\" } };";
const SHORTHAND = 'const ai_provenance = how(v); const body = { key: k, value: v, ai_provenance };';
const SET = "const body = { key: k, value: v }; if (reviewed) body.ai_provenance = { level: 'original' };";
const BY_ID = "await AIMEAT.data.set(k, answer.content, { ai_provenance_id: answer.provenance_id });";
const READS = "const how = rec.ai_provenance ? rec.ai_provenance.record.level : 'unstated'; if (rec.ai_provenance === null) hide();";

beforeAll(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
    await publish('body.html', page(IN_BODY));
    await grant('g-body', 'body.html', ['memory:write']);
    await publish('quoted.html', page(QUOTED));
    await grant('g-narrowed', 'quoted.html', ['memory:write']);
    await storage.updateAppGrant('g-narrowed', { scopesFixedAt: past } as never);
    await publish('shorthand.html', page(SHORTHAND));
    await publish('set.html', page(SET));
    await publish('default.html', page(IN_BODY, ''));
    await publish('byid.html', page(BY_ID));
    await publish('reads.html', page(READS));
    await publish('declares.html', page(IN_BODY, `memory:write ${WORD}`));
    await publish('removed.html', page(IN_BODY));
    await writeAppScopeAllowance(storage, { spec: APP_SCOPE_ALLOWANCE_SPEC, appId: `${OWNER}/removed.html`, words: [], removed: [WORD], evidence: [], at: past });
}, 60_000);

describe('the publish check', () => {
    const missing = (code: string, scopes?: string) => undeclaredScopeNeeds(page(code, scopes), [], { publish: true }).missing;
    it('names provenance:write to an app that states how its content was made, and to no other', () => {
        expect(missing(IN_BODY)).toContain(WORD);
        expect(missing(QUOTED)).toContain(WORD);
        expect(missing(IN_BODY, `memory:write ${WORD}`)).not.toContain(WORD);
        for (const code of [BY_ID, READS]) expect(missing(code)).not.toContain(WORD);
    });
});

describe('the once-only step', () => {
    it('gives the permission to each app that states it and does not ask, and to nothing else', async () => {
        const startedAt = new Date().toISOString();
        await publish('fresh.html', page(IN_BODY), new Date(Date.now() + 1000).toISOString());
        const r = await keepProvenanceForAppsOnce(storage, config, { existedBefore: startedAt });
        expect(r.ran).toBe(true);
        expect(r.apps.map(a => [a.appId.split('/')[1], a.words]).sort()).toEqual(
            ['body.html', 'default.html', 'quoted.html', 'set.html', 'shorthand.html'].map(f => [f, [WORD]]));
        expect((await storage.getAppGrant('g-body'))!.scopes).toEqual(['memory:write', WORD]);
        // A grant its holder narrowed by hand is the holder's to widen.
        expect((await storage.getAppGrant('g-narrowed'))!.scopes).toEqual(['memory:write']);
        expect((await allowance('removed.html'))!.words).toEqual([]);
        for (const app of ['byid.html', 'reads.html', 'declares.html', 'fresh.html']) expect(await allowance(app), app).toBeNull();
    });

    it('tells the owner and the operator, and runs once', async () => {
        const kept = (await readAccountEvents(storage, GHII)).filter(e => e.kind === 'app_scope_words_kept');
        expect(kept.map(e => e.subject)).toEqual([APP_PROVENANCE_KEEP_KEY]);
        const { items } = await listSecurityIncidents(storage, config);
        expect(items.find(i => i.type === 'scope_words_kept')!.detail).toContain(`${OWNER}/body.html`);
        await publish('later.html', page(IN_BODY));
        expect((await keepProvenanceForAppsOnce(storage, config)).ran).toBe(false);
        expect(await allowance('later.html')).toBeNull();
    });
});
