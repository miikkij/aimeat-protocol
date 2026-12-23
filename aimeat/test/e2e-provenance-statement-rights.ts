/**
 * @file e2e-provenance-statement-rights.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for who may state how content was made, and who may read the statement.
 *
 *   A person in person states anything about their own content. Their app or agent states it with
 *   `provenance:write`, and attaches the record of its own AI call to what it writes with no extra
 *   word. A record of a human review does not go on other content through an id. A statement attached
 *   to a memory key is about what the key holds. The private records of an account are read with
 *   `memory:read` or `provenance:write`. The lookup by content hash says when it leaves some out, and
 *   nobody states a time that has not come. A copy of a public record keeps what the source says.
 *   Run on REST with an app grant and on MCP with the person's agent; every refusal is followed by a
 *   read that shows nothing changed.
 * @structure setup · writes that state · attach by id · attach to a key · private records · by hash ·
 *   the account's own list · copies
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=provenance-statement-rights
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38: F-716234f5ea, F-fd7518e417, F-b4d869dc8a,
 *     F-01b277922b, F-74c14f4119, F-f1f53f73bf, coherence C3).
 */
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { harness, assert, json, auth, appGrantToken, BASE } from './helpers/purpose-kit.js';
import { sameJson } from './helpers/same-json.js';

const h = harness('AI provenance: who states it, and who reads the statement');
const stamp = Date.now().toString(36);
const HUMAN = { level: 'original', human_involvement: 'full-human' };
const PAGE = (words: string) => `<!DOCTYPE html><html><head><title>Notes</title><meta name="aimeat-scopes" content="${words}"></head><body>notes</body></html>`;
const hashOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const alice = await registerOwner(BASE, `stalice${stamp}`);
const bob = await registerOwner(BASE, `stbob${stamp}`);
const app = await appGrantToken(alice, `notes${stamp}.html`, 'memory:read memory:write', PAGE('memory:read memory:write'));
const press = await appGrantToken(alice, `press${stamp}.html`, 'memory:read memory:write provenance:write', PAGE('memory:read memory:write provenance:write'));
const scorer = await appGrantToken(alice, `score${stamp}.html`, 'memory:write', PAGE('memory:write'));
const ledger = await appGrantToken(alice, `ledger${stamp}.html`, 'wallet:read', PAGE('wallet:read'));
const writer = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
const session = await openSession(BASE, writer.token, 'statement-rights');

const write = (token: string, key: string, value: unknown, over: Record<string, unknown> = {}) =>
    json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key, value, visibility: 'private', ...over }) });
const read = (token: string, key: string) => json(`/v1/memory/${key}`, { headers: auth(token) });
const declare = (token: string, body: Record<string, unknown>) =>
    json('/v1/provenance', { method: 'POST', headers: auth(token), body: JSON.stringify({ level: 'original', humanInvolvement: 'full-human', ...body }) });
