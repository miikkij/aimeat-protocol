/**
 * @file test/unit/sdk-live-sign-in.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.live and the signed-in person. A page that subscribed before anybody signed in
 *   opens its stream at the sign-in and does not wait for its next retry; a visitor's stream is
 *   replaced by the person's own at the sign-in and closed at the sign-out; a tab that has no ticket
 *   does not hold the lock that makes it the one tab with a stream; and a tab that holds a visitor's
 *   stream hands over to a tab that is signed in. What worked before stays: one stream per person, the
 *   retry after a lost connection, and a visitor's stream for a public workspace.
 *
 *   The library is browser ESM with module state, so each test imports a fresh copy against a fake
 *   EventSource, a fake lock manager and a fake channel, and drives the clock with fake timers. The
 *   other tab of the address is played by the test through the same lock and channel.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const LOCK = 'aimeat-live-leader';
const WORKSPACE = 'workspace:org-1/ws-1';

interface Source { url: string; closed: boolean; onopen?: () => void; onmessage?: (e: { data: string }) => void; onerror?: () => void }
let sources: Source[];
let tickets: string[];
let person: string | null;
let refuseTicket: boolean;
let handlers: Record<string, Array<() => void>>;
let locks: FakeLocks;
let channels: FakeChannel[];
const real: Record<string, unknown> = {};
const NAMES = ['BroadcastChannel', 'EventSource', 'document', 'window', 'location', 'fetch', 'CustomEvent'];
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

/** One lock at a time per name, in the order it was asked for, as the browser's Web Locks. */
class FakeLocks {
  queue: Array<{ who: string; run: () => Promise<unknown>; done: () => void }> = [];
  holder: string | null = null;
  asker = 'page';
  request(_name: string, opts: { signal?: AbortSignal }, cb: () => Promise<unknown>): Promise<void> {
    return new Promise((resolve, reject) => {
      const entry = { who: this.asker, run: cb, done: resolve };
      opts.signal?.addEventListener('abort', () => {
        const i = this.queue.indexOf(entry);
        if (i >= 0) { this.queue.splice(i, 1); reject(new Error('AbortError')); }
      });
      this.queue.push(entry);
      queueMicrotask(() => this.next());
    });
  }
  next() {
    if (this.holder || !this.queue.length) return;
    const entry = this.queue.shift()!;
    this.holder = entry.who;
    void entry.run().then(() => { this.holder = null; entry.done(); this.next(); });
  }
}

class FakeChannel {
  onmessage: ((e: { data: any }) => void) | null = null;
  constructor(readonly name: string) { channels.push(this); }
  postMessage(data: unknown) { for (const c of channels) if (c !== this) queueMicrotask(() => c.onmessage?.({ data })); }
  close() { const i = channels.indexOf(this); if (i >= 0) channels.splice(i, 1); }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  sources = [];
  tickets = [];
  person = null;
  refuseTicket = false;
  handlers = {};
  channels = [];
  locks = new FakeLocks();
  const g = globalThis as any;
  for (const n of NAMES) real[n] = g[n];
  g.BroadcastChannel = FakeChannel;
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true, writable: true });
  g.EventSource = class {
    closed = false;
    constructor(readonly url: string) { sources.push(this as any); }
    close() { this.closed = true; }
  };
  g.document = { hidden: false, addEventListener() {}, querySelector: () => null };
  g.location = new URL('https://node.example/app/');
  g.CustomEvent = g.CustomEvent ?? class { constructor(readonly type: string, readonly init?: unknown) {} };
  g.fetch = async (url: string) => {
    tickets.push('visitor');
    expect(url).toBe('https://node.example/v1/events/visitor-ticket');
    return { ok: true, json: async () => ({ data: { ticket: 'visitor' } }) };
  };
  const sessionOf = (name: string) => ({
    ghii: name + '@node-here', owner: name,
    fetch: async () => { tickets.push(name); return refuseTicket ? { ok: false } : { ok: true, data: { ticket: name } }; },
  });
  g.window = {
    AIMEAT: { auth: {
      getSession: () => (person ? sessionOf(person) : null),
      on: (e: string, fn: () => void) => { (handlers[e] = handlers[e] ?? []).push(fn); },
      off: () => {},
    } },
    addEventListener() {}, dispatchEvent() {},
  };
});

afterEach(() => {
  vi.useRealTimers();
  const g = globalThis as any;
  for (const n of NAMES) g[n] = real[n];
  if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator);
});

