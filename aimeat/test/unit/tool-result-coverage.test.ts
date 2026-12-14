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
