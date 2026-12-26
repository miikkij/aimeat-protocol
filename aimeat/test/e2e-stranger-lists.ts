/**
 * @file test/e2e-stranger-lists.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description No list, search or summary shows a stranger another account's closed things. Alice makes one
 *   of every kind of the stranger suites, and then every operation of openapi.yaml that names nothing, and
 *   every MCP tool, is called as it is by people she does not know. The questions come from the contract and
 *   from the tool list, so a route or a tool added later is called too.
 *
 *   What an answer may not hold: the word that stands in the text of her things, her account's name, her
 *   agent's name, or the id of a thing. A search is asked for her word and for a word nobody wrote, and the
 *   two answers are the same: an answer that only repeats the question then counts as nothing.
 *
 *   THE CONTROL. Alice calls the same operations, and finds her word in many of them. Without that, a suite
 *   whose things were never in a list would pass.
 *
 *   The routes under /v1/admin/ are called with every method and refused before anything else is said.
 *   PORTS (scripts/lib/e2e-ports.ts locks them for this suite; test/helpers/stranger/kinds-network-2.ts binds them): the
 *   connection provider on 28388 and suitePort(32600, BASE).
 * @structure setup · admin · lists · searches · writes · tools
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-stranger-lists
 *   STRANGER_KINDS=board,skill keeps to those kinds while developing. STRANGER_BLAME=1 names the kind whose making put
 *   alice in a list, when a list shows her.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { callTool } from './helpers/mcp-session.js';
import { strangerKinds } from './helpers/stranger/all.js';
import { setAgentsHidden } from './helpers/stranger/kinds-core-agent.js';
import { openWorld } from './helpers/stranger/world.js';
import { contract, masked, operationsUnder, sampleOf, type Operation } from './helpers/stranger-pairs.js';

/** What names alice's account in a list on purpose, and why. An entry that shows her no more fails the test. */
const DESIGNED: Array<{ what: RegExp; why: string }> = [];

/** The routes under /v1/admin/ that do not ask for an operator's session, what they answer a stranger, and why. */
const ADMIN_BY_OTHER_MEANS: Record<string, { status: number; why: string }> = {
    'POST /v1/admin/setup/auth': { status: 401, why: 'The first setup of a node: its admin password, before there is an operator.' },
    'POST /v1/admin/setup/register': { status: 401, why: 'The same password makes the first operator.' },
    'POST /v1/admin/setup/token': { status: 401, why: 'The same password gives the operator a token.' },
    'POST /v1/admin/seed-examples': { status: 401, why: 'The node calls it at start with the admin password.' },
    'POST /v1/admin/site/sync': { status: 404, why: 'Registered only on a node with the site load balancer, which this one is not.' },
};

/** Calls that end the caller's own account or session, so the calls after them would prove nothing. */
const ENDS_THE_CALLER = new Set(['DELETE /v1/ghii', 'DELETE /v1/auth/sessions', 'POST /v1/auth/revoke']);

/** Tool actions that keep the words they are asked with as something of the caller's own, so a later search finds them. */
const KEEPS_THE_WORDS = /^aimeat_reuse (want|watch)$/;

/** A field that takes free text to look for. */
const SEARCHES = /^(q|query|search|text|term|keywords?)$/;

const AT_ONCE = 8;
/** Runs `work` for each item, a few at a time, and keeps the order of the answers. */
async function each<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        while (next < items.length) { const i = next++; out[i] = await work(items[i]!); }
    }));
    return out;
}

