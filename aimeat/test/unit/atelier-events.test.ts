/**
 * @file test/unit/atelier-events.test.ts
 * @description The week and the month of events (atelier/events-*.js): which dates a repeating record is drawn on, in
 *   which zone, what an event that cannot be read becomes, where a moved event is written, and what the page is given.
 *   The dates themselves are AIMEAT.calendar's and have their own tests; here they are read through the parts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-events.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: any;
let doc: any;
let lib: any;
let read: any;
let grid: any;
let bound: any;
let i18n: any;

const HELSINKI = 'Europe/Helsinki';
const WEEK = { zone: HELSINKI, first: '2027-03-22', last: '2027-03-28' };

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  doc = restore.document;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  lib = (await import('../../src/static/sdk-libs/calendar/core.js')).calendar;
  const w = globalThis as any;
  (w.window.AIMEAT ??= {}).calendar = lib;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  read = await import('../../src/static/sdk-libs/atelier/events-read.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  grid = await import('../../src/static/sdk-libs/atelier/events-grid.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  bound = await import('../../src/static/sdk-libs/atelier/bound.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ i18n } = await import('../../src/static/sdk-libs/atelier/i18n.js'));
  i18n.setLang('en');
  // The bound parts import the whole kit, which takes a while on a busy machine.
}, 90_000);
afterEach(() => { doc.body.innerHTML = ''; });
afterAll(() => restore());

/** The occurrences of plain events in the week of the clock change. */
const seen = (events: any[], opts: any = WEEK, more: any = {}) => read.occurrencesOf(lib, read.kindsOf({ events, ...more }), opts);

describe('which days an event is drawn on', () => {
  it('draws a repeat on its days, without the left-out one, with the changed one at its new time', () => {
    const { items } = seen([{
      id: 'run', title: 'Run', start: '2026-08-03T07:00', end: '2026-08-03T07:30', rrule: 'FREQ=DAILY', exdates: ['2027-03-23T07:00'],
      overrides: { '2027-03-24T07:00': { start: '2027-03-24T18:00', end: '2027-03-24T19:00', title: 'Late run' }, '2027-03-25T07:00': { cancelled: true } },
    }]);
    expect(items.map((o: any) => o.from)).toEqual(['2027-03-22T07:00', '2027-03-24T18:00', '2027-03-26T07:00', '2027-03-27T07:00', '2027-03-28T07:00']);
    expect(items[1]).toMatchObject({ title: 'Late run', changed: true, repeats: true, recurrenceId: '2027-03-24T07:00:00' });
    expect(items[0].changed).toBe(false);
  });

  it('keeps the clock time of the event over the clock change, and reads it in another zone', () => {
    const daily = [{ id: 'a', title: 'A', start: '2027-03-01T09:00', end: '2027-03-01T10:00', rrule: 'FREQ=DAILY', timeZone: HELSINKI }];
    const home = seen(daily).items.map((o: any) => o.from.slice(11));
    expect(new Set(home)).toEqual(new Set(['09:00']));
    // Finland moves its clocks on the 28th: 09:00 is 07:00 UTC before and 06:00 UTC after.
    const away = seen(daily, { ...WEEK, zone: 'UTC' }).items.map((o: any) => o.from.slice(11));
    expect(away).toEqual(['07:00', '07:00', '07:00', '07:00', '07:00', '07:00', '06:00']);
  });

  it('ends a whole day on the day before its end, and a model field of type date on the end itself', () => {
    const rec = { id: 't', title: 'Trip', start: '2027-03-23', end: '2027-03-26', allDay: true };
    expect(seen([rec]).items[0]).toMatchObject({ firstDay: '2027-03-23', lastDay: '2027-03-25', localEnd: '2027-03-26' });
    expect(seen([rec], WEEK, { endIs: 'last' }).items[0]).toMatchObject({ lastDay: '2027-03-26' });
    const col = collection([rec], { start: { type: 'date' }, end: { type: 'date' } });
    expect(read.occurrencesOf(lib, read.kindsOf({ from: col }), WEEK).items[0].lastDay).toBe('2027-03-26');
  });

  it('draws a whole day on its own day in every zone', () => {
    const rec = [{ id: 'd', title: 'D', start: '2027-03-24', timeZone: 'Pacific/Auckland' }];
    for (const zone of ['Pacific/Honolulu', HELSINKI, 'Pacific/Kiritimati']) expect(seen(rec, { ...WEEK, zone }).items.map((o: any) => [o.firstDay, o.lastDay])).toEqual([['2027-03-24', '2027-03-24']]);
  });

  it('draws an event at a time that the clock change skips, after the gap', () => {
    const { items, problems } = seen([{ id: 'g', title: 'Gap', start: '2027-03-28T03:30', end: '2027-03-28T03:45' }]);
    expect(problems).toEqual([]);
    expect(items[0].from).toBe('2027-03-28T04:30');
  });

  it('names what it cannot read and draws the rest', () => {
    const { items, problems } = seen([
      { id: 'ok', title: 'Fine', start: '2027-03-24T09:00', end: '2027-03-24T10:00' },
      { id: 'a', title: 'Words', start: 'tomorrow' }, { id: 'b', title: 'Backwards', start: '2027-03-24T10:00', end: '2027-03-24T09:00' },
      { id: 'c', title: 'Nowhere', start: '2027-03-24T10:00', timeZone: 'Mars/Base' }, { id: 'd', title: 'Rule', start: '2027-03-01T10:00', rrule: 'FREQ=SOMETIMES' },
    ]);
    expect(items.map((o: any) => o.record.id)).toEqual(['ok']);
    expect(problems.map((p: any) => [p.record.id, p.why])).toEqual([['a', 'time'], ['b', 'end'], ['c', 'zone'], ['d', 'rule']]);
  });
});

