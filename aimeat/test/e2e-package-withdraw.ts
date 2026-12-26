/**
 * @file e2e-package-withdraw.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Withdrawing a bad version (T6 of https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e; phase 5). An author
 *   publishes a package with an extension and an app; another owner installs it; the author withdraws
 *   the version with a reason. The installed copy's extension is switched off, its owner is told once,
 *   and nothing serves the version again. The customer-node path (a copy on another node, acted on by
 *   its daily check) is in e2e-package-sale.ts.
 * @structure
 *   - Setup: the operator, the author, the installer, another owner, a package with an extension and an app, installed
 *   - Phase 1: refusals: a short reason, someone else's package
 *   - Phase 2: the withdrawal: the extension off, the owner told once, the version served no more
 *   - Phase 3: who reads a withdrawn version, and who puts it back
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-withdraw
 * @version-history
 *   2026-12-27 — Phase 2: the copy's extension stays in another account's list of extensions, switched off.
 *   2026-12-26 — Phase 3: the author and who has it installed read a withdrawn version, and only an operator
 *     puts back one an operator withdrew (security review portion 63, U4-2, U4-3).
 *   2026-12-15 — Rule 2b: after a withdraw refused for a short reason, the holder's extension is still active.
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 5).
 */
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const authed = (token: string) => ({ Authorization: `Bearer ${token}` });
async function newOwner(name: string): Promise<string> {
    return (await registerOwner(BASE, name)).token;
}

const stamp = Date.now() % 1000000;
const author = `wdauthor${stamp}`;
const holder = `wdholder${stamp}`;
let operatorToken = '';
let authorToken = '';
let holderToken = '';
let outsiderToken = '';
let groupId = '';
let version = '';
let extName = '';
const EXT = `wdext${stamp}`;
const manifest = ['metadata:', `  name: ${EXT}`, '  version: 1.0.0', '  description: Answers ping', '  author: e2e',
    'actions:', '  - id: ping', '    method: POST', '    path: /ping', '    script: ping'].join('\n');

console.log('\n═══ Package withdraw E2E ═══');
console.log('\nSetup');

await test('The first owner is the operator, so the author and the others are ordinary owners', async () => {
    operatorToken = await newOwner(`wdop${stamp}`);
    outsiderToken = await newOwner(`wdother${stamp}`);
    const asOperator = await json('/v1/admin/config', { headers: authed(operatorToken) });
    assert(asOperator.status === 200, `the first owner is the operator: ${asOperator.status} ${JSON.stringify(asOperator.body.error)}`);
    const asOwner = await json('/v1/admin/config', { headers: authed(outsiderToken) });
    assert(asOwner.status === 403, `the second is not: ${asOwner.status} ${JSON.stringify(asOwner.body.error)}`);
});

