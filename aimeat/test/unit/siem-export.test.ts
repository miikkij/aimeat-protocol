/**
 * @file test/unit/siem-export.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's security events to the organisation's monitoring (services/node-admin/siem-export.ts):
 *   a refusal arrives at a syslog listener over UDP and over TCP as one RFC 5424 line with the
 *   refusal's facts and never the credential; nothing is sent with no target or for a kind the
 *   operator left out; the trail is out unless named; the OTLP body is the logs signal's shape; a
 *   target that is not udp://, tcp:// or tls:// sends nothing and throws nothing; a target of the
 *   operator's list gets only the kinds it names, beside the settings' target.
 * @version-history
 *   v1.2.0 — 2026-12-19 — Over TCP the first event is no longer dropped while the connection is made;
 *     a listed target takes its own kinds, and `ops` goes out only to a target that names it.
 *   v1.1.2 — 2026-12-17 — The default kinds include `finding` (the usage watch).
 *   v1.1.1 — 2026-12-06 — The default kinds include `agent` and `stop` (an agent's life and a stop of
 *     agents); the trail and the gateway still go out only when named.
 *   v1.1.0 — 2026-12-05 — The kind `gateway`: a call passed on to an attached MCP server goes out only
 *     when named, with names and codes and neither its digests nor its sentence for the owner.
 *   v1.0.0 — 2026-11-15 — Initial (team setup T10).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { createSocket } from 'node:dgram';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { configureSiem, siemEmit, syslogLine, otlpBody, enabledKinds, siemStatus, setListedTargets, eventTargetsStatus, siemSendsKind, siemHasTarget } from '../../src/services/node-admin/siem-export.js';
import { recordAuthFailure } from '../../src/services/security/auth-audit.js';
import { recordUsageCall } from '../../src/services/usage/usage-buffer.js';

const cfg = { nodeId: 'test-node', siemSyslog: '', siemOtlpUrl: '', siemEvents: '' };
const udp = createSocket('udp4');
let tcp: Server | null = null;
afterAll(() => { udp.close(); tcp?.close(); setListedTargets([]); configureSiem({ ...cfg }); });

async function udpPort(): Promise<number> {
    await new Promise<void>(r => udp.bind(0, '127.0.0.1', () => r()));
    return (udp.address() as AddressInfo).port;
}
const nextUdp = () => new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no syslog line arrived')), 2000);
    udp.once('message', m => { clearTimeout(t); resolve(m.toString('utf8')); });
});

const refusal = () => recordAuthFailure(
    { method: 'GET', path: '/v1/memory', ip: '198.51.100.7', host: 'node.example', userAgent: 'curl/8', authorization: 'Bearer SECRET-TOKEN-VALUE-123456', hasCookie: false },
    { status: 401, code: 'AUTH_REQUIRED', reason: 'bad token' },
);

describe('siem export', () => {
    it('sends nothing with no target, and the default kinds leave the trail out', () => {
        configureSiem({ ...cfg });
        expect(() => siemEmit('refusal', { code: 'X' })).not.toThrow();
        expect(siemStatus().sent.syslog).toBe(0);
        expect([...enabledKinds('')].sort()).toEqual(['agent', 'finding', 'incident', 'operator', 'refusal', 'stop', 'team']);
        expect(enabledKinds('refusal, trail').has('trail')).toBe(true);
    });

    it('a refusal arrives over UDP as one RFC 5424 line, without the credential', async () => {
        const port = await udpPort();
        configureSiem({ ...cfg, siemSyslog: `udp://127.0.0.1:${port}` });
        const got = nextUdp();
        refusal();
        const line = await got;
        expect(line).toMatch(/^<108>1 \d{4}-\d\d-\d\dT[^ ]+ \S+ aimeat - refusal - \{/);
        const json = JSON.parse(line.slice(line.indexOf('{')));
        expect(json).toMatchObject({ kind: 'refusal', node: 'test-node', status: 401, code: 'AUTH_REQUIRED', path: '/v1/memory', ip: '198.51.100.7' });
        expect(line).not.toContain('SECRET-TOKEN-VALUE');
    });

    it('a kind the operator left out is not sent', async () => {
        const port = (udp.address() as AddressInfo).port;
        configureSiem({ ...cfg, siemSyslog: `udp://127.0.0.1:${port}`, siemEvents: 'incident' });
        const got = nextUdp();
        siemEmit('refusal', { code: 'NOT_SENT' });
        siemEmit('incident', { code: 'SENT' });
        expect(await got).toContain('"code":"SENT"');
    });

    it('over TCP, lines are newline-framed on one connection', async () => {
        const lines: string[] = [];
        tcp = createServer(sock => sock.on('data', d => lines.push(...d.toString('utf8').split('\n').filter(Boolean))));
        await new Promise<void>(r => tcp!.listen(0, '127.0.0.1', () => r()));
        const port = (tcp.address() as AddressInfo).port;
        configureSiem({ ...cfg, siemSyslog: `tcp://127.0.0.1:${port}` });
        // The first event opens the connection and waits in the target's queue until it is made. Until
        // 2026-12-19 it was dropped, and this test asserted the drop (two lines).
        siemEmit('operator', { act: 'config.set', n: 0 });
        await new Promise(r => setTimeout(r, 200));
        siemEmit('operator', { act: 'config.set', n: 1 });
        siemEmit('team', { action: 'team:delete', status: 'pending' });
        await new Promise(r => setTimeout(r, 300));
        expect(lines.length).toBe(3);
        expect(lines[0]).toMatch(/^<109>1 .* aimeat - operator - .*"n":0/);
        expect(lines[1]).toContain('"n":1');
        expect(lines[2]).toContain('"action":"team:delete"');
        expect(siemStatus().sent).toMatchObject({ syslog: 3, dropped: 0 });
    });

    it('a call passed on to an attached MCP server goes out as `gateway` only when named, with names and codes and nothing else', async () => {
        const port = (udp.address() as AddressInfo).port;
        const proxied = () => recordUsageCall({
            ownerGhii: 'alice@test-node', actorGaii: 'bot#alice@test-node', actorKind: 'agent', surface: 'mcp-remote',
            coordinate: 'jira/create_issue', outcome: 'refused', reason: 'CLASSIFIED', durationMs: 4,
            meta: {
                label: 'luottamuksellinen', rules: ['salasana'], argsDigest: 'hmac-sha256:abc', resultDigest: 'hmac-sha256:def',
                detail: 'Nothing was sent to "jira". The arguments hold content classified Confidential.',
            },
        });
        // Not named: an empty list leaves it out, as it leaves the trail out.
        expect(enabledKinds('').has('gateway')).toBe(false);
        configureSiem({ ...cfg, siemSyslog: `udp://127.0.0.1:${port}`, siemEvents: '' });
        const quiet = nextUdp().then(() => 'sent', () => 'nothing');
        proxied();
        expect(await quiet).toBe('nothing');

        configureSiem({ ...cfg, siemSyslog: `udp://127.0.0.1:${port}`, siemEvents: 'gateway' });
        const got = nextUdp();
        proxied();
        const line = await got;
        expect(line).toMatch(/^<109>1 .* aimeat - gateway - \{/);
        expect(JSON.parse(line.slice(line.indexOf('{')))).toEqual({
            kind: 'gateway', node: 'test-node', at: expect.any(String), account: 'alice@test-node', actor: 'bot#alice@test-node',
            actor_kind: 'agent', call: 'jira/create_issue', outcome: 'refused', reason: 'CLASSIFIED', label: 'luottamuksellinen', rules: 'salasana', duration_ms: 4,
        });
        expect(line).not.toContain('hmac-sha256');
        expect(line).not.toContain('Nothing was sent');
        // A call on another surface is no gateway event.
        const none = nextUdp().then(() => 'sent', () => 'nothing');
        recordUsageCall({ ownerGhii: 'alice@test-node', surface: 'mcp', coordinate: 'aimeat_memory_read', outcome: 'ok' });
        expect(await none).toBe('nothing');
    }, 10_000);

    it('a target that is not udp://, tcp:// or tls:// sends nothing and throws nothing', () => {
        configureSiem({ ...cfg, siemSyslog: 'http://127.0.0.1:514' });
        expect(() => siemEmit('incident', { code: 'X' })).not.toThrow();
    });

    it('a listed target gets the kinds it names, beside the settings\' target with its own', async () => {
        const port = (udp.address() as AddressInfo).port;
        const got: string[] = [];
        const onMsg = (m: Buffer) => got.push(m.toString('utf8'));
        udp.on('message', onMsg);
        try {
            // The settings' target takes incidents only; the listed one takes operations events only.
            configureSiem({ ...cfg, siemSyslog: `udp://127.0.0.1:${port}`, siemEvents: 'incident' });
            setListedTargets([
                { send: { id: 'tgt-ops', name: 'ops-monitor', type: 'syslog', address: `udp://127.0.0.1:${port}`, format: 'ecs' }, kinds: ['ops'], enabled: true },
                { send: { id: 'tgt-off', name: 'switched-off', type: 'syslog', address: `udp://127.0.0.1:${port}`, format: 'aimeat' }, kinds: [], enabled: false },
            ]);
            expect(siemHasTarget()).toBe(true);
            expect(siemSendsKind('ops')).toBe(true);
            expect(siemSendsKind('refusal')).toBe(false);
            expect(siemEmit('refusal', { code: 'NOBODY_TAKES_IT' })).toBeNull();
            siemEmit('incident', { id: 'i1', type: 'zip', code: 'ZIP' });
            siemEmit('ops', { event: 'workflow_failed', state: 'failed', subject: 'wf-1' });
            await new Promise(r => setTimeout(r, 300));
            expect(got).toHaveLength(2);
            const incident = got.find(l => l.includes(' - incident - '))!;
            const ops = got.find(l => l.includes(' - ops - '))!;
            expect(JSON.parse(incident.slice(incident.indexOf('{')))).toMatchObject({ kind: 'incident', code: 'ZIP' });
            // local0, warning: an operations event that reports trouble.
            expect(ops).toMatch(/^<132>1 /);
            expect(JSON.parse(ops.slice(ops.indexOf('{')))).toMatchObject({
                event: { action: 'ops.workflow_failed', outcome: 'failure', dataset: 'aimeat.ops' }, observer: { type: 'aimeat', name: 'test-node' },
                aimeat: { kind: 'ops', event: 'workflow_failed', subject: 'wf-1' },
            });
            const rows = eventTargetsStatus();
            expect(rows.map(r => [r.id, r.source, r.enabled, r.status.sent])).toEqual([
                ['settings:syslog', 'settings', true, 1], ['tgt-ops', 'list', true, 1], ['tgt-off', 'list', false, 0],
            ]);
            // A target that leaves the list is forgotten, and nothing is sent to it.
            setListedTargets([]);
            expect(siemSendsKind('ops')).toBe(false);
            expect(siemEmit('ops', { event: 'workflow_failed', state: 'failed' })).toBeNull();
        } finally {
            udp.off('message', onMsg);
        }
    });

    it('the syslog line and the OTLP body have their formats', () => {
        const e = { kind: 'incident' as const, at: '2026-11-15T10:00:00.000Z', node: 'n1', fields: { code: 'ZIP', size: 3 } };
        expect(syslogLine(e, 'host one')).toBe('<108>1 2026-11-15T10:00:00.000Z hostone aimeat - incident - {"kind":"incident","node":"n1","at":"2026-11-15T10:00:00.000Z","code":"ZIP","size":3}');
        const body = otlpBody([e], 'n1') as { resourceLogs: Array<{ resource: { attributes: Array<{ key: string }> }; scopeLogs: Array<{ logRecords: Array<Record<string, unknown>> }> }> };
        const rec = body.resourceLogs[0].scopeLogs[0].logRecords[0];
        expect(body.resourceLogs[0].resource.attributes.map(a => a.key)).toEqual(['service.name', 'aimeat.node']);
        expect(rec.severityText).toBe('ERROR');
        expect(rec.timeUnixNano).toBe(String(Date.parse(e.at) * 1_000_000));
    });
});
