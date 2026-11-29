/**
 * @file notifications-agent-gone.test.ts
 * @description A removed agent's buttons leave the person's bell (services/notifications/agent-gone.ts),
 *   on a real SQLite store: a notice whose every call names the agent is answered `outdated` with no
 *   buttons; a notice that also calls other agents keeps theirs and stays open; a notice about another
 *   agent, an answered notice and a navigate link are left as they were. The E2E half is phase 9 of
 *   test/e2e-agent-permission-ask.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/notifications-agent-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-11-29 — Initial (wish-agentin-poisto-merkitsee-sen-avoimet-lupakysymykset-vastatui).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { notify, NOTIF_PREFIX } from '../../src/services/notify.js';
import { retireAgentNotices } from '../../src/services/notifications/agent-gone.js';

const NODE = 'unit-node-gone';
const OWNER = `alice@${NODE}`;
let storage: Storage;

const api = (id: string, agent: string, path = 'allow') => ({ id, label: id, kind: 'api' as const, method: 'POST' as const, endpoint: `/v1/agents/${agent}/${path}` });

async function noticesByTitle(): Promise<Record<string, any>> {
    const rows = await storage.listMemory(OWNER, { prefix: NOTIF_PREFIX });
    return Object.fromEntries(rows.map(r => [(r.value as any).title, r.value]));
}

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    await notify(storage, OWNER, { type: 'agent_permission_ask', title: 'gone asks', body: 'b', ref: 'permission-ask:gone:memory:write',
        actions: [api('deny', 'gone', 'refusals/decline'), api('allow', 'gone')] });
    await notify(storage, OWNER, { type: 'mail_read_agents', title: 'several agents', body: 'b',
        actions: [api('allow_agent_mail_read_1', 'gone', 'read-through'), api('allow_agent_mail_read_2', 'other', 'read-through')] });
    await notify(storage, OWNER, { type: 'task_waiting', title: 'gone waits', body: 'b',
        actions: [api('start', 'gone', 'tasks/t1/start'), { id: 'open', label: 'Open', kind: 'navigate' as const, link: '/v1/home?agent=gone' }] });
    await notify(storage, OWNER, { type: 'agent_permission_ask', title: 'other asks', body: 'b', actions: [api('allow', 'other')] });
    await notify(storage, OWNER, { type: 'agent_permission_ask', title: 'gone-two asks', body: 'b', actions: [api('allow', 'gone-two')] });
});

describe('retireAgentNotices', () => {
    it('answers the removed agent\'s own questions as outdated and leaves the others', async () => {
        const changed = await retireAgentNotices(storage, OWNER, 'gone');
        expect(changed).toBe(3);
        const n = await noticesByTitle();
        expect(n['gone asks']).toMatchObject({ actions: [], answered: { outcome: 'outdated', by: null } });
        expect(n['gone waits']).toMatchObject({ actions: [], answered: { outcome: 'outdated' } });
        // Several agents on one notice: only the removed one's button goes, and the notice stays open.
        expect(n['several agents'].answered).toBeUndefined();
        expect(n['several agents'].actions.map((a: any) => a.id)).toEqual(['allow_agent_mail_read_2']);
        // Another agent, and one whose name only begins with the removed one's, are untouched.
        expect(n['other asks'].actions).toHaveLength(1);
        expect(n['gone-two asks'].actions).toHaveLength(1);
    });

    it('a second run changes nothing', async () => {
        expect(await retireAgentNotices(storage, OWNER, 'gone')).toBe(0);
    });
});
