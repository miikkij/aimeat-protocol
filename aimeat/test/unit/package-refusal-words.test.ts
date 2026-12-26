/**
 * @file package-refusal-words.test.ts
 * @description What the extension of an example package refuses reaches a person in the page's
 *   language. An extension answers { ok: false, code, error }: `error` is English for an AI, `code` is
 *   fixed, and the package's app has its own words for the code in en, fi and es.
 *
 *   Both halves are the shipped ones: the refusal comes from the package's real script, run in the
 *   real sandbox, and the sentence comes from the word table and the function of the package's real
 *   app, evaluated from the HTML that an install registers.
 * @structure every refusal has a code · the word tables hold the same codes in three languages ·
 *   shop front · back office · company brain · marketplace · IAM dashboard · no code, unknown code
 * @usage pnpm exec vitest run test/unit/package-refusal-words.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-23 - Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import vm from 'node:vm';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { executeExtensionAction } from '../../src/services/extension/runtime.js';
import { loadConfig } from '../../src/config.js';
import type { ExamplePackageDef } from '../../src/data/example-packages.js';
import { businesslauncherPackage } from '../../src/data/businesslauncher-package.js';
import { companyBrainPackage } from '../../src/data/company-brain-package.js';
import { aimeatMarketplacePackage } from '../../src/data/aimeat-marketplace-package.js';
import { aimeatIamPackage } from '../../src/data/aimeat-iam-package.js';

const LANGS = ['en', 'fi', 'es'] as const;
type Lang = (typeof LANGS)[number];
type Answer = Record<string, unknown>;

const OWNER = 'alice@aimeat-local-001-dev';
const OTHER = 'bob@aimeat-local-001-dev';

const contentOf = (def: ExamplePackageDef, id: string) => String(def.components.find((c) => c.id === id)?.content);
const scriptsOf = (def: ExamplePackageDef, id: string) =>
    (JSON.parse(contentOf(def, id)) as { scripts: Record<string, string> }).scripts;

const PACKAGES = {
    shop: { ext: scriptsOf(businesslauncherPackage(), 'ext-shop'), apps: { front: contentOf(businesslauncherPackage(), 'app-shop.html'), office: contentOf(businesslauncherPackage(), 'app-back-office.html') } },
    brain: { ext: scriptsOf(companyBrainPackage(), 'ext-brain'), apps: { brain: contentOf(companyBrainPackage(), 'app-brain.html') } },
    marketplace: { ext: scriptsOf(aimeatMarketplacePackage(), 'extension-marketplace'), apps: { market: contentOf(aimeatMarketplacePackage(), 'app-marketplace') } },
    iam: { ext: scriptsOf(aimeatIamPackage(), 'extension-iam'), apps: { dashboard: contentOf(aimeatIamPackage(), 'app-dashboard') } },
};

/** One top-level function of an app's script, as source: one line, or up to its closing brace. */
function fn(html: string, name: string): string {
    const at = html.indexOf(`\n    function ${name}(`);
    if (at === -1) throw new Error(`the app has no function ${name}`);
    const line = html.slice(at + 1, html.indexOf('\n', at + 1));
    return line.trimEnd().endsWith('}') ? line : html.slice(at + 1, html.indexOf('\n    }\n', at) + 7);
}

/** The app's word table and the named functions, evaluated as the browser of that language has them. */
function wordsOf(html: string, lang: Lang, functions: string[]): Record<string, unknown> & { T: Record<Lang, Record<string, string>> } {
    const from = html.indexOf('\n    var T = {');
    const table = html.slice(from, html.indexOf('\n    };\n', from) + 8);
    const status = { textContent: '', className: '' };
    const sandbox = { status, statusNow: null, document: { getElementById: () => status } };
    return vm.runInNewContext(
        `var lang = '${lang}';${table}${functions.map((f) => fn(html, f)).join('\n')}
        ({ T: T, status: status, ${functions.map((f) => `${f}: ${f}`).join(', ')} })`, sandbox) as never;
}

