/**
 * @file scripts/inventory/mail-mint-routes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes a caller with no credential reaches that send mail or mint a credential or
 *   a session, and which of three questions each one asks: is the account deactivated, is two-step
 *   sign-in required for it, and is the route rate limited. The analysis behind
 *   `pnpm check:mail-mint-routes` (scripts/check-mail-mint-routes.ts), kept apart so a unit test can
 *   run it on a planted tree.
 *
 *   WHY. The October to December 2026 reviews found one shape three times: a rule added to the sign-in
 *   and registration routes one at a time, with one route of the group left out (the two-step policy
 *   on two key mints, the deactivation check on the reset and reminder mail, the registration limit on
 *   one registration route). Each was a new question to every such route, answered route by route.
 *
 *   WHAT IT READS. The REST routes `doors.ts` reports as public (no guard in the chain narrows the
 *   caller). For each, the functions its handler and its inline middleware call, followed through the
 *   compiler's call graph (call-graph.ts) to MAX_DEPTH calls. A route SENDS MAIL when that walk reaches
 *   sendMail (services/mail-gate.ts, the one function every mail goes through), and MINTS when it reaches
 *   establishOwnerSession, issueJWT, generateKeyPair, or the storage writes createPat and
 *   createOwnerSession. Then it ASKS:
 *   - `deactivated` when the handler or a function the walk reaches reads `.disabledAt`, the field
 *     every deactivation check reads (there is no single function for it);
 *   - `two-step` when the walk reaches twoStepCovers or twoStepArmed;
 *   - `limiter` when the route's chain holds a guard whose name says limit, or the walk reaches a
 *     function whose name does (a per-account or per-address limiter in a service).
 *
 *   WHAT IT CANNOT SEE is what the call graph cannot: a call through a variable or a callback is not
 *   followed, so a route can be missed (a lower bound), and a question asked on a branch the request
 *   never takes still counts as asked. It finds the route that forgot a question; it does not prove
 *   the question is asked on every path.
 * @structure Question · MailMintRoute · MAX_DEPTH · analyseMailMintRoutes(program, files, root)
 * @usage const routes = analyseMailMintRoutes(program, files, AIMEAT);
 * @version-history
 *   2026-12-27 — What an account may hold is no rate limiter: a new agent asks for its number of agents.
 *   2026-12-24 — A purchase limit in a function's name is no rate limiter either: the removal of an agent
 *     ends the agent's.
 *   2026-12-22 — A tool limit in a function's name is no rate limiter: one behind removeAgent made
 *     device-authorize read as rate limited.
 *   2026-12-15 — Initial (security review portion 12, the closing note of its candidates).
 */
import ts from 'typescript';
import { relative } from 'node:path';
import { buildCallGraph, calleeFnId, enclosingFnId, type CallGraph, type FnId } from './call-graph.js';
import { collectRestRoutes } from './entries.js';
import { guardArraysFor, toRows } from './doors.js';

export type Question = 'deactivated' | 'two-step' | 'limiter';
export const QUESTIONS: readonly Question[] = ['deactivated', 'two-step', 'limiter'];

export interface MailMintRoute {
  /** `POST /v1/ghii/password/reset-request`. */
  id: string;
  file: string;
  line: number;
  mails: boolean;
  mints: boolean;
  asks: Question[];
  missing: Question[];
}

/** How many calls deep the walk follows from the handler. */
export const MAX_DEPTH = 6;

const MAIL_SINKS = new Set(['src/services/mail-gate.ts#sendMail']);
const MINT_SINKS = new Set([
  'src/services/owner/session.ts#establishOwnerSession',
  'src/auth/jwt.ts#issueJWT',
  'src/auth/keypair.ts#generateKeyPair',
]);
/** Storage writes that mint, matched by method name on the storage interface. */
const MINT_STORAGE_METHODS = new Set(['createPat', 'createOwnerSession']);
const TWO_STEP = new Set(['twoStepCovers', 'twoStepArmed']);
/** A name that says limit. A crew definition's tool limit (`forgetToolLimitNotice`) counts an agent's tool calls, an agent's purchase limit (`endPurchaseLimit`) counts money, not a caller's requests. */
const LIMIT_NAME = /(?<!tool|purchase)limit/i;
/** Files whose functions count what an account holds (its agents, its megabytes), not a caller's requests. */
const HOLDINGS = /^src\/services\/(agent\/agent-limit|quota-record\/own-limits)\.ts#/;

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
const rel = (fileName: string, root: string): string => relative(root, fileName).split('\\').join('/');
const nameOf = (id: FnId): string => id.slice(id.lastIndexOf('#') + 1);

