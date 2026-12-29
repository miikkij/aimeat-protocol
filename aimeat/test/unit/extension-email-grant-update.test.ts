/**
 * @file test/unit/extension-email-grant-update.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an extension update answers about the operator's grant to email any address
 *   (services/extension/email-policy-ask.ts emailGrantAfterWrite; appdev pitfall
 *   ext/extension-update-drops-email-policy).
 *
 *   Through the MCP tool aimeat_extension_install on real in-memory SQLite and the real sandbox: an
 *   update whose manifest does not name emailPolicy leaves the code unable to email a stranger, files
 *   the operators' question, and the approval of that question lets the same action send again.
 *   Then the cases of the function: a manifest that declines the grant, an operator's update, an
 *   extension that never held it, and a question that could not be filed.
 *
 *   FAIL FIRST, 2026-12-29: on the old code the update over MCP answered no approval_request.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-email-grant-update.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { EmailService } from '../../src/services/email.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { registerExtensionsTools } from '../../src/mcp/extensions.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { actionCodeDigest, emailGrantAfterWrite } from '../../src/services/extension/email-policy-ask.js';
import { applyExtensionEmailPolicy } from '../../src/services/publish-decisions/internal/apply-extension-email-policy.js';
import { listPublishRequests, type PublishRequest } from '../../src/services/publish-requests/store.js';

const NODE = 'ext-email-grant-node';
const AGENT = `claude#alice@${NODE}`;
const STRANGER = 'bob@example.test';
type Answer = { content: Array<{ text: string }>; isError?: boolean };
let storage: Storage;
let config: AimeatConfig;
const tools = new Map<string, (args: Record<string, unknown>) => Promise<Answer>>();

/** A manifest at `version`; `policy` is its emailPolicy, absent when undefined. */
const manifest = (version: string, policy?: string) => JSON.stringify({
  metadata: { name: 'alice-mailer', version, description: 'mails', author: 'alice' },
  config: { greeting: { default: 'Hi' }, ...(policy ? { emailPolicy: { default: policy } } : {}) },
  actions: [{ id: 'send', method: 'POST', path: '/send', script: 'send.js' }],
  limits: { memory_mb: 16, timeout_ms: 5000, max_api_calls: 10 },
});
const script = (version: string) =>
  `export default async function(ctx) { return { sent: await ctx.email(${JSON.stringify(STRANGER)}, "Hi", "Body") }; }\n// ${version}`;

const call = async (name: string, args: Record<string, unknown>) => {
  const out = await tools.get(name)!(args);
  expect(out.isError, out.content[0]?.text).toBeFalsy();
  return JSON.parse(out.content[0]!.text);
};
const update = (version: string) => call('aimeat_extension_install', { manifest: manifest(version), scripts: { 'send.js': script(version) }, update: true, activate: true });
const send = () => call('aimeat_extension_invoke', { extension_name: 'alice-mailer', action_id: 'send', input: {} });

beforeAll(async () => {
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const [name, roles] of [['carol', ['owner', 'operator']], ['alice', ['owner']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: new Date().toISOString() } as never);
  }
  const mcp = {
    registerTool: (name: string, _def: unknown, handler: (args: Record<string, unknown>) => Promise<Answer>) => { tools.set(name, handler); },
    registerResource: () => {},
  };
  registerExtensionsTools(mcp as never, storage, config, () => AGENT, () => {}, () => {}, [],
    () => agentSessionCaller(AGENT, 'alice', ['ext:write', 'ext:invoke'], NODE, storage));
});

afterEach(() => { provideNodeService('email', null); });

