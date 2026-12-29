/**
 * @file check-ai-disclosure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate that keeps TARGET-058 true after everyone stops paying attention.
 *
 *   Eight phases of care are worth nothing if phase nine of somebody else's work quietly drops a
 *   label. Every rule this programme leans on is turned into something that fails a build here, and
 *   each assertion is written so that REMOVING the thing it protects makes it fail — a gate whose
 *   failing case has never been seen is a gate that checks nothing.
 *
 *   IT IGNORES COMMENTS. `ai-provenance-marks.ts` carries a comment telling the next person NOT to
 *   type `trainedAlgorithmicMedia` there. A naive grep fires on that comment, and a gate that cries
 *   wolf on its own documentation gets switched off. Assertion 4 strips comments and string-aware
 *   scans what is left.
 *
 *   IT NAMES THE FIX, NOT JUST THE FAULT — same shape as check:importmap and check:mcp-tools.
 * @structure
 *   1. one LLM transport          — provider HTTP lives in ONE file; who may call it is a list
 *   2. MCP write tools            — every free-text write tool has DECIDED about `ai_provenance`
 *   2b. connector surfaces        — the CATALOG is the contract: node MCP, connector MCP and the
 *                                   shell-callable dispatch all carry what it promises
 *   3. one publish path           — storage.createApp() has one caller plus named distinct acts
 *   4. external vocabulary        — IPTC/IETF values live only in the adapter (comments ignored)
 *   5. locale parity              — every aiLabel.* key in every locale shipped, no [TODO:xx]
 *   6. the build prompt           — the transparency non-negotiable is still literally in it
 *   7. derived visibility         — both providers' PUBLICLY_LINKED cover the declared containers
 *   8. label views                — every view showing recorded content draws AiLabel, and the
 *                                   routes that decide or carry the label still do (lib/check-ai-label-views.ts)
 * @usage  pnpm check:ai-disclosure          (exit 1 on any violation)
 *         pnpm check:ai-disclosure --list   (print what each assertion currently protects)
 * @version-history
 *   2026-12-28 — services/component/internal/kept-part.ts is a named act: it stores deleted app versions again.
 *   v1.9.5 — 2026-12-27 — The two imports of openrouter.ts it reads are found in services/ai/ too,
 *     where the file moved.
 *   2026-12-27 — The SQLite predicate is read from the function publiclyLinked(), as the Postgres one is.
 *   v1.9.4 — 2026-12-12 — aimeat_app_feedback_send and aimeat_app_feedback_update join AI_PROVENANCE_REQUIRED (delivered as direct messages).
 *   v1.9.3 — 2026-12-08 — aimeat_app_space_write joins AI_PROVENANCE_REVIEWED_WITHOUT (an agent's value is stamped by the write itself).
 *   v1.9.2 — 2026-12-07 — aimeat_workspace_publish joins AI_PROVENANCE_REVIEWED_WITHOUT (its note to the approver, on the approval).
 *   v1.9.1 — 2026-12-05 — aimeat_organism_group_save joins AI_PROVENANCE_REVIEWED_WITHOUT (a group's name and one line, its writer recorded on it).
 *   v1.9.0 — 2026-12-02 — CHECK_AI_DISCLOSURE_OVERLAY names a JSON file of replacement text per path,
 *     which every read of this run takes instead of the file. The unit test breaks a file through it
 *     and no longer writes into the tree, where a check running beside it read the broken file.
 *   v1.8.4 — 2026-11-14 — aimeat_help_report_write joins AI_PROVENANCE_REVIEWED_WITHOUT (the operator's internal report, its writer recorded on it).
 *   v1.8.3 — 2026-11-14 — aimeat_secret_share_create joins AI_PROVENANCE_REVIEWED_WITHOUT (a credential and its note).
 *   v1.8.2 — 2026-11-02 — aimeat_files_write joins AI_PROVENANCE_REVIEWED_WITHOUT (the person's own SharePoint).
 *   v1.8.1 — 2026-10-21 — aimeat_dm_group_create joins AI_PROVENANCE_REQUIRED (group chat).
 *   v1.8.0 — 2026-10-16 — Assertion 8, label views (lib/check-ai-label-views.ts): every view that shows
 *     content a record describes draws AiLabel, and the routes that decide or carry the label still do.
 *   v1.7.2 — 2026-10-09 — aimeat_docsign_request_create reviewed without provenance (a signing request's label).
 *   v1.7.1 — 2026-10-08 — aimeat_skill_publish is on the required list (aiprov E12).
 *   v1.7.0 — 2026-10-05 — Whether a tool carries ai_provenance, and whether it takes free text, is read from
 *     the schema each MCP surface registers (inventory/mcp-capture.ts), not from the registration
 *     source: the schemas come from the catalog through zodShapeFor() (secaudit 2026-10, M3).
 *   v1.6.0 — 2026-09-28 — The transport check knows the AI SDK (System 2 plan, V1). `ai` is imported
 *     by the gateway alone, provider packages by its adapters alone, `@ai-sdk/gateway` by nothing,
 *     the adapters by the gateway alone, and no AI SDK call gets a string model id, which the AI SDK
 *     would send to Vercel's hosted gateway. generateImage and transcribe join the raw transport
 *     exports, and image, speech, transcription and embedding endpoints join the direct-call pattern:
 *     until now a new door could make pictures and transcripts with nothing metering either.
 *   v1.5.0 — 2026-09-06 — aimeat_secret_set is listed as reviewed WITHOUT a provenance parameter. A
 *     secret is a credential, not content: nobody wrote it and nobody reads it, so there is nothing
 *     to disclose and nobody to disclose it to — and a provenance record is a durable readable row
 *     about a value, which is the one thing the vault promises does not exist.
 *   v1.2.0 — 2026-08-16 — The transport check knows every provider-reaching export, not only
 *     `complete`. src/routes/llm-proxy.ts imports `chatCompletionRaw`, and the check would have
 *     passed it silently — a new provider path admitted because the checker predated it. The proxy
 *     is now declared, with why it is not a second decision path.
 *   v1.4.0 — 2026-08-12 — Assertion 5 reads the language list off locales/ instead of naming en and
 *     fi. Spanish was added, and a gate that had to be edited to notice a new language would have
 *     reported green on a disclosure nobody had written.
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 11b. Assertion 2c: the READ direction. Phase 11 fixed
 *     writes and left reads broken, which is the same mistake one layer along.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 11. Assertion 2b: the gate reads BOTH MCP surfaces and the
 *     shell-callable dispatch, not just src/mcp/. It reported green for eight phases on a connector
 *     surface it could not see — where a declared write returned ok:true and the block was stripped
 *     as an unknown key. The catalog is now the contract every surface is checked against, so the
 *     NEXT field somebody adds cannot land on one surface and be forgotten on the others.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 8b. LLM_TRANSPORT_LEGACY_CALLERS is EMPTY: both known
 *     second paths now go through the chokepoint. Assertion 1 detects a transport caller by reading
 *     the import CLAUSE rather than scanning for the word `complete` — the old word-scan fired on
 *     `src/routes/openrouter.ts` purely because the route path is spelled `/v1/openrouter/complete`,
 *     which would have made a genuinely-clean file impossible to remove from the list. Assertion 2's
 *     two lists moved five borderline tools from "reviewed without" to "required".
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 8.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { createConnectorChecks, CONNECTOR_MCP_DIR, CONNECTOR_SHELL_WRAPPER } from './lib/check-ai-disclosure-connector.js';
import { captureServer, captureConnector } from './inventory/mcp-capture.js';
import { createAiSdkBoundaryCheck, AI_GATEWAY, AI_ADAPTERS_DIR } from './lib/check-ai-sdk-boundary.js';
import { createAiLabelViewsCheck, LABEL_VIEWS, LABEL_ROUTES } from './lib/check-ai-label-views.js';
import { PUBLICLY_LINKED_CONTAINERS } from '../src/storage/types/ai-provenance.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');            // aimeat/
const rel = (p: string) => relative(root, p).replace(/\\/g, '/');
/**
 * Replacement text for files this run reads, keyed by path from aimeat/, from the JSON file that
 * CHECK_AI_DISCLOSURE_OVERLAY names. The unit test that proves this gate breaks a file this way
 * instead of writing it into the tree: a file written into the tree for a moment is read by every
 * other check and test running beside it (2026-12-02: check:locales failed on the placeholder the
 * test had put into locales/fi.json). It replaces the text of a file that exists and adds no file.
 */
