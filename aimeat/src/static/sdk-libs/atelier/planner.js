/**
 * @file atelier/planner.js
 * @description The work-planning family — the three blocks that show work against people and
 *   time, approved as basket two of the component expansion:
 *
 *     kanban    work as columns by state, a card per piece; with an onMove handler the cards
 *               MOVE — drag between columns, or arrow keys on a focused card — and the app is
 *               told, so the board is the control, not a picture of one;
 *     plan      stretches on a shared time axis (project phases, campaigns, leases): what is
 *               under way, how long still — with today drawn as a line through everything;
 *     schedule  a week as a grid, bookings as blocks: next week at a glance, where calendar
 *               (the year heat wall) shows the past at a distance.
 *
 *   All three follow the family physics: data in, picture out, tones on --ak-ok/-warn/-err,
 *   set() repaints, nothing polls, nothing animates at idle. Dates are 'YYYY-MM-DD' strings
 *   and times 'HH:MM', because the record travels through memory as words.
 *     steps     where a process stands: the stations in order, done behind, current lit,
 *               the rest ahead — an order, an application, an onboarding at a glance.
 *
 * @structure kanban(spec) · plan(spec) · schedule(spec) · steps(spec) — each → { el, set, destroy }
 * @usage
 *   AIMEAT.atelier.kanban({ target: host, onMove: (id, col) => save(id, col), data: {
 *     columns: [{ id: 'todo', label: 'To do' }, { id: 'doing', label: 'Doing', tone: 'warn' }],
 *     cards: [{ id: 'c1', column: 'todo', title: 'Order flour', sub: 'before Friday' }] } });
 *   AIMEAT.atelier.plan({ target: host, data: { rows: [
 *     { label: 'Oven rebuild', spans: [{ from: '2026-08-10', to: '2026-09-02', label: 'build' }] } ] } });
 *   AIMEAT.atelier.schedule({ target: host, data: { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
 *     from: '08:00', to: '18:00', events: [{ day: 1, from: '09:00', to: '11:30', label: 'Baking class' }] } });
 * @parts kanban root · col · head · colname · count · well · card · cardtitle · cardsub · badge · extra · aside · colfoot
 * @slots kanban card(card) · cardtitle(card) · cardsub(card) · extra(card) · badge(card) · aside(card) · colhead(column) · colfoot(column)
 * @variants kanban dense · plain
 * @tokens kanban --ak-kanban-col-min · --ak-kanban-card-pad · --ak-kanban-gap
 * @fork kanban Copy .ak-kanban* out of planner.css; you keep the tokens and give up the drag, the arrow-key move and the card's spring travel.
 * @use kanban list · edit · status
 *
 *   plan, schedule and steps have NOT joined the customisation model yet: they carry no @parts
 *   declaration, so describe() does not claim slots or tokens they do not have. Their shapes are
 *   arithmetic in this file rather than markup an app would want to fill, which is why they were
 *   left last. Adding them is the same three steps as the rest — stamp data-ak-part, route the
 *   fillable elements through slotInto, declare the lines — and describe() picks them up from
 *   the JSDoc on the next `pnpm build:atelier-parts`.
 * @version-history
 *   v0.82.0 — 2026-12-25 — kanban: the `colfoot` slot under a column's cards, `count` on a column for the number its
 *     heading says when not every card is given, and `badgeTone` on a card.
 *   v0.81.0 — 2026-12-25 — `chosen` on a card, a booking and a span: it is marked. In a plan and a schedule only what
 *     was not there a moment ago enters, and a pressed booking keeps the keyboard when set() draws again.
 *   v0.80.0 — 2026-12-25 — kanban: `mayMove` decides where a card may go, and the card in use keeps the
 *     keyboard when set() draws the board again. schedule: days without a booking,
 *     bookings without hours and a press on an empty place, each only when asked for.
 *   2026-12-23 — The schedule's default weekdays are in the kit's language.
 *   v0.71.0 — 2026-11-21 — kanban onOpen(card): a card opens on a click, Enter or Space, and is
 *     focusable with it, also on a board without onMove (appdev pitfall
 *     atelier/atelier-kit-migration-traps, part 4: apps made cards pressable by hand after render).
 *   v0.66.1 — 2026-10-10 — schedule: bookings that share hours are drawn beside each other
 *     (planner-lanes.js), each at an equal share of its day. They were drawn at full width on
 *     top of each other, so of three programmes at 21:00 a person saw one. A booking alone on
 *     its hours is drawn exactly as before.
 *   v0.51.0 — 2026-09-05 — THE CARD TAKES WHAT THE APP GIVES IT: named parts on every element of
 *     the board, `extra` and `aside` left empty on a card, `parts.card` for the whole card and
 *     `parts.colhead` for a column's own heading, two variants and three tokens. The drag, the
 *     arrow-key move and the spring travel are untouched.
 *   v0.50.0 — 2026-09-05 — The kanban entrance runs ONCE PER CARD, not once per rebuild: the
 *     board is rebuilt whenever anything changes, and every card was re-animating each time one
 *     was dragged one column. Its stagger is capped with the rest of the kit's, and the opt-out
 *     (an app's `motion: false`, a block's) reaches it through motionOff.
 *   v0.43.0 — 2026-09-02 — A moved kanban card TRAVELS to its new column on the kit's spring
 *     (FLIP through flipFrom: its rect is read before the board rebuilds, the inverse becomes the
 *     spring's starting state, and it springs to identity). The HTML5 drag, the keyboard move and
 *     the onMove contract are untouched; under reduced motion the card lands with no travel.
 *   v0.37.0 — 2026-08-30 — steps: the process tracker (done / current / ahead on one line).
 *   v0.36.0 — 2026-08-30 — Initial (basket two of the approved expansion).
 */
