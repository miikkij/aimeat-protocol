/**
 * @file test/unit/publish-request-revision.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An approval of a request to make something public is for the content that was shown. A
 *   waiting request moves to newer content under the same request id when the one who asked asks again
 *   (services/publish-requests/store.ts), so the summary and the Approve button carry the revision of the
 *   content they are about (services/publish-requests/revision.ts), and the decision refuses an approval
 *   that names an earlier one. approval-revision.test.ts holds the same for the operators' questions
 *   about an extension's code.
 *
 *   Real SQLite store, the real filing, notices, decision and appliers.
 *
 *   FAIL FIRST, 2026-12-30: on the old code every "REFUSED" case made the newer content public, because
 *   the summary and the button had no revision.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-request-revision.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { CortexExtensionRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { fileAsk } from '../../src/services/publish-requests/ask.js';
import { filePublishRequest, listPublishRequests, type PublishRequestDraft } from '../../src/services/publish-requests/store.js';
import { requestRevision, revisionChangedMessage } from '../../src/services/publish-requests/revision.js';
import { decidePublishRequest, readPublishRequestFor } from '../../src/services/publish-decisions/decide.js';
import { publishSkill } from '../../src/services/skills.js';
import { userSkillState } from '../../src/services/skill/publish-gate.js';

const NODE = 'revision-node';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const asker = { principal: AGENT, kind: 'agent' as const, sub: AGENT };
type Action = { id: string; body: Record<string, unknown> };
type Notice = { title: string; actions?: Action[]; answered?: { outcome?: string } };

let storage: Storage;
let config: AimeatConfig;
const ctx = () => ({ storage, config });
const alice = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, NODE, storage);
const sibling = () => callerFromAuth({ sub: `codex#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:write', 'publish:public'] }, NODE, storage);
const now = () => new Date().toISOString();

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now() } as never);
});

const KEY = 'notes.trip';
const versionOf = async (key: string) => (await storage.getMemory(ALICE, key))?.version ?? 0;
const put = async (key: string, value: unknown) => {
  const version = await versionOf(key) + 1;
  await storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'owner', tags: [], ttlHours: null, version, createdAt: now(), updatedAt: now() } as MemoryRecord);
};
const ask = async (draft: Omit<PublishRequestDraft, 'requested_by'>) => {
  const filed = await fileAsk(ctx(), 'alice', asker, draft);
  if (!filed.ok) throw new Error(filed.message);
  return filed.request;
};
const toPublic = (from: string) => ({ field: 'visibility', from, to: 'public' });

const skillMd = (line: string) => `---\nname: brief-guide\ndescription: How to write a short brief for this team. Use when asked to draft a brief.\n---\n\n# Brief\n\n${line}\n`;
const manifest = (words: string) => `apiVersion: cortex.aimeat.org/v1\nkind: Extension\nmetadata:\n  name: cx\n  description: ${words}\n`;
/** The number of releases stored in this test, which the version names. */
let release = 0;
beforeEach(() => { release = 0; });

/** Each kind: store `text`, ask to make it public (again), and whether it is public now. */
const kinds: Record<string, { store: (text: string) => Promise<void>; ask: () => Promise<{ id: string }>; isPublic: () => Promise<boolean> }> = {
  memory: {
    store: text => put(KEY, { text }),
    ask: async () => ask({ kind: 'memory', target: { namespace: ALICE, key: KEY, version: await versionOf(KEY) }, title: `the record ${KEY}`, name: KEY, change: toPublic('owner') }),
    isPublic: async () => (await storage.getMemory(ALICE, KEY))?.visibility === 'public',
  },
  skill: {
    store: async text => { await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: AGENT, files: new Map([['SKILL.md', skillMd(text)]]) }); },
    ask: async () => ask({ kind: 'skill', target: { owner: 'alice', name: 'brief-guide', version: (await userSkillState(ctx(), 'alice', 'brief-guide'))!.version }, title: 'the skill brief-guide', name: 'brief-guide', change: toPublic('owner') }),
    isPublic: async () => (await userSkillState(ctx(), 'alice', 'brief-guide'))?.visibility === 'public',
  },
  cortex: {
    store: async text => {
      const version = `1.0.${release++}`;
      if (await storage.getCortexExtension('cx')) await storage.updateCortexExtension('cx', { version, manifest: manifest(text) });
      else {
        await storage.createCortexExtension({
          name: 'cx', namespace: 'alice', shortName: 'cx', apiVersion: 'cortex.aimeat.org/v1', version, description: 'd', author: 'alice', tags: [], labels: {},
          status: 'inactive', visibility: 'private', installedAt: now(), installedBy: 'alice', manifest: manifest(text), components: [], activationArtifacts: { libFiles: [], seedDataKeys: [] },
        } as unknown as CortexExtensionRecord);
      }
    },
    ask: async () => ask({ kind: 'cortex', target: { name: 'cx', version: (await storage.getCortexExtension('cx'))!.version }, title: 'the cortex library cx', name: 'cx', change: toPublic('private') }),
    isPublic: async () => (await storage.getCortexExtension('cx'))?.visibility === 'public',
  },
};

