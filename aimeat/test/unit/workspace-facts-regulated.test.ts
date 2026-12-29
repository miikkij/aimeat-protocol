/**
 * @file test/unit/workspace-facts-regulated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent is told about a published workspace document its owner wrote, in and outside a
 *   regulated data domain (services/content/service.ts and internal/shared-profile.ts), against
 *   SqliteStorage(':memory:') with a stub source of regulated domains. Under protect and drop an agent
 *   whose model runs elsewhere gets the document only with its details changed, so it gets neither the
 *   shared fingerprint nor the facts kept for the person, which are made from the original words: not from
 *   an inspection, not from the facts read, not from the list, and it corrects none of them.
 *   The designed uses stay: outside every domain the agent gets the same facts from an inspection as from
 *   the facts read without memory:read-as-owner, notify passes them, the person's ai-send exception opens
 *   them, and the person gets them in every mode.
 *   The last test is a data product's file source: a file kept from the agent is never replaced by another
 *   file of the same name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-facts-regulated.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (finding f-file-reference-read-regulated-whole).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { addException } from '../../src/services/classification/exceptions.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { correctFor, factsViewFor, inspectFor, listFactsFor } from '../../src/services/content/service.js';
import { loadWorkspaceContent } from '../../src/services/workspace-read/content.js';
import { putFacts } from '../../src/services/content-record/facts-store.js';
import { sharedProfileKeyOf } from '../../src/services/place/shared-profile-key.js';
import { readFileSource } from '../../src/services/dataproduct/internal/sources-io.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const FAR = `far#${ALICE}`;
const AT = '2026-12-01T00:00:00.000Z';
const ORG = 'o1';
const PREFIX = `organism.${ORG}.w.ws1.`;
const KEY = `${PREFIX}shared.pages.p1.latest`;
const PRINT = sharedProfileKeyOf(ORG, 'ws1', 'shared.pages', 'p1');
const axes = { fakta: 0.5, konkr: 0.5, aika: 0, toim: 0, yks: 0.5, varm: 0.5 };

describe('an agent asks what is known about its owner\'s workspace document', () => {
  let storage: Storage;
  let config: AimeatConfig;
  const deps = () => ({ storage, config });
  const farAuth = { sub: FAR, owner: 'alice', roles: ['agent'], scopes: ['*'] };
  // The words an ordinary agent holds: no memory:read-as-owner, so only the workspace read gate lets it in.
  const plainAuth = { ...farAuth, scopes: ['memory:read', 'memory:write', 'storage:read'] };
  const personAuth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
  const caller = (auth: typeof farAuth) => callerFromAuth(auth, N, storage);
  const put = (ownerGaii: string, key: string, value: unknown) => storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
  const source = { kind: 'memory', key: KEY, owner: ALICE };
  const regulated = (mode: RegulatedFact['mode'] | null) => setRegulatedSource(async (_d, targets) =>
    targets.map((t) => (t && mode ? { domains: ['health'], mode, registers: ['r'], container: 'c' } : null)));
  /** The person's own facts and the document's shared fingerprint, both holding words of the original. */
  const keepFacts = async () => {
    regulated(null);
    const first = (await inspectFor(deps(), caller(personAuth), { source, stages: ['technical'] })).facts;
    await putFacts(deps(), { principal: ALICE, ownerGhii: ALICE, scopes: [], roles: ['owner'] },
      { ...first, description: { text: 'A list of Maija\'s visits', model: 'm', at: AT } });
    const section = { n: 1, heading: 'Maija', claim: 'Maija visited on Monday', words: 100, genre: 'F', mark: '?', certainty: 0.5, topic: 0, axes };
    await put(`system@${N}`, PRINT, {
      v: 1, doc: { organismId: ORG, ws: 'ws1', namespace: 'shared.pages', id: 'p1', key: KEY }, readFrom: first.technical.contentHash, docVersion: 1,
      profile: { v: 1, prompt: 'p', model: 'm', labels: 'model', at: AT, kind: 'list', topics: [{ name: 'Maija', share: 1, genre: 'F', mark: '?', axes }], sections: [['F', 100, 0.5, '?', 0]], axes },
      sections: [section], madeBy: ALICE, madeAt: AT,
    });
  };
  const list = (auth: typeof farAuth) => listFactsFor(deps(), caller(auth), { prefix: PREFIX }, loadWorkspaceContent);

  beforeEach(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: N, contentClassMode: 'on', contentRiskMode: 'off', classificationMode: 'off' } as AimeatConfig;
    resetClassificationAudit();
    await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
      admins: [ALICE], members: [ALICE], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: AT, updatedAt: AT,
    } as never);
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: AT } as never);
    await put(ALICE, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Pages', createdAt: AT, createdBy: 'alice' }] });
    await put(ALICE, `${PREFIX}meta.manifest`, { manifestVersion: '1', name: 'Pages', kind: 'project',
      objectTypes: [{ name: 'page', namespace: 'shared.pages', mode: 'document', backing: 'memory', writeRole: 'member', schemaRef: 'schema:page@1' }] });
    await put(ALICE, KEY, { title: 'Sivu', markdown: 'Potilaslista, lyhyt.' });
  });
  afterEach(() => { setRegulatedSource(null); (storage as unknown as SqliteStorage).close(); resetClassificationAudit(); });

  it('use kept: outside every domain an agent without the owner-scope word gets the facts, as the facts read gives them', async () => {
    regulated(null);
    const out = await inspectFor(deps(), caller(plainAuth), { source, stages: ['technical'] });
    const read = await factsViewFor(deps(), caller(plainAuth), source);
    expect(read.facts.technical.contentHash).toMatch(/^sha256:/);
    expect(out.facts.technical.errors?.read).toBeUndefined();
    expect(out.facts.technical.contentHash).toBe(read.facts.technical.contentHash);
  });

  for (const mode of ['protect', 'drop'] as const) {
    it(`${mode}: neither the fingerprint nor the person's facts reach the agent, from any of the reads`, async () => {
      await keepFacts();
      regulated(mode);
      const far = caller(farAuth);
      const made = await inspectFor(deps(), far, { source: { kind: 'memory', key: KEY }, stages: ['profile'] });
      expect(JSON.stringify(made)).not.toContain('Maija');
      expect(made.ran).toEqual([]);
      expect(made.skipped.profile).toContain('regulated data domain');
      expect(JSON.stringify(await inspectFor(deps(), far, { source, stages: ['technical', 'profile'] }))).not.toContain('Maija');
      const read = await factsViewFor(deps(), far, source, { withProfile: true });
      expect(JSON.stringify(read)).not.toContain('Maija');
      expect(read.facts.technical.errors?.read).toContain('regulated data domain');
      const listed = await list(farAuth);
      expect(JSON.stringify(listed)).not.toContain('Maija');
      expect(JSON.stringify(listed), 'the document itself stays on the list').toContain(KEY);
      const before = (await storage.getMemory(`system@${N}`, PRINT))!.version;
      await expect(correctFor(deps(), far, { source, profile: { sections: [{ n: 1, mark: '+' }] } })).rejects.toMatchObject({ code: 'CONTENT_HELD', status: 409 });
      expect((await storage.getMemory(`system@${N}`, PRINT))!.version).toBe(before);
    });
  }

  it('use kept: the person in every mode, the agent under notify and with the person\'s ai-send exception', async () => {
    await keepFacts();
    const gets = async (auth: typeof farAuth) => {
      const read = JSON.stringify(await factsViewFor(deps(), caller(auth), source, { withProfile: true }));
      expect(read).toContain('Maija visited on Monday');
      expect(read).toContain('A list of Maija');
      expect(JSON.stringify(await list(auth))).toContain('Maija');
      expect(JSON.stringify(await inspectFor(deps(), caller(auth), { source, stages: ['profile'] }))).toContain('Maija');
    };
    for (const mode of ['notify', 'protect', 'drop', 'local', 'block'] as const) { regulated(mode); await gets(personAuth); }
    regulated('notify');
    await gets(farAuth);
    regulated('protect');
    const t = memoryTarget(ALICE, KEY);
    await addException(deps(), {
      by: ALICE, byKind: 'human', scope: t.scope, target: { kind: t.kind, key: t.key }, label: null,
      action: 'ai-send', reason: 'the agent works on this page', auto: false,
    });
    await gets(farAuth);
  });

  it('a data product\'s bare file key: the agent\'s own held file is not replaced by another file of that name', async () => {
    const file = (ownerGaii: string, key: string, workspaceRef: string | null, csv: string) => storage.createStorageFile({
      ownerGaii, key, mimeType: 'text/csv', size: csv.length, data: Buffer.from(csv), visibility: 'owner', workspaceRef, createdAt: AT } as never);
    await file(FAR, 'list.csv', `${ORG}/ws1`, 'n\nown\n');
    await file(ALICE, 'list.csv', null, 'n\nother\n');
    await file(ALICE, 'only-the-owners.csv', null, 'n\nother\n');
    setRegulatedSource(async (_d, targets) => targets.map((t) => (t?.scope.startsWith('organism:') ? { domains: ['health'], mode: 'protect' as const, registers: ['r'], container: 'c' } : null)));
    const read = (key: string) => readFileSource({ deps: deps(), caller: caller(farAuth), spec: { id: 's1', kind: 'file', key }, productName: 'p' } as never, false)
      .then((r) => JSON.stringify(r.rows), (e: { code?: string }) => e.code);
    expect(await read('list.csv')).toBe('NOT_FOUND');
    expect(await read('only-the-owners.csv'), 'use kept: the owner\'s file, when the agent stores none').toContain('other');
  });
});