async function live() {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/live/index.js');
  return (globalThis as any).window.AIMEAT.live;
}
/** Let the requests under way settle; no time passes. */
const settle = () => vi.advanceTimersByTimeAsync(0);
async function signIn(name: string) { person = name; for (const fn of handlers.login ?? []) fn(); await settle(); }
async function signOut() { person = null; for (const fn of handlers.logout ?? []) fn(); await settle(); }
const open = () => sources.filter((s) => !s.closed).map((s) => new URL(s.url).searchParams.get('ticket'));
/** Another tab of the address asks for the lock. Its stream is not played; `held` says it leads. */
function otherTab() {
  const tab = { held: false, release: () => {}, heard: [] as any[], channel: new FakeChannel('aimeat-live') };
  tab.channel.onmessage = (e) => { tab.heard.push(e.data); };
  locks.asker = 'other';
  void locks.request(LOCK, {}, () => new Promise<void>((r) => { tab.held = true; tab.release = () => { tab.held = false; r(); }; }));
  locks.asker = 'page';
  return tab;
}

describe('a sign-in after the page subscribed', () => {
  it('opens the stream at once, not at the next retry', async () => {
    (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    // Some minutes signed out: the retry has reached its longest wait.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(open()).toEqual([]);
    await signIn('alice');
    expect(open()).toEqual(['alice']);
  });

  it('replaces the visitor\'s stream by the person\'s own', async () => {
    (await live()).subscribe([WORKSPACE], () => {});
    await settle();
    expect(open()).toEqual(['visitor']);
    await signIn('alice');
    expect(open()).toEqual(['alice']);
  });

  it('a stream of the same person is not opened again by a restored sign-in', async () => {
    person = 'alice';
    (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    await signIn('alice');
    expect(sources).toHaveLength(1);
  });

  it('a sign-in while a visitor\'s ticket is on its way leaves one stream, the person\'s', async () => {
    (await live()).subscribe([WORKSPACE], () => {});
    await signIn('alice');
    expect(open()).toEqual(['alice']);
  });

  it('works also in a browser that shares nothing between its tabs', async () => {
    (globalThis as any).BroadcastChannel = undefined;
    (await live()).subscribe(['agent-tasks'], () => {});
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    await signIn('alice');
    expect(open()).toEqual(['alice']);
  });
});

describe('a sign-out and another person', () => {
  it('closes the person\'s stream; a public workspace is followed as a visitor', async () => {
    person = 'alice';
    const lib = await live();
    lib.subscribe(['agent-tasks'], () => {});
    await settle();
    await signOut();
    expect(open()).toEqual([]);
    lib.subscribe([WORKSPACE], () => {});
    await settle();
    expect(open()).toEqual(['visitor']);
  });

  it('the next person\'s stream is their own', async () => {
    person = 'alice';
    (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    await signIn('bob');
    expect(open()).toEqual(['bob']);
  });
});

describe('several tabs of one address', () => {
  it('a tab with no ticket does not hold the lock', async () => {
    (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    const other = otherTab();
    await settle();
    expect(other.held).toBe(true);
    await signIn('alice');
    expect(open(), 'one stream for the address: the other tab holds it').toEqual([]);
    other.release();
    await settle();
    expect(open()).toEqual(['alice']);
  });

  it('a tab whose ticket is refused lets another tab lead', async () => {
    person = 'alice';
    refuseTicket = true;
    (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    const other = otherTab();
    await settle();
    expect(other.held).toBe(true);
  });

  it('a tab with a visitor\'s stream hands over to a tab that is signed in, and still hears the changes', async () => {
    const heard: any[] = [];
    (await live()).subscribe([WORKSPACE], (d: any) => heard.push(d));
    await settle();
    expect(open()).toEqual(['visitor']);
    const other = otherTab();
    await settle();
    expect(other.held).toBe(false);
    other.channel.postMessage({ type: 'signed' });
    await settle();
    expect(other.held).toBe(true);
    expect(open()).toEqual([]);
    other.channel.postMessage({ type: 'domains', domains: [WORKSPACE] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(heard).toHaveLength(1);
  });

  it('a signed-in tab in line tells the leading tab, and one with no person does not', async () => {
    const other = otherTab();
    await settle();
    (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    expect(other.heard.filter((m) => m.type === 'signed')).toEqual([]);
    await signIn('alice');
    expect(other.heard.filter((m) => m.type === 'signed')).toHaveLength(1);
  });

  it('a leading tab that is signed in keeps the stream', async () => {
    person = 'alice';
    (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    const other = otherTab();
    other.channel.postMessage({ type: 'signed' });
    await settle();
    expect(other.held).toBe(false);
    expect(open()).toEqual(['alice']);
  });
});

describe('what stays', () => {
  it('a lost connection is opened again after the first delay, and no stream after the last subscriber', async () => {
    person = 'alice';
    const off = (await live()).subscribe(['agent-tasks'], () => {});
    await settle();
    sources[0].onopen?.();
    sources[0].onerror?.();
    expect(open()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(open()).toEqual(['alice']);
    off();
    expect(open()).toEqual([]);
    await signIn('bob');
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(open()).toEqual([]);
  });
});
