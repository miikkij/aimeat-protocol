/**
 * @file test/unit/package-update-grants.test.ts
 * @description The owner's own package update puts its apps' new permissions on the grants the owner
 *   holds (services/packages/install/internal/package-update-grants.ts), and nothing beyond them.
 * @structure appScopesWidened: reads app scope items · grantApprovedAppScopes: live grant widened,
 *   no grant / revoked grant / nothing new left alone, a word outside the vocabulary never added
 * @usage pnpm exec vitest run test/unit/package-update-grants.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-24 — The stand-in storage takes the conditional write of the grant's words.
 *   v1.0.0 — 2026-12-12 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { appScopesWidened, grantApprovedAppScopes } from '../../src/services/packages/install/internal/package-update-grants.js';

type Grant = { grantId: string; app: string; scopes: string[]; revoked: boolean };

function fakeStorage(grants: Grant[]) {
  const updates: Array<{ grantId: string; scopes: string[] }> = [];
  return {
    updates,
    getAppGrantByOwnerAndApp: async (_owner: string, app: string) => (grants.find(g => g.app === app) ?? null) as never,
    getAppGrant: async (grantId: string) => (grants.find(g => g.grantId === grantId) ?? null) as never,
    setAppGrantScopesIf: async (grantId: string, _expected: readonly string[], next: string[]) => {
      updates.push({ grantId, scopes: next });
      return true;
    },
  };
}

const parts = [
  { componentId: 'corp-home.html', type: 'app', registeredAs: 'corp-home-acme-1-corp-home.html' },
  { componentId: 'other.html', type: 'app', registeredAs: 'other-acme-1-other.html' },
  { componentId: 'core', type: 'csm', registeredAs: 'core-acme' },
];

describe('appScopesWidened', () => {
  it('reads the app scope items by component, and leaves every other item out', () => {
    const m = appScopesWidened([
      'app:corp-home.html:scope:organism:write', 'app:corp-home.html', 'extension:x:network',
      'app:corp-home.html:tool:list', 'app:other.html:scope:memory:write',
    ]);
    expect(Object.fromEntries(m)).toEqual({ 'corp-home.html': ['organism:write'], 'other.html': ['memory:write'] });
  });

  it('FAILURE: a word outside the app grant vocabulary is not read as a scope', () => {
    expect(appScopesWidened(['app:corp-home.html:scope:admin:everything']).size).toBe(0);
  });
});

describe('grantApprovedAppScopes', () => {
  it('adds the approved scope to the live grant of that app only', async () => {
    const s = fakeStorage([
      { grantId: 'g1', app: 'acme/corp-home-acme-1-corp-home.html', scopes: ['memory:read'], revoked: false },
      { grantId: 'g2', app: 'acme/other-acme-1-other.html', scopes: ['memory:read'], revoked: false },
    ]);
    const done = await grantApprovedAppScopes(s, 'acme', parts, ['app:corp-home.html:scope:organism:write']);
    expect(done).toEqual([{ app: 'acme/corp-home-acme-1-corp-home.html', added: ['organism:write'] }]);
    expect(s.updates).toEqual([{ grantId: 'g1', scopes: ['memory:read', 'organism:write'] }]);
  });

  it('FAILURE: an app the owner holds no grant for, or a revoked grant, receives nothing', async () => {
    const s = fakeStorage([{ grantId: 'g2', app: 'acme/other-acme-1-other.html', scopes: ['memory:read'], revoked: true }]);
    const done = await grantApprovedAppScopes(s, 'acme', parts, ['app:corp-home.html:scope:organism:write', 'app:other.html:scope:memory:write']);
    expect(done).toEqual([]);
    expect(s.updates).toEqual([]);
  });

  it('FAILURE: a grant that already holds the word is not written again', async () => {
    const s = fakeStorage([{ grantId: 'g1', app: 'acme/corp-home-acme-1-corp-home.html', scopes: ['organism:write'], revoked: false }]);
    expect(await grantApprovedAppScopes(s, 'acme', parts, ['app:corp-home.html:scope:organism:write'])).toEqual([]);
    expect(s.updates).toEqual([]);
  });
});
