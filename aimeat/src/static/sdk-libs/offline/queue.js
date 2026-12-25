/**
 * @file offline/queue.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The waiting changes of an app that works with no connection: an ordered list that
 *   survives a reload, sent in order when the node can be reached.
 *
 *   THE APP SENDS, THE QUEUE DECIDES WHEN. The app gives one function, send(batch). The queue calls
 *   it with the oldest entry and every entry that follows it directly under the same group key (a
 *   record, in most apps), one batch at a time. send answers true when the batch is settled: it
 *   landed, or the node refused it and the app has told the person. The batch then leaves the list.
 *   It answers false, or throws, when there was no answer at all: everything stays, and the queue
 *   tries again when the browser reports a network, on the next push, and once after retryMs.
 *
 *   A CHANGE IS SENT AS THE PERSON WHO MADE IT, OR IT WAITS. Each entry names the account that was
 *   signed in when it was made (spec.by), and spec.may says whether an entry may go out now. An entry
 *   of another account stays in the list and is not sent; the entries that may go are sent past it.
 *
 *   THE LIST BELONGS TO ALL TABS OF THE APP. A tab never writes its own copy of the list over the kept
 *   one: it adds what it pushed and takes out what it settled, on the list that is kept at that moment
 *   (spec.update). One tab sends at a time (spec.lock), and it reads the kept list before it sends, so
 *   a change another tab has sent is not sent again.
 *
 *   NOTHING IS SENT TWICE BY THE QUEUE, BUT A SEND CAN BE CUT. A reload between a send that landed
 *   and the list being saved sends the batch again. Give each change an id the receiver takes once.
 *
 *   THE STORAGE IS HANDED IN. createQueue reads and writes through the load and save it is given,
 *   and learns of the network through the hooks it is given, so the same code runs in a unit test
 *   with a plain object behind it. index.js gives it IndexedDB and the window's events.
 * @structure createQueue(spec) → { ready, push, items, size, drop, flush, on, state, destroy }
 * @usage
 *   const q = createQueue({ load, save, send: (batch) => publish(batch), group: (e) => e.record });
 *   await q.ready;  q.push({ record: 'p1', change: {...} });
 * @version-history
 *   v1.1.0 — 2026-12-25 — An entry names who made it and is sent only as that person (state().held counts the
 *     ones that wait for theirs); two tabs change one list and do not send an entry twice (security
 *     review portion 55).
 *   v1.0.0 — 2026-11-10 — Initial (wish-teht-v-t-todoist-kind-task-app-on-aimeat-with-agents-app-too).
 */

/**
 * One waiting change: `n` its number in the list, `u` its own id (entries kept before v1.1.0 have
 * none), `by` who made it ('' for nobody signed in; missing on an entry kept before v1.1.0).
 * @typedef {{ n?: number, u?: string, by?: string, value: any }} Entry
 */

/**
 * @typedef {Object} QueueSpec
 * @property {() => Promise<{ items?: any[], seq?: number } | null>} load  The kept list, or null.
 * @property {(state: { items: any[], seq: number }) => Promise<any>} save  Keep the list.
 * @property {(change: (kept: any) => { items: any[], seq: number }) => Promise<any>} [update]  Change the
 *   kept list on what is kept at that moment, in one step; rejects when it was not kept. Default:
 *   load, then save.
 * @property {(run: () => Promise<any>) => Promise<any>} [lock]  Run while no other tab sends. Default: run at once.
 * @property {(batch: any[]) => (boolean | Promise<boolean>)} send  Settle one batch; false or a throw means no answer.
 * @property {() => string} [by]  The account signed in now, '' for nobody: kept with each new entry.
 * @property {(entry: Entry) => boolean} [may]  Whether the entry may go out now. Default: always.
 * @property {(entry: any) => string} [group]  Entries that follow each other under one key go out together.
 * @property {() => boolean} [online]  Whether the device reports a network. Default: always true.
 * @property {number} [retryMs]  One delayed try after a send with no answer. Default 20000; 0 turns it off.
 * @property {(fn: () => void, ms: number) => any} [setTimer]  Default setTimeout.
 * @property {(handle: any) => void} [clearTimer]  Default clearTimeout.
 */

