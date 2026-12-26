/**
 * @file aimeat-iam-package.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Installable package definition for "aimeat-iam" — an in-app role & permission
 *   (RBAC) system for an app OWNER to manage other users' rights. Delivered as a package
 *   (like digital-signage): installing it registers a per-instance copy of each component,
 *   scoped `aimeat-iam-{owner}-{shortId}-{componentId}`.
 *
 *   Components (lean):
 *     - extension `iam` — server-side enforcement + sovereign state (ext:{name} memory).
 *         actions: check {permission | command} → {allowed, role, level, tier?, needsConfirmation?}
 *                    (any authed caller — command mode resolves an app command's capability + mutation tier)
 *                  admin {op,…} → owner-only multiplexed
 *                    (claim/getState/setConfig/setRoles/setLevels/setCommands/assign/revoke)
 *     - app `iam-dashboard` — the owner's UI: role→permission matrix editor, user assignments,
 *         configurable default role, a "tell your AI" usage snippet, and a live permission tester.
 *
 *   Decisions: per-app package · memory-key storage owned by the extension · configurable
 *   default role · no relationship to app-grant scopes · server-side enforcement.
 *   See docs/internal/aimeat-iam-design.md.
 * @version-history
 *   v1.9.0 - 2026-12-26 - Only the owner's account changes ownerGhii and subject; an admin role keeps every
 *     other operation. The settings and the assignments are written on the version that was read, and
 *     tried again when another request was first, and so are the default roles and levels of a new
 *     installation, which replaced a list set at the same moment. The dashboard starts from the beginning at
 *     sign-out, so the role list does not stay on the page. Extension manifest 1.7.0, app manifest 1.4.0; an
 *     installed copy gets it through the package update.
 *   v1.8.1 - 2026-12-26 - The dashboard asks for ext:invoke, which every call to the extension needs since
 *     node 4.0. App manifest 1.3.1.
 *   v1.8.0 - 2026-12-23 - A refusal carries a fixed `code` beside its English `error`, and the dashboard
 *     says it in the page's language. A refused save is now shown as refused: the dashboard used to
 *     write "Roles saved." over it and lose the list it had. Extension manifest 1.6.0, app manifest 1.3.0.
 *   v1.7.0 - 2026-12-23 - The dashboard in English, Finnish and Spanish, with a language button; the
 *     snippet for the AI stays English. App manifest 1.2.0.
 *   v1.6.0 — 2026-10-27 — resolveRole's owner fallback folds a row owner@node into the local account
 *     only when node is this node (read from the local caller's gaii). A row the owner wrote for
 *     another node's GHII named the local account that shares its local part; that person now matches
 *     only as a visitor carrying the full GHII. Rows by bare name and by owner@this-node resolve as
 *     before. Extension manifest 1.5.0. A copy installed before this keeps its old script until its
 *     instance is updated (secaudit2026oct26, resolveRole:owner-fallback-ignores-node).
 *   v1.5.0 — 2026-10-01 — Before a claim exists, only the account that installed the extension
 *     (ctx.extension.owner, from the node's record, compared with ctx.caller.owner) may claim or
 *     administer it. canAdmin used to open with `!config.ownerGhii`, so on an unclaimed instance every
 *     signed-in caller was admin and the claim op gave the instance to whoever called first; on a
 *     per-owner install that let a stranger take it before the owner opened the dashboard. Claim by
 *     anyone else now answers ok:false, isOwner:false and writes nothing. An instance whose
 *     config.ownerGhii is already set is decided exactly as before. Extension manifest 1.4.0. Audit
 *     2026-10-01, defect A. A copy installed before this keeps its old script until its instance is
 *     updated.
 *   v1.4.0 — 2026-09-13 — admin write ops REFUSE a missing or malformed field with ok:false naming
 *     what the op takes and any field it did not read (assign { user } now says it needs ghii).
 *     Each op used to skip the write when its field was absent and still answer ok:true with the
 *     state it already had, so a misnamed parameter looked applied and governed nothing. setRoles
 *     also refuses a list or a role that is not a list of strings (an array was stored as the role
 *     map), revoke returns `removed`, and an unknown op lists the ops. Extension manifest 1.3.0.
 *     A copy installed before this keeps its old script until its instance is updated.
 *   v1.0.0 — 2026-06-26 — initial: extension (enforcement) + dashboard app.
 *   v1.1.0 — 2026-06-26 — dashboard v2: plain fetch+JWT (fix load), structured role editor,
 *     assignments list, "use in your app / tell your AI" snippet, help text, default-role select.
 *   v1.3.0 — 2026-07-30 — a role now resolves against the caller's OWNER, not the acting GAII, and
 *     the keying is a CONFIGURED axis (`iam.config.subject`: owner | gaii | both) rather than a
 *     constant. Before this, a member's own agent matched no row and silently fell to the default
 *     role, so an approved member lost every paid surface the moment they worked through an agent;
 *     three of the six iam-family extensions on this node exist only as forks that changed that one
 *     line. Resolution accepts all three key shapes (bare account name, owner@node, agent#owner@node)
 *     so an app with an existing roster does not have to migrate it. Also: administration is gated by
 *     CAPABILITY instead of comparing the caller's gaii to config.ownerGhii, which had refused the
 *     owner's OWN agent (and, where an agent did the first claim, locked out the human); the roster
 *     and config are written PRIVATE, because an ext: namespace is world-readable by default and the
 *     old writes served the membership list to anyone who asked; and both actions now return `via`
 *     so a verdict can be checked against its reason. New op setSubject. Backward-compatible:
 *     check{permission}/check{command} keep their shape and gain two fields. See TARGET-055.
 *   v1.2.1 — 2026-07-30 — action schemas were declared as `input_schema:`/`output_schema:`, but the
 *     extension manifest parser reads `input:`/`output:` (services/extension-manifest.ts), so BOTH
 *     schemas were dropped silently: every extension installed from this package advertised check
 *     and admin with no schema at all, which is why an agent could not discover the gate. Renamed to
 *     the keys the parser and build-extension-prompt.ts actually document. Same bug was in
 *     aimeat-marketplace-package.ts. Found while fixing nuotta-iam's keying (TARGET-055); the three
 *     forks with empty schemas inherited it from here.
 *   v1.2.0 — 2026-07-02 — IAM P5: align to the shared level/capability model. BBS ordinal LEVELS per
 *     role (iam.levels, lower = more power, seeded admin:0/editor:10/viewer:20) + a COMMAND MANIFEST
 *     (iam.commands: {id, description, capability, tier}) so agents call app commands gated by the level
 *     model, with a mutation tier (read|write|irreversible → needsConfirmation). check gains a
 *     { command } mode; admin gains setLevels + setCommands. Backward-compatible: check { permission }
 *     and iam.roles/assignments/config are unchanged; new keys default empty.
 */
