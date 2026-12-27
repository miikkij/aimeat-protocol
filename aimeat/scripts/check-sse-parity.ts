/**
 * @file scripts/check-sse-parity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An MCP tool file that writes must say so on the change bus.
 *
 *   WHY. Every live view in this node subscribes to SSE change domains, and every REST route that
 *   writes emits the domain its view listens on. The tool surface mostly did not: on 2026-08-11,
 *   21 of the 31 tool files that write emitted nothing at all. The write landed, so nothing looked
 *   broken — and the person watching the screen saw the old state until they reloaded, which reads
 *   as "the agent did nothing" rather than "the page is stale". It is the quietest class of drift
 *   there is, which is exactly why it needs a machine to notice it.
 *
 *   WHAT IT ASSERTS. A file under src/mcp/ that calls a write-shaped storage method must either
 *   emit a change domain itself, or delegate to something that does — a shared service, or a route
 *   function it calls. Both count: the point is that the write announces itself, not where the line
 *   sits.
 *
 *   WHAT IT DOES NOT ASSERT. Which domain. A tool writing an app record could plausibly emit 'apps'
 *   or 'owners', and a check that guessed would be noise. Whether the domain is the RIGHT one is
 *   what test/e2e-mcp-sse-parity.ts measures, against a real open stream.
 *
 *   FALSE POSITIVES, and the shape of the exemption. Three kinds of file genuinely write and
 *   genuinely must not emit: the OAuth server (a token is protocol, not a view), the session and
 *   transport layer (it touches a chat instance on every request, and emitting there would be a
 *   firehose), and a tool whose REST twin emits nothing either — capabilities is the standing
 *   example. Each exemption below carries its reason, because "this one is fine" without a reason
 *   is how the list grows until it means nothing.
 * @structure EXEMPT (with reasons) · DELEGATES (files whose emit happens downstream) · main()
 * @usage pnpm check:sse-parity  ·  --strict fails the build
 * @version-history
 *   v1.2.3 — 2026-12-15 — EXEMPT names src/mcp/oauth-register.ts with oauth.ts's reason: the client
 *     registration endpoint moved there (max-file-lines).
 *   v1.2.2 — 2026-12-13 — EXEMPT names src/mcp/oauth-token-revoke.ts with oauth.ts's reason: the
 *     revocation endpoint moved there unchanged (max-file-lines).
 *   v1.2.1 — 2026-09-29 — DELEGATES names src/mcp/classification.ts (TARGET-082): the label and
 *     policy services emit 'classification'.
 *   v1.2.0 — 2026-08-29 — One hop of delegation is READ from the imports: a tool file that imports a
 *     services/ or routes/ module which itself calls emitChange() counts as announcing, and the
 *     summary names the pair. DELEGATES stays for deeper chains. This is what "one capability, one
 *     implementation" produces on every new tool file, and each one used to trip the gate first.
 *   v1.1.0 — 2026-08-11 — The rule reads the tool ANNOTATIONS as well as storage calls. The first
 *     version looked only for storage.*, and four files walked past it — companies, skills,
 *     workflows and the email invitations all write through a service, and each was silently
 *     missing its emit. Found by an adversarial pass over this very check.
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit, the side-effect sweep).
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MCP = join(ROOT, 'src/mcp');
const ANNOTATIONS = join(ROOT, 'src/mcp/annotations.ts');

/** Storage methods that change something. Everything else is a read, and a read announces nothing. */
const WRITEISH = /\bstorage\.(?:create|set|update|delete|add|remove|insert|upsert|write|debit|credit|transfer|enqueue|revoke|grant|mint|save|publish|archive|deactivate|activate|link|unlink)[A-Za-z]*\s*\(/;

/**
 * Every tool that declares itself as changing something (`readOnlyHint: false` in annotations.ts).
 *
 * The first version of this check looked only for `storage.*` calls, and four files walked straight
 * past it — companies, skills, workflows and the email invitations all write through a SERVICE, so
 * the regex above never saw them and each was silently missing its emit. A tool's own annotation is
 * the honest signal: it is what the tool tells its client about itself, and a mutating tool that
 * lies there has a bigger problem than a missing event.
 */
function mutatingTools(): Set<string> {
    const src = readFileSync(ANNOTATIONS, 'utf-8');
    const out = new Set<string>();
    for (const m of src.matchAll(/(\w+):\s*\{[^}]*readOnlyHint:\s*false/g)) out.add(m[1]);
    return out;
}

/** Files that write and must NOT emit, each with the reason it is not a gap. */
const EXEMPT: Record<string, string> = {
    'src/mcp/oauth.ts':
        'The OAuth server. A client registration, an approval and a refresh token are protocol state, '
        + 'not something a view renders, and no REST route emits for them either.',
    'src/mcp/oauth-token-revoke.ts':
        'The OAuth server\'s token revocation (RFC 7009), moved unchanged out of src/mcp/oauth.ts: a '
        + 'revoked token or refresh token is protocol state, not something a view renders, and no REST '
        + 'route emits for them either.',
    'src/mcp/oauth-register.ts':
        'The OAuth server\'s Dynamic Client Registration (RFC 7591, POST /v1/mcp/register), moved out of '
        + 'src/mcp/oauth.ts: a registered client is protocol state, not something a view renders, and no '
        + 'REST route emits for it either.',
    'src/mcp/index.ts':
        'The session and transport layer. It touches the chat instance on EVERY request to keep '
        + 'lastSeen current, so emitting here would be a frame per tool call rather than a change '
        + 'anyone asked about. The chat-instance tools emit for the acts a person cares about.',
    'src/mcp/apps-draft-edit.ts':
        'Every one of the four tools writes the DRAFT slot and nothing else, through stageAppDraft(). '
        + 'That write is silent on both doors: PUT /v1/apps/:owner/:filename/draft emits nothing '
        + 'either, because a draft is on no live surface — it is one owner\'s staging copy, and the '
        + '\'apps\' frame belongs to the promotion (publishAppDraft) where the catalogue actually '
        + 'changes. Emitting per chunk would also mean a frame per append while a 400 kB app is being '
        + 'built. Silence here is parity with the REST twin, not a gap.',
    'src/mcp/ai-jobs.ts':
        'The four job tools call the same service functions POST /v1/ai/jobs and its siblings call, '
        + 'and that route emits nothing either. There is no SSE-backed surface showing a job: the '
        + 'design deliberately ships no profile tab, so `GET /v1/ai/jobs` and the handle a start '
        + 'returns are the whole of how anyone watches one. Silence here is parity with the REST twin, and '
        + 'the day a tab exists this entry is what has to be revisited.',
    'src/mcp/ai-image.ts':
        'The generated image is written to the caller\'s own storage, and POST /v1/ai/image emits '
        + 'nothing either. Storage has no SSE domain: a file appears in the owner\'s own list when '
        + 'that list is next read, and nothing on screen is showing a stale version of it meanwhile. '
        + 'Silence is parity with the REST twin.',
    'src/mcp/capabilities.ts':
        'routes/capabilities.ts emits nothing either — a published capability is read through the '
        + 'catalogue, which is not SSE-backed. Silence here is parity, not a gap.',
    'src/mcp/agent-onboarding.ts':
        'Emits agent-onboarding on its own; listed because the storage write sits in a helper the '
        + 'regex below does not associate with the emit.',
    'src/mcp/exchange.ts':
        'The EXCHANGE surface has no SSE domain at all — routes/exchange.ts and exchange-market.ts '
        + 'emit nothing either, and the market is read through the catalogue rather than a live view. '
        + 'Silence is parity. If the exchange ever gets a live surface, both doors need the domain.',
    'src/mcp/exchange-run.ts':
        'Same as exchange.ts: no SSE domain exists for the running half either.',
    'src/mcp/app-template-proposals.ts':
        'There is no REST route for template proposals — it is an MCP-only capability, so there is '
        + 'no twin to be out of step with. Emitting here would be a new behaviour, not a repair.',
};

/**
 * Files whose write announces itself DOWNSTREAM: they call a service or a route function that emits.
 * One hop is read from the imports (emittingImport, below): a tool file importing a services/ or
 * routes/ module that emits needs no entry here. Anything deeper is named rather than inferred,
 * because "somewhere below this there is an emit" is exactly the kind of claim that rots — each
 * entry says which function carries it.
 */
const DELEGATES: Record<string, string> = {
    'src/mcp/refinery.ts': 'services/refinery/runs.ts, which runs pipeline.ts: every row a batch files '
        + 'goes through appendRows (workspace-rows/row-service.ts emits organisms) and every record it '
        + 'writes through writeMemoryRecord (memory-write.ts emits memory), two hops below the tool.',
    'src/mcp/agent-v2-tasks.ts': 'services/agent/v2-tasks-ops.ts, and for the same reason as '
        + 'the v2 messaging tools beside it: a v2 task is addressed to a PRINCIPAL rather than to '
        + 'a view. Whoever needs to know is told on the tunnel socket it is holding (emitDelivery, '
        + 'kinds v2.task.assigned and v2.task.updated) and polls the task back with the same call '
        + 'either way. No browser surface lists these — the profile Tasks tab reads AgentTask, '
        + 'which is a different store and is untouched — so an emitChange here would wake every '
        + 'open page for something none of them shows. Verified by reading notify() out of '
        + 'agent-v2-tasks-ops.ts. When a view for them is built, this entry becomes an emit.',
    'src/mcp/agent-v2-messaging.ts': 'services/agent/v2-messaging-ops.ts, then '
        + 'services/agent-messages/v2-messaging.ts, and the announcement it makes is deliberately NOT a '
        + 'change domain. A v2 turn is addressed to a PRINCIPAL, not to a view: the recipient is '
        + 'told on the tunnel socket it is holding (emitDelivery, kind v2.message) or by a POST to '
        + 'the delivery target it registered, and it reads the turn back with the same call either '
        + 'way. No browser surface lists these, so an emitChange here would wake every open page on '
        + 'the account for something none of them shows. Verified by reading the two notification '
        + 'paths out of sendAgentV2Message. When a view for them is built, this entry becomes an '
        + 'emit rather than a note.',
    'src/mcp/invoke.ts': 'services/node/invoke.ts, which does not write anything itself: it '
        + 'dispatches over loopback to the node\'s OWN route for the named capability, carrying the '
        + 'caller\'s bearer, so the write happens in that route and whatever it emits is emitted '
        + 'there, unchanged. Naming one domain here would be wrong in every case but one \u2014 the '
        + 'capability being run decides which view goes stale, and it is a different capability '
        + 'every call. Verified by reading the dispatch: the only fetch in node-invoke.ts targets '
        + '127.0.0.1 and the real Express stack.',
    'src/mcp/agent-crew.ts': "services/crews/ops.ts → services/crews/def-store.ts, which emits 'agents' "
        + 'after a publish (publishCrewDef, the same call the Crew tab\'s route makes) and writes the '
        + 'draft and every version copy through services/memory/write.ts, whose afterMemoryWrite fires '
        + 'the memory events the profile listens on. The trial runs never touch storage and have '
        + 'nothing to announce. Verified by reading the domain out of publishCrewDef.',
    // Step 8 (2026-08-11) moved each of these writes into the service its REST twin already called,
    // and the emit went with the write. Each was verified by reading the domain out of the service
    // rather than trusting the delegation: a tool that hands its write to a silent service is the
    // same defect as a tool that never emitted, and it hides better.
    'src/mcp/surface-layout.ts': "services/surface-layout/service.ts, which emits 'site' on every state "
        + 'change it makes: storing a layout, reverting one, restoring a version and writing a passage. '
        + 'The HTTP routes used to emit for themselves and the tool did not, which is what this gate '
        + 'found; the emit moved to the one place both doors go through.',
    'src/mcp/connections.ts': "services/outbound/outbound-service.ts, which emits 'outbound' after "
        + 'the send — to the BOOK the message belongs to, and to the caller as well when those '
        + 'differ, so neither the company\'s log view nor the person\'s own screen goes stale. That '
        + 'is the only write these tools make: starting an authorization creates a pending nonce '
        + 'that becomes a connection at the CALLBACK, which is a browser round the person is '
        + 'already watching, and the reads make none. Verified by reading the domain out of the '
        + 'service rather than trusting the delegation.',
    'src/mcp/workspace-rows.ts': "services/workspace-rows/row-service.ts, which emits 'organisms' "
        + 'after each of the three writes it owns — appendRows, deleteRow and deleteRowsBefore. Same '
        + 'service, same emit, as the REST routes in routes/organisms/workspace-rows.ts, which is the '
        + 'point: the tool holds no write of its own to be silent about. Verified by reading the '
        + 'domain out of the service rather than trusting the delegation.',
    'src/mcp/agent-capabilities.ts': "services/agent/profile-write.ts, which emits 'agent-capabilities'",
    'src/mcp/agent-management.ts': "services/agent/profile-write.ts, which emits 'agents'",
    'src/mcp/appdev-pitfalls.ts': "services/memory/write.ts and services/appdev/kb.ts, both emitting 'memory'",
    'src/mcp/appdev-proofs.ts': "services/component/contribution-proofs.ts, which writes through "
        + "services/memory/write.ts and emits 'memory' there. No REST twin exists for this one: the "
        + 'proof is attached from the appdev tool surface only.',
    'src/mcp/apps.ts': "services/app/publish.ts and services/app/lifecycle.ts, both emitting 'apps'",
    'src/mcp/seo.ts': "services/app/seo.ts, whose applyOwnerSeoUpdate() emits 'apps' right after "
        + 'the write. The catalogue card carries the search-visibility state, so the views watching '
        + "that domain are the ones that change, and they change for everyone who can see the app "
        + 'rather than only for the caller. The REST twin (PATCH /v1/apps/:filename) reaches the '
        + 'same function, so the two doors emit the same domain by construction rather than by '
        + 'agreement.',
    'src/mcp/boards.ts': "services/boards/write.ts and services/boards/post.ts, both emitting 'boards'",
    'src/mcp/chat-instances.ts': "services/chat/instance-write.ts, which emits 'chat'",
    'src/mcp/compliance.ts': "services/compliance-record/register.ts, whose one write helper emits "
        + "'compliance' — so the HTTP route, this tool surface and the scheduled monthly job all "
        + 'emit the same domain from the same line, and none of them can be the door that forgets.',
    'src/mcp/commerce.ts': "services/memory/write.ts ('memory') and services/agent/offers-write.ts ('agents')",
    'src/mcp/operator-config.ts': "services/memory/write.ts ('memory') and services/agent/profile-write.ts ('agents')",
    'src/mcp/packages.ts': "services/packages/install/package-install.ts, which emits 'instances' where it creates "
        + 'the instance record — the same line POST /v1/packages/:groupId/install reaches, since '
        + 'that route is a door onto the same function. Verified by reading the emit out of the '
        + 'service rather than trusting the delegation.',
    'src/mcp/cortex.ts': "services/cortex/lifecycle.ts, which emits 'cortex'",
    'src/mcp/extensions.ts': "services/extension/lifecycle.ts, which emits 'extensions'",
    'src/mcp/knowledge.ts': "services/knowledge/package-entry.ts, which emits 'knowledge'",
    'src/mcp/organisms-name-invites.ts': "services/invitations.ts, which emits 'organisms' and 'notifications'",
    'src/mcp/sharing-groups.ts': "services/sharing-groups/sharing-group-members.ts, which emits 'groups'",

    'src/mcp/workspace-create.ts': 'writeRecord() from mcp/workspaces.ts, which emits organisms',
    'src/mcp/apps-fork.ts': 'emits apps itself',
    'src/mcp/consent.ts': "services/consent/write.ts, which emits 'consent'",
    'src/mcp/contacts.ts': "services/contact/contacts.ts, which emits 'messages'",
    'src/mcp/dm-messages.ts': "services/message/send.ts, which emits 'messages'",
    'src/mcp/feedback.ts': "services/feedback.ts, which emits 'feedback'",
    'src/mcp/flags.ts': "services/moderation/flags.ts, which emits 'flags'",
    'src/mcp/agent-messages.ts': "services/agent/message-send.ts, which emits 'agent-messages' scoped to the owner",
    'src/mcp/agent-tasks.ts': "services/task/task-write.ts (create, event, plan and todo) and "
        + "services/task/task-fanout.ts (completion and failure), both emitting 'agent-tasks' scoped to the owner",
    'src/mcp/agent-telemetry.ts': "services/activity/telemetry-buffer.ts ('agents') and usage-metering.ts ('agent-usage')",
    'src/mcp/core.ts': "services/work/lifecycle.ts ('work' on accept and deliver), routes/work.ts "
        + "createWorkItem ('work'), services/memory/write.ts ('memory') and services/boards/post.ts ('boards')",
    'src/mcp/core-admin.ts': "services/morsel/morsel.ts mintMorsels, which emits 'config' and 'wallet'",
    'src/mcp/core-storage.ts': "services/stored-files/write.ts, which emits 'files' and 'memory'",
    'src/mcp/classification.ts': "services/classification/labels.ts, whose setLabel and reviewLabel "
        + "emit 'classification' on every label row they store, and services/classification/policy-admin.ts, "
        + "whose writePolicy and reviewPolicy emit 'classification' on every stored change to a level. "
        + 'The scan action (services/classification-run/scan.ts) judges a few keys at once through '
        + 'classifier.ts, which labels through setLabel, and queues the rest for the hourly job, which '
        + 'labels the same way: the emit comes from the same line two hops below the tool. The REST routes '
        + '(routes/classification.ts), the connector and the CLI dispatch reach the same functions.',
};

function walk(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (entry.endsWith('.ts')) out.push(full);
    }
    return out;
}

