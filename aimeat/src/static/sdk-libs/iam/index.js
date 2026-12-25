/**
 * @file iam/index.js
 * @description The aimeat-iam client library. Exposes AIMEAT.iam — one surface for an app's OWN
 *   member model, whichever of the six in-app IAM extensions on this node it installed.
 *
 *   Why this exists: six apps needed the same thing and each built it, so the same six concepts were
 *   written six times and disagreed six ways. The extension stays the gate — a browser cannot
 *   enforce anything — and this library owns the part every app hand-rolled anyway: asking who the
 *   caller is, painting the affordances, and refusing before attempting.
 *
 *   The one thing to remember: `can()` is a HINT. It reads a cached list and exists so a user is not
 *   shown a control that will refuse them. `guard()` asks the server. Enforcement lives in the
 *   extension action that mutates data, and nothing in this file changes that.
 *
 *   EVERY MEMBER, ONE LIBRARY. A person registered to the app without an account (aimeat-parties.js,
 *   AIMEAT.parties) is a member here like an account holder. When the page holds no account session
 *   and AIMEAT.parties holds a sign-in, every read goes with the person's sign-in (AIMEAT.parties.fetch):
 *   me() answers `kind: 'party'` with the identity, display name and roster role, can() reads the
 *   role's capabilities from the same vocabulary, and guard() asks the node or the app's IAM extension,
 *   which sees the person in ctx.caller. AIMEAT.parties is detected, never required.
 * @structure init() · me() · refresh() · check() · can/gate/guard (gate.js) · request() · roster() ·
 *   admin() · adminFetch() · parties() · party() · setRegistration() · membership (membership.js) · MemberAdmin/JoinPanel (panel.js) ·
 *   normalise() · attach('iam', …)
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-iam.js"></script>
 *   await AIMEAT.iam.init({ ext: 'nuotta-iam' });
 *   if (AIMEAT.iam.can('analyse')) showTab();            // hint
 *   await AIMEAT.iam.guard('bid', () => runScoring());   // asks the server
 * @version-history
 *   v1.6.1 — 2026-12-25 — people() answers a person of another node with the full identity
 *     (node-roster.js), and membership.finish() reads a checkout that is no longer open again and says
 *     how it ended (membership.js; security review portion 55).
 *   v1.6.0 — 2026-12-19 — init() with neither `app` nor `ext` uses the page's own id, which the node
 *     writes into every app it serves: init({ roles }) is enough. An app had to work out its own
 *     `owner/file.html`, and nothing said how.
 *   v1.5.1 — 2026-12-11 — people() answers the address book's people without an account too (node-roster.js).
 *   v1.5.0 — 2026-11-27 — membership.status(), buy(role), finish() and cancel(role): buying a role the
 *     owner sells, with or without an account (iam/membership.js), and JoinPanel's buy button.
 *   v1.4.0 — 2026-11-01 — A person registered to the app (AIMEAT.parties) is a member: me().kind and
 *     identity, can() and guard() with their sign-in, the session event; parties(), party(op, person)
 *     and setRegistration() for the owner, and MemberAdmin's registered people section (WP9d).
 *   v1.3.0 — 2026-10-01 — invite(email, role), invites(), cancelInvite(id), audit(), people(q), and
 *     me().canManage and displayName: the library side of the members round 2 (the node routes are
 *     docs/internal/iam-members-and-library-blocks-plan.md A1 to B3).
 *   v1.2.0 — 2026-10-01 — suggestRole(state, preferred): the one-click approval role, asked by the
 *     owner panel and the Atelier kit's members block alike.
 *   v1.1.0 — 2026-10-01 — On the node roster a member holds capabilities: `roles` takes a map of role
 *     to capabilities, or a list of names (least power first) where each role holds its own name.
 *     Before this a member of an app with no extension held none, and can(), gate() and guard()
 *     refused everybody the owner approved. A second init() starts from an empty vocabulary.
 *     guard() without an extension asks the node instead of the cached standing. me() carries the
 *     caller's own pending or declined ask.
 *   v1.0.0 — 2026-07-30 — Initial (TARGET-055 phase 1): dialect adapter + normalised me() + gate
 *     helpers, against the six live extensions unchanged.
 */
