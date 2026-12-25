/**
 * @file atelier/list.js
 * @description The list and the master–detail view — the two shapes most app screens reduce to.
 *   Rows are keyed by id, so `set()` adds, removes and updates rows instead of rebuilding the
 *   world: a new row slides in on its own, a removed one leaves, an updated one repaints in
 *   place — the live-data motion arrives with the data, not from app code.
 *
 *   EVERY ROW IS A BUTTON when the list has an onPick, so the keyboard and the screen reader get
 *   rows for free. An empty list is never blank: it renders the kit's designed empty state.
 *
 *   listDetail is the same list with a detail pane beside it. The split is a CONTAINER query:
 *   narrow containers get one pane at a time with a back affordance, wide ones get both — the
 *   component adapts to the box it was given, not to the viewport.
 *
 *   NEARLY RIGHT IS RIGHT ENOUGH. A row that needs a third line and a right-hand figure does not
 *   need a fork: `parts: { extra: r => r.note, aside: r => r.amount }` fills two parts the kit
 *   renders empty by default, inside the same keyed reconcile, so the row still rises in, still
 *   glides when it moves and still reports the record under the finger. `parts.row` replaces the
 *   whole row's contents when even that is not enough, and every part carries `data-ak-part`
 *   so an app's own CSS reaches it without knowing the depth.
 * @structure list(spec) → { el, set, destroy } · listDetail(spec) → { el, set, select, destroy }
 * @usage  AIMEAT.atelier.list({ target: a.main, items, onPick(item) { open(item); } });
 * @parts list root · row · text · title · sub · extra · side · badge · meta · aside
 * @slots list row(item) · title(item) · sub(item) · extra(item) · badge(item) · meta(item) · aside(item)
 * @variants list dense · numbered · plain
 * @tokens list --ak-list-gap · --ak-list-row-gap · --ak-list-row-pad-y · --ak-list-row-pad-x · --ak-list-line-gap · --ak-list-aside-size
 * @fork list Copy .ak-list and .ak-list__* out of content.css and build the row yourself; you keep the tokens, the look and settle()/keyedRows() if you call them, and you give up the empty state, the pick mark and every later fix to this row.
 * @use list list
 * @parts listDetail root · master · detail · back · body
 * @slots listDetail title(item) · sub(item) · extra(item) · badge(item) · meta(item) · aside(item)
 * @variants listDetail dense · numbered · plain
 * @tokens listDetail --ak-list-gap · --ak-list-row-gap · --ak-list-aside-size
 * @fork listDetail Do not fork the container: mark your detail's own heading .ak-listdetail__title and the picked row's words travel into it. Its `variant` and `parts` are the list's, handed to the master pane.
 * @use listDetail list · open
 * @version-history
 *   v0.83.0 — 2026-12-25 — listDetail: beside a list longer than the window the detail stays in view. A record
 *     picked far down the list opened at the top of the page, out of sight. select(id, { beside: true }) is the
 *     app's own first choice, made only where the detail stands beside the list.
 *   v0.81.0 — 2026-12-25 — listDetail: `onSelect(id)`, and select(id, { still: true }) leaves the page where it is.
 *   v0.80.0 — 2026-12-25 — A row whose badge changed only its tone is drawn again.
 *   v0.77.0 — 2026-12-21 — listDetail.set({ items }) keeps the open detail pane also when its item did
 *     not change (compared by the new `detailKey(item)` or by the item's fields). An app that repaints
 *     on every live event sent the same row again, and the pane was drawn anew: the reader lost their
 *     place, a choice went back to its first value and pictures loaded again (Jouni, 2026-11-26).
 *   v0.75.0 — 2026-12-19 — `as: 'ul' | 'ol'` draws the list as a real HTML list with one <li> per
 *     row; a pickable <li> row is a tab stop that Enter and Space pick. An app whose markup needed
 *     list items built its own <ul> beside the kit and gave up the keyed rows and the empty state.
 *   v0.70.0 — 2026-11-21 — listDetail.set({ items }) leaves the detail pane alone while the person
 *     has typed in it and its item is still in the list; it drew the pane again and the text was
 *     gone. `keepDetail: 'always' | false` chooses otherwise; select(id) always draws.
 *   v0.57.0 — 2026-09-29 — A row's badge takes `badgeTone` (ok, warn, err, quiet): a queue or a
 *     status reads by its colour as the approved mail intake app drawing shows, with no app CSS.
 *   v0.50.0 — 2026-09-05 — THE CHANGE IS A MOVE, not three separate ones. The whole reconcile runs
 *     inside `settle`, so a row that arrived rises in on the LOOK's distance and pace, a row that
 *     left fades out where it stood instead of blinking away, and a row that moved glides from
 *     where it was standing. The 200 ms / 8 px pair frozen in this file since 0.3.0 is gone: it
 *     was the one place in the kit where a look could not change the feel of its own rows.
 *   v0.51.0 — 2026-09-05 — THE ROW TAKES WHAT THE APP GIVES IT. Ten named parts, each stamped
 *     `data-ak-part`; `extra` and `aside` are the two the kit leaves empty, which is the third
 *     line and the right-hand figure an app used to fork the whole component to get. `variant`
 *     picks dense, numbered or plain. Six tokens carry the sizes that were literals in the
 *     stylesheet.
 *   v0.46.0 — 2026-09-02 — The morph is the kit's own now: `morph` from mosaic-motion.js drives
 *     it, and the pair is the two TITLES (the row's words and the detail's heading), so the
 *     name travels out of the list into the pane instead of a whole row growing into a panel.
 *     The pane itself is still the partner when the detail has no heading of its own.
 *   v0.5.0 — 2026-08-28 — The row-to-detail MORPH: the picked row opens into the detail pane via
 *     a shared view-transition-name (plain swap without View Transitions or under reduced motion).
 *   v0.4.0 — 2026-08-28 — A pick is visible: the clicked row keeps a selected mark (class +
 *     aria-current) in the plain list too, and listDetail scrolls its detail pane into view when
 *     the pane sits outside the viewport — the first AEB review clicked a row, saw nothing change,
 *     and concluded nothing happened while the detail filled 700px below the fold.
 *   v0.3.0 — 2026-08-27 — Initial (TARGET-074 phase 1, slice 3).
 */
