/**
 * @file test/unit/tool-result-coverage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The reader behind the second question of check:mcp-test-calls
 *   (scripts/lib/tool-result-coverage.ts): how far a suite takes a tool. Each reading decides whether
 *   the gate goes red, so each is pinned on a small suite text: the tool's own answer is never its
 *   read-back, a later read is, a refusal is not a success, a removal's read may be a refused read,
 *   a harness's `h.test(` is a test block, and a stand-in's recorded state is a read.
 * @version-history
 *   v1.3.0 — 2026-12-25 — A POST that ends in a reading word and writes; a call asserted on a bare `status`.
 *   v1.2.0 — 2026-12-25 — The proofs linked by resource (readback-links.ts), each form with a case it must not take;
 *     a GET beside a write method, a balance read, a throwing helper, fixture titles, the POSTs that only read.
 *   v1.1.0 — 2026-12-15 — The Rule 2b mode of check:test-readbacks: a refused write needs a read, the
 *     next test's read counts, another write is no read, an asserting helper is, a setup test is no row.
 *   v1.0.0 — 2026-12-14 — Initial, with the second question.
 */
import { describe, expect, it } from 'vitest';
import { READ_ONLY_POST, isWriteRoute } from '../../scripts/check-test-readbacks.js';
import { namedRoutes, routeMatchers } from '../../scripts/lib/route-refusals.js';
import { analyzeSuite, judge } from '../../scripts/lib/tool-result-coverage.js';

const TOOLS = new Set(['aimeat_thing_set', 'aimeat_thing_get', 'aimeat_thing_delete']);

/** The strongest level the suite text gives `tool`. */
function level(text: string, tool = 'aimeat_thing_set', destructive = new Set<string>()): string {
    const hits = analyzeSuite('e2e-fixture.ts', text, TOOLS, destructive).get(tool) ?? [];
    if (hits.some(h => h.cls === 'success' && h.readBack)) return 'success-readback';
    if (hits.some(h => h.cls === 'success')) return 'success';
    if (hits.some(h => h.cls === 'refusal')) return 'refusal-only';
    return hits.length ? 'named' : 'none';
}

describe('judge', () => {
    it('reads a success, a refusal and a field read apart', () => {
        expect(judge('!r.isError', 'r')).toBe('strong');
        expect(judge('r.status === 200', 'r')).toBe('strong');
        expect(judge('r.isError', 'r')).toBe('refusal');
        expect(judge('r.status === 403', 'r')).toBe('refusal');
        expect(judge("refusedWith(r, 'FORBIDDEN', 'a member')", 'r')).toBe('refusal');
        expect(judge('r.data.name === "x"', 'r')).toBe('weak');
        expect(judge('after - before === 25', 'after')).toBe('named');
        expect(judge('other.ok', 'r')).toBeNull();
    });
});

