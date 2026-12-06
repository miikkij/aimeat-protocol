/**
 * @file test/unit/mcp-gateway-egress.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node as an MCP gateway, below the routes, on a real SQLite store:
 *   - the classification check of a call's arguments (services/classification/mcp-egress.ts): the
 *     detection rules give the text a label and the reader's leave() decides, so an agent's clearance,
 *     a label hidden from AI and classification being off each answer as they do at the other exit
 *     sites; a person in person and a hosted app are not checked; a call the rule time budget skipped
 *     goes marked unchecked, and a failed check refuses; what the check cannot see (text past
 *     its ceiling, a rule scoped to an organism) goes through, and a rule keyed to `mcp.call.` applies
 *     to these calls alone;
 *   - the keyed digest (services/mcp-client/call-digest.ts): the canonical text is the one
 *     canonicalJson writes, the ceiling cuts it and says so, the key is made once and kept;
 *   - registry-only (services/mcp-client/registry-only.ts) and the three settings' rule that an AI
 *     may only switch them on (services/config/strictness.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-gateway-egress.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-06 — A pass with a label carries the label's and the rules' names (labelName, ruleNames).
 *   v1.1.0 — 2026-12-05 — The two cases that read long text use one keyword rule, so their time does
 *     not grow with the machine's load; a sign-in to a server outside the node's registry is refused
 *     while the node takes only its own.
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AgentRecord } from '../../src/storage/interface.js';
import { leaveToMcpServer, argumentText, MCP_EGRESS_TEXT } from '../../src/services/classification/mcp-egress.js';
import { flushClassificationAudit, listClassificationAuditMerged } from '../../src/services/classification/audit.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { DEFAULT_LABELS, DEFAULT_RULES } from '../../src/services/classification/defaults.js';
import { resetRegexBudgets, runRules } from '../../src/services/classification/detect.js';
import { canonicalJson } from '../../src/utils/memory-content.js';
import { canonicalJsonUpTo, callDigestKey, digestOf, DIGEST_MAX_CHARS } from '../../src/services/mcp-client/call-digest.js';
import { registryOnlyAttachRefusal, registryOnlyCallRefusal } from '../../src/services/mcp-client/registry-only.js';
import { looseningRefusal, resetRefusal, settingLoosens } from '../../src/services/config/strictness.js';
import { hideFromAiOnNode } from './classification-fixtures.js';

// The real rule runner, wrapped so one case can answer for it: a budget that skipped a rule, or a failure.
vi.mock('../../src/services/classification/detect.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/classification/detect.js')>();
  return { ...actual, runRules: vi.fn(actual.runRules) };
});

// A node id of the real shape: an agent's identity is recognised only when it is a whole GAII.
const N = 'unit-node';
const BOT = `bot#alice@${N}`;
const ALICE = `alice@${N}`;
const on = { classificationMode: 'all' as const, nodeId: N } as unknown as AimeatConfig;
const off = { classificationMode: 'off' as const, nodeId: N } as unknown as AimeatConfig;

/** Matched by the default rule `salasana`, which asks for the highest default label. */
const PASSWORD = 'the report is ready. password: hunter2-unit';
/** Matched by the default rule `sahkoposti`, which asks for Confidential. */
const EMAIL = 'send the summary to carol@example.org today';

async function agent(storage: SqliteStorage, gaii: string, extra: Partial<AgentRecord> = {}): Promise<void> {
  const [name, rest] = gaii.split('#');
  await storage.createAgent({
    name: name!, owner: rest!.split('@')[0]!, gaii, capabilities: [], publicKey: 'pk', trustScore: 0, morselBalance: 0,
    createdAt: '2026-12-05T00:00:00.000Z', lastSeen: '2026-12-05T00:00:00.000Z', defaultScopes: ['*'], ...extra,
  });
}

/** The node's policy with the default labels and one keyword rule, which asks for the highest label. */
async function oneKeywordRule(storage: SqliteStorage): Promise<void> {
  const at = '2026-12-05T00:00:00.000Z';
  const rules = [{ id: 'codename', name: 'Project codename', kind: 'keyword', pattern: 'falconwing', flags: '', minLabel: 'erittain-luottamuksellinen', enabled: true }];
  await storage.setMemory({
    key: NODE_POLICY_KEY, ownerGaii: `system@${N}`, value: { policy: { labels: DEFAULT_LABELS, rules }, history: [], proposal: null },
    visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  });
}

