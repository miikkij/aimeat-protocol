/**
 * @file src/routes/admin/setup-register.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/admin/setup/register: the admin password's one job, creating the node's FIRST
 *   operator. Moved out of routes/admin.ts unchanged on 2026-11-02, when the setup-code check below
 *   would have put that file past the 800-line limit.
 *
 *   THE SETUP CODE. Every other route that makes the first operator (POST /v1/setup/init, the
 *   registration routes, an identity provider's first sign-in, the self-heal) asks for the one-time
 *   code the start log prints while the node has no operator (services/node/setup-code.ts). This route
 *   asked only for the admin password, so on a node others can reach, whoever held that password
 *   before the operator existed took the role without the code (IT adoption review, 2026-11-01;
 *   Jouni, 2026-11-02). It now asks for the code the same way, through createAccountRows: not
 *   from this machine to a loopback node (local development, the E2E runner, `pnpm sandbox`), and not
 *   once an operator exists. The code is checked and taken before any write, spent when the operator
 *   is written, and put back when the write fails. A provisioner that sets up a node from outside reads
 *   the code from the node's start log and sends it as `setupCode`.
 * @structure registerSetupRegisterRoute(router, deps) — the route, with the admin check passed in
 * @usage registerSetupRegisterRoute(router, { config, storage, rateLimiter: adminAuthLimit, admitAdmin });
 * @version-history
 *   2027-01-02 -- A display_name that is not text is refused, 400 INVALID_INPUT, before the account is made.
 *   2027-01-02 -- Every answer is the response envelope (Core 2027-01, HTTP-01). A success keeps its earlier
 *     top-level fields and a refusal its top-level `code`, for one release; `error` is the envelope's object.
 *   2026-12-23 -- The account is written through createAccountRows: of two registrations at once one
 *     makes the operator and the other is answered 410 SETUP_CLOSED, an error before the write leaves
 *     the setup code unused, and the account has its first feed row (security review portion 45,
 *     F-dad731cc0a, F-4d5370eb80, C3).
 *   v1.2.2 -- 2026-12-23 -- A taken name, an invalid name and a weak password carry a `code`, so the setup
 *     page says them in the reader's language. The `error` text is as before.
 *   v1.2.1 -- 2026-11-04 -- admitAdmin is async: the wrong-password count is kept in the node's storage
 *     (codebase analysis 2026-11-03, HA stage 2).
 *   v1.2.0 -- 2026-11-04 -- The admin check is admitAdmin, which answers its own refusal: a wrong
 *     password counts in the one count of services/admin-password.ts, and an address over it gets 429
 *     (codebase analysis 2026-11-03, item A12).
 *   v1.1.0 -- 2026-11-02 -- On a node without an operator, the one-time setup code as on every other
 *     first-operator route (SETUP_CODE_REQUIRED, SETUP_CODE_INVALID), unless the request comes from this
 *     machine to a loopback node.
 *   v1.0.0 -- 2026-11-02 -- Moved from routes/admin.ts unchanged.
 */
import type { Router, Request, Response, RequestHandler } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { besideEnvelope } from '../../middleware/flat-answer.js';
import { generateKeyPair } from '../../auth/keypair.js';
import { validateOwnerName } from '../../utils/gaii.js';
import { hashPassword } from '../../services/sign-in/password.js';
import { emitChange } from '../../services/event-bus.js';
import { validatePasswordStrength } from '../../utils/password-validation.js';
import { logger } from '../../utils/logger.js';
import { notText } from '../../utils/text-fields.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { adminSetupSecretDir, removeAdminSetupSecretFile } from '../../services/node-admin/setup-secret.js';
import { createAccountRows, recordAccountCreated, OperatorExistsError, SetupCodeRefusedError } from '../../services/owner/provisioning.js';
import { requestFromThisMachine } from '../../services/node/setup-code.js';

export interface SetupRegisterDeps {
    config: AimeatConfig;
    storage: Storage;
    rateLimiter: RequestHandler;
    /** The admin session (cookie or header) or the admin password in its header, as routes/admin.ts
     *  checks it (services/node-admin/password.ts). False when it answered the refusal itself. */
    admitAdmin: (req: Request, res: Response) => Promise<boolean>;
}

