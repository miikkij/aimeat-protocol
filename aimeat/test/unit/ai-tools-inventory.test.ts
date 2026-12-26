/**
 * @file test/unit/ai-tools-inventory.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The inventory of AI tools (src/services/ai-tools-inventory/) below its routes: the
 *   program id, the CSV reader and its caps at the size a network log has, the list of approved
 *   programs, one write per program, event and day, the join with the agents' stated programs, the
 *   sums of onboarding answers and the year after which a row is removed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-tools-inventory.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { programIdOf } from '../../src/services/ai-tools-inventory/program-id.js';
import { parseToolList, importToolList, IMPORT_MAX_CHARS, IMPORT_MAX_ROWS } from '../../src/services/ai-tools-inventory/import.js';
import { approvedClientRefusal, programApproved } from '../../src/services/ai-tools-inventory/approved-clients.js';
import { noteProgram, resetSightingMemo } from '../../src/services/ai-tools-inventory/sightings.js';
import { INVENTORY_KEY, MAX_PROGRAMS, inventoryOwner, readInventoryRecord, updateInventory, type ProgramRow } from '../../src/services/ai-tools-inventory/internal/record.js';
import { agentPrograms, foldAgents, readInventoryView, MIN_ANSWERS, type InventoryView } from '../../src/services/ai-tools-inventory/view.js';
import { answeredTools, countToolAnswers } from '../../src/services/ai-tools-inventory/survey.js';
import { runAiToolsInventorySweep } from '../../src/services/ai-tools-inventory/sweep.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const NODE = 'aimeat-test-001-inventory';
const config = { nodeId: NODE, approvedClients: false, approvedClientList: [] as string[] };
const NOW = new Date('2026-12-05T10:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

type Agent = Awaited<ReturnType<Storage['listAgents']>>[number];
const agent = (name: string, over: Partial<Agent>): Agent => ({
    gaii: `${name}#alice@${NODE}`, name, owner: 'alice', createdAt: at(-30).toISOString(), lastSeen: at(-1).toISOString(), ...over,
} as Agent);

let storage: Storage;
let agents: Agent[];
/** The storage with its agent list replaced: an agent row has thirty fields this file does not read. */
const deps = () => ({
    storage: Object.assign(Object.create(storage) as Storage, {
        listAgentsPage: async ({ after, limit }: { after?: string; limit: number }) =>
            [...agents].sort((a, b) => a.gaii.localeCompare(b.gaii)).filter(a => !after || a.gaii > after).slice(0, limit),
    }),
    config,
});
const version = async () => (await storage.getMemory(inventoryOwner(config), INVENTORY_KEY))?.version ?? 0;

beforeEach(() => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    agents = [];
    resetSightingMemo();
});

describe('the program id', () => {
    it('is the stated name in lowercase with hyphens, one rule for every source', () => {
        expect(programIdOf('Claude Code')).toBe('claude-code');
        expect(programIdOf('  ChatGPT  ')).toBe('chatgpt');
        expect(programIdOf('Visual Studio Code (1.99)')).toBe('visual-studio-code-1.99');
        expect(programIdOf('Älykäs Työkalu')).toBe('alykas-tyokalu');
        expect(programIdOf('---')).toBe('');
        expect(programIdOf(42)).toBe('');
        expect(programIdOf('x'.repeat(200)).length).toBe(64);
    });
});

