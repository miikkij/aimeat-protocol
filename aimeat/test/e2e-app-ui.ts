/**
 * @file test/e2e-app-ui.ts
 * @description The Atelier mosaic pair end to end (TARGET-074): the catalogue is public and
 *   complete; the validator refuses with words and suggests the nearest real name; the layout is
 *   whole-value, versioned and restorable; reads are as public as the app; writes belong to the
 *   owner and refuse everyone else BY NAME. The refusal cases run first, because a gate that has
 *   never refused has never been tested.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-ui
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: the refused anonymous write leaves the layout at source none.
 *   v1.4.0 — 2026-11-27 — The catalogue carries `frames` (wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   v1.3.0 — 2026-10-30 — The read of an app not published yet answers the catalogue with no layout; the write still answers 404.
 *   v1.2.0 — 2026-09-05 — A block's `effect` and the ambient's `post` (wish-atelier-post-process-
 *     effects): a still under words validates, a picture effect on words refuses naming the hosts,
 *     a loud grade refuses with the matrix numbers and passes on a world, a misspelt knob and a
 *     number outside its bounds refuse with words, backdrop only on recolour, living motion
 *     pointed at the layer, a hero without a picture refused; the post chain's bounds; the
 *     catalogue's effects shelf and the three generators.
 *   v1.1.1 — 2026-09-05 — The APP fixture names a register (genre-nightfloor): an Atelier app
 *     without one is refused at publish now, and this suite is about arrangements, not the gate.
 *   v1.1.0 — 2026-09-05 — The layout's `ambient` field (a preset with its numbers, none, an
 *     invented one, a number outside the bounds, a field too loud for the palette page) and the
 *     catalogue's ambient shelf with the look sheets' idle layer (wish-atelier-ambient-visuals).
 *   v1.0.0 — 2026-08-27 — Initial (TARGET-074 phase 2).
 */
import { ownerSignIn } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

async function setupOwner(label: string) {
    const name = `ui${label}${Date.now()}`.toLowerCase();
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Ui', password: 'AppUiGate1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1500));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Ui', password: 'AppUiGate1234' }) });
    }
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'AppUiGate1234');
    assert(tok.status === 200 && tok.body?.data?.token, `auth/token ${tok.status}`);
    return { name, token: tok.body.data.token as string };
}

