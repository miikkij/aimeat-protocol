/**
 * @file test/helpers/app-space-fixture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One app with its own space on a real in-memory SQLite storage, for the unit tests of
 *   services/app-space/: alice owns the app, bob and carol are accounts of the node, and the data map
 *   holds the parts and row spaces the test names. The callers are built from a token's facts as the
 *   routes build them.
 * @structure appSpaceFixture(opts) → { storage, config, appId, deps, owner(), agent(), person(), … }
 * @usage const f = await appSpaceFixture({ parts: [...], rows: [...] });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30).
 */
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AppRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';

export const NODE = 'ai-node';
export const ALICE = 'alice';
export const ALICE_GHII = `${ALICE}@${NODE}`;
export const AGENT = `claude#${ALICE}@${NODE}`;
export const FILE = 'game.html';

export interface AppSpaceFixture {
  storage: Storage;
  config: AimeatConfig;
  deps: { storage: Storage; config: AimeatConfig };
  appId: string;
  owner(): CallerContext;
  agent(scopes: string[]): CallerContext;
  person(name: string): CallerContext;
  anonymous(): CallerContext;
  /** Publish a new version of the page. */
  publish(html: string): Promise<void>;
  balance(name: string): Promise<number>;
  setBalance(name: string, morsels: number): Promise<void>;
}

export async function appSpaceFixture(opts: {
  parts?: unknown[]; rows?: unknown[]; html?: string; config?: Partial<AimeatConfig>;
} = {}): Promise<AppSpaceFixture> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', ...opts.config };
  const now = new Date().toISOString();
  for (const name of [ALICE, 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({
      ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
      verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now,
    });
  }
  let version = 0;
  const publish = async (html: string): Promise<void> => {
    version++;
    await storage.createApp({
      ownerGaii: ALICE_GHII, ownerName: ALICE, filename: FILE, versionNumber: version, manifest: { name: 'game' } as AppRecord['manifest'],
      mimeType: 'text/html', size: html.length, data: Buffer.from(html), createdAt: new Date().toISOString(),
    } as AppRecord);
  };
  await publish(opts.html ?? '<html></html>');
  const appId = (await storage.getAppIdentityByApp(ALICE_GHII, FILE))!.appId;
  if (opts.parts || opts.rows) {
    await storage.setMemory({
      ownerGaii: ALICE_GHII, key: appDataMapKey('game'), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: {
        spec: DATA_MAP_SPEC, what: 'x', usedFor: 'x', form: 'static', arrangement: 'x', machinery: [], leaves: [], held: [], elsewhere: [],
        source: 'declared', at: now, space: { ...(opts.parts ? { parts: opts.parts } : {}), ...(opts.rows ? { rows: opts.rows } : {}) },
      },
    } as MemoryRecord);
  }
  const who = (auth: { sub: string; owner: string; roles: string[]; scopes?: string[]; anonymous?: boolean }): CallerContext =>
    callerFromAuth({ scopes: [], ...auth }, NODE, storage);
  return {
    storage, config, deps: { storage, config }, appId, publish,
    owner: () => who({ sub: ALICE, owner: ALICE, roles: ['owner'] }),
    agent: scopes => who({ sub: AGENT, owner: ALICE, roles: ['agent'], scopes }),
    person: name => who({ sub: name, owner: name, roles: ['owner'] }),
    anonymous: () => who({ sub: `anonymous@${NODE}`, owner: 'anonymous', roles: ['agent'], anonymous: true }),
    balance: async name => (await storage.getGHIIByOwner(name))?.morselBalance ?? NaN,
    setBalance: async (name, morsels) => {
      const have = (await storage.getGHIIByOwner(name))?.morselBalance ?? 0;
      if (morsels > have) await storage.creditBalance(`${name}@${NODE}`, morsels - have);
      else if (morsels < have) await storage.debitBalance(`${name}@${NODE}`, have - morsels);
    },
  };
}
