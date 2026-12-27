/**
 * @file test/unit/discovery-by-purpose.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The directory answers a sentence that says what somebody wants to get done, without the
 *   name of the thing that does it. Until 2026-12-23 every content source but memory asked for every
 *   word of the query (or the whole query as one piece of text), so a sentence found no app, no
 *   capability and no app tool, and the node's own tools filled the answer.
 *
 *   The fixture has the size that hid the failure: thousands of memory records that share words with
 *   the sentences, beside one app, its skill, its capability and one agent.
 * @usage pnpm exec vitest run test/unit/discovery-by-purpose.test.ts
 * @version-history
 *   2026-12-24 — An agent that may write capabilities changes and deletes every capability of its account
 *     (security review portion 33; Jouni, 2026-12-24); another account's stay out of its reach.
 *   v1.0.0 — 2026-12-23 — Initial (wish-teko-ly-l-yt-kyvyn-tarkoituksesta-ilman-sovelluksen-nime-dis).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { buildDiscoveryRegistry, runDiscovery, type DiscoveryEntry, type DiscoveryRequest } from '../../src/services/discovery/index.js';
import { purposeQuery, rankByPurpose } from '../../src/services/text-match/purpose-match.js';
import { searchNodeCapabilities } from '../../src/services/node/capabilities.js';
import { createCapability, updateCapability, deleteCapability } from '../../src/services/capabilities/record.js';
import { skillsBySituation } from '../../src/services/skill/skills-by-situation.js';
import { recordPublicActivity } from '../../src/services/activity/public-activity.js';

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#alice@${NODE}`;
const SIBLING = `gpt#alice@${NODE}`;
const BOB = `bob@${NODE}`;
const NOISE = 3000;

let config: AimeatConfig;
let storage: Storage;
let capabilityId = '';

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
}

async function remember(ownerGaii: string, key: string, value: unknown, visibility: string, tags: string[] = []): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii, value, visibility, tags, ttlHours: null, version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}

const skill = (name: string, description: string) => ({ schemaVersion: 1, name, description, version: '1.0.0', files: [], frontmatter: { name, description } });

beforeAll(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE, capabilityPublishing: 'open' } as AimeatConfig;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await account('alice');
  await account('bob');
  for (const [name, gaii, description, tags] of [
    ['claude', AGENT, 'General assistant', []],
    ['gpt', SIBLING, 'Translates contracts and letters between Finnish and English', []],
    ['secret-helper', `secret-helper#alice@${NODE}`, 'Translates contracts for the board only', ['unlisted']],
  ] as const) {
    await storage.createAgent({ name, owner: 'alice', gaii, description, tags: [...tags], publicKey: 'pk', trustScore: 50,
      morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
  }
  await storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: 'venture-lab.html', versionNumber: 1,
    manifest: { name: 'Venture Lab', version: '1', category: 'tool', tags: ['sales'], authorDisplay: 'alice', usesCortex: [],
      description: 'Researches a company and prepares a tailored environment for the customer. Tutkii yrityksen ja valmistelee asiakkaalle oman ympäristön.' },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: '2026-01-01T00:00:00.000Z',
  });
  for (let i = 0; i < 120; i++) {
    await storage.createApp({
      ownerGaii: ALICE, ownerName: 'alice', filename: `other-${i}.html`, versionNumber: 1,
      manifest: { name: `Other ${i}`, version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [], description: `A board for hobby ${i}` },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
    });
  }
  await remember(ALICE, 'skills.venture-lab.manifest', skill('venture-lab',
    'Research a company and prepare a customer environment for it. Use when asked to prepare a customer. Käytä, kun pyydetään: valmistele asiakkaalle oma ympäristö, tutki yritys.'), 'owner', ['skill']);
  await remember(BOB, 'skills.bob-private.manifest', skill('bob-private', 'Research a company and prepare a customer environment, private to bob'), 'private', ['skill']);
  const made = await createCapability({ storage, config }, { gaii: AGENT, isOperator: false }, {
    name: 'Prepare a customer environment', summary: 'Researches a company and builds the environment it was promised', visibility: 'owner', status: 'active', callable: true,
  });
  if (!made.ok) throw new Error(made.message);
  capabilityId = made.value.id;
  for (let i = 0; i < NOISE; i++) {
    const text = i % 3 === 0 ? `Research note ${i}: the company meeting moved` : i % 3 === 1 ? `Prepare the slides for customer call ${i}` : `Asiakkaan muistio ${i}, valmis`;
    await remember(ALICE, `notes.day-${i}`, { title: `Note ${i}`, text }, 'owner');
  }
}, 120_000);
afterAll(() => { setThisNodeId(null); });

function ctx(over: { scope?: DiscoveryRequest['scope']; q?: string; limit?: number; types?: DiscoveryEntry['type'][]; as?: 'owner' | 'agent' | 'bob' } = {}): DiscoveryRequest {
  const as = over.as ?? 'owner';
  const ownerName = as === 'bob' ? 'bob' : 'alice';
  const gaii = as === 'agent' ? AGENT : `${ownerName}@${NODE}`;
  const scopes = as === 'agent' ? ['memory:read'] : [];
  const auth = { sub: as === 'agent' ? AGENT : ownerName, owner: ownerName, roles: [as === 'agent' ? 'agent' : 'owner'], scopes };
  return {
    caller: { ownerName, sub: auth.sub, gaii, isOwnerSession: as !== 'agent', isApp: false, isEcosystem: false, scopes },
    readerAuth: auth,
    scope: over.scope ?? 'own',
    filters: { q: over.q, limit: over.limit ?? 20, types: over.types },
    nodeId: NODE,
    reader: readerFor({ storage, config }, auth as never),
  };
}
const find = async (c: DiscoveryRequest) => runDiscovery(buildDiscoveryRegistry(storage, config), c);
const position = (entries: DiscoveryEntry[], test: (e: DiscoveryEntry) => boolean) => entries.findIndex(test);
const isApp = (e: DiscoveryEntry) => e.type === 'app' && e.id.endsWith('/venture-lab.html');
const isSkill = (e: DiscoveryEntry) => e.type === 'skill' && e.id === 'skills.venture-lab.manifest';
const isCapability = (e: DiscoveryEntry) => e.type === 'capability' && e.id === capabilityId;

describe('a sentence finds the thing that does the job', () => {
  for (const q of ['research a company and prepare a tailored AIMEAT for them', 'valmistele asiakkaalle oma AIMEAT', 'company research', 'tutki yrityksiä']) {
    it(`"${q}" puts the app, its skill and its capability on the first page`, async () => {
      const entries = await find(ctx({ q }));
      expect(position(entries, isApp), 'app').toBeGreaterThanOrEqual(0);
      expect(position(entries, isApp), 'app').toBeLessThan(5);
      expect(position(entries, isSkill), 'skill').toBeGreaterThanOrEqual(0);
      expect(position(entries, isSkill), 'skill').toBeLessThan(5);
      if (!/asiakkaalle|yrityksiä/.test(q)) {
        expect(position(entries, isCapability), 'capability').toBeGreaterThanOrEqual(0);
        expect(position(entries, isCapability), 'capability').toBeLessThan(10);
      }
    });
  }

  it('a small limit still gives the best match, not the newest', async () => {
    const entries = await find(ctx({ q: 'research a company', limit: 3, types: ['app'] }));
    expect(entries[0]?.id).toBe(`${ALICE}/venture-lab.html`);
  });

  it('the name itself still comes first', async () => {
    expect(isApp((await find(ctx({ q: 'Venture Lab', types: ['app'] })))[0]!)).toBe(true);
    expect((await find(ctx({ q: 'aimeat_memory_write' })))[0]?.id).toBe('aimeat_memory_write');
  });

  it('the node\'s log of what was published is no hit beside the thing itself', async () => {
    await recordPublicActivity(storage, config, { category: 'apps', actor: ALICE, summary: 'App Venture Lab published (v1)', detail: 'Researches a company', link: '/v1/apps/alice/venture-lab.html' });
    await remember(ALICE, 'activity/my-own-list', { title: 'Company research diary' }, 'public');
    for (const q of ['Venture Lab', undefined]) {
      const ids = (await find(ctx({ q, scope: 'public', types: ['memory'], limit: 100 }))).map(e => e.id);
      expect(ids.filter(id => id.startsWith('activity/apps/')), String(q)).toEqual([]);
    }
    expect((await find(ctx({ q: 'company research diary', scope: 'public', types: ['memory'] }))).map(e => e.id)).toContain('activity/my-own-list');
  });

  it('a skill is one hit, whichever of its records holds the words', async () => {
    await remember(ALICE, 'skills.trip-costs.manifest', skill('trip-costs', 'Travel claims from receipts'), 'public', ['skill']);
    await remember(ALICE, 'skills.trip-costs.files.SKILL.md', 'Ask for the per diem in Tampere before the totals.', 'public', ['skill']);
    await remember(ALICE, 'skills.trip-costs.versions.1.0.0', { files: { 'SKILL.md': 'Ask for the per diem in Tampere before the totals.' } }, 'public', ['skill']);
    for (const scope of ['own', 'public'] as const) {
      for (const q of ['travel claims', 'per diem Tampere', undefined]) {
        const ids = (await find(ctx({ q, scope, limit: 100 }))).map(e => e.id).filter(id => id.startsWith('skills.trip-costs.'));
        expect(ids, `${scope}: ${q}`).toEqual(['skills.trip-costs.manifest']);
      }
    }
  });

  it('a query about nothing here finds no app', async () => {
    expect((await find(ctx({ q: 'zyxwvut qponmlk', types: ['app', 'skill', 'capability', 'agent'] }))).length).toBe(0);
  });
});

describe('an agent is found by what it does', () => {
  it('the owner finds an agent, the unlisted one included', async () => {
    const ids = (await find(ctx({ q: 'translate a contract into English', types: ['agent'] }))).map(e => e.id);
    expect(ids).toContain(SIBLING);
    expect(ids).toContain(`secret-helper#alice@${NODE}`);
  });

  it('an agent and another person see what the public directory lists, never an unlisted one', async () => {
    for (const c of [ctx({ q: 'translate a contract', types: ['agent'], as: 'agent' }), ctx({ q: 'translate a contract', types: ['agent'], as: 'bob', scope: 'public' })]) {
      const ids = (await find(c)).map(e => e.id);
      expect(ids).toContain(SIBLING);
      expect(ids).not.toContain(`secret-helper#alice@${NODE}`);
    }
  });
});

describe('one search over everything the caller may reach', () => {
  it('scope all joins own and public, each thing once', async () => {
    const entries = await find(ctx({ q: 'research a company', scope: 'all', limit: 50 }));
    expect(position(entries, isApp)).toBeGreaterThanOrEqual(0);
    const seen = entries.map(e => `${e.type}|${e.owner}|${e.id}`);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('shows another person nothing private, in any scope', async () => {
    for (const scope of ['own', 'public', 'all'] as const) {
      const mine = await find(ctx({ q: 'research a company and prepare a customer environment', scope, limit: 100 }));
      expect(mine.some(e => e.id === 'skills.bob-private.manifest'), scope).toBe(false);
      const theirs = await find(ctx({ q: 'research a company and prepare a customer environment', scope, limit: 100, as: 'bob' }));
      expect(theirs.some(isSkill), `${scope} skill`).toBe(false);
      expect(theirs.some(isCapability), `${scope} capability`).toBe(false);
      expect(theirs.some(e => e.id.startsWith('notes.')), `${scope} notes`).toBe(false);
    }
  });
});

describe('the ranking on its own', () => {
  const rank = (q: string, names: string[]) => rankByPurpose(names, purposeQuery(q)!, n => ({ name: n })).filter(r => r.score > 0).map(r => r.item);

  it('meets an inflected word, in Finnish and in English', () => {
    expect(rank('asiakkaalle', ['asiakas', 'auto'])).toEqual(['asiakas']);
    expect(rank('laskuista', ['lasku', 'auto'])).toEqual(['lasku']);
    expect(rank('scheduling', ['schedule a task', 'send mail'])).toEqual(['schedule a task']);
  });

  it('meets a word inside a compound, and a short one only at its start', () => {
    expect(rank('sopimus', ['yhteissopimus', 'auto'])).toEqual(['yhteissopimus']);
    expect(rank('task', ['multitask', 'tasks'])).toEqual(['tasks']);
  });

  it('gives each caller a list of its own, so one that shortens it changes no later answer', () => {
    const first = searchNodeCapabilities('write a memory', undefined, 10);
    const ids = first.map(c => c.id);
    first.length = 0;
    expect(ids.length).toBe(10);
    expect(searchNodeCapabilities('write a memory', undefined, 10).map(c => c.id)).toEqual(ids);
    expect(searchNodeCapabilities('write a memory', undefined, 3).map(c => c.id)).toEqual(ids.slice(0, 3));
    expect(searchNodeCapabilities('send mail', undefined, 10).map(c => c.id)).not.toEqual(ids);
  });

  it('a query made only of common words still searches with them', () => {
    expect(rank('how to', ['how to begin', 'send mail'])).toEqual(['how to begin']);
  });

  it('answers null for a query with no word in it', () => {
    expect(purposeQuery('  ?! ')).toBeNull();
    expect(purposeQuery(undefined)).toBeNull();
  });
});

describe('the handbook lists the person\'s own skills', () => {
  it('names the caller\'s own skill and nobody else\'s', async () => {
    const text = await skillsBySituation(storage, config, 'alice');
    expect(text).toContain('user:alice/venture-lab');
    expect(text).not.toContain('bob-private');
  });
});

describe('a person manages what their agent registered', () => {
  const as = (gaii: string) => ({ gaii, isOperator: false });
  it('the owner and a sibling agent may update it; another person and their agent may not', async () => {
    expect((await updateCapability({ storage, config }, as(SIBLING), capabilityId, { usage: 'by a sibling' })).ok).toBe(true);
    expect((await storage.getCapability(capabilityId))?.usage).toBe('by a sibling');
    for (const outsider of [BOB, `gpt#${BOB}`]) {
      expect((await updateCapability({ storage, config }, as(outsider), capabilityId, { usage: 'by an outsider' })).ok).toBe(false);
      expect((await deleteCapability({ storage, config }, as(outsider), capabilityId)).ok).toBe(false);
    }
    expect((await storage.getCapability(capabilityId))?.usage).toBe('by a sibling');
    expect((await updateCapability({ storage, config }, as(ALICE), capabilityId, { tags: ['sales'] })).ok).toBe(true);
  });

  it('an agent may change and delete what the owner registered', async () => {
    const own = await createCapability({ storage, config }, as(ALICE), { name: 'Own', summary: 'by the owner', visibility: 'private', status: 'active', callable: true });
    expect(own.ok).toBe(true);
    if (!own.ok) return;
    expect((await updateCapability({ storage, config }, as(AGENT), own.value.id, { summary: 'by the agent' })).ok).toBe(true);
    expect((await storage.getCapability(own.value.id))?.summary).toBe('by the agent');
    expect((await deleteCapability({ storage, config }, as(AGENT), own.value.id)).ok).toBe(true);
    expect(await storage.getCapability(own.value.id)).toBeNull();
  });
});
