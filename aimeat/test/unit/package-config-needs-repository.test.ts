/**
 * @file test/unit/package-config-needs-repository.test.ts
 * @description The questions of a set pulled from the package repository the settings name
 *   (services/packages/compose/package-config-needs.ts): its packages are named by their group ids
 *   there, which this node does not hold, so they are read from the repository as a preview, and each
 *   question is keyed by the group id the set names. Found on aimeat.io on 2026-12-04, where every
 *   package of such a set answered NOT_FOUND and the set asked nothing.
 * @usage pnpm exec vitest run test/unit/package-config-needs-repository.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';

const REPO = { packageRepositoryUrl: 'https://repo.example', packageRepositoryNodeId: 'repo-node', packageRepositoryPublicKey: 'A'.repeat(43) + '=' };
const MANIFEST = ['metadata:', '  name: tool', '  version: 1.0.0', '  description: d', '  author: maker',
    'config:', '  api_base:', '    type: string', '    required: true', 'actions:', '  - id: run', '    method: POST', '    path: /run', '    script: run.js'].join('\n');

const pulled = vi.fn(async (_deps: unknown, _caller: unknown, input: { groupId: string; repository?: boolean; preview?: boolean }) => ({
    ok: true, applied: false, reason: 'preview',
    upstream: { version: 'v2', groupId: input.groupId, node: 'repo-node' },
    parsed: { components: [{ id: 'tool', type: 'extension', label: 'Tool', content: JSON.stringify({ manifest: MANIFEST, scripts: { 'run.js': 'export default async () => ({})' } }), contentHash: 'h', dependencies: [] }] },
}));
vi.mock('../../src/services/packages/peer/package-pull.js', () => ({ pullPackage: pulled }));

const { packageConfigNeeds } = await import('../../src/services/packages/compose/package-config-needs.js');

const bundle = JSON.stringify({ spec: 'aimeat.install-bundle/1', name: 'Set', packages: [{ group_id: 'tool::maker' }], organisms: [], agents: [] });
const setCopy = {
    packageGroupId: 'set::bob', name: 'set', author: 'bob', authorGhii: 'bob@node', version: 'v1', status: 'published', visibility: 'private',
    description: '', category: 'other', tags: [], manifest: '{}', changelog: '', createdAt: '', updatedAt: '', id: 'x',
    components: [{ id: 'bundle', type: 'memory', label: 'Bundle', content: bundle, contentHash: 'h', dependencies: [] }],
    upstream: { node: 'repo-node', groupId: 'set::maker', version: 'v1', url: 'https://repo.example', publicKey: REPO.packageRepositoryPublicKey },
} as unknown as PackageRecord;
const storage = { getLatestPublished: async (g: string) => (g === 'set::bob' ? setCopy : null) } as unknown as Storage;
const config = { nodeId: 'here', ...REPO, extensionMaxCodeSizeKb: 512, encryptionKey: null } as unknown as AimeatConfig;

describe('config needs of a set from the package repository', () => {
    it('reads its package from the repository and keys the question by the group id the set names', async () => {
        const r = await packageConfigNeeds(storage, config, { owner: 'bob', isOperator: false }, 'set::bob');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.problems).toEqual([]);
        expect(pulled).toHaveBeenCalledWith(expect.anything(), { owner: 'bob', isOperator: false }, { groupId: 'tool::maker', repository: true, preview: true });
        expect(r.questions.map(q => `${q.package} ${q.component}.${q.field}`)).toEqual(['tool::maker tool.api_base']);
    });
});
