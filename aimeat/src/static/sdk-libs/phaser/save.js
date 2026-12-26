/**
 * @file phaser/save.js
 * @description ONE memory key per player, for a Phaser game on this node. `saves(spec)` returns a
 *   small store holding the whole save file: the player's name, their settings, every level's
 *   unlock/stars/best, the recent session scores and an inventory bag. It is one record because the
 *   node's budget says so: 1024 kB per value and 1000 keys per principal, so a key per score would
 *   fill a person's whole allowance inside a year of playing.
 *
 *   GUEST IS THE FLOOR. A page with no AIMEAT on it still gets a working store: the state lives in
 *   localStorage under 'ak.phaser.<key>' and every method behaves the same. Nothing here throws
 *   because the person is signed out, and nothing here asks them to sign in.
 *
 *   THE GUEST FILE IS NOT LOST AT SIGN-IN. The first load after a person signs in merges what they
 *   played as a guest into what the node holds: the higher best wins, unlocked levels are unioned,
 *   stars and per-level bests take the higher of the two. The guest copy is then cleared, so the
 *   merge happens exactly once.
 *
 *   A SAVE BELONGS TO THE PLAYER WHO MADE IT. The store remembers whose state it holds, and writes
 *   it only while that account is the one signed in. When the account changes, by an event of
 *   AIMEAT.auth or found at the next write, the store sets the old state aside, starts the new
 *   player from an empty one, reads their save and reports it through onChange. What a signed-in
 *   player's account has not taken yet (a refused write, a change of account inside the write
 *   window) waits in the browser under that account's own name and is folded in at their next load.
 *
 *   THE LEADERBOARD IS A SECOND, PUBLIC RECORD, or a row of the app's own board. The save itself stays private. A small subset of it
 *   (name, best, level, updated by default) is written to the public key '<app>.score', which is
 *   what `leaderboard()` reads back across players. What goes in that subset is the app's choice
 *   through `spec.public`, so a game never publishes more of a save than it meant to. With
 *   `spec.board` the subset is a row of that row space of the app's own space instead: the app owns
 *   the board, every player reads it without a sign-in, and the node keeps each player's best.
 * @structure helpers (the AIMEAT handles, browser copies, state shaping, version gating, merging) ·
 *   saves(spec): the player (adopt), building load/get/set/save/levels/score/settings/isGuest/
 *   onChange/onPlayerChange/leaderboard/destroy
 * @usage
 *   const store = AIMEAT.phaser.saves({ app: 'ridge', version: 2, defaults: { best: 0 } });
 *   const state = await store.load();
 *   store.levels.unlock('2-1');
 *   if (store.levels.best('2-1', 4200)) store.score(4200);
 *   const top = await store.leaderboard({ limit: 10 });
 * @version-history
 *   v1.5.0 - 2026-12-26 - onPlayerChange(): the store says that the player changed, so the modules that
 *     hold a part of the save themselves drop the former account's part (security review portion 84).
 *   v1.4.0 - 2026-12-24 - The state is bound to the player it was read for: a change of account no
 *     longer writes one player's progress to the next one's account, and the guest copy holds a
 *     guest's play only. A save the node could not read is read again before anything replaces it.
 *   v1.3.0 - 2026-12-08 - `spec.board` names a row space of the app's own space (AIMEAT.appSpace.rows):
 *     the public subset is appended there, one row per player with the higher best kept by the node,
 *     and leaderboard() reads it best first, also for a guest. Without it, the public key as before.
 *   v1.2.0 - 2026-12-08 - leaderboard() reads every player's public score with AIMEAT.data.discover()
 *     instead of the memory search, which reads only the caller's own records, so the board had
 *     shown each player their own score alone. A guest gets an empty board without a request.
 *   v1.1.0 - 2026-09-02 - The public row's level falls back to the count of unlocked levels, which
 *     the library maintains, instead of a field nothing set.
 *   v1.0.0 - 2026-09-02 - Initial: the one-key save store, guest mode, the sign-in merge, the
 *     public score subset and the leaderboard read.
 */

import { onAccountChange } from '../_core/account-change.js';

/** Where a guest's save file lives in the browser. A signed-in player's waiting copy adds '@account'. */
const GUEST_PREFIX = 'ak.phaser.';

