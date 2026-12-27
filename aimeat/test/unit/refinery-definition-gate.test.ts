/**
 * @file test/unit/refinery-definition-gate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which changes of a mail refinery's definition wait for the owner, on a real SQLite
 *   store through the shared memory write: an agent that may run a refinery and may not read the
 *   owner's mailbox (F-c3bf2bbeba), a search, a start date and kinds that take in more
 *   (F-c4688abc44), and what the question names, and does not name (F-94703fdc57). Each part has the
 *   uses that go through at once as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refinery-definition-gate.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { fillNotifTemplate } from '../../src/services/notifications/recipient-words.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { readPublishRequest, type PublishRequest } from '../../src/services/publish-requests/store.js';
import { approvalDecisionRefusal } from '../../src/services/publish-requests/policy.js';
import { applyRefineryDefinition } from '../../src/services/publish-decisions/internal/apply-refinery-definition.js';

const NODE = 'aimeat-refinery-gate-001';
const OWNER = `alice@${NODE}`;
const RUN_WORDS = ['connections:read-through', 'ai:use', 'organism:rows', 'memory:write'];
const KEY = 'mailbox.config';
type Json = Record<string, unknown>;

let storage: Storage;
let config: AimeatConfig;

const definition = (over: Json = {}): Json => ({
  connectionId: 'conn-alice', provider: 'google-mail', since: '2026-10-01', query: 'label:receipts',
  organismId: 'org-alice', workspaceId: 'ws-a', spaces: { items: 'viesti', events: 'tapahtuma' },
  classes: ['receipt', 'invoice'], thresholds: { clear: 0.8, unclear: 0.5 }, keepText: false, ...over,
});

const seedConnection = (id: string, principal: string) => storage.createConnection({
  id, principal, mode: 'personal', provider: 'google-mail', instance: null, accountLabel: `${id}@mail.example`,
  externalId: id, credential: 'x:y:z', credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active',
  lastOkAt: null, lastError: null, providerClientId: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
} as never);

const seedOrganism = async (id: string, name: string, member: string) => {
  const at = '2026-12-01T00:00:00.000Z';
  await storage.createOrganism({ id, name, description: 'x', type: 'project', interests: [], creatorGhii: member, createdBy: member,
    owners: [member], admins: [], members: [member], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at } as never);
  await storage.createMembership({ id: `m-${id}`, organismId: id, ghii: member, role: 'creator', status: 'active', joinedAt: at } as never);
};

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  }
  await seedConnection('conn-alice', OWNER);
  await seedConnection('conn-robot', `robot#${OWNER}`);
  await seedConnection('conn-other-agent', `helper#${OWNER}`);
  await seedConnection('conn-bob', `bob@${NODE}`);
  await seedOrganism('org-alice', 'Family papers', 'alice');
  await seedOrganism('org-bob', 'Closed circle', 'bob');
  await storage.setMemory({ key: KEY, ownerGaii: OWNER, value: definition(), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
});

interface Writer { principal: string; roles: string[]; scopes: string[]; app?: string }
const robot = (scopes: string[]): Writer => ({ principal: `robot#${OWNER}`, roles: ['agent'], scopes: ['memory:write-as-owner', ...scopes] });
const NARROW = robot(['memory:write']);
const RUNNER = robot(RUN_WORDS);
const READER = robot([...RUN_WORDS, 'connections:read-as-owner']);
const APP_NARROW: Writer = { principal: OWNER, roles: ['app'], scopes: ['memory:write'], app: 'alice/notes.html' };
const APP_RUNNER: Writer = { principal: OWNER, roles: ['app'], scopes: RUN_WORDS, app: 'alice/mail.html' };
const IN_PERSON: Writer = { principal: OWNER, roles: ['owner'], scopes: [] };

/** One write of the whole definition: what is stored after it, and the question it raised. */
async function write(by: Writer, value: Json): Promise<{ stored: Json; request: PublishRequest | null }> {
  const r = await writeMemoryRecord({ storage, config }, { targetGaii: OWNER, ...by }, { key: KEY, value, visibility: 'private', gatePublic: true, pipeline: 'rest.memory' });
  if (!r.ok) throw new Error(`the write was refused: ${r.code} ${r.message}`);
  const id = r.publishRequest?.request_id;
  return {
    stored: (await storage.getMemory(OWNER, KEY))!.value as Json,
    request: id ? await readPublishRequest(storage, OWNER, id) : null,
  };
}
const approve = async (request: PublishRequest | null): Promise<Json> => {
  expect(await applyRefineryDefinition({ storage, config }, OWNER, request!)).toEqual({ ok: true });
  return (await storage.getMemory(OWNER, KEY))!.value as Json;
};

