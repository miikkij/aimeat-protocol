/**
 * @file test/unit/sdk-lib-defects.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The library defects the guide rewrite of 2026-12-14 recorded, each held by its fixed
 *   behaviour. Each served bundle (src/static/sdk-libs/dist) runs in a VM with stand-in browser
 *   globals, a stand-in aimeat-auth session and a fetch that answers as the node's routes do:
 *   aimeat-work (getAction on ACTION_NOT_FOUND, waitFor at cancelled), aimeat-capabilities (mine()
 *   sends the owner), aimeat-agents (activeOnly on the cache, the whole event log, getTask's outcome,
 *   watch() at the node's address), aimeat-workflows (watchRun stops at stopped and refused),
 *   aimeat-connect (setClient and removeClient throw a refusal), aimeat-exchange (publish passes the
 *   A2A and data fields), aimeat-commerce (invokeAppTool maps a refusal at completion), aimeat-live
 *   (the stream and the visitor ticket at the node's address) and aimeat-tunnel (version).
 * @usage pnpm exec vitest run test/unit/sdk-lib-defects.test.ts
 * @version-history
 *   v1.2.0 - 2026-12-22 - aimeat-datapackage: links() reads the three routes and names the readers the same way in each.
 *   v1.1.0 - 2026-12-19 - aimeat-wallet: the badge sets no timer, follows the live stream and draws in the page theme.
 *   v1.0.1 - 2026-12-14 - waitFor at cancelled asserts no millisecond bound; its rejection text names the path.
 *   v1.0.0 - 2026-12-14 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NODE = 'https://node.example';

type Envelope = { ok: boolean; data?: unknown; error?: { code: string; message: string } };
type Handler = (path: string, opts?: { method?: string; body?: string }) => Envelope | Promise<Envelope>;

/** A callable stand-in for any browser object: every property, call and construction answers another. */
function standIn(): unknown {
  const fn = function () { return standIn(); };
  return new Proxy(fn, {
    get(_t, p) {
      if (p === Symbol.toPrimitive) return () => '';
      if (p === 'then') return undefined;
      if (p === Symbol.iterator) return function* () { /* empty */ };
      if (p === 'length') return 0;
      return standIn();
    },
    set() { return true; },
    has() { return true; },
    construct() { return standIn() as object; },
    apply() { return standIn(); },
  });
}

interface Loaded {
  AIMEAT: Record<string, any>;
  /** The addresses an EventSource was opened at. */
  streams: string[];
  /** The addresses the page's own fetch() was called with. */
  fetched: string[];
  /** The paths and bodies the session's fetch was called with. */
  calls: { path: string; method: string; body: unknown }[];
}

/**
 * Runs one served bundle on a page at https://app.example/app/ whose aimeat-node meta tag names the
 * node at https://node.example (an app served from another address than the node). `session` answers
 * the library's signed-in calls; `pageFetch` answers its public ones. `signedIn: false` leaves the
 * page signed out.
 */
function load(lib: string, opts: { session?: Handler; pageFetch?: Handler; signedIn?: boolean } = {}): Loaded {
  const streams: string[] = [];
  const fetched: string[] = [];
  const calls: Loaded['calls'] = [];
  const session = {
    ghii: 'alice@node1', owner: 'alice', jwt: 'jwt',
    fetch: async (path: string, o?: { method?: string; body?: string }) => {
      calls.push({ path, method: o?.method ?? 'GET', body: o?.body ? JSON.parse(o.body) : undefined });
      return opts.session ? opts.session(path, o) : { ok: true, data: {} };
    },
  };
  const meta = { getAttribute: (n: string) => (n === 'content' ? NODE : null) };
  const sandbox: Record<string, any> = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone,
    URL, URLSearchParams, TextEncoder, TextDecoder, performance,
    navigator: {},
    location: new URL('https://app.example/app/'),
    __AIMEAT_SDK_CFG__: { nodeId: 'node1', baseUrl: NODE },
    AIMEAT: { auth: { getSession: () => (opts.signedIn === false ? null : session), on() {}, off() {} } },
    EventSource: class { onopen: unknown; onmessage: unknown; onerror: unknown; constructor(url: string) { streams.push(url); } close() {} },
    CustomEvent: class { constructor(public type: string, public init?: unknown) {} },
    dispatchEvent() { return true; }, addEventListener() {}, removeEventListener() {},
    fetch: async (url: string, o?: { method?: string; body?: string }) => {
      fetched.push(url);
      const env = opts.pageFetch ? await opts.pageFetch(url, o) : { ok: true, data: {} };
      return { ok: env.ok, status: env.ok ? 200 : 404, json: async () => env, text: async () => JSON.stringify(env) };
    },
  };
  sandbox.document = new Proxy(standIn() as object, {
    get(t, p) {
      if (p === 'querySelector') return (sel: string) => (String(sel).includes('aimeat-node') ? meta : null);
      if (p === 'referrer') return '';
      if (p === 'hidden') return false;
      if (p === 'readyState') return 'complete';
      if (p === 'addEventListener' || p === 'removeEventListener') return () => {};
      return (t as Record<string | symbol, unknown>)[p];
    },
  });
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const file = join(root, 'src/static/sdk-libs/dist', lib);
  vm.runInContext(readFileSync(file, 'utf8'), sandbox, { filename: file });
  return { AIMEAT: sandbox.AIMEAT, streams, fetched, calls };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const query = (path: string) => new URL(path, NODE).searchParams;

