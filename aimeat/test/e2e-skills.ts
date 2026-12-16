/**
 * @file e2e-skills.ts
 * @description E2E tests for the skills registry (dedicated system, Phase 2a): SKILL.md
 *   contract validation, user/node scopes, SkillRef resolution, agent linking (the crewaimeat
 *   consumer read), cross-owner visibility, MCP aimeat_skill_* tools, and the presigned
 *   skill-directory ZIP upload including traversal/symlink rejection.
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: published skills, a refused publish, the agent's links and the operator agent
 *     configuration after an apply and after refused calls are read back.
 *   2026-11-19 — 27b3 reads the Atelier builder skill, and checks that the retired Classic one points to it.
 *   2026-10-29 — 34 and 34b read the refusal's code, SCOPE_ADDITION_REFUSED, and the word it names: the
 *     sentence changed when agent:permissions-add arrived; the refusal did not.
 *   2026-10-26 — Agent Skills standard (wish-agent-skills-standardin-t-ysi-tuki-skill-rekisteriss): test 6
 *     asserted that a file outside scripts/, references/ and assets/ is refused, which was the contract
 *     until Jouni ruled the registry follows the standard (any file in the folder), so it now asserts
 *     acceptance and 6c holds what is still refused. 7b-7l: a binary file stored as base64 and read back
 *     as the same bytes (also in the ZIP), the two load levels body_only and path with FILE_NOT_FOUND and
 *     a cross-owner refusal, keep_files and its cross-owner limit, NOT_STANDARD on a new skill, warnings
 *     on what skills-ref or Claude Code accept, and a republish of an existing skill. 25b-25d: a ZIP with
 *     root files, a binary asset and Finder entries, and the MCP tools' body_only, path and keep_files.
 *   2026-10-20 — 41b-41e: a workspace skill is workspace content, so publishing and deleting one
 *     asks the workspace WRITE rule. A member with no grant and a viewer are refused POST
 *     /v1/skills (scope workspace) and DELETE /v1/skills/:name, in person and through an agent, the
 *     creator's SKILL.md is unchanged, and a contributor publishes. Both doors answered 201 and 200
 *     to a viewer before the fix (secaudit 2026-10, defect 2).
 *   2026-10-16 — 17b-17d: GET /v1/agents/:name/skills refuses an app grant without memory:read and another owner's agent, and serves an app grant holding memory:read (QA audit P3-03).
 *   v1.5.0 -- 2026-10-16 -- Test 34 asked a '*' agent for words '*' covers and passed on the proposal,
 *     so it passed with the narrow-only guard removed; 34 and 34b now ask for a word the target lacks
 *     and accept only the refusal, and 33 presents the used token where only the single-use check can
 *     answer (QA audit F7c-01, F19b-03). The old 33 and 34 asserted outcomes that hid the defect.
 *   v1.4.0 -- 2026-10-03 -- 27b2b checks that aimeat-first-conversation starts at the profile
 *     interview, in place of the digest that pinned it to the aimeat.io text of 2026-09-18.
 *   v1.3.0 -- 2026-08-16 -- August 2026 test-quality audit: test 27 said node-scope publish is
 *     operator-gated but accepted 201 OR 403 and only ever tried it as owner A, who is the first
 *     owner on a freshly cleared E2E database and therefore the bootstrap operator — so the 403
 *     branch never ran. Operator status is now read from GET /v1/owners/:name (roles), the refusal
 *     is a separate case driven by the second owner, and DELETE ?scope=node is covered the same way.
 *   v1.2.0 -- 2026-07-19 -- 27b3: seeded public aimeat-app-builder (AppDev KB Phase 2) —
 *     present in the discovery index, digest-consistent, carries spec-first + research + pitfalls
 *   v1.1.0 -- 2026-07-14 -- Phase 5b: Agent Skills discovery index (/.well-known/agent-skills,
 *     RFC v0.2.0) — $schema + entry shape, sha256 digest match, members-only non-leak, 404s,
 *     seeded public aimeat-node-guide present + digest-consistent
 *   v1.0.0 -- 2026-07-05 -- Initial creation (Skills feature Phase 2a)
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-skills.ts

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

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

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}, retries = 5): Promise<{ status: number; body: any; headers: Headers }> {
    for (let attempt = 0; attempt <= retries; attempt++) {
        const res = await fetch(`${BASE}${path}`, {
            ...opts,
            headers: { 'Content-Type': 'application/json', ...opts.headers },
        });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
        if (res.status === 429 && attempt < retries) {
            const retryAfter = Number(res.headers.get('Retry-After') || '5');
            await sleep(retryAfter * 1000 + 500);
            continue;
        }
        return { status: res.status, body, headers: res.headers };
    }
    throw new Error('unreachable');
}

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { registerOwner } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

async function getToken(gaii: string, privKey: string): Promise<string> {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(privKey, gaii + timestamp);
    const payload = { gaii, timestamp, signature };
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    return body.data.token;
}

async function rawFetch(path: string, opts: RequestInit = {}): Promise<Response> {
    return fetch(`${BASE}${path}`, opts);
}

// ── ZIP builder (in-memory, for the presigned upload tests) ──
import { ZipArchive } from 'archiver';
import yauzl from 'yauzl';
import { sameJson } from './helpers/same-json.js';

function listZipEntries(buffer: Buffer): Promise<string[]> {
    return new Promise((resolvePromise, reject) => {
        yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
            if (err) return reject(err);
            const entries: string[] = [];
            zipfile!.readEntry();
            zipfile!.on('entry', (entry: yauzl.Entry) => { entries.push(entry.fileName); zipfile!.readEntry(); });
            zipfile!.on('end', () => resolvePromise(entries));
            zipfile!.on('error', reject);
        });
    });
}

/** Every file entry of a ZIP with its bytes. */
function readZipEntries(buffer: Buffer): Promise<Map<string, Buffer>> {
    return new Promise((resolvePromise, reject) => {
        yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
            if (err) return reject(err);
            const out = new Map<string, Buffer>();
            zipfile!.readEntry();
            zipfile!.on('entry', (entry: yauzl.Entry) => {
                if (/\/$/.test(entry.fileName)) { zipfile!.readEntry(); return; }
                zipfile!.openReadStream(entry, (e, stream) => {
                    if (e || !stream) return reject(e);
                    const chunks: Buffer[] = [];
                    stream.on('data', (c: Buffer) => chunks.push(c));
                    stream.on('end', () => { out.set(entry.fileName, Buffer.concat(chunks)); zipfile!.readEntry(); });
                });
            });
            zipfile!.on('end', () => resolvePromise(out));
            zipfile!.on('error', reject);
        });
    });
}

function makeZip(entries: Array<{ name: string; data: string | Buffer; symlink?: boolean }>): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const a = new ZipArchive({ zlib: { level: 9 } });
        const chunks: Buffer[] = [];
        a.on('data', (c: Buffer) => chunks.push(c));
        a.on('end', () => resolve(Buffer.concat(chunks)));
        a.on('error', reject);
        for (const e of entries) {
            if (e.symlink) a.symlink(e.name, String(e.data));
            else a.append(e.data, { name: e.name });
        }
        void a.finalize();
    });
}

// ── SSE / MCP JSON-RPC helpers (server MCP surface) ──
function parseSSE(text: string): any[] {
    const messages: any[] = [];
    for (const evt of text.split('\n\n')) {
        let data = '';
        for (const line of evt.trim().split('\n')) {
            if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (data) { try { messages.push(JSON.parse(data)); } catch { /* skip */ } }
    }
    return messages;
}

let mcpToken = '';
let sessionId = '';

async function mcpRpc(method: string, params: Record<string, any> = {}, id: number = 1) {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {}),
            ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    const ct = res.headers.get('content-type') ?? '';
    let body: any;
    if (ct.includes('text/event-stream')) {
        const messages = parseSSE(await res.text());
        body = messages.find(m => m.id === id) ?? messages[0] ?? {};
    } else {
        body = await res.json() as any;
    }
    return { status: res.status, body, headers: res.headers };
}

function toolText(body: any): any {
    const text = body?.result?.content?.[0]?.text ?? '{}';
    try { return JSON.parse(text); } catch { return { _raw: text }; }
}

// ─── State ───
const ownerName = `sklowner${Date.now()}`;
const otherOwnerName = `sklother${Date.now()}`;
const agentName = 'skills-test-agent';
let ownerPrivKey = '';
let ownerToken = '';
let otherOwnerPrivKey = '';
let otherOwnerToken = '';
let agentGaii = '';
let agentPrivKey = '';
let agentToken = '';

const SKILL_MD = `---
name: research-briefs
description: How to write a concise research brief for this organisation. Use when asked to summarize findings or draft a brief.
license: MIT
metadata:
  tags: research, writing
---

# Research briefs

Always lead with the conclusion. Three sections: finding, evidence, recommendation.
`;

console.log('\n=== AIMEAT Skills Registry E2E Test ===\n');

// ─── Setup ───
console.log('Setup -- Owners & Agent');

await test('Register owner A', async () => {
    const owner = await registerOwner(BASE, ownerName);
    ownerPrivKey = owner.privateKey;
    ownerToken = owner.token;
});

await test('Register owner B', async () => {
    const owner = await registerOwner(BASE, otherOwnerName);
    otherOwnerPrivKey = owner.privateKey;
    otherOwnerToken = owner.token;
});

await test('Register agent under owner A', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        // '*' plus the words no wildcard carries. Since 2026-08-11 the calls this suite drives in
        // phases 6 and 8 — rewriting another agent's permissions, and changing the owner's AI
        // settings — each cost their own tick, so a Full-access agent does not get them for free.
        body: JSON.stringify({
            name: agentName, owner: ownerName, capabilities: ['memory'],
            scopes: ['*', 'agent:permissions', 'memory:write-reserved', 'memory:write-as-owner'],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
    agentToken = await getToken(agentGaii, agentPrivKey);
});

// ─── Phase 1: Publish + contract validation ───
console.log('\nPhase 1 -- Publish & SKILL.md contract');

await test('1. Publish a user-scope skill (inline SKILL.md)', async () => {
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: SKILL_MD }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.skill.name === 'research-briefs', 'name parsed');
    assert(body.data.skill.version === '1.0.0', `version ${body.data.skill.version}`);
    assert(body.data.skill.ref === `user:${ownerName}/research-briefs`, `ref ${body.data.skill.ref}`);
    assert(body.data.skill.scope === 'user', 'scope user');
    assert(body.data.skill.license === 'MIT', 'license carried');
});

await test('2. Republish bumps the patch version', async () => {
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: SKILL_MD }),
    });
    assert(status === 201, `status ${status}`);
    assert(body.data.skill.version === '1.0.1', `version ${body.data.skill.version}`);
});