describe('the CSV reader', () => {
    it('reads a header row, semicolons, quotes and dates, and sums the lines by program', () => {
        const out = parseToolList('﻿user;Program;last_seen\r\nalice;"Cursor";2026-11-01\r\nbob;cursor;2026-11-20T08:00:00Z\r\ncarol;"Tool; with ""quotes""";\r\n\r\n');
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        expect(out.rows).toBe(3);
        expect([...out.programs.keys()]).toEqual(['cursor', 'tool-with-quotes']);
        expect(out.programs.get('cursor')).toMatchObject({ name: 'Cursor', rows: 2, last: '2026-11-20T08:00:00.000Z' });
        // No other column is kept: the account names of the first column appear nowhere.
        expect(JSON.stringify([...out.programs.values()])).not.toMatch(/alice|bob|carol/);
    });

    it('takes the first field as the program when there is no header', () => {
        const out = parseToolList('ChatGPT,12\nGemini,3\nChatGPT,1\n');
        expect(out.ok && [...out.programs.entries()].map(([id, p]) => [id, p.rows])).toEqual([['chatgpt', 2], ['gemini', 1]]);
    });

    it('refuses a malformed list with the line: an open quote, a line with no program, a date that is not one', () => {
        expect(parseToolList('program\n"Cursor\nChatGPT\n')).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT', message: expect.stringContaining('Line 2') });
        expect(parseToolList('program,last_seen\nCursor,2026-11-01\n,2026-11-02\n')).toMatchObject({ ok: false, code: 'INVALID_INPUT', message: expect.stringContaining('Line 3') });
        expect(parseToolList('program,last_seen\nCursor,yesterday\n')).toMatchObject({ ok: false, code: 'INVALID_INPUT', message: expect.stringContaining('Line 2') });
        expect(parseToolList('program\n')).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
        expect(parseToolList('')).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
        expect(parseToolList({ rows: [] })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    });

    it('refuses a list over the character cap or the line cap as too large', () => {
        expect(parseToolList(`program\n${'a'.repeat(IMPORT_MAX_CHARS)}`)).toMatchObject({ ok: false, status: 413, code: 'TOO_LARGE' });
        const lines = Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => `tool-${i % 7}`).join('\n');
        expect(parseToolList(lines)).toMatchObject({ ok: false, status: 413, code: 'TOO_LARGE' });
    });

    it('reads a network log of four thousand lines into the few programs it names', () => {
        const names = ['ChatGPT', 'Claude', 'Cursor', 'Gemini', 'GitHub Copilot', 'Perplexity', 'Mistral Le Chat', 'DeepL Write'];
        const lines = ['timestamp,user,application,bytes'];
        for (let i = 0; i < 4000; i++) lines.push(`2026-11-${String(1 + (i % 28)).padStart(2, '0')}T09:00:00Z,user${i % 300},${names[i % names.length]},${i * 13}`);
        const started = threadCpuMs();
        const out = parseToolList(lines.join('\n'));
        expect(out.ok && out.rows).toBe(4000);
        expect(out.ok && out.programs.size).toBe(names.length);
        expect(out.ok && out.programs.get('github-copilot')?.rows).toBe(500);
        expect(threadCpuMs() - started).toBeLessThan(2000);
    });
});

describe('the import', () => {
    it('adds the named programs as reported, and the same list again changes no count', async () => {
        const csv = 'program,last_seen\nCursor,2026-11-01\nCursor,2026-11-20\nPerplexity,\n';
        const first = await importToolList(deps(), csv, NOW);
        expect(first).toMatchObject({ ok: true, rows: 3, programs: 2, added: 2, updated: 0 });
        const second = await importToolList(deps(), csv, at(1));
        expect(second).toMatchObject({ ok: true, added: 0, updated: 2 });
        const rows = (await readInventoryRecord(deps())).programs;
        expect(rows.find(r => r.id === 'cursor')).toMatchObject({ state: 'reported', sources: ['import'], imported: { rows: 2 }, last_seen: '2026-11-20T00:00:00.000Z' });
        expect(rows.find(r => r.id === 'perplexity')).toMatchObject({ state: 'reported', last_seen: at(1).toISOString() });
    });

    it('refuses a list whose new programs do not fit, and writes nothing', async () => {
        await updateInventory(deps(), (inv) => {
            for (let i = 0; i < MAX_PROGRAMS - 1; i++) inv.programs.push({ id: `p${i}`, name: `p${i}`, first_seen: NOW.toISOString(), last_seen: NOW.toISOString(), state: 'reported', sources: ['import'] });
            return inv;
        });
        const before = await version();
        expect(await importToolList(deps(), 'program\nNew One\nNew Two\n', NOW)).toMatchObject({ ok: false, status: 413, code: 'TOO_LARGE' });
        expect(await version()).toBe(before);
    });
});