import { el, clear, resolve, reducedMotion, motionOff, keepFocus } from './dom.js';
import { t } from './i18n.js';
import { partWords } from './part-words.js';
import { emptyState } from './state.js';
import { flipFrom } from './flow-parts.js';
import { scheduleLanes } from './planner-lanes.js';
import { partEl, slotInto, applyVariant, partValue, fillPart } from './parts-model.js';

const TONES = ['ok', 'warn', 'err', 'accent', 'quiet'];

/** The carried card's spring: it lands quickly and settles without a wobble. */
const CARD_SPRING = { stiffness: 300, damping: 26 };
function toneOf(value, fallback) { return TONES.indexOf(value) >= 0 ? value : (fallback || 'accent'); }

function emptyInto(root, spec) {
  const e = spec.empty || {};
  return emptyState({ target: root, tone: 'quiet', title: e.title || t('empty'), hint: e.hint || t('emptyHint') });
}

/**
 * The kanban board.
 * @param {{ target?: string|Element, title?: string,
 *   data?: { columns: Array<{ id: string, label: string, tone?: string }>,
 *            cards: Array<{ id: string, column: string, title: string, sub?: string, badge?: string, tone?: string }> }|null,
 *   onMove?: (cardId: string, toColumnId: string) => void,
 *   mayMove?: (card: any, toColumnId: string) => boolean,
 *   onOpen?: (card: object) => void,
 *   empty?: { title?: string, hint?: string },
 * }} spec
 * @returns {{ el: HTMLElement, set: (patch: { data?: object|null }) => void, destroy: () => void }}
 */
