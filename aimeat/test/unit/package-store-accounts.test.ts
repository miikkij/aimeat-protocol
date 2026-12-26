/**
 * @file package-store-accounts.test.ts
 * @description The two example packages whose extension keeps one record that several people write: the
 *   listings of aimeat-marketplace and the role list of aimeat-iam. Runs the packages' own scripts in
 *   the sandbox on a real store.
 *
 *   Held: one account's listings never remove another's and are limited; a full store refuses with a
 *   code; a person removes what their own agent posted and the installer removes any; only the owner of
 *   a role list says whose it is; two writes at the same moment both count.
 * @structure marketplace: room for everybody · who removes · two at once · the page
 *   · aimeat-iam: whose list it is · two at once · the dashboard when the person changes · the first request
 * @usage pnpm exec vitest run test/unit/package-store-accounts.test.ts
 * @version-history
 *   v1.1.0 - 2026-12-27 - The first request of a new installation, and the dashboard at sign-out.
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import vm from 'node:vm';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { executeExtensionAction } from '../../src/services/extension/runtime.js';
import { loadConfig } from '../../src/config.js';
import type { ExamplePackageDef } from '../../src/data/example-packages.js';
import { aimeatMarketplacePackage } from '../../src/data/aimeat-marketplace-package.js';
import { aimeatIamPackage } from '../../src/data/aimeat-iam-package.js';

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const CAROL = `carol@${NODE}`;
const agentOf = (person: string) => `helper#${person}`;

type Answer = Record<string, unknown>;
interface Listing { id: string; title: string; desc: string; at: string; seller: string }

const scriptsOf = (def: ExamplePackageDef, id: string) =>
    (JSON.parse(String(def.components.find((c) => c.id === id)?.content)) as { scripts: Record<string, string> }).scripts;
const SCRIPTS = {
    marketplace: scriptsOf(aimeatMarketplacePackage(), 'extension-marketplace'),
    iam: scriptsOf(aimeatIamPackage(), 'extension-iam'),
};

let storage: SqliteStorage;
beforeEach(() => { storage = new SqliteStorage(':memory:'); });

/**
 * One action, run as this identity; `installer` installed the extension. `meanwhile` runs once, after
 * the script has read and before its first write lands: another request at the same moment.
 */
function run(pkg: keyof typeof SCRIPTS, file: string, gaii: string, input: unknown, opts: { installer?: string; meanwhile?: () => Promise<unknown> } = {}): Promise<Answer> {
    const ctx = buildExtensionCtx({
        capabilities: { network: true, ai: true, email: true, payments: true, declared: true },
        config: loadConfig().config, storage: storage as never, extMemoryOwner: `ext:${pkg}`,
        extension: { name: pkg, owner: opts.installer ?? 'alice' },
        caller: { gaii, owner: gaii.split('#').pop()!.split('@')[0], roles: ['owner'] } as never, extConfig: {}, logPrefix: 'test',
    });
    let pending = opts.meanwhile;
    const set = ctx.memory.set;
    ctx.memory.set = async (key, value, o) => {
        const other = pending;
        pending = undefined;
        if (other) await other();
        return set(key, value, o);
    };
    return executeExtensionAction(SCRIPTS[pkg][file], ctx, input as never,
        { memoryMb: 64, timeoutMs: 5000, maxApiCalls: 200 }) as Promise<Answer>;
}

const post = (gaii: string, input: Answer, opts?: Parameters<typeof run>[4]) => run('marketplace', 'post.js', gaii, input, opts);
const remove = (gaii: string, id: string, opts?: Parameters<typeof run>[4]) => run('marketplace', 'remove.js', gaii, { id }, opts);
const listings = async () => ((await storage.getMemory('ext:marketplace', 'listings'))?.value ?? []) as Listing[];