const APP = (filename: string) => [
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<meta name="aimeat-app" content="${filename}">`,
    '<meta name="aimeat-track" content="atelier">',
    '<meta name="aimeat-register" content="genre-nightfloor">',
    '<link rel="stylesheet" href="/lib/aimeat-atelier.css">',
    '</head><body><script src="/v1/libs/aimeat-atelier.js"></' + 'script></body></html>',
].join('\n');

const GOOD_LAYOUT = {
    v: 1,
    look: 'vivid',
    nav: 'tabs',
    blocks: [
        { id: 'top', component: 'hero', props: { title: 'Errands', sub: 'Kept moving' } },
        { id: 'kpis', component: 'statRow', props: { source: 'errands.stats' } },
        { id: 'items', component: 'list', props: { source: 'errands.item.', emptyTitle: 'No errands yet' } },
    ],
};

(async () => {
    console.log('\n── App UI (mosaic): the catalogue, the validator, and the versioned layout ──');

    const o = await setupOwner('o');
    const other = await setupOwner('x');
    const filename = `mosaic${Date.now()}.html`;

    await test('setup: publish the app the layout will belong to', async () => {
        const r = await json('/v1/apps', {
            method: 'POST', headers: auth(o.token),
            body: JSON.stringify({ filename, mime_type: 'text/html', content: b64(APP(filename)), name: 'Mosaic', description: 'Layout test app.' }),
        });
        assert(r.status === 201, `publish ${r.status}: ${JSON.stringify(r.body?.error)}`);
    });

    // ── The vocabulary ────────────────────────────────────────────────────────────────────────

    await test('the catalogue is public and carries the whole vocabulary', async () => {
        const r = await json('/v1/apps/ui/catalogue');
        assert(r.status === 200, `catalogue ${r.status}`);
        const cat = r.body.data.catalogue;
        const ids = cat.components.map((c: any) => c.id);
        for (const expected of ['hero', 'statRow', 'figure', 'list', 'cardGrid', 'table', 'searchBar', 'tabs', 'section', 'emptyState', 'timeline', 'mediaCard']) {
            assert(ids.includes(expected), `catalogue should carry ${expected} (got: ${ids.join(', ')})`);
        }
        const hero = cat.components.find((c: any) => c.id === 'hero');
        assert(hero.max_per_layout === 1, 'one focal point per layout is part of the vocabulary');
        assert(hero.props.title.required === true, 'a hero without a title is not a hero');
        assert(cat.nav_modes.includes('canvas') && cat.nav_modes.includes('deck'),
            'every navigation mode ships from day one (decided 2026-08-27)');
        assert(cat.looks.includes('vivid') && cat.looks.includes('flat'), 'the looks are part of the vocabulary');
        assert(sameJson(cat.frames, JSON.parse('[{"id":"pages"},{"id":"tool"},{"id":"stage"},{"id":"reading"}]')),
            `the page frames an app plan takes: ${JSON.stringify(cat.frames)}`);
    });

    await test('a reader says how much of the catalogue it wants: none for a page, the index for an AI, the named parts whole', async () => {
        const path = `/v1/apps/${o.name}/${filename}/ui`;
        const page = await json(`${path}?catalogue=none`);
        assert(page.status === 200 && !('catalogue' in page.body.data) && 'layout' in page.body.data,
            `a page gets the layout alone: ${JSON.stringify(Object.keys(page.body.data ?? {}))}`);
        const index = await json(`${path}?catalogue=index&detail=table,no-such-thing`);
        const cat = index.body.data.catalogue;
        assert(typeof cat.components.hero === 'string' && /Settings: title/.test(cat.components.hero), 'the index names each component on one line, with its setting names');
        assert(cat.detail?.table?.props && Object.keys(cat.detail.table.props).length > 0, 'a named component comes back whole');
        assert(JSON.stringify(cat.detail_unknown) === '["no-such-thing"]', `an unknown name is said: ${JSON.stringify(cat.detail_unknown)}`);
        // Printed the way the tool prints it, beside a layout: inside what one tool result carries.
        const printed = JSON.stringify((await json(`${path}?catalogue=index`)).body.data, null, 2).length;
        assert(printed < 20_000, `the index answer fits one tool result: ${printed} characters`);
        const whole = await json(path);
        assert(Array.isArray(whole.body.data.catalogue?.components), 'no parameter is the whole catalogue, as it always was');
    });

    // ── The validator: refusals with words, and the nearest real name ─────────────────────────

    const validate = (layout: unknown) => json('/v1/apps/ui/validate', {
        method: 'POST', headers: auth(o.token), body: JSON.stringify({ layout }),
    });

    await test('the catalogue carries the layout presets, and EVERY preset validates as-is', async () => {
        const r = await json('/v1/apps/ui/catalogue');
        const presets = r.body.data.catalogue.layouts;
        assert(Array.isArray(presets), 'the catalogue must carry layouts');
        const ids = presets.map((p: any) => p.id);
        for (const expected of ['cover', 'dashboard', 'browse', 'work-queue', 'story-deck', 'guided-flow']) {
            assert(ids.includes(expected), `layouts should carry ${expected} (got: ${ids.join(', ')})`);
        }
        // A preset that stopped validating would be teaching a shape the node refuses — run each
        // through the same dry-run door a builder uses, placeholders unreplaced.
        for (const preset of presets) {
            const v = await validate(preset.layout);
            assert(v.status === 200 && v.body.data.ok === true,
                `preset "${preset.id}" must validate as-is: ${v.body.data.message ?? v.status}`);
        }
    });

    await test('a block span composes the grid — validated, with the nearest name on a typo', async () => {
        const bad = await validate({ v: 1, blocks: [{ id: 'a', component: 'list', props: { source: 'x' }, span: 'mian' }] });
        assert(bad.status === 200 && bad.body.data.ok === false, 'a bad span must refuse');
        assert(bad.body.data.message.includes('Did you mean "main"?'),
            `the refusal must suggest the nearest span: ${bad.body.data.message}`);
        const good = await validate({
            v: 1,
            nav: 'rail',
            blocks: [
                { id: 'a', component: 'list', props: { source: 'x' }, span: 'main' },
                { id: 'b', component: 'timeline', props: { source: 'y' }, span: 'side' },
            ],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `main+side on the rail must validate: ${JSON.stringify(good.body.data)}`);
    });

    await test('the signature: legal tokens pass, a typo gets the nearest name, colour is refused with the reason', async () => {
        const good = await validate({ v: 1, tokens: { '--ak-radius': '2px', '--ak-weight-display': '900', '--ak-tilt': '0deg' },
            blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }] });
        assert(good.status === 200 && good.body.data.ok === true, `legal tokens must validate: ${JSON.stringify(good.body.data)}`);

        const typo = await validate({ v: 1, tokens: { '--ak-radiuss': '2px' }, blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }] });
        assert(typo.body.data.ok === false && typo.body.data.message.includes('Did you mean "--ak-radius"?'),
            `a token typo gets the nearest name: ${typo.body.data.message}`);

        // Not a pair -> refused naming the pair form. (This assertion changed when the colour
        // door OPENED: --ak-accent is legal now, so "hotpink" fails the pair format instead of
        // the old closed-door message — the test now asserts the new contract, same protection.)
        const colour = await validate({ v: 1, tokens: { '--ak-accent': 'hotpink' }, blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }] });
        assert(colour.body.data.ok === false && /light\/dark pair/i.test(colour.body.data.message),
            `a non-pair colour value is refused naming the pair form: ${colour.body.data.message}`);

        const vehicle = await validate({ v: 1, tokens: { '--ak-radius': 'url(https://evil.example/x)' }, blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }] });
        assert(vehicle.body.data.ok === false && /one value and nothing more/.test(vehicle.body.data.message),
            `a url value is refused: ${vehicle.body.data.message}`);
    });

    await test('the signature COLOUR: a proven pair passes, a failing half refuses with the numbers', async () => {
        // Measured on 2026-08-28: #0e7c66 passes every light-mode combo, #e8564a every dark one;
        // since AK-SOLID (kit 0.52.0, 2026-09-05) proves the raw fill too, the dark half is the
        // brighter #f2776c, which the dark theme's near-black action ink reads on at 4.5 or better.
        const good = await validate({ v: 1, tokens: { '--ak-accent': '#0e7c66/#f2776c' },
            blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }] });
        assert(good.status === 200 && good.body.data.ok === true,
            `a measured-good pair must validate: ${JSON.stringify(good.body.data)}`);

        // The same deep green as the DARK half fails dark-mode derivations (accent-as-text on a
        // dark card sinks below 4.5) — the refusal carries the measured number and the floor.
        const bad = await validate({ v: 1, tokens: { '--ak-accent': '#0e7c66/#0e7c66' },
            blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }] });
        assert(bad.body.data.ok === false && /dark half/.test(bad.body.data.message) && /4\.5/.test(bad.body.data.message),
            `a failing dark half must refuse with the measured numbers: ${bad.body.data.message}`);

        // Any OTHER colour token still refuses, pointing at the one door.
        const other = await validate({ v: 1, tokens: { '--ak-bg': '#ffffff' },
            blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }] });
        assert(other.body.data.ok === false && /--ak-accent/.test(other.body.data.message),
            `other colour tokens refuse pointing at the pair door: ${other.body.data.message}`);
    });

    await test('a DIALOG SHAPE is data: the enums validate, an invented tone is refused by name', async () => {
        const good = await validate({
            v: 1,
            dialog: { title: 'Delete the draft?', tone: 'danger', size: 'compact', from: 'center' },
            blocks: [{ id: 'what', component: 'section', props: { title: 'Twelve rows go' } }],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `a dialog shape must validate: ${JSON.stringify(good.body.data)}`);

        const bad = await validate({
            v: 1, dialog: { title: 'Hm', tone: 'screaming' },
            blocks: [{ id: 'a', component: 'list', props: { source: 'x' } }],
        });
        assert(bad.body.data.ok === false && /dialog tone/.test(bad.body.data.message)
            && /celebrate/.test(bad.body.data.message),
        `an invented tone is refused naming the real ones: ${bad.body.data.message}`);
    });

    await test('CHOREOGRAPHY is a layout field: cinema validates, an invented one is refused by name', async () => {
        const good = await validate({
            v: 1, choreography: 'cinema',
            blocks: [{ id: 'a', component: 'section', props: { title: 'The story' } }],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `cinema must validate: ${JSON.stringify(good.body.data)}`);

        const bad = await validate({
            v: 1, choreography: 'earthquake',
            blocks: [{ id: 'a', component: 'section', props: { title: 'x' } }],
        });
        assert(bad.body.data.ok === false && /choreography/.test(bad.body.data.message)
            && /cinema/.test(bad.body.data.message),
        `an invented choreography is refused naming the real ones: ${bad.body.data.message}`);
    });

    await test('AMBIENT is a layout field: a preset with its numbers validates on a world, none validates, an invented one is refused naming the six, a loud one with the matrix numbers', async () => {
        const blocks = [{ id: 'a', component: 'section', props: { title: 'x' } }];
        const good = await validate({ v: 1, look: 'stage', ambient: { preset: 'dust', alpha: 0.4, speed: 1.2 }, blocks });
        assert(good.status === 200 && good.body.data.ok === true, `dust at 0.4 on stage validates: ${JSON.stringify(good.body.data)}`);
        const off = await validate({ v: 1, ambient: { preset: 'none' }, blocks });
        assert(off.body.data.ok === true, `none validates (an arrangement switching its look's ambient off): ${JSON.stringify(off.body.data)}`);
        const bad = await validate({ v: 1, ambient: { preset: 'fog' }, blocks });
        assert(bad.body.data.ok === false && /ambient preset/.test(bad.body.data.message)
            && /waves/.test(bad.body.data.message) && /ink/.test(bad.body.data.message),
        `an invented preset is refused naming the six: ${bad.body.data.message}`);
        const alpha = await validate({ v: 1, ambient: { preset: 'waves', alpha: 2 }, blocks });
        assert(alpha.body.data.ok === false && /alpha/.test(alpha.body.data.message), `an alpha outside 0..1 is refused: ${alpha.body.data.message}`);
        const loud = await validate({ v: 1, ambient: { preset: 'waves', alpha: 0.9 }, blocks });
        assert(loud.body.data.ok === false && /contrast matrix/.test(loud.body.data.message) && /whisper/.test(loud.body.data.message),
            `a field too loud for the palette page is refused with the numbers: ${loud.body.data.message}`);
    });

    await test('the catalogue carries the AMBIENT shelf: the six presets, and every look sheet says what it runs at idle', async () => {
        const r = await json('/v1/apps/ui/catalogue');
        const cat = r.body.data.catalogue;
        const ids = (cat.ambients?.presets ?? []).map((p: any) => p.id);
        for (const expected of ['waves', 'aurora', 'dust', 'grid', 'static', 'ink']) {
            assert(ids.includes(expected), `ambients should carry ${expected} (got: ${ids.join(', ')})`);
        }
        const wave = cat.ambients.presets.find((p: any) => p.id === 'waves');
        assert(typeof wave.feel === 'string' && Array.isArray(wave.fits_looks) && typeof wave.default_alpha === 'number' && typeof wave.peak === 'number',
            'each preset is described for choosing and measured for proving');
        const lounge = cat.look_sheets.find((l: any) => l.id === 'lounge');
        const editorial = cat.look_sheets.find((l: any) => l.id === 'editorial');
        assert(lounge?.ambient === 'waves' && editorial?.ambient === 'none', `look sheets say what runs at idle: lounge=${lounge?.ambient} editorial=${editorial?.ambient}`);
        assert(cat.looks.includes('lounge') && cat.looks.includes('dawn'), 'the two worlds are in the look list');
    });

    await test('EFFECT is a block field: a still validates, a picture effect on words refuses naming the hosts, a loud grade refuses with the numbers, backdrop only on recolour', async () => {
        const section = { id: 'a', component: 'section', props: { title: 'x' } };
        const figure = { id: 'f', component: 'figure', props: { source: 'x.figure' } };
        const good = await validate({ v: 1, blocks: [{ ...section, effect: { id: 'vignette', params: { strength: 0.25 } } }] });
        assert(good.status === 200 && good.body.data.ok === true, `a vignette at a quarter validates under the words: ${JSON.stringify(good.body.data)}`);
        const words = await validate({ v: 1, blocks: [{ id: 'l', component: 'list', props: { source: 'x.rows' }, effect: { id: 'distort' } }] });
        assert(words.body.data.ok === false && /bears text/.test(words.body.data.message) && /figure/.test(words.body.data.message),
            `a distort on a list refuses naming the rule and the hosts: ${words.body.data.message}`);
        const picture = await validate({ v: 1, blocks: [{ ...figure, effect: { id: 'distort', params: { scale: 30 } } }] });
        assert(picture.body.data.ok === true, `a distort on a figure validates: ${JSON.stringify(picture.body.data)}`);
        const loud = await validate({ v: 1, blocks: [{ ...section, effect: { id: 'recolour', params: { saturate: 2 } } }] });
        assert(loud.body.data.ok === false && /contrast matrix/.test(loud.body.data.message) && /accent/.test(loud.body.data.message),
            `saturate 2 under words on the palette page refuses with the numbers: ${loud.body.data.message}`);
        const world = await validate({ v: 1, look: 'lounge', blocks: [{ ...section, effect: { id: 'recolour', params: { saturate: 2 } } }] });
        assert(world.body.data.ok === true, `the same grade passes on a world that owns its ground: ${JSON.stringify(world.body.data)}`);
        const knob = await validate({ v: 1, blocks: [{ ...section, effect: { id: 'vignette', params: { strenght: 0.2 } } }] });
        assert(knob.body.data.ok === false && /Did you mean "strength"/.test(knob.body.data.message), `a misspelt knob gets the nearest: ${knob.body.data.message}`);
        const bounds = await validate({ v: 1, blocks: [{ ...section, effect: { id: 'vignette', params: { strength: 0.9 } } }] });
        assert(bounds.body.data.ok === false && /0 to 0\.7/.test(bounds.body.data.message), `a number outside its bounds refuses with the bounds: ${bounds.body.data.message}`);
        const backdrop = await validate({ v: 1, blocks: [{ ...figure, effect: { id: 'duotone', backdrop: true } }] });
        assert(backdrop.body.data.ok === false && /backdrop-filter/.test(backdrop.body.data.message) && /recolour/.test(backdrop.body.data.message),
            `backdrop on an SVG-engine effect refuses naming the browser reason: ${backdrop.body.data.message}`);
        const living = await validate({ v: 1, blocks: [{ ...figure, effect: { id: 'kaleidoscope' } }] });
        assert(living.body.data.ok === false && /ambient\.post/.test(living.body.data.message), `living motion on a block is pointed at the layer: ${living.body.data.message}`);
        const bare = await validate({ v: 1, blocks: [{ id: 'h', component: 'hero', props: { title: 'T' }, effect: { id: 'duotone' } }] });
        assert(bare.body.data.ok === false && /image/.test(bare.body.data.message), `a picture effect on a hero without an image refuses: ${bare.body.data.message}`);
        const unknown = await validate({ v: 1, blocks: [{ ...section, effect: { id: 'vignete' } }] });
        assert(unknown.body.data.ok === false && /Did you mean "vignette"/.test(unknown.body.data.message), `an unknown effect gets the nearest: ${unknown.body.data.message}`);
    });

    await test('AMBIENT POST is a layout field: a pass over the layer validates, a third refuses, a post on none refuses, a block effect as a pass is pointed back', async () => {
        const blocks = [{ id: 'a', component: 'section', props: { title: 'x' } }];
        const good = await validate({ v: 1, look: 'lounge', ambient: { preset: 'plasma', post: ['kaleidoscope', { id: 'ripple', params: { amplitude: 0.6 } }] }, blocks });
        assert(good.status === 200 && good.body.data.ok === true, `two passes over plasma on lounge validate: ${JSON.stringify(good.body.data)}`);
        const three = await validate({ v: 1, ambient: { preset: 'waves', post: ['kaleidoscope', 'ripple', 'vhs'] }, blocks });
        assert(three.body.data.ok === false && /at most 2/.test(three.body.data.message), `a third pass refuses: ${three.body.data.message}`);
        const none = await validate({ v: 1, ambient: { preset: 'none', post: ['vhs'] }, blocks });
        assert(none.body.data.ok === false && /needs a preset/.test(none.body.data.message), `a post on none refuses: ${none.body.data.message}`);
        const block = await validate({ v: 1, ambient: { preset: 'waves', post: ['vignette'] }, blocks });
        assert(block.body.data.ok === false && /is applied to a block/.test(block.body.data.message), `a block effect named as a pass is pointed back: ${block.body.data.message}`);
    });

    await test('the catalogue carries the EFFECTS shelf: nine filters with their bounds, the hosts, the passes, and the three generators on the ambient shelf', async () => {
        const r = await json('/v1/apps/ui/catalogue');
        const cat = r.body.data.catalogue;
        const ids = (cat.effects?.entries ?? []).map((e: any) => e.id);
        for (const expected of ['scanlines', 'vignette', 'duotone', 'recolour', 'distort', 'glitch', 'vhs', 'ripple', 'kaleidoscope']) {
            assert(ids.includes(expected), `effects should carry ${expected} (got: ${ids.join(', ')})`);
        }
        const vignette = cat.effects.entries.find((e: any) => e.id === 'vignette');
        const strength = vignette.params.find((p: any) => p.name === 'strength');
        assert(strength && strength.min === 0 && strength.max === 0.7 && strength.default === 0.25, `every knob carries its bounds and default: ${JSON.stringify(strength)}`);
        assert(Array.isArray(cat.effects.hosts) && cat.effects.hosts.includes('hero') && cat.effects.hosts.includes('figure'), 'the hosts a prop or zone effect may land on are named');
        assert(Array.isArray(cat.effects.post) && cat.effects.post.includes('kaleidoscope') && !cat.effects.post.includes('vignette'), 'the passes the layer runs are named');
        assert(/living/i.test(cat.effects.summary) && /ambient\.post/.test(cat.effects.summary), 'the summary teaches still, moment and living');
        const ambientIds = cat.ambients.presets.map((p: any) => p.id);
        for (const g of ['plasma', 'lava', 'tunnel']) assert(ambientIds.includes(g), `the ambient shelf carries ${g}`);
        assert(/post/.test(cat.ambients.summary), 'the ambient summary names the post chain');
    });

    await test('the chart MURAL is a presentation enum: mural validates, an invented value is refused', async () => {
        const good = await validate({
            v: 1,
            blocks: [{ id: 'wall', component: 'chart', props: { source: 'season.numbers', presentation: 'mural' } }],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `a mural chart must validate: ${JSON.stringify(good.body.data)}`);

        const bad = await validate({
            v: 1,
            blocks: [{ id: 'wall', component: 'chart', props: { source: 'season.numbers', presentation: 'poster' } }],
        });
        assert(bad.body.data.ok === false && /presentation/.test(bad.body.data.message),
            `an invented presentation is refused: ${bad.body.data.message}`);
    });

    await test('the ops family validates: a health wall and a bounded console pass, an invented queue prop is refused', async () => {
        const good = await validate({
            v: 1,
            blocks: [
                { id: 'wall', component: 'health', props: { source: 'ops.services', title: 'Services' } },
                { id: 'jobs', component: 'queue', props: { source: 'ops.jobs' } },
                { id: 'cpu', component: 'gauge', props: { source: 'ops.cpu' } },
                { id: 'log', component: 'console', props: { source: 'ops.log', cap: 200 } },
            ],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `an ops screen must validate: ${JSON.stringify(good.body.data)}`);

        const bad = await validate({
            v: 1,
            blocks: [{ id: 'jobs', component: 'queue', props: { source: 'ops.jobs', lamp: 'red' } }],
        });
        assert(bad.body.data.ok === false && /lamp/.test(bad.body.data.message),
            `an invented ops prop is refused by name: ${bad.body.data.message}`);
    });

    await test('the atlas and the chart family validate: fit and kind are enums that refuse invention', async () => {
        const good = await validate({
            v: 1,
            blocks: [
                { id: 'where', component: 'atlas', props: { source: 'geo.regions', fit: 'world' } },
                { id: 'split', component: 'chart', props: { source: 'money.split', kind: 'donut' } },
                { id: 'year', component: 'chart', props: { source: 'activity.days', kind: 'calendar' } },
                { id: 'pair', component: 'chart', props: { source: 'quality.points', kind: 'scatter' } },
                { id: 'drop', component: 'chart', props: { source: 'sales.stages', kind: 'funnel' } },
                { id: 'share', component: 'chart', props: { source: 'stock.byProduct', kind: 'treemap' } },
                { id: 'went', component: 'chart', props: { source: 'money.paths', kind: 'flow' } },
                { id: 'shape', component: 'chart', props: { source: 'skills.profile', kind: 'radar' } },
            ],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `atlas + chart kinds must validate: ${JSON.stringify(good.body.data)}`);

        const bad = await validate({
            v: 1,
            blocks: [{ id: 'split', component: 'chart', props: { source: 'money.split', kind: 'pie3d' } }],
        });
        assert(bad.body.data.ok === false && /kind/.test(bad.body.data.message),
            `an invented chart kind is refused naming the real ones: ${bad.body.data.message}`);
    });

    await test('scene3d is a component: bars with a source validates, an invented kind is refused', async () => {
        const good = await validate({
            v: 1,
            blocks: [{ id: 'depth', component: 'scene3d', props: { kind: 'bars', source: 'season.numbers', title: 'The season' } }],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `a bars scene must validate: ${JSON.stringify(good.body.data)}`);

        const model = await validate({
            v: 1,
            blocks: [{ id: 'shot', component: 'scene3d', props: { kind: 'model', source: 'product.bottle', title: 'The product' } }],
        });
        assert(model.status === 200 && model.body.data.ok === true,
            `a model scene must validate: ${JSON.stringify(model.body.data)}`);

        const globe = await validate({
            v: 1,
            blocks: [{ id: 'world', component: 'scene3d', props: { kind: 'globe', source: 'network.places', title: 'The reach' } }],
        });
        assert(globe.status === 200 && globe.body.data.ok === true,
            `a globe scene must validate: ${JSON.stringify(globe.body.data)}`);

        const bad = await validate({
            v: 1,
            blocks: [{ id: 'depth', component: 'scene3d', props: { kind: 'hologram' } }],
        });
        assert(bad.body.data.ok === false && /kind/.test(bad.body.data.message),
            `an invented scene kind is refused naming the real ones: ${bad.body.data.message}`);
    });

    await test('the work-planning family validates: kanban, plan and schedule with sources; an invented prop is refused', async () => {
        const good = await validate({
            v: 1,
            blocks: [
                { id: 'board', component: 'kanban', props: { source: 'work.board', title: 'The board' } },
                { id: 'phases', component: 'plan', props: { source: 'project.phases' } },
                { id: 'week', component: 'schedule', props: { source: 'bookings.week' } },
                { id: 'where', component: 'steps', props: { source: 'order.progress' } },
                { id: 'score', component: 'rating', props: { source: 'reviews.score' } },
            ],
        });
        assert(good.status === 200 && good.body.data.ok === true,
            `the planning family must validate: ${JSON.stringify(good.body.data)}`);

        const bad = await validate({
            v: 1,
            blocks: [{ id: 'board', component: 'kanban', props: { source: 'work.board', columns: 4 } }],
        });
        assert(bad.body.data.ok === false && /columns/.test(bad.body.data.message),
            `an invented kanban prop is refused by name: ${bad.body.data.message}`);
    });

    await test('an unknown component is refused with the NEAREST real name suggested', async () => {
        const r = await validate({ v: 1, blocks: [{ id: 'g', component: 'cardgird' }] });
        assert(r.status === 200 && r.body.data.ok === false, `expected an ok:false result, got ${r.status}`);
        assert(r.body.data.message.includes('Did you mean "cardGrid"?'),
            `the refusal must suggest the nearest name: ${r.body.data.message}`);
    });

    await test('an unknown setting is refused naming the block, with the nearest setting suggested', async () => {
        const r = await validate({ v: 1, blocks: [{ id: 'top', component: 'hero', props: { titel: 'Hi' } }] });
        assert(r.body.data.ok === false, 'expected a refusal');
        assert(r.body.data.message.includes('"top"') && r.body.data.message.includes('Did you mean "title"?'),
            `the refusal must name the block and suggest the setting: ${r.body.data.message}`);
    });

    await test('a hero image data: URI is refused with the storage remedy in the answer', async () => {
        const r = await validate({ v: 1, blocks: [{ id: 'top', component: 'hero', props: { title: 'x', image: 'data:image/png;base64,AAAA' } }] });
        assert(r.body.data.ok === false && r.body.data.message.includes('storage'),
            `the refusal must say what to do instead: ${r.body.data.message}`);
    });

    await test('two heroes are refused — two focal points is shouting', async () => {
        const r = await validate({ v: 1, blocks: [
            { id: 'a', component: 'hero', props: { title: 'One' } },
            { id: 'b', component: 'hero', props: { title: 'Two' } },
        ] });
        assert(r.body.data.ok === false && r.body.data.message.includes('at most 1 hero'),
            `expected the hero cap: ${r.body.data.message}`);
    });

    await test('an unknown look is refused with the legal set', async () => {
        const r = await validate({ v: 1, look: 'vivvid', blocks: [] });
        assert(r.body.data.ok === false && r.body.data.message.includes('Did you mean "vivid"?'),
            `expected the nearest look: ${r.body.data.message}`);
    });

    await test('a required setting left out is refused with its description', async () => {
        const r = await validate({ v: 1, blocks: [{ id: 'l', component: 'list' }] });
        assert(r.body.data.ok === false && r.body.data.message.includes('needs "source"'),
            `expected the required-setting refusal: ${r.body.data.message}`);
    });

    // ── The layout: whole-value, versioned, restorable ────────────────────────────────────────

    await test('an app with no stored layout answers source:none, WITH the catalogue', async () => {
        const r = await json(`/v1/apps/${o.name}/${filename}/ui`);
        assert(r.status === 200, `get ${r.status}`);
        assert(r.body.data.layout === null && r.body.data.source === 'none', 'no layout yet');
        assert(Array.isArray(r.body.data.catalogue?.components), 'the read must carry the vocabulary');
    });

    await test('an anonymous write is refused 401', async () => {
        const r = await json(`/v1/apps/${o.name}/${filename}/ui`, { method: 'PUT', body: JSON.stringify({ layout: GOOD_LAYOUT }) });
        assert(r.status === 401, `expected 401, got ${r.status}`);
        const after = await json(`/v1/apps/${o.name}/${filename}/ui`);
        assert(after.body.data?.layout === null && after.body.data?.source === 'none', `a refused write stored a layout: ${JSON.stringify(after.body.data?.source)}`);
    });

    await test('another owner is refused 403, and the answer names whose layout it is', async () => {
        const r = await json(`/v1/apps/${o.name}/${filename}/ui`, {
            method: 'PUT', headers: auth(other.token), body: JSON.stringify({ layout: GOOD_LAYOUT }),
        });
        assert(r.status === 403, `expected 403, got ${r.status}`);
        assert(r.body.error.message.includes(o.name), `the refusal must name the owner: ${r.body.error.message}`);
    });

    await test('the owner stores a layout, and reads back exactly what was stored', async () => {
        const w = await json(`/v1/apps/${o.name}/${filename}/ui`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ layout: GOOD_LAYOUT }),
        });
        assert(w.status === 200, `put ${w.status}: ${JSON.stringify(w.body?.error)}`);
        assert(w.body.data.version === 1 && w.body.data.replaced_version === null, `first write: ${JSON.stringify(w.body.data)}`);
        const r = await json(`/v1/apps/${o.name}/${filename}/ui`);
        assert(r.body.data.source === 'stored' && r.body.data.layout.blocks.length === 3, 'the stored layout reads back');
        assert(r.body.data.layout.blocks[0].component === 'hero', 'order survives');
    });

    await test('an invalid write is refused 422 and leaves the stored layout untouched', async () => {
        const before = await json(`/v1/apps/${o.name}/${filename}/ui`);
        const w = await json(`/v1/apps/${o.name}/${filename}/ui`, {
            method: 'PUT', headers: auth(o.token),
            body: JSON.stringify({ layout: { v: 1, blocks: [{ id: 'z', component: 'nonsense' }] } }),
        });
        assert(w.status === 422, `expected 422, got ${w.status}`);
        const after = await json(`/v1/apps/${o.name}/${filename}/ui`);
        assert(sameJson(after.body.data.layout, before.body.data.layout),
            'a refused write must change nothing');
    });

    await test('a second write replaces whole and reports what it replaced', async () => {
        const changed = { ...GOOD_LAYOUT, nav: 'bottom-bar', blocks: GOOD_LAYOUT.blocks.slice().reverse() };
        const w = await json(`/v1/apps/${o.name}/${filename}/ui`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ layout: changed }),
        });
        assert(w.status === 200 && w.body.data.version === 2 && w.body.data.replaced_version === 1,
            `second write: ${JSON.stringify(w.body.data)}`);
        const r = await json(`/v1/apps/${o.name}/${filename}/ui`);
        assert(r.body.data.layout.nav === 'bottom-bar' && r.body.data.layout.blocks[0].component === 'list',
            'the replacement is whole — order and nav both moved');
    });

    await test('the history lists the replaced version, and restore brings it back re-validated', async () => {
        const v = await json(`/v1/apps/${o.name}/${filename}/ui/versions`, { headers: auth(o.token) });
        assert(v.status === 200 && v.body.data.versions.some((x: any) => x.version === 1),
            `history must hold version 1: ${JSON.stringify(v.body.data)}`);
        const rest = await json(`/v1/apps/${o.name}/${filename}/ui/restore`, {
            method: 'POST', headers: auth(o.token), body: JSON.stringify({ version: 1 }),
        });
        assert(rest.status === 200 && rest.body.data.version === 3, `restore: ${JSON.stringify(rest.body.data)}`);
        const r = await json(`/v1/apps/${o.name}/${filename}/ui`);
        assert(r.body.data.layout.blocks[0].component === 'hero', 'version 1 is back, as version 3');
    });

    await test('restoring a version that never existed answers 404 with words', async () => {
        const r = await json(`/v1/apps/${o.name}/${filename}/ui/restore`, {
            method: 'POST', headers: auth(o.token), body: JSON.stringify({ version: 99 }),
        });
        assert(r.status === 404, `expected 404, got ${r.status}`);
    });

    await test('another owner may READ the layout — an arrangement is as public as the app', async () => {
        const r = await json(`/v1/apps/${o.name}/${filename}/ui`, { headers: auth(other.token) });
        assert(r.status === 200 && r.body.data.source === 'stored', 'public read holds');
    });

    // Changed 2026-10-30: the read of an app not published yet answers the node's catalogue with no
    // layout, because an AI planning a new app reads the layouts there; the write still says what to do.
    await test("an app not published yet reads as no layout with the catalogue; a write to it answers 404 naming the remedy", async () => {
        const r = await json(`/v1/apps/${o.name}/nosuch.html/ui?catalogue=index`);
        assert(r.status === 200 && r.body.data.source === 'unpublished' && r.body.data.layout === null && !!r.body.data.catalogue,
            `the read answers the catalogue: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data?.source)}`);
        const w = await json(`/v1/apps/${o.name}/nosuch.html/ui`, { method: 'PUT', headers: auth(o.token), body: JSON.stringify({ layout: { blocks: [] } }) });
        assert(w.status === 404 && w.body.error.message.includes('publish first'),
            `the 404 must say what to do: ${w.status} ${JSON.stringify(w.body.error)}`);
    });

    console.log('\n─────────────────────────────────────');
    console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
    if (failed > 0) { console.log('⚠️  Some tests failed!'); process.exit(1); }
    console.log('✅ All tests passed!');
})();
