/**
 * @file test/unit/consent-organism-member-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A consent a member gave to an organism as a member ends when the membership ends, for
 *   every key, on a real SQLite store (decision 9 of 2026-12-13). Red before: checkConsentForRead
 *   honoured an organism consent outside packages/ after its giver left. The once-only start step stamps
 *   the consents given before the rule; the ones it cannot place are kept and named on the Security page.
 *   Use kept: a member reads while the giver is a member; a consent a person outside the organism gave
 *   keeps opening what it names.
 * @usage cd aimeat && pnpm exec vitest run test/unit/consent-organism-member-end.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision 9 of 2026-12-13).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { checkConsentForRead } from '../../src/services/consent/consent.js';
import { grantConsent, ensureConsentGranted } from '../../src/services/consent/write.js';
import {
  stampOrganismConsentsOnce, ORGANISM_CONSENT_STAMP_STEP_KEY, ORGANISM_CONSENT_GIVER_UNKNOWN_TYPE,
} from '../../src/services/consent/organism-member-stamp.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';

const N = 'n';
const ORG = 'org-d9';
const BOB = `bob@${N}`;
const CAROL = `carol@${N}`;
const DAVE = `dave@${N}`;

describe('an organism consent ends with the membership it was given under (decision 9 of 2026-12-13)', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, publishGate: 'off' };
    const now = new Date().toISOString();
    for (const name of ['bob', 'carol', 'dave']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: DAVE, createdBy: DAVE, owners: [DAVE],
      admins: [DAVE], members: [DAVE, BOB], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    for (const [name, role] of [['dave', 'creator'], ['bob', 'member']]) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now } as OrganismMembershipRecord);
    }
  });
  afterEach(() => storage.close());

  /** dave, an active member, reads `key` of `owner`, kept private. */
  const daveReads = async (owner: string, key: string) => (await checkConsentForRead(storage, key, owner, DAVE, 'private')).allowed;
  /** What a leave does to the membership row (services/organism/lifecycle.ts leaveOrganism). */
  const bobLeaves = () => storage.deleteMembership('m-bob');
  const grantAs = async (owner: string, dataPattern: string) => {
    const out = await grantConsent({ storage, config }, { ownerGaii: owner, scopes: [], roles: ['owner'] }, {
      recipient: `organism.${ORG}`, dataPattern, purpose: 'share with the team', scope: 'local',
    });
    expect(out.ok).toBe(true);
  };

  it('a consent a member gave through POST /v1/consent stops opening a key outside packages/ when the member leaves', async () => {
    await grantAs(BOB, 'notes/*');
    expect(await daveReads(BOB, 'notes/a')).toBe(true);
    await bobLeaves();
    expect(await daveReads(BOB, 'notes/a')).toBe(false);
  });

  it('a workspace contribution share ends with the membership too', async () => {
    const pattern = `organism.${ORG}.w.ws1.**`;
    await ensureConsentGranted({ storage, config }, BOB, { ownerGaii: BOB, dataPattern: pattern, recipient: `organism.${ORG}`, purpose: 'workspace-contribution' });
    expect(await daveReads(BOB, `organism.${ORG}.w.ws1.docs.d1.draft`)).toBe(true);
    await bobLeaves();
    expect(await daveReads(BOB, `organism.${ORG}.w.ws1.docs.d1.draft`)).toBe(false);
  });

  it('use kept: a consent a person outside the organism gave keeps opening what it names', async () => {
    await grantAs(CAROL, 'notes/*');
    expect(await daveReads(CAROL, 'notes/a')).toBe(true);
    await bobLeaves();
    expect(await daveReads(CAROL, 'notes/a')).toBe(true);
  });

  it('use kept: a member who rejoins shares again as a member', async () => {
    await grantAs(BOB, 'notes/*');
    await bobLeaves();
    await storage.createMembership({ id: 'm-bob-2', organismId: ORG, ghii: 'bob', role: 'member', status: 'active', joinedAt: new Date().toISOString() } as OrganismMembershipRecord);
    expect(await daveReads(BOB, 'notes/a')).toBe(true);
  });

  describe('the consents given before the rule', () => {
    const plant = (owner: string, dataPattern: string, purpose = 'probe') => storage.createConsent({
      id: randomUUID(), ownerGaii: owner, dataPattern, recipient: `organism.${ORG}`, purpose,
      scope: 'local', expires: null, status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
    });

    it('a member\'s consent is stamped at start and ends when the member leaves', async () => {
      await plant(BOB, 'notes/*');
      const out = await stampOrganismConsentsOnce(storage, config);
      expect(out).toMatchObject({ ran: true, asMember: 1, unknown: 0 });
      expect(await daveReads(BOB, 'notes/a')).toBe(true);
      await bobLeaves();
      expect(await daveReads(BOB, 'notes/a')).toBe(false);
      expect(await storage.getMemory(`system@${N}`, ORGANISM_CONSENT_STAMP_STEP_KEY)).not.toBeNull();
      expect(await stampOrganismConsentsOnce(storage, config)).toEqual({ ran: false });
    });

    it('use kept: a consent whose giver is no member now is kept as it was and named on the Security page', async () => {
      const kept = await plant(CAROL, 'notes/*');
      const out = await stampOrganismConsentsOnce(storage, config);
      expect(out).toMatchObject({ ran: true, asMember: 0, unknown: 1 });
      expect(await daveReads(CAROL, 'notes/a')).toBe(true);
      expect((await storage.getConsent(kept.id))?.metadata).toMatchObject({ givenAsMember: false });
      const incidents = (await listSecurityIncidents(storage, config)).items.filter(i => i.type === ORGANISM_CONSENT_GIVER_UNKNOWN_TYPE);
      expect(incidents).toHaveLength(1);
      expect(incidents[0].detail).toContain(kept.id);
    });

    it('the Security page names the incident and says the consents stay open, in English, Finnish and Spanish', async () => {
      for (const lang of ['en', 'fi', 'es']) {
        const words = JSON.parse(readFileSync(new URL(`../../locales/${lang}.json`, import.meta.url), 'utf8')) as Record<string, any>;
        const incidents = words.admin.security.incidents;
        expect(typeof incidents.type[ORGANISM_CONSENT_GIVER_UNKNOWN_TYPE]).toBe('string');
        expect(incidents.detail[ORGANISM_CONSENT_GIVER_UNKNOWN_TYPE]).toContain('{count}');
      }
    });

    it('a workspace contribution share of a giver who already left is placed by its route and ends', async () => {
      await plant(BOB, `organism.${ORG}.w.ws1.**`, 'workspace-contribution');
      await bobLeaves();
      const out = await stampOrganismConsentsOnce(storage, config);
      expect(out).toMatchObject({ ran: true, asMember: 1, unknown: 0 });
      expect(await daveReads(BOB, `organism.${ORG}.w.ws1.docs.d1.draft`)).toBe(false);
    });
  });
});
