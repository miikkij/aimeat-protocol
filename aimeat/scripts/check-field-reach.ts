/**
 * @file check-field-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate for a REST door that takes a record field its agent twins do not: a person
 *   with a browser can set the field, and nothing acting on their behalf can.
 *
 *   WHY IT EXISTS. The instrument was built on 2026-09-03 (scripts/inventory/field-reach.ts) for
 *   exactly this axis and put in no gate. On 2026-09-14 Kalle reported that aimeat_company_update
 *   does not declare `organism_id` while PUT /v1/companies/:id accepts it, so the MCP SDK stripped the
 *   key and the call returned ok having done nothing. The same class of defect had been fixed three
 *   times inside one MCP tool before. A printed report is read once by whoever ran it; this fails
 *   the build for the next person who gives a door a field its agent twin does not take.
 *
 *   WHAT IT READS. field-reach.ts says how a door, its twins and what each takes are measured, and
 *   what the measurement still does not claim.
 *
 *   THE RATCHET. security/field-reach-exemptions.json holds today's findings, each with a reason, so
 *   the gate fails on a NEW one and the backlog is countable:
 *   - `rest-only:<field> <METHOD> <path>`: the door reads the field and no twin declares it.
 *   - `no-twin:<METHOD> <path>`: the door reads record fields and no agent tool does its job at all.
 *   - `no-twin-write:<METHOD> <path>`: a POST, PUT, PATCH or DELETE route that reads no record field
 *     (DELETE /v1/agents/:name) and no agent tool does its job. Until 2026-11-12 such a route was
 *     never measured, which is how removing an agent, an agent's task or a skill had a REST route
 *     and no MCP tool with no gate saying so.
 *   - `unread:<field> <surface>:<tool>`: a connector or CLI tool declares the parameter and no
 *     handler of the route it calls reads it (field-reach.ts unreadParams, docs/pitfalls.md §44).
 *     This kind only shrinks: under --strict an entry that is no longer true fails too.
 *   - `unnamed:<file>#<n>` and `unrouted:<file>#<n>`: reads the measurement cannot place (a key
 *     CodeQL cannot name; a request no route registration names). A file gaining one fails too,
 *     because a field read that way is a field this gate cannot see.
 *   A ROUTE CAPABILITY HAS AN AGENT PATH (2026-11-14). Every route of openapi.yaml that a caller with a
 *   session can run is a capability `aimeat_invoke` runs with the agent's own credential through the
 *   same route (src/services/invoke/route-capabilities.ts). A `rest-only`, `no-twin` or `no-twin-write`
 *   finding on such a route is therefore reached and needs no entry. An entry the file keeps for one
 *   stays held: it says why the route itself refuses every agent (requireRole('owner')). A route that
 *   admits an agent holding a word, even one no wildcard carries (an operator word, account:security),
 *   is reached by that agent, so it gets no such entry. A finding on a route the catalogue leaves out (a
 *   non-JSON body, a stream, an outside credential) is measured as before.
 *   An entry is either an ANSWER or the seeding's placeholder, `NOT YET REVIEWED`. Re-seeding
 *   forgives the whole backlog, so it is a decision. It keeps every entry already in the file as
 *   written, writes the placeholder only for a key the file does not hold, and drops entries no
 *   longer measured.
 *
 *   WHAT THE MEASUREMENT CANNOT SEE (moved here from docs/pitfalls.md §90 on 2026-11-21). A door
 *   nobody touched that loses its twin, or becomes a finding, is usually one of these:
 *   - A path the query cannot read pairs with no route. A tool is paired with a route by the REST
 *     path it calls; literal text is kept and a computed part becomes `*`, so `/v1/mcp-servers/${id}/call`
 *     matches `/v1/mcp-servers/:id/call`. A path that is a ternary, or that a helper builds
 *     (`path(server, '/call')`), produces no fact: on 2026-09-16 a ternary cost both MCP attach doors
 *     their twin, and one helper had hidden seven tools on two surfaces. `aimeat_discover` choosing its
 *     path into a variable first, and a read whose path a non-calling helper built, did the same.
 *   - A tool NAME the query cannot read pairs nothing. A dispatch definition that takes its name from
 *     a spread of the catalog entry (`{ ...def('aimeat_ai_policy_set'), handler }`) is a tool with no
 *     name: ten AI-model tools paired nothing until 2026-10-05, and the spread hid two scope pairs
 *     from tool-route-scopes as well.
 *   - A validator two doors share makes them look like twins. A node MCP tool pairs with a route
 *     through a function both call; a lookup (`get`, `list`, `find`, `read`, `require`…) does not
 *     count, a validator does. The operator's policy tool and the attach route both called
 *     normalizeMcpPrice, so the policy tool was read as the attach door's twin. About twenty routes
 *     pair through a validator, some genuinely (validateMemoryWrite), so that rule is not changed lightly.
 *   - A new `*Record` interface can make an untouched route a finding. The field vocabulary is every
 *     property of every interface in src/ whose name ends in `Record`, less a short list and names
 *     under five letters (`recordFields` in inventory/field-reach.ts). CatalogRecord.models made the
 *     calibrator's unrelated `models` body a `no-twin` (edd39e8b3, 2026-09-28); a stored record with
 *     snake_case `agent`, `organism_id`, `workspace_id` made thirty, and camelCase stored fields
 *     removed all thirty (2026-10-11). Rename the field, or exempt the DOOR with its reason.
 *   - A body handed to a service as one object hides every field the service reads: passing
 *     `req.validated` made each one `unrouted`. Read the fields one by one from `req.body` in the
 *     handler (`const b = req.body as z.infer<typeof Body>`) (routes/build-with-you.ts, 2026-11-01).
 *   - Moving a shared implementation moves the boundary: after src/tool-dispatch/ was extracted, both
 *     `surfaceOfFile` and `clientReach` had to follow it, or the cortex and provenance twins were lost.
 *   So: write a tool's REST path as a literal or a template and branch on the whole call; write a
 *   dispatch definition's `name` as a literal beside any spread; put a check every door needs inside
 *   the service they share. An exemption that says "the twin exists and the measurement cannot see
 *   it" is a claim this gate can check: delete it and run the gate (four such on 2026-09-16 were one
 *   helper). Tested and wrong, so nobody need repeat it: removing `?? {}` from `(req.body ?? {}) as T`
 *   changed nothing.
 *
 *   WHEN CODEQL IS NOT HERE. CI measures in its own step before check:fast and fails this gate if it
 *   cannot. On a workstation without the CLI the gate says NOT MEASURED, in those words, and under
 *   --strict it refuses: `pnpm codeql:install` installs the pinned bundle once per machine (or
 *   registers one already on disk), and from then on every worktree measures locally.
 *   A plain `pnpm check:fast` passes --if-installed: without the CLI it says NOT MEASURED in one line
 *   and stays green, because CI measures on main after the push.
 * @structure main(): measure, compare against the exemption file, report, gate under --strict
 * @usage
 *   cd aimeat && pnpm check:field-reach                              # the gate (CI runs it)
 *   cd aimeat && pnpm field-reach:measure                            # build the CodeQL facts for this tree, nothing else
 *   cd aimeat && pnpm exec tsx scripts/check-field-reach.ts          # report only, never fails
 *   cd aimeat && pnpm exec tsx scripts/check-field-reach.ts --seed   # rewrite the exemption file
 * @version-history
 *   v2.5.0 — 2026-12-25 — --if-installed, for the plain check:fast that now runs this check when the
 *     change reaches it.
 *   v2.4.0 — 2026-11-21 — `unread:` joins the ratchet: a tool parameter no handler of its route reads
 *     (docs/pitfalls.md §44). Its entries only shrink; a stale one fails under --strict.
 *   v2.3.2 — 2026-11-21 — The header says what the measurement cannot see, and a new finding's
 *     message points there (moved from docs/pitfalls.md §90).
 *   v2.3.1 — 2026-11-14 — A route that admits an agent on an operator word or account:security is
 *     reached too; only a route that refuses every agent keeps a "ROUTE REFUSES AN AGENT" entry.
 *   v2.3.0 — 2026-11-14 — A finding on a route capability is reached through aimeat_invoke and needs
 *     no entry; an entry kept for one is held, and both counts have a report line.
 *   v2.2.0 — 2026-11-12 — `no-twin-write:` joins the ratchet, with its own report line. --seed keeps
 *     every entry already in the file instead of rewriting all of them to the placeholder, which
 *     would have erased the answered entries; a new key's placeholder carries the day it was seeded.
 *   v2.1.0 — 2026-09-24 — NOT MEASURED refuses under --strict (pnpm gate, CI) instead of passing, and
 *     names `pnpm codeql:install`. The pass was what let a session push over a finding only CI could
 *     see: eight red CI periods from 2026-09-16 to 2026-09-23, all of them field-reach findings.
 *   v2.0.0 — 2026-09-14 — Door by door: what CodeQL says a route reads against what its twin tools
 *     declare, instead of mentions; the blind spots are ratcheted too.
 *   v1.0.0 — 2026-09-14 — Initial (wish-kenttien-tavoitettavuus-portiksi).
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { recordFields, doorReach, unreadParams, type AgentSurface, type Finding, type UnreadParam } from './inventory/field-reach.js';
import { srcProgram, AIMEAT } from './inventory/program.js';
import { loadFacts } from './inventory/field-reach-facts.js';
import { captureServer, captureConnector, captureCliDispatch, type CapturedTool } from './inventory/mcp-capture.js';
import { listRouteCapabilities } from '../src/services/invoke/route-capabilities.js';
import { routeKey } from '../src/services/node-docs/openapi-body-contract.js';

const EXEMPTIONS = join(AIMEAT, 'security', 'field-reach-exemptions.json');
const PLACEHOLDER = 'NOT YET REVIEWED';

interface ExemptionFile { note: string; exempt: Record<string, string> }

function toKeys(tools: Map<string, CapturedTool>): Map<string, string[]> {
    return new Map([...tools].map(([name, t]) => [name, t.inputKeys]));
}

/** One exemption key per blind read, numbered within its file so the count is what is held. */
function blindKeys(kind: 'unnamed' | 'unrouted', byFile: Map<string, string[]>): [string, string][] {
    return [...byFile].flatMap(([file, reads]) => reads.map((where, i): [string, string] => [`${kind}:${file}#${i + 1}`, where]));
}

