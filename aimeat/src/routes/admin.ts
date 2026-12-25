/**
 * @file src/routes/admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Top-level admin router — operator authentication (timing-safe password, ephemeral
 *   in-memory sessions) and composition of the domain-split admin sub-routers.
 *
 * @structure
 *   - adminRouter(config, storage, maintenanceCache?, provenance?, consulService?, peers?): mounts sub-routers
 *   - admitAdmin (the admin password through services/node-admin/password.ts) / adminSessions /
 *     create+validateAdminSession: in-memory 1h operator sessions
 *   - imports adminConfig/Monitoring/Agents/Maintenance/Economy/Memory sub-routers
 *
 * @version-history
 *   2026-12-25 -- DELETE /v1/admin/owners/:name answers `provider_access_left`, the providers that did not end
 *     the node's access to a connected account (security review, decisions of portions 53 and 54).
 *   2026-12-23 -- DELETE /v1/admin/owners/:name says when goose keeps its copy of the account's conversations (security review portion 42).
 *   2026-12-23 -- GET /v1/admin/setup is in the language of the request (en, fi, es; admin/setup-html-words.ts).
 *   2026-12-23 -- The morsels moved today leave out the rows that divide an earlier hold, which counted one
 *     hold twice (services/wallet-stats.ts DIVIDING_TYPES; security review portion 43, F-b28ee41945).
 *   2026-12-23 -- The dashboard's money sums leave test payments out, and answer refunds and test payments
 *     as numbers of their own (commerce/money-totals.ts; security review portion 43, F-52cac75f0b).
 *   2026-12-22 -- The mint history lists a pacing pack taken back after its refund (`pacing_pack_refund`)
 *     (security review portion 34, F-1cfb949def).
 *   2026-12-22 -- POST /v1/admin/owners/:name/disable takes `stop_paid_contracts`, off unless given
 *     (services/owner/operator-close.ts), and GET /v1/admin/owners answers `paid_contracts_stopped` (Jouni, 2026-12-22).
 *   2026-12-21 -- Mounts admin/owner-connector.ts: the operator gives one person's connector its anchor and
 *     moves their named agents onto a key, when agents.operator_anchors is on.
 *   2026-12-15 -- The setup token's "TOTP armed" test is twoStepArmed (services/passkeys.ts), not written inline (coherence R13).
 *   2026-12-13 -- GET /v1/admin/owners answers `home_ghii` for a member account of a person of another node
 *     (services/federation/member-account/account.ts), read in one query and only when the list holds one.
 *   2026-12-13 -- DELETE /v1/admin/owners/:name: the operator erases an account that is already
 *     deactivated (services/owner/operator-erase.ts); an active account answers 409 ACCOUNT_ACTIVE.
 *   2026-12-02 -- The dashboard's burn-mint ratio is not applicable (`applicable: false`, no warning, no
 *     effect on the status) when nothing was minted in 30 days or on a store place (Solo walk, B10).
 *   2026-11-15 -- adminTestMoneyRouter mounted: GET /v1/admin/test-money/ledger, the test money books (audit M139).
 *   2026-11-13 -- GET /v1/admin/dashboard reads the agents, actions, boards, work items and the 24-hour count
 *     through services/node-admin/activity.ts, which aimeat_admin_stats reads too (structure programme 2026-11, unit 2b).
 *   2026-12-24 -- adminBackupsRouter mounted: the backups of the whole server.
 *   2026-11-05 -- adminKeyReencryptRouter mounted: the data key's re-encrypt job (codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-04 -- The wrong-password count is kept in the node's storage (checkAdminPasswordOnNode), so
 *     every process shares it; admitAdmin is async (codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-04 -- The admin password is checked by checkAdminPassword (services/admin-password.ts) on
 *     the setup pages and on POST /v1/admin/seed-examples, with one count of wrong passwords per address
 *     shared with the build-with-you operator routes: seed-examples had only the node's global limit
 *     (codebase analysis 2026-11-03, item A12).
 *   2026-11-02 -- POST /v1/admin/setup/register moved to routes/admin/setup-register.ts unchanged, where it
 *     now asks for the one-time setup code on a node without an operator (Jouni, 2026-11-02).
 *   2026-10-23 — POST /v1/admin/setup/token is behind OWNER_KEY_LOGIN_REMOVED_IN like POST /v1/auth/token's
 *     owner branch (410 OWNER_KEY_LOGIN_OFF from 4.0.0), and POST /v1/admin/setup/register needs a
 *     password, the new operator's only way to sign in (secaudit2026oct22; Jouni, 2026-10-23). GET
 *     /v1/admin/setup opens on the Register tab while the node has no operator (Jouni, 2026-10-24).
 *   2026-10-22 — POST /v1/admin/setup/token keeps the rules of POST /v1/auth/token's owner branch: a
 *     deactivated account is refused, an account with two-step sign-in armed gets 401
 *     SECOND_FACTOR_REQUIRED naming the password sign-in, and the token is bound to a session row
 *     (secaudit2026oct22, admin-setup-token/owner-key-sign-in-after-removal-without-second-factor).
 *   2026-10-19 — GET /v1/admin/owners gives every listed agent its `avatar` (services/agent-avatar.ts), one batched read for all owners' agents.
 *   2026-10-27 — The dashboard's platform-fee receivable counts only the records the checkout writes
 *     (commerce/platform-fee.ts sumPlatformFees): an account holder's namespace and a positive numeric
 *     fee (secaudit2026oct26, routes/admin.ts:dashboard:any-namespace-platform-fee-records).
 *   2026-10-16 — The dashboard's checkout counts, money volume and platform-fee receivable read every
 *     record under their prefix (storage/memory-pages.ts), not the first 2000 in key order (QA audit S8-10).
 *   2026-10-16 — Setup's owner row, profile row and welcome bonus are written in one transaction, and
 *     a failed profile write is no longer swallowed (QA audit E6-02).
 *   2026-10-16 — Disabling and enabling an account writes the operator trail (QA audit E2-04).
 *   2026-10-15 — The dashboard counts morsels in circulation from the account holders' balances (morselsInCirculation), not from agent rows, which are always 0; the ledger figures are summed in the database (sumTransactionsByType), not from the newest 10 000 rows (feature-list audit #169).
 *   v1.12.1 — 2026-10-12 — The economy figures count the burned share of pacing (`pacing_burn`) as burned
 *     and pacing packs bought with money as created; the page said "0 burned" while pacing burned.
 *   v1.12.0 — 2026-10-11 — The dashboard's commerce block names the morsel volume pacing_volume_*,
 *     counting the pacing ledger legs too; sales_volume_* mirror it, marked deprecated, until 4.0.0
 *     (a morsel is pacing, not a price).
 *   v1.11.0 — 2026-10-09 — POST /v1/admin/setup/register answers 410 SETUP_CLOSED, before any write,
 *     once an owner holds the operator role, unless AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR is on
 *     (test nodes). A successful register deletes the boot's admin-setup-secret file. The admin
 *     password used to create an operator for the life of the process, also on a node that had
 *     operators (secrets audit 2026-10-09, 1.4).
 *   v1.10.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2). adminNodeUpdateRouter takes storage.
 *   v1.9.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.8.0 — 2026-09-30 — Mounts adminNodeUpdateRouter: GET /v1/admin/node-update, the npm version check.
 *   v1.7.0 — 2026-09-15 — POST /v1/admin/seed-examples runs the boot's package sync: only a package
 *     whose bundled content changed gets a new version, and the listing keeps its counts.
 *   v1.6.0 — 2026-09-12 — GET /v1/admin/owners answers display_name as null rather than dropping
 *     the key: a row for an owner with no display name was a different shape from every other row,
 *     and openapi.yaml now states the three lifecycle fields the answer has carried since v1.3.0.
 *   v1.5.0 — 2026-09-08 — setup/register judges the password before it creates the owner; a weak
 *     one used to leave a half-made account behind.
 *   v1.4.0 — 2026-09-04 — DELETE /v1/admin/owners/:name/totp: the operator reset for two-step
 *     sign-in. Removing it needs a code from the very device that was lost, so until now losing
 *     the phone and the backup codes ended the account. Records an account event on the target.
 *   v1.3.0 — 2026-08-23 — Owner deactivation doors (BR-04): POST /v1/admin/owners/:name/disable
 *     and /enable, operator-only, never on yourself; the owners list carries the lifecycle state.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-07-13 — Extract ADMIN_LOGIN_HTML / ADMIN_SETUP_HTML to ./admin/setup-html.ts (max-file-lines)
 *   v1.2.0 — 2026-07-16 — GET /v1/admin/owners rosters via getAgentsByOwners (one IN, was per-owner)
 */