export function kanban(spec) {
  const root = el('div', { class: 'ak-root ak-kanban', 'data-ak-part': 'root' });
  applyVariant(root, spec, ['dense', 'plain']);
  if (spec.target) resolve(spec.target).appendChild(root);
  let emptyCard = null;
  let current = null;
  /** Which cards have already arrived on this board, so an entrance runs once per card and not
   *  once per rebuild. A card the app removes and sends back later enters again, which is right. */
  const arrived = new Set();
  /** Whether a card may go to a column; without `mayMove` it may go to any. */
  const may = (card, to) => !!card && card.column !== to && (!spec.mayMove || spec.mayMove(card, to));
  /** While a card is held, the columns it cannot go to say so. */
  const mark = (card) => root.querySelectorAll('.ak-kanban__col').forEach((col) => {
    col.classList.toggle('ak-kanban__col--no', !!card && !!spec.mayMove && card.column !== col.getAttribute('data-col') && !may(card, col.getAttribute('data-col')));
  });

  function moveCard(cardId, toColumn) {
    if (!current) return;
    const card = (current.cards || []).find((c) => c && c.id === cardId);
    if (!may(card, toColumn)) return;
    // FLIP: where the card stands before the board is rebuilt, so it can TRAVEL to its new
    // column instead of appearing there. Measured before the move, inverted after it.
    const was = root.querySelector(`[data-card="${cardId}"]`);
    const from = was ? was.getBoundingClientRect() : null;
    card.column = toColumn;
    render(current);
    // The focused card keeps the keyboard: after the repaint, focus follows it.
    const again = /** @type {HTMLElement} */ (root.querySelector(`[data-card="${cardId}"]`));
    if (again) {
      if (from) {
        // The entrance belongs to a card that just appeared; this one is being carried, so it
        // stands down and the spring owns the travel.
        again.classList.remove('ak-kanban__card--enter');
        again.style.animationDelay = '';
        const to = again.getBoundingClientRect();
        flipFrom(again, from.left - to.left, from.top - to.top, CARD_SPRING);
      }
      again.focus();
    }
    if (spec.onMove) spec.onMove(cardId, toColumn);
  }

  function render(data) {
    current = data;
    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    clear(root);
    const columns = (data && Array.isArray(data.columns)) ? data.columns.filter((c) => c && c.id) : [];
    const cards = (data && Array.isArray(data.cards)) ? data.cards.filter((c) => c && c.id) : [];
    if (!columns.length) { emptyCard = emptyInto(root, spec); return; }
    const movable = !!spec.onMove;
    // A card that opens (onOpen) is a control too: focusable, pressed with a click, Enter or Space.
    const opens = typeof spec.onOpen === 'function';

    columns.forEach((col, colIdx) => {
      const inCol = cards.filter((c) => c.column === col.id);
      const count = typeof col.count === 'number' ? col.count : inCol.length;
      const lane = el('div', { class: 'ak-kanban__col', 'data-ak-part': 'col', 'data-col': col.id, role: 'group', 'aria-label': `${col.label} · ${count}` });
      const head = partEl('div', 'ak-kanban__head ak-kanban__head--' + toneOf(col.tone, 'accent'), 'head');
      slotInto(head, spec, 'colhead', col.label || col.id, { cls: 'ak-kanban__colname', args: [col, inCol] });
      head.appendChild(el('span', { class: 'ak-kanban__count', 'data-ak-part': 'count', text: String(count) }));
      lane.appendChild(head);
      const well = el('div', { class: 'ak-kanban__well', 'data-ak-part': 'well' });
      if (movable) {
        well.addEventListener('dragover', (ev) => { ev.preventDefault(); well.classList.add('ak-kanban__well--over'); });
        well.addEventListener('dragleave', () => well.classList.remove('ak-kanban__well--over'));
        well.addEventListener('drop', (ev) => {
          ev.preventDefault();
          well.classList.remove('ak-kanban__well--over');
          const id = ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : '';
          if (id) moveCard(id, col.id);
        });
      }
      inCol.forEach((card, i) => {
        const node = el('div', {
          class: 'ak-kanban__card' + (TONES.indexOf(card.tone) >= 0 ? ' ak-kanban__card--' + card.tone : ''),
          'data-ak-part': 'card',
          'data-card': card.id,
          tabindex: movable || opens ? '0' : undefined,
          role: movable || opens ? 'button' : undefined,
        });
        if (card.chosen) { node.setAttribute('data-ak-chosen', ''); node.setAttribute('aria-current', 'true'); }
        const whole = partValue(spec, 'card', card);
        if (whole !== undefined) {
          fillPart(node, whole);
        } else {
          slotInto(node, spec, 'cardtitle', card.title || card.id, { cls: 'ak-kanban__cardtitle', args: [card] });
          slotInto(node, spec, 'cardsub', card.sub || null, { cls: 'ak-kanban__cardsub', args: [card] });
          slotInto(node, spec, 'extra', null, { cls: 'ak-kanban__extra', args: [card] });
          slotInto(node, spec, 'badge', card.badge || null, { cls: 'ak-kanban__badge' + (TONES.indexOf(card.badgeTone) >= 0 ? ' ak-kanban__badge--' + card.badgeTone : ''), args: [card] });
          slotInto(node, spec, 'aside', null, { cls: 'ak-kanban__aside', args: [card] });
        }
        // The entrance belongs to a card ARRIVING on this board, once. The board is rebuilt on
        // every change (a move, a repaint, a new card), and without this set the whole wall
        // re-animated each time one card was dragged one column.
        if (!motionOff(root) && !arrived.has(card.id)) {
          arrived.add(card.id);
          node.classList.add('ak-kanban__card--enter');
          node.style.animationDelay = `${Math.min(i * 40, 500)}ms`;
        }
        if (opens) {
          // A drag that ends on the card is not an open: the lift class is still on it then.
          node.addEventListener('click', () => {
            if (node.classList.contains('ak-kanban__card--lift')) return;
            spec.onOpen(card);
          });
          node.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); spec.onOpen(card); }
          });
        }
        if (movable) {
          node.draggable = true;
          node.addEventListener('dragstart', (ev) => {
            if (ev.dataTransfer) { ev.dataTransfer.setData('text/plain', card.id); ev.dataTransfer.effectAllowed = 'move'; }
            node.classList.add('ak-kanban__card--lift');
            mark(card);
          });
          node.addEventListener('dragend', () => { node.classList.remove('ak-kanban__card--lift'); mark(null); });
          node.addEventListener('keydown', (ev) => {
            const dir = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
            if (!dir) return;
            // The arrow goes to the next column that takes the card.
            let at = colIdx + dir;
            while (columns[at] && !may(card, columns[at].id)) at += dir;
            const next = columns[at];
            if (next) { ev.preventDefault(); moveCard(card.id, next.id); }
          });
        }
        well.appendChild(node);
      });
      lane.appendChild(well);
      slotInto(lane, spec, 'colfoot', null, { cls: 'ak-kanban__colfoot', args: [col, inCol] });
      root.appendChild(lane);
    });
  }

  render(spec.data || null);
  return {
    el: root,
    set: (patch) => {
      if (!patch || !('data' in patch)) return;
      // The saved move draws the board again, and the card in use keeps the keyboard.
      const held = root.contains(document.activeElement) ? document.activeElement.closest('[data-card]') : null;
      render(patch.data || null);
      const again = held && root.querySelector('[data-card="' + CSS.escape(held.getAttribute('data-card')) + '"]');
      if (again) /** @type {HTMLElement} */ (again).focus({ preventScroll: true });
    },
    destroy: () => root.remove(),
  };
}