export function registerSetupRegisterRoute(router: Router, deps: SetupRegisterDeps): void {
    const { config, storage, rateLimiter, admitAdmin } = deps;
    const refuseClosed = (res: Response): void => {
        res.status(410).json(error(config.nodeId, 'SETUP_CLOSED',
            'This node already has an operator, so setup registration is closed. '
            + 'The new person creates an ordinary account (POST /v1/ghii), and an operator grants it the operator role '
            + 'on the admin page Accounts and operators (/v1/admin?tab=owners, Grant operator) or with POST /v1/admin/roles/grant.'));
    };

    const refuse = (res: Response, status: number, code: string, message: string): void => {
        res.status(status).json({ ...besideEnvelope(res, { code }), ...error(config.nodeId, code, message) });
    };

    // POST /v1/admin/setup/register — register owner (password-protected, no auth)
    router.post('/v1/admin/setup/register', rateLimiter, async (req, res) => {
        // Check admin session (cookie or header) or password via header (NOT query param)
        if (!await admitAdmin(req, res)) return;

        // The admin password creates the FIRST operator and nothing after it. Until 2026-10-09 this
        // route created an operator for anyone holding the password for the life of the process,
        // and a node without AIMEAT_ADMIN_PASSWORD wrote its generated password to stderr, so
        // reading the server log was enough to become an operator (secrets audit 2026-10-09, 1.4).
        // Refused before any write. The setting keeps the old behaviour for test nodes, whose
        // suites register several operators with the password.
        if (!config.adminSetupOpenAfterFirstOperator && (await storage.listOwners()).some(isOperatorAccount)) {
            refuseClosed(res);
            return;
        }

        const { name, display_name, password } = req.body ?? {};
        if (!name || typeof name !== 'string') {
            refuse(res, 400, 'INVALID_INPUT', 'name is required');
            return;
        }
        if (notText(req.body, ['display_name'])) {
            refuse(res, 400, 'INVALID_INPUT', 'display_name must be text');
            return;
        }

        const nameError = validateOwnerName(name);
        if (nameError) {
            refuse(res, 400, 'INVALID_NAME', nameError);
            return;
        }

        const existing = await storage.getOwner(name);
        if (existing) {
            refuse(res, 409, 'NAME_TAKEN', `Owner "${name}" already exists`);
            return;
        }

        // Refuse before you write: until 2026-09-08 the owner row was created first and the
        // password judged after, so a weak password answered 400 and left a half-made account
        // behind with the name taken (e2e-admin-doors-2). The strength check comes first now.
        // The password is required: the account-key sign-in was removed in 4.0.0, so an account
        // made here without one had no way to sign in (secaudit2026oct22; Jouni, 2026-10-23).
        if (typeof password !== 'string' || password.length === 0) {
            refuse(res, 400, 'INVALID_INPUT', 'password is required: the new operator signs in with the name and this password (POST /v1/ghii/login).');
            return;
        }
        const pwErr = validatePasswordStrength(password);
        if (pwErr) {
            refuse(res, 400, 'WEAK_PASSWORD', pwErr);
            return;
        }

        // Everything that can fail before the write comes before createAccountRows, which takes the
        // setup code: an error here leaves no code taken (security review portion 45, F-4d5370eb80).
        const keyPair = await generateKeyPair();
        const ghii = `${name}@${config.nodeId}`;
        const now = new Date().toISOString();
        const existingGhii = await storage.getGHIIByOwner(name);
        const passwordHash = existingGhii ? undefined : await hashPassword(password);

        // createAccountRows (services/owner/provisioning.ts) asks for the one-time setup code before
        // any write (header above), and writes the owner row, the GHII profile and the welcome bonus
        // together or not at all (QA audit E6-02). The account is an operator: 'first-only' writes
        // nothing when another request made the operator while the password was hashed.
        let owner;
        try {
            ({ owner } = await createAccountRows(storage, config, {
                name,
                displayName: display_name,
                publicKey: keyPair.publicKey,
                roles: ['owner', 'operator'],
                createdAt: now,
            }, {
                username: name,
                nodeId: config.nodeId,
                ghii,
                displayName: display_name ?? name,
                passwordHash,
                verificationLevel: 0,
                totpEnabled: false,
                morselBalance: config.welcomeBonus,
                createdAt: now,
                updatedAt: now,
            }, {
                setupCode: req.body?.setupCode, fromLoopback: requestFromThisMachine(req),
                operator: config.adminSetupOpenAfterFirstOperator ? 'as-given' : 'first-only',
                ...(existingGhii ? { existingProfile: existingGhii } : {}),
            }));
        } catch (err) {
            if (err instanceof SetupCodeRefusedError) {
                res.status(403).json(error(config.nodeId, err.code, err.message));
                return;
            }
            if (err instanceof OperatorExistsError) { refuseClosed(res); return; }
            throw err;
        }
        if (!existingGhii) recordAccountCreated(storage, config, ghii);
        const hasPassword = !!(existingGhii ? existingGhii.passwordHash : passwordHash);

        // The node has an owner now, so the boot's secret file has done its job (services/node-admin/setup-secret.ts).
        try {
            removeAdminSetupSecretFile(adminSetupSecretDir(config));
        } catch (err) {
            logger.warn('setup/register: the admin-setup-secret file could not be deleted', { error: String(err) });
        }

        const made = { owner: { name: owner.name, roles: owner.roles }, private_key: keyPair.privateKey, public_key: keyPair.publicKey, has_password: hasPassword };
        res.json({ ...besideEnvelope(res, made), ...success(config.nodeId, made) });
        emitChange('config');
    });
}