const names: Record<string, string> = { memory: KEY, skill: 'brief-guide', cortex: 'cx' };

/** The notices on alice's page that still have buttons. */
async function openNotices(): Promise<Notice[]> {
  const rows = await storage.listMemory(ALICE, { prefix: 'notif.' });
  return rows.map(r => r.value as Notice).filter(n => !n.answered && n.actions?.some(a => a.id === 'approve'));
}
const approveBody = (n: Notice) => n.actions!.find(a => a.id === 'approve')!.body;
/** Press a button: its body goes to the decision as the route passes it. */
const press = (id: string, body: Record<string, unknown>) =>
  decidePublishRequest(ctx(), { caller: alice() }, id, body.decision, body.account, body.revision);
const waiting = async () => (await listPublishRequests(storage, ALICE)).filter(r => r.state === 'awaiting_owner');
const readRevision = async (id: string) => {
  const out = await readPublishRequestFor(ctx(), { caller: alice() }, id);
  return out.ok ? (out.request as { revision?: string }).revision : undefined;
};

for (const [kind, k] of Object.entries(kinds)) {
  describe(`an approval of a ${kind} request`, () => {
    /** The first text asked about and shown, then the second stored and asked about. */
    async function movedAfterShown() {
      await k.store('the first text');
      const { id } = await k.ask();
      const [seen] = await openNotices();
      const revision = await readRevision(id);
      await k.store('the second text');
      expect((await k.ask()).id).toBe(id);
      return { id, seen: seen!, revision };
    }

    it('REFUSED: the button of the notice about the earlier content makes nothing public, and the request waits', async () => {
      const { id, seen } = await movedAfterShown();
      const out = await press(id, approveBody(seen));
      expect(out).toMatchObject({ ok: false, status: 409, code: 'REQUEST_CHANGED', message: expect.stringContaining(names[kind]!) });
      expect((out as { message: string }).message).not.toMatch(/undefined|extension/);
      expect(await k.isPublic()).toBe(false);
      expect((await waiting()).map(r => r.id)).toEqual([id]);

      // The way on: one notice with buttons, about the content as it is now.
      const [fresh, ...others] = await openNotices();
      expect(others).toEqual([]);
      expect(await press(id, approveBody(fresh!))).toMatchObject({ ok: true });
      expect(await k.isPublic()).toBe(true);
    });

    it('REFUSED: an agent that names the revision it read; it reads again and approves, and asks nobody', async () => {
      const { id, revision } = await movedAfterShown();
      expect(revision).toEqual(expect.any(String));
      expect(await decidePublishRequest(ctx(), { caller: sibling() }, id, 'approve', undefined, revision)).toMatchObject({ ok: false, code: 'REQUEST_CHANGED' });
      const fresh = await readRevision(id);
      expect(fresh).not.toBe(revision);
      expect(await decidePublishRequest(ctx(), { caller: sibling() }, id, 'approve', undefined, fresh)).toMatchObject({ ok: true });
      expect(await k.isPublic()).toBe(true);
    });

    it('KEPT: asked again with the content as it was, the first notice\'s button approves it', async () => {
      await k.store('the first text');
      const { id } = await k.ask();
      const [seen] = await openNotices();
      expect((await k.ask()).id).toBe(id);
      expect(await press(id, approveBody(seen!))).toMatchObject({ ok: true });
      expect(await k.isPublic()).toBe(true);
    });

    it('KEPT: a decision without a revision is taken as before', async () => {
      const { id } = await movedAfterShown();
      expect(await press(id, { decision: 'approve' })).toMatchObject({ ok: true });
      expect(await k.isPublic()).toBe(true);
    });

    it('KEPT: a decline from the earlier notice declines', async () => {
      const { id, seen } = await movedAfterShown();
      expect(await press(id, seen.actions!.find(a => a.id === 'decline')!.body)).toMatchObject({ ok: true, decision: 'decline' });
      expect(await k.isPublic()).toBe(false);
      expect(await waiting()).toEqual([]);
    });
  });
}

