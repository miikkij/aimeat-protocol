/**
 * @file e2e-workspace-backing-gate.ts
 * @description Regression suite for the invisible-documents bug (2026-06-10): a workspace space
 *   created with backing:'knowledge' accepted writes + publishes while EVERY read surface (MCP
 *   workspace_read, the UI) silently skipped the space. The invariant under test: every backing
 *   value either works END TO END (declare → write → publish → visible in reads) or is REJECTED
 *   loudly at the gate — no "accepted but invisible" middle state. Also covers the second silent
 *   failure from the same incident: kind:'document' without mode must resolve to document mode,
 *   not fall through to records.
 * @version-history
 *   2026-12-15 — Rule 2b: 1 reads the refused manifest key back as absent.
 *   2026-11-15 — Audit L128: test 9 opens its throwaway storage on the run's backend (ownNodeDb).
 *   2026-10-27 — 8d: POST /v1/memory/bulk-delete keeps an append-only event, by prefix and by name
 *     (secaudit2026oct26, bulk-delete-skips-bin-refusals).
 *   v1.0.0 — 2026-06-10 — Initial: backing gate (REST update + MCP create/write) + kind→mode inference.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=workspace-backing-gate

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() as any : { _raw: await res.text() } };
}
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function signMsg(privB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}
function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const evt of text.split('\n\n')) {
        let data = '';
        for (const line of evt.trim().split('\n')) if (line.startsWith('data: ')) data += line.slice(6);
        if (data) { try { out.push(JSON.parse(data)); } catch { /* skip */ } }
    }
    return out;
}

/** MCP JSON-RPC caller bound to one agent's token + session (same harness as e2e-mcp-workspaces). */
function mcpClient() {
    let token = '', session = '';
    const rpc = async (method: string, params: Record<string, any> = {}, id = 1) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const sid = res.headers.get('mcp-session-id'); if (sid) session = sid;
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('text/event-stream')
            ? (parseSSE(await res.text()).find(m => m.id === id) ?? {})
            : await res.json() as any;
        return { status: res.status, body };
    };
    return {
        setToken: (t: string) => { token = t; },
        rpc,
        call: async (name: string, args: Record<string, any>, id = 1) => (await rpc('tools/call', { name, arguments: args }, id)).body,
    };
}

async function setupAgent(label: string) {
    const ownerName = `wsbg${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: ownerName, display_name: 'WS Backing', password: 'WsBg12345' }) });
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, ownerName, 'WsBg12345');
    const ownerToken = tok.body.data.token as string;
    const ag = await json('/v1/agents', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ name: `wsbgagent${label}`, owner: ownerName, capabilities: ['social'], model: 'gpt-4o' }) });
    assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body.error || ag.body)}`);
    const agentGaii = ag.body.data.agent.gaii, agentPriv = ag.body.data.private_key;
    const cl = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'WS Backing', redirect_uris: [] }) });
    const ts2 = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const params = new URLSearchParams({ response_type: 'code', client_id: cl.body.client_id, gaii: agentGaii, signature: await signMsg(agentPriv, agentGaii + NODE_ID + ts2), timestamp: ts2, ...authorizeParams(pkce) });
    const auth = await json(`/v1/mcp/authorize?${params}`);
    const tk = await json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code: auth.body.code, client_id: cl.body.client_id, client_secret: cl.body.client_secret, ...tokenParams(pkce) }) });
    const client = mcpClient(); client.setToken(tk.body.access_token);
    await client.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'WS Backing', version: '1.0.0' } });
    return { ownerName, ownerToken, client };
}

console.log('\n=== AIMEAT Workspace Backing Gate E2E ===\n');

let A!: Awaited<ReturnType<typeof setupAgent>>;
let orgId = '';
const authH = () => ({ Authorization: `Bearer ${A.ownerToken}` });
const mcpText = (b: any) => b?.result?.content?.[0]?.text ?? '';
const mcpData = (b: any) => JSON.parse(mcpText(b));
const mcpErr = (b: any) => b?.result?.isError === true;