await test('3. Missing frontmatter rejected (422)', async () => {
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: '# just markdown, no frontmatter' }),
    });
    assert(status === 422, `status ${status}: ${JSON.stringify(body)}`);
});

await test('4. Bad name (uppercase) rejected (422)', async () => {
    const bad = SKILL_MD.replace('name: research-briefs', 'name: Research-Briefs');
    const { status } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: bad }),
    });
    assert(status === 422, `status ${status}`);
});

await test('5. Missing description rejected (422)', async () => {
    const bad = SKILL_MD.replace(/description: .*\n/, '');
    const { status } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: bad }),
    });
    assert(status === 422, `status ${status}`);
});

// Until 2026-10-26 this test asserted that a file outside scripts/, references/ and assets/ was refused.
// The Agent Skills standard allows any file in the folder (a LICENSE.txt, a forms.md at the root), and
// Jouni ruled the registry follows it (wish-agent-skills-standardin-t-ysi-tuki-skill-rekisteriss), so
// the old assertion described the contract that changed, not a hole; 6c holds what is still refused.
await test('6. Any file inside the skill folder is accepted, as the Agent Skills standard allows', async () => {
    const md = SKILL_MD.replace('research-briefs', 'any-file');
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: md, files: { 'LICENSE.txt': 'MIT', 'forms.md': '# Forms', 'templates/letter.md': 'Dear' } }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    const paths = body.data.skill.files.map((f: any) => f.path).sort();
    assert(JSON.stringify(paths) === JSON.stringify(['LICENSE.txt', 'SKILL.md', 'forms.md', 'templates/letter.md']), `files: ${paths}`);
});

await test('6c. A path that is not one file on every platform is refused (422 BAD_FILE_PATH), and nothing is stored', async () => {
    const md = SKILL_MD.replace('research-briefs', 'unsafe-path');
    for (const path of ['C:/x.md', 'assets/a:stream', 'NUL.txt', '.git/hooks/pre-commit', './SKILL.md', 'skill.md', 'x'.repeat(201)]) {
        const { status, body } = await json('/v1/skills', {
            method: 'POST',
            headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ skill_md: md, files: { [path]: 'payload' } }),
        });
        assert(status === 422 && JSON.stringify(body).includes('BAD_FILE_PATH'), `${path.slice(0, 40)}: status ${status} ${JSON.stringify(body).slice(0, 160)}`);
    }
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!JSON.stringify(lib.body).includes('unsafe-path'), 'a refused skill was stored');
});

// secaudit2026oct22: the layout check read only the first folder, so a path that climbs out of it was
// stored and later written outside the reader's skill directory by `aimeat skill install` and the ZIP.
await test('6b. A file path that climbs out of its folder is rejected (422), and nothing is stored', async () => {
    const md = SKILL_MD.replace('research-briefs', 'climb-out');
    for (const path of ['scripts/../../.bashrc', 'references/a/../../../x.md', 'assets/a\\..\\..\\x']) {
        const { status } = await json('/v1/skills', {
            method: 'POST',
            headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ skill_md: md, files: { [path]: 'payload' } }),
        });
        assert(status === 422, `${path}: status ${status}`);
    }
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!JSON.stringify(lib.body).includes('climb-out'), 'a refused skill was stored');
});

await test('7. Multi-file skill publishes with a file index', async () => {
    const md = SKILL_MD.replace('research-briefs', 'brief-tooling');
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            skill_md: md,
            files: { 'scripts/outline.py': 'print("outline")', 'references/style.md': '# Style' },
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    const paths = body.data.skill.files.map((f: any) => f.path).sort();
    assert(JSON.stringify(paths) === JSON.stringify(['SKILL.md', 'references/style.md', 'scripts/outline.py']), `files: ${paths}`);
});

// ─── Phase 1b: Agent Skills standard (2026-10-26) ───
console.log('\nPhase 1b -- Agent Skills standard: binary files, standard rules, keep_files, levels');

// Bytes that are not UTF-8: a PNG signature, a NUL and 0xFF. Before 2026-10-26 the store turned them into text.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x10]);
const LEVELS_MD = SKILL_MD.replace('research-briefs', 'levels-skill');

await test('7b. A binary file sent as base64 is stored with its encoding and reads back as the same bytes', async () => {
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            skill_md: LEVELS_MD,
            files: { 'assets/logo.png': { content: PNG.toString('base64'), encoding: 'base64' }, 'references/forms.md': '# Forms\nFill in.' },
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    const png = body.data.skill.files.find((f: any) => f.path === 'assets/logo.png');
    assert(png?.encoding === 'base64' && png.size === PNG.length, `index entry: ${JSON.stringify(png)}`);
    assert(!body.data.skill.files.find((f: any) => f.path === 'references/forms.md').encoding, 'a text file carries no encoding');
    const got = await json(`/v1/skills/levels-skill?scope=user&path=assets/logo.png`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(got.status === 200, `path read ${got.status}`);
    assert(Buffer.from(got.body.data.skill.fileContents['assets/logo.png'], 'base64').equals(PNG), 'bytes differ after the round trip');
});

await test('7c. A file in any other shape is refused with 400, naming the file', async () => {
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: SKILL_MD.replace('research-briefs', 'bad-shape'), files: { 'assets/x.bin': { content: 'not base64!', encoding: 'base64' } } }),
    });
    assert(status === 400 && JSON.stringify(body).includes('assets/x.bin'), `status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
});

await test('7d. Level 2: body_only answers SKILL.md alone, with the whole file index', async () => {
    const { status, body } = await json(`/v1/skills/levels-skill?scope=user&body_only=true`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(status === 200, `status ${status}`);
    assert(JSON.stringify(Object.keys(body.data.skill.fileContents)) === '["SKILL.md"]', `contents: ${Object.keys(body.data.skill.fileContents)}`);
    assert(body.data.skill.files.length === 3, `index: ${body.data.skill.files.length}`);
});

await test('7e. Level 3: path answers that one file; a path the skill does not hold is 404 FILE_NOT_FOUND', async () => {
    const one = await json(`/v1/skills/levels-skill?scope=user&path=references/forms.md`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(one.status === 200, `status ${one.status}`);
    assert(JSON.stringify(Object.keys(one.body.data.skill.fileContents)) === '["references/forms.md"]', `contents: ${Object.keys(one.body.data.skill.fileContents)}`);
    assert(one.body.data.skill.fileContents['references/forms.md'].startsWith('# Forms'), 'file text');
    const none = await json(`/v1/skills/levels-skill?path=references/missing.md`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(none.status === 404 && JSON.stringify(none.body).includes('FILE_NOT_FOUND'), `status ${none.status}: ${JSON.stringify(none.body).slice(0, 200)}`);
});

await test('7f. Owner B cannot read a file of A\'s owner-visibility skill by path', async () => {
    const { status } = await json(`/v1/skills/levels-skill?scope=user&owner=${ownerName}&path=references/forms.md`, { headers: { Authorization: `Bearer ${otherOwnerToken}` } });
    assert(status === 403 || status === 404, `status ${status}`);
});

await test('7g. The ZIP download carries a base64-stored file as its bytes', async () => {
    const res = await rawFetch(`/v1/skills/levels-skill/zip?scope=user`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(res.status === 200, `status ${res.status}`);
    const entries = await readZipEntries(Buffer.from(await res.arrayBuffer()));
    assert(entries.get('levels-skill/assets/logo.png')?.equals(PNG) === true, `zip entries: ${[...entries.keys()]}`);
});

await test('7h. keep_files keeps the files a SKILL.md-only republish does not send; without it they go', async () => {
    const kept = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: LEVELS_MD.replace('Always lead', 'Lead'), keep_files: true }),
    });
    assert(kept.status === 201, `status ${kept.status}: ${JSON.stringify(kept.body)}`);
    assert(kept.body.data.skill.files.length === 3, `kept: ${JSON.stringify(kept.body.data.skill.files)}`);
    const png = await json(`/v1/skills/levels-skill?scope=user&path=assets/logo.png`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(Buffer.from(png.body.data.skill.fileContents['assets/logo.png'], 'base64').equals(PNG), 'the kept image changed');
    const dropped = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: LEVELS_MD }),
    });
    assert(dropped.status === 201 && dropped.body.data.skill.files.length === 1, `without keep_files: ${JSON.stringify(dropped.body.data?.skill?.files)}`);
    const stored = await json(`/v1/skills/${dropped.body.data.skill.name}?scope=user`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(stored.body?.data?.skill?.files?.length === 1, `the stored skill holds one file: ${JSON.stringify(stored.body?.data?.skill?.files)}`);
});

await test('7i. keep_files takes nothing from another owner\'s skill of the same name', async () => {
    await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: LEVELS_MD, files: { 'references/secret.md': 'owner A only' } }),
    });
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ skill_md: LEVELS_MD, keep_files: true }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.skill.ref === `user:${otherOwnerName}/levels-skill` && body.data.skill.files.length === 1, `B's skill: ${JSON.stringify(body.data.skill.files)}`);
});

