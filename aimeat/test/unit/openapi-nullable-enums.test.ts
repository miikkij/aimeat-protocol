/**
 * @file openapi-nullable-enums.test.ts
 * @description A request field the contract declares `nullable: true` with an `enum` accepts null. The
 *   body check compiles openapi.yaml with ajv, which reads an enum as the whole list of allowed values,
 *   so `nullable: true` beside an enum without null refuses the null the field documents. That refused
 *   `agent_policy: { level: null }`, which the service and the contract both say removes the AI level of
 *   an organism or a workspace, and `gate: null` on an agent's AI keys. Two parts: the routes that were
 *   refused now take null and still refuse an unknown value, and no request schema the contract
 *   declares has the shape again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/openapi-nullable-enums.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-07 — Initial (wish-agent-policy-level-null-removes-the-ai-level-as-documented).
 */
import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadBodyContract, firstIssue } from '../../src/services/node-docs/openapi-body-contract.js';
import { findOpenApiFile } from '../../src/services/node-docs/openapi-file.js';

const contract = loadBodyContract();
const MATCH = 'match';

function verdict(method: string, path: string, body: unknown): string {
    assert.ok(contract, 'openapi.yaml was not found');
    const op = contract.match(method, path);
    assert.ok(op, `no body contract for ${method} ${path}`);
    const v = op.validator();
    assert.ok(v, `the body schema of ${op.route} does not compile`);
    return v(body) ? MATCH : JSON.stringify(firstIssue(v.errors));
}

describe('a null that removes a setting is taken', () => {
    it('PUT /v1/organisms/{id}/workspace takes agent_policy.level null and refuses an unknown level', () => {
        assert.equal(verdict('PUT', '/v1/organisms/o1/workspace', { agent_policy: { level: null, always_ask: null } }), MATCH);
        assert.equal(verdict('PUT', '/v1/organisms/o1/workspace', { agent_policy: { level: 'L3' } }), MATCH);
        assert.notEqual(verdict('PUT', '/v1/organisms/o1/workspace', { agent_policy: { level: 'L9' } }), MATCH);
    });

    it('PUT /v1/organisms/{id} takes agent_policy.level null', () => {
        assert.equal(verdict('PUT', '/v1/organisms/o1', { agent_policy: { level: null } }), MATCH);
    });

    it('PUT /v1/agents/{name}/ai-keys takes gate null and refuses an unknown switch', () => {
        assert.equal(verdict('PUT', '/v1/agents/bot/ai-keys', { gate: null }), MATCH);
        assert.notEqual(verdict('PUT', '/v1/agents/bot/ai-keys', { gate: 'maybe' }), MATCH);
    });
});

describe('no request schema has a nullable enum without null', () => {
    it('every nullable enum a request body or parameter reaches lists null', () => {
        const file = findOpenApiFile();
        assert.ok(file, 'openapi.yaml was not found');
        const doc = parse(readFileSync(file, 'utf8')) as { paths?: Record<string, Record<string, unknown>>; components?: { schemas?: Record<string, unknown> } };
        const found = new Set<string>();
        const followed = new Set<string>();
        const walk = (node: unknown, at: string): void => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) { node.forEach((n, i) => walk(n, `${at}[${i}]`)); return; }
            const o = node as Record<string, unknown>;
            if (typeof o.$ref === 'string') {
                const name = o.$ref.split('/').pop() as string;
                if (followed.has(name)) return;
                followed.add(name);
                walk(doc.components?.schemas?.[name], `#/components/schemas/${name}`);
                return;
            }
            if (o.nullable === true && Array.isArray(o.enum) && !o.enum.includes(null)) found.add(at);
            for (const [k, v] of Object.entries(o)) if (k !== 'enum' && k !== 'example' && k !== 'examples') walk(v, `${at}.${k}`);
        };
        for (const [path, item] of Object.entries(doc.paths ?? {})) {
            for (const [method, op] of Object.entries(item ?? {})) {
                if (!op || typeof op !== 'object') continue;
                const o = op as Record<string, unknown>;
                walk(o.requestBody, `${method.toUpperCase()} ${path} body`);
                walk(o.parameters, `${method.toUpperCase()} ${path} parameters`);
            }
        }
        assert.deepEqual([...found], [], `add null to the enum of each: ${[...found].join('; ')}`);
    });
});
