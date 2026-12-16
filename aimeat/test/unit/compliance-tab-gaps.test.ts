/**
 * @file compliance-tab-gaps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The arithmetic behind the admin Compliance page, held to the numbers the page
 *   prints: the gaps grouped by kind with their evidence, who answered what (a missing source is
 *   the operator's), the class counts in the strip's order, the register's reading order and its
 *   filter, and what a question's answers imply as chips. The report's own gap computation is
 *   compliance-gaps.test.ts; this is the page's fold over what that computation serves.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-tab-gaps.test.ts
 * @version-history
 *   v1.5.0 — 2026-12-16 — openItems: the verdict's number counts one app once.
 *   v1.4.0 — 2026-12-10 — The group carries `frias` (by design: the fundamental rights gaps of
 *     high-risk uses), and a test of their grouping.
 *   v1.3.0 — 2026-10-28 — The counts carry `maker` (setup, by design), and an answer the app's maker
 *     gave is counted as the maker's.
 *   v1.2.0 — 2026-10-28 — The sixth kind, app-uses-ai-not-in-register; a proposed answer is counted
 *     as proposed, never as the operator's.
 *   v1.1.0 — 2026-10-03 — The fifth kind, font-licence-unknown (the font manager).
 *   v1.0.0 — 2026-09-05 — Initial (the Compliance page in the poster face).
 */
import { describe, it, expect } from 'vitest';
import {
  groupGaps, openItems, answersOf, answerStats, classCounts, orderUsecases, filterUsecases, impliesSummary, modelsShort,
} from '../../public/views/admin/compliance-tab.gaps.js';

const GAPS = [
  { kind: 'undocumented-ai-activity', detail: 'used, named nowhere', evidence: { model: 'z-ai/glm-5.3-flash' } },
  { kind: 'undocumented-ai-activity', detail: 'used, named nowhere', evidence: { model: 'grok-4.3' } },
  { kind: 'app-declares-generation-with-gap', detail: 'turbo.html', evidence: { app: 'turbo.html', gap: 'no-disclosure', in_register: true } },
  { kind: 'app-declares-generation-with-gap', detail: 'freepartylights.html', evidence: { app: 'freepartylights.html', gap: 'no-disclosure', in_register: false } },
  { kind: 'unclassified-usecase', detail: 'datapkg-analyst', evidence: { usecase_id: 'uc-datapkg-analyst', unanswered: ['q-publishes-public-interest'] } },
  { kind: 'unlabelled-public-content', detail: '3 items', evidence: { count: 3 } },
  { kind: 'something-newer', detail: 'a kind this page has no row for' },
];

const QS = [
  { id: 'q1', type: 'boolean', implies: { true: 'prohibited' } },
  { id: 'q2', type: 'boolean', implies: { true: 'limited' } },
  { id: 'q3', type: 'boolean', implies: {} },
];

const UC = [
  { id: 'a', title: 'news-writer', purpose: 'articles', models: ['deepseek/deepseek-v4-pro', 'free', 'grok-4.3'], apps: [], risk: { class: 'limited' },
    answers: { q1: false, q2: true, q3: false }, answerSources: { q1: 'ai', q2: 'evidence' } },
  { id: 'b', title: 'datapkg-analyst', purpose: 'notes', models: ['gpt-oss-120b'], apps: ['pkg.html'], risk: { class: 'unclassified' },
    answers: { q1: false }, answerSources: { q1: 'ai' } },
  { id: 'c', title: 'icon-painter', purpose: 'icons', models: ['bytedance-seed/seedream-4.5'], risk: { class: 'minimal' },
    answers: { q1: false, q2: false, q3: true } },
  { id: 'd', title: 'postman', models: [], risk: { class: 'limited' }, answers: { q1: false, q2: true, q3: '' }, answerSources: { q1: 'human', q2: 'human' } },
];

