/**
 * @file company-brain-package.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Installable package "company-brain" — a company that remembers, after one install.
 *   Installing it registers three components under the owner's own identity: the brain itself, the
 *   sandboxed caretaker that keeps the source register honest, and the cortex lib the app reaches
 *   the caretaker through.
 *
 *   IT HANGS OFF A COMPANY, AND IT KNOWS WHICH ONE FROM ITS ADDRESS. Served at
 *   `{slug}.co.<apex>`, the first label of the host IS the company slug, and one pass over
 *   GET /v1/companies turns it into the record. That is what lets one owner install this once per
 *   company with no configuration channel at all — and there is none: install takes `version`,
 *   `label` and `dry_run`, and none of the three reaches a component. The address is the parameter.
 *
 *   THE KNOWLEDGE IS NOT SEEDED INTO ANYBODY'S MEMORY. Facts, entities, gaps and findings live in
 *   the owner's OWN organism as workspace records, and the app finds that workspace by the CONTRACT
 *   its manifest declares rather than by a stored id. The company's twelve registered fields become
 *   its first anchored facts, each pointing back at the entry the owner wrote themselves.
 *
 *   THE CARETAKER COSTS NOTHING TO RUN. A `kind: extension` schedule executes a sandbox action
 *   server-side with no model call, so the weekly check spends no tokens and needs no key of the
 *   owner's. It maintains the source register, which is why that register lives in the extension's
 *   own private namespace: a sandboxed extension can read an owner's memory only where it is
 *   public, so a register kept in the workspace would be invisible to the one job that exists to
 *   check it.
 *
 *   THE APP NEVER CALLS /v1/ext/. An app may only ask for the scopes in the app-grant vocabulary and
 *   there is no `ext:` word in it; reaching an extension is cortex's job. The app trusts cortex,
 *   cortex trusts the extension, and no layer skips the one below.
 *
 *   GENERATED FILE — do not edit by hand. Edit the sources in packages/company-brain/ and re-run
 *   `node packages/build-company-brain-pkg.mjs`.
 * @version-history
 *   v1.1.1 - 2026-12-26 - The data map names the record of the brains the person has agreed to open.
 *   v1.1.0 - 2026-12-23 - Every refusal of the caretaker carries a fixed `code` beside its English `error`.
 *   v1.0.0 — 2026-08-23 — Initial (TARGET-071).
 */
import type { ExamplePackageDef } from './example-packages.js';
// The app lives in its own generated module: inlined here as well it takes this file most of the
// way to the 800-line ceiling, and the split is a pure extraction (one coherent group).
import { APP_BRAIN } from './company-brain-app.js';

