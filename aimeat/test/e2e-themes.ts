/**
 * @file test/e2e-themes.ts
 * @description E2E for Themes & Styles (07-themes-and-styles.md): a theme holds styles, its
 *   component CSS and its theme CSS. Covers a copy of the built-in theme, a style changed and a new
 *   one made, component CSS served in the theme's own sheet, CSS that hides a control coming back
 *   as a warning and still saved, CSS that does not parse refused with its line, contrast as a
 *   warning, the built-in theme read only, an ordinary owner refused, versions and restore, what the
 *   page shell carries before its first paint, the component catalogue naming the theme, and a
 *   person's own choice, and the shipped optional themes Tiilitaivas and Selkeä.
 *
 *   The ones that matter most: the operator's CSS is refused ONLY when it does not parse (Jouni,
 *   Q2), and nobody but the operator writes a theme.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=themes
 * @version-history
 *   v1.6.1 — 2026-12-13 — The built-in theme's pages are every page, the public pages included
 *     (INNER_PATHS '/' and '/v1'); the assertion that held it to the inner pages follows.
 *   v1.6.0 — 2026-12-07 — Selkeä has three styles with a dark mode (Luumu the default, Yösini,
 *     Petrooli; decided 2026-12-07): the three assertions that held it to one light-only style now
 *     hold three styles in both modes, and the copy keeps all three.
 *   v1.5.0 — 2026-12-03 — Selkeä is the default and first on a node with no list of its own, the theme
 *     with id aimeat is named Poster, and the node's own list of three is saved empty.
 *   v1.4.0 — 2026-11-25 — Selkeä: not offered until the operator lists it, yet listed as built in and
 *     its sheet served; offered with the policy and chosen; a choice while not offered refused; read
 *     only, its name and id kept, a copy the operator's own.
 *   v1.3.0 — 2026-11-04 — Tiilitaivas: offered beside AIMEAT with the default unchanged, read only and
 *     copyable, its sheet and faces served by the node, a person's choice kept, the operator's list wins.
 *   v1.2.0 — 2026-10-02 — An AI's JSON answer applied as the "Ask your AI" paste does, and its
 *     failure path (a colour that does not parse).
 *   v1.1.0 — 2026-09-24 — Who chooses (PUT /v1/themes/policy), and one name, one theme (NAME_TAKEN).
 *   v1.0.0 — 2026-09-24 — Initial suite (UI consolidation phase 4).
 */
import { registerOwner as registerWithPassword } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body };
}

async function registerOwner(name: string): Promise<string> {
    return (await registerWithPassword(BASE, name)).token;
}

// ─── State ───
let opToken = '';
let memberToken = '';
const opName = `testthemeop${Date.now()}`;
const memberName = `testthemeuser${Date.now()}`;
let themeId = '';
let dayStyle = '';
let nightStyle = '';

