/**
 * @file test/unit/classification-copies.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A copy carries the label of what it was copied from (security review portion 51), on a
 *   real SQLite store with classification on for everyone:
 *   - F-7f50abd347: a memory copy whose key has a lower label a person set is refused, and made once
 *     the label is raised;
 *   - F-15a2b6b136: the marked copy of a stored file keeps the file's label, and a file its label
 *     hides from the caller answers as absent, before anything is written.
 *   The designed uses stay: a copy to a key with no label, a copy of an unlabelled file, the owner's
 *   own marked copy of a file hidden from AI.
 * @usage cd aimeat && pnpm exec vitest run test/unit/classification-copies.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { deflateSync, crc32 } from 'node:zlib';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { fileTarget, memoryTarget, setLabel, reviewLabel, type LabelActor } from '../../src/services/classification/labels.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import { carryLabelToCopy, CopyLabelError } from '../../src/services/classification-answer/exits.js';
import { embedProvenance } from '../../src/services/provenance-embed/index.js';
import { versionSourceTargets, recordVersionLabelSource } from '../../src/services/datapackage-record/source-labels.js';
import type { AiProvenanceRecordRow } from '../../src/storage/interface.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const AGENT = `claude#${ALICE}`;
const at = '2026-12-23T10:00:00.000Z';
const person = (ghii: string): LabelActor => ({ principal: ghii, ownerGhii: ghii, ownerName: ghii.split('@')[0]!, kind: 'human' });
const agentAuth = { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: ['storage:read', 'storage:write', 'memory:read', 'memory:write'] };
const ownerAuth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
const PAGE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(Buffer.from([0, 9, 9, 9, 255]))), chunk('IEND', Buffer.alloc(0))]);

describe('a copy carries the label of what it was copied from', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  const deps = () => ({ storage, config });
  const label = async (t: ReturnType<typeof memoryTarget>) => (await storage.getContentLabel(t))?.label ?? null;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, classificationMode: 'all' };
    resetClassificationAudit();
    await hideFromAiOnNode(storage, N);
    for (const name of ['alice', 'bob']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
      await storage.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    }
  });
  afterEach(() => { storage.close(); resetClassificationAudit(); });

  describe('carryLabelToCopy (F-7f50abd347)', () => {
    const from = memoryTarget(BOB, 'plan');
    const to = memoryTarget(AGENT, 'plan');

    it('refuses the copy when a person gave its key a lower label, and says what raises it', async () => {
      await setLabel(deps(), person(BOB), from, { label: 'luottamuksellinen' });
      await setLabel(deps(), person(ALICE), to, { label: 'julkinen' });
      const refused = await carryLabelToCopy(deps(), from, to).then(r => r, (e: unknown) => e);
      expect(refused).toBeInstanceOf(CopyLabelError);
      expect((refused as CopyLabelError).message).toMatch(/"Public".*"Confidential"/);
      expect(await label(to)).toBe('julkinen');
      // The person accepts the waiting suggestion, and the copy may be made.
      await reviewLabel(deps(), person(ALICE), to, { decision: 'accept' });
      expect(await carryLabelToCopy(deps(), from, to)).toEqual({ carried: null });
      expect(await label(to)).toBe('luottamuksellinen');
    });

    it('refuses it also when the source label ranks higher but protects less on a field', async () => {
      const policy = await storage.getMemory(`system@${N}`, 'classification.policy.node');
      const labels = (policy!.value as { policy: { labels: Array<Record<string, unknown>> } }).policy.labels;
      // The highest label is warned about and the one under it hidden: a higher rank, a weaker AI rule.
      for (const l of labels) {
        if (l.id === HIDDEN_LABEL) l.aiVisibility = 'warning';
        if (l.id === 'luottamuksellinen') l.aiVisibility = 'hidden';
      }
      await storage.setMemory({ ...policy!, version: policy!.version + 1 });
      await setLabel(deps(), person(BOB), from, { label: HIDDEN_LABEL });
      await setLabel(deps(), { ...person(ALICE), kind: 'rule' }, to, { label: 'luottamuksellinen' });
      await expect(carryLabelToCopy(deps(), from, to)).rejects.toBeInstanceOf(CopyLabelError);
    });

    it('still labels a copy with no label of its own, and leaves a stricter one as it is', async () => {
      await setLabel(deps(), person(BOB), from, { label: 'luottamuksellinen' });
      expect(await carryLabelToCopy(deps(), from, to)).toEqual({ carried: 'luottamuksellinen' });
      const strict = memoryTarget(AGENT, 'strict');
      await setLabel(deps(), person(ALICE), strict, { label: HIDDEN_LABEL });
      expect(await carryLabelToCopy(deps(), from, strict)).toEqual({ carried: null });
      expect(await label(strict)).toBe(HIDDEN_LABEL);
    });
  });

  describe('the marked copy of a stored file (F-15a2b6b136)', () => {
    const store = (key: string, owner = AGENT) => storage.createStorageFile({
      key, ownerGaii: owner, data: PAGE, mimeType: 'image/png', size: PAGE.length, visibility: 'private', tags: [], createdAt: at, updatedAt: at,
    } as never);
    const embed = (auth: typeof agentAuth, storageKey: string, outputKey?: string) => embedProvenance(deps(), {
      principal: auth.roles.includes('agent') ? AGENT : ALICE, reader: readerFor(deps(), auth),
      storageKey, provenanceIds: ['prov-1'], ...(outputKey ? { outputKey } : {}),
    });
    beforeEach(async () => {
      await storage.createAiProvenance({
        id: 'prov-1', ownerGhii: ALICE, principal: AGENT, contentHash: `sha256:${'a'.repeat(64)}`, generatedAt: at, createdAt: at,
        record: { spec: 'aimeat.provenance/v1', level: 'ai-generated', humanInvolvement: 'none', mediaKind: 'image', generatedAt: at, attestation: { stampedBy: 'principal', observed: false } },
      } as unknown as AiProvenanceRecordRow);
    });

    it('answers a file hidden from the calling AI as absent, and writes no copy', async () => {
      await store('page.png');
      await setLabel(deps(), person(ALICE), fileTarget(AGENT, 'page.png'), { label: HIDDEN_LABEL });
      await expect(embed(agentAuth, 'page.png')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
      expect(await storage.getStorageFile(AGENT, 'page.marked.png')).toBeNull();
    });

    it('puts the source label on the copy before it is stored', async () => {
      await store('page.png');
      await setLabel(deps(), person(ALICE), fileTarget(AGENT, 'page.png'), { label: 'luottamuksellinen' });
      expect((await embed(agentAuth, 'page.png')).storageKey).toBe('page.marked.png');
      expect(await label(fileTarget(AGENT, 'page.marked.png'))).toBe('luottamuksellinen');
    });

    it('refuses an output key a person gave a lower label, and leaves that file as it was', async () => {
      await store('page.png');
      await storage.createStorageFile({ key: 'out.png', ownerGaii: AGENT, data: Buffer.from('old'), mimeType: 'image/png', size: 3, visibility: 'private', tags: [], createdAt: at, updatedAt: at } as never);
      await setLabel(deps(), person(ALICE), fileTarget(AGENT, 'page.png'), { label: 'luottamuksellinen' });
      await setLabel(deps(), person(ALICE), fileTarget(AGENT, 'out.png'), { label: 'julkinen' });
      await expect(embed(agentAuth, 'page.png', 'out.png')).rejects.toMatchObject({ code: 'CLASSIFIED', status: 403 });
      expect((await storage.getStorageFile(AGENT, 'out.png'))!.data.toString()).toBe('old');
    });

    it('a file of a data package version carries the label its rows were built from', async () => {
      const hash = 'b'.repeat(64);
      const key = `datapkg/visits/${hash}/page.png`;
      await storage.createStorageFile({ key, ownerGaii: ALICE, data: PAGE, mimeType: 'image/png', size: PAGE.length, visibility: 'private', tags: [], createdAt: at, updatedAt: at } as never);
      const row = memoryTarget(ALICE, 'visits.source');
      await setLabel(deps(), person(ALICE), row, { label: 'luottamuksellinen' });
      await recordVersionLabelSource(storage, ALICE, 'visits', hash, await versionSourceTargets(deps(), [row]));
      await embed(ownerAuth as never, key, 'shared.png');
      expect(await label(fileTarget(ALICE, 'shared.png'))).toBe('luottamuksellinen');
    });

    it('marks an unlabelled file as before, and the owner marks a file hidden from AI', async () => {
      await store('free.png');
      await embed(agentAuth, 'free.png');
      expect(await storage.getContentLabel(fileTarget(AGENT, 'free.marked.png'))).toBeFalsy();
      expect((await storage.getStorageFile(AGENT, 'free.marked.png'))!.size).toBeGreaterThan(PAGE.length);
      await store('mine.png', ALICE);
      await setLabel(deps(), person(ALICE), fileTarget(ALICE, 'mine.png'), { label: HIDDEN_LABEL });
      await embed(ownerAuth as never, 'mine.png');
      expect(await label(fileTarget(ALICE, 'mine.marked.png'))).toBe(HIDDEN_LABEL);
    });
  });
});
