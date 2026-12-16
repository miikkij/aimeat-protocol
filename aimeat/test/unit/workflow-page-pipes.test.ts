/**
 * @file test/unit/workflow-page-pipes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure logic of the Workflows page's loops, branches, sub-workflows, spending and run log
 *   (public/views/profile/workflows/pipe-model.js): the graph as Mermaid source in the reader's words, the
 *   findings by step, the blocks of loops, which of the node's own questions a waiting question is, the tree
 *   cost, the run log's paging and the export's file name.
 * @version-history
 *   v1.0.1 -- 2026-12-16 -- Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L8).
 */
import { describe, it, expect } from 'vitest';

// @ts-expect-error a browser module under public/ with no declaration file
const m = await import('../../public/views/profile/workflows/pipe-model.js');

const words = {
    title: (id: string, depth: number) => (depth ? id : `T(${id})`),
    forEach: (max: number) => `each ${max}`,
    join: (mode: string, count?: number) => `join ${mode}${count ?? ''}`,
    runs: (wf: string, v: number | null) => `runs ${wf} ${v}`,
    loop: (l: { id: string }) => `loop ${l.id}`,
    child: (wf: string, v: number | null) => `${wf} v${v}`,
    notShown: () => 'hidden',
    problem: (code: string) => `bad ${code}`,
};

describe('graphMermaid', () => {
    const graph = {
        nodes: [
            { stepId: 'a', kind: 'ai', findings: [{ severity: 'warning', code: 'NO_TIMEOUT' }] },
            { stepId: 'b', kind: 'workflow', forEach: { max: 3 }, workflow: { id: 'art', version: 2 } },
            { stepId: 'c', kind: 'human-input', join: { mode: 'count', count: 2 }, findings: [{ severity: 'error', code: 'X' }] },
        ],
        edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'gone' }],
        loops: [{ id: 'r', kind: 'while', first: 'a', last: 'a', max: 2, block: ['a'] }],
        children: [
            { step: 'b', workflow: 'art', version: 2, graph: { nodes: [{ stepId: 'x', kind: 'ai' }], edges: [] } },
            { step: 'b', workflow: 'secret', version: 1, unreadable: true },
        ],
    };
    const out = m.graphMermaid(graph, words);

    it('draws each step in its shape with the reader\'s words, its marks and its loop', () => {
        expect(out.startsWith('flowchart TD')).toBe(true);
        expect(out).toContain('subgraph w0_L_0["loop r"]');
        expect(out).toContain('w0_0["! T(a)"]');
        expect(out).toContain('w0_1[["T(b)<br/>each 3<br/>runs art 2"]]');
        expect(out).toContain('w0_2(["✗ T(c)<br/>join count2"])');
    });
    it('draws edges between known steps only, and children as subgraphs or one box', () => {
        expect(out).toContain('w0_0 --> w0_1');
        expect(out).not.toContain('gone');
        expect(out).toContain('subgraph w0_C_0["art v2"]');
        expect(out).toContain('w0c0_0["x"]');
        expect(out).toContain('w0_C_1["secret v1: hidden"]');
        expect(out).toContain('w0_1 -.-> w0_C_1');
    });
    it('writes a quote and an angle bracket as entities, so a label cannot close its quotes', () => {
        const g = { nodes: [{ stepId: 'q"<x>', kind: 'ai' }], edges: [] };
        expect(m.graphMermaid(g, { ...words, title: (id: string) => id })).toContain('w0_0["q#quot;#lt;x#gt;"]');
    });
});

describe('findingsByStep', () => {
    it('groups by step, errors first, and puts sub-workflow and whole-workflow findings apart', () => {
        const r = m.findingsByStep({ findings: [
            { severity: 'info', code: 'U', step: 'a' },
            { severity: 'error', code: 'E', step: 'a' },
            { severity: 'warning', code: 'W', step: 'x', subflow: 'b/art@v2' },
            { severity: 'warning', code: 'L', loop: 'r' },
        ] });
        expect(r.byStep.a.map((f: { code: string }) => f.code)).toEqual(['E', 'U']);
        expect(r.general.map((f: { code: string }) => f.code)).toEqual(['W', 'L']);
        expect(r.counts).toEqual({ error: 1, warning: 2, info: 1 });
    });
    it('answers an empty grouping for no report', () => {
        expect(m.findingsByStep(null)).toEqual({ byStep: {}, general: [], counts: { error: 0, warning: 0, info: 0 } });
    });
});

