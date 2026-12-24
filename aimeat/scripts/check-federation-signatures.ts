/**
 * @file scripts/check-federation-signatures.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every federation door that WRITES is either authorized by the node's own owner or by
 *   a peer's Ed25519 signature. Neither is not an option, and until this script nothing read the
 *   place where that is decided.
 *
 *   WHY THIS ONE IS NOT COVERED ELSEWHERE. `check:route-scopes` skips `/v1/federation/*` on purpose:
 *   there is no auth middleware there by design, because a scope word is meaningless for a peer node
 *   and asking those routes for one would fill the exemption file with noise. That decision is right
 *   and it leaves the largest unauthenticated WRITE surface on the node with no gate at all —
 *   thirty-odd doors that any host on the internet can POST to. The protection is a call to
 *   `verify(peer.publicKey, payload, signature)` inside the handler, one line among hundreds, and
 *   deleting it looks like a refactor.
 *
 *   THE TWO SHAPES, and the reason this is a gate rather than a count. A federation route is either
 *   INBOUND from a peer, where the peer's signature is the whole credential, or OWNER-INITIATED
 *   ("link my node to that one"), where the owner's session is. Both are legitimate. What must not
 *   exist is a third shape: a write door with no gate on the chain and no signature check in the
 *   body. A per-file count cannot see the difference — one file here holds eight write doors and two
 *   verify calls and is entirely correct — so the unit is the door.
 * @structure
 *   - VERIFIERS: the functions that count as proving a peer signed this
 *   - collectFederationWrites(): every non-GET door in the given files, with its guards and whether
 *     its handler verifies, directly or through a function of its own file (localFunctions,
 *     callsVerifier)
 *   - isFederationDoor() / federationDoors(): the population, by PATH (/v1/federation*) over every
 *     route file, plus every door of a src/routes/federation* file
 *   - ALLOWED: the doors that have neither, each with the sentence that makes it safe
 *   - main(): report; --strict exits 1 on a door that is in none of those three states
 * @usage
 *   cd aimeat && pnpm check:federation-signatures            # report
 *   cd aimeat && pnpm check:federation-signatures --strict   # the hook/CI gate
 * @version-history
 *   2026-12-25 — 'shared-folders' is a signature strategy: folderRequestRefusal calls checkNodeRequest with the key
 *     pinned for the other end of a home computer's link.
 *   2026-12-24 — 'home-account' is a signature strategy: accountAskRefusal calls checkNodeRequest with the key
 *     pinned for the home computer that asks, with no option to skip it.
 *   2026-12-16 — 'publication-holder' and 'publication-notice' are signature strategies (federation phase E).
 *   2026-12-15 — 'network-relay' is a signature strategy (federation phase 5.1: the hub hands a member an envelope).
 *   2026-12-14 — 'person-move', 'network-agreement' and 'network-handover' are signature strategies (federation
 *     phase 4: the home move, network agreements and merging); each verifies with checkNodeRequest before
 *     the handler, with no option to skip it.
 *   2026-12-14 — 'member-act' and 'membership-notice' are signature strategies (checkNodeRequest against
 *     the pinned key of the active peer, before the handler); POST /v1/federation/forward is listed: a
 *     person's own call going out, refused per tool and per node in the handler (federation phase 3).
 *   2026-12-13 — 'account-notice' is a signature strategy: it calls checkNodeRequest with the pinned
 *     key of the active peer the request names, and refuses a peer that speaks for another node's
 *     person (services/federation/member-account/notice.ts accountNoticeRefusal), with no option to
 *     skip it. POST /v1/federation/account-notice, which declares it, is peer-signed.
 *   2026-12-13 — 'network-member' and 'network-connect' are signature strategies: each calls
 *     checkNodeRequest with the key the hub admitted (services/federation/network/hub-requests.ts) or
 *     the key the hub-signed credential names (services/federation/network/member.ts), with no option
 *     to skip it. The network routes that declare them are peer-signed.
 *   2026-11-05 — A door whose chain declares acceptCredential('federation-peer' | 'package-seller' |
 *     'package-claimant') is peer-signed: those strategies verify the signature in the auth layer
 *     (src/auth/credential-strategies-node.ts; codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *   2026-10-16 — The population is every write door whose path starts /v1/federation, in any route
 *     file, plus the src/routes/federation* files as before; the signed-node-request verifiers count,
 *     also when a handler reaches them through a function of its own file. The four package
 *     repository doors in routes/package-sales.ts were read by no gate (QA audit S10-02).
 *   v1.1.0 — 2026-09-17 — POST /v1/federation/route listed: a multi-hop hop authenticates with the
 *     relay claim the global relay gate verified, which a chain-reading script cannot see.
 *   v1.0.0 — 2026-09-04 — Initial. The door inventory counted 300 REST doors reachable with no
 *     credential and 55 of those writing; 18 were federation, which is the one group no gate was
 *     watching.
 */