/** One request and what it said. An event stream never ends, so it is read for as long as its first events take. */
async function said(method: string, path: string, token: string | undefined, body?: unknown): Promise<{ status: number; text: string }> {
    for (let attempt = 0; ; attempt++) {
        const stop = new AbortController();
        const res = await fetch(`${BASE}${path}`, {
            method, redirect: 'manual', signal: stop.signal,
            headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        let text = '';
        if ((res.headers.get('content-type') ?? '').includes('event-stream')) {
            const timer = setTimeout(() => stop.abort(), 1500);
            const decoder = new TextDecoder();
            try { for await (const part of res.body!) text += decoder.decode(part as Uint8Array, { stream: true }); } catch (e) { if (!stop.signal.aborted) throw e; }
            clearTimeout(timer);
        } else text = await res.text();
        if (res.status === 429 && attempt < 8 && !(Number(/per (\d+)s\./.exec(text)?.[1] ?? 0) > 60)) { await new Promise((r) => setTimeout(r, 1200)); continue; }
        return { status: res.status, text: `${res.headers.get('location') ?? ''} ${text}` };
    }
}

console.log('\n=== What the lists show a stranger ===\n');

const w = await openWorld('sl');
const eve = await registerOwner(BASE, `sle${w.S}`);
// An installed extension is in the node's public list with its owner, so no workspace gets one here.
w.memo.set('extension', 'none');
const only = process.env.STRANGER_KINDS?.split(',');
const kinds = Object.values(strangerKinds).flat().filter((k) => !k.inPublic && (!only || only.includes(k.name)));
/** What may stand in no answer, and what it is. */
const marks = new Map<string, string>([[w.word, 'the text of a closed thing'], [w.alice.name, 'her account'], [w.aliceAgent.name, 'her agent']]);
const reads = new Map<string, string>();

/** What an answer shows of alice, or null. */
const shows = (text: string): string | null => {
    for (const [mark, what] of marks) {
        const at = text.indexOf(mark);
        if (at >= 0) return `${what}: …${text.slice(Math.max(0, at - 90), at + mark.length + 60).replace(/\s+/g, ' ')}…`;
    }
    return null;
};
const plain = operationsUnder(contract(), (p) => !p.includes('{') && !p.startsWith('/v1/admin/'));
const gets = plain.filter((o) => o.method === 'GET');
const blamed = new Set<string>();
/** Prints the lists that show alice since this kind was made. For developing (STRANGER_BLAME=1): it asks every list once for each kind. */
async function blame(kind: string): Promise<void> {
    const answers = await each(gets, (o) => said('GET', o.path, w.bob.token));
    const now = answers.flatMap((a, i) => { const s = shows(a.text); return s && !blamed.has(gets[i]!.path) ? [`${gets[i]!.path}  ${s.slice(0, 260)}`] : []; });
    for (const line of now) { blamed.add(line.split('  ')[0]!); console.log(`    BLAME ${kind}: ${line}`); }
}

await test(`Alice makes one closed thing of each of ${kinds.length} kinds`, async () => {
    const failed: string[] = [];
    for (const k of kinds) {
        let ids;
        try { ids = await k.make(w); } catch (e) { failed.push(`${k.name}: ${(e as Error).message.slice(0, 200)}`); continue; }
        // Some kinds switch content labels on, and a label lets less be seen: the lists are asked as on a node without them.
        await w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'classification.mode', value: 'off' }] }, 'PUT');
        if (process.env.STRANGER_BLAME) await blame(k.name);
        reads.set(k.name, k.read(w, ids.real));
        // A short id (a row number, a version) stands in answers that have nothing to do with it.
        if (ids.real.length >= 8 && !marks.has(ids.real)) marks.set(ids.real, k.name);
    }
    assert(failed.length === 0, `not made:\n      ${failed.join('\n      ')}`);
    // An agent is in the public lists until its owner takes it out of them, and some kinds make one more.
    for (const agent of (await w.get('/v1/agents', w.alice.token)).body.data.agents) {
        await w.post(`/v1/agents/${encodeURIComponent(agent.gaii)}/tags`, w.alice.token, { tags: ['unlisted'] }, 'PATCH');
    }
    await setAgentsHidden(w, true);
});
const aliceReads = async () => {
    const out = new Map<string, string>();
    for (const [name, path] of reads) { const r = await w.get(path, w.alice.token); out.set(name, `${r.status} ${masked(r.text, [])}`); }
    return out;
};

