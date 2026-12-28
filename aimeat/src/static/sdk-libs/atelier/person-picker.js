/**
 * @file atelier/person-picker.js
 * @description personPicker(): the one field through which a block adds a person. When the person
 *   opens the field, it lists the people the caller already knows on this node, by name, before
 *   anything is typed: the members of the organism (`org`, through AIMEAT.organism.people) and the
 *   caller's address book (AIMEAT.iam.people, which needs the scope word contacts:read on an app's
 *   token). Typing narrows the list by name, account name and email address. When nobody matches
 *   an email address, the list offers to invite that address; when nobody matches anything else, it
 *   says to type an email address. Picking a row puts the account name (or, for an address-book
 *   entry without an account, the email address) into the field and calls onPick; the host's own
 *   button still does the adding, so the role can be chosen first.
 *
 *   WHAT FETCHES AND WHY. The kit renders; it does not fetch. The people come from the libraries on
 *   the page, feature-detected, or from `people` (an array, or a function of the typed text that
 *   answers one). A source that refuses (no session, no contacts:read) adds nobody, and the field
 *   still takes an account name or an email address by hand. The sources are read once, the first
 *   time the field is opened, and refresh() reads them again. They belong to the session that read them:
 *   when another person, or nobody, is signed in, the list closes and the next one reads its own.
 *
 *   WHO IS LEFT OUT. `exclude` (account names or email addresses, or a function answering them)
 *   leaves out the people the block already shows, such as those who hold a role.
 *
 *   KEYBOARD. The field is an ARIA combobox: Down and Up move in the list, Enter picks, Escape
 *   closes. A pointer press on a row keeps the focus in the field.
 * @parts personPicker field · input · suggest · group · pick · invite · note · more
 * @slots personPicker people(q) · exclude() · onPick(person) · onInput(text)
 * @fork personPicker Copying it out means calling AIMEAT.organism.people() and AIMEAT.iam.people() yourself, listing them before anything is typed, matching name, account and email, and offering the email invitation when nobody matches.
 * @use personPicker pick · search
 * @structure personPicker(spec) · gather() · matches() · draw() · keyboard
 * @usage
 *   const pick = AIMEAT.atelier.personPicker({ target: '#who', org: orgId, onPick: (p) => console.log(p) });
 *   pick.input.value; // what to add: an account name or an email address
 *   AIMEAT.atelier.personPicker({ target, people: [{ account: 'bob', displayName: 'Bob' }] });
 * @version-history
 *   v0.86.3 — 2026-12-28 — `org` may be a function, for a form whose workspace the person chooses.
 *   v0.84.0 — 2026-12-26 — The people one person knows are not listed to the next (security review portion 84).
 *   v0.74.0 — 2026-12-11 — Initial: workspaceTeam's invite tab and the members block's add field use it.
 */
import { el, clear, resolve, uid } from './dom.js';
import { tm } from './members-i18n.js';
import { person } from './members-shared.js';
import { accountNow, onPersonChange } from '../_core/account-change.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** How many rows the list shows at once; the rest are counted and found by typing. */
const SHOWN = 8;

const SAMPLE = [
  { account: 'robin', displayName: 'Robin Aho', source: 'member' },
  { account: 'sam', displayName: 'Sam Koski', source: 'member' },
  { account: null, displayName: 'Pia Lind', email: 'pia@example.com', source: 'contact' },
];

/**
 * Lower case without diacritics, so "aho" finds "Åhö" and "jose" finds "José".
 * @param {any} s
 */