import ts from 'typescript';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATES } from './check-route-scopes.js';
import { callsInside } from './inventory/entries.js';
import { srcProgram } from './inventory/program.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const AIMEAT = resolve(HERE, '..');

/**
 * What counts as proof that a peer signed this request. One name, deliberately: `verify` from
 * `src/auth/keypair.ts` is the only Ed25519 verification in the federation routes today (17 call
 * sites), and a second way of doing the same thing is the drift this gate exists to notice. Adding a
 * name here is a decision, not a formality.
 */
const VERIFIERS = [
    'verify', 'verifyDetached', 'verifyPeerSignature',
    // The signed node request (services/signed-node-request.ts) and the two verifiers built on it,
    // each of which calls verify() itself: the package repository doors in routes/package-sales.ts
    // and routes/package-entitlements.ts sign this way (QA audit S10-02).
    'checkNodeRequest', 'verifySaleRequest', 'verifyRequestWithKey', 'verifyPackageNode',
];

/**
 * The credential strategies that verify another node's signature in the auth layer
 * (src/auth/credential-strategies-node.ts). A door that declares one with
 * `acceptCredential('<kind>', …)` on its chain is peer-signed as surely as a handler that calls
 * verify(): the strategy verifies unconditionally, before the handler runs (codebase analysis
 * 2026-11-03, decision 2 of 2026-11-05). Adding a kind here is a decision, as adding a verifier is.
 */