/** The route call `router.<verb>('<path>', …)` of each route in a file, by `<VERB> <path>@<line>`. */
function routeCalls(source: ts.SourceFile): Map<string, ts.CallExpression> {
  const out = new Map<string, ts.CallExpression>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const verb = node.expression.name.text;
      const target = node.expression.expression;
      const first = node.arguments[0];
      if (VERBS.has(verb) && ts.isIdentifier(target) && /^(router|app)$/.test(target.text) && first && ts.isStringLiteral(first)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        out.set(`${verb.toUpperCase()} ${first.text}@${line}`, node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** The functions reachable from `roots`, at most `depth` calls deep. */
function within(graph: CallGraph, roots: Iterable<FnId>, depth: number): Set<FnId> {
  const seen = new Set<FnId>(roots);
  let frontier = [...seen];
  for (let d = 1; d < depth && frontier.length; d++) {
    const next: FnId[] = [];
    for (const id of frontier) for (const to of graph.edges.get(id) ?? []) if (!seen.has(to)) { seen.add(to); next.push(to); }
    frontier = next;
  }
  return seen;
}

/** Every public route that sends mail or mints a credential or a session, with the questions it asks. */
export function analyseMailMintRoutes(program: ts.Program, files: ts.SourceFile[], root: string): MailMintRoute[] {
  const checker = program.getTypeChecker();
  const inScope = new Set(files.map(f => f.fileName));
  const graph = buildCallGraph(program, files, root);

  // The functions whose own body reads `.disabledAt`.
  const readsDisabled = new Set<FnId>();
  for (const source of files) {
    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'disabledAt') {
        const id = enclosingFnId(n, root);
        if (id) readsDisabled.add(id);
      }
      ts.forEachChild(n, visit);
    };
    visit(source);
  }
  const interfaceMethod = (id: FnId): boolean => graph.nodes.get(id)?.isInterfaceMethod === true;

  const arraysFor = guardArraysFor(files);
  const out: MailMintRoute[] = [];
  for (const source of files) {
    if (!/[/\\]src[/\\]routes[/\\]/.test(source.fileName)) continue;
    const rows = toRows(collectRestRoutes(source, root, arraysFor(source))).filter(r => r.public);
    if (!rows.length) continue;
    const calls = routeCalls(source);
    for (const row of rows) {
      const call = calls.get(`${row.id}@${row.line}`);
      if (!call) continue;
      // The handler and its inline middleware: every call inside the route call, and whether it reads
      // `.disabledAt` itself.
      const roots = new Set<FnId>();
      let handlerReadsDisabled = false;
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) { const id = calleeFnId(checker, n, root, inScope); if (id) roots.add(id); }
        if (ts.isPropertyAccessExpression(n) && n.name.text === 'disabledAt') handlerReadsDisabled = true;
        ts.forEachChild(n, visit);
      };
      call.arguments.forEach(visit);
      const reach = within(graph, roots, MAX_DEPTH);
      const ids = [...reach];
      const mails = ids.some(id => MAIL_SINKS.has(id));
      const mints = ids.some(id => MINT_SINKS.has(id) || (interfaceMethod(id) && MINT_STORAGE_METHODS.has(nameOf(id))));
      if (!mails && !mints) continue;
      const asks: Question[] = [];
      if (handlerReadsDisabled || ids.some(id => readsDisabled.has(id))) asks.push('deactivated');
      if (ids.some(id => TWO_STEP.has(nameOf(id)))) asks.push('two-step');
      if (row.guards.some(g => LIMIT_NAME.test(g.name)) || ids.some(id => LIMIT_NAME.test(nameOf(id)) && !HOLDINGS.test(id))) asks.push('limiter');
      out.push({
        id: row.id, file: rel(source.fileName, root), line: row.line, mails, mints, asks,
        missing: QUESTIONS.filter(q => !asks.includes(q)),
      });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id) || a.file.localeCompare(b.file));
}