const EXT_BRAIN = `{"manifest":"# The brain's only schedule, and it costs nothing to run. A \`kind: extension\` job executes a sandbox\\n# action server-side with no model call at all, so the weekly caretaker spends no tokens and needs\\n# no key of the owner's. Anything that WOULD spend tokens — reading the web, drafting text — is the\\n# owner's switch to throw, never ours to assume on their behalf.\\n#\\n# WHY THE SOURCE REGISTER LIVES HERE AND NOT IN THE WORKSPACE. The caretaker has to read what it\\n# maintains, and a sandboxed extension can read an owner's memory only where it is PUBLIC\\n# (\`ctx.memory.getPublic\` returns null for anything else). Workspace records are private, so a\\n# register kept there would be invisible to the one job whose whole purpose is to check it. It also\\n# belongs here on its own merits: which feed runs, when it last succeeded and what it does not cover\\n# is machinery, while the facts, entities and findings it produces are the company's knowledge and\\n# stay in the owner's own workspace where they can be exported and shared.\\n#\\n# Every record this extension writes is \`visibility: 'private'\`. An \`ext:\` namespace is world-\\n# readable by default, and a company's list of what it does not know is not a public document.\\nschedules:\\n  - id: caretaker\\n    description: Once a week, say which feeds have gone quiet\\n    action: admin\\n    cron: \\"0 7 * * 1\\"\\n    input:\\n      op: sweep\\n\\nmetadata:\\n  name: company-brain\\n  # 1.1.0 (2026-12-23): every refusal carries \`code\` beside \`error\`. \`error\` is the English sentence\\n  # for an AI; \`code\` is fixed, and the app shows its own words for it in the page's language.\\n  version: 1.1.0\\n  description: The brain's caretaker — the register of what feeds this company's knowledge, and the weekly check that says which feed has gone quiet.\\n  author: operator\\nrequired_apis:\\n  - memory\\nactions:\\n  - id: admin\\n    method: POST\\n    path: /admin\\n    description: The brain's own admin action, refused for anyone but the person who installed it. op state (the register, the last report and which workspace this brain writes to, in one read), configure (name the company and the workspace), put_source (add or replace one feed), remove_source, touch_source (this feed just delivered, so the clock restarts), sweep (the weekly check — mark what has gone quiet, write the report, and speak only if something is broken).\\n    input: { type: object, properties: { op: { type: string }, company: { type: string }, org: { type: string }, ws: { type: string }, source: { type: object }, id: { type: string }, error: { type: string } }, required: [op] }\\n    # A source is { id, kind, ref, feeds, cadence_days, coverage_note, schedule_id }. schedule_id is\\n    # a POINTER the page resolves against the owner's own schedule list when it renders; this\\n    # extension never reads it, because a sandboxed action cannot see the owner's schedules and\\n    # should not pretend to.\\n    output: { type: object, properties: { ok: { type: boolean }, code: { type: string }, error: { type: string } } }\\n    script: admin.js\\n","scripts":{"admin.js":"export default async function (ctx, input) {\\n  // Everything lives inside this function on purpose: a top-level const/let/function crashes the\\n  // sandbox. That is why the small helpers below are re-declared rather than shared.\\n  const op = String((input && input.op) || '');\\n  const now = ctx.now();\\n\\n  // WHO OWNS THIS BRAIN IS NOT A RACE. \`ctx.extension.owner\` is resolved by the node from the\\n  // extension's own record and cannot be reached by anything a caller sends, so the brain belongs\\n  // to whoever installed it from the first second. Absent means the code that ran the action did not know the record,\\n  // and that reads as \\"not the owner\\", never as permission.\\n  const brainOwner = (ctx.extension && ctx.extension.owner) || null;\\n  // A refusal carries two things: \`error\`, the English sentence an AI or a developer reads, and\\n  // \`code\`, which never changes with the wording. The app shows its own words for the code, in the\\n  // page's language, with the values that stand beside it (kind, id).\\n  if (!brainOwner) return { ok: false, code: 'OWNER_UNKNOWN', error: 'this brain cannot tell who owns it' };\\n  if ((ctx.caller && ctx.caller.owner) !== brainOwner) {\\n    return { ok: false, code: 'NOT_BRAIN_OWNER', error: 'only the owner of this brain may do that' };\\n  }\\n\\n  const MAX_RETRIES = 5;\\n\\n  /**\\n   * One source, cleaned. Unknown fields are dropped: the register is a contract, not a bag.\\n   *\\n   * An unknown KIND is refused by name rather than quietly rewritten. Until 2026-09-14 anything\\n   * outside the list became 'chat', so a register that had been told \`workspace\`, \`memory\` and\\n   * \`email\` answered ok and stored three sources as chat: the caller was never told, and the\\n   * register then described feeds that do not exist. A contract that silently stores something\\n   * else is worse than one that refuses. Reported from a node running this package.\\n   */\\n  function cleanSource(raw, previous) {\\n    const prev = previous || {};\\n    const kinds = ['company', 'connection', 'extension', 'upload', 'web', 'chat',\\n      // Added 2026-09-14: three address spaces this platform has and this list did not name.\\n      'workspace', 'memory', 'email'];\\n    const kind = String((raw && raw.kind) || prev.kind || 'chat');\\n    if (kinds.indexOf(kind) < 0) {\\n      return { code: 'SOURCE_KIND_UNKNOWN', error: 'unknown kind: ' + kind + '. One of: ' + kinds.join(', '), kind: kind };\\n    }\\n    const days = Number((raw && raw.cadence_days) != null ? raw.cadence_days : prev.cadence_days);\\n    return {\\n      id: String((raw && raw.id) || prev.id || ''),\\n      kind: kind,\\n      // What it points at: a company id, a connection id, a URL, a filename. Free text on purpose,\\n      // because the kinds above name that many different address spaces.\\n      ref: String((raw && raw.ref) != null ? raw.ref : (prev.ref || '')),\\n      feeds: String((raw && raw.feeds) != null ? raw.feeds : (prev.feeds || '')),\\n      // Zero means \\"this one does not repeat\\" — a one-off import is a real source and it should not\\n      // be nagged about forever. The sweep leaves those alone.\\n      cadence_days: days >= 0 ? Math.floor(days) : 0,\\n      // WHAT IT DOES NOT COVER. The register keeps this whether or not it is filled in, because a\\n      // source whose limits are unwritten is the one that quietly becomes \\"everything we know\\".\\n      coverage_note: String((raw && raw.coverage_note) != null ? raw.coverage_note : (prev.coverage_note || '')),\\n      // WHICH CLOCK DRIVES IT, when one does. The register does not read the schedule and cannot:\\n      // this is a pointer the PAGE resolves at the moment it renders, against the owner's own\\n      // schedule list. That is why a broken clock shows up the second somebody opens the page\\n      // rather than a week later when the caretaker next runs.\\n      schedule_id: String((raw && raw.schedule_id) != null ? raw.schedule_id : (prev.schedule_id || '')),\\n      last_ok_at: (raw && raw.last_ok_at) || prev.last_ok_at || null,\\n      last_error: (raw && raw.last_error) != null ? raw.last_error : (prev.last_error || null),\\n      status: String((raw && raw.status) || prev.status || 'ok'),\\n      added_at: prev.added_at || now,\\n    };\\n  }\\n\\n  /** Read-modify-write the register under compare-and-swap. \`mutate\` returns the next items array. */\\n  async function withRegister(mutate) {\\n    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {\\n      const read = await ctx.memory.getVersioned('sources');\\n      const current = read ? (read.value || {}) : {};\\n      const items = Array.isArray(current.items) ? current.items : [];\\n      const next = mutate(items.slice());\\n      if (next && next.error) return next;\\n      // PRIVATE. An ext namespace is world-readable by default, and a company's list of what it\\n      // does not know is not a public document.\\n      const wrote = await ctx.memory.set('sources', { updated: now, items: next },\\n        { ifVersion: read ? read.version : 0, visibility: 'private' });\\n      if (wrote.ok) return { ok: true, sources: next };\\n    }\\n    return { ok: false, code: 'REGISTER_BUSY', error: 'too much contention on the register — try again' };\\n  }\\n\\n  // ── state ────────────────────────────────────────────────────────────────\\n  // Everything the page needs in one read: which company this brain is for, what feeds it, and what\\n  // the caretaker said last time. Three round trips would be three chances to render half a page.\\n  if (op === 'state') {\\n    const brain = await ctx.memory.get('brain');\\n    const sources = await ctx.memory.get('sources');\\n    const report = await ctx.memory.get('report');\\n    return {\\n      ok: true,\\n      brain: brain || null,\\n      sources: (sources && sources.items) || [],\\n      report: report || null,\\n    };\\n  }\\n\\n  // ── configure ────────────────────────────────────────────────────────────\\n  // Which company this brain is for and which workspace holds its knowledge. The extension never\\n  // reads that workspace — it cannot, and does not need to — but the caretaker's report says which\\n  // brain it is about, and a report that names no company is one more thing to work out.\\n  if (op === 'configure') {\\n    const prev = (await ctx.memory.get('brain')) || {};\\n    const brain = {\\n      owner: brainOwner,\\n      company: String((input && input.company) != null ? input.company : (prev.company || '')),\\n      org: String((input && input.org) != null ? input.org : (prev.org || '')),\\n      ws: String((input && input.ws) != null ? input.ws : (prev.ws || '')),\\n      updated: now,\\n    };\\n    await ctx.memory.set('brain', brain, { visibility: 'private' });\\n    return { ok: true, brain: brain };\\n  }\\n\\n  // ── put_source ───────────────────────────────────────────────────────────\\n  if (op === 'put_source') {\\n    const raw = (input && input.source) || null;\\n    if (!raw || typeof raw !== 'object') return { ok: false, code: 'SOURCE_INVALID', error: 'source must be an object' };\\n    if (!raw.id) return { ok: false, code: 'SOURCE_ID_REQUIRED', error: 'source.id required' };\\n    return await withRegister(function (items) {\\n      const at = items.findIndex(function (s) { return s && s.id === raw.id; });\\n      const merged = cleanSource(raw, at >= 0 ? items[at] : null);\\n      // A refused kind travels out as the register's own refusal shape, so nothing is written and\\n      // the caller is told which value was wrong.\\n      if (merged && merged.error) return merged;\\n      if (at >= 0) items[at] = merged; else items.push(merged);\\n      return items;\\n    });\\n  }\\n\\n  // ── remove_source ────────────────────────────────────────────────────────\\n  if (op === 'remove_source') {\\n    const id = String((input && input.id) || '');\\n    if (!id) return { ok: false, code: 'SOURCE_ID_REQUIRED', error: 'id required' };\\n    return await withRegister(function (items) {\\n      return items.filter(function (s) { return !s || s.id !== id; });\\n    });\\n  }\\n\\n  // ── touch_source ─────────────────────────────────────────────────────────\\n  // This feed just delivered, so its clock restarts. Passing an error instead records the failure\\n  // without moving the clock, which is what makes the next sweep call it broken rather than late.\\n  if (op === 'touch_source') {\\n    const id = String((input && input.id) || '');\\n    if (!id) return { ok: false, code: 'SOURCE_ID_REQUIRED', error: 'id required' };\\n    const failure = (input && input.error) ? String(input.error) : null;\\n    return await withRegister(function (items) {\\n      const at = items.findIndex(function (s) { return s && s.id === id; });\\n      if (at < 0) return { code: 'SOURCE_NOT_FOUND', error: 'no such source: ' + id, id: id };\\n      const s = Object.assign({}, items[at]);\\n      if (failure) { s.last_error = failure; s.status = 'broken'; }\\n      else { s.last_ok_at = now; s.last_error = null; s.status = 'ok'; }\\n      items[at] = s;\\n      return items;\\n    });\\n  }\\n\\n  // ── sweep ────────────────────────────────────────────────────────────────\\n  // The caretaker. Runs weekly as an \`extension\` schedule, which costs no tokens and needs no key\\n  // of the owner's; a scheduled run arrives with the installer as its own caller, so the owner\\n  // check at the top passes.\\n  //\\n  // WHAT IT DOES NOT DO, and why that is the design rather than a shortfall: it does not age facts.\\n  // A fact's review_after is compared with today at the moment the page renders, which costs\\n  // nothing, cannot drift and cannot be wrong. Nothing needs to sweep for that. What DOES need a\\n  // clock is the feed that has gone quiet, because silence leaves no record of itself.\\n  if (op === 'sweep') {\\n    // ctx.now() is one instant supplied by the host for the whole run, so the arithmetic below is\\n    // replayable — the sandbox is not reading a clock of its own.\\n    const today = new Date(now).getTime();\\n    const outcome = await withRegister(function (items) {\\n      return items.map(function (s) {\\n        if (!s) return s;\\n        if (s.status === 'paused') return s;\\n        const next = Object.assign({}, s);\\n        if (s.last_error) { next.status = 'broken'; return next; }\\n        // A one-off import does not repeat, so it can never be late.\\n        if (!(Number(s.cadence_days) > 0)) { next.status = 'ok'; return next; }\\n        if (!s.last_ok_at) { next.status = 'late'; return next; }\\n        // Two cadences, not one: a daily feed that missed today is not yet a problem worth a word.\\n        const overdueAfter = new Date(s.last_ok_at).getTime() + Number(s.cadence_days) * 2 * 86400000;\\n        next.status = today > overdueAfter ? 'late' : 'ok';\\n        return next;\\n      });\\n    });\\n    if (!outcome.ok) return outcome;\\n\\n    const items = outcome.sources;\\n    const broken = items.filter(function (s) { return s && s.status === 'broken'; });\\n    const late = items.filter(function (s) { return s && s.status === 'late'; });\\n    const uncovered = items.filter(function (s) { return s && !s.coverage_note; });\\n\\n    const lines = [];\\n    for (const s of broken) lines.push('broken: ' + s.id + (s.last_error ? ' — ' + s.last_error : ''));\\n    for (const s of late) lines.push('quiet: ' + s.id + (s.last_ok_at ? ' — last delivered ' + s.last_ok_at.slice(0, 10) : ' — has never delivered'));\\n    // Named, not counted: a source whose limits are unwritten is the one that quietly becomes\\n    // \\"everything we know\\", and it will not announce itself.\\n    for (const s of uncovered) lines.push('no coverage note: ' + s.id);\\n\\n    const report = {\\n      generatedAt: now,\\n      checked: items.length,\\n      ok: items.length - broken.length - late.length,\\n      late: late.length,\\n      broken: broken.length,\\n      lines: lines,\\n    };\\n    await ctx.memory.set('report', report, { visibility: 'private' });\\n\\n    // SPEAKS ONLY WHEN SOMETHING IS BROKEN. A weekly \\"all fine\\" is a message the owner learns to\\n    // delete unread, and once they do that, the one that matters goes with it. Late is written into\\n    // the report and shown on the page; broken interrupts.\\n    if (broken.length && ctx.notify) {\\n      await ctx.notify(\\n        broken.length === 1\\n          ? 'One thing that feeds your company brain has stopped: ' + broken[0].id\\n          : broken.length + ' things that feed your company brain have stopped',\\n        { title: 'Company brain', priority: 'high' },\\n      );\\n    }\\n    return { ok: true, report: report };\\n  }\\n\\n  return { ok: false, code: 'UNKNOWN_OP', error: 'unknown op: ' + op };\\n}\\n"}}`;