import { makeSession } from '../_core/session.js';
import { resolveNodeUrl, NODE_ID } from '../_core/config.js';
import { attach } from '../_core/namespace.js';
import { appRef } from '../_core/app-ref.js';
import { detectDialect, callCheck, callAdmin, callRequest, callVocabulary } from './dialect.js';
import { makeGate } from './gate.js';
import { mountMemberAdmin, mountJoinPanel, leastPower } from './panel.js';
import { nodeMe, nodeState, nodeAssign, nodeRevoke, nodeDecline, nodeRequest, nodeDismissGuest,
  nodeInvites, nodeCancelInvite, nodeAudit, nodePeople } from './node-roster.js';
import { partiesState, partySetRole, partyRemove, partyStop, partyResume, partyRegistrationSet } from './node-parties.js';
import { makeMembership } from './membership.js';

const { authFetch: accountFetch } = makeSession('aimeat-iam.js');

/**
 * The page's AIMEAT.parties, when aimeat-parties.js is loaded. Never a hard dependency: an app with no
 * registered people loads only this library and nothing below changes for it.
 * @returns {any}
 */
function partiesLib() {
  const w = /** @type {any} */ (typeof window !== 'undefined' ? window : {});
  return (w.AIMEAT && w.AIMEAT.parties) || null;
}

/** Is an account signed in on the node in this page? */
function accountSignedIn() {
  try {
    const auth = /** @type {any} */ (typeof window !== 'undefined' ? window : {}).AIMEAT?.auth;
    return !!(auth && typeof auth.getSession === 'function' && auth.getSession());
  } catch (e) {
    // aimeat-auth.js answers getSession() by reading storage, which a private window may refuse.
    console.debug('aimeat-iam: the account session was not read', e);
    return false;
  }
}

/**
 * Whose sign-in this library reads with: an account's when one is signed in, else a person registered
 * to the app (AIMEAT.parties), else the account path, which then says "not logged in" as before.
 * @returns {boolean}
 */
function viaParty() {
  const p = partiesLib();
  return !accountSignedIn() && !!(p && typeof p.signedIn === 'function' && p.signedIn() && typeof p.fetch === 'function');
}

/**
 * Every request of this library: the parsed envelope, a refusal included. The node answers a
 * registered person on the app's roster standing and on its IAM extension's actions (WP9d).
 * @param {string} path @param {RequestInit} [opts] @returns {Promise<any>}
 */
function authFetch(path, opts) {
  return viaParty() ? partiesLib().fetch(path, opts) : accountFetch(path, opts);
}

/**
 * @typedef {Object} IamMe
 * @property {boolean} member    Does the caller hold a role beyond the default?
 * @property {boolean} isOwner   May the caller drive the admin surface?
 * @property {string|null} role  Role key, or null when the app has no role for this caller.
 * @property {number|null} level BBS ordinal, LOWER is more power. Null when the app has no ladder.
 * @property {string[]} caps     Capabilities the role holds. `['*']` means all.
 * @property {string|null} mode  open | members-only | invite-only, when the app has a mode.
 * @property {string|null} via   owner | agent | none — WHY the role resolved. Null on older forks.
 * @property {string|null} subject owner | gaii | both, when the app declares it.
 * @property {string|null} since When the caller became a member, when the app records it.
 * @property {{ at: string, state: string, note?: string }|null} [requested] The caller's own ask for
 *   access, on the node roster: when, and whether it is pending or declined.
 * @property {boolean} [canManage] The caller may manage members: the owner, or a member whose role
 *   the plan lists in manageRoles.
 * @property {string|null} [displayName] The caller's public display name, on the node roster.
 * @property {'account'|'party'} [kind] `party` for a person registered to the app without an account
 *   (AIMEAT.parties), `account` for everybody else.
 * @property {string|null} [identity] A registered person's identity, `party:<owner>/ap-…@<node>`.
 */

/** @typedef {import('./dialect.js').Dialect} Dialect */