describe('where a moved event is written', () => {
  const at = (occ: any, next: any, how = 'move', zone = HELSINKI) => read.movedTo(lib, occ, next, how, zone);

  it('writes clock times back as clock times and moments as moments', () => {
    const wall = seen([{ id: 'a', title: 'A', start: '2027-03-24T09:00', end: '2027-03-24T10:00' }]).items[0];
    expect(at(wall, { from: '2027-03-25T11:15', to: '2027-03-25T12:15' }).values).toEqual({ start: '2027-03-25T11:15', end: '2027-03-25T12:15' });
    const moment = seen([{ id: 'a', title: 'A', start: '2027-03-24T07:00:00.000Z', end: '2027-03-24T08:00:00.000Z' }]).items[0];
    expect(at(moment, { from: '2027-03-25T11:00', to: '2027-03-25T12:00' }).values).toEqual({ start: '2027-03-25T09:00:00.000Z', end: '2027-03-25T10:00:00.000Z' });
  });

  it('writes the time of the event\'s own zone when it was moved in another', () => {
    const occ = seen([{ id: 'a', title: 'A', start: '2027-03-24T09:00', end: '2027-03-24T10:00', timeZone: 'America/New_York' }]).items[0];
    expect(occ.from).toBe('2027-03-24T15:00');
    expect(at(occ, { from: '2027-03-25T16:00', to: '2027-03-25T17:00' }).values).toEqual({ start: '2027-03-25T10:00', end: '2027-03-25T11:00' });
  });

  it('changes one occurrence of a repeat and keeps the other changes', () => {
    const rec = { id: 'w', title: 'W', start: '2027-03-01T09:00', end: '2027-03-01T10:00', rrule: 'FREQ=DAILY', overrides: { '2027-03-23T09:00': { title: 'Other' }, '2027-03-24T09:00': { title: 'This' } } };
    const occ = seen([rec]).items.find((o: any) => o.from.startsWith('2027-03-24'));
    expect(at(occ, { from: '2027-03-24T13:00', to: '2027-03-24T14:00' }).values).toEqual({ overrides: {
      '2027-03-23T09:00': { title: 'Other' }, '2027-03-24T09:00': { title: 'This', start: '2027-03-24T13:00:00', end: '2027-03-24T14:00:00' },
    } });
  });

  it('writes no end that the record never had, until its end is stretched', () => {
    const occ = seen([{ id: 'p', title: 'P', start: '2027-03-24T09:00' }]).items[0];
    expect(at(occ, { from: '2027-03-24T10:00', to: '2027-03-24T10:00' }).values).toEqual({ start: '2027-03-24T10:00' });
    expect(at(occ, { from: occ.from, to: '2027-03-24T09:45' }, 'resize').values).toEqual({ start: '2027-03-24T09:00', end: '2027-03-24T09:45' });
  });

  it('writes whole days with the end the record uses', () => {
    const rec = { id: 't', title: 'T', start: '2027-03-23', end: '2027-03-25', allDay: true };
    const next = { firstDay: '2027-03-25', lastDay: '2027-03-26' };
    expect(at(seen([rec]).items[0], next).values).toEqual({ start: '2027-03-25', end: '2027-03-27' });
    expect(at(seen([rec], WEEK, { endIs: 'last' }).items[0], next).values).toEqual({ start: '2027-03-25', end: '2027-03-26' });
  });

  it('refuses a time that the clock change skips', () => {
    const occ = seen([{ id: 'a', title: 'A', start: '2027-03-27T03:30', end: '2027-03-27T04:00' }]).items[0];
    let why = '';
    try { at(occ, { from: '2027-03-28T03:30', to: '2027-03-28T04:00' }); } catch (e: any) { why = e.why; }
    expect(why).toBe('gap');
  });
});