const CORTEX_BRAIN = `{"manifest":"metadata:\\n  name: company-brain\\n  namespace: companybrain\\n  description: The company brain's browser surface. Reaches the caretaker extension for the source register and the weekly report; the knowledge itself is stored in the owner's own workspace and the app reads it directly.\\n  author: operator\\n  tags: [company, knowledge, provenance, company-brain]\\ncomponents:\\n  - type: lib\\n    name: company-brain\\n    filename: company-brain.js\\n    exports:\\n      - state\\n      - configure\\n      - putSource\\n      - removeSource\\n      - touchSource\\n      - sweep\\n      - staleness\\n    api_surface: |\\n      Every call here needs a signed-in session. Unlike a shop, a company brain has no public half:\\n      what a company knows, and what it does not, is not a document for passers-by.\\n\\n      AIMEAT.brain.state(session)\\n        -> { brain: { company, org, ws } | null, sources: [...], report: {...} | null }\\n        One read for the whole page. Three calls would be three chances to render half of it.\\n\\n      AIMEAT.brain.configure(session, { company, org, ws })\\n      AIMEAT.brain.putSource(session, source)     add or replace one feed, by its id\\n      AIMEAT.brain.removeSource(session, id)\\n      AIMEAT.brain.touchSource(session, id, error?)  delivered now, or failed with a reason\\n      AIMEAT.brain.sweep(session)                 run the weekly check by hand\\n\\n      AIMEAT.brain.staleness(fact, today?) -> 'anchored' | 'fresh' | 'due' | 'unknown'\\n        A PURE FUNCTION, no network. Ageing is decided when the page renders, never swept: an\\n        anchored fact points at a document the owner holds and never falls due, an observed one\\n        has review_after and is compared with today. Costs nothing and cannot drift.\\n\\n      Requires: /v1/libs/aimeat-auth.js. The knowledge records are read with\\n      /v1/libs/aimeat-organism.js straight from the owner's workspace, not through here.\\n","libs":{"company-brain.js":"/**\\n * @file company-brain.js\\n * @author Jouni Miikki\\n * SPDX-License-Identifier: MIT\\n * @description The company brain's browser surface: \`AIMEAT.brain.*\`. The app in this package talks\\n *   to the caretaker extension through here and never to \`/v1/ext/\` itself.\\n *\\n *   WHY THIS LAYER EXISTS AT ALL, rather than the app calling the extension directly: an app may\\n *   only ask for the scopes in the node's app-grant vocabulary, and there is no \`ext:\` word in it.\\n *   Reaching an extension is cortex's job — the app trusts cortex, cortex trusts the extension, and\\n *   no layer skips the one below.\\n *\\n *   EVERY CALL NEEDS A SESSION. A shop has a public half and a private one; a company brain has\\n *   only the private one. What a company knows, and more to the point what it does not, is not a\\n *   document for passers-by, so there is no getPublic path in this file at all.\\n *\\n *   THE KNOWLEDGE DOES NOT COME THROUGH HERE. Facts, entities, gaps and findings live in the\\n *   owner's own workspace and the app reads them with aimeat-organism, so they can be exported,\\n *   shared and taken elsewhere without this extension existing. What this file reaches is the\\n *   machinery: which feeds run, when each last delivered, and what the caretaker said last week.\\n *\\n *   The short name \`company-brain\` below is rewritten to the per-instance registered name when the\\n *   package is installed, in this file as in the app. Leave it exactly as it is.\\n * @structure AIMEAT.brain: state · configure · putSource · removeSource · touchSource · sweep · staleness\\n * @version-history\\n *   v1.0.0 — 2026-08-23 — Initial (TARGET-071).\\n */\\n(function (AIMEAT) {\\n  'use strict';\\n\\n  var ACTION = '/v1/ext/company-brain/';\\n\\n  /** POST one extension action with the caller's session. */\\n  function call(session, action, body) {\\n    if (!session || typeof session.fetch !== 'function') {\\n      return Promise.reject(new Error('sign in first'));\\n    }\\n    // session.fetch RESOLVES TO THE PARSED ENVELOPE, not to a Response. Calling .json() on it is the\\n    // mistake that looks right: it throws \\"res.json is not a function\\" from inside a lib, one frame\\n    // away from the button the person pressed.\\n    return session.fetch(ACTION + action, {\\n      method: 'POST',\\n      headers: { 'Content-Type': 'application/json' },\\n      body: JSON.stringify(body || {}),\\n    }).then(function (envelope) {\\n      // The action's own answer is inside the node's envelope. A refusal from the brain (not yours,\\n      // no such source) arrives as ok:false in there rather than as an HTTP error, so it is handed\\n      // back as it is: \\"no such source\\" is an answer the caller renders, not an exception.\\n      var out = (envelope && envelope.data) ? envelope.data : envelope;\\n      if (out && typeof out === 'object' && 'result' in out) return out.result;\\n      return out;\\n    });\\n  }\\n\\n  /** Which company this brain is for, what feeds it, and what the caretaker last said. One read. */\\n  function state(session) { return call(session, 'admin', { op: 'state' }); }\\n\\n  /** Name the company and the workspace this brain writes its knowledge into. */\\n  function configure(session, opts) {\\n    var o = opts || {};\\n    return call(session, 'admin', { op: 'configure', company: o.company, org: o.org, ws: o.ws });\\n  }\\n\\n  /**\\n   * Add or replace one feed, by its id.\\n   *\\n   * \`coverage_note\` is the field worth filling in even when it feels obvious. A source whose limits\\n   * are unwritten is the one that quietly becomes \\"everything we know\\", and the caretaker names any\\n   * source that has none rather than counting them.\\n   */\\n  function putSource(session, source) { return call(session, 'admin', { op: 'put_source', source: source }); }\\n\\n  function removeSource(session, id) { return call(session, 'admin', { op: 'remove_source', id: id }); }\\n\\n  /** This feed delivered just now, or failed with a reason. A reason marks it broken. */\\n  function touchSource(session, id, error) {\\n    return call(session, 'admin', { op: 'touch_source', id: id, error: error || undefined });\\n  }\\n\\n  /** Run the weekly check by hand. Same code the schedule runs, and it costs the same: nothing. */\\n  function sweep(session) { return call(session, 'admin', { op: 'sweep' }); }\\n\\n  /**\\n   * How a fact stands right now. A PURE FUNCTION: no network, no schedule, no stored verdict.\\n   *\\n   *   anchored — points at a document the owner holds. Never falls due, however old it is.\\n   *   fresh    — observed, and its review_after has not arrived.\\n   *   due      — observed, and the day it was to be checked again has passed.\\n   *   unknown  — observed with no review_after, which is a fact nobody set a life span for.\\n   *\\n   * Ageing is decided here, when the page renders, rather than by anything that sweeps. It costs\\n   * nothing, it cannot drift out of step with the data, and there is no job to notice it broke.\\n   */\\n  function staleness(fact, today) {\\n    if (!fact) return 'unknown';\\n    if (fact.kind === 'anchored') return 'anchored';\\n    if (!fact.review_after) return 'unknown';\\n    var when = String(today || new Date().toISOString().slice(0, 10));\\n    // Both are ISO dates, and ISO dates compare correctly as strings.\\n    return String(fact.review_after).slice(0, 10) < when ? 'due' : 'fresh';\\n  }\\n\\n  var exports = {\\n    state: state,\\n    configure: configure,\\n    putSource: putSource,\\n    removeSource: removeSource,\\n    touchSource: touchSource,\\n    sweep: sweep,\\n    staleness: staleness,\\n  };\\n\\n  if (AIMEAT.register) AIMEAT.register('company-brain', exports);\\n  if (!AIMEAT.brain) AIMEAT.brain = exports;\\n\\n})(window.AIMEAT || (window.AIMEAT = {}));\\n"}}`;