const as = (token: string, opts: RequestInit = {}): RequestInit => ({
    ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` },
});
const op = (opts: RequestInit = {}) => as(opToken, opts);
const member = (opts: RequestInit = {}) => as(memberToken, opts);
const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });

console.log('\n=== AIMEAT Themes & Styles E2E Test ===\n');
console.log('Setup');

await test('Register operator owner (first owner is auto-operator)', async () => {
    opToken = await registerOwner(opName);
    assert(opToken.length > 0, 'got operator token');
});

await test('Register an ordinary member', async () => {
    memberToken = await registerOwner(memberName);
    assert(memberToken.length > 0, 'got member token');
});

console.log('\nThe built-in theme');

await test('GET /v1/themes — public: the AIMEAT theme with its six styles, the pages it reaches', async () => {
    const { status, body } = await json('/v1/themes');
    assert(status === 200, `status ${status}`);
    const aimeat = body.data.themes.find((t: any) => t.id === 'aimeat');
    assert(!!aimeat, 'the built-in theme is offered');
    assert(aimeat.styles.map((s: any) => s.id).join(',') === 'aimeat,paper,circuit,contrast,mist,voltage', `styles ${aimeat.styles.map((s: any) => s.id)}`);
    assert(aimeat.sheet === null, 'the built-in theme has no sheet of its own');
    // Every page wears the chosen theme since 2026-12-13, the public pages included: '/' and '/v1'.
    assert(body.data.inner.includes('/') && body.data.inner.includes('/v1'), `every page: ${body.data.inner}`);
});

await test('The built-in theme is read only → 409 READ_ONLY', async () => {
    const { status, body } = await json('/v1/themes/aimeat', op(put({ name: 'Mine' })));
    assert(status === 409 && body.error?.code === 'READ_ONLY', `status ${status} ${body.error?.code}`);
});

console.log('\nA theme and its styles');

await test('An ordinary owner cannot make a theme → 403', async () => {
    const { status } = await json('/v1/themes', member(post({ name: 'Nope' })));
    assert(status === 403, `expected 403, got ${status}`);
});

await test('POST /v1/themes — a copy of the AIMEAT theme, its styles under new ids', async () => {
    const { status, body } = await json('/v1/themes', op(post({ name: 'Harbour', basedOn: 'aimeat' })));
    assert(status === 201, `status ${status}: ${JSON.stringify(body.error)}`);
    themeId = body.data.theme.id;
    dayStyle = body.data.theme.defaultStyle;
    assert(body.data.theme.styles.length === 6, 'six styles copied');
    assert(body.data.theme.styles.every((s: any) => !s.builtin && s.id !== 'paper'), 'the copies are the theme\'s own');
});

await test('A theme name another theme has → 409 NAME_TAKEN, retired themes and the built-in one included', async () => {
    // A save under a name another theme has is refused with a plain reason, retired themes included (Jouni, 2026-09-24).
    const same = await json('/v1/themes', op(post({ name: 'harbour ', basedOn: 'aimeat' })));
    assert(same.status === 409 && same.body.error?.code === 'NAME_TAKEN', `copy named like Harbour: ${same.status} ${same.body.error?.code}`);
    assert(/Harbour/.test(same.body.error?.message ?? ''), `the reason names the other theme: ${same.body.error?.message}`);
    const builtin = await json('/v1/themes', op(post({ name: 'Poster' })));
    assert(builtin.status === 409 && builtin.body.error?.code === 'NAME_TAKEN', `named like the built-in: ${builtin.status}`);
    // Renames go to a second theme, so Harbour's own versions (restored by number below) stay as they were.
    const other = await json('/v1/themes', op(post({ name: 'Retired later', basedOn: 'aimeat' })));
    assert(other.status === 201, `second theme: ${other.status}`);
    const otherId = other.body.data.theme.id;
    const rename = await json(`/v1/themes/${otherId}`, op(put({ name: 'HARBOUR' })));
    assert(rename.status === 409 && rename.body.error?.code === 'NAME_TAKEN', `rename onto Harbour's name: ${rename.status}`);
    const own = await json(`/v1/themes/${otherId}`, op(put({ name: 'Retired later', retired: true })));
    assert(own.status === 200, `a theme keeps its own name: ${own.status}`);
    const retired = await json('/v1/themes', op(post({ name: 'Retired Later' })));
    assert(retired.status === 409 && /retired/.test(retired.body.error?.message ?? ''), `named like a retired theme: ${retired.status} ${retired.body.error?.message}`);
});

await test('POST /v1/themes with its own fields — one call; old style ids name the copies', async () => {
    const { status, body } = await json('/v1/themes', op(post({ name: 'Two styles', basedOn: 'aimeat', offeredStyles: ['aimeat', 'paper'], defaultStyle: 'paper' })));
    assert(status === 201, `status ${status}: ${JSON.stringify(body.error)}`);
    const t = body.data.theme;
    assert(t.offeredStyles.length === 2 && t.offeredStyles.every((s: string) => s.startsWith(t.id + '-')), `offered ${t.offeredStyles}`);
    assert(t.defaultStyle === `${t.id}-paper`, `default ${t.defaultStyle}`);
    await json(`/v1/themes/${t.id}`, op(put({ retired: true })));
});

