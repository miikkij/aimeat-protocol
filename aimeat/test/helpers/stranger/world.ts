/**
 * @file test/helpers/stranger/world.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The people of the stranger suites and the calls they make: alice, who owns the closed
 *   things, and the strangers who ask about them (bob in person, carol's agent over REST and MCP, and a
 *   caller signed out). One world per suite. PAPER_WORLD has the same shape and no node behind it: the
 *   check scripts/check-stranger-questions.ts asks a kind which routes and tools it takes without a node.
 * @structure World · openWorld · PAPER_WORLD
 * @usage const w = await openWorld('sb'); await w.post('/v1/boards', w.alice.token, { name: 'x' });
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3), out of test/e2e-stranger-answers.ts.
 */
import { registerOwner, type RegisteredOwner } from '../owner-login.js';
import { makeAgent, openSession, type McpAgent, type McpSession } from '../mcp-session.js';
import { assert, BASE, json, type JsonResponse } from '../harness.js';
import { toolsOf, type Tool } from '../stranger-pairs.js';

/** Every permission the pairs' tools ask, so a missing one is never what makes two answers alike. */
export const STRANGER_SCOPES = ('memory:read memory:write memory:delete skills:write storage:read storage:write catalogue:read social:read social:write '
    + 'messages:send messages:read contacts:read knowledge:read packages:write packages:publish packages:read agent:read organism:rows '
    + 'task:read task:write workflow:read workflow:write work:request ai:use ext:invoke mcp:use provenance:write share:manage exchange:read '
    + 'exchange:write secrets:manage publish:public organism:read organism:invite organism:join organism:write finance:read signals:read '
    + 'company:read company:write app:write consent:groups consent:manage cortex:write').split(' ');

export interface World {
    /** Digits that make this run's names its own. */
    S: string;
    /** A word that stands in the text of every closed thing and nowhere else, so a list that shows one is found. */
    word: string;
    nodeId: string;
    operator: RegisteredOwner;
    alice: RegisteredOwner;
    bob: RegisteredOwner;
    carol: RegisteredOwner;
    dave: RegisteredOwner;
    aliceAgent: McpAgent;
    carolAgent: McpAgent;
    carolMcp: McpSession;
    /** The tools carol's agent is offered. */
    tools: Tool[];
    /** `alice@<node>`. */
    aliceAt: string;
    /** What one kind made and another part of the suite needs (the organism around a workspace, for one). */
    memo: Map<string, string>;
    get(path: string, token?: string): Promise<JsonResponse>;
    send(path: string, token: string | undefined, body?: unknown, method?: string): Promise<JsonResponse>;
    /** A setup call: it must succeed, and answers its data. */
    post(path: string, token: string, body: unknown, method?: string): Promise<any>;
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const get: World['get'] = (path, token) => json(path, token ? { headers: bearer(token) } : {});
const send: World['send'] = (path, token, body, method = 'POST') =>
    json(path, { method, headers: token ? bearer(token) : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const post: World['post'] = async (path, token, body, method = 'POST') => {
    const r = await send(path, token, body, method);
    assert(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data;
};

/** Make the accounts, the two agents and carol's MCP session. `prefix` is two letters of the suite's own. */
export async function openWorld(prefix: string): Promise<World> {
    const S = String(Date.now()).slice(-7);
    const operator = await registerOwner(BASE, `${prefix}o${S}`);
    const alice = await registerOwner(BASE, `${prefix}a${S}`);
    const bob = await registerOwner(BASE, `${prefix}b${S}`);
    const carol = await registerOwner(BASE, `${prefix}c${S}`);
    const dave = await registerOwner(BASE, `${prefix}d${S}`);
    const nodeId: string = (await json('/v1/info')).body?.node ?? '';
    const aliceAgent = await makeAgent(BASE, alice, STRANGER_SCOPES);
    const carolAgent = await makeAgent(BASE, carol, STRANGER_SCOPES);
    const carolMcp = await openSession(BASE, carolAgent.token);
    return {
        S, word: `quillfern${S}`, nodeId, operator, alice, bob, carol, dave, aliceAgent, carolAgent, carolMcp,
        tools: await toolsOf(carolMcp), aliceAt: `${alice.name}@${nodeId}`, memo: new Map(), get, send, post,
    };
}

const paperOwner = (name: string) => ({ name, ghii: `${name}@node-id`, token: name }) as unknown as RegisteredOwner;
const paperAgent = (name: string, owner: string) => ({ name, gaii: `${name}#${owner}@node-id`, token: name }) as unknown as McpAgent;
const noNode = async (): Promise<never> => { throw new Error('PAPER_WORLD has no node: only under, params, query, body and args may be asked of a kind here'); };

/** The world without a node, for asking a kind what it takes. */
export const PAPER_WORLD: World = {
    S: '0', word: 'word', nodeId: 'node-id', operator: paperOwner('operator'), alice: paperOwner('alice'), bob: paperOwner('bob'),
    carol: paperOwner('carol'), dave: paperOwner('dave'), aliceAgent: paperAgent('helper', 'alice'), carolAgent: paperAgent('helper', 'carol'),
    carolMcp: {} as McpSession, tools: [], aliceAt: 'alice@node-id', memo: new Map(), get: noNode, send: noNode, post: noNode,
};