describe('an agent that may run a refinery and may not read the owner\'s mailbox', () => {
  it('is asked about when it moves the owner\'s mail to another workspace with its text', async () => {
    const { stored, request } = await write(RUNNER, definition({ workspaceId: 'ws-robot', keepText: true, thresholds: { clear: 0.9, unclear: 0.5 } }));
    expect(request?.kind).toBe('refinery-definition');
    expect(stored).toMatchObject({ workspaceId: 'ws-a', keepText: false, thresholds: { clear: 0.9 } });
    expect(await approve(request)).toMatchObject({ workspaceId: 'ws-robot', keepText: true, thresholds: { clear: 0.9 } });
  });

  it('is asked about for the mailbox another agent of the owner connected', async () => {
    const { request } = await write(RUNNER, definition({ connectionId: 'conn-other-agent' }));
    expect(request?.kind).toBe('refinery-definition');
  });

  it('is approved by an agent only when that agent may read the owner\'s mailbox', async () => {
    const { request } = await write(RUNNER, definition({ workspaceId: 'ws-robot' }));
    const decider = (scopes: string[]) => ({
      kind: 'agent' as const, principal: `helper#${OWNER}`, auth: { sub: `helper#${OWNER}` }, inPerson: false, has: (w: string) => scopes.includes(w),
    }) as unknown as Parameters<typeof approvalDecisionRefusal>[0];
    const refused = approvalDecisionRefusal(decider(['connections:read-through']), request as never, 'approve', false);
    expect(refused?.code).toBe('SCOPE_DENIED');
    expect(refused?.message).toContain('connections:read-as-owner');
    expect(approvalDecisionRefusal(decider(['connections:read-through', 'connections:read-as-owner']), request as never, 'approve', false)).toBeNull();
  });

  it.each([
    ['the owner in person', IN_PERSON, { workspaceId: 'ws-b', keepText: true, query: '' }],
    ['the refinery app of the owner', APP_RUNNER, { workspaceId: 'ws-b', keepText: true, query: '' }],
    ['an agent that may read the owner\'s mailbox', READER, { workspaceId: 'ws-b', keepText: true, query: '' }],
    ['the agent, for a mailbox it connected itself', RUNNER, { connectionId: 'conn-robot', workspaceId: 'ws-b' }],
    ['the agent, for the fields that are not asked about', RUNNER, { thresholds: { clear: 0.7, unclear: 0.4 }, batchSize: 20 }],
    ['the agent, for a mailbox that does not exist', RUNNER, { connectionId: 'conn-none', workspaceId: 'ws-b' }],
  ] as Array<[string, Writer, Json]>)('goes through at once: %s', async (_who, by, over) => {
    const { stored, request } = await write(by, definition(over));
    expect(request).toBeNull();
    expect(stored).toMatchObject(over);
  });
});

const EVERYTHING = { id: 'all', label: { fi: 'Kaikki', en: 'All' }, process: true, type: 'schema:Message', describe: 'Every message.',
  fields: [{ name: 'body', type: 'string', required: true, describe: 'The full text of the message, word for word.' }] };