describe('the list of approved programs', () => {
    const operator = { name: 'Example Works', email: 'it@example.test' };
    it('refuses nobody while it is off', () => {
        expect(approvedClientRefusal({ approvedClients: false, approvedClientList: [], operator }, { name: 'Anything' })).toBeNull();
    });
    it('admits a listed program by its id and refuses another with who to ask', () => {
        const cfg = { approvedClients: true, approvedClientList: ['claude-code'], operator };
        expect(programApproved(cfg, { name: 'Claude Code (my-project)', label: 'claude-code' })).toBe(true);
        const refusal = approvedClientRefusal(cfg, { name: 'Cursor', label: 'cursor' });
        expect(refusal?.code).toBe('CLIENT_NOT_APPROVED');
        expect(refusal?.message).toContain('"Cursor"');
        expect(refusal?.message).toContain('Example Works (it@example.test)');
    });
    it('with the list on and empty refuses every program, a nameless one included', () => {
        const cfg = { approvedClients: true, approvedClientList: [], operator: {} };
        expect(approvedClientRefusal(cfg, { name: 'Claude', label: 'claude' })?.message).toContain('the people who run this server');
        expect(approvedClientRefusal(cfg, { name: '' })).not.toBeNull();
    });
});

describe('a sighting', () => {
    it('makes one row per program and writes it once per event and day', async () => {
        await noteProgram(deps(), { name: 'Cursor', label: 'cursor' }, 'registered', NOW);
        const v1 = await version();
        await noteProgram(deps(), { name: 'Cursor', label: 'cursor' }, 'registered', new Date(NOW.getTime() + 60_000));
        resetSightingMemo();   // another process of the node: the row itself says nothing changed
        await noteProgram(deps(), { name: 'cursor' }, 'registered', new Date(NOW.getTime() + 120_000));
        expect(await version()).toBe(v1);
        const rows = (await readInventoryRecord(deps())).programs;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: 'cursor', name: 'Cursor', state: 'unfinished', sources: ['registration'], first_seen: NOW.toISOString() });
    });

    it('moves the row: unfinished, connected on a sign-in, refused when the list refuses it', async () => {
        const p = { name: 'Cursor', label: 'cursor' };
        await noteProgram(deps(), p, 'registered', NOW);
        await noteProgram(deps(), p, 'signed-in', at(1));
        expect((await readInventoryRecord(deps())).programs[0]).toMatchObject({ state: 'connected', sources: ['registration', 'sign-in'], last_seen: at(1).toISOString() });
        await noteProgram(deps(), p, 'registered', at(2));
        expect((await readInventoryRecord(deps())).programs[0].state).toBe('connected');
        await noteProgram(deps(), p, 'refused-sign-in', at(3));
        expect((await readInventoryRecord(deps())).programs[0]).toMatchObject({ state: 'refused', refused_at: at(3).toISOString() });
    });

    it('does not record a new program while the collection is full, and says so once a day', async () => {
        await updateInventory(deps(), (inv) => {
            for (let i = 0; i < MAX_PROGRAMS; i++) inv.programs.push({ id: `p${i}`, name: `p${i}`, first_seen: NOW.toISOString(), last_seen: NOW.toISOString(), state: 'connected', sources: ['agent'] });
            return inv;
        });
        await noteProgram(deps(), { name: 'Flood One' }, 'registered', NOW);
        const v1 = await version();
        await noteProgram(deps(), { name: 'Flood Two' }, 'registered', NOW);
        const inv = await readInventoryRecord(deps());
        expect(inv.programs).toHaveLength(MAX_PROGRAMS);
        expect(inv.full_on).toBe('2026-12-05');
        expect(await version()).toBe(v1);
    });

    it('gives the place of a registration nobody finished a month ago to a new program', async () => {
        await updateInventory(deps(), (inv) => {
            for (let i = 0; i < MAX_PROGRAMS; i++) inv.programs.push({ id: `p${i}`, name: `p${i}`, first_seen: at(-40).toISOString(), last_seen: at(i === 7 ? -40 : -1).toISOString(), state: 'unfinished', sources: ['registration'] });
            return inv;
        });
        await noteProgram(deps(), { name: 'Newcomer' }, 'registered', NOW);
        const ids = (await readInventoryRecord(deps())).programs.map(r => r.id);
        expect(ids).toContain('newcomer');
        expect(ids).not.toContain('p7');
        expect(ids).toHaveLength(MAX_PROGRAMS);
    });
});