describe('groupGaps', () => {
  it('groups the node\'s one-gap-per-thing list by kind and keeps the evidence', () => {
    const g = groupGaps(GAPS);
    expect(g.total).toBe(7);
    expect(g.models).toEqual(['grok-4.3', 'z-ai/glm-5.3-flash']);
    expect(g.apps).toEqual([{ app: 'freepartylights.html', inRegister: false }, { app: 'turbo.html', inRegister: true }]);
    expect(g.usecases).toEqual([{ id: 'uc-datapkg-analyst', unanswered: ['q-publishes-public-interest'] }]);
    expect(g.unlabelled).toBe(3);
    expect(g.other).toHaveLength(1);
  });
  it('is empty and total 0 without gaps', () => {
    expect(groupGaps(undefined)).toEqual({ total: 0, models: [], aiApps: [], apps: [], usecases: [], frias: [], unlabelled: 0, fonts: [], other: [] });
  });
  it('groups the fundamental rights gaps of high-risk uses by use, with the title', () => {
    const g = groupGaps([
      { kind: 'fria-unanswered', evidence: { usecase_id: 'uc-hire', title: 'CV screening' } },
      { kind: 'fria-authority-not-notified', evidence: { usecase_id: 'uc-credit', title: 'Credit scoring', dpia: 'fria-credit' } },
    ]);
    expect(g.total).toBe(2);
    expect(g.other).toEqual([]);
    expect(g.frias).toEqual([
      { kind: 'fria-unanswered', id: 'uc-hire', title: 'CV screening' },
      { kind: 'fria-authority-not-notified', id: 'uc-credit', title: 'Credit scoring' },
    ]);
  });
  it('groups the apps that use AI and no entry names, the high-risk candidates first', () => {
    const g = groupGaps([
      { kind: 'app-uses-ai-not-in-register', evidence: { app: 'anna/tender-watch.html', annex3: null } },
      { kind: 'app-uses-ai-not-in-register', evidence: { app: 'tessa/taskgrid.html', annex3: 'employment', annex3_reason: 'the map reads as employment data' } },
    ]);
    expect(g.aiApps).toEqual([
      { app: 'tessa/taskgrid.html', annex3: 'employment', reason: 'the map reads as employment data' },
      { app: 'anna/tender-watch.html', annex3: null, reason: null },
    ]);
    expect(g.other).toHaveLength(0);
  });
  it('groups the faces added without licence data by family', () => {
    const g = groupGaps([
      { kind: 'font-licence-unknown', evidence: { family: 'Space Mono' } },
      { kind: 'font-licence-unknown', evidence: { family: 'Harbour Display' } },
    ]);
    expect(g.total).toBe(2);
    expect(g.fonts).toEqual(['Harbour Display', 'Space Mono']);
    expect(g.other).toHaveLength(0);
  });
});

describe('answersOf and answerStats', () => {
  it('counts an answer with no recorded source as the operator\'s', () => {
    expect(answersOf(UC[2], QS)).toEqual({ total: 3, answered: 3, unanswered: 0, ai: 0, human: 3, evidence: 0, proposed: 0, maker: 0 });
  });
  it('treats an empty string as unanswered', () => {
    expect(answersOf(UC[3], QS)).toEqual({ total: 3, answered: 2, unanswered: 1, ai: 0, human: 2, evidence: 0, proposed: 0, maker: 0 });
  });
  it('sums across the register', () => {
    expect(answerStats(UC, QS)).toEqual({ entries: 4, questions: 3, answered: 9, unanswered: 3, ai: 2, human: 6, evidence: 1, proposed: 0, maker: 0 });
  });
  it('never counts a proposed answer as the operator\'s', () => {
    // A proposal the node's rule read from a data map, saved unchanged, is still nobody's decision.
    const u = { id: 'e', answers: { q1: 'employment', q2: true }, answerSources: { q1: 'proposed', q2: 'human' } };
    expect(answersOf(u, QS)).toEqual({ total: 3, answered: 2, unanswered: 1, ai: 0, human: 1, evidence: 0, proposed: 1, maker: 0 });
  });
  it('counts an answer the app\'s maker gave as the maker\'s, never as the operator\'s', () => {
    const u = { id: 'm', answers: { q1: 'none', q2: false }, answerSources: { q1: 'maker', q2: 'human' } };
    expect(answersOf(u, QS)).toEqual({ total: 3, answered: 2, unanswered: 1, ai: 0, human: 1, evidence: 0, proposed: 0, maker: 1 });
  });
});