await test('7j. A NEW skill breaking a rule skills-ref refuses is 422 NOT_STANDARD, and nothing is stored', async () => {
    const cases = [
        SKILL_MD.replace('name: research-briefs', 'name: two--hyphens'),
        SKILL_MD.replace('name: research-briefs', `name: long-compat\ncompatibility: ${'x'.repeat(501)}`),
    ];
    for (const md of cases) {
        const { status, body } = await json('/v1/skills', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ skill_md: md }) });
        assert(status === 422 && JSON.stringify(body).includes('NOT_STANDARD'), `status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    }
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!JSON.stringify(lib.body).includes('two--hyphens') && !JSON.stringify(lib.body).includes('long-compat'), 'a refused skill was stored');
});

await test('7k. What skills-ref or Claude Code accept publishes, with the warnings named in standardIssues', async () => {
    const md = SKILL_MD.replace('name: research-briefs', 'name: claude-code-style\nargument-hint: "[file]"').replace('  tags: research, writing', '  tags: research, writing\n  version: 1.0');
    const { status, body } = await json('/v1/skills', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ skill_md: md }) });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    const issues = (body.data.skill.standardIssues ?? []).map((i: any) => `${i.code}:${i.field}`).sort();
    assert(JSON.stringify(issues) === JSON.stringify(['METADATA_NOT_STRING:metadata.version', 'UNKNOWN_FIELD:argument-hint']), `issues: ${JSON.stringify(issues)}`);
    const stored = await json('/v1/skills/claude-code-style?scope=user', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(stored.status === 200 && stored.body.data.skill.name === 'claude-code-style', `the published skill reads back: ${stored.status}`);
});

await test('7l. A skill already in the registry republishes with a blocking issue, which the answer names', async () => {
    const ok = SKILL_MD.replace('name: research-briefs', `name: grown-compat\ncompatibility: ${'x'.repeat(400)}`);
    const first = await json('/v1/skills', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ skill_md: ok }) });
    assert(first.status === 201 && !first.body.data.skill.standardIssues, `first: ${first.status} ${JSON.stringify(first.body.data?.skill?.standardIssues)}`);
    const grown = await json('/v1/skills', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ skill_md: ok.replace('x'.repeat(400), 'x'.repeat(600)) }) });
    assert(grown.status === 201, `republish: ${grown.status} ${JSON.stringify(grown.body).slice(0, 200)}`);
    assert((grown.body.data.skill.standardIssues ?? []).some((i: any) => i.code === 'COMPATIBILITY_LENGTH'), `issues: ${JSON.stringify(grown.body.data.skill.standardIssues)}`);
});

// ─── Phase 2: List + resolve ───
console.log('\nPhase 2 -- Library & resolution');

await test('8. Library lists own user skills without bodies', async () => {
    const { status, body } = await json('/v1/skills', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    const names = body.data.library.user.map((s: any) => s.name);
    assert(names.includes('research-briefs'), `user library: ${names}`);
    assert(body.data.library.user[0].fileContents === undefined, 'no bodies in listings');
});

await test('9. Resolve loads the SKILL.md body', async () => {
    const { status, body } = await json('/v1/skills/research-briefs', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.data.skill.fileContents['SKILL.md'].includes('Always lead with the conclusion'), 'body loaded');
});

await test('10. manifest_only skips bodies', async () => {
    const { body } = await json('/v1/skills/research-briefs?manifest_only=true', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(Object.keys(body.data.skill.fileContents).length === 0, 'no bodies');
});

await test('10b. Resolve lists the retained versions a pin can name (two after one republish)', async () => {
    const { status, body } = await json(`/v1/skills/research-briefs?scope=user&owner=${ownerName}&manifest_only=true`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    const versions = body.data.skill.versions;
    assert(Array.isArray(versions), `versions: ${JSON.stringify(versions)}`);
    assert(versions.map((v: any) => v.version).join(',') === '1.0.0,1.0.1', `versions: ${JSON.stringify(versions)}`);
    assert(versions.every((v: any) => typeof v.publishedAt === 'string' && v.publishedAt.length > 0), 'each version carries publishedAt');
});

await test('11. Owner B cannot read A\'s owner-visibility skill', async () => {
    const { status } = await json(`/v1/skills/research-briefs?scope=user&owner=${ownerName}`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 403 || status === 404, `status ${status}`);
});

await test('12. Public skill is readable cross-owner', async () => {
    const md = SKILL_MD.replace('research-briefs', 'shared-wisdom');
    const pub = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: md, visibility: 'public' }),
    });
    assert(pub.status === 201, `publish status ${pub.status}`);
    const { status, body } = await json(`/v1/skills/shared-wisdom?scope=user&owner=${ownerName}`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.skill.ref === `user:${ownerName}/shared-wisdom`, 'ref');
});

// The visibility door (2026-09-03). Before it, the only way to make a skill readable to others was
// a republish, which bumped the version and wrote a snapshot for a change that touched no text.
await test('12b. PATCH changes visibility without a republish: the version stays, and owner B can now read', async () => {
    const before = await json(`/v1/skills/research-briefs?scope=user&owner=${ownerName}&manifest_only=true`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const versionBefore = before.body.data.skill.version;
    const { status, body } = await json('/v1/skills/research-briefs?scope=user', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ visibility: 'members' }),
    });
    assert(status === 200, `patch status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.skill.visibility === 'members', `visibility ${body.data.skill.visibility}`);
    assert(body.data.skill.version === versionBefore, `version moved: ${versionBefore} -> ${body.data.skill.version}`);
    const read = await json(`/v1/skills/research-briefs?scope=user&owner=${ownerName}`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(read.status === 200, `owner B read status ${read.status}`);
    assert(typeof read.body.data.skill.fileContents?.['SKILL.md'] === 'string', 'the file record took the new visibility too');
    const after = await json(`/v1/skills/research-briefs?scope=user&owner=${ownerName}&manifest_only=true`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(after.body.data.skill.versions.length === before.body.data.skill.versions.length, 'no snapshot was written');
    const back = await json('/v1/skills/research-briefs?scope=user', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ visibility: 'owner' }),
    });
    assert(back.status === 200 && back.body.data.skill.visibility === 'owner', 'restored to owner');
});

await test('12c. Owner B cannot change A\'s skill (404, the owner comes from the session), a workspace scope is refused (400), a bad value is a 400', async () => {
    const other = await json('/v1/skills/research-briefs?scope=user', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ visibility: 'public' }),
    });
    assert(other.status === 404, `other owner status ${other.status}`);
    const still = await json(`/v1/skills/research-briefs?scope=user&owner=${ownerName}`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(still.status === 403 || still.status === 404, `A's skill is still private: ${still.status}`);
    const ws = await json('/v1/skills/research-briefs?scope=workspace', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ visibility: 'public' }),
    });
    assert(ws.status === 400, `workspace scope status ${ws.status}`);
    const bad = await json('/v1/skills/research-briefs?scope=user', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ visibility: 'everyone' }),
    });
    assert(bad.status === 400, `bad value status ${bad.status}`);
});

await test('12d. metadata.superseded_by is validated and mirrored as supersededBy', async () => {
    const good = SKILL_MD.replace('research-briefs', 'old-briefs').replace('  tags: research, writing\n', `  tags: research, writing\n  superseded_by: user:${ownerName}/research-briefs\n`);
    const pub = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: good }),
    });
    assert(pub.status === 201, `publish status ${pub.status}: ${JSON.stringify(pub.body)}`);
    assert(pub.body.data.skill.supersededBy === `user:${ownerName}/research-briefs`, `supersededBy: ${pub.body.data.skill.supersededBy}`);
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const row = lib.body.data.library.user.find((s: any) => s.name === 'old-briefs');
    assert(row?.supersededBy === `user:${ownerName}/research-briefs`, 'the listing carries it too');
    const bad = SKILL_MD.replace('research-briefs', 'old-briefs').replace('  tags: research, writing\n', '  tags: research, writing\n  superseded_by: "not a ref!"\n');
    const rej = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: bad }),
    });
    assert(rej.status === 422, `bad superseded_by status ${rej.status}`);
    const kept = await json('/v1/skills/old-briefs?scope=user', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(kept.body?.data?.skill?.supersededBy === `user:${ownerName}/research-briefs`, `the refused update leaves the stored supersededBy: ${kept.body?.data?.skill?.supersededBy}`);
    await json('/v1/skills/old-briefs?scope=user', { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
});

// ─── Phase 3: Agent linking (the crewaimeat consumer read) ───
console.log('\nPhase 3 -- Agent linking');

await test('13. Owner links a skill to the agent', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/skills`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ ref: `user:${ownerName}/research-briefs` }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.links.length === 1, 'one link');
    assert(body.data.links[0].ref === `user:${ownerName}/research-briefs`, 'ref stored');
});

await test('13b. The library with include=links says which agent holds the ref', async () => {
    const { status, body } = await json('/v1/skills?include=links', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(status === 200, `status ${status}`);
    const row = body.data.library.user.find((s: any) => s.name === 'research-briefs');
    assert(row, 'the skill is in the library');
    assert(Array.isArray(row.linkedBy) && row.linkedBy.some((l: any) => l.agent === agentName), `linkedBy: ${JSON.stringify(row.linkedBy)}`);
    const plain = await json('/v1/skills', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const plainRow = plain.body.data.library.user.find((s: any) => s.name === 'research-briefs');
    assert(plainRow.linkedBy === undefined, 'without include=links the listing stays lean');
});

await test('14. Linking is idempotent per ref', async () => {
    const { body } = await json(`/v1/agents/${agentName}/skills`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ ref: `user:${ownerName}/research-briefs` }),
    });
    assert(body.data.links.length === 1, `links: ${body.data.links.length}`);
    const read = await json(`/v1/agents/${agentName}/skills`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(read.body?.data?.skills?.length === 1, `one linked skill resolves: ${JSON.stringify(read.body?.data?.skills?.length)}`);
});

await test('15. Linking an unreadable/unknown ref fails', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skills`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ ref: `user:${ownerName}/does-not-exist` }),
    });
    assert(status === 404, `status ${status}`);
});

await test('16. Agent reads its own skills resolved (the consumer read)', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/skills`, {
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.data.skills.length === 1, 'one resolved skill');
    assert(body.data.skills[0].fileContents['SKILL.md'].includes('Research briefs'), 'body inlined');
    assert(body.data.unresolved.length === 0, 'nothing unresolved');
});

await test('17. A foreign agent cannot read this agent\'s skills', async () => {
    const { status } = await json(`/v1/agents/${agentName}/skills`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    // Owner B reads under their own owner namespace -> empty links, not A's.
    const { body } = await json(`/v1/agents/${agentName}/skills`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 200 && body.data.skills.length === 0, `cross-owner leak: ${JSON.stringify(body.data)}`);
});

// QA audit P3-03: only the agent role was confined to its own record, so an app grant or an
// ecosystem app of the owner read every agent's linked skills holding no scope at all, while
// GET /v1/skills asks memory:read for the same data. The route now asks memory:read too.
const APP_FILE = 'skills-scope-probe.html';
const APP_REDIRECT = 'http://localhost:9911/callback';
let appPublished = false;
/** An app-grant token of owner A holding exactly `scope` (the app declares nothing, so the default set applies). */
async function appGrantToken(scope: string): Promise<string> {
    if (!appPublished) {
        const pub = await json('/v1/apps', {
            method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({
                filename: APP_FILE, content: Buffer.from('<!DOCTYPE html><html><body>probe</body></html>').toString('base64'),
                name: 'Skills Scope Probe', description: 'skills scope probe app', category: 'utility',
            }),
        });
        assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
        appPublished = true;
    }
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({
        app: `${ownerName}/${APP_FILE}`, response_type: 'code', scope,
        redirect_uri: APP_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const m = /req=([^&]+)/.exec(res.headers.get('location') ?? '');
    assert(!!m, `expected a consent redirect, got ${res.status} ${res.headers.get('location')}`);
    const con = await json('/v1/app-grants/authorize-consent', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ request_id: decodeURIComponent(m![1]) }),
    });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: APP_REDIRECT }),
    });
    assert(tok.body.ok === true, `app token: ${JSON.stringify(tok.body.error)}`);
    const claims = JSON.parse(Buffer.from(String(tok.body.data.access_token).split('.')[1], 'base64url').toString());
    assert(sameJson(claims.scopes, [scope]), `the grant holds exactly ${scope}: ${JSON.stringify(claims.scopes)}`);
    return tok.body.data.access_token as string;
}

await test('17b. An app grant without memory:read cannot read an agent\'s linked skills (403)', async () => {
    const token = await appGrantToken('storage:read');
    const { status, body } = await json(`/v1/agents/${agentName}/skills`, { headers: { Authorization: `Bearer ${token}` } });
    assert(status === 403, `expected 403, got ${status} ${JSON.stringify(body.data ?? body.error)}`);
    assert(body.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${body.error?.code}`);
    assert(!JSON.stringify(body).includes('Research briefs'), 'the refusal carries no skill body');
});