const SIGNATURE_STRATEGIES = [
    'federation-peer', 'package-seller', 'package-claimant',
    // A network member's request to its hub, and another member's connect request: both verify with
    // checkNodeRequest before the handler runs (credential-strategies-node.ts networkMember, networkConnect).
    'network-member', 'network-connect',
    // A person's home telling this node their account was erased, closed or opened: accountNoticeRefusal
    // verifies it with checkNodeRequest against the pinned key of the peer that sent it, before the
    // handler runs (credential-strategies-node.ts accountNotice; services/federation/member-account/notice.ts).
    'account-notice',
    // A person's home forwarding one tool call of theirs, and a node telling a person's home which
    // organisms their member account is in: memberActRefusal and membershipNoticeRefusal verify each
    // with checkNodeRequest against the pinned key of the active peer that sent it, before the handler
    // runs (credential-strategies-node.ts memberAct, membershipNotice; services/federation/member-act/).
    'member-act', 'membership-notice',
    // A home asking for the receipt of a call it forwarded: receiptQueryRefusal verifies it the same way
    // (credential-strategies-node.ts memberActReceipt; services/federation/member-act/act.ts).
    'member-act-receipt',
    // A person's home move between two nodes: personMoveRefusal verifies every move message with
    // checkNodeRequest against the pinned key of the active peer that sent it, before the handler runs
    // (credential-strategies-node.ts personMove; services/identity/move-wire.ts).
    'person-move',
    // Two networks' hubs about an agreement, and a member of a handed-over network joining: agreementMessageRefusal
    // verifies with checkNodeRequest against the proposing hub's node card or the partner key the agreement
    // holds, and handoverJoinRefusal against the key the hub-signed credential names, before the handler
    // runs (credential-strategies-node.ts networkAgreement, networkHandover; services/federation/network/).
    'network-agreement', 'network-handover',
    // A hub handing a member an envelope from another member: relayRequestRefusal verifies with checkNodeRequest
    // against the hub key the member pinned when it joined, before the handler; the envelope is then signed
    // by its sender and checked by itself (credential-strategies-node.ts networkRelay; services/federation/network/relay-receive.ts).
    'network-relay',
    // A member of a shared network asking for an attachment's download: memberGrantRefusal verifies the hub-signed
    // credential with the pinned hub key and the request with checkNodeRequest against the key it names, before
    // the handler (credential-strategies-node.ts networkMemberGrant; services/federation/network/relay-attachments.ts).
    'network-member-grant',
    // A publication's holder: holderGate verifies the chain from this node's own signature down and the request
    // with checkNodeRequest against the key the last link names, before the handler (credential-strategies-node.ts
    // publicationHolder; services/federation/publications/holder-ops.ts). A publisher's notice: noticeRefusal
    // verifies it with the keys read from the publisher's card (services/federation/publications/follower.ts).
    'publication-holder', 'publication-notice',
    // A home computer asking how the permission of one of its accounts stands, or ending it: accountAskRefusal
    // verifies it with checkNodeRequest against the key pinned for that computer, and refuses an account of
    // another node, before the handler (credential-strategies-node.ts homeAccount; services/home-link/account-access.ts).
    'home-account',
    // The two ends of a home computer's link about its shared folders, the same check over the asked address
    // (credential-strategies-node.ts sharedFolders; services/folder-share/wire.ts).
    'shared-folders',
];

/** Whether a route call declares one of SIGNATURE_STRATEGIES on its chain. */
function declaresSignatureStrategy(call: ts.CallExpression): boolean {
    return call.arguments.slice(1, -1).some(arg => ts.isCallExpression(arg) && ts.isIdentifier(arg.expression)
        && arg.expression.text === 'acceptCredential' && !!arg.arguments[0] && ts.isStringLiteral(arg.arguments[0])
        && SIGNATURE_STRATEGIES.includes(arg.arguments[0].text));
}

/** How many calls deep a handler is followed into functions of its own file (sellerAct → verifySaleRequest). */
const LOCAL_CALL_DEPTH = 3;

/** A door with neither an owner gate nor a signature check, and the sentence that makes it safe. */
const ALLOWED: Record<string, string> = {
    'src/routes/federation-sync/routing.ts:POST:/v1/federation/route':
        'Both credentials, one per caller, and this script can read neither. A person starting a route '
        + 'meets requireAuth then requireOwnerPrincipal inside requireOwnerPrincipalOrVerifiedRelay. A '
        + 'peer forwarding a hop is admitted only on req.relay, which middleware/relay-gate.ts sets '
        + 'after verifyRelayClaim checked an Ed25519 signature with the key pinned for that active, '
        + 'routing-permitted peer, over a single-use claim bound to POST and this exact path. The '
        + 'signature check is global middleware rather than a call in the handler, so it is not on '
        + 'the chain this script reads. e2e-federation-relay-claim asserts the 401 with neither.',
    'src/routes/federation-sync/member-act.ts:POST:/v1/federation/forward':
        'A person of this node or their own agent sending one of their own tool calls out, not a peer '
        + 'writing here: requireAuth, then the handler refuses a visitor, the anonymous principal, an app '
        + 'and an ecosystem app (NOT_FORWARDED), and forwardToolCall refuses a tool the caller\'s scopes do '
        + 'not cover (scopeAllowsTool, the MCP surface\'s own test) and a node the person has not let this '
        + 'node act on (consent `_act`). The scope is per tool, so no single requireScope fits the chain. '
        + 'Nothing is written here but the caller\'s own usage row and their own membership map; the '
        + 'other node checks everything again (FED-36). e2e-federation-member-act asserts SCOPE_DENIED '
        + 'and CONSENT_REQUIRED.',
    // POST /v1/federation/genesis-memory-read was here on 2026-09-04, listed as an open question:
    // requireAuth alone, so any principal carrying the account name could make this node fan out one
    // request per active genesis peer whatever it had been granted. It carries requireScope('memory:read')
    // now, which is a gate, so it leaves this list by being fixed rather than by being forgiven.
};