await test('The author publishes a public package with an extension and an app, and another owner installs it', async () => {
    authorToken = await newOwner(author);
    holderToken = await newOwner(holder);
    const pub = await json('/v1/packages', {
        method: 'POST', headers: authed(authorToken),
        body: JSON.stringify({ name: `wdpack${stamp}`, description: 'A withdraw fixture', category: 'utility', visibility: 'public', status: 'published', components: [
            { id: EXT, type: 'extension', label: EXT, dependencies: [], content: JSON.stringify({ manifest, scripts: { ping: 'export default async function(){ return { ok: true }; }' } }) },
            { id: 'wd-app.html', type: 'app', label: 'App', dependencies: [], content: '<!DOCTYPE html><html><head><title>wd</title></head><body>wd</body></html>' },
        ] }),
    });
    assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
    groupId = pub.body.data.packageGroupId;
    version = pub.body.data.version;
    const inst = await json(`/v1/packages/${encodeURIComponent(groupId)}/install`, { method: 'POST', headers: authed(holderToken), body: JSON.stringify({ label: 'Mine' }) });
    assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body)}`);
    extName = (inst.body.data.installedComponents as any[]).find(c => c.type === 'extension').registeredAs;
    const ext = await json(`/v1/extensions/${encodeURIComponent(extName)}`);
    assert(ext.body.data.extension.status === 'active', `active after install: ${JSON.stringify(ext.body.data.extension?.status)}`);
});

const withdraw = (token: string, reason: string) => json(`/v1/packages/${encodeURIComponent(groupId)}/versions/${encodeURIComponent(version)}/withdraw`, {
    method: 'POST', headers: authed(token), body: JSON.stringify({ reason }),
});

console.log('\nPhase 1 — Refusals');

await test('A reason too short to tell an owner anything is refused', async () => {
    const r = await withdraw(authorToken, 'bad');
    assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `expected 400: ${r.status} ${JSON.stringify(r.body)}`);
    const ext = await json(`/v1/extensions/${encodeURIComponent(extName)}`);
    assert(ext.body.data?.extension?.status === 'active', `the refused withdraw changed the installed copy: ${JSON.stringify(ext.body.data?.extension?.status)}`);
});

await test('Another owner cannot withdraw the author\'s version', async () => {
    const r = await withdraw(holderToken, 'I do not like this version at all.');
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
});

console.log('\nPhase 2 — The withdrawal');

const REASON = 'The ping action sends the secret key in plain text. Version 2 fixes it.';
await test('The author withdraws the version: the copy\'s extension is off and its owner is told once, with the reason', async () => {
    const r = await withdraw(authorToken, REASON);
    assert(r.status === 200 && r.body.data.withdrawal.version === version && r.body.data.copies_here === 1, `withdraw: ${r.status} ${JSON.stringify(r.body)}`);
    const ext = await json(`/v1/extensions/${encodeURIComponent(extName)}`);
    assert(ext.body.data.extension.status === 'inactive', `switched off: ${JSON.stringify(ext.body.data.extension?.status)}`);
    // It ran for everybody since the install, so it is no draft: another account still finds it, switched off.
    const listed = await json('/v1/extensions', { headers: authed(outsiderToken) });
    const row = (listed.body.data.extensions as any[]).find(e => e.stored_name === extName || e.name === extName);
    assert(row?.status === 'inactive', `another account's list: ${JSON.stringify(row ?? null)}`);
    const notes = await json('/v1/notifications?limit=100', { headers: authed(holderToken) });
    const told = (notes.body.data.notifications as any[]).filter(n => n.type === 'package_version_withdrawn');
    assert(told.length === 1 && String(told[0].body).includes(REASON), `told once: ${JSON.stringify(told)}`);
});

await test('Nothing serves the version again, and withdrawing it twice is refused', async () => {
    const again = await json(`/v1/packages/${encodeURIComponent(groupId)}/install`, { method: 'POST', headers: authed(holderToken), body: JSON.stringify({ label: 'Again' }) });
    assert(again.status === 404, `install refused: ${again.status} ${JSON.stringify(again.body)}`);
    const twice = await withdraw(authorToken, REASON);
    assert(twice.status === 409 && twice.body.error?.code === 'ALREADY_WITHDRAWN', `twice: ${twice.status} ${JSON.stringify(twice.body)}`);
});

console.log('\nPhase 3 — Who reads a withdrawn version, and who puts it back');

const readBy = (token: string, group: string, v: string) => json(`/v1/packages/${encodeURIComponent(group)}/versions/${encodeURIComponent(v)}`, token ? { headers: authed(token) } : {});
const setStatus = (token: string, group: string, v: string, status: string) => json(`/v1/packages/${encodeURIComponent(group)}/versions/${encodeURIComponent(v)}`, {
    method: 'PATCH', headers: authed(token), body: JSON.stringify({ status }),
});

await test('The author and the person who installed it read the withdrawn version; nobody else does', async () => {
    const own = await readBy(authorToken, groupId, version);
    assert(own.status === 200 && own.body.data.status === 'withdrawn', `the author: ${own.status} ${JSON.stringify(own.body)}`);
    const held = await readBy(holderToken, groupId, version);
    assert(held.status === 200, `the person who installed it: ${held.status} ${JSON.stringify(held.body)}`);
    const other = await readBy(outsiderToken, groupId, version);
    assert(other.status === 404, `another owner: ${other.status} ${JSON.stringify(other.body)}`);
    const anon = await readBy('', groupId, version);
    assert(anon.status === 404, `an anonymous caller: ${anon.status} ${JSON.stringify(anon.body)}`);
});