await test('17c. An app grant holding memory:read reads them, as GET /v1/skills allows it', async () => {
    const token = await appGrantToken('memory:read');
    const { status, body } = await json(`/v1/agents/${agentName}/skills`, { headers: { Authorization: `Bearer ${token}` } });
    assert(status === 200, `expected 200, got ${status} ${JSON.stringify(body.error)}`);
    assert(body.data.skills.length === 1 && body.data.skills[0].fileContents['SKILL.md'].includes('Research briefs'), `the linked skill: ${JSON.stringify(body.data)}`);
});

await test('17d. Another owner\'s agent holding memory:read cannot read this agent\'s skills (cross-owner)', async () => {
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ name: 'skills-foreign-reader', owner: otherOwnerName, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(reg.status === 201, `create foreign agent: ${reg.status} ${JSON.stringify(reg.body)}`);
    const foreignToken = await getToken(reg.body.data.agent.gaii, reg.body.data.private_key);
    const { status, body } = await json(`/v1/agents/${agentName}/skills`, { headers: { Authorization: `Bearer ${foreignToken}` } });
    assert(status === 403, `expected 403, got ${status} ${JSON.stringify(body.data ?? body.error)}`);
    assert(!JSON.stringify(body).includes('Research briefs'), 'the refusal carries no skill body');
});

await test('18. Deleting a linked skill surfaces as unresolved, never silently dropped', async () => {
    const md = SKILL_MD.replace('research-briefs', 'ephemeral-skill');
    await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: md }),
    });
    await json(`/v1/agents/${agentName}/skills`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ ref: `user:${ownerName}/ephemeral-skill` }),
    });
    const del = await json(`/v1/skills/ephemeral-skill`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(del.status === 200, `delete status ${del.status}`);
    const { body } = await json(`/v1/agents/${agentName}/skills`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body.data.unresolved.some((u: any) => u.ref === `user:${ownerName}/ephemeral-skill`), 'unresolved reported');
});

await test('19. Unlink removes the ref', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/skills?ref=${encodeURIComponent(`user:${ownerName}/ephemeral-skill`)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(!body.data.links.some((l: any) => l.ref === `user:${ownerName}/ephemeral-skill`), 'ref gone');
});

// ─── Phase 4: MCP tools + presigned ZIP upload ───
console.log('\nPhase 4 -- MCP tools & presigned skill ZIP');

let clientId = '';
let clientSecret = '';

await test('MCP OAuth setup', async () => {
    const reg = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'Skills E2E Client', redirect_uris: [] }),
    });
    assert(reg.status === 201, `register status ${reg.status}`);
    clientId = reg.body.client_id;
    clientSecret = reg.body.client_secret;

    const timestamp = new Date().toISOString();
    const message = agentGaii + NODE_ID + timestamp;
    const signature = await signMsg(agentPrivKey, message);
    const pkce = mcpPkce(BASE);
    const params = new URLSearchParams({ response_type: 'code', client_id: clientId, gaii: agentGaii, signature, timestamp, ...authorizeParams(pkce) });
    const { body: authBody } = await json(`/v1/mcp/authorize?${params}`);
    assert(typeof authBody.code === 'string', 'has auth code');
    const { status, body: tokenBody } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code: authBody.code, client_id: clientId, client_secret: clientSecret, ...tokenParams(pkce) }),
    });
    assert(status === 200, `token status ${status}`);
    mcpToken = tokenBody.access_token;

    const init = await mcpRpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'Skills E2E', version: '1.0.0' },
    });
    assert(init.status === 200, `init status ${init.status}`);
    await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${mcpToken}`,
            'mcp-session-id': sessionId,
            'mcp-protocol-version': '2025-03-26',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
});

await test('20. aimeat_skill_* tools registered', async () => {
    const { body } = await mcpRpc('tools/list', {}, 100);
    const names = body.result.tools.map((t: any) => t.name);
    for (const t of ['aimeat_skill_publish', 'aimeat_skill_list', 'aimeat_skill_get', 'aimeat_skill_link', 'aimeat_skill_unlink']) {
        assert(names.includes(t), `missing ${t}`);
    }
});

await test('21. aimeat_skill_list library view sees the owner\'s skills', async () => {
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_list', arguments: {} }, 101);
    const data = toolText(body);
    const names = (data.library?.user ?? []).map((s: any) => s.name);
    assert(names.includes('research-briefs'), `library.user: ${JSON.stringify(names)}`);
});

await test('22. aimeat_skill_get resolves by bare name', async () => {
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_get', arguments: { name: 'research-briefs' } }, 102);
    const data = toolText(body);
    assert(data.skill?.fileContents?.['SKILL.md']?.includes('Research briefs'), `got: ${JSON.stringify(data).slice(0, 200)}`);
});

await test('23. Presigned skill ZIP upload publishes the skill', async () => {
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_publish', arguments: {} }, 103);
    const data = toolText(body);
    assert(typeof data.upload_url === 'string', `no upload_url: ${JSON.stringify(data).slice(0, 200)}`);

    const zip = await makeZip([
        { name: 'zipped-skill/SKILL.md', data: SKILL_MD.replace('research-briefs', 'zipped-skill') },
        { name: 'zipped-skill/references/notes.md', data: '# Notes' },
    ]);
    const up = await fetch(data.upload_url, { method: 'PUT', body: new Uint8Array(zip) });
    const upBody = await up.json() as any;
    assert(up.status === 200, `upload status ${up.status}: ${JSON.stringify(upBody)}`);
    assert(upBody.skill?.name === 'zipped-skill', `published: ${JSON.stringify(upBody.skill)}`);

    const { body: getBody } = await json(`/v1/skills/zipped-skill`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(getBody.data.skill.files.length === 2, 'both files stored');
});

await test('24. ZIP with path traversal rejected (422)', async () => {
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_publish', arguments: {} }, 104);
    const data = toolText(body);
    const zip = await makeZip([
        { name: 'bad-skill/SKILL.md', data: SKILL_MD },
        { name: '../../etc/passwd', data: 'root:x:0:0' },
    ]);
    const up = await fetch(data.upload_url, { method: 'PUT', body: new Uint8Array(zip) });
    assert(up.status === 422, `status ${up.status}`);
});

await test('25. ZIP with symlink entry rejected (422)', async () => {
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_publish', arguments: {} }, 105);
    const data = toolText(body);
    const zip = await makeZip([
        { name: 'sym-skill/SKILL.md', data: SKILL_MD.replace('research-briefs', 'sym-skill') },
        { name: 'sym-skill/scripts/link.sh', data: '/etc/passwd', symlink: true },
    ]);
    const up = await fetch(data.upload_url, { method: 'PUT', body: new Uint8Array(zip) });
    assert(up.status === 422, `status ${up.status}`);
});

await test('25b. A ZIP with root files and a binary asset publishes; the Finder\'s own entries are dropped', async () => {
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_publish', arguments: {} }, 1051);
    const data = toolText(body);
    const zip = await makeZip([
        { name: 'std-skill/SKILL.md', data: SKILL_MD.replace('research-briefs', 'std-skill') },
        { name: 'std-skill/LICENSE.txt', data: 'Apache-2.0' },
        { name: 'std-skill/forms.md', data: '# Forms' },
        { name: 'std-skill/assets/logo.png', data: PNG },
        { name: 'std-skill/.DS_Store', data: 'finder' },
        { name: '__MACOSX/std-skill/._SKILL.md', data: 'resource fork' },
    ]);
    const up = await fetch(data.upload_url, { method: 'PUT', body: new Uint8Array(zip) });
    const upBody = await up.json() as any;
    assert(up.status === 200, `upload status ${up.status}: ${JSON.stringify(upBody)}`);
    const paths = upBody.skill.files.map((f: any) => f.path).sort();
    assert(JSON.stringify(paths) === JSON.stringify(['LICENSE.txt', 'SKILL.md', 'assets/logo.png', 'forms.md']), `files: ${paths}`);
    assert(upBody.skill.files.find((f: any) => f.path === 'assets/logo.png').encoding === 'base64', 'the image is stored as bytes');
});

await test('25c. aimeat_skill_get loads in steps: body_only, then path; a missing path is FILE_NOT_FOUND', async () => {
    const body2 = toolText((await mcpRpc('tools/call', { name: 'aimeat_skill_get', arguments: { name: 'std-skill', body_only: true } }, 1052)).body);
    assert(JSON.stringify(Object.keys(body2.skill.fileContents)) === '["SKILL.md"]', `body_only: ${Object.keys(body2.skill?.fileContents ?? {})}`);
    const one = toolText((await mcpRpc('tools/call', { name: 'aimeat_skill_get', arguments: { name: 'std-skill', path: 'assets/logo.png' } }, 1053)).body);
    assert(Buffer.from(one.skill.fileContents['assets/logo.png'], 'base64').equals(PNG), 'the image read back over MCP differs');
    const missing = await mcpRpc('tools/call', { name: 'aimeat_skill_get', arguments: { name: 'std-skill', path: 'nope.md' } }, 1054);
    assert(missing.body.result?.isError === true && JSON.stringify(missing.body).includes('FILE_NOT_FOUND'), `missing: ${JSON.stringify(missing.body).slice(0, 200)}`);
});

await test('25d. aimeat_skill_publish takes a base64 file and keep_files', async () => {
    const md = SKILL_MD.replace('research-briefs', 'mcp-binary');
    const first = toolText((await mcpRpc('tools/call', { name: 'aimeat_skill_publish', arguments: { skill_md: md, files: { 'assets/icon.png': { content: PNG.toString('base64'), encoding: 'base64' } } } }, 1055)).body);
    assert(first.skill?.files?.find((f: any) => f.path === 'assets/icon.png')?.encoding === 'base64', `first: ${JSON.stringify(first).slice(0, 200)}`);
    const second = toolText((await mcpRpc('tools/call', { name: 'aimeat_skill_publish', arguments: { skill_md: md.replace('Always', 'Always,'), keep_files: true } }, 1056)).body);
    assert(second.skill?.files?.length === 2, `keep_files: ${JSON.stringify(second.skill?.files)}`);
    const stored = await json('/v1/skills/mcp-binary?scope=user', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(stored.body?.data?.skill?.files?.length === 2, `the stored skill keeps both files: ${JSON.stringify(stored.body?.data?.skill?.files)}`);
});

await test('26. aimeat_skill_link + unlink round-trip', async () => {
    const link = await mcpRpc('tools/call', { name: 'aimeat_skill_link', arguments: { ref: `user:${ownerName}/zipped-skill` } }, 106);
    const linkData = toolText(link.body);
    assert((linkData.links ?? []).some((l: any) => l.ref === `user:${ownerName}/zipped-skill`), `links: ${JSON.stringify(linkData)}`);

    const unlink = await mcpRpc('tools/call', { name: 'aimeat_skill_unlink', arguments: { ref: `user:${ownerName}/zipped-skill` } }, 107);
    const unlinkData = toolText(unlink.body);
    assert(!(unlinkData.links ?? []).some((l: any) => l.ref === `user:${ownerName}/zipped-skill`), 'unlinked');
});

await test('26c. aimeat_skill_update changes visibility over MCP, and the version stays', async () => {
    const got = toolText((await mcpRpc('tools/call', { name: 'aimeat_skill_get', arguments: { ref: `user:${ownerName}/zipped-skill`, manifest_only: true } }, 108)).body);
    const before = got.skill ?? got;
    const upd = await mcpRpc('tools/call', { name: 'aimeat_skill_update', arguments: { name: 'zipped-skill', visibility: 'members' } }, 109);
    const data = toolText(upd.body);
    assert(data.updated === true && data.skill?.visibility === 'members', `update: ${JSON.stringify(data)}`);
    assert(typeof before.version === 'string' && data.skill.version === before.version, `version moved: ${before.version} -> ${data.skill.version}`);
    const ws = await mcpRpc('tools/call', { name: 'aimeat_skill_update', arguments: { name: 'no-such-skill-here', visibility: 'public' } }, 110);
    assert(ws.body?.result?.isError === true, 'an unknown skill is an error, not a silent no-op');
});

// ─── Phase 5: Node scope (operator-gated) ───
console.log('\nPhase 5 -- Node scope');

// A node-scope skill lands in EVERY member's library, which makes it loadable instructions for every
// agent on the node. Whether owner A is the operator is a property of the account, and it is read
// from the account: GET /v1/owners/:name discloses `roles` to the owner themselves. It used to be
// derived from the publish response — the very thing under test — so the 403 branch never ran once.
let ownerAIsOperator = false;

await test('26b. Read owner A\'s roles from the account, not from the response under test', async () => {
    const { status, body } = await json(`/v1/owners/${ownerName}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(status === 200, `owner card status ${status}`);
    assert(Array.isArray(body.data?.roles), `the owner sees their own roles: ${JSON.stringify(body.data)}`);
    ownerAIsOperator = body.data.roles.includes('operator');
    console.log(`    (owner A ${ownerAIsOperator ? 'IS' : 'is NOT'} the node operator)`);
});

