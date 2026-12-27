/**
 * @file test/unit/app-rollback-publishing-app.test.ts
 * @description rollbackAppFor against real SQLite: the version a rollback publishes names WHO rolled
 *   back. A rollback through the grant of another author's app stamps that app on the new version
 *   (`manifest.publishedByApp`) and in the audit detail, so the owner's own-app sign-in asks for the
 *   words the restored bytes add (services/app/own-app-consent.ts). The owner's own rollback, also one back
 *   to a version that app published, is stamped as the owner's and signs in silently.
 * @usage pnpm exec vitest run test/unit/app-rollback-publishing-app.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26). The app-grant case failed before the fix: the
 *     new version carried no publishedByApp and the consent check answered null.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { rollbackAppFor } from '../../src/services/app/rollback-ops.js';
import { readAppAudit } from '../../src/services/app-audit/audit.js';
import { ownAppConsentNeed } from '../../src/services/app/own-app-consent.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

const config = {
  nodeId: 'node-test', baseUrl: 'http://localhost:40319', port: 40319,
  aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false,
} as unknown as AimeatConfig;

const FILE = 'rb.html';
const WIDE = 'memory:read memory:write storage:read';
const NARROW = 'memory:read';
const page = (title: string, scopes: string) => Buffer.from('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + `<meta name="aimeat-scopes" content="${scopes}"><title>${title}</title></head>`
  + `<body><main>${title}</main></body></html>`, 'utf8');

const OWNER = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
/** A role-'app' token of bob's app, consented by alice with app:write: it acts for alice. */
const TOOL = 'bob/tool.html';
const TOOL_TOKEN = { sub: 'alice@node-test', owner: 'alice', roles: ['app'], scopes: ['app:write'], app: TOOL };

async function ownerPublish(storage: SqliteStorage, title: string, scopes: string): Promise<void> {
  const out = await publishApp(storage, config, {
    ownerName: 'alice', ownerGhii: 'alice@node-test', callerGaii: 'alice@node-test',
    filename: FILE, data: page(title, scopes), mimeType: 'text/html',
    requested: { name: 'Rollback', description: 'An app the rollback test publishes.' },
    source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  });
  if ('refusal' in out) throw new Error(`refused: ${JSON.stringify(out.refusal)}`);
}

/** alice's app with v1 wide and v2 narrow, and alice's live grant holding the narrow words. */
async function setup() {
  const storage = new SqliteStorage(':memory:');
  stores.push(storage);
  await standingAccount(storage, 'alice');
  await ownerPublish(storage, 'v1 wide', WIDE);
  await ownerPublish(storage, 'v2 narrow', NARROW);
  return storage;
}

const grant = { scopes: NARROW.split(' '), scopesFixedAt: undefined };

describe('rollbackAppFor: the new version names who rolled back', () => {
  it('a rollback through another author\'s app grant names that app, and the wider words are asked', async () => {
    const storage = await setup();
    const out = await rollbackAppFor(storage, config, TOOL_TOKEN, { owner: 'alice', filename: FILE }, { version: 1, note: 'back to v1' }, TOOL);
    expect(out.ok).toBe(true);
    const live = await storage.getApp('alice@node-test', FILE);
    expect(live?.manifest.publishedByApp).toBe(TOOL);
    expect(live?.manifest.publishedBy).toBe('alice@node-test');
    const audit = (await readAppAudit(storage, 'alice@node-test', FILE)).filter(e => e.action === 'version.rollback');
    expect(audit.at(-1)?.detail).toMatchObject({ from: 2, to: 1, app: TOOL });
    const need = await ownAppConsentNeed(storage, 'alice', `alice/${FILE}`, grant, WIDE.split(' '));
    expect(need).toMatchObject({ reason: 'publisher_version', publisherApp: TOOL });
  });

  it('the owner\'s own rollback to a version that app published is the owner\'s and stays silent', async () => {
    const storage = await setup();
    const byApp = await rollbackAppFor(storage, config, TOOL_TOKEN, { owner: 'alice', filename: FILE }, { version: 1, note: 'app rollback' }, TOOL);
    expect(byApp.ok).toBe(true);
    await ownerPublish(storage, 'v4 narrow', NARROW);
    const own = await rollbackAppFor(storage, config, OWNER, { owner: 'me', filename: FILE }, { version: 3, note: 'owner puts back v3' });
    expect(own.ok).toBe(true);
    const live = await storage.getApp('alice@node-test', FILE);
    expect(live?.manifest.publishedByApp).toBeUndefined();
    expect(live?.manifest.publishedBy).toBe('alice@node-test');
    const audit = (await readAppAudit(storage, 'alice@node-test', FILE)).filter(e => e.action === 'version.rollback');
    expect(audit.at(-1)?.detail).not.toHaveProperty('app');
    expect(await ownAppConsentNeed(storage, 'alice', `alice/${FILE}`, grant, WIDE.split(' '))).toBeNull();
  });
});