const overlay: ReadonlyMap<string, string> = (() => {
  const file = process.env.CHECK_AI_DISCLOSURE_OVERLAY;
  if (!file) return new Map<string, string>();
  return new Map(Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>));
})();
const textOf = (abs: string): string => overlay.get(rel(abs)) ?? readFileSync(abs, 'utf8');
const read = (p: string) => textOf(join(root, p));

const failures: string[] = [];
const notes: string[] = [];
function fail(assertion: string, what: string, fix: string): void {
  failures.push(`✖ [${assertion}] ${what}\n      → ${fix}`);
}

/**
 * A file's source with comments stripped, read once per run. Three of the checks below walk the
 * whole of src/ and each stripped every file again; the unit test that proves this gate runs it
 * twelve times, so the repeated work was most of what that test cost.
 */
const strippedCache = new Map<string, string>();
function stripped(file: string): string {
  let s = strippedCache.get(file);
  if (s === undefined) {
    s = stripComments(textOf(file));
    strippedCache.set(file, s);
  }
  return s;
}

/** Every .ts under a directory, recursively. */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * Strip `//` and block comments without being fooled by a string that contains them.
 *
 * A URL like `http://…` inside a string literal must survive, and a comment containing a quote must
 * not swallow the rest of the file. Small state machine rather than a regex, because the regex
 * version of this is exactly the naive grep that fires on its own documentation.
 */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && next === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      out += c; i++;
      while (i < n) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
        out += src[i];
        if (src[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }
    out += c; i++;
  }
  return out;
}

// ── 1. ONE LLM TRANSPORT ────────────────────────────────────────────────────────────────────────
// The provider HTTP call lives in exactly one file, and who may reach it is a list rather than a
// habit. This is the architectural guard the programme wants anyway: a raw fetch to a model endpoint
// somewhere else is, by construction, a completion nothing meters and nothing stamps.

/** The one module allowed to speak HTTP to a model provider. */
const LLM_TRANSPORT = 'src/services/ai/openrouter.ts';

/** THE chokepoint: mints provenance and meters the call. Everything new must go through it. */
const LLM_CHOKEPOINT = 'src/services/ai/completion.ts';

/**
 * Callers of the raw transport that are NOT the chokepoint.
 *
 * EMPTY, and that is the assertion. Phase 8 froze two real second paths here by name — the
 * owner-facing `POST /v1/openrouter/complete` and `services/notebook/ai.ts` — because naming a gap
 * is better than hiding it. Phase 8b closed both, and emptying this list is what lets Phase 9 write
 * "content this node generates carries a record" in public without a footnote.
 *
 * A new entry is a decision to produce model output that nothing stamps and nothing bills. Adding
 * one is deliberately awkward: it means editing this file, in front of this comment.
 */
const LLM_TRANSPORT_LEGACY_CALLERS: Record<string, string> = {
  'src/services/ai/voice.ts':
    'Reviewed 2026-09-19. Voice must emit text and PCM frames before generation finishes, so the '
    + 'buffered completeForOwner result cannot carry this transport. Both streamReply and '
    + 'streamSpeech use prepareAiCall before the provider and settleAiCall in finally, including '
    + 'disconnects. These are the same key, scope, budget, allowance, usage and provenance decisions '
    + 'as the completion chokepoint. Speech provenance hashes observed audio bytes, never input text.',
  'src/routes/llm-proxy.ts':
    'Reviewed 2026-08-16. It forwards an OpenAI-shaped request and the provider response back byte '
    + 'for byte, streamed frames included, so it needs the raw transport rather than the parsed '
    + 'answer the gateway returns. It is NOT a second decision path: prepareAiCall and settleAiCall, '
    + 'the chokepoint own functions, run before and after every call, so the key choice, the budget, '
    + 'the allowance, the usage record and the provenance mint are the same ones every other AI door '
    + 'uses.',
};

/** The exports of the transport file that actually reach a provider over HTTP. `complete` is gone
 *  from the file since 2026-09-28 and stays on the list, so bringing it back behind a door is caught. */
const RAW_TRANSPORT_EXPORTS = ['complete', 'chatCompletionRaw', 'speechRaw', 'generateImage', 'transcribe'];


