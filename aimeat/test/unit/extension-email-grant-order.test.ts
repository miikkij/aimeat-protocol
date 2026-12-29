/**
 * @file test/unit/extension-email-grant-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operators' question about an extension's email grant when two acts overlap
 *   (services/extension/email-policy-ask.ts emailGrantAfterWrite), through the MCP tool
 *   aimeat_extension_install on SQLite. The storage only answers one call later than it does by
 *   itself; nothing else is changed.
 *     - An earlier update that finishes after a later one leaves the question on the code that runs,
 *       so the approval gives the grant to that code.
 *     - An approval that lands between an update's read and its write is not lost without a word: the
 *       new code does not hold the grant, and the update's answer says it.
 *   FAIL FIRST, 2026-12-29: both were red when the question was about the record the caller wrote and
 *   the grant was read from the record the caller had read (change proof).
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-email-grant-order.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (change proof on the pitfall registry round).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerExtensionsTools } from '../../src/mcp/extensions.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';

const NODE = 'email-order-node';
const AGENT = `claude#alice@${NODE}`;
type Answer = { content: Array<{ text: string }>; isError?: boolean };
type Method = (...args: unknown[]) => Promise<unknown>;
let storage: Storage;
let config: AimeatConfig;
/** The kept copy of `version` is stored only after `until`. */
let hold: { version: string; until: Promise<void> } | null = null;
/** The next read of a kept version waits for `until`: an update between its read and its write. */
let holdRead: { until: Promise<void>; reached: () => void } | null = null;
let install: (version: string) => Promise<{ approval_request?: unknown; warnings?: string[] }>;

const manifest = (version: string) => JSON.stringify({
  metadata: { name: 'alice-mailer', version, description: 'mails', author: 'alice' },
  config: { greeting: { default: 'Hi' } },
  actions: [{ id: 'send', method: 'POST', path: '/send', script: 'send.js' }],
  limits: { memory_mb: 16, timeout_ms: 5000, max_api_calls: 10 },
});

/** A promise and the function that settles it. */
function gate(): { until: Promise<void>; open: () => void } {
  let open!: () => void;
  const until = new Promise<void>(resolve => { open = resolve; });
  return { until, open };
}

beforeEach(async () => {
  hold = null; holdRead = null;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  const real = new SqliteStorage(':memory:') as unknown as Storage;
  storage = new Proxy(real, {
    get(target, prop) {
      const v = Reflect.get(target, prop) as unknown;
      if (typeof v !== 'function') return v;
      const method = (v as Method).bind(target);
      if (prop === 'getComponentVersion') {
        return async (...a: unknown[]) => { const h = holdRead; if (h) { h.reached(); await h.until; } return method(...a); };
      }
      if (/ComponentVersion/.test(String(prop)) && !/^(get|list|has|count)/.test(String(prop))) {
        return async (...a: unknown[]) => {
          if (hold && JSON.stringify(a).includes(`"version":"${hold.version}"`)) await hold.until;
          return method(...a);
        };
      }
      return method;
    },
  });
  for (const [name, roles] of [['carol', ['owner', 'operator']], ['alice', ['owner']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: new Date().toISOString() } as never);
  }
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<Answer>>();
  registerExtensionsTools({
    registerTool: (n: string, _d: unknown, h: (a: Record<string, unknown>) => Promise<Answer>) => { tools.set(n, h); }, registerResource: () => {},
  } as never, storage, config, () => AGENT, () => {}, () => {}, [], () => agentSessionCaller(AGENT, 'alice', ['ext:write'], NODE, storage));
  install = async version => {
    const out = await tools.get('aimeat_extension_install')!({
      manifest: manifest(version), scripts: { 'send.js': `export default async function(ctx) { return {}; }\n// ${version}` }, update: true,
    });
    expect(out.isError, out.content[0]!.text).toBeFalsy();
    return JSON.parse(out.content[0]!.text);
  };
  await install('1.0.0');
  const ext = (await storage.getExtension('alice-mailer'))!;
  await storage.updateExtension('alice-mailer', { config: { ...ext.config, emailPolicy: 'unrestricted' } });
});

const question = async () => (await listPublishRequests(storage, `alice@${NODE}`)).find(r => r.kind === 'extension-email-policy')!;
const carolApproves = async (id: string) => {
  const carol = callerFromAuth({ sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: [] }, NODE, storage);
  return (await decidePublishRequest({ storage, config }, { caller: carol }, id, 'approve', 'alice')).ok;
};

describe('the operators\' question about an update', () => {
  it('names the code that runs when the earlier update finishes after the later one', async () => {
    const snapshot = gate();
    hold = { version: '1.1.0', until: snapshot.until };
    const first = install('1.1.0');
    while ((await storage.getExtension('alice-mailer'))!.version !== '1.1.0') await new Promise(r => setTimeout(r, 5));
    await install('1.1.1');
    snapshot.open();
    await first;

    expect((await storage.getExtension('alice-mailer'))!.version).toBe('1.1.1');
    const q = await question();
    expect({ question: q.target.version, approved: await carolApproves(q.id) }).toEqual({ question: '1.1.1', approved: true });
    expect((await storage.getExtension('alice-mailer'))!.config!.emailPolicy).toBe('unrestricted');
  }, 60_000);

  it('is asked, or the loss is said, when an approval lands while an update is on its way', async () => {
    await install('1.1.0');
    const q = await question();
    const read = gate(); const at = gate();
    holdRead = { until: read.until, reached: at.open };
    const update = install('1.1.1');
    await at.until;
    expect(await carolApproves(q.id)).toBe(true);
    expect((await storage.getExtension('alice-mailer'))!.config!.emailPolicy).toBe('unrestricted');
    read.open();
    const answer = await update;
    const now = (await storage.getExtension('alice-mailer'))!;
    // The grant does not pass to code no operator saw.
    expect([now.version, now.config!.emailPolicy]).toEqual(['1.1.1', undefined]);
    expect(answer.approval_request).toMatchObject({ status: 'awaiting_operator' });
    expect((await listPublishRequests(storage, `alice@${NODE}`)).filter(r => r.state === 'awaiting_owner').map(r => r.target.version)).toEqual(['1.1.1']);
  }, 60_000);
});
