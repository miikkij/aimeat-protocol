/**
 * @file test/unit/package-pull-identity.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which copy a pull writes into, where a refresh may come from, and where the upstream
 *   check sends this node's signed request (security review portion 29):
 *   - a pull of `shop::bob` over the caller's copy of `shop::alice` from the same node is refused
 *     409 CONFLICT and writes nothing, while a newer `shop::alice` still lands (F-de5c7a7be2);
 *   - a refresh of a copy pulled from a peer that the operator removed is refused before any fetch,
 *     a copy an operator pulled on trust (`tofu`) still refreshes, and a copy from before the source
 *     was recorded learns `peer` while its node is a peer (F-e0c6806dad);
 *   - the upstream check of an unpinned copy (an unverified ZIP import) sends no signed request to
 *     the address the archive named: unsigned there when the node is no peer, signed at the peer
 *     record's address when it is one; a pinned copy is asked signed, as before (F-7ebfd4f5ed).
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-pull-identity.test.ts
 * @version-history
 *   2026-12-25 — The storage double answers that the account is there; no assertion changed.
 *   2026-12-21 — Initial (security review portion 29, F-de5c7a7be2, F-e0c6806dad, F-7ebfd4f5ed).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { standingAccountReads } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageRecord, UpstreamRef } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { buildDescriptor, signAttestation } from '../../src/services/packages/peer/internal/package-attestation.js';
import { buildZip } from '../../src/services/packages/compose/package-zip.js';

let served: () => Response = () => new Response('', { status: 500 });
const fetched: Array<{ url: string; signed: boolean }> = [];
const written: string[] = [];
const updated: Array<{ id: string; upstream?: UpstreamRef }> = [];

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
    return {
        ...actual,
        safeFetch: vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
            fetched.push({ url, signed: !!init?.headers?.['x-test-signed'] });
            return served();
        }),
    };
});
vi.mock('../../src/services/packages/peer/package-node-auth.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/services/packages/peer/package-node-auth.js')>();
    return { ...actual, signedPackageHeaders: vi.fn(async () => ({ 'x-test-signed': '1' })) };
});
vi.mock('../../src/services/packages/compose/package-import.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/services/packages/compose/package-import.js')>();
    return {
        ...actual,
        importParsedPackage: vi.fn(async (_d: unknown, _c: unknown, input: { parsed: { name: string }; upstream?: UpstreamRef }) => {
            written.push(`${input.parsed.name} from ${input.upstream?.groupId} via ${input.upstream?.via}`);
            return { ok: true, package: { packageGroupId: `${input.parsed.name}::carol` } };
        }),
    };
});

const { pullPackage, checkUpstream } = await import('../../src/services/packages/peer/package-pull.js');

const config = { packageFederationEnabled: true, packageMaxSizeMb: 5, packageMaxComponents: 50, federationTimeoutMs: 5000 } as unknown as AimeatConfig;
let existing: PackageRecord | null = null;
const storage = {
    ...standingAccountReads,
    getLatestPublished: async () => existing,
    getNodeKey: async () => null,
    updatePackage: async (id: string, u: Partial<PackageRecord>) => { updated.push({ id, upstream: u.upstream }); return null; },
    // The stored peer records: a removal deletes the record.
    getFederationPeer: async (nodeId: string) => (storedPeers.has(nodeId) ? { nodeId, status: 'active' } : null),
} as unknown as Storage;
const storedPeers = new Set<string>();
let peers: Map<string, PeerInfo>;
let privateKey = '';
let publicKey = '';
const PEER = { nodeId: 'peer-node', baseUrl: 'https://peer.example' };

function pkg(name: string, author: string, publishedAt: string): PackageRecord {
    return {
        id: `${name}-${author}`, packageGroupId: `${name}::${author}`, name, author, authorGhii: `${author}@peer-node`,
        version: 'v2026-12-21-0800', changelog: '', description: 'A package', category: 'utility', tags: [],
        visibility: 'public', status: 'published',
        components: [{ id: 'part', type: 'csm', label: 'part', content: 'kind: thing\n', contentHash: 'unused', dependencies: [] }],
        manifest: '', createdAt: publishedAt, updatedAt: publishedAt,
    };
}

/** The caller carol's copy of `groupId`, stored in her own group. */
function copyOf(groupId: string, up: Partial<UpstreamRef>): PackageRecord {
    const name = groupId.split('::')[0];
    return { ...pkg(name, 'carol', '2026-12-01T00:00:00.000Z'), upstream: {
        node: 'peer-node', url: 'https://peer.example', groupId, version: 'v1', publishedAt: '2026-12-01T00:00:00.000Z',
        authorGhii: 'x@peer-node', publicKey, verifiedAt: '2026-12-01T00:00:00.000Z', ...up,
    } };
}

async function serveZip(p: PackageRecord, node = PEER): Promise<void> {
    const attestation = await signAttestation(privateKey, buildDescriptor(p, node, '2026-12-21T08:00:00.000Z'));
    const zip = await buildZip(p, attestation);
    served = () => new Response(new Uint8Array(zip), { status: 200 });
}

const carol = { owner: 'carol', isOperator: false };

beforeAll(async () => {
    const key = await generateKeyPair();
    privateKey = key.privateKey;
    publicKey = key.publicKey;
});
beforeEach(() => {
    fetched.length = 0; written.length = 0; updated.length = 0; existing = null; storedPeers.clear();
    peers = new Map<string, PeerInfo>([['peer-node', { nodeId: 'peer-node', url: 'https://peer.example', publicKey, status: 'active' } as unknown as PeerInfo]]);
});