import { Router } from 'express';
import { z } from 'zod';
import { FEDERATION_PROVIDER } from '../services/federation/member-account/lookup.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { TransactionTypeSum } from '../storage/repositories/wallet.repository.js';
import { morselsInCirculation } from '../services/morsel.js';
import { DIVIDING_TYPES } from '../services/wallet-stats.js';
import { nodeActivity } from '../services/node-admin/activity.js';
import { requireAuth, requireOperator } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { randomBytes } from 'node:crypto';
import { checkAdminPasswordOnNode, adminPasswordLimitedMessage } from '../services/node-admin/password.js';
import { sign } from '../auth/keypair.js';
import { resolveIdentity } from '../utils/gaii.js';
import { issueJWT, generateSessionId } from '../auth/jwt.js';
// admin-dashboard.ts SSR removed — admin UI is now a SPA at /v1/admin
import type { ConfigProvenance } from '../services/config/provenance.js';
import type { ConsulConfigService } from '../services/consul-config.js';
import { emitChange } from '../services/event-bus.js';
import { reactivateOwnerByOperator } from '../services/owner/lifecycle.js';
import { closeOwnerByOperator } from '../services/owner/operator-close.js';
import { stoppedClosings } from '../services/account/contracts-stopped.js';
import { validateBody } from '../models/schemas.js';
import { resetTotpByOperator } from '../services/totp-recovery.js';
import { eraseOwnerByOperator } from '../services/owner/operator-erase.js';
import { erasedChatNote } from '../services/chat/threads.js';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Sub-routers (domain-split from admin.ts)
import { adminConfigRouter } from './admin/config.js';
import { adminKeyReencryptRouter } from './admin/key-reencrypt.js';
import { adminBackupsRouter } from './admin/backups.js';
import { adminNodeUpdateRouter } from './admin/node-update.js';
import { adminMonitoringRouter } from './admin/monitoring.js';
import { adminAgentsRouter } from './admin/agents.js';
import { adminOwnerConnectorRouter } from './admin/owner-connector.js';
import { adminMaintenanceRouter } from './admin/maintenance.js';
import { adminEconomyRouter } from './admin/economy.js';
import { adminMemoryRouter } from './admin/memory.js';
import { adminTestMoneyRouter } from './admin/test-money.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { ADMIN_LOGIN_HTML, ADMIN_SETUP_HTML } from './admin/setup-html.js';
import { setupPageInLanguage } from './admin/setup-html-words.js';
import { resolveLocale } from '../i18n.js';
import { registerSetupRegisterRoute } from './admin/setup-register.js';
import { logger } from '../utils/logger.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { legacyMorselFieldsLive, MORSEL_PRICE_DEPRECATION } from '../config/pacing.js';
import { OWNER_KEY_LOGIN_REMOVED_IN, ownerKeyLoginAllowed } from '../config/security.js';
import { noteDeprecatedUse, removedFrom } from '../services/deprecation.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import { sumCheckoutSales, sumOperatorFees, type MoneySales } from '../commerce/money-totals.js';
import { readAvatarsOrEmpty } from '../services/agent/avatar.js';
import { twoStepArmed } from '../services/passkeys.js';

