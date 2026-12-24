/**
 * @file test/unit/federation-network-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `aimeat_federation_network` puts on the wire from the CLI dispatch, the code path a
 *   fleet daemon and the connector MCP call, for each of its nine actions.
 *
 *   WHY IT IS ITS OWN FILE. cli-tool-param-forwarding.test.ts probes one parameter at a time with
 *   `action` held at "invite", and name, roles, hub_url, code and member_url belong to other actions.
 *   One probe run cannot exercise every branch, so they are listed there as conditional and measured here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-network-dispatch.test.ts
 * @version-history
 *   2026-12-23 — preview_rules, publish_rules with a digest, revoke with rejoin (security review portion 47).
 *   2026-12-16 — own_nodes, join with a network and invite with tags (federation phase C).
 *   v1.3.0 — 2026-12-15 — The anchor actions: anchors, anchor_trust, anchor_untrust, anchor_sync, vouch, vouch_revoke (federation phase 5.5).
 *   v1.2.0 — 2026-12-14 — connect and leave forward `hub` (federation phase 4, L1).
 *   v1.1.0 — 2026-12-13 — distribution: a PUT of the group (federation phase 3).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

function run(input: JsonObject): Promise<Sent[]> {
    const sent: Sent[] = [];
    const ok = { ok: true, data: {} } as never;
    const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
    const ctx = {
        client: {
            get: (p: string) => push('GET', p),
            post: (p: string, b?: unknown) => push('POST', p, b),
            put: (p: string, b?: unknown) => push('PUT', p, b),
            patch: (p: string, b?: unknown) => push('PATCH', p, b),
            delete: (p: string) => push('DELETE', p),
        },
        config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_federation_network');
    if (!tool) throw new Error('aimeat_federation_network is not in the CLI dispatch table');
    return Promise.resolve(tool.handler(ctx as never, input)).then(() => sent);
}

const ROLE = { id: 'staff', name: 'Staff', tier: 'member', flags: { allowMessaging: true }, ttl_days: 30, connects_to: '*' };

describe('aimeat_federation_network reaches the network routes from /local/call', () => {
    it('status is the default and a GET', async () => {
        expect(await run({})).toEqual([{ method: 'GET', path: '/v1/federation/networks', body: undefined }]);
    });
    it('create posts the id, the name and the roles', async () => {
        expect(await run({ action: 'create', network: 'acme', name: 'Acme', roles: [ROLE] as never })).toEqual([{
            method: 'POST', path: '/v1/federation/networks', body: { id: 'acme', name: 'Acme', roles: [ROLE] },
        }]);
    });
    it('create without roles sends none', async () => {
        expect((await run({ action: 'create', network: 'acme', name: 'Acme' }))[0]!.body).toEqual({ id: 'acme', name: 'Acme' });
    });
    it('roles is a PUT of the whole list', async () => {
        expect(await run({ action: 'roles', network: 'acme', roles: [ROLE] as never })).toEqual([{
            method: 'PUT', path: '/v1/federation/networks/acme/roles', body: { roles: [ROLE] },
        }]);
    });
    it('publish_rules posts to the publish route', async () => {
        expect((await run({ action: 'publish_rules', network: 'acme' }))[0]).toMatchObject({ method: 'POST', path: '/v1/federation/networks/acme/publish' });
    });
    it('invite carries the role and the optional fields', async () => {
        expect(await run({ action: 'invite', network: 'acme', role: 'staff', ttl_hours: 24, label: 'for bob', node_id: 'node-b' })).toEqual([{
            method: 'POST', path: '/v1/federation/networks/acme/invites', body: { role: 'staff', ttl_hours: 24, label: 'for bob', node_id: 'node-b' },
        }]);
    });
    it('revoke is a DELETE with the node id path-encoded', async () => {
        expect(await run({ action: 'revoke', network: 'acme', node_id: 'node b' })).toEqual([{
            method: 'DELETE', path: '/v1/federation/networks/acme/members/node%20b', body: undefined,
        }]);
    });
    it('distribution is a PUT of the group', async () => {
        expect(await run({ action: 'distribution', network: 'acme', group: 'new' })).toEqual([{
            method: 'PUT', path: '/v1/federation/networks/acme/distribution', body: { group: 'new' },
        }]);
    });
    it('join posts the hub address and the code', async () => {
        expect(await run({ action: 'join', hub_url: 'https://hub.example.org', code: 'abc' })).toEqual([{
            method: 'POST', path: '/v1/federation/network/join', body: { hub_url: 'https://hub.example.org', code: 'abc' },
        }]);
    });
    it('connect posts the network and the member address to connect-to', async () => {
        expect(await run({ action: 'connect', network: 'acme', member_url: 'https://b.example.org' })).toEqual([{
            method: 'POST', path: '/v1/federation/network/connect-to', body: { network: 'acme', member_url: 'https://b.example.org' },
        }]);
    });
    it('sync posts to the sync route', async () => {
        expect((await run({ action: 'sync' }))[0]).toMatchObject({ method: 'POST', path: '/v1/federation/network/sync' });
    });
    it('leave posts the network to the leave route', async () => {
        expect((await run({ action: 'leave', network: 'acme' }))[0]).toMatchObject({ method: 'POST', path: '/v1/federation/network/leave', body: { network: 'acme' } });
    });
    it('connect and leave forward the hub when one is named', async () => {
        expect((await run({ action: 'connect', network: 'acme', hub: 'aimeat-hub-one', member_url: 'https://b.example.org' }))[0])
            .toMatchObject({ path: '/v1/federation/network/connect-to', body: { network: 'acme', hub: 'aimeat-hub-one', member_url: 'https://b.example.org' } });
        expect((await run({ action: 'leave', network: 'acme', hub: 'aimeat-hub-one' }))[0])
            .toMatchObject({ path: '/v1/federation/network/leave', body: { network: 'acme', hub: 'aimeat-hub-one' } });
    });
    it('own_nodes, join with a network and invite with tags reach their routes (federation phase C)', async () => {
        const rule = { kinds: ['backup'], max: 2, as_role: 'oma' };
        expect((await run({ action: 'own_nodes', network: 'acme', own_nodes: rule }))[0])
            .toMatchObject({ path: '/v1/federation/networks/acme/own-nodes-rule', body: { own_nodes: rule } });
        expect((await run({ action: 'join', hub_url: 'https://hub.example.org', network: 'acme' }))[0])
            .toMatchObject({ path: '/v1/federation/network/join', body: { hub_url: 'https://hub.example.org', network: 'acme' } });
        expect((await run({ action: 'invite', network: 'acme', role: 'koti', tags: ['eu'] }))[0])
            .toMatchObject({ path: '/v1/federation/networks/acme/invites', body: { role: 'koti', tags: ['eu'] } });
    });
    it('an action without its required field sends nothing', async () => {
        // join takes a code, or a network with an open role (federation phase C.4); with neither it asks for the network.
        await expect(run({ action: 'join', hub_url: 'https://hub.example.org' })).rejects.toThrow(/network/);
    });
    it('connect forwards agreement to POST /v1/federation/network/connect-to (federation phase 4, 4.4)', async () => {
        const [sent] = await run({ action: 'connect', network: 'zqxnetzqx', member_url: 'https://member.test', agreement: 'agr-zqxagreementzqx' });
        expect(sent).toMatchObject({ method: 'POST', path: '/v1/federation/network/connect-to', body: { network: 'zqxnetzqx', member_url: 'https://member.test', agreement: 'agr-zqxagreementzqx' } });
    });
    it('preview_rules is a GET, publish_rules sends the digest, revoke sends rejoin (security review portion 47)', async () => {
        const digest = 'a'.repeat(64);
        expect(await run({ action: 'preview_rules', network: 'acme' })).toEqual([{ method: 'GET', path: '/v1/federation/networks/acme/publish/preview', body: undefined }]);
        expect(await run({ action: 'publish_rules', network: 'acme', digest })).toEqual([{ method: 'POST', path: '/v1/federation/networks/acme/publish', body: { digest } }]);
        expect((await run({ action: 'publish_rules', network: 'acme' }))[0]!.body).toEqual({});
        expect((await run({ action: 'revoke', network: 'acme', node_id: 'node-b', rejoin: 'new_code' }))[0])
            .toMatchObject({ method: 'DELETE', path: '/v1/federation/networks/acme/members/node-b?rejoin=new_code' });
    });
    it('the anchor actions reach the anchor routes (federation phase 5.5)', async () => {
        expect((await run({ action: 'anchors' }))[0]).toMatchObject({ method: 'GET', path: '/v1/federation/anchors' });
        expect((await run({ action: 'anchor_trust', anchor_url: 'https://anchor.example' }))[0]).toEqual({ method: 'POST', path: '/v1/federation/anchors', body: { url: 'https://anchor.example' } });
        expect((await run({ action: 'anchor_untrust', node_id: 'aimeat anchor' }))[0]).toMatchObject({ method: 'DELETE', path: '/v1/federation/anchors/aimeat%20anchor' });
        expect((await run({ action: 'anchor_sync' }))[0]).toMatchObject({ method: 'POST', path: '/v1/federation/anchors/sync' });
        expect((await run({ action: 'vouch', network: 'acme', hub_url: 'https://hub.example', tier: 'member', days: 30 }))[0])
            .toEqual({ method: 'POST', path: '/v1/federation/anchor/vouches', body: { network: 'acme', hub_url: 'https://hub.example', tier: 'member', days: 30 } });
        expect((await run({ action: 'vouch', anchor_url: 'https://other.example' }))[0])
            .toEqual({ method: 'POST', path: '/v1/federation/anchor/vouches', body: { anchor_url: 'https://other.example' } });
        expect((await run({ action: 'vouch_revoke', serial: 'v-1 2' }))[0]).toMatchObject({ method: 'DELETE', path: '/v1/federation/anchor/vouches/v-1%202' });
        await expect(run({ action: 'vouch_revoke' })).rejects.toThrow(/serial/);
    });
});