await test('Setup owner + agent + organism', async () => {
    A = await setupAgent('a');
    const o = await json('/v1/organisms', { method: 'POST', headers: authH(), body: JSON.stringify({ name: 'Backing Gate Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}`);
    orgId = o.body.data.organism.id;
});

// ── The gate: unsupported backings are rejected loudly on every create/update path ──

await test('1. direct manifest memory-write with backing:"knowledge" → rejected by the manifest schema', async () => {
    const manifest = {
        manifestVersion: '1', id: orgId, name: 'Bad', kind: 'workspace', status: 'active',
        objectTypes: [{ name: 'doc', schemaRef: 'doc', namespace: 'shared.docs', backing: 'knowledge', writeRole: 'member' }],
    };
    const r = await json('/v1/memory', { method: 'POST', headers: authH(), body: JSON.stringify({ key: `organism.${orgId}.w.ws-bad.meta.manifest`, value: manifest, visibility: 'private' }) });
    assert(r.status === 422, `expected 422 (schema enum), got ${r.status}: ${JSON.stringify(r.body)}`);
    const kept = await json(`/v1/memory/${encodeURIComponent(`organism.${orgId}.w.ws-bad.meta.manifest`)}`, { headers: authH() });
    assert(kept.status === 404, `the refused manifest was stored: ${kept.status}`);
});

await test('2. MCP workspace_create with backing:"knowledge" → rejected with the instructive error', async () => {
    const b = await A.client.call('aimeat_workspace_create', {
        organism_id: orgId, name: 'Bad WS',
        manifest: { manifestVersion: '1', name: 'Bad WS', kind: 'workspace', objectTypes: [{ name: 'design-doc', kind: 'document', namespace: 'design.doc', schemaRef: 'design.doc', backing: 'knowledge', writeRole: 'member' }] },
    }, 201);
    assert(mcpErr(b), `create should fail, got: ${mcpText(b)}`);
    assert(/not supported/i.test(mcpText(b)) && /Sources/.test(mcpText(b)), `error should explain the fix: ${mcpText(b)}`);
});

let wsId = '';
await test('3. MCP workspace_create with kind:"document" (no mode) → created, mode inferred as document', async () => {
    const b = await A.client.call('aimeat_workspace_create', {
        organism_id: orgId, name: 'Design',
        manifest: {
            manifestVersion: '1', name: 'Design', kind: 'workspace',
            objectTypes: [
                // The exact old-client shape from the incident: kind:'document', no mode field.
                { name: 'design-doc', kind: 'document', namespace: 'design.doc', schemaRef: 'design.doc', backing: 'memory', writeRole: 'member' },
                // A declared pointer to the task system — valid, but not writable as workspace records.
                { name: 'work', namespace: 'shared.work', schemaRef: 'work', backing: 'tasks', writeRole: 'member', mode: 'records' },
            ],
        },
    }, 202);
    assert(!mcpErr(b), `create failed: ${mcpText(b)}`);
    wsId = mcpData(b).ws;
    const man = (await json(`/v1/memory/${encodeURIComponent(`organism.${orgId}.w.${wsId}.meta.manifest`)}`, { headers: authH() })).body.data.value;
    const dd = man.objectTypes.find((o: any) => o.name === 'design-doc');
    assert(dd?.mode === 'document', `mode inferred from kind: ${JSON.stringify(dd)}`);
});

// ── End-to-end visibility: a memory document space must be visible EVERYWHERE after publish ──

await test('4. write WITHOUT id resolves as document mode (no records-mode fallthrough)', async () => {
    const b = await A.client.call('aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'design-doc', section: 'core', value: { title: 'Vision', markdown: '# Vision\n\nbody' } }, 203);
    assert(!mcpErr(b), `write failed: ${mcpText(b)}`);
    const d = mcpData(b);
    assert(d.mode === 'document', `resolved mode: ${JSON.stringify(d)}`);
    assert(typeof d.id === 'string' && d.id.length > 0, 'document id auto-generated');
});

await test('5. write + publish → the document is visible in MCP workspace_read AND REST workspace read', async () => {
    const w = await A.client.call('aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'design-doc', id: 'vision-and-pillars', value: { title: 'Vision and Pillars', markdown: '# V\n\nx' } }, 204);
    assert(!mcpErr(w), `write failed: ${mcpText(w)}`);
    const p = await A.client.call('aimeat_workspace_publish', { organism_id: orgId, ws: wsId, namespace: 'design.doc', id: 'vision-and-pillars' }, 205);
    assert(!mcpErr(p), `publish failed: ${mcpText(p)}`);
    // MCP read — the surface that returned objects:{} for a month in the incident. Since v1.13.0 the
    // default read is INDEX-first: the per-space listing (id/title/published/…) lives under `index`,
    // not `objects` (pass `ids:[…]` to fetch bodies). Visibility of a published doc = it appears here.
    const rd = await A.client.call('aimeat_workspace_read', { organism_id: orgId, ws: wsId }, 206);
    const data = mcpData(rd);
    const docs = data.index?.['design-doc'] || [];
    assert(docs.some((d: any) => d.id === 'vision-and-pillars'), `MCP read must list the published doc: ${JSON.stringify(Object.keys(data.index || {}))}`);
    // REST read — what the UI consumes.
    const rest = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: authH() });
    const restDocs = rest.body.data.objects?.['design-doc'] || [];
    assert(restDocs.some((d: any) => d.id === 'vision-and-pillars'), `REST read must list the published doc: ${JSON.stringify(Object.keys(rest.body.data.objects || {}))}`);
});

// ── The other principal. Everything above drives one owner, and "visible" is only half a property:
//    a space that is visible to its creator AND to a stranger is a different bug from the one this
//    suite exists for, and just as quiet. ──

await test('5b. a SECOND owner is refused the same published document, on both surfaces', async () => {
    const B = await setupAgent('b');
    const authB = { Authorization: `Bearer ${B.ownerToken}` };

    // REST: the read that renders the UI.
    const rest = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: authB });
    if (rest.status === 200) {
        const docs = rest.body.data.objects?.['design-doc'] ?? [];
        assert(docs.length === 0,
            `a stranger must not see the workspace's documents: ${JSON.stringify(docs.map((d: any) => d.id))}`);
    } else {
        assert(rest.status === 403 || rest.status === 404, `expected a refusal, got ${rest.status}`);
    }

    // MCP: the surface that returned an empty objects map for a month during the incident, so an
    // empty answer here has to be checked for the RIGHT reason — refused, not silently skipped.
    const rd = await B.client.call('aimeat_workspace_read', { organism_id: orgId, ws: wsId }, 220);
    if (!mcpErr(rd)) {
        const docs = mcpData(rd).index?.['design-doc'] ?? [];
        assert(docs.length === 0, `a stranger's MCP read must not list the doc: ${JSON.stringify(docs)}`);
    }

    // And a stranger cannot write into it either.
    const w = await B.client.call('aimeat_workspace_write', {
        organism_id: orgId, ws: wsId, space: 'design-doc', id: 'intrusion',
        value: { title: 'Intrusion', markdown: '# no' },
    }, 221);
    assert(mcpErr(w), `a stranger's write must be refused: ${mcpText(w)}`);

    await json(`/v1/owners/${B.ownerName}`, { method: 'DELETE', headers: authB });
});

// ── tasks backing: declarable, listed in the manifest, but not writable as workspace records ──

await test('6. tasks-backed space: read skips its objects map entry, write is refused with a pointer to the task tools', async () => {
    const rd = await A.client.call('aimeat_workspace_read', { organism_id: orgId, ws: wsId }, 207);
    const data = mcpData(rd);
    assert((data.manifest.objectTypes || []).some((o: any) => o.name === 'work'), 'tasks space stays declared in the manifest');
    assert(!('work' in (data.objects || {})), 'tasks space has no objects entry (its data is not workspace records)');
    const w = await A.client.call('aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'work', id: 't1', value: { id: 't1', title: 'x' } }, 208);
    assert(mcpErr(w) && /task/i.test(mcpText(w)), `tasks write must be refused with guidance: ${mcpText(w)}`);
});

// ── The update paths are gated the same way as create ──

await test('7. REST full-manifest update introducing backing:"storage" → 400 with the instructive error', async () => {
    const man = (await json(`/v1/memory/${encodeURIComponent(`organism.${orgId}.w.${wsId}.meta.manifest`)}`, { headers: authH() })).body.data.value;
    const bad = { ...man, objectTypes: [...man.objectTypes, { name: 'files', namespace: 'shared.files', schemaRef: 'files', backing: 'storage', writeRole: 'member', mode: 'records' }] };
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: authH(), body: JSON.stringify({ manifest: bad }) });
    assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(/not supported/i.test(r.body.error?.message || ''), `error should explain: ${JSON.stringify(r.body.error)}`);
});

await test('8. REST add_spaces with backing:"knowledge" → 400; with kind:"document" (no mode) → mode inferred', async () => {
    const bad = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: authH(), body: JSON.stringify({ add_spaces: [{ name: 'kb', namespace: 'shared.kb', backing: 'knowledge' }] }) });
    assert(bad.status === 400, `expected 400, got ${bad.status}: ${JSON.stringify(bad.body)}`);
    const good = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: authH(), body: JSON.stringify({ add_spaces: [{ name: 'spec', namespace: 'shared.specs', kind: 'document' }] }) });
    assert(good.status === 200, `add_spaces ${good.status}: ${JSON.stringify(good.body)}`);
    const man = (await json(`/v1/memory/${encodeURIComponent(`organism.${orgId}.w.${wsId}.meta.manifest`)}`, { headers: authH() })).body.data.value;
    const spec = man.objectTypes.find((o: any) => o.name === 'spec');
    assert(spec?.mode === 'document' && spec?.backing === 'memory', `inferred document space with memory backing: ${JSON.stringify(spec)}`);
});

