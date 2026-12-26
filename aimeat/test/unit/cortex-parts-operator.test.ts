/**
 * @file test/unit/cortex-parts-operator.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description With cortex.private_parts on, the parts of a public cortex that an operator activated close
 *   when its account sets the cortex private (services/cortex/parts.ts moveCortexParts, partHolders).
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-parts-operator.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import { activateCortex, installCortex, removeCortex } from '../../src/services/cortex/lifecycle.js';
import { setCortexVisibility } from '../../src/services/cortex/visibility.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const N = 'parts-node-001';
const MANIFEST = ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', '  name: diary', '  namespace: community', '  visibility: public', 'spec:', '  version: "1.0.0"', '  components:',
    '    - type: seed-data', '      entries:', '        - key: diary.start', '          value: { text: "alice only" }',
    '    - type: prompt', '      name: ask', '      content: "alice prompt"', '      variables: []', ''].join('\n');
const who = (name: string, isOperator = false) => ({ ownerName: name, gaii: name, identity: `${name}@${N}`, isOperator });

describe('a public cortex set private, with cortex.private_parts on', () => {
    let db: SqliteStorage;
    let storage: Storage;
    let config: AimeatConfig;
    beforeEach(async () => {
        db = new SqliteStorage(':memory:');
        storage = db as unknown as Storage;
        config = { ...loadConfig().config, nodeId: N, cortexPrivateParts: true };
        for (const name of ['alice', 'root']) await db.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: name === 'root' ? ['owner', 'operator'] : ['owner'], createdAt: '2026-12-01T00:00:00.000Z' } as never);
    });
    afterEach(() => { db.close(); });

    const openAfter = async (activator: ReturnType<typeof who>): Promise<string[]> => {
        const made = await installCortex({ storage, config }, who('alice'), { manifest: MANIFEST, libs: {} } as never);
        if (!made.ok) throw new Error(JSON.stringify(made.refusal));
        await setCortexVisibility({ storage, config }, 'diary', 'public');
        const on = await activateCortex({ storage, config }, activator, 'diary');
        if (!on.ok) throw new Error(JSON.stringify(on.refusal));
        await setCortexVisibility({ storage, config }, 'diary', 'private');
        const open: string[] = [];
        for (const owner of ['alice', `alice@${N}`, 'root', `root@${N}`]) {
            for (const r of await storage.listMemory(owner)) if (r.tags?.includes('diary') && r.visibility === 'public') open.push(`${owner} ${r.key}`);
        }
        return open;
    };

    it('activated by its own account: no part stays public', async () => {
        expect(await openAfter(who('alice'))).toEqual([]);
    });
    it('activated by an operator: no part stays public', async () => {
        expect(await openAfter(who('root', true))).toEqual([]);
    });
    it('an uninstall by its account leaves the operator no part, and a seed the operator changed stays theirs', async () => {
        config.cortexPrivateParts = false;
        await installCortex({ storage, config }, who('alice'), { manifest: MANIFEST, libs: {} } as never);
        await activateCortex({ storage, config }, who('root', true), 'diary');
        const left = async () => (await storage.listMemory('root')).filter(r => r.tags?.includes('diary')).map(r => r.key).sort();
        expect(await left()).toEqual(['__cortex__/diary/prompts/ask', 'diary.start']);
        const seed = (await storage.getMemory('root', 'diary.start'))!;
        await storage.setMemory({ ...seed, value: { text: 'mine now' }, updatedAt: '2030-01-01T00:00:00.000Z' });
        await removeCortex(storage, (await storage.getCortexExtension('diary'))!, { gaii: 'alice', identity: `alice@${N}` });
        expect(await left()).toEqual(['diary.start']);
        expect((await storage.getMemory('root', 'diary.start'))!.value).toEqual({ text: 'mine now' });
    });
    it('and the erasure of its account takes the prompt that holds its text', async () => {
        await installCortex({ storage, config }, who('alice'), { manifest: MANIFEST, libs: {} } as never);
        await setCortexVisibility({ storage, config }, 'diary', 'public');
        await activateCortex({ storage, config }, who('root', true), 'diary');
        expect(await storage.getMemory('root', '__cortex__/diary/prompts/ask')).not.toBeNull();
        await storage.deleteOwner('alice');
        expect(await storage.getMemory('root', '__cortex__/diary/prompts/ask')).toBeNull();
    });
});