/** Drop comments so a docblock naming emitChange does not read as a call. */
function stripComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/**
 * The first module this file imports from services/ or routes/ that itself calls emitChange(), as a
 * repo-relative path — or null. One hop only, on purpose: a chain the eye cannot follow from the
 * import line is exactly what DELEGATES exists to write down.
 */
function emittingImport(file: string, strippedSource: string): string | null {
    const imports = [...strippedSource.matchAll(/from\s+['"](\.[^'"]+\.js)['"]/g)].map(m => m[1]);
    for (const spec of imports) {
        if (!/\/(services|routes)\//.test(spec)) continue;
        const target = resolve(dirname(file), spec.replace(/\.js$/, '.ts'));
        if (!existsSync(target)) continue;
        const targetSource = stripComments(readFileSync(target, 'utf-8'));
        if (/emitChange\(/.test(targetSource)) return relative(ROOT, target).replace(/\\/g, '/');
    }
    return null;
}

function main(): void {
    const strict = process.argv.includes('--strict');
    const mutating = mutatingTools();
    const silent: string[] = [];
    const derived: string[] = [];
    let writers = 0;
    let emitters = 0;

    for (const file of walk(MCP)) {
        const rel = relative(ROOT, file).replace(/\\/g, '/');
        const source = stripComments(readFileSync(file, 'utf-8'));
        // A file counts as writing if it touches storage directly OR REGISTERS a tool that declares
        // itself mutating. The second half is what catches a file writing through a service.
        //
        // src/tool-catalog/ is excluded from that half: those files are the metadata tables — tool
        // descriptions, scope requirements, surface membership — so they NAME every tool without
        // being any tool's surface. Including them would make the check noise on its first run,
        // which is how a gate stops being read.
        const isCatalog = rel.startsWith('src/tool-catalog/');
        const registersMutating = !isCatalog && [...mutating].some(t => source.includes(`mcp.tool(
        '${t}'`)
            || source.includes(`mcp.tool('${t}'`) || source.includes(`'${t}',
`) && source.includes('mcp.tool'));
        if (!WRITEISH.test(source) && !registersMutating) continue;
        writers++;
        if (rel in EXEMPT) continue;
        if (/emitChange\(/.test(source)) { emitters++; continue; }
        if (rel in DELEGATES) { emitters++; continue; }
        // One level of delegation, READ rather than declared: "one capability, one implementation"
        // puts the emit in the service both doors call, so a tool file that follows the rule has no
        // emitChange of its own. Every such file used to need a hand-written DELEGATES entry, and
        // every new one tripped the gate first (app-marks.ts, 2026-08-29). A module this file
        // imports from services/ or routes/ that itself emits is the announcement; the table stays
        // for chains deeper than one hop, with the reason written down.
        const via = emittingImport(file, source);
        if (via) { emitters++; derived.push(`${rel} → ${via}`); continue; }
        silent.push(rel);
    }

    console.log('');
    console.log('  An agent writes, and the open page hears about it (SSE parity)');
    console.log('  ' + '─'.repeat(62));
    console.log(`  tool-surface files that write            ${String(writers).padStart(4)}`);
    console.log(`  of those, exempt with a reason           ${String(Object.keys(EXEMPT).length).padStart(4)}`);
    console.log(`  announcing the change                    ${String(emitters).padStart(4)}`);
    console.log(`    of which through an imported emitter   ${String(derived.length).padStart(4)}`);
    for (const d of derived) console.log(`      ${d}`);
    console.log(`  SILENT                                   ${String(silent.length).padStart(4)}`);
    console.log('');

    if (silent.length) {
        for (const s of silent) console.error(`  ✖ ${s} changes something and emits no change domain`);
        console.error('');
        console.error('  Emit the domain the view for this capability listens on, right after the write —');
        console.error('  the same one its REST twin emits. If it genuinely should not, add it to EXEMPT in');
        console.error('  this file WITH THE REASON, or to DELEGATES naming the function that emits for it.');
        console.error('  Which domain is right is measured by test/e2e-mcp-sse-parity.ts against a real stream.');
        if (strict) process.exit(1);
        return;
    }

    console.log('  ✓ every writing tool surface announces its change');
}

main();