describe('analyzeSuite', () => {
    it('a call checked only on its own answer is run to success, not read back', () => {
        expect(level(`await test('t', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError && r.data.name === 'x', r.text);
            const d = JSON.parse(r.text);
            assert(d.saved === true, 'the answer says saved');
        });`)).toBe('success');
    });
    it('a later read of another call in the same test is the read-back', () => {
        expect(level(`await test('t', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
            const got = await callTool(s, 'aimeat_thing_get', {});
            assert(got.data.name === 'x', 'stored');
        });`)).toBe('success-readback');
    });
    it('a read in another test block is not seen', () => {
        expect(level(`await test('a', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
        });
        await test('b', async () => {
            const got = await callTool(s, 'aimeat_thing_get', {});
            assert(got.data.name === 'x', 'stored');
        });`)).toBe('success');
    });
    it('a refused call is refusal-only, and a later read does not make it a success', () => {
        expect(level(`await test('t', async () => {
            const r = await callTool(other, 'aimeat_thing_set', { name: 'x' });
            assert(r.isError, 'refused');
            const got = await callTool(s, 'aimeat_thing_get', {});
            assert(got.data.name !== 'x', 'unchanged');
        });`)).toBe('refusal-only');
    });
    it('the same tool refused again is not a read-back', () => {
        expect(level(`await test('t', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
            const bad = await callTool(s, 'aimeat_thing_set', { name: 1 });
            assert(bad.isError, 'refused');
        });`)).toBe('success');
    });
    it('after a removal, a read that finds nothing is the read-back, but the same removal again is not', () => {
        const removal = new Set(['aimeat_thing_delete']);
        expect(level(`await test('t', async () => {
            const r = await callTool(s, 'aimeat_thing_delete', { name: 'x' });
            assert(!r.isError, r.text);
            const got = await callTool(s, 'aimeat_thing_get', { name: 'x' });
            assert(got.isError, 'gone');
        });`, 'aimeat_thing_delete', removal)).toBe('success-readback');
        expect(level(`await test('t', async () => {
            const r = await callTool(s, 'aimeat_thing_delete', { name: 'x' });
            assert(!r.isError, r.text);
            const again = await callTool(s, 'aimeat_thing_delete', { name: 'x' });
            assert(again.isError, 'nothing left');
        });`, 'aimeat_thing_delete', removal)).toBe('success');
    });
    it('a harness test block, an awaited read inside an assertion and a stand-in\'s recorded state count', () => {
        expect(level(`await h.test('t', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
            assert((await listed(owner)).name === 'x', 'stored');
        });`)).toBe('success-readback');
        expect(level(`await test('t', async () => {
            const before = stub.calls.length;
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
            assert(stub.calls.length === before + 1, 'the outside system got it');
        });`)).toBe('success-readback');
    });
    it('a value taken out of the answer and checked is a success', () => {
        expect(level(`await test('t', async () => {
            const created = await mcpCall(token, 'aimeat_thing_set', { name: 'x' });
            const id = JSON.parse(toolText(created)).thing?.id;
            assert(/^th-/.test(id ?? ''), 'an id');
        });`)).toBe('success');
    });
});

describe('analyzeSuite in Rule 2b mode (check:test-readbacks)', () => {
    const WRITES = new Set(['aimeat_thing_set', 'aimeat_thing_delete']);
    const keysOf = (s: string): string[] => [...new Set((s.match(/\baimeat_[a-z_]+\b/g) ?? []).filter(t => WRITES.has(t)))];
    /** Each row of the text: `<cls>:<read back?>` per write hit. */
    const rows = (text: string): string[] => [...analyzeSuite('e2e-fixture.ts', text, new Set(), new Set(), { keysOf, rule2b: true }).values()]
        .flat().filter(h => h.cls !== 'unasserted').map(h => `${h.cls}:${h.readBack}`);

    it('a write done with no later read is a row, and a read in the next test reads it back', () => {
        expect(rows(`await test('a', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
        });`)).toEqual(['success:false']);
        expect(rows(`await test('a', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
        });
        await test('b', async () => {
            const got = await callTool(s, 'aimeat_thing_get', {});
            assert(got.data.name === 'x', 'stored');
        });`)).toEqual(['success:true']);
    });
    it('a refused write needs a later read, and another write is no read', () => {
        expect(rows(`await test('t', async () => {
            const r = await callTool(other, 'aimeat_thing_set', { name: 'x' });
            assert(r.isError, 'refused');
            const got = await callTool(s, 'aimeat_thing_get', {});
            assert.equal(got.data.name, 'old');
        });`)).toEqual(['refusal:true']);
        expect(rows(`await test('t', async () => {
            const r = await callTool(other, 'aimeat_thing_set', { name: 'x' });
            assert(r.isError, 'refused');
            const d = await callTool(s, 'aimeat_thing_delete', { name: 'y' });
            assert(!d.isError, 'removed');
        });`)).toContain('refusal:false');
    });
    it('a helper that asserts inside itself is a read, and a setup test is no row', () => {
        expect(rows(`async function readName(v) { const g = await callTool(s, 'aimeat_thing_get', {}); assert(g.data.name === v, 'stored'); }
        await test('t', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
            await readName('x');
        });`)).toEqual(['success:true']);
        expect(rows(`await test('Setup: a thing', async () => {
            const r = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(!r.isError, r.text);
        });`)).toEqual([]);
        expect(rows(`await test('Cleanup owners', async () => {
            const r = await callTool(s, 'aimeat_thing_delete', { name: 'x' });
            assert(!r.isError, r.text);
        });`)).toEqual([]);
    });
    it('a call bound as { status } and asserted on that alone is a row, done or refused', () => {
        const only = (cond: string): string => `await test('t', async () => {
            const { status } = await callTool(s, 'aimeat_thing_set', { name: 'x' });
            assert(${cond}, 'as told');
        });`;
        expect(rows(only('status === 200'))).toEqual(['success:false']);
        expect(rows(only('status === 403'))).toEqual(['refusal:false']);
    });
    it('after a write done, a refused call of another write shows its effect', () => {
        expect(rows(`await test('t', async () => {
            const off = await callTool(s, 'aimeat_thing_set', { enabled: false });
            assert(!off.isError, off.text);
            const d = await callTool(s, 'aimeat_thing_delete', { name: 'y' });
            assert(d.isError, 'disabled');
        });`)).toContain('success:true');
    });
});