/** Listings as they stand in the store, written past the script: this many of each of these sellers. */
async function stock(sellers: string[], each: number, desc = ''): Promise<void> {
    const at = new Date().toISOString();
    const value = sellers.flatMap((seller) => Array.from({ length: each }, (_, i) => ({
        id: `${seller}-${i}`, title: `Item ${i}`, price: '', desc, imageUrl: '', seller, at,
    })));
    await storage.setMemory({ key: 'listings', ownerGaii: 'ext:marketplace', value, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
}

describe('aimeat-marketplace: room for everybody', () => {
    it('one account has at most 50 listings, its agents\' included, and nobody else\'s goes', async () => {
        await post(ALICE, { title: 'A lamp', id: 'lamp' });
        for (let i = 0; i < 50; i++) expect((await post(i % 2 ? BOB : agentOf(BOB), { title: `Item ${i}`, id: `b${i}` })).ok).toBe(true);
        for (const who of [BOB, agentOf(BOB)]) {
            expect(await post(who, { title: 'One more' })).toMatchObject({ ok: false, code: 'LISTING_LIMIT', max: 50 });
        }
        expect((await listings()).map((l) => l.id)).toContain('lamp');
        expect((await post(CAROL, { title: 'A chair' })).ok).toBe(true);
        // Room again as soon as one of them is gone.
        await remove(BOB, 'b0');
        expect((await post(BOB, { title: 'One more' })).ok).toBe(true);
    });

    it('a full marketplace refuses the new listing and keeps every old one', async () => {
        const sellers = Array.from({ length: 10 }, (_, i) => `seller${i}@${NODE}`);
        await stock(sellers, 50);
        expect(await post(CAROL, { title: 'A chair' })).toMatchObject({ ok: false, code: 'MARKETPLACE_FULL' });
        expect(await listings()).toHaveLength(500);
        expect((await listings()).at(-1)?.seller).toBe(sellers[9]);
    });

    it('a marketplace whose text fills the record answers the same code, not a failed run', async () => {
        await stock(Array.from({ length: 6 }, (_, i) => `seller${i}@${NODE}`), 43, 'x'.repeat(3990));
        expect(await post(CAROL, { title: 'A chair', desc: 'y'.repeat(4000) })).toMatchObject({ ok: false, code: 'MARKETPLACE_FULL' });
        expect(await listings()).toHaveLength(258);
    });

    it('an id and a time are short, whatever is sent', async () => {
        await post(BOB, { title: 'A table', id: 'i'.repeat(300_000), at: 'a'.repeat(300_000) });
        const [table] = await listings();
        expect(table.id.length).toBeLessThanOrEqual(100);
        expect(table.at.length).toBeLessThanOrEqual(40);
        expect((await post(ALICE, { title: 'A lamp' })).ok).toBe(true);
    });

    it.each([['control characters', '\u0001'], ['half characters', '\ud83d'], ['Chinese', '\u4e00']])('one account\'s 50 longest listings leave room for the next seller: %s', async (_name, letter) => {
        for (let i = 0; i < 50; i++) expect((await post(BOB, { title: 'T', id: `b${i}`, desc: letter.repeat(4000) })).ok).toBe(true);
        expect((await post(ALICE, { title: 'A lamp', desc: 'A fine lamp' })).ok).toBe(true);
    });

    it('a listing keeps its line breaks, its letters and its emoji', async () => {
        const desc = 'Hyvä tuoli.\n\tNouto Äänekoskelta \u{1F6CB}';
        await post(BOB, { title: 'Tuoli', desc, id: 'chair', at: '2026-12-26T10:00:00.000Z' });
        expect((await listings())[0]).toMatchObject({ id: 'chair', title: 'Tuoli', desc, at: '2026-12-26T10:00:00.000Z', seller: BOB });
    });
});

describe('aimeat-marketplace: who removes a listing', () => {
    it('the seller and the person whose agent posted it, and nobody else', async () => {
        await post(agentOf(BOB), { title: 'By the agent', id: 'agents' });
        await post(BOB, { title: 'By the person', id: 'persons' });
        expect(await remove(CAROL, 'agents')).toMatchObject({ ok: true, removed: 0 });
        expect(await remove(BOB, 'agents')).toMatchObject({ ok: true, removed: 1 });
        expect(await remove(agentOf(BOB), 'persons')).toMatchObject({ ok: true, removed: 1 });
        expect(await listings()).toEqual([]);
    });

    it('the installer and the installer\'s agent remove any listing, a visitor with the same short name does not', async () => {
        await post(BOB, { title: 'One', id: 'one' });
        await post(BOB, { title: 'Two', id: 'two' });
        const visitor = buildVisitor('alice@another-node');
        expect(await visitor('remove.js', { id: 'one' })).toMatchObject({ removed: 0 });
        expect(await visitor('me.js', {})).toEqual({ ok: true, installer: false });
        expect(await remove(ALICE, 'one')).toMatchObject({ removed: 1 });
        expect(await remove(agentOf(ALICE), 'two', { installer: ALICE })).toMatchObject({ removed: 1 });
        expect(await run('marketplace', 'me.js', ALICE, {})).toEqual({ ok: true, installer: true });
        expect(await run('marketplace', 'me.js', BOB, {})).toEqual({ ok: true, installer: false });
    });

    it('a listing posted with somebody else\'s id gets one of its own, so a removal takes one listing', async () => {
        await post(CAROL, { title: 'A chair', id: 'same' });
        const second = await post(BOB, { title: 'A copy', id: 'same' });
        expect(second.ok).toBe(true);
        expect(second.id).not.toBe('same');
        expect(await remove(ALICE, String(second.id))).toMatchObject({ removed: 1 });
        expect((await listings()).map((l) => l.title)).toEqual(['A chair']);
    });
});

describe('aimeat-marketplace: the page', () => {
    it('shows the remove button for the listings the store lets this person remove', () => {
        const html = String(aimeatMarketplacePackage().components.find((c) => c.id === 'app-marketplace')?.content);
        const from = html.indexOf('    function mayRemove(');
        const source = html.slice(from, html.indexOf('\n    }\n', from) + 7);
        const shows = (session: unknown, installer: boolean, seller: string | null) =>
            vm.runInNewContext(`${source}; mayRemove({ seller: seller })`, { session, installer, seller });
        const bob = { ghii: BOB };
        expect([shows(bob, false, BOB), shows(bob, false, agentOf(BOB)), shows(bob, false, CAROL), shows(bob, false, null)]).toEqual([true, true, false, false]);
        expect([shows(bob, true, CAROL), shows(null, true, CAROL)]).toEqual([true, false]);
    });
});

/** A caller from another node: the node gives its full identity as the owner. */
function buildVisitor(ghii: string) {
    return (file: string, input: unknown): Promise<Answer> => {
        const ctx = buildExtensionCtx({
            capabilities: { network: true, ai: true, email: true, payments: true, declared: true },
            config: loadConfig().config, storage: storage as never, extMemoryOwner: 'ext:marketplace',
            extension: { name: 'marketplace', owner: 'alice' },
            caller: { gaii: ghii, owner: ghii, roles: ['owner'] } as never, extConfig: {}, logPrefix: 'test',
        });
        return executeExtensionAction(SCRIPTS.marketplace[file], ctx, input as never, { memoryMb: 64, timeoutMs: 5000, maxApiCalls: 200 }) as Promise<Answer>;
    };
}

describe('aimeat-marketplace: two writes at the same moment', () => {
    it('two posts both stand, also when they are the first two', async () => {
        await post(ALICE, { title: 'First', id: 'a' }, { meanwhile: () => post(BOB, { title: 'Second', id: 'b' }) });
        expect((await listings()).map((l) => l.id).sort()).toEqual(['a', 'b']);
    });

    it('a post does not bring back a listing that was removed meanwhile', async () => {
        await post(BOB, { title: 'Sold', id: 'sold' });
        await post(ALICE, { title: 'New', id: 'new' }, { meanwhile: () => remove(BOB, 'sold') });
        expect((await listings()).map((l) => l.id)).toEqual(['new']);
    });
});

const admin = (gaii: string, input: Answer, opts?: Parameters<typeof run>[4]) => run('iam', 'admin.js', gaii, input, opts);
const stored = async (key: string) => (await storage.getMemory('ext:iam', key))?.value as Record<string, unknown>;

describe('aimeat-iam: whose role list it is', () => {
    beforeEach(async () => {
        await admin(ALICE, { op: 'claim' });
        await admin(ALICE, { op: 'assign', ghii: BOB, role: 'admin' });
    });

    it('an admin role does not make its holder the owner, and the owner still takes the role away', async () => {
        for (const config of [{ ownerGhii: BOB }, { ownerGhii: '' }, { ownerGhii: null }, { subject: 'gaii' }]) {
            expect(await admin(BOB, { op: 'setConfig', config }), JSON.stringify(config)).toMatchObject({ ok: false, code: 'NOT_OWNER' });
        }
        expect(await admin(BOB, { op: 'setSubject', subject: 'gaii' })).toMatchObject({ ok: false, code: 'NOT_OWNER' });
        expect(await stored('iam.config')).toMatchObject({ ownerGhii: ALICE, subject: 'owner' });
        expect(await admin(ALICE, { op: 'revoke', ghii: BOB })).toMatchObject({ ok: true, removed: true });
        expect(await admin(BOB, { op: 'setConfig', config: { defaultRole: 'admin' } })).toMatchObject({ ok: false, code: 'NOT_OWNER' });
    });

    it('an admin role keeps every other operation, and may send the settings back as it read them', async () => {
        const state = await admin(BOB, { op: 'getState' });
        expect(await admin(BOB, { op: 'setConfig', config: { ...(state.config as object), defaultRole: 'editor' } })).toMatchObject({ ok: true });
        expect(await admin(BOB, { op: 'assign', ghii: CAROL, role: 'viewer' })).toMatchObject({ ok: true });
        expect(await admin(BOB, { op: 'revoke', ghii: CAROL })).toMatchObject({ ok: true, removed: true });
        expect(await admin(BOB, { op: 'setRoles', roles: { admin: ['*'] } })).toMatchObject({ ok: true });
        expect(await stored('iam.config')).toMatchObject({ ownerGhii: ALICE, defaultRole: 'editor' });
    });

    it('the owner, the owner\'s own agent with an admin role and an agent that claimed change both', async () => {
        await admin(ALICE, { op: 'assign', ghii: 'alice', role: 'admin' });
        expect(await admin(agentOf(ALICE), { op: 'setSubject', subject: 'both' })).toMatchObject({ ok: true, subject: 'both' });
        expect(await admin(ALICE, { op: 'setConfig', config: { subject: 'person' } })).toMatchObject({ ok: false, code: 'INPUT_INVALID' });
        expect(await admin(ALICE, { op: 'setConfig', config: { ownerGhii: CAROL } })).toMatchObject({ ok: true });
        expect(await admin(CAROL, { op: 'getState' })).toMatchObject({ isOwner: true, ownerGhii: CAROL });

        storage = new SqliteStorage(':memory:');
        await admin(agentOf(ALICE), { op: 'claim' });
        expect(await admin(agentOf(ALICE), { op: 'setSubject', subject: 'both' })).toMatchObject({ ok: true });
        expect(await admin(agentOf(ALICE), { op: 'setConfig', config: { ownerGhii: ALICE } })).toMatchObject({ ok: true });
    });
});

describe('aimeat-iam: two writes at the same moment', () => {
    beforeEach(async () => {
        await admin(ALICE, { op: 'claim' });
        await admin(ALICE, { op: 'assign', ghii: BOB, role: 'admin' });
    });

    it('an assignment does not bring back a role that was revoked meanwhile', async () => {
        const r = await admin(ALICE, { op: 'assign', ghii: CAROL, role: 'editor' }, { meanwhile: () => admin(ALICE, { op: 'revoke', ghii: BOB }) });
        expect(r).toMatchObject({ ok: true, assignments: { [CAROL]: 'editor' } });
        expect(await stored('iam.assignments')).toEqual({ [CAROL]: 'editor' });
    });

    it('a person whose admin role was revoked meanwhile assigns nothing', async () => {
        const r = await admin(BOB, { op: 'assign', ghii: CAROL, role: 'admin' }, { meanwhile: () => admin(ALICE, { op: 'revoke', ghii: BOB }) });
        expect(r).toMatchObject({ ok: false, code: 'NOT_OWNER' });
        expect(await stored('iam.assignments')).toEqual({});
    });

    it('two settings changed at once both stand', async () => {
        await admin(ALICE, { op: 'setConfig', config: { defaultRole: 'editor' } }, { meanwhile: () => admin(ALICE, { op: 'setSubject', subject: 'both' }) });
        expect(await stored('iam.config')).toMatchObject({ defaultRole: 'editor', subject: 'both' });
    });
});

describe('aimeat-iam: the dashboard when the person changes', () => {
    /** The dashboard's own start code, with the login button's two calls and how often the page was loaded again. */
    function start() {
        const html = String(aimeatIamPackage().components.find((c) => c.id === 'app-dashboard')?.content);
        const from = html.indexOf('\n    var booted = false;');
        const page = { session: null as null | { jwt: string; ghii: string }, booted: [] as string[], loads: 0, status: '', on: {} as { onLogin: () => void; onLogout: () => void } };
        vm.runInNewContext(html.slice(from, html.indexOf('</script>', from)), {
            AIMEAT: { auth: { getSession: () => page.session, mountLoginButton: (_at: string, on: typeof page.on) => { page.on = on; } } },
            boot: (s: { ghii: string }) => { page.booted.push(s.ghii); },
            setStatus: (key: string) => { page.status = key; },
            location: { reload: () => { page.loads++; } }, setInterval: () => 0, clearInterval: () => undefined,
        });
        return page;
    }

    it('loads the page again at sign-out, so the role list does not stay for the next person', () => {
        const page = start();
        // A sign-out before anybody was in, as at the start of a page, loads nothing again.
        page.on.onLogout();
        expect(page).toMatchObject({ loads: 0, status: 'signIn' });
        page.session = { jwt: 'j', ghii: ALICE };
        page.on.onLogin();
        expect(page.booted).toEqual([ALICE]);
        page.session = null;
        page.on.onLogout();
        expect(page.loads).toBe(1);
    });
});

describe('aimeat-iam: the first request of a new installation', () => {
    it.each([
        ['iam.roles', { op: 'setRoles', roles: { boss: ['*'] } }, { boss: ['*'] }],
        ['iam.levels', { op: 'setLevels', levels: { boss: 1 } }, { boss: 1 }],
    ])('the defaults do not replace what the owner set at the same moment: %s', async (key, change, kept) => {
        const r = await admin(BOB, { op: 'getState' }, { meanwhile: () => admin(ALICE, change) });
        expect(r).toMatchObject({ ok: true, [key.slice(4)]: kept });
        expect(await stored(key)).toEqual(kept);
    });

    it('the defaults are there when nobody has set anything', async () => {
        expect(await admin(BOB, { op: 'getState' })).toMatchObject({ ok: true, roles: { admin: ['*'] }, levels: { admin: 0 } });
    });
});
