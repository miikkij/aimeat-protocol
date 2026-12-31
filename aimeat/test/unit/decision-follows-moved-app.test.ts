/**
 * @file test/unit/decision-follows-moved-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Giving an app to another account does not take it out of a moderator's decision (security
 *   review portion 85, D-3). While a decision stands, the owner's offer and an accept answer 403
 *   DECIDED_BY_MODERATOR, also when the decision came after the offer or while the accept ran, and an
 *   erasure that gives the app to somebody deletes it instead. Where a decided app may move (operator
 *   custody, an organism's app, binding decisions off), its reports and decisions move with it: it stays
 *   hidden under its new name, and a moderator who shows it again finds it.
 *
 *   USE KEPT, beside each: with the decision withdrawn the same offer and accept work, and an app nobody
 *   decided against moves as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decision-follows-moved-app.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, D-3).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { hideApp } from '../../src/services/content-review/app-acts.js';
import { standingDecision } from '../../src/services/moderation/standing.js';
import { refreshWithheld, startWithheldSync, stopWithheldSync } from '../../src/services/moderation/withheld.js';
import { erasurePlanOf } from '../../src/services/app/transfer/erasure-plan.js';
import { acceptTransfer, offerTransfer, placeInCustody } from '../../src/services/app/transfer/service.js';
import { appWithheld, setWithheldState } from '../../src/storage/withheld-state.js';
import { newAppId } from '../../src/utils/app-id.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { decide } from '../helpers/decided.js';

requirePostgresWhenAsked('decision-follows-moved-app');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'moved-app-decision';
const FILE = 'notes.html';
const HELD = { ok: false, status: 403, code: 'DECIDED_BY_MODERATOR' };

describe.each(names)('%s', which => {
    let s: TestStorage, config: AimeatConfig, alice = '', bob = '', carol = '', appId = '';
    const deps = () => ({ storage: s, config });
    const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] } as never, NODE, s);
    const decision = (owner: string) => standingDecision(s, config, 'app', `${owner}/${FILE}`);
    const offer = () => offerTransfer(deps(), { caller: person(alice), appId, to: bob });
    const accept = () => acceptTransfer(deps(), { caller: person(bob), appId });

    beforeEach(async () => {
        setThisNodeId(NODE);
        s = storageOf(which);
        config = { ...loadConfig().config, nodeId: NODE, bindingDecisions: true, hideClosedContent: true } as AimeatConfig;
        const tag = randomUUID().slice(0, 8), at = new Date().toISOString();
        [alice, bob, carol] = ['alice', 'bob', 'carol'].map(n => `${n}${tag}`) as [string, string, string];
        for (const name of [alice, bob, carol]) {
            await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: name === carol ? ['owner', 'operator'] : ['owner'], createdAt: at });
            await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
        }
        await s.createApp({
            ownerGaii: `${alice}@${NODE}`, ownerName: alice, filename: FILE, versionNumber: 1,
            manifest: { name: FILE, description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: alice, usesCortex: [] },
            mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at,
        });
        appId = (await s.ensureAppIdentity({ ownerGhii: `${alice}@${NODE}`, ownerName: alice, filename: FILE, appId: newAppId(), createdAt: at })).appId;
        await startWithheldSync(s, config);
    });
    afterEach(() => { stopWithheldSync(); setWithheldState([], [], [], false); setThisNodeId(null); });

    it('the owner offers a decided app to nobody, and gives it on once the decision is withdrawn', async () => {
        const flagId = await decide(s, 'app', `${alice}/${FILE}`, { contentOwner: `${alice}@${NODE}` });
        const out = await offer();
        expect(out).toMatchObject(HELD);
        expect((out as { message: string }).message).toContain(flagId);
        await s.updateFlag(flagId, { status: 'dismissed' });
        expect(await offer()).toMatchObject({ ok: true });
        expect(await accept()).toMatchObject({ ok: true, app: `${bob}/${FILE}`, failed: [] });
        expect((await s.getAppByOwnerName(bob, FILE))?.filename).toBe(FILE);
    });

    it('an accept moves nothing when the decision came after the offer, and tells the recipient no reason', async () => {
        expect(await offer()).toMatchObject({ ok: true });
        const flagId = await decide(s, 'app', `${alice}/${FILE}`, { contentOwner: `${alice}@${NODE}`, reviewNote: 'words for the owner' });
        const out = await accept();
        expect(out).toMatchObject(HELD);
        expect((out as { message: string }).message).not.toContain('words for the owner');
        expect((await s.getAppIdentity(appId))?.ownerName).toBe(alice);
        // The offer waits, and works when the decision is withdrawn.
        await s.updateFlag(flagId, { status: 'dismissed' });
        expect(await accept()).toMatchObject({ ok: true });
    });

    it('an accept moves nothing when the decision came while it ran', async () => {
        expect(await offer()).toMatchObject({ ok: true });
        const real = s.listApps.bind(s);
        let ran = false;
        s.listApps = (async (...args: Parameters<typeof real>) => {
            const out = await real(...args);
            if (!ran) { ran = true; await decide(s, 'app', `${alice}/${FILE}`, { contentOwner: `${alice}@${NODE}` }); }
            return out;
        }) as typeof s.listApps;
        try {
            expect(await accept()).toMatchObject(HELD);
        } finally { s.listApps = real; }
        expect(ran).toBe(true);
        expect((await s.getAppIdentity(appId))?.ownerName).toBe(alice);
        expect(await s.getAppByOwnerName(bob, FILE)).toBeNull();
    });

    it('a decided app in operator custody and on to its next owner stays decided against, under each name', async () => {
        const flagId = await decide(s, 'app', `${alice}/${FILE}`, { contentOwner: `${alice}@${NODE}` });
        await refreshWithheld();
        const app = (await s.getAppIdentity(appId))!;
        config.appCustodyAccount = carol;
        expect(await placeInCustody(deps(), app, `system@${NODE}`)).toMatchObject({ holder: carol, failed: [] });
        expect(await decision(alice)).toBeNull();
        expect(await decision(carol)).toMatchObject({ id: flagId, contentOwner: `${carol}@${NODE}` });
        expect(appWithheld(carol, FILE)).toBe(true);
        expect(await offerTransfer(deps(), { caller: callerFromAuth({ sub: carol, owner: carol, roles: ['owner', 'operator'], scopes: [] } as never, NODE, s), appId, to: bob })).toMatchObject({ ok: true });
        expect(await accept()).toMatchObject({ ok: true, failed: [] });
        expect(await decision(bob)).toMatchObject({ id: flagId });
        expect(appWithheld(bob, FILE)).toBe(true);
    });

    it('with binding decisions off a decided app moves as before, stays hidden, and a moderator shows it again', async () => {
        config.bindingDecisions = false;
        const auth = { sub: carol, owner: carol, roles: ['owner', 'operator'] };
        const hidden = await hideApp(deps(), auth, { owner: alice, filename: FILE, by: carol, reason: 'the pictures', hidden: true });
        expect(hidden).toMatchObject({ ok: true });
        const flagId = await decide(s, 'app', `${alice}/${FILE}`, { contentOwner: `${alice}@${NODE}` });
        await refreshWithheld();
        expect(await offer()).toMatchObject({ ok: true });
        expect(await accept()).toMatchObject({ ok: true, failed: [] });
        expect(appWithheld(bob, FILE)).toBe(true);
        expect(await s.getFlag(flagId)).toMatchObject({ targetId: `${bob}/${FILE}`, status: 'actioned', contentOwner: `${bob}@${NODE}`, flaggedBy: 'bob' });
        expect((await s.getAppByOwnerName(bob, FILE))?.operatorHidden).toBe(true);
        config.bindingDecisions = true;
        expect(await hideApp(deps(), auth, { owner: bob, filename: FILE, by: carol, hidden: false })).toMatchObject({ ok: true });
        await refreshWithheld();
        expect(appWithheld(bob, FILE)).toBe(false);
        expect((await s.getAppByOwnerName(bob, FILE))?.operatorHidden).toBeFalsy();
    });

    it('an erasure deletes a decided app also when its owner chose somebody to give it to', async () => {
        const plan = async (choice: Parameters<typeof erasurePlanOf>[2]) => (await erasurePlanOf(deps(), `${alice}@${NODE}`, choice))[0];
        expect(await plan({ [FILE]: { give: bob } })).toMatchObject({ will: 'give', give_to: bob, chosen: true });
        await decide(s, 'app', `${alice}/${FILE}`, { contentOwner: `${alice}@${NODE}` });
        const row = await plan({ [FILE]: { give: bob } });
        expect(row).toMatchObject({ will: 'delete', chosen: false });
        expect(row).not.toHaveProperty('give_to');
        expect(await plan({ [FILE]: 'operator' })).toMatchObject({ will: 'operator', chosen: true });
        config.bindingDecisions = false;
        expect(await plan({ [FILE]: { give: bob } })).toMatchObject({ will: 'give', give_to: bob });
    });
});
