/**
 * @file e2e-mcp-companies.ts
 * @description E2E for the company MCP tools over the real JSON-RPC surface — registration
 *   is not the same as working, so every tool is called the way an AI chat with the AIMEAT
 *   connector calls it.
 *
 *   The case that only exists on this path: aimeat_company_update merges onto the CURRENT
 *   record. A chat gathers details over several turns, and an update that blanked whatever the
 *   previous turn wrote would quietly destroy the earlier answers — so a second call carrying
 *   one field must leave the first call's fields standing.
 *
 *   Also covers the scope fence (an agent without company:write is refused) and the ownership
 *   fence (the tools resolve the agent's OWNER, never a client-supplied id).
 * @version-history
 *   2026-12-15 — 6b switches the page on (enable: true, publish:public): since d647f9f2e `published`
 *     means served, and the test's setup published a page that stayed off (nightly 2026-12-15, red on
 *     both backends). Its setup no longer matched production; every assertion is as it was.
 *   2026-11-15 — Audit L071: test 4 reads the stored company back through aimeat_company_list and
 *     checks iban, vatId and email, not only the update answers.
 *   2026-10-10 — 15: a create refused SLUG_TAKEN leaves no provenance record for its description
 *     (secaudit 2026-10-10 I11).
 *   2026-10-05 — Phase 4: the description carries AI provenance (the developer's decision). A declared
 *     write is recorded and kept on the company, an update without a description keeps it, a declaration
 *     without provenance:write is refused before the write, an agent's silence is recorded, and the
 *     owner in person is not stamped. Failed on the code before (secaudit 2026-10, M3 follow-up).
 *   v1.0.0 — 2026-08-08 — Initial: list/create/update/front_page/portfolio_publish.
 *   v1.1.0 — 2026-08-12 — The "it is served at the address" check opens its own socket. It passed
 *     `Host` to `fetch`, which drops it as a forbidden header, so the request arrived as plain
 *     `localhost`; subdomain.ts v1.5.0 honours `x-co-origin` only on a Host in the co family and
 *     the silent drop became a 404.
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-mcp-companies.ts

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { hostRequest } from './helpers/host-request.js';
import { ownerSignIn } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const CO_HOST = process.env.AIMEAT_CO_HOST ?? 'co.localhost';
/** The port goes into the company Host the way a browser writes it on a non-80 server. */
const PORT = new URL(BASE).port || '80';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err) {
        failed++;
        console.error(`  ❌ ${name}: ${(err as Error).message}`);
    }
}

