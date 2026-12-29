/**
 * @file test/helpers/stranger/kinds-core-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kinds organism and workspace of test/helpers/stranger/kinds-core.ts, with a workspace
 *   that has something in every part: a page and an HTML page, two records, a row with a kept revision,
 *   comments, a member's suggestion that waits, an engagement and a member with a role.
 *
 *   WHY SO MUCH. A workspace nobody has answers its owner like an empty one, so with an empty workspace
 *   every question about it was equal for everybody, and the equal answers of the strangers proved nothing.
 *
 *   dave is the member who wrote some of it. He is a stranger in no question of these two kinds.
 * @structure CLOSED · makeOrganism · fillWorkspace · workspaceFill · organismKinds
 * @usage import { organismKinds } from './kinds-core-organism.js';
 * @version-history
 *   2026-12-29 -- The kind `followed page of a workspace` (/v1/workspace-follows).
 *   2026-12-26 -- Initial (consumer accounts phase 3): out of kinds-core.ts, and the workspace has content.
 */
import { randomUUID } from 'node:crypto';
import type { Fill } from '../stranger-pairs.js';
import { pick, type Kind } from './kind.js';
import type { World } from './world.js';

/** An organism nobody is told of. */
export const CLOSED = { join_policy: 'invite_only', visibility: 'private' };

/** An organism of alice's, and its id. */
export const makeOrganism = async (w: World, name: string, more: Record<string, unknown>): Promise<string> =>
    (await w.post('/v1/organisms', w.alice.token, { name, description: w.word, type: 'project', ...more })).organism.id;