describe('aimeat-work', () => {
  it('getAction answers null for an action the catalogue does not have (ACTION_NOT_FOUND)', async () => {
    const { AIMEAT } = load('aimeat-work.js', {
      pageFetch: () => ({ ok: false, error: { code: 'ACTION_NOT_FOUND', message: 'Action not found: nope' } }),
    });
    expect(await AIMEAT.work.getAction('nope')).toBeNull();
  });

  it('waitFor stops at cancelled, the status a rejected request has, instead of waiting for its timeout', async () => {
    const { AIMEAT } = load('aimeat-work.js', {
      session: () => ({ ok: true, data: { tracking_code: 'wk-1', status: 'cancelled', output: null } }),
    });
    // A wait that ran to its timeout rejects with "Work timed out", so the message is the proof; no
    // millisecond bound (check:unit-clock-bounds: one measures the machine's load in the parallel run).
    await expect(AIMEAT.work.waitFor('wk-1', { interval: 5, timeout: 400 })).rejects.toThrow(/Work cancelled/);
  });
});

describe('aimeat-capabilities', () => {
  it('mine() asks the node for the signed-in account\'s own capabilities', async () => {
    const { AIMEAT, calls } = load('aimeat-capabilities.js', {
      session: () => ({ ok: true, data: { capabilities: [], total: 0 } }),
    });
    await AIMEAT.capabilities.mine();
    expect(calls).toHaveLength(1);
    expect(query(calls[0].path).get('owner')).toBe('alice@node1');
  });
});

describe('aimeat-agents', () => {
  it('list({ activeOnly }) filters a cached answer too', async () => {
    const { AIMEAT, calls } = load('aimeat-agents.js', {
      session: () => ({ ok: true, data: { agents: [{ name: 'seen', last_seen: '2026-12-14T00:00:00Z' }, { name: 'never' }] } }),
    });
    expect(await AIMEAT.agents.list()).toHaveLength(2);
    const active = await AIMEAT.agents.list({ activeOnly: true });
    expect(calls).toHaveLength(1); // served from the cache
    expect(active.map((a: { name: string }) => a.name)).toEqual(['seen']);
  });

  it('events() answers the whole log, not the node\'s first page of 20', async () => {
    const log = Array.from({ length: 145 }, (_, i) => ({ id: 'ev' + i }));
    const { AIMEAT } = load('aimeat-agents.js', {
      session: (path) => {
        const q = query(path);
        const page = Number(q.get('page') || 1);
        const per = Math.min(100, Number(q.get('per_page') || 20));
        return { ok: true, data: { events: log.slice((page - 1) * per, page * per), total: log.length, page, per_page: per } };
      },
    });
    const events = await AIMEAT.agents.events('bot', 't1');
    expect(events).toHaveLength(145);
    expect(events[144].id).toBe('ev144');
    const second = await AIMEAT.agents.events('bot', 't1', { page: 2, perPage: 10 });
    expect(second.map((e: { id: string }) => e.id)[0]).toBe('ev10');
  });

  it('getTask keeps the node\'s outcome on the task', async () => {
    const { AIMEAT } = load('aimeat-agents.js', {
      session: () => ({ ok: true, data: { task: { id: 't1', status: 'declined' }, outcome: { state: 'declined', message: 'Not mine to do', at: '2026-12-14T00:00:00Z' } } }),
    });
    const task = await AIMEAT.agents.getTask('bot', 't1');
    expect(task.outcome).toEqual({ state: 'declined', message: 'Not mine to do', at: '2026-12-14T00:00:00Z' });
  });

  it('watch() opens the event stream at the node\'s address', async () => {
    const { AIMEAT, streams } = load('aimeat-agents.js', {
      session: (path) => (path === '/v1/events/ticket'
        ? { ok: true, data: { ticket: 'tk1' } }
        : { ok: true, data: { task: { id: 't1', status: 'active' }, events: [], total: 0 } }),
    });
    const stop = AIMEAT.agents.watch('bot', 't1', () => {}, { pollMs: 60000 });
    await wait(20);
    stop();
    expect(streams).toEqual([NODE + '/v1/events?ticket=tk1']);
  });
});

