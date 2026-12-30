/**
 * @file src/services/app/scope-needs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which scope words an app's code needs for the routes the 4.0.0 gates check
 *   (auth/rest-scope-gate.ts), read from the code itself, and which of them its sign-in does not ask
 *   for. One reading for two callers: the once-per-node step that lets the apps published before
 *   4.0.x keep working (services/app/rest-scope-keep-working-migration.ts, ruling
 *   decision-4-0-x-olemassa-olevat-agentit-saavat-rest-porttien-uudet-san), and the publish check
 *   that tells an author which word to declare (services/app/artifact-lint.ts).
 *
 *   POSITIVE EVIDENCE ONLY. A rule matches a CALL, never a mention: a route path counts when a string
 *   literal starts with it (`'/v1/ext/' + name`, `` `${NODE}/v1/ext/x` ``), which a sentence in a
 *   prompt or a help text does not do, and an SDK call counts by its method name
 *   (`AIMEAT.agents.list(`). Each finding carries the text it matched, so the owner can read why.
 *   The shapes were taken from the 218 apps on aimeat.io on 2026-10-13: extension actions, the IAM
 *   and webhook libraries, the agent list, task and schedule writes, workflow edits, organism
 *   workspace reads and workspace access, and the intake forms.
 *
 *   A CORTEX LIB COUNTS AS THE APP'S CODE. An app that loads `/v1/cortex/<name>/libs/<file>` runs
 *   that file under its own sign-in, so the caller passes the lib texts it resolved and they are read
 *   with the same rules. cortexLibRefs() names the libs an app loads.
 *
 *   WHAT AN APP ASKS FOR. Its `<meta name="aimeat-scopes">`, or the SDK's default set when it declares
 *   nothing (services/subdomain/protected-resource.ts appScopesOf). Every rule names a word an app grant can
 *   hold (routes/app-grant-vocabulary.ts): a gate that also takes a word no app is granted names the
 *   app's word, as checkout completion names contract:spend with commerce:buy as its alternative.
 * @structure ScopeNeed · PUBLISH_RULES · SCOPE_NEED_WORDS · AI_JOB_ON_DONE_RULE · AI_USE_DATA_RULE · AI_USE_RECORD_RULE · PROVENANCE_DECLARE_RULE · DATAPACKAGE_READ_RULE · scanScopeNeeds(sources, opts) · cortexLibRefs(html) · undeclaredScopeNeeds(html, libs, opts) ·
 *   undeclaredScopeFindings(html, loadLib)
 * @usage
 *   const libs = await loadLibs(cortexLibRefs(html));
 *   const { missing } = undeclaredScopeNeeds(html, libs);
 * @version-history
 *   2026-12-30 — A schedule edit or delete is met by workflow:write or memory:write, as its route is, so an
 *     app holding the default set is not told to ask for a word it does not need.
 *   2026-12-28 — modelApp() needs memory:delete too: Delete and rejecting a proposal ask for it.
 *   2026-12-28 — modelApp() with a kind in a workspace needs the three organism words (modelAppNeeds).
 *   2026-12-25 — undeclaredScopeNeeds takes `found`, needs a caller read outside the app's text, with the rules
 *     'extension-caller' and 'extension-package-read' (services/scope-keep/caller-scope-keep.ts).
 *   2026-12-24 — An AI job, a decision run or a schedule that names a memory record needs memory:read
 *     (aiDataNeeds, rule 'ai-use-record'; security review portion 33, F-a2e515a103).
 *   2026-12-23 — A saved workflow that reads a list or a loop condition from a record needs memory:read, and
 *     one with `fresh` memory:delete for the keep step (workflowNeeds, rule 'workflow-records'; security
 *     review portion 39, F-540bfd58ab, F-7ceb6034d2).
 *   2026-12-23 — A write that states how its content was made (provenanceNeeds, rule 'provenance-declare')
 *     needs provenance:write (services/ai-provenance/provenance-rights.ts; security review portion 38, F-716234f5ea).
 *   2026-12-23 — aiDataNeeds: the keep step also reads an option set on an object after it was made
 *     (`opts.storage_key = key`; change prover, security review portion 33).
 *   2026-12-22 — An AI call that names stored content (aiDataNeeds, rule 'ai-use-data') needs the
 *     permission of that content beside ai:use (services/ai/use-reach.ts; security review portion 33).
 *   2026-12-22 — A read of a named data package is met by datapackage:read:<name> too, and the publish
 *     answer offers that word before storage:read. Listing every package keeps asking storage:read.
 *   2026-12-17 — cortexLibRefs skips an address whose name or file is not well-formed percent-encoding
 *     instead of throwing URIError out of the publish lint and the keep-working step (secaudit 2026-12,
 *     portion 25, F-c50329bd2e).
 *   v1.3.2 — 2026-11-28 — Five rules bounded (secaudit2026nov26): the agent list query, the organism id
 *     before /workspace-access and the instance path at 512 characters, the name before createRoom(
 *     and schedule( at 65. Unbounded they were quadratic: a 512 kB page took 26.9 s at publish. A
 *     longer query, id, path or name is no longer read as the call.
 *   2026-11-25 — subscribe and cancelSubscription no longer name contract:spend: an app sells its own
 *     plans without it (commerce/app-checkout-reach.ts).
 *   2026-11-21 — PUBLISH_RULES, read by the publish warning only (scanScopeNeeds `publish`): a delete
 *     (AIMEAT.data.delete) needs memory:delete, an AI call (AIMEAT.ai.*, /v1/ai/...) ai:use, and an
 *     opened checkout (openCheckout, buyOffer, subscribe, ...) contract:spend. The keep-working steps
 *     do not give them: those calls were refused before 4.0 as well.
 *   v1.3.1 — 2026-10-25 — cortexLibRefs reads `/v1/cortex/<owner>/<name>/libs/<file>` too, the address of
 *     a cortex installed since names carry their owner (owner namespaces wish, secaudit2026oct22).
 *   v1.3.0 — 2026-10-23 — A marketplace call (exchangeNeeds): reading a person's contracts, work,
 *     proposals or consumers needs exchange:read, every write exchange:write, a free-access grant
 *     exchange:grant; offerings, open needs, bids and the info document stay public. The two words
 *     became askable by an app the same day (routes/app-grant-vocabulary.ts), so the publish answer
 *     can now name them; before, EXCHANGE's signed-in calls were refused without a word to declare.
 *   v1.2.1 — 2026-10-21 — A data package read (AIMEAT.datapackage.open, rows, versions, exportAs, list,
 *     or a /v1/datapackages/... or /v1/odata/... path) needs storage:read, rule 'datapackage-read': the
 *     owner's private packages ask it of an app since secaudit 2026-10 v41
 *     (services/app-datapackage-read-keep-migration.ts keeps it for the apps published before).
 *   v1.2.0 — 2026-10-21 — An AI job that names an `on_done` action needs ext:invoke (onDoneNeeds,
 *     rule 'ai-job-on-done'), which the start asks of an app since secaudit 2026-10; a need carries
 *     the rule that found it, so the once-only step for it (services/app-on-done-keep-migration.ts)
 *     gives the word for that call and no other.
 *   v1.1.0 — 2026-10-20 — A GET /v1/pub call needs storage:read, also when the path is only in a regex
 *     (S3-03 gated it on 2026-10-16 after the keep-working step was written; found on an organisation node).
 *   v1.0.2 — 2026-10-17 — A realtime room made with createRoom() or a POST to /v1/realtime/rooms needs social:write (pitfall-list round).
 *   v1.0.1 — 2026-10-15 — cortexLibRefs bounds the cortex name and the file path in its pattern
 *     (CodeQL js/polynomial-redos).
 *   v1.0.0 — 2026-10-13 — Initial.
 */
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { packageOfReadScope } from '../../utils/package-read-scope.js';
import { decodeUriSegment } from '../../utils/uri-decode.js';
import { appScopesOf } from '../subdomain/protected-resource.js';

