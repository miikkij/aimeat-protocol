/**
 * @file test/helpers/site-mirror.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A mirror of a node's site for a unit test: its own store, key and settings, the link both
 *   nodes hold of each other, and the signed request it sends for GET /v1/site/sync. The mirror's request
 *   goes to the unit node over HTTP, so the route, the credential strategy and the answer are the real ones.
 * @structure ORIGIN_URL · MIRROR_ID · linkTo(nodeId, publicKey, url, over?) · SiteMirror · siteMirror(node, peers)
 * @usage
 *   const peers = new Map<string, PeerInfo>();
 *   const node = await provenanceUnitNode((config, storage) => [siteRouter(config, storage, undefined, peers)]);
 *   const mirror = await siteMirror(node, peers);
 *   const feed = await mirror.feed();                 // the feed as the proven mirror gets it
 *   mirror.reachesOrigin(); await mirror.round();     // a real round of services/site/site-sync.ts
 * @version-history
 *   v1.0.0 — 2026-12-31 — Initial (a mirror proves which node it is).
 */
import { vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { FederationPeerRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { SiteService } from '../../src/services/site/site.js';
import { mirrorRequest } from '../../src/services/site/mirror-proof.js';
import { triggerSiteSync, type SiteSyncResult } from '../../src/services/site/site-sync.js';
import type { Answer, ProvenanceUnitNode } from './provenance-unit-node.js';

export const ORIGIN_URL = 'https://origin.test';
export const MIRROR_ID = 'aimeat-mirror-unit';

/** One node's record of the other, as an active member link. */
export function linkTo(nodeId: string, publicKey: string, url: string, over: Partial<FederationPeerRecord> = {}): PeerInfo {
    const at = new Date().toISOString();
    return { nodeId, url, publicKey, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('member'), tier: 'member', ...over } as PeerInfo;
}

export interface SiteMirror {
    storage: Storage;
    config: AimeatConfig;
    keys: { publicKey: string; privateKey: string };
    /** The mirror's own links: one to the unit node, at ORIGIN_URL. */
    links: Map<string, PeerInfo>;
    /** The headers of one signed request for the feed. */
    signed(since?: string): Promise<Record<string, string>>;
    /** The feed as the origin answers this mirror's signed request. */
    feed(since?: string): Promise<Answer>;
    /** Send what the node code fetches from ORIGIN_URL to the unit node; `vi.unstubAllGlobals()` ends it. */
    reachesOrigin(): void;
    /** One round of the mirror's sync job. */
    round(): Promise<SiteSyncResult | null>;
}

/** A mirror that `node` knows as an active member (filed in `peers`), and that knows `node` the same way. */
export async function siteMirror(node: ProvenanceUnitNode, peers: Map<string, PeerInfo>): Promise<SiteMirror> {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const keys = await generateKeyPair();
    await storage.setNodeKey(keys.publicKey, keys.privateKey);
    const config = { ...node.config, nodeId: MIRROR_ID, siteKv: {}, siteLbEnabled: true, siteLbOriginUrl: ORIGIN_URL } as AimeatConfig;
    peers.set(MIRROR_ID, linkTo(MIRROR_ID, keys.publicKey, 'https://mirror.test'));
    const links = new Map([[node.config.nodeId, linkTo(node.config.nodeId, 'the-key-of-the-origin', ORIGIN_URL)]]);
    const site = new SiteService(config, storage);
    const pathOf = (since: string) => `/v1/site/sync?since=${encodeURIComponent(since)}`;
    const signed = async (since = '') => {
        const request = await mirrorRequest(config, storage, links, `${ORIGIN_URL}${pathOf(since)}`, since);
        if (!request.signed) throw new Error(`the mirror did not sign: ${request.code}`);
        return request.headers;
    };
    return {
        storage, config, keys, links, signed,
        async feed(since = '') { return node.call(pathOf(since), { headers: await signed(since) }); },
        reachesOrigin() {
            const real = globalThis.fetch;
            vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
                const address = String(url);
                if (!address.startsWith(ORIGIN_URL)) return real(url, init);
                const answer = await node.call(address.slice(ORIGIN_URL.length), { headers: (init?.headers ?? {}) as Record<string, string> });
                return Response.json(answer.body, { status: answer.status });
            });
        },
        round: () => triggerSiteSync(config, storage, site, links),
    };
}