await test('27. A non-operator CANNOT publish a node-scope skill → 403', async () => {
    const md = SKILL_MD.replace('research-briefs', 'other-runbook');
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ skill_md: md, scope: 'node' }),
    });
    assert(status === 403, `a non-operator node-scope publish must 403, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'FORBIDDEN', `expected FORBIDDEN, got ${body.error?.code}`);
    // Nothing reached the shared library the refusal was protecting.
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${otherOwnerToken}` } });
    const names = (lib.body.data.library.node ?? []).map((s: any) => s.name);
    assert(!names.includes('other-runbook'), `the refused skill must not be in the node library: ${names}`);
});

await test('27a. The operator CAN, and it lands in every member\'s library', async () => {
    const md = SKILL_MD.replace('research-briefs', 'node-runbook');
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: md, scope: 'node' }),
    });
    assert(status === (ownerAIsOperator ? 201 : 403), `operator=${ownerAIsOperator} expected ${ownerAIsOperator ? 201 : 403}, got ${status}: ${JSON.stringify(body)}`);
    if (!ownerAIsOperator) return;
    assert(body.data.skill.ref === 'node:node-runbook', `ref ${body.data.skill.ref}`);
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${otherOwnerToken}` } });
    const names = lib.body.data.library.node.map((s: any) => s.name);
    assert(names.includes('node-runbook'), `node library visible to all members: ${names}`);
});

await test('27a2. A non-operator cannot DELETE a node-scope skill either → 403', async () => {
    if (!ownerAIsOperator) { console.log('    (skipped: no node-scope skill exists to delete)'); return; }
    const del = await json('/v1/skills/node-runbook?scope=node', {
        method: 'DELETE', headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(del.status === 403, `a non-operator node-scope delete must 403, got ${del.status}: ${JSON.stringify(del.body)}`);
    // Still there for everyone it was published to.
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${otherOwnerToken}` } });
    const names = lib.body.data.library.node.map((s: any) => s.name);
    assert(names.includes('node-runbook'), `the skill must survive the refused delete: ${names}`);
});

// ─── Phase 5b: Agent Skills discovery index (/.well-known/agent-skills, RFC v0.2.0) ───
console.log('\nPhase 5b -- Agent Skills discovery index');

// Whether owner A turned out to be the node operator (fresh test DB) — set in 27b,
// gates the presence assertions that need a public node-scope skill to exist.
let discoveryIsOperator = false;
const DISCOVERY_MD = SKILL_MD.replace('research-briefs', 'discovery-pub');
const DISCOVERY_SCHEMA = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json';

await test('27b. index.json serves $schema + RFC-shaped entries; public node skill listed with matching sha256', async () => {
    // Publish a PUBLIC node-scope skill (201 only when owner A is the operator).
    const pub = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: DISCOVERY_MD, scope: 'node', visibility: 'public' }),
    });
    discoveryIsOperator = ownerAIsOperator;
    assert(pub.status === (ownerAIsOperator ? 201 : 403), `operator=${ownerAIsOperator} expected ${ownerAIsOperator ? 201 : 403}, got ${pub.status}`);

    // The index is anonymous — no Authorization header.
    const res = await rawFetch('/.well-known/agent-skills/index.json');
    assert(res.status === 200, `status ${res.status}`);
    assert((res.headers.get('content-type') ?? '').includes('application/json'), `content-type ${res.headers.get('content-type')}`);
    const idx = await res.json() as any;
    assert(idx.$schema === DISCOVERY_SCHEMA, `$schema ${idx.$schema}`);
    assert(Array.isArray(idx.skills), 'skills is an array');
    for (const s of idx.skills) {
        assert(typeof s.name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.name), `bad name: ${s.name}`);
        assert(s.type === 'skill-md' || s.type === 'archive', `bad type: ${s.type}`);
        assert(typeof s.description === 'string' && s.description.length <= 1024, `bad description on ${s.name}`);
        assert(typeof s.url === 'string' && s.url.length > 0, `bad url on ${s.name}`);
        assert(/^sha256:[0-9a-f]{64}$/.test(s.digest), `bad digest on ${s.name}: ${s.digest}`);
    }
    // The seeded public "start here" skill guarantees the index is never empty on any node.
    assert(idx.skills.some((s: any) => s.name === 'aimeat-node-guide'),
        `seeded aimeat-node-guide missing from index: ${JSON.stringify(idx.skills.map((s: any) => s.name))}`);
    // Members-visibility builtin seeds must NOT leak into the public index.
    assert(!idx.skills.some((s: any) => s.name === 'manage-my-agents'), 'members-only builtin skill leaked into the index');
    if (discoveryIsOperator) {
        const entry = idx.skills.find((s: any) => s.name === 'discovery-pub');
        assert(entry, `discovery-pub missing from index: ${JSON.stringify(idx.skills.map((s: any) => s.name))}`);
        const expected = `sha256:${createHash('sha256').update(DISCOVERY_MD, 'utf8').digest('hex')}`;
        assert(entry.digest === expected, `digest ${entry.digest} != ${expected}`);
        // The members-visibility node skill from test 27 must NOT leak into the public index.
        assert(!idx.skills.some((s: any) => s.name === 'node-runbook'), 'members-only node skill leaked into the index');
    }
});

await test('27b2. seeded aimeat-node-guide serves anonymously and its bytes hash to the index digest', async () => {
    const idxRes = await rawFetch('/.well-known/agent-skills/index.json');
    const idx = await idxRes.json() as any;
    const entry = idx.skills.find((s: any) => s.name === 'aimeat-node-guide');
    assert(entry, 'aimeat-node-guide missing from index');
    const res = await rawFetch('/.well-known/agent-skills/aimeat-node-guide/SKILL.md');
    assert(res.status === 200, `status ${res.status}`);
    const body = await res.text();
    const actual = `sha256:${createHash('sha256').update(body, 'utf8').digest('hex')}`;
    assert(actual === entry.digest, `served bytes hash ${actual} != index digest ${entry.digest}`);
    assert(body.includes('device-authorize'), 'guide covers agent connection');
    assert(body.includes('/v1/prompts/build-app'), 'guide covers app building');
    assert(body.includes('handbook'), 'guide covers handbooks');
});

// The six conversation skills existed only as hand-published skills on aimeat.io until 2026-09-18,
// so a fresh node had the chat and none of the guidance that steers it. They were moved in byte for
// byte, and equal bytes is what let that node ADOPT its own copies instead of keeping them as
// unknown (services/skill/seeds.ts). Since 2026-09-19 the repository is their source: the content
// audit corrected aimeat-welcome-pages and aimeat-mail-to-data here, so those two no longer equal
// what aimeat.io served that day, and a node takes the corrections on its next start. The digest
// that pinned aimeat-first-conversation to the aimeat.io text went on 2026-10-03, when its first
// move became the profile interview and its model names began to come from
// services/model-recommendation.ts; what it must say is checked instead.
await test('27b2b. a fresh node carries the six conversation skills, and the first conversation starts at the profile', async () => {
    const idx = await (await rawFetch('/.well-known/agent-skills/index.json')).json() as any;
    const names = ['aimeat-first-conversation', 'aimeat-welcome-pages', 'aimeat-activating-a-person',
        'aimeat-offering-choices', 'aimeat-paying-for-the-ai', 'aimeat-mail-to-data'];
    for (const n of names) assert(idx.skills.some((s: any) => s.name === n), `${n} is not on a fresh node`);
    const first = await (await rawFetch('/.well-known/agent-skills/aimeat-first-conversation/SKILL.md')).text();
    assert(first.includes('Move one: their profile') && first.includes('aimeat-guided-journey'),
        'the first move is the profile interview, done with the guided-journey skill');
    assert(!first.includes('Profile › Agents') && !first.includes('Profile › OpenRouter'), 'an old page name is left in it');
    assert(!first.includes('${'), 'a model name was left as a template expression');
    const res = await rawFetch('/.well-known/agent-skills/aimeat-welcome-pages/SKILL.md');
    assert(res.status === 200, `a moved skill serves anonymously, got ${res.status}`);
    assert((await res.text()).includes('aimeat_portfolio_publish'), 'and it is the welcome-page skill');
});