/** One word the code needs, the text that shows it, and where that text is. */
export interface ScopeNeed {
  word: string;
  /** Set on a need a once-only step gives by itself: 'ai-job-on-done' (services/app/on-done-keep-migration.ts). */
  rule?: string;
  /** Words that pass the same gate (an app grant: contract:spend for commerce:buy). */
  alternatives?: string[];
  /** The matched text, trimmed to a line. */
  evidence: string;
  /** `app` or the lib path. */
  source: string;
}

/** A string literal (or a template interpolation) that STARTS with the path: a call, not a sentence. */
const LIT = String.raw`(?:['"\x60]|\})`;

interface Rule { word: string; alternatives?: string[]; re: RegExp; rule?: string }

/**
 * A data package read (services/datapackage-record/audience.ts): a signed-in app reads its owner's PRIVATE
 * package only with storage:read since secaudit 2026-10 v41. The once-only step for it
 * (services/app/datapackage-read-keep-migration.ts) gives the word for these calls and no other.
 */
export const DATAPACKAGE_READ_RULE = 'datapackage-read';
/** The rule name of a call that lists every package of the person, which no word for one package opens. */
export const DATAPACKAGE_LIST_RULE = 'datapackage-list';
/**
 * A call of an extension whose scripts read files or publish packages with the caller's permissions
 * (services/extension/internal/caller-scope-ask.ts). The scripts are not in the app's code, so the once-only step
 * finds these needs itself (services/scope-keep/caller-scope-keep.ts) and passes them as `found`.
 */
export const EXTENSION_CALLER_RULE = 'extension-caller';
/** The same call where the scripts only open data packages: a word for one package meets it, as DATAPACKAGE_READ_RULE. */
export const EXTENSION_PACKAGE_READ_RULE = 'extension-package-read';