describe('aimeat-workflows', () => {
  for (const status of ['stopped', 'refused']) {
    it(`watchRun stops at a ${status} run`, async () => {
      let reads = 0;
      const { AIMEAT } = load('aimeat-workflows.js', {
        session: () => { reads++; return { ok: true, data: { runId: 'r1', status } }; },
      });
      const stop = AIMEAT.workflows.watchRun('wf', 'r1', () => {}, { pollMs: 5 });
      await wait(60);
      stop();
      expect(reads).toBe(1);
    });
  }
});

describe('aimeat-connect', () => {
  it('setClient() throws the node\'s refusal with its code', async () => {
    const { AIMEAT } = load('aimeat-connect.js', {
      session: () => ({ ok: false, error: { code: 'INVALID_CLIENT', message: 'client_id is required.' } }),
    });
    await expect(AIMEAT.connect.setClient('mastodon', '', 'secret')).rejects.toMatchObject({ code: 'INVALID_CLIENT' });
  });

  it('removeClient() throws the node\'s refusal with its code', async () => {
    const { AIMEAT } = load('aimeat-connect.js', {
      session: () => ({ ok: false, error: { code: 'CLIENT_IN_USE', message: '2 of your accounts still use this app.' } }),
    });
    await expect(AIMEAT.connect.removeClient('mastodon')).rejects.toMatchObject({ code: 'CLIENT_IN_USE' });
  });

  it('setClient() resolves with the stored client when the node takes it', async () => {
    const { AIMEAT } = load('aimeat-connect.js', {
      session: () => ({ ok: true, data: { client: { provider: 'mastodon', connectionCount: 0 } } }),
    });
    expect(await AIMEAT.connect.setClient('mastodon', 'id', 'secret')).toEqual({ provider: 'mastodon', connectionCount: 0 });
  });
});

describe('aimeat-exchange', () => {
  it('publish() sends buyersWithoutAccount, perBuyerDailyLimit and deliversData', async () => {
    const { AIMEAT, calls } = load('aimeat-exchange.js', {
      session: () => ({ ok: true, data: { offering: { offeringId: 'off-1' } } }),
    });
    await AIMEAT.exchange.publish({
      kind: 'agent-work', agentName: 'bot', taskType: 'summarise', inputSchema: { type: 'object' },
      outputSchema: { type: 'object' }, usageTerms: { derivatives: true, resale: false, attribution: true },
      buyersWithoutAccount: false, perBuyerDailyLimit: 5,
    });
    await AIMEAT.exchange.publish({ ext: 'prh', action: 'validate', usageTerms: { derivatives: true, resale: false, attribution: true }, delivers_data: true });
    expect(calls[0].body).toMatchObject({ buyers_without_account: false, per_buyer_daily_limit: 5 });
    expect(calls[1].body).toMatchObject({ delivers_data: true });
  });
});

describe('aimeat-commerce', () => {
  it('invokeAppTool maps a refusal of the app-tool kind at completion to APP_TOOL_NOT_AVAILABLE', async () => {
    const { AIMEAT } = load('aimeat-commerce.js', {
      session: (path) => (path.endsWith('/complete')
        ? { ok: false, error: { code: 'UNKNOWN_ITEM_KIND', message: 'No sellable resolver for kind: app-tool' } }
        : { ok: true, data: { session: { id: 'cs-1', status: 'open' } } }),
    });
    await expect(AIMEAT.commerce.invokeAppTool({ app: 'alice/tool.html', tool: 'run', input: {} }))
      .rejects.toMatchObject({ code: 'APP_TOOL_NOT_AVAILABLE' });
  });
});

describe('aimeat-live', () => {
  it('opens the event stream at the node\'s address', async () => {
    const { AIMEAT, streams } = load('aimeat-live.js', {
      session: (path) => (path === '/v1/events/ticket' ? { ok: true, data: { ticket: 'tk2' } } : { ok: true, data: {} }),
    });
    const off = AIMEAT.live.subscribe(['memory'], () => {});
    await wait(20);
    off();
    expect(streams).toEqual([NODE + '/v1/events?ticket=tk2']);
  });

  it('asks the node for a visitor\'s ticket when nobody is signed in', async () => {
    const { AIMEAT, streams, fetched } = load('aimeat-live.js', {
      signedIn: false,
      pageFetch: () => ({ ok: true, data: { ticket: 'tk3' } }),
    });
    const off = AIMEAT.live.subscribe(['workspace:org1/ws1'], () => {});
    await wait(20);
    off();
    expect(fetched).toEqual([NODE + '/v1/events/visitor-ticket']);
    expect(streams).toEqual([NODE + '/v1/events?ticket=tk3']);
  });
});