describe('the search, the start date and the kinds', () => {
  it.each([
    ['no search', { query: '' }],
    ['another search', { query: 'label:invoices' }],
    ['a search with an alternative', { query: 'label:receipts OR label:private' }],
    ['a search in every folder', { query: 'label:receipts in:anywhere' }],
    ['an earlier start date', { since: '2000-01-01' }],
    ['a start date that is no date', { since: '1' }],
    ['a kind of the writer\'s own', { classes: ['receipt', EVERYTHING] }],
    ['a kind that was not there', { classes: ['receipt', 'invoice', 'personal'] }],
    ['the default kinds in place of two', { classes: undefined }],
  ] as Array<[string, Json]>)('waits for the owner: %s', async (_what, over) => {
    const { stored, request } = await write(APP_NARROW, definition({ ...over, thresholds: { clear: 0.9, unclear: 0.5 } }));
    expect(request?.kind).toBe('refinery-definition');
    const before = definition();
    for (const field of Object.keys(over)) expect(stored[field]).toEqual(before[field]);
    expect(stored.thresholds).toEqual({ clear: 0.9, unclear: 0.5 });
    const after = await approve(request);
    for (const field of Object.keys(over)) expect(after[field]).toEqual(over[field]);
    expect(after).toMatchObject({ connectionId: 'conn-alice', workspaceId: 'ws-a', keepText: false });
  });

  it.each([
    ['one more word in the search', { query: 'label:receipts invoice' }],
    ['one word that leaves mail out', { query: 'label:receipts -from:bob@mail.example' }],
    ['a later start date', { since: '2026-11-01' }],
    ['one kind fewer', { classes: ['receipt'] }],
    ['the same kinds in another order', { classes: ['invoice', 'receipt'] }],
    ['rules, thresholds and the batch size', { rules: [{ match: 'domain', value: 'mail.example', klass: 'receipt' }], thresholds: { clear: 0.7, unclear: 0.4 }, batchSize: 5 }],
  ] as Array<[string, Json]>)('goes through at once: %s', async (_what, over) => {
    const { stored, request } = await write(APP_NARROW, definition(over));
    expect(request).toBeNull();
    expect(stored).toMatchObject(over);
  });

  it('a first search is added at once, and an Outlook search, which replaces the start date, waits', async () => {
    await write(IN_PERSON, definition({ query: '' }));
    expect((await write(APP_NARROW, definition({ query: 'invoice' }))).request).toBeNull();
    await write(IN_PERSON, definition({ provider: 'microsoft-mail', query: '' }));
    expect((await write(APP_NARROW, definition({ provider: 'microsoft-mail', query: 'invoice' }))).request?.kind).toBe('refinery-definition');
  });

  it('only the wider part waits when one write changes several', async () => {
    const { stored, request } = await write(APP_NARROW, definition({ query: '', since: '2026-11-01', classes: ['receipt'] }));
    expect(stored).toMatchObject({ query: 'label:receipts', since: '2026-11-01', classes: ['receipt'] });
    // What the owner changed while the question waited stays: the approval writes the asked field alone.
    await write(IN_PERSON, { ...stored, workspaceId: 'ws-later' });
    expect(await approve(request)).toMatchObject({ query: '', since: '2026-11-01', classes: ['receipt'], workspaceId: 'ws-later' });
  });

  it('the way back to the owner\'s mailbox brings the selection the question named, whatever was written while it waited', async () => {
    const wide = { connectionId: 'conn-robot', query: '', since: '2000-01-01', classes: [EVERYTHING] };
    expect((await write(RUNNER, definition({ connectionId: 'conn-robot' }))).request).toBeNull();
    const { request } = await write(RUNNER, definition());
    expect((await write(RUNNER, definition(wide))).request).toBeNull();
    expect(await approve(request)).toEqual(definition());
  });

  it('a yes to another workspace does not bring the owner\'s mailbox back under a selection made on another one', async () => {
    const { request } = await write(RUNNER, definition({ workspaceId: 'ws-b' }));
    const wide = definition({ connectionId: 'conn-robot', query: '', since: '2000-01-01', classes: [EVERYTHING] });
    expect((await write(RUNNER, wide)).request).toBeNull();
    expect(await applyRefineryDefinition({ storage, config }, OWNER, request!)).toMatchObject({ ok: false, reason: expect.stringContaining('another mailbox') });
    expect((await storage.getMemory(OWNER, KEY))!.value).toEqual(wide);
    // With the mailbox it was asked about in place, the same yes works.
    await write(IN_PERSON, definition());
    expect(await approve(request)).toEqual(definition({ workspaceId: 'ws-b' }));
  });

  it.each([
    ['the owner said yes to another mailbox first', async () => { await approve((await write(RUNNER, definition())).request); }],
    ['the owner changed the mailbox themselves', async () => { await write(IN_PERSON, definition()); }],
  ])('a yes to a wider search of one mailbox does not widen what is read from another: %s', async (_name, move) => {
    await write(IN_PERSON, definition({ connectionId: 'conn-other-agent' }));
    const { request } = await write(RUNNER, definition({ connectionId: 'conn-other-agent', query: '' }));
    await move();
    expect(await applyRefineryDefinition({ storage, config }, OWNER, request!)).toMatchObject({ ok: false, reason: expect.stringContaining('another mailbox') });
    expect((await storage.getMemory(OWNER, KEY))!.value).toEqual(definition());
  });

  it('a request filed before this rule writes the destination and leaves the selection', async () => {
    const old = { target: { key: KEY, owner: 'alice', fields: JSON.stringify({ connectionId: 'conn-alice', provider: 'google-mail', organismId: 'org-alice', workspaceId: 'ws-old', keepText: true }) } } as unknown as PublishRequest;
    const after = await approve(old);
    expect(after).toMatchObject({ workspaceId: 'ws-old', keepText: true, query: 'label:receipts', since: '2026-10-01', classes: ['receipt', 'invoice'] });
    expect('spaces' in after).toBe(false);
  });
});

