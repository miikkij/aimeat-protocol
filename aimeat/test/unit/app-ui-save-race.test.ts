/**
 * @file test/unit/app-ui-save-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two saves of one app's layout at the same moment (services/app-ui-service/ui-service.ts).
 *   Both read the same version, both were told the same new version, and the second one's
 *   `replaced_version` named the version before the first one, so the undo it offers dropped the first
 *   save. Each save now answers the version storage gave it and the one it archived. A single
 *   save, a restore and a save after a removal work as before. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-ui-save-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { mosaicKey } from '../../src/services/app-ui/keys.js';
import { AppUiService } from '../../src/services/app-ui-service/ui-service.js';
import type { Storage } from '../../src/storage/interface.js';
import { twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('app-ui-save-race');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const FILE = 'shop.html';
const config = { ...loadConfig({}).config, nodeId: 'app-ui-race', aiProvenance: false } as AimeatConfig;
const layout = (title: string) => ({ v: 1, look: 'vivid', blocks: [{ id: 'top', component: 'hero', props: { title } }] });

/** The service over a storage where the first `n` reads of the layout wait for each other, as two saves that meet do. */
function meeting(real: Storage, n: number): AppUiService {
  let waiting: Array<() => void> = [];
  let left = n;
  const storage = new Proxy(real, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== 'function') return value;
      if (prop !== 'getMemory') return (value as (...a: unknown[]) => unknown).bind(target);
      return async (owner: string, key: string) => {
        const found = await target.getMemory(owner, key);
        if (key === mosaicKey(FILE) && left > 0) {
          left--;
          if (left === 0) { waiting.forEach(go => go()); waiting = []; } else await new Promise<void>(go => { waiting.push(go); });
        }
        return found;
      };
    },
  });
  return new AppUiService(storage, config);
}

describe.each(names)('saves of one layout: %s', which => {
  const at = () => ({ storage: storageOf(which), owner: `alice${randomUUID().slice(0, 8)}@app-ui-race` });
  const titleOf = (value: unknown): string => (JSON.parse(value as string) as ReturnType<typeof layout>).blocks[0]!.props.title;

  it('FAILURE: two saves at the same moment answer two versions, and the later one names the earlier as replaced', async () => {
    const { storage, owner } = at();
    await new AppUiService(storage, config).write(owner, FILE, layout('first'));
    const svc = meeting(storage, 2);
    const both = await Promise.all([svc.write(owner, FILE, layout('from alice')), svc.write(owner, FILE, layout('from her agent'))]);

    expect(both.map(r => r.version).sort()).toEqual([2, 3]);
    expect(both.map(r => r.replaced_version).sort()).toEqual([1, 2]);
    const last = both[0].version === 3 ? 'from alice' : 'from her agent';
    const earlier = last === 'from alice' ? 'from her agent' : 'from alice';
    expect(titleOf((await storage.getMemory(owner, mosaicKey(FILE)))!.value)).toBe(last);
    // The undo that the later save offers brings the earlier save back.
    await svc.restore(owner, FILE, 2);
    expect((await svc.read(owner, FILE)).layout!.blocks[0]!.props!.title).toBe(earlier);
  });

  it('FAILURE: two first saves at the same moment answer two versions', async () => {
    const { storage, owner } = at();
    const svc = meeting(storage, 2);
    const both = await Promise.all([svc.write(owner, FILE, layout('one')), svc.write(owner, FILE, layout('two'))]);
    expect(both.map(r => r.version).sort()).toEqual([1, 2]);
    expect(both.map(r => r.replaced_version).sort()).toEqual([1, null]);
    expect((await svc.versions(owner, FILE)).map(v => v.version)).toEqual([1]);
  });

  it('EDGE: a save after a removal keeps the earlier versions and answers the version the layout has', async () => {
    const { storage, owner } = at();
    const svc = new AppUiService(storage, config);
    await svc.write(owner, FILE, layout('first'));
    await svc.write(owner, FILE, layout('second'));
    await svc.remove(owner, FILE);
    const back = await svc.write(owner, FILE, layout('third'));
    expect(back.replaced_version).toBeNull();
    expect(back.version).toBe((await svc.read(owner, FILE)).version);
    expect((await svc.versions(owner, FILE)).map(v => v.version)).toEqual([2, 1]);
  });

  it('USE KEPT: a save, a second save and a restore answer as before', async () => {
    const { storage, owner } = at();
    const svc = new AppUiService(storage, config);
    expect(await svc.write(owner, FILE, layout('first'))).toEqual({ version: 1, replaced_version: null });
    expect(await svc.write(owner, FILE, layout('second'))).toEqual({ version: 2, replaced_version: 1 });
    expect(await svc.restore(owner, FILE, 1)).toEqual({ version: 3, replaced_version: 2 });
    expect((await svc.read(owner, FILE)).layout!.blocks[0]!.props!.title).toBe('first');
    expect(await storage.getMemory(owner, mosaicKey(FILE))).toMatchObject({ tags: ['atelier', 'mosaic'], trackable: true, ttlHours: null, version: 3 });
  });
});