/**
 * What this app does with a company's data, in the author's own words. It travels with the bytes so
 * an installed copy can answer the question without anyone opening the source, and the installer
 * writes it beside the app under the name this node gave it.
 */
const DATAMAP_BRAIN = {
  "spec": "aimeat.datamap/2",
  "what": "A company brain. One page that answers what this company knows, where each piece of it came from, what is waiting for someone to look at it, and which feeds keep it current. It belongs to one company record and finds it from its own address, so an owner installs it once per company with nothing to configure.",
  "usedFor": "Keeping a company's knowledge in one place that says out loud where it is thin. The registered details become its first anchored facts, each pointing back at the entry the owner wrote themselves; everything added afterwards has the same provenance. A weekly check that spends nothing names the feeds that have gone quiet, and interrupts only when one is actually broken.",
  "form": "organism-workspace",
  "arrangement": "The knowledge is stored in the owner's OWN organism, as records in a workspace the app finds by the contract its manifest declares rather than by a stored id, so it can be exported, shared and taken elsewhere without this app or its extension existing. The operating data is stored apart from it, in the caretaker extension's private namespace: which feeds run, when each last delivered, and what last week's check said. The split is not tidiness. A sandboxed extension can read an owner's memory only where it is public, so a register kept in the workspace would be invisible to the one job whose whole purpose is to check it, and a company's list of what it does not know is not a public document.",
  "machinery": [
    "extensions",
    "cortex",
    "scheduling"
  ],
  "leaves": [
    {
      "what": "A notification to the owner when a feed has broken",
      "to": "The owner's own notification channels on this node",
      "recallable": false
    }
  ],
  "held": [
    {
      "what": "brain.fact.*",
      "holds": "what this company knows, one claim at a time",
      "kind": "user-written",
      "usedFor": "user-returns-to-read",
      "where": "organism-workspace",
      "whereExactly": "the owner's own organism, in the workspace whose manifest declares contract: brain",
      "owner": "organism",
      "readers": "organism-members",
      "writers": [
        "person-in-the-ui",
        "an-agent",
        "install-seed"
      ],
      "shape": "one-per-thing",
      "keptFor": "until-deleted",
      "lossRisk": "only-copy",
      "personalData": "yes",
      "why": "It is the company's knowledge rather than this app's, so it is stored where it can be exported, shared with the people who need it and read by any AI, with or without this app installed. A fact records whether it is anchored to something the owner holds or observed and due for review, which is what stops the store becoming a pile of assertions with no age.",
      "isA": "schema:Claim"
    },
    {
      "what": "brain.entity.*",
      "holds": "the people, customers and partners the facts are about",
      "kind": "register",
      "usedFor": "search-and-filter",
      "where": "organism-workspace",
      "whereExactly": "the same workspace as the facts",
      "owner": "organism",
      "readers": "organism-members",
      "writers": [
        "person-in-the-ui",
        "an-agent"
      ],
      "shape": "one-per-thing",
      "keptFor": "until-deleted",
      "lossRisk": "only-copy",
      "personalData": "yes",
      "why": "A fact about a person is worth little without the person, and the two belong in one space so a reader can follow either direction. Named people are in here, which is why the workspace is private and the organism the owner's own.",
      "isA": "schema:Person"
    },
    {
      "what": "brain.gap.*",
      "holds": "what this company does NOT know, and since when",
      "kind": "user-written",
      "usedFor": "user-returns-to-read",
      "where": "organism-workspace",
      "whereExactly": "the same workspace as the facts",
      "owner": "organism",
      "readers": "organism-members",
      "writers": [
        "person-in-the-ui",
        "an-agent"
      ],
      "shape": "one-per-thing",
      "keptFor": "until-deleted",
      "lossRisk": "only-copy",
      "personalData": "no",
      "why": "Beside the facts rather than in a list of its own, because a gap is only meaningful next to what is already known. A store with no way to say what is missing reads as complete, which is the failure this app exists to prevent."
    },
    {
      "what": "brain.commitment.*",
      "holds": "what somebody said they would do, and by when",
      "kind": "user-written",
      "usedFor": "user-returns-to-read",
      "where": "organism-workspace",
      "whereExactly": "the same workspace as the facts",
      "owner": "organism",
      "readers": "organism-members",
      "writers": [
        "person-in-the-ui",
        "an-agent"
      ],
      "shape": "one-per-thing",
      "keptFor": "until-deleted",
      "lossRisk": "only-copy",
      "personalData": "yes",
      "why": "A promise is a fact with a due date and a name on it, and separating the two would mean a reader has to open two places to see what the company has promised."
    },
    {
      "what": "brain.finding.*",
      "holds": "what a review turned up and what it was about",
      "kind": "ai-generated",
      "usedFor": "evidence-of-what-happened",
      "where": "organism-workspace",
      "whereExactly": "the same workspace as the facts",
      "owner": "organism",
      "readers": "organism-members",
      "writers": [
        "an-agent",
        "person-in-the-ui"
      ],
      "shape": "one-per-thing",
      "keptFor": "until-deleted",
      "lossRisk": "user-can-rewrite",
      "personalData": "unstated",
      "why": "A finding points at the facts it came from, so it belongs in the same space as them. It is kept rather than applied silently, because a review that leaves no trace cannot be argued with later."
    },
    {
      "what": "brain.brief.*",
      "holds": "a written summary of some part of what the company knows",
      "kind": "ai-generated",
      "usedFor": "user-returns-to-read",
      "where": "organism-workspace",
      "whereExactly": "the same workspace as the facts",
      "owner": "organism",
      "readers": "organism-members",
      "writers": [
        "an-agent",
        "person-in-the-ui"
      ],
      "shape": "one-per-thing",
      "keptFor": "until-deleted",
      "lossRisk": "recomputable",
      "personalData": "unstated",
      "why": "A brief is written from the facts and can be written again from them, so losing one costs a rerun rather than knowledge. It is stored because a person wants to re-read the one they shared, not re-generate a different one."
    },
    {
      "what": "brain",
      "holds": "which company this brain is for, and which organism and workspace it writes into",
      "kind": "settings",
      "usedFor": "app-cannot-run-without",
      "where": "extension-namespace",
      "whereExactly": "the caretaker extension's own namespace, private",
      "owner": "extension",
      "readers": "the-app-itself",
      "writers": [
        "person-in-the-ui"
      ],
      "shape": "one-record",
      "keptFor": "until-deleted",
      "lossRisk": "user-can-rewrite",
      "personalData": "no",
      "why": "The caretaker runs server-side on a schedule with nobody signed in, so the pointer to the workspace has to be somewhere it can read without a session. Private, because an ext: namespace is world-readable by default and which organism a company keeps its knowledge in is not a public fact."
    },
    {
      "what": "sources",
      "holds": "the register of what feeds this company's knowledge: each feed, what it does not cover, how often it should deliver and when it last did",
      "kind": "register",
      "usedFor": "evidence-of-what-happened",
      "where": "extension-namespace",
      "whereExactly": "the caretaker extension's own namespace, private",
      "owner": "extension",
      "readers": "the-app-itself",
      "writers": [
        "person-in-the-ui",
        "a-schedule-unattended"
      ],
      "shape": "collection-under-one-key",
      "keptFor": "until-deleted",
      "lossRisk": "user-can-rewrite",
      "personalData": "no",
      "why": "Here and not in the workspace because the weekly check has to READ what it maintains, and a sandboxed extension sees an owner's memory only where it is public. It also belongs here on its own merits: which feed runs and when it last succeeded is operating data, while what those feeds produced is the company's knowledge.",
      "isA": "aimeat:SourceRegister"
    },
    {
      "what": "report",
      "holds": "what the last weekly check said: how many feeds were checked, which are quiet, which are broken, and which have no coverage note",
      "kind": "snapshot",
      "usedFor": "user-returns-to-read",
      "where": "extension-namespace",
      "whereExactly": "the caretaker extension's own namespace, private",
      "owner": "extension",
      "readers": "the-app-itself",
      "writers": [
        "a-schedule-unattended"
      ],
      "shape": "one-record",
      "keptFor": "until-deleted",
      "lossRisk": "recomputable",
      "personalData": "no",
      "why": "One record replaced each week rather than a history, because the question it answers is what the state is now. Losing it costs one run of a check that spends nothing."
    },
    {
      "what": "company-brain.workspace",
      "holds": "the workspaces of other accounts that this person has agreed to open as a company's brain",
      "kind": "settings",
      "usedFor": "app-resumes-where-it-left",
      "where": "owner-memory-private",
      "whereExactly": "the signed-in person's own memory, under company-brain.workspace",
      "owner": "person",
      "readers": "owner-and-their-agents",
      "writers": [
        "person-in-the-ui"
      ],
      "shape": "collection-under-one-key",
      "keptFor": "until-deleted",
      "lossRisk": "user-can-rewrite",
      "personalData": "no",
      "why": "Any member of a shared place can make a workspace that looks like a company's brain, so the page asks before it opens one that another account made. The answer is kept so that it asks once. Without it the page asks again."
    }
  ],
  "elsewhere": [
    {
      "what": "The company's registered details: business ID, VAT ID, address, bank and e-invoicing",
      "status": "copy-of-anothers-record",
      "where": "The company record on this node, which the owner maintains themselves",
      "controlledBy": "The owner, through their company settings",
      "deletion": "Deleting the anchored facts here removes the brain's copies. The company record is untouched, and re-running the first setup writes them again from it."
    }
  ],
  "source": "declared",
  "at": "2026-12-26T00:00:00.000Z"
} as const;

