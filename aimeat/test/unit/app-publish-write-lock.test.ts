/**
 * @file test/unit/app-publish-write-lock.test.ts
 * @description publishApp against real storage, SQLite always and PostgreSQL when DATABASE_URL is set:
 *   a change to the app that commits while a publish stores its new version is on the new version
 *   afterwards (F-34f87f51fd). The publish reads the live row again inside its transaction
 *   (services/app/publish-carry.ts); on PostgreSQL that read takes no lock, so a settings UPDATE could
 *   commit between it and the INSERT of the new version row, reach only the older rows, and be missing
 *   from the new latest row every reader asks. The backup restore that stacks versions on a live app
 *   (append) is the same kind of write. Each case starts the other write, from outside the
 *   publish's transaction, at the moment the publish inserts its row, gives it time to commit, and
 *   reads the app back when both are done.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-publish-write-lock.test.ts
 *        DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/app-publish-write-lock.test.ts
 * @version-history
 *   2026-12-25 — The setup makes the owner's account; no assertion changed.
 *   2026-12-17 — Initial (security review portion 25, F-34f87f51fd). Red on the code before the app's
 *     write lock, on PostgreSQL only: the operator hide, the access code and unlisting, the audience
 *     and the owner's about text made in the window were missing from version 2; the deleted app came
 *     back as version 2 under alice; the transferred app left version 2 under alice.
 */
import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { exportAppsBackup } from '../../src/services/apps-backup-export.js';
import { parseAppsBackup, restoreAppsBackup } from '../../src/services/apps-backup-import.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { standingAccount } from '../helpers/standing-account.js';

const PG_URL = process.env.DATABASE_URL ?? '';
requirePostgresWhenAsked('app-publish-write-lock');

interface Provider { name: 'sqlite' | 'postgres-kysely'; storage: Storage }
// Opened at collection, so describe.each below sees every provider this run has.
const provs: Provider[] = [{ name: 'sqlite', storage: await createStorage({ provider: 'memory' }) }];
if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });

beforeAll(() => {
  console.info(`[app-publish-write-lock] providers: ${provs.map(p => p.name).join(', ')}`);
});

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => unknown }).close?.();
});

const config = {
  nodeId: 'node-test', baseUrl: 'http://localhost:40458', port: 40458,
  aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false,
} as unknown as AimeatConfig;