/** What the app writes for this answer, in each of the three languages. */
function shown(html: string, answer: Answer | null, general: string): Record<Lang, string> {
    return Object.fromEntries(LANGS.map((lang) => {
        const app = wordsOf(html, lang, ['t', 'refusal']);
        return [lang, (app.refusal as (a: Answer | null, g: string) => string)(answer, general)];
    })) as Record<Lang, string>;
}

/** Three texts a person can read: all there, all different, no value left out, none the raw English. */
function expectThree(texts: Record<Lang, string>, answer: Answer): void {
    expect(new Set(Object.values(texts)).size).toBe(3);
    for (const text of Object.values(texts)) {
        expect(text.length).toBeGreaterThan(10);
        expect(text).not.toMatch(/\{\w+\}|\bundefined\b|\bnull\b/);
        expect(text).not.toContain(String(answer.error));
        expect(text).not.toContain(String(answer.code));
    }
}

describe('a package app words what its extension refuses', () => {
    let storage: SqliteStorage;
    beforeEach(() => { storage = new SqliteStorage(':memory:'); });

    /** One action of a package's extension, run as this person; alice installed it. */
    function run(pkg: keyof typeof PACKAGES, file: string, gaii: string, input: unknown): Promise<Answer> {
        const ctx = buildExtensionCtx({
            capabilities: { network: true, ai: true, email: true, payments: true, declared: true },
            config: loadConfig().config, storage: storage as never, extMemoryOwner: `ext:${pkg}`,
            extension: { name: pkg, owner: OWNER.split('@')[0] },
            caller: { gaii, owner: gaii.split('@')[0], roles: ['owner'] } as never, extConfig: {}, logPrefix: 'test',
        });
        return executeExtensionAction(PACKAGES[pkg].ext[file], ctx, input as never,
            { memoryMb: 64, timeoutMs: 5000, maxApiCalls: 200 }) as Promise<Answer>;
    }

    it.each(Object.entries(PACKAGES))('%s: every refusal in the scripts has a code', (_name, pkg) => {
        for (const [file, source] of Object.entries(pkg.ext)) {
            // An object that carries an error sentence: the text from its `{` to `error:`.
            const refusals = source.match(/\{[^{}]*\berror: (?:'|op \+)/g) ?? [];
            for (const r of refusals) expect(r, `${file}: ${r}`).toMatch(/code: '[A-Z][A-Z_]+'/);
        }
        expect(Object.values(pkg.ext).join('\n')).toMatch(/code: '/);
    });

    it.each(Object.entries(PACKAGES).flatMap(([name, pkg]) => Object.entries(pkg.apps).map(([app, html]) => [`${name}/${app}`, html, pkg.ext] as const)))(
        '%s: the word table has the same codes in en, fi and es, and only codes the extension gives', (_name, html, ext) => {
            const { T } = wordsOf(html, 'en', ['t']);
            const codes = (lang: Lang) => Object.keys(T[lang]).filter((k) => k.startsWith('err_')).sort();
            expect(codes('en').length).toBeGreaterThan(0);
            expect(codes('fi')).toEqual(codes('en'));
            expect(codes('es')).toEqual(codes('en'));
            const source = Object.values(ext).join('\n');
            for (const k of codes('en')) expect(source).toContain(`code: '${k.slice(4)}'`);
        });

    it('shop front: the last one is gone, and the number left stands in the sentence', async () => {
        await run('shop', 'admin.js', OWNER, { op: 'configure', name: 'Test shop' });
        await run('shop', 'admin.js', OWNER, { op: 'set_stock', units: { mug: 2 } });
        const answer = await run('shop', 'reserve.js', OTHER, { sku: 'mug', qty: 3, reservationId: 'r1', expiresAt: new Date(Date.now() + 60_000).toISOString() });
        expect(answer).toEqual({ ok: false, code: 'NOT_ENOUGH_LEFT', error: 'not enough left', left: 2 });
        const texts = shown(PACKAGES.shop.apps.front, answer, 'holdFailed');
        expectThree(texts, answer);
        expect(texts.fi).toBe('Tuotetta ei ole tarpeeksi jäljellä. Jäljellä nyt: 2.');
        expect(texts.es).toContain('Disponibles ahora: 2.');
    });

    it('back office: somebody else, a number below zero, a page with no text', async () => {
        await run('shop', 'admin.js', OWNER, { op: 'configure', name: 'Test shop' });
        const office = PACKAGES.shop.apps.office;

        const stranger = await run('shop', 'admin.js', OTHER, { op: 'set_stock', units: { mug: 1 } });
        expect(stranger.code).toBe('NOT_SHOP_OWNER');
        expectThree(shown(office, stranger, 'saveFailed'), stranger);

        const negative = await run('shop', 'admin.js', OWNER, { op: 'set_stock', units: { 'mug-01': -1 } });
        expect(negative.code).toBe('UNITS_NEGATIVE');
        for (const text of Object.values(shown(office, negative, 'saveFailed'))) expect(text).toContain('mug-01');

        const empty = await run('shop', 'admin.js', OWNER, { op: 'publish_pages', pages: { delivery: { markdown: ' ' } } });
        expect(empty.code).toBe('PAGE_EMPTY');
        const texts = shown(office, empty, 'publishFailed');
        expectThree(texts, empty);
        // The page is named by the word its button has, never by its key.
        expect(texts.fi).toContain('toimitus');
        expect(texts.es).toContain('entrega');
    });

    it('company brain: a kind it does not know, and somebody else', async () => {
        const html = PACKAGES.brain.apps.brain;
        const kind = await run('brain', 'admin.js', OWNER, { op: 'put_source', source: { id: 'bank', kind: 'parrot' } });
        expect(kind.code).toBe('SOURCE_KIND_UNKNOWN');
        const texts = shown(html, kind, 'sourceFailed');
        expectThree(texts, kind);
        for (const text of Object.values(texts)) expect(text).toContain('parrot');

        const stranger = await run('brain', 'admin.js', OTHER, { op: 'state' });
        expect(stranger.code).toBe('NOT_BRAIN_OWNER');
        expectThree(shown(html, stranger, 'sourcesFailed'), stranger);
    });

    it('marketplace: a listing with no title', async () => {
        const answer = await run('marketplace', 'post.js', OTHER, { title: '' });
        expect(answer).toEqual({ ok: false, code: 'TITLE_REQUIRED', error: 'title required' });
        expectThree(shown(PACKAGES.marketplace.apps.market, answer, 'postFailed'), answer);
    });

    it('IAM dashboard: a refused save is shown as refused, never as saved', async () => {
        await run('iam', 'admin.js', OWNER, { op: 'claim' });
        const answer = await run('iam', 'admin.js', OTHER, { op: 'setRoles', roles: { admin: ['*'] } });
        expect(answer).toEqual({ ok: false, code: 'NOT_OWNER', error: 'forbidden: owner only' });
        const texts = Object.fromEntries(LANGS.map((lang) => {
            const app = wordsOf(PACKAGES.iam.apps.dashboard, lang, ['t', 'setStatus', 'refused']);
            const refused = app.refused as (r: unknown) => boolean;
            expect(refused({ ok: true, data: { ok: true, roles: {} } })).toBe(false);
            expect(refused({ ok: true, data: answer })).toBe(true);
            return [lang, (app.status as { textContent: string }).textContent];
        })) as Record<Lang, string>;
        expectThree(texts, answer);
    });

    it('an answer with no code, or a code the app does not know, gets the general sentence', () => {
        const old = { ok: false, error: 'not enough left' };
        const unknown = { ok: false, code: 'SOMETHING_NEW', error: 'a sentence nobody translated' };
        const front = PACKAGES.shop.apps.front;
        for (const answer of [old, unknown, null]) {
            const texts = shown(front, answer, 'holdFailed');
            expect(texts.fi).toBe('Varaus ei onnistunut. Yritä hetken päästä uudelleen.');
            expect(new Set(Object.values(texts)).size).toBe(3);
        }
        // The marketplace already shows the detail in its message, so there the raw text stays after it.
        expect(shown(PACKAGES.marketplace.apps.market, unknown, 'postFailed').fi)
            .toBe('tallennus epäonnistui (a sentence nobody translated)');
    });
});
