/**
 * @file test/unit/compliance-tab-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance page's writes beside another writer (public/views/admin/compliance-tab.write.js):
 *   unsaved edits are put on the list the other writer stored, and one document item is written on the
 *   version that was read. Security review portion 52 (F-83690b617c, F-48c9ec2d49).
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-tab-write.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { isConflict, rebaseEdits, writeDocItem } from '../../public/views/admin/compliance-tab.write.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { answersOf, askedQuestions } from '../../public/views/admin/compliance-tab.gaps.js';
import { openQuestions } from '../../src/services/compliance-record/register.js';
import { COMPLIANCE_QUESTIONNAIRE_SEED as SET } from '../../src/data/compliance-questionnaire.js';

const e = (id: string, title = id) => ({ id, title });
const conflict = () => Object.assign(new Error('changed'), { code: 'VERSION_CONFLICT', status: 409 });

describe('unsaved edits on a register somebody else saved meanwhile', () => {
  it('keeps the other writer\'s change, addition and removal beside the person\'s own', () => {
    const base = [e('a'), e('b'), e('c'), e('d')];
    const mine = [e('a', 'mine'), e('b'), e('c'), e('new-mine')];
    const now = [e('a'), e('b', 'theirs'), e('d'), e('new-theirs')];
    expect(rebaseEdits(base, mine, now)).toEqual({ list: [e('a', 'mine'), e('b', 'theirs'), e('new-theirs'), e('new-mine')], both: [] });
    // The class the server derives on every read is no change of the entry.
    expect(rebaseEdits([{ ...e('a'), risk: { class: 'high' } }], [{ ...e('a', 'mine') }], [{ ...e('a'), risk: { class: 'minimal' } }]).both).toEqual([]);
  });

  it('names an entry both changed and keeps the person\'s version, and never drops one the other side changed', () => {
    expect(rebaseEdits([e('a')], [e('a', 'mine')], [e('a', 'theirs')])).toEqual({ list: [e('a', 'mine')], both: ['a'] });
    expect(rebaseEdits([e('a')], [], [e('a', 'theirs')])).toEqual({ list: [e('a', 'theirs')], both: ['a'] });
    expect(rebaseEdits([e('a')], [e('a', 'mine')], [])).toEqual({ list: [e('a', 'mine')], both: ['a'] });
  });
});

describe('one item of a compliance document', () => {
  it('is written on the version that was read, and again on the newer record when another writer was in between', async () => {
    let doc = { items: [e('x')], record_version: 1 };
    let raced = false;
    const get = async () => ({ data: structuredClone(doc) });
    const put = async (_: string, body: { items: Array<{ id: string; title: string }>; record_version: number }) => {
      if (!raced) { raced = true; doc = { items: [e('x'), e('theirs')], record_version: 2 }; }
      if (body.record_version !== doc.record_version) throw conflict();
      doc = { items: body.items, record_version: doc.record_version + 1 };
    };
    await writeDocItem('/doc', e('x', 'mine'), { get, put });
    expect(doc).toEqual({ items: [e('theirs'), e('x', 'mine')], record_version: 3 });
  });

  it('gives any other refusal to the page', async () => {
    const put = async () => { throw Object.assign(new Error('no'), { code: 'SCOPE_DENIED' }); };
    const err = await writeDocItem('/doc', e('x'), { get: async () => ({ data: { items: [] } }), put }).catch((x: unknown) => x);
    expect([isConflict(err), (err as { code: string }).code]).toEqual([false, 'SCOPE_DENIED']);
  });
});

describe('which answers the page counts', () => {
  it('counts an answer its question does not know as open, as the server does (F-95aec2a29d)', () => {
    const answers = { 'q-publishes-publicly': 'sometimes', 'q-annex3-area': 'none' };
    const { questions } = SET;
    const unanswered = openQuestions(SET, answers);
    expect(unanswered).toContain('q-publishes-publicly');
    expect(answersOf({ answers, risk: { unanswered } }, questions).unanswered).toBe(unanswered.length);
    expect([...askedQuestions(questions, { 'q-annex3-area': 'bogus' }).values()]).toContain('waiting');
  });
});