/** How long a burst of writes is collected before one goes out. */
const DEBOUNCE_MS = 300;

/** How many finished session scores a save file keeps. Old ones are worth less than the budget. */
const SCORES_KEPT = 20;

/**
 * @typedef {Object} LevelRecord
 * @property {boolean} unlocked  Whether the player may enter this level.
 * @property {number} stars      Best star rating earned, 0 upward.
 * @property {number} best       Best score on this level.
 */

/**
 * The save file. The six named fields are always present; `spec.defaults` adds whatever else the
 * game keeps, and the store never removes a field it did not put there.
 * @typedef {{ version: number, profile: { name: string }, settings: Record<string, any>,
 *   levels: Record<string, LevelRecord>, scores: number[], inventory: Record<string, any>,
 *   [k: string]: any }} SaveState
 */

/**
 * One row of the public board.
 * One row of the public board. `mine` is true on the signed-in player's own row; `owner` is the
 * player's account on the memory board and empty on a row space, which tells a reader only `mine`.
 * @typedef {{ owner: string, name: string, best: number, level: any, updated: string, mine?: boolean }} BoardRow
 */

/**
 * What `saves()` was given. Only `app` and `version` are required.
 * @typedef {Object} SaveSpec
 * @property {string} app                        The app's key prefix, for example 'ridge'.
 * @property {string} [key]                      The private key. Default: app + '.save'.
 * @property {number} version                    The shape's version, for the migration gate.
 * @property {Record<string, any>} [defaults]     Extra fields a fresh save starts with.
 * @property {(old: any, fromVersion: number) => any} [migrate]  Older shape to this one.
 * @property {(state: SaveState) => Record<string, any>} [public]  The public subset.
 * @property {string} [board]                    A row space of the app's own space for the board
 *   (AIMEAT.appSpace.rows), declared in the data map as { name, audience: 'public', append: 'users',
 *   onePerUser: true, rankBy: 'best', keep: 'higher' }. Without it, the public key '<app>.score'.
 * @property {'auto'} [storage]                  Reserved. Only 'auto' is understood today.
 */

/** The board's row space (AIMEAT.appSpace.rows), when the spec names one and the page can reach it. */
function boardRows(spec) {
  const root = typeof window !== 'undefined' ? /** @type {any} */ (window).AIMEAT : null;
  const space = root && root.appSpace;
  if (!spec.board || !space || typeof space.rows !== 'function' || typeof space.id !== 'function' || !space.id()) return null;
  return space.rows(spec.board);
}

/** The memory library, when the page loaded one. */
function dataLib() {
  const root = typeof window !== 'undefined' ? /** @type {any} */ (window).AIMEAT : null;
  return root && root.data ? root.data : null;
}

/** The signed-in session, or null for a guest. Never throws, whatever the auth library does. */
function currentSession() {
  const root = typeof window !== 'undefined' ? /** @type {any} */ (window).AIMEAT : null;
  const auth = root && root.auth;
  if (!auth || typeof auth.getSession !== 'function') return null;
  try {
    return auth.getSession() || null;
  } catch (err) {
    console.warn('[aimeat-phaser] auth.getSession failed, continuing as a guest:', err);
    return null;
  }
}

/** The account the page is signed in as, or '' for a guest. */
function currentPlayer() {
  const s = currentSession();
  return s ? String(s.ghii || s.owner || 'signed-in') : '';
}

/** A save file in this browser, or null. @param {string} at */
function readCopy(at) {
  try {
    const raw = localStorage.getItem(at);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.warn('[aimeat-phaser] the save in this browser could not be read:', err);
    return null;
  }
}

/** Keep a save file in this browser. Returns the text it wrote. @param {string} at @param {any} value */
function writeCopy(at, value) {
  const text = JSON.stringify(value);
  try {
    localStorage.setItem(at, text);
  } catch (err) {
    console.warn('[aimeat-phaser] the save could not be written to this browser:', err);
  }
  return text;
}

/** Remove a save file from this browser; with `only`, not when it holds something else by now. */
function clearCopy(at, only) {
  try {
    if (only === undefined || localStorage.getItem(at) === only) localStorage.removeItem(at);
  } catch (err) {
    console.warn('[aimeat-phaser] the save in this browser could not be cleared:', err);
  }
}