import type { ExamplePackageDef } from './example-packages.js';

// ── Extension `iam` — server-side enforcement (V8 sandbox: export default async (ctx, input)) ──

/**
 * Resolution shared verbatim by check and admin. Two answers to "who is this caller" inside one
 * extension is how a gate starts disagreeing with the panel that configures it, so this text is
 * identical in both scripts.
 *
 * `subject` decides who a role is keyed to:
 *   owner (default) — a member's agents inherit the member's right; one revoke removes it from all.
 *   gaii            — every agent is enrolled on its own.
 *   both            — owner-keyed, plus an optional per-agent override row.
 *
 * A per-agent override is only an override when the key names an AGENT, i.e. it carries '#'. An
 * owner GHII row (owner@node) has no '#' and IS the person, so matching it in the override branch
 * would report the owner's own sign-in as an agent override and let a GHII row outrank the person.
 * Accepting all three historical key shapes is deliberate: an app that already has a roster does
 * not have to migrate it to become safe.
 */
const RESOLVE_FN = `
  function resolveRole(assignments, subject, caller, owner) {
    // Under 'gaii' every identity is enrolled on its own and NOTHING inherits, so the row is
    // whatever exactly matches the caller — a human under their GHII just as much as an agent
    // under its GAII. Requiring '#' here would have meant a human could hold no role at all under
    // this axis, which is the shape of bug an untested arm hides.
    if (subject === 'gaii') {
      if (caller && Object.prototype.hasOwnProperty.call(assignments, caller)) {
        return { role: assignments[caller], via: caller.indexOf('#') !== -1 ? 'agent' : 'owner' };
      }
      return { role: null, via: 'none' };
    }
    // Under 'both' the override is an AGENT row, and the '#' keeps an owner GHII row from being
    // read as one (it is the person, and the owner branch below is where they belong).
    if (subject !== 'owner' && caller && caller.indexOf('#') !== -1
        && Object.prototype.hasOwnProperty.call(assignments, caller)) {
      return { role: assignments[caller], via: 'agent' };
    }
    if (owner) {
      if (Object.prototype.hasOwnProperty.call(assignments, owner)) return { role: assignments[owner], via: 'owner' };
      // A local caller's owner is a bare name and its gaii ends in @<this node>; a row owner@node is
      // that account only when node is this node. A row for another node's GHII names that person,
      // who arrives as a visitor with the full GHII and matches the exact row above. When the node
      // cannot be read from the caller, the old fold is kept.
      var at = (owner.indexOf('@') === -1 && caller) ? String(caller).lastIndexOf('@') : -1;
      var here = at !== -1 ? String(caller).slice(at + 1).toLowerCase() : null;
      var keys = Object.keys(assignments);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k.indexOf('#') !== -1) continue;
        var kl = String(k).toLowerCase();
        var cut = kl.indexOf('@');
        if ((cut === -1 ? kl : kl.slice(0, cut)) !== owner) continue;
        if (cut !== -1 && here && kl.slice(cut + 1) !== here) continue;
        return { role: assignments[k], via: 'owner' };
      }
    }
    return { role: null, via: 'none' };
  }`;

const SCRIPT_CHECK = `export default async function (ctx, input) {
  const config = (await ctx.memory.get('iam.config')) || {};
  const roles = (await ctx.memory.get('iam.roles')) || {};
  const levels = (await ctx.memory.get('iam.levels')) || {};
  const commands = (await ctx.memory.get('iam.commands')) || [];
  const assignments = (await ctx.memory.get('iam.assignments')) || {};
  const caller = ctx.caller && ctx.caller.gaii;
  // ctx.caller.owner is the bare account name and is the SAME for the human and for every agent
  // they have connected; ctx.caller.gaii is the GHII for the human and the full GAII for an agent.
  const owner = (ctx.caller && ctx.caller.owner) ? String(ctx.caller.owner).toLowerCase() : null;
  const subject = config.subject || 'owner';
${RESOLVE_FN}
  const hit = resolveRole(assignments, subject, caller, owner);
  const role = hit.role || config.defaultRole || null;
  const perms = (role && roles[role]) || [];
  const level = (role && Object.prototype.hasOwnProperty.call(levels, role)) ? levels[role] : null;
  const has = function (cap) { return perms.indexOf('*') !== -1 || perms.indexOf(cap) !== -1; };
  // Command mode: check { command } — resolve the command's required capability + mutation tier so the
  // caller (a human GHII or an agent GAII, identically) knows whether it may run + when to confirm.
  if (input && input.command) {
    let cmd = null;
    for (let i = 0; i < commands.length; i++) { if (commands[i] && commands[i].id === input.command) { cmd = commands[i]; break; } }
    if (!cmd) return { allowed: false, code: 'UNKNOWN_COMMAND', error: 'unknown command', command: input.command, role: role, level: level, subject: subject, via: hit.via };
    return {
      allowed: has(cmd.capability), role: role, level: level, command: cmd.id, capability: cmd.capability,
      tier: cmd.tier || 'write', needsConfirmation: cmd.tier === 'irreversible',
      subject: subject, via: hit.via,
    };
  }
  // Permission mode (legacy — unchanged shape plus the two new fields): check { permission }.
  // \`via\` says WHY the role resolved ('owner' | 'agent' | 'none'). It is not decoration: an
  // allowed:true can be right for the wrong reason, and that is invisible without it.
  const permission = input && input.permission;
  if (!permission) return { allowed: false, code: 'PERMISSION_REQUIRED', error: 'permission or command required' };
  return { allowed: has(permission), role: role, permission: permission, level: level, subject: subject, via: hit.via };
}`;