function fold(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** The page's AIMEAT namespace, or an empty object. */
function ns() {
  return /** @type {any} */ (window).AIMEAT || {};
}

/**
 * A field that suggests the people the caller knows, and takes a typed account or email too.
 * @param {{ target?: string|Element, org?: string|(() => string), sample?: boolean, value?: string,
 *   placeholder?: string, label?: string, disabled?: boolean, invite?: boolean,
 *   people?: Array<{ account?: string|null, displayName?: string|null, email?: string|null }>|((q: string) => any),
 *   exclude?: string[]|(() => string[]),
 *   onPick?: (p: { account: string|null, displayName: string|null, email: string|null, source: string, invite?: boolean }) => void,
 *   onInput?: (text: string) => void }} spec
 * @returns {{ el: HTMLElement, input: HTMLInputElement, value: () => string, set: (v: string) => void,
 *   refresh: () => Promise<void>, destroy: () => void }}
 */
export function personPicker(spec) {
  const s = spec || {};
  const listId = uid('ak-pp');
  const input = /** @type {HTMLInputElement} */ (el('input', {
    type: 'text', class: 'ak-input ak-mem__name', 'data-ak-part': 'input', autocomplete: 'off',
    placeholder: s.placeholder || tm('members.addPlaceholder'), 'aria-label': s.label || s.placeholder || tm('members.addPlaceholder'),
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': listId,
    disabled: s.disabled ? true : null,
  }));
  if (s.value) input.value = s.value;
  const list = el('ul', { id: listId, class: 'ak-mem__suggest ak-pp__list', 'data-ak-part': 'suggest', role: 'listbox', hidden: true });
  const root = el('div', { class: 'ak-mem__field ak-pp', 'data-ak-part': 'field' }, [input, list]);
  if (s.target) resolve(s.target).appendChild(root);

  /** @type {Array<{ account: string|null, displayName: string|null, email: string|null, source: string }>|null} */
  let known = null;
  let loading = null;
  let active = -1;
  /** @type {Array<{ node: HTMLElement, run: () => void }>} */
  let options = [];
  let alive = true;
  /** True while pick() tells the host's listeners about the new value. */
  let picking = false;
  /** One more each time the people are read anew: an answer to an earlier read is dropped. */
  let reading = 0;
  /** Who picked the value from their list, '' for a value that was typed. */
  let pickedBy = '';
  /** @type {(() => void)|null} */
  let offPerson = null;

  /** The organism whose members were read. @type {string} */
  let readOf = '';
  const orgNow = function () { return String((typeof s.org === 'function' ? s.org() : s.org) || ''); };

  function forget() {
    reading++;
    known = null;
    loading = null;
  }

  /** From the first read on. A picker that was taken off the page without destroy() stops listening here. */
  function followPerson() {
    if (offPerson) return;
    offPerson = onPersonChange(function (next) {
      forget();
      drawing++;
      setOpen(false);
      clear(list);
      options = [];
      // The address of somebody the person before knows; what was typed stays, as in the form around it.
      if (pickedBy && next && next !== pickedBy) put('');
      if (!root.isConnected && offPerson) { offPerson(); offPerson = null; }
    });
  }

  function excluded() {
    const raw = typeof s.exclude === 'function' ? s.exclude() : s.exclude;
    return new Set((Array.isArray(raw) ? raw : []).map(fold));
  }

  /** Every source on the page, read once: members first, then the address book; one row per person. */
  async function gather() {
    const org = readOf = orgNow();
    if (s.sample) return SAMPLE.slice();
    const out = [];
    const seen = new Set();
    const add = function (rows, source) {
      (Array.isArray(rows) ? rows : []).forEach(function (r) {
        if (!r) return;
        const account = r.account ? String(r.account) : null;
        const email = r.email ? String(r.email) : null;
        const id = fold(account || email);
        if (!id || seen.has(id)) return;
        seen.add(id);
        out.push({ account: account, displayName: r.displayName || r.display_name || null, email: email, source: source });
      });
    };
    const lib = ns();
    const reads = [];
    if (Array.isArray(s.people)) add(s.people, 'given');
    if (org && lib.organism && typeof lib.organism.people === 'function') {
      reads.push(Promise.resolve().then(function () { return lib.organism.people(org); })
        .then(function (rows) { return ['member', rows]; }, function () { return ['member', []]; }));
    }
    if (typeof s.people !== 'function' && !Array.isArray(s.people) && lib.iam && typeof lib.iam.people === 'function') {
      reads.push(Promise.resolve().then(function () { return lib.iam.people(); })
        .then(function (rows) { return ['contact', rows]; }, function () { return ['contact', []]; }));
    }
    const done = await Promise.all(reads);
    // Members before the address book, whatever answered first.
    done.sort(function (a, b) { return (a[0] === 'member' ? 0 : 1) - (b[0] === 'member' ? 0 : 1); });
    done.forEach(function (d) { add(d[1], d[0]); });
    return out;
  }

  /** The known people (read on first need), and a host's own search for the typed text. */
  async function candidates(q) {
    // The form's own choice of a workspace changes whose members these are.
    if (loading && orgNow() !== readOf) forget();
    if (!known) {
      if (!loading) {
        followPerson();
        const mine = ++reading;
        loading = gather().then(function (rows) { if (mine === reading) known = rows; }, function () { if (mine === reading) known = []; });
      }
      await loading;
    }
    let rows = /** @type {any[]} */ (known || []);
    if (typeof s.people === 'function') {
      try {
        const more = await s.people(q);
        const have = new Set(rows.map(function (r) { return fold(r.account || r.email); }));
        rows = rows.concat((Array.isArray(more) ? more : []).filter(function (r) {
          return r && !have.has(fold(r.account || r.email));
        }).map(function (r) {
          return { account: r.account || null, displayName: r.displayName || null, email: r.email || null, source: 'given' };
        }));
      } catch (e) {
        // The host's search refused: the known people still show, and the refusal is told.
        console.warn('personPicker: people(q) failed', e);
      }
    }
    return rows;
  }

  /** The rows that match the typed text, leaving out the excluded. */
  function matches(rows, q) {
    const out = excluded();
    const f = fold(q.trim());
    return rows.filter(function (r) {
      if (out.has(fold(r.account)) || out.has(fold(r.email))) return false;
      if (!f) return true;
      return [r.displayName, r.account, r.email].some(function (v) { return v && fold(v).indexOf(f) >= 0; });
    });
  }

  function setOpen(on) {
    list.hidden = !on;
    input.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!on) { active = -1; input.removeAttribute('aria-activedescendant'); }
  }

  function mark(i) {
    options.forEach(function (o, n) {
      o.node.classList.toggle('is-active', n === i);
      o.node.setAttribute('aria-selected', n === i ? 'true' : 'false');
    });
    active = i;
    if (i >= 0 && options[i]) {
      input.setAttribute('aria-activedescendant', options[i].node.id);
      if (typeof options[i].node.scrollIntoView === 'function') options[i].node.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  /** @param {string} value */
  function put(value) {
    input.value = value;
    // The host's own listeners (its button's words) follow the value as if it had been typed; this
    // picker's own listener skips the event, so the list stays closed.
    picking = true;
    try { input.dispatchEvent(new Event('input', { bubbles: true })); } finally { picking = false; }
  }

  function pick(p) {
    put(p.account || p.email || '');
    pickedBy = p.source === 'typed' ? '' : accountNow();
    setOpen(false);
    input.focus();
    if (typeof s.onPick === 'function') s.onPick(p);
  }

  function option(content, run, part) {
    const node = el('li', { id: uid('ak-pp-o'), role: 'option', 'aria-selected': 'false', class: 'ak-mem__pick ak-pp__pick', 'data-ak-part': part, on: {
      // A press on a row must not take the focus out of the field before the click picks it.
      mousedown: function (/** @type {Event} */ e) { e.preventDefault(); },
      click: function () { run(); },
    } }, content);
    options.push({ node: node, run: run });
    return node;
  }

  let drawing = 0;
  async function draw() {
    const mine = ++drawing;
    const q = input.value;
    if (!known && !s.sample) {
      clear(list);
      options = [];
      list.appendChild(el('li', { class: 'ak-pp__note', 'data-ak-part': 'note', role: 'presentation' }, tm('picker.loading')));
      setOpen(true);
    }
    const rows = matches(await candidates(q), q);
    if (mine !== drawing || !alive) return;
    // The field lost the focus while the people were read: no list stays open under it.
    if (document.activeElement !== input) { setOpen(false); return; }
    clear(list);
    options = [];
    const typed = q.trim();
    const shown = rows.slice(0, SHOWN);
    let lastSource = '';
    shown.forEach(function (r) {
      // A heading where the rows change from organism members to the address book; rows a host
      // gave in `people` carry none.
      if (r.source !== lastSource && (r.source === 'member' || r.source === 'contact')) {
        list.appendChild(el('li', { class: 'ak-pp__group', 'data-ak-part': 'group', role: 'presentation' },
          tm(r.source === 'member' ? 'picker.members' : 'picker.contacts')));
      }
      lastSource = r.source;
      list.appendChild(option([
        person(r.account || r.email || '', r.displayName, r.account ? null : r.email),
        r.account ? null : el('span', { class: 'ak-mem__meta' }, tm('members.noAccount')),
      ].filter(Boolean), function () { pick(r); }, 'pick'));
    });
    if (rows.length > SHOWN) {
      list.appendChild(el('li', { class: 'ak-pp__note', 'data-ak-part': 'more', role: 'presentation' }, tm('picker.more', { n: rows.length - SHOWN })));
    }
    const exact = rows.some(function (r) { return fold(r.email) === fold(typed) || fold(r.account) === fold(typed); });
    if (s.invite !== false && EMAIL_RE.test(typed) && !exact) {
      list.appendChild(option(tm('picker.inviteEmail', { email: typed }), function () {
        pick({ account: null, displayName: null, email: typed, source: 'typed', invite: true });
      }, 'invite'));
    } else if (!rows.length) {
      list.appendChild(el('li', { class: 'ak-pp__note', 'data-ak-part': 'note', role: 'presentation' },
        typed ? tm('picker.none', { q: typed }) : tm('picker.empty')));
    }
    setOpen(list.children.length > 0);
    if (typed && options.length) mark(0);
  }

  function open() { if (!input.disabled) draw(); }

  input.addEventListener('focus', open);
  input.addEventListener('click', function () { if (list.hidden) open(); });
  input.addEventListener('input', function () {
    pickedBy = '';
    if (typeof s.onInput === 'function') s.onInput(input.value);
    if (!picking) draw();
  });
  input.addEventListener('blur', function () { setOpen(false); });
  input.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden) { open(); return; }
      if (!options.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      mark((active + step + options.length) % options.length);
    } else if (e.key === 'Enter' && !list.hidden && active >= 0 && options[active]) {
      e.preventDefault();
      options[active].run();
    } else if (e.key === 'Escape' && !list.hidden) {
      e.preventDefault();
      setOpen(false);
    }
  });

  return {
    el: root,
    input: input,
    value: function () { return input.value.trim(); },
    set: function (v) { input.value = v || ''; pickedBy = ''; },
    refresh: function () { forget(); return document.activeElement === input ? draw() : Promise.resolve(); },
    destroy: function () { alive = false; if (offPerson) offPerson(); if (root.parentNode) root.parentNode.removeChild(root); },
  };
}