/** A number, or 0 for anything that is not one. */
function num(v) {
  return typeof v === 'number' && isFinite(v) ? v : 0;
}

/**
 * A fresh save file for this spec. The defaults are copied to the bottom: a game changes its state in
 * place, and a shared object would carry one player's changes into the next player's fresh file.
 */
function baseState(spec) {
  return /** @type {SaveState} */ (Object.assign({
    version: spec.version,
    profile: { name: '' },
    settings: {},
    levels: {},
    scores: [],
    inventory: {},
  }, JSON.parse(JSON.stringify(spec.defaults || {}))));
}

/** Put back any of the six named fields a stored file is missing. */
function normalize(state, spec) {
  const s = /** @type {SaveState} */ (state && typeof state === 'object' ? state : {});
  if (typeof s.version !== 'number') s.version = spec.version;
  if (!s.profile || typeof s.profile !== 'object') s.profile = { name: '' };
  if (typeof s.profile.name !== 'string') s.profile.name = '';
  if (!s.settings || typeof s.settings !== 'object') s.settings = {};
  if (!s.levels || typeof s.levels !== 'object') s.levels = {};
  if (!Array.isArray(s.scores)) s.scores = [];
  if (!s.inventory || typeof s.inventory !== 'object') s.inventory = {};
  return s;
}

/**
 * The version gate. An older file goes through `migrate`; a newer one is kept exactly as it is and
 * says so, because a build that downgrades a save silently is how a player loses a season.
 * @param {any} stored
 * @param {SaveSpec} spec
 * @returns {SaveState|null}
 */
function applyVersion(stored, spec) {
  if (!stored || typeof stored !== 'object') return null;
  const from = typeof stored.version === 'number' ? stored.version : 0;
  if (from === spec.version) return stored;
  if (from > spec.version) {
    console.warn('[aimeat-phaser] the save is version ' + from + ' and this build expects '
      + spec.version + '. Keeping it untouched.');
    return stored;
  }
  if (typeof spec.migrate === 'function') {
    let next;
    try {
      next = spec.migrate(stored, from);
    } catch (err) {
      console.warn('[aimeat-phaser] migrate() failed, keeping the stored save as it is:', err);
      next = null;
    }
    if (next && typeof next === 'object') {
      const out = Object.assign({}, next);
      out.version = spec.version;
      return /** @type {SaveState} */ (out);
    }
  }
  const kept = Object.assign({}, stored);
  kept.version = spec.version;
  return /** @type {SaveState} */ (kept);
}

/** Merge two level maps: unlocked is a union, stars and best take the higher. */
function mergeLevels(remote, guest) {
  const out = /** @type {Record<string, LevelRecord>} */ (Object.assign({}, remote || {}));
  const from = guest || {};
  for (const id in from) {
    const g = from[id] || {};
    const r = out[id] || { unlocked: false, stars: 0, best: 0 };
    out[id] = {
      unlocked: !!(r.unlocked || g.unlocked),
      stars: Math.max(num(r.stars), num(g.stars)),
      best: Math.max(num(r.best), num(g.best)),
    };
  }
  return out;
}

/**
 * Fold a guest file into the file the node holds. The node's copy is the base, because that is the
 * one the player has been building on other devices; the guest copy only ever raises a number or
 * opens a level.
 * @param {SaveState} remote
 * @param {SaveState} guest
 * @returns {SaveState}
 */
function mergeGuest(remote, guest) {
  const out = /** @type {SaveState} */ (Object.assign({}, guest, remote));
  out.profile = { name: remote.profile.name || guest.profile.name || '' };
  out.settings = Object.assign({}, guest.settings, remote.settings);
  out.inventory = Object.assign({}, guest.inventory, remote.inventory);
  out.levels = mergeLevels(remote.levels, guest.levels);
  out.best = Math.max(num(remote.best), num(guest.best));
  const scores = remote.scores.concat(guest.scores).filter(function (n) { return typeof n === 'number'; });
  scores.sort(function (a, b) { return b - a; });
  out.scores = scores.slice(0, SCORES_KEPT);
  return out;
}

