/**
 * @file src/middleware/deprecated-operations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The HTTP operations openapi.yaml marks `deprecated: true` and the node still answers, in
 *   one list, and the middleware that names each one on its answer: `Deprecation: true` and a `Link` to
 *   its successor (Core 2027-01 HTTP-07). It runs before authentication, so a refusal carries the headers
 *   too: a client whose sign-in failed still learns that it calls an address that goes away.
 *
 *   The list and the contract are held together by test/unit/deprecated-operations.test.ts: an operation
 *   marked in openapi.yaml and missing here fails it, and so does an entry the contract does not mark.
 *
 *   No entry names a release that removes it, because none is decided. When one is, the entry gets
 *   `removedIn` and the answer the `X-AIMEAT-Removed-In` header; docs/operations/upgrading.md ("Notice
 *   before a removal") has the time that must pass first.
 * @structure DEPRECATED_OPERATIONS · deprecatedOperationOf(method, path) · deprecatedOperations()
 * @usage app.use(deprecatedOperations());
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: five operations that answered with no header, and the removed
 *     POST /v1/admin/setup/token.
 */
import type { NextFunction, Request, Response } from 'express';
import { deprecationHeaders } from '../services/telemetry/deprecation.js';

export interface DeprecatedOperation {
  method: string;
  /** The path as openapi.yaml writes it. */
  path: string;
  /** The operation to use instead. */
  successor: string;
  /** The release that removes it, once it is decided; the release that did, for one that answers 410. */
  removedIn?: string;
}

export const DEPRECATED_OPERATIONS: readonly DeprecatedOperation[] = [
  { method: 'GET', path: '/v1/auth/challenge', successor: '/v1/auth/token' },
  { method: 'GET', path: '/v1/prompts/{tier}', successor: '/v1/agents/me/handbook' },
  { method: 'GET', path: '/v1/admin/backup', successor: '/v1/admin/backups' },
  { method: 'POST', path: '/v1/admin/restore', successor: '/v1/admin/backups' },
  { method: 'PUT', path: '/v1/finance/reminders/settings', successor: '/v1/finance/settings' },
  { method: 'POST', path: '/v1/admin/setup/token', successor: '/v1/ghii/login' },
];

const MATCHERS = DEPRECATED_OPERATIONS.map(op => ({
  op, pattern: new RegExp(`^${op.path.replace(/\{[a-z_]+\}/gi, '[^/]+')}/?$`, 'i'),
}));

/** The deprecated operation this request calls, or null. */
export function deprecatedOperationOf(method: string, path: string): DeprecatedOperation | null {
  const asked = method === 'HEAD' ? 'GET' : method;
  return MATCHERS.find(m => m.op.method === asked && m.pattern.test(path))?.op ?? null;
}

export function deprecatedOperations() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const op = deprecatedOperationOf(req.method, req.path);
    if (op) res.set(deprecationHeaders(op));
    next();
  };
}