describe('the operator\'s read', () => {
    const view = async (query = {}, cfg = config): Promise<InventoryView> => {
        const out = await readInventoryView({ ...deps(), config: cfg }, query, NOW);
        if ('ok' in out) throw new Error(out.message);
        return out;
    };

    it('joins the agents\' stated programs with the stored rows and names no person', async () => {
        agents = [
            agent('claude-work', { mcpClient: 'claude-code', mcpLastSeen: at(-2).toISOString() }),
            agent('claude-home', { mcpClient: 'claude-code', owner: 'bob', mcpLastSeen: at(-1).toISOString() }),
            agent('crew', { platform: 'crewai' }),
            agent('quiet', {}),
            agent('nameless-session', { mcpClient: 'unknown', mcpLastSeen: at(-1).toISOString() }),
        ];
        await noteProgram(deps(), { name: 'Claude Code', label: 'claude-code' }, 'registered', at(-10));
        await noteProgram(deps(), { name: 'Cursor', label: 'cursor' }, 'registered', at(-5));
        const v = await view();
        expect(v.totals).toMatchObject({ all: 3, connected: 2, unfinished: 1 });
        expect(v.agents_without_program).toBe(2);
        expect(v.programs.some(p => p.program === 'unknown')).toBe(false);
        expect(v.programs.find(p => p.program === 'claude-code')).toMatchObject({ state: 'connected', agents: 2, sources: ['registration', 'agent'], last_seen: at(-1).toISOString() });
        expect(v.programs.find(p => p.program === 'crewai')).toMatchObject({ state: 'connected', agents: 1, sources: ['agent'] });
        expect(v.programs.find(p => p.program === 'cursor')).toMatchObject({ state: 'unfinished', agents: 0 });
        expect(JSON.stringify(v.programs)).not.toMatch(/alice|bob/);
        expect(v.limits.join(' ')).toContain('sees only the programs that contact it');
        expect(v.limits.join(' ')).toContain('own statement');
    });

    it('filters by state and text, and pages', async () => {
        for (const [i, name] of ['Alpha', 'Beta', 'Gamma', 'Alphabet'].entries()) await noteProgram(deps(), { name }, 'registered', at(-i));
        expect((await view({ q: 'alpha' })).programs.map(p => p.program)).toEqual(['alpha', 'alphabet']);
        const first = await view({ limit: 3 });
        expect(first.programs).toHaveLength(3);
        expect(first.next_cursor).toBe('3');
        expect((await view({ limit: 3, cursor: first.next_cursor })).programs.map(p => p.program)).toEqual(['alphabet']);
        expect(await readInventoryView(deps(), { state: 'everything' }, NOW)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    });

    it('shows an answer count only from five answers, and marks a row stale after ninety days', async () => {
        for (let i = 0; i < MIN_ANSWERS; i++) await countToolAnswers(deps(), answeredTools(['Claude', i === 0 ? 'Perplexity' : 'claude'])!, at(-100));
        const v = await view({}, { ...config, approvedClients: true, approvedClientList: ['claude'] });
        expect(v.programs.find(p => p.program === 'claude')).toMatchObject({ state: 'reported', answers: MIN_ANSWERS, approved: true, stale: true, sources: ['survey'] });
        const rare = v.programs.find(p => p.program === 'perplexity')!;
        expect(rare.answers).toBeUndefined();
        expect(rare.answers_fewer_than).toBe(MIN_ANSWERS);
        expect(rare.approved).toBe(false);
        expect(v.approved_clients).toMatchObject({ on: true, list: ['claude'] });
        expect((await view({ state: 'stale' })).matched).toBe(2);
    });
});

describe('the onboarding answers', () => {
    it('an answer is distinct programs, at most twenty, and "none" is an empty list', () => {
        expect(answeredTools(['Claude', 'claude', ' CLAUDE ', 'Cursor', '', 7])).toEqual([{ id: 'claude', name: 'Claude' }, { id: 'cursor', name: 'Cursor' }]);
        expect(answeredTools([])).toEqual([]);
        expect(answeredTools(undefined)).toBeUndefined();
        expect(answeredTools(Array.from({ length: 40 }, (_, i) => `tool ${i}`))).toHaveLength(20);
    });
    it('adds one to each named program and keeps nothing else', async () => {
        expect(await countToolAnswers(deps(), answeredTools(['Claude', 'Cursor'])!, NOW)).toBe(2);
        expect(await countToolAnswers(deps(), answeredTools(['Claude'])!, NOW)).toBe(1);
        const rows = (await readInventoryRecord(deps())).programs;
        expect(rows.map(r => [r.id, r.answers])).toEqual([['claude', 2], ['cursor', 1]]);
        expect(Object.keys(rows[0]).sort()).toEqual(['answers', 'first_seen', 'id', 'last_seen', 'name', 'sources', 'state']);
    });
});

describe('the daily upkeep', () => {
    const stored = (id: string, lastDays: number, over: Partial<ProgramRow> = {}): ProgramRow => ({
        id, name: id, first_seen: at(lastDays - 5).toISOString(), last_seen: at(lastDays).toISOString(), state: 'unfinished', sources: ['registration'], ...over,
    });
    it('removes a row a year after its last sighting and keeps one its agents still state', async () => {
        await updateInventory(deps(), (inv) => { inv.programs.push(stored('old-tool', -366), stored('kept-tool', -364), stored('old-but-used', -400)); return inv; });
        agents = [agent('a1', { mcpClient: 'old-but-used', mcpLastSeen: at(-3).toISOString(), lastSeen: at(-3).toISOString() })];
        const out = await runAiToolsInventorySweep(deps(), NOW);
        expect(out).toMatchObject({ rows: 2, removed: 1, changed: true });
        const rows = (await readInventoryRecord(deps())).programs;
        expect(rows.map(r => r.id).sort()).toEqual(['kept-tool', 'old-but-used']);
        expect(rows.find(r => r.id === 'old-but-used')).toMatchObject({ state: 'connected', last_seen: at(-3).toISOString(), sources: ['registration', 'agent'] });
        // A second run on the same day changes nothing and writes nothing.
        const before = await version();
        expect(await runAiToolsInventorySweep(deps(), NOW)).toMatchObject({ removed: 0, changed: false });
        expect(await version()).toBe(before);
    });
    it('keeps a refusal that came after the agents were last seen', () => {
        const rows = foldAgents([stored('cut-off', -1, { state: 'refused', refused_at: at(-1).toISOString() })],
            agentPrograms([agent('a1', { mcpClient: 'cut-off', mcpLastSeen: at(-2).toISOString(), lastSeen: at(-2).toISOString() })]));
        expect(rows[0].state).toBe('refused');
    });
});
