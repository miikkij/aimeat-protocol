/**
 * @file living/permission.js
 * @description MAY THIS DOCUMENT ACT IN THE READER'S NAME. A trigger gives a task to one of the
 *   reader's agents or sends the document's values to an address, and a decide node uses the reader's
 *   decision model. All of it happens by itself, as the signed-in person. In a document that somebody
 *   else wrote, that person has agreed to none of it by opening the page, so they are asked once, and
 *   the question names every recipient.
 *
 *   WHOSE DOCUMENT IT IS, in this order:
 *   1. The app says so: mount(host, record, { author }) with the full name of the writer. The reader's
 *      own name, or the name of one of their agents, is their own document and is not asked about.
 *      A record's own claim about its writer is never read, because the writer wrote that too.
 *   2. The app says nothing: the record is compared with the one the reader's own memory holds under
 *      the document's `key`. The same document there is their own, and it works without a question.
 *   3. Anything else is asked about.
 *
 *   WHAT IS REMEMBERED is a set of recipients per document, in the reader's own memory under
 *   `living.permissions`, so it holds on every device, and the reader or their AI can read and delete
 *   it. When that write is refused (an app without memory:write) it stays in this browser. A new
 *   recipient is a new question. A document with a named writer is known by the writer and its key;
 *   one without is known by its text, so another document cannot use the answer.
 *
 *   A HOST THAT DOES THE SENDING ITSELF IS NOT ASKED FOR. With `hooks.transport` or `decide` handed to
 *   mount(), the app makes that call and answers for it.
 * @structure recipientKey(target) · createPermission(spec) → { start, may, grant, refused, state,
 *   withdraw, forget, destroy }
 * @usage
 *   const permission = createPermission({ doc, langs, author, onChange });
 *   if ((await permission.may('agent:helper')) !== 'no') send();
 * @version-history
 *   v0.9.0 — 2026-12-25 — Initial (security review portion 57, decisions).
 */
import { accountNow } from '../_core/account-change.js';
import { el, kit } from './dom.js';
import { say, fill } from './hooks-words.js';
import { textOf } from './i18n.js';

/** The reader's memory record that holds the answers. */
export const PERMISSIONS_KEY = 'living.permissions';
/** The one recipient that is not a trigger's target. */
export const DECIDE = 'decide';

/** How many documents one person's record remembers, the newest first. */
const KEPT_DOCS = 200;
/** How many times a write is tried when another tab wrote the record in between. */
const TRIES = 5;
/** How long Allow takes no pointer press: the document chooses when the question opens. */
const PRESS_PAUSE_MS = 500;

/** A trigger's target as one word: who gets the message. */
export function recipientKey(target) {
  const t = target || {};
  return String(t.kind) === 'agent' ? 'agent:' + String(t.agent || '') : 'url:' + String(t.url || '');
}

/** The signed-in session, or null. */
function sessionNow() {
  const ns = /** @type {any} */ (window).AIMEAT;
  return (ns && ns.auth && typeof ns.auth.getSession === 'function' && ns.auth.getSession()) || null;
}

/** The person behind a full name: an agent's name ends in its owner's. An outside app is nobody's agent. */
function personOf(name) {
  const full = String(name || '').trim();
  if (full.indexOf('eco:') === 0) return '';
  return full.slice(full.lastIndexOf('#') + 1);
}

/** The model of a stored value: the record itself, or a record that an app keeps one level down. */
function recordIn(value, matches) {
  const list = value && typeof value === 'object' ? [value].concat(Object.keys(value).map(function (k) { return value[k]; })) : [];
  return list.some(function (v) { return !!(v && typeof v === 'object' && v.model && v.model.nodes && matches(v)); });
}

/** One text for one content, whatever order the fields were written in. */
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

/** A value with its numbers left out: the texts and their places in it, and null for no text at all. */
function textsOf(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  const keys = Object.keys(value).filter(function (k) { return textsOf(value[k]) !== null || (isNaN(Number(k)) && !Array.isArray(value)); });
  return keys.length ? keys.sort().map(function (k) { return [k, textsOf(value[k])]; }) : null;
}

/**
 * What the document says and does, as one text. A number is left out: a person moves a slider and
 * reads the same document. A text is kept, also one inside a list, because a text is what an agent
 * would be told.
 */
function contentOf(doc) {
  const nodes = ((doc || {}).model || {}).nodes || {};
  const out = Object.keys(nodes).sort().map(function (id) {
    const node = Object.assign({}, nodes[id]);
    node.value = textsOf(node.value);
    return [id, node];
  });
  return stable([doc.title, out]);
}

