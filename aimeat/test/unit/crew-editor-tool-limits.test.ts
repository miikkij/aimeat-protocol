/**
 * @file crew-editor-tool-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Crew tab editor's tool limits (public/views/profile/agents/crew-editor.js): where a
 *   validator line about a part of a field goes, which tools a limit is offered for, and what typing
 *   in a field makes of `tool_limits`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/crew-editor-tool-limits.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-22 -- Initial (wish-ty-kalun-k-ytt-raja-tool-limits-solmun-puoli).
 */
import { describe, it, expect } from 'vitest';
import { sameJson } from '../helpers/same-json.js';
// @ts-expect-error a browser module without types
import { anchorErrors, limitableTools, RunSection, withToolLimit } from '../../public/views/profile/agents/crew-editor.js';
// @ts-expect-error a browser module without types
import { messageOf } from '../../public/components/Field.js';

/** Every element under `node`, with the editor's own ToolLimitFields drawn: neither uses a hook. */
function drawn(node: any): any[] {
    if (Array.isArray(node)) return node.flatMap(drawn);
    if (!node || typeof node !== 'object') return [];
    const inner = node.type?.name === 'ToolLimitFields' ? drawn(node.type(node.props)) : [];
    return [node, ...inner, ...drawn(node.props?.children)];
}

describe('the validator\'s lines', () => {
    it('about the tool limits go to their field, whatever the tool id holds', () => {
        const lines = [
            'tool_limits: no agent has the tool \'x\' (tools in use: web)',
            'tool_limits.web: must be a whole number above 0',
            'tool_limits.mcp:orders: must be a whole number above 0',
        ];
        const e = anchorErrors(lines);
        expect(e.toolLimits).toEqual(lines);
        expect(e.general).toEqual([]);
    });

    it('about a part of the run limit go to the Run part, and the others stay where they were', () => {
        const e = anchorErrors(['run_budget.tokens: must be a whole number above 0', 'agents[0] (writer): unknown tool \'x\'', 'tasks[1]: no agent', 'something else']);
        expect(e.run).toHaveLength(1);
        expect(e.agents.get(0)).toHaveLength(1);
        expect(e.tasks.get(1)).toHaveLength(1);
        expect(e.general).toEqual(['something else']);
    });
});

describe('the tools a limit is offered for', () => {
    it('are the ones the definition\'s agents have, each once', () => {
        const doc = { agents: [{ tools: ['web', 'mcp:orders'] }, { tools: ['web'] }, {}] };
        expect(limitableTools(doc)).toEqual([{ id: 'web', gone: false }, { id: 'mcp:orders', gone: false }]);
        expect(limitableTools({})).toEqual([]);
    });

    it('and a limited tool no agent has any more, so its limit can be removed', () => {
        expect(limitableTools({ agents: [{ tools: ['web'] }], tool_limits: { old: 2 } })).toEqual([{ id: 'web', gone: false }, { id: 'old', gone: true }]);
    });
});

describe('typing in a field', () => {
    const doc = { tool_limits: { web: 5, 'mcp:orders': 3 } };
    it('sets a whole number and keeps the order', () => {
        const next = withToolLimit(doc, 'web', '7');
        expect(next).toEqual({ web: 7, 'mcp:orders': 3 });
        expect(Object.keys(next)).toEqual(['web', 'mcp:orders']);
        expect(withToolLimit({}, 'web', '4.9')).toEqual({ web: 4 });
    });
    it('removes the limit when it is emptied, and the field with the last one', () => {
        expect(withToolLimit(doc, 'web', '')).toEqual({ 'mcp:orders': 3 });
        expect(withToolLimit({ tool_limits: { web: 5 } }, 'web', '')).toBeUndefined();
        expect(withToolLimit({ tool_limits: { web: 5 } }, 'web', '0')).toBeUndefined();
    });
});

describe('the Run part', () => {
    const doc = { agents: [{ tools: ['web', 'mcp:orders'] }], tool_limits: { web: 0, old: 2 } };
    const lines = ['tool_limits.web: must be a whole number above 0', 'tool_limits: no agent has the tool \'old\''];
    const section = (toolLimitsOffered: boolean) => drawn(RunSection({ doc, onChange: () => {}, errors: anchorErrors(lines), toolLimitsOffered }));

    it('says a line about one tool under that tool\'s field, and the others above the fields', () => {
        const els = section(true);
        const field = (id: string) => els.find(e => e.props?.id === `crew-tool-limit-${id}`);
        expect(messageOf(field('web').props.message, field('web').props.error)).toEqual({ text: lines[0], error: true });
        expect(messageOf(field('mcp:orders').props.message, field('mcp:orders').props.error)).toBeNull();
        expect(els.some(e => sameJson(e.props?.lines, [lines[1]]))).toBe(true);
        expect(field('old').props.hint).toBeTruthy();
    });

    it('has no tool limit field for a runtime that never declared it, and still says the lines', () => {
        const els = section(false);
        expect(els.some(e => String(e.props?.id).startsWith('crew-tool-limit-'))).toBe(false);
        expect(els.some(e => lines.every(l => e.props?.lines?.includes(l)))).toBe(true);
    });
});