const DAY_MS = 86400000;
function day(value) { const d = new Date(value); return isNaN(d.getTime()) ? null : d; }

/**
 * The plan: stretches on a shared time axis, today drawn through everything.
 * @param {{ target?: string|Element, title?: string,
 *   data?: { rows: Array<{ label: string, spans: Array<{ from: string, to: string, label?: string, tone?: string }> }>,
 *            start?: string, end?: string, today?: string }|null,
 *   empty?: { title?: string, hint?: string },
 * }} spec
 * @returns {{ el: HTMLElement, set: (patch: { data?: object|null }) => void, destroy: () => void }}
 */
export function plan(spec) {
  const news = arrivals();
  const root = el('div', { class: 'ak-root ak-plan', 'data-ak-part': 'root' });
  if (spec.target) resolve(spec.target).appendChild(root);
  let emptyCard = null;

  function render(data) {
    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    clear(root);
    const rows = (data && Array.isArray(data.rows) ? data.rows : [])
      .map((r) => ({
        label: r && r.label || '',
        spans: (r && Array.isArray(r.spans) ? r.spans : [])
          .map((s) => ({ from: day(s.from), to: day(s.to), label: s.label, tone: s.tone, chosen: s.chosen }))
          .filter((s) => s.from && s.to && s.to.getTime() >= s.from.getTime()),
      }))
      .filter((r) => r.spans.length);
    if (!rows.length) { emptyCard = emptyInto(root, spec); return; }

    let min = data.start ? day(data.start) : null;
    let max = data.end ? day(data.end) : null;
    for (const r of rows) for (const s of r.spans) {
      if (!min || s.from < min) min = s.from;
      if (!max || s.to > max) max = s.to;
    }
    const span = Math.max(max.getTime() - min.getTime(), DAY_MS);
    const X = (d) => Math.min(Math.max((d.getTime() - min.getTime()) / span, 0), 1) * 100;

    // Month lines across the whole board, each named at the top.
    const head = el('div', { class: 'ak-plan__months' });
    const cursor = new Date(min.getFullYear(), min.getMonth(), 1);
    while (cursor.getTime() <= max.getTime()) {
      if (cursor.getTime() >= min.getTime()) {
        const mark = el('span', { class: 'ak-plan__month', text: t('m' + (cursor.getMonth() + 1)) });
        mark.style.left = X(cursor) + '%';
        head.appendChild(mark);
      }
      cursor.setMonth(cursor.getMonth() + 1);
    }
    root.appendChild(head);

    const body = el('div', { class: 'ak-plan__rows' });
    rows.forEach((r, ri) => {
      const lane = el('div', { class: 'ak-plan__row' }, [
        el('span', { class: 'ak-plan__rowname', text: r.label }),
      ]);
      const track = el('span', { class: 'ak-plan__track' });
      r.spans.forEach((s, si) => {
        const left = X(s.from);
        const width = Math.max(X(new Date(s.to.getTime() + DAY_MS)) - left, 1.2);
        const bar = el('span', {
          class: 'ak-plan__span ak-plan__span--' + toneOf(s.tone, 'accent'),
          title: (s.label ? s.label + ' · ' : '') + `${s.from.toISOString().slice(0, 10)} → ${s.to.toISOString().slice(0, 10)}`,
        }, s.label && width > 8 ? [el('span', { class: 'ak-plan__spanlabel', text: s.label })] : []);
        if (s.chosen) bar.setAttribute('data-ak-chosen', '');
        bar.style.left = left + '%';
        bar.style.width = width + '%';
        if (news.fresh([r.label, s.label, s.from.getTime(), s.to.getTime()].join('|')) && !reducedMotion()) { bar.classList.add('ak-plan__span--enter'); bar.style.animationDelay = `${(ri * 2 + si) * 60}ms`; }
        track.appendChild(bar);
      });
      lane.appendChild(track);
      body.appendChild(lane);
    });
    const today = data.today ? day(data.today) : new Date();
    if (today && today.getTime() >= min.getTime() && today.getTime() <= max.getTime()) {
      const line = el('span', { class: 'ak-plan__today', title: t('today') });
      line.style.left = X(today) + '%';
      body.appendChild(line);
    }
    root.appendChild(body);
    news.done();
  }

  render(spec.data || null);
  return {
    el: root,
    set: (patch) => { if (patch && 'data' in patch) render(patch.data || null); },
    destroy: () => root.remove(),
  };
}

