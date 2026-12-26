/**
 * @file test/unit/denial-coverage-detectors.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The text detectors behind check:denial-coverage and check:mcp-test-calls. Each one
 *   decides whether a gate goes red, so each reading is pinned here: a negated status is a positive
 *   control, an anonymous 401 is not a refusal of a second principal, a route is tied to the block
 *   that refuses it, and a tool name in a membership test is not a call.
 * @version-history
 *   v1.0.6 — 2026-12-26 — askKinds of a stranger suite counts as a refusal of a second principal.
 *   v1.0.5 — 2026-12-25 — The harness's expectHiddenFromOther counts as a route's refusal; a bare 404 does not.
 *   v1.0.4 — 2026-12-25 — A key that ends in `.delete` is no method, and a call beside a path lends it none.
 *   v1.0.3 — 2026-12-21 — The harness's expectRefusal(res, 401|403) counts as a block's refusal.
 *   v1.0.2 — 2026-12-15 — A path under /acp and /ucp is read as a route.
 *   v1.0.1 — 2026-12-13 — A regex .test( call inside a block does not cut it.
 *   v1.0.0 — 2026-10-16 — Initial (QA audit P3-08, W27, W29).
 */
import { describe, expect, it } from 'vitest';
import { denialKinds } from '../../scripts/check-denial-coverage.js';
import { namedTools } from '../../scripts/check-mcp-test-calls.js';
import { isNegatedStatus, namedRoutes, preamble, refusalIn, refusedRoutes, routeMatchers, testBlocks } from '../../scripts/lib/route-refusals.js';

describe('denialKinds (suite level)', () => {
    it('a 403 comparison is a refusal of a second principal', () => {
        expect(denialKinds("assert(r.status === 403, 'refused');")).toEqual({ second: true, anonymous: false });
    });
    it('a negated 403 is the positive control and counts as nothing (P3-08)', () => {
        expect(denialKinds("assert(r.status !== 403, `PUT 403 — this owner is not the operator`);")).toEqual({ second: false, anonymous: false });
        expect(denialKinds("assert(403 != r.status, 'x');")).toEqual({ second: false, anonymous: false });
        expect(denialKinds("assert(![401, 403].includes(r.status), 'x');")).toEqual({ second: false, anonymous: false });
    });
    it('an anonymous 401 is its own kind', () => {
        expect(denialKinds("assert(r.status === 401, 'anonymous');")).toEqual({ second: false, anonymous: true });
    });
    it('a status list holding both counts as both', () => {
        expect(denialKinds("assert([401, 403].includes(r.status), 'x');")).toEqual({ second: true, anonymous: true });
    });
    it('an MCP refusal counts, its negation does not', () => {
        expect(denialKinds("assert(r.isError, 'refused');").second).toBe(true);
        expect(denialKinds("assert(!r.isError, r.text);").second).toBe(false);
    });
    it('a status named only in the message does not count', () => {
        expect(denialKinds("assert(ok, 'expected 403 eventually');")).toEqual({ second: false, anonymous: false });
    });
    it('a refused read answered as missing counts only through its helper, a bare 404 does not', () => {
        expect(denialKinds("expectHiddenFromOther(r, 'another owner read the key');")).toEqual({ second: true, anonymous: false });
        expect(denialKinds("assert(r.status === 404, 'not there');")).toEqual({ second: false, anonymous: false });
    });
});

describe('denialKinds of a stranger suite', () => {
    it('asking the kinds counts, importing the helper does not', () => {
        expect(denialKinds('await askKinds(w, moneyKinds);').second).toBe(true);
        expect(denialKinds("import { askKinds } from './helpers/stranger/kind.js';").second).toBe(false);
    });
});

describe('isNegatedStatus', () => {
    const at = (s: string): number => s.indexOf('403');
    it('reads both sides of the comparison', () => {
        expect(isNegatedStatus('r.status !== 403', at('r.status !== 403'))).toBe(true);
        expect(isNegatedStatus('403 !== r.status', 0)).toBe(true);
        expect(isNegatedStatus('r.status === 403', at('r.status === 403'))).toBe(false);
    });
});