import { el, append, clear, resolve, reducedMotion } from './dom.js';
import { settle } from './arrive.js';
import { t } from './i18n.js';
import { emptyState } from './state.js';
import { morph } from './mosaic-motion.js';
import { partEl, slotInto, hasPart, partValue, fillPart, applyVariant } from './parts-model.js';

/** The shapes a list may take without anyone overriding a rule. */
const LIST_VARIANTS = ['dense', 'numbered', 'plain'];

/** The host writes the detail, so the kit LOOKS for its title rather than dictating one: the
 *  element the host marked, and failing that the first heading in the pane. */
const DETAIL_MARKED = '.ak-listdetail__title';
const DETAIL_HEADING = 'h1, h2, h3';

/**
 * @typedef {object} ListItem
 * @property {string} id
 * @property {string} title
 * @property {string} [sub]
 * @property {string} [meta]
 * @property {string} [badge]
 * @property {'ok'|'warn'|'err'|'quiet'|'accent'} [badgeTone]  the badge's colour; accent when left out
 */

/** The tones a badge may take: a status reads by its colour as well as by its word. */
const BADGE_TONES = ['ok', 'warn', 'err', 'quiet'];

/**
 * Render one row's inner content (shared by add and update, so the two can never drift).
 *
 * Every element here is a NAMED PART: the kit's class plus `data-ak-part`, and `parts.<name>`
 * on the spec replaces what goes in it. `extra` and `aside` carry nothing of the kit's own, so
 * they exist only when the app fills them — the third line and the right-hand figure. `parts.row`
 * is the whole-row escape, and it is still a row: keyed, entered, picked, marked.
 * @param {HTMLElement} row
 * @param {ListItem} item
 * @param {any} spec
 */