/** @type {{ ext: string|null, app: string|null, roleNames: string[], dialect: Dialect, gateDialect: Dialect|null, hasRequest: boolean, me: IamMe|null, roles: Record<string,string[]> }} */
const state = { ext: null, app: /** @type {string|null} */ (null), roleNames: /** @type {string[]} */ ([]),
  dialect: /** @type {Dialect} */ ('op'),
  // Which dialect the CAPABILITY gate speaks, when the roster is the node's and the vocabulary an
  // extension's. Null means there is no extension to ask, not that the app is ungated.
  gateDialect: /** @type {Dialect|null} */ (null),
  hasRequest: false, me: null, roles: {} };

/**
 * Turn one dialect's answer into the shape every app can read. The `op` family answers per
 * capability and carries the role; the `command` family answers with the whole capability list at
 * once; a level registry answers with an ordinal and no vocabulary at all. The differences are
 * absorbed here so nothing above has to branch.
 * @param {any} raw            The gate action's payload.
 * @param {Record<string, string[]>} roles  role → capabilities, when the app exposes it.
 * @param {string} dialect
 * @returns {IamMe}
 */
function normalise(raw, roles, dialect) {
  const r = raw || {};
  if (dialect === 'command') {
    return {
      member: !!(r.member || r.isOwner),
      isOwner: !!r.isOwner,
      role: r.role || null,
      level: typeof r.level === 'number' ? r.level : null,
      caps: Array.isArray(r.may) ? r.may : [],
      mode: r.mode || null,
      via: null,
      subject: null,
      since: r.since || null,
    };
  }
  if (dialect === 'level') {
    // A level registry holds no capability vocabulary, so `caps` is empty BY NATURE. Saying so is
    // better than inventing a list an app would then gate on.
    return {
      member: typeof r.level === 'number',
      isOwner: !!r.isOwner,
      role: r.role || r.key || null,
      level: typeof r.level === 'number' ? r.level : null,
      caps: [],
      mode: null,
      via: null,
      subject: null,
      since: r.since || null,
    };
  }
  const role = r.role || null;
  return {
    member: !!role && role !== (r.defaultRole || null),
    isOwner: !!r.isOwner,
    role: role,
    level: typeof r.level === 'number' ? r.level : null,
    caps: (role && roles[role]) || [],
    mode: r.mode || null,
    via: r.via || null,
    subject: r.subject || null,
    since: r.since || null,
  };
}

/**
 * Read the app's `roles` option. A map says what each role may do (`{ member: ['use'], admin:
 * ['use', 'manage'] }`); a list names roles only, least power first, and each role then holds its
 * own name as its one capability. Anything else is no vocabulary at all.
 * @param {unknown} roles
 * @returns {{ names: string[], caps: Record<string, string[]> }}
 */
function readVocabulary(roles) {
  if (Array.isArray(roles)) {
    const names = roles.filter((r) => typeof r === 'string' && r);
    return { names, caps: Object.fromEntries(names.map((r) => [r, [r]])) };
  }
  if (roles && typeof roles === 'object') {
    /** @type {Record<string, string[]>} */
    const caps = {};
    for (const [name, list] of Object.entries(roles)) {
      if (!name) continue;
      caps[name] = Array.isArray(list) ? list.filter((c) => typeof c === 'string') : [];
    }
    return { names: Object.keys(caps), caps };
  }
  return { names: [], caps: {} };
}