describe('what the question names', () => {
  const words = (r: PublishRequest | null): string => JSON.stringify([r?.approval?.asks, r?.approval?.i18n]);

  it('the spaces, when they are what changes', async () => {
    const { request } = await write(NARROW, definition({ spaces: { items: 'everyone', events: 'tapahtuma' } }));
    expect(request?.approval?.asks).toContain('everyone');
    expect(request?.approval?.i18n.vars.spaces).toBe('everyone, tapahtuma');
  });

  it('the whole selection on the way to another mailbox, also when it was widened before, on the agent\'s own', async () => {
    const wide = { query: '', since: '2000-01-01', classes: [EVERYTHING] };
    expect((await write(RUNNER, definition({ ...wide, connectionId: 'conn-robot' }))).request).toBeNull();
    const { request } = await write(RUNNER, definition(wide));
    expect(request?.approval?.i18n.key).toBe('approval_refinery_definition_all');
    expect(request?.approval?.asks).toContain('2000-01-01');
    expect(request?.approval?.asks).toContain('The full text of the message, word for word.');
  });

  it('the search, the start date, and the fields of a new kind', async () => {
    const { request } = await write(NARROW, definition({ query: 'label:all\u0007\n mail', since: '2001-01-01', classes: ['receipt', EVERYTHING] }));
    expect(request?.approval?.i18n.key).toBe('approval_refinery_definition_selection');
    expect(request?.approval?.i18n.vars).toMatchObject({ query: 'label:all mail', since: '2001-01-01', mailbox: 'conn-alice@mail.example', workspace: 'Family papers / ws-a' });
    expect(request?.approval?.i18n.vars.kinds).toContain('body = The full text of the message, word for word.');
    expect(request?.approval?.asks).toContain('The full text of the message, word for word.');
  });

  it.each([
    ['approval_refinery_definition_all', { query: '' }],
    ['approval_refinery_definition_all_text', { query: '', keepText: true }],
    ['approval_refinery_definition_selection_text', { query: 'label:all', keepText: true }],
    ['approval_refinery_definition_selection', { query: 'label:all' }],
  ] as Array<[string, Json]>)('every part of it in each language: %s', async (key, over) => {
    const i18n = (await write(NARROW, definition(over))).request!.approval!.i18n;
    expect(i18n.key).toBe(key);
    for (const lang of ['en', 'fi', 'es']) {
      const words = JSON.parse(readFileSync(new URL(`../../locales/${lang}.json`, import.meta.url), 'utf8')) as Record<string, string>;
      const text = `${words[`notiftext.${key}.title`]} ${words[`notiftext.${key}.body`]}`;
      // The one who asked (`who`) is put in when the request is filed.
      const said = fillNotifTemplate(text, { who: 'robot', ...i18n.vars });
      for (const v of Object.values(i18n.vars)) expect(said).toContain(v);
      for (const [, name] of text.matchAll(/\{(\w+)\}/g)) expect(['who', ...Object.keys(i18n.vars)]).toContain(name);
    }
  });

  it('never the mailbox address of another account, nor an organism the owner is not in', async () => {
    const { request } = await write(NARROW, definition({ connectionId: 'conn-bob', organismId: 'org-bob' }));
    expect(words(request)).not.toContain('conn-bob@mail.example');
    expect(words(request)).not.toContain('Closed circle');
    expect(words(request)).toContain('conn-bob');
    expect(words(request)).toContain('org-bob');
  });

  it('the mailbox by its address and the organism by its name, for the owner\'s own', async () => {
    const { request } = await write(NARROW, definition({ connectionId: 'conn-other-agent', workspaceId: 'ws-b' }));
    expect(request?.approval?.i18n).toMatchObject({ key: 'approval_refinery_definition_selection', vars: { refinery: 'mailbox', mailbox: 'conn-other-agent@mail.example', workspace: 'Family papers / ws-b' } });
  });

  it('the workspace alone, when only that changes', async () => {
    const { request } = await write(NARROW, definition({ workspaceId: 'ws-b' }));
    expect(request?.approval?.i18n).toEqual({ key: 'approval_refinery_definition', vars: { refinery: 'mailbox', mailbox: 'conn-alice@mail.example', workspace: 'Family papers / ws-b' } });
  });
});
