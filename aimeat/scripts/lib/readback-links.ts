/**
 * @file scripts/lib/readback-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The proofs of a write that stand further away than the next test: the second pass of the
 *   Rule 2b reader (scripts/lib/tool-result-coverage.ts, `rule2b: true`) behind check:test-readbacks.
 *
 *   WHY. The first pass takes any read in the same test or the next one. A read three tests later, a
 *   second delete that finds nothing, or an id the next call works with was invisible, so 1833 rows
 *   stood on the list and a new real gap in one of those suites hid under the same key.
 *
 *   EVERY PROOF HERE IS LINKED BY RESOURCE. "Some later call" is never enough: the later call or the
 *   assertion on it must name the thing the write named. A NAME is read from the syntax tree, with its
 *   identifiers resolved to their declarations: two tests that each declare `const key` name two things,
 *   and a constant holding a literal is that literal. The names of a write are, in this order:
 *   - the last path parameter, when the route ends in one (`PUT /v1/x/{id}`, `DELETE /v1/x/{id}`);
 *   - the naming fields of its body or tool input (`key`, `id`, `name`, `filename`, …), the string
 *     arguments of a suite helper, and what the suite takes out of the answer (`orgId = r.body.data.id`);
 *   - the last path parameter, when there is none of those (`POST /v1/x/{id}/start`).
 *
 *   A name an earlier write used is where a create goes, not what it makes, and an account's name says who,
 *   not what, unless the write is of an account (OF_ACCOUNT).
 *
 *   THE FORMS (LinkForm), each pinned in test/unit/tool-result-coverage.test.ts both ways:
 *   - `later-read`: a read of the same name anywhere later. After a create, a read of that exact name that
 *     succeeds or checks content, or a list it is found in (a list it is NOT in shows nothing). After a
 *     change, a read whose assertion names a field or a value the change sent. After a removal, a read that
 *     finds nothing. After a refusal, a read that shows the thing absent or with its content checked, and no
 *     other write of that name between; an assertion on the answer's `error` is no content.
 *   - `later-refusal`: a later write of the same name refused because of the state the write made
 *     (409, ALREADY_…, REVOKED; after a removal also 404). A version conflict is not one.
 *   - `product-used`: what the answer gave (an id, a token) is an argument of a later call that succeeds, in
 *     the suite or in the helper that made it.
 *   - `named-used`: a later call that succeeds acts on the thing the create named, on another route.
 *   - `answer-is-result`: a call that runs an extension action, a capability, a remote tool or a routed GET,
 *     or signs an attestation, whose answer is checked for content, and whose name and inline script write nothing.
 *   - `names-nothing`: a 404 for a second removal, or for a name the suite calls missing and never makes.
 *   - `teardown`: a removal in a test whose title says it cleans up (or of an owner, in a test that asserts no
 *     refusal), where nothing but removals follows.
 *   A write of the same name on the same route between the write and its proof breaks the link.
 *
 *   KNOWN LIMIT. Two owners that each have an agent of the same name are one name here.
 * @structure Names (declarations, canonical names) · refsOf · linkReader
 * @usage const proofOf = linkReader({ sf, calls, asserts, … }); proofOf(call, 'success')
 * @version-history
 *   v1.0.2 — 2026-12-25 — A helper's name is escaped whole for the regular expression (code scanning).
 *   v1.0.1 —2026-12-25 — A read at an imported BASE is a read: suites take it from the harness.
 *   v1.0.0 — 2026-12-25 — Initial: the reader of check:test-readbacks sees a proof further away than the next test.
 */
import { createRequire } from 'node:module';
import type * as TS from 'typescript';

const require = createRequire(import.meta.url);
const ts = require('typescript') as typeof TS;

export type LinkForm = 'later-read' | 'later-refusal' | 'product-used' | 'named-used' | 'answer-is-result' | 'names-nothing' | 'teardown';
export interface Proof { form: LinkForm; pos: number }
type Kind = 'strong' | 'refusal' | 'weak' | 'named' | null;

export interface LinkCall { name: string; pos: number; tools: string[]; node: TS.Node; root: LinkCall | null }
export interface LinkInput {
    sf: TS.SourceFile;
    calls: LinkCall[];
    asserts: Array<{ cond: string; pos: number; node: TS.CallExpression }>;
    helperCalls: Array<{ name: string; pos: number; text: string; node: TS.Node }>;
    blocks: Array<{ start: number; end: number; setup?: boolean; title?: string }>;
    /** Does the suite helper of this name check what it reads (an assertion, or a throw)? */
    checks: (helper: string) => boolean;
    keysIn: (s: string) => string[];
    /** The assertions about one variable binding of a call. */
    about: (c: LinkCall) => Array<{ cond: string; pos: number; node: TS.CallExpression }>;
    judge: (cond: string, v: string) => Kind;
    destructive: Set<string>;
}

interface Decl { id: string; init?: TS.Expression; constant: boolean; param: boolean; over?: TS.Expression }