function assert(cond: unknown, msg: string): asserts cond {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, {
        ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

(ed as any).hashes.sha512 = (...msgs: Uint8Array[]) => {
    const h = createHash('sha512');
    for (const m of msgs) h.update(m);
    return new Uint8Array(h.digest());
};
async function signMsg(privB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const evt of text.split('\n\n')) {
        let data = '';
        for (const line of evt.trim().split('\n')) if (line.startsWith('data: ')) data += line.slice(6);
        if (data) { try { out.push(JSON.parse(data)); } catch { /* not a JSON-RPC frame */ } }
    }
    return out;
}

/** One MCP session: the token and session id a connected chat would hold. */
interface McpSession { token: string; sessionId: string }

async function mcpRpc(session: McpSession, method: string, params: Record<string, any> = {}, id = 1): Promise<any> {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${session.token}`,
            ...(session.sessionId ? { 'mcp-session-id': session.sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) session.sessionId = sid;
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('text/event-stream')) {
        const msgs = parseSSE(await res.text());
        return msgs.find((m) => m.id === id) ?? msgs[0] ?? {};
    }
    return await res.json();
}

/** The text an MCP tool returns, parsed — every company tool answers JSON. */
function toolJson(body: any): any {
    const text = body?.result?.content?.[0]?.text;
    assert(typeof text === 'string', `no tool content: ${JSON.stringify(body).slice(0, 240)}`);
    return JSON.parse(text);
}
function toolError(body: any): string {
    return String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? '');
}

let seq = 100;
const nextId = (): number => ++seq;

/** Register an owner + agent with the given scopes, and open an MCP session as that agent. */
async function connectAgent(label: string, scopes: string[]): Promise<{ session: McpSession; owner: string; ownerToken: string }> {
    const owner = `${label}${Date.now().toString(36).slice(-6)}`;
    const reg = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: owner, display_name: owner, password: 'McpCompany1234' }),
    });
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body)}`);

    const ownerTok = await ownerSignIn(BASE, owner, 'McpCompany1234');
    const ownerToken = ownerTok.body.data.token as string;

    const agent = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: `${label}agent`, owner, scopes }),
    });
    assert(agent.status === 201, `agent ${agent.status}: ${JSON.stringify(agent.body)}`);
    const gaii = agent.body.data.agent.gaii as string;
    const agentPriv = agent.body.data.private_key as string;

    const client = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: `MCP Company E2E ${label}`, redirect_uris: [] }),
    });
    const ts = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const params = new URLSearchParams({
        response_type: 'code', client_id: client.body.client_id, gaii,
        signature: await signMsg(agentPriv, gaii + NODE_ID + ts), timestamp: ts,
        ...authorizeParams(pkce),
    });
    const auth = await json(`/v1/mcp/authorize?${params}`);
    const tok = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'authorization_code', code: auth.body.code,
            client_id: client.body.client_id, client_secret: client.body.client_secret,
            ...tokenParams(pkce),
        }),
    });
    assert(tok.status === 200, `mcp token ${tok.status}: ${JSON.stringify(tok.body)}`);

    const session: McpSession = { token: tok.body.access_token as string, sessionId: '' };
    await mcpRpc(session, 'initialize', {
        protocolVersion: '2025-03-26', capabilities: {},
        clientInfo: { name: 'MCP Company E2E', version: '1.0.0' },
    }, nextId());
    await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${session.token}`,
            'mcp-session-id': session.sessionId,
            'mcp-protocol-version': '2025-03-26',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    return { session, owner, ownerToken };
}

console.log('\n=== AIMEAT MCP Companies E2E ===\n');

console.log('Setup — owner, agent, MCP OAuth');
const full = await connectAgent('mcpco', ['company:read', 'company:write', 'memory:read']);
const narrow = await connectAgent('mcpnarrow', ['memory:read']);

let companyId = '';
let slug = '';

console.log('\nPhase 1 — the tools are actually there');

await test('1. all five company tools appear in tools/list', async () => {
    const body = await mcpRpc(full.session, 'tools/list', {}, nextId());
    const names: string[] = (body.result?.tools ?? []).map((t: any) => t.name);
    for (const n of ['aimeat_company_list', 'aimeat_company_create', 'aimeat_company_update',
        'aimeat_company_front_page', 'aimeat_company_portfolio_publish']) {
        assert(names.includes(n), `missing ${n} (${names.length} tools listed)`);
    }
});

console.log('\nPhase 2 — registering and describing a company');

await test('2. aimeat_company_create registers the company and reserves its address', async () => {
    const body = await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_create',
        arguments: { name: `MCP Yritys ${Date.now().toString(36).slice(-5)}`, business_id: '1234567-8', city: 'Espoo' },
    }, nextId());
    const out = toolJson(body);
    companyId = out.company.id;
    slug = out.company.slug;
    assert(companyId && slug, `no company in ${JSON.stringify(out).slice(0, 200)}`);
    assert(out.company.businessId === '1234567-8', 'the business id given at creation must stick');
    assert(String(out.company.address).includes(`${slug}.${CO_HOST}`), `address wrong: ${out.company.address}`);
});

await test('3. the company appears in aimeat_company_list', async () => {
    const body = await mcpRpc(full.session, 'tools/call', { name: 'aimeat_company_list', arguments: {} }, nextId());
    const out = toolJson(body);
    assert(out.companies.some((c: any) => c.id === companyId), 'the created company is not listed');
});

await test('4. a second update keeps what the first one wrote', async () => {
    // The whole point of the MCP merge: a chat gathers details over several turns.
    const first = toolJson(await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_update',
        arguments: { company_id: companyId, iban: 'FI2112345600000785', vat_id: 'FI12345678' },
    }, nextId()));
    assert(first.company.iban === 'FI2112345600000785', 'the iban was not written');

    const second = toolJson(await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_update',
        arguments: { company_id: companyId, email: 'lasku@example.com' },
    }, nextId()));
    assert(second.company.email === 'lasku@example.com', 'the email was not written');
    assert(second.company.iban === 'FI2112345600000785', 'the second update blanked the iban from the first');
    assert(second.company.vatId === 'FI12345678', 'the second update blanked the vat id from the first');
    assert(second.company.businessId === '1234567-8', 'the second update blanked the business id from creation');
    assert(second.company.city === 'Espoo', 'the second update blanked the city from creation');
    // The update answers echo a merged view; the stored record is read back through the list tool.
    const stored = toolJson(await mcpRpc(full.session, 'tools/call', { name: 'aimeat_company_list', arguments: {} }, nextId()))
        .companies.find((c: any) => c.id === companyId);
    assert(stored?.iban === 'FI2112345600000785' && stored.vatId === 'FI12345678' && stored.email === 'lasku@example.com',
        `the stored record lost a merged field: iban ${stored?.iban}, vatId ${stored?.vatId}, email ${stored?.email}`);
});

await test('4b. the organism a company keeps its knowledge in is reachable from the tool', async () => {
  // A field the REST route accepts and the tool does not declare is stripped before the handler
  // sees it, so the call SUCCEEDS and writes nothing. A peer operator hit exactly this on
  // 2026-09-14 following our own package instructions: updated_fields came back empty and the
  // company's organism stayed null, with nothing to say why.
  const out = toolJson(await mcpRpc(full.session, 'tools/call', {
    name: 'aimeat_company_update',
    arguments: { company_id: companyId, organism_id: 'org-brain-test' },
  }, nextId()));
  assert(out.updated_fields.includes('organismId'),
    `the field did not reach the record: updated_fields ${JSON.stringify(out.updated_fields)}`);
  assert(out.company.organismId === 'org-brain-test',
    `the organism was not linked: ${JSON.stringify(out.company.organismId)}`);
  // It is on the merge path like every other field, so a later update must not unlink it.
  const after = toolJson(await mcpRpc(full.session, 'tools/call', {
    name: 'aimeat_company_update', arguments: { company_id: companyId, phone: '+358401234567' },
  }, nextId()));
  assert(after.company.organismId === 'org-brain-test', 'a later update unlinked the organism');
});

console.log('\nPhase 3 — publishing the page and pointing the address at it');

const MARKER = 'MCP JULKAISI TAMAN';
const PAGE = `<!doctype html><html lang="fi"><head><meta charset="utf-8"><title>${MARKER}</title></head><body><h1>${MARKER}</h1></body></html>`;

await test('5. choosing the portfolio front page before a page exists is refused', async () => {
    const body = await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_front_page', arguments: { company_id: companyId, kind: 'portfolio' },
    }, nextId());
    assert(body.result?.isError === true, 'expected a tool error');
    assert(toolError(body).includes('NO_PORTFOLIO'), `expected NO_PORTFOLIO, got: ${toolError(body)}`);
});

await test('6. aimeat_company_portfolio_publish serves the page at the address', async () => {
    const out = toolJson(await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_portfolio_publish', arguments: { company_id: companyId, html: PAGE },
    }, nextId()));
    assert(out.company.frontPage.kind === 'portfolio', `front page did not switch: ${out.company.frontPage.kind}`);
    assert(out.portfolio.published === true, 'the page reports as unpublished');

    // The company Host is half the request: the marker alone is refused, and `fetch` cannot
    // send a Host, so this goes over the raw-socket helper.
    const served = await hostRequest(BASE, '/', `${slug}.${CO_HOST}:${PORT}`, {
        headers: { 'x-co-origin': '1', 'x-subdomain': slug },
    });
    assert(served.status === 200, `the address must serve the page, got ${served.status}`);
    assert(served.body.includes(MARKER), 'the served document is not the published page');
});

await test("6b. aimeat_portfolio_publish answers with an address this node serves", async () => {
    // The tool used to hand back `/p/{owner}`, an address no route has ever answered: the person
    // was told to look at a 404. The answer is now the apex page, and it is asserted by OPENING it,
    // not by reading the string.
    // Since d647f9f2e `published` is true only when the page is served, so the page is switched on
    // (`enable: true`, with publish:public, which makes a page public without asking the owner).
    const pf = await connectAgent('mcppf', ['storage:write', 'memory:read', 'publish:public']);
    const out = toolJson(await mcpRpc(pf.session, 'tools/call', {
        name: 'aimeat_portfolio_publish', arguments: { html: PAGE, enable: true },
    }, nextId()));
    assert(out.published === true, 'the page reports as unpublished');
    assert(typeof out.url === 'string' && out.url.endsWith(`/v1/portfolio/${pf.owner}`),
        `the answer must name the served page, got ${out.url}`);
    assert('standalone_url' in out, 'the answer must carry standalone_url (null when the node has no portfolio origin)');
    const served = await fetch(out.url);
    assert(served.status === 200, `the address the person is told to open must answer 200, got ${served.status}`);
    const dead = await fetch(`${BASE}/p/${pf.owner}`);
    assert(dead.status === 404, `nothing serves /p/, so the tool must not name it (got ${dead.status})`);
});

await test("7. an app front page pointing at someone else's app is refused", async () => {
    const body = await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_front_page',
        arguments: { company_id: companyId, kind: 'app', target: 'someone-else/their-app.html' },
    }, nextId());
    assert(body.result?.isError === true, 'expected a tool error');
    assert(/FRONT_PAGE_NOT_YOURS|APP_NOT_FOUND/.test(toolError(body)), `unexpected error: ${toolError(body)}`);
});

console.log('\nPhase 4 — the fences');

await test('8. an agent without the company scopes cannot reach any of it', async () => {
    const read = await mcpRpc(narrow.session, 'tools/call', { name: 'aimeat_company_list', arguments: {} }, nextId());
    const readErr = read.result?.isError === true || read.error !== undefined;
    assert(readErr, `a scopeless read should fail: ${JSON.stringify(read).slice(0, 200)}`);

    const write = await mcpRpc(narrow.session, 'tools/call', {
        name: 'aimeat_company_create', arguments: { name: 'Luvaton Oy' },
    }, nextId());
    const writeErr = write.result?.isError === true || write.error !== undefined;
    assert(writeErr, `a scopeless create should fail: ${JSON.stringify(write).slice(0, 200)}`);
});

await test("9. an agent cannot touch another owner's company", async () => {
    const other = await connectAgent('mcpother', ['company:read', 'company:write']);
    const body = await mcpRpc(other.session, 'tools/call', {
        name: 'aimeat_company_update', arguments: { company_id: companyId, city: 'Kaapattu' },
    }, nextId());
    assert(body.result?.isError === true, 'expected a tool error');
    assert(/NOT_FOUND|not found/i.test(toolError(body)), `expected a not-found style refusal, got: ${toolError(body)}`);

    // ...and the record is untouched.
    const mine = toolJson(await mcpRpc(full.session, 'tools/call', { name: 'aimeat_company_list', arguments: {} }, nextId()));
    const c = mine.companies.find((x: any) => x.id === companyId);
    assert(c.city === 'Espoo', `the company was modified across owners: city is ${c.city}`);
});

console.log('\nPhase 4 — the description carries AI provenance (decided 2026-10-05)');

const declaring = await connectAgent('mcpprov', ['company:read', 'company:write', 'provenance:write']);
let provCompany = '';
let firstRecord = '';

await test('10. a declared description is recorded and its record kept on the company', async () => {
    const body = await mcpRpc(declaring.session, 'tools/call', {
        name: 'aimeat_company_create',
        arguments: {
            name: `Prov Oy ${Date.now().toString(36).slice(-5)}`,
            description: 'We build quiet tools for loud workshops.',
            ai_provenance: { level: 'ai-generated', model: 'e2e/test-model' },
        },
    }, nextId());
    const out = toolJson(body);
    provCompany = out.company.id;
    firstRecord = out.company.descriptionProvenanceId;
    assert(typeof firstRecord === 'string' && firstRecord.length > 0, `no descriptionProvenanceId: ${JSON.stringify(out.company).slice(0, 300)}`);
    assert(out.ai_provenance, `the answer carries no provenance echo: ${JSON.stringify(out).slice(0, 300)}`);
});

await test('11. an update without a description keeps the record; a new description gets a new one', async () => {
    const kept = toolJson(await mcpRpc(declaring.session, 'tools/call', {
        name: 'aimeat_company_update', arguments: { company_id: provCompany, city: 'Tampere' },
    }, nextId()));
    assert(kept.company.descriptionProvenanceId === firstRecord, `the record moved: ${kept.company.descriptionProvenanceId} vs ${firstRecord}`);
    const changed = toolJson(await mcpRpc(declaring.session, 'tools/call', {
        name: 'aimeat_company_update',
        arguments: { company_id: provCompany, description: 'Quiet tools, now for offices too.', ai_provenance: { level: 'assisted' } },
    }, nextId()));
    assert(changed.company.descriptionProvenanceId && changed.company.descriptionProvenanceId !== firstRecord,
        `a new description kept the old record: ${changed.company.descriptionProvenanceId}`);
});

await test('12. declaring without provenance:write is refused, and nothing is written', async () => {
    const body = await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_update',
        arguments: { company_id: companyId, description: 'Should not land.', ai_provenance: { level: 'original' } },
    }, nextId());
    assert(body.result?.isError === true, `expected a refusal, got ${JSON.stringify(body).slice(0, 300)}`);
    assert(/SCOPE_DENIED|provenance:write/.test(toolError(body)), `expected the scope named, got: ${toolError(body)}`);
    const mine = toolJson(await mcpRpc(full.session, 'tools/call', { name: 'aimeat_company_list', arguments: {} }, nextId()));
    const c = mine.companies.find((x: any) => x.id === companyId);
    assert(c.description !== 'Should not land.', 'the refused description was written');
});

await test("13. an agent's undeclared description is still recorded (silence is model-written)", async () => {
    const out = toolJson(await mcpRpc(full.session, 'tools/call', {
        name: 'aimeat_company_update', arguments: { company_id: companyId, description: 'Written by an agent, said nothing.' },
    }, nextId()));
    assert(typeof out.company.descriptionProvenanceId === 'string' && out.company.descriptionProvenanceId, `no record: ${JSON.stringify(out.company).slice(0, 300)}`);
});

await test('14. the owner writing the description in person is not stamped', async () => {
    const res = await json('/v1/companies', {
        method: 'POST', headers: { Authorization: `Bearer ${declaring.ownerToken}` },
        body: JSON.stringify({ name: `Owner Oy ${Date.now().toString(36).slice(-5)}`, description: 'I wrote this myself.' }),
    });
    assert(res.status === 201, `create ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
    assert(res.body.data.company.descriptionProvenanceId === null, `an owner's own words were stamped: ${res.body.data.company.descriptionProvenanceId}`);
});