describe('route refusals', () => {
    const matchers = routeMatchers(['PUT /v1/flags/{id}', 'GET /v1/flags', 'POST /v1/admin/maintenance', 'GET /v1/flags/{id}']);

    it('reads the method of the call that holds the path, never a word of a key or of the call beside it', () => {
        const at = (s: string): string[] => [...namedRoutes(s, matchers)];
        expect(at("await json(`/v1/flags/${encodeURIComponent('kite.put')}`);")).toEqual(['GET /v1/flags/{id}']);
        expect(at("await json('/v1/flags/kite', { method: 'PUT' });")).toEqual(['PUT /v1/flags/{id}']);
        expect(at("await Promise.all([json('/v1/flags'), json('/v1/admin/maintenance', { method: 'POST' })]);")).toEqual(['GET /v1/flags', 'POST /v1/admin/maintenance']);
    });
    it('ties a refusal to the route its block names, with the method of the same statement', () => {
        const block = "await test('x', async () => { const r = await json(`/v1/flags/${id}`, { method: 'PUT', headers: h(t) }); assert(r.status === 403, 'refused'); });";
        expect(refusalIn(block)).toEqual({ s401: false, s403: true });
        expect([...namedRoutes(block, matchers)]).toEqual(['PUT /v1/flags/{id}']);
    });
    it('a path with no method word nearby is a GET', () => {
        const block = "const r = await json('/v1/flags'); assert(r.status === 401, 'anon');";
        expect([...namedRoutes(block, matchers)]).toEqual(['GET /v1/flags']);
    });
    it('a method given before the path, as a helper argument, is read', () => {
        expect([...namedRoutes("await api('POST', '/v1/admin/maintenance', {});", matchers)]).toEqual(['POST /v1/admin/maintenance']);
    });
    it('the agent checkout protocols under /acp and /ucp are read as routes', () => {
        const checkout = routeMatchers(['POST /acp/v1/checkout_sessions', 'PATCH /ucp/v1/checkout-sessions/{id}']);
        expect([...namedRoutes("await json('/acp/v1/checkout_sessions', { method: 'POST' });", checkout)]).toEqual(['POST /acp/v1/checkout_sessions']);
        expect([...namedRoutes("await json(`/ucp/v1/checkout-sessions/${id}`, { method: 'PATCH' });", checkout)]).toEqual(['PATCH /ucp/v1/checkout-sessions/{id}']);
    });
    it('the harness\'s expectRefusal holds a refusal as an assert does, and a 404 or a 409 is none', () => {
        expect(refusalIn("const r = await json('/v1/flags'); expectRefusal(r, 403, 'ACCESS_DENIED');")).toEqual({ s401: false, s403: true });
        expect(refusalIn("expectRefusal(r, 401);")).toEqual({ s401: true, s403: false });
        expect(refusalIn("expectRefusal(r, 404, 'NOT_FOUND'); expectRefusal(r, 409, 'NAME_TAKEN');")).toEqual({ s401: false, s403: false });
    });
    it('a route another account gets 404 from is refused by expectHiddenFromOther, and not by a bare 404', () => {
        const call = "json(`/v1/flags/${id}`, { method: 'PUT' })";
        const block = (line: string) => `await test('another account', async () => {\n    ${line}\n});`;
        expect([...refusedRoutes([block(`expectHiddenFromOther(await ${call}, 'another account');`)], matchers)]).toEqual(['PUT /v1/flags/{id}']);
        expect([...refusedRoutes([block(`const r = await ${call}; assert(r.status === 404, 'missing');`)], matchers)]).toEqual([]);
    });
    it('a negated status refuses nothing', () => {
        expect(refusalIn("assert(r.status !== 403, 'should pass');")).toEqual({ s401: false, s403: false });
    });
    it('a block that calls the suite\'s own helper names the helper\'s route', () => {
        const source = [
            "const review = (id: string, status: unknown, token?: string) =>",
            "    json(`/v1/flags/${encodeURIComponent(id)}`, { method: 'PUT', token, body: JSON.stringify({ status }) });",
            "await test('a plain owner is refused', async () => {",
            "    const r = await review(flagId, 'dismissed', plain.token);",
            "    assert(r.status === 403, 'refused');",
            "});",
        ].join('\n');
        expect([...refusedRoutes([source], matchers)]).toEqual(['PUT /v1/flags/{id}']);
    });
    it('cuts a suite at its test( calls', () => {
        expect(testBlocks("setup; await test('a', f); await test('b', g);")).toHaveLength(2);
        expect(testBlocks('no tests here')).toEqual(['no tests here']);
    });
    it('a table of calls above the first test is read with the helper that refuses them', () => {
        const source = "import { test } from './helpers/harness.js';\nconst CALLS = [{ method: 'DELETE', path: '/v1/widgets/x' }];\n"
            + "const refused = (r) => assert(r.status === 403, 'refused');\nawait test('all', async () => { for (const c of CALLS) refused(await call(c)); });";
        expect(preamble(source)).not.toContain('harness.js');
        const matchers = routeMatchers(['DELETE /v1/widgets/{id}', 'GET /v1/widgets/{id}']);
        expect([...refusedRoutes([source], matchers)]).toEqual(['DELETE /v1/widgets/{id}']);
        expect([...refusedRoutes([source.replace('=== 403', '!== 403')], matchers)]).toEqual([]);
    });
    it('a regex .test( call inside a block does not cut it', () => {
        const blocks = testBlocks("await test('a', async () => { assert(/x/.test(s), 'm'); assert(r.status === 403, 'r'); });");
        expect(blocks).toHaveLength(1);
        expect(refusalIn(blocks[0]!).s403).toBe(true);
    });
});

describe('namedTools (MCP tool calls)', () => {
    it('a quoted tool name is a call, a membership test is not', () => {
        const texts = [
            "await callTool(s, 'aimeat_alpha', {});",
            "assert(names.includes('aimeat_beta'), 'offered');",
        ];
        expect([...namedTools(['aimeat_alpha', 'aimeat_beta', 'aimeat_gamma'], texts)]).toEqual(['aimeat_alpha']);
    });
    it('a longer name does not satisfy a shorter one', () => {
        expect(namedTools(['aimeat_task_get'], ["call('aimeat_task_get_all')"]).size).toBe(0);
    });
});
