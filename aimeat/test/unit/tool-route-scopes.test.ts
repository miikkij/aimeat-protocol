/**
 * @file test/unit/tool-route-scopes.test.ts
 * @description An MCP tool is offered for the scope words its REST route asks (secaudit 2026-10, C3).
 *   The node offers a tool only to an agent holding the words in TOOL_SCOPES (tool-catalog/scopes.ts);
 *   the route the same capability runs on asks its own words with requireScope. When the two lists
 *   differ, an agent is shown a tool it cannot use, or is refused on one surface what it is given on
 *   the other. The refinery run was listed on one word while its route asked four.
 *
 *   HOW IT PAIRS THEM. The connector's dispatch table (src/tool-dispatch/tool-call-defs-*.ts) says,
 *   per tool, which route it calls: the first `client.<verb>(path)` in the handler. The routes and
 *   their middleware are read from src/routes with the inventory's collectors. A tool whose path is
 *   built at run time, or whose route is not found, is not paired, and the pairing count is held so
 *   that the test cannot pass by pairing nothing.
 *
 *   KNOWN lists the pairs that differ today, each with why; a new difference fails, and so does an
 *   entry that no longer differs.
 * @usage pnpm test -- tool-route-scopes
 * @version-history
 *   2026-12-27 — aimeat_offer_price_set leaves KNOWN: its read of the offers and its write ask the same word
 *     now that the write goes on the read's version (security review U7, decision 5).
 *   2026-12-14 — aimeat_workspace_object_delete leaves KNOWN: its dispatch calls the batched delete route
 *     (memory:delete, the tool's own word) and no longer lists the keys first.
 *   v1.4.0 — 2026-12-06 — aimeat_company_update leaves KNOWN: its first dispatch call is the AI Act
 *     reminder, whose route asks the tool's own word, so the LOOKUP reason no longer applied.
 *     aimeat_mandate is listed: each action asks its own word, prepare the route's agent:write.
 *   v1.3.1 — 2026-11-01 — The guard arrays come from guardArraysFor (scripts/inventory/doors.ts), the
 *     resolver check:open-writes uses, instead of a copy of its old tree-wide map keyed by the bare name.
 *   v1.3.0 — 2026-10-18 — aimeat_portfolio_publish is listed: `access` alone goes to the config route (V3.10).
 *   v1.2.0 — 2026-10-12 — Thirty tools got a dispatch definition and are paired for the first time.
 *     Three pairs differed: aimeat_organism_invitations_email now asks organism:invite as its route
 *     does, and aimeat_company_update (a read before the write) and aimeat_commerce_beneficiary_payout
 *     (a quote route and a settlement route, by a written decision) are listed with their reason.
 *   v1.1.2 — 2026-10-06 — aimeat_workspace_write leaves KNOWN: since Part B its first dispatch call is
 *     the drafts route itself, so the LOOKUP reason was false and hid a pair that differed
 *     (secaudit 2026-10 follow-up audit, finding 2).
 *   v1.1.1 — 2026-10-06 — aimeat_skill_list leaves KNOWN: its first dispatch call no longer reaches a
 *     route that asks a word (secaudit 2026-10 follow-up, Part B).
 *   v1.1.0 — 2026-10-06 — The UNREVIEWED pairs are triaged: each tool asks its route's words, and
 *     aimeat_skill_list carries its answer (secaudit 2026-10 follow-up, A4).
 *   v1.0.1 — 2026-10-05 — Two pairs the AI-model dispatch definitions hid behind a spread name are listed
 *     (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-10-05 — Initial (secaudit 2026-10, C3).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { collectRestRoutes } from '../../scripts/inventory/entries.js';
import { guardArraysFor } from '../../scripts/inventory/doors.js';
import { TOOL_SCOPES, toolScopeWords } from '../../src/tool-catalog/scopes.js';
import { scopeIsCovered } from '../../src/utils/scope-coverage.js';

const ROOT = path.resolve(__dirname, '..', '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, readFileSync(file, 'utf-8'), ts.ScriptTarget.Latest, true);

interface Route { verb: string; pattern: RegExp; literals: number; id: string; words: string[] }

function routes(): Route[] {
  const sources = walk(path.join(ROOT, 'src', 'routes')).map(parse);
  const arraysFor = guardArraysFor(sources);
  return sources.flatMap((s) => collectRestRoutes(s, ROOT, arraysFor(s))).map((r) => {
    const [verb, p] = r.id.split(' ') as [string, string];
    const segs = p.split('/');
    return {
      verb, id: r.id,
      pattern: new RegExp(`^${segs.map((g) => (g.startsWith(':') ? '[^/]+' : g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`),
      literals: segs.filter((g) => g && !g.startsWith(':')).length,
      words: r.guards.filter((g) => g.name === 'requireScope').flatMap((g) => g.args),
    };
  });
}

/** The verb and path of the first `client.<verb>(…)` in each dispatch entry's handler. */
function toolCalls(): Map<string, { verb: string; path: string }> {
  const out = new Map<string, { verb: string; path: string }>();
  for (const file of walk(path.join(ROOT, 'src', 'tool-dispatch')).filter((f) => /tool-call-defs-/.test(f))) {
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        const nameProp = node.properties.find((p): p is ts.PropertyAssignment =>
          ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'name' && ts.isStringLiteral(p.initializer));
        const handler = node.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === 'handler');
        if (nameProp && handler) {
          let found: { verb: string; path: string } | undefined;
          const look = (n: ts.Node): void => {
            if (found) return;
            if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
              && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'client'
              && ['get', 'post', 'put', 'patch', 'delete'].includes(n.expression.name.text) && n.arguments[0]) {
              const p = pathOf(n.arguments[0]);
              if (p) found = { verb: n.expression.name.text.toUpperCase(), path: p };
            }
            ts.forEachChild(n, look);
          };
          look(handler);
          if (found) out.set((nameProp.initializer as ts.StringLiteral).text, found);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(file));
  }
  return out;
}