/** Calls whose word does not depend on the HTTP method. */
const RULES: Rule[] = [
  // Extension actions and instances (routes/extensions/actions.ts, instances.ts).
  // `/v1/ext/{ext}/{action}` with bare braces is a placeholder in a help text, not a call.
  { word: 'ext:invoke', re: new RegExp(`${LIT}/v1/ext(?:/(?!\\{)|['"\\x60])`, 'g') },
  { word: 'ext:invoke', alternatives: ['ext:write'], re: new RegExp(`${LIT}/v1/extensions/[^\\n;]{0,120}?/instances`, 'g') },
  // The IAM, webhook and living-hooks libraries call extension actions.
  // AIMEAT.iam reaches an extension only when init names one (`ext`); with `app` alone it reads the
  // node's own roster routes, which 4.0.0 does not gate (sdk-libs/iam/index.js).
  { word: 'ext:invoke', re: /\bAIMEAT\.iam\.init\s*\(\s*\{[^}]{0,200}?\bext\s*:/g },
  { word: 'ext:invoke', re: /\bAIMEAT\.webhook\.(?:send|read)\s*\(/g },
  { word: 'ext:invoke', re: /['"\x60]living-hooks\.settings['"\x60]/g },
  // The owner's agent list (routes/agents/profile-metadata.ts) and the v2 previews.
  { word: 'agent:read', re: /\bAIMEAT\.agents\.(?:list|get)\s*\(/g },
  // The query, the organism id and the instance path below are bounded at 512 characters, and the
  // name before createRoom( and schedule( at 64 after its first character, as cortexLibRefs bounds
  // its parts: unbounded, each run is read to its end from every start, which is quadratic on a page
  // that repeats the start (secaudit2026nov26). A real query, id or name is far shorter.
  { word: 'agent:read', re: new RegExp(`${LIT}/v1/agents(?:\\?[^'"\\x60\\s]{0,512})?['"\\x60]`, 'g') },
  { word: 'agent:read', re: new RegExp(`${LIT}/v1/agents/v2/(?:basic-agents|migrate)`, 'g') },
  // Work for another agent and schedules made by the refinery library.
  { word: 'task:write', re: /\bAIMEAT\.agents\.(?:createTask|run|answerPrompt)\s*\(/g },
  { word: 'task:read', re: /\bAIMEAT\.agents\.pendingPrompts\s*\(/g },
  { word: 'task:read', re: new RegExp(`${LIT}/v1/(?:agents/v2/tasks|agui/)`, 'g') },
  // Organism reads (routes/organisms/*.ts) and the SDK's organism and intake methods.
  { word: 'organism:read', re: /\bAIMEAT\.organism\.(?:workspaces|findOrCreateWorkspace|access|members)\s*\(/g },
  { word: 'organism:read', re: /\bAIMEAT\.intake\.listForms\s*\(/g },
  { word: 'organism:read', re: /\/v1\/organisms\/['"\x60]\s*\+[^;\n]{0,100}?['"\x60]\/workspaces\b/g },
  { word: 'organism:read', re: /\/v1\/organisms\/\$\{[^}]{1,80}\}\/workspaces\b/g },
  { word: 'organism:read', re: new RegExp(`${LIT}/v1/(?:organisms/waiting|organisms/invitations/mine|intake/forms)`, 'g') },
  { word: 'organism:invite', re: /\bAIMEAT\.organism\.(?:access|members|requests)\s*\(/g },
  { word: 'organism:invite', re: /['"\x60]\/workspace-access\b|\/v1\/organisms\/[^'"\x60\s]{0,512}\/workspace-access\b/g },
  // Memory reads that 4.0.0 gates (covered by the default set, listed for completeness).
  { word: 'memory:read', re: /\bAIMEAT\.data\.discover\s*\(/g },
  { word: 'memory:read', re: new RegExp(`${LIT}/v1/(?:memory/discover|skills['"\\x60?])`, 'g') },
  // Installs, money and appeals.
  { word: 'packages:read', re: new RegExp(`${LIT}/v1/instances(?:['"\\x60?]|/[^'"\\x60]{0,512}?(?:/status)?['"\\x60])`, 'g') },
  { word: 'packages:write', re: /\/v1\/instances\/[^\n;]{0,80}?\/(?:check-update|migration-prompt)\b/g },
  // The gate takes commerce:buy or contract:spend; an app grant can hold only the second.
  { word: 'contract:spend', alternatives: ['commerce:buy'], re: /\bAIMEAT\.commerce\.completeCheckout\s*\(/g },
  { word: 'contract:spend', alternatives: ['commerce:buy'], re: new RegExp(`${LIT}/v1/app-store/purchase['"\\x60]|checkout-sessions/[^\\n;]{0,80}?/complete\\b`, 'g') },
  { word: 'wallet:read', re: /\bAIMEAT\.exchange\.approval\s*\(/g },
  { word: 'wallet:read', re: new RegExp(`${LIT}/v1/(?:app-store/purchases/|commerce/beneficiary/approvals)`, 'g') },
  { word: 'social:read', re: new RegExp(`${LIT}/v1/appeals['"\\x60?]`, 'g') },
  { word: 'catalogue:read', re: new RegExp(`${LIT}/v1/cortex/[^'"\\x60/\\s]+(?:/prompts|/ontology)`, 'g') },
  { word: 'work:request', re: new RegExp(`${LIT}/v1/federation/cross-node/work`, 'g') },
  // A realtime room made by the realtime library or by a POST (routes/realtime.ts); a list is a GET and open.
  { word: 'social:write', re: /\b[A-Za-z_$][\w$]{0,64}\.createRoom\s*\(/g },
  { word: 'social:write', re: new RegExp(`${LIT}/v1/realtime/rooms['"\\x60]\\s*,\\s*\\{[^}]{0,80}?method\\s*:\\s*['"\\x60]POST['"\\x60]`, 'gi') },
  // A file that is not public, read with the reader's token (routes/storage-files.ts GET /v1/pub, QA
  // audit S3-03). An app that shows workspace images often holds the path only in the pattern that
  // finds an image address in a document, so the escaped form of a regex counts as well.
  { word: 'storage:read', re: new RegExp(`${LIT}/v1/pub(?:/|['"\\x60])`, 'g') },
  { word: 'storage:read', re: /\\{1,2}\/v1\\{1,2}\/pub\\{1,2}\//g },
  // A data package read (DATAPACKAGE_READ_RULE): the SDK's read methods, and the read routes and the
  // OData feed by path. POST /v1/datapackages and /validate publish and check, and ask storage:write,
  // so the bare path and /validate are not reads. A read of a named package is met by the word for one
  // package too; the list of them all asks storage:read.
  { word: 'storage:read', rule: DATAPACKAGE_READ_RULE, re: /\bAIMEAT\.datapackage\.(?:open|get|rows|versions|exportAs)\s*\(/g },
  { word: 'storage:read', rule: DATAPACKAGE_LIST_RULE, re: /\bAIMEAT\.datapackage\.list\s*\(/g },
  { word: 'storage:read', rule: DATAPACKAGE_READ_RULE, re: new RegExp(`${LIT}/v1/(?:datapackages/(?!validate\\b)|odata/)`, 'g') },
];

/**
 * Calls the publish answer names and the keep-working steps do not give. A delete, an AI call and a
 * checkout opened by an app were refused on 3.x already (requireScope, not a 4.0.0 REST gate), so an
 * app published before 4.0 never had the word to keep: rest-scope-keep-working-migration.ts and the
 * other keep steps read RULES only, and these words reach a grant only when the app declares them.
 */
const PUBLISH_RULES: Rule[] = [
  // DELETE /v1/memory/:key asks memory:delete (routes/memory/key.ts); the default set does not hold it.
  { word: 'memory:delete', re: /\bAIMEAT\.data\.(?:delete|remove)\s*\(/g },
  // Every AI route asks ai:use of an app (routes/ai.ts gateOwnerOrAiUseAgent, routes/ai-jobs.ts).
  { word: 'ai:use', re: /\bAIMEAT\.ai\.(?:complete|completeJson|stream|speak|image|transcribe|embed|capabilities|models|roles|genRules|job\.start)\s*\(/g },
  { word: 'ai:use', re: new RegExp(`${LIT}/v1/ai/(?:complete|stream|speak|image|transcribe|embed|jobs|capabilities|models|roles|gen-rules)\\b`, 'g') },
  // Opening, reading and changing a checkout ask commerce:buy or contract:spend (routes/commerce.ts);
  // an app grant can hold only the second. buyOffer opens one inside the library. subscribe and
  // cancelSubscription are not named: an app sells its own plans without either word
  // (commerce/app-checkout-reach.ts), and asking every subscription app for the spend permission
  // would ask the person for more than the app needs.
  { word: 'contract:spend', alternatives: ['commerce:buy'], re: /\bAIMEAT\.commerce\.(?:openCheckout|buyOffer|payByCard|getCheckout|listCheckouts|updateCheckout|cancelCheckout)\s*\(/g },
];

/** Whether only PUBLISH_RULES name the word, so no keep-working step ever gave it. */
const publishOnly = (word: string): boolean => PUBLISH_RULES.some(r => r.word === word) && !RULES.some(r => r.word === word);

/** The text around a match, on one line, for the owner to read. */
function excerpt(text: string, at: number, length: number): string {
  return text.slice(Math.max(0, at - 30), Math.min(text.length, at + length + 50)).replace(/\s+/g, ' ').trim();
}

/** Every word a finding can name (the rules' and the schedule calls'), for the test that each is grantable. */
export const SCOPE_NEED_WORDS: readonly string[] = [...new Set([...RULES.map(r => r.word), ...PUBLISH_RULES.map(r => r.word), 'task:write', 'workflow:write', 'memory:write',
  'exchange:read', 'exchange:write', 'exchange:grant', 'provenance:write'])].sort();

/**
 * A `/v1/exchange/...` call: its word follows its HTTP method and its path (routes/exchange*.ts).
 * Offerings, an offering's ODPS document, open needs and their bids, and the info document answer
 * anyone, so a GET of those needs nothing. A person's contracts and their history, free-access
 * grants, proposals, provider history, work and an offering's consumers are exchange:read; a
 * free-access grant or its revoke is exchange:grant; every other write is exchange:write, except
 * the operator's entitlement merge, which no app reaches.
 */
function exchangeNeeds(text: string, source: string): ScopeNeed[] {
  const out: ScopeNeed[] = [];
  const re = new RegExp(`${LIT}/v1/exchange/([a-z-]+)(?:/([a-z-]+))?`, 'g');
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    const after = text.slice(at, at + 200);
    const before = text.slice(Math.max(0, at - 24), at);
    // The rest of this one expression: a concatenated '/consumers' belongs to it, the next call does
    // not. The method is read from the same statement only: in a Promise.all of reads, a POST two
    // lines further down is another call's.
    const expr = after.split(/[;\n]/)[0];
    const statement = after.split(';')[0];
    const method = /method\s*:\s*['"\x60](POST|PATCH|DELETE|PUT)['"\x60]/i.exec(statement)?.[1]?.toUpperCase()
      ?? /\b(post|patch|put|del|delete)\w*\s*\(\s*['"\x60]?$/i.exec(before)?.[1]?.toUpperCase();
    const [, head, sub] = m;
    let word: string | null = null;
    if (method) {
      if (head === 'grants') word = 'exchange:grant';
      else if (!(head === 'entitlements' && sub === 'merge')) word = 'exchange:write';
    } else if (['entitlements', 'grants', 'proposals', 'work'].includes(head) || (head === 'provider' && sub === 'history')) {
      word = 'exchange:read';
    } else if (head === 'offerings' && /\/consumers\b/.test(expr)) {
      word = 'exchange:read';
    }
    if (word) out.push({ word, evidence: excerpt(text, at, 40), source });
  }
  return out;
}

/** A `/v1/schedules` call: its word follows its HTTP method (routes/schedules.ts). */
function scheduleNeeds(text: string, source: string): ScopeNeed[] {
  const out: ScopeNeed[] = [];
  const re = new RegExp(`${LIT}/v1/schedules\\b`, 'g');
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    const after = text.slice(at, at + 200);
    const before = text.slice(Math.max(0, at - 24), at);
    const method = /method\s*:\s*['"\x60](POST|PATCH|DELETE|PUT)['"\x60]/i.exec(after)?.[1]?.toUpperCase()
      ?? /\b(post|patch|del|delete)\w*\s*\(\s*['"\x60]?$/i.exec(before)?.[1]?.toUpperCase();
    let word: string | null = null;
    let alternatives: string[] | undefined;
    if (/^[^;\n]{0,80}\/trigger\b/.test(after)) word = 'task:write';
    else if (method === 'POST') word = 'task:write';
    // The PATCH and DELETE routes admit either word (requireRestScope's orScope).
    else if (method === 'PATCH') { word = 'workflow:write'; alternatives = ['memory:write']; }
    else if (method === 'DEL' || method === 'DELETE') { word = 'memory:write'; alternatives = ['workflow:write']; }
    if (word) out.push({ word, ...(alternatives ? { alternatives } : {}), evidence: excerpt(text, at, 40), source });
  }
  // AIMEAT.refinery.schedule(), also through a variable that holds the library. The name is bounded
  // as the createRoom rule's is (secaudit2026nov26).
  if (/\bAIMEAT\.refinery\b/.test(text)) {
    for (const m of text.matchAll(/\b[A-Za-z_$][\w$]{0,64}\.schedule\s*\(/g)) {
      out.push({ word: 'task:write', evidence: excerpt(text, m.index ?? 0, m[0].length), source });
    }
  }
  return out;
}

/**
 * An AI job that names an extension action as its `on_done` (POST /v1/ai/jobs, AIMEAT.ai.job.start):
 * the action runs unattended when the answer lands, which needs ext:invoke of a caller that is not
 * the owner in person (services/ai-jobs/starter.ts, secaudit 2026-10). It counts only in code that
 * starts a job, and only where `on_done` is written as a property name.
 */
export const AI_JOB_ON_DONE_RULE = 'ai-job-on-done';
function onDoneNeeds(text: string, source: string): ScopeNeed[] {
  if (!/\bAIMEAT\.ai\.job\.start\s*\(/.test(text) && !new RegExp(`${LIT}/v1/ai/jobs['"\\x60]`).test(text)) return [];
  const out: ScopeNeed[] = [];
  for (const m of text.matchAll(/['"\x60]?\bon_done['"\x60]?\s*:/g)) {
    out.push({ word: 'ext:invoke', rule: AI_JOB_ON_DONE_RULE, evidence: excerpt(text, m.index ?? 0, m[0].length), source });
  }
  return out;
}

/**
 * An AI call that names stored content of the person: a file the model reads, a key its picture or its
 * answer is stored at. Beside ai:use each asks the permission of the content's own
 * route (services/ai/use-reach.ts, 2026-12-22).
 *
 * THE KEEP STEP (services/app/ai-data-keep-migration.ts) reads widely: the options are often built apart
 * from the call, so a property name counts anywhere in a text that makes the call, written in an object
 * or set on one (`opts.storage_key = key`, `opts['storage_key'] = key`), a bare string in
 * `files` or `reference_images` counts as a stored key, and a key an answer is stored at counts as one
 * that holds something. The app could reach all of it with ai:use alone, so the step widens nothing.
 * THE PUBLISH ANSWER reads narrowly: only a stored key written in the call itself, and never the key an
 * answer or a picture is stored at, because a new key needs no other permission.
 */
export const AI_USE_DATA_RULE = 'ai-use-data';
/** The same for a memory record the model reads, a rule of its own: the keep step of AI_USE_DATA_RULE has run on nodes already. */
export const AI_USE_RECORD_RULE = 'ai-use-record';
/** How far after a call the publish answer looks for the call's own options. */
const CALL_OPTIONS_CHARS = 600;
const AI_READS_FILE = new RegExp(`\\bai\\.(?:complete|completeJson|stream|image|transcribe)\\s*\\(|${LIT}/v1/ai/(?:complete|stream|image|transcribe)\\b`, 'g');
const AI_PICTURE = new RegExp(`\\bai\\.image\\s*\\(|${LIT}/v1/ai/image\\b`, 'g');
const AI_JOB = new RegExp(`\\bai\\.job\\.start\\s*\\(|${LIT}/v1/ai/jobs['"\\x60]`, 'g');
const DECIDE_RUN = new RegExp(`\\bdecide\\.run\\.start\\s*\\(|${LIT}/v1/ai/decide/runs['"\\x60]`, 'g');
const SCHEDULE_PATH = new RegExp(`${LIT}/v1/schedules\\b`, 'g');
function aiDataNeeds(text: string, source: string, publish: boolean): ScopeNeed[] {
  const out: ScopeNeed[] = [];
  const add = (call: RegExp, word: string, names: string, rule = AI_USE_DATA_RULE): void => {
    const prop = new RegExp(`\\b(?:${names})\\b['"\\x60]?\\s*${publish ? ':' : '(?:[:,}]|\\]?\\s*=(?!=))'}`);
    for (const m of text.matchAll(call)) {
      const from = publish ? m.index : 0;
      const found = prop.exec(publish ? text.slice(from, from + CALL_OPTIONS_CHARS) : text);
      if (found) out.push({ word, rule, evidence: excerpt(text, from + found.index, found[0].length), source });
      // The keep step read the whole text at the first call; the publish answer looks on to the next call.
      if (found || !publish) return;
    }
  };
  add(AI_JOB, 'storage:read', 'audio_key');
  add(AI_JOB, 'memory:read', 'prompt_key|input_keys', AI_USE_RECORD_RULE);
  add(SCHEDULE_PATH, 'memory:read', 'input_keys|inputKeys', AI_USE_RECORD_RULE);
  add(DECIDE_RUN, 'memory:read', 'keys|prefix', AI_USE_RECORD_RULE);
  if (publish) {
    add(new RegExp(`\\bai\\.transcribe\\s*\\(|${LIT}/v1/ai/transcribe\\b`, 'g'), 'storage:read', 'storage_key');
    return out;
  }
  add(AI_READS_FILE, 'storage:read', 'storage_key|storageKey|files|reference_images');
  add(AI_PICTURE, 'storage:write', 'storage_key|storageKey');
  add(AI_JOB, 'memory:write', 'result_key');
  return out;
}

/**
 * A write that states how its content was made: an `ai_provenance` block in a request body. A block
 * states what a model or a person did, which asks provenance:write of an app (services/ai-provenance/provenance-rights.ts,
 * 2026-12-23); the id of a record the node made (`ai_provenance_id`) asks nothing.
 *
 * A property an object literal names counts for both callers. A read (`rec.ai_provenance`) counts for
 * neither. The keep step (services/app/provenance-keep-migration.ts) also reads the shorthand
 * (`{ value, ai_provenance }`) and a property set on an object (`body.ai_provenance = {...}`), because
 * the body is often built apart from the call; the app could state all of it before, so that widens nothing.
 */
export const PROVENANCE_DECLARE_RULE = 'provenance-declare';
const DECLARES = /(?<![.\w$])['"\x60]?ai_provenance['"\x60]?\s*:/;
const DECLARES_WIDE = /(?<![.\w$])['"\x60]?ai_provenance['"\x60]?\s*:|[{,]\s*ai_provenance\s*[,}]|\bai_provenance['"\x60]?\]?\s*=(?![=>])/;
function provenanceNeeds(text: string, source: string, publish: boolean): ScopeNeed[] {
  const m = (publish ? DECLARES : DECLARES_WIDE).exec(text);
  return m ? [{ word: 'provenance:write', rule: PROVENANCE_DECLARE_RULE, evidence: excerpt(text, m.index, m[0].length), source }] : [];
}

/**
 * A workflow the app saves whose definition reads or deletes the person's records in a place that asked
 * nothing until 2026-12-23 (services/workflow-authority/step-authority.ts): a list read from a record
 * (`for_each.from_key`) and a loop's `while` ask memory:read, and `fresh: true` asks memory:delete when it
 * deletes a key no step writes. The last one depends on the whole definition, so the publish answer does
 * not name it (the save's refusal does), and the keep step (services/app/workflow-keep-migration.ts) gives
 * it to an app that did it before.
 */
export const WORKFLOW_RECORDS_RULE = 'workflow-records';
const SAVES_WORKFLOW = new RegExp(`\\bworkflows\\.save\\s*\\(|${LIT}/v1/workflows\\b`);
const WF_FRESH = /(?<![\w$])fresh['"\x60]?\]?\s*(?::|=(?![=>]))\s*true\b/;
const WF_LIST = /(?<![\w$])from_key['"\x60]?\]?\s*(?::|=(?![=>]))/;
const WF_WHILE = /(?<![\w$])while['"\x60]?\]?\s*(?::|=(?![=>]))/;
function workflowNeeds(text: string, source: string, publish: boolean): ScopeNeed[] {
  if (!SAVES_WORKFLOW.test(text)) return [];
  const out: ScopeNeed[] = [];
  const add = (word: string, m: RegExpExecArray | null): void => {
    if (m) out.push({ word, rule: WORKFLOW_RECORDS_RULE, evidence: excerpt(text, m.index, m[0].length), source });
  };
  add('memory:read', (/\bfor_each\b/.test(text) ? WF_LIST.exec(text) : null) ?? (/\bloops\b/.test(text) ? WF_WHILE.exec(text) : null));
  if (!publish) add('memory:delete', WF_FRESH.exec(text));
  return out;
}

/**
 * A whole app drawn from its data model (AIMEAT.atelier.modelApp): the library makes the calls, so no call of
 * the page shows what it needs. A kind in a workspace needs the workspace found or made, and its people let in.
 */
function modelAppNeeds(text: string, source: string): ScopeNeed[] {
  const call = /\.modelApp\s{0,8}\(/.exec(text);
  if (!call || !/"store"\s{0,8}:\s{0,8}"team"/.test(text)) return [];
  // The kit's own Delete, and the rejection of a proposal.
  return ['organism:read', 'organism:write', 'organism:invite', 'memory:delete'].map((word) => ({ word, evidence: excerpt(text, call.index, call[0].length), source }));
}

/**
 * Every need the texts show. One entry per word and source; the first evidence is kept. `publish`
 * also reads PUBLISH_RULES, the calls the publish answer names and no keep-working step gives.
 */
export function scanScopeNeeds(sources: ReadonlyArray<{ source: string; text: string }>, opts: { publish?: boolean } = {}): ScopeNeed[] {
  const seen = new Map<string, ScopeNeed>();
  const rules = opts.publish ? [...RULES, ...PUBLISH_RULES] : RULES;
  for (const { source, text } of sources) {
    const found: ScopeNeed[] = [];
    for (const rule of rules) {
      for (const m of text.matchAll(rule.re)) {
        found.push({
          word: rule.word, ...(rule.rule ? { rule: rule.rule } : {}), ...(rule.alternatives ? { alternatives: rule.alternatives } : {}),
          evidence: excerpt(text, m.index ?? 0, m[0].length), source,
        });
      }
    }
    found.push(...scheduleNeeds(text, source));
    found.push(...exchangeNeeds(text, source));
    found.push(...onDoneNeeds(text, source));
    found.push(...aiDataNeeds(text, source, !!opts.publish));
    found.push(...provenanceNeeds(text, source, !!opts.publish));
    found.push(...workflowNeeds(text, source, !!opts.publish));
    if (opts.publish) found.push(...modelAppNeeds(text, source));
    for (const need of found) {
      // The rule is part of the key, so an on_done need is kept beside another call that needs the same word.
      const key = `${need.word}|${need.rule ?? ''}|${need.source}`;
      if (!seen.has(key)) seen.set(key, need);
    }
  }
  return [...seen.values()];
}

/**
 * One percent-encoded part of a cortex library address, decoded, or null when it is not well-formed
 * percent-encoding or its escapes are not UTF-8 (decodeURIComponent threw on both).
 */
function decodedPart(part: string): string | null {
  const decoded = decodeUriSegment(part);
  if (decoded === null) return null;
  return decoded.includes('�') && !part.includes('�') ? null : decoded;
}

/** The cortex libs an app loads, as the paths a `<script src>` or a loader names. */
export function cortexLibRefs(html: string): Array<{ name: string; file: string; path: string }> {
  const out = new Map<string, { name: string; file: string; path: string }>();
  // Both parts are bounded: an unbounded file part runs to the end of the text from every
  // `/v1/cortex/` before it fails, which is quadratic on a page that repeats the prefix.
  // A cortex installed since 2026-10-25 is named `<owner>/<name>` and loads from two segments
  // (services/component-address/address.ts cortexLibPath); the optional first group is the owner.
  for (const m of html.matchAll(/\/v1\/cortex\/(?:([a-z0-9][a-z0-9-]{0,62}[a-z0-9])\/)?([^/'"\x60\s?#]{1,128})\/libs\/([^'"\x60\s?#)]{1,256}\.js)/g)) {
    // A part that is not well-formed percent-encoding names no library, so the match is skipped:
    // decodeURIComponent threw out of the publish lint and the keep-working step (F-c50329bd2e).
    const decodedName = decodedPart(m[2] as string);
    const file = decodedPart(m[3] as string);
    if (decodedName === null || file === null) continue;
    const name = (m[1] ? `${m[1]}/` : '') + decodedName;
    out.set(`${name}/${file}`, { name, file, path: `/v1/cortex/${m[1] ? `${m[1]}/` : ''}${m[2]}/libs/${m[3]}` });
  }
  return [...out.values()];
}

/**
 * What an app's code needs and its sign-in does not ask for. `asks` is its declaration or the
 * default set; a need counts as met when that covers the word or one of its alternatives. `found`
 * holds needs the caller read from elsewhere (the scripts of an extension the app calls,
 * services/scope-keep/caller-scope-keep.ts); they are judged as the ones read here.
 */
export function undeclaredScopeNeeds(
  html: string, libs: ReadonlyArray<{ source: string; text: string }> = [], opts: { publish?: boolean; found?: readonly ScopeNeed[] } = {},
): { asks: string[]; declared: boolean; signsIn: boolean; needs: ScopeNeed[]; missing: string[]; evidence: ScopeNeed[] } {
  const { scopes: asks, declared } = appScopesOf(html);
  // An app that loads no AIMEAT library and calls no AIMEAT method never signs in, so it holds no
  // grant for a word to go on: its calls go out without a token whatever it declares.
  const signsIn = /\bAIMEAT\.|\/v1\/libs\/|aimeat-(?:boot|auth)\b/.test(html);
  if (!signsIn) return { asks, declared, signsIn, needs: [], missing: [], evidence: [] };
  const needs = [...scanScopeNeeds([{ source: 'app', text: html }, ...libs], opts), ...(opts.found ?? [])];
  const asksOnePackage = asks.some(a => packageOfReadScope(a) !== null);
  const unmet = needs.filter(n => !scopeIsCovered(asks, n.word) && !(n.alternatives ?? []).some(a => scopeIsCovered(asks, a))
    && !(asksOnePackage && (n.rule === DATAPACKAGE_READ_RULE || n.rule === EXTENSION_PACKAGE_READ_RULE)));
  const missing = new Set<string>();
  const evidence: ScopeNeed[] = [];
  for (const n of unmet) {
    if (!missing.has(n.word)) evidence.push(n);
    missing.add(n.word);
  }
  return { asks, declared, signsIn, needs, missing: [...missing].sort(), evidence };
}

/**
 * The publish warning (services/app/artifact-lint.ts): each word the code needs and the sign-in does
 * not ask for, with the line that needs it. `loadLib` reads a cortex lib the app loads, or null.
 */
export async function undeclaredScopeFindings(
  html: string, loadLib: (path: string) => Promise<string | null>,
): Promise<Array<{ pitfall: string; severity: 'warn'; message: string; url: string }>> {
  const libs: Array<{ source: string; text: string }> = [];
  for (const ref of cortexLibRefs(html).slice(0, 12)) {
    const text = await loadLib(ref.path);
    if (text !== null) libs.push({ source: ref.path, text });
  }
  const { missing, evidence, declared } = undeclaredScopeNeeds(html, libs, { publish: true });
  if (!missing.length) return [];
  const where = evidence.map(e => `${e.word}: ${e.source === 'app' ? '' : `${e.source}: `}\`${e.evidence.slice(0, 100)}\``).join('; ');
  return [{
    pitfall: 'undeclared-scope-words', severity: 'warn', url: '/v1/appdev/pitfalls/undeclared-scope-words',
    message: `This app's code calls routes that need ${missing.map(w => `\`${w}\``).join(', ')}, and `
      + (declared ? 'its `<meta name="aimeat-scopes">` does not name them' : 'it declares no `aimeat-scopes`, so sign-in asks only for the default four')
      + `. From node 4.0 a signed-in app without the scope is refused with 403 SCOPE_DENIED there. Where: ${where}. `
      + 'Add the scopes to aimeat-scopes (declaring replaces the default, so keep the scopes the app already uses); '
      + 'the person approves them at sign-in. An app published before its node moved to 4.0 kept them by itself, '
      + 'and aimeat_app_manage scope_allowance names them; a new app keeps nothing.'
      + (evidence.some(e => e.rule === DATAPACKAGE_READ_RULE)
        ? ' An app that reads data packages it can name asks for `datapackage:read:<name>`, one per package, in place of `storage:read`, which opens every file of the person.'
        : '')
      + (missing.some(publishOnly)
        ? ` ${missing.filter(publishOnly).map(w => `\`${w}\``).join(', ')} was refused before 4.0 too, so no app kept it: the app holds it only when aimeat-scopes names it.`
        : ''),
  }];
}
