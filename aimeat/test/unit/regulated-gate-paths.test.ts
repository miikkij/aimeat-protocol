/**
 * @file test/unit/regulated-gate-paths.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI reader outside this server gets of content in a regulated data domain on the
 *   paths that pass the content as it is (services/classification/regulated-gate.ts through the reader),
 *   against SqliteStorage(':memory:') with a stub source of regulated domains:
 *   - F-d7a78859b5: reader.leave() holds back protect and drop content from an outside AI reader unless
 *     the person's 'ai-send' exception opens it, and marks a notify item that leaves;
 *   - C4: a data package version's rows reach an outside AI reader with the details replaced (protect)
 *     or removed (drop), by the path a record read takes; local holds the version back; a stored file's
 *     bytes, gated by reader.show() and then served as they are, are held back under protect or drop;
 *     a node with no regulated domain sees no change and writes no mark;
 *   - C5: a person's 'ai-send' exception opens content to their AI reader, never to an anonymous one;
 *   - F-f8f6bcb3ef: protect and drop replace a detail in a property name too.
 *   The designed uses stay: the person reads and exports whole, show() still passes protect content
 *   protected, the agent's exception still opens it, and the stand-ins keep a record's shape.
 * @usage cd aimeat && pnpm exec vitest run test/unit/regulated-gate-paths.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-14 — Data package rows are protected rather than held back; a node with no
 *     regulated domain is unchanged.
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-d7a78859b5, F-f8f6bcb3ef; coherence review C4, C5).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ContentLabelTarget } from '../../src/storage/interface.js';
import { memoryTarget, fileTarget } from '../../src/services/classification/labels.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { addException } from '../../src/services/classification/exceptions.js';
import { pendingClassificationAudit, resetClassificationAudit } from '../../src/services/classification/audit.js';
import { protectValue } from '../../src/services/classification/internal/pseudonymise.js';
import { hiddenByLabelSources, storedFileShownTo, storedFilesShownTo } from '../../src/services/datapackage-record/source-labels.js';
import { publishPackage, readAllRows } from '../../src/services/datapackage/store.js';
import { loadConfig } from '../../src/config.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const KEY = 'organism.o1.w.ws1.patients.p1';
const config = { classificationMode: 'off' as const, nodeId: N };
const record = { key: KEY, ownerGaii: ALICE, value: { note: 'Call maija@example.com or +358 40 765 4321' } };
const target = (): ContentLabelTarget => memoryTarget(ALICE, KEY);

const agentAuth = { sub: `far#${ALICE}`, owner: 'alice', roles: ['agent'] };
const personAuth = { sub: 'alice', owner: 'alice', roles: ['owner'] };

describe('regulated content on the paths that pass it as it is', () => {
  let storage: SqliteStorage;
  let mode: RegulatedFact['mode'] = 'protect';
  const deps = () => ({ storage, config });
  const fact = (): RegulatedFact => ({ domains: ['health'], mode, registers: ['reg-1'], container: 'workspace\u0000organism:o1\u0000ws1' });

  beforeEach(() => {
    storage = new SqliteStorage(':memory:');
    resetClassificationAudit();
    mode = 'protect';
    setRegulatedSource(async (_d, targets) => targets.map(t => (t && (t.key === KEY || t.key.includes('patients')) ? fact() : null)));
  });
  afterEach(() => { setRegulatedSource(null); storage.close(); resetClassificationAudit(); });

  const exceptionFor = (t: ContentLabelTarget) => addException({ storage, config }, {
    by: ALICE, byKind: 'human', scope: t.scope, target: { kind: t.kind, key: t.key }, label: null,
    action: 'ai-send', reason: 'the agent sends it to the clinic', auto: false,
  });

  describe('leave() (F-d7a78859b5)', () => {
    it('holds protect and drop content back from an outside AI reader, with a reason naming the exception', async () => {
      for (const m of ['protect', 'drop'] as const) {
        mode = m;
        const out = await readerFor(deps(), agentAuth).leave([record], () => target(), { kind: 'export', organismId: 'o1' });
        expect(out.kept).toEqual([]);
        expect(out.left[0]?.reason).toMatch(/regulated data domain health.*exception/);
      }
    });

    it('the person exports whole, and the person\'s ai-send exception lets the agent send it', async () => {
      const own = await readerFor(deps(), personAuth).leave([record], () => target(), { kind: 'export', organismId: 'o1' });
      expect(own.kept).toEqual([record]);
      await exceptionFor(target());
      const sent = await readerFor(deps(), agentAuth).leave([record], () => target(), { kind: 'export', organismId: 'o1' });
      expect(sent.kept).toEqual([record]);
    });

    it('marks a notify item that an outside AI reader sends out', async () => {
      mode = 'notify';
      const out = await readerFor(deps(), agentAuth).leave([record], () => target(), { kind: 'export', organismId: 'o1' });
      expect(out.kept).toEqual([record]);
      expect(pendingClassificationAudit().some(r => r.action === 'regulated' && r.key === KEY)).toBe(true);
    });
  });

  describe('a data package version and a stored file (C4)', () => {
    const PKG_ROWS = [{ id: 1, contact: 'maija@example.com', nimi: 'Maija Meikäläinen', visits: 3 }];
    const publish = async () => {
      const cfg = { ...loadConfig().config, nodeId: N, classificationMode: 'all' as const };
      const published = await publishPackage({ storage, config: cfg }, ALICE, {
        name: 'visits', changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: PKG_ROWS, schema: 'infer' }],
      } as Parameters<typeof publishPackage>[2], { gaii: ALICE, kind: 'manual' }, { labelSource: [memoryTarget(ALICE, 'organism.o1.w.ws1.patients.p2')] });
      expect(published.ok, JSON.stringify(published)).toBe(true);
      return (reader: typeof agentAuth | null) => readAllRows({ storage, config: cfg }, `pkg:alice/visits`, N, 'items', reader ? { ...reader, scopes: ['storage:read'] } : null);
    };

    it('protect: an outside AI reader gets the rows with the details replaced, the person gets them whole', async () => {
      const read = await publish();
      const rows = (await read(agentAuth))!.rows;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.contact).toMatch(/^\[email-[0-9a-f]{8}\]$/);
      expect(rows[0]!.nimi).toMatch(/^\[name-[0-9a-f]{8}\]$/);
      expect(rows[0]!.visits).toBe(3);
      expect((await read(personAuth))!.rows).toEqual(PKG_ROWS);
    });

    it('drop: the details are removed and the name column leaves the row; local holds the version back', async () => {
      const read = await publish();
      mode = 'drop';
      const rows = (await read(agentAuth))!.rows;
      expect(rows[0]!.contact).toBe('[removed email]');
      expect('nimi' in rows[0]!).toBe(false);
      mode = 'local';
      expect(await read(agentAuth)).toBeNull();
      expect((await read(personAuth))!.rows).toEqual(PKG_ROWS);
    });

    it('with no regulated domain on the node, an agent reads the rows as before and no mark is written', async () => {
      setRegulatedSource(async (_d, targets) => targets.map(() => null));
      const read = await publish();
      resetClassificationAudit();
      expect((await read(agentAuth))!.rows).toEqual(PKG_ROWS);
      const left = await readerFor(deps(), agentAuth).leave([record], () => target(), { kind: 'export', organismId: 'o1' });
      expect(left.kept).toEqual([record]);
      expect(pendingClassificationAudit().some(r => r.action === 'regulated' || /regulated/.test(String(r.purpose)))).toBe(false);
    });

    it('a version gate over bytes holds protect content back from an outside AI reader, and the person reads it', async () => {
      const t = memoryTarget(ALICE, 'organism.o1.w.ws1.patients.p2');
      expect(await hiddenByLabelSources(deps(), readerFor(deps(), agentAuth), [t])).toBe(true);
      expect(await hiddenByLabelSources(deps(), readerFor(deps(), personAuth), [t])).toBe(false);
      // The rows' gate leaves protect to protectedRows().
      expect(await hiddenByLabelSources(deps(), readerFor(deps(), agentAuth), [t], { whole: false })).toBe(false);
    });

    it('a stored file in a protect workspace is held from an outside AI reader, and read by the person', async () => {
      const file = { key: 'patients/scan.pdf', data: Buffer.from('maija@example.com'), workspaceRef: 'o1/ws1' };
      const key = 'patients/scan.pdf';
      expect(fileTarget(ALICE, key, 'o1/ws1').key).toContain('patients');
      expect(await storedFileShownTo(deps(), readerFor(deps(), agentAuth), ALICE, key, file)).toBeUndefined();
      expect(await storedFileShownTo(deps(), readerFor(deps(), personAuth), ALICE, key, file)).toBe(file);
    });

    it('a list names a protect-domain file and a package file to an outside AI reader, its details protected', async () => {
      await publish();
      const pkgKey = (await storage.listStorageFiles(ALICE)).map(f => f.key).find(k => /^datapkg\/visits\/[a-f0-9]{64}\/data\//.test(k))!;
      expect(pkgKey).toBeDefined();
      const files = [
        { key: 'patients/scan.pdf', ownerGaii: ALICE, workspaceRef: 'o1/ws1', description: 'Scan for maija@example.com' },
        { key: pkgKey, ownerGaii: ALICE, workspaceRef: null, description: 'Visits table' },
      ];
      const listed = await storedFilesShownTo({ storage, config: { ...config, classificationMode: 'all' as const } }, readerFor(deps(), agentAuth), files);
      expect(listed.map(f => f.key)).toEqual(['patients/scan.pdf', pkgKey]);
      expect(listed[0]!.description).not.toContain('maija@example.com');
      expect(listed[0]!.description).toMatch(/\[email-[0-9a-f]{8}\]/);
      // The bytes of the same files stay held from that reader (the byte-hold tests above and below).
      expect(await storedFileShownTo({ storage, config: { ...config, classificationMode: 'all' as const } }, readerFor(deps(), agentAuth), ALICE, pkgKey, files[1]!)).toBeUndefined();
    });

    it('a record read through show() still reaches the outside AI reader protected', async () => {
      const [shown] = await readerFor(deps(), agentAuth).show([record], () => target());
      expect(JSON.stringify(shown)).not.toContain('maija@example.com');
      expect((shown as typeof record).key).toBe(KEY);
    });
  });

  describe('an ai-send exception and an anonymous reader (C5)', () => {
    it('opens local content to the person\'s agent and not to an anonymous reader', async () => {
      mode = 'local';
      await exceptionFor(target());
      expect(await readerFor(deps(), agentAuth).show([record], () => target())).toEqual([record]);
      expect(await readerFor(deps(), null).show([record], () => target())).toEqual([]);
      const anon = await readerFor(deps(), null).leave([record], () => target(), { kind: 'external', to: 'web' });
      expect(anon.kept).toEqual([]);
    });
  });
});

describe('a detail in a property name (F-f8f6bcb3ef)', () => {
  const K = Buffer.alloc(32, 7);
  const C = 'workspace\u0000organism:o1\u0000ws1';
  const byAddress = { contacts: { 'maija@example.com': { visits: 3 }, 'pekka@example.com': { visits: 1 } } };

  it('protect replaces it with the stand-in and keeps the value under it', () => {
    const { value, counts } = protectValue(byAddress, K, C);
    expect(JSON.stringify(value)).not.toContain('@example.com');
    expect(Object.values(value.contacts)).toEqual([{ visits: 3 }, { visits: 1 }]);
    expect(Object.keys(value.contacts).every(k => /^\[email-[0-9a-f]{8}\]$/.test(k))).toBe(true);
    expect(counts.email).toBe(2);
  });

  it('drop removes it and keeps every value apart', () => {
    const { value } = protectValue(byAddress, K, C, { drop: true });
    expect(JSON.stringify(value)).not.toContain('@example.com');
    expect(Object.values(value.contacts)).toEqual([{ visits: 3 }, { visits: 1 }]);
  });

  it('a property name with no detail and the structural fields stay as they are', () => {
    const rec = { key: 'notes.a', id: 'r1', visits: 3, note: 'nothing here' };
    expect(protectValue(rec, K, C).value).toEqual(rec);
  });
});
