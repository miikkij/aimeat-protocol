/**
 * @file test/unit/file-reference-regulated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored file in a regulated data domain, read through a file reference
 *   (services/file-refs/file-refs.ts resolveFileRef) and through an inspection
 *   (services/content/service.ts inspectFor), against SqliteStorage(':memory:') with a stub source of
 *   regulated domains. Both answer an AI reader as the direct read of the file and of its facts does:
 *   under protect, drop, local and block an agent whose model runs elsewhere gets neither the bytes,
 *   nor a download address, nor what was read from the file.
 *   The designed uses stay: the person, an agent on a local model, a person's 'ai-send' exception, the
 *   notify mode and a file outside every domain; an agent still hands such a file to a task by its
 *   reference, and an inspection it asks for is still made and kept for the person.
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-reference-regulated.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (finding f-file-reference-read-regulated-whole).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentTaskRecord, Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from '../../src/auth/jwt.js';
import { initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { fileTarget } from '../../src/services/classification/labels.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { addException } from '../../src/services/classification/exceptions.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { fileHandleFor, resolveFileRef, type FileRefAccessor } from '../../src/services/file-refs/file-refs.js';
import { resolveTaskFileInputs, taskWithFileHandles } from '../../src/services/task/files.js';
import { scheduleFileDenial } from '../../src/services/schedule/file-access.js';
import { factsViewFor, inspectFor } from '../../src/services/content/service.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const FAR = `far#${ALICE}`;
const AT = '2026-12-01T00:00:00.000Z';
const WORDS = 'nimi;contact\nMaija;maija@example.com\n';
const LIST = 'patients/list.csv';
const PLAIN = 'plain/list.csv';
const HOLDING = ['protect', 'drop', 'local', 'block'] as const;

describe('a file in a regulated domain, read by reference', () => {
  let storage: Storage;
  let config: AimeatConfig;
  let mode: RegulatedFact['mode'] = 'protect';
  const deps = () => ({ storage, config });
  const farAuth = { sub: FAR, owner: 'alice', roles: ['agent'], scopes: ['*'] };
  const personAuth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
  const far = (): FileRefAccessor => ({ gaii: FAR, sub: FAR, owner: 'alice', reader: readerFor(deps(), farAuth) });
  const person = (): FileRefAccessor => ({ gaii: ALICE, sub: 'alice', owner: 'alice', reader: readerFor(deps(), personAuth) });
  const caller = (auth: typeof farAuth): CallerContext => callerFromAuth(auth, N, storage);
  const ref = (key: string) => `${ALICE}/${key}`;
  const read = (key: string, who: FileRefAccessor) => resolveFileRef(storage, config, ref(key), who);
  const onLocalModel = () => vi.spyOn(storage, 'getAgent').mockResolvedValue({ gaii: FAR, owner: 'alice', runtimeSource: { kind: 'python', llm: 'local' } } as never);

  beforeAll(async () => {
    const kp = await generateKeyPair();
    await initNodeKeys(kp.publicKey, kp.privateKey);
    const keys = getNodeCryptoKeys();
    initDownloadTokenKeys(keys.privateKey, keys.publicKey);
  });

  beforeEach(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'https://node.files.test', consentEnabled: true, contentClassMode: 'on', contentRiskMode: 'off' } as AimeatConfig;
    resetClassificationAudit();
    mode = 'protect';
    await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
    for (const owner of [ALICE, FAR]) {
      for (const key of [LIST, PLAIN]) {
        await storage.createStorageFile({ ownerGaii: owner, key, mimeType: 'text/csv', size: WORDS.length, data: Buffer.from(WORDS), visibility: 'owner', createdAt: AT } as never);
      }
    }
    setRegulatedSource(async (_d, targets) => targets.map(t => (t && t.key.startsWith('patients/')
      ? { domains: ['health'], mode, registers: ['reg-1'], container: 'app\u0000patients' } : null)));
  });
  afterEach(() => { setRegulatedSource(null); (storage as unknown as SqliteStorage).close(); resetClassificationAudit(); vi.restoreAllMocks(); });

  it.each(HOLDING)('%s: an agent whose model runs elsewhere gets no bytes and no download address', async (m) => {
    mode = m;
    const got = await read(LIST, far());
    expect(got.access).toBe('missing');
    expect(got.file).toBeUndefined();
    const handle = await fileHandleFor(storage, config, ref(LIST), far());
    expect(handle.access).toBe('missing');
    expect(handle.download_url).toBeUndefined();
  });

  it('use kept: the person reads it in every mode, and the agent reads a file outside every domain', async () => {
    for (const m of [...HOLDING, 'notify'] as const) {
      mode = m;
      expect((await read(LIST, person())).file?.data.toString()).toBe(WORDS);
      expect((await read(PLAIN, far())).file?.data.toString()).toBe(WORDS);
    }
  });

  it('use kept: notify passes the file to the agent, whole', async () => {
    mode = 'notify';
    expect((await read(LIST, far())).file?.data.toString()).toBe(WORDS);
  });

  it('use kept: an agent on a local model reads it under protect, drop and local', async () => {
    onLocalModel();
    for (const m of ['protect', 'drop', 'local'] as const) {
      mode = m;
      expect((await read(LIST, far())).file?.data.toString(), m).toBe(WORDS);
    }
  });

  it('use kept: the person\'s ai-send exception opens it to the agent', async () => {
    const t = fileTarget(ALICE, LIST);
    await addException(deps(), {
      by: ALICE, byKind: 'human', scope: t.scope, target: { kind: t.kind, key: t.key }, label: null,
      action: 'ai-send', reason: 'the agent sends the list to the clinic', auto: false,
    });
    for (const m of ['protect', 'drop', 'local'] as const) {
      mode = m;
      expect((await fileHandleFor(storage, config, ref(LIST), far())).download_url, m).toBeTruthy();
    }
  });

  it('a task: the agent attaches the file by its reference, the person gets its address and the agent does not', async () => {
    for (const m of ['protect', 'drop'] as const) {
      mode = m;
      const made = await resolveTaskFileInputs(storage, config, [{ ref: ref(LIST) }], far());
      expect(made, m).toEqual({ files: [{ ref: ref(LIST), mime: 'text/csv', size: WORDS.length, name: 'list.csv' }] });
      const task = { id: 't1', resources: { files: (made as { files: unknown[] }).files } } as unknown as AgentTaskRecord;
      const seen = async (who: FileRefAccessor) => (await taskWithFileHandles(storage, config, task, who)).resources!.files![0] as { access?: string; download_url?: string };
      expect((await seen(person())).download_url).toBeTruthy();
      const held = await seen(far());
      expect(held.access).toBe('missing');
      expect(held.download_url).toBeUndefined();
    }
  });

  it('a schedule: the agent may not have the file published, and the person may', async () => {
    expect(await scheduleFileDenial(storage, config, ALICE, LIST, far())).toMatchObject({ status: 403, code: 'FILE_ACCESS_DENIED' });
    expect(await scheduleFileDenial(storage, config, ALICE, LIST, person())).toBeNull();
    expect(await scheduleFileDenial(storage, config, ALICE, PLAIN, far())).toBeNull();
  });

  describe('an inspection answers what the facts read answers', () => {
    const file = { kind: 'file', key: LIST, owner: FAR };

    it.each(['protect', 'drop'] as const)('%s: the agent\'s inspection is made and kept for the person, and its answer holds no content', async (m) => {
      mode = m;
      const out = await inspectFor(deps(), caller(farAuth), { source: file, stages: ['technical'] });
      expect(out.ran).toEqual(['technical']);
      expect(out.facts.technical).toMatchObject({ kind: 'text', mimeType: 'text/csv', size: WORDS.length, contentHash: '' });
      expect(out.facts.technical.text).toBeUndefined();
      expect(out.facts.textKey).toBeUndefined();
      expect(out.facts.technical.errors?.read).toMatch(/regulated data domain/);
      await expect(factsViewFor(deps(), caller(farAuth), file)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const kept = (await factsViewFor(deps(), caller(personAuth), file)).facts;
      expect(kept.technical.contentHash).toMatch(/^sha256:/);
      expect(kept.technical.errors?.read).toBeUndefined();
    });

    it('what the person\'s own inspection concluded is not in the agent\'s answer', async () => {
      await inspectFor(deps(), caller(personAuth), { source: file, stages: ['technical'] });
      const first = (await factsViewFor(deps(), caller(personAuth), file)).facts;
      const { putFacts } = await import('../../src/services/content-record/facts-store.js');
      const writer = { principal: ALICE, ownerGhii: ALICE, scopes: [] as string[], roles: ['owner'] };
      await putFacts(deps(), writer, { ...first, description: { text: 'A list of Maija\'s visits', model: 'm', at: AT } });
      const out = await inspectFor(deps(), caller(farAuth), { source: file, stages: ['technical'] });
      expect(JSON.stringify(out)).not.toContain('Maija');
      expect((await factsViewFor(deps(), caller(personAuth), file)).facts.description?.text).toContain('Maija');
    });

    it('use kept: the person, an agent on a local model and a file outside every domain get the facts', async () => {
      const whole = async (auth: typeof farAuth, key: string) => (await inspectFor(deps(), caller(auth), { source: { ...file, key }, stages: ['technical'] })).facts.technical.contentHash;
      expect(await whole(personAuth, LIST)).toMatch(/^sha256:/);
      expect(await whole(farAuth, PLAIN)).toMatch(/^sha256:/);
      onLocalModel();
      expect(await whole(farAuth, LIST)).toMatch(/^sha256:/);
    });
  });
});
