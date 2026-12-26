/**
 * @file test/helpers/stranger/kind.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One kind of closed thing in the stranger suites, and the test that asks about it. A kind
 *   says how alice makes one, which routes of the contract and which tools take it, and how alice reads
 *   it. askKind makes one, has every stranger ask each question twice (alice's id, and an id nobody has),
 *   and fails when the two answers differ or when alice's thing is not as it was.
 *
 *   THE CONTROL. Two equal answers prove nothing when the question never reached the thing: a malformed
 *   reference answered 400 for both ids and the skill pair was green for a day. So alice asks the same
 *   questions, and hers must tell the two ids apart: the reads in askKind, the writes in askWritesAsOwner
 *   at the end of the suite, because they spend the thing. A question that cannot tell them apart, even
 *   for its owner, is listed on the kind with the reason (`blind`).
 *
 *   What a question may still tell apart is listed on the kind with the reason (`designed`), and an
 *   entry that no longer differs fails the test, so the list cannot outlive its reason.
 * @structure Made · Kind · pick · askKind · askKinds · askWritesAsOwner
 * @usage await askKinds(w, moneyKinds); await askWritesAsOwner(w, moneyKinds);   STRANGER_KINDS=board,skill keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3), out of test/e2e-stranger-answers.ts; `read` is new:
 *     alice's thing is read before the strangers' calls and after them.
 */
import { assert, test } from '../harness.js';
import { contract, masked, mcpPairs, operationsUnder, resourcePair, restPairs, told, type Difference, type Fill, type Operation } from '../stranger-pairs.js';
import type { World } from './world.js';

/** The closed thing's id, an id of the same form nobody has, and the other forms to mask. */
export interface Made { real: string; made: string; also?: string[] }

export interface Kind {
    name: string;
    /** The closed thing sits in something public of alice's, so her name is in the node's lists. */
    inPublic?: true;
    /** Make the closed thing. Its text holds `w.word`; its id does not have to. */
    make: (w: World) => Promise<Made>;
    /** The operations of the contract that take the kind, and the parameters that name it. */
    under: (path: string, method: string) => boolean;
    params: (w: World, id: string) => Record<string, string>;
    query?: (w: World, id: string) => Record<string, string>;
    body?: (w: World, id: string) => Record<string, unknown>;
    /** What one operation is asked with, keyed `POST /v1/x/{id}/y`: a body its handler accepts, the id of a part. */
    fill?: (w: World, id: string) => Record<string, Fill>;
    /** The tool arguments that name the kind, or null when the tool does not take it. */
    args: (w: World, props: Record<string, any>, id: string, tool: string) => Record<string, unknown> | null;
    /** The address of the kind's MCP resource, when it has one. */
    uri?: (w: World, id: string) => string;
    /** The address where alice reads the thing, asked before the strangers and after them. */
    read: (w: World, id: string) => string;
    /** Questions that answer alice the same for both ids, and why (`GET /v1/x/{id}/y`). */
    blind?: Array<{ what: RegExp; why: string }>;
    /** What tells the two apart on purpose, and why. */
    designed?: Array<{ what: RegExp; why: string }>;
}

/** The arguments of `names` that the tool has, each with the id, or null when it has none of them. */
export function pick(props: Record<string, any>, id: string, names: string[]): Record<string, unknown> | null {
    const out: Record<string, unknown> = {};
    for (const n of names) if (n in props) out[n] = id;
    return Object.keys(out).length ? out : null;
}

/** Tools whose answer is about the caller's own past calls, so it changes from one call to the next. */
const ABOUT_THE_CALLER = new Set(['aimeat_trail_list', 'aimeat_appdev_pitfall_report']);

const pairOf = (w: World, k: Kind, ids: Made) => ({
    ...ids, params: (id: string) => k.params(w, id),
    ...(k.query ? { query: (id: string) => k.query!(w, id) } : {}), ...(k.body ? { body: (id: string) => k.body!(w, id) } : {}),
    ...(k.fill ? { fill: (id: string) => k.fill!(w, id) } : {}),
});