const designedSeen = new Set<RegExp>();
/** Fails on the lines DESIGNED does not name. */
function judge(lines: Array<{ what: string; line: string }>): void {
    const open = lines.filter(({ what }) => {
        const by = DESIGNED.find((d) => d.what.test(what));
        if (by) designedSeen.add(by.what);
        return !by;
    });
    assert(open.length === 0, `${open.length} answers show alice:${open.map((o) => `\n      ${o.what}\n        ${o.line}`).join('')}`);
}

const strangers = [['person', w.bob.token], ['agent', w.carolAgent.token], ['signed out', undefined]] as const;
const named = (o: Operation) => `${o.method} ${o.path}`;

await test('Every route under /v1/admin/ refuses a stranger before it says anything else', async () => {
    const ops = operationsUnder(contract(), (p) => p.startsWith('/v1/admin/'));
    const wrong: string[] = [];
    for (const [who, token] of strangers) {
        const answers = await each(ops, (o) => said(o.method, o.path.replace(/\{\w+\}/g, 'x'), token, o.body));
        answers.forEach((a, i) => { if (a.status !== (ADMIN_BY_OTHER_MEANS[named(ops[i]!)]?.status ?? (token ? 403 : 401))) wrong.push(`${who}: ${named(ops[i]!)} answered ${a.status} ${a.text.slice(0, 160)}`); });
    }
    const plain = await said('GET', '/v1/admin/stats', w.bob.token, undefined);
    assert(plain.status === 403, `a person who is not the operator reads the statistics: ${plain.status}`);
    console.log(`    ${ops.length} operations by three strangers`);
    assert(wrong.length === 0, `${wrong.length} are not refused:\n      ${wrong.join('\n      ')}`);
});

await test('No list shows a stranger anything of alice\'s, and alice finds her things there', async () => {
    const lines: Array<{ what: string; line: string }> = [];
    for (const [who, token] of strangers) {
        const answers = await each(gets, (o) => said('GET', o.path, token));
        answers.forEach((a, i) => { const s = shows(a.text); if (s) lines.push({ what: `${who}: ${named(gets[i]!)}`, line: s }); });
    }
    const hers = await each(gets, (o) => said('GET', o.path, w.alice.token));
    const holding = gets.filter((_o, i) => hers[i]!.text.includes(w.word));
    console.log(`    ${gets.length} lists by three strangers; alice's word stands in ${holding.length} of them for alice`);
    assert(only !== undefined || holding.length >= 20, `alice's things are in ${holding.length} lists only, so a stranger who sees none proves little`);
    judge(lines);
});

await test('A search for alice\'s word answers a stranger as a search for a word nobody wrote', async () => {
    const other = [...w.word].reverse().join('');
    const searches = gets.flatMap((o) => o.query.filter((q) => SEARCHES.test(q)).map((q) => ({ o, q })));
    const ask = async (token: string | undefined, { o, q }: { o: Operation; q: string }) => {
        const [real, made] = await Promise.all([w.word, other].map((word) => said('GET', `${o.path}?${new URLSearchParams({ [q]: word })}`, token)));
        return [`${real!.status} ${masked(real!.text, [w.word, other])}`, `${made!.status} ${masked(made!.text, [w.word, other])}`];
    };
    const lines: Array<{ what: string; line: string }> = [];
    for (const [who, token] of strangers) {
        const answers = await each(searches, (s) => ask(token, s));
        answers.forEach(([real, made], i) => {
            if (real !== made) lines.push({ what: `${who}: ${named(searches[i]!.o)}?${searches[i]!.q}=`, line: `real ${real!.slice(0, 300)}\n        made ${made!.slice(0, 300)}` });
        });
    }
    const hers = (await each(searches, (s) => ask(w.alice.token, s))).filter(([real, made]) => real !== made).length;
    console.log(`    ${searches.length} searches by three strangers; ${hers} find something for alice`);
    assert(only !== undefined || hers >= 5, `only ${hers} searches find alice's things for alice`);
    judge(lines);
});