function fillRow(row, item, spec) {
  clear(row);
  if (hasPart(spec, 'row')) {
    fillPart(row, partValue(spec, 'row', item));
    return;
  }
  const text = partEl('span', 'ak-list__text', 'text');
  slotInto(text, spec, 'title', item.title, { cls: 'ak-list__title', args: [item] });
  slotInto(text, spec, 'sub', item.sub == null ? null : item.sub, { cls: 'ak-list__sub', args: [item] });
  slotInto(text, spec, 'extra', null, { cls: 'ak-list__extra', args: [item] });
  const side = partEl('span', 'ak-list__side', 'side');
  const tone = BADGE_TONES.indexOf(item.badgeTone || '') >= 0 ? ' ak-badge--' + item.badgeTone : '';
  slotInto(side, spec, 'badge', item.badge == null ? null : item.badge, { cls: 'ak-badge ak-list__badge' + tone, args: [item] });
  slotInto(side, spec, 'meta', item.meta == null ? null : item.meta, { cls: 'ak-list__meta', args: [item] });
  slotInto(side, spec, 'aside', null, { cls: 'ak-list__aside', args: [item] });
  append(row, side.childNodes.length ? [text, side] : [text]);
}

/**
 * The keyed list.
 * IN A TEST a row is reached by its record: `[data-ak-id="<item.id>"]`. With `as: 'ul'` (or
 * 'ol') the list is a real <ul> of <li> rows, so `ul li` and `li:nth-child(2)` reach them too;
 * give the element you pass as `target` the id a test or a link addresses.
 * @param {{
 *   target?: string|Element, items: ListItem[],
 *   onPick?: (item: ListItem) => void,
 *   as?: 'ul'|'ol',
 *   variant?: 'dense'|'numbered'|'plain',
 *   parts?: Record<string, any>,
 *   empty?: { title?: string, hint?: string, action?: { label: string, onClick?: () => void } },
 * }} spec  `as` draws the list as that HTML element with one <li> per row; left out, the rows
 *   are <div>s, or <button>s when the list has an onPick
 * @returns {{ el: HTMLElement, set: (patch: { items: ListItem[] }) => void, destroy: () => void }}
 */
