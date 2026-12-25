/**
 * @file test/unit/surface-layout-cli-replaced-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_surface_layout_set on the CLI promises the version number of the layout the caller
 *   replaced, so putting it back is one call. The handler once asked for the newest kept version after
 *   its write, and when another writer set the page in between, that number was the caller's own layout.
 * @usage cd aimeat && pnpm exec vitest run test/unit/surface-layout-cli-replaced-version.test.ts
 * @version-history
 *   2026-12-25 — Writers at the same moment each name the layout they replaced; the number holds after a removal.
 *   2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { SurfaceLayoutService, type LayoutSubmission } from '../../src/services/surface-layout/service.js';
import { layoutKey } from '../../src/services/surface-layout/keys.js';
import { CONNECT_CLI_TOOLS } from '../../src/tool-dispatch/index.js';

const page = (id: string) => ({ v: 1 as const, blocks: [{ id, key: id }] });

describe('aimeat_surface_layout_set on the CLI', () => {
    it('names the layout this caller replaced, also when another writer sets the page right after', async () => {
        const svc = new SurfaceLayoutService({ commerceEnabled: true } as AimeatConfig, new SqliteStorage(':memory:') as unknown as Storage);
        await svc.write('home', page('home.nameplate'), 'alice', 'admin');

        // The routes a handler can call, over the real service. Bob's write lands right after the PUT.
        const client = {
            put: async (_path: string, body: LayoutSubmission) => {
                const set = await svc.write('home', { v: 1, blocks: body.blocks }, 'alice', 'admin');
                await svc.write('home', page('home.trust'), 'bob', 'admin');
                return { ok: true, data: { layout: set.layout, source: set.source, replaced_version: set.replacedVersion } };
            },
            get: async () => ({ ok: true, data: { versions: (await svc.versions('home', 1)).map(v => ({ version: v.version })) } }),
        };
        const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_surface_layout_set')!;
        const answer = await tool.handler({ client, agentPath: 'helper' } as never, { surface: 'home', blocks: page('home.feed').blocks } as never) as { data: { replaced_version: number } };

        // Alice replaced the page that held home.nameplate, so restoring the number she got brings it back.
        await svc.restore('home', answer.data.replaced_version, 'alice');
        expect((await svc.resolve('home')).layout.blocks.map(b => b.id)).toEqual(['home.nameplate']);
    });

    it('names nothing when the built-in layout was showing: at the first write, and after the stored one was removed', async () => {
        const svc = new SurfaceLayoutService({ commerceEnabled: true } as AimeatConfig, new SqliteStorage(':memory:') as unknown as Storage);
        expect((await svc.write('home', page('home.nameplate'), 'alice', 'admin')).replacedVersion).toBeNull();
        expect((await svc.write('home', page('home.feed'), 'alice', 'admin')).replacedVersion).toBe(1);
        await svc.remove('home', 'alice');
        expect((await svc.write('home', page('home.trust'), 'alice', 'admin')).replacedVersion).toBeNull();

        // The number after a removal still opens the layout it names.
        const after = await svc.write('home', page('home.feed'), 'alice', 'admin');
        await svc.restore('home', after.replacedVersion!, 'alice');
        expect((await svc.resolve('home')).layout.blocks.map(b => b.id)).toEqual(['home.trust']);
    });

    it('two first writes at the same moment: one replaced nothing, the other names the first one', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        const svc = new SurfaceLayoutService({ commerceEnabled: true } as AimeatConfig, storage);
        // Both read before either writes: the first two reads of the layout's key wait for each other.
        const real = storage.getMemory.bind(storage);
        let waiting = 0;
        let open: () => void = () => {};
        const both = new Promise<void>(resolve => { open = resolve; });
        storage.getMemory = async (owner: string, key: string) => {
            const rec = await real(owner, key);
            if (key === layoutKey('home') && waiting < 2) {
                if (++waiting === 2) open();
                await both;
            }
            return rec;
        };
        const [a, b] = await Promise.all([
            svc.write('home', page('home.nameplate'), 'alice', 'admin'),
            svc.write('home', page('home.trust'), 'bob', 'admin'),
        ]);
        const numbers = [a.replacedVersion, b.replacedVersion];
        expect(numbers.filter(n => n === null)).toHaveLength(1);

        const first = a.replacedVersion === null ? 'home.nameplate' : 'home.trust';
        await svc.restore('home', numbers.find(n => n !== null)!, 'alice');
        expect((await svc.resolve('home')).layout.blocks.map(x => x.id)).toEqual([first]);
    });
});