const ask = (storage: SqliteStorage, args: Record<string, unknown>, over: Partial<Parameters<typeof leaveToMcpServer>[1]> = {}, config = on) =>
  leaveToMcpServer({ storage, config }, { caller: BOT, ownerInPerson: false, scopes: ['mcp:use'], server: 'jira', tool: 'create_issue', args, ...over });

describe('the classification check of a call to an attached MCP server', () => {
  let storage: SqliteStorage;
  beforeEach(() => { storage = new SqliteStorage(':memory:'); resetRegexBudgets(); });
  afterEach(() => storage.close());

  it('stops what ranks above the agent\'s clearance with the rule\'s own reason, the label and the rule, and audits the refusal', async () => {
    await agent(storage, BOT, { clearance: 'sisainen' });
    const v = await ask(storage, { summary: 'weekly', body: PASSWORD });
    expect(v).toMatchObject({ stopped: true, code: 'CLASSIFIED', label: 'erittain-luottamuksellinen', rules: ['salasana'] });
    const said = (v as { message: string }).message;
    expect(said).toContain('Nothing was sent to "jira"');
    expect(said).toContain('classified Highly confidential, above what this agent may read');
    expect(said).toContain('"Password in text"');
    expect(said).not.toContain('hunter2');
    await flushClassificationAudit();
    const rows = await listClassificationAuditMerged(storage, { ownerGaii: ALICE, limit: 10 });
    expect(rows.find(r => r.key === 'mcp.call.jira.create_issue')).toMatchObject({ action: 'refused', reader: BOT, label: 'erittain-luottamuksellinen', purpose: 'external: clearance' });
  });

  it('lets an agent with no clearance send it, and names the label that went', async () => {
    await agent(storage, BOT);
    expect(await ask(storage, { body: PASSWORD })).toMatchObject({ stopped: false, label: 'erittain-luottamuksellinen', rules: ['salasana'] });
    expect(await ask(storage, { body: EMAIL })).toMatchObject({ stopped: false, label: 'luottamuksellinen', rules: ['sahkoposti'] });
    const plain = await ask(storage, { body: 'the weather in Helsinki' });
    expect(plain.stopped).toBe(false);
    expect(plain).not.toHaveProperty('label');
  });

  it('stops a label hidden from AI for an agent with no clearance, without offering an exception these arguments cannot have', async () => {
    await hideFromAiOnNode(storage, N);
    await agent(storage, BOT);
    const v = await ask(storage, { body: PASSWORD });
    expect(v).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
    expect((v as { message: string }).message).toContain('which no AI may send out.');
    expect((v as { message: string }).message).not.toContain('Data Wallet');
    // A label the policy lets an AI send still goes.
    expect(await ask(storage, { body: EMAIL })).toMatchObject({ stopped: false, label: 'luottamuksellinen' });
  });

  it('checks neither a person in person nor a hosted app, and reads nothing when classification is off', async () => {
    await hideFromAiOnNode(storage, N);
    await agent(storage, BOT, { clearance: 'julkinen' });
    expect(await ask(storage, { body: PASSWORD }, { caller: ALICE, ownerInPerson: true })).toEqual({ stopped: false });
    expect(await ask(storage, { body: PASSWORD }, { caller: ALICE, app: true })).toEqual({ stopped: false });
    expect(await ask(storage, { body: PASSWORD }, {}, off)).toEqual({ stopped: false });
    // The same call from the agent is stopped: the three above are the rule's answer, not a gap.
    expect(await ask(storage, { body: PASSWORD })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  });

  it('reads a credential of the account that is not the person themselves as an AI', async () => {
    await hideFromAiOnNode(storage, N);
    expect(await ask(storage, { body: PASSWORD }, { caller: ALICE, ownerInPerson: false })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
    expect(await ask(storage, { body: PASSWORD }, { caller: `eco:drum-news#alice@${N}` })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  });

  // The two cases below read long text, eleven windows of it in the second. They use one keyword
  // rule: a keyword rule runs without the regex time limit's watchdog, so its time does not grow with
  // the machine's load. With the five default regex rules the second case used up the account's rule
  // time on a busy machine and answered `unchecked`, red in pnpm ready's parallel run on 2026-12-05.
  it('finds a match in a property name, in a nested value and past the first window of text', async () => {
    await oneKeywordRule(storage);
    await agent(storage, BOT, { clearance: 'sisainen' });
    expect(await ask(storage, { 'the falconwing plan': 1 })).toMatchObject({ stopped: true, rules: ['codename'] });
    expect(await ask(storage, { a: [{ b: { c: 'the falconwing plan' } }] })).toMatchObject({ stopped: true });
    expect(await ask(storage, { filler: 'lorem ipsum '.repeat(4000), body: 'the falconwing plan' })).toMatchObject({ stopped: true });
  });

  it('does not see text past its ceiling, which is the stated limit of the check', async () => {
    await oneKeywordRule(storage);
    await agent(storage, BOT, { clearance: 'sisainen' });
    const filler = 'lorem ipsum '.repeat(Math.ceil((MCP_EGRESS_TEXT + 1000) / 12));
    expect(await ask(storage, { filler, body: 'the falconwing plan' })).toEqual({ stopped: false });
    expect(argumentText({ filler, body: 'the falconwing plan' }).length).toBe(MCP_EGRESS_TEXT);
    // The same words inside the ceiling are found, so the pass above is the ceiling's and nothing else's.
    expect(await ask(storage, { body: 'the falconwing plan', filler })).toMatchObject({ stopped: true });
  });

  it('sends a call whose rules the time budget skipped and marks it unchecked; what the rules that ran found still decides', async () => {
    await agent(storage, BOT, { clearance: 'sisainen' });
    vi.mocked(runRules).mockReturnValueOnce({ hit: null, deferred: true });
    expect(await ask(storage, { body: 'short' })).toEqual({ stopped: false, unchecked: true });
    vi.mocked(runRules).mockReturnValueOnce({ hit: { label: 'sisainen', rank: 10, rules: ['r1'] }, deferred: true });
    expect(await ask(storage, { body: 'short' })).toEqual({
      stopped: false, label: 'sisainen', rules: ['r1'], unchecked: true,
      // The label's and the rules' names a page shows, in the three languages (additive, 2026-12-05).
      labelName: { en: 'Internal', es: 'Interno', fi: 'Sisäinen' }, ruleNames: ['r1'],
    });
    vi.mocked(runRules).mockReturnValueOnce({ hit: { label: 'erittain-luottamuksellinen', rank: 30, rules: ['salasana'] }, deferred: true });
    expect(await ask(storage, { body: 'short' })).toMatchObject({ stopped: true, code: 'CLASSIFIED' });
  });

  it('refuses the call when the check itself fails, and says nothing of the content', async () => {
    await agent(storage, BOT);
    vi.mocked(runRules).mockImplementationOnce(() => { throw new Error('the policy store is gone'); });
    const v = await ask(storage, { body: PASSWORD });
    expect(v).toMatchObject({ stopped: true, code: 'CLASSIFICATION_BUSY' });
    expect((v as { message: string }).message).not.toContain('hunter2');
  });

  it('applies a rule keyed to mcp.call. to these calls alone, and leaves out a rule scoped to an organism', async () => {
    await agent(storage, BOT, { clearance: 'sisainen' });
    const at = '2026-12-05T00:00:00.000Z';
    const rules = [
      ...DEFAULT_RULES,
      { id: 'codename', name: 'Project codename', kind: 'keyword', pattern: 'falconwing', flags: '', minLabel: 'luottamuksellinen', enabled: true, appliesTo: { keyPrefix: 'mcp.call.' } },
      { id: 'orgword', name: 'Organism word', kind: 'keyword', pattern: 'riverstone', flags: '', minLabel: 'luottamuksellinen', enabled: true, appliesTo: { organismId: 'o1' } },
    ];
    await storage.setMemory({
      key: NODE_POLICY_KEY, ownerGaii: `system@${N}`, value: { policy: { labels: DEFAULT_LABELS, rules }, history: [], proposal: null },
      visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    });
    expect(await ask(storage, { text: 'the falconwing plan' })).toMatchObject({ stopped: true, rules: ['codename'] });
    expect(await ask(storage, { text: 'the riverstone plan' })).toEqual({ stopped: false });
  });
});

describe('the keyed digest of a proxied call', () => {
  const key = Buffer.alloc(32, 7);

  it('writes the text canonicalJson writes, whatever the order of the keys', () => {
    const values: unknown[] = [
      { b: 1, a: [true, null, 'x', { z: 0, y: 'é' }], c: { nested: { deep: [1, 2, 3] } } },
      [], {}, 'plain', 42, null, { text: 'line\nbreak "quoted"', n: 1.5 }, [undefined, () => 1, 2], { gone: undefined, kept: 1 },
    ];
    for (const v of values) expect(canonicalJsonUpTo(v)).toEqual({ text: canonicalJson(v), cut: false });
    expect(digestOf(key, { a: 1, b: 2 }).digest).toBe(digestOf(key, { b: 2, a: 1 }).digest);
    expect(digestOf(key, { a: 1, b: 2 }).digest).not.toBe(digestOf(key, { a: 1, b: 3 }).digest);
  });

  it('is HMAC-SHA-256 over the canonical text, so another key gives another digest', () => {
    const d = digestOf(key, { id: '4711' });
    expect(d).toEqual({ digest: `hmac-sha256:${createHmac('sha256', key).update('{"id":"4711"}', 'utf8').digest('hex')}`, cut: false });
    expect(digestOf(Buffer.alloc(32, 8), { id: '4711' }).digest).not.toBe(d.digest);
  });

  it('stops at the ceiling and says so: what comes after it does not change the digest', () => {
    const big = (tail: string) => ({ rows: Array.from({ length: 30_000 }, (_, i) => ({ id: i, note: 'some words here to fill the row' })), tail });
    const one = canonicalJsonUpTo(big('one'));
    expect(one.cut).toBe(true);
    expect(one.text.length).toBe(DIGEST_MAX_CHARS);
    expect(one.text).toBe(canonicalJson(big('one')).slice(0, DIGEST_MAX_CHARS));
    expect(digestOf(key, big('one'))).toEqual({ digest: digestOf(key, big('two')).digest, cut: true });
    expect(canonicalJsonUpTo({ a: 'x'.repeat(50) }, 10)).toEqual({ text: '{"a":"xxxx', cut: true });
  });

  it('makes the node\'s key once, keeps it in the node\'s own record, and answers the same key afterwards', async () => {
    const storage = new SqliteStorage(':memory:');
    try {
      const first = await callDigestKey(storage, 'digest-node-a');
      expect(first.length).toBe(32);
      const stored = (await storage.getMemory('system@digest-node-a', 'mcp.call-digest-key'))?.value as { key: string };
      expect(Buffer.from(stored.key, 'hex').equals(first)).toBe(true);
      // Another node id is another cache entry: the stored key is read back, not made again.
      await callDigestKey(storage, 'digest-node-b');
      expect((await callDigestKey(storage, 'digest-node-a')).equals(first)).toBe(true);
    } finally { storage.close(); }
  });
});

describe('registry-only and the settings an AI may only switch on', () => {
  it('refuses an attach and a call outside the node\'s registry only while the setting is on', () => {
    expect(registryOnlyAttachRefusal({ mcpRemoteRegistryOnly: false })).toBeNull();
    expect(registryOnlyAttachRefusal({ mcpRemoteRegistryOnly: true })).toMatchObject({ ok: false, code: 'REGISTRY_ONLY' });
    const yes = { mcpRemoteRegistryOnly: true };
    expect(registryOnlyCallRefusal(yes, { ownership: 'node', slug: 'house' })).toBeNull();
    expect(registryOnlyCallRefusal(yes, { ownership: 'owner', slug: 'mine' })).toMatchObject({ code: 'REGISTRY_ONLY' });
    expect(registryOnlyCallRefusal(yes, { ownership: 'organism', slug: 'ours' })?.message).toContain('a group attached');
    expect(registryOnlyCallRefusal({ mcpRemoteRegistryOnly: false }, { ownership: 'owner', slug: 'mine' })).toBeNull();
  });

  it('an agent may switch each of the three on, and is refused switching one off or removing its saved value', () => {
    const agentCred = { roles: ['agent'] };
    const person = { roles: ['owner', 'operator'] };
    for (const path of ['mcp.remote_classification_check', 'mcp.remote_digests', 'mcp.remote_registry_only']) {
      expect(settingLoosens(path, true, false)).toBe(true);
      expect(settingLoosens(path, false, true)).toBe(false);
      expect(looseningRefusal(agentCred, path, false, true)).toBeNull();
      expect(looseningRefusal(agentCred, path, true, false)).toMatchObject({ status: 403, code: 'PERSON_REQUIRED', details: { setting: path } });
      expect(looseningRefusal(person, path, true, false)).toBeNull();
      expect(resetRefusal(agentCred, path)).toMatchObject({ status: 403, code: 'PERSON_REQUIRED' });
      expect(resetRefusal(person, path)).toBeNull();
    }
  });
});