/** The proofs further away than the next test (scripts/lib/readback-links.ts). Each form has a case it must not take. */
describe('analyzeSuite in Rule 2b mode: a proof linked by resource', () => {
    const ops = ['POST /v1/things', 'GET /v1/things', 'GET /v1/things/{id}', 'PUT /v1/things/{id}', 'DELETE /v1/things/{id}', 'POST /v1/things/{id}/start',
        'POST /v1/boxes', 'GET /v1/boxes', 'POST /v1/ext/{id}/run', 'DELETE /v1/owners/{name}'];
    const matchers = routeMatchers(ops);
    const keysOf = (s: string): string[] => [...namedRoutes(s, matchers)].filter(k => !k.startsWith('GET '));
    const destructive = new Set(ops.filter(o => o.startsWith('DELETE ')));
    /** Each write of the text: `<key> <cls> <form>`, where the form is `read` for the first pass and `none` for a row. */
    const proofs = (text: string): string[] => [...analyzeSuite('e2e-fixture.ts', text, new Set(), destructive, { keysOf, rule2b: true })]
        .flatMap(([key, hits]) => hits.filter(h => h.cls !== 'unasserted').map(h => `${key} ${h.cls} ${h.form ?? (h.readBack ? 'read' : 'none')}`));
    /** Two tests that touch nothing of the case, so that what comes after them is out of the first pass's window. */
    const gap = `await test('gap 1', async () => { noise(); });
        await test('gap 2', async () => { noise(); });`;
    const make = `await test('make', async () => {
            const r = await json('/v1/things', { method: 'POST', body: JSON.stringify({ name: 'red-kite' }) });
            assert(r.status === 201, 'made');
        });`;

    it('later-read: a read of the same name tests later proves a create, a read of another name does not', () => {
        const read = (name: string): string => `${make} ${gap} await test('read', async () => {
            const got = await json('/v1/things/${name}');
            assert(got.status === 200 && got.body.data.size === 3, 'there');
        });`;
        expect(proofs(read('red-kite'))).toEqual(['POST /v1/things success later-read']);
        expect(proofs(read('blue-kite'))).toEqual(['POST /v1/things success none']);
        // A list the thing is in proves it; a list it is NOT in (another reader's) does not.
        const list = (not: string): string => `${make} ${gap} await test('read', async () => {
            const got = await json('/v1/boxes');
            assert(got.status === 200, 'listed');
            assert(${not}got.body.data.boxes.some((b) => b.holds === 'red-kite'), 'x');
        });`;
        expect(proofs(list(''))).toEqual(['POST /v1/things success later-read']);
        expect(proofs(list('!'))).toEqual(['POST /v1/things success none']);
        // A longer name that holds this one is another record.
        expect(proofs(read('red-kite-copy'))).toEqual(['POST /v1/things success none']);
    });
    it('later-read: a read at a BASE from the harness is read as one at a BASE of the suite', () => {
        const read = (base: string): string => `${base} ${make} ${gap} await test('read', async () => {
            const got = await fetch(\`\${BASE}/v1/things/red-kite\`);
            assert(got.status === 200, 'there');
        });`;
        expect(proofs(read("const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';"))).toEqual(['POST /v1/things success later-read']);
        expect(proofs(read("import { BASE } from './helpers/harness.js';"))).toEqual(['POST /v1/things success later-read']);
    });
    it('later-read: two tests that each declare the same variable name two things', () => {
        const text = (later: string): string => `const kite = make('kite');
        await test('make', async () => {
            const r = await json('/v1/things', { method: 'POST', body: JSON.stringify({ name: kite }) });
            assert(r.status === 201, 'made');
        }); ${gap} await test('read', async () => {
            ${later}
            const got = await json(\`/v1/things/\${kite}\`);
            assert(got.status === 200 && got.body.data.size === 3, 'there');
        });`;
        expect(proofs(text(''))).toEqual(['POST /v1/things success later-read']);
        expect(proofs(text(`const kite = make('other');`))).toEqual(['POST /v1/things success none']);
    });
    it('later-read: after a change, the read must speak of what the change sent', () => {
        const change = (cond: string): string => `await test('change', async () => {
            const r = await json('/v1/things/red-kite', { method: 'PUT', body: JSON.stringify({ size: 7 }) });
            assert(r.status === 200, 'changed');
        }); ${gap} await test('read', async () => {
            const got = await json('/v1/things/red-kite');
            assert(${cond}, 'as sent');
        });`;
        expect(proofs(change('got.body.data.size === 7'))).toEqual(['PUT /v1/things/{id} success later-read']);
        expect(proofs(change(`got.body.data.owner === 'alice'`))).toEqual(['PUT /v1/things/{id} success none']);
        expect(proofs(change('got.status === 200'))).toEqual(['PUT /v1/things/{id} success none']);
    });
    it('later-read: another write of the same thing on the same route breaks the link', () => {
        const put = `const r = await json('/v1/things/red-kite', { method: 'PUT', body: JSON.stringify({ size: 7 }) });
            assert(r.status === 200, 'changed');`;
        expect(proofs(`await test('one', async () => { ${put} }); ${gap} await test('two', async () => { ${put} }); await test('read', async () => {
            const got = await json('/v1/things/red-kite');
            assert(got.body.data.size === 7, 'as sent');
        });`)).toEqual(['PUT /v1/things/{id} success none', 'PUT /v1/things/{id} success read']);
    });
    it('later-read: after a removal, a read that finds nothing; a read that still finds it proves nothing', () => {
        const remove = (cond: string): string => `await test('remove', async () => {
            const r = await json('/v1/things/red-kite', { method: 'DELETE' });
            assert(r.status === 200, 'removed');
        }); ${gap} await test('read', async () => {
            const got = await json('/v1/things/red-kite');
            assert(${cond}, 'read');
        });`;
        expect(proofs(remove('got.status === 404'))).toEqual(['DELETE /v1/things/{id} success later-read']);
        expect(proofs(remove('got.status === 200'))).toEqual(['DELETE /v1/things/{id} success none']);
    });
    it('later-read: after a refusal, the thing absent or with its content; an error field is no content', () => {
        const refused = (cond: string, between = ''): string => `await test('refused', async () => {
            const r = await json('/v1/things', { method: 'POST', body: JSON.stringify({ name: 'red-kite' }) });
            assert(r.status === 403, 'refused');
        }); ${gap} ${between} await test('read', async () => {
            const got = await json('/v1/things/red-kite');
            assert(${cond}, 'read');
        });`;
        expect(proofs(refused('got.status === 404'))).toEqual(['POST /v1/things refusal later-read']);
        expect(proofs(refused(`got.body.error.code === 'OTHER'`))).toEqual(['POST /v1/things refusal none']);
        // The same thing written in between: the read says nothing about the refused call.
        expect(proofs(refused('got.status === 404', make))[0]).toBe('POST /v1/things refusal none');
    });
    it('later-refusal: a second write of the same name refused by the state, not one refused for its input', () => {
        const again = (name: string, cond: string): string => `${make} ${gap} await test('again', async () => {
            const r2 = await json('/v1/things', { method: 'POST', body: JSON.stringify({ name: '${name}' }) });
            assert(${cond}, 'refused');
        });`;
        expect(proofs(again('red-kite', 'r2.status === 409'))[0]).toBe('POST /v1/things success later-refusal');
        expect(proofs(again('red-kite', 'r2.status === 400'))[0]).toBe('POST /v1/things success none');
        expect(proofs(again('blue-kite', 'r2.status === 409'))[0]).toBe('POST /v1/things success none');
        // A second delete that finds nothing.
        const del = (cond: string): string => `const d = await json('/v1/things/red-kite', { method: 'DELETE' }); assert(${cond}, 'x');`;
        expect(proofs(`await test('remove', async () => { ${del('d.status === 200')} }); ${gap} await test('again', async () => { ${del('d.status === 404')} });`))
            .toEqual(['DELETE /v1/things/{id} success later-refusal', 'DELETE /v1/things/{id} refusal names-nothing']);
    });
    it('product-used: the id of the answer is an argument of a later call that succeeds; an unused id is a row', () => {
        const use = (id: string, cond = 's.status === 200'): string => `let thingId; let otherId = pick();
        await test('make', async () => {
            const r = await json('/v1/things', { method: 'POST', body: JSON.stringify({ size: 3 }) });
            assert(r.status === 201, 'made');
            thingId = r.body.data.id;
        }); ${gap} await test('start', async () => {
            const s = await json(\`/v1/things/\${${id}}/start\`, { method: 'POST' });
            assert(${cond}, 'started');
        });`;
        expect(proofs(use('thingId'))[0]).toBe('POST /v1/things success product-used');
        expect(proofs(use('otherId'))[0]).toBe('POST /v1/things success none');
        expect(proofs(use('thingId', 's.status === 403'))[0]).toBe('POST /v1/things success none');
    });
    it('product-used: a write in a helper whose answer the same helper works with', () => {
        const helper = (next: string): string => `async function boxWithThing() {
            const t = await json('/v1/things', { method: 'POST', body: JSON.stringify({ size: 3 }) });
            const id = t.body.data.id;
            ${next}
            return id;
        }
        await test('uses the fixture', async () => {
            const made = await boxWithThing();
            assert(made.length === 8, 'made');
        });`;
        const helperKeys = (s: string): string[] => [...keysOf(s), ...(/(?<!function )boxWithThing\(/.test(s) ? ['POST /v1/things'] : [])];
        const of = (text: string): string[] => [...analyzeSuite('e2e-fixture.ts', text, new Set(), destructive, { keysOf: helperKeys, rule2b: true })]
            .flatMap(([key, hits]) => hits.filter(h => h.cls !== 'unasserted').map(h => `${key} ${h.form ?? (h.readBack ? 'read' : 'none')}`));
        expect(of(helper('await connect(id);'))).toEqual(['POST /v1/things product-used']);
        expect(of(helper(''))).toEqual(['POST /v1/things none']);
    });
    it('named-used: a later call on another route acts on the thing the create named', () => {
        const use = (name: string): string => `${make} ${gap} await test('start', async () => {
            const s = await json('/v1/things/${name}/start', { method: 'POST' });
            assert(s.status === 200, 'started');
        });`;
        expect(proofs(use('red-kite'))[0]).toBe('POST /v1/things success named-used');
        expect(proofs(use('blue-kite'))[0]).toBe('POST /v1/things success none');
    });
    it('answer-is-result: a run whose answer is checked for content; a status alone, or an action that writes, is a row', () => {
        const run = (action: string, cond: string, script = 'return 2;'): string => `const files = { 'actions/${action}.js': \`${script}\` };
        await test('run', async () => {
            const r = await json('/v1/ext/sums/run', { method: 'POST', body: JSON.stringify({ action: '${action}' }) });
            assert(${cond}, 'ran');
        });`;
        expect(proofs(run('double', 'r.body.data.result === 2'))).toEqual(['POST /v1/ext/{id}/run success answer-is-result']);
        expect(proofs(run('double', 'r.status === 200'))).toEqual(['POST /v1/ext/{id}/run success none']);
        expect(proofs(run('save_sum', 'r.body.data.result === 2'))).toEqual(['POST /v1/ext/{id}/run success none']);
        expect(proofs(run('double', 'r.body.data.result === 2', `ctx.memory.set('k', 2); return 2;`))).toEqual(['POST /v1/ext/{id}/run success none']);
    });
    it('names-nothing: a 404 for a name the suite calls missing; a 404 for a thing it made is a row', () => {
        const refused = (name: string, cond: string): string => `${make} await test('mid', async () => {
            const got = await json('/v1/things/red-kite');
            assert(got.body.data.size === 3, 'there');
        }); ${gap} await test('refused', async () => {
            const r = await json('/v1/things/${name}', { method: 'PUT', body: JSON.stringify({ size: 9 }) });
            assert(${cond}, 'refused');
        });`;
        expect(proofs(refused('no-such-kite', 'r.status === 404'))[1]).toBe('PUT /v1/things/{id} refusal names-nothing');
        expect(proofs(refused('red-kite', 'r.status === 404'))[1]).toBe('PUT /v1/things/{id} refusal none');
        expect(proofs(refused('no-such-kite', 'r.status === 403'))[1]).toBe('PUT /v1/things/{id} refusal none');
    });
    it('teardown: a removal in the test that cleans up at the end; a removal under test is a row', () => {
        const end = (title: string, after = ''): string => `${gap} await test('${title}', async () => {
            const r = await json('/v1/things/red-kite', { method: 'DELETE' });
            assert(r.status === 200, 'removed');
        }); ${after}`;
        expect(proofs(end('the thing goes: clean up'))).toEqual(['DELETE /v1/things/{id} success teardown']);
        expect(proofs(end('an owner removes a thing'))).toEqual(['DELETE /v1/things/{id} success none']);
        expect(proofs(end('the thing goes: clean up', make))[0]).toBe('DELETE /v1/things/{id} success none');
    });
    it('a read through a helper that throws is a read; a helper that only fetches is none', () => {
        const text = (body: string): string => `async function thingOf(name) { ${body} }
        ${make} ${gap} await test('read', async () => { await thingOf('red-kite'); });`;
        expect(proofs(text(`const g = await json('/v1/things/' + name); if (g.status !== 200) throw new Error('not there'); return g.body.data;`))).toEqual(['POST /v1/things success later-read']);
        expect(proofs(text(`const g = await json('/v1/things/' + name); return g.body.data;`))).toEqual(['POST /v1/things success none']);
    });
    it('a balance read before and after shows the write; the write\'s own answer does not', () => {
        const pay = (cond: string): string => `await test('pay', async () => {
            const before = await balanceOf('alice');
            const r = await json('/v1/boxes', { method: 'POST', body: JSON.stringify({ size: 1 }) });
            assert(r.status === 201, 'made');
            const after = await balanceOf('alice');
            assert(${cond}, 'paid');
        });`;
        expect(proofs(pay('after - before === 25'))).toEqual(['POST /v1/boxes success read']);
        expect(proofs(pay('r.body.data.paid === 25'))).toEqual(['POST /v1/boxes success none']);
    });
    it('a GET on a path that also has a write method is a read, beside a write in the same Promise.all too', () => {
        expect(keysOf(`const got = await json('/v1/things/red-kite');`)).toEqual([]);
        expect(keysOf(`const got = await json(\`/v1/things/\${encodeURIComponent('kite.delete')}\`);`)).toEqual([]);
        expect(keysOf(`const [a, b] = await Promise.all([json('/v1/things'), json('/v1/boxes', { method: 'POST' })]);`)).toEqual(['POST /v1/boxes']);
        expect(keysOf(`const got = await json('/v1/things/red-kite', { method: 'DELETE' });`)).toEqual(['DELETE /v1/things/{id}']);
    });
    it('a fixture test is no row by its title, a test that only names the word is one', () => {
        const titled = (title: string): string[] => proofs(make.replace(`'make'`, `'${title}'`));
        for (const title of ['Setup: a thing', '0. Setup', 'A1. Seed things', 'Fixture: a thing']) expect(titled(title)).toEqual([]);
        expect(titled('An owner starts a setup')).toEqual(['POST /v1/things success none']);
    });
});

describe('POSTs that only read (check:test-readbacks)', () => {
    it('a search, a signature check and a preview only read; a create and an install do not', () => {
        for (const p of ['/v1/memory/search', '/v1/provenance/verify', '/v1/webhooks/preview', '/v1/apps/backup/inspect']) expect(READ_ONLY_POST.test(p), p).toBe(true);
        for (const p of ['/v1/memory', '/v1/checkouts', '/v1/packages/{id}/install', '/v1/planets', '/v1/apps/backup']) expect(READ_ONLY_POST.test(p), p).toBe(false);
    });
    it('an approval, a second factor, a key, a revoke and a resolved incident write, whatever word ends the path', () => {
        for (const p of ['/v1/agents/verify', '/v1/ghii/totp/verify', '/v1/ghii/passkeys/register/verify', '/v1/mcp/token/revoke',
            '/v1/mcp/authorize-consent', '/v1/admin/security/incidents/{id}/resolve']) expect(isWriteRoute(`POST ${p}`), p).toBe(true);
        for (const p of ['/v1/memory/search', '/v1/mcp/token', '/v1/provenance/verify']) expect(isWriteRoute(`POST ${p}`), p).toBe(false);
    });
});
