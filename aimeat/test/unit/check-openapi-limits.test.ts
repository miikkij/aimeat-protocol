/**
 * @file test/unit/check-openapi-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate that every field of a JSON request body has a size (scripts/check-openapi-limits.ts):
 *   what it reports, what counts as a size, and that a shared schema and a recursive one are read once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-openapi-limits.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect } from 'vitest';
import { unboundedIn } from '../../scripts/check-openapi-limits.js';

const doc = (schema: unknown, schemas: Record<string, unknown> = {}) => ({
  paths: { '/v1/x': { post: { requestBody: { content: { 'application/json': { schema } } } } } }, components: { schemas },
});
const found = (schema: unknown, schemas?: Record<string, unknown>) => unboundedIn(doc(schema, schemas)).map(u => `${u.where.replace('POST /v1/x', '')} ${u.needs}`);
const fields = (properties: Record<string, unknown>) => ({ type: 'object', properties });

describe('check:openapi-limits', () => {
  it('reports each kind of field without a size', () => {
    expect(found(fields({
      s: { type: 'string' }, n: { type: ['integer', 'null'], minimum: 0 }, low: { type: 'number', maximum: 5 },
      list: { type: 'array', items: { type: 'string' } }, map: { type: 'object', additionalProperties: { type: 'boolean' } }, free: { type: 'object' },
    }))).toEqual(['/properties/s maxLength', '/properties/n maximum', '/properties/low minimum', '/properties/list maxItems', '/properties/list/items maxLength', '/properties/map maxProperties', '/properties/free maxProperties']);
  });

  it('accepts a size, a fixed shape, a list of words and a whole document', () => {
    expect(found(fields({
      s: { type: 'string', maxLength: 5 }, d: { type: 'string', format: 'date-time' }, e: { type: 'string', enum: ['a'] }, doc: { type: 'string', 'x-aimeat-length': 'body' },
      n: { type: 'integer', exclusiveMinimum: 0, maximum: 9 }, list: { type: 'array', maxItems: 2, items: { const: 'a' } }, map: { type: 'object', maxProperties: 3, additionalProperties: { type: 'boolean' } },
      either: { type: 'string', maxLength: 5, oneOf: [{ type: 'string' }, { type: 'string', enum: ['x'] }] },
    }))).toEqual([]);
  });

  it('reads a shared schema where it stands, and a schema that holds itself once', () => {
    const tree = { type: 'object', properties: { name: { type: 'string' }, children: { type: 'array', maxItems: 3, items: { $ref: '#/components/schemas/Tree' } } } };
    expect(found({ $ref: '#/components/schemas/Tree' }, { Tree: tree })).toEqual(['#/components/schemas/Tree/properties/name maxLength']);
  });
});