describe('loopBlocks and loopOfStep', () => {
    const def = {
        steps: [{ id: 'a' }, { id: 'b', after: ['a'] }, { id: 'c', after: ['b'] }, { id: 'd', after: ['a'] }],
        loops: [{ id: 'outer', first: 'a', last: 'c' }, { id: 'inner', first: 'b', last: 'b' }],
    };
    it('holds the steps reachable from the first that reach the last, in definition order', () => {
        expect(m.loopBlocks(def)).toEqual({ outer: ['a', 'b', 'c'], inner: ['b'] });
    });
    it('names the innermost loop of a step, and none for a step outside every loop', () => {
        const blocks = m.loopBlocks(def);
        expect(m.loopOfStep(def, blocks, 'b').id).toBe('inner');
        expect(m.loopOfStep(def, blocks, 'c').id).toBe('outer');
        expect(m.loopOfStep(def, blocks, 'd')).toBeNull();
    });
});

describe('guardQuestion', () => {
    it('tells the spending limit, a round with nothing new and a loop\'s limit apart', () => {
        expect(m.guardQuestion({ cost: { capUsd: 1, spentUsd: 1 } })).toBe('cost');
        expect(m.guardQuestion({ loop: 'r', question: { options: [{ id: 'continue' }, { id: 'stop' }] } })).toBe('noProgress');
        expect(m.guardQuestion({ loop: 'r', question: { options: [{ id: 'accept' }, { id: 'stop' }] } })).toBe('limit');
        expect(m.guardQuestion({ question: { options: [{ id: 'continue' }] } })).toBeNull();
        expect(m.guardQuestion(null)).toBeNull();
    });
});

describe('treeCostOf and ownSpend', () => {
    it('reads a root run\'s ledger', () => {
        expect(m.treeCostOf({ steps: {}, treeLedger: { spentUsd: 0.04, heldUsd: 0.01, capUsd: 0.2 } })).toEqual({ spent: 0.04, held: 0.01, cap: 0.2, root: true, inTree: true });
    });
    it('adds the rest of the tree to a child run\'s own spend', () => {
        const run = { steps: { a: { costUsd: 0.004 }, b: { costUsd: 0.004 } }, signalCostUsd: 0.001, treeCost: { extraUsd: 0.02, capUsd: 0.2, heldElsewhereUsd: 0.004, at: '' } };
        expect(m.ownSpend(run)).toBe(0.009);
        expect(m.treeCostOf(run)).toEqual({ spent: 0.029, held: 0.004, cap: 0.2, root: false, inTree: true });
    });
    it('takes a plain run\'s cap with what the holder raised it by, and nothing for a run with no cap and no spend', () => {
        expect(m.treeCostOf({ steps: { a: { costUsd: 0.008 } }, defSnapshot: { maxCostUsd: 0.01 }, costGuard: { raisedUsd: 1 } })).toEqual({ spent: 0.008, held: 0, cap: 1.01, root: true, inTree: false });
        expect(m.treeCostOf({ steps: {}, defSnapshot: {} })).toBeNull();
    });
});

describe('logPages and exportName', () => {
    it('says where a page stands and the offsets before and after it', () => {
        expect(m.logPages({ offset: 50, limit: 50, total: 120, next_offset: 100 })).toEqual({ from: 51, to: 100, total: 120, prev: 0, next: 100 });
        expect(m.logPages({ offset: 0, limit: 50, total: 0, next_offset: null })).toEqual({ from: 0, to: 0, total: 0, prev: null, next: null });
        expect(m.logPages(null).total).toBe(0);
    });
    it('names the export with nothing a file system refuses', () => {
        expect(m.exportName('ws/a b', 'r:1')).toBe('ws-a-b-r-1-log.json');
    });
});