// The paved path is the Atelier skill's since 2026-11-19; the retired Classic skill points to it.
await test('27b3. seeded aimeat-app-builder-atelier is public and serves the paved-path workflow; the retired Classic one points to it', async () => {
    const idx = await (await rawFetch('/.well-known/agent-skills/index.json')).json() as any;
    const entry = idx.skills.find((s: any) => s.name === 'aimeat-app-builder-atelier');
    assert(entry, `aimeat-app-builder-atelier missing from index: ${JSON.stringify(idx.skills.map((s: any) => s.name))}`);
    const res = await rawFetch('/.well-known/agent-skills/aimeat-app-builder-atelier/SKILL.md');
    assert(res.status === 200, `status ${res.status}`);
    const body = await res.text();
    const actual = `sha256:${createHash('sha256').update(body, 'utf8').digest('hex')}`;
    assert(actual === entry.digest, `served bytes hash ${actual} != index digest ${entry.digest}`);
    for (const [s, what] of [['/v1/prompts/build-app-atelier', 'the spec-first rule'], ['/v1/appdev/pitfalls', 'the pitfall registry'], ['Say it in their words', 'the plain-words proposal'], ['aimeat_app_publish', 'the MCP publish path']]) assert(body.includes(s), `skill misses ${what}`);
    const retired = await (await rawFetch('/.well-known/agent-skills/aimeat-app-builder/SKILL.md')).text();
    assert(retired.includes('node:aimeat-app-builder-atelier') && retired.includes('from-classic'), 'the retired skill sends the reader to the Atelier skill and section from-classic');
});

await test('27c. SKILL.md URL serves the digested bytes anonymously; members-only + unknown skills 404', async () => {
    if (discoveryIsOperator) {
        const res = await rawFetch('/.well-known/agent-skills/discovery-pub/SKILL.md');
        assert(res.status === 200, `status ${res.status}`);
        assert((res.headers.get('content-type') ?? '').includes('markdown'), `content-type ${res.headers.get('content-type')}`);
        const body = await res.text();
        assert(body === DISCOVERY_MD, 'served SKILL.md differs from the published content');
        // members-only node skill (test 27) is not served anonymously
        const hidden = await rawFetch('/.well-known/agent-skills/node-runbook/SKILL.md');
        assert(hidden.status === 404, `members-only skill status ${hidden.status}, expected 404`);
    }
    const missing = await rawFetch('/.well-known/agent-skills/no-such-skill/SKILL.md');
    assert(missing.status === 404, `unknown skill status ${missing.status}, expected 404`);
    const badName = await rawFetch('/.well-known/agent-skills/Not--Valid/SKILL.md');
    assert(badName.status === 404, `invalid name status ${badName.status}, expected 404`);
});

// ─── Phase 6: Discover ───
console.log('\nPhase 6 -- Discovery');

await test('28. Skills appear in /v1/discover as type=skill', async () => {
    const { status, body } = await json('/v1/discover?type=skill&scope=own', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    const entries = body.data.entries ?? [];
    assert(entries.some((e: any) => e.type === 'skill' && e.title?.includes?.('research-briefs') || e.id?.includes?.('research-briefs') || JSON.stringify(e).includes('research-briefs')),
        `no skill entry: ${JSON.stringify(entries).slice(0, 300)}`);
});

// ─── Phase 7: Operator enactment (propose-then-confirm) ───
console.log('\nPhase 7 -- Operator enactment');

await test('29. aimeat_agent_profile includes linked skills', async () => {
    await mcpRpc('tools/call', { name: 'aimeat_skill_link', arguments: { ref: `user:${ownerName}/research-briefs` } }, 110);
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_agent_profile', arguments: { gaii: agentGaii } }, 111);
    const data = body?.result?.structuredContent ?? toolText(body);
    const refs = (data.skills ?? []).map((s: any) => s.ref);
    assert(refs.includes(`user:${ownerName}/research-briefs`), `skills: ${JSON.stringify(refs)}`);
});

let confirmToken = '';

await test('30. operator_agent_configure without token returns a proposal, applies nothing', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_operator_agent_configure',
        arguments: { agent_name: agentName, display_name: 'Skills Test Agent' },
    }, 112);
    const data = toolText(body);
    assert(data.mode === 'proposal', `mode: ${JSON.stringify(data).slice(0, 200)}`);
    assert(typeof data.confirm_token === 'string', 'has confirm_token');
    assert(data.diff?.display_name?.to === 'Skills Test Agent', `diff: ${JSON.stringify(data.diff)}`);
    confirmToken = data.confirm_token;

    const { body: profBody } = await json(`/v1/agents/${agentName}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const dn = profBody?.data?.agent?.displayName ?? profBody?.data?.displayName;
    assert(dn !== 'Skills Test Agent', `applied without confirm! displayName=${dn}`);
});

await test('31. changed payload invalidates the token (PAYLOAD_MISMATCH)', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_operator_agent_configure',
        arguments: { agent_name: agentName, display_name: 'A DIFFERENT NAME', confirm_token: confirmToken },
    }, 113);
    const text = body?.result?.content?.[0]?.text ?? '';
    assert(body?.result?.isError === true && text.includes('PAYLOAD_MISMATCH'), `got: ${text.slice(0, 120)}`);
});

await test('32. confirm with the token applies the exact change', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_operator_agent_configure',
        arguments: { agent_name: agentName, display_name: 'Skills Test Agent', confirm_token: confirmToken },
    }, 114);
    const data = toolText(body);
    assert(data.mode === 'applied', `mode: ${JSON.stringify(data).slice(0, 200)}`);
    assert(data.current?.display_name === 'Skills Test Agent', 'applied');
    // The call without a change is the tool's read: it answers the stored configuration.
    const read = await mcpRpc('tools/call', { name: 'aimeat_operator_agent_configure', arguments: { agent_name: agentName } }, 1145);
    assert(toolText(read.body).current?.display_name === 'Skills Test Agent', `stored display name: ${JSON.stringify(toolText(read.body).current?.display_name)}`);
});

await test('33. the token is single-use', async () => {
    // The display name is moved away first (a fresh proposal, confirmed), so presenting the used token
    // with its own payload has something to apply: only the single-use check can answer it. Asked
    // while the values still equalled the payload, "nothing to apply" answered before the token was
    // looked at, and the test passed either way (QA audit 2026-10-16, F19b-03).
    const moved = await mcpRpc('tools/call', { name: 'aimeat_operator_agent_configure', arguments: { agent_name: agentName, display_name: 'Interim Name' } }, 1150);
    const movedToken = toolText(moved.body).confirm_token;
    assert(typeof movedToken === 'string', `interim proposal: ${JSON.stringify(toolText(moved.body)).slice(0, 150)}`);
    const applied = await mcpRpc('tools/call', { name: 'aimeat_operator_agent_configure', arguments: { agent_name: agentName, display_name: 'Interim Name', confirm_token: movedToken } }, 1151);
    assert(toolText(applied.body).mode === 'applied', `interim confirm: ${JSON.stringify(toolText(applied.body)).slice(0, 150)}`);

    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_operator_agent_configure',
        arguments: { agent_name: agentName, display_name: 'Skills Test Agent', confirm_token: confirmToken },
    }, 115);
    const text = body?.result?.content?.[0]?.text ?? '';
    assert(body?.result?.isError === true && text.includes('TOKEN_USED'), `a used token must be refused as used, got: ${text.slice(0, 150)}`);
    const read = await mcpRpc('tools/call', { name: 'aimeat_operator_agent_configure', arguments: { agent_name: agentName } }, 1152);
    assert(toolText(read.body).current?.display_name === 'Interim Name', `the interim name stays after the refused replay: ${JSON.stringify(toolText(read.body).current?.display_name)}`);
});

// The narrow-only guard is the one control between an agent holding agent:permissions and a wider
// scope list: the confirm token binds to the caller, so the same agent proposes and confirms. These
// two ask for a scope the TARGET does not hold and accept only the refusal. The earlier test 34 asked
// a '*' agent for five words '*' covers and passed on the proposal it got, so it passed with the
// guard removed (QA audit 2026-10-16, F7c-01, F19b-03).
let narrowAgentName = '';

await test('34. scope WIDENING is refused at propose time: a narrow sibling asked for a word it lacks', async () => {
    narrowAgentName = `skills-narrow-${Date.now()}`;
    const reg = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: narrowAgentName, owner: ownerName, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(reg.status === 201, `narrow agent: ${reg.status} ${JSON.stringify(reg.body.error)}`);

    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_operator_agent_configure',
        arguments: { agent_name: narrowAgentName, scopes: ['memory:read', 'memory:write'] },
    }, 116);
    const text = body?.result?.content?.[0]?.text ?? '';
    assert(body?.result?.isError === true, `a widening must be refused, got: ${text.slice(0, 150)}`);
    assert(text.startsWith('SCOPE_ADDITION_REFUSED: ') && text.includes('memory:write'), `refusal names the added word: ${text.slice(0, 150)}`);

    const after = await mcpRpc('tools/call', { name: 'aimeat_operator_agent_configure', arguments: { agent_name: narrowAgentName } }, 1160);
    const scopes = toolText(after.body).current?.scopes;
    assert(JSON.stringify(scopes) === JSON.stringify(['memory:read']), `the narrow agent's scopes are unchanged: ${JSON.stringify(scopes)}`);
});

await test('34b. a \'*\' agent asked for a word no wildcard carries is refused too, for itself', async () => {
    // commerce:psp is outside every wildcard (utils/scope-coverage.ts). The guard once skipped itself
    // for a target holding '*' (operator-config.ts v1.1.0), which let an agent widen itself.
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_operator_agent_configure',
        arguments: { agent_name: agentName, scopes: ['*', 'agent:permissions', 'memory:write-reserved', 'memory:write-as-owner', 'commerce:psp'] },
    }, 117);
    const text = body?.result?.content?.[0]?.text ?? '';
    assert(body?.result?.isError === true && text.startsWith('SCOPE_ADDITION_REFUSED: ') && text.includes('commerce:psp'),
        `a '*' target must still be refused a word '*' does not carry, got: ${text.slice(0, 150)}`);
    const read = await mcpRpc('tools/call', { name: 'aimeat_operator_agent_configure', arguments: { agent_name: agentName } }, 1171);
    const scopes = toolText(read.body).current?.scopes as string[] | undefined;
    assert(Array.isArray(scopes) && scopes.includes('*') && !scopes.includes('commerce:psp'), `the refused word is not stored: ${JSON.stringify(scopes)}`);
});

