/**
 * @file test/unit/operator-alerts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator alerts (services/notifications/operator-alerts.ts and
 *   operator-alert-sources.ts): each channel does what it says (off tells nobody; bell notifies every
 *   operator; email also mails every operator with a verified address and each further address, in
 *   the reader's language; digest waits for the one email a day); the hourly limit moves a burst into
 *   the day's email; the day's email is sent once and goes back when nobody could be mailed; a
 *   recorded security incident raises the right alert and a person's stop of their own agents
 *   raises none; a non-operator's address is never mailed.
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/services/notifications/push.js', () => ({}));
vi.mock('../../src/services/operator-record/access-audit.js', () => ({ recordOperatorNodeAct: vi.fn() }));
const live: Array<[string, string | undefined]> = [];
vi.mock('../../src/services/event-bus.js', async (original) => ({
    ...(await original<typeof import('../../src/services/event-bus.js')>()),
    emitChange: (domain: string, owner?: string) => { live.push([domain, owner]); },
}));
const mail = { enabled: true, sent: [] as Array<{ to: string; subject: string; html: string; text: string }>, fail: false };
vi.mock('../../src/services/node/context.js', () => ({
    nodeContext: () => ({
        email: {
            get enabled() { return mail.enabled; },
            sendRaw: async (to: string, subject: string, html: string, text: string) => { if (mail.fail) return false; mail.sent.push({ to, subject, html, text }); return true; },
        },
    }),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const {
    ALERT_DEFAULTS, EMAILS_PER_HOUR, OPERATOR_ALERTS, operatorAlertsView, raiseOperatorAlert, setOperatorAlerts, sweepOperatorAlertDigest, testOperatorAlert,
} = await import('../../src/services/notifications/operator-alerts.js');
const { alertOfIncident, startOperatorAlertSources, stopOperatorAlertSources } = await import('../../src/services/notifications/operator-alert-sources.js');
const { recordSecurityIncident } = await import('../../src/services/security-incident.js');
const { readMailLog } = await import('../../src/services/notifications/settings.js');

const NODE = 'aimeat-test-alerts';
const config = { nodeId: NODE, baseUrl: 'https://node.test', siteLinks: { defaultLocale: 'en' } } as unknown as AimeatConfig;
const BY = { operatorGhii: `olga@${NODE}`, principal: `olga@${NODE}` };
let storage: Storage;
let ctx: { storage: Storage; config: AimeatConfig };

async function person(name: string, o: { operator?: boolean; email?: string; locale?: string } = {}): Promise<void> {
    const at = new Date().toISOString();
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: o.operator ? ['owner', 'operator'] : ['owner'], createdAt: at } as never);
    await storage.createGHII({
        username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 1, ownerName: name,
        totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at, locale: o.locale ?? 'en',
        ...(o.email ? { notificationEmail: o.email, emailVerifiedAt: at } : {}),
    } as never);
}

async function bell(name: string): Promise<Array<{ type: string; title: string; link?: string }>> {
    const { items } = await storage.listAllMemory({ prefix: 'notif.' });
    return items.filter(i => i.ownerGaii === `${name}@${NODE}`).map(i => i.value as { type: string; title: string; link?: string });
}
const INCIDENT = { type: 'security_incident_opened', title: 'A security incident was opened: zip', body: 'Code ZIP. Nothing was deleted.', i18n: { key: 'security_incident_opened', vars: { type: 'zip', code: 'ZIP' } } };
const until = async (check: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 20)); } throw new Error('the condition did not come true'); };

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
    ctx = { storage, config };
    mail.enabled = true; mail.fail = false; mail.sent.length = 0; live.length = 0;
    await person('olga', { operator: true, email: 'olga@example.test', locale: 'fi' });
    await person('otto', { operator: true });                              // an operator with no verified address
    await person('alice', { email: 'alice@example.test' });                // not an operator
});

describe('the operator alerts', () => {
    it('the defaults: an incident and the node\'s state are mailed at once, a failed job is off, the rest ring the bell', async () => {
        const v = await operatorAlertsView(ctx);
        expect(v.alerts.map(a => a.id)).toEqual([...OPERATOR_ALERTS]);
        expect(Object.fromEntries(v.alerts.map(a => [a.id, a.channel]))).toEqual({ ...ALERT_DEFAULTS });
        expect(ALERT_DEFAULTS).toMatchObject({ security_incident: 'email', node_degraded: 'email', job_failed: 'off', export_failed: 'bell' });
        expect(v.recipients).toEqual({ operators: 2, operators_with_address: 1, further_addresses: 0 });
        expect(v.mail_on).toBe(true);
    });

    it('email: every operator is notified, and the mail goes to the operators\' verified addresses and the further ones, never to a member', async () => {
        const set = await setOperatorAlerts(ctx, BY, { emails: ['SOC@example.test'] });
        expect(set.ok && set.data.emails).toEqual(['soc@example.test']);
        expect(await raiseOperatorAlert(ctx, 'security_incident', INCIDENT)).toBe('email');
        expect((await bell('olga')).map(n => [n.type, n.link])).toEqual([['security_incident_opened', '/v1/admin?tab=security']]);
        expect(await bell('otto')).toHaveLength(1);
        expect(await bell('alice')).toEqual([]);
        // Each operator's open pages hear of it at once, and nobody else's.
        expect(live.filter(([d]) => d === 'notifications').map(([, o]) => o).sort()).toEqual([`olga@${NODE}`, `otto@${NODE}`]);
        expect(mail.sent.map(m => m.to).sort()).toEqual(['olga@example.test', 'soc@example.test']);
        // Olga reads Finnish; the further address gets the node's language.
        const olga = mail.sent.find(m => m.to === 'olga@example.test')!;
        expect(olga.subject).toBe(`[${NODE}] Tietoturvapoikkeama avattiin: zip`);
        expect(olga.text).toContain('https://node.test/v1/admin?tab=security');
        expect(mail.sent.find(m => m.to === 'soc@example.test')!.subject).toBe(`[${NODE}] A security incident was opened: zip`);
        // The operator's own mail log names it, so the Email page can show what the server sent.
        expect((await readMailLog(storage, `olga@${NODE}`)).map(e => e.kind)).toEqual(['operator_alert']);
    });

    it('off tells nobody, bell mails nobody, and a channel an operator sets holds', async () => {
        expect(await raiseOperatorAlert(ctx, 'job_failed', { type: 'security_job_failed', title: 'The scheduled job x failed' })).toBe('off');
        expect(await bell('olga')).toEqual([]);
        expect(await raiseOperatorAlert(ctx, 'export_failed', { type: 'security_export_failed', title: 'The event target soc stopped taking events' })).toBe('bell');
        expect(await bell('olga')).toHaveLength(1);
        expect(mail.sent).toEqual([]);

        const r = await setOperatorAlerts(ctx, BY, { alerts: { security_incident: 'off', job_failed: 'bell' } });
        expect(r.ok && r.data.alerts.filter(a => a.channel !== a.default).map(a => [a.id, a.channel])).toEqual([['security_incident', 'off'], ['job_failed', 'bell']]);
        expect(await raiseOperatorAlert(ctx, 'security_incident', INCIDENT)).toBe('off');
        expect(await bell('olga')).toHaveLength(1);
        expect(mail.sent).toEqual([]);

        for (const bad of [{ alerts: { nope: 'bell' } }, { alerts: { job_failed: 'sms' } }, { emails: ['not-an-address'] }, { emails: ['a@b.fi', 'b@b.fi', 'c@b.fi', 'd@b.fi', 'e@b.fi', 'f@b.fi'] }, {}]) {
            const out = await setOperatorAlerts(ctx, BY, bad as Record<string, unknown>);
            expect(out.ok, JSON.stringify(bad)).toBe(false);
        }
    });

    it('digest: the alerts wait, one email a day carries them all, and it is sent once', async () => {
        await setOperatorAlerts(ctx, BY, { alerts: { export_failed: 'digest', hook_action_missing: 'digest' } });
        expect(await raiseOperatorAlert(ctx, 'export_failed', { type: 'security_export_failed', title: 'The event target soc stopped taking events', body: 'HTTP 503.' })).toBe('digest');
        expect(await raiseOperatorAlert(ctx, 'hook_action_missing', { type: 'hook_action_missing_pass', title: 'The blocking hook pre_board_post has no action to call' })).toBe('digest');
        expect(mail.sent).toEqual([]);
        expect(await bell('olga')).toHaveLength(2);
        expect((await operatorAlertsView(ctx)).digest).toMatchObject({ waiting: 2, last_sent_at: null });

        const now = Date.now();
        expect(await sweepOperatorAlertDigest(ctx, now)).toEqual({ sent: 1, items: 2 });
        expect(mail.sent).toHaveLength(1);
        expect(mail.sent[0].subject).toBe(`[${NODE}] 2 hälytystä operaattoreille`);
        expect(mail.sent[0].text).toContain('The event target soc stopped taking events');
        expect((await operatorAlertsView(ctx)).digest.waiting).toBe(0);

        // A new alert within the day waits for the next day's email.
        await raiseOperatorAlert(ctx, 'export_failed', { type: 'security_export_failed', title: 'again' });
        expect(await sweepOperatorAlertDigest(ctx, now + 3_600_000)).toEqual({ sent: 0, items: 0 });
        expect(await sweepOperatorAlertDigest(ctx, now + 25 * 3_600_000)).toEqual({ sent: 1, items: 1 });
        expect(mail.sent).toHaveLength(2);
    });

    it('a day\'s email nobody could be sent goes back and is sent by the next run', async () => {
        await setOperatorAlerts(ctx, BY, { alerts: { export_failed: 'digest' } });
        await raiseOperatorAlert(ctx, 'export_failed', { type: 'security_export_failed', title: 'one' });
        mail.fail = true;
        const now = Date.now();
        expect(await sweepOperatorAlertDigest(ctx, now)).toEqual({ sent: 0, items: 1 });
        expect((await operatorAlertsView(ctx)).digest).toMatchObject({ waiting: 1, last_sent_at: null });
        mail.fail = false;
        expect(await sweepOperatorAlertDigest(ctx, now + 60_000)).toEqual({ sent: 1, items: 1 });
    });

    it('a burst: the hourly limit of immediate emails holds, and the rest go into the day\'s email', async () => {
        for (let n = 0; n < EMAILS_PER_HOUR + 3; n++) await raiseOperatorAlert(ctx, 'node_degraded', { type: 'security_node_degraded', title: `trouble ${n}` });
        expect(mail.sent).toHaveLength(EMAILS_PER_HOUR);
        expect((await operatorAlertsView(ctx)).digest.waiting).toBe(3);
        expect(await bell('olga')).toHaveLength(EMAILS_PER_HOUR + 3);
    });

    it('a test alert rings the caller\'s own bell, or mails every address, and says so when the node sends no mail', async () => {
        const b = await testOperatorAlert(ctx, BY, 'bell');
        expect(b.ok && b.data).toMatchObject({ channel: 'bell', sent: 1 });
        expect(await bell('olga')).toHaveLength(1);
        expect(await bell('otto')).toEqual([]);
        const e = await testOperatorAlert(ctx, BY, 'email');
        expect(e.ok && e.data).toMatchObject({ channel: 'email', sent: 1, tried: 1 });
        expect(mail.sent[0].subject).toBe(`[${NODE}] Testihälytys`);
        mail.enabled = false;
        const off = await testOperatorAlert(ctx, BY, 'email');
        expect(off.ok ? 'ok' : off.code).toBe('MAIL_OFF');
    });

    it('a recorded incident raises its alert; a dry run, a person\'s own stop and a confirmed finding raise none', async () => {
        expect(alertOfIncident({ type: 'zip_rejected', source: 'package-import', status: 'open' })).toBe('security_incident');
        expect(alertOfIncident({ type: 'agent_misuse', source: 'agent-stop-node', status: 'open' })).toBe('agents_stopped');
        expect(alertOfIncident({ type: 'agent_misuse', source: 'agent-stop-place', status: 'open' })).toBe('agents_stopped');
        expect(alertOfIncident({ type: 'agent_misuse', source: 'agent-stop-own', status: 'open' })).toBeNull();
        expect(alertOfIncident({ type: 'agent_drill', source: 'agent-stop-node', status: 'resolved' })).toBeNull();
        expect(alertOfIncident({ type: 'usage_watch', source: '', status: 'open' })).toBeNull();

        startOperatorAlertSources(storage, config);
        try {
            await recordSecurityIncident(storage, config, { type: 'zip_rejected', code: 'ZIP_SLIP', actorGhii: `alice@${NODE}`, detail: 'a path left the folder', source: 'package-import' });
            await until(async () => mail.sent.length === 1);
            expect(mail.sent[0].subject).toBe(`[${NODE}] Tietoturvapoikkeama avattiin: zip_rejected`);
            expect((await bell('otto')).map(n => n.type)).toEqual(['security_incident_opened']);
            // The detail of the incident is on the Security page only.
            expect(mail.sent[0].text).not.toContain('a path left the folder');

            await recordSecurityIncident(storage, config, { type: 'agent_misuse', code: 'STOP_ALL', actorGhii: `alice@${NODE}`, detail: 'own stop', source: 'agent-stop-own' });
            await recordSecurityIncident(storage, config, { type: 'agent_drill', code: 'DRY_RUN', actorGhii: `olga@${NODE}`, detail: 'dry run', source: 'agent-stop-node', status: 'resolved' });
            await new Promise(r => setTimeout(r, 200));
            expect(mail.sent).toHaveLength(1);
            expect(await bell('otto')).toHaveLength(1);

            await recordSecurityIncident(storage, config, { type: 'agent_misuse', code: 'STOP_ALL', actorGhii: `olga@${NODE}`, detail: 'node stop', source: 'agent-stop-node' });
            await until(async () => (await bell('otto')).length === 2);
            expect((await bell('otto')).map(n => n.type).sort()).toEqual(['security_agents_stopped', 'security_incident_opened']);
            // agents_stopped rings the bell by default: no second email.
            expect(mail.sent).toHaveLength(1);
        } finally {
            stopOperatorAlertSources();
        }
    });
});