const SCRIPT_ADMIN = `// One pass: read the role list, decide who the caller is, do the operation. The settings and the
// assignments are written on the version that was read. When another request changed them first, the
// answer is null and the whole pass runs again, the check of the caller's role included, so a role
// that was taken away meanwhile neither comes back nor is used.
const adminOnce = async function (ctx, input) {
  const caller = ctx.caller && ctx.caller.gaii;
  const owner = (ctx.caller && ctx.caller.owner) ? String(ctx.caller.owner).toLowerCase() : null;
  const op = input && input.op;
  const configRead = await ctx.memory.getVersioned('iam.config');
  let config = (configRead && configRead.value) || {};
  const rolesRead = await ctx.memory.getVersioned('iam.roles');
  let roles = rolesRead && rolesRead.value;
  const assignmentsRead = await ctx.memory.getVersioned('iam.assignments');
  let assignments = (assignmentsRead && assignmentsRead.value) || {};
  // Who is a member is personal data about other people, and an extension namespace is
  // world-readable BY DEFAULT: a roster written the plain way is served to anyone who asks for the
  // key. The roster and the config carry PRIV; roles, levels and commands stay public because a
  // capability vocabulary is product configuration, not personal data.
  const PRIV = { visibility: 'private' };
  const saveConfig = async function (value) {
    return (await ctx.memory.set('iam.config', value, Object.assign({ ifVersion: configRead ? configRead.version : 0 }, PRIV))).ok;
  };
  const saveAssignments = async function (value) {
    return (await ctx.memory.set('iam.assignments', value, Object.assign({ ifVersion: assignmentsRead ? assignmentsRead.version : 0 }, PRIV))).ok;
  };
  if (!roles) {
    roles = { admin: ['*'], editor: ['read', 'create', 'edit'], viewer: ['read'] };
    if (!(await ctx.memory.set('iam.roles', roles, { ifVersion: rolesRead ? rolesRead.version : 0 })).ok) return null;
  }
  const levelsRead = await ctx.memory.getVersioned('iam.levels');
  let levels = levelsRead && levelsRead.value;
  if (!levels) {
    levels = { admin: 0, editor: 10, viewer: 20 };  // BBS ordinal, lower = more power
    if (!(await ctx.memory.set('iam.levels', levels, { ifVersion: levelsRead ? levelsRead.version : 0 })).ok) return null;
  }
  let commands = (await ctx.memory.get('iam.commands')) || [];
  const subject = config.subject || 'owner';
${RESOLVE_FN}
  // Administration is gated by CAPABILITY, not by an identity string match. Comparing the caller's
  // gaii against a stored ownerGhii refused the OWNER'S OWN agent, so the owner could not manage
  // members from an AI chat at all; and where an AGENT did the first claim, it locked out the human.
  // ctx.caller.owner cannot tell a human from their agents on its own, because it is the same bare
  // name for both: the human is the caller whose gaii carries no '#'. An agent the owner
  // deliberately narrowed simply does not hold '*', so the narrowing keeps working.
  const ownerBare = config.ownerGhii ? String(config.ownerGhii).toLowerCase().split('@')[0].split('#').pop() : null;
  const isHumanOwner = !!(ownerBare && owner && ownerBare === owner && caller && caller.indexOf('#') === -1);
  // Before a claim exists, only the account that INSTALLED this extension may claim or administer
  // it. ctx.extension.owner is resolved by the node from the extension record, never from the
  // request. It is compared with ctx.caller.owner, the account behind any principal form, so the
  // installer's own agent and the dashboard app's session qualify. The record may hold the
  // installer as a bare name or as name@node; both are this node's account, so the node part is
  // dropped from that side only. caller.owner is left whole: a visitor from another node carries
  // name@home-node there and must not match a local namesake. A route that does not pass
  // ctx.extension leaves installer null, which reads as "not the installer".
  const installer = (ctx.extension && ctx.extension.owner)
    ? String(ctx.extension.owner).toLowerCase().split('#').pop().split('@')[0] : null;
  const isInstaller = !!(installer && owner && installer === owner);
  const myRole = resolveRole(assignments, subject, caller, owner).role;
  const myPerms = (myRole && roles[myRole]) || [];
  // Four ways in, and claim seeds no role, so the roster stays exactly what the owner put there:
  //   - before any claim, the installing account (see above); "whoever calls first" used to be
  //     admin here, and the claim op then handed the instance to that caller,
  //   - the identity that claimed it (unchanged from before, so nobody loses access on upgrade),
  //   - the human owner, which is what the old identity match wrongly excluded when an AGENT claimed,
  //   - anyone whose resolved role holds '*', which is what lets the owner's own agent administer.
  // config.ownerGhii is tested before the identity match so that an unclaimed instance and a call
  // with no gaii (undefined === undefined) cannot pass it.
  const canAdmin = (!config.ownerGhii && isInstaller) || (!!config.ownerGhii && config.ownerGhii === caller)
    || isHumanOwner || myPerms.indexOf('*') !== -1;
  // Whose list it is (ownerGhii) and who a role is keyed to (subject) are the owner's to change, not
  // an admin role's: with them a person who was given a role could take the list from its owner. The
  // owner's own agents are the owner's account, and one gets this far only when it may administer.
  const isOwnerAccount = (!config.ownerGhii && isInstaller) || (!!config.ownerGhii && config.ownerGhii === caller)
    || !!(ownerBare && owner && ownerBare === owner);
  const ownersOnly = function () { return { ok: false, code: 'NOT_OWNER', error: 'forbidden: only the owner of this role list changes ownerGhii and subject' }; };
  if (op === 'claim') {
    if (!config.ownerGhii) {
      if (!isInstaller) {
        return { ok: false, code: 'NOT_INSTALLER', error: 'forbidden: only the account that installed this IAM extension can claim it', ownerGhii: null, isOwner: false };
      }
      config.ownerGhii = caller;
      if (config.defaultRole === undefined) config.defaultRole = 'viewer';
      if (config.subject === undefined) config.subject = 'owner';
      if (!(await saveConfig(config))) return null;
      return { ok: true, ownerGhii: config.ownerGhii, isOwner: true, subject: config.subject };
    }
    return { ok: true, ownerGhii: config.ownerGhii, isOwner: canAdmin, subject: config.subject || 'owner' };
  }
  if (op === 'getState') {
    if (!canAdmin) return { ok: true, ownerGhii: config.ownerGhii || null, isOwner: false, roles: roles, levels: levels, commands: commands, config: { defaultRole: config.defaultRole, subject: subject }, assignments: {}, subject: subject };
    return { ok: true, ownerGhii: config.ownerGhii || null, isOwner: true, config: config, roles: roles, levels: levels, commands: commands, assignments: assignments, subject: subject };
  }
  // \`code\` is the refusal for an app: it never changes with the wording, and the app shows its own
  // words for it in the page's language. \`error\` is the English sentence an AI reads.
  if (!canAdmin) return { ok: false, code: 'NOT_OWNER', error: 'forbidden: owner only' };
  // Every write op checks the field it reads and REFUSES when it is missing or the wrong shape. Each
  // op used to be written as "if the field is there, apply it" and then answer ok:true either way,
  // with the state it already had, so assign sent as { user, role } or setConfig with its settings
  // at the top level looked done and changed nothing. The refusal names what the op takes and any
  // field it does not read, because a misnamed field is the usual cause. A field it does not read is
  // NOT a refusal on its own: the shared iam panel sends owner and note beside ghii.
  const OP_FIELDS = {
    setSubject: ['subject'], setConfig: ['config'], setRoles: ['roles'], setLevels: ['levels'],
    setCommands: ['commands'], assign: ['ghii', 'role'], revoke: ['ghii'],
  };
  const isMap = function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); };
  const isText = function (v) { return typeof v === 'string' && v.trim().length > 0; };
  const refuse = function (problem) {
    const takes = OP_FIELDS[op] || [];
    const ignored = Object.keys(input || {}).filter(function (k) { return k !== 'op' && takes.indexOf(k) === -1; });
    return {
      ok: false,
      code: 'INPUT_INVALID',
      error: op + ' ' + problem + (ignored.length ? ' (this op does not read: ' + ignored.join(', ') + ')' : '')
        + '. It takes: ' + takes.join(', ') + '.',
      takes: takes, ignored: ignored,
    };
  };
  const isSubject = function (v) { return v === 'owner' || v === 'gaii' || v === 'both'; };
  if (op === 'setSubject') {
    if (!isSubject(input.subject)) {
      return refuse('needs subject set to owner, gaii or both, got ' + JSON.stringify(input.subject === undefined ? null : input.subject));
    }
    if (input.subject !== subject && !isOwnerAccount) return ownersOnly();
    config = Object.assign({}, config, { subject: input.subject });
    if (!(await saveConfig(config))) return null;
    return { ok: true, subject: config.subject };
  }
  if (op === 'setConfig') {
    if (!isMap(input.config)) return refuse('needs config as a map of settings, e.g. { config: { defaultRole: "viewer" } }');
    // The same value sent back changes nothing, so settings that were read whole can be sent whole.
    const changes = function (field, now) { return Object.prototype.hasOwnProperty.call(input.config, field) && input.config[field] !== now; };
    if (changes('subject', subject) && !isSubject(input.config.subject)) return refuse('needs config.subject to be owner, gaii or both');
    if ((changes('ownerGhii', config.ownerGhii) || changes('subject', subject)) && !isOwnerAccount) return ownersOnly();
    config = Object.assign({}, config, input.config);
    if (!(await saveConfig(config))) return null;
    return { ok: true, config: config };
  }
  if (op === 'setRoles') {
    if (!isMap(input.roles)) return refuse('needs roles as a map of role name to a list of permissions');
    const badRole = Object.keys(input.roles).filter(function (r) {
      const p = input.roles[r];
      return !Array.isArray(p) || p.some(function (x) { return typeof x !== 'string'; });
    });
    if (badRole.length) return refuse('needs every role to be a list of permission strings; not a list: ' + badRole.join(', '));
    roles = input.roles; await ctx.memory.set('iam.roles', roles);
    return { ok: true, roles: roles };
  }
  if (op === 'setLevels') {
    if (!isMap(input.levels)) return refuse('needs levels as a map of role name to a number');
    const badLevel = Object.keys(input.levels).filter(function (r) { return typeof input.levels[r] !== 'number' || !isFinite(input.levels[r]); });
    if (badLevel.length) return refuse('needs every level to be a number; not a number: ' + badLevel.join(', '));
    levels = input.levels; await ctx.memory.set('iam.levels', levels);
    return { ok: true, levels: levels };
  }
  if (op === 'setCommands') {
    if (!Array.isArray(input.commands)) return refuse('needs commands as a list of { id, capability, tier, description }');
    const badCmd = input.commands.findIndex(function (c) { return !isMap(c) || !isText(c.id) || !isText(c.capability); });
    if (badCmd !== -1) return refuse('needs every command to have an id and a capability; entry ' + badCmd + ' does not');
    commands = input.commands; await ctx.memory.set('iam.commands', commands);
    return { ok: true, commands: commands };
  }
  if (op === 'assign') {
    const missing = ['ghii', 'role'].filter(function (f) { return !isText(input[f]); });
    if (missing.length) return refuse('needs ' + missing.join(' and ') + ' as a non-empty string');
    assignments[input.ghii] = input.role;
    if (!(await saveAssignments(assignments))) return null;
    return { ok: true, assignments: assignments };
  }
  if (op === 'revoke') {
    if (!isText(input.ghii)) return refuse('needs ghii as a non-empty string');
    // removed says whether that key held a role. A revoke of a key spelled differently from the
    // assignment (a bare name against an owner@node row) removes nothing, and ok alone hid that.
    const removed = Object.prototype.hasOwnProperty.call(assignments, input.ghii);
    if (removed) {
      delete assignments[input.ghii];
      if (!(await saveAssignments(assignments))) return null;
    }
    return { ok: true, removed: removed, assignments: assignments };
  }
  return { ok: false, code: 'UNKNOWN_OP', error: 'unknown op ' + JSON.stringify(op === undefined ? null : op)
    + '. Ops: claim, getState, setSubject, setConfig, setRoles, setLevels, setCommands, assign, revoke.' };
};
export default async function (ctx, input) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const done = await adminOnce(ctx, input);
    if (done) return done;
  }
  return { ok: false, code: 'ROLES_BUSY', error: 'too many changes to this role list at once, try again' };
}`;