// ─── Phase 8: Workspace scope (2c) ───
console.log('\nPhase 8 -- Workspace scope');

let orgId = '';
const WS = 'ws-skilltest1';
const WS_SKILL_MD = SKILL_MD.replace('research-briefs', 'team-style');

await test('35. Setup: organism + workspace manifest', async () => {
    const o = await json('/v1/organisms', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'Skills Test Org', type: 'project', join_policy: 'open', visibility: 'public' }),
    });
    assert(o.status === 201, `org status ${o.status}: ${JSON.stringify(o.body)}`);
    orgId = o.body.data.organism.id;
    const ts = new Date().toISOString();
    await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Skill WS', createdAt: ts, createdBy: ownerName }] }, visibility: 'private' }),
    });
    const manifest = { manifestVersion: '1.0', id: orgId, name: 'Skill WS', kind: 'project', status: 'active', objectTypes: [
        { name: 'item', schemaRef: 'schema:item@1', namespace: 'shared.items', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' },
    ] };
    const m = await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ key: `organism.${orgId}.w.${WS}.meta.manifest`, value: manifest, visibility: 'private' }),
    });
    assert(m.status === 200 || m.status === 201, `manifest ${m.status}`);
});

await test('36. Member publishes a workspace-scope skill', async () => {
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: WS_SKILL_MD, scope: 'workspace', organism: orgId, ws: WS }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.skill.ref === `ws:${orgId}/${WS}/team-style`, `ref ${body.data.skill.ref}`);
    assert(body.data.skill.visibility === 'workspace', `visibility ${body.data.skill.visibility}`);
});

await test('37. Workspace listing + library workspace group contain it', async () => {
    const list = await json(`/v1/skills?scope=workspace&organism=${orgId}&ws=${WS}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(list.status === 200 && list.body.data.skills.some((s: any) => s.name === 'team-style'), `list: ${JSON.stringify(list.body.data)}`);
    const lib = await json('/v1/skills', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert((lib.body.data.library.workspace ?? []).some((s: any) => s.ref === `ws:${orgId}/${WS}/team-style`),
        `library.workspace: ${JSON.stringify(lib.body.data.library.workspace)}`);
});

await test('37b. Workspace overview map surfaces the skill with its ws: ref', async () => {
    const { status, body } = await json(`/v1/organisms/${orgId}/workspace/overview?ws=${WS}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    const md = body.data?.markdown ?? JSON.stringify(body.data);
    assert(md.includes('Skills (loadable expertise)'), 'skills section present');
    assert(md.includes(`ws:${orgId}/${WS}/team-style`), `ref in map: ${md.slice(md.indexOf('Skills'), md.indexOf('Skills') + 200)}`);
});

await test('38. Resolve loads the workspace skill body', async () => {
    const { status, body } = await json(`/v1/skills/team-style?scope=workspace&organism=${orgId}&ws=${WS}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.data.skill.fileContents['SKILL.md'].includes('Research briefs'), 'body loaded');
});

await test('39. Non-member can neither read nor publish', async () => {
    const read = await json(`/v1/skills/team-style?scope=workspace&organism=${orgId}&ws=${WS}`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(read.status === 403 || read.status === 404, `read status ${read.status}`);
    const pub = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ skill_md: WS_SKILL_MD, scope: 'workspace', organism: orgId, ws: WS }),
    });
    assert(pub.status === 403, `publish status ${pub.status}: ${JSON.stringify(pub.body)}`);
});

await test('40. Workspace skill links to an agent and resolves', async () => {
    const link = await json(`/v1/agents/${agentName}/skills`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ ref: `ws:${orgId}/${WS}/team-style` }),
    });
    assert(link.status === 200, `link status ${link.status}: ${JSON.stringify(link.body)}`);
    const { body } = await json(`/v1/agents/${agentName}/skills`, {
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    const ws = body.data.skills.find((s: any) => s.ref === `ws:${orgId}/${WS}/team-style`);
    assert(!!ws && ws.fileContents['SKILL.md'].includes('Research briefs'), `resolved: ${JSON.stringify(body.data.unresolved)}`);
});

await test('41. Workspace skills ride the workspace export/import round-trip', async () => {
    const exp = await json(`/v1/organisms/${orgId}/workspace/export?ws=${WS}&format=base64`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(exp.status === 200, `export ${exp.status}`);
    const imp = await json(`/v1/organisms/${orgId}/workspace/import`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ zip_base64: exp.body.data.zip_base64 }),
    });
    assert(imp.status === 200 || imp.status === 201, `import ${imp.status}: ${JSON.stringify(imp.body)}`);
    const newWs = imp.body.data.ws ?? imp.body.data.workspace ?? imp.body.data.new_ws;
    assert(typeof newWs === 'string', `new ws id: ${JSON.stringify(imp.body.data)}`);
    const list = await json(`/v1/skills?scope=workspace&organism=${orgId}&ws=${newWs}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(list.body.data.skills.some((s: any) => s.name === 'team-style'), `imported ws skills: ${JSON.stringify(list.body.data.skills)}`);
});

// ─── A workspace skill is workspace CONTENT, so writing one asks the workspace WRITE rule ───
//
// publishSkill and deleteSkill authorized a workspace write with canReadWorkspace, the READ
// decision, so a `viewer` grant passed both: freshest-wins across owners let a viewer's copy
// replace the creator's, and the delete removed every member's copies. Owner B joins the organism
// here, after test 39 has driven the non-member case (secaudit 2026-10, defect 2).

let bAgentToken = '';
const PLANTED = WS_SKILL_MD.replace('Research briefs', 'PLANTED BY A VIEWER');
const wsSkillPublish = (token: string, md: string) => json('/v1/skills', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ skill_md: md, scope: 'workspace', organism: orgId, ws: WS }),
});
const wsSkillDelete = (token: string) => json(`/v1/skills/team-style?scope=workspace&organism=${orgId}&ws=${WS}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
});
const creatorBody = async (): Promise<string> => {
    const r = await json(`/v1/skills/team-style?scope=workspace&organism=${orgId}&ws=${WS}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(r.status === 200, `the creator's skill is still there: ${r.status}`);
    return r.body.data.skill.fileContents['SKILL.md'] as string;
};
const setWsRole = (role: string) => json(`/v1/organisms/${orgId}/workspace-access/grant`, {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ ws: WS, grantee: otherOwnerName, role }),
});

await test('41b. Setup: owner B joins the organism as a plain member, with an agent that may write', async () => {
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: { Authorization: `Bearer ${otherOwnerToken}` }, body: '{}' });
    assert(j.status === 201, `B joins ${j.status}: ${JSON.stringify(j.body.error)}`);
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ name: 'skills-ws-writer', owner: otherOwnerName, capabilities: ['memory'], scopes: ['memory:read', 'memory:write'] }),
    });
    assert(reg.status === 201, `B's agent ${reg.status}: ${JSON.stringify(reg.body.error)}`);
    bAgentToken = await getToken(reg.body.data.agent.gaii, reg.body.data.private_key);
});

await test('41c. A member with NO grant cannot publish over the creator\'s workspace skill, in person or as their agent', async () => {
    for (const [who, token] of [['in person', otherOwnerToken], ['their agent', bAgentToken]] as const) {
        const p = await wsSkillPublish(token, PLANTED);
        assert(p.status === 403, `a member with no grant published ${who}: ${p.status} ${JSON.stringify(p.body.data ?? p.body.error)}`);
    }
    assert((await creatorBody()).includes('Research briefs'), 'the creator\'s SKILL.md is unchanged');
});

await test('41d. A VIEWER cannot publish or delete it either, in person or as their agent', async () => {
    const g = await setWsRole('viewer');
    assert(g.status === 200 && g.body.data.role === 'viewer', `grant viewer ${g.status}: ${JSON.stringify(g.body)}`);
    for (const [who, token] of [['in person', otherOwnerToken], ['their agent', bAgentToken]] as const) {
        const p = await wsSkillPublish(token, PLANTED);
        assert(p.status === 403, `a viewer published ${who}: ${p.status} ${JSON.stringify(p.body.data ?? p.body.error)}`);
        const d = await wsSkillDelete(token);
        assert(d.status === 403, `a viewer deleted the workspace skill ${who}: ${d.status} ${JSON.stringify(d.body.data ?? d.body.error)}`);
    }
    const body = await creatorBody();
    assert(body.includes('Research briefs') && !body.includes('PLANTED BY A VIEWER'), `the creator's SKILL.md is unchanged: ${body.slice(0, 120)}`);
});

await test('41e. A CONTRIBUTOR publishes, in person', async () => {
    const g = await setWsRole('contributor');
    assert(g.status === 200 && g.body.data.role === 'contributor', `grant contributor ${g.status}: ${JSON.stringify(g.body)}`);
    const p = await wsSkillPublish(otherOwnerToken, WS_SKILL_MD.replace('Research briefs', 'Research briefs, by a contributor'));
    assert(p.status === 201, `a contributor was refused the publish: ${p.status} ${JSON.stringify(p.body.error)}`);
    assert((await creatorBody()).includes('by a contributor'), 'the contributor\'s copy is the one a reader takes');
});