describe('an update over MCP whose manifest does not name emailPolicy', () => {
  it('stops the mail to a stranger, asks the operators, and their approval lets it send again', async () => {
    const sent: string[] = [];
    provideNodeService('email', { enabled: true, sendNotification: vi.fn(async (to: string) => { sent.push(to); return true; }) } as unknown as EmailService);
    await call('aimeat_extension_install', { manifest: manifest('1.0.0'), scripts: { 'send.js': script('1.0.0') }, activate: true });
    const installed = (await storage.getExtension('alice-mailer'))!;
    await storage.updateExtension('alice-mailer', { config: { ...installed.config, emailPolicy: 'unrestricted' } });
    expect(await send()).toEqual({ sent: true });

    const answer = await update('1.0.1');
    expect(answer.approval_request).toMatchObject({ status: 'awaiting_operator', kind: 'extension-email-policy' });
    expect(await send()).toEqual({ sent: false });
    expect(sent).toEqual([STRANGER]);

    const now = (await storage.getExtension('alice-mailer'))!;
    const request = { target: { extension: now.name, installer: 'alice', version: '1.0.1', digest: actionCodeDigest(now.actions) } } as unknown as PublishRequest;
    expect(await applyExtensionEmailPolicy({ storage, config }, `alice@${NODE}`, request)).toEqual({ ok: true });
    expect(await send()).toEqual({ sent: true });
  }, 60_000);
});

