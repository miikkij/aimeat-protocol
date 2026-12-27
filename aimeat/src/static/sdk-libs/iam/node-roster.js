/**
 * @file iam/node-roster.js
 * @description Talk to the NODE's own member roster instead of an extension's.
 *
 *   This is the shape to prefer for anything new. The three things an app could never do for itself
 *   all live here: the person is told when they are approved or removed, the list is private rather
 *   than served by a world-readable namespace, and their free access moves with their role. An
 *   extension is still welcome to hold the capability vocabulary — which role may do what is
 *   genuinely per-app — and it reads the role the node resolved through `ctx.caller.member`.
 *
 *   The functions below answer in the SAME shapes the extension dialects do, so MemberAdmin and
 *   JoinPanel work against either without knowing which they are driving.
 * @structure nodeMe · nodeState · nodeAssign · nodeRevoke · nodeRequest
 * @usage AIMEAT.iam.init({ app: 'alice/app.html' })
 * @version-history
 *   v1.3.2 — 2026-12-25 — nodePeople answers a person of another node by the full identity
 *     (bob@other-node); the bare name gave the role to this node's account of that name (security
 *     review portion 55).
 *   v1.3.1 — 2026-12-11 — nodePeople keeps the address book's people without an account: the node
 *     answers them as kind 'mail', which the filter did not name, so they never reached a picker.
 *   v1.3.0 — 2026-11-01 — nodeMe carries `kind` and `identity`: a person registered to the app answers
 *     kind 'party' (WP9d).
 *   v1.2.3 — 2026-10-02 — nodeRequest's refusal carries the node's `code` and `details`, so a block
 *     can say REASK_TOO_SOON in the page's language with the date from details.retryAt.
 *   v1.2.2 — 2026-10-01 — A visitor row keeps the display name and the address the roster answers.
 *   v1.2.1 — 2026-10-01 — nodeAudit reads `entries`, the field GET .../members/audit answers with;
 *     it read `events`, so the history was always empty.
 *   v1.2.0 — 2026-10-01 — Approve by email, invitations, the audit, the owner's address book
 *     (people), and canManage and displayName on the standing.
 *   v1.1.0 — 2026-10-01 — nodeState carries each role's capabilities (the app's own map, or the role
 *     name alone) and marks itself `nodeRoster`; nodeRequest throws the node's refusal instead of
 *     reporting it as recorded.
 *   v1.0.0 — 2026-07-30 — Initial (TARGET-055 phase 2).
 */
import { accountName } from '../_core/account-name.js';

/** `owner/file.html` → the roster path prefix. */
function base(appId) {
  const [owner, filename] = String(appId).split('/');
  return '/v1/apps/' + encodeURIComponent(owner || '') + '/' + encodeURIComponent(filename || '') + '/members';
}

/** Unwrap the envelope; a refusal carries its own shape and is returned as-is for the caller to read. */
async function un(p) {
  const body = await p;
  return body && body.data !== undefined ? body.data : body;
}

/**
 * The caller's own standing, in the shape normalise() expects from a gate.
 * @param {(path: string, opts?: RequestInit) => Promise<any>} call
 * @param {string} appId
 * @returns {Promise<any>}
 */
export async function nodeMe(call, appId) {
  const d = await un(call(base(appId) + '/me'));
  const m = d && d.member;
  return {
    role: d && d.isOwner ? 'owner' : (m ? m.role : null),
    level: m && typeof m.level === 'number' ? m.level : (d && d.isOwner ? 0 : null),
    isOwner: !!(d && d.isOwner),
    member: !!m,
    since: m ? m.since : null,
    // The node roster is the person's row by construction, so a role always resolved through them.
    via: m ? 'owner' : 'none',
    requested: d ? d.requested : null,
    // A member whose role the plan lists in manageRoles manages members too (not the plan).
    canManage: !!(d && (d.isOwner || d.canManage)),
    displayName: d && d.displayName ? d.displayName : null,
    // A person registered to the app without an account (the node answers kind 'party' and the identity).
    kind: d && d.kind === 'party' ? 'party' : 'account',
    identity: d && d.identity ? d.identity : null,
  };
}

/**
 * Roster + pending asks, in the shape the panel reads from an `op`-family getState.
 * @param {(path: string, opts?: RequestInit) => Promise<any>} call
 * @param {string} appId
 * @param {string[]} roles  The app's own role vocabulary, which the NODE does not hold.
 * @param {Record<string, string[]>} [caps]  What each role may do, when the app said so.
 */
export async function nodeState(call, appId, roles, caps) {
  const d = await un(call(base(appId)));
  if (d && d.ok === false) return d;
  const members = (d && d.members) || [];
  // The panel drives its role selector from `roles`. The node deliberately does not own the
  // vocabulary, so it is supplied by the app and widened with whatever the roster already contains:
  // a role in use must never vanish from the selector just because the app forgot to list it.
  const seen = new Set(roles || []);
  for (const m of members) if (m.role) seen.add(m.role);
  /** @type {Record<string, string[]>} */
  const roleMap = {};
  // The capabilities travel with the names so the panel can tell which role holds the least power.
  for (const r of seen) roleMap[r] = (caps && caps[r]) || [r];
  return {
    ok: true,
    isOwner: true,
    // The panel words its "what a stranger gets" line from this: on the node roster nothing on the
    // server refuses a stranger who opens the app, and saying "refused" there was false.
    nodeRoster: true,
    roles: roleMap,
    levels: {},
    commands: [],
    config: {},
    assignments: Object.fromEntries(members.map((m) => [m.owner, m.role])),
    requests: (d && d.requests) || [],
    // Everybody who turned up and holds no role. The panel has had a section for these since it was
    // written and the node had nothing to put in it, so it rendered "nobody has turned up yet" on
    // apps people were visiting daily.
    seen: Object.fromEntries(((d && d.seen) || []).map((v) => [v.owner, {
      visits: v.visits, lastSeen: v.lastSeen, displayName: v.displayName ?? null, email: v.email ?? null,
    }])),
    members,
    invites: (d && d.invites) || [],
    total: (d && d.total) || null,
    canManage: !!(d && (d.canManage !== false)),
  };
}