// ── MCP memory_write must enforce schema locks (it used to call setMemory directly — a bypass
// around the manifest schema and every strict record schema; found verifying this fix on prod) ──

await test('8b. MCP aimeat_memory_write of a knowledge-backing manifest → rejected by the schema (no bypass)', async () => {
    const b = await A.client.call('aimeat_memory_write', {
        key: `organism.${orgId}.w.ws-bypass.meta.manifest`,
        value: { manifestVersion: '1', id: orgId, name: 'Bypass', kind: 'workspace', status: 'active', objectTypes: [{ name: 'd', schemaRef: 'd', namespace: 'd.d', backing: 'knowledge', writeRole: 'member' }] },
        visibility: 'private',
    }, 209);
    assert(mcpErr(b) && /SCHEMA_VALIDATION_FAILED/.test(mcpText(b)), `MCP write must hit the schema like REST does: ${mcpText(b)}`);
    // A valid write through the same tool still works (the guard rejects, it doesn't break the tool).
    const ok2 = await A.client.call('aimeat_memory_write', { key: 'bypass-check.note', value: { hello: 'world' }, visibility: 'private' }, 210);
    assert(!mcpErr(ok2), `plain write still works: ${mcpText(ok2)}`);
});

// ── The same shape on the DELETE side, found by the AI triage of 2026-09-13. DELETE /v1/memory/:key
// ran the append-only write guard inline and the organism namespace check as middleware;
// aimeat_memory_delete called the shared service straight, and the service asked neither. So the
// tool erased an event out of a create_only space that the REST door refuses, which is the one
// promise an append-only namespace makes. Both checks live in deleteMemoryRecord now. ──