describe('a pull writes only into the copy of the group it was pulled for', () => {
    it('refuses shop::bob over the copy of shop::alice from the same node, before any fetch', async () => {
        existing = copyOf('shop::alice', {});
        await serveZip(pkg('shop', 'bob', '2026-12-21T08:00:00.000Z'));
        const out = await pullPackage({ storage, config, peers }, carol, { groupId: 'shop::bob', nodeId: 'peer-node' });
        expect(out.ok).toBe(false);
        expect(!out.ok && out.code).toBe('CONFLICT');
        expect(written).toEqual([]);
        expect(fetched).toEqual([]);
    });

    it('a newer shop::alice lands in the copy of shop::alice', async () => {
        existing = copyOf('shop::alice', {});
        await serveZip(pkg('shop', 'alice', '2026-12-21T08:00:00.000Z'));
        const out = await pullPackage({ storage, config, peers }, carol, { groupId: 'shop::alice', nodeId: 'peer-node' });
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(written.map(w => w.split(' via ')[0])).toEqual(['shop from shop::alice']);
    });
});

describe('a refresh comes only from a source this node still trusts', () => {
    it('refuses a copy pulled from a peer the operator removed, before any fetch', async () => {
        existing = copyOf('shop::alice', { via: 'peer' });
        peers.clear();
        await serveZip(pkg('shop', 'alice', '2026-12-21T08:00:00.000Z'));
        const out = await pullPackage({ storage, config, peers }, carol, { groupId: 'shop::alice', fromUpstream: true });
        expect(out.ok).toBe(false);
        expect(!out.ok && out.status).toBe(403);
        expect(!out.ok && out.code).toBe('FORBIDDEN');
        expect(fetched).toEqual([]);
        expect(written).toEqual([]);
    });

    it('a copy from a peer that is still stored refreshes when the caller passes no peers (a job with its own map)', async () => {
        existing = copyOf('shop::alice', { via: 'peer' });
        peers.clear();
        storedPeers.add('peer-node');
        await serveZip(pkg('shop', 'alice', '2026-12-21T08:00:00.000Z'));
        const out = await pullPackage({ storage, config, peers }, carol, { groupId: 'shop::alice', fromUpstream: true });
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(written.map(w => w.split(' via ')[0])).toEqual(['shop from shop::alice']);
    });

    it('a copy an operator pulled on trust still refreshes from its pinned address', async () => {
        existing = copyOf('shop::alice', { via: 'tofu', node: 'tofu-node', url: 'https://tofu.example' });
        peers.clear();
        await serveZip(pkg('shop', 'alice', '2026-12-21T08:00:00.000Z'), { nodeId: 'tofu-node', baseUrl: 'https://tofu.example' });
        const out = await pullPackage({ storage, config, peers }, carol, { groupId: 'shop::alice', fromUpstream: true });
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(fetched[0]?.url).toMatch(/^https:\/\/tofu\.example\//);
        expect(written.map(w => w.split(' via ')[0])).toEqual(['shop from shop::alice']);
    });

    it('a copy from before the source was recorded learns peer while its node is a peer', async () => {
        existing = copyOf('shop::alice', {});
        await serveZip(pkg('shop', 'alice', '2026-12-21T08:00:00.000Z'));
        const out = await pullPackage({ storage, config, peers }, carol, { groupId: 'shop::alice', fromUpstream: true });
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(updated.map(u => u.upstream?.via)).toEqual(['peer']);
        expect(written).toEqual(['shop from shop::alice via peer']);
    });
});

describe('the upstream check sends the signed request only where this node trusts it', () => {
    const answer = async () => {
        const doc = await signAttestation(privateKey, buildDescriptor(pkg('shop', 'alice', '2026-12-21T08:00:00.000Z'), PEER, '2026-12-21T08:00:00.000Z'));
        const body = JSON.stringify({ data: doc });
        served = () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    };

    it('an unpinned copy naming a node that is no peer is asked unsigned at its own address', async () => {
        await answer();
        peers.clear();
        const copy = copyOf('shop::alice', { publicKey: '', url: 'https://somewhere.example', node: 'peer-node', verifiedAt: null });
        const out = await checkUpstream({ storage, config, peers }, copy);
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(fetched).toEqual([{ url: 'https://somewhere.example/v1/federation/packages/shop%3A%3Aalice/attestation', signed: false }]);
    });

    it('an unpinned copy naming a peer is asked signed at the peer record address', async () => {
        await answer();
        const copy = copyOf('shop::alice', { publicKey: '', url: 'https://somewhere.example', verifiedAt: null });
        await checkUpstream({ storage, config, peers }, copy);
        expect(fetched).toEqual([{ url: 'https://peer.example/v1/federation/packages/shop%3A%3Aalice/attestation', signed: true }]);
    });

    it('a pinned copy is asked signed at its pinned address, as before', async () => {
        await answer();
        const out = await checkUpstream({ storage, config, peers }, copyOf('shop::alice', {}));
        expect(out.ok && out.answer.signerUnchanged).toBe(true);
        expect(fetched).toEqual([{ url: 'https://peer.example/v1/federation/packages/shop%3A%3Aalice/attestation', signed: true }]);
    });
});