await test('An AI\'s JSON answer, applied as the "Ask your AI" paste does — its styles only, the copies retired, nobody offered it', async () => {
    // The same calls, in the same order, as applyThemePlan in public/views/admin/themes-ai.js.
    const made = await json('/v1/themes', op(post({ name: 'Fjord from AI', basedOn: 'aimeat', shapes: { '--shape-corner': '14px' } })));
    assert(made.status === 201, `make: ${made.status} ${JSON.stringify(made.body.error)}`);
    const t = made.body.data.theme;
    const ids: string[] = [];
    for (const style of [
        { name: 'Fjord', light: { '--bg': '#f4f8fb', '--accent': '#0b5c8a' }, dark: { '--bg': '#0d1820', '--accent': '#7cc4ef' }, faces: { headline: 'Fraunces', body: 'Inter' } },
        { name: 'Fjord Night', onlyMode: 'dark', dark: { '--bg': '#050b10' } },
    ]) {
        const r = await json(`/v1/themes/${t.id}/styles`, op(post(style)));
        assert(r.status === 201, `style ${style.name}: ${r.status} ${JSON.stringify(r.body.error)}`);
        ids.push(r.body.data.style.id);
    }
    const offer = await json(`/v1/themes/${t.id}`, op(put({ defaultStyle: ids[0], offeredStyles: ids })));
    assert(offer.status === 200, `offered styles: ${offer.status} ${JSON.stringify(offer.body.error)}`);
    for (const copied of t.styles) {
        const r = await json(`/v1/themes/${t.id}/styles/${copied.id}`, op(put({ retired: true })));
        assert(r.status === 200, `retire ${copied.id}: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    const { body } = await json(`/v1/themes/${t.id}`);
    const theme = body.data.theme;
    const live = theme.styles.filter((s: any) => !s.retired).map((s: any) => s.name);
    assert(live.join(',') === 'Fjord,Fjord Night', `live styles ${live}`);
    assert(theme.defaultStyle === ids[0], `default ${theme.defaultStyle}`);
    assert(theme.shapes['--shape-corner'] === '14px', `shapes ${JSON.stringify(theme.shapes)}`);
    assert(theme.styles.find((s: any) => s.id === ids[0]).faces.headline === 'Fraunces', 'faces kept');
    const policy = (await json('/v1/themes/all')).body.data.policy;
    assert(!policy.offered.includes(t.id), 'the operator offers it, the paste does not');
    await json(`/v1/themes/${t.id}`, op(put({ retired: true })));
});

await test('An AI\'s answer with a colour that does not parse — the theme is made, the style is refused with the reason', async () => {
    // The paste's "made, but one step failed" path: the error names the value, and the theme stays to be finished or retired.
    const made = await json('/v1/themes', op(post({ name: 'Half from AI', basedOn: 'aimeat' })));
    assert(made.status === 201, `make: ${made.status}`);
    const r = await json(`/v1/themes/${made.body.data.theme.id}/styles`, op(post({ name: 'Broken', light: { '--bg': 'very blue' } })));
    assert(r.status === 422 && /--bg/.test(r.body.error?.message ?? ''), `expected 422 naming --bg, got ${r.status} ${JSON.stringify(r.body.error)}`);
    await json(`/v1/themes/${made.body.data.theme.id}`, op(put({ retired: true })));
});

await test('PUT a style — colours in light and dark; contrast lines come back', async () => {
    const { status, body } = await json(`/v1/themes/${themeId}/styles/${dayStyle}`,
        op(put({ name: 'Harbour Day', light: { '--accent': '#0b6e4f' }, dark: { '--accent': '#4fd1a5' } })));
    assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data.style.light['--accent'] === '#0b6e4f', 'light accent kept');
    assert(Array.isArray(body.data.warnings.contrast[dayStyle]), 'contrast lines returned');
});

await test('POST a style under the contrast minimum — saved, with every failing line as a warning', async () => {
    const { status, body } = await json(`/v1/themes/${themeId}/styles`, op(post({ name: 'Harbour Night', onlyMode: 'dark', light: { '--text': '#dddddd' } })));
    assert(status === 201, `status ${status}: ${JSON.stringify(body.error)}`);
    nightStyle = body.data.style.id;
    const failing = body.data.warnings.contrast[nightStyle].filter((r: any) => !r.ok);
    assert(failing.length >= 2, `failing lines ${failing.length}`);
    assert(body.data.style.onlyMode === 'dark', 'one mode kept');
});

await test('A style value that does not parse → 422 INVALID_STYLE', async () => {
    const { status, body } = await json(`/v1/themes/${themeId}/styles/${dayStyle}`, op(put({ light: { '--accent': 'not a colour;}' } })));
    assert(status === 422 && body.error?.code === 'INVALID_STYLE', `status ${status} ${body.error?.code}`);
});

console.log('\nThe operator\'s CSS: warnings, never refusals, except CSS that does not parse');

await test('PUT component CSS for the loud action — served in the theme\'s own sheet', async () => {
    const css = '.poster-slab { background: var(--accent); border-radius: 8px; }';
    const { status, body } = await json(`/v1/themes/${themeId}/components/slab`, op(put({ css })));
    assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
    assert(body.data.state.status === 'served', `state ${body.data.state.status}`);
    const sheet = await fetch(`${BASE}/v1/themes/${themeId}/theme.css`).then((r) => r.text());
    assert(sheet.includes(css), 'the rule is in the sheet');
    assert(sheet.includes(`html[data-palette='${dayStyle}']`), 'the style block is in the sheet');
});

await test('CSS that can hide a control — a warning with its line, and it is saved', async () => {
    const { status, body } = await json(`/v1/themes/${themeId}/components/slab`, op(put({ css: '.poster-slab {\n  display: none;\n}' })));
    assert(status === 200, `status ${status}`);
    const w = body.data.state.warnings.find((x: any) => x.code === 'hides');
    assert(!!w && w.line === 2, `warning ${JSON.stringify(body.data.state.warnings)}`);
});

await test('CSS that does not parse → 422 CSS_DOES_NOT_PARSE with the line, and nothing changes', async () => {
    const before = await json(`/v1/themes/${themeId}`);
    const { status, body } = await json(`/v1/themes/${themeId}/components/slab`, op(put({ css: '.poster-slab { color: red;' })));
    assert(status === 422 && body.error?.code === 'CSS_DOES_NOT_PARSE', `status ${status} ${body.error?.code}`);
    const after = await json(`/v1/themes/${themeId}`);
    assert(after.body.data.theme.componentCss.slab === before.body.data.theme.componentCss.slab, 'the saved CSS is untouched');
});

await test('A dry run saves nothing', async () => {
    const { status } = await json(`/v1/themes/${themeId}/components/slab`, op(put({ css: '.poster-slab { color: var(--text); }', dryRun: true })));
    assert(status === 200, `status ${status}`);
    const { body } = await json(`/v1/themes/${themeId}`);
    assert(body.data.theme.componentCss.slab.includes('display: none'), 'the last save stands');
});

await test('Theme CSS may target anything; an ordinary owner cannot write it → 403', async () => {
    const mine = await json(`/v1/themes/${themeId}`, member(put({ css: 'body { color: red; }' })));
    assert(mine.status === 403, `member: ${mine.status}`);
    const { status, body } = await json(`/v1/themes/${themeId}`, op(put({ css: 'button { transition: all 1s; }' })));
    assert(status === 200, `status ${status}`);
    assert(body.data.warnings.css.some((w: any) => w.code === 'motion'), 'motion warned');
});

await test('A component that is not in the catalogue → 404', async () => {
    const { status } = await json(`/v1/themes/${themeId}/components/no-such-part`, op(put({ css: '.x { color: var(--text); }' })));
    assert(status === 404, `status ${status}`);
});

console.log('\nVersions');

await test('Every save keeps the version before; restore puts one back', async () => {
    const { body } = await json(`/v1/themes/${themeId}/versions`, op());
    assert(body.data.versions.length >= 4, `versions ${body.data.versions.length}`);
    const target = body.data.versions.find((v: any) => v.version === 4) ?? body.data.versions[body.data.versions.length - 1];
    const r = await json(`/v1/themes/${themeId}/versions/${target.version}/restore`, op(post({})));
    assert(r.status === 200, `restore ${r.status}: ${JSON.stringify(r.body.error)}`);
    const member403 = await json(`/v1/themes/${themeId}/versions`, member());
    assert(member403.status === 403, `member versions: ${member403.status}`);
});

await test('Shape values — listed with the built-in value, saved, served in the sheet; a bad value → 422 INVALID_SHAPE', async () => {
    // Jouni 2026-09-24: new components must follow Pebble; a theme sets corners, frames, shadows and case once.
    const all = await json('/v1/themes/all', op());
    const corner = all.body.data.vocabulary.shapes?.find((s: any) => s.name === '--shape-corner');
    assert(corner && corner.builtin === '0' && corner.kind === 'corner', `vocabulary: ${JSON.stringify(corner)}`);
    const made = await json('/v1/themes', op(post({ name: 'Shapes check', basedOn: 'aimeat' })));
    const id = made.body.data.theme.id;
    const ok = await json(`/v1/themes/${id}`, op(put({ shapes: { '--shape-corner': '16px', '--shape-case-heading': 'none', '--shape-shadow': '0 8px 24px color-mix(in srgb, var(--text) 8%, transparent)' } })));
    assert(ok.status === 200 && ok.body.data.theme.shapes['--shape-corner'] === '16px', `save: ${ok.status} ${JSON.stringify(ok.body.error)}`);
    const sheet = await fetch(`${BASE}/v1/themes/${id}/theme.css`).then((r) => r.text());
    assert(/html:root \{[^}]*--shape-corner: 16px;[^}]*--shape-case-heading: none;/.test(sheet), `sheet: ${sheet.slice(0, 300)}`);
    for (const bad of [{ '--shape-corner': 'red' }, { '--shape-nope': '1px' }, { '--shape-shadow': '0 0 4px url(x)' }, { '--shape-case-action': 'shout' }]) {
        const r = await json(`/v1/themes/${id}`, op(put({ shapes: bad })));
        assert(r.status === 422 && r.body.error?.code === 'INVALID_SHAPE', `${JSON.stringify(bad)}: ${r.status} ${r.body.error?.code}`);
    }
    const back = await json(`/v1/themes/${id}`, op(put({ shapes: { '--shape-corner': '' } })));
    assert(back.status === 200 && back.body.data.theme.shapes['--shape-corner'] === undefined && back.body.data.theme.shapes['--shape-case-heading'] === 'none', 'an empty value puts the built-in one back');
    const member403 = await json(`/v1/themes/${id}`, member(put({ shapes: { '--shape-corner': '4px' } })));
    assert(member403.status === 403, `member: ${member403.status}`);
    await json(`/v1/themes/${id}`, op(put({ retired: true })));
});

console.log('\nWho chooses, and what a page carries');

await test('The operator makes the theme available; the page shell carries it before its first paint', async () => {
    const cfg = await json('/v1/admin/config', op(put({ changes: [{ path: 'themes.offered', value: `aimeat,${themeId}` }] })));
    assert(cfg.status === 200, `config ${cfg.status}: ${JSON.stringify(cfg.body.error)}`);
    await json(`/v1/themes/${themeId}`, op(put({ offeredStyles: [dayStyle, nightStyle] })));
    const { body } = await json('/v1/themes');
    const t = body.data.themes.find((x: any) => x.id === themeId);
    assert(!!t, 'offered');
    assert(t.sheet && t.sheet.startsWith(`/v1/themes/${themeId}/theme.css?v=`), `sheet ${t.sheet}`);
    const shell = await fetch(`${BASE}/v1/home`).then((r) => r.text());
    assert(shell.includes('window.__AIMEAT_THEMES=') && shell.includes(`"id":"${themeId}"`), 'the shell carries the snapshot');
});

await test('PUT /v1/themes/policy — who chooses, checked: an owner → 403, a wrong id → 422, the operator → saved', async () => {
    const mine = await json('/v1/themes/policy', member(put({ offered: ['aimeat'] })));
    assert(mine.status === 403, `member: ${mine.status}`);
    const bad = await json('/v1/themes/policy', op(put({ offered: ['aimeat', 'no-such-theme'] })));
    assert(bad.status === 422 && bad.body.error?.code === 'INVALID_POLICY', `bad: ${bad.status} ${bad.body.error?.code}`);
    const off = await json('/v1/themes/policy', op(put({ offered: [themeId], default: 'aimeat' })));
    assert(off.status === 422, `a default that is not offered: ${off.status}`);
    const ok = await json('/v1/themes/policy', op(put({ offered: ['aimeat', themeId], default: themeId })));
    assert(ok.status === 200 && ok.body.data.policy.default === themeId, `ok: ${ok.status} ${JSON.stringify(ok.body.data?.policy)}`);
    const cfg = await json('/v1/admin/config', op());
    assert(JSON.stringify(cfg.body).includes(`aimeat,${themeId}`), 'saved as the Config tab saves it');
});

await test('The component catalogue names the theme that styles the part', async () => {
    const { body } = await json('/v1/ui/components/slab');
    assert(body.data.themes.some((x: any) => x.theme === themeId), JSON.stringify(body.data.themes));
});

await test('A person keeps their own choice; a style the theme does not offer → 422', async () => {
    const ok = await json('/v1/themes/choice', member(put({ theme: themeId, style: nightStyle })));
    assert(ok.status === 200, `choice ${ok.status}: ${JSON.stringify(ok.body.error)}`);
    const read = await json('/v1/themes/choice', member());
    assert(read.body.data.theme === themeId && read.body.data.style === nightStyle, JSON.stringify(read.body.data));
    const bad = await json('/v1/themes/choice', member(put({ theme: 'aimeat', style: nightStyle })));
    assert(bad.status === 422 && bad.body.error?.code === 'NOT_OFFERED', `bad ${bad.status}`);
});

await test('People do not choose → FIXED; leave the node on its defaults', async () => {
    await json('/v1/admin/config', op(put({ changes: [{ path: 'themes.personal_choice', value: false }] })));
    const { status, body } = await json('/v1/themes/choice', member(put({ theme: 'aimeat' })));
    assert(status === 409 && body.error?.code === 'FIXED', `status ${status}`);
    await json('/v1/admin/config', op(put({ changes: [{ path: 'themes.personal_choice', value: true }, { path: 'themes.offered', value: '' }] })));
    const r = await json(`/v1/themes/${themeId}`, op(put({ retired: true })));
    assert(r.body.data.theme.retired === true, 'retired');
});

console.log('\nThe shipped theme Tiilitaivas');

await test('On a node with no list of its own, Tiilitaivas can be chosen and Selkeä is the default', async () => {
    const { status, body } = await json('/v1/themes');
    assert(status === 200, `status ${status}`);
    assert(body.data.policy.default === 'selkea', `default ${body.data.policy.default}`);
    assert(body.data.policy.offered.join(',') === 'selkea,aimeat,tiilitaivas', `offered ${body.data.policy.offered}`);
    const poster = body.data.themes.find((x: any) => x.id === 'aimeat');
    assert(!!poster && poster.name === 'Poster' && poster.builtin === true && poster.sheet === null, JSON.stringify(poster && { name: poster.name, sheet: poster.sheet }));
    const t = body.data.themes.find((x: any) => x.id === 'tiilitaivas');
    assert(!!t && t.name === 'Tiilitaivas' && t.builtin === true, JSON.stringify(t));
    assert(t.sheet?.startsWith('/v1/themes/tiilitaivas/theme.css?v='), `sheet ${t.sheet}`);
    assert(t.styles.length === 1 && t.styles[0].onlyMode === null, 'one style, light and dark');
    assert(t.styles[0].swatch.light.bg === '#eaf8f6' && t.styles[0].swatch.dark.bg === '#1b1726', JSON.stringify(t.styles[0].swatch));
});

await test('The page shell gives a first visitor Selkeä and carries Poster and Tiilitaivas for the pill', async () => {
    const shell = await fetch(`${BASE}/v1/home`).then((r) => r.text());
    assert(shell.includes('"id":"tiilitaivas"') && shell.includes('"name":"Poster"'), 'the snapshot names the themes');
    assert(shell.includes('"default":"selkea"'), 'the default is Selkeä');
});

await test('Its stylesheet is served from the node: light and dark values, its shapes, no outside address', async () => {
    const res = await fetch(`${BASE}/v1/themes/tiilitaivas/theme.css`);
    assert(res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/css'), `${res.status} ${res.headers.get('content-type')}`);
    const css = await res.text();
    for (const expected of ['--bg: #EAF8F6;', '--bg: #1B1726;', '--font-headline: \'Pixelify Sans\'', '--font-body: \'Baloo 2\'', '--shape-shadow-action: 4px 4px 0 0 var(--shadow);']) {
        assert(css.includes(expected), `missing ${expected}`);
    }
    assert(!/url\(|@import|https?:/i.test(css), 'no outside address');
});

await test('Its fonts come from this node, licensed in the trail', async () => {
    const sheet = await fetch(`${BASE}/lib/aimeat-fonts.css`).then((r) => r.text());
    assert(sheet.includes("font-family: 'Pixelify Sans'"), 'the faces sheet declares Pixelify Sans');
    const font = await fetch(`${BASE}/lib/fonts/pixelify-sans-var-latin.woff2`);
    assert(font.status === 200, `font ${font.status}`);
    const fonts = (await json('/v1/themes/all', op())).body.data.fonts.base.find((f: any) => f.family === 'Pixelify Sans');
    assert(fonts?.licence === 'OFL-1.1' && fonts?.licenceStatus === 'stated', JSON.stringify(fonts));
});

await test('It is read only and its name is taken → 409; a copy holds its values under new ids', async () => {
    const edit = await json('/v1/themes/tiilitaivas', op(put({ name: 'Mine' })));
    assert(edit.status === 409 && edit.body.error?.code === 'READ_ONLY', `edit ${edit.status} ${edit.body.error?.code}`);
    const taken = await json('/v1/themes', op(post({ name: 'tiilitaivas' })));
    assert(taken.status === 409 && taken.body.error?.code === 'NAME_TAKEN', `name ${taken.status} ${taken.body.error?.code}`);
    const copy = await json('/v1/themes', op(post({ name: 'Oma tiili', basedOn: 'tiilitaivas' })));
    assert(copy.status === 201, `copy ${copy.status}: ${JSON.stringify(copy.body.error)}`);
    const t = copy.body.data.theme;
    assert(t.builtin === false && t.basedOn === 'tiilitaivas', 'the copy is the operator\'s own');
    assert(t.styles.length === 1 && t.styles[0].id !== 'tiilitaivas' && t.styles[0].light['--bg'] === '#EAF8F6', JSON.stringify(t.styles[0].id));
    assert(t.shapes['--shape-corner'] === '14px' && (t.css ?? '').includes('--primaryHover'), 'shapes and theme CSS copied');
    const own = await json(`/v1/themes/${t.id}`, op(put({ retired: true })));
    assert(own.status === 200, `retire the copy ${own.status}`);
});

await test('A person chooses it and the choice is kept on their account', async () => {
    const ok = await json('/v1/themes/choice', member(put({ theme: 'tiilitaivas' })));
    assert(ok.status === 200 && ok.body.data.style === 'tiilitaivas', `choice ${ok.status}: ${JSON.stringify(ok.body)}`);
    const read = await json('/v1/themes/choice', member());
    assert(read.body.data.theme === 'tiilitaivas' && read.body.data.style === 'tiilitaivas', JSON.stringify(read.body.data));
});

await test('The operator takes it off the list: only Poster is saved as written, the choice → 422, and it comes back', async () => {
    const only = await json('/v1/themes/policy', op(put({ offered: ['aimeat'], default: 'aimeat' })));
    assert(only.status === 200, `policy ${only.status}: ${JSON.stringify(only.body.error)}`);
    const after = await json('/v1/themes');
    assert(after.body.data.policy.offered.join(',') === 'aimeat', `offered ${after.body.data.policy.offered}`);
    assert(!after.body.data.themes.some((x: any) => x.id === 'tiilitaivas'), 'not offered any more');
    const refused = await json('/v1/themes/choice', member(put({ theme: 'tiilitaivas' })));
    assert(refused.status === 422 && refused.body.error?.code === 'NOT_OFFERED', `choice ${refused.status} ${refused.body.error?.code}`);
    const back = await json('/v1/themes/policy', op(put({ offered: ['selkea', 'aimeat', 'tiilitaivas'], default: 'selkea' })));
    assert(back.status === 200 && back.body.data.policy.offered.join(',') === 'selkea,aimeat,tiilitaivas', JSON.stringify(back.body.data?.policy));
    const cfg = await json('/v1/admin/config', op());
    assert(cfg.body.data?.schema?.['themes.offered']?.value === '', `the node's own list is saved empty: ${JSON.stringify(cfg.body.data?.schema?.['themes.offered']?.value)}`);
});

console.log('\nThe shipped theme Selkeä');

await test('On a node with no list of its own Selkeä is offered first and is the default; it is built in and its sheet is served', async () => {
    const offered = await json('/v1/themes');
    assert(offered.body.data.policy.offered[0] === 'selkea' && offered.body.data.policy.default === 'selkea', JSON.stringify(offered.body.data.policy));
    assert(offered.body.data.themes[0]?.id === 'selkea', 'listed first in the pill');
    const all = await json('/v1/themes/all', op());
    const t = all.body.data.themes.find((x: any) => x.id === 'selkea');
    assert(!!t && t.name === 'Selkeä' && t.builtin === true, JSON.stringify(t && { id: t.id, name: t.name, builtin: t.builtin }));
    // Three styles with a dark mode since 2026-12-07 (one light-only style until then): Luumu the default.
    assert(t.styles.length === 3 && t.styles.every((s: any) => s.onlyMode === null) && t.defaultStyle === 'selkea', 'three styles, light and dark');
    assert(t.styles.map((s: any) => s.name).join(',') === 'Luumu,Yösini,Petrooli', JSON.stringify(t.styles.map((s: any) => s.name)));
    const res = await fetch(`${BASE}/v1/themes/selkea/theme.css`);
    assert(res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/css'), `${res.status} ${res.headers.get('content-type')}`);
    const css = await res.text();
    for (const expected of ['--bg: #FAFAF8;', '--font-body: \'Hanken Grotesk\'', '--shape-corner: 4px;', '.poster-section-title small.og-sec-num { order: -1;', 'min-height: 40px; line-height: 19px;']) {
        assert(css.includes(expected), `missing ${expected}`);
    }
    assert(!/url\(|@import|https?:/i.test(css), 'no outside address');
});

await test('A member chooses it; the operator may make Poster the default, and a list without Selkeä refuses the choice → 422', async () => {
    const listed = (await json('/v1/themes')).body.data.themes.find((x: any) => x.id === 'selkea');
    assert(listed?.sheet?.startsWith('/v1/themes/selkea/theme.css?v='), `sheet ${listed?.sheet}`);
    assert(listed.styles.length === 3 && listed.styles[0].onlyMode === null && listed.styles[0].swatch.light.bg === '#fafaf8' && listed.styles[0].swatch.dark.bg === '#241a2c', JSON.stringify(listed.styles[0]));
    const ok = await json('/v1/themes/choice', member(put({ theme: 'selkea' })));
    assert(ok.status === 200 && ok.body.data.style === 'selkea', `choice ${ok.status}: ${JSON.stringify(ok.body)}`);
    const read = await json('/v1/themes/choice', member());
    assert(read.body.data.theme === 'selkea' && read.body.data.style === 'selkea', JSON.stringify(read.body.data));
    const def = await json('/v1/themes/policy', op(put({ default: 'aimeat' })));
    assert(def.status === 200 && def.body.data.policy.default === 'aimeat', JSON.stringify(def.body.data?.policy ?? def.body.error));
    const off = await json('/v1/themes/policy', op(put({ offered: ['aimeat', 'tiilitaivas'], default: 'aimeat' })));
    assert(off.status === 200 && off.body.data.policy.offered.join(',') === 'aimeat,tiilitaivas', JSON.stringify(off.body.data?.policy ?? off.body.error));
    const refused = await json('/v1/themes/choice', member(put({ theme: 'selkea' })));
    assert(refused.status === 422 && refused.body.error?.code === 'NOT_OFFERED', `choice ${refused.status} ${refused.body.error?.code}`);
    const back = await json('/v1/themes/policy', op(put({ offered: ['selkea', 'aimeat', 'tiilitaivas'], default: 'selkea' })));
    assert(back.status === 200 && back.body.data.policy.offered.join(',') === 'selkea,aimeat,tiilitaivas' && back.body.data.policy.default === 'selkea', JSON.stringify(back.body.data?.policy));
});

await test('It is read only, its name and id cannot be taken → 409, and a copy of it is the operator\'s own', async () => {
    const edit = await json('/v1/themes/selkea', op(put({ name: 'Mine' })));
    assert(edit.status === 409 && edit.body.error?.code === 'READ_ONLY', `edit ${edit.status} ${edit.body.error?.code}`);
    const taken = await json('/v1/themes', op(post({ name: 'Selkeä' })));
    assert(taken.status === 409 && taken.body.error?.code === 'NAME_TAKEN', `name ${taken.status} ${taken.body.error?.code}`);
    const sameSlug = await json('/v1/themes', op(post({ name: 'selkea' })));
    assert(sameSlug.status === 201 && sameSlug.body.data.theme.id !== 'selkea', `id ${sameSlug.status} ${sameSlug.body.data?.theme?.id}`);
    const still = await json('/v1/themes/all', op());
    assert(still.body.data.themes.find((x: any) => x.id === 'selkea')?.builtin === true, 'the shipped theme keeps its id');
    await json(`/v1/themes/${sameSlug.body.data.theme.id}`, op(put({ retired: true })));
    const copy = await json('/v1/themes', op(post({ name: 'Oma selkeä', basedOn: 'selkea' })));
    assert(copy.status === 201, `copy ${copy.status}: ${JSON.stringify(copy.body.error)}`);
    const t = copy.body.data.theme;
    assert(t.builtin === false && t.basedOn === 'selkea', 'the copy is the operator\'s own');
    assert(t.styles.length === 3 && t.styles[0].id !== 'selkea' && t.styles[0].onlyMode === null && t.styles[0].light['--bg'] === '#FAFAF8', JSON.stringify(t.styles[0].id));
    assert(t.shapes['--shape-corner'] === '4px' && (t.css ?? '').includes('og-sec-num'), 'shapes and theme CSS copied');
    const own = await json(`/v1/themes/${t.id}`, op(put({ retired: true })));
    assert(own.status === 200, `retire the copy ${own.status}`);
});

// ─── Summary ───
console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