await test('8c. MCP aimeat_memory_delete cannot erase an append-only event the REST door refuses', async () => {
    const add = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, {
        method: 'PUT', headers: authH(),
        body: JSON.stringify({
            add_spaces: [{
                name: 'ledger', namespace: 'shared.ledger', schemaRef: 'schema:ledger@1', backing: 'memory',
                writeRole: 'member', cardinality: 'many', mode: 'records', create_only: true,
            }],
        }),
    });
    assert(add.status === 200, `add append-only space: ${add.status} ${JSON.stringify(add.body?.error)}`);

    // Through the draft flow, because a direct `.latest` write is refused by the same guard family:
    // the published event is what an append-only space promises never to lose.
    const key = `organism.${orgId}.w.${wsId}.shared.ledger.e1.latest`;
    const draft = await A.client.call('aimeat_workspace_write', {
        organism_id: orgId, ws: wsId, space: 'ledger', id: 'e1',
        value: { id: 'e1', what: 'an event that may never be erased' },
    }, 2111);
    assert(!mcpErr(draft), `write the draft: ${mcpText(draft)}`);
    const published = await A.client.call('aimeat_workspace_publish', {
        organism_id: orgId, ws: wsId, namespace: 'shared.ledger', id: 'e1',
    }, 2112);
    assert(!mcpErr(published), `publish it: ${mcpText(published)}`);
    const exists = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: authH() });
    assert(exists.status === 200, `the published event is there to begin with: ${exists.status}`);

    // The REST door refuses, which is the behaviour the tool has to match rather than undercut.
    const rest = await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'DELETE', headers: authH() });
    assert(rest.status === 409, `REST delete must refuse: ${rest.status} ${JSON.stringify(rest.body?.error)}`);

    const viaTool = await A.client.call('aimeat_memory_delete', { key, owner_scope: true }, 211);
    assert(mcpErr(viaTool), `the tool erased what the door refuses: ${mcpText(viaTool)}`);
    assert(/WRITE_CONFLICT/.test(mcpText(viaTool)), `and it says why: ${mcpText(viaTool)}`);

    const still = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: authH() });
    assert(still.status === 200, `the append-only event survives both doors: ${still.status}`);
});