function describe(f: Finding): string {
    if (f.kind === 'rest-only') {
        return `the door reads ${f.field} (${f.at}; declared on ${f.records!.join(', ')}) and none of its twins declares it: ${f.twins!.join(', ')}`;
    }
    return f.kind === 'no-twin'
        ? `the door reads record fields (${f.fields!.join(', ')}) and no agent tool does the same job`
        : 'the writing route reads no record field and no agent tool does the same job';
}

function describeUnread(u: UnreadParam): string {
    return `the tool declares ${u.field} and no handler of ${u.routes.join(', ')} reads it, so a caller who sets it gets an answer as if it had not`;
}

/** `GET /v1/agents/:name/telemetry` → the key the route capabilities are known by. */
function routeKeyOf(route: string): string {
    const [method, ...path] = route.split(' ');
    return routeKey(method, path.join(' '));
}

/**
 * The routes `aimeat_invoke` reaches as route capabilities: the catalogue's own list
 * (src/services/invoke/route-capabilities.ts), read from openapi.yaml, so this gate and the catalogue agree.
 */
function invokableRouteKeys(): Set<string> {
    return new Set(listRouteCapabilities().map(c => routeKey(c.method, c.path)));
}

function readExemptions(): Record<string, string> {
    return existsSync(EXEMPTIONS)
        ? (JSON.parse(readFileSync(EXEMPTIONS, 'utf-8')) as ExemptionFile).exempt
        : {};
}