export function list(spec) {
  /** @type {Map<string, { row: HTMLElement, item: ListItem }>} */
  const shown = new Map();
  const pickable = typeof spec.onPick === 'function';
  // `as: 'ul'` or 'ol' draws a real HTML list: the root is that element and every row is an <li>,
  // for a page whose markup or whose test addresses list items. A row someone can pick is then an
  // <li> that acts as a button (role, tab stop, Enter and Space), because a <button> cannot be a
  // list's child.
  const listTag = spec.as === 'ul' || spec.as === 'ol' ? spec.as : null;
  const root = el(listTag || 'div', {
    class: 'ak-root ak-list', role: pickable && !listTag ? 'list' : null, 'data-ak-part': 'root',
  });
  applyVariant(root, spec, LIST_VARIANTS);
  if (spec.target) resolve(spec.target).appendChild(root);

  let emptyCard = null;

  /** @param {ListItem} item @returns {HTMLElement} */
  function buildRow(item) {
    const row = el(listTag ? 'li' : (pickable ? 'button' : 'div'), {
      class: 'ak-list__row',
      type: pickable && !listTag ? 'button' : null,
      role: pickable ? (listTag ? 'button' : 'listitem') : null,
      tabindex: pickable && listTag ? '0' : null,
      'data-ak-part': 'row',
      'data-ak-noguard': true,
      'data-ak-id': item.id,
      on: pickable ? { keydown: function (/** @type {KeyboardEvent} */ ev) {
        // A <button> row gets Enter and Space from the browser; an <li> row gets them here.
        if (!listTag || ev.target !== row || (ev.key !== 'Enter' && ev.key !== ' ')) return;
        ev.preventDefault();
        row.click();
      }, click: function () {
        // The pick leaves a mark: without it, a click whose detail renders elsewhere (or below
        // the fold) reads as "nothing happened" — the first AEB review's exact words.
        for (const other of root.querySelectorAll('.ak-list__row--selected')) {
          other.classList.remove('ak-list__row--selected');
          other.removeAttribute('aria-current');
        }
        row.classList.add('ak-list__row--selected');
        row.setAttribute('aria-current', 'true');
        if (spec.onPick) spec.onPick(shown.get(item.id)?.item || item);
      } } : null,
    });
    fillRow(row, item, spec);
    return row;
  }

  /**
   * The reconcile, and nothing about motion inside it. `settle` measures the rows around this
   * work and gives each one the move its own change earned — arrived, moved, or gone — on the
   * look's own distance and pace.
   * @param {ListItem[]} items
   */
  function reconcile(items) {
    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    if (!items.length) {
      for (const [, entry] of shown) entry.row.remove();
      shown.clear();
      const e = spec.empty || {};
      emptyCard = emptyState({
        target: root, tone: 'quiet',
        title: e.title || t('empty'), hint: e.hint || t('emptyHint'), action: e.action || null,
      });
      return;
    }
    const seen = new Set();
    let previous = null;
    for (const item of items) {
      seen.add(item.id);
      let entry = shown.get(item.id);
      if (!entry) {
        const row = buildRow(item);
        // Insert in order: after the previous item's row, or first.
        if (previous) previous.after(row);
        else root.prepend(row);
        entry = { row, item };
        shown.set(item.id, entry);
      } else {
        // A row the app fills itself is refilled whenever its record is not the same object:
        // the kit cannot know which of the record's fields a slot function reads, and a stale
        // third line is a worse failure than one repaint too many.
        const changed = (spec.parts && entry.item !== item)
          || entry.item.title !== item.title || entry.item.sub !== item.sub
          || entry.item.meta !== item.meta || entry.item.badge !== item.badge || entry.item.badgeTone !== item.badgeTone;
        if (changed) {
          fillRow(entry.row, item, spec);
          entry.row.classList.remove('ak-list__row--changed');
          void entry.row.offsetWidth;
          entry.row.classList.add('ak-list__row--changed');
        }
        entry.item = item;
        if (previous) previous.after(entry.row);
        else root.prepend(entry.row);
      }
      previous = entry.row;
    }
    for (const [id, entry] of shown) {
      if (!seen.has(id)) { entry.row.remove(); shown.delete(id); }
    }
  }

  /** @param {ListItem[]} items */
  function render(items) {
    settle(root, function () { reconcile(items); });
  }

  render(spec.items || []);

  return {
    el: root,
    /** @param {{ items: ListItem[] }} patch */
    set(patch) {
      if (!patch || !patch.items) return;
      render(patch.items);
    },
    destroy() {
      if (emptyCard) emptyCard.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}

/**
 * What an item looks like, as one string two sets can compare: the app's `detailKey(item)` when it
 * gives one, else the item's own fields (an element by its markup, a function by nothing). An item
 * that cannot be written out answers null, which never matches, so its pane is drawn as before.
 * @param {ListItem} item
 * @param {((item: ListItem) => unknown) | undefined} detailKey
 * @returns {string|null}
 */
function itemShape(item, detailKey) {
  try {
    if (typeof detailKey === 'function') return 'k:' + String(detailKey(item));
    return 'f:' + JSON.stringify(item, function (_k, v) {
      if (typeof v === 'function') return undefined;
      if (typeof Node !== 'undefined' && v instanceof Node) return '<' + (/** @type {any} */ (v).outerHTML || v.textContent || '') + '>';
      return v;
    });
  } catch (e) {
    // A cyclic or unreadable item is not compared: null never matches, so its pane is drawn.
    console.warn('[atelier] listDetail could not compare an item, so its detail is drawn again', e);
    return null;
  }
}

/**
 * The master–detail view: the keyed list beside a detail pane the host fills per selection.
 * @param {{
 *   target?: string|Element, items: ListItem[],
 *   renderDetail: (item: ListItem, body: HTMLElement) => void,
 *   variant?: 'dense'|'numbered'|'plain',
 *   parts?: Record<string, any>,
 *   empty?: { title?: string, hint?: string },
 *   detailEmpty?: { title?: string, hint?: string },
 *   keepDetail?: 'typed'|'always'|false,
 *   detailKey?: (item: ListItem) => unknown,
 *   onSelect?: (id: string|null) => void,
 * }} spec  set({ items }) keeps the open detail pane while its item is still there and either did
 *   not change (compared by `detailKey(item)` when given, else by its fields) or the person typed
 *   in the pane (`keepDetail: 'typed'`, the default); 'always' keeps it on every set, false draws
 *   it every time.
 * @returns {{ el: HTMLElement, set: (patch: { items: ListItem[] }) => void,
 *   select: (id: string|null, opts?: { still?: boolean, beside?: boolean }) => void, destroy: () => void }}
 */
export function listDetail(spec) {
  let selected = null;
  /** @type {ListItem[]} */
  let items = spec.items || [];

  const detailBody = el('div', { class: 'ak-listdetail__body', 'data-ak-part': 'body' });
  const backBtn = el('button', {
    type: 'button', class: 'ak-btn ak-btn--ghost ak-listdetail__back',
    'data-ak-part': 'back', 'data-ak-noguard': true,
    on: { click: function () { select(null); } },
  }, '↩ ' + t('back'));
  const detail = el('div', { class: 'ak-listdetail__detail', 'data-ak-part': 'detail' }, [backBtn, detailBody]);

  // The master pane IS the kit's list, so everything the list learned reaches it: the variant
  // and the row's own parts are handed straight down rather than re-declared here.
  const master = list({
    items: items,
    empty: spec.empty,
    variant: spec.variant,
    parts: spec.parts,
    onPick: function (item) { select(item.id); },
  });

  const root = el('div', { class: 'ak-root ak-listdetail', 'data-ak-part': 'root' }, [
    el('div', { class: 'ak-listdetail__master', 'data-ak-part': 'master' }, master.el),
    detail,
  ]);
  applyVariant(root, spec, LIST_VARIANTS);
  if (spec.target) resolve(spec.target).appendChild(root);

  /** Beside a list longer than the window the detail keeps its place while the list moves, and scrolls on its own. */
  function fit() {
    const box = /** @type {HTMLElement} */ (master.el.parentNode);
    let pane = /** @type {HTMLElement|null} */ (root.parentElement);
    while (pane && !(pane.scrollHeight > pane.clientHeight && /auto|scroll/.test(getComputedStyle(pane).overflowY))) pane = pane.parentElement;
    const room = pane ? pane.clientHeight : window.innerHeight || 0;
    const long = room > 0 && box.offsetHeight > room;
    root.toggleAttribute('data-ak-long', long);
    if (long) root.style.setProperty('--ak-listdetail-room', room + 'px');
  }
  window.addEventListener('resize', fit);

  let detailEmptyCard = null;

  // THE OPEN RECORD STAYS. set({ items }) leaves the detail pane as it stands while its item is still
  // in the list and either the item did not change since the pane was drawn (an app that repaints
  // on every live event sends the same row again, and drawing it anew reset the reader's place, the
  // choices and the pictures) or the person typed in the pane (`input` and `change`, which a value
  // set in code does not fire). The item is compared by `detailKey(item)` when the app gives one,
  // else by its own fields. `keepDetail: 'always'` keeps the pane on every set while the same item
  // stays selected; `keepDetail: false` draws it on every set, as before 0.70.0. select(id) always
  // draws.
  const keepMode = spec.keepDetail === false ? 'never' : spec.keepDetail === 'always' ? 'always' : 'typed';
  let typed = false;
  /** What the drawn item looked like, or null when nothing or an item that cannot be compared was drawn. */
  let drawnAs = /** @type {string|null} */ (null);
  const markTyped = function () { typed = true; };
  detailBody.addEventListener('input', markTyped);
  detailBody.addEventListener('change', markTyped);

  function renderDetail() {
    typed = false;
    if (detailEmptyCard) { detailEmptyCard.destroy(); detailEmptyCard = null; }
    clear(detailBody);
    const item = items.find(function (i) { return i.id === selected; }) || null;
    drawnAs = item ? itemShape(item, spec.detailKey) : null;
    root.classList.toggle('ak-listdetail--open', !!item);
    if (!item) {
      const e = spec.detailEmpty || {};
      detailEmptyCard = emptyState({
        target: detailBody, tone: 'quiet',
        title: e.title || t('open'), hint: e.hint,
      });
      return;
    }
    spec.renderDetail(item, detailBody);
  }

  /** The element on the detail side wearing the shared name right now, and the timer that takes
   *  it off again. `morph` keeps the transition handle, so the release is a bounded wait set
   *  well past the end of the move rather than a promise this module was given. */
  let held = /** @type {HTMLElement|null} */ (null);
  let holdTimer = /** @type {any} */ (null);

  /** Take the shared name off the detail side, whether the move has landed or been overtaken. */
  function release() {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    if (held) { held.style.viewTransitionName = ''; held = null; }
  }

  /** How long the name is held: six of the look's own beats, which is well past any one move. */
  function holdFor(node) {
    return (parseFloat(getComputedStyle(node).getPropertyValue('--ak-motion')) || 200) * 6;
  }

  /** The detail's own title: what the host marked, else its first heading, else the whole pane
   *  (which is what this move did before it travelled by title). @returns {HTMLElement} */
  function detailTitle() {
    return /** @type {HTMLElement} */ (detailBody.querySelector(DETAIL_MARKED)
      || detailBody.querySelector(DETAIL_HEADING)
      || detail);
  }

  /**
   * @param {string|null} id
   * @param {{ still?: boolean, beside?: boolean }} [opts]  `still` leaves the page where it is; `beside` is the
   *   app's own first choice: made only where the detail stands beside the list, because on a phone it would
   *   take the place of the list nobody has seen yet
   */
  function select(id, opts) {
    if (id != null && opts && opts.beside && getComputedStyle(detail).display === 'none') return;
    selected = id;
    if (spec.onSelect) spec.onSelect(id);
    const mark = function () {
      for (const row of root.querySelectorAll('.ak-list__row')) {
        const on = row.getAttribute('data-ak-id') === id;
        row.classList.toggle('ak-list__row--selected', on);
        if (on) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');
      }
      if (id != null) fit();
      detail.scrollTop = 0;
      renderDetail();
    };
    // THE TITLE TRAVELS. The picked row's own words wear the shared name in the old state, the
    // detail's heading wears it in the new one, and the browser carries the first into the
    // second, so the row opens into its detail instead of the detail merely appearing. The row
    // hands the name over INSIDE the change, because two elements may not wear one name in the
    // same state. Plain swap without View Transitions or under reduced motion.
    const picked = /** @type {HTMLElement|null} */ (id != null
      ? Array.from(root.querySelectorAll('.ak-list__row')).find(function (r) { return r.getAttribute('data-ak-id') === id; }) ?? null
      : null);
    const moving = /** @type {HTMLElement|null} */ (picked
      ? (picked.querySelector('.ak-list__title') || picked) : null);
    release();
    if (moving && typeof document.startViewTransition === 'function' && !reducedMotion()) {
      morph(moving, function () {
        moving.style.viewTransitionName = '';
        mark();
        held = detailTitle();
        held.style.viewTransitionName = 'ak-morph';
      });
      holdTimer = setTimeout(release, holdFor(detail));
    } else {
      mark();
    }
    // The detail must be seen to have answered the click. When the pane sits outside the
    // viewport (wide layout, detail below the fold), bring it in; when it is visible, leave the
    // scroll position alone.
    if (id != null && !(opts && opts.still)) {
      requestAnimationFrame(function () {
        const box = detail.getBoundingClientRect();
        const viewH = window.innerHeight || document.documentElement.clientHeight;
        if (box.top >= viewH || box.bottom <= 0) {
          detail.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
        }
      });
    }
  }

  renderDetail();

  return {
    el: root,
    /** @param {{ items: ListItem[] }} patch */
    set(patch) {
      if (!patch || !patch.items) return;
      items = patch.items;
      master.set({ items: items });
      const now = selected != null ? items.find(function (i) { return i.id === selected; }) : undefined;
      const stays = !!now;
      if (!stays) selected = null;
      const unchanged = stays && drawnAs !== null && itemShape(/** @type {ListItem} */ (now), spec.detailKey) === drawnAs;
      // The picked row is marked again (the list may have rebuilt it); the pane is left alone.
      if (stays && (keepMode === 'always' || (keepMode === 'typed' && (typed || unchanged)))) {
        for (const row of root.querySelectorAll('.ak-list__row')) {
          const on = row.getAttribute('data-ak-id') === selected;
          row.classList.toggle('ak-list__row--selected', on);
          if (on) row.setAttribute('aria-current', 'true');
          else row.removeAttribute('aria-current');
        }
        return;
      }
      select(selected);
    },
    select: select,
    destroy() {
      release();
      window.removeEventListener('resize', fit);
      if (detailEmptyCard) detailEmptyCard.destroy();
      master.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