// ── The batch door asks the same guard (secaudit2026oct26, bulk-delete-skips-bin-refusals): POST
// /v1/memory/bulk-delete removed the event the two doors above refuse. A prefix leaves it in place
// and clears the rest; the key named outright answers what the single delete answers. ──

await test('8d. POST /v1/memory/bulk-delete leaves the append-only event in place by prefix, and refuses it by name', async () => {
    const key = `organism.${orgId}.w.${wsId}.shared.ledger.e1.latest`;
    const byPrefix = await json('/v1/memory/bulk-delete', { method: 'POST', headers: authH(), body: JSON.stringify({ prefix: `organism.${orgId}.w.${wsId}.shared.ledger.` }) });
    assert(byPrefix.status === 200, `prefix: ${byPrefix.status} ${JSON.stringify(byPrefix.body?.error)}`);
    const afterPrefix = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: authH() });
    assert(afterPrefix.status === 200, `the event survives a prefix delete: ${afterPrefix.status}`);
    const byName = await json('/v1/memory/bulk-delete', { method: 'POST', headers: authH(), body: JSON.stringify({ keys: [key] }) });
    assert(byName.status === 409 && byName.body?.error?.code === 'WRITE_CONFLICT', `named: ${byName.status} ${JSON.stringify(byName.body?.error)}`);
    const still = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: authH() });
    assert(still.status === 200, `the append-only event survives the batch door: ${still.status}`);
});

