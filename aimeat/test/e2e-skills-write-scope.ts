/**
 * @file test/e2e-skills-write-scope.ts
 * @description skills:write end to end (wish-skills-write-a-key-that-writes-skills-without-opening-all-me):
 *   a key holding only skills:write publishes, changes the visibility of and deletes a skill and is refused a memory
 *   write; a key holding the publish choice (packages, apps, skills) publishes a package and a skill;
 *   a key holding memory:write still writes skills as before; a key holding neither is refused, on REST
 *   and over MCP.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=skills-write-scope
 * @version-history
 *   2027-01-02 — A deleted skill leaves no file and no old version.
 *   v1.0.0 — 2026-12-04 — Initial.
 *   2026-12-15 — Rule 2b: the owner reads each skill after its publish, change and delete, the
 *     package after its publish, and the skill, memory key and visibility the refused writes left.
 */
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const stamp = Date.now() % 1000000;
const skillMd = (name: string, body: string) => `---
name: ${name}
description: How an AI uses the test app ${name}. Use when asked about it.
license: MIT
---

# ${name}

${body}
`;

console.log('\n=== skills:write: a key that writes skills without opening all memory ===\n');

const owner = await registerOwner(BASE, `skw${stamp}`);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
// The owner's read of one of their skills (Rule 2b read-back): its status and the skill.
const skillOf = async (name: string) => {
    const r = await json(`/v1/skills/${name}?manifest_only=true`, { headers: auth(owner.token) });
    return { status: r.status, skill: r.body?.data?.skill as Record<string, any> | undefined };
};

async function key(label: string, scopes: string[]): Promise<string> {
    const r = await json('/v1/access/tokens', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ label, scopes, expires_in: 3600 }) });
    assert(r.status === 201 && typeof r.body.data?.token === 'string', `key ${label}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.token as string;
}

let skillsOnly = '';
let publishOnly = '';
let memoryWrite = '';
let readOnly = '';

await test('Setup: four keys of one owner', async () => {
    skillsOnly = await key('skills only', ['skills:write']);
    publishOnly = await key('publish only', ['packages:write', 'app:write', 'skills:write']);
    memoryWrite = await key('memory write', ['memory:write']);
    readOnly = await key('read only', ['memory:read']);
    assert(new Set([skillsOnly, publishOnly, memoryWrite, readOnly]).size === 4, 'four different keys');
});

await test('A key holding only skills:write publishes a skill, changes its visibility and deletes it', async () => {
    const name = `skw-a-${stamp}`;
    const made = await json('/v1/skills', { method: 'POST', headers: auth(skillsOnly), body: JSON.stringify({ skill_md: skillMd(name, 'First.') }) });
    assert(made.status === 201 && made.body.data.skill.name === name, `publish: ${made.status} ${JSON.stringify(made.body?.error)}`);
    const stored = await skillOf(name);
    assert(stored.status === 200 && stored.skill?.name === name, `the published skill read back: ${stored.status} ${JSON.stringify(stored.skill)?.slice(0, 200)}`);
    const changed = await json(`/v1/skills/${name}`, { method: 'PATCH', headers: auth(skillsOnly), body: JSON.stringify({ visibility: 'members' }) });
    assert(changed.status === 200, `update: ${changed.status} ${JSON.stringify(changed.body?.error)}`);
    const members = await skillOf(name);
    assert(members.skill?.visibility === 'members', `the changed visibility read back: ${JSON.stringify(members.skill)?.slice(0, 300)}`);
    const gone = await json(`/v1/skills/${name}`, { method: 'DELETE', headers: auth(skillsOnly) });
    assert(gone.status === 200, `delete: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    assert((await skillOf(name)).status === 404, 'the deleted skill still reads');
});

