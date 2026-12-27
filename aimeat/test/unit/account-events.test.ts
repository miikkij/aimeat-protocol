/**
 * @file account-events.test.ts
 * @description The per-owner event window and its archive, driven against real in-memory SQLite.
 *
 *   The property this file exists for is the WINDOW: the last 100 are always one indexed read, and
 *   everything past that moves to the archive rather than being deleted. An event that scrolled out
 *   of view is still a fact, and a feed that quietly destroys history is worse than no feed.
 *
 *   It also pins the two rules that make the feed readable: `kind` is a key and never a sentence,
 *   and one owner never sees another's events.
 * @usage cd aimeat && pnpm exec vitest run test/unit/account-events.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-27 — Alice and Bob have accounts: an event is recorded only for one that is there.
 *   v1.0.0 — 2026-08-17 — Initial.
 *   v1.1.0 — 2026-09-24 — The link an app gives its event stays on this node, as safeRedirectPath
 *     reads a path (secaudit 2026-09 A2-3/A5-5, the same check in a third place).
 *   v1.2.0 — 2026-12-26 — A task row leads to the task, rows stored with the old address too.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { accountEventsRouter } from '../../src/routes/account-events.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AccountEventKind } from '../../src/storage/interface.js';
import { standingAccount, standingAccountReads } from '../helpers/standing-account.js';
import {
  recordAccountEvent, readAccountEvents, readAccountEventArchive, KEEP_HOT, windowSize,
} from '../../src/services/account/events.js';

const ALICE = 'alice@node';
const BOB = 'bob@node';
let storage: Storage;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const who of [ALICE, BOB]) await standingAccount(storage, who);
});

/** `at` is supplied so ordering is deterministic rather than dependent on how fast the test runs. */
function at(n: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + n * 1000).toISOString();
}

async function seed(count: number, owner = ALICE, kind: AccountEventKind = 'app_published'): Promise<void> {
  for (let i = 0; i < count; i++) {
    await recordAccountEvent(storage, {
      ownerGhii: owner, kind, at: at(i), data: { name: `app-${i}` },
    });
  }
}

/** The GHII a backfill reads its `account_created` timestamp from. */
async function createAliceGhii(): Promise<void> {
  await storage.createGHII({
    username: 'alice', nodeId: 'node', ghii: ALICE, displayName: 'Alice',
    verificationLevel: 0, ownerName: 'alice', createdAt: at(0), updatedAt: at(0),
  } as never);
}

describe('the window', () => {
  it('keeps the newest KEEP_HOT and nothing more', async () => {
    await seed(KEEP_HOT + 12);
    const hot = await readAccountEvents(storage, ALICE, { limit: 500 });
    expect(hot).toHaveLength(KEEP_HOT);
    // Newest first, and the newest really is the last one written.
    expect(hot[0].data.name).toBe(`app-${KEEP_HOT + 11}`);
  });

  it('moves the overflow to the archive rather than deleting it', async () => {
    await seed(KEEP_HOT + 12);
    const archived = await readAccountEventArchive(storage, ALICE, { limit: 500 });
    expect(archived).toHaveLength(12);
    // The oldest twelve, which is exactly what fell out of the window.
    expect(archived.map(a => a.data.name).sort()).toEqual(
      Array.from({ length: 12 }, (_, i) => `app-${i}`).sort(),
    );
    expect(await storage.countAccountEventArchive(ALICE)).toBe(12);
  });

  it('loses nothing: hot plus archive is everything that happened', async () => {
    const total = KEEP_HOT + 37;
    await seed(total);
    const hot = await readAccountEvents(storage, ALICE, { limit: 500 });
    const cold = await readAccountEventArchive(storage, ALICE, { limit: 500 });
    const names = new Set([...hot, ...cold].map(e => e.data.name));
    expect(names.size).toBe(total);
  });

  it('does not archive anything while the window is not full', async () => {
    await seed(5);
    expect(await readAccountEvents(storage, ALICE, { limit: 500 })).toHaveLength(5);
    expect(await storage.countAccountEventArchive(ALICE)).toBe(0);
  });
});

describe('what a row carries', () => {
  it('round-trips the key, the actor, the link and the interpolation values', async () => {
    await recordAccountEvent(storage, {
      ownerGhii: ALICE,
      kind: 'agent_task_done',
      actorGaii: 'scribe#alice@node',
      subject: 'task-9',
      link: '/v1/profile?tab=agents',
      data: { agent: 'scribe', title: 'Write the summary' },
      at: at(1),
    });
    const [row] = await readAccountEvents(storage, ALICE);
    expect(row.kind).toBe('agent_task_done');
    expect(row.actorGaii).toBe('scribe#alice@node');
    expect(row.subject).toBe('task-9');
    expect(row.link).toBe('/v1/profile?tab=agents');
    expect(row.data).toEqual({ agent: 'scribe', title: 'Write the summary' });
  });

  it('stores a KEY, never a sentence', async () => {
    // The node does not decide which language the person reads. If a row ever carried prose, a
    // translation would become a data migration.
    await seed(3);
    const rows = await readAccountEvents(storage, ALICE);
    for (const r of rows) {
      expect(r.kind).not.toMatch(/\s/);
      expect(r.kind).toMatch(/^[a-z_]+$/);
    }
  });
});

