/**
 * @file test/unit/app-payments-guide.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app builder is told about payments stays true to the code:
 *   - every AIMEAT.commerce and AIMEAT.iam.membership call the platform section `payments`, the skill
 *     aimeat-app-payments and the app template comp-paid-once name is a function the served library
 *     has (static/sdk-libs/commerce/, static/sdk-libs/iam/membership.js);
 *   - every aimeat_app_manage action they name is in the tool's catalogue;
 *   - every refusal code the skill's table names is one the purchase code throws;
 *   - the section is served as build-app-atelier/payments, listed in the platform index, and fits
 *     one tool answer;
 *   - the template is in the registry, and the sale check says a blocker when no payment account is
 *     stored and names a test key as a test key.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-payments-guide.test.ts
 * @version-history
 *   2026-12-25 — Imports sellerKeyMode from commerce/psp-secrets.ts, where it moved.
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PAYMENTS_SECTION, APP_PAYMENTS_SKILL_ENTRY } from '../../src/data/builtin-skills.app-payments.js';
import { COMP_PAID_ONCE } from '../../src/data/app-templates/components.js';
import { getAppTemplates } from '../../src/data/app-templates.js';
import { BUILTIN_SKILLS } from '../../src/data/builtin-skills.js';
import { atelierPlatformPiece, ATELIER_PLATFORM } from '../../src/services/builder/atelier-platform.js';
import { HARD_PART_CHARS } from '../../src/services/builder/internal/app-layers.js';
import { APP_MANAGE_ACTIONS } from '../../src/tool-catalog/definitions/app-manage.js';
import { sellerKeyMode } from '../../src/commerce/psp-secrets.js';

const src = (rel: string): string => readFileSync(resolve(__dirname, '../../src', rel), 'utf8');
const TEXTS: Record<string, string> = {
    'the platform section': PAYMENTS_SECTION,
    'the skill': APP_PAYMENTS_SKILL_ENTRY.skillMd,
    'the template': COMP_PAID_ONCE,
};

/** The method names a library object declares: `name(` and `async name(` at the start of a line. */
function methodsOf(source: string): Set<string> {
    return new Set([...source.matchAll(/^\s+(?:async\s+)?([a-zA-Z]\w*)\s*\([^)]*\)\s*\{/gm)].map(m => m[1]!));
}

describe('the calls the payment guide names exist in the served libraries', () => {
    const commerce = new Set([...methodsOf(src('static/sdk-libs/commerce/index.js')), ...methodsOf(src('static/sdk-libs/commerce/products.js'))]);
    const membership = methodsOf(src('static/sdk-libs/iam/membership.js'));

    for (const [where, text] of Object.entries(TEXTS)) {
        it(`${where}: AIMEAT.commerce.*`, () => {
            const named = [...text.matchAll(/AIMEAT\.commerce\.([a-zA-Z]\w*)/g)].map(m => m[1]!);
            expect(named.length).toBeGreaterThan(0);
            expect(named.filter(n => !commerce.has(n))).toEqual([]);
        });
        it(`${where}: AIMEAT.iam.membership.*`, () => {
            const named = [...text.matchAll(/AIMEAT\.iam\.membership\.([a-zA-Z]\w*)/g)].map(m => m[1]!);
            expect(named.filter(n => !membership.has(n))).toEqual([]);
        });
    }

    it('the three calls a page needs are the ones the library documents for it', () => {
        for (const call of ['finishPurchase', 'isPaid', 'buyProduct', 'paidPurchase', 'usePurchase', 'purchaseLink', 'products', 'saleCheck']) {
            expect(commerce.has(call), call).toBe(true);
        }
        expect(PAYMENTS_SECTION).toContain('AIMEAT.commerce.finishPurchase()');
        expect(PAYMENTS_SECTION).toContain("AIMEAT.commerce.buyProduct('card', { ref: cardId })");
    });
});

