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
 *   v1.1.0 — 2026-12-15 — The Rule 2b mode of check:test-readbacks: a refused write needs a read, the
 *     next test's read counts, another write is no read, an asserting helper is, a setup test is no row.
 *   v1.0.0 — 2026-12-14 — Initial, with the second question.
 */
import { describe, expect, it } from 'vitest';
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
    it('after a write done, a refused call of another write shows its effect', () => {
        expect(rows(`await test('t', async () => {
            const off = await callTool(s, 'aimeat_thing_set', { enabled: false });
            assert(!off.isError, off.text);
            const d = await callTool(s, 'aimeat_thing_delete', { name: 'y' });
            assert(d.isError, 'disabled');
        });`)).toContain('success:true');
    });
});