/** What a drawing holds that the one before it did not: only that enters. */
function arrivals() {
  let before = new Set();
  let now = new Set();
  return {
    fresh(/** @type {string} */ key) { now.add(key); return !before.has(key); },
    done() { before = now; now = new Set(); },
  };
}

function minutes(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * The week schedule: days as columns, bookings as blocks.
 * @param {{ target?: string|Element, title?: string,
 *   data?: { days?: string[], from?: string, to?: string, grid?: boolean, today?: number,
 *            allDay?: Array<{ day: number, label: string, tone?: string }>,
 *            events: Array<{ day: number, from: string, to: string, label: string, sub?: string, tone?: string }> }|null,
 *   empty?: { title?: string, hint?: string }, onPick?: (event: any) => void,
 *   onDay?: (day: number, time: string|null) => void,
 * }} spec  `grid: true` draws the days also when nothing is booked, `allDay` are the bookings without hours,
 *   `today` is the day to mark, and `onDay` answers a press on an empty place with its hour
 * @returns {{ el: HTMLElement, set: (patch: { data?: object|null }) => void, destroy: () => void }}
 */
export function schedule(spec) {
  const news = arrivals();
  /** A booking in words. The second line is part of `grid`: a schedule without it draws what it always drew. */
  const said = (data, e) => (data.grid && e.sub ? e.label + ', ' + e.sub : e.label);
  /** An hour as `data.clock` writes it, else as it was given. */
  const at = (data, hour) => (typeof data.clock === 'function' ? data.clock(hour) : hour);
  const root = el('div', { class: 'ak-root ak-schedule', 'data-ak-part': 'root' });
  if (spec.target) resolve(spec.target).appendChild(root);
  let emptyCard = null;

  function render(data) {
    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    clear(root);
    const days = (data && Array.isArray(data.days) && data.days.length ? data.days : partWords().weekdays).slice(0, 7);
    const events = (data && Array.isArray(data.events) ? data.events : [])
      .map((e) => ({ ...e, fromMin: minutes(e.from), toMin: minutes(e.to) }))
      .filter((e) => e && typeof e.day === 'number' && e.day >= 0 && e.day < days.length
        && e.fromMin !== null && e.toMin !== null && e.toMin > e.fromMin);
    const allDay = (data && Array.isArray(data.allDay) ? data.allDay : []).filter((e) => e && e.day >= 0 && e.day < days.length);
    if (!events.length && !allDay.length && !(data && data.grid)) { emptyCard = emptyInto(root, spec); return; }
    let open = minutes(data.from) ?? (events.length ? Math.max(Math.floor(Math.min(...events.map((e) => e.fromMin)) / 60) * 60 - 60, 0) : 480);
    let close = minutes(data.to) ?? (events.length ? Math.min(Math.ceil(Math.max(...events.map((e) => e.toMin)) / 60) * 60 + 60, 1440) : 1020);
    // Of a grid that says its hours, a booking outside them still shows: the hours reach to it.
    if (data.grid) for (const e of events) { open = Math.min(open, Math.floor(e.fromMin / 60) * 60); close = Math.max(close, Math.ceil(e.toMin / 60) * 60); }
    const span = Math.max(close - open, 60);
    const Y = (m) => Math.min(Math.max((m - open) / span, 0), 1) * 100;

    const grid = el('div', { class: 'ak-schedule__grid' });
    const most = days.reduce((n, _d, i) => Math.max(n, allDay.filter((e) => e.day === i).length), 0);
    if (most) grid.style.setProperty('--ak-schedule-all', String(most));
    grid.style.setProperty('--ak-schedule-step', (6000 / span).toFixed(3) + '%');
    // Hour lines with their times, drawn once behind every column.
    const hours = el('div', { class: 'ak-schedule__hours' });
    for (let m = Math.ceil(open / 60) * 60; m <= close; m += 60) {
      const line = el('span', { class: 'ak-schedule__hour', text: at(data, `${String(Math.floor(m / 60)).padStart(2, '0')}:00`) });
      line.style.top = Y(m) + '%';
      hours.appendChild(line);
    }
    grid.appendChild(hours);
    // An hour with am or pm is longer than the column the stylesheet gives.
    if (data.clock && at(data, '12:00').length > 5) grid.style.gridTemplateColumns = '4.6rem repeat(auto-fit, minmax(0, 1fr))';
    days.forEach((label, di) => {
      const inDay = events.filter((e) => e.day === di);
      const col = el('div', { class: 'ak-schedule__day', role: 'group', 'aria-label': `${label} · ${inDay.length}` }, [
        el('span', { class: 'ak-schedule__dayname', text: label }),
      ]);
      if (data.today === di) col.classList.add('ak-schedule__day--today');
      if (most) {
        col.appendChild(el('div', { class: 'ak-schedule__all' }, allDay.filter((e) => e.day === di).map((e) => el(spec.onPick ? 'button' : 'span', {
          class: 'ak-schedule__whole ak-schedule__event--' + toneOf(e.tone, 'accent'), type: spec.onPick ? 'button' : undefined, title: said(data, e), 'data-ak-key': spec.onPick ? [label, said(data, e)].join('|') : undefined, 'data-ak-chosen': e.chosen ? '' : undefined, 'aria-current': e.chosen ? 'true' : undefined,
          on: spec.onPick ? { click: () => spec.onPick(e) } : null,
        }, said(data, e)))));
      }
      const well = el('div', { class: 'ak-schedule__well' });
      if (spec.onDay) {
        well.classList.add('ak-schedule__well--open');
        well.addEventListener('click', (ev) => {
          if (ev.target !== well) return;
          const box = well.getBoundingClientRect();
          const at = Math.floor((open + ((ev.clientY - box.top) / Math.max(box.height, 1)) * span) / 30) * 30;
          spec.onDay(di, String(Math.floor(at / 60)).padStart(2, '0') + ':' + String(at % 60).padStart(2, '0'));
        });
      }
      // Bookings that share hours stand beside each other, each at an equal share of the day.
      const places = scheduleLanes(inDay);
      inDay.forEach((e, i) => {
        const { lane, lanes } = places[i];
        const block = el(spec.onPick ? 'button' : 'span', {
          class: 'ak-schedule__event ak-schedule__event--' + toneOf(e.tone, 'accent')
            + (lanes > 1 ? ' ak-schedule__event--shared' : '') + (lanes > 2 ? ' ak-schedule__event--tight' : ''),
          type: spec.onPick ? 'button' : undefined, 'data-ak-chosen': e.chosen ? '' : undefined, 'aria-current': e.chosen ? 'true' : undefined,
          title: `${said(data, e)} · ${at(data, e.from)}–${at(data, e.to)}`,
          // A third of a narrow day has no room for the name, so the name is also said aloud.
          'aria-label': lanes > 2 ? `${said(data, e)} · ${at(data, e.from)}–${at(data, e.to)}` : undefined,
        }, [
          el('span', { class: 'ak-schedule__eventname', text: e.label }),
          data.grid && e.sub && lanes <= 2 ? el('span', { class: 'ak-schedule__eventsub', text: e.sub }) : null,
          // A short booking has room for its name only, and so has one that shares its hours
          // with two others; the title carries the hours anyway.
          e.toMin - e.fromMin >= 75 && lanes <= 2 ? el('span', { class: 'ak-schedule__eventtime', text: `${at(data, e.from)}–${at(data, e.to)}` }) : null,
        ]);
        block.style.top = Y(e.fromMin) + '%';
        block.style.height = Math.max(Y(e.toMin) - Y(e.fromMin), 4) + '%';
        if (lanes > 1) {
          // The stylesheet's 3px inset on both sides stays; the room between is divided, with
          // 2px left between neighbours. A booking alone on its hours gets no inline width at
          // all, so it is drawn by the stylesheet exactly as before.
          block.style.insetInlineStart = `calc(3px + (100% - 6px) * ${lane} / ${lanes})`;
          block.style.insetInlineEnd = 'auto';
          block.style.width = `calc((100% - 6px) / ${lanes} - ${lane < lanes - 1 ? 2 : 0}px)`;
        }
        const key = [label, e.from, e.to, e.label].join('|');
        if (spec.onPick) { block.addEventListener('click', () => spec.onPick(e)); block.setAttribute('data-ak-key', key); }
        if (news.fresh(key) && !reducedMotion()) { block.classList.add('ak-schedule__event--enter'); block.style.animationDelay = `${(di * 3 + i) * 50}ms`; }
        well.appendChild(block);
      });
      col.appendChild(well);
      grid.appendChild(col);
    });
    root.appendChild(grid);
    news.done();
  }

  render(spec.data || null);
  return {
    el: root,
    set: (patch) => { if (patch && 'data' in patch) keepFocus(root, () => render(patch.data || null)); },
    destroy: () => root.remove(),
  };
}

/**
 * The process tracker: stations in order, done behind, current lit, the rest ahead.
 * @param {{ target?: string|Element,
 *   data?: { steps: Array<{ label: string, sub?: string }>, current?: number }|null,
 *   empty?: { title?: string, hint?: string },
 * }} spec
 * @returns {{ el: HTMLElement, set: (patch: { data?: object|null }) => void, destroy: () => void }}
 */
export function steps(spec) {
  const root = el('ol', { class: 'ak-root ak-steps', 'data-ak-part': 'root' });
  if (spec.target) resolve(spec.target).appendChild(root);
  let emptyCard = null;

  function render(data) {
    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    clear(root);
    const items = (data && Array.isArray(data.steps) ? data.steps : []).filter((s) => s && s.label);
    if (!items.length) { emptyCard = emptyInto(root, spec); return; }
    const current = Math.min(Math.max(Number(data.current) || 0, 0), items.length - 1);
    items.forEach((s, i) => {
      const state = i < current ? 'done' : i === current ? 'now' : 'ahead';
      root.appendChild(el('li', {
        class: 'ak-steps__step ak-steps__step--' + state,
        'aria-current': state === 'now' ? 'step' : undefined,
      }, [
        el('span', { class: 'ak-steps__dot', 'aria-hidden': 'true' }, state === 'done' ? '✓' : String(i + 1)),
        el('span', { class: 'ak-steps__words' }, [
          el('span', { class: 'ak-steps__label', text: s.label }),
          s.sub ? el('span', { class: 'ak-steps__sub', text: s.sub }) : null,
        ]),
      ]));
    });
  }

  render(spec.data || null);
  return {
    el: root,
    set: (patch) => { if (patch && 'data' in patch) render(patch.data || null); },
    destroy: () => root.remove(),
  };
}
