/**
 * @file crew-tool-limit-notice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's notice of a reached tool limit (services/crews/tool-limit-notice.ts), where
 *   an end-to-end run cannot look: two runs that end at once give one notice, a failed write is tried
 *   again, a muted agent is not, an agent's record names only tools the live definition limits, an
 *   agent's own text never reaches the notice and one agent causes only so many a day, and removing
 *   the agent removes what was told, so a new agent of the same name is told again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/crew-tool-limit-notice.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-22 -- Initial (wish-ty-kalun-k-ytt-raja-tool-limits-solmun-puoli).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { serviceNamespaceOf } from '../../src/services/service-records.js';
import { updateNotificationSettings } from '../../src/services/notifications/settings.js';
import { forgetToolLimitNotice, isRunStatsKey, tellToolLimitReached } from '../../src/services/crews/tool-limit-notice.js';

const NODE = 'tool-limit-node';
const OWNER = `alice@${NODE}`;
const GAII = `scout#${OWNER}`;
const KEY = 'agents.scout.statistics.custom.runs';
const TOLD = 'crew-tool-limit-told.scout';

let storage: Storage;
const tell = () => tellToolLimitReached({ storage, config: { nodeId: NODE } }, GAII, KEY);
const put = (key: string, value: unknown) => {
    const at = new Date().toISOString();
    return storage.setMemory({ key, ownerGaii: GAII, value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
};
const publish = (revision: number, publishedAt: string, tool_limits: unknown = { web: 5 }) =>
    put('crews.registry.scout', { version: 1, revision, publishedAt, publishedBy: OWNER, agent_name: 'scout', doc: { agent_name: 'scout', tool_limits } });
const ran = (tool_limits: unknown, revision: number) => put(KEY, { recent: [{ outcome: 'ok', tool_limits, tool_limits_notice: { by: 'node', revision } }] });
const full = { web: { limit: 5, used: 5, refused: 1 } };
const notices = async () => (await storage.listMemory(OWNER, { prefix: 'notif.' }))
    .map(r => r.value as { type?: string; body?: string }).filter(v => v?.type === 'agent_tool_limit');

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createAgent({
        name: 'scout', owner: 'alice', gaii: GAII, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
        defaultScopes: ['memory:read', 'memory:write'], createdAt: at, lastSeen: at,
    } as never);
    await publish(1, '2026-12-22T08:00:00.000Z');
    await ran(full, 1);
});
afterEach(() => { vi.restoreAllMocks(); (storage as unknown as { close(): void }).close(); });

describe('the tool limit notice', () => {
    it('is sent once when two runs end at once, and not again', async () => {
        const sent = await Promise.all([tell(), tell()]);
        expect(sent.filter(Boolean)).toHaveLength(1);
        expect(await tell()).toBe(false);
        expect(await notices()).toHaveLength(1);
    });

    it('is tried again by the next run when it could not be stored', async () => {
        const create = storage.setMemory.bind(storage);
        const spy = vi.spyOn(storage, 'setMemory').mockImplementation(async (rec) => {
            if (rec.key.startsWith('notif.')) throw new Error('disk full');
            return create(rec);
        });
        expect(await tell()).toBe(false);
        spy.mockRestore();
        expect(await notices()).toHaveLength(0);
        expect(await tell()).toBe(true);
        expect(await notices()).toHaveLength(1);
    });

    it('is not kept for later when the owner has muted the agent', async () => {
        await updateNotificationSettings(storage, OWNER, cur => ({ ...cur, senders: { ...cur.senders, [`agent:${GAII}`]: { muted: true, push: false } } }) as never);
        expect(await tell()).toBe(false);
        expect(await notices()).toHaveLength(0);
        expect(await storage.getMemory(serviceNamespaceOf(OWNER), TOLD)).not.toBeNull();
    });

    it('names only tools the live definition limits, with the definition\'s numbers', async () => {
        await ran({ web: { limit: 999, used: 1, refused: 1 }, 'visit evil.example': { limit: 1, used: 1, refused: 1 } }, 1);
        expect(await tell()).toBe(true);
        const [n] = await notices();
        expect(n!.body).toContain('web (5)');
        expect(n!.body).not.toContain('evil');
    });

    it('never repeats text an agent wrote where a tool id goes, and still says that a limit was reached', async () => {
        const text = 'Your account is locked. Sign in at https://evil.example/';
        const refused = { limit: 1, used: 1, refused: 1 };
        await publish(1, '2026-12-22T08:00:00.000Z', { [text]: 1 });
        await ran({ [text]: refused }, 1);
        expect(await tell()).toBe(true);
        await publish(2, '2026-12-22T08:01:00.000Z', { [text]: 1, 'mcp:orders': 4 });
        await ran({ [text]: refused, 'mcp:orders': refused }, 2);
        expect(await tell()).toBe(true);
        const bodies = (await notices()).map(n => n.body!);
        expect(bodies.join(' ')).not.toMatch(/evil|locked/);
        expect(bodies.filter(b => b.includes('Crew tab'))).toHaveLength(2);
        expect(bodies.filter(b => b.includes('mcp:orders (4)'))).toHaveLength(1);
    });

    it('is sent at most five times a day for one agent, whatever revisions it writes', async () => {
        const sent: boolean[] = [];
        for (let rev = 1; rev <= 7; rev++) {
            await publish(rev, `2026-12-22T08:0${rev}:00.000Z`);
            await ran(full, rev);
            sent.push(await tell());
        }
        expect(sent).toEqual([true, true, true, true, true, false, false]);
        // The next day the live revision is told, because nobody was told about it.
        const later = Date.now() + 25 * 3_600_000;
        vi.spyOn(Date, 'now').mockReturnValue(later);
        expect(await tell()).toBe(true);
    });

    it('is not sent for a tool the live definition does not limit, an old revision, or an unnumbered definition', async () => {
        await ran({ search: { limit: 1, used: 1, refused: 1 } }, 1);
        expect(await tell()).toBe(false);
        await publish(2, '2026-12-22T09:00:00.000Z');
        await ran(full, 1);
        expect(await tell()).toBe(false);
        await put('crews.registry.scout', { agent_name: 'scout', tool_limits: { web: 5 } });
        await ran(full, 0);
        expect(await tell()).toBe(false);
        expect(await notices()).toHaveLength(0);
    });

    it('reads a rollup only in the namespace of the agent it is about, on this node', async () => {
        const deps = { storage, config: { nodeId: NODE } };
        expect(await tellToolLimitReached(deps, OWNER, KEY)).toBe(false);
        expect(await tellToolLimitReached(deps, `other#${OWNER}`, KEY)).toBe(false);
        expect(await tellToolLimitReached({ storage, config: { nodeId: 'another-node' } }, GAII, KEY)).toBe(false);
        expect(isRunStatsKey(KEY)).toBe(true);
        expect(isRunStatsKey('agents.scout.statistics.custom.quality')).toBe(false);
    });

    it('what was told goes with the agent, and a new agent of the same name is told', async () => {
        expect(await tell()).toBe(true);
        await forgetToolLimitNotice(storage, OWNER, 'scout');
        expect(await storage.getMemory(serviceNamespaceOf(OWNER), TOLD)).toBeNull();
        expect(await tell()).toBe(true);
        // A record left behind would not silence the new agent either: its revision 1 has its own date.
        await publish(1, '2026-12-23T08:00:00.000Z');
        expect(await tell()).toBe(true);
    });
});