/** The default public subset: enough for a board row and nothing else. */
function defaultPublic(state) {
  return {
    name: state.profile.name || '',
    best: num(state.best),
    // The level a board row shows: the app's own `state.level` when it keeps one, else how many
    // levels this player has unlocked, which the library does maintain.
    level: state.level != null ? state.level
      : Object.keys(state.levels || {}).filter(function (k) { return state.levels[k] && state.levels[k].unlocked; }).length,
    updated: new Date().toISOString(),
  };
}

/**
 * Build the save store for one game.
 *
 * @param {SaveSpec} spec
 * @returns {{
 *   load: () => Promise<SaveState>,
 *   get: () => SaveState,
 *   set: (patch: Record<string, any>) => SaveState,
 *   save: () => Promise<void>,
 *   levels: {
 *     unlock: (id: any) => boolean,
 *     isUnlocked: (id: any) => boolean,
 *     stars: (id: any, n?: number) => any,
 *     best: (id: any, score: number) => boolean,
 *     get: (id: any) => LevelRecord|null,
 *   },
 *   score: { (add?: number): number, reset: () => number },
 *   settings: (patch?: Record<string, any>) => Record<string, any>,
 *   isGuest: () => boolean,
 *   onChange: (fn: (state: SaveState) => void) => (() => void),
 *   onPlayerChange: (fn: (now: string, left: string) => void) => (() => void),
 *   leaderboard: (opts?: { limit?: number }) => Promise<BoardRow[]>,
 *   destroy: () => void,
 * }}
 */
