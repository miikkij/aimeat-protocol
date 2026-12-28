/**
 * @file test/unit/presence-unchosen-visibility.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person who never said who may see their presence follows the node's setting
 *   visibility.presence_default, also after they changed their status; one who did say it keeps
 *   that choice when the setting changes. PresenceTracker on real SQLite storage.
 * @structure a status without a visibility · the person's own choice · a record stored before
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/presence-unchosen-visibility.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial. Red on the code before: the setting of the day was stored with the status.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { PRESENCE_CONFIG_KEY, PresenceTracker, type Visibility } from '../../src/services/contact/presence.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-a';
const alice = `alice@${NODE}`;
const mallory = `mallory@${NODE}`;
const agent = `helper#${alice}`;

let db: SqliteStorage;
const trackers: PresenceTracker[] = [];
beforeEach(async () => { db = new SqliteStorage(':memory:'); await standingAccount(db, 'alice'); await standingAccount(db, 'mallory'); });
afterEach(async () => { while (trackers.length) trackers.pop()!.stop(); await db.close(); });

/** The node's presence as it runs with this default: a new tracker is the node started again. */
function node(presenceDefault: Visibility): PresenceTracker {
  const t = new PresenceTracker();
  t.init({ nodeId: NODE, presenceDefault } as unknown as AimeatConfig, db as unknown as Storage, new Map());
  trackers.push(t);
  return t;
}

describe('a person who never said who sees them', () => {
  it('follows the node\'s setting after changing only their status', async () => {
    expect(await node('everyone').setConfig(alice, { mode: 'manual', status: 'away' })).toEqual({ mode: 'manual', status: 'away', visibility: 'everyone' });
    const later = node('contacts');
    expect(await later.getConfig(alice)).toEqual({ mode: 'manual', status: 'away', visibility: 'contacts' });
    expect((await later.getVisible(mallory, alice)).status).toBe('unknown');
    expect(await later.hiddenAgents(mallory, [agent])).toEqual(new Set([agent]));
  });

  it('follows it after several changes, and is shown again when the setting opens', async () => {
    const closed = node('contacts');
    await closed.setConfig(alice, { status: 'busy' });
    await closed.setConfig(alice, { mode: 'manual' });
    expect((await node('everyone').getVisible(mallory, alice)).status).toBe('busy');
  });
});

describe('a person who said who sees them', () => {
  it('keeps it when the setting changes, and when they change their status later', async () => {
    const open = node('everyone');
    await open.setConfig(alice, { visibility: 'everyone' });
    await open.setConfig(alice, { mode: 'manual', status: 'away' });
    const later = node('contacts');
    expect((await later.getConfig(alice)).visibility).toBe('everyone');
    expect((await later.getVisible(mallory, alice)).status).toBe('away');
    expect((await later.setConfig(alice, { status: 'busy' })).visibility).toBe('everyone');
  });

  it('keeps it when it is in a record stored before', async () => {
    const now = new Date().toISOString();
    await db.setMemory({
      key: PRESENCE_CONFIG_KEY, ownerGaii: alice, value: { mode: 'auto', status: 'available', visibility: 'nobody' },
      visibility: 'private', tags: [], ttlHours: null, federate: false, version: 1, createdAt: now, updatedAt: now,
    } as never);
    const t = node('everyone');
    expect((await t.setConfig(alice, { status: 'away' })).visibility).toBe('nobody');
  });
});