/** The provenance records the owner's session finds for these exact bytes (their own included). */
async function recordsForText(ownerToken: string, text: string): Promise<number> {
    const hash = createHash('sha256').update(text, 'utf-8').digest('hex');
    const r = await json(`/v1/provenance/by-hash/${hash}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(r.status === 200, `by-hash ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    return Number(r.body.data.count);
}

await test('15. a create refused SLUG_TAKEN leaves no provenance record behind (secaudit 2026-10-10 I11)', async () => {
    // Control: the lookup finds the record test 10 stored for its description.
    assert(await recordsForText(declaring.ownerToken, 'We build quiet tools for loud workshops.') >= 1,
        'the by-hash lookup does not find a record that was stored');
    const description = `Refused at the address, ${Date.now().toString(36)}.`;
    const body = await mcpRpc(declaring.session, 'tools/call', {
        name: 'aimeat_company_create',
        arguments: { name: `Taken Oy ${Date.now().toString(36).slice(-5)}`, slug, description, ai_provenance: { level: 'ai-generated', model: 'e2e/test-model' } },
    }, nextId());
    assert(body.result?.isError === true, `expected a refusal, got ${JSON.stringify(body).slice(0, 300)}`);
    assert(/SLUG_TAKEN/.test(toolError(body)), `expected SLUG_TAKEN, got: ${toolError(body)}`);
    const left = await recordsForText(declaring.ownerToken, description);
    assert(left === 0, `the refused create left ${left} provenance record(s) for its description`);
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
