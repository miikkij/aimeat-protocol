/**
 * @file test/e2e-data-map.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map end to end: an app with none says so, an app with one serves it, and
 *   the contradiction that pays for the whole feature is found.
 *
 *   THE FIRST TEST IS THE ONE THAT MATTERS. A previous version of this feature DERIVED a map from an
 *   app's permission words whenever the app said nothing, and the guess then sat exactly where the
 *   answer belonged and read like one. "An app that declares nothing has NO map" is asserted here so
 *   that guessing cannot come back without turning this suite red.
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=data-map
 * @version-history
 *   2026-12-26 — The four answers for a person: the consent question, the map read, the list of connected apps and aimeat_datamap_get say the same; an app with no map says so; the list is the caller's own, an agent without the permission gets 403.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-16 — A comment says the MCP refusal now carries its code; no assertion changed (portion 17 remark 8).
 *   2026-12-15 — leaves, held, elsewhere or machinery sent as anything but a list is refused naming its
 *     row, on REST and over MCP, and the stored map reads back unchanged (ninth walk, 15.12).
 *   2026-12-15 — Rule 2b: the contradicted map reads back with its finding on the owner's GET.
 *   2026-10-28 — A personal row says its regulated data in `domains`: without it the map has DATAMAP_PERSONAL_NO_DOMAIN, a stated domain clears it and is stored on the row, and an id the node does not know is DATAMAP_ROW_BAD_DOMAIN and still writes.
 *   2026-10-18 — An app that asks for organism:invite and does not say in its map that it invites people gets DATAMAP_INVITES_UNSTATED; the machinery word or the `invites` statement clears it, and a tie keeps the statement. An agent holding organism:invite is listed with `invites_people: true` on GET /v1/agents and aimeat_agents_list (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   2026-10-16 —The map of an app that is not public (unlisted, behind an access code, listed to the community, hidden by an operator) goes only to whoever may see the app; another owner, another owner's agent over MCP and a caller with no token get a 404 (QA audit list review).
 *   v2.2.0 — 2026-09-26 — A6-10 on the MCP door: aimeat_app_get gives another owner's agent the
 *     manifest without `dataMap.gap`. Failed on the code before the fix: the gap was there.
 *   v2.1.0 — 2026-09-24 — A6-10: another owner and a caller with no token read the stamp without
 *     its `gap`; the owner still reads it.
 *   v2.0.0 — 2026-08-25 — Rewritten for aimeat.datamap/2.
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { askApp } from './helpers/app-grant.js';
import { sameJson } from './helpers/same-json.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}
const auth = (tok: string) => ({ Authorization: `Bearer ${tok}` });

interface Owner { name: string; token: string }

async function registerOwner(label: string): Promise<Owner> {
    const name = `${label}${Date.now()}${Math.floor(performance.now())}`.toLowerCase().slice(0, 28);
    const reg = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: name, display_name: 'Data map', password: 'Provenance1234' }),
    });
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'Provenance1234');
    assert(tok.status === 200 && tok.body?.data?.token, `auth/token ${tok.status}`);
    return { name, token: tok.body.data.token as string };
}

const APP_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta name="aimeat-scopes" content="memory:read memory:write">
<title>Map probe</title></head><body><h1>Map probe</h1></body></html>`;

/** An app that asks for organism:invite: it may invite people into organisms. */
const INVITING_HTML = APP_HTML.replace('content="memory:read memory:write"', 'content="memory:read memory:write organism:invite"');

/** A complete map for a group app whose rows really do land where the group can read them. */
const GOOD_MAP = {
    spec: 'aimeat.datamap/2',
    what: 'A shared book for a small team.',
    usedFor: 'Keeping everyone looking at the same list.',
    form: 'group',
    arrangement: 'One workspace inside the team organism.',
    machinery: [],
    leaves: [],
    held: [{
        what: 'book.entries', holds: 'the entries', kind: 'register', usedFor: 'to-share-with-others',
        where: 'organism-workspace', whereExactly: 'org/ws-test/book', owner: 'organism',
        readers: 'organism-members', writers: ['person-in-the-ui'], shape: 'collection-under-one-key',
        keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'no',
        why: 'The book belongs to the team, not to whoever typed the entry.',
    }],
    elsewhere: [],
};

/** The same app, arranged the way the original defect was arranged. */
const CONTRADICTED_MAP = {
    ...GOOD_MAP,
    held: [{ ...GOOD_MAP.held[0], where: 'owner-memory-private', owner: 'person', readers: 'owner-only' }],
};