const EXTENSION_IAM = JSON.stringify({
  manifest: [
    'metadata:',
    '  name: iam',
    '  version: 1.7.0',
    '  description: In-app role & permission management with server-side enforcement. A role is keyed to the caller OWNER by default, so a member who works through an agent is covered by one entry and one revoke removes it from all of their agents; subject gaii or both change that. BBS levels + command manifest.',
    '  author: operator',
    'required_apis:',
    '  - memory',
    'actions:',
    '  - id: check',
    '    method: POST',
    '    path: /check',
    '    description: "Check whether the caller may do something — pass { permission } for a raw capability or { command } to resolve an app command (returns its mutation tier + needsConfirmation). Any authenticated user. The answer contains `via` (owner | agent | none) so the reason a role resolved is visible, not just the verdict."',
    '    input: { type: object, properties: { permission: { type: string }, command: { type: string } } }',
    '    output: { type: object, properties: { allowed: { type: boolean }, role: { type: string }, level: { type: number }, tier: { type: string }, needsConfirmation: { type: boolean }, subject: { type: string }, via: { type: string }, code: { type: string }, error: { type: string } } }',
    '    script: check.js',
    '  - id: admin',
    '    method: POST',
    '    path: /admin',
    '    description: "Role, assignment and config management, multiplexed by op (claim, getState, setConfig, setSubject, setRoles, setLevels, setCommands, assign, revoke). Gated by capability: the human owner always qualifies, and so does any caller whose resolved role holds *, which is what lets the owner manage members through their own agent. Only the account of the owner changes ownerGhii and subject. Before the first claim, only the account that installed the extension may claim or administer it."',
    '    input: { type: object, properties: { op: { type: string }, ghii: { type: string }, role: { type: string }, subject: { type: string }, roles: { type: object }, levels: { type: object }, config: { type: object }, commands: { type: array } }, required: [op] }',
    '    output: { type: object, properties: { ok: { type: boolean }, isOwner: { type: boolean }, ownerGhii: { type: string }, subject: { type: string }, assignments: { type: object }, roles: { type: object }, levels: { type: object }, commands: { type: array }, config: { type: object }, removed: { type: boolean }, takes: { type: array }, ignored: { type: array }, code: { type: string }, error: { type: string } } }',
    '    script: admin.js',
  ].join('\n'),
  scripts: {
    'check.js': SCRIPT_CHECK,
    'admin.js': SCRIPT_ADMIN,
  },
});

