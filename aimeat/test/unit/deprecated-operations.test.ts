/**
 * @file test/unit/deprecated-operations.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every operation that openapi.yaml marks `deprecated: true` answers with the `Deprecation`
 *   header and the address to use instead (Core HTTP-07). The list in middleware/deprecated-operations.ts
 *   and the contract name the same operations, in both directions. The five AI settings operations answer
 *   410 from their own handler (legacyAiSettingsRoute), which sets the same headers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/deprecated-operations.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { NextFunction, Request, Response } from 'express';
import { DEPRECATED_OPERATIONS, deprecatedOperationOf, deprecatedOperations } from '../../src/middleware/deprecated-operations.js';

type Operation = { deprecated?: boolean };
const contract = parse(readFileSync(new URL('../../../openapi.yaml', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, Operation>> };
const all = Object.entries(contract.paths).flatMap(([path, ops]) => Object.entries(ops).map(([method, op]) => ({ name: `${method.toUpperCase()} ${path}`, op })));
const OWN_HANDLER = /^(GET|PUT|DELETE|POST) \/v1\/openrouter\//;

/** The headers the middleware puts on the answer to one request. */
function headersOf(method: string, path: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let passed = 0;
  deprecatedOperations()({ method, path } as Request, { set: (h: Record<string, string>) => Object.assign(headers, h) } as unknown as Response, (() => { passed++; }) as NextFunction);
  expect(passed).toBe(1);
  return headers;
}

describe('the operations the contract calls deprecated', () => {
  it('are the ones the node marks in its answers, in both directions', () => {
    const marked = all.filter(o => o.op?.deprecated === true && !OWN_HANDLER.test(o.name)).map(o => o.name).sort();
    expect(marked.length).toBeGreaterThan(0);
    expect(DEPRECATED_OPERATIONS.map(o => `${o.method} ${o.path}`).sort()).toEqual(marked);
  });

  it('name a successor that the contract has and does not call deprecated', () => {
    for (const { path, successor } of DEPRECATED_OPERATIONS) {
      const ops = Object.values(contract.paths[successor] ?? {});
      expect(ops.some(o => o && typeof o === 'object' && o.deprecated !== true), `${path} -> ${successor}`).toBe(true);
    }
  });

  it('carry Deprecation and the successor on the answer, with a path parameter filled in and for HEAD too', () => {
    for (const { method, path, successor } of DEPRECATED_OPERATIONS) {
      const headers = headersOf(method, path.replace(/\{[^}]+\}/g, 'basic'));
      expect(headers.Deprecation, path).toBe('true');
      expect(headers.Link, path).toContain(successor);
    }
    expect(headersOf('HEAD', '/v1/admin/backup').Deprecation).toBe('true');
  });

  it('do not mark the operations beside them', () => {
    for (const [method, path] of [['POST', '/v1/admin/backup'], ['GET', '/v1/admin/backups'], ['GET', '/v1/prompts'], ['GET', '/v1/prompts/basic/more'], ['GET', '/v1/finance/reminders/settings']] as const) {
      expect(deprecatedOperationOf(method, path), `${method} ${path}`).toBeNull();
      expect(headersOf(method, path)).toEqual({});
    }
  });
});
