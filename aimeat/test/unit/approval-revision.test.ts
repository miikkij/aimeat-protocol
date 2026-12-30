/**
 * @file test/unit/approval-revision.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's approval about an extension's code is for the version that was shown. A
 *   question that waits moves to every later version of the code under the same request id
 *   (services/publish-requests/store.ts), so the request, the Allow button and the MCP tool carry a
 *   `revision` made of the version and the digest it binds, and the decision
 *   (services/publish-decisions/decide.ts) refuses an approval that names an earlier one. Both kinds:
 *   the email grant (extension-email-policy) and a package's held code (extension-code).
 *
 *   FAIL FIRST, 2026-12-30: every case but "a decision without a revision" was red on the old code: the
 *   summary and the button had no revision, and the approval of the earlier one gave the grant to the
 *   later code.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approval-revision.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, unit S, F1).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { decidePublishRequest, readPublishRequestFor } from '../../src/services/publish-decisions/decide.js';
import { askOperatorsForEmailPolicy } from '../../src/services/extension/email-policy-ask.js';
import { askOperatorsForExtensionCode } from '../../src/services/extension/code-hold.js';
import { registerPublishRequestTools } from '../../src/mcp/publish-requests.js';

const NODE = 'revision-node';
const ALICE = `alice@${NODE}`;
const CAROL = `carol@${NODE}`;
const AGENT = `claude#${ALICE}`;
const asker = { principal: AGENT, kind: 'agent' as const, sub: AGENT };
type Action = { id: string; body: Record<string, unknown> };
type Notice = { title: string; body: string; actions?: Action[]; answered?: unknown; i18n?: { key: string; vars: Record<string, string> } };

let storage: Storage;
let config: AimeatConfig;
const ctx = () => ({ storage, config });
const carol = () => callerFromAuth({ sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: [] }, NODE, storage);
const code = (script: string) => [{ id: 'send', method: 'POST', path: '/send', scriptContent: script, inputSchema: {}, outputSchema: {} }];

/** Alice's extension at `version`, and the question about it asked (again) by her agent. */
const kinds = {
  'extension-email-policy': {
    ask: async () => { await askOperatorsForEmailPolicy(ctx(), (await storage.getExtension('mailer'))!, asker, 'code-changed'); },
    given: async () => (await storage.getExtension('mailer'))!.config?.emailPolicy === 'unrestricted',
  },
  'extension-code': {
    ask: async () => { await askOperatorsForExtensionCode(ctx(), (await storage.getExtension('mailer'))!, asker, 'mail-pack'); },
    given: async () => (await storage.getExtension('mailer'))!.status === 'active',
  },
};

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  const at = new Date().toISOString();
  for (const [name, roles] of [['carol', ['owner', 'operator']], ['alice', ['owner']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: at } as never);
  }
  await storage.createExtension({
    name: 'mailer', version: '1.1.0', description: 'd', author: 'alice', actions: code('// first'), requiredApis: [], limits: {}, federation: {},
    scopes: [], hooks: [], capabilities: {}, config: {}, status: 'inactive', installedBy: 'alice', installedAt: at,
  } as never);
});

/** The notices with buttons on the operator's page, newest first. */
async function openNotices(): Promise<Notice[]> {
  const rows = await storage.listMemory(CAROL, { prefix: 'notif.' });
  return rows.map(r => r.value as Notice).filter(n => !n.answered && n.actions?.some(a => a.id === 'allow'));
}
const allowBody = (n: Notice) => n.actions!.find(a => a.id === 'allow')!.body;
/** Press a button: its body goes to the decision as the route passes it. */
const press = (id: string, body: Record<string, unknown>) =>
  decidePublishRequest(ctx(), { caller: carol() }, id, body.decision, body.account, body.revision);
const waiting = async () => (await listPublishRequests(storage, ALICE)).filter(r => r.state === 'awaiting_owner');
const readRevision = async (id: string) => {
  const out = await readPublishRequestFor(ctx(), { caller: carol() }, id, 'alice');
  return out.ok ? (out.request as { revision?: string }).revision : undefined;
};

for (const [kind, k] of Object.entries(kinds)) {
  describe(`an approval of ${kind}`, () => {
    /** The question about 1.1.0, as the operator reads it, and then 1.1.1 stored and asked about. */
    async function movedAfterReading() {
      await k.ask();
      const [q] = await waiting();
      const revision = await readRevision(q!.id);
      const [seen] = await openNotices();
      await storage.updateExtension('mailer', { version: '1.1.1', actions: code('// second') } as never);
      await k.ask();
      return { id: q!.id, revision, seen: seen! };
    }

    it('that names the version read is refused when the code changed since, and the request still waits', async () => {
      const { id, revision } = await movedAfterReading();
      expect(revision).toEqual(expect.any(String));
      const out = await decidePublishRequest(ctx(), { caller: carol() }, id, 'approve', 'alice', revision);
      expect(out).toMatchObject({ ok: false, status: 409, code: 'REQUEST_CHANGED', message: expect.stringContaining('1.1.1') });
      expect(await k.given()).toBe(false);
      expect((await waiting()).map(r => [r.id, r.target.version])).toEqual([[id, '1.1.1']]);

      // Kept: read again and approve what is there now.
      const now = await readRevision(id);
      expect(now).not.toBe(revision);
      expect(await decidePublishRequest(ctx(), { caller: carol() }, id, 'approve', 'alice', now)).toMatchObject({ ok: true });
      expect(await k.given()).toBe(true);
    });

    it('from the notice of the earlier version changes nothing; the new notice names its version and gives it', async () => {
      const { id, seen } = await movedAfterReading();
      expect(await press(id, allowBody(seen))).toMatchObject({ ok: false, status: 409, code: 'REQUEST_CHANGED' });
      expect(await k.given()).toBe(false);

      const [fresh, ...others] = await openNotices();
      expect(others).toEqual([]);
      expect(fresh!.body).toContain('1.1.1');
      expect(fresh!.i18n!.vars.version).toBe('1.1.1');
      expect(await press(id, allowBody(fresh!))).toMatchObject({ ok: true });
      expect(await k.given()).toBe(true);
    });

    it('kept: a decision without a revision is taken as before', async () => {
      const { id } = await movedAfterReading();
      expect(await press(id, { decision: 'approve', account: ALICE })).toMatchObject({ ok: true });
      expect(await k.given()).toBe(true);
    });

    it('from a chat: aimeat_publish_requests answers the revision and takes it back', async () => {
      let tool!: (a: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
      registerPublishRequestTools({ registerTool: (_n: string, _d: unknown, h: typeof tool) => { tool = h; } } as never, storage, config, carol);
      const { id, revision } = await movedAfterReading();
      const refused = await tool({ request_id: id, decision: 'approve', account: 'alice', revision });
      expect([refused.isError, refused.content[0]!.text.slice(0, 15)]).toEqual([true, 'REQUEST_CHANGED']);
      const read = JSON.parse((await tool({ request_id: id, account: 'alice' })).content[0]!.text).request;
      const done = await tool({ request_id: id, decision: 'approve', account: 'alice', revision: read.revision });
      expect(done.isError, done.content[0]!.text).toBeFalsy();
      expect(await k.given()).toBe(true);
    });
  });
}