const page = (title: string) => Buffer.from('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + `<title>${title}</title></head><body><main>${title}</main></body></html>`, 'utf8');

/** A fresh owner and filename per case, so the cases never share rows on the shared database. */
function names() {
  const tag = randomUUID().slice(0, 8);
  return { owner: `alice${tag}`, ghii: `alice${tag}@node-test`, file: `lock-${tag}.html` };
}

function publish(storage: Storage, n: ReturnType<typeof names>, title: string) {
  return publishApp(storage, config, {
    ownerName: n.owner, ownerGhii: n.ghii, callerGaii: n.ghii,
    filename: n.file, data: page(title), mimeType: 'text/html',
    requested: { name: 'Lock', description: 'An app the write-lock test publishes.' },
    source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  });
}

/**
 * Publish version 2 while `meanwhile` runs: it starts when the publish inserts its row, in the async
 * context of the test (outside the publish's transaction, as another request would be), and has
 * 400 ms to commit before the insert goes on. Answers once both have finished.
 */
async function publishWhile(storage: Storage, n: ReturnType<typeof names>, meanwhile: (s: Storage) => Promise<unknown>) {
  const { raced, other } = racedAtInsert(storage, meanwhile);
  const out = await publish(raced, n, 'v2');
  await other();
  return out;
}

/** `storage` with createApp starting `meanwhile` (once) and waiting up to 400 ms for it to commit. */
function racedAtInsert(storage: Storage, meanwhile: (s: Storage) => Promise<unknown>) {
  const outside = new AsyncResource('another-request');
  let other: Promise<unknown> | undefined;
  const raced = new Proxy(storage, {
    get(target, prop, receiver) {
      if (prop === 'createApp') {
        return async (record: Parameters<Storage['createApp']>[0]) => {
          if (!other) {
            other = outside.runInAsyncScope(() => meanwhile(storage));
            await Promise.race([other, new Promise(r => setTimeout(r, 400))]);
          }
          return target.createApp(record);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { raced, other: () => other };
}

async function setup(storage: Storage) {
  const n = names();
  await standingAccount(storage, n.owner);
  const first = await publish(storage, n, 'v1');
  if ('refusal' in first) throw new Error(JSON.stringify(first.refusal));
  return n;
}

describe.each(provs.map(p => [p.name, p] as const))('%s', (_name, given) => {
  const prov = () => given;

  it('an operator hide that commits while the publish stores its version is on the new version', async () => {
    const { storage } = prov();
    const n = await setup(storage);
    await publishWhile(storage, n, s => s.setAppOperatorHidden(n.ghii, n.file, true, { by: 'op@node-test', reason: 'abuse' }));
    const live = await storage.getApp(n.ghii, n.file);
    expect(live?.versionNumber).toBe(2);
    expect(live?.operatorHidden).toBe(true);
    expect(live?.operatorHideReason).toBe('abuse');
  });

  it('an access code, an unlisting and an audience set in the window stay', async () => {
    const { storage } = prov();
    const n = await setup(storage);
    await publishWhile(storage, n, async s => {
      await s.updateAppAccessCode(n.ghii, n.file, 'SECRET42');
      await s.setAppListing(n.ghii, n.file, 'unlisted');
      await s.setAppAccess(n.ghii, n.file, 'signed-in');
    });
    const live = await storage.getApp(n.ghii, n.file);
    expect(live?.versionNumber).toBe(2);
    expect(live?.accessCode).toBe('SECRET42');
    expect(live?.parked).toBe(true);
    expect(live?.access).toBe('signed-in');
  });

  it('the owner\'s about text written in the window stays on the new version', async () => {
    const { storage } = prov();
    const n = await setup(storage);
    await publishWhile(storage, n, s => s.updateAppMeta(n.ghii, n.file, { about: { text: 'Written meanwhile', lang: 'en' }, marks: { badge: false } }));
    const live = await storage.getApp(n.ghii, n.file);
    expect(live?.versionNumber).toBe(2);
    expect(live?.manifest.about).toMatchObject({ text: 'Written meanwhile' });
    expect(live?.manifest.marks).toMatchObject({ badge: false });
  });

  it('an app deleted in the window does not come back as the new version', async () => {
    const { storage } = prov();
    const n = await setup(storage);
    await publishWhile(storage, n, s => s.deleteApp(n.ghii, n.file));
    expect(await storage.getApp(n.ghii, n.file)).toBeNull();
    expect(await storage.listAppVersionSummaries(n.ghii, n.file)).toEqual([]);
  });

  it('an app transferred in the window leaves no version under the former owner', async () => {
    const { storage } = prov();
    const n = await setup(storage);
    const bob = `bob${n.owner.slice(5)}`;
    const out = await publishWhile(storage, n, s => s.moveAppOwnership({ ownerGhii: n.ghii, filename: n.file }, { ownerGhii: `${bob}@node-test`, ownerName: bob }));
    expect(await storage.getApp(n.ghii, n.file)).toBeNull();
    const moved = await storage.getApp(`${bob}@node-test`, n.file);
    // The publish either stored its version before the move (and it moved with the app) or found
    // the app gone and stored nothing; never a version left behind under alice.
    if ('refusal' in out) expect(out.refusal.code).toBe('APP_CHANGED');
    else expect(moved?.versionNumber).toBe(2);
    expect(moved?.ownerName).toBe(bob);
  });

  it('a backup stacked on the app keeps an operator hide and an access code made while it stores', async () => {
    const { storage } = prov();
    const n = await setup(storage);
    const backup = await exportAppsBackup(storage, config, { owner: n.owner, ownerGhii: n.ghii, exportedAt: new Date().toISOString() });
    const parsed = await parseAppsBackup(backup.buffer);
    const { raced, other } = racedAtInsert(storage, async s => {
      await s.setAppOperatorHidden(n.ghii, n.file, true, { by: 'op@node-test', reason: 'abuse' });
      await s.updateAppAccessCode(n.ghii, n.file, 'SECRET42');
    });
    const summary = await restoreAppsBackup(raced, { owner: n.owner, ownerGhii: n.ghii, parsed, selections: [{ filename: n.file, conflict: 'append' }], config });
    await other();
    expect(summary.errors).toEqual([]);
    expect(summary.apps_appended).toEqual([n.file]);
    const live = await storage.getApp(n.ghii, n.file);
    expect(live?.versionNumber).toBe(2);
    expect(live?.operatorHidden).toBe(true);
    expect(live?.accessCode).toBe('SECRET42');
  });

  it('use kept: a settings write with no publish running is stored at once, and a later publish keeps it', async () => {
    const { storage } = prov();
    const n = await setup(storage);
    expect(await storage.setAppListing(n.ghii, n.file, 'unlisted')).toBe(true);
    expect(await storage.updateAppAccessCode(n.ghii, n.file, 'CODE1234')).toBe(true);
    expect(await storage.updateAppMeta(n.ghii, n.file, { about: { text: 'Kept', lang: 'en' } })).toBe(true);
    const before = await storage.getApp(n.ghii, n.file);
    expect(before?.parked).toBe(true);
    expect(before?.accessCode).toBe('CODE1234');
    const out = await publish(storage, n, 'v2');
    if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
    const live = await storage.getApp(n.ghii, n.file);
    expect(live?.versionNumber).toBe(2);
    expect(live?.parked).toBe(true);
    expect(live?.accessCode).toBe('CODE1234');
    expect(live?.manifest.about).toMatchObject({ text: 'Kept' });
  });
});