/** An agent of this owner, and its token. aimeat_app_get asks no scope word, so memory:read does. */
async function agentOf(o: Owner, scopes: string[] = ['memory:read']): Promise<string> {
    const reg = await json('/v1/agents', {
        method: 'POST', headers: auth(o.token),
        body: JSON.stringify({ name: `dmapag${Date.now() % 100000}${Math.floor(Math.random() * 900 + 100)}`, owner: o.name, scopes }),
    });
    assert(reg.status === 201, `agent registration ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(reg.body.data.private_key, gaii + ts) }),
    });
    assert(tok.status === 200, `agent token ${tok.status}`);
    return tok.body.data.token as string;
}

function parseSSE(text: string): any[] {
    const out: any[] = [];
    const NL = String.fromCharCode(10);
    for (const evt of text.split(NL + NL)) {
        let data = '';
        for (const line of evt.trim().split(NL)) if (line.startsWith('data: ')) data += line.slice(6);
        if (data) { try { out.push(JSON.parse(data)); } catch { /* not a JSON frame */ } }
    }
    return out;
}

/** One MCP tool call on a fresh session. */
async function mcpCall(token: string, name: string, args: Record<string, unknown>): Promise<{ raw: string; parsed: any; isError: boolean }> {
    let sessionId = '';
    let id = 1;
    const rpc = async (method: string, params: Record<string, unknown>): Promise<any> => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
                ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }),
        });
        const sid = res.headers.get('mcp-session-id');
        if (sid) sessionId = sid;
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('text/event-stream')) return parseSSE(await res.text())[0] ?? {};
        return await res.json();
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Data map E2E', version: '1.0.0' } });
    const out = await rpc('tools/call', { name, arguments: args });
    const raw = out?.result?.content?.[0]?.text ?? '';
    let parsed: any = null;
    try { parsed = JSON.parse(raw); } catch { /* a refusal is prose */ }
    return { raw, parsed, isError: !!out?.result?.isError };
}

async function publish(o: Owner, filename: string, htmlText: string = APP_HTML): Promise<void> {
    const r = await json('/v1/apps', {
        method: 'POST', headers: auth(o.token),
        body: JSON.stringify({
            filename, content: Buffer.from(htmlText).toString('base64'),
            mime_type: 'text/html', name: 'Map probe', description: 'E2E',
        }),
    });
    assert(r.status === 201, `publish ${filename}: ${r.status} ${JSON.stringify(r.body?.error)}`);
}

(async () => {
    const o = await registerOwner('dmap');
    const other = await registerOwner('dmap2');

    await test('an app that declares nothing has NO map, and the node does not invent one', async () => {
        await publish(o, 'probe-none.html');
        const r = await json(`/v1/datamap/apps/${o.name}/probe-none.html`, { headers: auth(o.token) });
        assert(r.status === 200, `read ${r.status}`);
        // The whole point. A guessed row here is the defect this suite exists to keep out.
        assert(r.body.data.data_map === null,
            `an app that said nothing must have no map, got ${JSON.stringify(r.body.data.data_map)}`);
        assert(r.body.data.stamp.missing === true, 'the stamp says the map is missing');
        assert(r.body.data.stamp.gap?.code === 'DATAMAP_MISSING',
            `the finding names it: ${JSON.stringify(r.body.data.stamp.gap)}`);
    });

    await test('publishing never fails because a map is missing', async () => {
        // Same app again: the check warns and stamps, and the publish goes through.
        await publish(o, 'probe-none.html');
    });

    await test('a written map is served back whole', async () => {
        await publish(o, 'probe-good.html');
        const w = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify(GOOD_MAP),
        });
        assert(w.status === 200, `write ${w.status}: ${JSON.stringify(w.body?.error)}`);

        const r = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, { headers: auth(o.token) });
        const m = r.body.data.data_map;
        assert(m?.what === GOOD_MAP.what, 'the paragraph comes back');
        assert(m?.usedFor === GOOD_MAP.usedFor, 'what it is used for comes back');
        assert(m?.held?.[0]?.why === GOOD_MAP.held[0].why, 'the why comes back');
        assert(r.body.data.stamp.missing === false, 'the stamp no longer says missing');
        assert((r.body.data.findings ?? []).length === 0,
            `a complete map has nothing missing: ${JSON.stringify(r.body.data.findings)}`);
    });

    await test('a personal row says which regulated data it is, and saying it clears the finding', async () => {
        // TaskGrid on orgnode.example kept colleagues' competence ratings and nothing on the node
        // could tell that this was employment data: the row had no place to say it.
        await publish(o, 'probe-domain.html');
        const personal = { ...GOOD_MAP.held[0], what: 'team.people', holds: 'names and skills', personalData: 'yes' };
        const unsaid = await json(`/v1/datamap/apps/${o.name}/probe-domain.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ ...GOOD_MAP, held: [personal] }),
        });
        assert(unsaid.status === 200, `write ${unsaid.status}: ${JSON.stringify(unsaid.body?.error)}`);
        const codes = (unsaid.body.data.findings ?? []).map((f: { code: string }) => f.code);
        assert(codes.includes('DATAMAP_PERSONAL_NO_DOMAIN'), `a personal row with no domain is a finding: ${JSON.stringify(codes)}`);

        const said = await json(`/v1/datamap/apps/${o.name}/probe-domain.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ ...GOOD_MAP, held: [{ ...personal, domains: ['employment'] }] }),
        });
        assert(said.status === 200, `write ${said.status}`);
        assert((said.body.data.findings ?? []).length === 0, `a stated domain clears it: ${JSON.stringify(said.body.data.findings)}`);
        const back = await json(`/v1/datamap/apps/${o.name}/probe-domain.html`, { headers: auth(o.token) });
        assert(JSON.stringify(back.body.data.data_map?.held?.[0]?.domains) === '["employment"]', 'the domain is stored on the row');
    });

    await test('a domain the node does not know is a finding, never a refusal', async () => {
        const personal = { ...GOOD_MAP.held[0], what: 'team.people', holds: 'names', personalData: 'yes', domains: ['hr'] };
        const w = await json(`/v1/datamap/apps/${o.name}/probe-domain.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ ...GOOD_MAP, held: [personal] }),
        });
        assert(w.status === 200, `an unknown domain still writes: ${w.status}`);
        const found = (w.body.data.findings ?? []).find((f: { code: string }) => f.code === 'DATAMAP_ROW_BAD_DOMAIN');
        assert(!!found && found.message.includes('hr'), `the finding names the unknown id: ${JSON.stringify(w.body.data.findings)}`);
    });

    await test('the example object the tool itself shows is one the node accepts, with the spec the service takes', async () => {
        // Both MCP doors spelled the spec by hand as /1 while the service took only /2, so the tool
        // told every builder to send what it would refuse. The example is parsed out of the text a
        // builder reads and written for real, so it cannot go false in silence again.
        const { DATA_MAP_PARAM } = await import('../src/tool-catalog/definitions/data-map.js');
        const start = DATA_MAP_PARAM.indexOf('{ "spec"');
        const end = DATA_MAP_PARAM.indexOf('"elsewhere": [] }') + '"elsewhere": [] }'.length;
        assert(start > 0 && end > start, 'the parameter text carries an example object');
        const example = JSON.parse(DATA_MAP_PARAM.slice(start, end));
        await publish(o, 'probe-example.html');
        const w = await json(`/v1/datamap/apps/${o.name}/probe-example.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify(example),
        });
        assert(w.status === 200, `the tool's own example is refused: ${w.status} ${JSON.stringify(w.body?.error)}`);
        const r = await json(`/v1/datamap/apps/${o.name}/probe-example.html`, { headers: auth(o.token) });
        assert(r.body.data.data_map?.held?.[0]?.what === 'habits.v1', 'and it is stored as written');
    });

    await test('the stamp lands on the app manifest at the next publish', async () => {
        await publish(o, 'probe-good.html');
        // The catalogue listing is where a stamp is actually read from, so assert it there.
        const r = await json(`/v1/apps?owner=${o.name}&limit=50`, { headers: auth(o.token) });
        const app = (r.body?.data?.apps ?? []).find((a: { filename: string }) => a.filename === 'probe-good.html');
        const stamp = app?.data_map ?? app?.manifest?.dataMap;
        assert(stamp && stamp.missing === false, `the manifest carries the summary: ${JSON.stringify(stamp)}`);
    });

    await test('a group app whose rows all sit in one person memory is a finding', async () => {
        await publish(o, 'probe-bad.html');
        const w = await json(`/v1/datamap/apps/${o.name}/probe-bad.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify(CONTRADICTED_MAP),
        });
        assert(w.status === 200, `write ${w.status}`);
        const codes = (w.body.data.findings ?? []).map((f: { code: string }) => f.code);
        // This is CADENCE's original defect, and it is the reason the feature exists.
        assert(codes.includes('DATAMAP_FORM_CONTRADICTED'),
            `expected the contradiction, got ${JSON.stringify(codes)}`);
        const back = await json(`/v1/datamap/apps/${o.name}/probe-bad.html`, { headers: auth(o.token) });
        assert(back.status === 200 && (back.body.data.findings ?? []).some((f: { code: string }) => f.code === 'DATAMAP_FORM_CONTRADICTED'),
            `the owner reads the stored map with its finding: ${back.status} ${JSON.stringify(back.body.data?.findings ?? back.body.error)}`);
    });

    await test('a row with no why is named as unfinished', async () => {
        await publish(o, 'probe-nowhy.html');
        const noWhy = { ...GOOD_MAP, held: [{ ...GOOD_MAP.held[0], why: '' }] };
        const w = await json(`/v1/datamap/apps/${o.name}/probe-nowhy.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify(noWhy),
        });
        const codes = (w.body.data.findings ?? []).map((f: { code: string }) => f.code);
        assert(codes.includes('DATAMAP_ROW_NO_WHY'), `expected the unfinished row, got ${JSON.stringify(codes)}`);
    });

    await test('the map is public and the findings are not', async () => {
        const r = await json(`/v1/datamap/apps/${o.name}/probe-nowhy.html`, { headers: auth(other.token) });
        assert(r.status === 200, `a stranger can read the map: ${r.status}`);
        assert(r.body.data.data_map?.what === GOOD_MAP.what, 'the rows are the promise, so they are public');
        assert(r.body.data.findings === undefined,
            'what is still missing is the owner\'s own business, not a stranger\'s');
    });

    // A6-10. The stamp carries the publish check's finding as `gap`, and the read handed it to every
    // caller: another owner and a caller with no token both read `stamp.gap`. It is the owner's
    // unfinished business on the stamp exactly as it is in `findings`.
    await test('the finding on the stamp is the owner\'s too', async () => {
        const mine = await json(`/v1/datamap/apps/${o.name}/probe-none.html`, { headers: auth(o.token) });
        assert(mine.body.data.stamp.gap?.code === 'DATAMAP_MISSING',
            `the owner still reads it: ${JSON.stringify(mine.body.data.stamp)}`);
        const readers: Array<[string, RequestInit]> = [['another owner', { headers: auth(other.token) }], ['no token', {}]];
        for (const [who, opts] of readers) {
            const r = await json(`/v1/datamap/apps/${o.name}/probe-none.html`, opts);
            assert(r.status === 200, `${who} can read the map: ${r.status}`);
            assert(r.body.data.stamp.gap === undefined,
                `${who} must not read the finding: ${JSON.stringify(r.body.data.stamp.gap)}`);
            assert(r.body.data.stamp.missing === true, `${who} still reads the rest of the stamp`);
        }
    });

    // A6-10, the MCP door. aimeat_app_get reads any owner's app, and it handed the stamp over whole
    // inside the manifest: the finding the data map door strips went out beside it.
    await test('aimeat_app_get gives another owner\'s agent the manifest without the owner\'s findings', async () => {
        const mine = await mcpCall(await agentOf(o), 'aimeat_app_get', { owner: o.name, filename: 'probe-none.html' });
        assert(!mine.isError && mine.parsed, `the owner's agent reads the app: ${mine.raw}`);
        assert(mine.parsed.manifest?.dataMap?.gap?.code === 'DATAMAP_MISSING',
            `the owner's agent still reads the finding: ${JSON.stringify(mine.parsed.manifest?.dataMap)}`);
        const theirs = await mcpCall(await agentOf(other), 'aimeat_app_get', { owner: o.name, filename: 'probe-none.html' });
        assert(!theirs.isError && theirs.parsed, `another owner's agent reads the app: ${theirs.raw}`);
        const stamp = theirs.parsed.manifest?.dataMap;
        assert(stamp?.missing === true, `the rest of the stamp is public: ${JSON.stringify(stamp)}`);
        assert(stamp.gap === undefined, `another owner's agent must not read the finding: ${JSON.stringify(stamp.gap)}`);
        assert(theirs.parsed.manifest?.specCheck === undefined && theirs.parsed.manifest?.aiPosture?.gap === undefined,
            `nor the other notes that are the owner's own: ${JSON.stringify({ specCheck: theirs.parsed.manifest?.specCheck, gap: theirs.parsed.manifest?.aiPosture?.gap })}`);
    });

    await test('another owner cannot write this map', async () => {
        const w = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, {
            method: 'PUT', headers: auth(other.token), body: JSON.stringify(GOOD_MAP),
        });
        assert(w.status === 403, `cross-owner write must be refused, got ${w.status}`);
    });

    await test('a map without the spec is refused rather than half-stored', async () => {
        const w = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ what: 'no spec' }),
        });
        assert(w.status === 400, `expected 400, got ${w.status}`);
        // The refusal says what to send. Three cold builds in a row were told only that a spec was
        // missing (2026-09-19) and had to find the shape somewhere else.
        const msg = String(w.body.error?.message ?? '');
        assert(msg.includes('"spec": "aimeat.datamap/2"') && msg.includes('"held"'), `the refusal shows the whole object: ${msg.slice(0, 200)}`);
        assert(msg.includes('REPLACES') && msg.includes('build-app-atelier/data-map'), 'it says why the spec is required and where the fields are');
        // And the good map is still there, untouched.
        const r = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, { headers: auth(o.token) });
        assert(r.body.data.data_map?.what === GOOD_MAP.what, 'a refused write changes nothing');
    });

    // An AI sent `leaves` as one sentence and the map came back with leaves [] and no word (ninth walk,
    // 15.12.2026). Each of the four lists sent as anything but a list is refused with the row it holds.
    await test('a list sent as anything but a list is refused naming its row, on REST and over MCP, and the stored map stays', async () => {
        const sentence = 'Nothing is sent outside the server or to an AI.';
        const lists: Record<string, string> = { leaves: '"recallable"', held: '"holds"', elsewhere: '"controlledBy"', machinery: 'machinery words' };
        for (const [field, names] of Object.entries(lists)) {
            const w = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, {
                method: 'PUT', headers: auth(o.token), body: JSON.stringify({ ...GOOD_MAP, what: `changed by ${field}`, [field]: sentence }),
            });
            const msg = String(w.body.error?.message ?? '');
            assert(w.status === 400 && w.body.error?.code === 'INVALID_INPUT' && msg.includes(`"${field}" is a list`) && msg.includes(names), `${field} as text: ${w.status} ${msg.slice(0, 200)}`);
        }
        const viaMcp = await mcpCall(await agentOf(o, ['memory:read', 'memory:write']), 'aimeat_datamap_set', { app: `${o.name}/probe-good.html`, data_map: { ...GOOD_MAP, what: 'changed over MCP', leaves: sentence } });
        // The tool answers its refusal as `INVALID_INPUT: <the sentence>` since 2026-12-16; this reads the sentence.
        assert(viaMcp.isError && viaMcp.raw.includes('"leaves" is a list') && viaMcp.raw.includes('"to"') && viaMcp.raw.includes('"recallable"'), `MCP leaves as text: ${viaMcp.raw.slice(0, 200)}`);
        const r = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, { headers: auth(o.token) });
        assert(r.body.data.data_map?.what === GOOD_MAP.what && Array.isArray(r.body.data.data_map.leaves) && r.body.data.data_map.held.length === 1, `the stored map changed: ${JSON.stringify(r.body.data.data_map).slice(0, 200)}`);
    });

    // The map of an app that is not public went to anyone who asked, signed out included: the read
    // looked at no visibility. It goes now only to whoever may see the app, and everyone else gets
    // the 404 of an app that does not exist. `o` is the first owner on the fresh database, so `o` is
    // the operator here, and the cross-owner readers are `other` and `third`.
    const patchApp = async (owner: Owner, filename: string, body: Record<string, unknown>): Promise<void> => {
        const r = await json(`/v1/apps/${filename}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify(body) });
        assert(r.status === 200, `PATCH ${filename} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    };
    const readMap = (owner: string, filename: string, token?: string) =>
        json(`/v1/datamap/apps/${owner}/${filename}`, token ? { headers: auth(token) } : {});
    const refused = (r: { status: number; body: any }, who: string): void => {
        assert(r.status === 404 && r.body?.error?.code === 'NOT_FOUND', `${who} must get the 404 of a missing app, got ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    };

    await test('the map of an unlisted app goes to its owner and to nobody else, on REST and over MCP', async () => {
        await publish(o, 'probe-unlisted.html');
        const w = await json(`/v1/datamap/apps/${o.name}/probe-unlisted.html`, { method: 'PUT', headers: auth(o.token), body: JSON.stringify(GOOD_MAP) });
        assert(w.status === 200, `write ${w.status}`);
        await patchApp(o, 'probe-unlisted.html', { listing: 'unlisted' });

        const mine = await readMap(o.name, 'probe-unlisted.html', o.token);
        assert(mine.status === 200 && mine.body.data.data_map?.what === GOOD_MAP.what, `the owner reads it: ${mine.status}`);
        refused(await readMap(o.name, 'probe-unlisted.html', other.token), 'another owner');
        refused(await readMap(o.name, 'probe-unlisted.html'), 'a caller with no token');

        const ownAgent = await mcpCall(await agentOf(o), 'aimeat_datamap_get', { app: `${o.name}/probe-unlisted.html` });
        assert(!ownAgent.isError && ownAgent.parsed?.data_map?.what === GOOD_MAP.what, `the owner's agent reads it: ${ownAgent.raw.slice(0, 200)}`);
        const theirAgent = await mcpCall(await agentOf(other), 'aimeat_datamap_get', { app: `${o.name}/probe-unlisted.html` });
        assert(theirAgent.isError && !theirAgent.raw.includes(GOOD_MAP.what), `another owner's agent is refused: ${theirAgent.raw.slice(0, 200)}`);
    });

    await test('the map of an app behind an access code goes to its owner and to nobody else', async () => {
        await publish(o, 'probe-coded.html');
        await patchApp(o, 'probe-coded.html', { access_code: 'Sesame-2026-code' });
        const mine = await readMap(o.name, 'probe-coded.html', o.token);
        assert(mine.status === 200, `the owner reads it: ${mine.status}`);
        refused(await readMap(o.name, 'probe-coded.html', other.token), 'another owner');
        refused(await readMap(o.name, 'probe-coded.html'), 'a caller with no token');
    });

    await test('the map of an app listed to the community goes to the node\'s signed-in members, not to a caller with no token', async () => {
        await publish(o, 'probe-community.html');
        await patchApp(o, 'probe-community.html', { listing: 'community' });
        const member = await readMap(o.name, 'probe-community.html', other.token);
        assert(member.status === 200, `another member of this node reads it: ${member.status}`);
        assert(member.body.data.findings === undefined, 'without the owner\'s findings');
        refused(await readMap(o.name, 'probe-community.html'), 'a caller with no token');
    });

    await test('the map of an app an operator hid goes to its owner and the operator, not to another owner', async () => {
        const third = await registerOwner('dmap3');
        await publish(other, 'probe-hidden.html');
        const hide = await json(`/v1/admin/apps/${other.name}/probe-hidden.html/moderate`, {
            method: 'POST', headers: auth(o.token), body: JSON.stringify({ hidden: true, reason: 'E2E' }),
        });
        assert(hide.status === 200, `the operator hides the app: ${hide.status} ${JSON.stringify(hide.body?.error)}`);
        const owner = await readMap(other.name, 'probe-hidden.html', other.token);
        assert(owner.status === 200, `the owner still reads it: ${owner.status}`);
        const operator = await readMap(other.name, 'probe-hidden.html', o.token);
        assert(operator.status === 200, `the operator reads it: ${operator.status}`);
        refused(await readMap(other.name, 'probe-hidden.html', third.token), 'another owner');
        refused(await readMap(other.name, 'probe-hidden.html'), 'a caller with no token');
    });

    // An app that may invite people says so in its map (Jouni, 2026-10-18): organism:invite lets it
    // invite people into organisms, and an invitation can create a new account. Allowed, and visible.
    await test('an app that asks for organism:invite and does not say it invites people gets a finding, at publish and on the map', async () => {
        await publish(o, 'probe-invites.html', INVITING_HTML);
        const r = await json(`/v1/datamap/apps/${o.name}/probe-invites.html`, { headers: auth(o.token) });
        const codes = (r.body.data.findings ?? []).map((f: { code: string }) => f.code);
        assert(codes.includes('DATAMAP_MISSING') && codes.includes('DATAMAP_INVITES_UNSTATED'),
            `an app with no map and the scope gets both findings: ${JSON.stringify(codes)}`);
        const w = await json(`/v1/datamap/apps/${o.name}/probe-invites.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify(GOOD_MAP),
        });
        assert(w.status === 200, `write ${w.status}`);
        const after = (w.body.data.findings ?? []).map((f: { code: string }) => f.code);
        assert(after.length === 1 && after[0] === 'DATAMAP_INVITES_UNSTATED',
            `a complete map that does not say it invites people has exactly that finding: ${JSON.stringify(after)}`);
        assert(w.body.data.stamp?.gap?.code === 'DATAMAP_INVITES_UNSTATED', `and the stamp carries it: ${JSON.stringify(w.body.data.stamp)}`);
    });

    await test('the app that says it invites people, and how, has no finding, and the statement is served back whole', async () => {
        const stated = { ...GOOD_MAP, invites: { does: ['sends-email-invitations', 'creates-accounts'], into: 'the team organism the person picks' } };
        const w = await json(`/v1/datamap/apps/${o.name}/probe-invites.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify(stated),
        });
        assert(w.status === 200, `write ${w.status}`);
        assert((w.body.data.findings ?? []).length === 0, `nothing missing: ${JSON.stringify(w.body.data.findings)}`);
        const r = await json(`/v1/datamap/apps/${o.name}/probe-invites.html`);
        assert(r.status === 200, `a caller with no token reads the map: ${r.status}`);
        assert(sameJson(r.body.data.data_map?.invites, stated.invites),
            `the statement is public, as the rest of the map: ${JSON.stringify(r.body.data.data_map?.invites)}`);
        // The machinery word alone is a statement too.
        const word = await json(`/v1/datamap/apps/${o.name}/probe-invites.html`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ ...GOOD_MAP, machinery: ['invites-people'] }),
        });
        assert((word.body.data.findings ?? []).length === 0, `the machinery word is enough: ${JSON.stringify(word.body.data.findings)}`);
        // An app without the scope is asked nothing.
        const plain = await json(`/v1/datamap/apps/${o.name}/probe-good.html`, { headers: auth(o.token) });
        assert(!(plain.body.data.findings ?? []).some((f: { code: string }) => f.code === 'DATAMAP_INVITES_UNSTATED'),
            'an app that does not ask for organism:invite needs no statement');
    });

    await test('tying an agent to the app keeps the invites statement', async () => {
        const stated = { ...GOOD_MAP, invites: { does: ['mints-access-codes'], into: 'the team organism' } };
        await json(`/v1/datamap/apps/${o.name}/probe-invites.html`, { method: 'PUT', headers: auth(o.token), body: JSON.stringify(stated) });
        const agentName = `dmapinv${Date.now() % 100000}`;
        const reg = await json('/v1/agents', {
            method: 'POST', headers: auth(o.token), body: JSON.stringify({ name: agentName, owner: o.name, scopes: ['memory:read'] }),
        });
        assert(reg.status === 201, `agent ${reg.status}`);
        const tie = await json(`/v1/datamap/apps/${o.name}/probe-invites.html/agents/${agentName}`, {
            method: 'PUT', headers: auth(o.token), body: JSON.stringify({ made_for: true }),
        });
        assert(tie.status === 200, `tie ${tie.status}: ${JSON.stringify(tie.body?.error)}`);
        assert(tie.body.data.data_map?.invites?.does?.[0] === 'mints-access-codes', `the tie kept the statement: ${JSON.stringify(tie.body.data.data_map?.invites)}`);
        assert(!(tie.body.data.findings ?? []).some((f: { code: string }) => f.code === 'DATAMAP_INVITES_UNSTATED'), 'and has no invites finding');
    });

    // The agent side of the same ruling: an agent that holds organism:invite says so on its page and
    // card, derived from its scopes, so the statement cannot go out of date.
    await test('an agent that holds organism:invite is listed as one that invites people, on REST and over MCP; one without it is not', async () => {
        const mk = async (scopes: string[]): Promise<string> => {
            const name = `dmapag${Date.now() % 100000}${Math.floor(Math.random() * 900 + 100)}`;
            const reg = await json('/v1/agents', { method: 'POST', headers: auth(o.token), body: JSON.stringify({ name, owner: o.name, scopes }) });
            assert(reg.status === 201, `agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
            return name;
        };
        const inviter = await mk(['memory:read', 'organism:invite']);
        const reader = await mk(['memory:read']);
        const list = await json('/v1/agents', { headers: auth(o.token) });
        const row = (n: string) => (list.body?.data?.agents ?? []).find((a: { name: string }) => a.name === n);
        assert(row(inviter)?.invites_people === true, `the inviting agent: ${JSON.stringify(row(inviter)?.invites_people)}`);
        assert(row(reader)?.invites_people === false, `the reading agent: ${JSON.stringify(row(reader)?.invites_people)}`);
        const mcp = await mcpCall(await agentOf(o, ['memory:read', 'agent:read']), 'aimeat_agents_list', {});
        assert(!mcp.isError && mcp.parsed, `aimeat_agents_list answers: ${mcp.raw.slice(0, 200)}`);
        const mrow = (n: string) => (mcp.parsed.agents ?? []).find((a: { name: string }) => a.name === n);
        assert(mrow(inviter)?.invites_people === true && mrow(reader)?.invites_people === false,
            `the MCP list says the same: ${JSON.stringify([mrow(inviter)?.invites_people, mrow(reader)?.invites_people])}`);
    });

    await test('a proposed agent that would hold organism:invite says so in the answer the person reads before approving', async () => {
        const propose = (name: string, scopes: string[]) => json('/v1/agents/v2/agent-proposals', {
            method: 'POST', headers: auth(o.token),
            body: JSON.stringify({ name, purpose: 'Brings new members into the team organism.', scopes }),
        });
        const stem = `dmprop${Date.now() % 100000}`;
        const yes = await propose(`${stem}a`, ['memory:read', 'organism:invite']);
        assert(yes.status === 201, `propose ${yes.status}: ${JSON.stringify(yes.body?.error)}`);
        assert(String(yes.body.data.next_step).includes('invite people'), `the answer says it: ${yes.body.data.next_step}`);
        const no = await propose(`${stem}b`, ['memory:read']);
        assert(no.status === 201, `propose ${no.status}`);
        assert(!String(no.body.data.next_step).includes('invite people'), `and only then: ${no.body.data.next_step}`);
    });

    // The four answers a person reads before they connect an app (services/data-map/person-answer.ts):
    // the map read, the consent question, the list of connected apps and the MCP tool say one text.
    const ask = (app: string, scope: string) => askApp(BASE, { app, scope });
    const consentAnswer = (id: string, token?: string) =>
        json(`/v1/app-grants/request/${encodeURIComponent(id)}/data-answer?lang=en`, token ? { headers: auth(token) } : {});
    const STORED = 'In a workspace of a shared place on this server: “the entries”.';
    const SEEN = 'The members of the shared place: “the entries”.';

    await test('a person reads the same four answers at the consent question, on the map read, in their list of apps and over MCP', async () => {
        const app = `${o.name}/probe-good.html`;
        const { requestId: id, approve } = await ask(app, 'memory:read');
        const asked = await consentAnswer(id, other.token);
        const at = asked.body.data?.person_answer;
        assert(asked.status === 200 && at?.stated === true, `the consent answer: ${asked.status} ${JSON.stringify(asked.body).slice(0, 300)}`);
        assert(at.stored.lines[0] === STORED && at.seen_by.lines[0] === SEEN, `its sentences: ${JSON.stringify([at.stored, at.seen_by])}`);
        assert(at.when_you_stop.lines.length >= 2, `what ending does: ${JSON.stringify(at.when_you_stop)}`);

        const read = await json(`/v1/datamap/apps/${app}?lang=en`, { headers: auth(other.token) });
        assert(sameJson(read.body.data?.person_answer?.stored, at.stored) && sameJson(read.body.data?.person_answer?.seen_by, at.seen_by),
            `the map read says the same: ${JSON.stringify(read.body.data?.person_answer?.stored)}`);
        const viaMcp = await mcpCall(await agentOf(other), 'aimeat_datamap_get', { app });
        assert(!viaMcp.isError && viaMcp.parsed?.person_answer?.lang && viaMcp.parsed.person_answer.stored.lines[0].includes('the entries'),
            `the person's AI gets the answer: ${viaMcp.raw.slice(0, 300)}`);

        assert(!!(await approve(other.token)).access_token, 'the person allows it');

        const mine = await json('/v1/datamap/connected?lang=en', { headers: auth(other.token) });
        const listed = (mine.body.data?.apps ?? []).find((a: { app: string }) => a.app === app);
        assert(mine.status === 200 && listed?.answer?.stored.lines[0] === STORED, `the list has the app: ${JSON.stringify(mine.body).slice(0, 300)}`);
        const theirs = await json('/v1/datamap/connected?lang=en', { headers: auth(o.token) });
        assert(!(theirs.body.data?.apps ?? []).some((a: { grant_id: string }) => a.grant_id === listed.grant_id), 'another person\'s list does not have it');
        const agent = await json('/v1/datamap/connected', { headers: auth(await agentOf(other)) });
        assert(agent.status === 403, `an agent without the permission is refused: ${agent.status}`);
        assert((await json('/v1/datamap/connected')).status === 401, 'and a caller with no token');

        const end = await json(`/v1/app-grants/${listed.grant_id}`, { method: 'DELETE', headers: auth(other.token) });
        assert(end.status === 200, `end the permission: ${end.status}`);
        const after = await json('/v1/datamap/connected', { headers: auth(other.token) });
        assert(!(after.body.data?.apps ?? []).some((a: { app: string }) => a.app === app), 'an ended permission is not in the list');
    });

    await test('an app with no map says that its maker has not told, and nobody signed out reads a private app\'s answer', async () => {
        const none = (await consentAnswer((await ask(`${o.name}/probe-none.html`, 'memory:read ai:use')).requestId, other.token)).body.data?.person_answer;
        assert(none?.stated === false && none.stored.stated === false && none.stored.lines[0] === 'The maker has not told this.', `no map: ${JSON.stringify(none?.stored)}`);
        assert(none.leaves.facts.some((f: string) => f.includes('use AI')), `the permission is the node's own fact: ${JSON.stringify(none.leaves)}`);
        const closed = await consentAnswer((await ask(`${o.name}/probe-unlisted.html`, 'memory:read')).requestId);
        assert(closed.status === 200 && closed.body.data?.person_answer === null, `signed out, an unlisted app: ${JSON.stringify(closed.body.data)}`);
        const open = await consentAnswer((await ask(`${o.name}/probe-good.html`, 'memory:read')).requestId);
        assert(open.body.data?.person_answer?.stated === true, `signed out, a public app: ${JSON.stringify(open.body.data).slice(0, 200)}`);
        assert((await consentAnswer('no-such-request', other.token)).status === 404, 'an unknown request is a 404');
    });

    await test('an unknown app is a 404, not an empty map', async () => {
        const r = await json(`/v1/datamap/apps/${o.name}/does-not-exist.html`, { headers: auth(o.token) });
        assert(r.status === 404, `expected 404, got ${r.status}`);
    });

    finish();
})();