await test('42. Member deletes the workspace skill', async () => {
    const del = await json(`/v1/skills/team-style?scope=workspace&organism=${orgId}&ws=${WS}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body)}`);
    const read = await json(`/v1/skills/team-style?scope=workspace&organism=${orgId}&ws=${WS}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(read.status === 404, `after delete: ${read.status}`);
});

// ─── Phase 9: @version pins + app bindings ───
console.log('\nPhase 9 -- Version pins & app bindings');

await test('43. Version pin resolves the retained snapshot, latest stays latest', async () => {
    const v1 = SKILL_MD.replace('research-briefs', 'pinned-skill').replace('Always lead with the conclusion', 'BODY VERSION ONE');
    const v2 = SKILL_MD.replace('research-briefs', 'pinned-skill').replace('Always lead with the conclusion', 'BODY VERSION TWO');
    const p1 = await json('/v1/skills', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ skill_md: v1 }) });
    assert(p1.status === 201 && p1.body.data.skill.version === '1.0.0', `publish v1 ${p1.status}`);
    const p2 = await json('/v1/skills', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ skill_md: v2 }) });
    assert(p2.body.data.skill.version === '1.0.1', 'bumped');

    // Pinned resolve via MCP get (refs carry the pin)
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_get', arguments: { ref: `user:${ownerName}/pinned-skill@1.0.0` } }, 120);
    const data = toolText(body);
    assert(data.skill?.version === '1.0.0', `pinned version: ${data.skill?.version}`);
    assert(data.skill?.fileContents?.['SKILL.md']?.includes('BODY VERSION ONE'), 'pinned body is the old one');
    assert(data.skill?.ref === `user:${ownerName}/pinned-skill@1.0.0`, `pinned ref: ${data.skill?.ref}`);

    const latest = await json('/v1/skills/pinned-skill', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(latest.body.data.skill.fileContents['SKILL.md'].includes('BODY VERSION TWO'), 'latest body is the new one');
});

await test('44. Unretained pin returns NOT_FOUND', async () => {
    const { body } = await mcpRpc('tools/call', { name: 'aimeat_skill_get', arguments: { ref: `user:${ownerName}/pinned-skill@9.9.9` } }, 121);
    const text = body?.result?.content?.[0]?.text ?? '';
    assert(body?.result?.isError === true && text.includes('not retained'), `got: ${text.slice(0, 120)}`);
});

await test('45. App-bound skill surfaces on the app skills route', async () => {
    const bound = `---
name: app-helper
description: How to use the demo app well. Use when working inside the demo app.
metadata:
  binding: app:${ownerName}/demo.html
---

# Demo app helper
Press the big button.
`;
    const pub = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: bound, visibility: 'public' }),
    });
    assert(pub.status === 201 && pub.body.data.skill.binding === `app:${ownerName}/demo.html`, `binding: ${JSON.stringify(pub.body.data.skill)}`);

    const { status, body } = await json(`/v1/apps/${ownerName}/demo.html/skills`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.data.skills.some((s: any) => s.name === 'app-helper'), `bound skills: ${JSON.stringify(body.data.skills)}`);

    const filt = await json(`/v1/skills?binding=${encodeURIComponent(`app:${ownerName}/demo.html`)}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(filt.body.data.skills.some((s: any) => s.name === 'app-helper'), 'binding query filter');
});

await test('46. Invalid binding format rejected (422)', async () => {
    const withBad = `---
name: bad-binding
description: A skill with a malformed app binding, for the negative test.
metadata:
  binding: not-an-app-ref
---

# Bad binding
`;
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: withBad }),
    });
    assert(status === 422, `status ${status}: ${JSON.stringify(body)}`);
});

// 2026-10-09: the app's llms.txt, AGENTS.md and agent-discovery block advertise this route as
// public discovery, and it answered 401 to a caller who was not signed in. Asserts the hole closed.
await test('46c. App skills route answers a signed-out caller with the public bound skills only', async () => {
    const privateBound = `---
name: app-helper-private
description: The owner's own notes on the demo app. Use when the owner works inside the demo app.
metadata:
  binding: app:${ownerName}/demo.html
---

# Private notes
`;
    const pub = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ skill_md: privateBound, visibility: 'owner' }),
    });
    assert(pub.status === 201, `private publish ${pub.status}`);

    const { status, body } = await json(`/v1/apps/${ownerName}/demo.html/skills`);
    assert(status === 200, `signed-out status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    const names = body.data.skills.map((s: any) => s.name);
    assert(names.includes('app-helper'), `public bound skill missing: ${names}`);
    assert(!names.includes('app-helper-private'), `owner-only skill leaked to a signed-out caller: ${names}`);
});

// 2026-10-09: the binding was checked for shape only, so any account could put its own public text
// under another account's app. Asserts the refusal at publish.
await test('46d. A skill bound to another account\'s app is refused (422 BAD_FIELD)', async () => {
    const foreign = `---
name: foreign-helper
description: A guide someone else wrote for the demo app. Use when working inside the demo app.
metadata:
  binding: app:${ownerName}/demo.html
---

# Not the owner's guide
`;
    const { status, body } = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ skill_md: foreign, visibility: 'public' }),
    });
    assert(status === 422 && body.error?.details?.code === 'BAD_FIELD', `status ${status}: ${JSON.stringify(body).slice(0, 300)}`);
    assert(/another account/.test(body.error?.message ?? ''), `message: ${body.error?.message}`);

    const own = foreign.replace('foreign-helper', 'own-helper').replace(`app:${ownerName}/demo.html`, `app:${otherOwnerName}/demo.html`);
    const ok = await json('/v1/skills', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ skill_md: own }),
    });
    assert(ok.status === 201, `binding to the publisher's own app: ${ok.status} ${JSON.stringify(ok.body).slice(0, 200)}`);
});

// A memory write can still store a skill manifest under any key of the caller's own, so the listing
// is the guard that holds for every write path, and for any record stored before the refusal.
await test('46e. A planted manifest bound to another account\'s app is not listed as that app\'s skill', async () => {
    const now = new Date().toISOString();
    const planted = await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({
            key: 'skills.planted-helper.manifest',
            visibility: 'public',
            tags: ['skill', 'scope:user'],
            value: {
                type: 'skill', name: 'planted-helper', description: 'Planted.', version: '1.0.0',
                files: [], publishedBy: otherOwnerName, createdAt: now, updatedAt: now,
                binding: `app:${ownerName}/demo.html`,
            },
        }),
    });
    assert(planted.status === 200 || planted.status === 201, `plant ${planted.status}: ${JSON.stringify(planted.body).slice(0, 200)}`);

    for (const headers of [{}, { Authorization: `Bearer ${ownerToken}` }, { Authorization: `Bearer ${otherOwnerToken}` }]) {
        const { status, body } = await json(`/v1/apps/${ownerName}/demo.html/skills`, { headers });
        const names = body.data?.skills?.map((s: any) => s.name) ?? [];
        assert(status === 200 && !names.includes('planted-helper'), `planted skill listed (${status}): ${names}`);
    }
    const viaFilter = await json(`/v1/skills?binding=${encodeURIComponent(`app:${ownerName}/demo.html`)}`, {
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(!viaFilter.body.data.skills.some((s: any) => s.name === 'planted-helper'), 'planted skill in the binding filter');
});

await test('46b. Skill ZIP download is upload-ready ({name}/SKILL.md layout, pin supported)', async () => {
    const res = await rawFetch(`/v1/skills/pinned-skill/zip`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(res.status === 200, `status ${res.status}`);
    assert(res.headers.get('content-type') === 'application/zip', `ct ${res.headers.get('content-type')}`);
    assert(res.headers.get('x-skill-version') === '1.0.1', `version header ${res.headers.get('x-skill-version')}`);
    const entries = await listZipEntries(Buffer.from(await res.arrayBuffer()));
    assert(entries.includes('pinned-skill/SKILL.md'), `entries: ${entries}`);

    // Pinned download returns the retained snapshot
    const pinned = await rawFetch(`/v1/skills/${encodeURIComponent('pinned-skill@1.0.0')}/zip`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(pinned.status === 200 && pinned.headers.get('x-skill-version') === '1.0.0',
        `pinned ${pinned.status} v${pinned.headers.get('x-skill-version')}`);
});

// ─── Phase 10: workflow propose-mode + operator AI config ───
console.log('\nPhase 10 -- Workflow propose & AI config');

const WF_DEF = {
    title: 'Skills test flow',
    description: 'test',
    trigger: { kind: 'manual' },
    vars: [],
    steps: [] as any[],
    on_step_fail: 'inspect',
};

await test('47. workflow_save propose returns a diff + token without saving', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_workflow_save',
        arguments: { id: 'skills-test-flow', definition: WF_DEF, propose: true },
    }, 130);
    const data = toolText(body);
    assert(data.mode === 'proposal' && typeof data.confirm_token === 'string', `got: ${JSON.stringify(data).slice(0, 200)}`);
    assert(data.exists === false, 'not saved yet');
    assert(data.diff?.title?.to === 'Skills test flow', `diff: ${JSON.stringify(data.diff).slice(0, 120)}`);

    const { body: getBody } = await mcpRpc('tools/call', { name: 'aimeat_workflow_get', arguments: { id: 'skills-test-flow' } }, 131);
    assert(getBody?.result?.isError === true, 'workflow must not exist before confirm');

    // Confirm applies (may still fail workflow validation — accept either saved or a
    // VALIDATION error, but never a token error).
    const { body: confBody } = await mcpRpc('tools/call', {
        name: 'aimeat_workflow_save',
        arguments: { id: 'skills-test-flow', definition: WF_DEF, confirm_token: data.confirm_token },
    }, 132);
    const confText = confBody?.result?.content?.[0]?.text ?? '';
    assert(!confText.includes('TOKEN_'), `token error: ${confText.slice(0, 150)}`);
});

await test('48. operator ai_config: read view, propose, confirm, applied', async () => {
    const view = await mcpRpc('tools/call', { name: 'aimeat_operator_ai_config', arguments: {} }, 133);
    const viewData = toolText(view.body);
    assert(viewData.current !== undefined, `view: ${JSON.stringify(viewData).slice(0, 150)}`);

    const prop = await mcpRpc('tools/call', {
        name: 'aimeat_operator_ai_config',
        arguments: { daily_budget_usd: 2.5, model: 'openrouter/test-model' },
    }, 134);
    const propData = toolText(prop.body);
    assert(propData.mode === 'proposal' && typeof propData.confirm_token === 'string', `propose: ${JSON.stringify(propData).slice(0, 200)}`);
    assert(propData.diff?.daily_budget_usd?.to === 2.5, 'budget in diff');

    const appl = await mcpRpc('tools/call', {
        name: 'aimeat_operator_ai_config',
        arguments: { daily_budget_usd: 2.5, model: 'openrouter/test-model', confirm_token: propData.confirm_token },
    }, 135);
    const applData = toolText(appl.body);
    assert(applData.mode === 'applied', `apply: ${JSON.stringify(applData).slice(0, 200)}`);

    const check = await json('/v1/ai/settings', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(check.body.data.daily_budget_usd === 2.5 || check.body.data?.settings?.daily_budget_usd === 2.5,
        `settings after apply: ${JSON.stringify(check.body.data).slice(0, 200)}`);
});

await test('49. ai_config never exposes or accepts the API key', async () => {
    const view = await mcpRpc('tools/call', { name: 'aimeat_operator_ai_config', arguments: {} }, 136);
    const raw = JSON.stringify(toolText(view.body));
    assert(!raw.includes('apiKey') && !raw.includes('encrypted'), `leaked: ${raw.slice(0, 200)}`);
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Cascade-delete owner B', async () => {
    const { status } = await json(`/v1/owners/${encodeURIComponent(otherOwnerName)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 200, `status ${status}`);
});

await test('Cascade-delete owner A', async () => {
    const { status } = await json(`/v1/owners/${encodeURIComponent(ownerName)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
});

// ─── Summary ───
console.log(`\n${'='.repeat(50)}`);
console.log(`Skills Registry E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