/** The body of POST /v1/admin/owners/:name/disable: none, or the choice about its paid contracts. */
const OwnerDisableSchema = z.object({ stop_paid_contracts: z.boolean().optional() }).optional();

export function adminRouter(
    config: AimeatConfig,
    storage: Storage,
    maintenanceCache?: {
        get: () => import('../storage/interface.js').MaintenanceState;
        set: (state: import('../storage/interface.js').MaintenanceState) => void;
    },
    provenance?: ConfigProvenance,
    consulService?: ConsulConfigService | null,
    peers?: Map<string, import('../services/federation.js').PeerInfo>,
): Router {
    const router = Router();

    /** The address over the wrong-password count: 429 with when to try again (services/node-admin/password.ts). */
    function refuseAdminLimited(res: import('express').Response, check: { retryAfterSec: number; max: number; windowSec: number }): void {
        res.setHeader('Retry-After', String(check.retryAfterSec));
        res.status(429).json(error(config.nodeId, 'RATE_LIMITED', adminPasswordLimitedMessage(check), undefined,
            { setting: 'security.admin_auth_rate_limit_max', max_wrong: check.max, window_seconds: check.windowSec, retry_after_seconds: check.retryAfterSec }));
    }

    // ── Admin session management (in-memory, ephemeral) ──
    const adminSessions = new Map<string, { createdAt: number }>();
    const ADMIN_SESSION_TTL = 3600_000; // 1 hour

    function createAdminSession(): string {
        const sessionId = randomBytes(32).toString('hex');
        adminSessions.set(sessionId, { createdAt: Date.now() });
        return sessionId;
    }

    function validateAdminSession(sessionId: string): boolean {
        const session = adminSessions.get(sessionId);
        if (!session) return false;
        if (Date.now() - session.createdAt > ADMIN_SESSION_TTL) {
            adminSessions.delete(sessionId);
            return false;
        }
        return true;
    }

    /** Parse a named cookie from the raw Cookie header */
    function getCookie(req: import('express').Request, name: string): string | undefined {
        const header = req.headers.cookie;
        if (!header) return undefined;
        const match = header.split(';').map(c => c.trim()).find(c => c.startsWith(name + '='));
        return match ? decodeURIComponent(match.slice(name.length + 1)) : undefined;
    }

    /** Inject CSP nonce attributes into all <script> and <style> tags in an HTML string */
    function injectCspNonce(html: string, res: import('express').Response): string {
        const nonce = res.locals.cspNonce as string || '';
        if (!nonce) return html;
        return html
            .replace(/<script(?=[ >])/g, `<script nonce="${nonce}"`)
            .replace(/<style(?=[ >])/g, `<style nonce="${nonce}"`);
    }

    // ── Admin Setup Pages (password-protected, no JWT needed) ──

    /** Set the admin session cookie on a response */
    function setSessionCookie(res: import('express').Response, sessionId: string): void {
        const isHttps = config.baseUrl?.startsWith('https://');
        res.setHeader('Set-Cookie',
            `admin_session=${sessionId}; HttpOnly; SameSite=Strict; Path=/v1/admin; Max-Age=3600${isHttps ? '; Secure' : ''}`);
    }

    // POST /v1/admin/setup/auth — authenticate with admin password, get session cookie
    const adminAuthLimit = rateLimit(() => ({ max: config.adminAuthRateLimitMax, windowMs: config.adminAuthRateLimitWindowMs }));
    router.post('/v1/admin/setup/auth', adminAuthLimit, async (req, res) => {
        const pw = (req.headers['x-admin-password'] as string) ?? req.body?.admin_password ?? '';
        const check = await checkAdminPasswordOnNode(config, req.ip ?? '', pw);
        if (check.kind === 'limited') { refuseAdminLimited(res, check); return; }
        if (check.kind !== 'ok') {
            res.status(401).json({ ok: false, error: 'Invalid admin password' });
            return;
        }
        const sessionId = createAdminSession();
        setSessionCookie(res, sessionId);
        res.json({ ok: true, session_id: sessionId });
    });

    // GET /v1/admin/setup — setup wizard (password never embedded in HTML)
    router.get('/v1/admin/setup', async (req, res) => {
        // No account exists yet, so the page takes the request's language (?lang, the language cookie, Accept-Language).
        const lang = resolveLocale(typeof req.query.lang === 'string' ? req.query.lang : undefined, req.headers.cookie, req.headers['accept-language']);
        res.vary('Accept-Language');
        // Check if already authenticated via session cookie
        const sessionId = getCookie(req, 'admin_session');
        if (sessionId && validateAdminSession(sessionId)) {
            // A node with no operator opens on the Register tab: the first visit is the one that makes it.
            const { anyOperator } = await storage.operatorAccountState();
            const page = setupPageInLanguage(ADMIN_SETUP_HTML, lang).replace(/\{\{NODE_ID\}\}/g, config.nodeId).replace(/\{\{START_TAB\}\}/g, anyOperator ? 'login' : 'register');
            res.type('text/html').send(injectCspNonce(page, res));
            return;
        }
        // Show login page (no password embedded anywhere)
        res.type('text/html').send(injectCspNonce(setupPageInLanguage(ADMIN_LOGIN_HTML, lang), res));
    });

    // POST /v1/admin/setup/register — the first operator (routes/admin/setup-register.ts)
    /**
     * The admin session (cookie or header) or the admin password in its header (NOT a query
     * parameter), the password through the one check. False when it answered the refusal: 429 for an
     * address over the wrong-password count, else `unauthorized`.
     */
    async function admitAdmin(req: import('express').Request, res: import('express').Response, unauthorized: () => void): Promise<boolean> {
        const sessionId = getCookie(req, 'admin_session') ?? (req.headers['x-admin-session'] as string);
        if (sessionId && validateAdminSession(sessionId)) return true;
        const check = await checkAdminPasswordOnNode(config, req.ip ?? '', req.headers['x-admin-password']);
        if (check.kind === 'ok') return true;
        if (check.kind === 'limited') refuseAdminLimited(res, check);
        else unauthorized();
        return false;
    }
    const invalidAdminPassword = (res: import('express').Response) => () => {
        res.status(401).json({ ok: false, error: 'Invalid admin password' });
    };

    registerSetupRegisterRoute(router, {
        config, storage, rateLimiter: adminAuthLimit,
        admitAdmin: (req, res) => admitAdmin(req, res, invalidAdminPassword(res)),
    });

    // POST /v1/admin/setup/token — sign + get JWT for an owner (password-protected)
    router.post('/v1/admin/setup/token', adminAuthLimit, async (req, res) => {
        if (!await admitAdmin(req, res, invalidAdminPassword(res))) return;

        // The account-key sign-in, under the same version gate as POST /v1/auth/token's owner branch:
        // removed in OWNER_KEY_LOGIN_REMOVED_IN (4.0.0) whatever the setting says. This route had kept
        // signing owners in with the key after the removal (secaudit2026oct22; Jouni, 2026-10-23).
        if (!ownerKeyLoginAllowed(config)) {
            const removed = removedFrom(OWNER_KEY_LOGIN_REMOVED_IN);
            res.status(410).json(error(config.nodeId, 'OWNER_KEY_LOGIN_OFF',
                removed
                    ? `Signing in with your account key was removed in ${OWNER_KEY_LOGIN_REMOVED_IN}. Sign in with your password instead.`
                    : 'This service no longer signs you in with your account key. Sign in with your password instead.',
                undefined, { sign_in: 'POST /v1/ghii/login', successor: '/v1/ghii/login', ...(removed ? { removed_in: OWNER_KEY_LOGIN_REMOVED_IN } : {}) }));
            return;
        }
        noteDeprecatedUse({
            kind: 'owner_key_login', removedIn: OWNER_KEY_LOGIN_REMOVED_IN, successor: '/v1/ghii/login',
            notice: 'POST /v1/admin/setup/token was called with an owner name and an account key (the owner-key sign-in).',
        });

        const { owner: ownerName, private_key } = req.body ?? {};
        if (!ownerName || !private_key) {
            res.status(400).json({ ok: false, error: 'owner and private_key are required' });
            return;
        }

        const ownerRecord = await storage.getOwner(ownerName);
        if (!ownerRecord) {
            res.status(404).json({ ok: false, error: `Owner not found: ${ownerName}` });
            return;
        }

        const timestamp = new Date().toISOString();
        const message = ownerName + config.nodeId + timestamp;
        const signature = await sign(private_key, message);

        // Verify signature matches stored public key (sanity check)
        const { verify: ed25519Verify } = await import('../auth/keypair.js');
        const valid = await ed25519Verify(ownerRecord.publicKey, message, signature);
        if (!valid) {
            res.status(401).json({ ok: false, error: 'Private key does not match the owner\'s public key' });
            return;
        }

        // THE SAME RULES AS POST /v1/auth/token's owner branch, which signs in with the same key: a
        // deactivated account is refused before the mint, an account with two-step sign-in armed does
        // not sign in with the key alone, and the token is bound to a session row so signing out
        // everywhere ends it. Without them the admin secret and a copied account key opened an
        // owner (and operator) session past the account's own second factor (secaudit2026oct22).
        if (ownerRecord.disabledAt) {
            res.status(403).json({ ok: false, error: 'This account has been deactivated' });
            return;
        }
        const ownerGhiiRecord = await storage.getGHII(`${ownerName}@${config.nodeId}`);
        if (twoStepArmed(ownerGhiiRecord)) {
            res.status(401).json({ ok: false, code: 'SECOND_FACTOR_REQUIRED', sign_in: 'POST /v1/ghii/login',
                error: 'This account uses two-step sign-in, so the account key alone does not sign you in. Sign in on the front page with your password and the code from your app, then open /v1/admin.' });
            return;
        }
        const setupSessionId = generateSessionId();
        const issuedAt = new Date();
        const expiresAt = new Date(issuedAt.getTime() + config.jwtTtlSeconds * 1000);
        const token = await issueJWT({
            sub: ownerName,
            owner: ownerName,
            node: config.nodeId,
            roles: [...ownerRecord.roles],
        }, config.jwtTtlSeconds, setupSessionId);
        await storage.createSession({
            sessionId: setupSessionId, gaii: ownerName, owner: ownerName,
            issuedAt: issuedAt.toISOString(), expiresAt: expiresAt.toISOString(),
        });

        res.json({
            ok: true,
            token,
            expires_at: expiresAt.toISOString(),
            roles: ownerRecord.roles,
            dashboard_url: '/v1/admin',
        });
    });

    // GET /v1/admin/dashboard — node overview (operator only)
    router.get('/v1/admin/dashboard', requireAuth(), requireOperator(storage), async (_req, res) => {
        const owners = await storage.listOwners();
        const now = Date.now();
        // The agents, actions, boards and work items, and the 24-hour count, are
        // services/node-admin/activity.ts, which aimeat_admin_stats reads too.
        const { agents, actions, boards, allWork, activeAgents24h: activeAgents } = await nodeActivity(storage, now);
        const chatInstances = await storage.listChatInstances({});
        const allDisputes = await storage.listAllDisputes();

        const dayStart = new Date();
        dayStart.setUTCHours(0, 0, 0, 0);
        // A balance lives on the person, never on an agent row (which is always 0), so the supply is
        // the account holders' balances, as aimeat_admin_stats counts it (feature-list audit #169).
        const totalMorsels = await morselsInCirculation(storage);

        // §14.2 / §14.3: economy metrics from the transaction ledger, summed in the database per type
        // for all time, the last 30 days and today. Summed from listAllTransactions, the "all time"
        // figures covered only its newest 10 000 rows (feature-list audit #169).
        const thirtyDaysAgo = new Date(now - 30 * 86_400_000);
        const [sumsAll, sums30d, sumsToday] = await Promise.all([
            storage.sumTransactionsByType(),
            storage.sumTransactionsByType(thirtyDaysAgo.toISOString()),
            storage.sumTransactionsByType(dayStart.toISOString()),
        ]);
        const sumOf = (rows: TransactionTypeSum[], types: readonly string[], field: 'total' | 'absTotal' | 'count'): number =>
            rows.filter(r => types.includes(r.type)).reduce((s, r) => s + r[field], 0);

        // Supply in: mints, grants and pacing capacity bought with money. Supply out: every burn,
        // the work network fee's (`burn`) and the burned share of a pacing charge (`pacing_burn`).
        // A pack whose payment went back is a negative row (commerce/pacing-pack.ts), so it comes off the sum.
        const MINT_TYPES = ['mint', 'welcome_bonus', 'daily_allowance', 'pacing_pack', 'pacing_pack_refund'] as const;
        const BURN_TYPES = ['burn', 'pacing_burn'] as const;
        // Pacing volume: what users' owners were debited in morsels for uses. A morsel is pacing, not a
        // price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa), so this is not a
        // sales figure. It counts the pacing legs (pacing_charge + pacing_burn) and the spend legs the
        // 3.26.x morsel-price flows wrote, so history before the ruling stays in the total. The fee leg
        // (marketplace_fee) is the operator's share of that pacing.
        const PACING_SPEND_TYPES = ['pacing_charge', 'pacing_burn', 'commerce_spend', 'offer_spend', 'org_offer_spend', 'app_purchase'] as const;

        const totalMinted = sumOf(sumsAll, MINT_TYPES, 'total');
        const totalBurned = sumOf(sumsAll, BURN_TYPES, 'absTotal');
        const minted30d = sumOf(sums30d, MINT_TYPES, 'total');
        const burned30d = sumOf(sums30d, BURN_TYPES, 'absTotal');
        const pacingVolumeAllTime = sumOf(sumsAll, PACING_SPEND_TYPES, 'absTotal');
        const pacingVolumeToday = sumOf(sumsToday, PACING_SPEND_TYPES, 'absTotal');
        const operatorFeesAllTime = sumOf(sumsAll, ['marketplace_fee'], 'total');
        const operatorFeesToday = sumOf(sumsToday, ['marketplace_fee'], 'total');
        // Daily metrics (§14.2)
        const transactionsToday = sumsToday.reduce((s, r) => s + r.count, 0);
        // A row that divides an earlier hold moved no balance; the hold's own row is counted already.
        const morselsTransactedToday = sumsToday.reduce((s, r) => s + (DIVIDING_TYPES.has(r.type) ? 0 : r.absTotal), 0);
        const networkFeesToday = sumOf(sumsToday, ['network_fee'], 'absTotal');
        const burnedToday = sumOf(sumsToday, BURN_TYPES, 'absTotal');
        const dailyAllowancesIssuedToday = sumOf(sumsToday, ['daily_allowance'], 'count');

        // Checkout-session lifecycle counts (commerce.session.* memory records, buyer-side truth) +
        // real-money (EUR/USD) volume per currency, kept entirely separate from morsels.
        const sessionCounts = { open: 0, completed: 0, cancelled: 0, expired: 0, total: 0 };
        // Completed money sales, what of them went back, and test payments, by currency (commerce/money-totals.ts).
        let moneySales: MoneySales = { volume: {}, refunds: {}, test: {} };
        const operatorMoneyFees: Record<string, number> = {}; // operator's platform-fee cut, by currency
        try {
            // Every record, page by page: a window of 2000 in key order made these totals short past
            // 2000 records with nothing to say so (QA audit S8-10).
            const { items: sessionRecs } = await listAllMemoryPages(storage, { prefix: 'commerce.session.' });
            for (const r of sessionRecs) {
                const status = (r.value as { status?: string } | undefined)?.status ?? 'open';
                if (status in sessionCounts) sessionCounts[status as keyof typeof sessionCounts]++;
                sessionCounts.total++;
            }
            moneySales = sumCheckoutSales(sessionRecs);
            // Operator platform-fee records for money sales (commerce.platform-fee.*).
            // Only the records commerce/platform-fee.ts writes count (sumPlatformFees; secaudit2026oct26).
            const { items: feeRecs } = await listAllMemoryPages(storage, { prefix: 'commerce.platform-fee.' });
            Object.assign(operatorMoneyFees, sumOperatorFees(feeRecs));
        } catch (err) { logger.warn('GET /v1/admin/dashboard: commerce metrics must never break the dashboard', { error: String(err) }); }

        // Inflation rate = net new morsels over 30d as % of current supply
        const netNew30d = minted30d - burned30d;
        const inflationRate30d = totalMorsels > 0
            ? parseFloat(((netNew30d / totalMorsels) * 100).toFixed(2))
            : 0;
        const burnMintRatio = minted30d > 0
            ? parseFloat((burned30d / minted30d).toFixed(4))
            : 0;

        // §14.3: Health thresholds (Table 14.3)
        // Compute rates for threshold evaluation
        const recentWork30d = allWork.filter(w => new Date(w.createdAt) >= thirtyDaysAgo);
        const expiredWork30d = recentWork30d.filter(w => w.status === 'expired' || (w.status === 'pending' && new Date(w.ttlExpiresAt) < new Date()));
        const workExpiryRate = recentWork30d.length > 0
            ? parseFloat((expiredWork30d.length / recentWork30d.length).toFixed(4))
            : 0;

        const recentDisputes30d = allDisputes.filter(d => new Date(d.createdAt) >= thirtyDaysAgo);
        const disputeRate = recentWork30d.length > 0
            ? parseFloat((recentDisputes30d.length / recentWork30d.length).toFixed(4))
            : 0;

        // Agent churn: agents created in last 30d that have no work
        const newAgents30d = agents.filter(a => new Date(a.createdAt) >= thirtyDaysAgo);
        const churned30d = newAgents30d.filter(a =>
            !a.lastSeen || (now - new Date(a.lastSeen).getTime() > 7 * 86_400_000)
        );
        const agentChurnRate = newAgents30d.length > 0
            ? parseFloat((churned30d.length / newAgents30d.length).toFixed(4))
            : 0;

        type HealthZone = 'healthy' | 'watch' | 'danger';
        const warnings: { metric: string; zone: HealthZone; value: number; threshold: string; message: string }[] = [];

        function evaluateThreshold(metric: string, value: number, watchMin: number, dangerMin: number, direction: 'above' | 'below'): HealthZone {
            let zone: HealthZone = 'healthy';
            if (direction === 'above') {
                if (value >= dangerMin) zone = 'danger';
                else if (value >= watchMin) zone = 'watch';
            } else {
                if (value <= dangerMin) zone = 'danger';
                else if (value <= watchMin) zone = 'watch';
            }
            if (zone !== 'healthy') {
                warnings.push({
                    metric,
                    zone,
                    value,
                    threshold: `${direction === 'above' ? '>=' : '<='} ${zone === 'danger' ? dangerMin : watchMin} (${zone})`,
                    message: `${metric} is ${value} — ${zone} zone`,
                });
            }
            return zone;
        }

        // Thresholds per RFC Table 14.3
        // The burn-mint ratio measures a morsel economy, and there is none to measure when nothing was
        // minted in the window (the ratio is then 0, which read as danger) or on a place the store sold,
        // whose morsels only pace its owner's own agents. Neither raises a warning or the overall status;
        // the page leaves the row out (`applicable: false`). A new Solo place's admin page opened on a red
        // DANGER about burned morsels (Solo walk 2026-12-02, B10).
        const bmrApplicable = minted30d > 0 && !(config.siteLinks?.purchasePlan ?? '').trim();
        const bmrZone: HealthZone = bmrApplicable ? evaluateThreshold('burn_mint_ratio', burnMintRatio, 0, 0.1, 'below') : 'healthy';
        const churnZone = evaluateThreshold('agent_churn_rate_30d', agentChurnRate, 0.3, 0.5, 'above');
        const expiryZone = evaluateThreshold('work_expiry_rate_30d', workExpiryRate, 0.1, 0.25, 'above');
        const disputeZone = evaluateThreshold('dispute_rate_30d', disputeRate, 0.05, 0.15, 'above');

        // Overall health = worst zone
        const zones: HealthZone[] = [bmrZone, churnZone, expiryZone, disputeZone];
        const overallHealth: HealthZone = zones.includes('danger') ? 'danger' : zones.includes('watch') ? 'watch' : 'healthy';

        res.json(success(config.nodeId, {
            node_id: config.nodeId,
            uptime_seconds: Math.floor(process.uptime()),
            storage_type: config.storageProvider,
            health: {
                status: overallHealth,
                burn_mint_ratio: { value: burnMintRatio, zone: bmrZone, applicable: bmrApplicable },
                agent_churn_rate_30d: { value: agentChurnRate, zone: churnZone },
                work_expiry_rate_30d: { value: workExpiryRate, zone: expiryZone },
                dispute_rate_30d: { value: disputeRate, zone: disputeZone },
            },
            warnings,
            counts: {
                owners: owners.length,
                agents: agents.length,
                active_agents_24h: activeAgents,
                actions: actions.length,
                boards: boards.length,
                chat_instances: chatInstances.length,
            },
            economy: {
                total_morsels_in_circulation: totalMorsels,
                total_minted_all_time: totalMinted,
                total_burned_all_time: totalBurned,
                inflation_rate_30d_percent: inflationRate30d,
                burn_mint_ratio: burnMintRatio,
                transactions_today: transactionsToday,
                morsels_transacted_today: morselsTransactedToday,
                network_fees_today: networkFeesToday,
                burned_today: burnedToday,
                daily_allowances_issued_today: dailyAllowancesIssuedToday,
                welcome_bonus: config.welcomeBonus,
                daily_allowance: config.dailyAllowance,
                daily_allowance_cap: config.dailyAllowanceCap,
                burn_rate: config.burnRate,
                max_operator_mint_per_day: config.maxOperatorMintPerDay,
                commerce: {
                    enabled: config.commerceEnabled,
                    fee_mode: config.marketplaceFeeMode,
                    fee_percent: config.commerceFeePercent ?? config.marketplaceTransactionFeePercent,
                    checkout_sessions: sessionCounts,
                    pacing_volume_all_time: pacingVolumeAllTime,
                    pacing_volume_today: pacingVolumeToday,
                    // The 3.x names, mirroring the pacing volume until 4.0.0: morsels are not sales.
                    ...(legacyMorselFieldsLive() ? {
                        sales_volume_all_time: pacingVolumeAllTime,
                        sales_volume_today: pacingVolumeToday,
                        deprecated: { sales_volume_all_time: MORSEL_PRICE_DEPRECATION, sales_volume_today: MORSEL_PRICE_DEPRECATION },
                    } : {}),
                    operator_fees_all_time: operatorFeesAllTime,
                    operator_fees_today: operatorFeesToday,
                    // Real-money commerce (minor units per ISO currency), separate from morsels.
                    // Test payments are in none of the first three; money_test_volume says what they were.
                    money_volume: moneySales.volume,
                    money_refunds: moneySales.refunds,
                    money_test_volume: moneySales.test,
                    operator_money_fees: operatorMoneyFees,
                },
            },
            config: {
                port: config.port,
                jwt_ttl_seconds: config.jwtTtlSeconds,
            },
            ...(config.personalNodesEnabled ? await (async () => {
                const personalNodes = await storage.listPersonalNodes();
                let mailboxTotalBytes = 0;
                const statusCounts = { online: 0, offline: 0, degraded: 0, detached: 0 };
                for (const pn of personalNodes) {
                    statusCounts[pn.status] = (statusCounts[pn.status] ?? 0) + 1;
                    const stats = await storage.getMailboxStats(pn.nodeId);
                    mailboxTotalBytes += stats.totalBytes;
                }
                return {
                    personal_nodes: {
                        total: personalNodes.length,
                        max_slots: config.personalNodeMaxSlots,
                        ...statusCounts,
                        mailbox_total_bytes: mailboxTotalBytes,
                    },
                };
            })() : {}),
        }, [
            { description: 'View all agents', method: 'GET', url: '/v1/agents' },
            { description: 'Update config', method: 'PUT', url: '/v1/admin/config' },
        ]));
    });

    // GET /v1/admin/owners — full owners list with roles
    router.get('/v1/admin/owners', requireAuth(), requireOperator(storage), async (_req, res) => {
        const owners = await storage.listOwners();
        const agentsByOwner = await storage.getAgentsByOwners(owners.map(o => o.name));
        const avatars = await readAvatarsOrEmpty(storage, Object.values(agentsByOwner).flat().map(a => a.gaii), logger.warn.bind(logger), 'GET /v1/admin/owners');
        // A member account's home GHII is on its profile row: one read for the whole list, and only
        // when the list holds a member account.
        const homeGhiiOf = new Map<string, string>();
        if (owners.some(o => o.managedBy?.startsWith('federation:'))) {
            for (const g of await storage.listGHIIs()) {
                const home = g.externalIdentities?.[FEDERATION_PROVIDER];
                if (typeof home === 'string') homeGhiiOf.set(g.ownerName, home);
            }
        }
        // One read for the whole list, and only when an account in it is closed.
        const stoppedFor = owners.some(o => o.disabledAt) ? await stoppedClosings(storage) : new Map<string, string>();
        const result = owners.map(o => ({
            name: o.name,
            // `?? null` like disabled_at and managed_by below: without it the key vanishes from the
            // row whenever an owner has no display name, so a reader gets a different shape per
            // row and cannot tell "no display name" from "this node does not serve the field".
            display_name: o.displayName ?? null,
            roles: o.roles,
            agents: (agentsByOwner[o.name] ?? []).map(a => ({ gaii: a.gaii, display_name: a.displayName, avatar: avatars.get(a.gaii) ?? null, trust_score: a.trustScore })),
            created_at: o.createdAt,
            disabled_at: o.disabledAt ?? null,
            disabled_by: o.disabledBy ?? null,
            paid_contracts_stopped: !!o.disabledAt && stoppedFor.get(o.name) === o.disabledAt,
            managed_by: o.managedBy ?? null,
            home_ghii: o.managedBy?.startsWith('federation:') ? homeGhiiOf.get(o.name) ?? null : null,
        }));
        res.json(success(config.nodeId, { owners: result }));
    });

    // POST /v1/admin/owners/:name/disable — deactivate an account (BR-04): the account and its
    // knowledge remain, every credential acting in its name stops now, nothing new is minted.
    // An operator may deactivate another operator (offboarding is real), never themselves — a node
    // must not be able to lock out the person holding its keys with one mistyped call.
    // `stop_paid_contracts` also stops what its buyers have paid for, or lets it run again; without it
    // a paid contract runs to its end (services/owner/operator-close.ts).
    router.post('/v1/admin/owners/:name/disable', requireAuth(), requireOperator(storage), validateBody(OwnerDisableSchema, config.nodeId), async (req, res) => {
        const name = req.params.name as string;
        const r = await closeOwnerByOperator(storage, config, {
            target: name, by: req.auth!.owner, actorGaii: resolveIdentity(req.auth!, config.nodeId),
            stopPaidContracts: (req.body as z.infer<typeof OwnerDisableSchema>)?.stop_paid_contracts,
        });
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code, r.message));
            return;
        }
        emitChange('ghii');
        const result = r.result;
        res.json(success(config.nodeId, {
            name,
            disabled: true,
            sessions_revoked: result.sessionsRevoked,
            pats_revoked: result.patsRevoked,
            grants_revoked: result.grantsRevoked,
            paid_contracts_stopped: r.paidContractsStopped,
            buyers_told: r.buyersTold,
            ...(result.incomplete.length ? { incomplete: result.incomplete } : {}),
        }));
    });

    // POST /v1/admin/owners/:name/enable — reactivate. Clears the flag only: credentials revoked
    // by deactivation stay dead, the person signs in fresh.
    router.post('/v1/admin/owners/:name/enable', requireAuth(), requireOperator(storage), async (req, res) => {
        const name = req.params.name as string;
        const r = await reactivateOwnerByOperator(storage, name, req.auth!.owner,
            { config, actorGaii: resolveIdentity(req.auth!, config.nodeId) });
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code, r.message));
            return;
        }
        emitChange('ghii');
        res.json(success(config.nodeId, { name, disabled: false }));
    });

    // DELETE /v1/admin/owners/:name — erase an account the operator has already deactivated.
    // Two steps on purpose: an active account answers 409 ACCOUNT_ACTIVE, so this route never removes
    // the account of a person still using it (DELETE /v1/owners/:name keeps its operator half
    // unchanged). Never on yourself. The refusals live in the service,
    // shared with the MCP tool aimeat_admin_owner_delete.
    router.delete('/v1/admin/owners/:name', requireAuth(), requireOperator(storage), async (req, res) => {
        const name = req.params.name as string;
        const r = await eraseOwnerByOperator(storage, config, name, req.auth!.owner as string, resolveIdentity(req.auth!, config.nodeId));
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details));
            return;
        }
        emitChange('owners');
        emitChange('ghii');
        res.json(success(config.nodeId, { deleted: true, owner: name, agents_deleted: r.agentsDeleted, deletion_log: r.deletionLog, provider_access_left: r.accessLeft, ...erasedChatNote(r.deletionLog) }));
    });

    // DELETE /v1/admin/owners/:name/totp — take two-step sign-in off an account, without a code.
    //
    // The person's own removal door asks for a code, which is what somebody who lost their phone
    // and their backup codes does not have. Before this, that was the end of the account. The act
    // grants no access — the password still stands — but it writes an account event the person
    // reads, because a second factor disappearing quietly is the thing the factor exists to stop.
    // Never on yourself: the refusals live in the service, shared with the MCP tool.
    router.delete('/v1/admin/owners/:name/totp', requireAuth(), requireOperator(storage), async (req, res) => {
        const name = req.params.name as string;
        const r = await resetTotpByOperator(storage, name, req.auth!.owner as string, resolveIdentity(req.auth!, config.nodeId), config);
        if (!r.ok) {
            res.status(r.status).json(error(config.nodeId, r.code, r.message));
            return;
        }
        emitChange('totp');
        res.json(success(config.nodeId, { name, ghii: r.ghii, two_factor: false }));
    });

    // GET /v1/admin/ui — legacy URL, redirect to SPA
    router.get('/v1/admin/ui', (_req, res) => {
        res.redirect(301, '/v1/admin');
    });

    // GET /v1/admin/translations — serve locale JSON for admin dashboard
    router.get('/v1/admin/translations', requireAuth(), requireOperator(storage), (req, res) => {
        const lang = (req.query.lang as string) ?? 'en';
        const safeLang = lang.replace(/[^a-z]/gi, '').slice(0, 5) || 'en';
        try {
            const localesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../locales');
            const data = JSON.parse(readFileSync(resolve(localesDir, `${safeLang}.json`), 'utf8'));
            const dashboard = data.dashboard ?? {};
            res.json(success(config.nodeId, { locale: safeLang, translations: dashboard }));
        } catch {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Locale "${safeLang}" not found`));
        }
    });

    // POST /v1/admin/seed-examples — seed example packages into the system
    // Accepts either: JWT (operator role) OR admin password via x-admin-password header
    router.post('/v1/admin/seed-examples', async (req, res) => {
        // Auth: JWT operator OR admin password
        // System-seeded packages always use 'system' as author so they don't
        // appear in users' "my packages" lists.  Templates still show them.
        const operator = 'system';

        // Auth: JWT operator OR admin password
        if (await isOperatorCaller(storage, req.auth)) {
            // OK — operator JWT
        } else if (!await admitAdmin(req, res, () => {
            res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Requires operator JWT or admin password'));
        })) {
            // The admin session or the admin password, through the one check and its one count.
            return;
        }

        try {
            // The same function the boot runs (services/packages/compose/package-seeder.ts): a package whose bundled
            // content changed gets a new version, an unchanged one is left alone. This door used to
            // republish all of them, so every installer saw an update for a package that had not
            // changed, and a second press inside one minute collided on the version.
            const { syncExamplePackages } = await import('../services/packages/compose/package-seeder.js');
            // A node that does not publish the example packages withdraws them here too, as its boot does.
            const r = await syncExamplePackages(storage, `${operator}@${config.nodeId}`, { seed: config.seedExamplePackages });
            const seeded = [...r.created, ...r.updated].map(name => ({ name, packageGroupId: `${name}::${operator}` }));
            if (seeded.length > 0 || r.withdrawn.length > 0) emitChange('packages');
            if (r.failed.length > 0) {
                res.status(500).json(error(config.nodeId, 'SEED_FAILED',
                    `These example packages could not be published: ${r.failed.join(', ')}. The node log names the cause.`));
                return;
            }
            res.json(success(config.nodeId, { seeded, created: r.created, updated: r.updated, unchanged: r.unchanged, withdrawn: r.withdrawn }));
        } catch (e) {
            res.status(500).json(error(config.nodeId, 'SEED_FAILED', e instanceof Error ? e.message : 'Seed failed'));
        }
    });

    // ── Mount domain sub-routers ──
    router.use(adminConfigRouter(config, storage, provenance, consulService));
    router.use(adminKeyReencryptRouter(config, storage));
    router.use(adminBackupsRouter(config, storage));
    router.use(adminNodeUpdateRouter(config, storage));
    router.use(adminMonitoringRouter(config, storage, peers));
    router.use(adminAgentsRouter(config, storage));
    router.use(adminOwnerConnectorRouter(config, storage));
    router.use(adminMaintenanceRouter(config, storage, maintenanceCache));
    router.use(adminEconomyRouter(config, storage));
    router.use(adminMemoryRouter(config, storage));
    router.use(adminTestMoneyRouter(config, storage));

    return router;
}