/** Fails on the questions of `ops` that answer alice the same for her thing and for a made-up one, and on a stale `blind`. */
async function mustTellApart(w: World, k: Kind, ids: Made, ops: Operation[]): Promise<void> {
    const seen = new Set((await restPairs(ops, { ...pairOf(w, k, ids), token: w.alice.token })).map((d) => d.what));
    const same = ops.map((o) => `${o.method} ${o.path}`).filter((what) => !seen.has(what));
    const open = same.filter((what) => !k.blind?.some((b) => b.what.test(what)));
    assert(open.length === 0, `the question does not reach alice's own thing, so a stranger's equal answers prove nothing:\n      ${open.join('\n      ')}`);
}

/** What each kind made, for the writes at the end. */
const made = new Map<string, Made>();

async function askKind(w: World, k: Kind): Promise<void> {
    const ids = await k.make(w);
    assert(ids.real !== ids.made, `the made-up id is alice's own: ${ids.real}`);
    made.set(k.name, ids);
    const asAlice = async () => {
        const r = await w.get(k.read(w, ids.real), w.alice.token);
        assert(r.status === 200, `alice reads her own: ${r.status} ${JSON.stringify(r.body?.error)}`);
        return masked(r.text, []);
    };
    const before = await asAlice();
    const ops = operationsUnder(contract(), k.under);
    assert(ops.length > 0, 'the contract has no operation for this kind');
    const pair = pairOf(w, k, ids);
    const found: Difference[] = [];
    // The three ask at the same time: none of them can change what another one is told.
    const strangers = [['person', w.bob.token], ['agent', w.carolAgent.token], ['signed out', undefined]] as const;
    const asked = await Promise.all(strangers.map(([, token]) => restPairs(ops, { ...pair, ...(token ? { token } : {}) })));
    asked.forEach((d, i) => found.push(...d.map((x) => ({ ...x, what: `${strangers[i]![0]}: ${x.what}` }))));
    const r = await mcpPairs(w.carolMcp, w.tools, { ...ids, args: (t, id) => k.args(w, t.inputSchema.properties ?? {}, id, t.name), skip: (n) => ABOUT_THE_CALLER.has(n) });
    found.push(...r.differences.map((x) => ({ ...x, what: `agent over MCP: ${x.what}` })));
    if (k.uri) found.push(...await resourcePair(w.carolMcp, (id) => k.uri!(w, id), ids));
    const open = found.filter((d) => !k.designed?.some((x) => x.what.test(d.what)));
    console.log(`    ${ops.length} operations by three strangers, ${r.asked} tool questions, ${open.length} differences, ${found.length - open.length} by design`);
    assert(open.length === 0, told(open));
    for (const x of k.designed ?? []) assert(found.some((d) => x.what.test(d.what)), `nothing differs any more for ${x.what}: take the exception away`);
    const after = await asAlice();
    assert(after === before, `a stranger changed it\n        before: ${before.slice(0, 600)}\n        after:  ${after.slice(0, 600)}`);
    await mustTellApart(w, k, ids, ops.filter((o) => o.method === 'GET'));
}

/** One test per kind. */
export async function askKinds(w: World, kinds: Kind[]): Promise<void> {
    const only = process.env.STRANGER_KINDS?.split(',');
    for (const k of kinds) {
        if (only && !only.includes(k.name)) continue;
        await test(`A closed one and a made-up one are one answer: ${k.name}`, () => askKind(w, k));
    }
}

/**
 * The control of the writes: alice asks each one for her own thing and for a made-up one, and is answered
 * differently. Last in a suite, because it changes and then deletes what the kinds made: the deletes come
 * after the other writes, the longest address first, so a part goes before the thing it belongs to.
 */
export async function askWritesAsOwner(w: World, kinds: Kind[]): Promise<void> {
    for (const k of kinds) {
        const ids = made.get(k.name);
        if (!ids) continue;
        const writes = operationsUnder(contract(), k.under).filter((o) => o.method !== 'GET')
            .sort((a, b) => Number(a.method === 'DELETE') - Number(b.method === 'DELETE') || (a.method === 'DELETE' ? b.path.length - a.path.length : 0));
        if (writes.length) await test(`Alice's own writes reach her thing: ${k.name}`, () => mustTellApart(w, k, ids, writes));
    }
}