describe('owner scoping', () => {
  it('never returns another owner events', async () => {
    await seed(4, ALICE);
    await seed(7, BOB);
    expect(await readAccountEvents(storage, ALICE, { limit: 500 })).toHaveLength(4);
    expect(await readAccountEvents(storage, BOB, { limit: 500 })).toHaveLength(7);
  });

  it('trims one owner window without touching another', async () => {
    await seed(KEEP_HOT + 5, ALICE);
    await seed(3, BOB);
    expect(await readAccountEvents(storage, BOB, { limit: 500 })).toHaveLength(3);
    expect(await storage.countAccountEventArchive(BOB)).toBe(0);
    expect(await storage.countAccountEventArchive(ALICE)).toBe(5);
  });
});

describe('recording never breaks the thing it reports', () => {
  it('resolves rather than throwing when storage refuses the write', async () => {
    // The caller's work has already succeeded by the time this runs. A feed row is not worth
    // failing a published app for.
    const broken = {
      ...standingAccountReads,
      appendAccountEvent: () => Promise.reject(new Error('disk on fire')),
      trimAccountEvents: () => Promise.resolve({ archived: 0 }),
    } as unknown as Storage;
    await expect(recordAccountEvent(broken, { ownerGhii: ALICE, kind: 'app_published' }))
      .resolves.toBeUndefined();
  });

  it('keeps the event when only the trim fails', async () => {
    let appended = 0;
    const halfBroken = {
      ...standingAccountReads,
      appendAccountEvent: () => { appended++; return Promise.resolve(); },
      trimAccountEvents: () => Promise.reject(new Error('trim exploded')),
    } as unknown as Storage;
    await expect(recordAccountEvent(halfBroken, { ownerGhii: ALICE, kind: 'app_published' }))
      .resolves.toBeUndefined();
    // An over-long window is cosmetic; a lost event is not.
    expect(appended).toBe(1);
  });
});

describe('the window is the operator decision', () => {
  it('uses the configured size instead of the default', async () => {
    const config = { accountEventWindow: 12 };
    for (let i = 0; i < 20; i++) {
      await recordAccountEvent(storage, {
        ownerGhii: ALICE, kind: 'app_published', at: at(i), data: { name: `app-${i}` },
      }, config);
    }
    expect(await readAccountEvents(storage, ALICE, { limit: 500 }, config)).toHaveLength(12);
    expect(await storage.countAccountEventArchive(ALICE)).toBe(8);
  });

  it('clamps a nonsense number rather than trusting it', async () => {
    // The config schema validates 10 or more, but a caller can hand this function anything, and a
    // window of 0 would archive every event the moment it was written. There is no maximum: the
    // schema's range 10-10000 is a recommendation.
    expect(windowSize({ accountEventWindow: 0 })).toBe(10);
    expect(windowSize({ accountEventWindow: 999_999 })).toBe(999_999);
    expect(windowSize(undefined)).toBe(KEEP_HOT);
  });
});

describe('the home feed reads one store', () => {
  /** A config just complete enough for readHomeFeed and the backfill. */
  const cfg = { nodeId: 'node', accountEventWindow: 100 } as never;

  it('shows recorded events and nothing derived', async () => {
    const { readHomeFeed } = await import('../../src/services/home/feed.js');
    await recordAccountEvent(storage, {
      ownerGhii: ALICE, kind: 'app_published', at: at(5), data: { name: 'thing.html' },
    });
    const items = await readHomeFeed(storage, cfg, 'alice');
    expect(items.map(i => i.kind)).toEqual(['app_published']);
  });

  it('adds the knocking row live, and it is not in the store', async () => {
    const { readHomeFeed } = await import('../../src/services/home/feed.js');
    const items = await readHomeFeed(storage, cfg, 'alice', { pendingAgents: 2 });
    expect(items.map(i => i.kind)).toEqual(['agent_knocking']);
    // Live state is not history: nothing was written to answer this.
    expect(await readAccountEvents(storage, ALICE)).toHaveLength(0);
  });
});