interface Door {
    /** `POST /v1/federation/ping` */
    id: string;
    file: string;
    line: number;
    guards: string[];
    /** An authorization middleware on the chain, directly or through a guard-array constant. */
    gated: boolean;
    /** Does the handler body call one of VERIFIERS, or the chain declare one of SIGNATURE_STRATEGIES? */
    verifies: boolean;
}

const WRITE_VERBS = new Set(['post', 'put', 'patch', 'delete']);

/**
 * The middleware arguments of a `router.verb(path, ...middleware, handler)` call, by name. A guard
 * reaches the chain in four shapes and all four live in this repo: a call `requireAuth()`, a bare
 * identifier, a spread `...operator` of a const array, and the array passed whole.
 */
function guardNames(call: ts.CallExpression): string[] {
    const out: string[] = [];
    for (const arg of call.arguments.slice(1, -1)) {
        const inner = ts.isSpreadElement(arg) ? arg.expression : arg;
        if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression)) out.push(inner.expression.text);
        else if (ts.isIdentifier(inner)) out.push(inner.text);
    }
    return out;
}

/**
 * The guard arrays declared anywhere in the file: `const peerGate = [requireAuth(), requireRole('owner')]`.
 * Resolved across the whole file rather than per statement, because a chain is declared at the top
 * and used two hundred lines down.
 */
function gatedArrayNames(source: ts.SourceFile): Set<string> {
    const names = new Set<string>();
    const visit = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)
            && n.initializer && ts.isArrayLiteralExpression(n.initializer)) {
            const inside = callsInside(n.initializer);
            if (GATES.some(g => inside.has(g))) names.add(n.name.text);
        }
        ts.forEachChild(n, visit);
    };
    visit(source);
    return names;
}

/**
 * The functions a file declares, by name: `function sellerAct() {}` and `const sellerAct = () => {}`,
 * at any depth (a helper inside the router factory is the usual place). A handler that calls one of
 * them is followed into its body, because a verifier called through a helper verifies as surely as
 * one called inline.
 */
function localFunctions(source: ts.SourceFile): Map<string, ts.Node> {
    const out = new Map<string, ts.Node>();
    const visit = (n: ts.Node): void => {
        if (ts.isFunctionDeclaration(n) && n.name && n.body) out.set(n.name.text, n.body);
        else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer
            && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) {
            out.set(n.name.text, n.initializer.body);
        }
        ts.forEachChild(n, visit);
    };
    visit(source);
    return out;
}

/** Whether `node` calls a verifier, directly or through functions of its own file. */
function callsVerifier(node: ts.Node, locals: Map<string, ts.Node>, depth = LOCAL_CALL_DEPTH, seen = new Set<string>()): boolean {
    const calls = callsInside(node);
    if (VERIFIERS.some(v => calls.has(v))) return true;
    if (depth <= 0) return false;
    for (const name of calls) {
        const body = locals.get(name);
        if (!body || seen.has(name)) continue;
        seen.add(name);
        if (callsVerifier(body, locals, depth - 1, seen)) return true;
    }
    return false;
}

/**
 * Is this door in the population? Every write door whose path starts /v1/federation, wherever its
 * file lives, plus every write door in a src/routes/federation* file (which also holds the operator's
 * /v1/admin/peering doors). The population was the file name alone, so four writing federation doors
 * in routes/package-sales.ts were read by no gate while the report said every one was covered (QA
 * audit S10-02).
 */