const iam = {
  /**
   * Learn how this app's gate is shaped, then read the caller's standing. One detection round-trip,
   * after which nothing guesses. Pass `dialect` to skip detection entirely.
   * @param {Object} opts
   * @param {string} [opts.app]   `owner/file.html` — use the NODE's roster (preferred for anything new).
   * @param {string} [opts.ext]   An installed IAM extension, when the gate lives there.
   * @param {string[]|Record<string, string[]>} [opts.roles] The app's role vocabulary, which the node
   *   deliberately does not own: a map of role to capabilities, or a list of role names, least power first.
   * @param {'node'|'op'|'command'|'level'} [opts.dialect] Skip detection.
   * @returns {Promise<IamMe>}
   */
  async init(opts) {
    opts = opts || {};
    // Neither named: the page's own id, which the node writes into every app it serves
    // (_core/app-ref.js). An app then needs no way of its own to learn `owner/file.html`.
    if (!opts.ext && !opts.app) {
      const own = appRef();
      if (!own) {
        throw new Error('aimeat-iam: init needs { app } for the node roster, or { ext } for an extension gate (this page is not served by the node, so it has no id of its own)');
      }
      opts = Object.assign({}, opts, { app: own.owner + '/' + own.filename });
    }
    // A page opened from a mailed sign-in link is signed in only once aimeat-parties.js has opened
    // the link, so the standing is read after that. Waited for before anything below is set: the
    // sign-in event that opening sends must not find a half-set state and read with it.
    const parties = partiesLib();
    if (parties && typeof parties.ready === 'function') {
      await Promise.resolve(parties.ready()).catch(function (e) { console.debug('aimeat-iam: the sign-in link was not opened', e); });
    }
    state.ext = opts.ext || null;
    state.app = opts.app || null;
    // A second init starts from nothing: a vocabulary left over from the first one would hand a
    // member capabilities the app no longer grants.
    const vocab = readVocabulary(opts.roles);
    state.roleNames = vocab.names;
    state.roles = vocab.caps;
    state.me = null;
    // An app id means the NODE keeps the roster: it notifies, keeps the list private and moves the
    // free access with the role, none of which an extension can do. An extension may still be named
    // alongside it, and then it holds only the capability vocabulary.
    if (state.app) {
      state.dialect = /** @type {Dialect} */ ('node');
      state.hasRequest = true;
      // The roster is the node's, but the CAPABILITY question still belongs to the extension when
      // one is named — and naming both is the recommended shape, not an exotic one. Without this the
      // gate action resolved to the node dialect's `null` and every check() posted to an action
      // called "null", which 404s. The app's own hand-written fetch kept working, so the library
      // looked fine right up until an app actually used it.
      state.gateDialect = null;
      if (state.ext) {
        try {
          const d = await detectDialect(resolveNodeUrl(), state.ext);
          state.gateDialect = d.dialect;
          // A generated gate declares its own vocabulary. Reading it here is what lets the panel
          // render a role select without the app retyping the role names — and an app that did not
          // retype them got an empty select and an Approve that posted no role, which the node
          // refused with a 400. An explicit `roles` option still wins: the app knows which of them
          // it actually wants handed out.
          if (!state.roleNames.length && d.actions.indexOf('roles') !== -1) {
            const vocab = await callVocabulary(authFetch, state.ext).catch(() => null);
            if (vocab && vocab.roles) {
              state.roles = vocab.roles;
              state.roleNames = Array.isArray(vocab.assignable) && vocab.assignable.length
                ? vocab.assignable
                : Object.keys(vocab.roles);
            }
          }
        } catch {
          // A gate that cannot be described is a gate this library will not guess at: can() then
          // answers from the roster role alone, which is the truthful narrower answer.
          state.gateDialect = null;
        }
      }
      return iam.refresh();
    }
    if (opts.dialect) {
      state.dialect = opts.dialect;
      state.hasRequest = opts.dialect === 'command';
    } else {
      const d = await detectDialect(resolveNodeUrl(), opts.ext);
      state.dialect = d.dialect;
      state.hasRequest = d.hasRequest;
    }
    return iam.refresh();
  },

  /**
   * Re-read the caller's standing from the server. Call this after anything that could change it,
   * and on the `aimeat-live-update` event if the host page listens for one.
   * @returns {Promise<IamMe>}
   */
  async refresh() {
    requireInit();
    // The role→capability map lives on the admin surface, which answers a redacted view to a
    // non-owner: the vocabulary is public, the roster is not. A fork that refuses it outright is
    // not an error — it just means capabilities cannot be listed, and `caps` stays empty.
    if (state.dialect === 'node') {
      const raw = await nodeMe(authFetch, /** @type {string} */ (state.app));
      // A member always holds at least their own role name, so `can('member')` answers for an app
      // that listed role names only. Before this a member of such an app held nothing, and every
      // can(), gate() and guard() refused the people the owner had just approved.
      const own = raw.role ? (state.roles[raw.role] || [raw.role]) : [];
      state.me = {
        member: raw.member, isOwner: raw.isOwner, role: raw.role, level: raw.level,
        caps: raw.isOwner ? ['*'] : (raw.member ? own : []),
        mode: null, via: raw.via, subject: 'owner', since: raw.since,
        // The caller's own ask, so the join form can say "you asked on …" instead of offering the
        // same form again to somebody who is already waiting.
        requested: raw.requested || null,
        canManage: !!raw.canManage,
        displayName: raw.displayName || null,
        kind: raw.kind === 'party' ? 'party' : 'account',
        identity: raw.identity || null,
      };
      return state.me;
    }
    let adminState = null;
    if (state.dialect !== 'command') {
      adminState = await callAdmin(authFetch, state.ext, state.dialect, 'state').catch(() => null);
      if (adminState && adminState.roles) state.roles = adminState.roles;
    }
    const probe = state.dialect === 'op' ? { permission: '\u0000probe' } : {};
    const raw = await callCheck(authFetch, state.ext, state.dialect, probe);
    state.me = normalise(raw, state.roles, state.dialect);
    // In the `op` family the GATE never says whether the caller may administer: only the admin
    // surface does, and it answers a redacted view rather than an error to everyone else. Reading
    // isOwner off the check response left every owner looking like a stranger to their own panel.
    if (adminState && typeof adminState.isOwner === 'boolean') state.me.isOwner = adminState.isOwner;
    state.me.kind = 'account';
    state.me.identity = null;
    // A registered person: the extension answered for them (ctx.caller names them); who they are
    // comes from their own sign-in.
    if (viaParty()) {
      state.me.kind = 'party';
      state.me.isOwner = false;
      const own = await partiesLib().me().catch(function (e) { console.debug('aimeat-iam: the registered person was not read', e); return null; });
      state.me.identity = (own && own.party && own.party.party_ref) || null;
      state.me.displayName = (own && own.party && own.party.display_name) || null;
    }
    return state.me;
  },

  /**
   * The caller's standing as last read. Null until init() has run.
   * @returns {IamMe|null}
   */
  me() { return state.me; },

  /** The dialect in use, for an app that wants to explain itself. @returns {string} */
  dialect() { return state.dialect; },

  /**
   * Ask the gate directly. This is the call an app should mirror server-side before it mutates
   * anything; the answer carries the mutation tier when a command id is passed, so an agent knows
   * when to seek human confirmation.
   * @param {{ permission?: string, command?: string }} input
   * @returns {Promise<{ allowed: boolean, role?: string, tier?: string, needsConfirmation?: boolean, via?: string }>}
   */
  async check(input) {
    requireInit();
    // With the roster on the node and the vocabulary in an extension, the gate is the extension's.
    if (state.dialect === 'node') {
      if (!state.gateDialect) {
        // No extension to ask: answer from the roster role, read FRESH from the node. guard() promises
        // to ask the server, and answering from the cached standing let a member removed while the
        // page was open keep passing it until a reload.
        const me = await iam.refresh();
        const cap = (input && (input.permission || input.command)) || '';
        return { allowed: me.caps.indexOf('*') !== -1 || me.caps.indexOf(cap) !== -1, role: me.role || undefined };
      }
      return callCheck(authFetch, /** @type {string} */ (state.ext), state.gateDialect, input || {});
    }
    if (state.dialect === 'command') {
      // This gate answers with the whole list, so a per-capability question is decided from it
      // rather than by a call the extension does not offer.
      const raw = await callCheck(authFetch, state.ext, state.dialect, {});
      const me = normalise(raw, state.roles, state.dialect);
      const cap = (input && (input.permission || input.command)) || '';
      const allowed = me.caps.indexOf('*') !== -1 || me.caps.indexOf(cap) !== -1;
      return { allowed: allowed, role: me.role || undefined };
    }
    return callCheck(authFetch, state.ext, state.dialect, input || {});
  },

  /**
   * Ask the owner for access. Where the extension has no request action the visit itself is the
   * application, and the answer says so (`passive: true`) instead of reporting a send that did not
   * happen.
   * @param {string} [note]  Who you are and what you need it for.
   * @returns {Promise<{ recorded: boolean, passive: boolean }>}
   */
  request(note) {
    requireInit();
    if (state.dialect === 'node') return nodeRequest(authFetch, /** @type {string} */ (state.app), note);
    return callRequest(authFetch, state.ext, state.dialect, state.hasRequest, note);
  },

  /**
   * The member roster, owner-only. Normalised to one row shape across the dialects that keep a map
   * (`op`) and the one that keeps a list (`command`).
   * @returns {Promise<{ ok: boolean, members: Array<{ id: string, role: string|null, level: number|null, since: string|null, grants: string[] }>, error?: string }>}
   */
  async roster() {
    requireInit();
    if (state.dialect === 'node') {
      const st = await nodeState(authFetch, /** @type {string} */ (state.app), state.roleNames, state.roles);
      if (st && st.ok === false) return { ok: false, members: [], error: st.error };
      return {
        ok: true,
        members: (st.members || []).map((m) => ({
          id: m.owner, role: m.role || null,
          level: typeof m.level === 'number' ? m.level : null,
          since: m.since || null, grants: m.offerings || [],
          // A bought membership: paid until when, and whether it renews (the owner's view only).
          ...(m.paid && m.paid.until ? { paid: { until: m.paid.until, renews: !!m.paid.renews } } : {}),
        })),
      };
    }
    const st = await callAdmin(authFetch, state.ext, state.dialect, 'state');
    if (st && st.ok === false) return { ok: false, members: [], error: st.error };
    if (state.dialect === 'command') {
      const rows = (st && st.members) || [];
      return {
        ok: true,
        members: rows.map((m) => ({
          id: m.owner, role: m.role || null,
          level: typeof m.level === 'number' ? m.level : null,
          since: m.since || null, grants: m.grants || [],
        })),
      };
    }
    const map = (st && st.assignments) || {};
    const levels = (st && st.levels) || {};
    return {
      ok: true,
      members: Object.keys(map).map((id) => ({
        id: id, role: map[id],
        level: typeof levels[map[id]] === 'number' ? levels[map[id]] : null,
        since: null, grants: [],
      })),
    };
  },

  /**
   * Drive the admin surface in this app's own dialect. `op` is a logical name (state | assign |
   * revoke) that the adapter translates, so a caller never learns which key its fork multiplexes on.
   * @param {string} op
   * @param {Record<string, unknown>} [args]
   * @returns {Promise<any>}
   */
  admin(op, args) {
    requireInit();
    if (state.dialect === 'node') {
      const app = /** @type {string} */ (state.app);
      if (op === 'state') return nodeState(authFetch, app, state.roleNames, state.roles);
      if (op === 'assign') return nodeAssign(authFetch, app, args || {});
      if (op === 'revoke') return nodeRevoke(authFetch, app, args || {});
      if (op === 'decline') return nodeDecline(authFetch, app, args || {});
      // The node keeps WHO is a member, not what a role permits, so the vocabulary ops belong to the
      // extension. Refusing by name beats a silent no-op that looks like it worked.
      return Promise.resolve({ ok: false, error: `"${op}" is not a node-roster operation; the capability vocabulary is in the app's extension` });
    }
    return callAdmin(authFetch, state.ext, state.dialect, op, args);
  },

  /**
   * An authed GET against the node, for the panel's free-access column. It reads
   * /v1/exchange/grants?app_id=, which is a NODE surface rather than the extension's, so it works
   * for any app that issues zero-priced grants on approval without that app writing the lookup.
   * @param {string} path
   * @returns {Promise<any>}
   */
  async adminFetch(path) {
    const body = await authFetch(path);
    return body && body.data !== undefined ? body.data : body;
  },

  /**
   * Take somebody off the list of people who turned up. Owner only, and only where the node keeps
   * the roster — a gate that records visits in its own memory has no such list to clear.
   * @param {string} who
   * @returns {Promise<any>}
   */
  dismissGuest(who) {
    requireInit();
    if (!state.app) {
      return Promise.resolve({ ok: false, error: 'the guest list belongs to the node roster; init with { app }' });
    }
    return nodeDismissGuest(authFetch, /** @type {string} */ (state.app), who);
  },

  /**
   * Invite somebody by email: the node approves the account that holds the address, or keeps an
   * invitation and emails it when nobody does yet. Node roster only.
   * @param {string} email
   * @param {string} role
   * @param {string} [note]
   */
  invite(email, role, note) {
    requireInit();
    if (!state.app) return Promise.resolve({ ok: false, error: 'invitations belong to the node roster; init with { app }' });
    return nodeAssign(authFetch, /** @type {string} */ (state.app), { email: email, role: role, note: note });
  },

  /** The open invitations. Node roster only. @returns {Promise<any>} */
  invites() {
    requireInit();
    if (!state.app) return Promise.resolve([]);
    return nodeInvites(authFetch, /** @type {string} */ (state.app));
  },

  /** Cancel an open invitation. @param {string} id */
  cancelInvite(id) {
    requireInit();
    if (!state.app) return Promise.resolve({ ok: false, error: 'invitations belong to the node roster; init with { app }' });
    return nodeCancelInvite(authFetch, /** @type {string} */ (state.app), id);
  },

  /**
   * The roster's history, newest first. Owner and managers. Node roster only.
   * @param {{ limit?: number, before?: string }} [opts]
   */
  audit(opts) {
    requireInit();
    if (!state.app) return Promise.resolve([]);
    return nodeAudit(authFetch, /** @type {string} */ (state.app), opts);
  },

  /**
   * What membership of the app means: access, seats, terms, who reads the roster, which roles
   * manage members. Owner only. Node roster only.
   * @returns {Promise<any>}
   */
  async plan() {
    requireInit();
    if (!state.app) return null;
    const [o, f] = String(state.app).split('/');
    const body = await authFetch('/v1/apps/' + encodeURIComponent(o || '') + '/' + encodeURIComponent(f || '') + '/members/plan');
    if (body && body.ok === false) return body;
    return body && body.data ? body.data.plan : null;
  },

  /**
   * Declare what membership of the app means. Replaces the whole plan. Owner only.
   * @param {{ roles: Record<string, string[]>, access?: string, rosterVisibility?: string,
   *   seats?: Record<string, number>, terms?: Record<string, { days?: number, renewal?: string }>,
   *   manageRoles?: string[] }} plan
   */
  async setPlan(plan) {
    requireInit();
    if (!state.app) return { ok: false, error: 'the plan belongs to the node roster; init with { app }' };
    const [o, f] = String(state.app).split('/');
    const body = await authFetch('/v1/apps/' + encodeURIComponent(o || '') + '/' + encodeURIComponent(f || '') + '/members/plan',
      { method: 'PUT', body: JSON.stringify(plan) });
    return body && body.data !== undefined ? body.data : body;
  },

  /**
   * The people the owner knows, from their address book, with an account first. The app's token
   * needs the scope word contacts:read (declare it in the page's aimeat-scopes).
   * @param {string} [q]
   */
  people(q) {
    return nodePeople(authFetch, q, NODE_ID);
  },

  /**
   * The people registered to the app without an account (aimeat-parties), and the signup setting.
   * Owner only, node roster only. Answers `{ ok, parties, registration, total }` or the refusal.
   * @returns {Promise<any>}
   */
  parties() {
    requireInit();
    if (!state.app) return Promise.resolve({ ok: false, error: 'registered people belong to the node roster; init with { app }' });
    return partiesState(authFetch, /** @type {string} */ (state.app));
  },

  /**
   * Change what the owner holds about one registered person. `op` is role (with `role`), stop,
   * resume or remove; remove ends the sign-in and deletes what the person kept in the app.
   * @param {'role'|'stop'|'resume'|'remove'} op
   * @param {{ name: string, party_ref?: string, role?: string }} person  A row of parties().parties.
   * @returns {Promise<any>}
   */
  party(op, person) {
    requireInit();
    if (!state.app) return Promise.resolve({ ok: false, error: 'registered people belong to the node roster; init with { app }' });
    const app = /** @type {string} */ (state.app);
    if (op === 'role') return partySetRole(authFetch, app, String(person.party_ref || ''), String(person.role || ''));
    if (op === 'stop') return partyStop(authFetch, app, person.name);
    if (op === 'resume') return partyResume(authFetch, app, person.name);
    if (op === 'remove') return partyRemove(authFetch, app, person.name);
    return Promise.resolve({ ok: false, error: '"' + op + '" is not an operation on a registered person' });
  },

  /**
   * Open or close the app's signup for people without an account, and the role they get. Owner only.
   * @param {{ open: boolean, role?: string }} args
   * @returns {Promise<any>}
   */
  setRegistration(args) {
    requireInit();
    if (!state.app) return Promise.resolve({ ok: false, error: 'registration belongs to the node roster; init with { app }' });
    return partyRegistrationSet(authFetch, /** @type {string} */ (state.app), args || { open: false });
  },

  /**
   * The role one click on Approve should grant, from the state admin('state') answered: `preferred`
   * when it is one of the roles, else the role with the least power, leaving out the role a stranger
   * already gets. The owner panel and the Atelier kit's members block both ask this, so the two
   * surfaces cannot grant different roles for the same click.
   * @param {any} st  What admin('state') answered.
   * @param {string} [preferred]
   * @returns {string|undefined}
   */
  suggestRole(st, preferred) {
    const roles = (st && st.roles) ? Object.keys(st.roles) : [];
    if (preferred && roles.indexOf(preferred) !== -1) return preferred;
    const defaultRole = (st && st.config && st.config.defaultRole) || null;
    return leastPower(roles, (st && st.roles) || {}, defaultRole);
  },

  /**
   * The owner's panel: the union of the six that already exist on this node. See panel.js for what
   * each section is and which app it came from.
   * @param {import('./panel.js').PanelOpts} opts
   */
  MemberAdmin(opts) {
    requireInit();
    return mountMemberAdmin(iam, opts);
  },

  /**
   * The applicant's side.
   * @param {{ target: string|Element, lang?: string, strings?: Record<string,string>, classMap?: Record<string,string>, styles?: boolean }} opts
   */
  JoinPanel(opts) {
    requireInit();
    return mountJoinPanel(iam, opts);
  },
};