// ── App `iam-dashboard` v2 — owner UI (calls /v1/ext/iam/*, rewritten to scoped name on install) ──

const APP_DASHBOARD = `<!DOCTYPE html>
<!-- AIMEAT App Manifest
name: iam-dashboard
version: 1.4.0
description: Manage roles, permissions, and user assignments for your app (aimeat-iam).
entry: index.html
-->
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="aimeat-scopes" content="ext:invoke" />
  <title>IAM — Roles &amp; Permissions</title>
  <link href="/lib/daisyui@5.css" rel="stylesheet" type="text/css" />
  <link href="/lib/aimeat-daisyui-bridge.css" rel="stylesheet" type="text/css" />
  <script src="/lib/tailwindcss@4.js"></script>
</head>
<body class="bg-base-100 text-base-content min-h-screen">
  <nav class="navbar bg-base-200 px-4 shadow-sm sticky top-0 z-50">
    <div class="flex-1"><span class="text-lg font-bold" data-t="title">IAM — Roles &amp; Permissions</span></div>
    <button id="lang" class="btn btn-ghost btn-sm px-2 shrink-0">FI</button>
    <div class="flex-none"><span id="login"></span></div>
  </nav>
  <main class="max-w-3xl mx-auto p-4 flex flex-col gap-4">
    <div id="status" class="alert">Loading…</div>

    <details class="collapse collapse-arrow bg-base-200">
      <summary class="collapse-title font-semibold" data-t="how"></summary>
      <div class="collapse-content text-sm opacity-80 flex flex-col gap-1">
        <p data-h="how1"></p>
        <p data-h="how2"></p>
        <p data-h="how3"></p>
        <p data-h="how4"></p>
      </div>
    </details>

    <section class="card bg-base-200 shadow"><div class="card-body">
      <h2 class="card-title" data-t="defaultRole"></h2>
      <p class="text-sm opacity-70" data-t="defaultRoleText"></p>
      <div class="flex flex-wrap gap-2 items-center mt-2">
        <select id="defaultRole" class="select select-bordered select-sm"></select>
        <button id="saveDefault" class="btn btn-sm btn-primary" data-t="save"></button>
      </div>
    </div></section>

    <section class="card bg-base-200 shadow"><div class="card-body">
      <h2 class="card-title" data-t="roles"></h2>
      <p class="text-sm opacity-70" data-h="rolesText"></p>
      <div id="rolesEditor" class="flex flex-col gap-2 mt-2"></div>
      <div class="flex gap-2 mt-2">
        <button id="addRole" class="btn btn-sm btn-ghost" data-t="addRole"></button>
        <button id="saveRoles" class="btn btn-sm btn-primary" data-t="saveRoles"></button>
      </div>
    </div></section>

    <section class="card bg-base-200 shadow"><div class="card-body">
      <h2 class="card-title"><span data-t="users"></span> <span id="assignCount" class="badge badge-sm"></span></h2>
      <p class="text-sm opacity-70" data-t="usersText"></p>
      <div class="flex flex-wrap gap-2 items-end mt-2">
        <input id="assignGhii" class="input input-bordered input-sm flex-1 min-w-48" data-p="ghiiHint" />
        <select id="assignRole" class="select select-bordered select-sm"></select>
        <button id="assignBtn" class="btn btn-sm btn-primary" data-t="assign"></button>
      </div>
      <div id="assignments" class="mt-3 flex flex-col gap-1"></div>
    </div></section>

    <section class="card bg-base-200 shadow"><div class="card-body">
      <h2 class="card-title"><span data-t="use"></span> <span class="badge badge-sm badge-info" data-t="tellAi"></span></h2>
      <p class="text-sm opacity-70" data-t="useText"></p>
      <textarea id="aiSnippet" class="textarea textarea-bordered font-mono text-xs mt-2" rows="9" readonly></textarea>
      <button id="copySnippet" class="btn btn-sm mt-2 self-start" data-t="copy"></button>
    </div></section>

    <section class="card bg-base-200 shadow"><div class="card-body">
      <h2 class="card-title" data-t="test"></h2>
      <p class="text-sm opacity-70" data-h="testText"></p>
      <div class="flex flex-wrap gap-2 items-center mt-2">
        <input id="checkPerm" class="input input-bordered input-sm" data-p="permHint" />
        <button id="checkBtn" class="btn btn-sm" data-t="check"></button>
        <span id="checkResult" class="badge"></span>
      </div>
      <p class="text-xs opacity-60 mt-2" data-h="deniedText"></p>
    </div></section>
  </main>

  <script src="/v1/libs/aimeat-auth.js"></script>
  <script>
    var EXT = '/v1/ext/iam';
    var session = null, state = null;

    // The words: en / fi / es. data-t = text, data-h = text with markup, data-p = placeholder.
    var T = {
      en: {
        title: 'IAM — Roles & Permissions', how: 'How this works',
        how1: '• A <b>role</b> is a named set of <b>permissions</b> (verbs your app cares about, e.g. <code>read</code>, <code>delete</code>). <code>*</code> means all.',
        how2: '• You <b>assign</b> a role to each user by their GHII. Unassigned users fall back to the <b>default role</b> below (empty = denied).',
        how3: '• Your app asks the server <em>“can this user do X?”</em> by calling <code>check</code>. Enforcement is <b>server-side</b> — the client UI can only hint, never bypass it.',
        how4: '• Use the <b>“Use in your app”</b> box to copy a ready snippet (and an AI prompt) once your roles are set.',
        defaultRole: 'Default role', defaultRoleText: 'What an unassigned user gets. Empty = no access (deny).', save: 'Save',
        roles: 'Roles & permissions', rolesText: 'Each role maps to a comma-separated permission list. Use <code>*</code> for all.',
        addRole: '+ Add role', saveRoles: 'Save roles', users: 'User assignments',
        usersText: 'Registered users and their level. Anyone not listed gets the default role.',
        ghiiHint: 'user GHII (e.g. bob@aimeat-local-001-dev)', assign: 'Assign',
        use: 'Use in your app', tellAi: 'tell your AI', useText: 'Paste this into the AI building your app, or into your app’s code, to enforce these roles.', copy: 'Copy',
        test: 'Test a permission check',
        testText: 'Runs the server-side <code>check</code> as <em>you</em> (the current user). This is exactly what your app calls — and what "deny" looks like to it.',
        permHint: 'permission (e.g. delete)', check: 'Check',
        deniedText: 'A denied check returns <code>{ allowed: false }</code>. <b>Your app</b> decides what the user sees — hide the control, grey it out, or show "You don’t have permission". aimeat-iam just gives the verdict.',
        loading: 'Loading…', signIn: 'Log in to manage roles.', deny: '(deny)', roleHint: 'role', permsHint: 'read, create, … or *',
        assigned: '{n} assigned', noneAssigned: 'No assignments yet — everyone gets the default role.', remove: 'Remove',
        owner: 'You are the owner — manage roles below.', notOwner: 'You are not the owner of this IAM instance (read-only).',
        error: 'Error: {why}', defaultSaved: 'Default role saved.', rolesSaved: 'Roles saved.', copied: 'Snippet copied.',
        allowed: 'ALLOWED', denied: 'DENIED', role: 'role: {role}', noRole: '(none)',
        refused: 'The change was not saved. Try again in a moment.', refusedWhy: 'The change was not saved: {why}',
        err_NOT_OWNER: 'The change was not saved: you do not have the right to manage these roles. Ask the owner for it.',
        err_INPUT_INVALID: 'The change was not saved: something is missing or in the wrong form. Check the names and permissions and try again.',
        err_ROLES_BUSY: 'The change was not saved: somebody else changed the roles at the same time. Try again in a moment.'
      },
      fi: {
        title: 'IAM: roolit ja oikeudet', how: 'Näin tämä toimii',
        how1: '• <b>Rooli</b> on nimetty joukko <b>oikeuksia</b>. Oikeus on teko, jonka sovelluksesi tuntee, esimerkiksi <code>read</code> tai <code>delete</code>. <code>*</code> tarkoittaa kaikkia.',
        how2: '• <b>Annat</b> käyttäjälle roolin hänen käyttäjätunnuksellaan (GHII). Jos käyttäjällä ei ole roolia, hän saa alla olevan <b>oletusroolin</b>. Tyhjä oletusrooli tarkoittaa, ettei hän pääse sisään.',
        how3: '• Sovelluksesi kysyy palvelimelta <em>”saako tämä käyttäjä tehdä tämän?”</em> kutsulla <code>check</code>. <b>Palvelin</b> valvoo oikeuksia. Sivu voi vain näyttää tuloksen, ei ohittaa sitä.',
        how4: '• Kun roolit ovat valmiit, kopioi valmis ohje tekoälylle kohdasta <b>Käytä sovelluksessasi</b>.',
        defaultRole: 'Oletusrooli', defaultRoleText: 'Tämän roolin saa käyttäjä, jolle et ole antanut roolia. Tyhjä: ei pääsyä.', save: 'Tallenna',
        roles: 'Roolit ja oikeudet', rolesText: 'Kirjoita roolin oikeudet pilkuilla erotettuina. <code>*</code> tarkoittaa kaikkia.',
        addRole: '+ Lisää rooli', saveRoles: 'Tallenna roolit', users: 'Käyttäjien roolit',
        usersText: 'Käyttäjät, joilla on rooli. Kaikki muut saavat oletusroolin.',
        ghiiHint: 'käyttäjätunnus (GHII), esim. bob@aimeat-local-001-dev', assign: 'Anna rooli',
        use: 'Käytä sovelluksessasi', tellAi: 'anna tekoälyllesi', useText: 'Liitä tämä tekoälylle, joka tekee sovellustasi, tai sovelluksesi koodiin. Sen jälkeen roolit ovat voimassa sovelluksessa.', copy: 'Kopioi',
        test: 'Kokeile oikeutta',
        testText: 'Kutsuu palvelimen toimintoa <code>check</code> <em>sinun</em> nimissäsi. Sovelluksesi tekee saman kutsun ja saa saman vastauksen.',
        permHint: 'oikeus, esim. delete', check: 'Tarkista',
        deniedText: 'Kun oikeutta ei ole, vastaus on <code>{ allowed: false }</code>. <b>Sovelluksesi</b> päättää, mitä käyttäjä näkee: piilota painike, näytä se harmaana tai kerro, ettei oikeutta ole. aimeat-iam antaa vain vastauksen.',
        loading: 'Ladataan…', signIn: 'Kirjaudu sisään, niin voit hallita rooleja.', deny: '(ei pääsyä)', roleHint: 'rooli', permsHint: 'read, create, … tai *',
        assigned: 'rooleja annettu: {n}', noneAssigned: 'Kenelläkään ei ole vielä omaa roolia. Kaikki saavat oletusroolin.', remove: 'Poista',
        owner: 'Olet omistaja. Hallitse rooleja alla.', notOwner: 'Et ole tämän rooliluettelon omistaja. Voit vain katsoa.',
        error: 'Virhe: {why}', defaultSaved: 'Oletusrooli tallennettu.', rolesSaved: 'Roolit tallennettu.', copied: 'Ohje kopioitu.',
        allowed: 'SAA TEHDÄ', denied: 'EI SAA TEHDÄ', role: 'rooli: {role}', noRole: '(ei roolia)',
        refused: 'Muutosta ei tallennettu. Yritä hetken päästä uudelleen.', refusedWhy: 'Muutosta ei tallennettu: {why}',
        err_NOT_OWNER: 'Muutosta ei tallennettu: sinulla ei ole oikeutta hallita näitä rooleja. Pyydä oikeutta omistajalta.',
        err_INPUT_INVALID: 'Muutosta ei tallennettu: jokin tieto puuttuu tai on väärässä muodossa. Tarkista nimet ja oikeudet ja yritä uudelleen.',
        err_ROLES_BUSY: 'Muutosta ei tallennettu: joku muu muutti rooleja samaan aikaan. Yritä hetken päästä uudelleen.'
      },
      es: {
        title: 'IAM: roles y permisos', how: 'Cómo funciona',
        how1: '• Un <b>rol</b> es un conjunto de <b>permisos</b> con nombre. Un permiso es una acción que tu aplicación conoce, por ejemplo <code>read</code> o <code>delete</code>. <code>*</code> significa todos.',
        how2: '• <b>Asignas</b> un rol a cada usuario con su identificador (GHII). Quien no tiene rol recibe el <b>rol predeterminado</b> de abajo. Si está vacío, no tiene acceso.',
        how3: '• Tu aplicación pregunta al servidor <em>«¿este usuario puede hacer esto?»</em> con la llamada <code>check</code>. El <b>servidor</b> aplica los permisos. La página solo muestra el resultado y no puede saltárselo.',
        how4: '• Cuando tus roles estén listos, copia las instrucciones para la IA en <b>Úsalo en tu aplicación</b>.',
        defaultRole: 'Rol predeterminado', defaultRoleText: 'Lo recibe el usuario que no tiene un rol asignado. Vacío: sin acceso.', save: 'Guardar',
        roles: 'Roles y permisos', rolesText: 'Escribe los permisos de cada rol separados por comas. <code>*</code> significa todos.',
        addRole: '+ Agregar rol', saveRoles: 'Guardar roles', users: 'Roles de los usuarios',
        usersText: 'Usuarios que tienen un rol. Los demás reciben el rol predeterminado.',
        ghiiHint: 'identificador del usuario (GHII), p. ej., bob@aimeat-local-001-dev', assign: 'Asignar',
        use: 'Úsalo en tu aplicación', tellAi: 'dáselo a tu IA', useText: 'Pega esto en la IA que crea tu aplicación, o en el código de tu aplicación, para aplicar estos roles.', copy: 'Copiar',
        test: 'Prueba un permiso',
        testText: 'Llama a <code>check</code> en el servidor en <em>tu</em> nombre. Tu aplicación hace la misma llamada y recibe la misma respuesta.',
        permHint: 'permiso, p. ej., delete', check: 'Comprobar',
        deniedText: 'Cuando no hay permiso, la respuesta es <code>{ allowed: false }</code>. <b>Tu aplicación</b> decide qué ve el usuario: ocultar el botón, mostrarlo en gris o avisar que no tiene permiso. aimeat-iam solo da la respuesta.',
        loading: 'Cargando…', signIn: 'Inicia sesión para administrar los roles.', deny: '(sin acceso)', roleHint: 'rol', permsHint: 'read, create, … o *',
        assigned: 'asignados: {n}', noneAssigned: 'Todavía nadie tiene un rol propio. Todos reciben el rol predeterminado.', remove: 'Quitar',
        owner: 'Eres el propietario. Administra los roles abajo.', notOwner: 'No eres el propietario de estos roles. Solo puedes verlos.',
        error: 'Error: {why}', defaultSaved: 'Rol predeterminado guardado.', rolesSaved: 'Roles guardados.', copied: 'Instrucciones copiadas.',
        allowed: 'PERMITIDO', denied: 'NO PERMITIDO', role: 'rol: {role}', noRole: '(ninguno)',
        refused: 'El cambio no se guardó. Inténtalo de nuevo en un momento.', refusedWhy: 'El cambio no se guardó: {why}',
        err_NOT_OWNER: 'El cambio no se guardó: no tienes permiso para administrar estos roles. Pídeselo al propietario.',
        err_INPUT_INVALID: 'El cambio no se guardó: falta un dato o no tiene el formato correcto. Revisa los nombres y permisos e inténtalo de nuevo.',
        err_ROLES_BUSY: 'El cambio no se guardó: otra persona cambió los roles al mismo tiempo. Inténtalo de nuevo en un momento.'
      }
    };
    var LANGS = ['en', 'fi', 'es'];
    var lang = (navigator.language || 'en').slice(0, 2);
    if (LANGS.indexOf(lang) === -1) lang = 'en';
    function nextLang() { return LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length]; }
    function t(k, v) { return T[lang][k].replace(/\\{(\\w+)\\}/g, function (m, n) { return v && v[n] != null ? String(v[n]) : m; }); }
    var statusNow = { k: 'loading' }, checked = null;   // not "status": window.status is a string
    function words() {
      document.documentElement.lang = lang;
      document.title = t('title');
      document.getElementById('lang').textContent = nextLang().toUpperCase();
      document.querySelectorAll('[data-t]').forEach(function (e) { e.textContent = t(e.dataset.t); });
      document.querySelectorAll('[data-h]').forEach(function (e) { e.innerHTML = t(e.dataset.h); });
      document.querySelectorAll('[data-p]').forEach(function (e) { e.placeholder = t(e.dataset.p); });
      document.getElementById('status').textContent = t(statusNow.k, statusNow.v);
      if (state) renderAssignments();
      renderChecked();
    }
    // The answer of the last check, kept so that a change of language can write it again.
    function renderChecked() {
      if (!checked) return;
      var b = document.getElementById('checkResult');
      b.className = 'badge ' + (checked.allowed ? 'badge-success' : 'badge-error');
      b.textContent = t(checked.allowed ? 'allowed' : 'denied') + ' · ' + t('role', { role: checked.role || t('noRole') });
    }
    document.getElementById('lang').onclick = function () { lang = nextLang(); words(); };

    function call(action, body) {
      return fetch(EXT + '/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (session && session.jwt) },
        body: JSON.stringify(body || {})
      }).then(function (r) { return r.json(); });
    }
    function admin(op, extra) { return call('admin', Object.assign({ op: op }, extra || {})); }
    function setStatus(k, cls, v) { statusNow = { k: k, v: v }; var el = document.getElementById('status'); el.className = 'alert ' + (cls || ''); el.textContent = t(k, v); }
    // True when the server refused the change, and then the status line says why. The key is kept, so
    // a change of language writes it again. A code without words here shows the extension's own text
    // after a sentence in the page's language, as the error line above it does.
    function refused(r) {
      var d = r && r.data;
      if (d && d.ok !== false) return false;
      var k = 'err_' + ((d && d.code) || '');
      var why = (d && d.error) || (r && r.error && r.error.message);
      if (T.en[k]) setStatus(k, 'alert-error', d);
      else setStatus(why ? 'refusedWhy' : 'refused', 'alert-error', { why: why });
      return true;
    }
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

    function roleOptions(sel, includeDeny) {
      var names = Object.keys((state && state.roles) || {});
      sel.innerHTML = '';
      if (includeDeny) { var none = new Option(t('deny'), ''); none.dataset.t = 'deny'; sel.appendChild(none); }
      names.forEach(function (n) { sel.appendChild(new Option(n, n)); });
    }
    function renderRolesEditor() {
      var host = document.getElementById('rolesEditor'); host.innerHTML = '';
      var roles = (state && state.roles) || {};
      Object.keys(roles).forEach(function (name) { host.appendChild(roleRow(name, (roles[name] || []).join(', '))); });
    }
    function roleRow(name, perms) {
      var row = el('div', 'flex gap-2 items-center');
      var n = el('input', 'input input-bordered input-sm w-32'); n.value = name; n.dataset.p = 'roleHint'; n.placeholder = t('roleHint');
      var p = el('input', 'input input-bordered input-sm flex-1'); p.value = perms; p.dataset.p = 'permsHint'; p.placeholder = t('permsHint');
      var rm = el('button', 'btn btn-xs btn-ghost', '✕');
      rm.onclick = function () { row.remove(); };
      row.dataset.row = '1'; row._name = n; row._perms = p;
      row.appendChild(n); row.appendChild(p); row.appendChild(rm);
      return row;
    }
    function collectRoles() {
      var out = {};
      document.querySelectorAll('#rolesEditor [data-row]').forEach(function (row) {
        var name = row._name.value.trim(); if (!name) return;
        out[name] = row._perms.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      });
      return out;
    }
    function renderAssignments() {
      var host = document.getElementById('assignments'); host.innerHTML = '';
      var a = (state && state.assignments) || {}; var keys = Object.keys(a);
      document.getElementById('assignCount').textContent = t('assigned', { n: keys.length });
      if (!keys.length) { host.appendChild(el('div', 'opacity-60 text-sm', t('noneAssigned'))); return; }
      keys.forEach(function (ghii) {
        var row = el('div', 'flex items-center gap-2 text-sm');
        row.appendChild(el('span', 'badge badge-info', a[ghii]));
        row.appendChild(el('span', 'flex-1 font-mono', ghii));
        var rm = el('button', 'btn btn-xs btn-ghost', t('remove'));
        rm.onclick = function () { admin('revoke', { ghii: ghii }).then(function (r) { if (refused(r)) return; state.assignments = r.data.assignments; renderAssignments(); }); };
        row.appendChild(rm); host.appendChild(row);
      });
    }
    function renderSnippet() {
      var base = location.origin + EXT;
      var roles = (state && state.roles) || {};
      var lines = Object.keys(roles).map(function (n) { return '  - ' + n + ': ' + (roles[n].indexOf('*') !== -1 ? 'everything' : roles[n].join(', ')); });
      var def = (state && state.config && state.config.defaultRole) || '(deny)';
      var t =
        'This app uses aimeat-iam for access control. Roles:\\n' + lines.join('\\n') + '\\n' +
        'Unassigned users get: ' + def + '\\n\\n' +
        'Before any privileged action, ask the server if the current user is allowed:\\n' +
        '  const r = await session.fetch("' + base + '/check", {\\n' +
        '    method: "POST", body: JSON.stringify({ permission: "delete" })\\n' +
        '  });\\n' +
        '  if (!r.data.allowed) return refuse(); // hide/disable/΄no permission΄\\n\\n' +
        'Enforce it SERVER-SIDE (in the action that mutates data), not just by hiding UI — the client check is only a hint.';
      document.getElementById('aiSnippet').value = t;
    }
    function render() {
      setStatus(state.isOwner ? 'owner' : 'notOwner', state.isOwner ? 'alert-success' : 'alert-warning');
      roleOptions(document.getElementById('defaultRole'), true);
      document.getElementById('defaultRole').value = (state.config && state.config.defaultRole) || '';
      roleOptions(document.getElementById('assignRole'), false);
      renderRolesEditor(); renderAssignments(); renderSnippet();
    }
    function refresh() { return admin('getState').then(function (r) { state = r.data; render(); }); }

    function boot(s) {
      session = s;
      admin('claim').then(refresh).catch(function (e) { setStatus('error', 'alert-error', { why: e && e.message ? e.message : e }); });
      document.getElementById('saveDefault').onclick = function () {
        admin('setConfig', { config: { defaultRole: document.getElementById('defaultRole').value } }).then(function (r) { if (refused(r)) return; state.config = r.data.config; setStatus('defaultSaved', 'alert-success'); });
      };
      document.getElementById('addRole').onclick = function () { document.getElementById('rolesEditor').appendChild(roleRow('', '')); };
      document.getElementById('saveRoles').onclick = function () {
        admin('setRoles', { roles: collectRoles() }).then(function (r) { if (refused(r)) return; state.roles = r.data.roles; render(); setStatus('rolesSaved', 'alert-success'); });
      };
      document.getElementById('assignBtn').onclick = function () {
        var ghii = document.getElementById('assignGhii').value.trim(); var role = document.getElementById('assignRole').value;
        if (!ghii || !role) return;
        admin('assign', { ghii: ghii, role: role }).then(function (r) { if (refused(r)) return; state.assignments = r.data.assignments; renderAssignments(); document.getElementById('assignGhii').value = ''; });
      };
      document.getElementById('checkBtn').onclick = function () {
        var perm = document.getElementById('checkPerm').value.trim(); if (!perm) return;
        call('check', { permission: perm }).then(function (r) {
          checked = r.data; renderChecked();
        });
      };
      document.getElementById('copySnippet').onclick = function () {
        var ta = document.getElementById('aiSnippet'); ta.select();
        navigator.clipboard.writeText(ta.value).then(function () { setStatus('copied', 'alert-success'); }, function () {});
      };
    }

    words();
    var booted = false;
    function tryBoot() { if (booted) return; var s = AIMEAT.auth.getSession && AIMEAT.auth.getSession(); if (s && s.jwt) { booted = true; boot(s); } }
    AIMEAT.auth.mountLoginButton('#login', { onLogin: function () { tryBoot(); }, onLogout: function () {
      // The role list and the assignments are the person's who signed out, so the page starts from the beginning.
      if (booted) location.reload(); else setStatus('signIn', 'alert-warning');
    } });
    // Poll until a session is available — the app-origin grant/silent login resolves async and
    // may take a while (and does not reliably call onLogin), so don't time the poll out early.
    var _biv = setInterval(function () { tryBoot(); if (booted) clearInterval(_biv); }, 300);
    tryBoot();
  </script>
</body>
</html>`;

