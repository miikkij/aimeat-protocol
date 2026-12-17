/**
 * @file test/unit/app-workspace-links-concurrent.test.ts
 * @description writeAppWorkspaceLinks against real SQLite: two installs that link a workspace for the
 *   same app at once both keep their link (security review portion 25, F-b9e3f810ac). Use kept: a
 *   contract linked again points at the new workspace.
 * @usage pnpm exec vitest run test/unit/app-workspace-links-concurrent.test.ts
 * @version-history
 *   2026-12-17 — Initial. Red on the old code: the first install's link was gone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { readAppWorkspaceLinks, writeAppWorkspaceLinks } from '../../src/services/app/workspaces.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
const ALICE = 'alice@node-test';

describe('an installed app\'s workspace links', () => {
  it('two concurrent writes both keep their link', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    await Promise.all([
      writeAppWorkspaceLinks(storage, ALICE, 'crm.html', { leads: { organism_id: 'org1', workspace_id: 'ws-leads' } }),
      writeAppWorkspaceLinks(storage, ALICE, 'crm.html', { deals: { organism_id: 'org1', workspace_id: 'ws-deals' } }),
    ]);
    expect(Object.keys(await readAppWorkspaceLinks(storage, ALICE, 'crm.html')).sort()).toEqual(['deals', 'leads']);
  });

  it('use kept: a contract linked again points at the new workspace, the others stay', async () => {
    const storage = new SqliteStorage(':memory:'); stores.push(storage);
    await writeAppWorkspaceLinks(storage, ALICE, 'crm.html', { leads: { organism_id: 'org1', workspace_id: 'ws-a' }, deals: { organism_id: 'org1', workspace_id: 'ws-d' } });
    await writeAppWorkspaceLinks(storage, ALICE, 'crm.html', { leads: { organism_id: 'org1', workspace_id: 'ws-b', name: 'Leads' } });
    expect(await readAppWorkspaceLinks(storage, ALICE, 'crm.html')).toEqual({
      leads: { organism_id: 'org1', workspace_id: 'ws-b', name: 'Leads' }, deals: { organism_id: 'org1', workspace_id: 'ws-d' },
    });
    expect((await storage.getMemory(ALICE, 'apps.crm.html.workspaces'))?.visibility).toBe('public');
  });
});
