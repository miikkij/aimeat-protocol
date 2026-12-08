/**
 * @file test/e2e-app-publish-game-content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what a game's publish says about its content and its engine, and for the
 *   public read every player's asset manifest rests on, through the real routes:
 *   - a page with a large JSON data block publishes with the inline-assets-and-data warning, and the
 *     same page with the data moved out publishes without it;
 *   - a page on the bare Phaser engine publishes with the game-without-phaser-base warning, and the
 *     same page on the base publishes without it;
 *   - a manifest the publisher wrote public is read with no credential at the address
 *     AIMEAT.data.getPublic() asks (what aimeat-assets load() does for a signed-out player), and a
 *     private one is not.
 *   Each warning is paired with the case that publishes clean, because a check that warns on a
 *   working app teaches people to stop reading hints.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-publish-game-content
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-pelien-sis-lt-kaikille-assets-luettelo-pelidata-tulostaulu-y).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';

const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');

/** A game page on the kit's stage frame, with what is under test put in where the arguments say. */
const gamePage = (filename: string, engine: string, extra: string) => [
    '<!DOCTYPE html><html lang="en"><head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">',
    `<meta name="aimeat-app" content="${filename}">`,
    '<meta name="aimeat-track" content="atelier">',
    '<meta name="aimeat-register" content="custom:game">',
    '<meta name="aimeat-scopes" content="memory:read memory:write">',
    '<meta name="aimeat-locales" content="en fi">',
    '<link rel="stylesheet" href="/lib/aimeat-atelier.css">',
    '</head><body>',
    extra,
    '<script src="/v1/libs/aimeat-auth.js"></' + 'script>',
    '<script src="/v1/libs/aimeat-data.js"></' + 'script>',
    '<script src="/v1/libs/aimeat-atelier.js"></' + 'script>',
    engine,
    '<script>',
    'var a = AIMEAT.atelier.app({ title: "Stars", look: "terminal", requireLogin: false, frame: "stage" });',
    '</' + 'script></body></html>',
].join('\n');

const BASE_LIB = '<script src="/v1/libs/aimeat-phaser.js"></' + 'script>';
const BARE_ENGINE = '<script src="/lib/phaser@4.min.js"></' + 'script>';
const bigJson = '<script type="application/json" id="campaign">' + JSON.stringify({ lines: 'x'.repeat(160 * 1024) }) + '</' + 'script>';

(async () => {
    console.log('\n── App publish: a game\'s content and its engine ──');
    const o = await registerOwner(BASE, `gamecontent${Date.now()}`);
    const auth = { Authorization: `Bearer ${o.token}` };
    const publish = (filename: string, html: string) => json('/v1/apps', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ filename, mime_type: 'text/html', content: b64(html), name: 'Stars', description: 'A game page the publish reads.' }),
    });
    const hints = (r: any, pitfall: string) => ((r.body?.data?.app_hints ?? []) as any[]).filter(h => h.pitfall === pitfall);

    await test('a page with 160 kB of JSON data inside it publishes with the inline-assets-and-data warning', async () => {
        const r = await publish(`inline${Date.now()}.html`, gamePage('inline.html', BASE_LIB, bigJson));
        assert(r.status === 201 || r.status === 200, `publish should succeed: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const h = hints(r, 'inline-assets-and-data');
        assert(h.length === 1, `expected the inline-assets-and-data hint: ${JSON.stringify(r.body?.data?.app_hints)}`);
        assert(String(h[0].message).includes('AIMEAT.assets.upload'), 'the hint must say where the content goes');
    });

    await test('the same page with its data moved out publishes without it', async () => {
        const r = await publish(`outside${Date.now()}.html`, gamePage('outside.html', BASE_LIB, ''));
        assert(r.status === 201 || r.status === 200, `publish should succeed: ${r.status}`);
        assert(hints(r, 'inline-assets-and-data').length === 0, `a page with no inline data must not warn: ${JSON.stringify(r.body?.data?.app_hints)}`);
    });

    await test('a game on the bare Phaser engine publishes with the game-without-phaser-base warning', async () => {
        const r = await publish(`bare${Date.now()}.html`, gamePage('bare.html', BARE_ENGINE, ''));
        assert(r.status === 201 || r.status === 200, `publish should succeed: ${r.status}`);
        const h = hints(r, 'game-without-phaser-base');
        assert(h.length === 1, `expected the game-without-phaser-base hint: ${JSON.stringify(r.body?.data?.app_hints)}`);
        assert(String(h[0].message).includes('/v1/libs/aimeat-phaser.js'), 'the hint must name the base');
    });

    await test('the same game on the base publishes without it', async () => {
        const r = await publish(`based${Date.now()}.html`, gamePage('based.html', BASE_LIB, ''));
        assert(hints(r, 'game-without-phaser-base').length === 0, `a game on the base must not warn: ${JSON.stringify(r.body?.data?.app_hints)}`);
    });

    const manifest = { spec: 'aimeat.assets.manifest/v1', app: 'stars', version: 1, base: '', data: { campaign: { file: '/v1/pub/x/stars/campaign.json' } } };
    const write = (key: string, visibility: string) => json('/v1/memory', {
        method: 'POST', headers: auth, body: JSON.stringify({ key, value: manifest, visibility }),
    });

    await test('a manifest the publisher wrote public is read with no credential, where every player\'s load() reads it', async () => {
        const w = await write('stars.assets', 'public');
        assert(w.status === 200 || w.status === 201, `write should succeed: ${w.status} ${JSON.stringify(w.body?.error)}`);
        const r = await json(`/v1/memory/${encodeURIComponent(o.ghii)}/stars.assets?soft=1`);
        assert(r.status === 200 && r.body?.ok, `anonymous read failed: ${r.status}`);
        assert(r.body?.data?.value?.data?.campaign?.file === manifest.data.campaign.file, `the manifest must come back whole: ${JSON.stringify(r.body?.data)}`);
    });

    await test('a private manifest is not read with no credential', async () => {
        await write('stars.private-assets', 'private');
        const r = await json(`/v1/memory/${encodeURIComponent(o.ghii)}/stars.private-assets?soft=1`);
        const value = r.body?.data?.value;
        assert(value == null, `a private record must not be readable anonymously: ${r.status} ${JSON.stringify(r.body?.data)}`);
    });

    await test('another owner cannot publish a draft into this owner\'s game, so the warnings are read only for its own builders', async () => {
        const game = `owned${Date.now()}.html`;
        await publish(game, gamePage(game, BASE_LIB, ''));
        const bob = await registerOwner(BASE, `gamecontentb${Date.now()}`);
        const r = await json(`/v1/apps/${encodeURIComponent(o.name)}/${encodeURIComponent(game)}/publish-draft`, {
            method: 'POST', headers: { Authorization: `Bearer ${bob.token}` }, body: JSON.stringify({}),
        });
        expectRefusal(r, 403);
    });

    finish();
})();
