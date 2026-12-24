/**
 * @file test/unit/network-partner-tags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which tags of another node open a capability limited to a tag here (security review portion
 *   47): the tags this node's own networks give always do; a tag that a partner network gave its member
 *   does only when this node's operator named that network (federation.partner_tag_networks). What the
 *   partner network's members reach as people of the network (`network`) does not change.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-partner-tags.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { createNetwork, getHubNetwork, issueCredential, saveMembership, type MemberConnection } from '../../src/services/federation/network/store.js';
import { defaultRoles } from '../../src/services/federation/network/documents.js';
import { AGREEMENT_KIND, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { networkWordsFor } from '../../src/services/federation/network/visibility-reach.js';

const HERE = 'aimeat-tags-here'; const HUB = 'aimeat-tags-hub'; const PARTNER_HUB = 'aimeat-tags-partner'; const AGR = 'agr-partnertags1';
let here: Storage;
const config = (partnerTagNetworks: string[] = []) => ({ nodeId: HERE, federationPartnerTagNetworks: partnerTagNetworks });

beforeAll(async () => {
  const make = async () => {
    const st = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    const kp = await generateKeyPair();
    await st.setNodeKey(kp.publicKey, kp.privateKey);
    return { st, kp };
  };
  const hub = await make(); const partner = await make(); const me = await make();
  here = me.st;
  const hubCfg = { nodeId: HUB, baseUrl: 'https://hub.test' };
  await createNetwork(hub.st, hubCfg, { id: 'home', name: 'Home', createdBy: 'alice', roles: defaultRoles() });
  const mine = await issueCredential(hub.st, hubCfg, 'home', { nodeId: HERE, nodeUrl: 'https://here.test', publicKey: me.kp.publicKey, role: 'sisainen' });
  const n = (await getHubNetwork(hub.st, 'home'))!;

  const doc: NetworkAgreement = {
    kind: AGREEMENT_KIND, id: AGR, version: 1, valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString(), at: new Date().toISOString(),
    sides: [
      { network: 'home', hub: HUB, hub_url: 'https://hub.test', hub_key: hub.kp.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
      { network: 'theirs', hub: PARTNER_HUB, hub_url: 'https://partner.test', hub_key: partner.kp.publicKey, hub_pq_key: null, map: { sisainen: 'sisainen' } },
    ],
  };
  const text = JSON.stringify(doc);
  const signed = { text, signatures: { [HUB]: { signature: await sign(hub.kp.privateKey, text) }, [PARTNER_HUB]: { signature: await sign(partner.kp.privateKey, text) } } };

  /** A live link the network made, whose node carries the tag `gold`. */
  const link = (nodeId: string, agreement?: string) => ({
    nodeId, nodeUrl: `https://${nodeId}.test`, role: 'sisainen', serial: `s-${nodeId}`, expiresAt: doc.valid_until, at: doc.at, madeByNetwork: true,
    applied: { tier: 'member', flags: { shareCatalogue: true, allowMessaging: true } }, tags: ['gold'], ...(agreement ? { agreement, partnerRole: 'sisainen' } : {}),
  } as unknown as MemberConnection);
  await saveMembership(here, {
    network: 'home', hub: HUB, hubUrl: 'https://hub.test', hubPublicKey: hub.kp.publicKey, role: 'sisainen', serial: mine.member.serial, expiresAt: mine.member.expiresAt, credential: mine.credential,
    rulesVersion: n.rulesVersion, rules: n.rules, revocationsVersion: n.revocationsVersion, revocations: n.revocations, joinedAt: doc.at,
    agreements: [{ id: AGR, signed }], connections: [link('aimeat-own-member'), link('aimeat-partner-member', AGR)],
  } as never);
}, 30_000);

const words = async (node: string, named?: string[]) => [...await networkWordsFor(here, config(named), `bob@${node}`)].sort();

describe('the tags that open a capability here', () => {
  it('the designed use: a member of this node\'s own network reaches what is for its tag', async () => {
    expect(await words('aimeat-own-member')).toEqual(['network', 'tag:gold']);
  });

  it('ATTACK: a tag the partner network gave its member opens nothing limited to that tag here', async () => {
    expect(await words('aimeat-partner-member')).toEqual(['network']);
    expect(await words('aimeat-partner-member', ['theirs@aimeat-another-hub', `home@${HUB}`]), 'another network is named').toEqual(['network']);
  });

  it('a partner network the operator named gives its tags too', async () => {
    expect(await words('aimeat-partner-member', [`theirs@${PARTNER_HUB}`])).toEqual(['network', 'tag:gold']);
  });

  it('the setting is a list from the environment, empty by default', () => {
    vi.stubEnv('AIMEAT_FEDERATION_PARTNER_TAG_NETWORKS', '');
    expect(loadConfig({}).config.federationPartnerTagNetworks).toEqual([]);
    vi.stubEnv('AIMEAT_FEDERATION_PARTNER_TAG_NETWORKS', `theirs@${PARTNER_HUB}, other@aimeat-carol`);
    expect(loadConfig({}).config.federationPartnerTagNetworks).toEqual([`theirs@${PARTNER_HUB}`, 'other@aimeat-carol']);
    vi.unstubAllEnvs();
  });
});
