/**
 * @file test/unit/cortex-parts-closed-stay-closed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which parts of a cortex open when its account makes it public, and that none stays public when
 *   it is made private (services/cortex/parts.ts, visibility.ts), with cortex.private_parts on.
 *
 *   A LABEL. A board, prompt, ontology or seed whose classification label may not be shown to everybody stays
 *   closed, and the answer names it. The cortex itself and its other parts open.
 *   A PERSON. A board the account closed itself, and a prompt it wrote or closed itself, stay closed. A board
 *   and a prompt nobody touched open with the cortex.
 *   THE BOARDS THAT OPEN are named with the number of their posts, in the answer of the change and in the
 *   request an agent files for it.
 *   AN IMPORT. A seed record the person changed is theirs also after it came back from a memory export:
 *   the import writes both its times as one moment, which is how a fresh seed looks.
 *   AT ONCE. `private` during a redeploy or an activation leaves no part public, and `private` on a private
 *   cortex closes a part that is public all the same.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-parts-closed-stay-closed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setBoardVisibility } from '../../src/services/boards/visibility.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { boardTarget } from '../../src/services/classification/containers.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { activateCortex, deactivateCortex, installCortex } from '../../src/services/cortex/lifecycle.js';
import { partsPublicRefusal } from '../../src/services/cortex/parts.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { cortexPublishAsk, fileCortexAsk, setCortexVisibility } from '../../src/services/cortex/visibility.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { applyCortexPublish } from '../../src/services/publish-decisions/internal/apply-cortex.js';
import { readPublishRequest, summarizePublishRequest } from '../../src/services/publish-requests/store.js';
import type { ContentLabelTarget, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const N = 'closed-node-001';
const ALICE = `alice@${N}`;
const T0 = '2026-12-01T00:00:00.000Z';
const CONF = 'luottamuksellinen';
const PROMPT = '__cortex__/diary/prompts/ask';
const WORDS = '__cortex__/diary/ontology/words';
const SEED = 'diary.start';
const BOARD = 'cortex-diary-talk';
const manifest = (version = '1.0.0', visibility = 'private') => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: diary
  namespace: community
  visibility: ${visibility}
spec:
  version: "${version}"
  components:
    - type: seed-data
      entries:
        - key: ${SEED}
          value: { text: "seed ${version}" }
    - type: prompt
      name: ask
      content: "prompt ${version}"
      variables: []
    - type: ontology
      name: words
      concepts:
        soup: { label: "Soup" }
    - type: board-template
      name: talk
      title: Talk
      visibility: public
`;
const alice = { ownerName: 'alice', gaii: 'alice', identity: ALICE, isOperator: false };
const boardCaller = { gaii: ALICE, roles: ['owner'] };

describe('the parts of a cortex that goes public or private', () => {
  let db: SqliteStorage;
  let storage: Storage;
  let config: AimeatConfig;
  beforeEach(async () => {
    db = new SqliteStorage(':memory:');
    storage = db as unknown as Storage;
    config = { ...loadConfig().config, nodeId: N, cortexPrivateParts: true, classificationMode: 'all' };
    await db.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: T0 } as never);
    await db.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: T0, updatedAt: T0 } as never);
    // The node's policy: content labelled confidential is shown to an organism's members at most.
    await db.setMemory({
      key: NODE_POLICY_KEY, ownerGaii: `system@${N}`, visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: T0, updatedAt: T0,
      value: { policy: { labels: DEFAULT_LABELS.map(l => ({ ...l, ...(l.id === CONF ? { maxAudience: 'organism' } : {}) })) }, history: [], proposal: null },
    });
  });
  afterEach(() => { db.close(); });

  const label = (t: ContentLabelTarget) => db.putContentLabel({
    ...t, id: `row-${t.key}`, ownerGaii: null, label: CONF, source: 'human', locked: true, suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: T0,
  });
  const start = async (visibility = 'private') => {
    const made = await installCortex({ storage, config }, alice, { manifest: manifest('1.0.0', visibility), libs: {} });
    if (!made.ok) throw new Error(JSON.stringify(made.refusal));
    const on = await activateCortex({ storage, config }, alice, 'diary');
    if (!on.ok) throw new Error(JSON.stringify(on.refusal));
  };
  const set = (visibility: 'public' | 'private', on: Storage = storage) => setCortexVisibility({ storage: on, config }, 'diary', visibility);
  const boardLevel = async () => (await storage.getBoard(BOARD))?.visibility;
  /** The parts everybody may read, by name. */
  const open = async (): Promise<string[]> => {
    const out: string[] = [];
    for (const owner of ['alice', ALICE]) {
      for (const [name, key] of [['seed', SEED], ['prompt', PROMPT], ['ontology', WORDS]] as const) {
        if ((await storage.getMemory(owner, key))?.visibility === 'public') out.push(name);
      }
    }
    if (await boardLevel() === 'public') out.push('board');
    return out.sort();
  };
  const ALL = ['board', 'ontology', 'prompt', 'seed'];

  it('nobody touched them: every part opens, also a board with posts, and closes again, any number of times', async () => {
    await start();
    expect(await open()).toEqual([]);
    await storage.createPost({ id: 'p1', boardId: BOARD, authorGaii: ALICE, title: 't', body: 'b', tags: [], reactions: {}, createdAt: T0 } as never);
    for (let i = 0; i < 2; i++) {
      const out = await set('public');
      expect(await open()).toEqual(ALL);
      expect(out?.partsKeptClosed).toBeUndefined();
      await set('private');
      expect(await open()).toEqual([]);
    }
  });

  const post = (id: string, replyTo?: string) => storage.createPost({
    id, boardId: BOARD, authorGaii: ALICE, title: 't', body: 'b', tags: [], reactions: {}, createdAt: T0, ...(replyTo ? { replyTo } : {}),
  } as never);

  it('the answer names each board that opened, with the number of its posts', async () => {
    await start();
    for (const id of ['p1', 'p2']) await post(id);
    await post('r1', 'p1');
    expect((await set('public'))?.boardsOpened).toEqual([{ id: BOARD, name: 'Talk', posts: 2 }]);
    expect((await set('private'))?.boardsOpened).toBeUndefined();
  });

  /** An agent that may not publish asks to make the cortex public. */
  const askToPublish = async () => {
    const gated = { storage, config: { ...config, publishGate: 'agents' as const, baseUrl: 'https://closed.test' } };
    const gate = { caller: callerFromAuth({ sub: `bot#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['cortex:write'] }, N, storage) };
    const ext = (await storage.getCortexExtension('diary'))!;
    const out = await fileCortexAsk(gated, gate, cortexPublishAsk(gated, gate, ext.visibility, 'public'), ext);
    const request = out.publishRequest as { request_id: string; next_step: string; opens?: unknown };
    const stored = (await readPublishRequest(storage, ALICE, request.request_id))!;
    return { answer: request, listed: summarizePublishRequest(stored) as { opens?: unknown }, stored, ctx: gated };
  };
  const notices = async () => (await storage.listMemory(ALICE, { prefix: 'notif.' })).map(r => r.value as {
    type?: string; body: string; i18n?: { key: string; vars: Record<string, unknown> };
  }).filter(v => v.type === 'publish_request');

  it('a request to make the cortex public names the boards that open, to who asks and to the account', async () => {
    await start();
    await post('p1');
    const { answer, listed, stored, ctx } = await askToPublish();
    const opens = [{ kind: 'board', id: BOARD, name: 'Talk', posts: 1 }];
    expect(answer.opens).toEqual(opens);
    expect(answer.next_step).toContain('Talk (1)');
    expect(listed.opens).toEqual(opens);
    const [notice] = await notices();
    expect(notice?.body).toContain('Talk (1)');
    expect(notice?.i18n).toMatchObject({ key: 'publish_request_with_boards', vars: { boards: 'Talk (1)' } });
    expect(await applyCortexPublish(ctx, ALICE, stored)).toEqual({ ok: true });
    expect(await boardLevel()).toBe('public');
  });

  it('asked again after a new post it shows the new number, in one request and one notice', async () => {
    await start();
    const first = await askToPublish();
    await post('p1');
    const again = await askToPublish();
    expect(again.stored.id).toBe(first.stored.id);
    expect(again.listed.opens).toEqual([{ kind: 'board', id: BOARD, name: 'Talk', posts: 1 }]);
    expect(await notices()).toHaveLength(1);
  });

  it('a request for a cortex that is not active names the boards its activation makes, with no posts', async () => {
    const made = await installCortex({ storage, config }, alice, { manifest: manifest(), libs: {} });
    expect(made.ok).toBe(true);
    expect((await askToPublish()).answer.opens).toEqual([{ kind: 'board', id: BOARD, name: 'Talk', posts: 0 }]);
  });

  it('a board its account closed is not named as one that opens, and the approval answers that it stayed closed', async () => {
    await start();
    await setBoardVisibility({ storage, config }, boardCaller, (await storage.getBoard(BOARD))!, { visibility: 'private' });
    const { answer, stored, ctx } = await askToPublish();
    expect(answer.opens).toBeUndefined();
    expect((await notices())[0]?.i18n?.key).toBe('publish_request');
    expect(await applyCortexPublish(ctx, ALICE, stored)).toEqual({ ok: true, skipped: [BOARD] });
    expect(await boardLevel()).toBe('private');
  });

  it.each([
    ['board', () => boardTarget({ id: BOARD, ownerGaii: ALICE }), BOARD],
    ['prompt', () => memoryTarget(ALICE, PROMPT), 'ask'],
    ['ontology', () => memoryTarget(ALICE, WORDS), 'words'],
    ['seed', () => memoryTarget(ALICE, SEED), SEED],
  ] as const)('a %s whose label may not be shown to everybody stays closed, and the answer names it', async (kind, target, name) => {
    await start();
    await label(target());
    const out = await set('public');
    expect(out?.visibility).toBe('public');
    expect(await open()).toEqual(ALL.filter(k => k !== kind));
    expect(out?.partsKeptClosed).toEqual([{ kind, name, reason: 'label', label: CONF }]);
  });

  it('a board its account closed stays closed when the cortex goes private and public', async () => {
    await start('public');
    await set('public');
    expect(await boardLevel()).toBe('public');
    const closed = await setBoardVisibility({ storage, config }, boardCaller, (await storage.getBoard(BOARD))!, { visibility: 'private' });
    expect(closed).toMatchObject({ ok: true });
    await set('private');
    const out = await set('public');
    expect(await boardLevel()).toBe('private');
    expect(out?.partsKeptClosed).toEqual([{ kind: 'board', name: BOARD, reason: 'closed_by_account' }]);
  });

  it('a board its account opened and closed again while the cortex was private stays closed, until the account opens it', async () => {
    await start();
    for (const visibility of ['public', 'private']) {
      expect(await setBoardVisibility({ storage, config }, boardCaller, (await storage.getBoard(BOARD))!, { visibility })).toMatchObject({ ok: true });
    }
    await set('public');
    expect(await boardLevel()).toBe('private');
    expect(await setBoardVisibility({ storage, config }, boardCaller, (await storage.getBoard(BOARD))!, { visibility: 'public' })).toMatchObject({ ok: true });
    await set('private');
    await set('public');
    expect(await boardLevel()).toBe('public');
  });

  it('a board made again by another activation is a new board, and opens', async () => {
    await start();
    await setBoardVisibility({ storage, config }, boardCaller, (await storage.getBoard(BOARD))!, { visibility: 'private' });
    await deactivateCortex({ storage, config }, alice, 'diary');
    await new Promise(r => setTimeout(r, 5));
    await activateCortex({ storage, config }, alice, 'diary');
    await set('public');
    expect(await boardLevel()).toBe('public');
  });

  it('a board that stays closed takes no place among the public boards of the account', async () => {
    await start();
    await label(boardTarget({ id: BOARD, ownerGaii: ALICE }));
    for (let i = 0; ; i++) {
      const refused = await partsPublicRefusal({ storage, config: { ...config, classificationMode: 'off' } }, (await storage.getCortexExtension('diary'))!, false);
      if (refused) break;
      if (i > 200) throw new Error('no number of public boards is refused');
      await storage.createBoard({ id: `b${i}`, name: 'b', visibility: 'public', ownerGaii: ALICE, allowedGaiis: [], createdAt: T0 });
    }
    expect(await partsPublicRefusal({ storage, config }, (await storage.getCortexExtension('diary'))!, false)).toBeNull();
  });

  it.each([
    ['changed', { value: { name: 'ask', content: 'alice only', variables: [] } }],
    ['given another level', { visibility: 'private' }],
  ] as const)('a prompt its account has %s stays closed', async (_what, change) => {
    await start();
    const row = (await storage.getMemory(ALICE, PROMPT))!;
    await storage.setMemory({ ...row, ...change, version: row.version + 1, updatedAt: '2030-01-01T00:00:00.000Z' } as never);
    const out = await set('public');
    expect(await open()).toEqual(ALL.filter(k => k !== 'prompt'));
    expect(out?.partsKeptClosed).toEqual([{ kind: 'prompt', name: 'ask', reason: 'closed_by_account' }]);
  });

  it('a cortex from before the times were kept opens its prompt as before', async () => {
    await start();
    const ext = (await storage.getCortexExtension('diary'))!;
    const older = { ...ext.activationArtifacts };
    delete older.partsWrittenAt;
    await storage.updateCortexExtension('diary', { activationArtifacts: older });
    await set('public');
    expect(await open()).toEqual(ALL);
  });

  /** The person's change of the seed, exported, removed and imported again. */
  const importedEdit = async () => {
    const row = (await storage.getMemory(ALICE, SEED))!;
    await storage.setMemory({ ...row, value: { text: 'alice wrote this' }, version: row.version + 1, updatedAt: new Date().toISOString() });
    await new Promise(r => setTimeout(r, 5));
    const kept = (await storage.getMemory(ALICE, SEED))!;
    await storage.deleteMemory(ALICE, SEED);
    const done = await createMemoryDbService(storage, config).writeMany(ALICE, [{ key: SEED, value: kept.value, visibility: kept.visibility, tags: kept.tags }],
      { restoring: true, quota: { maxKeysPerOwner: 1000, maxValueSizeBytes: 1e6, totalQuotaBytes: 1e7 } } as never);
    expect(done.created).toBe(1);
    const back = (await storage.getMemory(ALICE, SEED))!;
    expect(back.createdAt).toBe(back.updatedAt);
  };

  it('a seed the person changed is kept after an export and an import, through an activation and when the cortex goes public', async () => {
    await start();
    await importedEdit();
    await deactivateCortex({ storage, config }, alice, 'diary');
    await activateCortex({ storage, config }, alice, 'diary');
    expect((await storage.getMemory(ALICE, SEED))?.value).toEqual({ text: 'alice wrote this' });
    await set('public');
    expect(await storage.getMemory(ALICE, SEED)).toMatchObject({ value: { text: 'alice wrote this' }, visibility: 'owner' });
    expect((await storage.getMemory('alice', SEED))?.value).toEqual({ text: 'seed 1.0.0' });
  });

  it('so is one imported to an account where the cortex was never active', async () => {
    const at = new Date().toISOString();
    await storage.setMemory({ key: SEED, ownerGaii: ALICE, value: { text: 'alice wrote this' }, visibility: 'owner', tags: ['cortex', 'seed-data', 'diary'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    await start();
    expect((await storage.getMemory(ALICE, SEED))?.value).toEqual({ text: 'alice wrote this' });
  });

  it('a new version of the cortex replaces a seed nobody changed, also after the cortex was public', async () => {
    await start();
    const redeploy = async (version: string) => {
      const out = await upsertCortex({ storage, config }, alice, { name: 'diary', manifest: manifest(version), libs: {} });
      if (!out.ok) throw new Error(JSON.stringify(out.refusal));
    };
    await redeploy('1.0.1');
    expect((await storage.getMemory(ALICE, SEED))?.value).toEqual({ text: 'seed 1.0.1' });
    await set('public');
    await set('private');
    await redeploy('1.0.2');
    expect(await storage.getMemory(ALICE, SEED)).toMatchObject({ value: { text: 'seed 1.0.2' }, visibility: 'owner' });
  });

  it('private on a private cortex closes a part that is public, and changes nothing when all are closed', async () => {
    await start();
    const before = await storage.getMemory(ALICE, PROMPT);
    await set('private');
    expect(await storage.getMemory(ALICE, PROMPT)).toEqual(before);
    const seed = (await storage.getMemory(ALICE, SEED))!;
    await storage.deleteMemory(ALICE, SEED);
    await storage.setMemory({ ...seed, ownerGaii: 'alice', visibility: 'public' });
    expect(await open()).toEqual(['seed']);
    expect((await set('private'))?.visibility).toBe('private');
    expect(await open()).toEqual([]);
  });

  /** The storage, where a change to private starts at the first call of `method` and has 60 ms to run. */
  const closingAt = (method: string): { on: Storage; closed: () => Promise<unknown> } => {
    let closing: Promise<unknown> | undefined;
    const on = new Proxy(storage, {
      get(target, prop) {
        const value = (target as never)[prop] as unknown;
        if (typeof value !== 'function') return value;
        const call = (value as (...a: unknown[]) => unknown).bind(target);
        if (prop !== method) return call;
        return async (...args: unknown[]) => {
          if (!closing) { closing = set('private'); await new Promise(r => setTimeout(r, 60)); }
          return call(...args);
        };
      },
    });
    return { on, closed: async () => { expect(closing, `${method} was not called`).toBeDefined(); return closing; } };
  };

  it('private during a redeploy leaves no part public', async () => {
    await start('public');
    await set('public');
    const at = closingAt('updateCortexExtension');
    const out = await upsertCortex({ storage: at.on, config }, alice, { name: 'diary', manifest: manifest('1.0.1'), libs: {} });
    expect(out.ok).toBe(true);
    await at.closed();
    expect((await storage.getCortexExtension('diary'))?.visibility).toBe('private');
    expect(await open()).toEqual([]);
  });

  it('private during an activation leaves no part public', async () => {
    await start('public');
    await set('public');
    await deactivateCortex({ storage, config }, alice, 'diary');
    const at = closingAt('createBoard');
    expect((await activateCortex({ storage: at.on, config }, alice, 'diary')).ok).toBe(true);
    await at.closed();
    expect((await storage.getCortexExtension('diary'))?.visibility).toBe('private');
    expect(await open()).toEqual([]);
  });
});