export function saves(spec) {
  if (!spec || typeof spec.app !== 'string' || !spec.app) {
    throw new Error('saves({ app }) needs the app key prefix, for example "ridge"');
  }
  if (typeof spec.version !== 'number') {
    throw new Error('saves({ version }) needs a number, so an older save can be migrated');
  }
  const key = spec.key || (spec.app + '.save');
  const publicKey = spec.app + '.score';
  const guestKey = GUEST_PREFIX + key;
  const toPublic = typeof spec.public === 'function' ? spec.public : defaultPublic;

  /** @type {SaveState} */
  let state = baseState(spec);
  /** @type {((state: SaveState) => void)[]} */
  let listeners = [];
  /** @type {((now: string, left: string) => void)[]} */
  let playerListeners = [];
  /** @type {any} */
  let timer = null;
  /** @type {{ promise: Promise<void>, resolve: () => void }|null} */
  let pending = null;
  let lastPublic = '';
  let sessionScore = 0;
  let destroyed = false;
  /** Whose state this is: an account, or '' for a guest. */
  let holder = currentPlayer();
  /** Something changed since the last write began. */
  let unsaved = false;
  /** The node refused the last read, so what it holds is not known. */
  let unread = false;
  /** @type {Promise<SaveState>|null} The read under way. */
  let loading = null;

  // ── The player ────────────────────────────────────────────────────────────────────────────

  /** Where this browser keeps a player's file: the guest copy, or one signed-in player's waiting copy. */
  function copyOf(who) {
    return who ? guestKey + '@' + who : guestKey;
  }

  /**
   * Follow the account. When it is not the one this state belongs to, the state is set aside for its
   * own player and a fresh one starts; the caller then loads. Returns true when it changed. The
   * player listeners hear it last, when the store already holds the fresh state, so a module that
   * keeps a part of the save drops it before the new player's file arrives through onChange.
   */
  function adopt() {
    const now = currentPlayer();
    if (now === holder) return false;
    if (unsaved) writeCopy(copyOf(holder), state);
    // A guest who signs in goes on with the same run; another account's run is not this player's.
    if (holder) sessionScore = 0;
    const left = holder;
    holder = now;
    state = baseState(spec);
    lastPublic = '';
    unsaved = false;
    unread = false;
    loading = null;
    for (const fn of playerListeners.slice()) {
      try {
        fn(now, left);
      } catch (err) {
        console.warn('[aimeat-phaser] a saves onPlayerChange listener threw:', err);
      }
    }
    return true;
  }

  // ── Change reporting ──────────────────────────────────────────────────────────────────────

  function emit() {
    for (const fn of listeners.slice()) {
      try {
        fn(state);
      } catch (err) {
        console.warn('[aimeat-phaser] a saves onChange listener threw:', err);
      }
    }
  }

  /** Something in the state moved: tell the listeners and schedule the write. */
  function touch() {
    emit();
    save();
  }

  // ── Writing ───────────────────────────────────────────────────────────────────────────────

  async function writeNow() {
    if (adopt()) load();
    while (loading) await loading;
    if (!unsaved) return;
    unsaved = false;
    const who = holder;
    const kept = writeCopy(copyOf(who), state);
    const d = dataLib();
    if (!d || !who) return;
    try {
      if (unread) {
        // The save on the node was never read: read it now, or this write would replace it.
        const remote = applyVersion(await d.get(key), spec);
        if (who !== holder || who !== currentPlayer()) return;
        if (remote) state = mergeGuest(normalize(remote, spec), state);
        unread = false;
        emit();
      }
      await d.set(key, state, { visibility: 'private' });
    } catch (err) {
      console.warn('[aimeat-phaser] the save could not be written to the node, and waits in this browser:', err);
      return;
    }
    clearCopy(copyOf(who), kept);
    // The account may have changed during the write; the board row below belongs to the same player.
    if (who !== holder || who !== currentPlayer()) return;
    let subset;
    try {
      subset = toPublic(state);
    } catch (err) {
      console.warn('[aimeat-phaser] the public subset could not be built:', err);
      return;
    }
    if (!subset || typeof subset !== 'object') return;
    // `updated` moves on every call, so it is left out of the comparison: otherwise every save
    // would publish a new board row even when the score had not changed.
    const compared = Object.assign({}, subset);
    delete compared.updated;
    const fingerprint = JSON.stringify(compared);
    if (fingerprint === lastPublic) return;
    try {
      // A row space keeps one row per player and the higher best (its declaration says so), so a
      // lower score sent here changes nothing on the board.
      const rows = boardRows(spec);
      if (rows) await rows.append(subset);
      else await d.set(publicKey, subset, { visibility: 'public' });
      lastPublic = fingerprint;
    } catch (err) {
      console.warn('[aimeat-phaser] the public score could not be written:', err);
    }
  }

  async function flush() {
    timer = null;
    const waiting = pending;
    pending = null;
    await writeNow();
    if (waiting) waiting.resolve();
  }

  /**
   * Save. Calls inside 300 ms collapse into one write, and every caller gets the same promise, so
   * a scene may call this on each pickup without a request per pickup.
   * @returns {Promise<void>}
   */
  function save() {
    if (destroyed) return Promise.resolve();
    unsaved = true;
    if (!pending) {
      /** @type {() => void} */
      let settle = function () { /* replaced below, before the timer can fire */ };
      const promise = new Promise(function (resolve) { settle = /** @type {any} */ (resolve); });
      pending = { promise: promise, resolve: function () { settle(); } };
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE_MS);
    return pending.promise;
  }

  // ── Loading ───────────────────────────────────────────────────────────────────────────────

  /**
   * Read the save file. A guest reads the browser copy; a signed-in player reads the node and, the
   * first time after playing as a guest, gets the two folded together. A call during a read gets
   * that read's answer. When the account changes during the read, the answer is the new player's.
   * @returns {Promise<SaveState>}
   */
  function load() {
    adopt();
    if (loading) return loading;
    const run = read(holder);
    const done = function () { if (loading === run) loading = null; };
    loading = run;
    run.then(done, done);
    return run;
  }

  /** @param {string} who @returns {Promise<SaveState>} */
  async function read(who) {
    let remote = null;
    let refused = false;
    const d = dataLib();
    if (who && d) {
      try {
        remote = await d.get(key);
      } catch (err) {
        console.warn('[aimeat-phaser] the save could not be read from the node:', err);
        refused = true;
      }
      if (who !== holder || who !== currentPlayer()) return load();
    }
    let next = applyVersion(remote, spec);
    const fold = function (file) {
      const f = normalize(applyVersion(file, spec) || baseState(spec), spec);
      next = next ? mergeGuest(normalize(next, spec), f) : f;
    };
    const own = readCopy(copyOf(who));
    if (own) fold(own);
    const guest = who ? readCopy(guestKey) : null;
    if (guest) fold(guest);
    // Played while the read was under way, or not written yet.
    if (unsaved) fold(state);
    state = normalize(next || baseState(spec), spec);
    unread = refused;
    if (guest) {
      // The guest copy goes only when this player's own copy holds what was in it.
      writeCopy(copyOf(who), state);
      clearCopy(guestKey);
    }
    emit();
    if (who && (own || guest)) save();
    return state;
  }

  // ── Levels ────────────────────────────────────────────────────────────────────────────────

  /** @returns {LevelRecord} */
  function ensureLevel(id) {
    const k = String(id);
    let rec = state.levels[k];
    if (!rec || typeof rec !== 'object') {
      rec = { unlocked: false, stars: 0, best: 0 };
      state.levels[k] = rec;
    }
    if (typeof rec.unlocked !== 'boolean') rec.unlocked = !!rec.unlocked;
    rec.stars = num(rec.stars);
    rec.best = num(rec.best);
    return rec;
  }

  const levels = {
    /** Open a level. Returns true when it was closed until now. */
    unlock(id) {
      const rec = ensureLevel(id);
      if (rec.unlocked) return false;
      rec.unlocked = true;
      touch();
      return true;
    },
    /** May the player enter this level? */
    isUnlocked(id) {
      const rec = state.levels[String(id)];
      return !!(rec && rec.unlocked);
    },
    /**
     * Read the star rating with one argument, or record a better one with two. Recording returns
     * true when the rating improved.
     * @param {any} id
     * @param {number} [n]
     * @returns {number|boolean}
     */
    stars(id, n) {
      if (n === undefined) {
        const rec = state.levels[String(id)];
        return rec ? num(rec.stars) : 0;
      }
      const rec = ensureLevel(id);
      const want = Math.max(0, Math.floor(num(n)));
      if (want <= rec.stars) return false;
      rec.stars = want;
      touch();
      return true;
    },
    /** Record a score on this level. Returns true when it beat what was there. */
    best(id, score) {
      const rec = ensureLevel(id);
      const want = num(score);
      if (want <= rec.best) return false;
      rec.best = want;
      touch();
      return true;
    },
    /** This level's record, or null when the player has never reached it. */
    get(id) {
      const rec = state.levels[String(id)];
      return rec ? { unlocked: !!rec.unlocked, stars: num(rec.stars), best: num(rec.best) } : null;
    },
  };

  // ── Score ─────────────────────────────────────────────────────────────────────────────────

  /**
   * The running score for this session. Called with a number it adds and returns the new total,
   * raising the all-time best when the total passes it; called with nothing it just reports.
   * @param {number} [add]
   * @returns {number}
   */
  function score(add) {
    if (typeof add === 'number' && isFinite(add) && add !== 0) {
      sessionScore += add;
      if (sessionScore > num(state.best)) {
        state.best = sessionScore;
        touch();
      }
    }
    return sessionScore;
  }

  /**
   * End the run: the session score is filed under `scores` (the best kept, the rest dropped) and
   * the accumulator goes back to zero. Returns the score that was just filed.
   * @returns {number}
   */
  score.reset = function () {
    const finished = sessionScore;
    sessionScore = 0;
    if (finished > 0) {
      state.scores = state.scores.concat([finished])
        .sort(function (a, b) { return b - a; })
        .slice(0, SCORES_KEPT);
      touch();
    }
    return finished;
  };

  // ── The rest of the surface ───────────────────────────────────────────────────────────────

  /** The state as it stands. It is the live object, so read it and write through `set`. */
  function get() {
    return state;
  }

  /**
   * Merge fields into the save and write it.
   * @param {Record<string, any>} patch
   * @returns {SaveState}
   */
  function set(patch) {
    if (patch && typeof patch === 'object') {
      state = normalize(Object.assign(state, patch), spec);
      touch();
    }
    return state;
  }

  /**
   * Read the settings with no argument, or merge into them with one. The value returned is a copy,
   * so settings change through this call and stay saved.
   * @param {Record<string, any>} [patch]
   * @returns {Record<string, any>}
   */
  function settings(patch) {
    if (patch && typeof patch === 'object') {
      state.settings = Object.assign({}, state.settings, patch);
      touch();
    }
    return Object.assign({}, state.settings);
  }

  /** Is this save file living in the browser only? */
  function isGuest() {
    return !currentSession();
  }

  /**
   * Hear about every change to the save.
   * @param {(state: SaveState) => void} fn
   * @returns {() => void} stop listening
   */
  function onChange(fn) {
    if (typeof fn !== 'function') return function () { /* nothing was registered */ };
    listeners.push(fn);
    return function () {
      listeners = listeners.filter(function (f) { return f !== fn; });
    };
  }

  /**
   * Hear that the player changed, before the new player's file is read. `now` and `left` are the
   * accounts, '' for a guest. What is kept outside the store for an account that `left` names
   * belongs to that account; a guest who signs in (`left` is '') goes on with the same run.
   * @param {(now: string, left: string) => void} fn
   * @returns {() => void} stop listening
   */
  function onPlayerChange(fn) {
    if (typeof fn !== 'function') return function () { /* nothing was registered */ };
    playerListeners.push(fn);
    return function () {
      playerListeners = playerListeners.filter(function (f) { return f !== fn; });
    };
  }

  /**
   * The public board, best first. Reads every player's '<app>.score' record through
   * AIMEAT.data.discover(), which lists other people's public entries under a key prefix and reads
   * each one; the memory search reads only the caller's own records, so a board built on it showed
   * each player their own score alone. Discovery needs somebody signed in, so a guest, and a page
   * with no memory library, gets an empty list rather than an error, because a board is decoration
   * and a game is not. Up to 200 records are read and sorted here.
   * @param {{ limit?: number }} [opts]
   * @returns {Promise<BoardRow[]>}
   */
  async function leaderboard(opts) {
    const limit = Math.max(1, Math.floor(num(opts && opts.limit) || 10));
    const board = boardRows(spec);
    if (board) {
      // A public row space reads without a sign-in, best first, from one indexed read.
      try {
        const top = await board.top(limit);
        return top.map(function (r) {
          const v = r.body || {};
          return {
            owner: '', name: typeof v.name === 'string' ? v.name : '', best: r.rank != null ? num(r.rank) : num(v.best),
            level: v.level != null ? v.level : null, updated: v.updated || r.updated_at || '', mine: !!r.mine,
          };
        });
      } catch (err) {
        console.warn('[aimeat-phaser] the leaderboard could not be read:', err);
        return [];
      }
    }
    const d = dataLib();
    if (!d || typeof d.discover !== 'function' || !currentSession()) return [];
    let res;
    try {
      res = await d.discover(publicKey, { limit: 200 });
    } catch (err) {
      console.warn('[aimeat-phaser] the leaderboard could not be read:', err);
      return [];
    }
    const rows = Array.isArray(res) ? res : (res && Array.isArray(res.results) ? res.results : []);
    /** @type {BoardRow[]} */
    const out = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      // Discovery matches a key PREFIX, so '<app>.scores' would come along with '<app>.score':
      // only the exact key is a board row.
      if (row.key && row.key !== publicKey) continue;
      const v = row.value && typeof row.value === 'object' ? row.value : {};
      out.push({
        owner: row.owner_gaii || row.ownerGaii || v.owner || '',
        name: typeof v.name === 'string' ? v.name : '',
        best: num(v.best),
        level: v.level != null ? v.level : null,
        updated: v.updated || row.updated_at || '',
      });
    }
    out.sort(function (a, b) { return b.best - a.best; });
    return out.slice(0, limit);
  }

  /** Stop. A pending write is sent first, so nothing the player just did is dropped. */
  function destroy() {
    if (destroyed) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
      flush().catch(function (err) {
        console.warn('[aimeat-phaser] the final save failed:', err);
      });
    }
    destroyed = true;
    listeners = [];
    playerListeners = [];
    unfollow();
  }

  // The account changed: this player's file, without waiting for the game to ask for it.
  const unfollow = onAccountChange(function () {
    if (!destroyed && adopt()) load();
  });

  return {
    load: load,
    get: get,
    set: set,
    save: save,
    levels: levels,
    score: score,
    settings: settings,
    isGuest: isGuest,
    onChange: onChange,
    onPlayerChange: onPlayerChange,
    leaderboard: leaderboard,
    destroy: destroy,
  };
}
