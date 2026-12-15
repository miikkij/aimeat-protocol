/**
 * @file scripts/sandbox-demos/directory-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The directory groups demo: an identity provider connection bound to the
 *   team-workflows demo's organism, and three directory users and three directory groups pushed
 *   through its SCIM endpoint the way a directory pushes them.
 *
 *   WHAT A PERSON SEES. On the organism's Groups panel the creator reads the hand-made group and,
 *   under it, the three groups the directory sent (one with two members, one with one, one empty),
 *   which can be linked to a group of the organism. A plain member reads the groups without the
 *   directory part. The operator's SSO page lists the connection with its SCIM token set.
 *
 *   WHAT IT CHANGES ON THE NODE. The SCIM and SAML endpoints answer only while `sso.enabled` is on,
 *   and a sandbox starts with it off; this demo turns it on through the operator's config route and
 *   says so. Each run mints a fresh SCIM token for the connection (a token is shown only once), so
 *   a token taken from an earlier run stops working.
 *
 *   RUN IT AGAIN. The team-workflows demo is run first and finds its organism; the connection is
 *   found by its id and bound again when it points elsewhere; a user is found by its userName and a
 *   group by its displayName, and a group whose members differ is put back to the demo's members.
 * @structure CONNECTION · USERS · GROUPS · runDirectoryGroups() · directoryGroupsDemo
 * @usage
 *   cd aimeat && pnpm sandbox --demo directory-groups
 *   import { directoryGroupsDemo } from './sandbox-demos/directory-groups.js';
 * @version-history
 *   v1.1.0 -- 2026-12-15 -- The connection is made with restore: true, so a run after the demo's connection was
 *     deleted takes its people back instead of being refused RESTORE_REQUIRED (F-616fefa995).
 *   v1.0.0 -- 2026-12-05 -- Initial: the seed script for the first look at directory groups, made a
 *     module that finds what it made before.
 */
import { demoClient, type DemoContext, type DemoResult, type SandboxDemo } from './client.js';
import { ORG_NAME, teamWorkflowsDemo } from './team-workflows.js';

export const CONNECTION = { id: 'esimerkki-idp', name: 'Esimerkki-tunnistuspalvelu', domain: 'esimerkki.example' };
export const USERS = ['aino', 'eero', 'helmi'] as const;
/** The directory's groups and their members, by user. */
export const GROUPS: ReadonlyArray<readonly [string, ReadonlyArray<(typeof USERS)[number]>]> = [
    ['Talous', ['aino', 'eero']],
    ['Myynti', ['helmi']],
    ['Hallitus', []],
];

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';

interface ScimList<T> { Resources?: T[] }
interface ScimUser { id: string; userName: string }
interface ScimGroup { id: string; displayName: string; members?: Array<{ value: string }> }