export function companyBrainPackage(): ExamplePackageDef {
  return {
    name: 'company-brain',
    description: 'What your company knows, where each piece came from, and what needs looking at again. Your registered details become its first facts. It says out loud what its sources do NOT cover, and it tells you when something that fed it goes quiet.',
    category: 'knowledge',
    tags: ['company', 'knowledge', 'provenance', 'company-brain', 'memory'],
    visibility: 'public',
    components: [
      // The caretaker and the lib register FIRST: the app's `/v1/ext/`, `/v1/cortex/` and `ext:`
      // references are rewritten to these components' per-instance names as the app registers.
      { id: 'ext-brain', type: 'extension', label: 'Caretaker', content: EXT_BRAIN, dependencies: [] },
      { id: 'cortex-brain', type: 'cortex', label: 'Brain lib', content: CORTEX_BRAIN, dependencies: ['ext-brain'] },
      // THE .html SUFFIX IS LOAD-BEARING, not decoration. An installed app's filename is
      // package-owner-shortId-componentId, and the app-origin path form treats a request as an app
      // only when the filename ends in .html (routes/subdomains.ts). An extensionless component id
      // therefore produces an app that can never be opened on its own origin — the only place the
      // SSO bridge works — and never gets a subdomain minted for it.
      {
        id: 'app-brain.html', type: 'app', label: 'Company brain', content: APP_BRAIN,
        dependencies: ['ext-brain', 'cortex-brain'],
        meta: { app: { datamap: DATAMAP_BRAIN } },
      },
    ],
    templateListing: {
      title: 'Company brain',
      description: 'One page that answers three questions: what does this company know, where did each piece come from, and what is waiting for me. Your registration details are its first facts. Every source says what it does not cover, and a weekly check that costs nothing tells you when one goes quiet. Your own AI can feed it from any chat.',
      category: 'knowledge',
      tags: ['company', 'knowledge', 'provenance', 'memory'],
    },
  };
}