describe('the places in the drawing', () => {
  it('cuts an event over midnight in two and leaves none on a day it only touches', () => {
    const night = { day: 3, from: 22 * 60, len: 8 * 60 };
    expect(grid.pieceOn(night, 3)).toEqual({ from: 1320, to: 1440, before: false, after: true });
    expect(grid.pieceOn(night, 4)).toEqual({ from: 0, to: 360, before: true, after: false });
    expect(grid.pieceOn({ day: 3, from: 1380, len: 60 }, 4)).toBeNull();
  });
  it('gives bars that share a day a row each and takes a free row again', () => {
    expect(grid.barRows([{ first: 0, last: 2 }, { first: 1, last: 3 }, { first: 3, last: 4 }])).toEqual([0, 1, 0]);
  });
});

/** The part of the data model the drawings read. */
function collection(rows: any[], fields: any = {}) {
  const heard = new Set<() => void>();
  const col: any = {
    name: 'event', label: 'Event', title: 'title', state: 'ready', conditions: [], fields: { title: { type: 'text' }, start: { type: 'text' }, end: { type: 'text' }, ...fields },
    items: () => rows, get: (id: string) => rows.find((r) => r.id === id), text: (r: any, n: string) => String(r[n] ?? ''), load() {},
    on: (fn: () => void) => { heard.add(fn); return () => heard.delete(fn); }, changed: () => heard.forEach((f) => f()),
  };
  return col;
}

const ALL = (root: any, cls: string): any[] => { const out: any[] = []; const walk = (n: any) => { if (n.classList?.contains(cls)) out.push(n); (n.children || []).forEach(walk); }; walk(root); return out; };