/** A literal path, or a template whose spans after a '/' are one segment each and whose other spans are a query. */
function pathOf(arg: ts.Expression): string | null {
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text.split('?')[0]!;
  if (!ts.isTemplateExpression(arg)) return null;
  let out = arg.head.text;
  for (const span of arg.templateSpans) {
    out += out.endsWith('/') ? 'X' : '';
    out += span.literal.text;
  }
  return out.split('?')[0]!;
}

function pairs(): { tool: string; route: string; tool_words: string[]; route_words: string[] }[] {
  const all = routes();
  const out: { tool: string; route: string; tool_words: string[]; route_words: string[] }[] = [];
  for (const [tool, call] of toolCalls()) {
    const matches = all.filter((r) => r.verb === call.verb && r.pattern.test(call.path)).sort((a, b) => b.literals - a.literals);
    const route = matches[0];
    if (!route) continue;
    out.push({ tool, route: route.id, tool_words: toolScopeWords(TOOL_SCOPES[tool]).sort(), route_words: [...new Set(route.words)].sort() });
  }
  return out;
}

/**
 * The pairs that differ today, seeded 2026-10-05. LOOKUP means the handler's first call reads
 * something before the call the tool is about, so the pairing is not the tool's route. UNREVIEWED
 * means the tool is offered without a word its route asks: on the node's own MCP the tool may call a
 * service that asks nothing, so the two surfaces disagree, and which side is right is a decision
 * nobody has made yet. Triage replaces UNREVIEWED with the answer, or fixes the entry and deletes it.
 */