describe('classCounts', () => {
  it('orders by count, then worst class first on a tie', () => {
    expect(classCounts(UC)).toEqual([{ cls: 'limited', n: 2 }, { cls: 'unclassified', n: 1 }, { cls: 'minimal', n: 1 }]);
  });
  it('reads a missing risk as unclassified', () => {
    expect(classCounts([{ id: 'x' }])).toEqual([{ cls: 'unclassified', n: 1 }]);
  });
});

describe('orderUsecases and filterUsecases', () => {
  it('puts the unfinished entries first and keeps the stored order otherwise', () => {
    expect(orderUsecases(UC).map(u => u.id)).toEqual(['b', 'a', 'c', 'd']);
  });
  it('filters by class and by a substring of a name, a model or an app', () => {
    expect(filterUsecases(UC, 'limited', '').map(u => u.id)).toEqual(['a', 'd']);
    expect(filterUsecases(UC, 'all', 'GROK').map(u => u.id)).toEqual(['a']);
    expect(filterUsecases(UC, 'all', 'pkg.html').map(u => u.id)).toEqual(['b']);
    expect(filterUsecases(UC, 'minimal', 'news')).toEqual([]);
  });
});

describe('impliesSummary and modelsShort', () => {
  it('reads a boolean question\'s implication as yes or no', () => {
    expect(impliesSummary({ type: 'boolean', implies: { true: 'high' } })).toEqual([{ answer: 'yes', cls: 'high' }]);
    expect(impliesSummary({ type: 'boolean', implies: {} })).toEqual([]);
  });
  it('folds a choice question\'s options into one chip per class', () => {
    expect(impliesSummary({ type: 'choice', implies: { education: 'high', migration: 'high' } })).toEqual([{ answer: 'choice', cls: 'high' }]);
  });
  it('shows two models and counts the rest', () => {
    expect(modelsShort(['a', 'b', 'c', 'd'])).toBe('a, b +2');
    expect(modelsShort(['a'])).toBe('a');
    expect(modelsShort([])).toBe('');
  });
});

describe('openItems: the verdict counts one app once', () => {
  // One app (alice/shop) is named by an AI-use gap, two records gaps and a draft: one item, where the
  // page counted four until 2026-12-16 (by design: an app is the thing a person fixes).
  const AI = [
    { kind: 'app-uses-ai-not-in-register', evidence: { app: 'alice/shop.html' } },
    { kind: 'undocumented-ai-activity', evidence: { model: 'm/one' } },
    { kind: 'unlabelled-public-content', evidence: { count: 360 } },
  ];
  const RECORDS = [
    { kind: 'app-personal-data-without-register', evidence: { scope: 'app', owner: 'alice', app: 'shop.html' } },
    { kind: 'app-register-without-privacy-notice', evidence: { scope: 'app', owner: 'alice', app: 'shop.html' } },
    { kind: 'app-personal-data-unstated', evidence: { scope: 'app', owner: 'bob', app: 'notes.html' } },
    { kind: 'processor-without-dpa', evidence: { scope: 'node', processor: 'p1' } },
  ];
  it('counts an app named by several gaps and a draft once, and everything else once each', () => {
    const drafts = { total: 3, node: 1, organism: 0, app: 2, app_refs: ['alice/shop.html', 'carol/cal.html'] };
    // apps: alice/shop, bob/notes, carol/cal = 3; others: model, unlabelled, processor, node draft = 4; aml 2.
    expect(openItems(AI, RECORDS, drafts, 2)).toEqual({ total: 9, apps: 3 });
  });
  it('names an app the same with or without .html', () => {
    const drafts = { total: 1, app: 1, app_refs: ['alice/shop'] };
    expect(openItems(AI, RECORDS, drafts, 0).apps).toBe(2);
  });
  it('counts every draft when the server sends no app_refs, as before', () => {
    expect(openItems([], [], { total: 5, app: 4 }, 0)).toEqual({ total: 5, apps: 0 });
    expect(openItems(undefined, undefined, undefined, 0)).toEqual({ total: 0, apps: 0 });
  });
});