describe('schedule and calendar on the page', () => {
  const kinds = (col: any, more: any = {}) => [{ from: col, label: 'Own', ...more }, { events: [{ id: 'o', title: 'Outside', start: '2027-03-23T09:00', end: '2027-03-23T10:00' }], tone: 'quiet', label: 'Outside', tag: 'elsewhere' }];

  it('draws several kinds in one week and gives a press the record and its occurrence', () => {
    const picked = vi.fn();
    const col = collection([{ id: 'a', title: 'Alpha', start: '2027-03-22T09:00', end: '2027-03-22T10:00', rrule: 'FREQ=WEEKLY' }]);
    const h = bound.schedule({ target: doc.body, zone: HELSINKI, week: '2027-03-24', view: 'grid', kinds: kinds(col, { onPick: picked }) });
    const blocks = ALL(h.el, 'ak-events__block');
    expect(blocks).toHaveLength(2);
    expect(blocks[1].classList.contains('ak-events__tone--quiet')).toBe(true);
    blocks[0].click();
    expect(picked.mock.calls[0][0].id).toBe('a');
    expect(picked.mock.calls[0][1]).toMatchObject({ recurrenceId: '2027-03-22T09:00:00', kind: 0, from: '2027-03-22T09:00' });
    expect(h.items()).toHaveLength(2);
    h.destroy();
  });

  it('widens the hours to an event outside them and draws one with no length', () => {
    const h = bound.schedule({ target: doc.body, zone: HELSINKI, week: '2027-03-22', view: 'grid', hours: ['09:00', '16:00'], events: [{ id: 'e', title: 'Early', start: '2027-03-22T06:20' }] });
    const [g] = ALL(h.el, 'ak-events__grid');
    expect(g.style.getPropertyValue ? g.style.getPropertyValue('--ak-events-span') : g.style['--ak-events-span']).toBe('10');
    expect(ALL(h.el, 'ak-events__block')).toHaveLength(1);
    h.destroy();
  });

  it('lists the days that hold something, when the list is asked', () => {
    const h = bound.schedule({ target: doc.body, zone: HELSINKI, week: '2027-03-22', view: 'list', events: [{ id: 'x', title: 'X', start: '2027-03-23', end: '2027-03-25', allDay: true }] });
    expect(ALL(h.el, 'ak-events__day')).toHaveLength(2);
    h.set({ week: '2027-04-05' });
    expect(ALL(h.el, 'ak-events__day')).toHaveLength(0);
    h.destroy();
  });

  it('draws the month with the picked day\'s events under it', () => {
    const days = vi.fn();
    const h = bound.calendar({ target: doc.body, zone: HELSINKI, month: '2027-03', picked: '2027-03-23', today: '2027-03-24', onPickDay: days, events: [{ id: 'x', title: 'X', start: '2027-03-23T09:00' }, { id: 'y', title: 'Y', start: '2027-03-29T09:00' }] });
    expect(ALL(h.el, 'ak-events__row')).toHaveLength(1);
    const cells = ALL(h.el, 'ak-events__cell');
    expect(cells).toHaveLength(35);
    expect(cells.filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.getAttribute('data-ak-day'))).toEqual(['2027-03-23']);
    cells.find((c) => c.getAttribute('data-ak-day') === '2027-03-29').click();
    expect(days.mock.calls[0][0]).toBe('2027-03-29');
    expect(days.mock.calls[0][1].map((o: any) => o.record.id)).toEqual(['y']);
    h.destroy();
  });

  it('tells the app when "Today" is pressed, also in the month that is open', () => {
    const days = vi.fn();
    const onDay = vi.fn();
    const h = bound.calendar({ target: doc.body, zone: HELSINKI, month: '2027-03', picked: '2027-03-23', today: '2027-03-24', dayList: false, onPickDay: days, onDay, events: [{ id: 'x', title: 'X', start: '2027-03-24T09:00' }] });
    ALL(h.el, 'ak-btn').find((b) => b.textContent === 'Today').click();
    expect(days.mock.calls.map((c) => [c[0], c[1].length])).toEqual([['2027-03-24', 1]]);
    expect(onDay.mock.calls).toHaveLength(0);
    h.destroy();
  });

  it('shows the day the app names when a week has room for three', () => {
    const h = bound.schedule({ target: doc.body, zone: HELSINKI, week: '2027-05-12', view: 'grid', today: '2027-05-11', events: [{ id: 'wed', title: 'Wed', start: '2027-05-12T09:00', end: '2027-05-12T10:00' }, { id: 'fri', title: 'Fri', start: '2027-05-14T09:00', end: '2027-05-14T10:00' }] });
    // Between a phone and a wide page a week shows three of its days.
    Object.defineProperty(ALL(h.el, 'ak-events--week')[0], 'clientWidth', { value: 700 });
    h.set({ view: 'auto', week: '2027-05-14' });
    const blocks = ALL(h.el, 'ak-events__block').map((n) => n.textContent);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain('Fri');
    h.destroy();
  });

  it('leaves the calls of today\'s apps to the parts that drew them', () => {
    const col = collection([{ id: 'a', title: 'Alpha', start: '2027-03-22T09:00', end: '2027-03-22T10:00' }]);
    const old = bound.schedule({ target: doc.body, data: { days: ['Mon'], events: [{ day: 0, from: '09:00', to: '10:00', label: 'Hall' }] } });
    expect(old.el.classList.contains('ak-schedule')).toBe(true);
    const month = bound.calendar({ target: doc.body, data: { month: '2027-03', events: [] } });
    expect(month.el.classList.contains('ak-calendar')).toBe(true);
    const week = bound.schedule({ target: doc.body, from: col, week: '2027-03-22' });
    expect(ALL(week.el, 'ak-week')).toHaveLength(1);
    [old, month, week].forEach((h) => h.destroy());
  });

  it('marks the day an old calendar is told to mark, and says nothing of picking otherwise', () => {
    const one = bound.calendar({ target: doc.body, data: { month: '2027-03', events: [], today: '2027-03-10', picked: '2027-03-12' } });
    expect(ALL(one.el, 'ak-calendar__day--today').map((n) => n.getAttribute('aria-label'))).toEqual(['2027-03-10']);
    expect(ALL(one.el, 'ak-calendar__day--picked').map((n) => n.getAttribute('aria-label'))).toEqual(['2027-03-12']);
    one.set({ data: { month: '2027-03', events: [] } });
    expect(ALL(one.el, 'ak-calendar__day')[0].getAttribute('aria-pressed')).toBeNull();
    one.destroy();
  });
});