await test('The author puts back a version they withdrew themselves, and everybody reads it again', async () => {
    const back = await setStatus(authorToken, groupId, version, 'published');
    assert(back.status === 200, `put back: ${back.status} ${JSON.stringify(back.body)}`);
    const anon = await readBy('', groupId, version);
    assert(anon.status === 200 && anon.body.data.status === 'published', `everybody reads it: ${anon.status} ${JSON.stringify(anon.body)}`);
});

await test('A draft is its author\'s alone, in the list and by its version, and stays so when it is archived', async () => {
    const listed = async (token: string) => {
        const r = await json(`/v1/packages?status=draft&author=${author}`, token ? { headers: authed(token) } : {});
        assert(r.status === 200, `the list: ${r.status} ${JSON.stringify(r.body)}`);
        return (r.body.data.packages as any[]).some(p => p.packageGroupId === groupId);
    };
    for (const status of ['draft', 'archived']) {
        const set = await setStatus(authorToken, groupId, version, status);
        assert(set.status === 200, `set ${status}: ${set.status} ${JSON.stringify(set.body)}`);
        const own = await readBy(authorToken, groupId, version);
        assert(own.status === 200 && own.body.data.status === status, `the author reads the ${status} version: ${own.status} ${JSON.stringify(own.body)}`);
        const other = await readBy(outsiderToken, groupId, version);
        assert(other.status === 404, `another owner reads the ${status} version: ${other.status} ${JSON.stringify(other.body)}`);
        assert(await listed(authorToken) === (status === 'draft'), `the author's list of drafts, version ${status}`);
        assert(!(await listed('')) && !(await listed(outsiderToken)), `somebody else lists the ${status} version among the drafts`);
    }
});

await test('A version the operator withdrew stays withdrawn for its author; the operator puts it back', async () => {
    const pub = await json('/v1/packages', {
        method: 'POST', headers: authed(authorToken),
        body: JSON.stringify({ name: `wdoppack${stamp}`, description: 'An operator withdraw fixture', category: 'utility', visibility: 'public', status: 'published', components: [
            { id: 'wdop-app.html', type: 'app', label: 'App', dependencies: [], content: '<!DOCTYPE html><html><head><title>wdop</title></head><body>wdop</body></html>' },
        ] }),
    });
    assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
    const { packageGroupId: group, version: v } = pub.body.data;
    const takeDown = async () => {
        const taken = await json(`/v1/packages/${encodeURIComponent(group)}/versions/${encodeURIComponent(v)}/withdraw`, {
            method: 'POST', headers: authed(operatorToken), body: JSON.stringify({ reason: 'The operator took this version down for a check.' }),
        });
        assert(taken.status === 200, `the operator withdraws: ${taken.status} ${JSON.stringify(taken.body)}`);
    };
    const refusedTo = async (status: string, stays: string) => {
        const refused = await setStatus(authorToken, group, v, status);
        assert(refused.status === 403 && refused.body.error?.code === 'WITHDRAWN_BY_OPERATOR', `the author sets ${status}: ${refused.status} ${JSON.stringify(refused.body)}`);
        const kept = await readBy(authorToken, group, v);
        assert(kept.body.data?.status === stays, `after the refused ${status}: ${JSON.stringify(kept.body.data?.status)}`);
    };
    await takeDown();
    await refusedTo('published', 'withdrawn');
    await refusedTo('draft', 'withdrawn');

    const back = await setStatus(operatorToken, group, v, 'published');
    assert(back.status === 200, `the operator puts it back: ${back.status} ${JSON.stringify(back.body)}`);
    const anon = await readBy('', group, v);
    assert(anon.status === 200 && anon.body.data.status === 'published', `everybody reads it: ${anon.status} ${JSON.stringify(anon.body)}`);

    // The author may archive a version the operator withdrew; archiving it does not open the way back.
    await takeDown();
    const archived = await setStatus(authorToken, group, v, 'archived');
    assert(archived.status === 200, `the author archives it: ${archived.status} ${JSON.stringify(archived.body)}`);
    await refusedTo('published', 'archived');
    const hidden = await readBy('', group, v);
    assert(hidden.status === 404, `an anonymous caller reads the archived version: ${hidden.status} ${JSON.stringify(hidden.body)}`);
});

finish();