async function runDirectoryGroups(ctx: DemoContext): Promise<DemoResult> {
    const op = ctx.owners[0];
    if (!op) throw new Error('the directory-groups demo needs the node\'s operator as the first owner');
    const api = demoClient(ctx.baseUrl);
    const log = ctx.log;

    // The organism the connection is bound to: the team-workflows demo's, made when missing.
    log('the team-workflows demo first, for its organism:');
    const team = await teamWorkflowsDemo.run({ ...ctx, log: line => log(`  ${line}`) });
    const org = team.ids.organism!;

    // The node-wide switch: SCIM answers 503 while it is off.
    const overview = await api.must<{ node: { enabled: boolean; locked: boolean }; connections: Array<{ id: string; organism_id: string | null }> }>(op, 'GET', '/v1/admin/sso/connections');
    if (overview.node.locked) throw new Error('sso.connections_locked is on, so no connection can be made or changed; turn it off on the admin Config page first');
    if (overview.node.enabled) log('sso.enabled is on already');
    else {
        await api.must(op, 'PUT', '/v1/admin/config', { changes: [{ path: 'sso.enabled', value: true }] });
        log('turned sso.enabled on: the sandbox starts with it off, and the SCIM endpoint answers only while it is on');
    }

    // The connection, bound to the organism.
    const existing = overview.connections.find(c => c.id === CONNECTION.id);
    if (!existing) {
        // restore: a connection of this demo deleted on an earlier run left its people under this id, and the demo takes them back.
        await api.must(op, 'POST', '/v1/admin/sso/connections', { id: CONNECTION.id, name: CONNECTION.name, domains: [CONNECTION.domain], login_visibility: 'hidden', organism_id: org, restore: true });
        log(`made the connection ${CONNECTION.id}, bound to "${ORG_NAME}"`);
    } else if (existing.organism_id !== org) {
        await api.must(op, 'PUT', `/v1/admin/sso/connections/${CONNECTION.id}`, { organism_id: org });
        log(`bound the connection ${CONNECTION.id} to "${ORG_NAME}" (it was bound to ${existing.organism_id ?? 'nothing'})`);
    } else log(`found the connection ${CONNECTION.id}, bound to "${ORG_NAME}"`);
    const minted = await api.must<{ scim_token: string }>(op, 'POST', `/v1/admin/sso/connections/${CONNECTION.id}/scim-token`);
    const token = minted.scim_token;
    log('minted a SCIM token for this run (a token from an earlier run no longer works)');
    const scim = <T>(method: string, path: string, body?: unknown) => api.scim<T>(CONNECTION.id, token, method, path, body);

    // The users, found by userName in the connection's whole list (no filter: the demo reads what is there).
    const listed = await scim<ScimList<ScimUser>>('GET', '/Users?startIndex=1&count=500');
    if (listed.status !== 200) throw new Error(`SCIM list of users: ${listed.status} ${JSON.stringify(listed.body).slice(0, 300)}`);
    const ids: Record<string, string> = {};
    for (const who of USERS) {
        const userName = `${who}@${CONNECTION.domain}`;
        const found = (listed.body.Resources ?? []).find(u => u.userName === userName);
        if (found) { ids[who] = found.id; continue; }
        const made = await scim<ScimUser>('POST', '/Users', {
            schemas: [USER_SCHEMA], userName, displayName: who, active: true, emails: [{ value: userName, primary: true }],
        });
        if (made.status !== 201) throw new Error(`SCIM user ${userName}: ${made.status} ${JSON.stringify(made.body).slice(0, 300)}`);
        ids[who] = made.body.id;
        log(`the directory sent the user ${userName}`);
    }

    // The groups, found by displayName; members put back when they differ.
    const groups = await scim<ScimList<ScimGroup>>('GET', '/Groups?startIndex=1&count=500');
    if (groups.status !== 200) throw new Error(`SCIM list of groups: ${groups.status} ${JSON.stringify(groups.body).slice(0, 300)}`);
    const groupIds: Record<string, string> = {};
    for (const [displayName, people] of GROUPS) {
        const want = people.map(p => ids[p]!);
        const body = { schemas: [GROUP_SCHEMA], displayName, members: want.map(value => ({ value })) };
        const found = (groups.body.Resources ?? []).find(g => g.displayName === displayName);
        if (!found) {
            const made = await scim<ScimGroup>('POST', '/Groups', body);
            if (made.status !== 201) throw new Error(`SCIM group ${displayName}: ${made.status} ${JSON.stringify(made.body).slice(0, 300)}`);
            groupIds[displayName] = made.body.id;
            log(`the directory sent the group ${displayName} (${people.length} member${people.length === 1 ? '' : 's'})`);
            continue;
        }
        groupIds[displayName] = found.id;
        const have = (found.members ?? []).map(m => m.value).sort().join(',');
        if (have !== [...want].sort().join(',')) {
            const put = await scim<ScimGroup>('PUT', `/Groups/${found.id}`, body);
            if (put.status !== 200) throw new Error(`SCIM group ${displayName}: ${put.status} ${JSON.stringify(put.body).slice(0, 300)}`);
            log(`put the group ${displayName}'s members back`);
        }
    }
    log(`the directory holds ${USERS.length} users and ${GROUPS.length} groups for "${ORG_NAME}"`);

    const page = `${ctx.baseUrl}/v1/profile?tab=organisms&org=${encodeURIComponent(org)}`;
    return {
        ids: { organism: org, connection: CONNECTION.id, ...Object.fromEntries(Object.entries(groupIds).map(([k, v]) => [`group:${k}`, v])) },
        open: [
            { what: 'the organism\'s Groups panel: the hand-made group and the three directory groups', url: page, signIn: op.name },
            { what: 'the same panel as a plain member reads it, without the directory part', url: page, signIn: ctx.owners[2]?.name ?? op.name },
            { what: 'the operator\'s SSO page with the connection', url: `${ctx.baseUrl}/admin.html`, signIn: 'admin password' },
        ],
    };
}

export const directoryGroupsDemo: SandboxDemo = {
    name: 'directory-groups',
    summary: 'an identity provider connection bound to the team-workflows organism, with three directory users and three directory groups sent over SCIM (turns sso.enabled on)',
    run: runDirectoryGroups,
};