/**
 * Does this file import a provider-reaching export FROM the raw transport?
 *
 * Reads the import CLAUSE rather than scanning the file for the word. The word is everywhere:
 * `src/routes/openrouter.ts` contains the string `'/v1/openrouter/complete'` and legitimately imports
 * `listModels` from the transport, which a word-scan reads as a completion caller forever. Testing
 * the binding makes the check say what it means — "you imported the function that talks to a model" —
 * and it still fires on `import { complete as run }`, because the LOCAL name is irrelevant.
 */
export function importsTransportComplete(src: string): boolean {
  const importClause = /import\s+(type\s+)?\{([^}]*)\}\s+from\s+['"](?:\.{1,2}\/)+(?:services\/)?(?:ai\/)?openrouter\.js['"]/g;
  for (const m of src.matchAll(importClause)) {
    if (m[1]) continue;                                   // `import type { … }` binds no runtime call
    const bindings = m[2].split(',').map(s => s.trim().split(/\s+as\s+/)[0].trim());
    // Every export of this file that speaks HTTP to a provider, not just `complete`. The proxy
    // imports `chatCompletionRaw`, and a check that only knew one name would have let a whole new
    // provider path in without anyone deciding it was allowed.
    if (bindings.some(b => RAW_TRANSPORT_EXPORTS.includes(b))) return true;
  }
  // A namespace import can reach anything on the module, so it counts as reaching `complete`.
  return /import\s+\*\s+as\s+\w+\s+from\s+['"](?:\.{1,2}\/)+(?:services\/)?(?:ai\/)?openrouter\.js['"]/.test(src);
}

function checkOneLlmTransport(): void {
  // Every model endpoint the node calls, not only chat: pictures, speech, transcripts and embeddings
  // spend the same key and have to be metered the same way.
  const providerCall = /fetch\s*\(\s*[`'"][^`'"]*\/(chat\/completions|completions|messages|images\/generations|audio\/(?:speech|transcriptions)|embeddings)\b/;
  for (const file of walk(join(root, 'src'))) {
    const r = rel(file);
    if (r === LLM_TRANSPORT) continue;
    const src = stripped(file);
    if (providerCall.test(src)) {
      fail('llm-transport', `${r} calls a model provider endpoint directly`,
        `route it through ${LLM_CHOKEPOINT}, which mints provenance and meters the call. `
        + `Only ${LLM_TRANSPORT} may speak HTTP to a provider.`);
    }
  }

  for (const file of walk(join(root, 'src'))) {
    const r = rel(file);
    // The adapters wrap the transport's image and audio calls as AI SDK models; the AI SDK boundary check
    // holds that only the gateway, which runs behind prepareAiCall and settleAiCall, reaches them.
    if (r === LLM_TRANSPORT || r === LLM_CHOKEPOINT || r.startsWith(AI_ADAPTERS_DIR)) continue;
    const src = stripped(file);
    if (!importsTransportComplete(src)) continue;
    if (r in LLM_TRANSPORT_LEGACY_CALLERS) {
      notes.push(`  known second LLM path: ${r} — ${LLM_TRANSPORT_LEGACY_CALLERS[r]}`);
      continue;
    }
    fail('llm-transport', `${r} calls the raw provider transport instead of the chokepoint`,
      `import from ${LLM_CHOKEPOINT} so the completion is stamped and metered. If this genuinely `
      + 'cannot go through it, add it to LLM_TRANSPORT_LEGACY_CALLERS with the reason — deliberately, '
      + 'in this file, where the next person will read it.');
  }
}

// ── 2. MCP WRITE TOOLS HAVE DECIDED ABOUT ai_provenance ─────────────────────────────────────────
// The MCP hop is where provenance either survives or is lost for good; once lost, no amount of
// labelling downstream reconstructs the truth. Every write tool that accepts free text must
// therefore be in exactly one of the two lists below — and a NEW one is in neither, so it fails.

/** Tools that MUST carry the optional `ai_provenance` input. Dropping it from one fails the build. */
const AI_PROVENANCE_REQUIRED = [
  // DECIDED 2026-10-05 by the developer: a company's description is one or two sentences the front
  // page and the company tools show, and an agent writes it as often as a person does. The gate never
  // saw the field until it read the registered schema (it sat in a shape constant beside the
  // registration); the company service mints through provenanceForWrite, and the id is kept on the row.
  'aimeat_company_create',
  'aimeat_company_update',
  'aimeat_app_draft_publish',
  'aimeat_app_publish',
  // An app's own legal page (terms, privacy notice, imprint, …) is text a person reads and an AI
  // is exactly who drafts it. DECIDED 2026-08-29: services/app/legal.ts mints through
  // provenanceForWrite() on every door, the served page carries the marks and the visible label,
  // and the app's named reviewer lifts the label the way it is lifted on the app itself.
  // A mosaic layout's titles, notes and empty-state wording are text a person reads on the app's
  // screen, and an agent is exactly who arranges it. The service mints the record, so the REST
  // door carries the same decision. Both are actions of aimeat_app_manage since 2026-09-27
  // ("legal" and "ui_set"), which takes the declaration for those two actions.
  'aimeat_app_manage',
  // A Design Book part's title and summary are gallery text people read, and its adopted body is
  // an app screen's wording. The service mints on both writes, so every door carries it.
  'aimeat_designbook_propose',
  'aimeat_designbook_adopt',
  'aimeat_board_post',
  'aimeat_board_reply',
  // App feedback is delivered to a named person as a direct message (the giver's words to the
  // author, the author's answer to the giver), so it is stamped as a direct message is (2026-12-12).
  'aimeat_app_feedback_send',
  'aimeat_app_feedback_update',
  // A published data package is world-readable at a permanent address and is read by people as
  // well as programs. When an AGENT publishes one, the rows and the change description are
  // model-touched output, and the descriptor carries the resulting record id in aimeat.
  'aimeat_datapackage_publish',
  'aimeat_dm_ask',
  // A group chat's first message is read by every member, as a direct message is (group chat, 2026-10-21).
  'aimeat_dm_group_create',
  'aimeat_dm_send',
  'aimeat_dm_send_as_owner',
  'aimeat_exchange_work_deliver',
  'aimeat_knowledge_contribute',
  'aimeat_memory_write',
  // A free-form passage in a page layout is prose on the front page or on every member's home, and
  // an AI is exactly who an operator asks to write one. The rest of a layout is block names and
  // carries no authorship at all; the passage is the part that does.
  'aimeat_surface_layout_set',
  'aimeat_message_send',
  // A skill's SKILL.md is prose people and agents load, a skill can be public, and an AI is exactly
  // who is asked to write one (aiprov E12, 2026-10-08).
  'aimeat_skill_publish',
  'aimeat_task_complete',
  'aimeat_workspace_comment',
  'aimeat_workspace_write',
];

/**
 * Write tools that take free text and deliberately do NOT carry the parameter — reviewed in Phase 4,
 * decided in Phase 8, and frozen here.
 *
 * The five that WERE borderline (board_reply, dm_ask, exchange_work_deliver, message_send,
 * workspace_comment) moved into the required list in Phase 8b: each carries text a person reads, and
 * the whole point of naming them here rather than quietly fixing them was to make that a decision.
 *
 * What remains is configuration, routing and machine plumbing — a group name, a schedule, an IAM
 * definition, a revenue split. Nobody reads those as authored prose, and a label on one would say
 * nothing to anyone. `app_draft_save` is the one deliberate content exception; the reason is on it.
 */
const AI_PROVENANCE_REVIEWED_WITHOUT = [
  // DECIDED, 2026-12-29 (pitfall registry round, G7). The free text is a form's own labels (title,
  // success_message, the field labels): settings of an address that takes answers, not published
  // content. The form is stored under the identity that defines it, so an agent's GAII says an AI set
  // it up; what a visitor sends is the visitor's own text and carries no declaration of the definer.
  'aimeat_intake_form_define',
  // DECIDED, 2026-12-08 (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn). The free
  // text is `value`, one key of an app's own space: the app's content, written by its owner or a
  // collaborator. The write runs provenanceForWrite with the writer (services/app-space/memory.ts
  // storeSpaceKey), so an agent's value is stamped as model-written and the record carries its id; a
  // declaration is not taken in this first phase, and the person in person writes with no record.
  'aimeat_app_space_write',
  // DECIDED, 2026-12-07 (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt). The free text is `note`, the
  // requester's message to the person who approves a publish that waits. It is stored on the
  // approval inside the organism (arguments.note), never published with the document, and the
  // approval names its actor: an agent's GAII says an AI wrote it. The published content's own
  // provenance is decided where the draft was written (aimeat_workspace_write).
  'aimeat_workspace_publish',
  // DECIDED, 2026-10-25 (the session that built agent goals; the developer reviews it with the
  // build). The free text is the owner's answer to a step of their own goal: a choice, an approval
  // with its reason, a short answer or a fact. It is an instruction to the owner's agents inside the
  // goal record, never published, and the goal's log already says whether the owner answered in
  // person or through their AI (services/goals/goals-ops.ts answerOp), which is the provenance it needs.
  'aimeat_goal_answer',
  // DECIDED, 2026-10-25 (the same session). The free text is a goal's statement, title, done-when
  // sentence and work titles: what the owner wants their own agents to do, kept in the owner's goal
  // record and never published. The goal's log and change list name who made and changed it (the
  // owner in person or the principal of their AI), which is the provenance an instruction needs; what
  // the agents then produce is written through aimeat_task_complete, which carries ai_provenance.
  'aimeat_goal_set',
  // DECIDED, 2026-11-02 (the session that built the SharePoint connection; the developer reviews it
  // with the build). The free text is a file's content, a file or folder name and a list row's fields,
  // written to the person's OWN SharePoint or OneDrive through their own account; this node keeps none
  // of it. A provenance record describes content this node stores or publishes, and here the node is a
  // pipe to the person's own system, where Microsoft records the author (the signed-in account). A
  // file kept on this node first carries its own provenance from the door that stored it.
  'aimeat_files_write',
  // DECIDED, 2026-10-09 (the session that built document signing; the developer reviews it with the
  // build). The free text is a signing request's title and a short note to its parties: a label for
  // the document, which the request names by its hash and never stores. The provenance a signature
  // needs is WHO asked and WHO signed, and the request records both as identities (createdBy, and a
  // sealed statement per signer), so an agent that wrote the title is named as the creator already.
  'aimeat_docsign_request_create',
  // DECIDED, 2026-10-02 (package sale design, phase 4; the developer reviews it with the build). The
  // free text is the set's listing: a title, a description, one outcome sentence and up to three
  // example prompts, the same fields aimeat_package_compose takes. The apps it packages are copied
  // with their own recorded provenance, which is the content a person reads.
  'aimeat_package_compose_set',
  // DECIDED, 2026-09-24 (the session that built Themes & Styles; the developer reviews it with the
  // build). A style is CONFIGURATION of the node's own look: colour values, three font names from a
  // fixed list, a mode, and a name the look picker shows as a label beside a colour chip. Nobody reads
  // it as authored prose, so "who wrote what I am reading" has no reader to answer. Who changed a
  // theme is kept where it matters, on the theme itself (updatedBy, and every earlier version).
  'aimeat_theme_style_save',
  // DECIDED, 2026-09-16. `title` and `description` on a remote MCP server are a LABEL on a settings
  // row, not authored content. They name a machine the owner attached, so that a list of servers
  // reads as something other than a column of slugs, and the only person they are ever shown to is
  // the owner who asked for them. Provenance answers "who wrote what I am reading" for a reader;
  // there is no reader here and nothing being claimed. The tool changes no content of any kind: its
  // other field is a boolean that switches a server off. What DOES carry provenance on this path is
  // anything a remote tool writes back into memory, and that is stamped by the memory write path
  // where the bytes actually land.
  'aimeat_mcp_update',
  // DECIDED, 2026-09-06. A secret is a CREDENTIAL, not content: it is a key somebody else's service
  // issued, it is delivered to no reader, and nothing on this node — including the owner — can ever
  // read it back. There is nobody to disclose to and nothing to disclose about. Worse than useless:
  // a provenance record is a durable, readable row ABOUT a value, and the one thing this vault
  // promises is that no such row exists. "Who wrote this" has no answer here, because nobody wrote
  // it; Stripe did.
  'aimeat_secret_set',
  // DECIDED, 2026-11-14 (the session that built secret shares; the developer reviews it with the
  // build). The content is a credential, as for aimeat_secret_set. The one free text is `note`: a
  // short instruction about that credential (which rights the key needs, which workspace), shown
  // only to the people the share names. Who wrote it is already on the share itself: `created_by`
  // names the principal, an agent's GAII when an agent made it, and the share's events name every
  // actor. A separate provenance record would be a second, durable row about a credential.
  'aimeat_secret_share_create',
  // DECIDED, 2026-11-14 (the session that built Ask someone who knows; the developer reviews it with
  // the build). The free text is the operator's report about what members asked: an internal
  // document for the operator, never published, and written by an AI by design (the operator's own,
  // or the node's model). The report record itself names its writer (`written_by`, the principal
  // that stored it, and the node's own system@<node> for the node's model) and when, which is the provenance it
  // needs; the page that shows it says an AI wrote it.
  'aimeat_help_report_write',
  // DECIDED, Phase 8b. A draft is inline-only staging that nobody but its author can see, and its
  // content is stamped at PUBLISH by the one publish path. A record minted at save time would
  // describe bytes that were never shown to anyone and that the next save replaces — and it would
  // have to be re-minted at publish regardless, because the published bytes are the ones a reader
  // gets. One act, one record, at the moment the content reaches a person.
  'aimeat_app_draft_save',
  // DECIDED, 2026-08-16. Same act, same reason, one call at a time: aimeat_app_draft_write appends a
  // PIECE of a draft, and a record minted per chunk would describe a fragment that was never a
  // readable page and that the next chunk changes. The published bytes are what a reader gets, and
  // aimeat_app_draft_publish stamps those. Its siblings (replace, read, seed) move no authored prose
  // of the caller's at all: replace names an exact passage, read returns what is already there, and
  // seed copies bytes the publish path already stamped.
  'aimeat_app_draft_write',
  // DECIDED, 2026-08-25. The fields here — a search title, a meta description, keywords — are the
  // SAME text as the app's own `name` and `description`, which this project decided long ago need
  // no provenance and which PATCH /v1/apps/:filename accepts without it. Writing one of them
  // through this tool rather than that one cannot change the answer, and a tool that demanded a
  // declaration for the search wording while its neighbour took the catalogue wording silently
  // would teach callers that the declaration is arbitrary.
  //
  // What this tool actually decides is VISIBILITY — whether an existing app is listed — and
  // visibility is not authorship. The bytes a reader eventually gets are the app's, and
  // aimeat_app_publish stamps those.
  // (aimeat_app_seo_set, the tool this was written for, is action "seo" of aimeat_app_manage
  // since 2026-09-27; the reasoning holds for that action, and the tool is in the list above.)
  // DECIDED, 2026-09-03, on the precedent directly above. An agent's `description` is catalogue
  // metadata about the agent — the same class of text as an app's own `name` and `description`,
  // which this project decided long ago need no provenance. It is one sentence saying what a thing
  // IS, not authored prose delivered to a reader, and the A2A card that carries it is a descriptor
  // rather than a work product.
  //
  // The line worth holding: provenance belongs on what an agent PRODUCES, not on how it labels
  // itself. Its task deliverables, its published documents and its app bytes all mint records
  // through provenanceForWrite, and none of that changes. Demanding a declaration for a
  // self-description while the neighbouring tags, console URL and app description take theirs
  // silently would teach callers that the declaration is arbitrary, which is the fastest way to
  // make every declaration worthless.
  'aimeat_agent_description_set',
  // aimeat_app_legal_set was listed here for a few hours on 2026-08-29 with an open question:
  // should an AI-drafted legal page carry its own provenance record? The developer's answer was
  // yes, so the tool now takes aiProvenanceInputs and services/app/legal.ts mints through
  // provenanceForWrite like every publish door. Entry removed; the gate sees the declaration.
  // DECIDED, 2026-08-26, after the developer asked what the law actually requires.
  //
  // NOT OBLIGED. Article 50(4) — the paragraph that makes a DEPLOYER disclose AI-generated text —
  // covers text "published with the purpose of informing the public on matters of public interest",
  // and exempts even that where the content has had "human review or editorial control" with
  // somebody holding editorial responsibility. A message to one customer is neither published to the
  // public nor about a matter of public interest, and the person pressing send IS the editorial
  // control. Paragraph 2 does cover text and does want a machine-readable mark, but it is the
  // obligation of whoever PROVIDES the generating system about that system's outputs, and this node
  // already mints a provenance record for every completion it runs.
  //
  // SO IT IS OPTIONAL AND IT IS A HEADER, not a provenance stamp and not a line in the body.
  // `ai_disclosure` on the send takes the IETF AI-Disclosure draft's four words and puts them on the
  // wire as X-AI-Disclosure, on all three send paths — the caller's own mailbox, a company's SMTP
  // and the node's shared sender — because a mark that appeared on only one of them would make the
  // others look human. The audience is machines: nobody reading their inbox follows a link to a
  // hash, which is why a provenance ID was the wrong answer to this question.
  //
  // A declaration cannot then be suppressed: there is no parameter for leaving the header off. What
  // cannot be promised is stated in services/outbound/ai-disclosure.ts — a provider we do not own
  // decides which headers it signs, and nothing forbids an intermediary stripping an unknown one.
  'aimeat_mail_send',
  // DECIDED, 2026-08-30, by the same paragraph. The free text here is the inviter's note in an
  // invitation email to ONE person, sent because the owner asked for it: not published, not a matter
  // of public interest, and the owner is the editorial control. The email itself is this node's own
  // template; the note rides inside it labelled as a personal message. Nothing authored lands on
  // the node for anyone to read, so there is no record to mint.
  'aimeat_contact_invite',
  // DECIDED, 2026-08-30. A notification is a line in the owner's OWN bell, from their own agent,
  // read by nobody else: not published, not public interest. The record carries the sender's
  // name in front of the title, which is the attribution a reader needs, and the owner can mute it.
  'aimeat_notify',
  // DECIDED, 2026-09-02. The two in-place document edits change PART of a document, and the bytes
  // that end up stored are the whole document — most of which the caller never sent and, in a shared
  // workspace, never wrote. A declaration attached to those bytes would say "a person wrote this"
  // about passages the declaring agent has not seen, which is a false statement of exactly the kind
  // this programme exists to prevent. There is no per-passage provenance and designing one is not
  // this slice.
  //
  // PROVENANCE IS NOT LOST. The node stamps the merged document against the writing principal
  // through provenanceForWrite(), which is what PATCH /v1/memory does for a partial write and for
  // the same reason: the merged value is what a reader gets. What is refused is only the CALLER's
  // claim about text that is not all theirs.
  'aimeat_workspace_doc_append',
  'aimeat_workspace_doc_section_replace',
  'aimeat_app_template_propose',
  'aimeat_appdev_pitfall_report',
  'aimeat_board_create',
  'aimeat_capabilities_create',
  'aimeat_capabilities_update',
  'aimeat_commerce_beneficiary_split_set',
  // DECIDED, 2026-08-23 (BR-02). The compliance register and the risk question set are the
  // operator's own internal documentation: they live under the node's `system@` identity, are
  // readable only behind the operator gate, and are never served to a reader on any public surface.
  // Provenance describes how content a PERSON READS was made, and there is no such content here.
  //
  // Attribution is not lost by this. Every use case carries `updatedBy`, which the write path fills
  // with the calling principal, so a register an agent maintained says so in the register itself —
  // and an auditor reading it sees who wrote each line without needing a provenance record for a
  // document nobody outside the operator's own account can open.
  'aimeat_compliance_register_write',
  'aimeat_exchange_need_post',
  'aimeat_feedback_send',
  'aimeat_flag_report',
  'aimeat_group_create',
  'aimeat_iam_define',
  // DECIDED, 2026-08-11. A share carries no content: it names an owner, a group and a key pattern.
  // Its one free-text field is `note`, a reminder in the owner's own list that the reader is never
  // shown. Provenance describes how content a person reads was made, and there is no such content
  // here — the records the share exposes carry their own, minted where they were written.
  'aimeat_share_create',
  'aimeat_organism_create',
  'aimeat_organism_update',
  // DECIDED, 2026-12-05 (the session that built organism groups; the developer reviews it with the
  // build), on the same footing as aimeat_group_create above. A group is a named set of members:
  // its free text is the group's name and one line on what it is for, a label members read beside
  // the member list, never a piece of content. The group records `updatedBy`, the calling principal,
  // so a group an agent made says so on the group itself.
  'aimeat_organism_group_save',
  'aimeat_schedule_create',
  // DECIDED, 2026-09-27, on the same footing as aimeat_schedule_create above: `prompt` is the
  // instruction a schedule gives the model or the agent on every fire, not content a person reads.
  // What a fire produces carries its own provenance, minted where it is written.
  'aimeat_schedule_update',
  'aimeat_task_create',
];

/** A parameter name that carries prose a person will read. */
const FREE_TEXT_KEYS = new Set(['body', 'text', 'content', 'message', 'value', 'summary', 'description', 'title', 'note', 'notes', 'prompt', 'answer', 'reply']);
/** A tool name that writes something. */
const WRITE_VERB = /_(write|post|send|publish|contribute|complete|save|create|update|reply|comment|report|deliver|answer|ask|invite|define|propose|grant|set)\b/;

/**
 * Each tool's input keys as the two MCP surfaces REGISTER them, read by registering the real tools
 * against a fake server (inventory/mcp-capture.ts, what check:mcp-schemas reads). Until 2026-10-05
 * this read the registration SOURCE for an `...aiProvenanceInputs` spread; the schemas come from the
 * catalog through zodShapeFor() now (secaudit 2026-10, M3), so the source says nothing about the
 * fields and the registered schema is the only honest answer.
 */
const registered = { node: captureServer(), connector: captureConnector() };
const keysOf = (surface: 'node' | 'connector', name: string): Set<string> => new Set(registered[surface].get(name)?.inputKeys ?? []);

function checkMcpWriteTools(): void {
  const blocks = [...registered.node.keys()].map(name => ({ name, keys: keysOf('node', name) }));
  const carrying = new Set(blocks.filter(b => b.keys.has('ai_provenance')).map(b => b.name));

  for (const name of AI_PROVENANCE_REQUIRED) {
    if (!carrying.has(name)) {
      fail('mcp-provenance', `MCP tool ${name} no longer declares the ai_provenance input`,
        'spread `...aiProvenanceInputs` into its input shape and pass the declaration to '
        + 'provenanceForWrite(). Without it an agent has no way to say a person wrote what it is '
        + 'relaying, and the node records silence as model-written.');
    }
  }

  const decided = new Set([...AI_PROVENANCE_REQUIRED, ...AI_PROVENANCE_REVIEWED_WITHOUT]);
  for (const b of blocks) {
    if (decided.has(b.name)) continue;
    if (!WRITE_VERB.test(b.name) || ![...b.keys].some(k => FREE_TEXT_KEYS.has(k))) continue;
    fail('mcp-provenance', `new MCP write tool ${b.name} takes free text and nobody has decided about ai_provenance`,
      'either spread `...aiProvenanceInputs` into it and thread the declaration through '
      + 'provenanceForWrite(), or add it to AI_PROVENANCE_REVIEWED_WITHOUT in this file with a '
      + 'reason. Silence is not a decision.');
  }
}

// ── 3. ONE PUBLISH PATH ─────────────────────────────────────────────────────────────────────────
// Provenance went missing at a forgotten publish door in Phase 4, again in Phase 5, and Phase 8
// found FIVE doors where the audit had counted three. One function, and a short list of acts that
// genuinely are not a publish.

const PUBLISH_PATH = 'src/services/app/publish.ts';

/** Writes an app row WITHOUT being a publish. Each is a different act, with a different rule. */
const CREATE_APP_DISTINCT_ACTS: Record<string, string> = {
  'src/services/app/lifecycle.ts':
    'A fork COPIES bytes rather than generating them: it carries the source provenance record forward '
    + 'and must not mint a new one, must not announce, and must not fire the publish feed. This was '
    + 'two entries until 2026-08-11 (routes/apps/fork-manage.ts and mcp/apps-fork.ts), which is what '
    + 'an exemption list looks like when one act has two implementations. Step 8 collapsed them into '
    + 'forkApp() here, and the two old entries came out with the code: neither file writes an app row '
    + 'any more. One act, one exemption, one place to check when the provenance rule changes.',
  'src/services/apps-backup/import.ts':
    'Restoring a backup replays rows that were already published; re-announcing a restore would '
    + 'spam the feed with history.',
  'src/services/component/registrar.ts':
    'Node-internal seeding of built-in components at boot, with no principal to attribute to.',
  'src/services/component/internal/kept-part.ts':
    'A package update that the node refused stores the versions it had deleted again, each row as it '
    + 'was read, its provenance and access included. Nothing new is published and nothing is announced.',
};

function checkOnePublishPath(): void {
  for (const file of walk(join(root, 'src'))) {
    const r = rel(file);
    if (r === PUBLISH_PATH) continue;
    const src = stripped(file);
    if (!/\bstorage\.createApp\s*\(/.test(src)) continue;
    if (r in CREATE_APP_DISTINCT_ACTS) { notes.push(`  app row written outside the publish path: ${r} — ${CREATE_APP_DISTINCT_ACTS[r]}`); continue; }
    fail('one-publish-path', `${r} writes an app version without going through ${PUBLISH_PATH}`,
      `call publishApp() from ${PUBLISH_PATH}. It is what stamps provenance, runs the transparency `
      + 'lint, enforces the quota, carries the access code and the operator-hide forward, provisions '
      + 'the subdomain, writes the change log and fires the feed. Every door that reimplemented some '
      + 'of that forgot the rest.');
  }
}

// ── 4. EXTERNAL VOCABULARY LIVES IN ONE FILE ────────────────────────────────────────────────────
// The IETF draft expires and the W3C vocabulary is months old: when either moves, one function and
// one test change — but only while these strings exist in exactly one place.

const ADAPTERS = 'src/services/ai/provenance-adapters.ts';

/**
 * Value tokens from the external vocabularies. Deliberately the unambiguous ones: `ai-generated` is
 * also OUR `level` enum and `autonomous` is an ordinary English word, so neither can be forbidden
 * without the gate crying wolf.
 */
const EXTERNAL_VOCABULARY = [
  'trainedAlgorithmicMedia',
  'compositeWithTrainedAlgorithmicMedia',
  'machine-generated',
  'ai-originated',
  'cv.iptc.org/newscodes/digitalsourcetype',
];

function checkVocabularyContainment(): void {
  const scan = [join(root, 'src'), join(root, 'public')];
  for (const dir of scan) {
    for (const file of walk(dir).concat(dir.endsWith('public') ? [] : [])) {
      const r = rel(file);
      if (r === ADAPTERS) continue;
      // COMMENTS ARE NOT CODE. ai-provenance-marks.ts documents this very rule by naming the
      // strings; a gate that fails on its own documentation is a gate somebody switches off.
      const src = stripped(file);
      for (const token of EXTERNAL_VOCABULARY) {
        if (src.includes(token)) {
          fail('vocabulary', `${r} spells the external vocabulary value "${token}"`,
            `move it into ${ADAPTERS} and call the adapter. That file is the only place these `
            + 'values are allowed to exist, which is what keeps "when the IETF draft expires, one '
            + 'function changes" true.');
        }
      }
    }
  }
}

// ── 5. LOCALE PARITY FOR THE LABEL COPY ─────────────────────────────────────────────────────────
// Rule 4, enforced rather than remembered. A label string is a compliance string: an English
// fallback shown to a Finnish or Spanish reader is a disclosure they were not given in their own
// language. The list of languages is read from locales/ rather than typed here, so the language
// somebody adds next enforces itself on the commit that adds it.

/** Every locale the node ships, taken from the files themselves. English first, then the rest. */
function shippedLocales(): string[] {
  const tags = readdirSync(join(root, 'locales'))
    .filter(f => /^[a-z]{2}\.json$/.test(f))
    .map(f => f.slice(0, 2));
  return ['en', ...tags.filter(t => t !== 'en').sort()];
}

function checkLocaleParity(): void {
  const [, ...others] = shippedLocales();
  const en = JSON.parse(read('locales/en.json')) as Record<string, Record<string, string>>;
  const enKeys = Object.keys(en.aiLabel ?? {});

  if (enKeys.length === 0) {
    fail('locales', 'locales/en.json has no aiLabel.* keys at all',
      'the visible label reads its words from these keys; without them every label falls back to a '
      + 'raw key string.');
    return;
  }

  for (const tag of others) {
    const loc = JSON.parse(read(`locales/${tag}.json`)) as Record<string, Record<string, string>>;
    const locKeys = Object.keys(loc.aiLabel ?? {});
    for (const k of enKeys) {
      if (!locKeys.includes(k)) {
        fail('locales', `aiLabel.${k} exists in en.json but not in ${tag}.json`,
          `add it in ${tag}, composed in that language rather than translated from the English. `
          + 'This is the sentence that reader is legally owed.');
      }
    }
    for (const k of locKeys) {
      if (!enKeys.includes(k)) fail('locales', `aiLabel.${k} exists in ${tag}.json but not in en.json`, 'add the English.');
    }
    for (const [k, v] of Object.entries(loc.aiLabel ?? {})) {
      if (String(v).includes(`[TODO:${tag}]`)) {
        fail('locales', `aiLabel.${k} in ${tag}.json is still a [TODO:${tag}] placeholder`,
          `write the ${tag} text. A placeholder shipped as a disclosure is worse than an English `
          + 'one, because it reads as broken software rather than as a statement.');
      }
    }
  }
}

// ── 6. THE BUILD PROMPT STILL ASKS FOR THE LABEL ────────────────────────────────────────────────
// A literal presence check, so a future prompt edit cannot silently drop the one instruction that
// puts a label into every app somebody builds on this node.

const BUILD_PROMPT = 'src/services/builder/app-prompt.ts';
const BUILD_PROMPT_NON_NEGOTIABLES: Array<{ literal: string; why: string }> = [
  { literal: 'AIMEAT.ai.disclose(', why: 'the call that draws the label at first exposure' },
  { literal: 'AIMEAT.ai.declare()', why: 'attaching the record to anything the app stores or publishes' },
  { literal: 'AIMEAT.ai.chatNotice()', why: 'the Article 50(1) notice when the app opens a chat' },
  { literal: '<meta name="aimeat-ai"', why: 'the app\'s own declaration, which the publish check reads' },
];

function checkBuildPrompt(): void {
  const src = read(BUILD_PROMPT);
  for (const { literal, why } of BUILD_PROMPT_NON_NEGOTIABLES) {
    if (!src.includes(literal)) {
      fail('build-prompt', `${BUILD_PROMPT} no longer contains "${literal}" (${why})`,
        'put it back. This prompt is what every app built on this node is written from, so removing '
        + 'a line here removes a label from every app built after it — silently, and only visible '
        + 'weeks later in an audit.');
    }
  }
}

// ── 7. DERIVED VISIBILITY COVERS EVERY PUBLISHING CONTAINER ─────────────────────────────────────
// "Visibility follows the content" is elegant and it has a maintenance obligation: a publishing
// route whose container is missing from the predicate leaves its provenance silently private, and
// a label that will not resolve reads to a visitor as no provenance at all.

const PREDICATE_FILES = {
  sqlite: 'src/storage/providers/sqlite/methods/ai-provenance.ts',
  postgres: 'src/storage/providers/postgres-kysely/methods/ai-provenance.ts',
} as const;

function checkPubliclyLinkedContainers(): void {
  const sqlite = read(PREDICATE_FILES.sqlite);
  const postgres = read(PREDICATE_FILES.postgres);

  const sqlitePredicate = /const publiclyLinked = [\s\S]*?return `([\s\S]*?)`;/.exec(sqlite)?.[1];
  const postgresPredicate = /const publiclyLinked = [\s\S]*?sql<boolean>`([\s\S]*?)`;/.exec(postgres)?.[1];

  if (!sqlitePredicate || !postgresPredicate) {
    fail('derived-visibility', 'could not find the PUBLICLY_LINKED predicate in one of the providers',
      `it must stay a single named constant in ${PREDICATE_FILES.sqlite} and ${PREDICATE_FILES.postgres} `
      + 'so this check — and a human reading it — can see the whole rule in one place.');
    return;
  }

  for (const c of PUBLICLY_LINKED_CONTAINERS) {
    if (!new RegExp(`\\b${c.sqliteTable}\\b`).test(sqlitePredicate)) {
      fail('derived-visibility', `SQLite PUBLICLY_LINKED does not cover the "${c.name}" container (${c.sqliteTable})`,
        `add a clause for it (${c.publicWhen}). Without it every provenance record attached to a `
        + `${c.name} item stays privately resolvable, and the label on a public item 404s.`);
    }
    if (!postgresPredicate.includes(c.postgresTable)) {
      fail('derived-visibility', `Postgres PUBLICLY_LINKED does not cover the "${c.name}" container (${c.postgresTable})`,
        `add a clause for it (${c.publicWhen}).`);
    }
  }

  // The two providers must also agree with each other: a container covered on one backend and not
  // the other means the same content is publicly attributable on SQLite and silently private on
  // Postgres, which is the harder bug to see because prod is only one of them.
  const sqliteTables = [...sqlitePredicate.matchAll(/FROM\s+([A-Za-z_"]+)/g)].map(m => m[1]);
  const postgresTables = [...postgresPredicate.matchAll(/FROM\s+("?[A-Za-z_]+"?)/g)].map(m => m[1]);
  if (sqliteTables.length !== postgresTables.length) {
    fail('derived-visibility',
      `the two providers' PUBLICLY_LINKED predicates cover different numbers of containers `
      + `(SQLite ${sqliteTables.length}: ${sqliteTables.join(', ')}; Postgres ${postgresTables.length}: ${postgresTables.join(', ')})`,
      'make them agree, and add the container to PUBLICLY_LINKED_CONTAINERS in '
      + 'src/storage/types/ai-provenance.ts so both are checked next time.');
  }
}

const connectorChecks = createConnectorChecks({ root, walk, stripped, rel, read, stripComments, fail, keysOf, connectorNames: () => new Set(registered.connector.keys()), notes });

// ── run ─────────────────────────────────────────────────────────────────────────────────────────

function listProtected(): void {
  console.log('\ncheck:ai-disclosure protects:\n');
  console.log(`  1. one LLM transport   — ${LLM_TRANSPORT} only; chokepoint ${LLM_CHOKEPOINT}`);
  console.log(`     known second paths: ${Object.keys(LLM_TRANSPORT_LEGACY_CALLERS).join(', ') || 'none'}`);
  console.log(`     AI SDK: 'ai' only in ${AI_GATEWAY}; provider packages only in ${AI_ADAPTERS_DIR}; `
    + 'no @ai-sdk/gateway; no string model id');
  console.log(`  2. MCP write tools     — ${AI_PROVENANCE_REQUIRED.length} must carry ai_provenance, `
    + `${AI_PROVENANCE_REVIEWED_WITHOUT.length} reviewed without`);
    const promised = connectorChecks.catalogProvenanceTools();
  console.log(`  2b. connector surfaces — ${promised.length} catalog tools; node MCP + ${CONNECTOR_MCP_DIR}/ + `
    + `the ${CONNECTOR_SHELL_WRAPPER} wrapper must all carry them`);
  console.log(`  3. one publish path    — ${PUBLISH_PATH}; ${Object.keys(CREATE_APP_DISTINCT_ACTS).length} distinct acts named`);
  console.log(`  4. vocabulary          — ${EXTERNAL_VOCABULARY.length} value tokens confined to ${ADAPTERS}`);
  console.log(`  5. locales             — every aiLabel.* key in ${shippedLocales().join(' + ')}, no [TODO:xx]`);
  console.log(`  6. build prompt        — ${BUILD_PROMPT_NON_NEGOTIABLES.length} literals must be present`);
  console.log(`  7. derived visibility  — ${PUBLICLY_LINKED_CONTAINERS.map(c => c.name).join(', ')} on both providers`);
  console.log(`  8. label views         — ${LABEL_VIEWS.length} views draw AiLabel, ${LABEL_ROUTES.length} routes decide or carry it\n`);
}

if (process.argv.includes('--list')) {
  listProtected();
  process.exit(0);
}

checkOneLlmTransport();
createAiSdkBoundaryCheck({ root, walk, stripped, rel, fail }).check();
checkMcpWriteTools();
connectorChecks.check();
checkOnePublishPath();
checkVocabularyContainment();
checkLocaleParity();
checkBuildPrompt();
checkPubliclyLinkedContainers();
createAiLabelViewsCheck({ root, stripped, fail }).check();

if (failures.length) {
  console.error(`\n✖ ${failures.length} AI-disclosure violation(s):\n`);
  for (const f of failures) console.error(`  ${f}\n`);
  console.error('  Full design: docs/internal/EUAct/10-validators-and-ci.md\n');
  process.exit(1);
}

if (notes.length) {
  console.log('✓ AI disclosure gates pass. Known, listed exceptions:');
  for (const n of notes) console.log(n);
} else {
  console.log('✓ AI disclosure gates pass.');
}