/** The record the key carries now, as the person reads it. */
const recordOn = async (key: string): Promise<{ id?: string; level?: string }> => {
    const r = await read(alice.token, key);
    assert(r.status === 200, `read ${key}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const p = r.body.meta?.provenance;
    return { id: p?.id, level: p?.record?.level };
};

await h.test('An app without provenance:write states nothing about its write, and nothing is stored', async () => {
    const r = await write(app, 'st.claim', 'A model wrote this.', { ai_provenance: HUMAN });
    assert(r.status === 403, `status ${r.status}`);
    assert(r.body.error?.code === 'SCOPE_DENIED', `code ${r.body.error?.code}`);
    assert(String(r.body.error?.message).includes('provenance:write'), `the refusal names the word: ${r.body.error?.message}`);
    const none = await read(alice.token, 'st.claim');
    assert(none.status === 404, `nothing was stored: ${none.status}`);
});

await h.test('The same app writes as before when it states nothing, and nobody states anything for it', async () => {
    const r = await write(app, 'st.plain', 'Milk, bread.');
    assert(r.status === 201, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert((await recordOn('st.plain')).id === undefined, 'no record is put on it');
    assert((await read(alice.token, 'st.plain')).body.data.value === 'Milk, bread.', 'the text is stored');
});

await h.test('An app with the word states it, and the person states it with no word', async () => {
    const byApp = await write(press, 'st.press', 'Bob wrote this one.', { ai_provenance: HUMAN });
    assert(byApp.status === 201, `app ${byApp.status}: ${JSON.stringify(byApp.body?.error)}`);
    assert((await recordOn('st.press')).level === 'original', 'the app\'s statement is kept');
    const own = await write(alice.token, 'st.diary', 'I wrote this.', { ai_provenance: HUMAN });
    assert(own.status === 201, `person ${own.status}: ${JSON.stringify(own.body?.error)}`);
    assert((await recordOn('st.diary')).level === 'original', 'the person\'s statement is kept');
});

let reviewed = '';
await h.test('A record of a human review does not go on other content by its id: from an app, and from an agent over MCP', async () => {
    const d = await declare(alice.token, { method: 'human', content: 'Alice wrote this herself.' });
    assert(d.status === 201, `declare ${d.status}: ${JSON.stringify(d.body?.error)}`);
    reviewed = d.body.data.id;
    const r = await write(app, 'st.other', 'A model wrote this one.', { ai_provenance_id: reviewed });
    assert(r.status === 201, `the write itself goes in: ${r.status}`);
    assert(r.body.data.ai_provenance?.recorded === false, `the answer says it was left out: ${JSON.stringify(r.body.data.ai_provenance)}`);
    assert((await recordOn('st.other')).id === undefined, 'the record is not on the key');

    const m = await callTool(session, 'aimeat_memory_write', { key: 'st.mcp', value: 'A model wrote this one.', visibility: 'private', ai_provenance_id: reviewed });
    assert(!m.isError, `MCP write: ${m.text.slice(0, 300)}`);
    const back = await callTool(session, 'aimeat_memory_read', { key: 'st.mcp' });
    assert(!back.isError, `MCP read: ${back.text.slice(0, 300)}`);
    assert(back.data.value === 'A model wrote this one.', `the text is stored: ${back.text.slice(0, 200)}`);
    assert(!back.text.includes(reviewed), 'the reviewed record is not on the agent\'s key');
    assert(back.text.includes('ai-generated'), `the agent's write has the node's own stamp: ${back.text.slice(0, 400)}`);
});

await h.test('It goes on the very text it is about, and anywhere for the person', async () => {
    const same = await write(app, 'st.same', 'Alice wrote this herself.', { ai_provenance_id: reviewed });
    assert(same.status === 201, `same text ${same.status}`);
    assert((await recordOn('st.same')).id === reviewed, 'the record is on the text it is about');
    const fixed = await write(alice.token, 'st.fixed', 'Alice wrote this, with a fix.', { ai_provenance_id: reviewed });
    assert(fixed.status === 201, `person ${fixed.status}`);
    assert((await recordOn('st.fixed')).id === reviewed, 'the person puts her own record on her own text');
});

await h.test('An agent without the word states nothing over MCP either, and nothing is stored', async () => {
    const m = await callTool(session, 'aimeat_memory_write', { key: 'st.mcpclaim', value: 'A model wrote this.', visibility: 'private', ai_provenance: HUMAN });
    assert(m.isError, `MCP: ${m.text.slice(0, 300)}`);
    assert(m.text.includes('provenance:write'), `the refusal names the word: ${m.text.slice(0, 300)}`);
    const none = await json(`/v1/memory/st.mcpclaim`, { headers: auth(writer.token) });
    assert(none.status === 404, `nothing was stored: ${none.status}`);
});

await h.test('A statement attached to a key is about what the key holds', async () => {
    assert((await write(alice.token, 'st.essay', 'The text of the essay.')).status === 201, 'essay');
    const wrong = await declare(press, { attachToMemoryKey: 'st.essay', content: 'Another text.' });
    assert(wrong.status === 400, `status ${wrong.status}: ${JSON.stringify(wrong.body?.error)}`);
    assert(wrong.body.error?.code === 'PROVENANCE_HASH_MISMATCH', `code ${wrong.body.error?.code}`);
    assert((await recordOn('st.essay')).id === undefined, 'nothing was attached');
    const right = await declare(press, { attachToMemoryKey: 'st.essay', content: 'The text of the essay.' });
    assert(right.status === 201, `status ${right.status}: ${JSON.stringify(right.body?.error)}`);
    assert((await recordOn('st.essay')).id === right.body.data.id, 'the record is on the key');
    assert((await read(alice.token, 'st.essay')).body.data.value === 'The text of the essay.', 'the text is unchanged');
});

await h.test('A private record is read by the person and by an app that may read her content, and by no other', async () => {
    for (const [who, token, status] of [['person', alice.token, 200], ['app with memory:read', app, 200], ['app that only writes', scorer, 404], ['another person', bob.token, 404]] as const) {
        const r = await json(`/v1/provenance/${reviewed}`, { headers: auth(token) });
        assert(r.status === status, `${who}: ${r.status}`);
    }
    const visitor = await json(`/v1/provenance/${reviewed}`);
    assert(visitor.status === 404, `a visitor: ${visitor.status}`);
});

await h.test('The lookup by hash puts what the node knows first, and says how much there is', async () => {
    const text = `One public text ${stamp}`;
    const late = await declare(bob.token, { contentHash: `sha256:${hashOf(text)}`, generatedAt: '9999-01-01T00:00:00Z' });
    assert(late.status === 400, `a time that has not come: ${late.status}`);
    assert(late.body.error?.code === 'INVALID_BODY', `code ${late.body.error?.code}`);
    assert((await json(`/v1/provenance/by-hash/${hashOf(text)}`)).body.data.count === 0, 'nothing was recorded');

    assert((await write(alice.token, 'st.public', text, { visibility: 'public', ai_provenance: { level: 'assisted', human_involvement: 'light-review' } })).status === 201, 'the public text');
    const found = await json(`/v1/provenance/by-hash/${hashOf(text)}`);
    assert(found.status === 200, `status ${found.status}`);
    assert(found.body.data.count === 1, `count ${found.body.data.count}`);
    assert(found.body.data.total === 1, `total ${found.body.data.total}`);
    assert(found.body.data.truncated === false, `truncated ${found.body.data.truncated}`);
    assert(found.body.data.records[0].provenance.level === 'assisted', 'the statement is served');
});

await h.test('The account\'s own list: an app that may not read her content sees the counts and no item', async () => {
    const own = await json('/v1/ai-transparency/mine', { headers: auth(alice.token) });
    assert(own.status === 200, `person ${own.status}: ${JSON.stringify(own.body?.error)}`);
    assert(own.body.data.recent.items.length > 0, 'the person sees her newest records');
    const viaApp = await json('/v1/ai-transparency/mine', { headers: auth(ledger) });
    assert(viaApp.status === 200, `the app ${viaApp.status}: ${JSON.stringify(viaApp.body?.error)}`);
    assert(viaApp.body.data.recent.total === own.body.data.recent.total, `the count is the person's: ${viaApp.body.data.recent.total}`);
    assert(viaApp.body.data.recent.items.length === 0, 'no item');
    assert(String(viaApp.body.data.recent.withheld?.reason).includes('memory:read'), `it says what the list needs: ${JSON.stringify(viaApp.body.data.recent.withheld)}`);
});

