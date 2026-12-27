/**
 * @file test/unit/classification-queue-copies.test.ts
 * @description Two limits of the write-time classification (security review portion 51):
 *   F-1651f377f7, a queued document is judged by each of its current copies and not only by the
 *   first one, and F-10e406e90f, the writes that wait in the process are counted for the person
 *   behind the writing identities, and a container that is passed over is logged.
 * @usage pnpm vitest run test/unit/classification-queue-copies.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import {
  classifyAfterWrite, classifyContainerAfterWrite, flushWriteClassification, setWriteClassifier,
} from '../../src/services/classification/classify-on-write.js';
import { runClassificationQueueJob } from '../../src/services/core-jobs/internal/classification-queue-job.js';
import { enqueue, readQueue } from '../../src/services/classification-run/classifier.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { organismTarget } from '../../src/services/classification/containers.js';
import { logger } from '../../src/utils/logger.js';

vi.mock('../../src/services/decide/service.js', () => ({
  decideForOwner: vi.fn(async () => ({
    decision_id: 'stub-decision', answers: { label: { value: 'sisainen', confidence: 0.95 } },
  })),
}));
import { decideForOwner } from '../../src/services/decide/service.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const DOC = 'organism.o1.w.ws1.notes.a';
const IBAN = 'Pay to FI2112345600000785 by Friday.';
const stamp = '2026-12-23T09:00:00.000Z';

let storage: SqliteStorage;
let config: AimeatConfig;
const deps = () => ({ storage, config });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, classificationMode: 'all', aiProvenance: false };
  vi.mocked(decideForOwner).mockClear();
  await storage.createOrganism({
    id: 'o1', name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
    admins: [ALICE], members: [ALICE], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: 'organism.o1', createdAt: stamp, updatedAt: stamp,
  } as never);
});
afterEach(async () => {
  await flushWriteClassification();
  setWriteClassifier(null);
  storage.close();
  vi.restoreAllMocks();
});

const put = (key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp,
});
const target = memoryTarget(ALICE, DOC);

describe('a queued document with several copies', () => {
  it('is judged by the draft too when the published copy is long', async () => {
    await put(`${DOC}.latest`, 'plain words '.repeat(2000));
    await put(`${DOC}.draft`, IBAN);
    await enqueue(deps(), target, { origin: 'write' });
    expect(await runClassificationQueueJob(config, storage)).toEqual({ done: 1, waiting: 0 });
    expect(await storage.getContentLabel(target)).toMatchObject({ label: 'luottamuksellinen', source: 'rule' });
  });

  it('is judged by the draft too when the published copy fills the whole text the queue loads', async () => {
    await put(`${DOC}.latest`, 'x'.repeat(200_000));
    await put(`${DOC}.draft`, IBAN);
    await enqueue(deps(), target, { origin: 'write' });
    await runClassificationQueueJob(config, storage);
    expect(await storage.getContentLabel(target)).toMatchObject({ label: 'luottamuksellinen' });
  });

  it('costs one model call, whose text holds a part of every copy', async () => {
    await put(`${DOC}.latest`, 'published '.repeat(2000));
    await put(`${DOC}.draft`, 'drafted words of the next version');
    await enqueue(deps(), target);
    await runClassificationQueueJob(config, storage);
    expect(decideForOwner).toHaveBeenCalledTimes(1);
    const input = vi.mocked(decideForOwner).mock.calls[0]![3] as unknown as { state: { content: string } };
    expect(input.state.content).toContain('published');
    expect(input.state.content).toContain('drafted words of the next version');
  });
});

describe('the writes that wait in the process', () => {
  it('are counted for the person, whichever of their identities wrote', async () => {
    let judged = 0;
    setWriteClassifier(async () => { judged++; }, enqueue);
    for (let a = 0; a < 40; a++) {
      for (let i = 0; i < 50; i++) classifyAfterWrite(deps(), `bot${a}#${ALICE}`, `bulk.${i}`, 'text');
    }
    classifyAfterWrite(deps(), `bob@${NODE}`, 'notes.one', 'text');
    await flushWriteClassification();
    expect(judged).toBe(51);   // 50 of alice's agents together, and bob's own
    expect((await readQueue(storage, NODE)).some(q => q.scope === `bob@${NODE}`)).toBe(false);
  });

  it('give the place back when they are judged, so the next writes are judged in the process', async () => {
    let judged = 0;
    setWriteClassifier(async () => { judged++; }, enqueue);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 25; i++) {
        classifyAfterWrite(deps(), ALICE, `own.${round}.${i}`, 'text');
        classifyAfterWrite(deps(), `bot#${ALICE}`, `agent.${round}.${i}`, 'text');
      }
      await flushWriteClassification();
    }
    expect(judged).toBe(150);
    expect(await readQueue(storage, NODE)).toEqual([]);
  });

  it('a container that is passed over because the list is full is logged', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    setWriteClassifier(async () => undefined, enqueue);
    for (let o = 0; o < 40; o++) {
      for (let i = 0; i < 50; i++) classifyAfterWrite(deps(), `o${o}@${NODE}`, `bulk.${i}`, 'text');
    }
    classifyContainerAfterWrite(deps(), organismTarget('o1'), 'Payroll');
    expect(warn.mock.calls.some(([m]) => String(m).includes('container'))).toBe(true);
    await flushWriteClassification();
  });
});