/** A SHA-256 in hex, or '' on a page where the browser has none (plain http). */
async function digest(text) {
  if (!(globalThis.crypto && crypto.subtle)) return '';
  try {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  } catch (/** @type {any} */ e) {
    console.warn('[aimeat-living] the document could not be told apart, so its permission holds on this page only:', (e && e.message) || e);
    return '';
  }
}

/** One question at a time on the page: the next waits for this one to close. */
let turn = Promise.resolve();

/**
 * The permission of one mounted document.
 * @param {{ doc: any, langs?: () => string[], author?: string, hostSends?: boolean,
 *   hostDecides?: boolean, onChange?: () => void }} spec
 */
export function createPermission(spec) {
  const doc = spec.doc || {};
  const langs = typeof spec.langs === 'function' ? spec.langs : function () { return []; };
  const author = String(spec.author || '').trim();
  let destroyed = false;
  /** The document as it was opened. A later edit in a gear is still an edit of this document. */
  const opened = contentOf(doc);

  /** What is known about the person who is signed in now. Replaced when another one comes. */
  let mine = fresh('');
  function fresh(who) {
    return { who: who, own: false, allowed: new Set(), refused: new Set(), loading: null, asking: null, close: null, writing: Promise.resolve() };
  }
  function current() {
    const who = accountNow() || (sessionNow() ? '?' : '');
    if (mine.who !== who) { drop(mine); mine = fresh(who); }
    return mine;
  }
  function drop(st) { if (st.close) st.close(); }
  function changed() { if (spec.onChange && !destroyed) spec.onChange(); }

  /** Whether the host makes this kind of call itself. */
  function byHost(key) { return key === DECIDE ? !!spec.hostDecides : !!spec.hostSends; }

  /** Every recipient the record names now, each once. A trigger that is switched off tells nobody. */
  function needs() {
    const nodes = (doc.model || {}).nodes || {};
    const out = [];
    const add = function (key) { if (!byHost(key) && out.indexOf(key) < 0) out.push(key); };
    const sends = !(doc.hooks && doc.hooks.enabled === false);
    for (const id of Object.keys(nodes)) {
      const node = nodes[id] || {};
      if (String(node.type) === 'trigger' && sends && node.enabled !== false) add(recipientKey(node.target));
      if (String(node.type) === 'decide') add(DECIDE);
    }
    return out;
  }

  /** What the answers are kept under, or '' when this page cannot tell documents apart. */
  async function nameOfDoc() {
    if (author && doc.key) return 'by:' + author + '|' + String(doc.key);
    const hash = await digest(opened);
    return hash ? 'text:' + hash : '';
  }

  /** The record under one of the reader's own keys: { value, version }, and null when it cannot be read. */
  async function readKey(key) {
    const session = sessionNow();
    if (!session || typeof session.fetch !== 'function') return null;
    const res = await session.fetch('/v1/memory/' + encodeURIComponent(key) + '?soft=1');
    if (!res || !res.ok) return res && res.error && res.error.code === 'NOT_FOUND' ? { value: null, version: 0 } : null;
    const d = res.data || {};
    if (d.exists === false || d.value == null) return { value: null, version: 0 };
    return { value: d.value, version: typeof d.version === 'number' ? d.version : 0 };
  }

  function localKey(who) { return 'aimeat:' + PERMISSIONS_KEY + ':' + who; }
  function readLocal(who) {
    try { return JSON.parse(localStorage.getItem(localKey(who)) || 'null'); } catch (/** @type {any} */ e) {
      console.warn('[aimeat-living] the permission kept in this browser could not be read, so the document asks again:', (e && e.message) || e);
      return null;
    }
  }
  function allowedIn(value, name) {
    const docs = value && typeof value === 'object' && value.docs && typeof value.docs === 'object' ? value.docs : {};
    const one = name && Object.prototype.hasOwnProperty.call(docs, name) ? docs[name] : null;
    return one && Array.isArray(one.allow) ? one.allow.map(String) : [];
  }

  /** Read once per person whose document this is and what they have allowed. */
  function load(st) {
    if (st.loading) return st.loading;
    st.loading = (async function () {
      if (author) {
        if (personOf(author) === st.who) { st.own = true; return; }
      } else if (doc.key) {
        const kept = await readKey(String(doc.key));
        if (kept && recordIn(kept.value, function (v) { return contentOf(v) === opened; })) { st.own = true; return; }
      }
      const name = await nameOfDoc();
      const stored = await readKey(PERMISSIONS_KEY);
      for (const key of allowedIn(stored && stored.value, name).concat(allowedIn(readLocal(st.who), name))) st.allowed.add(key);
    }()).catch(function (/** @type {any} */ e) {
      // Not known is not allowed: the person is asked, and the next call reads again.
      st.loading = null;
      console.warn('[aimeat-living] the earlier permission of this document could not be read:', (e && e.message) || e);
    });
    return st.loading;
  }

  /** The record with this document's answer in it, the newest documents only. */
  function withAnswer(value, name, allow) {
    const docs = Object.assign({}, value && typeof value === 'object' && value.docs);
    delete docs[name];
    const rest = Object.keys(docs)
      .sort(function (a, b) { return String((docs[b] || {}).at || '').localeCompare(String((docs[a] || {}).at || '')); })
      .slice(0, KEPT_DOCS - 1);
    const out = {};
    if (allow.length) {
      out[name] = {
        title: String(textOf(doc.title, langs()) || doc.key || '').slice(0, 120), author: author.slice(0, 200),
        allow: allow, at: new Date().toISOString(),
      };
    }
    for (const id of rest) out[id] = docs[id];
    return { docs: out };
  }

  /**
   * Write ONE change to this person's record: recipients added, or everything of this document removed.
   * Each try applies the change to the record as it is now, so another tab's answer or withdrawal stands.
   * @param {any} st @param {{ add?: string[], clear?: boolean }} change
   */
  async function write(st, change) {
    const session = sessionNow();
    const name = await nameOfDoc();
    if (!name || !session || mine !== st) return;
    const here = allowedIn(readLocal(st.who), name);
    if (change.clear && here.length) keepLocal(st.who, name, []);
    const add = change.clear ? [] : here.concat(change.add || []);
    for (let i = 0; i < TRIES; i++) {
      const at = await readKey(PERMISSIONS_KEY);
      if (mine !== st) return;
      if (!at) break;
      const have = allowedIn(at.value, name);
      const next = change.clear ? [] : Array.from(new Set(have.concat(add)));
      let done = next.length === have.length;
      if (!done) {
        const res = await session.fetch('/v1/memory', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key: PERMISSIONS_KEY, value: withAnswer(at.value, name, next), visibility: 'private', expected_version: at.version,
          }),
        });
        done = !!(res && res.ok);
        if (!done && !(res && res.error && res.error.code === 'VERSION_CONFLICT')) break;
      }
      if (done) {
        // The record holds the answer now. One of this browser alone would outlive a withdrawal elsewhere.
        if (here.length && !change.clear) keepLocal(st.who, name, []);
        return;
      }
    }
    if (mine !== st) return;
    if (change.clear) {
      throw Object.assign(new Error('The permission of this document is still in the memory record ' + PERMISSIONS_KEY
        + ', because this page could not change that record.'), { code: 'NOT_WITHDRAWN' });
    }
    keepLocal(st.who, name, Array.from(new Set(add)));
  }
  function keepLocal(who, name, allow) {
    localStorage.setItem(localKey(who), JSON.stringify(withAnswer(readLocal(who), name, allow)));
  }

  /** One write at a time and in the order of the person's presses: a withdrawal follows the Allow before it. */
  function inOrder(st, change) {
    const run = st.writing.then(function () { return write(st, change); });
    // The next write waits for this one to end either way. A failure goes to whoever asked for the write.
    st.writing = Promise.allSettled([run]);
    return run;
  }
  function save(st, keys) {
    return inOrder(st, { add: keys }).catch(function (/** @type {any} */ e) {
      console.warn('[aimeat-living] the permission holds on this page only, because it could not be stored:', (e && e.message) || e);
    });
  }

  /** One recipient as the question says it. */
  function lineFor(key) {
    if (key === DECIDE) return say('ask.decide', langs());
    const at = key.indexOf(':');
    return fill(say(key.slice(0, at) === 'agent' ? 'ask.agent' : 'ask.url', langs()), { to: key.slice(at + 1) || '–' });
  }

  /** Show the question about `keys`. Answers true for Allow; Not now, Escape and a sign-out are false. */
  function question(st, keys) {
    const k = kit();
    if (!k || typeof k.dialog !== 'function') return Promise.resolve(false);
    return new Promise(function (done) {
      const sends = keys.some(function (key) { return key !== DECIDE; });
      const title = String(textOf(doc.title, langs()) || doc.key || '');
      let ready = false;
      let pause;
      const handle = k.dialog({
        title: say('ask.title', langs()),
        body(host) {
          host.classList.add('ak-living__dialog', 'ak-living__ask');
          host.appendChild(el('p', { text: fill(say('ask.document', langs()), { title: title || '–' }) }));
          host.appendChild(el('p', { text: author ? fill(say('ask.author', langs()), { author: author }) : say('ask.noAuthor', langs()) }));
          host.appendChild(el('p', { text: say('ask.lead', langs()) }));
          host.appendChild(el('ul', { class: 'ak-living__ask-list' }, keys.map(function (key) { return el('li', { text: lineFor(key) }); })));
          if (sends) host.appendChild(el('p', { text: say('ask.values', langs()) }));
          host.appendChild(el('p', { class: 'ak-living__dialog-hint', text: say('ask.once', langs()) }));
        },
        actions: [
          { id: 'not-now', label: say('ask.notNow', langs()), tone: 'ghost' },
          { id: 'allow', label: say('ask.allow', langs()), tone: 'primary' },
        ],
        onClose(reason) { clearTimeout(pause); st.close = null; done(reason === 'allow'); },
      });
      st.close = function () { handle.close('gone'); };
      const allow = handle.el && handle.el.querySelector ? handle.el.querySelector('[data-ak-action="allow"]') : null;
      if (!allow) return;
      const wait = function () {
        clearTimeout(pause);
        ready = false;
        allow.setAttribute('aria-disabled', 'true');
        pause = setTimeout(function () { ready = true; allow.setAttribute('aria-disabled', 'false'); }, PRESS_PAUSE_MS);
      };
      wait();
      // A press meant for something under the question does not count. `detail` is 0 for the keyboard.
      handle.el.addEventListener('click', function (/** @type {any} */ e) {
        if (ready || !(e.detail > 0) || !(e.target && allow.contains(e.target))) return;
        e.stopPropagation();
        e.preventDefault();
        wait();
      }, true);
    });
  }

  /** Ask about everything that is not allowed yet, in the page's turn. One question per document. */
  function ask(st, key) {
    if (st.asking) return st.asking;
    const show = async function () {
      if (destroyed || current() !== st) return;
      const keys = needs().filter(function (k) { return !st.allowed.has(k); });
      if (keys.indexOf(key) < 0 && !st.allowed.has(key)) keys.push(key);
      if (!keys.length) return;
      const yes = await question(st, keys);
      if (destroyed || current() !== st) return;
      for (const one of keys) { (yes ? st.allowed : st.refused).add(one); if (yes) st.refused.delete(one); }
      if (yes) save(st, keys);
      changed();
    };
    const run = turn.then(show);
    turn = run.catch(function (/** @type {any} */ e) { console.warn('[aimeat-living] the question could not be shown:', (e && e.message) || e); });
    st.asking = turn.then(function () { st.asking = null; });
    return st.asking;
  }

  /**
   * Whether the document may act towards this recipient: 'yes', 'no', or 'asked' when the person
   * has just allowed it (what waited behind the question is then old news but for the last).
   * A guest gets 'yes', because every call of a guest is refused in words further on.
   * @param {string} key @param {boolean} [press]  a person's own press asks again after "Not now"
   * @returns {Promise<'yes'|'no'|'asked'>}
   */
  async function may(key, press) {
    if (byHost(key)) return 'yes';
    const st = current();
    if (!st.who) return 'yes';
    await load(st);
    if (destroyed || current() !== st) return 'no';
    if (st.own || st.allowed.has(key)) return 'yes';
    if (st.refused.has(key) && !press) return 'no';
    st.refused.delete(key);
    while (!st.allowed.has(key) && !st.refused.has(key)) {
      await ask(st, key);
      if (destroyed || current() !== st) return 'no';
    }
    return st.allowed.has(key) ? 'asked' : 'no';
  }

  return {
    may: may,

    /** Read the earlier answer while the document mounts, so that the first message does not wait. */
    start() { const st = current(); if (st.who && needs().length) load(st); },

    /** The reader wrote this recipient into the document themselves, in the gear's dialog. */
    async grant(key) {
      const st = current();
      if (!st.who || byHost(key)) return;
      await load(st);
      if (st.own || current() !== st) return;
      st.allowed.add(key);
      st.refused.delete(key);
      changed();
      await save(st, [key]);
    },

    /** Whether this person said "Not now" to this recipient on this page. */
    refused(key) { return current().refused.has(key); },

    /** What holds now, for a host that shows it. */
    state() {
      const st = current();
      return {
        own: st.own, needs: needs(), allowed: Array.from(st.allowed), refused: Array.from(st.refused),
      };
    },

    /**
     * Forget what this person allowed for this document. The next message asks again. Rejects with the code
     * NOT_WITHDRAWN when the record could not be changed, because the answer then still holds elsewhere.
     */
    async withdraw() {
      const st = current();
      if (!st.who) return;
      await load(st);
      if (current() !== st) return;
      st.allowed.clear();
      changed();
      await inOrder(st, { clear: true });
    },

    /** Another account is on the page: an open question closes, and nothing of the last one holds. */
    forget() { current(); changed(); },

    destroy() { destroyed = true; drop(mine); },
  };
}