describe('content that is the same under another version', () => {
  it('KEPT: the first notice still has its button, and it approves the record', async () => {
    await kinds.memory!.store('the text');
    const { id } = await kinds.memory!.ask();
    const [seen] = await openNotices();
    await kinds.memory!.store('the text');
    await kinds.memory!.ask();
    expect(await openNotices()).toHaveLength(1);
    expect((await waiting())[0]!.target.version).toBe(2);
    expect(await press(id, approveBody(seen!))).toMatchObject({ ok: true });
    expect(await kinds.memory!.isPublic()).toBe(true);
  });
});

describe('a request whose content is several records, or a version alone', () => {
  const pkg = (entries: string, digests: string) => ({ kind: 'knowledge' as const, title: 'the knowledge package p1', name: 'p1', change: toPublic('owner'), requested_by: asker, target: { namespace: ALICE, package_id: 'p1', version: 1, entries, entry_digests: digests } });
  const file = async (draft: PublishRequestDraft) => {
    const out = await filePublishRequest(ctx(), ALICE, draft);
    if (!out.ok) throw new Error(out.message);
    return out.request;
  };

  it('REFUSED: a knowledge package whose entry changed since', async () => {
    const entries = JSON.stringify({ 'packages/p1/a': 1 });
    const first = await file(pkg(entries, JSON.stringify({ 'packages/p1/a': 'd1' })));
    const [seen] = await openNotices();
    expect((await file(pkg(entries, JSON.stringify({ 'packages/p1/a': 'd2' })))).id).toBe(first.id);
    expect(await press(first.id, approveBody(seen!))).toMatchObject({ ok: false, code: 'REQUEST_CHANGED' });
    expect(await waiting()).toHaveLength(1);
  });

  it('REFUSED: an app published again; the refusal names its new version', async () => {
    const app = (version: number) => ({ kind: 'app' as const, title: 'the app quiz.html', name: 'quiz.html', change: toPublic('private'), requested_by: asker, target: { owner: 'alice', filename: 'quiz.html', version } });
    const first = await file(app(1));
    const [seen] = await openNotices();
    await file(app(2));
    expect(await press(first.id, approveBody(seen!))).toMatchObject({ ok: false, code: 'REQUEST_CHANGED', message: expect.stringContaining('version 2') });
  });

  it('REFUSED: a cortex that opens another board since; more posts in the same board change nothing', async () => {
    await kinds.cortex!.store('text');
    const cortex = (boards: Array<[string, number]>): Omit<PublishRequestDraft, 'requested_by'> => ({
      kind: 'cortex', target: { name: 'cx', version: '1.0.0' }, title: 'the cortex library cx', name: 'cx', change: toPublic('private'),
      opens: boards.map(([id, posts]) => ({ kind: 'board', id, name: id, posts })),
    });
    const { id } = await ask(cortex([['talk', 3]]));
    const [seen] = await openNotices();
    const before = await readRevision(id);
    await ask(cortex([['talk', 4]]));
    expect(await readRevision(id)).toBe(before);
    await ask(cortex([['talk', 4], ['news', 0]]));
    expect(await press(id, approveBody(seen!))).toMatchObject({ ok: false, code: 'REQUEST_CHANGED', message: expect.stringContaining('news') });
    expect(await kinds.cortex!.isPublic()).toBe(false);
  });
});

describe('the revision itself', () => {
  it('a target that binds no content has none, so its decision is as before', async () => {
    const board = { kind: 'board' as const, title: 'the board talk', name: 'talk', change: toPublic('private'), requested_by: asker, target: { board_id: 'b1', name: 'talk' } };
    expect(requestRevision(board)).toBeUndefined();
    const out = await filePublishRequest(ctx(), ALICE, board);
    expect(out.ok && await readRevision(out.request.id)).toBeUndefined();
    expect(approveBody((await openNotices())[0]!)).toEqual({ decision: 'approve' });
  });

  it('a question that makes nothing public says that nothing was allowed', () => {
    const lia = { kind: 'lia-approval' as const, title: 'the balancing test of the app quiz.html', target: { lia: 'l1', digest: 'd' }, approval: { approver: 'owner' as const } };
    expect(requestRevision(lia)).toEqual(expect.any(String));
    expect(revisionChangedMessage(lia)).toMatch(/^The balancing test of the app quiz\.html changed .*Nothing was allowed/);
  });
});