function main(): void {
    const strict = process.argv.includes('--strict');
    const seed = process.argv.includes('--seed');
    const measureOnly = process.argv.includes('--measure-only');

    const got = loadFacts({ build: true });
    if (got.facts === null) {
        if (process.env.CI) {
            console.error(`✖ field reach NOT MEASURED in CI: ${got.reason}. CI must measure this; see the field-reach step in ci.yml.`);
            process.exit(1);
        }
        if (process.argv.includes('--if-installed')) {
            console.log(`NOT MEASURED: ${got.reason}; CI measures it on main`);
            return;
        }
        console.log('');
        console.log(`  field reach NOT MEASURED on this machine: ${got.reason}.`);
        console.log('  pnpm codeql:install puts the CodeQL bundle CI uses where this check finds it (once per');
        console.log('  machine), and the next run measures in about two and a half minutes.');
        // A pass here is what CI turned red eight times from 2026-09-16 to 2026-09-23: the gate said
        // green over a finding it never looked for. As a gate it refuses; as a report it only says so.
        if (strict) process.exit(1);
        return;
    }
    const { facts } = got;
    if (facts.reads.length === 0 || facts.routes.length === 0 || facts.tools.length === 0) {
        console.error(`✖ CodeQL answered with ${facts.reads.length} reads, ${facts.routes.length} routes and ${facts.tools.length} tools (${relative(AIMEAT, got.dir)}). That is a broken measurement, not a clean tree.`);
        process.exit(1);
    }
    if (measureOnly) {
        console.log(`  ${got.built ? 'measured' : 'already measured'}: ${facts.reads.length} request reads, ${facts.routes.length} route handlers, ${facts.tools.length} tools → ${relative(AIMEAT, got.dir)}`);
        return;
    }

    const declared: Record<AgentSurface, Map<string, string[]>> = {
        'mcp.node': toKeys(captureServer()),
        'mcp.connector': toKeys(captureConnector()),
        'cli.dispatch': toKeys(captureCliDispatch()),
    };
    // A tool the runtime registers and CodeQL did not find cannot be anybody's twin, which reports
    // more rather than less; a tool CodeQL found that the runtime does not register is a stale
    // measurement. Both are said out loud.
    const found = new Set(facts.tools.map(t => `${t.surface}:${t.name}`));
    const unseen = (Object.keys(declared) as AgentSurface[])
        .flatMap(s => [...declared[s].keys()].map(t => `${s}:${t}`)).filter(t => !found.has(t));

    const m = doorReach(recordFields(srcProgram().files), facts, declared);
    const unread = unreadParams(facts, declared);
    // A route an agent reaches as a route capability through aimeat_invoke has an agent path: the
    // finding needs no entry. One the file still holds stays held, because the route itself refuses
    // an agent (or an agent without a word no wildcard carries), and the entry says so.
    const exemptNow = readExemptions();
    const invokable = invokableRouteKeys();
    const viaInvoke = m.findings.filter(f => invokable.has(routeKeyOf(f.route)));
    const heldViaInvoke = viaInvoke.filter(f => exemptNow[f.key]);
    const reached = new Set(viaInvoke.filter(f => !exemptNow[f.key]).map(f => f.key));
    const current: [string, string][] = [
        ...m.findings.filter(f => !reached.has(f.key)).map((f): [string, string] => [f.key, describe(f)]),
        ...blindKeys('unnamed', m.blind.unnamed).map(([k, w]): [string, string] => [k, `a read CodeQL could not name, so the field it reads is invisible to this gate: ${w}`]),
        ...blindKeys('unrouted', m.blind.unrouted).map(([k, w]): [string, string] => [k, `a read of a request no route registration names, so its door is unknown: ${w}`]),
        ...unread.map((u): [string, string] => [u.key, describeUnread(u)]),
    ];

    if (seed) {
        // An entry already in the file keeps its text, answer or placeholder, and its place; only a
        // key the file does not hold gets the placeholder, dated today, after the kept ones. Entries
        // no longer measured are dropped. The kept entries go first in the file's own order, so a
        // seed's diff shows what it added and dropped and nothing else.
        const before = readExemptions();
        const today = new Date().toISOString().slice(0, 10);
        const measured = new Map(current);
        const exempt: Record<string, string> = {};
        for (const key of Object.keys(before)) if (measured.has(key)) exempt[key] = before[key];
        for (const [key, why] of current) {
            if (!(key in exempt)) exempt[key] = `${PLACEHOLDER}. Seeded ${today}: ${why}.`;
        }
        writeFileSync(EXEMPTIONS, JSON.stringify({
            note: 'REST doors against their agent twins, door by door (scripts/inventory/field-reach.ts). '
                + '`rest-only:<field> <route>`: the route reads the record field and no twin tool declares it. '
                + '`no-twin:<route>`: the route reads record fields and no agent tool does the same job. '
                + '`no-twin-write:<route>`: a POST, PUT, PATCH or DELETE route that reads no record field, '
                + 'and no agent tool does the same job. '
                + '`unread:<field> <surface>:<tool>`: a connector or CLI tool declares the parameter and no '
                + 'handler of the route it calls reads it; this list only shrinks. '
                + '`unnamed:` and `unrouted:` hold, per file, the reads the measurement cannot place. Seeded so '
                + `the gate fails only on a NEW entry. "${PLACEHOLDER}" is a question nobody has answered, `
                + 'not a clearance; an answered entry says why only a person with a browser is meant to reach it. '
                + 'A finding on a route aimeat_invoke reaches as a route capability needs no entry; '
                + '"ROUTE REFUSES AN AGENT" marks one kept because the route itself refuses an agent.',
            exempt,
        } satisfies ExemptionFile, null, 2) + '\n');
        const added = current.filter(([k]) => !before[k]).length;
        console.log(`Seeded ${current.length} entries into ${relative(AIMEAT, EXEMPTIONS)} (${added} new, ${current.length - added} kept as written, ${Object.keys(before).filter(k => !exempt[k]).length} dropped)`);
        return;
    }

    const exempt = readExemptions();
    const fresh = current.filter(([k]) => !exempt[k]);
    const currentKeys = new Set(current.map(([k]) => k));
    const stale = Object.keys(exempt).filter(k => !currentKeys.has(k));
    const count = (prefix: string): number => current.filter(([k]) => k.startsWith(prefix)).length;
    const unreviewed = Object.values(exempt).filter(v => v.startsWith(PLACEHOLDER)).length;

    console.log('');
    console.log('  A field a REST door takes, its agent twin takes too');
    console.log('  ' + '─'.repeat(62));
    console.log(`  REST doors taking record fields         ${String(m.doors.length).padStart(4)}   (${got.built ? 'measured now' : 'CodeQL facts cached for this tree'})`);
    console.log(`  of those, with an agent twin            ${String(m.doors.filter(d => d.twins.length).length).padStart(4)}`);
    console.log(`  fields a door takes and no twin does    ${String(count('rest-only:')).padStart(4)}`);
    console.log(`  doors with no agent twin                ${String(count('no-twin:')).padStart(4)}`);
    console.log(`  writing routes with no agent tool       ${String(count('no-twin-write:')).padStart(4)}   (of ${m.writes.length} that read no record field)`);
    console.log(`  reached through aimeat_invoke           ${String(reached.size).padStart(4)}   (a route capability; no entry needed)`);
    console.log(`  of those routes, still held by an entry ${String(heldViaInvoke.length).padStart(4)}   (an answer, e.g. "ROUTE REFUSES AN AGENT")`);
    console.log(`  tool parameters no route reads          ${String(count('unread:')).padStart(4)}   (connector and CLI tools)`);
    console.log(`  reads CodeQL could not name             ${String(count('unnamed:')).padStart(4)}`);
    console.log(`  reads on no known route                 ${String(count('unrouted:')).padStart(4)}`);
    console.log(`  exempt, not yet reviewed                ${String(unreviewed).padStart(4)}`);
    console.log(`  NEW, not exempt                         ${String(fresh.length).padStart(4)}`);
    if (stale.length) console.log(`  exemptions no longer true               ${String(stale.length).padStart(4)}   (remove them from the file)`);
    if (unseen.length) console.log(`  tools the runtime has, CodeQL did not   ${String(unseen.length).padStart(4)}   (they twin with nothing: ${unseen.slice(0, 5).join(', ')}${unseen.length > 5 ? ', …' : ''})`);
    console.log('');

    if (fresh.length) {
        for (const [key, why] of fresh) console.log(`    ${key}\n      ${why}`);
        console.log('');
        console.log('  A field a door takes and its agent twin does not is dropped in silence when an agent');
        console.log('  passes it: the call answers ok and the field is gone. Declare it on the twin and forward');
        console.log('  it; give a door or a writing route without a twin its tool; or add an entry to');
        console.log(`  ${relative(AIMEAT, EXEMPTIONS)} saying why only a person may reach it.`);
        console.log('  An `unread:` finding is the other direction: a tool declares a parameter and the route');
        console.log('  it calls never reads it, so the call answers as if the parameter had not been sent');
        console.log('  (limit=1 and no limit gave the same answer on aimeat_memory_list). Make the route read it');
        console.log('  under the name the tool sends, take the parameter off the tool, or answer the entry with');
        console.log('  what the tool does with it itself.');
        console.log('');
        console.log('  A finding on a door nobody touched usually means the measurement lost sight of something');
        console.log('  (this file\'s header, WHAT THE MEASUREMENT CANNOT SEE): a new *Record type whose field name');
        console.log('  a request body also uses, a tool path built by a ternary or a helper, a tool name taken from');
        console.log('  a spread, or a body handed to a service as one object. Check your change for those first.');
        console.log('');
    }
    if (stale.length) {
        console.log('  No longer true, so these entries can go:');
        for (const k of stale.slice(0, 40)) console.log(`    ${k}`);
        if (stale.length > 40) console.log(`    … and ${stale.length - 40} more`);
        console.log('');
    }

    // The unread-parameter list only shrinks: an entry whose parameter is now read, or whose tool is
    // gone, is taken out in the same change, so the file cannot hold room for the next one.
    const staleUnread = stale.filter(k => k.startsWith('unread:'));
    if (strict && (fresh.length || staleUnread.length)) {
        if (fresh.length) console.error(`✖ ${fresh.length} new field-reach finding(s).`);
        if (staleUnread.length) console.error(`✖ ${staleUnread.length} unread-parameter entr${staleUnread.length === 1 ? 'y is' : 'ies are'} no longer true: remove ${staleUnread.length === 1 ? 'it' : 'them'} from ${relative(AIMEAT, EXEMPTIONS)} (${staleUnread.slice(0, 3).join(', ')}${staleUnread.length > 3 ? ', …' : ''}).`);
        process.exit(1);
    }
    console.log(fresh.length
        ? '  (report only — pass --strict to gate)'
        : '  ✓ no door newly takes a field its agent twin does not');
}

main();