describe('emailGrantAfterWrite', () => {
  const requester = { principal: AGENT, kind: 'agent' as const, sub: AGENT };
  const ext = (policy?: string, name = 'alice-news') => ({
    name, version: '2.0.0', installedBy: 'alice', actions: [], config: policy ? { emailPolicy: policy } : {},
  }) as unknown as ExtensionRecord;
  /** The record as the write stored it: the question is about what is stored. */
  const stored = async (record: ExtensionRecord): Promise<ExtensionRecord> => {
    const full = {
      ...record, description: 'mails', author: 'alice', status: 'inactive', requiredApis: [], installedAt: new Date().toISOString(),
      limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] },
    } as unknown as ExtensionRecord;
    if (await storage.getExtension(record.name)) await storage.updateExtension(record.name, { version: full.version, config: full.config });
    else await storage.createExtension(full);
    return (await storage.getExtension(record.name))!;
  };
  const ask = async (w: { written?: string; before?: string | null; policy?: string; isOperator?: boolean; name?: string }, store: Storage = storage) =>
    emailGrantAfterWrite({ storage: store, config }, {
      written: await stored(ext(w.written, w.name)), before: w.before === null ? null : ext(w.before), manifestYaml: manifest('2.0.0', w.policy),
      isOperator: w.isOperator ?? false, requester,
    });
  const nothing = { answer: {}, warnings: [] };

  it('says nothing when the extension never held the grant and the manifest does not ask for it', async () => {
    expect(await ask({ before: undefined })).toEqual(nothing);
    expect(await ask({ before: null })).toEqual(nothing);
    expect(await ask({ before: 'restricted' })).toEqual(nothing);
    expect(await ask({ before: undefined, isOperator: true })).toEqual(nothing);
  });

  it('says nothing when the record written holds the grant', async () => {
    expect(await ask({ written: 'unrestricted', before: 'unrestricted' })).toEqual(nothing);
    expect(await ask({ written: 'unrestricted', before: 'unrestricted', policy: 'unrestricted', isOperator: true })).toEqual(nothing);
  });

  it('says nothing when the manifest itself names a narrower policy', async () => {
    expect(await ask({ before: 'unrestricted', policy: 'restricted' })).toEqual(nothing);
    expect(await ask({ written: 'restricted', before: 'unrestricted', policy: 'restricted', isOperator: true })).toEqual(nothing);
  });

  it('tells an operator whose update removed the grant how to set it again, and files nothing', async () => {
    const out = await ask({ before: 'unrestricted', isOperator: true });
    expect(out.answer).toEqual({});
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toContain('aimeat_extension_config_set');
    expect(out.warnings[0]).toContain('/v1/extensions/alice-news/config');
  });

  it('asks as a code change when the grant was held, and as a request when it was not', async () => {
    const held = await ask({ before: 'unrestricted' });
    expect(held.answer.approval_request).toMatchObject({ status: 'awaiting_operator' });
    expect((held.answer.approval_request as { why: string }).why).toMatch(/code of alice-news changed/);
    // Another extension: one question stands per asker and extension.
    const wanted = await ask({ before: null, policy: 'unrestricted', name: 'alice-digest' });
    expect((wanted.answer.approval_request as { why: string }).why).not.toMatch(/changed/);
  });

  it('moves every waiting question about the extension to the new code, under its own asker, and none for a declining manifest', async () => {
    const name = 'alice-weekly';
    const alice = { principal: `alice@${NODE}`, kind: 'person' as const, sub: 'alice' };
    const targets = async () => (await listPublishRequests(storage, `alice@${NODE}`))
      .filter(r => r.target.extension === name).map(r => [r.requested_by.principal, r.target.version]).sort();
    const first = (await ask({ before: 'unrestricted', name })).answer.approval_request as { request_id: string };
    const later = { ...ext(undefined, name), version: '2.0.1' } as ExtensionRecord;
    const write = async (written: ExtensionRecord, policy?: string) => emailGrantAfterWrite({ storage, config },
      { written: await stored(written), before: ext(undefined, name), manifestYaml: manifest('2.0.1', policy), isOperator: false, requester: alice });

    expect(await write(later, 'restricted')).toEqual(nothing);
    expect(await targets()).toEqual([[AGENT, '2.0.0']]);

    // Another principal, silent manifest: the agent's question moves, and no second one is filed.
    const moved = (await write(later)).answer.approval_request as { request_id: string; why: string };
    expect(moved.request_id).toBe(first.request_id);
    expect(moved.why).toMatch(/code of alice-weekly changed/);
    expect(await targets()).toEqual([[AGENT, '2.0.1']]);

    // Another principal that asks for the grant itself hears the answer to a question of its own; both name the newest code.
    const own = (await write({ ...later, version: '2.0.2' }, 'unrestricted')).answer.approval_request as { request_id: string };
    expect(own.request_id).not.toBe(first.request_id);
    expect(await targets()).toEqual([[`alice@${NODE}`, '2.0.2'], [AGENT, '2.0.2']]);
  });

  it('moves the question again when other code was stored while it was filed', async () => {
    const name = 'alice-monthly';
    const early = await stored(ext(undefined, name));
    await stored({ ...ext(undefined, name), version: '2.0.1' } as ExtensionRecord);
    let reads = 0;
    // The first read answers the record as it stood just before the later write.
    const late = new Proxy(storage, {
      get: (target, prop) => {
        const v = Reflect.get(target, prop) as unknown;
        if (typeof v !== 'function') return v;
        const method = (v as (...a: unknown[]) => Promise<unknown>).bind(target);
        return prop === 'getExtension' ? async (...a: unknown[]) => (reads++ === 0 ? early : method(...a)) : method;
      },
    }) as Storage;
    await emailGrantAfterWrite({ storage: late, config }, { written: early, before: ext('unrestricted', name), manifestYaml: manifest('2.0.0'), isOperator: false, requester });
    const asked = (await listPublishRequests(storage, `alice@${NODE}`)).filter(r => r.target.extension === name);
    expect(asked.map(r => r.target.version)).toEqual(['2.0.1']);
  });

  it('answers approval_warnings when the question cannot be filed, and does not throw', async () => {
    const broken = new Proxy(storage, {
      get: (target, prop, receiver) => prop === 'getMemory' || prop === 'setMemory' || prop === 'setMemoryIfVersion' || prop === 'listMemory'
        ? async () => { throw new Error('the store is away'); }
        : typeof Reflect.get(target, prop, receiver) === 'function' ? (Reflect.get(target, prop, receiver) as (...a: unknown[]) => unknown).bind(target) : Reflect.get(target, prop, receiver),
    }) as Storage;
    const out = await ask({ before: 'unrestricted' }, broken);
    expect(out.answer.approval_request).toBeUndefined();
    expect(out.answer.approval_warnings).toMatchObject([{ code: 'APPROVAL_NOT_ASKED' }]);
  });
});
