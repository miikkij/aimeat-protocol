/**
 * @file test/unit/shown-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A name that a person reads before they decide holds no character they cannot see
 *   (isShownName, src/models/input-limits.ts): no control character, no text direction mark and no
 *   zero-width mark. Asked where a name is set or a sign-in starts: an OAuth client's registration and
 *   its own document, an agent's and an ecosystem app's sign-in, a new account, a new agent, an accepted
 *   invitation, and the account's own profile.
 *
 *   Names in every script pass, also the ones that are written with a joiner: a family emoji, a flag of
 *   Scotland, a Persian and a Hindi name. A name stored before the rule stays, and may be sent back.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/shown-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-8).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootNode, type BootedNode } from '../helpers/boot-node.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { signInTextRefusal } from '../../src/services/agent/sign-in-text.js';
import { parseClientDocument } from '../../src/services/oauth/client-metadata.js';
import { AgentRegistrationSchema, GhiiRegistrationSchema, GhiiWebRegistrationSchema, OwnerRegistrationSchema } from '../../src/models/schemas.js';
import { InviteAcceptSchema } from '../../src/models/invite-accept-schemas.js';

const HIDDEN: Record<string, string> = {
  'a right-to-left override': 'Claude\u202Etxt.exe',
  'an isolate': 'Claude \u2066Code\u2069',
  'a zero-width space': 'Cla\u200Bude',
  'a word joiner': 'Cla\u2060ude',
  'a soft hyphen': 'Cla\u00ADude',
  'a byte order mark inside': 'Cla\uFEFFude',
  'a right-to-left mark': 'Claude\u200F',
  'tag characters without a flag': 'Claude\u{E0041}\u{E0042}',
  'a line break inside': 'Claude\nCode',
  'an escape': 'Claude\u001B[31m',
};
const SHOWN: Record<string, string> = {
  English: 'Claude Code (work laptop)',
  Finnish: 'Äidin ja isän apuri',
  Chinese: '花园助手',
  Arabic: 'مساعد الحديقة',
  'Persian, with a non-joiner': 'می\u200Cخواهم',
  'Hindi, with a joiner': 'क्\u200Dष',
  'a family emoji': '\u{1F469}\u200D\u{1F469}\u200D\u{1F467} Home',
  'the flag of Scotland': '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} Alba',
  'a heart with its variation selector': '\u2764\uFE0F Garden',
  'a letter of four bytes': '𠮷田',
  'an Arabic year sign': '\u06011447',
  'a trailing line break': 'Claude Code\n',
};

describe('the pure rules', () => {
  const schemas = {
    'POST /v1/owners': (display_name: string) => OwnerRegistrationSchema.safeParse({ name: 'alice', public_key: 'pk', display_name }).success,
    'POST /v1/agents': (display_name: string) => AgentRegistrationSchema.safeParse({ name: 'claude', owner: 'alice', display_name }).success,
    'POST /v1/ghii': (display_name: string) => GhiiRegistrationSchema.safeParse({ username: 'alice', display_name }).success,
    'POST /v1/ghii/register-web': (display_name: string) => GhiiWebRegistrationSchema.safeParse({ username: 'alice', display_name }).success,
    'an accepted invitation': (display_name: string) => InviteAcceptSchema.safeParse({ username: 'alice', display_name }).success,
    'an agent\'s or an ecosystem app\'s sign-in': (display_name: string) => signInTextRefusal({ display_name }) === null,
    'a client\'s own document': (client_name: string) => parseClientDocument('https://client.test/c.json',
      JSON.stringify({ client_id: 'https://client.test/c.json', client_name, redirect_uris: ['https://client.test/cb'] }))?.clientName === client_name,
  };
  for (const [where, takes] of Object.entries(schemas)) {
    it(`${where}: a character nobody sees is refused`, () => {
      for (const [what, name] of Object.entries(HIDDEN)) expect(takes(name), what).toBe(false);
    });
    it(`${where}: USE KEPT, a name in every script passes`, () => {
      for (const [what, name] of Object.entries(SHOWN)) expect(takes(name), what).toBe(true);
    });
  }

  it('a document with such a name is still read, and the person sees its address in place of the name', () => {
    const read = parseClientDocument('https://client.test/c.json', JSON.stringify({ client_id: 'https://client.test/c.json', client_name: HIDDEN['an isolate'], redirect_uris: ['https://client.test/cb'] }));
    expect(read).toMatchObject({ clientName: 'https://client.test/c.json', redirectUris: ['https://client.test/cb'] });
  });

  it('a description of a sign-in may hold any text, as before', () => {
    expect(signInTextRefusal({ description: 'Line one\nשלום\u200F line two' })).toBeNull();
  });
});

describe('the endpoints', () => {
  let node: BootedNode;
  let token = '';
  const OLD = 'Bob \u200Fold';
  beforeAll(async () => {
    node = await bootNode({ port: 28_498, nodeId: 'aimeat-unit-001-names' });
    const at = new Date().toISOString();
    await node.storage.createOwner({ name: 'bob', displayName: OLD, publicKey: (await generateKeyPair()).publicKey, roles: ['owner'], createdAt: at });
    await node.storage.createGHII({ username: 'bob', nodeId: node.nodeId, ghii: `bob@${node.nodeId}`, displayName: OLD, ownerName: 'bob', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    token = await issueJWT({ sub: 'bob', owner: 'bob', node: node.nodeId, roles: ['owner'], scopes: ['*'] }, 3600, generateSessionId());
  }, 120_000);
  afterAll(async () => { node?.scheduler?.stop?.(); await new Promise(r => { if (node) node.server.close(r); else r(null); }); });

  const send = async (method: string, path: string, body: unknown, auth = false) => {
    const res = await fetch(`${node.baseUrl}${path}`, { method, headers: { 'content-type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as { error?: unknown; error_description?: string; client_name?: string } };
  };
  const register = (client_name: string) => send('POST', '/v1/mcp/register', { client_name, redirect_uris: ['http://127.0.0.1:9/cb'] });
  const profile = (body: Record<string, unknown>) => send('PUT', '/v1/ghii', body, true);
  const stored = async () => (await node.storage.getGHII(`bob@${node.nodeId}`))!.displayName;

  it('an OAuth client registers with a name that is all seen', async () => {
    const no = await register(HIDDEN['a right-to-left override']);
    expect(no.status).toBe(400);
    expect(no.body.error).toBe('invalid_client_metadata');
    expect(no.body.error_description).toContain('cannot be seen');
    const yes = await register(SHOWN['a family emoji']);
    expect(yes.status).toBe(201);
    expect(yes.body.client_name).toBe(SHOWN['a family emoji']);
  });

  it('a stored name with such a mark stays and may be sent back, and a new one is refused', async () => {
    expect((await profile({ display_name: OLD, bio: 'Gardener' })).status, 'USE KEPT').toBe(200);
    expect(await stored()).toBe(OLD);
    const no = await profile({ display_name: HIDDEN['a zero-width space'], bio: 'changed' });
    expect(no.status).toBe(400);
    expect(JSON.stringify(no.body.error)).toContain('display_name');
    expect(await stored()).toBe(OLD);
    expect((await profile({ display_name: SHOWN['Persian, with a non-joiner'] })).status).toBe(200);
    expect(await stored()).toBe(SHOWN['Persian, with a non-joiner']);
  });

  it('a device sign-in with such a name is refused before a code is made', async () => {
    const start = (display_name: string) => send('POST', '/v1/agents/device-authorize', { agent_name: 'claude', owner: 'bob', display_name });
    expect((await start(HIDDEN['an isolate'])).status).toBe(400);
    expect(await node.storage.listPendingDeviceAuthByOwner('bob')).toHaveLength(0);
    expect((await start(SHOWN.Chinese)).status).toBeLessThan(300);
  });
});