/** The entries of a kept list that are whole. */
function entriesOf(kept) {
  return kept && Array.isArray(kept.items) ? kept.items.filter(function (e) { return e && typeof e.n === 'number'; }) : [];
}
/** @param {Entry} e */
function idOf(e) { return e.u || 'n' + e.n; }

/**
 * @param {QueueSpec} spec
 */
export function createQueue(spec) {
  /** The list as this tab last saw it kept. @type {Entry[]} */
  let known = [];
  /** Pushed here and not kept yet. @type {Entry[]} */
  let added = [];
  /** Settled or dropped here and maybe still in the kept list. @type {Set<string>} */
  const gone = new Set();
  let busy = false;
  let reachable = true;
  let closed = false;
  /** @type {any} */
  let retryTimer = null;
  /** @type {Promise<any>} */
  let saving = Promise.resolve();
  /** @type {Array<() => void>} */
  const listeners = [];
  const setTimer = spec.setTimer || function (fn, ms) { return setTimeout(fn, ms); };
  const clearTimer = spec.clearTimer || function (h) { clearTimeout(h); };
  const retryMs = spec.retryMs === undefined ? 20000 : spec.retryMs;
  const update = spec.update || function (change) { return Promise.resolve(spec.load()).then(function (kept) { return spec.save(change(kept)); }); };
  const lock = spec.lock || function (run) { return run(); };
  const may = spec.may || function () { return true; };
  const keyOf = function (entry) { return spec.group ? String(spec.group(entry.value)) : '#' + idOf(entry); };

  /** What waits, oldest first. */
  function all() { return known.concat(added).filter(function (e) { return !gone.has(idOf(e)); }); }
  function tell() { listeners.slice().forEach(function (fn) { fn(); }); }
  /** Writes follow each other, and each one changes the list that is kept, never replaces it. */
  function persist() {
    saving = saving.then(function () {
      const adding = added.slice(), leaving = Array.from(gone);
      let next = { items: /** @type {any[]} */ ([]), seq: 0 };
      return Promise.resolve(update(function (kept) {
        const had = entriesOf(kept), out = new Set(leaving);
        const there = new Set(had.map(idOf));
        let seq = Math.max((kept && Number(kept.seq)) || 0, had.reduce(function (m, e) { return Math.max(m, e.n); }, 0));
        next = {
          items: had.concat(adding.filter(function (e) { return !there.has(idOf(e)); }).map(function (e) { return Object.assign({}, e, { n: ++seq }); }))
            .filter(function (e) { return !out.has(idOf(e)); }),
          seq: seq,
        };
        return next;
      })).then(function () {
        known = next.items;
        added = added.filter(function (e) { return adding.indexOf(e) < 0; });
        leaving.forEach(function (id) { gone.delete(id); });
      });
    }).then(null, function (err) { console.warn('[aimeat-offline] the waiting changes were not kept:', err && err.message); });
    return saving;
  }

  const ready = Promise.resolve().then(function () { return spec.load(); }).then(function (kept) {
    // Entries pushed before the kept list was read come after it.
    known = entriesOf(kept);
    if (known.length) tell();
  }, function (err) {
    console.warn('[aimeat-offline] the kept changes could not be read:', err && err.message);
  });

  /** The list as it is kept now, after this tab's own writes: another tab may have sent some of it. */
  function readAgain() {
    return saving.then(function () { return spec.load(); }).then(function (kept) { known = entriesOf(kept); }, function (err) {
      console.warn('[aimeat-offline] the kept changes could not be read again:', err && err.message);
    });
  }

  function retryLater() {
    if (!retryMs || closed) return;
    clearTimer(retryTimer);
    retryTimer = setTimer(function () { retryTimer = null; flush(); }, retryMs);
  }

  /**
   * Send what waits and may go, oldest first. Answers true when the list is empty at the end, false
   * when a batch got no answer (or the device reports no network) or a change waits for another account.
   * @returns {Promise<boolean>}
   */
  function flush() {
    if (closed) return Promise.resolve(false);
    if (busy) return Promise.resolve(all().length === 0);
    if (!all().length) return Promise.resolve(true);
    if (!all().some(may)) return Promise.resolve(false);
    if (spec.online && !spec.online()) {
      if (reachable) { reachable = false; tell(); }
      return Promise.resolve(false);
    }
    busy = true;
    /** Answers true when everything that may go is settled. */
    function next() {
      // Asked again before each batch: the account can change while one is out.
      const going = all().filter(may);
      if (!going.length || closed) return Promise.resolve(true);
      const key = keyOf(going[0]), batch = [];
      for (let i = 0; i < going.length && keyOf(going[i]) === key; i++) batch.push(going[i]);
      return Promise.resolve(spec.send(batch.map(function (e) { return e.value; }))).then(function (settled) {
        if (!settled) return false;
        batch.forEach(function (e) { gone.add(idOf(e)); });
        reachable = true;
        return persist().then(function () { tell(); return next(); });
      });
    }
    return Promise.resolve().then(function () { return lock(function () { return readAgain().then(next); }); }).then(null, function (err) {
      console.warn('[aimeat-offline] a send failed without an answer:', err && err.message);
      return false;
    }).then(function (settled) {
      busy = false;
      if (!settled) { reachable = false; retryLater(); }
      tell();
      return !!settled && all().length === 0;
    });
  }

  return {
    /** Resolves when the kept list has been read. push() before it is safe. */
    ready: ready,
    /**
     * Add one change at the end, keep the list, and try to send.
     * @param {any} value  The change, as plain data the browser can store.
     * @returns {Promise<any>} Resolves when the list is kept.
     */
    push: function (value) {
      /** @type {Entry} */
      const entry = { u: Date.now().toString(36) + Math.random().toString(36).slice(2, 10), value: value };
      if (spec.by) entry.by = spec.by();
      added.push(entry);
      const kept = ready.then(persist);
      tell();
      ready.then(flush);
      return kept;
    },
    /** The waiting changes, oldest first. */
    items: function () { return all().map(function (e) { return e.value; }); },
    size: function () { return all().length; },
    /**
     * Take out every waiting change the test picks (a change that depended on a refused one).
     * @param {(value: any) => boolean} test
     * @returns {number} How many left.
     */
    drop: function (test) {
      const out = all().filter(function (e) { return test(e.value); });
      out.forEach(function (e) { gone.add(idOf(e)); });
      if (out.length) { ready.then(persist); tell(); }
      return out.length;
    },
    flush: function () { return ready.then(flush); },
    /**
     * Hear every change of the list or of its state.
     * @param {() => void} fn
     * @returns {() => void} Stop hearing.
     */
    on: function (fn) {
      listeners.push(fn);
      return function () { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    },
    /**
     * waiting: how many changes wait; held: how many of them wait for the person who made them to sign
     * in; busy: a send is running; reachable: the last send got an answer.
     */
    state: function () {
      const now = all();
      return { waiting: now.length, held: now.filter(function (e) { return !may(e); }).length, busy: busy, reachable: reachable };
    },
    /** The device reports a network again, or lost it: index.js calls these from the window's events. */
    networkChanged: function (on) {
      if (!on) { if (reachable) { reachable = false; tell(); } return; }
      ready.then(flush);
    },
    /** Stop sending and forget the timers. The kept list stays. */
    destroy: function () { closed = true; clearTimer(retryTimer); listeners.length = 0; },
  };
}