describe('moving with the keyboard', () => {
  const key = (node: any, k: string, more: any = {}) => node.dispatchEvent({ type: 'keydown', key: k, bubbles: true, ...more });
  const drawWeek = (onMove: any) => {
    const events = [{ id: 'a', title: 'Alpha', start: '2027-03-24T09:00', end: '2027-03-24T10:00' }];
    const h = bound.schedule({ target: doc.body, zone: HELSINKI, week: '2027-03-22', view: 'grid', events, onMove, onResize: onMove });
    return { h, block: () => ALL(h.el, 'ak-events__block')[0] };
  };

  it('saves what the arrows did, and only on Enter', async () => {
    const save = vi.fn(async () => {});
    const { h, block } = drawWeek(save);
    const node = block();
    key(node, ' '); key(node, 'ArrowRight'); key(node, 'ArrowDown'); key(node, 'ArrowDown');
    expect(save).not.toHaveBeenCalled();
    key(node, 'Enter');
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls as any)[0][1]).toMatchObject({ from: '2027-03-25T09:30', to: '2027-03-25T10:30', values: { start: '2027-03-25T09:30', end: '2027-03-25T10:30' } });
    h.destroy();
  });

  it('saves nothing after Escape', () => {
    const save = vi.fn();
    const { h, block } = drawWeek(save);
    const node = block();
    key(node, ' '); key(node, 'ArrowRight'); key(node, 'Escape'); key(node, 'Enter');
    expect(save).not.toHaveBeenCalled();
    h.destroy();
  });

  it('puts the event back and says why when the save is refused', async () => {
    const { h, block } = drawWeek(async () => { throw new Error('The room is taken.'); });
    const node = block();
    key(node, ' '); key(node, 'ArrowRight'); key(node, 'Enter');
    await vi.waitFor(() => expect(ALL(h.el, 'ak-events__trouble')[0].textContent).toBe('Not saved: The room is taken.'));
    expect(h.items()[0].from).toBe('2027-03-24T09:00');
    h.destroy();
  });
});