describe('the tool actions and refusal codes the guide names exist', () => {
    it('every aimeat_app_manage action named is in the catalogue', () => {
        const actions = new Set(Object.keys(APP_MANAGE_ACTIONS));
        for (const [where, text] of Object.entries(TEXTS)) {
            const named = [...text.matchAll(/action:? ["`]?([a-z_]+)["`]?/g)].map(m => m[1]!).filter(a => a.includes('_') || actions.has(a));
            expect(named.filter(a => !actions.has(a)), where).toEqual([]);
        }
        for (const a of ['products_get', 'products_set', 'purchases', 'sale_check']) expect(actions.has(a), a).toBe(true);
    });

    it('every refusal code in the skill\'s table is thrown by the purchase code or the card page', () => {
        const thrown = src('commerce/product-sale.ts') + src('commerce/stripe-checkout.ts') + src('commerce/stripe-handler.ts');
        const table = APP_PAYMENTS_SKILL_ENTRY.skillMd.slice(APP_PAYMENTS_SKILL_ENTRY.skillMd.indexOf('## When it does not work'));
        const codes = [...table.matchAll(/`([A-Z][A-Z_]{4,})`/g)].map(m => m[1]!);
        expect(codes.length).toBeGreaterThan(5);
        expect(codes.filter(c => !thrown.includes(c))).toEqual([]);
    });
});

describe('where a builder finds it', () => {
    it('the section is served as build-app-atelier/payments and listed in the platform index', () => {
        const piece = atelierPlatformPiece('payments', 'https://node.example');
        expect(piece?.text).toBe(PAYMENTS_SECTION);
        expect(piece!.text.startsWith('## ')).toBe(true);
        expect(piece!.text.length).toBeLessThan(HARD_PART_CHARS);
        expect(ATELIER_PLATFORM.some(s => s.id === 'payments')).toBe(true);
        expect(atelierPlatformPiece('platform', 'https://node.example')!.text).toContain('payments');
    });

    it('the skill is a built-in with a description that names the situations, and holds the section', () => {
        const skill = BUILTIN_SKILLS.find(s => s.name === 'aimeat-app-payments');
        expect(skill).toBeDefined();
        expect(skill!.skillMd).toMatch(/^---\nname: aimeat-app-payments\ndescription: .*sell.*paywall.*Stripe/s);
        expect(skill!.skillMd).toContain('## One thing once');
        expect(skill!.skillMd).toContain('comp-paid-once');
    });

    it('the template is in the registry with the libraries it loads', () => {
        const t = getAppTemplates().find(x => x.id === 'comp-paid-once');
        expect(t?.kind).toBe('component');
        expect(t?.libs).toEqual(['aimeat-auth', 'aimeat-commerce']);
        expect(t?.content).toBe(COMP_PAID_ONCE);
        // A snippet inside a TypeScript template string: a stray backtick would have closed it.
        expect(COMP_PAID_ONCE).not.toContain('`');
        // The snippet is pasted into an inline script, and a closing script tag anywhere in it, a
        // comment included, ends that script there: the first build from this template ran 135
        // characters of it and showed an empty Buy button with no error (sandbox, 2026-12-01).
        expect(COMP_PAID_ONCE.toLowerCase()).not.toContain('</script');
    });
});

describe('sellerKeyMode: which mode the stored Stripe key charges in', () => {
    const config = { encryptionKey: null, totpSecretEncryptionKey: null };
    it('reads test from a test key, live from any other, none from nothing', () => {
        expect(sellerKeyMode(config, { secretKey: 'sk_test_abc' })).toBe('test');
        expect(sellerKeyMode(config, { secretKey: 'rk_test_abc' })).toBe('test');
        expect(sellerKeyMode(config, { secretKey: 'sk_live_abc' })).toBe('live');
        expect(sellerKeyMode(config, { secretKey: 'rk_live_abc' })).toBe('live');
        expect(sellerKeyMode(config, {})).toBe('none');
        expect(sellerKeyMode(config, undefined)).toBe('none');
    });
});