/**
 * Approve, or change a role. `offerings` reaches the node, which reconciles the free access to match
 * — the loop every app used to run itself, in both directions.
 */
export function nodeAssign(call, appId, args) {
  const body = { role: args.role };
  // By email the node looks the address up exactly, and invites it when nobody holds it yet.
  if (args.email) body.email = args.email;
  else body.account = args.ghii || args.owner || args.account;
  if (args.note) body.note = args.note;
  if (Array.isArray(args.offerings)) body.offerings = args.offerings;
  return un(call(base(appId), { method: 'POST', body: JSON.stringify(body) }));
}

/** Remove a member; the node tells them and withdraws what their role carried. */
export function nodeRevoke(call, appId, args) {
  const who = args.ghii || args.owner || args.account;
  return un(call(base(appId) + '/' + encodeURIComponent(String(who)), { method: 'DELETE' }));
}

/** Decline an ask. */
export function nodeDecline(call, appId, args) {
  const who = args.ghii || args.owner || args.account;
  return un(call(base(appId) + '/requests/' + encodeURIComponent(String(who)), { method: 'DELETE' }));
}

/** Ask the owner for access. Here it is a real ask, and the OWNER is the one notified. */
export async function nodeRequest(call, appId, note) {
  const r = await un(call(base(appId) + '/requests', {
    method: 'POST', body: JSON.stringify(note ? { note } : {}),
  }));
  // The session answers a refusal as an envelope, not a throw. Read as a result it had no
  // `recorded: false`, so the join form said "your request was recorded" for a request the node refused.
  if (r && r.ok === false) {
    throw Object.assign(new Error((r.error && typeof r.error.message === 'string' && r.error.message) || 'The request was refused.'),
      { code: r.error && r.error.code, details: r.error && r.error.details });
  }
  return { recorded: !!r && r.recorded !== false, passive: false, alreadyMember: !!(r && r.alreadyMember) };
}

/**
 * Take somebody off the list of people who turned up.
 *
 * Not a block and not a refusal: it says the owner has looked at this one. They are recorded again
 * on their next visit, because the list answers who is here rather than who is unread.
 * @param {(path: string, opts?: RequestInit) => Promise<any>} call
 * @param {string} appId
 * @param {string} who
 * @returns {Promise<any>}
 */
export function nodeDismissGuest(call, appId, who) {
  return un(call(base(appId) + '/seen/' + encodeURIComponent(String(who)), { method: 'DELETE' }));
}

/**
 * The open invitations of the app: addresses the owner or a manager invited that nobody holds yet.
 * @param {(path: string, opts?: RequestInit) => Promise<any>} call
 * @param {string} appId
 */
export async function nodeInvites(call, appId) {
  const d = await un(call(base(appId)));
  if (d && d.ok === false) return d;
  return (d && d.invites) || [];
}

/** Cancel one open invitation. */
export function nodeCancelInvite(call, appId, id) {
  return un(call(base(appId) + '/invites/' + encodeURIComponent(String(id)), { method: 'DELETE' }));
}

/**
 * The roster's history, newest first: who approved, removed, declined, invited or changed whom.
 * @param {(path: string, opts?: RequestInit) => Promise<any>} call
 * @param {string} appId
 * @param {{ limit?: number, before?: string }} [opts]
 */
export async function nodeAudit(call, appId, opts) {
  const o = opts || {};
  const q = [];
  if (o.limit) q.push('limit=' + encodeURIComponent(String(o.limit)));
  if (o.before) q.push('before=' + encodeURIComponent(String(o.before)));
  const d = await un(call(base(appId) + '/audit' + (q.length ? '?' + q.join('&') : '')));
  if (d && d.ok === false) return d;
  return (d && d.entries) || [];
}

/**
 * The owner's address book, the people with an account first: what the members screen offers when
 * the owner adds somebody. Needs the scope word contacts:read on the app's token.
 * @param {(path: string, opts?: RequestInit) => Promise<any>} call
 * @param {string} [q]  part of a name or an address
 * @param {string} [node]  this node's id; without it every name is taken as an account of this node
 * @returns {Promise<Array<{ account: string|null, displayName: string|null, email: string|null }>|{ ok: false, error: any }>}
 */
export async function nodePeople(call, q, node) {
  const d = await un(call('/v1/contacts' + (q ? '?q=' + encodeURIComponent(q) : '')));
  if (d && d.ok === false) return d;
  const rows = (d && d.contacts) || [];
  // A person the node has (ghii) and a person written down by email without an account (mail, the
  // node's own kind for them, services/contact/contacts.ts); agents and apps are not people to add.
  const people = rows
    .filter(function (r) { return r && (r.kind === 'owner' || r.kind === 'person' || r.kind === 'ghii' || r.kind === 'mail'); })
    .map(function (r) {
      const id = String(r.contact_id || '');
      // An account of this node is its bare name; a person of another node is the full identity, which
      // the roster takes as given. A saved person without an account has only what the owner wrote.
      const account = id.indexOf('@') > 0 && id.indexOf('#') === -1 ? accountName(id, node || '') : null;
      return { account: account, displayName: r.display_name || r.saved_name || null, email: r.email || null };
    });
  people.sort(function (a, b) { return (a.account ? 0 : 1) - (b.account ? 0 : 1); });
  return people;
}