// The wallet badge asked the balance on a 30 second timer until 1.1.0 (2026-12-19). Live data comes
// as an event over the node's one stream, never from a timer that asks again.
describe('aimeat-wallet', () => {
  const bundle = readFileSync(join(root, 'src/static/sdk-libs/dist/aimeat-wallet.js'), 'utf8');
  it('the badge sets no timer and follows the live stream', () => {
    expect(bundle, 'a timer that asks the balance again').not.toMatch(/setInterval\s*\(/);
    expect(bundle).toContain('aimeat-live-update');
    expect(bundle, 'the badge subscribes to the wallet domain when aimeat-live is on the page').toMatch(/subscribe\(\[["']wallet["']\]/);
  });
  it('the badge draws in the page theme, with no emoji', () => {
    expect(bundle).toContain('--color-base-200');
    expect(bundle).toContain('--color-base-content');
    expect(bundle.includes(String.fromCodePoint(0x1F36A)), 'no emoji in an interface').toBe(false);
    expect(bundle, 'nor its escape').not.toContain('1F36A');
  });
  it('still answers the four data calls', () => {
    const { AIMEAT } = load('aimeat-wallet.js');
    for (const name of ['balance', 'transactions', 'history', 'request', 'mountBadge']) expect(typeof AIMEAT.wallet[name], name).toBe('function');
  });
});

describe('aimeat-datapackage links()', () => {
  const reader = { kind: 'app', ref: 'alice/overview', title: 'Overview' };
  const origin = { kind: 'app', ref: 'alice/map', title: 'Map', sources: ['A'] };
  const answers: Handler = (path) => {
    if (path === '/v1/dataproducts') return { ok: true, data: { products: [{ name: 'status', title: 'Status', visibility: 'private', consumers: 1, origins: [origin], consumer_refs: [reader], rows: 3 }] } };
    if (path === '/v1/dataproducts/status') return { ok: true, data: { definition: {}, origins: [origin], consumers: [{ ...reader, resource: 'rows', fields: ['id'] }] } };
    if (path === '/v1/datamap/apps/alice/map.html') return { ok: true, data: { app: 'alice/map', data_map: { reads: [{ package: 'prices' }] }, data_products: [{ name: 'status' }], reads_not_public: 1 } };
    return { ok: false, error: { code: 'NOT_FOUND', message: path } };
  };

  it('answers the network, one product and one app from the three existing routes', async () => {
    const { AIMEAT, calls } = load('aimeat-datapackage.js', { session: answers });
    const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
    // `consumers` is the list of readers in every answer; the list route's count of them is not passed on.
    expect(plain(await AIMEAT.datapackage.links())).toEqual({ products: [{ name: 'status', title: 'Status', visibility: 'private', origins: [origin], consumers: [reader] }] });
    expect(plain(await AIMEAT.datapackage.links({ product: 'status' }))).toEqual({ product: 'status', origins: [origin], consumers: [{ ...reader, resource: 'rows', fields: ['id'] }] });
    expect(plain(await AIMEAT.datapackage.links({ app: 'alice/map.html' }))).toEqual({ app: 'alice/map', products: [{ name: 'status' }], reads: [{ package: 'prices' }], reads_not_public: 1 });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET']);
  });
  it('refuses an app that names no owner, and passes the node\'s refusal on with its code', async () => {
    const { AIMEAT, calls } = load('aimeat-datapackage.js', { session: answers });
    await expect(AIMEAT.datapackage.links({ app: 'map' })).rejects.toThrow(/owner\/name/);
    expect(calls).toHaveLength(0);
    await expect(AIMEAT.datapackage.links({ product: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('aimeat-tunnel', () => {
  it('version is the newest version in the library\'s header', () => {
    const { AIMEAT } = load('aimeat-tunnel.js');
    const header = readFileSync(join(root, 'src/static/sdk-libs/tunnel/index.js'), 'utf8');
    const newest = /@version-history\s*\*\s*v(\d+\.\d+\.\d+)/.exec(header)?.[1];
    expect(newest).toBeTruthy();
    expect(AIMEAT.tunnel.version).toBe(newest);
  });
});
