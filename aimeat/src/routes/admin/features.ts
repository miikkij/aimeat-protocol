/**
 * @file src/routes/admin/features.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator-only admin API surface — GHII user administration, email/notification
 *   templates and sending, directory rebuild, push config, and genesis
 *   peering management. All routes gated by requireAuth() + requireOperator(storage).
 *
 * @structure
 *   - adminFeaturesRouter(config, storage, services): mounts /v1/admin/* routes
 *   - handle(): DRY try/catch wrapper returning a standard 500 envelope
 *   - Route groups: GHII users, notification templates, directory, push, genesis peering
 *
 * @version-history
 *   2027-01-02 — The group mail refuses a subject or body that is not text, and a push template
 *     saved without a body answers 400 VALIDATION_ERROR.
 *   2026-12-26 — The directory statistics count what a signed-in account may be shown, as the directory does
 *     (services/catalogue/directory.ts DirectoryReader; security review portion 63).
 *   2026-12-25 — PUT /v1/admin/ghii/:ghii/cors takes a bare owner name too, as aimeat_admin_cors_set promises on every surface.
 *   2026-12-24 — DELETE /v1/admin/ghii/:ghii refuses while the account exists (409 ACCOUNT_EXISTS), because the
 *     row holds the account's sign-in. GET /v1/admin/ghii/:ghii/profile and POST …/profile/clear: the operator
 *     reads and clears the name, text and picture (services/owner/operator-profile.ts; security review, item 45.1).
 *   2026-12-24 — The genesis view asks for the operator's network statistics (Jouni, 2026-12-24).
 *   2026-12-24 — A change of a person's verification level writes the level before it, in their verification
 *     history and on their account feed; the removal of the e-mail writes a history entry when it lowers the
 *     level (Jouni, 2026-12-24).
 *   2026-12-23 — The email status answers what the mail service itself says (security review portion 50, C3).
 *   2026-12-23 — DELETE /v1/admin/ghii/:ghii refuses the caller's own profile (security review portion
 *     45, F-9e3ba591e4). An MSM or an origin list changed in another person's account writes the operator
 *     trail (F-326d00fd1e); the group mail, the mail and push templates and the genesis peers write the
 *     operator's usage line (F-337154b7e4; routes/admin/operator-trail.ts).
 *   2026-12-22 — The group mail skips deactivated accounts: GET /v1/admin/email/status adds
 *     recipients.deactivated and recipients.operators_deactivated, and POST /v1/admin/email/send-group
 *     answers skipped_deactivated (security review portion 37, F-8826c79972).
 *   2026-11-19 — The operator's confirmation of a person's level is also kept in their verification
 *     history, under the operator's resolved identity (resolveIdentity), not the bare `sub`.
 *   2026-11-10 — The operator's test push uses the same calm words as /v1/push/test, in their language.
 *   v1.7.0 — 2026-11-07 — GET /v1/admin/csm carries each CSM's visibility and version (the operator sees
 *     every CSM whatever its visibility), and DELETE /v1/admin/csm/:name goes through
 *     services/csm/csm-service.ts deleteCsmAs: 409 IN_USE while a module uses the CSM, its kept versions go too.
 *   v1.6.0 — 2026-11-05 — The group mail goes to verified addresses only: GET /v1/admin/email/status
 *     adds recipients.unverified and recipients.operators_unverified, and POST
 *     /v1/admin/email/send-group answers skipped_unverified (codebase analysis 2026-11-03, decision 14a
 *     of 2026-11-05).
 *   v1.6.0 — 2026-12-09 — GET /v1/admin/email/status names the transport (smtp or graph), the Graph settings
 *     that are not secrets, what is missing and the newest failure; `enabled` is the running service. POST
 *     /v1/admin/email/test answers with the transport and, when the mail was refused, the reason and its code.
 *   v1.5.1 — 2026-11-04 — The test and group mail go through mail-gate.ts sendMail as operator mail (codebase analysis 2026-11-03, item B3).
 *   v1.5.0 — 2026-10-25 — secaudit2026oct22: PUT /v1/admin/ghii/:ghii, DELETE …/email and DELETE
 *     /v1/admin/ghii/:ghii write the operator trail (recordOperatorAction, area 'identity') when the
 *     record is another person's; the level is stored with verificationMethod 'operator'.
 *   v1.4.1 — 2026-10-22 — PUT /v1/admin/ghii/:ghii answers with the list row (adminGhiiRow) instead of the
 *     stored identity row, which carried the password hash and second-factor material to the operator
 *     and an operator agent (secaudit2026oct22, put-admin-ghii:returns-stored-identity-row).
 *   v1.4.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.3.0 — 2026-09-12 — GET /v1/admin/csm carries each CSM's description, schema mode and field
 *     counts. They sit in the definition the record already holds, and without them a list row
 *     could not say how hard a CSM bites or over how many fields.
 *   v1.2.0 — 2026-09-09 — GET /v1/admin/marketplace deleted: it read a table nothing writes and
 *     answered total 0 on every node, and the admin view fetched it without rendering it.
 *   v1.1.0 — 2026-09-08 — The GHII CORS write goes through services/node-admin/cors-overview.ts (setCorsList),
 *     the one implementation the aimeat_admin_cors_set tool calls too.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import { setCorsList } from '../../services/node-admin/cors-overview.js';
import type { EmailService } from '../../services/email.js';
import { sendMail } from '../../services/mail-gate.js';
import { verificationEmailHtml, magicLinkEmailHtml, notificationEmailHtml } from '../../services/email/templates.js';
import { emailReach } from '../../services/email/recipients.js';
import { mailTransportStatus } from '../../services/email/node-transport.js';
import { mailTransportHealth } from '../../services/email/transport-health.js';
import { getStats } from '../../services/stats.js';
import type { DirectoryService } from '../../services/catalogue/directory.js';
import type { PushService } from '../../services/notifications/push.js';
import type { GenesisPeeringService } from '../../services/genesis/peering.js';
import { TEMPLATE_IDS, SUPPORTED_LOCALES, getDefaultTemplate, seedDefaultTemplates } from '../../services/notifications/templates.js';
import type { TemplateId } from '../../services/notifications/templates.js';
import { LOCALES } from '../../i18n.js';
import { msmHosts, msmActionIds } from '../../services/csm/msm-parser.js';
import { operatorTrail } from './operator-trail.js';
import { adminGhiiRow } from './ghii-row.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { validateBody } from '../../models/schemas.js';
import { ProfileClearBody } from '../../models/write-body-schemas.js';
import { clearProfileContent, deleteLeftoverProfile, readProfileContent } from '../../services/owner/operator-profile.js';
import { deleteCsmAs } from '../../services/csm/csm-service.js';
import { callerOf } from '../../middleware/caller.js';
import { recordVerification } from '../../services/account/verification-history.js';
import { notText } from '../../utils/text-fields.js';

function param(p: string | string[]): string {
    return Array.isArray(p) ? p[0] : p;
}

export function adminFeaturesRouter(
    config: AimeatConfig,
    storage: Storage,
    services: {
        emailService: EmailService;
        directoryService: DirectoryService;
        pushService: PushService;
        genesisPeeringService: GenesisPeeringService;
    },
): Router {
    const router = Router();
    const auth = [requireAuth(), requireOperator(storage)] as const;

    /** DRY wrapper – catches errors and returns a standard 500 envelope. */
    const handle = (handler: (req: Request, res: Response) => Promise<void>) =>
        async (req: Request, res: Response) => {
            try {
                await handler(req, res);
            } catch (err) {
                res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
            }
        };

    // ── GHII Users ──────────────────────────────────────────

    router.get('/v1/admin/ghii', ...auth, handle(async (_req, res) => {
        const users = await storage.listGHIIs();
        res.json(success(config.nodeId, {
            ghii_users: users.map(adminGhiiRow),
            total: users.length,
        }));
    }));

    // The operator trail for an act in another person's identity record: a line on their account feed
    // and a usage row for the operator (services/operator-record/access-audit.ts). An act on the operator's
    // own record writes none (secaudit2026oct22, operator-cross-account-writes).
    const trail = operatorTrail(config, storage);
    const identityTrail = (req: Request, ghii: string, action: string, data?: Record<string, string>): Promise<void> =>
        trail.account(req.auth!, ghii, { area: 'identity', action, ...(data ? { data } : {}) });

    router.put('/v1/admin/ghii/:ghii', ...auth, handle(async (req, res) => {
        const ghii = param(req.params.ghii);
        const { verificationLevel } = req.body ?? {};

        if (verificationLevel === undefined || typeof verificationLevel !== 'number' || ![0, 1, 2].includes(verificationLevel)) {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'verificationLevel must be 0, 1, or 2'));
            return;
        }

        // The level is recorded as the operator's: verificationMethod 'operator'.
        const previousLevel = (await storage.getGHII(ghii))?.verificationLevel ?? 0;
        const updated = await storage.updateGHII(ghii, { verificationLevel: verificationLevel as 0 | 1 | 2 | 3, verificationMethod: 'operator' });
        if (!updated) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `GHII not found: ${ghii}`));
            return;
        }

        // The person reads both lines: no reason is asked or written, so none can tell of a suspicion.
        await identityTrail(req, ghii, 'verification-level', { level: String(verificationLevel), previous: String(previousLevel) });
        await recordVerification(storage, ghii, { level: verificationLevel as 0 | 1 | 2, previousLevel, method: 'operator', by: resolveIdentity(req.auth!, config.nodeId) });
        res.json(success(config.nodeId, { ghii_user: adminGhiiRow(updated) }));
        emitChange('features');
    }));

    router.delete('/v1/admin/ghii/:ghii/email', ...auth, handle(async (req, res) => {
        const ghii = param(req.params.ghii);
        const previousLevel = (await storage.getGHII(ghii))?.verificationLevel ?? 0;
        const updated = await storage.updateGHII(ghii, {
            emailHash: null as unknown as string,
            emailVerifiedAt: null as unknown as string,
            notificationEmail: null as unknown as string,
            verificationLevel: 0,
        });
        if (!updated) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `GHII not found: ${ghii}`));
            return;
        }
        await identityTrail(req, ghii, 'email-clear');
        if (previousLevel > 0) {
            await recordVerification(storage, ghii, { level: 0, previousLevel, method: 'operator', cause: 'email-cleared', by: resolveIdentity(req.auth!, config.nodeId) });
        }
        res.json(success(config.nodeId, { deleted: true, ghii }));
        emitChange('features');
    }));

    router.delete('/v1/admin/ghii/:ghii', ...auth, handle(async (req, res) => {
        const r = await deleteLeftoverProfile(storage, config, { ghii: param(req.params.ghii), principal: resolveIdentity(req.auth!, config.nodeId) });
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code, r.message));
            return;
        }
        res.json(success(config.nodeId, { deleted: true, ghii: r.ghii }));
        emitChange('features');
    }));

    // What the person's public profile shows, and the operator's act of clearing parts of it.
    router.get('/v1/admin/ghii/:ghii/profile', ...auth, handle(async (req, res) => {
        const r = await readProfileContent(storage, config, param(req.params.ghii));
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code, r.message));
            return;
        }
        res.json(success(config.nodeId, { ...r.content }));
    }));

    router.post('/v1/admin/ghii/:ghii/profile/clear', ...auth, validateBody(ProfileClearBody, config.nodeId), handle(async (req, res) => {
        const r = await clearProfileContent(storage, config, {
            target: param(req.params.ghii), principal: resolveIdentity(req.auth!, config.nodeId), parts: req.body.parts, reason: req.body.reason,
        });
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code, r.message));
            return;
        }
        res.json(success(config.nodeId, { ghii: r.ghii, cleared: r.cleared, person_told: r.told }));
    }));

    // PUT /v1/admin/ghii/:ghii/cors — Operator sets/clears CORS for any GHII user, by address or bare
    // owner name. The check, the write and the change event live in services/node-admin/cors-overview.ts, which
    // aimeat_admin_cors_set calls too; a missing person is refused here before anything is checked.
    router.put('/v1/admin/ghii/:ghii/cors', ...auth, handle(async (req, res) => {
        const ghii = param(req.params.ghii);
        const record = ghii.includes('@') ? await storage.getGHII(ghii) : await storage.getGHIIByOwner(ghii);
        if (!record) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `GHII not found: ${ghii}`));
            return;
        }
        const r = await setCorsList(storage, config, resolveIdentity(req.auth!, config.nodeId), ghii, (req.body ?? {}).allowed_origins);
        if (!r.ok) {
            res.status(r.code === 'NOT_FOUND' ? 404 : r.code === 'INVALID_INPUT' ? 400 : 500).json(error(config.nodeId, r.code, r.message));
            return;
        }
        res.json(success(config.nodeId, { ghii: r.kind === 'person' ? r.ghii : ghii, allowed_origins: r.allowed_origins }));
    }));

    // ── Email Status ────────────────────────────────────────

    /**
     * What the node has actually sent, from the counters services/email.ts already writes.
     *
     * The messages themselves are not kept, but every send, failure and retry is counted by type
     * (email_sent:verification and so on), and the Email page is the one screen where an operator
     * asks the question those counters answer. A type that has never been sent is absent from the
     * snapshot rather than zero, which is why `by_type` is passed through as it comes.
     */
    function emailCounts() {
        const snap = getStats()?.snapshot() as Record<string, unknown> | undefined;
        if (!snap) return { total: 0, failed: 0, retried: 0, last_7_days: 0, by_type: {}, counted: false };

        const daily = (snap.daily_history ?? {}) as Record<string, Record<string, number>>;
        const from = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
        let last7 = 0;
        for (const [day, counters] of Object.entries(daily)) {
            if (day < from) continue;
            for (const [key, value] of Object.entries(counters)) {
                if (key === 'email_sent' || key.startsWith('email_sent:')) last7 += value;
            }
        }
        return {
            total: Number(snap.email_sent ?? 0),
            failed: Number(snap.email_failed ?? 0),
            retried: Number(snap.email_retried ?? 0),
            last_7_days: last7,
            by_type: (snap.email_sent_by_type ?? {}) as Record<string, number>,
            counted: true,
        };
    }

    router.get('/v1/admin/email/status', ...auth, handle(async (_req, res) => {
        // The reach is read here so the page can say how many people a group send would go to
        // BEFORE it is pressed; the send itself uses the same function (services/email-recipients).
        const reach = await emailReach(storage);
        res.json(success(config.nodeId, {
            // The service as it runs: a Graph setting that could not be read leaves it off although configured.
            enabled: services.emailService.enabled,
            ...mailTransportStatus(config),
            smtp_host: config.smtpHost,
            smtp_port: config.smtpPort,
            smtp_from: config.smtpFrom,
            smtp_secure: config.smtpSecure,
            smtp_reject_unauthorized: config.smtpRejectUnauthorized,
            confirmation_required: config.emailConfirmationRequired,
            smtp_user_configured: !!config.smtpUser,
            smtp_pass_configured: !!config.smtpPass,
            recipients: {
                accounts: reach.accounts,
                with_address: reach.all.length,
                operators: reach.operatorAccounts,
                operators_with_address: reach.operators.length,
                unverified: reach.unverified,
                operators_unverified: reach.operatorsUnverified,
                deactivated: reach.deactivated,
                operators_deactivated: reach.operatorsDeactivated,
            },
            sent: emailCounts(),
        }));
    }));

    router.post('/v1/admin/email/test', ...auth, handle(async (req, res) => {
        const { to, template, locale: loc } = req.body ?? {};
        if (!to || typeof to !== 'string') {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'to (email address) is required'));
            return;
        }
        if (!services.emailService.enabled) {
            // When the transport could not start, its reason is the answer (a Graph setting missing or unreadable).
            const why = mailTransportHealth().lastFailure;
            res.status(400).json(error(config.nodeId, 'EMAIL_DISABLED', why ? `Email service is not running: ${why.message}` : 'Email service is not configured'));
            return;
        }
        const started = new Date().toISOString();
        const tplLocale = loc || 'en';
        let subject: string;
        let html: string;
        let text: string;
        switch (template) {
            case 'verification': {
                const r = verificationEmailHtml('123456', tplLocale);
                subject = 'AIMEAT Test — Verification Code'; html = r.html; text = r.text; break;
            }
            case 'magic_link': {
                const r = magicLinkEmailHtml('https://example.com/login?token=sample', tplLocale);
                subject = 'AIMEAT Test — Magic Link'; html = r.html; text = r.text; break;
            }
            default: {
                const r = notificationEmailHtml('AIMEAT Test Email', 'This is a test email from your AIMEAT node.', tplLocale);
                subject = 'AIMEAT Test Email'; html = r.html; text = r.text; break;
            }
        }
        const sent = await sendMail(services.emailService, { kind: 'operator', to, why: 'The operator\'s test mail, to the address the operator typed.' }, { form: 'html', subject, html, text }) === 'sent';
        // What the transport said when it refused this mail: the newest failure, if it came after the press.
        const last = mailTransportHealth().lastFailure;
        const failure = !sent && last && last.at >= started ? { code: last.code, message: last.message, status: last.status } : null;
        res.json(success(config.nodeId, { sent, template: template || 'notification', transport: config.emailTransport, ...(failure ? { error: failure } : {}) }));
        emitChange('features');
    }));

    router.post('/v1/admin/email/send-group', ...auth, handle(async (req, res) => {
        const { group, subject, body } = req.body ?? {};
        if (!subject || !body) {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'subject and body are required'));
            return;
        }
        const wrongField = notText(req.body, ['subject', 'body']);
        if (wrongField) {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', `${wrongField} must be text`));
            return;
        }
        // The request is judged before the service state: a group that does not exist is a bad
        // request whether or not this node can send, and answering EMAIL_DISABLED to it sends the
        // caller to fix the wrong thing.
        if (group !== 'operators' && group !== 'all') {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'group must be "operators" or "all"'));
            return;
        }
        if (!services.emailService.enabled) {
            res.status(400).json(error(config.nodeId, 'EMAIL_DISABLED', 'Email service is not configured'));
            return;
        }
        // The same count the status route prints on the button, from the same function. It lists
        // verified addresses of active accounts only, and counts the accounts it skips.
        const reach = await emailReach(storage);
        const recipients = group === 'operators' ? reach.operators : reach.all;
        const skippedUnverified = group === 'operators' ? reach.operatorsUnverified : reach.unverified;
        const skippedDeactivated = group === 'operators' ? reach.operatorsDeactivated : reach.deactivated;
        const { html: mailHtml, text: mailText } = notificationEmailHtml(subject as string, body as string);
        let sent = 0;
        for (const addr of recipients) {
            const ok = await sendMail(services.emailService, { kind: 'operator', to: addr, why: 'The operator\'s group mail, to the verified addresses emailReach lists.' },
                { form: 'html', subject: subject as string, html: mailHtml, text: mailText }) === 'sent';
            if (ok) sent++;
        }
        trail.node(req.auth!, 'email', 'send-group', { group, subject: String(subject), sent, total: recipients.length });
        res.json(success(config.nodeId, { sent, total: recipients.length, skipped_unverified: skippedUnverified, skipped_deactivated: skippedDeactivated, group }));
        emitChange('features');
    }));

    /** Generate code-default templates for a given locale */
    function emailTemplateDefaults(locale: string) {
        return [
            { id: 'verification', usedIn: 'ghii', ...verificationEmailHtml('123456', locale),
              params: ['{{code}}'], paramDescriptions: { '{{code}}': 'Verification code (e.g. 123456)' } },
            { id: 'magic_link', usedIn: 'ghii', ...magicLinkEmailHtml('https://example.com/login?token=sample', locale),
              params: ['{{url}}'], paramDescriptions: { '{{url}}': 'Magic login URL' } },
            { id: 'notification', usedIn: 'system', ...notificationEmailHtml('AIMEAT Notification', 'This is a sample notification message.', locale),
              params: ['{{subject}}', '{{body}}'], paramDescriptions: { '{{subject}}': 'Notification subject', '{{body}}': 'Notification body text' } },
        ];
    }

    /** Write a single template (html+text) to memory */
    async function writeEmailTplToMemory(id: string, locale: string, htmlContent: string, textContent: string) {
        const now = new Date().toISOString();
        const base = { ownerGaii: '__site__', visibility: 'private' as const, tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now };
        await storage.setMemory({ ...base, key: `_email_tpl/${id}/${locale}/html`, value: htmlContent });
        await storage.setMemory({ ...base, key: `_email_tpl/${id}/${locale}/text`, value: textContent });
    }

    router.get('/v1/admin/email/templates', ...auth, handle(async (req, res) => {
        const locale = (req.query.locale as string) || 'en';
        const defaults = emailTemplateDefaults(locale);

        const templates = [];
        for (const tpl of defaults) {
            const customHtmlRec = await storage.getMemory('__site__', `_email_tpl/${tpl.id}/${locale}/html`);
            const customTextRec = await storage.getMemory('__site__', `_email_tpl/${tpl.id}/${locale}/text`);
            templates.push({
                id: tpl.id,
                usedIn: tpl.usedIn,
                preview: (customHtmlRec?.value as string | undefined) ?? tpl.html,
                text: (customTextRec?.value as string | undefined) ?? tpl.text,
                defaultHtml: tpl.html,
                defaultText: tpl.text,
                isCustom: !!(customHtmlRec || customTextRec),
                params: tpl.params,
                paramDescriptions: tpl.paramDescriptions,
            });
        }

        // Check if any templates are seeded at all
        const seeded = templates.some(t => t.isCustom);
        res.json(success(config.nodeId, { templates, locale, seeded }));
    }));

    // POST /v1/admin/email/templates/seed — Seed the defaults for every shipped language into memory
    // NOTE: static routes MUST be before parameterized /:id routes
    router.post('/v1/admin/email/templates/seed', ...auth, handle(async (req, res) => {
        let count = 0;
        for (const locale of LOCALES) {
            const defaults = emailTemplateDefaults(locale);
            for (const tpl of defaults) {
                await writeEmailTplToMemory(tpl.id, locale, tpl.html, tpl.text);
                count++;
            }
        }
        trail.node(req.auth!, 'email', 'templates-seed', { templates: count });
        res.json(success(config.nodeId, { seeded: true, count }));
        emitChange('features');
    }));

    // POST /v1/admin/email/templates/reset — Delete all custom, re-seed defaults
    router.post('/v1/admin/email/templates/reset', ...auth, handle(async (req, res) => {
        const validIds = ['verification', 'magic_link', 'notification'];
        for (const locale of LOCALES) {
            for (const id of validIds) {
                await storage.deleteMemory('__site__', `_email_tpl/${id}/${locale}/html`);
                await storage.deleteMemory('__site__', `_email_tpl/${id}/${locale}/text`);
            }
        }
        let count = 0;
        for (const locale of LOCALES) {
            const defaults = emailTemplateDefaults(locale);
            for (const tpl of defaults) {
                await writeEmailTplToMemory(tpl.id, locale, tpl.html, tpl.text);
                count++;
            }
        }
        trail.node(req.auth!, 'email', 'templates-reset', { templates: count });
        res.json(success(config.nodeId, { reset: true, count }));
        emitChange('features');
    }));

    // PUT /v1/admin/email/templates/:id — Save custom template
    router.put('/v1/admin/email/templates/:id', ...auth, handle(async (req, res) => {
        const id = req.params.id as string;
        const locale = (req.body.locale as string) || 'en';
        const { html: htmlContent, text: textContent } = req.body;

        const validIds = ['verification', 'magic_link', 'notification'];
        if (!validIds.includes(id)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `Invalid template id: ${id}`));
            return;
        }

        await writeEmailTplToMemory(id, locale, htmlContent ?? '', textContent ?? '');
        trail.node(req.auth!, 'email', 'template-save', { template: id, locale });
        res.json(success(config.nodeId, { saved: true, id, locale }));
        emitChange('features');
    }));

    // DELETE /v1/admin/email/templates/:id — Reset single template to default
    router.delete('/v1/admin/email/templates/:id', ...auth, handle(async (req, res) => {
        const id = req.params.id as string;
        const locale = (req.query.locale as string) || 'en';

        await storage.deleteMemory('__site__', `_email_tpl/${id}/${locale}/html`);
        await storage.deleteMemory('__site__', `_email_tpl/${id}/${locale}/text`);

        // Re-seed this template's default
        const defaults = emailTemplateDefaults(locale);
        const tpl = defaults.find(d => d.id === id);
        if (tpl) {
            await writeEmailTplToMemory(id, locale, tpl.html, tpl.text);
        }

        trail.node(req.auth!, 'email', 'template-reset', { template: id, locale });
        res.json(success(config.nodeId, { reset: true, id, locale }));
        emitChange('features');
    }));

    // ── Directory Stats ─────────────────────────────────────

    router.get('/v1/admin/directory/stats', ...auth, handle(async (_req, res) => {
        const stats = services.directoryService.getStats({ accountReader: true });
        res.json(success(config.nodeId, stats));
    }));

    router.post('/v1/admin/directory/rebuild', ...auth, handle(async (_req, res) => {
        await services.directoryService.rebuildIndex();
        const stats = services.directoryService.getStats({ accountReader: true });
        res.json(success(config.nodeId, { rebuilt: true, stats }));
        emitChange('features');
    }));

    // ── Push Notifications ──────────────────────────────────

    router.get('/v1/admin/push', ...auth, handle(async (_req, res) => {
        const subs = await storage.listPushSubscriptions();
        const templates = await storage.listNotificationTemplates();

        // Build template map: merge stored with defaults
        const templateList: Array<Record<string, unknown>> = [];
        for (const locale of SUPPORTED_LOCALES) {
            for (const id of TEMPLATE_IDS) {
                const stored = templates.find(t => t.id === id && t.locale === locale);
                const def = getDefaultTemplate(id, locale);
                templateList.push({
                    id,
                    locale,
                    fields: stored ? stored.fields : def.fields,
                    placeholders: def.placeholders,
                    is_default: !stored,
                    updated_at: stored?.updatedAt ?? null,
                    updated_by: stored?.updatedBy ?? null,
                });
            }
        }

        res.json(success(config.nodeId, {
            // `enabled` is the EFFECTIVE state: the switch, the keys and the web-push module all
            // have to be there. `push_enabled` is the switch on its own, because a page that reads
            // the effective state and prints it as the switch's value tells the operator their
            // config says false when it says true.
            enabled: services.pushService.enabled,
            push_enabled: config.pushEnabled,
            vapid_configured: !!config.vapidPublicKey && !!config.vapidPrivateKey,
            // Already public: /v1/push/vapid-key serves it to anyone who is about to subscribe.
            // The page shows the ends of it, which is how an operator tells one deployed key pair
            // from another after a rotation invalidated every subscription.
            vapid_public_key: config.vapidPublicKey ?? null,
            // What ACTUALLY triggers a push. The page used to list four event types as though all
            // four were live; the default here is two, so on most nodes half that list sent nothing
            // and the page had no way to say so.
            push_notify_types: [...config.pushNotifyTypes],
            locales: [...SUPPORTED_LOCALES],
            total_subscriptions: subs.length,
            subscriptions: subs.map(s => ({
                owner_name: s.ownerName,
                endpoint: s.endpoint?.substring(0, 60) ?? '\u2014',
                created_at: s.createdAt,
                last_used_at: s.lastUsedAt,
            })),
            templates: templateList,
        }));
    }));

    // PUT /v1/admin/push/templates/:id/:locale — Save/update a template
    router.put('/v1/admin/push/templates/:id/:locale', ...auth, handle(async (req, res) => {
        const id = param(req.params.id);
        const locale = param(req.params.locale);
        if (!TEMPLATE_IDS.includes(id as TemplateId)) {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', `Invalid template id. Valid: ${TEMPLATE_IDS.join(', ')}`));
            return;
        }
        if (!SUPPORTED_LOCALES.includes(locale as typeof SUPPORTED_LOCALES[number])) {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', `Invalid locale. Valid: ${SUPPORTED_LOCALES.join(', ')}`));
            return;
        }
        const { fields } = req.body ?? {};
        if (!fields || typeof fields.body !== 'string') {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'fields.body is required'));
            return;
        }
        const def = getDefaultTemplate(id as TemplateId, locale);
        const record = await storage.upsertNotificationTemplate({
            id,
            locale,
            fields: {
                title: typeof fields.title === 'string' ? fields.title : undefined,
                body: fields.body,
                subject: typeof fields.subject === 'string' ? fields.subject : undefined,
            },
            placeholders: def.placeholders,
            updatedAt: new Date().toISOString(),
            updatedBy: req.auth!.owner,
        });
        trail.node(req.auth!, 'push', 'template-save', { template: id, locale });
        res.json(success(config.nodeId, { template: record }));
        emitChange('features');
    }));

    // POST /v1/admin/push/test — Send test notification to operator
    router.post('/v1/admin/push/test', ...auth, handle(async (req, res) => {
        const ownerName = req.auth!.owner;
        const ok = await services.pushService.sendNotification(ownerName, {
            title: 'AIMEAT: test notification',
            body: 'Notifications reach this device.',
            i18n: { title: { key: 'push_test.title' }, body: { key: 'push_test.body' } },
            icon: '/icons/icon-192.png',
            url: '/v1/admin?tab=push',
            tag: 'test',
        });
        if (!ok) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No push subscription found for your account, or notification failed'));
            return;
        }
        res.json(success(config.nodeId, { sent: true }));
        emitChange('features');
    }));

    // POST /v1/admin/push/templates/reset — Reset all templates to defaults
    router.post('/v1/admin/push/templates/reset', ...auth, handle(async (req, res) => {
        const count = await seedDefaultTemplates(storage, req.auth!.owner);
        trail.node(req.auth!, 'push', 'templates-reset', { templates: count });
        res.json(success(config.nodeId, { reset: true, count }));
        emitChange('features');
    }));

    // ── CSM Templates ───────────────────────────────────────

    router.get('/v1/admin/csm', ...auth, handle(async (_req, res) => {
        const csms = await storage.listCsms();
        res.json(success(config.nodeId, {
            templates: csms.map(c => {
                // The two questions a row has to answer — how hard does this bite, and over how
                // many fields — are in the definition the record already carries. Reading them
                // here is what saves the page a second call per row to answer them.
                const def = c.definition as {
                    schemaMode?: string;
                    dataSchema?: { required?: Record<string, unknown>; optional?: Record<string, unknown> };
                    service?: { description?: string };
                };
                return {
                    name: c.name,
                    service_type: c.serviceType,
                    registered_by: c.registeredBy,
                    registered_at: c.registeredAt,
                    updated_at: c.updatedAt,
                    federate: c.federate ?? false,
                    visibility: c.visibility ?? 'public',
                    version: c.version ?? 1,
                    description: def?.service?.description ?? '',
                    schema_mode: def?.schemaMode ?? 'open',
                    json_schema_key: c.jsonSchemaKey,
                    required_fields: Object.keys(def?.dataSchema?.required ?? {}).length,
                    optional_fields: Object.keys(def?.dataSchema?.optional ?? {}).length,
                };
            }),
            total: csms.length,
        }));
    }));

    // GET /v1/admin/csm/:name — CSM detail for admin dashboard
    router.get('/v1/admin/csm/:name', ...auth, handle(async (req, res) => {
        const name = req.params.name as string;
        const csm = await storage.getCsm(name);
        if (!csm) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `CSM "${name}" not found`));
            return;
        }
        res.json(success(config.nodeId, {
            name: csm.name,
            service_type: csm.serviceType,
            json_schema_key: csm.jsonSchemaKey,
            registered_by: csm.registeredBy,
            registered_at: csm.registeredAt,
            updated_at: csm.updatedAt,
            definition: csm.definition,
            semantic: csm.semantic ?? null,
            federate: csm.federate ?? false,
            visibility: csm.visibility ?? 'public',
            version: csm.version ?? 1,
        }));
    }));

    // DELETE /v1/admin/csm/:name — Delete CSM from admin dashboard. The operator gate above is the
    // ownership answer; a CSM a module uses is still refused (409 IN_USE).
    router.delete('/v1/admin/csm/:name', ...auth, handle(async (req, res) => {
        const name = req.params.name as string;
        const out = await deleteCsmAs({ storage, config }, callerOf(req, config.nodeId, storage), name, { asOperator: true });
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.status === 404 ? `CSM "${name}" not found` : out.message, out.status, out.details));
            return;
        }
        res.json(success(config.nodeId, { deleted: true, name }));
        emitChange('features');
    }));

    // ── MSM Integrations ────────────────────────────────────

    // The operator's listing carries WHERE each manifest points and WHAT it offers, which the
    // record already holds: `listMsms()` reads the whole definition and the answer used to throw it
    // away, so five manifests describing one RSS feed read as five separate integrations. Both are
    // derived from the definition in memory, so this costs no extra read.
    router.get('/v1/admin/msm', ...auth, handle(async (_req, res) => {
        const msms = await storage.listMsms();
        res.json(success(config.nodeId, {
            integrations: msms.map(m => {
                const service = (m.definition as Record<string, unknown>)?.service;
                const description = service && typeof service === 'object'
                    ? (service as Record<string, unknown>).description
                    : undefined;
                return {
                    name: m.name,
                    description: typeof description === 'string' ? description : '',
                    category: m.category,
                    auth_type: m.authType,
                    actions_count: m.actionsCount,
                    actions: msmActionIds(m.definition),
                    hosts: msmHosts(m.definition),
                    registered_by: m.registeredBy,
                    registered_at: m.registeredAt,
                    updated_at: m.updatedAt,
                    federate: m.federate ?? false,
                };
            }),
            total: msms.length,
        }));
    }));

    // GET /v1/admin/msm/:name — MSM detail for admin dashboard
    router.get('/v1/admin/msm/:name', ...auth, handle(async (req, res) => {
        const name = req.params.name as string;
        const msm = await storage.getMsm(name);
        if (!msm) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `MSM "${name}" not found`));
            return;
        }
        res.json(success(config.nodeId, {
            name: msm.name,
            category: msm.category,
            auth_type: msm.authType,
            actions_count: msm.actionsCount,
            registered_by: msm.registeredBy,
            registered_at: msm.registeredAt,
            updated_at: msm.updatedAt,
            federate: msm.federate ?? false,
            definition: msm.definition,
        }));
    }));

    // PUT /v1/admin/msm/:name — Update MSM metadata (description, federate)
    router.put('/v1/admin/msm/:name', ...auth, handle(async (req, res) => {
        const name = req.params.name as string;
        const msm = await storage.getMsm(name);
        if (!msm) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `MSM "${name}" not found`));
            return;
        }

        const updates: Partial<import('../../storage/interface.js').MsmRecord> = {};
        if (req.body.description !== undefined) {
            // Update description in the definition
            const def = { ...msm.definition } as Record<string, unknown>;
            if (def.service && typeof def.service === 'object') {
                (def.service as Record<string, unknown>).description = req.body.description;
            }
            updates.definition = def;
        }
        if (typeof req.body.federate === 'boolean') {
            updates.federate = req.body.federate;
        }
        updates.updatedAt = new Date().toISOString();

        const updated = await storage.updateMsm(name, updates);
        if (!updated) {
            res.status(500).json(error(config.nodeId, 'UPDATE_FAILED', 'Failed to update MSM'));
            return;
        }
        await trail.account(req.auth!, msm.registeredBy, { area: 'msm', action: 'update', subject: name, data: { federate: updated.federate ? 'yes' : 'no' } });
        res.json(success(config.nodeId, {
            name: updated.name,
            category: updated.category,
            auth_type: updated.authType,
            actions_count: updated.actionsCount,
            registered_by: updated.registeredBy,
            registered_at: updated.registeredAt,
            updated_at: updated.updatedAt,
            federate: updated.federate ?? false,
        }));
        emitChange('features');
    }));

    // DELETE /v1/admin/msm/:name — Delete MSM from admin dashboard
    router.delete('/v1/admin/msm/:name', ...auth, handle(async (req, res) => {
        const name = req.params.name as string;
        const msm = await storage.getMsm(name);
        if (!msm) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `MSM "${name}" not found`));
            return;
        }
        await storage.deleteMsm(name);
        await trail.account(req.auth!, msm.registeredBy, { area: 'msm', action: 'delete', subject: name });
        res.json(success(config.nodeId, { deleted: true, name }));
        emitChange('features');
    }));

    // ── Genesis Peers (Cross-Federation) ────────────────────

    router.get('/v1/admin/genesis-peers', ...auth, handle(async (_req, res) => {
        const peers = await storage.listGenesisPeers();
        const networkStats = await services.genesisPeeringService.getNetworkStats('operator');
        res.json(success(config.nodeId, {
            peers: peers.map(p => ({
                id: p.id,
                genesis_node_id: p.genesisNodeId,
                genesis_url: p.genesisUrl,
                status: p.status,
                last_sync_at: p.lastSyncAt,
                created_at: p.createdAt,
                updated_at: p.updatedAt,
            })),
            total: peers.length,
            network_stats: networkStats,
        }));
    }));

    router.post('/v1/admin/genesis-peers/:id/approve', ...auth, handle(async (req, res) => {
        const id = param(req.params.id);
        const peer = await services.genesisPeeringService.approvePeering(id);
        if (!peer) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Genesis peer not found: ${id}`));
            return;
        }
        trail.node(req.auth!, 'genesis-peer', 'approve', { id, peer: peer.genesisNodeId });
        res.json(success(config.nodeId, { peer, status: 'approved' }));
        emitChange('features');
    }));

    router.post('/v1/admin/genesis-peers/:id/suspend', ...auth, handle(async (req, res) => {
        const id = param(req.params.id);
        const peer = await services.genesisPeeringService.suspendPeering(id);
        if (!peer) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Genesis peer not found: ${id}`));
            return;
        }
        trail.node(req.auth!, 'genesis-peer', 'suspend', { id, peer: peer.genesisNodeId });
        res.json(success(config.nodeId, { peer, status: 'suspended' }));
        emitChange('features');
    }));

    router.delete('/v1/admin/genesis-peers/:id', ...auth, handle(async (req, res) => {
        const id = param(req.params.id);
        const peer = await storage.getGenesisPeer(id);
        const deleted = await services.genesisPeeringService.removePeering(id);
        if (!deleted) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Genesis peer not found: ${id}`));
            return;
        }
        trail.node(req.auth!, 'genesis-peer', 'remove', { id, peer: peer?.genesisNodeId ?? id });
        res.json(success(config.nodeId, { deleted: true, id }));
        emitChange('features');
    }));

    return router;
}