await h.test('Bob\'s copy of a public text keeps what Alice\'s record says and names it as the source', async () => {
    const source = (await recordOn('st.public')).id;
    const copied = await json('/v1/memory/copy', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ source_gaii: alice.ghii, key: 'st.public', visibility: 'public' }) });
    assert(copied.status === 200, `copy ${copied.status}: ${JSON.stringify(copied.body?.error)}`);
    const mine = await read(bob.token, 'st.public');
    assert(mine.status === 200, `bob reads ${mine.status}`);
    const record = mine.body.meta?.provenance?.record;
    assert(record?.level === 'assisted', `level ${record?.level}`);
    assert(sameJson(record?.derivedFrom, [source]), `source ${JSON.stringify(record?.derivedFrom)}`);

    assert((await write(alice.token, 'st.silent', 'Nothing said here.', { visibility: 'public' })).status === 201, 'a public text without a statement');
    assert((await json('/v1/memory/copy', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ source_gaii: alice.ghii, key: 'st.silent', visibility: 'public' }) })).status === 200, 'copy');
    const silent = await read(bob.token, 'st.silent');
    assert(silent.body.data.value === 'Nothing said here.', 'the text is copied');
    assert(silent.body.meta?.provenance === undefined,'nothing is stated about it');
});

h.finish();
