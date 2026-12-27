/**
 * @file test/unit/approval-context.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The comparisons an approval's description is made of (services/organism/operations/approval-context.ts):
 *   lines added and removed, the headings whose text changed or went (fenced code is not a heading),
 *   the record fields that changed whatever order their keys are in, the requester's note, and the
 *   target read from the arguments each kind of approval stores, and the target a delete stores
 *   (services/team-record/action-gate.ts deleteTargetOf).
 * @usage cd aimeat && pnpm exec vitest run test/unit/approval-context.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-07 — A delete's target, stored and read (wish-poistopyynt-kertoo-mit-poistetaan).
 *     The "another action has none" case names a send instead of a delete, which now has a target.
 *   v1.0.0 — 2026-12-07 — Initial (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 */
import { describe, it, expect } from 'vitest';
import { lineChange, sectionChange, fieldChange, cleanApprovalNote, approvalTargetOf, APPROVAL_NOTE_MAX } from '../../src/services/organism/operations/approval-context.js';
import { deleteTargetOf } from '../../src/services/team-record/action-gate.js';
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
    it('reads a delete\'s target: one key, several keys with their count, or the whole workspace; the team\'s too', () => {
        expect(approvalTargetOf(approval('agent-policy:delete', { ws: 'w1', target: { key: 'organism.o1.w.w1.shared.notes.d1' } }))).toEqual({ ws: 'w1', key: 'organism.o1.w.w1.shared.notes.d1' });
        expect(approvalTargetOf(approval('team:delete', { ws: 'w1', target: { keys: ['k1', 'k2'], count: 7 } }))).toEqual({ ws: 'w1', keys: ['k1', 'k2'], count: 7 });
        expect(approvalTargetOf(approval('agent-policy:delete', { ws: 'w1', target: { keys: ['k1', 'k2'] } }))).toEqual({ ws: 'w1', keys: ['k1', 'k2'], count: 2 });
        expect(approvalTargetOf(approval('agent-policy:delete', { ws: 'w1', target: { workspace: true } }))).toEqual({ ws: 'w1', workspace: true });
        expect(approvalTargetOf(approval('team:delete', { summary: 'delete 3 keys' }))).toBeNull();
    });
    it('has none for another action, an approval without a workspace, or one filed before the target was stored', () => {
        expect(approvalTargetOf(approval('agent-policy:send', { ws: 'w1', target: { key: 'k' } }))).toBeNull();
        expect(approvalTargetOf(approval('publish', { namespace: 'shared.notes', instance: 'd1' }))).toBeNull();
        expect(approvalTargetOf(approval('agent-policy:publish', { ws: 'w1', summary: 'publish shared.notes.d1' }))).toBeNull();
    });
});

describe('deleteTargetOf', () => {
    const root = 'organism.o1.w.w1.';
    it('names the whole workspace, one item, or the items with their count', () => {
        expect(deleteTargetOf('o1', 'w1', [`${root}*`])).toEqual({ workspace: true });
        expect(deleteTargetOf('o1', 'w1', [`${root}shared.notes.d1`])).toEqual({ key: `${root}shared.notes.d1` });
        const many = Array.from({ length: 60 }, (_, i) => `${root}shared.notes.d${i}`);
        const t = deleteTargetOf('o1', 'w1', many) as { keys: string[]; count: number };
        expect(t.count).toBe(60);
        expect(t.keys).toHaveLength(50);
    });
    it('names nothing outside a workspace, in its meta namespace, or for another pattern', () => {
        expect(deleteTargetOf('o1', null, ['organism.o1.*'])).toBeUndefined();
        expect(deleteTargetOf('o1', 'w1', [`${root}meta.manifest`])).toBeUndefined();
        expect(deleteTargetOf('o1', 'w1', [`${root}shared.notes.*`])).toBeUndefined();
        expect(deleteTargetOf('o1', 'w1', ['organism.o1.w.w2.shared.notes.d1'])).toBeUndefined();
        expect(deleteTargetOf('o1', 'w1', [])).toBeUndefined();
    });
});