// Read when alice has asked the lists herself: the node notes on her account what she opens.
const before = await aliceReads();
await test('No write that names nothing shows a stranger anything of alice\'s', async () => {
    // A write may keep the words, so they are not the ones a later search asks for.
    const known = Object.fromEntries(['q', 'query', 'search', 'text', 'term'].map((k) => [k, 'kept by a write']));
    const writes = operationsUnder(contract(), (p) => !p.includes('{') && !p.startsWith('/v1/admin/'), known).filter((o) => o.method !== 'GET' && !ENDS_THE_CALLER.has(named(o)));
    const lines: Array<{ what: string; line: string }> = [];
    for (const [who, token] of [['person', eve.token], ['agent', w.carolAgent.token], ['signed out', undefined]] as const) {
        const answers = await each(writes, (o) => said(o.method, o.path, token, o.body));
        answers.forEach((a, i) => { const s = shows(a.text); if (s) lines.push({ what: `${who}: ${named(writes[i]!)}`, line: s }); });
        if (token) assert((await json('/v1/memory', { headers: { Authorization: `Bearer ${token}` } })).status === 200, `one of the writes ended the ${who}'s own session: find it and add it to ENDS_THE_CALLER`);
    }
    console.log(`    ${writes.length} writes by three strangers`);
    judge(lines);
});

await test('No tool shows a stranger\'s agent anything of alice\'s', async () => {
    const other = [...w.word].reverse().join('');
    const calls = w.tools.flatMap((t) => (t.inputSchema.properties?.action?.enum ?? [undefined]).map((action: string | undefined) => ({ t, action })));
    const lines: Array<{ what: string; line: string }> = [];
    let searched = 0;
    await each(calls, async ({ t, action }) => {
        const field = KEEPS_THE_WORDS.test(`${t.name} ${action}`) ? undefined : Object.keys(t.inputSchema.properties ?? {}).find((n) => SEARCHES.test(n));
        const what = `agent over MCP: ${t.name}${action ? ` ${action}` : ''}`;
        const answers: string[] = [];
        for (const word of field ? [w.word, other] : [undefined]) {
            const given = { ...(action ? { action } : {}), ...(word ? { [field!]: word } : {}) };
            const r = await callTool(w.carolMcp, t.name, { ...(sampleOf(t.inputSchema, t.inputSchema, given) as Record<string, unknown>), ...given });
            answers.push(masked(`${r.isError ? 'refused' : 'answered'} ${r.text}`, word ? [w.word, other] : []));
        }
        const s = answers.map(shows).find(Boolean);
        if (s) lines.push({ what, line: s });
        else if (answers.length === 2) {
            searched++;
            if (answers[0] !== answers[1]) lines.push({ what: `${what} ${field}=`, line: `real ${answers[0]!.slice(0, 300)}\n        made ${answers[1]!.slice(0, 300)}` });
        }
    });
    console.log(`    ${calls.length} calls, ${searched} of them searches`);
    judge(lines);
});

await test('Alice\'s things are as they were', async () => {
    const after = await aliceReads();
    const from = (a: string, b: string) => Math.max(0, [...a].findIndex((c, i) => c !== b[i]) - 60);
    const changed = [...before].filter(([name, was]) => after.get(name) !== was).map(([name, was]) => {
        const at = from(was, after.get(name)!);
        return `${name}\n        before: ${was.slice(at, at + 300)}\n        after:  ${after.get(name)!.slice(at, at + 300)}`;
    });
    assert(changed.length === 0, `a stranger changed:\n      ${changed.join('\n      ')}`);
});

await test('Every entry of DESIGNED still names an answer', () => {
    const stale = DESIGNED.filter((d) => !designedSeen.has(d.what));
    assert(stale.length === 0, `nothing shows alice any more for ${stale.map((d) => d.what).join(', ')}: take the entry away`);
});

finish();