describe('backfill gives an existing account its history back', () => {
  const cfg = { nodeId: 'node', accountEventWindow: 100 } as never;

  /** An account that predates the recorded feed: a GHII and the onboarding markers, no events. */
  async function seedOldAccount(): Promise<void> {
    await createAliceGhii();
    for (const [key, value] of [
      ['onboarding.welcome_mat_pasted', { at: at(1), result: 'ok' }],
      ['onboarding.first_agent_connected', { at: at(2), agentName: 'scribe' }],
      ['onboarding.home_initialized', { at: at(3) }],
    ] as const) {
      await storage.setMemory({
        key, ownerGaii: ALICE, value, visibility: 'private', tags: [],
        ttlHours: null, version: 1, createdAt: at(1), updatedAt: at(1),
      } as never);
    }
  }

  it('converts the markers, keeping their own timestamps', async () => {
    const { backfillHomeFeed } = await import('../../src/services/home/feed.js');
    await seedOldAccount();

    const { written } = await backfillHomeFeed(storage, cfg, 'alice');
    expect(written).toBe(4);

    const rows = await readAccountEvents(storage, ALICE, { limit: 50 });
    expect(rows.map(r => r.kind).sort()).toEqual(
      ['account_created', 'agent_connected', 'home_initialized', 'welcome_mat'],
    );
    // A five-month-old account must read as five months old, not as created the day this shipped.
    expect(rows.find(r => r.kind === 'account_created')!.at).toBe(at(0));
    expect(rows.find(r => r.kind === 'agent_connected')!.data.name).toBe('scribe');
  });

  it('is idempotent: a second run writes nothing', async () => {
    const { backfillHomeFeed } = await import('../../src/services/home/feed.js');
    await seedOldAccount();
    await backfillHomeFeed(storage, cfg, 'alice');
    const second = await backfillHomeFeed(storage, cfg, 'alice');
    expect(second.written).toBe(0);
    expect(await readAccountEvents(storage, ALICE, { limit: 50 })).toHaveLength(4);
  });

  it('does not invent a welcome mat from a failed paste', async () => {
    const { backfillHomeFeed } = await import('../../src/services/home/feed.js');
    await createAliceGhii();
    // The one marker that accumulates attempts. A failed paste made nothing, so it is not an event.
    await storage.setMemory({
      key: 'onboarding.welcome_mat_pasted', ownerGaii: ALICE,
      value: { at: at(1), result: 'failed' }, visibility: 'private', tags: [],
      ttlHours: null, version: 1, createdAt: at(1), updatedAt: at(1),
    } as never);

    await backfillHomeFeed(storage, cfg, 'alice');
    const rows = await readAccountEvents(storage, ALICE, { limit: 50 });
    expect(rows.map(r => r.kind)).toEqual(['account_created']);
  });
});

describe('the link an app gives its event', () => {
  /** POST /v1/account/events as an app under a grant, the one principal that door takes. */
  async function postAsApp(link: string): Promise<number> {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { auth: unknown }).auth = {
        sub: ALICE, owner: 'alice', node: 'node', roles: ['app'], scopes: ['memory:write'],
        app: 'shop.html', exp: 0,
      };
      next();
    });
    app.use(accountEventsRouter({ nodeId: 'node' } as never, storage));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    try {
      const port = (server.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port}/v1/account/events`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'order_placed', link }),
      });
      return res.status;
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  it('stays on this node: a link a browser reads as another site is dropped', async () => {
    // A person follows this link from their own feed. `/\evil.example` passed until 2026-09-24,
    // because the check was a startsWith('/') of its own rather than safeRedirectPath.
    for (const [link, kept] of [
      ['/orders/7', '/orders/7'], ['//evil.example/x', ''], ['/\\evil.example/x', ''], ['/\t/evil.example', ''],
    ]) {
      expect(await postAsApp(link)).toBe(201);
      const [row] = await readAccountEvents(storage, ALICE);
      expect(row.link, JSON.stringify(link)).toBe(kept);
    }
  });
});

describe('where a task row leads', () => {
  const TASK = 'task-1 a';
  const HERE = '/v1/home?agent=digest&work=task-1%20a';

  it('a row stored with the old address, which no page read, opens the task itself, in the window and the archive', async () => {
    const old = { ownerGhii: ALICE, kind: 'agent_task_done' as const, actorGaii: 'digest#alice@node', subject: TASK, link: `/v1/profile?tab=agents&task=${encodeURIComponent(TASK)}`, data: { agent: 'digest', title: 'Weekly report' } };
    // Older than every seeded row, so it is the one the window lets go.
    await recordAccountEvent(storage, { ...old, at: at(-10) });
    expect((await readAccountEvents(storage, ALICE))[0].link).toBe(HERE);
    await seed(KEEP_HOT);
    expect((await readAccountEventArchive(storage, ALICE)).find(e => e.subject === TASK)?.link).toBe(HERE);
  });

  it('every other link is read as it was stored', async () => {
    await recordAccountEvent(storage, { ownerGhii: ALICE, kind: 'agent_connected', actorGaii: 'digest#alice@node', subject: 'digest#alice@node', link: '/v1/profile?tab=agents' });
    expect((await readAccountEvents(storage, ALICE))[0].link).toBe('/v1/profile?tab=agents');
  });
});