/** Fields that name the thing a write makes or changes. */
const NAMING = /^(?:new_filename|new_name|id|key|name|title|slug|filename|file|handle|username|email|label|path|subject|sku|agent_name|display_name|file_name)$/;
/** Fields that point at another thing: they name the write only when nothing nearer does. */
const POINTING = /^(?:gaii|ghii|grantee|member|to|identifier|\w+_(?:id|key|name|gaii|ghii|slug|handle)|\w+(?:Id|Key|Name|Gaii|Ghii|Slug))$/;
/** A call that runs something, or opens a session: the name in it is what ran or who signed in, not what was written. */
const RUNS = /\/v1\/ext\/|\/(?:invoke|call|run|complete|login|token|refresh|ticket|authorize|device-authorize|device-token|attest|federated)$|\/webmcp\/tools\/|_invoke$|_call$/;
/** A call whose answer is what it delivers. */
const RESULT = /^POST \/v1\/(?:ext\/|invoke$|federation\/(?:route|auth\/attest)$|mcp-servers\/\{id\}\/call$|capabilities\/\{id\}\/invoke$|ai\/(?:complete|transcribe|speak)$|llm\/|apps\/\{owner\}\/\{filename\}\/webmcp\/tools\/)|^aimeat_(?:extension_invoke|invoke|app_tool_invoke|capabilities_invoke)$/;
/** An action whose name says it stores, sends or takes something. */
const WRITING = /(?:^|[_.\-/])(?:put|set|save|store|write|add|create|make|delete|remove|update|publish|send|append|assign|claim|grant|revoke|register|install|buy|pay|charge|book|order|draft|post|submit|approve|reset|clear|seed|import|record|keep|moderate|touch|sweep|vote|join|consume|burn|bigset)(?:$|[_.\-/A-Z])/;
/** What an extension script calls when it stores, sends or takes something. */
const CTX_WRITE = /ctx\.(?:memory\.(?:set|write|put|delete)|files\.write|workspace\.(?:write|append|publish|create|delete|archive|add)|datapackage\.publish|wallet\.(?:consume|charge)|notify|email|buy|fetch\([^)]*method)/;
/** A field of the answer, or the answer as text. */
const CONTENT = /\w\??\.\w|JSON\.stringify|\[/;
/** How the suites write the name of a thing that does not exist. */
const NOWHERE = /no-?such|non-?exist|not-?exist|unknown|ghost|missing|nowhere|never-|imaginary|0{8}/i;
/** A variable set from one of these holds the caller. */
const SIGNS_IN = /^\(?await\s+[\w.]*(?:token|session|mint|login|connect|agent|owner|grant|sign|register|account|user|person)\w*\(/i;
/** A credential, a header set or a base address says who asks and where, never what the write is about. */
const CALLER = /(?:token|auth|session|headers?|bearer|base|jwt|cookie|secret|password|passphrase|signature|timestamp|url)$/i;
/** Words that name no thing. */
const GENERIC = /^(?:GET|POST|PUT|PATCH|DELETE|private|public|owner|shared|members?|admin|default|test|true|false|none|text|html|json|application\/json|text\/html|text\/plain|string|object|number|x|y)$/i;
const PATH = /^(?:⟦[^⟧]*⟧)?\/(?:v1|v2|mcp|local|a2a|\.well-known|api|oauth|federation|dsp|acp|ucp)(?:\/|$)/;
/** A write whose subject is an account. */
const OF_ACCOUNT = /\/v1\/(?:ghii|owners|admin\/(?:owners|ghii)|auth|registration)/;
/** A list looked through for a name, and the same with a "not" before it. */
const LISTED = /\.(?:some|find|includes|has|filter)\(/;
const NOT_LISTED = /!\s*[\w.$?()[\]]*\.(?:some|find|includes|has)\(/;
const REMOVES =/^DELETE |\/(?:revoke|remove|delete|withdraw|disconnect|leave|discard|uninstall)$|_(?:delete|remove|revoke|withdraw|leave|discard|detach)$/;
const ABSENT = /\b(?:404|410)\b|NOT_FOUND|\bGONE\b|=== ?(?:0|undefined|null|false|'')(?![.\w])|(?<![!=])!(?!=)|\.every\(|== ?null/;
const STATE_REFUSAL = /\b(?:409|410|423)\b|ALREADY|EXISTS|DUPLICATE|TAKEN|CONFLICT|CONSUMED|_USED|REVOKED|EXPIRED|LOCKED|DISABLED|SUSPENDED|CLOSED|CANCELL?ED|WITHDRAWN|ENDED|NOT_ACTIVE|OPTED_OUT/;
const STATE_NAMED = /REVOKED|EXPIRED|LOCKED|DISABLED|SUSPENDED|CLOSED|CANCELL?ED|WITHDRAWN|ENDED|NOT_ACTIVE|OPTED_OUT|CONSUMED/;
/** How the suites name the test that takes their fixtures away. */
const CLEANS_UP = /\bclean ?-?up\b|\bteardown\b|\bcascade|^['"`]\s*(?:drop|stop) |\b(?:owners?|accounts?) (?:is|are) (?:removed|deleted|erased)|^['"`]\s*delete (?:the |both |test )?.*\bowners?\b/i;
const STATE_FIELD =/\.(?:\w*(?:status|state|active|enabled|disabled|phase|stage|visibility|mode|running|paused|archived|closed|accepted|approved|revoked|read|_at|At))\b/;
const PLUMBING = new Set(['method', 'headers', 'body', 'Authorization', 'authorization', 'token', 'value', 'data', 'key', 'id', 'name', 'content', 'type', 'arguments', 'params', 'version', 'expected_version']);

const unwrap = (e: TS.Node): TS.Node => {
    let n = e;
    while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression;
    return n;
};

/** The declarations of one suite, and the canonical name of an expression. */
class Names {
    private readonly scopes = new Map<TS.Node, Map<string, Decl>>();
    constructor(private readonly sf: TS.SourceFile) { this.collect(sf); }

    private static scopeOf(n: TS.Node): TS.Node {
        let p = n.parent;
        while (p && !ts.isBlock(p) && !ts.isSourceFile(p) && !ts.isFunctionLike(p) && !ts.isForStatement(p) && !ts.isForOfStatement(p) && !ts.isForInStatement(p) && !ts.isCaseBlock(p)) p = p.parent;
        return p;
    }

    private put(scope: TS.Node, id: TS.Identifier, d: Omit<Decl, 'id'>): void {
        const m = this.scopes.get(scope) ?? new Map<string, Decl>();
        m.set(id.text, { ...d, id: `${id.text}§${id.getStart(this.sf)}` });
        this.scopes.set(scope, m);
    }

    private collect(n: TS.Node): void {
        if (ts.isVariableDeclaration(n) || ts.isParameter(n)) {
            const constant = ts.isVariableDeclaration(n) && (ts.getCombinedNodeFlags(n) & ts.NodeFlags.Const) !== 0;
            const loop = n.parent?.parent;
            const over = loop && ts.isForOfStatement(loop) && loop.initializer === n.parent ? loop.expression : undefined;
            const names = (b: TS.BindingName, init?: TS.Expression): void => {
                if (ts.isIdentifier(b)) this.put(Names.scopeOf(n), b, { init, constant, param: ts.isParameter(n), over });
                else for (const e of b.elements) if (ts.isBindingElement(e)) names(e.name);
            };
            names(n.name, n.initializer);
        }
        // An imported BASE is named like one the suite declares, or the path after it is not read as a path.
        if (ts.isImportSpecifier(n)) this.put(this.sf, n.name, { constant: false, param: false });
        ts.forEachChild(n, c => this.collect(c));
    }

    decl(id: TS.Identifier): Decl | undefined {
        for (let p: TS.Node | undefined = id; p; p = p.parent) {
            const d = this.scopes.get(p)?.get(id.text);
            if (d) return d;
        }
        return undefined;
    }

    /** A literal is its text, an identifier its declaration, a template its text with the holes named. */
    canon(node: TS.Node, depth = 0): string {
        const e = unwrap(node);
        if (ts.isStringLiteralLike(e)) return e.text;
        if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map(s => this.hole(s.expression, depth) + s.literal.text).join('');
        if (ts.isIdentifier(e)) {
            const d = this.decl(e);
            if (!d) return e.text;
            const init = d.init && unwrap(d.init);
            if (d.constant && init && depth < 6 && !(d.init && ts.isAwaitExpression(d.init))
                && (ts.isStringLiteralLike(init) || ts.isTemplateExpression(init) || ts.isPropertyAccessExpression(init) || ts.isIdentifier(init))) return this.canon(init, depth + 1);
            return d.id;
        }
        if (ts.isPropertyAccessExpression(e)) return `${this.canon(e.expression, depth)}.${e.name.text}`;
        if (ts.isElementAccessExpression(e)) return `${this.canon(e.expression, depth)}[${this.canon(e.argumentExpression, depth)}]`;
        if (ts.isCallExpression(e)) {
            const callee = e.expression.getText(this.sf);
            if (/^(?:encodeURIComponent|decodeURIComponent|String)$/.test(callee) && e.arguments[0]) return this.canon(e.arguments[0], depth);
            if (ts.isPropertyAccessExpression(e.expression) && /^to(?:LowerCase|UpperCase|String)$|^trim$/.test(e.expression.name.text)) return this.canon(e.expression.expression, depth);
            return `${callee}(${e.arguments.map(a => this.canon(a, depth)).join(',')})`;
        }
        if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return this.hole(e.left, depth) + this.hole(e.right, depth);
        return e.getText(this.sf);
    }

    private hole(e: TS.Node, depth: number): string {
        const u = unwrap(e);
        const c = this.canon(e, depth);
        return ts.isStringLiteralLike(u) || ts.isTemplateExpression(u) || !/[§()[\]]/.test(c) || /⟦/.test(c) ? c : `⟦${c}⟧`;
    }

    /** The name, and for a loop variable the names it takes. */
    all(node: TS.Node): string[] {
        const e = unwrap(node);
        const own = this.canon(e);
        if (!ts.isIdentifier(e)) return [own];
        const over = this.decl(e)?.over;
        const list = over && unwrap(over);
        return list && ts.isArrayLiteralExpression(list) ? [own, ...list.elements.map(x => this.canon(x))] : [own];
    }
}

/** What one call names: its paths cut in segments, its naming fields, its string arguments, and every name in it. */
interface Refs { paths: string[][]; fields: Set<string>; points: Set<string>; args: Set<string>; all: Set<string>; props: Set<string>; values: Set<string> }

const segments = (path: string): string[] => {
    const out: string[] = [];
    let cur = '', deep = 0;
    for (const ch of path) {
        if (ch === '⟦') deep++;
        if (ch === '⟧') deep--;
        if (ch === '/' && !deep) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.filter((s, i) => s !== '' && !(i === 0 && s.startsWith('⟦')));
};
const usable = (t: string): boolean => t.length >= 2 && !GENERIC.test(t) && !/^aimeat_[a-z0-9_]+$|^tools\/call$/.test(t);

/** The names in one expression. `callers` are the variables that hold a signed-in account. */
function refsOf(root: TS.Node, names: Names, callers: Set<string>, sf: TS.SourceFile): Refs {
    const r: Refs = { paths: [], fields: new Set(), points: new Set(), args: new Set(), all: new Set(), props: new Set(), values: new Set() };
    const text = (n: TS.Node): void => {
        const c = names.canon(n);
        if (!PATH.test(c)) { if (usable(c)) { r.all.add(c); if (c.length >= 5 && !/^[a-z_:]+$/.test(c)) r.values.add(c); } return; }
        const [path, query = ''] = c.replace(/^⟦[^⟧]*⟧/, '').split('?');
        const segs = segments(path!);
        r.paths.push(segs);
        for (const s of segs) if (usable(s)) r.all.add(s.replace(/^⟦([^⟦]*)⟧$/, '$1'));
        for (const p of query.split('&')) { const v = p.split('=')[1]?.replace(/^⟦([^⟦]*)⟧$/, '$1'); if (v && usable(v)) { r.all.add(v); r.fields.add(v); } }
    };
    const isCaller = (n: TS.Node): boolean => {
        const u = unwrap(n);
        if (ts.isIdentifier(u)) return CALLER.test(u.text) || callers.has(u.text) || SIGNS_IN.test(names.decl(u)?.init?.getText(sf) ?? '');
        return ts.isPropertyAccessExpression(u) ? CALLER.test(u.name.text) : ts.isCallExpression(u);
    };
    /** The name a manifest carries: its `name:` line, or the string its builder is called with. */
    const manifestNames = (v: TS.Node): string[] => {
        const u = unwrap(v);
        const d = ts.isIdentifier(u) ? names.decl(u) : undefined;
        const from = d?.constant && d.init ? unwrap(d.init) : u;
        if (ts.isCallExpression(from)) return from.arguments.map(unwrap).filter(a => ts.isStringLiteralLike(a) || ts.isTemplateExpression(a) || ts.isIdentifier(a)).map(a => names.canon(a));
        const line = /^\s*name:\s*['"]?(.+?)['"]?\s*$/m.exec(names.canon(from));
        return line ? [line[1]!.replace(/^⟦([^⟦]*)⟧$/, '$1')] : [];
    };
    const visit = (n: TS.Node): void => {
        if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) text(n);
        else if (ts.isPropertyAccessExpression(n) || (ts.isIdentifier(n) && !ts.isPropertyAccessExpression(n.parent) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n))) {
            for (const c of names.all(n)) if (usable(c)) r.all.add(c);
            if (ts.isIdentifier(n)) text(n);
        }
        if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) {
            const key = n.name.getText(sf).replace(/['"]/g, '');
            if (!PLUMBING.has(key)) r.props.add(key);
            const v = ts.isPropertyAssignment(n) ? n.initializer : n.name;
            const into = NAMING.test(key) ? r.fields : POINTING.test(key) ? r.points : null;
            if (into && !CALLER.test(key) && !ts.isObjectLiteralExpression(v) && !ts.isArrayLiteralExpression(v)) for (const c of names.all(v)) if (usable(c) && !PATH.test(c)) into.add(c);
            if (key === 'manifest') for (const m of manifestNames(v)) if (usable(m)) r.fields.add(m);
            if (ts.isShorthandPropertyAssignment(n)) { visit(n.name); return; }
        }
        if (ts.isCallExpression(n)) {
            for (const a of n.arguments) {
                const u = unwrap(a);
                if (!(ts.isIdentifier(u) || ts.isStringLiteralLike(u) || ts.isTemplateExpression(u) || ts.isPropertyAccessExpression(u)) || isCaller(u)) continue;
                for (const c of names.all(u)) if (usable(c) && !PATH.test(c)) r.args.add(c);
            }
        }
        if (ts.isIdentifier(n)) {
            const d = names.decl(n);
            const init = d?.constant && d.init && unwrap(d.init);
            if (init && ts.isObjectLiteralExpression(init) && !followed.has(init)) { followed.add(init); visit(init); }
        }
        ts.forEachChild(n, visit);
    };
    const followed = new Set<TS.Node>();
    visit(root);
    // A call that names its route or its tool has its caller among its arguments, and nothing else there.
    if (r.paths.length || /['"`]aimeat_[a-z0-9_]+['"`]/.test(root.getText(sf))) r.args.clear();
    return r;
}

/** Does this set of names hold `t`, alone or inside a longer name? */
const holds = (set: Iterable<string>, t: string): boolean => {
    for (const s of set) {
        if (s === t) return true;
        const at = s.indexOf(t);
        if (at >= 0 && t.length >= 6 && !/[\w§]/.test(s[at + t.length] ?? ' ') && !/[\w§]/.test(s[at - 1] ?? ' ')) return true;
    }
    return false;
};

interface Group { pos: number; end: number; tools: string[]; vars: LinkCall[]; refs: Refs; conds: TS.Node[]; condText: string; kinds: Set<Kind> }

/** A reader of one suite's proofs: the place that proves write `c`, or null. */
export function linkReader(input: LinkInput): (c: LinkCall, cls: 'success' | 'refusal', key: string) => Proof | null {
    const { sf, calls, asserts, helperCalls, blocks, about, judge, keysIn, destructive } = input;
    const source = sf.text;
    const names = new Names(sf);
    const callers = new Set([...source.matchAll(/(?<![\w.])(\w+)\??\.(?:token|ownerToken|accessToken|access_token)\b/g)].map(m => m[1]!));
    /** The names the suite signs up or signs in. */
    const accounts = new Set<string>();
    const findAccounts = (n: TS.Node): void => {
        if (ts.isCallExpression(n) && /(?:owner|account|user|person|register|signin|login|operator)\w*$/i.test(n.expression.getText(sf))) {
            for (const a of n.arguments) { const u = unwrap(a); if (ts.isIdentifier(u) || ts.isStringLiteralLike(u) || ts.isTemplateExpression(u) || ts.isPropertyAccessExpression(u)) for (const c of names.all(u)) if (usable(c)) accounts.add(c); }
        }
        ts.forEachChild(n, findAccounts);
    };
    findAccounts(sf);
    const inTest = (pos: number): boolean => blocks.some(b => b.start <= pos && pos <= b.end);
    const inFunction = (n: TS.Node): boolean => {
        for (let p = n.parent; p; p = p.parent) if (ts.isFunctionDeclaration(p) && !/\btest\(/.test(p.getText(sf))) return true;
        return false;
    };
    const right = (n: TS.Node): TS.Node => (ts.isVariableDeclaration(n) ? n.initializer! : ts.isBinaryExpression(n) ? n.right : n);

    const byNode = new Map<TS.Node, Group>();
    /** Where an assertion speaks of a call's own answer. */
    const owned = new Set<number>();
    for (const c of calls) {
        const node = c.root!.node;
        let g = byNode.get(node);
        if (!g) {
            g = { pos: node.getStart(sf), end: node.getEnd(), tools: c.root!.tools, vars: [], refs: refsOf(right(node), names, callers, sf), conds: [], condText: '', kinds: new Set() };
            byNode.set(node, g);
        }
        g.vars.push(c);
        for (const a of about(c)) {
            const said = judge(a.cond, c.name);
            if (!said) continue;
            // A field of the error is no content.
            const k = (said === 'weak' || said === 'named') && /\.error\b/.test(a.cond) && !/\.data\b|\b20\d\b/.test(a.cond) ? 'refusal' : said;
            owned.add(a.pos);
            g.conds.push(...a.node.arguments.slice(0, /^assert\.\w/.test(a.node.expression.getText(sf)) ? 2 : 1));
            g.condText += ` ; ${a.cond}`;
            g.kinds.add(k === 'named' && c.root !== c ? 'weak' : k);
        }
    }
    const groups = [...byNode.values()].sort((a, b) => a.pos - b.pos);
    const condRefs = new Map<Group, Refs>();
    const saysOf = (g: Group): Refs => {
        let r = condRefs.get(g);
        if (!r) {
            r = { paths: [], fields: new Set(), points: new Set(), args: new Set(), all: new Set(), props: new Set(), values: new Set() };
            for (const n of g.conds) { const x = refsOf(n, names, callers, sf); for (const k of ['all', 'values'] as const) for (const v of x[k]) r[k].add(v); }
            condRefs.set(g, r);
        }
        return r;
    };

    /** What the suite took out of the answer: the variables bound to it, and those set from them. */
    /** Every place a value is given a name: a declaration, an assignment, a push. */
    const bindings: TS.Node[] = [];
    const findBindings = (n: TS.Node): void => {
        if ((ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) || (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name))
            || (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'push')) bindings.push(n);
        ts.forEachChild(n, findBindings);
    };
    findBindings(sf);
    const productCache = new Map<Group, string[]>();
    const productsOf = (g: Group): string[] => {
        const before = productCache.get(g);
        if (before) return before;
        const out = new Set<string>();
        const vars = new Set<string>();
        const take = (n: TS.Node): void => { const u = unwrap(n); if (ts.isIdentifier(u) || ts.isPropertyAccessExpression(u)) out.add(names.canon(u)); };
        for (const v of g.vars) {
            const target = ts.isVariableDeclaration(v.node) ? v.node.name : ts.isBinaryExpression(v.node) ? v.node.left : undefined;
            if (!target) continue;
            const ids = ts.isIdentifier(target) ? [target] : ts.isObjectBindingPattern(target) ? target.elements.map(e => e.name).filter(ts.isIdentifier) : [];
            for (const id of ids) { const d = names.decl(id); if (d) { vars.add(d.id); if (id.text !== 'status') out.add(d.id); } }
        }
        const uses = (n: TS.Node): boolean => {
            if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) { const d = names.decl(n); if (d && vars.has(d.id)) return true; }
            return ts.forEachChild(n, c => uses(c) || undefined) ?? false;
        };
        for (const n of bindings) {
            if (n.getEnd() > g.pos) {
                if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && n.getStart(sf) > g.end && !/\bawait\b/.test(n.right.getText(sf)) && uses(n.right)) take(n.left);
                if (ts.isVariableDeclaration(n) && n.initializer && n.getStart(sf) > g.end && ts.isIdentifier(n.name) && !/\bawait\b/.test(n.initializer.getText(sf)) && uses(n.initializer)) { const d = names.decl(n.name); if (d) out.add(d.id); }
                if (ts.isCallExpression(n) && n.getStart(sf) > g.end && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'push' && n.arguments.some(uses)) take(n.expression.expression);
            }
        }
        productCache.set(g, [...out]);
        return productCache.get(g)!;
    };
    // The reads that no variable holds: an awaited helper that checks what it reads, a read inside an
    // assertion, and an assertion on state an outside stand-in recorded.
    const loose: Group[] = [];
    const taken = new Set(groups.filter(g => g.tools.length).flatMap(g => productsOf(g)));
    /** Does an assertion look at something other than what the writes answered? */
    const looksOutside = (cond: TS.Node): boolean => {
        const seen = (n: TS.Node): boolean => {
            if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
                const d = names.decl(n);
                if (d && !taken.has(d.id) && !taken.has(names.canon(n)) && !d.param && !(d.constant && d.init && ts.isStringLiteralLike(unwrap(d.init))) && ts.isPropertyAccessExpression(n.parent)) return true;
            }
            return ts.forEachChild(n, c => seen(c) || undefined) ?? false;
        };
        return seen(cond);
    };
    const single = (n: TS.Node, cond: string, kind: Kind, conds: TS.Node[]): Group => ({
        pos: n.getStart(sf), end: n.getEnd(), tools: [], vars: [], refs: refsOf(n, names, callers, sf), conds, condText: cond, kinds: new Set([kind]),
    });
    for (const h of helperCalls) if (input.checks(h.name) && !keysIn(h.text).length && !inFunction(h.node) && !groups.some(g => g.pos <= h.pos && h.pos <= g.end)) loose.push(single(h.node, h.text, 'weak', [h.node]));
    for (const a of asserts) {
        if (inFunction(a.node) || keysIn(a.cond).length) continue;
        const cond = a.node.arguments[0]!;
        const kind = /\b40\d\b|isError(?!\s*(?:===\s*false|!==\s*true))/.test(a.cond.replace(/!\s*\(?[\w.?]*isError/g, '')) ? 'refusal' : /=== ?20\d/.test(a.cond) ? 'strong' : 'weak';
        if (/\bawait\b/.test(a.cond) || (!owned.has(a.pos) && looksOutside(cond))) loose.push(single(cond, a.cond, kind, [cond]));
    }
    const reads = [...groups.filter(g => !g.tools.length && (inTest(g.pos) || !inFunction(g.vars[0]!.node)) && [...g.kinds].some(Boolean)), ...loose].sort((a, b) => a.pos - b.pos);

    const mentions = (set: Iterable<string>, product: string): boolean => {
        for (const s of set) {
            for (let at = s.indexOf(product); at >= 0; at = s.indexOf(product, at + 1)) if (!/[\w$]/.test(s[at + product.length] ?? ' ') && !/[\w$.]/.test(s[at - 1] ?? ' ')) return true;
        }
        return false;
    };

    const refusedOnly = (g: Group): boolean => g.kinds.has('refusal') && !g.kinds.has('strong');
    interface Subject { own: string[]; products: string[]; kind: 'create' | 'change' | 'removal' }
    const subjects = new Map<string, Subject>();
    const subjectOf = (g: Group, key = g.tools[0]!): Subject => {
        const known = subjects.get(`${g.pos} ${key}`);
        if (known) return known;
        const route = key.includes(' ') ? key.slice(key.indexOf(' ') + 1).split('/').filter(Boolean) : null;
        const path = route && g.refs.paths.find(p => p.length === route.length);
        const params = path ? path.filter((_, i) => /^\{/.test(route[i]!)).map(s => s.replace(/^⟦([^⟦]*)⟧$/, '$1')).filter(usable) : [];
        const last = params.at(-1);
        const removal = REMOVES.test(key) || destructive.has(key);
        const runs = RUNS.test(key);
        const fields = runs ? [] : [...g.refs.fields].filter(f => !params.includes(f));
        const points = runs ? [] : [...g.refs.points].filter(f => !params.includes(f));
        const args = runs ? [] : [...g.refs.args];
        let s: Subject;
        if (path && /^\{/.test(route!.at(-1)!) && last) s = { own: [last], products: [], kind: removal ? 'removal' : 'change' };
        else {
            const products = removal ? [] : productsOf(g);
            const create = !removal && !/^(?:PUT|PATCH) /.test(key) && !/_(?:set|update)$/.test(key);
            const named = [...new Set([...fields, ...args])];
            // What a create names is new here: a name an earlier write used is the place it goes into, or a value.
            // The name of an account says who, unless the write makes that account.
            const before = create ? groups.filter(w => w.end < g.pos && !refusedOnly(w)) : [];
            const isNew = (n: string): boolean => (OF_ACCOUNT.test(key) || !accounts.has(n))
                && !before.some(w => (w.tools.length > 0 && holds(w.refs.all, n)) || productsOf(w).some(p => mentions([n], p)));
            const own = (named.length || (create && products.length) ? named : points).filter(isNew);
            // A memory write of a key the suite wrote before is a change of it.
            const again = create && !own.length && /^(?:POST \/v1\/memory|aimeat_memory_write)$/.test(key) ? [...g.refs.fields] : [];
            s = again.length ? { own: again, products: [], kind: 'change' }
                : own.length ? { own, products: create ? products : [], kind: removal ? 'removal' : create ? 'create' : 'change' }
                : runs ? { own: [], products, kind: 'create' }
                    // `POST /v1/x` with no name in it, whose answer gives the id: a create known by its product alone.
                    : { own: last ? [last] : [], products: create ? products : [], kind: removal ? 'removal' : create && !last && products.length ? 'create' : 'change' };
        }
        subjects.set(`${g.pos} ${key}`, s);
        return s;
    };
    const shares = (g: Group, s: Subject): boolean => s.own.some(t => holds(g.refs.all, t)) || s.products.some(p => mentions(g.refs.all, p));
    const sameWay = (a: Group, b: Group): boolean => a.tools.some(t => b.tools.includes(t));
    /**
     * A 404 for a thing that is not there leaves nothing to read: a second removal of one thing, or a
     * name the suite calls missing and no other call makes.
     */
    const namesNothing = (g: Group, s: Subject): boolean => {
        if (!/\b404\b|\b410\b|NOT_FOUND|\.isError/.test(g.condText) || /\b40[13]\b|DENIED/.test(g.condText)) return false;
        if (s.kind === 'removal' && groups.some(w => w.end < g.pos && w.tools.length && !refusedOnly(w) && subjectOf(w).kind === 'removal' && shares(w, s))) return true;
        const names = [...g.refs.all].filter(t => NOWHERE.test(t));
        return names.some(t => !groups.some(w => w !== g && w.tools.length && !refusedOnly(w) && holds(w.refs.all, t)));
    };

    /** Does the read's assertion speak of what the write sent: a field it set, or a value? */
    const speaksOf = (read: Group, g: Group, own: string[]): boolean => {
        const said = saysOf(read);
        for (const p of g.refs.props) if (new RegExp(`\\.${p}\\b|\\b${p}\\b['"\`]?\\s*\\]`).test(read.condText)) return true;
        if (!NOT_LISTED.test(read.condText)) for (const v of g.refs.values) if (!own.some(t => v.includes(t) || t.includes(v)) && holds(said.values, v)) return true;
        // `POST /v1/x/{id}/start` sends nothing: a read of that very thing, checked for its state.
        return !g.refs.props.size && STATE_FIELD.test(read.condText) && read.refs.paths.some(p => own.some(o => holds([p.at(-1) ?? ''], o)));
    };

    /** Does an assertion of the read name the thing outside a negated lookup? */
    const foundIn = (o: Group, s: Subject): boolean => o.conds.some(n => {
        if (NOT_LISTED.test(n.getText(sf))) return false;
        const said = refsOf(n, names, callers, sf).all;
        return s.own.some(t => holds(said, t)) || s.products.some(p => mentions(said, p));
    });

    const proofFor = (g: Group, key: string, cls: 'success' | 'refusal'): Proof | null => {
        const s = subjectOf(g, key);
        const later = (o: Group): boolean => o.pos > g.end;
        const between = (o: Group): Group[] => groups.filter(w => w !== g && w.tools.length && w.pos > g.end && w.pos < o.pos && !refusedOnly(w));

        for (const o of reads) {
            if (!later(o)) continue;
            // A longer name that holds this one (`apps.${file}.tools`) is another record; `name#owner` and `name::author` are this one.
            const byCall = s.own.some(t => (s.kind === 'create' ? o.refs.all.has(t) || [...o.refs.all].some(x => x.startsWith(t) && /^(?:#|::)/.test(x.slice(t.length))) : holds(o.refs.all, t)))
                || s.products.some(p => mentions(o.refs.all, p));
            const said = saysOf(o);
            const byWord = s.own.some(t => holds(said.all, t)) || s.products.some(p => mentions(said.all, p));
            if (!byCall && !byWord) continue;
            const refused = o.kinds.has('refusal');
            const missing = refused && (/\b404\b|\b410\b|NOT_FOUND/.test(o.condText) || (byCall && /\.isError/.test(o.condText) && !/\b40[13]\b|DENIED/.test(o.condText)));
            if (refused && !missing) continue;
            const content = o.kinds.has('weak') || o.kinds.has('named');
            const absent = ABSENT.test(o.condText);
            if (cls === 'refusal') {
                if (between(o).some(w => shares(w, s))) continue;
                const ok = s.kind === 'removal' ? (byCall || LISTED.test(o.condText)) && (o.kinds.has('strong') || content) && !o.kinds.has('refusal')
                    : s.kind === 'create' ? missing || (absent && byWord) || (content && speaksOf(o, g, s.own))
                        // An upsert that was refused: the thing is not there, and nothing made it before.
                        : missing ? key.startsWith('PUT ') && !s.own.some(t => accounts.has(t) || groups.some(w => w.end < g.pos && !refusedOnly(w) && ((w.tools.length > 0 && holds(w.refs.all, t)) || productsOf(w).some(p => mentions([t], p)))))
                            : content && speaksOf(o, g, s.own);
                if (ok) return { form: 'later-read', pos: o.pos };
                continue;
            }
            if (between(o).some(w => sameWay(w, g) && shares(w, s))) continue;
            const ok = s.kind === 'removal' ? absent || missing
                : o.kinds.has('refusal') ? false
                    // A list the thing is NOT in shows nothing of a create, whatever its status.
                    : s.kind === 'create' ? (byCall && (o.kinds.has('strong') || content)) || (byWord && content && !(absent && !o.kinds.has('strong')) && foundIn(o, s))
                        : content && speaksOf(o, g, s.own);
            if (ok) return { form: 'later-read', pos: o.pos };
        }
        if (cls === 'refusal') return namesNothing(g, s) ? { form: 'names-nothing', pos: g.pos } : null;

        for (const o of groups) {
            if (!later(o) || !o.tools.length) continue;
            if (refusedOnly(o)) {
                if (!shares(o, s) || between(o).some(w => sameWay(w, g) && shares(w, s))) continue;
                // A change on one route and a bare 409 on another prove nothing: the second may be about its own input.
                const byState = s.kind === 'change' && !sameWay(o, g) ? STATE_NAMED : STATE_REFUSAL;
                // A version conflict is about the number this call sent, not about what the earlier one stored.
                if ((byState.test(o.condText) && !/VERSION_CONFLICT|STALE/.test(o.condText)) ||(s.kind === 'removal' && /\b404\b|NOT_FOUND/.test(o.condText))) return { form: 'later-refusal', pos: o.pos };
                continue;
            }
            if (s.kind !== 'create' || !o.kinds.has('strong')) continue;
            if (s.products.some(p => mentions(o.refs.all, p))) return { form: 'product-used', pos: o.pos };
            const way = o.tools[0]!;
            if (!sameWay(o, g) && !/^PUT /.test(way) && !/_(?:set|write|create|save)$/.test(way)) {
                const acts = o.refs.args.size ? [...o.refs.args] : /\{/.test(way) ? o.refs.paths.flat().map(x => x.replace(/^⟦([^⟦]*)⟧$/, '$1')) : way.includes(' ') ? [] : subjectOf(o).own;
                if (acts.some(t => s.own.includes(t))) return { form: 'named-used', pos: o.pos };
            }
        }
        // A credential the write gave: a later read that succeeds with it.
        if (s.products.length) {
            const o = reads.find(r => later(r) && r.kinds.has('strong') && s.products.some(p => mentions(r.refs.all, p)));
            if (o) return { form: 'product-used', pos: o.pos };
        }
        if (s.kind === 'removal') {
            const test = blocks.filter(b => b.start <= g.pos && g.pos <= b.end).at(-1);
            const cleans = !!test && CLEANS_UP.test(test.title ?? '');
            const rest = groups.filter(o => test && o.pos > test.start && o.tools.length);
            if ((cleans || (key === 'DELETE /v1/owners/{name}' && !rest.some(o => o.pos <= test!.end && refusedOnly(o))))
                && rest.length && rest.every(o => o.tools.every(t => REMOVES.test(t) || destructive.has(t)))) return { form: 'teardown', pos: g.pos };
        }
        return null;
    };

    // ── A write inside a suite helper, used up inside it ──
    const helpers = new Map<string, TS.Node>();
    const findHelpers = (n: TS.Node): void => {
        if (ts.isFunctionDeclaration(n) && n.name && n.body && !/\btest\(/.test(n.body.getText(sf))) helpers.set(n.name.text, n.body);
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) helpers.set(n.name.text, n.initializer.body);
        ts.forEachChild(n, findHelpers);
    };
    findHelpers(sf);
    /** The writes of `key` in the body of the helper this statement calls. */
    const innerWrites = (g: Group, key: string): Array<{ body: TS.Node; w: Group }> => {
        const text = sf.text.slice(g.pos, g.end);
        const out: Array<{ body: TS.Node; w: Group }> = [];
        for (const [name, body] of helpers) {
            if (!new RegExp(`(?<![\\w$.])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`).test(text)) continue;
            for (const w of groups) if (w.tools.includes(key) && w.pos >= body.getStart(sf) && w.end <= body.getEnd()) out.push({ body, w });
        }
        return out;
    };
    const refsCache = new Map<TS.Node, Refs>();
    const refsAt = (n: TS.Node): Refs => {
        if (!refsCache.has(n)) refsCache.set(n, refsOf(n, names, callers, sf));
        return refsCache.get(n)!;
    };
    /** Is what an inner write answered an argument of a later call or connection in the same helper? */
    const usedInside = ({ body, w }: { body: TS.Node; w: Group }): boolean => {
        // A helper that takes away what it made itself: a fixture gone, not the subject.
        if (w.tools.every(t => REMOVES.test(t) || destructive.has(t))
            && groups.some(m => m.pos >= body.getStart(sf) && m.end < w.pos && m.tools.length && productsOf(m).some(p => mentions(w.refs.all, p)))) return true;
        const products = productsOf(w);
        const find = (n: TS.Node): boolean => {
            if ((ts.isAwaitExpression(n) || ts.isNewExpression(n)) && n.getStart(sf) > w.end && products.some(p => mentions(refsAt(n).all, p))) return true;
            return ts.forEachChild(n, c => find(c) || undefined) ?? false;
        };
        return find(body);
    };

    // ── A call that runs something: what it answers is what it delivers ──
    const runsOnly = (g: Group): boolean => {
        if (!g.tools.every(k => RESULT.test(k))) return false;
        const call = sf.text.slice(g.pos, g.end);
        if (g.tools.includes('POST /v1/federation/route') && !/method:\s*'GET'/.test(call)) return false;
        const acts = [...g.refs.args, ...g.refs.paths.map(p => p.at(-1)!), ...[...call.matchAll(/\b(?:op|action|action_id|tool|capability):\s*'([^']+)'/g)].map(m => m[1]!)];
        if (acts.some(a => WRITING.test(a))) return false;
        for (const a of acts) {
            const at = source.search(new RegExp(`actions/${a.replace(/[^\w-]/g, '')}\\.js['"]?\\s*:`));
            if (at >= 0 && CTX_WRITE.test(scriptAt(at))) return false;
        }
        return CONTENT.test(g.condText.replace(/\??\.(?:status|ok|isError|error|message|code)\b/g, ''));
    };
    /** The source of an inline extension script: the literal after the key, or the constant it names. */
    const scriptAt = (at: number): string => {
        const rest = source.slice(at, at + 4000);
        const name = /^[^:]*:\s*([A-Za-z_$][\w$]*)\s*[,}]/.exec(rest)?.[1];
        const from = name ? source.search(new RegExp(`\\b${name}\\s*=`)) : at;
        const text = source.slice(from, from + 4000);
        const open = text.indexOf('`');
        return open < 0 ? text.slice(0, text.indexOf('\n')) : text.slice(open, text.indexOf('`', open + 1));
    };

    return (c, cls, key) => {
        const g = byNode.get(c.root!.node);
        if (!g) return null;
        const inner = innerWrites(g, key);
        if (cls === 'success' && inner.length && inner.every(usedInside)) return { form: 'product-used', pos: inner[0]!.w.pos };
        if (cls === 'success' && runsOnly(g)) return { form: 'answer-is-result', pos: g.pos };
        for (const k of inner.length ? [key] : g.tools) { const p = proofFor(g, k, cls); if (p) return p; }
        return null;
    };
}
