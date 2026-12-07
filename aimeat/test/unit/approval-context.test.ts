/**
 * @file test/unit/approval-context.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The comparisons an approval's description is made of (services/organism/approval-context.ts):
 *   lines added and removed, the headings whose text changed or went (fenced code is not a heading),
 *   the record fields that changed whatever order their keys are in, the requester's note, and the
 *   target read from the arguments each kind of approval stores.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approval-context.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-07 — Initial (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 */
import { describe, it, expect } from 'vitest';
import { lineChange, sectionChange, fieldChange, cleanApprovalNote, approvalTargetOf, APPROVAL_NOTE_MAX } from '../../src/services/organism/approval-context.js';
import type { PendingApprovalRecord } from '../../src/storage/interface.js';

const approval = (action: string, args: Record<string, unknown>): PendingApprovalRecord => ({
    id: 'a1', organismId: 'o1', actor: 'helper#alice@n', action, arguments: args, risk: 'medium', approverRole: 'admin',
    status: 'pending', createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
});

describe('lineChange', () => {
    it('counts lines as sets, blank lines not counted', () => {
        expect(lineChange('a\nb\n\nc', 'a\nc\nd\ne')).toEqual({ added: 2, removed: 1 });
        expect(lineChange('', 'one\n\ntwo')).toEqual({ added: 2, removed: 0 });
        expect(lineChange('same\nsame', 'same')).toEqual({ added: 0, removed: 1 });
    });
});

describe('sectionChange', () => {
    it('names the headings whose text changed or is new, and the headings gone', () => {
        const before = '# T\n\nx\n\n## Keep\n\nk\n\n## Edit\n\nold\n\n## Drop\n\nd\n';
        const after = '# T\n\nx\n\n## Keep\n\nk\n\n## Edit\n\nnew\n\n## Add\n\na\n';
        expect(sectionChange(before, after)).toEqual({ changed: ['Edit', 'Add'], removed: ['Drop'] });
    });
    it('reads a heading inside fenced code as text', () => {
        const before = '## A\n\n```\n# not a heading\n```\n';
        const after = '## A\n\n```\n# not a heading, changed\n```\n';
        expect(sectionChange(before, after)).toEqual({ changed: ['A'], removed: [] });
    });
});

describe('fieldChange', () => {
    it('names changed, new and gone fields in alphabetical order, the node\'s own fields left out', () => {
        expect(fieldChange({ b: 1, a: { x: 1, y: 2 }, gone: 1, _v: 1 }, { a: { y: 2, x: 1 }, b: 2, added: true, _v: 2 }))
            .toEqual(['added', 'b', 'gone']);
    });
});

describe('cleanApprovalNote', () => {
    it('takes no note, text, and trims and drops control characters', () => {
        expect(cleanApprovalNote(undefined)).toEqual({ ok: true });
        expect(cleanApprovalNote('  Read the scope.\u0007 ')).toEqual({ ok: true, note: 'Read the scope.' });
        expect(cleanApprovalNote('one\ntwo')).toEqual({ ok: true, note: 'one\ntwo' });
    });
    it('refuses a note that is not text or is too long', () => {
        expect(cleanApprovalNote(42).ok).toBe(false);
        expect(cleanApprovalNote('x'.repeat(APPROVAL_NOTE_MAX + 1)).ok).toBe(false);
        expect(cleanApprovalNote('x'.repeat(APPROVAL_NOTE_MAX)).ok).toBe(true);
    });
});

describe('approvalTargetOf', () => {
    it('reads the publish review gate\'s arguments and the agent policy\'s target', () => {
        expect(approvalTargetOf(approval('publish', { namespace: 'shared.notes', instance: 'd1', ws: 'w1' }))).toEqual({ ws: 'w1', namespace: 'shared.notes', ids: ['d1'] });
        expect(approvalTargetOf(approval('agent-policy:publish', { ws: 'w1', target: { key: 'organism.o1.w.w1.shared.notes.d1' } }))).toEqual({ ws: 'w1', key: 'organism.o1.w.w1.shared.notes.d1' });
        expect(approvalTargetOf(approval('agent-policy:publish', { ws: 'w1', target: { namespace: 'shared.items', ids: ['r1', 'r2'] } }))).toEqual({ ws: 'w1', namespace: 'shared.items', ids: ['r1', 'r2'] });
    });
    it('has none for another action, an approval without a workspace, or one filed before the target was stored', () => {
        expect(approvalTargetOf(approval('agent-policy:delete', { ws: 'w1', target: { key: 'k' } }))).toBeNull();
        expect(approvalTargetOf(approval('publish', { namespace: 'shared.notes', instance: 'd1' }))).toBeNull();
        expect(approvalTargetOf(approval('agent-policy:publish', { ws: 'w1', summary: 'publish shared.notes.d1' }))).toBeNull();
    });
});