export function isFederationDoor(door: Pick<Door, 'id' | 'file'>): boolean {
    const path = door.id.slice(door.id.indexOf(' ') + 1);
    return path.startsWith('/v1/federation') || /(^|\/)src\/routes\/federation/.test(door.file);
}

/** The write doors of `files` that are federation doors (isFederationDoor). */
export function federationDoors(files: ts.SourceFile[]): Door[] {
    return collectFederationWrites(files).filter(isFederationDoor);
}

export function collectFederationWrites(files: ts.SourceFile[]): Door[] {
    const doors: Door[] = [];
    for (const source of files) {
        const arrays = gatedArrayNames(source);
        const locals = localFunctions(source);
        const visit = (node: ts.Node): void => {
            if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
                const verb = node.expression.name.text;
                const first = node.arguments[0];
                if (WRITE_VERBS.has(verb) && first && ts.isStringLiteral(first) && node.arguments.length >= 2) {
                    const handler = node.arguments[node.arguments.length - 1];
                    const guards = guardNames(node);
                    doors.push({
                        id: `${verb.toUpperCase()} ${first.text}`,
                        file: relative(AIMEAT, source.fileName).split('\\').join('/'),
                        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
                        guards,
                        // A guard-array constant authorizes as surely as the calls it holds, which is
                        // why `arrays` is resolved for the whole file before any door is read.
                        gated: guards.some(g => GATES.includes(g) || arrays.has(g)),
                        verifies: declaresSignatureStrategy(node) || callsVerifier(handler, locals),
                    });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    return doors;
}

const softKey = (d: Door): string => `${d.file}:${d.id.replace(' ', ':')}`;

export function main(): boolean {
    const doors = federationDoors(srcProgram(/[/\\]src[/\\]routes[/\\]/).files);

    const owned = doors.filter(d => d.gated);
    const signed = doors.filter(d => !d.gated && d.verifies);
    const neither = doors.filter(d => !d.gated && !d.verifies);

    console.log('');
    console.log('  Federation write doors: owner-gated, peer-signed, or neither');
    console.log('  ' + '─'.repeat(62));
    console.log(`  write doors        ${String(doors.length).padStart(3)}`);
    console.log(`  owner-gated        ${String(owned.length).padStart(3)}   an authorization middleware on the chain`);
    console.log(`  peer-signed        ${String(signed.length).padStart(3)}   the handler verifies an Ed25519 signature`);
    console.log(`  neither            ${String(neither.length).padStart(3)}`);
    console.log(`  listed with reason ${String(Object.keys(ALLOWED).length).padStart(3)}`);
    console.log('');

    const unlisted = neither.filter(d => ALLOWED[softKey(d)] === undefined);
    const stale = Object.keys(ALLOWED).filter(k => !neither.some(d => softKey(d) === k));

    if (unlisted.length > 0) {
        console.log('  NEITHER OWNER-GATED NOR PEER-SIGNED:');
        for (const d of unlisted) {
            console.log(`    ${d.id}`);
            console.log(`      ${d.file}:${d.line}${d.guards.length ? `  [${d.guards.join(' ')}]` : '  [no middleware]'}`);
        }
        console.log('');
        console.error('✖ A federation write door is reachable by any host on the internet. Its credential is');
        console.error('  either the owner\'s session or the peer\'s signature; with neither, the body of the');
        console.error('  request is the only thing deciding what happens. If one of these is genuinely safe,');
        console.error('  add it to ALLOWED in this script with the sentence that says why.');
        return false;
    }

    if (stale.length > 0) {
        console.log(`  ✓ ${stale.length} listed door${stale.length === 1 ? '' : 's'} now gated or signed. Remove from ALLOWED:`);
        for (const k of stale) console.log(`    ${k}`);
        return true;
    }

    console.log('  ✓ every federation write door is owner-gated or peer-signed');
    return true;
}

// Runs only when invoked as the script: check-invariants imports main() and runs the five
// program-reading gates in one process against one compiler program.
const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && !main() && process.argv.includes('--strict')) process.exit(1);
