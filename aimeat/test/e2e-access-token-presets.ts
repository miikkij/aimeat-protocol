/**
 * @file test/e2e-access-token-presets.ts
 * @description The access token's ready choices and packages:publish end to end
 *   (wish-p-syavain-joka-saa-vain-julkaista-paketit): the Access overview lists the presets and every
 *   permission a token may be given; a token made from the "publish" preset carries exactly its words
 *   and a one-day lifetime; that key publishes a package with its catalogue and a new version, makes it
 *   public, reads its catalogue back and publishes a skill, and is refused a memory read, a memory
 *   write and an install. A packages:write key still publishes (the split narrows nobody), an unknown
 *   preset is refused, and over MCP an agent holding packages:publish publishes and sets a status
 *   while one holding only memory:read is refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=access-token-presets
 * @version-history
 *   2026-12-15 — Rule 2b: the published skill reads back, and the refused memory write stored nothing.
 *   v1.0.0 — 2026-12-05 — Initial.
 */
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const stamp = Date.now() % 1000000;
const owner = await registerOwner(BASE, `atp${stamp}`);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const skillMd = (name: string) => `---
name: ${name}
description: How an AI uses the test app ${name}. Use when asked about it.
license: MIT
---

# ${name}

Open the app and press the button.
`;
const components = [{ id: 'csm-core', type: 'csm', label: 'Core', content: '{"fields":["a"]}', dependencies: [] }];
const catalog = { spec: 'aimeat-apps.catalog/1', name: { en: 'Release test', fi: 'Julkaisutesti' }, summary: { en: 'A package a release key published.' }, audience: ['person'] };

console.log('\n=== Access token presets: a key that may only publish ===\n');

let publishKey = '';
const pkgName = `atppkg${stamp}`;
let groupId = '';
let newVersion = '';

await test('The Access overview lists the four presets and every permission a token may be given, packages:publish included', async () => {
    const r = await json('/v1/access/overview', { headers: auth(owner.token) });
    assert(r.status === 200, `overview: ${r.status}`);
    const presets = r.body.data.token_presets as Array<{ id: string; scopes: string[]; expires_in: number }>;
    assert(JSON.stringify(presets.map((p) => p.id)) === JSON.stringify(['publish', 'test-app', 'read-only', 'assistant']), `presets: ${JSON.stringify(presets.map((p) => p.id))}`);
    const publish = presets.find((p) => p.id === 'publish')!;
    assert(JSON.stringify([...publish.scopes].sort()) === JSON.stringify(['packages:publish', 'publish:public', 'skills:write']), `publish words: ${publish.scopes}`);
    const families = r.body.data.token_scopes as Array<{ family: string; words: Array<{ word: string; on_its_own: boolean }> }>;
    const packages = families.find((f) => f.family === 'packages');
    assert(!!packages?.words.some((w) => w.word === 'packages:publish' && w.on_its_own === false), `packages family: ${JSON.stringify(packages)}`);
    assert(!!families.find((f) => f.family === 'publish')?.words.some((w) => w.word === 'publish:public' && w.on_its_own === true), 'publish:public is marked as given on its own');
});

await test('A token made from the "publish" preset carries exactly its words and is valid for one day', async () => {
    const r = await json('/v1/access/tokens', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ label: `Release ${stamp}`, preset: 'publish' }) });
    assert(r.status === 201 && typeof r.body.data?.token === 'string', `make: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(JSON.stringify([...r.body.data.scopes].sort()) === JSON.stringify(['packages:publish', 'publish:public', 'skills:write']), `scopes: ${r.body.data.scopes}`);
    const hours = (Date.parse(r.body.data.expires_at) - Date.now()) / 3_600_000;
    assert(hours > 23 && hours <= 24, `lifetime in hours: ${hours}`);
    publishKey = r.body.data.token;
});

await test('An unknown preset is refused (400 INVALID_INPUT) and no token is made', async () => {
    const before = (await json('/v1/access/tokens', { headers: auth(owner.token) })).body.data.total;
    const r = await json('/v1/access/tokens', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ label: 'x', preset: 'everything' }) });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `unknown preset: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const after = (await json('/v1/access/tokens', { headers: auth(owner.token) })).body.data.total;
    assert(after === before, `tokens before ${before}, after ${after}`);
});

await test('The publish key publishes a package with its catalogue, a new version, and makes it public', async () => {
    const made = await json('/v1/packages', { method: 'POST', headers: auth(publishKey), body: JSON.stringify({ name: pkgName, description: 'x', category: 'utility', visibility: 'private', changelog: 'First.', components, catalog }) });
    assert(made.status === 201, `create: ${made.status} ${JSON.stringify(made.body?.error)}`);
    groupId = made.body.data.packageGroupId;
    const v2 = await json(`/v1/packages/${encodeURIComponent(groupId)}/versions`, { method: 'POST', headers: auth(publishKey), body: JSON.stringify({ version: '1.1.0', changelog: 'Second.' }) });
    assert(v2.status === 201, `version: ${v2.status} ${JSON.stringify(v2.body?.error)}`);
    newVersion = v2.body.data.version;
    const pub = await json(`/v1/packages/${encodeURIComponent(groupId)}`, { method: 'PATCH', headers: auth(publishKey), body: JSON.stringify({ visibility: 'public' }) });
    assert(pub.status === 200 && pub.body.data.visibility === 'public', `visibility: ${pub.status} ${JSON.stringify(pub.body?.error ?? pub.body?.data?.visibility)}`);
});