const KNOWN: Record<string, string> = {
  // 2026-10-18 (plan doc-mvcn6c7e4e5q, V3.10): `access` alone changes the page's config record.
  aimeat_portfolio_publish: 'TWO ROUTES, DECIDED: the page itself is a stored file (PUT /v1/portfolio/upload, storage:write, the '
    + 'word the tool asks); a call with `access` and no `html` changes only who may open the page, which is the portfolio.config '
    + 'memory record (PUT /v1/portfolio/config, memory:write). An agent holding storage:write and not memory:write is refused '
    + 'that change by the route, with SCOPE_DENIED naming memory:write.',
  // Two pairs that the 2026-10-12 dispatch definitions made visible: the tools had a handler on the
  // connector MCP only, which this test does not read.
  // 2026-12-06: each action of the mandate tool asks its own word (tool-catalog/action-scopes.ts, MANDATE_ACTIONS).
  aimeat_mandate: 'ACTION WORDS, DECIDED: the catalog entry carries the read word, and each action asks its own '
    + '(tool-catalog/definitions/mandate.ts MANDATE_ACTIONS through action-scopes.ts): "prepare", the handler\'s first call, asks '
    + 'agent:write, the word POST /v1/mandates/proposals asks; "list" and "check" ask agent:read, "present" the send word.',
  // 2026-12-25: each action of the three team tools asks its own word (tool-catalog/action-scopes.ts).
  aimeat_team_handover: 'ACTION WORDS, DECIDED: "read" asks organism:read and every other action organism:write '
    + '(tool-catalog/definitions/team-handover.ts TEAM_HANDOVER_ACTION_SCOPES, asked in mcp/team-handover.ts), as the routes do. '
    + 'The handler\'s first call is "intake", a write.',
  aimeat_team_unit: 'ACTION WORDS, DECIDED: as aimeat_team_handover (definitions/team-unit.ts TEAM_UNIT_ACTION_SCOPES, '
    + 'asked in mcp/team-unit.ts). The handler\'s first call is "ask", a write.',
  aimeat_team_proposal: 'ACTION WORDS, DECIDED: "list" asks organism:read and every other action organism:write '
    + '(definitions/team-work.ts TEAM_PROPOSAL_ACTION_SCOPES, asked in mcp/team-work.ts). The first call is "propose", a write.',
  aimeat_commerce_beneficiary_payout: 'TWO ROUTES, DECIDED: the handler\'s first call is the quote (GET, wallet:read) and the '
    + 'tool\'s act is the settlement (POST, exchange:beneficiary). The catalog entry takes the write word on purpose and says '
    + 'why (definitions/commerce.ts). On the connector, an agent that holds exchange:beneficiary and not wallet:read is refused '
    + 'the quote by the route; on the node MCP the tool quotes for it.',
  // 2026-11-02 (wish-sharepoint-liitin-tiedostot-luettaviksi-ja-kirjoitettaviksi-).
  aimeat_files_get: 'TWO ROUTES, DECIDED: as \'text\' it reads (POST /v1/connections/:id/files/text, connections:read-through, '
    + 'the word the tool asks); as \'store\' it also writes a file (POST .../files/store, storage:write besides). The node MCP tool '
    + 'refuses store with SCOPE_DENIED naming storage:write before any call, as aimeat_mail_read does for an attachment, and the '
    + 'route asks the same word on the connector and the dispatch.',
  // The 30 UNREVIEWED pairs were triaged on 2026-10-06 (secaudit 2026-10 follow-up, A4): the tools
  // ask the words their route asks. aimeat_skill_list left this list in Part B: its first call is now
  // the binding filter on GET /v1/skills, which asks no word, and only view=linked calls
  // GET /v1/agents/:name/skills/links (memory:read), which the node's MCP asks for that view too.
};

describe('an MCP tool asks the scope words of the route it runs on', () => {
  const all = pairs();

  it('pairs most dispatch entries with a route, so the check is not empty', () => {
    expect(all.length).toBeGreaterThan(150);
  });

  // The direction that shows an agent a tool it cannot use: the route asks a word the tool's entry
  // does not. The other direction (the tool asks more, or the route gates by role or inside its
  // handler) refuses on MCP what REST would refuse anyway, and is not this test's question.
  it('every word a route asks is asked by its tool, or the pair is listed with its reason', () => {
    const differ = all.filter((p) => p.route_words.some((w) => !scopeIsCovered(p.tool_words, w)));
    const fresh = differ.filter((p) => !(p.tool in KNOWN))
      .map((p) => `${p.tool} [${p.tool_words.join(', ')}] → ${p.route} [${p.route_words.join(', ')}]`);
    const stale = Object.keys(KNOWN).filter((t) => !differ.some((p) => p.tool === t));
    expect({ fresh, stale }).toEqual({ fresh: [], stale: [] });
  });
});
