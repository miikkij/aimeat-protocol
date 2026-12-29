/**
 * @file test/unit/app-feedback-other-apps-token.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The token of an app counts only on its own app (Jouni, 2026-12-17). This suite asks it of the
 *   two feedback acts that decided on the account name alone: the list over every app of the owner, and
 *   the owner's removal of an item (services/app/feedback-ops.ts myAppsFeedbackFor, withdrawFeedbackFor).
 *   The other half proves the kept uses: the owner in person, the owner's agent, the app's own token, and
 *   the giver who withdraws their item through any app.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-feedback-other-apps-token.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, K-1).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, GHIIRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { changeAppFeedback, readAppFeedback } from '../../src/services/app/feedback.js';
import { myAppsFeedbackFor, withdrawFeedbackFor } from '../../src/services/app/feedback-ops.js';

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost:1', appMaxSizeMb: 5 } as unknown as AimeatConfig;
const ALICE = `alice@${NODE}`;
const CAROL = `carol@${NODE}`;

const alice = { sub: ALICE, owner: 'alice', roles: ['owner'], scopes: ['*'] };
const aliceAgent = { sub: `claude#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['app:write'] };
/** The token of an app `app` that alice signed in to, as routes/app-grants.ts issues it. */
const appOfAlice = (app: string, scopes: string[]) => ({ sub: ALICE, owner: 'alice', roles: ['app'], scopes, app });
const carol = { sub: CAROL, owner: 'carol', roles: ['owner'], scopes: ['*'] };

let storage: Storage;

async function person(name: string): Promise<void> {
  const now = new Date().toISOString();
  const ghii: GHIIRecord = {
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name,
    verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false,
  };
  await storage.createGHII(ghii);
}

function app(filename: string): AppRecord {
  const content = `<!doctype html><h1>${filename}</h1>`;
  return {
    ownerGaii: ALICE, ownerName: 'alice', filename, versionNumber: 1,
    manifest: {
      name: filename, description: 'an app', version: '1.0.0', category: 'tool', tags: [],
      authorDisplay: 'alice', usesCortex: [], marks: { feedback: 'on' },
    } as AppRecord['manifest'],
    mimeType: 'text/html', size: content.length, data: Buffer.from(content), createdAt: new Date().toISOString(),
  };
}

const give = (appId: string, id: string, text: string) => changeAppFeedback(storage, appId, rec => {
  const at = new Date().toISOString();
  rec.items.unshift({ id, kind: 'wish', text, by: CAROL, at, status: 'new', statusAt: at });
});

const statusOf = (out: unknown) => (out as { status?: number }).status ?? 200;
const listed = async (caller: Parameters<typeof myAppsFeedbackFor>[2], query = {}) => {
  const out = await myAppsFeedbackFor(storage, config, caller, { status: 'all', ...query });
  const data = (out as unknown as { data: { apps: { app: string; items: { text: string }[] }[]; open: number } }).data;
  return { apps: data.apps.map(a => a.app).sort(), open: data.open, text: JSON.stringify(data) };
};
const itemsLeft = async (appId: string) => (await readAppFeedback(storage, appId))!.items.map(i => i.id);
const shop = { owner: 'alice', filename: 'shop.html' };

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const p of ['alice', 'bob', 'carol']) await person(p);
  await storage.createApp(app('shop.html'));
  await storage.createApp(app('club.html'));
  await give('alice/shop.html', 'fb-shop', 'The basket forgets my size.');
  await give('alice/club.html', 'fb-club', 'Dark mode, please.');
});

describe('the token of another author\'s app', () => {
  it('lists no feedback of the owner\'s apps', async () => {
    const seen = await listed(appOfAlice('bob/other.html', ['app:write']));
    expect(seen).toMatchObject({ apps: [], open: 0 });
    expect(seen.text).not.toContain('The basket forgets my size.');
    expect(seen.text).not.toContain('carol');
    expect((await listed(appOfAlice('bob/other.html', ['app:write']), { app: 'shop.html' })).apps).toEqual([]);
  });

  it.each([['app:write'], ['social:write']])('removes no item somebody else gave, with %s', async (word) => {
    const out = await withdrawFeedbackFor(storage, config, appOfAlice('bob/other.html', [word]), shop, 'fb-shop');
    expect(out).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
    expect(await itemsLeft('alice/shop.html')).toEqual(['fb-shop']);
  });
});

describe('the token of the owner\'s own app', () => {
  it('lists and removes on its own app only', async () => {
    const token = appOfAlice('alice/shop.html', ['app:write']);
    expect(await listed(token)).toMatchObject({ apps: ['alice/shop.html'], open: 1 });
    expect(statusOf(await withdrawFeedbackFor(storage, config, token, shop, 'fb-shop'))).toBe(200);
    expect(await itemsLeft('alice/shop.html')).toEqual([]);

    expect(statusOf(await withdrawFeedbackFor(storage, config, token, { owner: 'alice', filename: 'club.html' }, 'fb-club'))).toBe(403);
    expect(await itemsLeft('alice/club.html')).toEqual(['fb-club']);
  });
});

describe('the uses that stay', () => {
  it.each([['in person', alice], ['through an agent with app:write', aliceAgent]])('the owner %s lists and removes on every app', async (_how, caller) => {
    expect(await listed(caller)).toMatchObject({ apps: ['alice/club.html', 'alice/shop.html'], open: 2 });
    expect(statusOf(await withdrawFeedbackFor(storage, config, caller, shop, 'fb-shop'))).toBe(200);
    expect(await itemsLeft('alice/shop.html')).toEqual([]);
  });

  it('the giver withdraws their own item, in person and through any app with social:write', async () => {
    expect(statusOf(await withdrawFeedbackFor(storage, config, carol, shop, 'fb-shop'))).toBe(200);
    const throughAnApp = { sub: CAROL, owner: 'carol', roles: ['app'], scopes: ['social:write'], app: 'bob/other.html' };
    expect(statusOf(await withdrawFeedbackFor(storage, config, throughAnApp, { owner: 'alice', filename: 'club.html' }, 'fb-club'))).toBe(200);
    expect([await itemsLeft('alice/shop.html'), await itemsLeft('alice/club.html')]).toEqual([[], []]);
  });
});