// ── Seed upgrade: existing nodes' stale system-seeded schema is replaced at startup (in-process,
// against a throwaway SQLite :memory: storage — no server restart needed to exercise the path) ──

await test('9. version-aware seed: a stale system-seeded schema is upgraded, an operator-customized one is not', async () => {
    // The throwaway storage is on the run's own backend, so a PostgreSQL run exercises that provider's
    // setSchema/getSchema round trip of the $comment seed marker, not SQLite's.
    const { createStorage } = await import('../src/storage/storage-factory.js');
    const { ownNodeDb } = await import('./helpers/own-node-db.js');
    const { seedManifestSchema, seededVersionOf, MANIFEST_SCHEMA_KEY, MANIFEST_WS_SCHEMA_KEY, MANIFEST_SEED_VERSION } = await import('../src/services/manifest-schema.js');
    const db = await ownNodeDb('backing-gate-seed', { memory: true });
    const storage = db.provider === 'postgres-kysely'
        ? await createStorage({ provider: 'postgres-kysely', dbUrl: db.dbUrl })
        : await createStorage({ provider: 'sqlite', sqlitePath: db.sqlitePath });
    const system = 'system@test-node';
    const now = new Date().toISOString();
    // The pre-versioning (v1) schema exactly as old nodes have it: no $comment marker, wide enum.
    const oldSchema = {
        type: 'object', required: ['manifestVersion', 'id', 'name', 'kind', 'status', 'objectTypes'],
        properties: { objectTypes: { type: 'array', items: { type: 'object', properties: { backing: { enum: ['memory', 'tasks', 'storage', 'knowledge'] } } } } },
    };
    await storage.setSchema({ keyPattern: MANIFEST_SCHEMA_KEY, applyTo: 'prefix', schemaJson: oldSchema, schemaMode: 'open', lockedBy: system, setAt: now, updatedAt: now });
    // The ws-scoped pattern simulates an OPERATOR customization — must survive the upgrade untouched.
    await storage.setSchema({ keyPattern: MANIFEST_WS_SCHEMA_KEY, applyTo: 'prefix', schemaJson: oldSchema, schemaMode: 'open', lockedBy: 'operator@test-node', setAt: now, updatedAt: now });

    const written = await seedManifestSchema(storage, system);
    assert(written === 1, `exactly the stale system record is rewritten, got ${written}`);

    const upgraded = await storage.getSchema(MANIFEST_SCHEMA_KEY, 'prefix');
    assert(seededVersionOf(upgraded!.schemaJson) === MANIFEST_SEED_VERSION, `marker present after upgrade: ${JSON.stringify(upgraded!.schemaJson.$comment)}`);
    const backing = (upgraded!.schemaJson as any).properties.objectTypes.items.properties.backing.enum;
    // The property under test is that the two DEAD values are gone, not that the enum never grows.
    // 'rows' joined it on 2026-08-26 with a full read path shipped in the same change, which is the
    // condition 'storage' and 'knowledge' failed. Asserting the exact list made this test fail on a
    // legitimate addition while saying nothing about the bug it exists for.
    assert(!backing.includes('storage') && !backing.includes('knowledge'),
        `the dead backings stay out: ${JSON.stringify(backing)}`);
    assert(backing.includes('memory') && backing.includes('tasks'),
        `the working backings stay in: ${JSON.stringify(backing)}`);

    const custom = await storage.getSchema(MANIFEST_WS_SCHEMA_KEY, 'prefix');
    assert(custom!.lockedBy === 'operator@test-node' && seededVersionOf(custom!.schemaJson) === 1, 'operator-customized record left alone');

    // Re-run is a no-op (idempotent at the current version).
    assert(await seedManifestSchema(storage, system) === 0, 'second run writes nothing');
    await (storage as unknown as { close?: () => unknown }).close?.();
});

await test('Cleanup', async () => {
    await json(`/v1/owners/${A.ownerName}`, { method: 'DELETE', headers: authH() });
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);