await test('Deleting a skill removes its files and every old version, and a new one of the name starts over', async () => {
    const name = `skw-v-${stamp}`;
    const publish = async (body: string) => {
        const r = await json('/v1/skills', { method: 'POST', headers: auth(skillsOnly), body: JSON.stringify({ skill_md: skillMd(name, body) }) });
        assert(r.status === 201, `publish ${r.status}: ${JSON.stringify(r.body?.error)}`);
    };
    const keys = async () => {
        const r = await json(`/v1/memory?prefix=skills.${name}.&limit=100`, { headers: auth(owner.token) });
        assert(r.status === 200, `list ${r.status}: ${JSON.stringify(r.body?.error)}`);
        return (r.body.data.items as any[]).map(i => i.key as string);
    };
    await publish('First.');
    await publish('Second.');
    const held = await keys();
    assert(held.filter(k => k.startsWith(`skills.${name}.versions.`)).length === 2, `two versions are kept while the skill is there: ${JSON.stringify(held)}`);

    const gone = await json(`/v1/skills/${name}`, { method: 'DELETE', headers: auth(skillsOnly) });
    assert(gone.status === 200, `delete: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    const left = await keys();
    assert(left.length === 0, `records of the deleted skill are left: ${JSON.stringify(left)}`);

    await publish('A new one.');
    const versions = ((await skillOf(name)).skill?.versions as any[] | undefined)?.map(v => v.version).join(',');
    assert(versions === '1.0.0', `a new skill of the name lists only its own version: ${versions}`);
});

await test('The same key is refused a memory write (403 SCOPE_DENIED): skills:write opens no other memory', async () => {
    const r = await json('/v1/memory', { method: 'POST', headers: auth(skillsOnly), body: JSON.stringify({ key: `skw.note.${stamp}`, value: 'x' }) });
    assert(r.status === 403 && r.body.error?.code === 'SCOPE_DENIED', `memory write: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const none = await json(`/v1/memory/skw.note.${stamp}`, { headers: auth(owner.token) });
    assert(none.status === 404, `the refused memory write is stored: ${none.status}`);
});

await test('The publish choice publishes a package and its skill with one key', async () => {
    const pkg = await json('/v1/packages', {
        method: 'POST', headers: auth(publishOnly),
        body: JSON.stringify({ name: `skwpkg${stamp}`, description: 'x', category: 'utility', visibility: 'private', changelog: 'x', components: [{ id: 'csm-core', type: 'csm', label: 'Core', content: '{"fields":["a"]}', dependencies: [] }] }),
    });
    assert(pkg.status === 201, `package: ${pkg.status} ${JSON.stringify(pkg.body?.error)}`);
    const sk = await json('/v1/skills', { method: 'POST', headers: auth(publishOnly), body: JSON.stringify({ skill_md: skillMd(`skw-b-${stamp}`, 'With the package.') }) });
    assert(sk.status === 201, `skill: ${sk.status} ${JSON.stringify(sk.body?.error)}`);
    const pkgs = await json(`/v1/packages?author=${owner.name}`, { headers: auth(owner.token) });
    assert(JSON.stringify(pkgs.body?.data).includes(`skwpkg${stamp}`), `the package read back: ${pkgs.status} ${JSON.stringify(pkgs.body).slice(0, 300)}`);
    assert((await skillOf(`skw-b-${stamp}`)).status === 200, 'the skill read back');
});

await test('A key holding memory:write still writes skills, as before the split', async () => {
    const r = await json('/v1/skills', { method: 'POST', headers: auth(memoryWrite), body: JSON.stringify({ skill_md: skillMd(`skw-c-${stamp}`, 'Old key.') }) });
    assert(r.status === 201, `publish with memory:write: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert((await skillOf(`skw-c-${stamp}`)).status === 200, 'the skill read back');
});

await test('A key holding neither is refused publishing, changing and deleting a skill (403 SCOPE_DENIED)', async () => {
    const made = await json('/v1/skills', { method: 'POST', headers: auth(readOnly), body: JSON.stringify({ skill_md: skillMd(`skw-d-${stamp}`, 'No.') }) });
    assert(made.status === 403 && made.body.error?.code === 'SCOPE_DENIED', `publish: ${made.status} ${JSON.stringify(made.body?.error)}`);
    const before = (await skillOf(`skw-c-${stamp}`)).skill?.visibility;
    const changed = await json(`/v1/skills/skw-c-${stamp}`, { method: 'PATCH', headers: auth(readOnly), body: JSON.stringify({ visibility: 'members' }) });
    assert(changed.status === 403 && changed.body.error?.code === 'SCOPE_DENIED', `update: ${changed.status} ${JSON.stringify(changed.body?.error)}`);
    const gone = await json(`/v1/skills/skw-c-${stamp}`, { method: 'DELETE', headers: auth(readOnly) });
    assert(gone.status === 403 && gone.body.error?.code === 'SCOPE_DENIED', `delete: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    assert((await skillOf(`skw-d-${stamp}`)).status === 404, 'the refused publish stored a skill');
    const after = await skillOf(`skw-c-${stamp}`);
    assert(after.status === 200 && typeof before === 'string' && after.skill?.visibility === before, `the refused change or delete took: ${after.status} ${before} -> ${after.skill?.visibility}`);
});

await test('MCP: an agent holding skills:write, or memory:write as before, publishes a skill; one holding memory:read is refused', async () => {
    const writer = await openSession(BASE, (await makeAgent(BASE, owner, ['skills:write'], `skwagent${stamp % 100000}`)).token);
    const ok = await callTool(writer, 'aimeat_skill_publish', { skill_md: skillMd(`skw-e-${stamp}`, 'Over MCP.') });
    assert(!ok.isError, `publish over MCP: ${ok.text.slice(0, 300)}`);
    // An agent approved before the split, with memory:write, keeps the tool: memory:write covers skills:write.
    const older = await openSession(BASE, (await makeAgent(BASE, owner, ['memory:write'], `skwolder${stamp % 100000}`)).token);
    const kept = await callTool(older, 'aimeat_skill_publish', { skill_md: skillMd(`skw-g-${stamp}`, 'Approved before.') });
    assert(!kept.isError, `memory:write agent over MCP: ${kept.text.slice(0, 300)}`);
    const reader = await openSession(BASE, (await makeAgent(BASE, owner, ['memory:read'], `skwreader${stamp % 100000}`)).token);
    const no = await callTool(reader, 'aimeat_skill_publish', { skill_md: skillMd(`skw-f-${stamp}`, 'No.') });
    assert(no.isError && /SCOPE_DENIED/.test(no.text), `refused over MCP: ${no.text.slice(0, 200)}`);
    const read = await Promise.all([`skw-e-${stamp}`, `skw-g-${stamp}`, `skw-f-${stamp}`].map(async (n) => (await skillOf(n)).status));
    assert(JSON.stringify(read) === '[200,200,404]', `the two published skills and the refused one read back: ${JSON.stringify(read)}`);
});

finish();
