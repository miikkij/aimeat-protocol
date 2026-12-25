/**
 * @file test/unit/rule-set.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Conditions a person builds (_core/rule-set.js): the operators of each type of field, what
 *   each of them finds, what an empty value and an unreadable rule do, and what is wrong with a set.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { cleaned, matches, operatorsFor, problemOf, UNKNOWN_FIELD } from '../../src/static/sdk-libs/_core/rule-set.js';

const NOW = new Date(2026, 11, 25, 9, 0, 0);
const one = (op: string, value: unknown, held: unknown) => matches({ join: 'and', rules: [{ field: 'f', op, value }] }, () => held, NOW);
const FIELDS = {
  name: { type: 'text' }, sum: { type: 'money' }, due: { type: 'date' }, state: { type: 'choice' },
  tags: { type: 'list' }, on: { type: 'yesno' }, photo: { type: 'picture' },
};

afterEach(() => { vi.restoreAllMocks(); });

describe('the operators of a type', () => {
  it('are those of the type, and none for one that cannot be asked about', () => {
    expect(operatorsFor('text')).toEqual(['contains', 'is', 'not', 'empty', 'filled']);
    expect(operatorsFor('money')).toEqual(operatorsFor('number'));
    expect(operatorsFor('datetime')).toEqual(['before', 'after', 'on', 'next', 'last', 'empty', 'filled']);
    expect(operatorsFor('person')).toEqual(['is', 'not', 'empty', 'filled']);
    expect(operatorsFor('list')).toEqual(['contains', 'empty', 'filled']);
    expect(operatorsFor('yesno')).toEqual(['is']);
    expect([operatorsFor('picture'), operatorsFor('constructor')]).toEqual([[], []]);
  });
  it('are given as a copy', () => {
    operatorsFor('text').pop();
    expect(operatorsFor('text')).toHaveLength(5);
  });
});

describe('what a rule finds', () => {
  it('text without capitals', () => {
    expect([one('contains', 'MILL', 'Old mill Oy'), one('is', 'mill oy', 'Mill Oy'), one('is', 'mill', 'Mill Oy'), one('not', 'mill oy', 'Mill Oy')]).toEqual([true, true, false, false]);
  });
  it('numbers with their limits', () => {
    expect([one('more', 5, 5), one('min', 5, 5), one('less', 5, 5), one('max', 5, 5), one('is', 5, 5), one('is', '5', 5), one('more', 0, 1)]).toEqual([false, true, false, true, true, true, true]);
    expect([one('is', 0, 0), one('empty', undefined, 0), one('more', 1, { minor: 500, currency: 'USD' })]).toEqual([true, false, false]);
  });
  it('one of several choices, by exact id', () => {
    expect([one('is', ['a', 'b'], 'b'), one('is', ['a'], 'A'), one('not', ['a', 'b'], 'c'), one('not', ['a', 'b'], 'a')]).toEqual([true, false, true, false]);
  });
  it('a member of a list, and yes or no', () => {
    expect([one('contains', 'red', ['Blue', 'Dark Red']), one('contains', 'red', ['Blue']), one('is', false, false), one('is', true, false)]).toEqual([true, false, true, false]);
  });
  it('days, with words counted from today', () => {
    expect([one('before', 'today', '2026-12-24'), one('before', 'today', '2026-12-25'), one('after', 'today+7', '2027-01-02'), one('after', 'today+7', '2027-01-01'), one('on', '2026-12-25', '2026-12-25'), one('on', 'today-1', '2026-12-24')])
      .toEqual([true, false, true, false, true, true]);
  });
  it('the next and the last days, today and the last one included', () => {
    expect(['2026-12-24', '2026-12-25', '2027-01-01', '2027-01-02'].map((d) => one('next', 7, d))).toEqual([false, true, true, false]);
    expect(['2026-12-17', '2026-12-18', '2026-12-25', '2026-12-26'].map((d) => one('last', 7, d))).toEqual([false, true, true, false]);
  });
  it('a moment by its day on this device', () => {
    expect([one('on', 'today', new Date(2026, 11, 25, 23, 30).toISOString()), one('before', 'today', new Date(2026, 11, 24, 0, 30).toISOString())]).toEqual([true, true]);
  });
  it('reads today from the clock when no moment is given', () => {
    const d = new Date();
    const text = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(matches({ join: 'and', rules: [{ field: 'f', op: 'on', value: 'today' }] }, () => text)).toBe(true);
  });
  it('an empty value meets only empty and not', () => {
    const met = (held: unknown) => ['contains', 'is', 'not', 'empty', 'filled', 'more', 'less', 'min', 'max', 'before', 'after', 'on', 'next', 'last'].filter((op) => one(op, op === 'before' || op === 'after' || op === 'on' ? 'today' : 3, held));
    for (const held of [undefined, null, '', []]) expect(met(held)).toEqual(['not', 'empty']);
  });
  it('nothing with a rule that has no value or a day that is none', () => {
    expect([one('contains', '', 'x'), one('not', undefined, 'x'), one('before', 'soon', '2026-12-24'), one('before', 'today', 'soon'), one('next', -1, '2026-12-25')]).toEqual([false, false, false, false, false]);
  });
});

describe('several rules', () => {
  const rec: Record<string, unknown> = { a: 1, b: 2 };
  const set = (join: string) => ({ join, rules: [{ field: 'a', op: 'is', value: 1 }, { field: 'b', op: 'is', value: 9 }] });
  it('all of them, or any of them', () => {
    expect([matches(set('and'), (f: string) => rec[f]), matches(set('or'), (f: string) => rec[f])]).toEqual([false, true]);
  });
  it('none match every record', () => {
    expect([matches({ join: 'or', rules: [] }, () => 1), matches(null, () => 1), matches({}, () => 1)]).toEqual([true, true, true]);
  });
  it('an unknown field or operator matches nothing and is said once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 3; i++) {
      expect(matches({ join: 'and', rules: [{ field: 'left', op: 'empty' }] }, () => UNKNOWN_FIELD)).toBe(false);
      expect(one('sounds-like', 'x', 'x')).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('what is wrong with a set', () => {
  const wrong = (field: string, op: string, value?: unknown) => problemOf({ join: 'and', rules: [{ field: 'name', op: 'filled' }, { field, op, value }] }, FIELDS);
  it('names the first rule and why', () => {
    expect(wrong('left', 'is', 1)).toEqual({ index: 1, message: 'unknownField' });
    expect(wrong('constructor', 'is', 1)).toEqual({ index: 1, message: 'unknownField' });
    expect(wrong('name', 'more', 1)).toEqual({ index: 1, message: 'unknownOp' });
    expect(wrong('photo', 'filled')).toEqual({ index: 1, message: 'unknownOp' });
    expect(wrong('name', 'is', '')).toEqual({ index: 1, message: 'value' });
    expect(wrong('state', 'is', [])).toEqual({ index: 1, message: 'value' });
    expect(wrong('name', 'is', ['a'])).toEqual({ index: 1, message: 'value' });
    expect(wrong('on', 'is')).toEqual({ index: 1, message: 'value' });
    expect(wrong('sum', 'more', 'lots')).toEqual({ index: 1, message: 'number' });
    expect(wrong('due', 'before', 'soon')).toEqual({ index: 1, message: 'date' });
    expect(wrong('due', 'next', 1.5)).toEqual({ index: 1, message: 'days' });
  });
  it('answers null for finished ones', () => {
    expect([wrong('name', 'empty'), wrong('on', 'is', false), wrong('state', 'is', ['a']), wrong('due', 'after', 'today-3'), wrong('due', 'next', 0), wrong('sum', 'is', 0)]).toEqual([null, null, null, null, null, null]);
    expect(problemOf(null, FIELDS)).toBeNull();
  });
  it('cleaned leaves out the unfinished and what is not a rule\'s own', () => {
    expect(cleaned({ join: 'or', rules: [null, { field: 'name', op: 'is' }, { field: 'left', op: 'is', value: 1 }, { field: 'name', op: 'empty', value: 'x', extra: 1 }, { field: 'sum', op: 'min', value: 2 }] }, FIELDS))
      .toEqual({ join: 'or', rules: [{ field: 'name', op: 'empty' }, { field: 'sum', op: 'min', value: 2 }] });
    expect(cleaned(null, FIELDS)).toEqual({ join: 'and', rules: [] });
    expect(cleaned({ rules: [{ field: 'n', op: 'filled' }] }, [{ name: 'n', type: 'number' }]).rules).toHaveLength(1);
  });
});
