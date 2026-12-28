/**
 * @file test/unit/workspace-access-request-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Asking to be let into a workspace (POST /v1/organisms/:id/workspace-access) from a hosted app:
 *   the word organism:invite decides, as on the decision, grant and revoke routes. An app session with the
 *   word is let through every gate of the route, one without it is refused, and so is a caller with no session.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-access-request-app.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createOrganismHelpers } from '../../src/routes/organisms/shared.js';
import { registerOrganismWorkspaceAccessRoutes } from '../../src/routes/organisms/workspace-access.js';
import type { AimeatConfig } from '../../src/config.js';

const config = { nodeId: 'test-node', classificationMode: 'off' } as AimeatConfig;
type Fn = (req: unknown, res: unknown, next: () => void) => unknown;

describe('asking for access to a workspace from an app', () => {
  let storage: SqliteStorage;
  let gates: Fn[];
  beforeAll(() => {
    storage = new SqliteStorage(':memory:');
    const routes = new Map<string, Fn[]>();
    const reg = (method: string) => (path: string, ...fns: Fn[]) => { routes.set(`${method} ${path}`, fns); };
    const router = { get: reg('GET'), post: reg('POST'), patch: reg('PATCH'), put: reg('PUT'), delete: reg('DELETE') };
    registerOrganismWorkspaceAccessRoutes(router as never, config, storage, createOrganismHelpers(config, storage));
    // The sign-in, the word and what may stand between them; the rate limit and the handler come after.
    gates = routes.get('POST /v1/organisms/:id/workspace-access')!.slice(0, -2);
  });
  afterAll(() => { storage.close(); });

  /** The status the first gate refuses with, or 'through'. */
  async function ask(auth: unknown): Promise<number | 'through'> {
    let refused: number | null = null;
    for (const gate of gates) {
      let passed = false;
      const res = { setHeader() { return res; }, status(s: number) { refused = s; return res; }, json() { return res; } };
      await gate({ auth, headers: {}, params: { id: 'org-1' }, query: {}, body: {}, method: 'POST', path: '/v1/organisms/org-1/workspace-access' }, res, () => { passed = true; });
      if (!passed) return refused ?? 0;
    }
    return 'through';
  }
  const app = (scopes: string[]) => ({ sub: 'bob@test-node', owner: 'bob', roles: ['app'], role: 'app', scopes });

  it('lets an app session with organism:invite through', async () => {
    expect(await ask(app(['organism:read', 'organism:invite']))).toBe('through');
  });
  it('refuses an app session without the word, and a caller with no session', async () => {
    expect(await ask(app(['organism:read', 'organism:write']))).toBe(403);
    expect(await ask(undefined)).toBe(401);
  });
});