// ── Package definition ───────────────────────────────────────────────

export function aimeatIamPackage(): ExamplePackageDef {
  return {
    name: 'aimeat-iam',
    description: 'In-app role & permission management (RBAC). Define roles and a permission matrix, assign roles to users by GHII, and set a configurable default role — all enforced server-side by a sandboxed extension. The owner manages everything from the dashboard, which also gives the AI a ready snippet for wiring enforcement into the app.',
    category: 'security',
    tags: ['iam', 'rbac', 'roles', 'permissions', 'access-control', 'security'],
    visibility: 'public',
    components: [
      { id: 'extension-iam', type: 'extension', label: 'IAM Enforcement Extension', content: EXTENSION_IAM, dependencies: [] },
      { id: 'app-dashboard', type: 'app', label: 'IAM Dashboard', content: APP_DASHBOARD, dependencies: ['extension-iam'] },
    ],
    templateListing: {
      title: 'aimeat-iam — Roles & Permissions',
      description: 'Add per-app user management to any AIMEAT app. The owner defines roles, a permission matrix, and a configurable default role, and assigns roles to users by GHII. Permission checks are enforced server-side by a sandboxed extension — client UI can only hint, never bypass. The dashboard also generates a copy-paste snippet that tells your AI how to wire enforcement into the app. Distinct from app-grant scopes (this is in-app user↔app rights, not token scopes).',
      category: 'security',
      tags: ['iam', 'rbac', 'roles', 'permissions', 'access-control'],
    },
  };
}
