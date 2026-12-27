/**
 * @file home-peer-tier.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tier of a person's home computer (services/federation-record/tiers.ts `home`): messages,
 *   the public offering and calls cross the link; memory copies, payments, broadcasts and sign-ins do
 *   not, and no flag edit adds them. A home computer is never asked as if it were one of the network's
 *   servers: it relays for nobody and it holds no agents another node looks up by guessing.
 * @usage pnpm exec vitest run test/unit/home-peer-tier.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an online AIMEAT).
 */
import { describe, it, expect } from 'vitest';
import {
  deriveTierFlags, tierCeiling, clampFlagsToTier, coerceTier, tierRank, isHomePeer, type TierFlags,
} from '../../src/services/federation-record/tiers.js';
import { linkRefusal } from '../../src/services/federation/work/send.js';
import { discoverPeerRooms } from '../../src/services/realtime/relay.js';
import { standingOf } from '../../src/services/federation-admin/overview.js';
import type { PeerOriginSource } from '../../src/services/peer/origin.js';
import en from '../../locales/en.json' with { type: 'json' };
import fi from '../../locales/fi.json' with { type: 'json' };
import es from '../../locales/es.json' with { type: 'json' };
import type { PeerInfo } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const ALL_ON: TierFlags = {
  shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true,
  allowSettlement: true, peerMode: 'federation', allowFederatedAuth: true, federationAuthScopes: ['memory:read'],
};

describe('the operator\'s Federation page', () => {
  it('does not call the federation degraded when a home computer is off', () => {
    const p = (tier: string, status: string) => ({ tier, status }) as unknown as PeerInfo;
    expect(standingOf([p('member', 'active'), p('home', 'offline')], 0, 0)).toBe('linked');
    expect(standingOf([p('member', 'offline'), p('home', 'active')], 0, 0)).toBe('degraded');
    expect(standingOf([p('home', 'offline')], 1, 0)).toBe('waiting');
    expect(standingOf([], 0, 0)).toBe('alone');
  });

  it('has words for every way a peer can arrive', () => {
    // The Record is what makes a new source fail the type check of this file until it is listed here.
    const sources: Record<PeerOriginSource, true> = {
      'package-grant': true, 'package-sale': true, 'package-seller': true, 'sale-repository': true,
      'install-set-repository': true, 'home-computer': true, 'home-link': true,
    };
    for (const locale of [en, fi, es]) {
      const words = locale.admin.fed.peers as Record<string, string>;
      for (const s of Object.keys(sources)) expect(words[`origin_${s.replace(/-/g, '_')}`], s).toBeTruthy();
    }
  });
});

describe('the home tier', () => {
  it('opens messages, the public offering and calls, and nothing else', () => {
    expect(deriveTierFlags('home')).toEqual({
      shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
      allowSettlement: false, peerMode: 'private', allowFederatedAuth: false, federationAuthScopes: [],
    });
  });

  it('is its own ceiling, so no edit opens payments, memory copies or sign-ins', () => {
    expect(tierCeiling('home')).toEqual(deriveTierFlags('home'));
    expect(clampFlagsToTier('home', ALL_ON)).toEqual(deriveTierFlags('home'));
  });

  it('is a real tier, below visiting, so a suspend notice never raises it', () => {
    expect(coerceTier('home')).toBe('home');
    expect(tierRank('home')).toBeGreaterThan(tierRank('contact'));
    expect(tierRank('home')).toBeLessThan(tierRank('visiting'));
  });

  it('is what isHomePeer reads', () => {
    expect(isHomePeer({ tier: 'home' })).toBe(true);
    for (const tier of ['contact', 'visiting', 'member', 'genesis', undefined] as const) expect(isHomePeer({ tier })).toBe(false);
  });
});

describe('a home computer is not one of the network\'s servers', () => {
  const home = { nodeId: 'home-1', url: 'http://127.0.0.1:9/v1/home/home-1', status: 'active', tier: 'home', ...deriveTierFlags('home') } as PeerInfo;

  it('is not asked for its public rooms', async () => {
    // Port 9 answers nothing: a round that asked it would log a failure and still answer []. The
    // round counter is the evidence: no peer is left to ask, so the answer comes without a round.
    expect(await discoverPeerRooms('rooms-node', new Map([['home-1', home]]))).toEqual([]);
  });

  it('refuses a paid request before anything is held, and takes a free one', () => {
    const deps = { config: { nodeId: 'online' } as AimeatConfig, storage: {} as Storage, peers: new Map([['home-1', home]]) };
    expect(linkRefusal(deps, 'home-1')).toBeNull();
    expect(linkRefusal(deps, 'home-1', 'request', 5)).toMatchObject({ status: 403, code: 'POLICY_DENIED' });
    expect(linkRefusal(deps, 'home-1', 'request', 0)).toBeNull();
  });
});