await test('The version read answers `catalog`, so the publisher reads back what it wrote', async () => {
    const r = await json(`/v1/packages/${encodeURIComponent(groupId)}/versions/${encodeURIComponent(newVersion)}`, { headers: auth(publishKey) });
    assert(r.status === 200 && r.body.data.catalog?.name?.fi === 'Julkaisutesti', `version catalog: ${r.status} ${JSON.stringify(r.body?.data?.catalog)}`);
    const latest = await json(`/v1/packages/${encodeURIComponent(groupId)}`, { headers: auth(publishKey) });
    assert(latest.status === 200 && latest.body.data.catalog?.summary?.en === catalog.summary.en, `latest catalog: ${JSON.stringify(latest.body?.data?.catalog)}`);
});

await test('The publish key publishes a skill', async () => {
    const r = await json('/v1/skills', { method: 'POST', headers: auth(publishKey), body: JSON.stringify({ skill_md: skillMd(`atp-skill-${stamp}`), visibility: 'owner' }) });
    assert(r.status === 201, `skill: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const got = await json(`/v1/skills/atp-skill-${stamp}?scope=user&owner=${encodeURIComponent(owner.name)}`, { headers: auth(owner.token) });
    assert(got.status === 200 && JSON.stringify(got.body.data).includes(`atp-skill-${stamp}`), `the owner reads the skill: ${got.status} ${JSON.stringify(got.body?.error)}`);
});

await test('The publish key is refused a memory read, a memory write and an install (403 SCOPE_DENIED)', async () => {
    await json('/v1/memory', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ key: `atp.note.${stamp}`, value: 'private' }) });
    const read = await json(`/v1/memory/atp.note.${stamp}`, { headers: auth(publishKey) });
    assert(read.status === 403 && read.body.error?.code === 'SCOPE_DENIED', `memory read: ${read.status} ${JSON.stringify(read.body?.error)}`);
    const write = await json('/v1/memory', { method: 'POST', headers: auth(publishKey), body: JSON.stringify({ key: `atp.mine.${stamp}`, value: 'x' }) });
    assert(write.status === 403 && write.body.error?.code === 'SCOPE_DENIED', `memory write: ${write.status} ${JSON.stringify(write.body?.error)}`);
    const none = await json(`/v1/memory/atp.mine.${stamp}`, { headers: auth(owner.token) });
    assert(none.status === 404, `the refused write stored nothing: ${none.status}`);
    const install = await json(`/v1/packages/${encodeURIComponent(groupId)}/install`, { method: 'POST', headers: auth(publishKey), body: JSON.stringify({}) });
    assert(install.status === 403 && install.body.error?.code === 'SCOPE_DENIED', `install: ${install.status} ${JSON.stringify(install.body?.error)}`);
});

await test('A key holding packages:write still publishes: the split narrows nobody', async () => {
    const k = await json('/v1/access/tokens', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ label: 'old write key', scopes: ['packages:write'], expires_in: 3600 }) });
    assert(k.status === 201, `key: ${k.status}`);
    const r = await json('/v1/packages', { method: 'POST', headers: auth(k.body.data.token), body: JSON.stringify({ name: `${pkgName}w`, description: 'x', category: 'utility', changelog: 'x', components }) });
    assert(r.status === 201, `create with packages:write: ${r.status} ${JSON.stringify(r.body?.error)}`);
});

await test('MCP: an agent holding packages:publish sets a package status and reads its catalogue; one holding memory:read is refused', async () => {
    const pub = await openSession(BASE, (await makeAgent(BASE, owner, ['packages:publish'], `atpag${stamp % 100000}`)).token);
    const status = await callTool(pub, 'aimeat_package_status_set', { group_id: groupId, status: 'published' });
    assert(!status.isError, `status over MCP: ${status.text.slice(0, 300)}`);
    const got = await callTool(pub, 'aimeat_package_get', { group_id: groupId });
    assert(!got.isError && JSON.parse(got.text).catalog?.name?.en === 'Release test', `get over MCP: ${got.text.slice(0, 300)}`);
    const reader = await openSession(BASE, (await makeAgent(BASE, owner, ['memory:read'], `atprd${stamp % 100000}`)).token);
    const no = await callTool(reader, 'aimeat_package_status_set', { group_id: groupId, status: 'published' });
    assert(no.isError && /SCOPE_DENIED|not found/i.test(no.text), `refused over MCP: ${no.text.slice(0, 200)}`);
});

finish();