const SPACES = [
    { name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' },
    { name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', mode: 'records' },
    { name: 'log', schemaRef: 'schema:log@1', namespace: 'ops.log', backing: 'rows', writeRole: 'member', mode: 'records', indexOn: ['stream'] },
];

/** The ids of the parts of one filled workspace. */
interface Parts { ws: string; comment: string; revision: string; suggestion: string; extension: string }

/** A workspace of alice's in `org`, where dave is a contributor, with something in every part. Its parts go to the memo as `key`. */
async function fillWorkspace(w: World, org: string, key: string): Promise<Parts> {
    const at = `/v1/organisms/${org}`;
    const alice = w.alice.token;
    const { ws } = await w.post(`${at}/workspaces`, alice, { name: `Closed work ${w.word}`, readme: `About ${w.word}`, manifest: { objectTypes: SPACES } });
    const draft = (token: string, space: string, id: string, value: Record<string, unknown>) =>
        w.post(`${at}/workspace/drafts`, token, { ws, space, id, value: { id, title: `${id} ${w.word}`, ...value } });
    // `must_read` names a page that is not there, so the scan of dangling references finds something.
    await draft(alice, 'note', 'doc-1', { markdown: `# Page\n\n${w.word}\n\n## Tests\n\n- one\n`, must_read: ['doc-gone'] });
    await draft(alice, 'note', 'page-1', { html: `<!doctype html><html><body><p>${w.word}</p></body></html>` });
    await draft(alice, 'task', 't1', { note: w.word });
    await draft(alice, 'task', 't2', { note: w.word });
    await w.post(`${at}/workspace/records/publish`, alice, { ws, namespace: 'shared.notes', instances: ['doc-1', 'page-1'] });
    await w.post(`${at}/workspace/records/publish`, alice, { ws, namespace: 'shared.tasks', instances: ['t1', 't2'] });
    await draft(alice, 'note', 'doc-1', { markdown: `# Page\n\n${w.word} again\n\n## Tests\n\n- one\n`, must_read: ['doc-gone'] });
    const { comment } = await w.post(`${at}/comments`, alice, { ws, space: 'task', instance_id: 't1', body: w.word });
    await w.post(`${at}/workspace/engagements`, alice, { ws, agent: w.aliceAgent.gaii, contract: 'research' });

    // dave is a member with a contributor's role: his write over alice's row is what keeps a revision, and his new space waits.
    await w.post(`${at}/members`, alice, { ghii: w.dave.name });
    await w.post(`${at}/workspace-access/grant`, alice, { ws, grantee: w.dave.name, role: 'contributor' });
    const rows = `${at}/workspace/rows/log`;
    await w.post(`${rows}?ws=${ws}`, alice, { row_id: 'r1', body: { stream: 'a', msg: w.word } });
    await w.post(`${rows}?ws=${ws}`, w.dave.token, { row_id: 'r1', body: { stream: 'a', msg: `${w.word} by dave` } });
    const { revisions } = (await w.get(`${rows}/r1/revisions?ws=${ws}`, alice)).body.data;
    await w.post(`${at}/workspace?ws=${ws}`, alice, { member_changes: 'suggest' }, 'PUT');
    const waits = await w.post(`${at}/workspace/spaces?ws=${ws}`, w.dave.token, { spaces: [{ name: 'later', namespace: 'shared.later', mode: 'document' }] });

    // A share that opens nothing: its state is the owner's to read, and the workspace stays closed.
    await w.post(`${at}/workspace/share?ws=${ws}`, alice, { access: 'account' }, 'PUT');

    const extension = `stext${w.S}`;
    if (!w.memo.has('extension')) {
        await w.post('/v1/extensions', alice, {
            manifest: JSON.stringify({
                metadata: { name: extension, version: '1.0.0', description: 'stranger e2e', author: 'e2e' },
                actions: [{ id: 'noop', method: 'POST', path: '/noop', script: 'noop' }],
                limits: { timeout_ms: 8000, max_api_calls: 5 }, workspace: { read: true, write: true },
            }),
            scripts: { noop: 'export default async function(ctx, input){ return { ok: true }; }' },
        });
        w.memo.set('extension', extension);
    }
    const parts: Parts = { ws, comment: comment.id, revision: revisions[0].revisionId, suggestion: waits.suggestion.id, extension };
    w.memo.set(key, JSON.stringify(parts));
    return parts;
}

const partsOf = (w: World, key: string): Parts =>
    JSON.parse(w.memo.get(key) ?? '{"ws":"none","comment":"none","revision":"none","suggestion":"none","extension":"none"}') as Parts;

const SHARE_PASSWORD = 'Stranger-share-2026';

/** What each operation on a workspace is asked with, for the workspace `ws`: the parts are those of the filled one. */
function workspaceFill(w: World, ws: string, p: Parts): Record<string, Fill> {
    const at = '/v1/organisms/{id}';
    const row = { params: { space: 'log', rowId: 'r1' } };
    const page = (docId: string) => ({ params: { space: 'note', docId }, query: { ws } });
    const thread = { ws, space: 'task', instance_id: 't1' };
    return {
        [`PUT ${at}/workspace`]: { body: { name: `Renamed ${w.word}` } },
        [`POST ${at}/workspace/spaces`]: { body: { spaces: [{ name: 'extra', namespace: 'shared.extra', mode: 'document' }] } },
        [`POST ${at}/workspace/spaces/{space}/extensions`]: { params: { space: 'task' }, body: { add: [`${w.alice.name}/${p.extension}`] } },
        [`PUT ${at}/workspace/sections/{space}`]: { params: { space: 'note' }, body: { sections: [{ id: 's1', title: 'First', docs: ['doc-1'] }] } },
        [`POST ${at}/workspace/suggestions/{sid}`]: { params: { sid: p.suggestion } },
        [`POST ${at}/workspace/drafts`]: { body: { ws, space: 'note', id: 'doc-2', value: { id: 'doc-2', title: 'Two', markdown: 'Two.' } } },
        [`POST ${at}/workspace/engagements`]: { body: { ws, agent: w.aliceAgent.gaii, contract: 'second' } },
        [`POST ${at}/workspace/engagements/retire`]: { body: { ws, agent: w.aliceAgent.gaii, contract: 'research' } },
        [`POST ${at}/workspace/records/publish`]: { body: { ws, namespace: 'shared.notes', instances: ['doc-1'] } },
        [`POST ${at}/workspace/records/delete`]: { body: { ws, namespace: 'shared.tasks', ids: ['t2'] } },
        // In force for the control alone: a stranger may not set it, and alice sets it before she asks for the token.
        [`PUT ${at}/workspace/share`]: { body: { public: true, access: 'password', password: SHARE_PASSWORD } },
        [`POST ${at}/workspace/share/unlock`]: { body: { ws, password: SHARE_PASSWORD } },
        [`GET ${at}/workspace/public/document`]: { query: { ws, type: 'note', id: 'doc-1' } },
        [`GET ${at}/workspace/rows/{space}`]: row,
        [`GET ${at}/workspace/rows/{space}/stats`]: row,
        [`GET ${at}/workspace/rows/{space}/{rowId}`]: row,
        [`GET ${at}/workspace/rows/{space}/{rowId}/revisions`]: row,
        [`POST ${at}/workspace/rows/{space}`]: { ...row, body: { row_id: 'r2', body: { stream: 'a', msg: 'two' } } },
        [`POST ${at}/workspace/rows/{space}/{rowId}/revisions/{revisionId}/restore`]: { params: { ...row.params, revisionId: p.revision } },
        [`DELETE ${at}/workspace/rows/{space}/{rowId}`]: row,
        [`DELETE ${at}/workspace/rows/{space}`]: { ...row, query: { ws, before: '2999-01-01T00:00:00.000Z' } },
        [`POST ${at}/workspace/documents/{space}/{docId}/append`]: page('doc-1'),
        [`POST ${at}/workspace/documents/{space}/{docId}/section`]: { ...page('doc-1'), body: { section: 'Tests', markdown: '## Tests\n\n- two' } },
        [`POST ${at}/workspace/documents/{space}/{docId}/frame`]: page('page-1'),
        [`POST ${at}/workspace/documents/{space}/{docId}/opened`]: page('doc-1'),
        [`GET ${at}/comments`]: { query: thread },
        [`POST ${at}/comments`]: { body: { ...thread, body: 'Another.' } },
        [`POST ${at}/comments/batch`]: { body: { instances: [thread] } },
        [`DELETE ${at}/comments/{commentId}`]: { params: { commentId: p.comment }, query: thread },
    };
}

/** What a tool that takes a workspace is asked with beside its id, so that the question reaches a part. */
function workspaceArgs(props: Record<string, any>, tool: string, p: Parts): Record<string, unknown> {
    const rows = tool.includes('_rows_');
    const all: Record<string, unknown> = {
        space: rows ? 'log' : tool.includes('comment') ? 'task' : 'note', namespace: 'shared.notes', instance_id: 't1', comment_id: p.comment,
        row_id: 'r1', revision_id: p.revision, suggestion_id: p.suggestion, id: tool.includes('_doc_') || tool.includes('publish') || tool.includes('revert') ? 'doc-1' : undefined, doc_id: 'doc-1',
    };
    return Object.fromEntries(Object.entries(all).filter(([k, v]) => v !== undefined && k in props && typeof props[k]?.type === 'string' && props[k].type === 'string'));
}

const publicOrg = (w: World) => w.memo.get('publicOrg') ?? 'none';
/** What a follow names beside the workspace: a page alice follows. */
const followedPage = (w: World) => ({ organism_id: w.memo.get('followedOrg') ?? 'none', space: 'note', instance_id: 'doc-1' });
const NOT_SHARED = 'It answers only what the workspace shares with everybody, and a closed one shares nothing, so its owner gets the answer of a missing one too.';

export const organismKinds: Kind[] = [
    {
        name: 'organism',
        make: async (w) => {
            const id = await makeOrganism(w, `Closed ${w.word}`, CLOSED);
            await fillWorkspace(w, id, 'closedOrgParts');
            return { real: id, made: randomUUID() };
        },
        // The share password is asked by the kind workspace: its limit is ten calls in fifteen minutes from one address.
        under: (p) => (p.startsWith('/v1/organisms/{id}') && !p.endsWith('/share/unlock')) || p === '/v1/knowledge/organism/{id}',
        params: (_w, id) => ({ id }), query: (w) => ({ ws: partsOf(w, 'closedOrgParts').ws }), uri: (_w, id) => `aimeat://organisms/${id}`,
        fill: (w) => { const p = partsOf(w, 'closedOrgParts'); return workspaceFill(w, p.ws, p); },
        args: (w, props, id, tool) => {
            const a = pick(props, id, ['organism_id', 'organism', 'org', 'org_id']);
            const p = partsOf(w, 'closedOrgParts');
            return a && { ...a, ...pick(props, p.ws, ['workspace_id', 'ws', 'workspace']), ...workspaceArgs(props, tool, p) };
        },
        read: (_w, id) => `/v1/organisms/${id}`,
        blind: [{ what: /^GET \/v1\/organisms\/\{id\}\/workspace\/public\//, why: NOT_SHARED }],
    },
    {
        name: 'workspace', inPublic: true,
        make: async (w) => {
            const org = await makeOrganism(w, `Listed ${w.S}`, { join_policy: 'open', visibility: 'public', description: 'x' });
            w.memo.set('publicOrg', org);
            const { ws } = await fillWorkspace(w, org, 'workspaceParts');
            return { real: ws, made: `ws-${ws.slice(3).split('').reverse().join('')}` };
        },
        // The list of the workspaces and the import name an organism and no workspace: the kind organism asks them.
        under: (p) => (p.startsWith('/v1/organisms/{id}/workspace') && !/\/workspace(s|\/import)$/.test(p)) || p.startsWith('/v1/organisms/{id}/comments'),
        params: (w) => ({ id: publicOrg(w) }), query: (_w, id) => ({ ws: id }), body: (_w, id) => ({ ws: id, workspace: id, workspace_id: id }),
        fill: (w, id) => workspaceFill(w, id, partsOf(w, 'workspaceParts')),
        args: (w, props, id, tool) => {
            const a = pick(props, id, ['workspace_id', 'ws', 'workspace']);
            return a && { ...a, ...pick(props, publicOrg(w), ['organism_id', 'organism']), ...workspaceArgs(props, tool, partsOf(w, 'workspaceParts')) };
        },
        read: (w, id) => `/v1/organisms/${publicOrg(w)}/workspace?ws=${id}`,
        blind: [
            { what: /^GET \/v1\/organisms\/\{id\}\/workspace\/public\//, why: NOT_SHARED },
            { what: /^POST \/v1\/organisms\/\{id\}\/workspace\/engagements(\/retire)?$/, why: 'It stores the caller\'s own statement about their own agent under the workspace id they give, and looks no workspace up.' },
        ],
    },
    {
        // A workspace of its own: the follow ends with the workspace, and the last writes of the kind above delete that one.
        name: 'followed page of a workspace',
        make: async (w) => {
            const org = await makeOrganism(w, `Followed ${w.word}`, CLOSED);
            const { ws } = await w.post(`/v1/organisms/${org}/workspaces`, w.alice.token, { name: `Followed work ${w.word}`, manifest: { objectTypes: SPACES } });
            await w.post(`/v1/organisms/${org}/workspace/records/publish`, w.alice.token, { ws, namespace: 'shared.notes', records: [{ id: 'doc-1', value: { title: `Page ${w.word}`, markdown: w.word } }] });
            w.memo.set('followedOrg', org);
            await w.post('/v1/workspace-follows', w.alice.token, { ...followedPage(w), ws });
            return { real: ws, made: `ws-${ws.slice(3).split('').reverse().join('')}` };
        },
        under: (p) => p === '/v1/workspace-follows',
        params: () => ({}), query: (w, id) => ({ ...followedPage(w), ws: id }), body: (w, id) => ({ ...followedPage(w), ws: id }),
        // The kind `workspace` asks the two tools.
        args: () => null,
        read: (w, id) => `/v1/workspace-follows?organism_id=${followedPage(w).organism_id}&ws=${id}`,
    },
];