/** Guard so a missing init() names itself instead of failing later inside a fetch. */
function requireInit() {
  if (!state.ext && !state.app) throw new Error('aimeat-iam: call AIMEAT.iam.init({ app }) or init({ ext }) first');
}

// Buying a membership of this app (iam/membership.js): what is for sale, the purchase, its cancel.
iam.membership = makeMembership(() => state.app, accountFetch, accountSignedIn);

// can/gate/guard read the cached state and, for guard, the live gate.
const gateApi = makeGate({ me: () => state.me }, (input) => iam.check(input));
iam.can = gateApi.can;
iam.gate = gateApi.gate;
iam.guard = gateApi.guard;

attach('iam', iam);

// A different person signing in on the same page has a different standing. me() kept the last
// one, so after a sign-out and a sign-in a visitor was shown the owner's controls, and the owner a
// visitor's form, until a reload. The cached standing goes on either event and is read again.
const authLib = /** @type {any} */ (typeof window !== 'undefined' ? window : {}).AIMEAT?.auth;
if (authLib && typeof authLib.on === 'function') {
  const forget = function () {
    state.me = null;
    if (state.app || state.ext) {
      // Signed out, the read is refused and me() stays null, which is the truthful answer.
      iam.refresh().catch(function (e) { console.debug('aimeat-iam: standing not read after a sign-in change', e); });
    }
  };
  authLib.on('login', forget);
  authLib.on('logout', forget);
}

// The same for a person registered to the app: aimeat-parties.js sends this when their sign-in starts
// (the mailed link opened) or ends (signed out, or the node refused it).
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('aimeat-party-session', function () {
    state.me = null;
    if (state.app || state.ext) {
      iam.refresh().catch(function (e) { console.debug('aimeat-iam: standing not read after a sign-in change', e); });
    }
  });
}
