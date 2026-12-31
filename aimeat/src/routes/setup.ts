/**
 * @file src/routes/setup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description First-run node setup routes — serves the setup wizard, reports whether the node still
 *   needs an initial owner, and creates the first owner account (keypair, hashed password, owner JWT)
 *   before any owners exist; guarded by an optional setup-IP allowlist and, on a node whose base URL
 *   is not loopback, by the one-time setup code the start log prints (services/node/setup-code.ts).
 *
 * @structure
 *   - resolvePublicFile: locate a public/ asset from both src/ and dist/ layouts
 *   - setupRouter: builds the Express router, with a checkSetupIp gate and the setup-code refusal
 *   - GET /v1/setup/status: report whether setup is needed (no owners yet) and whether it needs the code
 *   - GET /v1/setup/wizard + POST /v1/setup/init: serve the wizard and provision the first owner
 *   - POST /v1/setup/settings: save the server settings to a new .env and restart the node
 *
 * @version-history
 *   2026-12-31 -- POST /v1/setup/init checks the kind of the shown name and the size of it and of the
 *     imported key, with its own 400 INVALID_INPUT (security review portion 98).
 *   2026-12-25 -- The first account's app agent is stored with the node's default agent permissions, the
 *     list every other account's app agent gets; it was stored with none given, which PostgreSQL kept as
 *     every permission and SQLite as no list (security review portion 58, C5).
 *   2026-12-22 -- The first account waits until a removed agent of its app agent's name is cleared
 *     (services/agent/free-name.ts; security review portion 31, round 11).
 *   2026-12-23 -- POST /v1/setup/init writes the account through createAccountRows: of two requests at
 *     once one makes the operator and the other is answered ALREADY_CONFIGURED, the welcome bonus is
 *     the person's and not the app agent's, and the account has its first feed row. Its token belongs
 *     to a session, so ending the sessions ends it (security review portion 45, F-c8ab87e0bc,
 *     F-703ca6199d, C3). The setup code is asked of another site's page (F-08237601af).
 *   2026-12-16 -- A settings save and a first account exclude each other (services/node/setup-code.ts
 *     beginRestart, beginFirstAccount): an init whose password was being hashed when the settings were
 *     saved is refused 409 SETTINGS_NOT_APPLIED instead of writing the account on the old node id,
 *     and a settings save while an account is being written is refused 409 SETUP_BUSY.
 *   2026-12-16 -- POST /v1/setup/settings saves the server settings (node id, node type, port, genesis
 *     URL) to a new .env and restarts the node (services/node/lifecycle.ts requestRestart), before
 *     the first account exists; POST /v1/setup/init refuses 409 SETTINGS_NOT_APPLIED when a setting
 *     it is sent differs from the running one, and no longer writes .env. Created on the running
 *     node id, the first account kept the old id in its address after the restart applied the new
 *     one. GET /v1/setup/status adds genesisUrl and, while setup is needed, lockedSettings: the
 *     settings the node read from a .env, its environment, a start option or a configuration file,
 *     which the setup does not change. The .env goes where the start looks for one
 *     (config/env-file-at-start.ts); in a built package it went to dist/.env, which no start read.
 *   2026-12-15 -- POST /v1/setup/init takes the first operator's password by the rule every other route
 *     uses (validatePasswordStrength: eight characters, an upper- and a lower-case letter, a digit, not
 *     a common password), still answering 400 INVALID_INPUT (coherence C5).
 *   2026-10-27 -- The status and POST /v1/setup/init read fromNodeMachine(req): a request the node replays onto loopback for a remote agent is not this machine's own (secaudit2026oct26).
 *   2026-10-27 -- The status and POST /v1/setup/init read requestFromThisMachine: a forwarded request, or one with a Host that is not loopback, is asked for the code (secaudit2026oct26).
 *   v1.10.0 -- 2026-10-23 -- The status and POST /v1/setup/init read the request's socket address: a loopback base URL waives the setup code only for a request from loopback (secaudit2026oct22).
 *   v1.9.0 -- 2026-10-18 -- A new agent gets the node's classification.agent_clearance_default as its clearance (plan doc-mvdipuyqraas, L2.1).
 *   v1.8.0 -- 2026-10-18 -- The first account's app agent is tagged `unlisted` when visibility.agent_listed_default is off (plan doc-mvcn6c7e4e5q, V5.8).
 *   v1.7.2 -- 2026-10-16 -- ALREADY_CONFIGURED no longer clears the setup code: while the node has no
 *     operator the self-heal paths still need it (Jouni, 2026-10-16).
 *   v1.7.1 -- 2026-10-16 -- The code refusal is setupCodeRefusal (services/node/setup-code.ts), the one the
 *     registration routes answer for the first account too (Jouni, 2026-10-16).
 *   v1.7.0 -- 2026-10-16 -- On a node whose base URL is not loopback, POST /v1/setup/init takes
 *     `setupCode`, the one-time code the start log prints while the node has no owner, and refuses
 *     403 SETUP_CODE_REQUIRED without it and SETUP_CODE_INVALID with a wrong one, before it reads
 *     anything else; the code is used once, in one synchronous step before the owner is created.
 *     GET /v1/setup/status says `setupCodeRequired`. The setup was open to any address, so whoever
 *     reached a fresh public node first became its operator (Jouni, 2026-10-16).
 *   v1.6.1 -- 2026-10-16 -- The owner row and the GHII profile are written in one transaction (QA audit E6-02).
 *   v1.6.0 -- 2026-10-16 -- POST /v1/setup/init answers `settings` (per node setting: unchanged,
 *     written to .env for the next start, or not written because a .env exists or the write failed)
 *     and `restart_required`, and its message says "complete" only when nothing was dropped; dropped
 *     settings are logged at warn level. GET /v1/setup/status also gives nodeType and port, the
 *     wizard's defaults. The answer said "Node setup complete" while the settings were dropped
 *     (QA audit F1-03).
 *   2026-10-16 — Caught errors are logged with errorFields(err), so the line carries the message and the stack instead of {} (QA audit E1-04).
 *   v1.5.0 -- 2026-10-09 -- The node settings (nodeId, nodeType, genesisUrl, locale) are checked by
 *     services/node/setup-env.ts before anything is created, and .env is written through its one writer
 *     at mode 0600. A line break in any of them used to add a variable to .env (secrets audit
 *     2026-10-09, S1).
 *   v1.4.0 -- 2026-09-08 -- The `anonymous` system owner does not count as an owner: in anonymous
 *     mode a node nobody had set up reported itself configured and refused its own setup.
 *   v1.3.0 -- 2026-09-06 -- Review item 2.8: /v1/setup/init mints an OWNER session, which is what
 *     the wizard does with it. It used to put roles ['agent','owner','operator'] on a token whose
 *     `sub` was an agent GAII, with scopes omitted (so ['*']) -- the last invariant-12 mint.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AimeatConfig } from '../config.js';
import type { Storage, OwnerRecord } from '../storage/interface.js';
import { generateKeyPair } from '../auth/keypair.js';
import { fromNodeMachine } from '../auth/loopback-pass.js';
import { issueJWT, generateSessionId } from '../auth/jwt.js';
import { createAccountRows, recordAccountCreated, OperatorExistsError, SetupCodeRefusedError } from '../services/owner/provisioning.js';
import { success, error } from '../middleware/envelope.js';
import { validateOwnerName, buildGAII } from '../utils/gaii.js';
import { hashPassword } from '../services/sign-in/password.js';
import { validatePasswordStrength } from '../utils/password-validation.js';
import { logger } from '../utils/logger.js';
import { errorFields } from '../utils/error-fields.js';
import { writePrivateFile } from '../utils/private-file.js';
import {
    parseSetupNodeSettings, buildSetupEnv, setupSettingOutcomes, setupMessage, changedSetupSettings,
    lockedSetupSettings, SETUP_SETTING_LABEL,
} from '../services/node/setup-env.js';
import { envFileAtStart } from '../config/env-file-at-start.js';
import { validateBody } from '../models/schemas.js';
import { SetupSettingsBody } from '../models/write-body-schemas.js';
import { canRestart, requestRestart } from '../services/node/lifecycle.js';
import { setupCodeGateFor, setupCodeRequired, setupCodeRefusal, SETUP_CODE_USED_MESSAGE, RESTART_PENDING_MESSAGE } from '../services/node/setup-code.js';
import { agentListingTags } from '../services/content-defaults.js';
import { newAgentClearance } from '../services/agent/clearance.js';
import { holdNameFree } from '../services/agent/free-name.js';

const __dirname_setup = dirname(fileURLToPath(import.meta.url));

/** Resolve a file from public/ directory (works from both src/ and dist/). */
function resolvePublicFile(filename: string): string | null {
    const candidates = [
        join(__dirname_setup, '..', '..', 'public', filename),      // dev: src/routes/../../public
        join(__dirname_setup, '..', '..', '..', 'public', filename), // dist: dist/src/routes/../../../public
    ];
    for (const p of candidates) {
        if (existsSync(p)) return p;
    }
    return null;
}

/** What the setup answers once the node has its first account. */
const ALREADY_CONFIGURED_MESSAGE = 'This node is already configured. Setup can only run once.';

/** The longest name and imported key of the first account, as openapi.yaml states them. */
const MAX_DISPLAY_NAME_CHARS = 500;
const MAX_PUBLIC_KEY_CHARS = 16_384;

/** Callback to invalidate the first-run cache when setup completes. */
export type SetupCompleteCallback = () => void;

export function setupRouter(config: AimeatConfig, storage: Storage, onSetupComplete?: SetupCompleteCallback): Router {
    const router = Router();

    // Phase 1.2 — IP restriction for setup endpoints
    const checkSetupIp = (req: import('express').Request, res: import('express').Response): boolean => {
        const allowedIps = config.setupAllowedIps;
        if (allowedIps.length === 0) return true;  // No restriction if not configured
        const clientIp = req.ip ?? req.socket.remoteAddress ?? '';
        if (allowedIps.includes(clientIp) || allowedIps.includes('127.0.0.1') && (clientIp === '::1' || clientIp === '::ffff:127.0.0.1')) {
            return true;
        }
        res.status(403).json(error(config.nodeId, 'IP_RESTRICTED', 'Setup can only be done from an approved network. Ask whoever runs this node to allow your address.'));
        return false;
    };

    // The one-time setup code of a node others can reach (services/node/setup-code.ts). The start log
    // (index-start.ts) issues it through the same gate.
    const codeGate = setupCodeGateFor(config);

    // GET /v1/setup/status — Check if node needs setup
    router.get('/v1/setup/status', async (req, res) => {
        try {
            // The `anonymous` system owner is created at boot in anonymous mode and is nobody's:
            // counting it told a brand-new node it was already configured (2026-09-08,
            // e2e-setup-and-verification). owners.ts skips it the same way for the operator grant, and
            // operatorAccountState's anyOwner leaves it out (one EXISTS query, not the owner table).
            const needsSetup = !(await storage.operatorAccountState()).anyOwner;
            // nodeType and port are the wizard's defaults, so an untouched form matches the running node.
            // setupCodeRequired tells the wizard to ask for the code the start log printed. It is
            // this request's answer: from outside the machine a loopback node asks for it too.
            // lockedSettings: the settings the wizard shows but cannot change, each with the reason
            // (services/node/setup-env.ts lockedSetupSettings).
            res.json(success(config.nodeId, {
                needsSetup,
                setupCodeRequired: needsSetup && setupCodeRequired(config, fromNodeMachine(req)),
                nodeId: config.nodeId,
                nodeType: config.nodeType,
                port: config.port,
                genesisUrl: config.genesisUrl ?? null,
                ...(needsSetup ? { lockedSettings: lockedSetupSettings(process.env, envFileAtStart(), canRestart()) } : {}),
            }));
        } catch (err) {
            logger.error('Setup status check failed', errorFields(err));
            res.status(500).json(error(config.nodeId, 'INTERNAL', 'Failed to check setup status'));
        }
    });

    // GET /v1/setup/wizard — Serve the wizard HTML page with CSP nonce injection
    router.get('/v1/setup/wizard', (req, res) => {
        if (!checkSetupIp(req, res)) return;
        const htmlPath = resolvePublicFile('wizard.html');
        if (htmlPath) {
            let html = readFileSync(htmlPath, 'utf-8');
            // Inject CSP nonce into all script and style tags
            const nonce = res.locals.cspNonce as string || '';
            if (nonce) {
                html = html.replace(/<script(?=[ >])/g, `<script nonce="${nonce}"`);
                html = html.replace(/<style(?=[ >])/g, `<style nonce="${nonce}"`);
            }
            res.type('text/html').send(html);
        } else {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Setup wizard page not found'));
        }
    });

    // POST /v1/setup/settings — save the server settings to a new .env and restart the node, before
    // the first account exists, so the account is created on them. The same checks as the init: no
    // owner yet, and the one-time code on a node others can reach, which this route checks and does
    // not use (the restart hands it to the new process, server-bootstrap/relaunch.ts).
    router.post('/v1/setup/settings', (req, res, next) => { if (checkSetupIp(req, res)) next(); }, validateBody(SetupSettingsBody, config.nodeId), async (req, res) => {
        try {
            if ((await storage.operatorAccountState()).anyOwner) {
                res.status(403).json(error(config.nodeId, 'ALREADY_CONFIGURED', ALREADY_CONFIGURED_MESSAGE));
                return;
            }
            const codeRefusal = setupCodeRefusal(config, req.body?.setupCode, fromNodeMachine(req));
            if (codeRefusal) {
                res.status(403).json(error(config.nodeId, codeRefusal.code, codeRefusal.message));
                return;
            }
            const parsed = parseSetupNodeSettings(req.body);
            if (!parsed.ok) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.problem));
                return;
            }
            const changed = changedSetupSettings(parsed.settings, config);
            if (changed.length === 0) {
                res.json(success(config.nodeId, {
                    restarting: false,
                    settings: setupSettingOutcomes(parsed.settings, config, { written: true }),
                    message: 'Nothing to save: the server already runs with these settings.',
                }, [{ description: 'Create the first account', method: 'POST', url: '/v1/setup/init' }]));
                return;
            }
            // Refuse before writing: a setting the restart would not change stays as it is.
            const locks = lockedSetupSettings(process.env, envFileAtStart(), canRestart());
            const locked = changed.filter(s => locks[s]);
            const target = envFileAtStart()?.writeTo;
            if (locked.length > 0 || !target) {
                res.status(409).json(error(config.nodeId, 'SETTING_LOCKED',
                    locked.map(s => `${SETUP_SETTING_LABEL[s]}: ${locks[s]}`).join(' ') || 'This server cannot save its settings.'));
                return;
            }
            if (existsSync(target)) {
                res.status(409).json(error(config.nodeId, 'SETTING_LOCKED', 'A .env file appeared after the server started, and the setup does not overwrite it. Restart the server to use it.'));
                return;
            }
            // From here on no first account starts in this process, and none is being written now
            // (services/node/setup-code.ts beginRestart): one written meanwhile would keep the old node id.
            if (!codeGate.beginRestart()) {
                res.status(409).json(error(config.nodeId, 'SETUP_BUSY', 'An account is being created on this server right now. Wait a moment, then try again.'));
                return;
            }
            try {
                writePrivateFile(target, buildSetupEnv(parsed.settings, config, new Date().toISOString()));
            } catch (writeErr) {
                codeGate.cancelRestart();
                throw writeErr;
            }
            logger.info('Setup wizard saved the server settings to .env; the node restarts now', {
                path: target, settings: changed.map(s => SETUP_SETTING_LABEL[s]),
            });
            const port = parsed.settings.port ?? config.port;
            // The answer first, then the restart: the stop drains this request before it closes.
            res.once('finish', () => { requestRestart(); });
            res.status(202).json(success(config.nodeId, {
                restarting: true,
                settings: setupSettingOutcomes(parsed.settings, config, { written: true }),
                port,
                message: `Saved: ${changed.map(s => SETUP_SETTING_LABEL[s]).join(', ')}. The server restarts now and uses them; then create the first account.`,
            }, [{ description: 'Wait until the server answers with the new settings', method: 'GET', url: '/v1/setup/status' }]));
        } catch (err) {
            logger.error('Setup settings failed', errorFields(err));
            res.status(500).json(error(config.nodeId, 'INTERNAL', 'The settings could not be saved. Please try again.'));
        }
    });

    // POST /v1/setup/init — First-run initialization
    router.post('/v1/setup/init', async (req, res) => {
        if (!checkSetupIp(req, res)) return;
        try {
            // Guard: only works when no owners exist (the `anonymous` system owner is not one)
            if ((await storage.operatorAccountState()).anyOwner) {
                // The code stays: while the node has no operator, the self-heal that makes the next
                // account or sign-in the operator still needs it (services/owner/provisioning.ts).
                res.status(403).json(error(config.nodeId, 'ALREADY_CONFIGURED', ALREADY_CONFIGURED_MESSAGE));
                return;
            }

            // On a node others can reach, the one-time code from the start log, before anything else
            // is read (services/node/setup-code.ts; Jouni, 2026-10-16).
            const fromLoopback = fromNodeMachine(req);
            const codeRefusal = setupCodeRefusal(config, req.body?.setupCode, fromLoopback);
            if (codeRefusal) {
                res.status(403).json(error(config.nodeId, codeRefusal.code, codeRefusal.message));
                return;
            }

            const { owner } = req.body ?? {};

            // The node settings go into .env, so each is held to a value the node takes and refused
            // with a quote or a line break in it, before anything is created (secrets audit
            // 2026-10-09, S1: a line break used to add any variable to the file).
            const nodeSettings = parseSetupNodeSettings(req.body);
            if (!nodeSettings.ok) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nodeSettings.problem));
                return;
            }
            const { locale } = nodeSettings.settings;
            // The account is created on the settings the node runs with. A setting that differs is
            // saved first, with POST /v1/setup/settings and the restart it starts; created here, the
            // account kept the old node id in its address after the restart.
            if (codeGate.restartPending) {
                res.status(409).json(error(config.nodeId, 'SETTINGS_NOT_APPLIED', RESTART_PENDING_MESSAGE));
                return;
            }
            const changed = changedSetupSettings(nodeSettings.settings, config);
            if (changed.length > 0) {
                res.status(409).json(error(config.nodeId, 'SETTINGS_NOT_APPLIED',
                    'Save the server settings first and let the server restart. Then create the account.',
                    409, { settings: changed, save_with: 'POST /v1/setup/settings' },
                    [{ description: 'Save the settings and restart the server', method: 'POST', url: '/v1/setup/settings' }]));
                return;
            }

            // Validate owner object
            if (!owner || typeof owner !== 'object') {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'owner object is required'));
                return;
            }

            const { username, displayName, password, importPublicKey } = owner;

            // Validate username
            if (!username || typeof username !== 'string') {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'owner.username is required'));
                return;
            }

            const nameError = validateOwnerName(username);
            if (nameError) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nameError));
                return;
            }

            // Validate password
            if (!password || typeof password !== 'string') {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'owner.password is required'));
                return;
            }

            // The password rule every other route that sets a password asks (utils/password-validation.ts),
            // for the node's most powerful account too: this route asked only for eight characters, so
            // "12345678" made the first operator (coherence C5). The code stays INVALID_INPUT.
            const weak = validatePasswordStrength(password);
            if (weak) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', weak));
                return;
            }

            // Validate importPublicKey if provided
            if (importPublicKey !== undefined && (typeof importPublicKey !== 'string' || importPublicKey.trim().length === 0)) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'owner.importPublicKey must be a non-empty string'));
                return;
            }
            // The sizes openapi.yaml states. The body guard leaves this route to its own answers
            // (data/openapi-body-modes.ts, OPEN_CHECKED_ROUTES).
            if (typeof importPublicKey === 'string' && importPublicKey.length > MAX_PUBLIC_KEY_CHARS) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `owner.importPublicKey must be at most ${MAX_PUBLIC_KEY_CHARS} characters`));
                return;
            }
            if (displayName !== undefined && displayName !== null && (typeof displayName !== 'string' || displayName.length > MAX_DISPLAY_NAME_CHARS)) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `owner.displayName must be text of at most ${MAX_DISPLAY_NAME_CHARS} characters`));
                return;
            }

            const resolvedDisplayName = (typeof displayName === 'string' && displayName.length > 0)
                ? displayName
                : username;

            // 1. Get keypair: use imported public key or generate a new one
            let ownerPublicKey: string;
            if (typeof importPublicKey === 'string' && importPublicKey.trim().length > 0) {
                ownerPublicKey = importPublicKey.trim();
            } else {
                const keyPair = await generateKeyPair();
                ownerPublicKey = keyPair.publicKey;
            }

            // 2. Create owner with roles ['owner', 'operator'] (first owner = operator)
            // 3. ...and the GHII profile that holds the password, in ONE transaction with the owner
            //    row: written apart, a failure between them left a taken name nobody could sign in
            //    with, on the one node that has no other operator to remove it (QA audit E6-02).
            const now = new Date().toISOString();
            const ghii = `${username}@${config.nodeId}`;
            const passwordHash = await hashPassword(password);
            // Before the code and the account: this is a new name on the node, so nobody holds an agent of it.
            await holdNameFree({ storage, config }, buildGAII('app', username, config.nodeId));
            // createAccountRows (services/owner/provisioning.ts), the writer every account goes
            // through, takes the code in one synchronous step, so of two requests carrying it only
            // one creates the first owner, and gives it back when the owner cannot be created. In
            // the same step it asks whether a settings save came in while the password was hashed:
            // that save restarts the node on another id, and the account must not be written on the
            // old one. 'first-only' writes nothing when another request made the operator meanwhile.
            let ownerRecord: OwnerRecord;
            try {
                ({ owner: ownerRecord } = await createAccountRows(storage, config, {
                    name: username,
                    displayName: resolvedDisplayName,
                    publicKey: ownerPublicKey,
                    roles: ['owner', 'operator'],
                    createdAt: now,
                }, {
                    username,
                    nodeId: config.nodeId,
                    ghii,
                    displayName: resolvedDisplayName,
                    locale,
                    passwordHash,
                    verificationLevel: 0,
                    totpEnabled: false,
                    morselBalance: config.welcomeBonus,
                    createdAt: now,
                    updatedAt: now,
                }, { setupCode: req.body?.setupCode, fromLoopback, operator: 'first-only' }));
            } catch (err) {
                if (err instanceof OperatorExistsError) {
                    res.status(403).json(error(config.nodeId, 'ALREADY_CONFIGURED', ALREADY_CONFIGURED_MESSAGE));
                    return;
                }
                if (err instanceof SetupCodeRefusedError) {
                    if (err.code === 'SETTINGS_NOT_APPLIED') {
                        res.status(409).json(error(config.nodeId, err.code, err.message));
                        return;
                    }
                    // This request's code was right when it was checked above, so another one used it.
                    res.status(403).json(error(config.nodeId, 'SETUP_CODE_INVALID', SETUP_CODE_USED_MESSAGE));
                    return;
                }
                throw err;
            }
            recordAccountCreated(storage, config, ghii);

            // 4. Create a default agent for the owner
            const agentKeyPair = await generateKeyPair();
            const gaii = buildGAII('app', username, config.nodeId);
            const agentRecord = await storage.createAgent({
                name: 'app',
                owner: username,
                gaii,
                displayName: `${resolvedDisplayName}'s App Agent`,
                description: 'Default agent created during setup',
                capabilities: [],
                publicKey: agentKeyPair.publicKey,
                trustScore: 50,
                // The balance is the person's; an agent row always holds 0 (services/morsel/morsel.ts).
                morselBalance: 0,
                // As routes/ghii/web-verify.ts gives the app agent of every other account.
                defaultScopes: [...config.defaultAgentScopes],
                createdAt: now,
                lastSeen: now,
                // Tagged `unlisted` when new agents are listed nowhere (visibility.agent_listed_default, plan V5.8).
                ...agentListingTags(config),
                ...newAgentClearance(config),
            });

            // 5. Every setting sent equals the running one (refused above otherwise), so the answer
            //    reports each as unchanged and nothing waits for a restart.
            const settings = setupSettingOutcomes(nodeSettings.settings, config, { written: true });

            // 6. An OWNER session for auto-login, which is what the wizard does with it: it stores the
            //    token and sends the browser to the portal.
            //
            //    INVARIANT 12, and this was the last mint in the repo still breaking it. The token's
            //    `sub` was the AGENT's GAII while its roles were ['agent','owner','operator'], so the
            //    agent this wizard had just created carried the node's operator role — and `scopes`
            //    was omitted, which makes issueJWT default it to ['*'], the H-1 defect the other
            //    mints were corrected for in August. A role is granted, never inherited at mint time.
            //
            //    The roles are the OWNER RECORD's own, read rather than assembled: the first owner of
            //    a node really is its operator, and saying so from the record means this line cannot
            //    drift from what the account is.
            //
            //    The token names a session (security review portion 45, F-703ca6199d), as
            //    POST /v1/admin/setup/token's does: without one, signing out everywhere and a
            //    password change left it valid until it expired.
            const sessionId = generateSessionId();
            const expiresAt = new Date(Date.now() + config.jwtTtlSeconds * 1000).toISOString();
            const token = await issueJWT({
                sub: username,
                owner: username,
                node: config.nodeId,
                roles: ownerRecord.roles,
            }, config.jwtTtlSeconds, sessionId);
            await storage.createSession({ sessionId, gaii: username, owner: username, issuedAt: new Date().toISOString(), expiresAt });

            // 7. Invalidate first-run cache
            if (onSetupComplete) {
                onSetupComplete();
            }

            res.status(201).json(success(config.nodeId, {
                owner: {
                    name: ownerRecord.name,
                    displayName: ownerRecord.displayName,
                    roles: ownerRecord.roles,
                },
                agent: {
                    gaii: agentRecord.gaii,
                    name: agentRecord.name,
                },
                token,
                expires_at: expiresAt,
                message: setupMessage(settings),
                settings,
                restart_required: settings.some(o => o.restart_required),
            }, [
                { description: 'View your profile', method: 'GET', url: `/v1/ghii/${encodeURIComponent(ghii)}` },
                { description: 'Store data in memory', method: 'POST', url: '/v1/memory' },
                { description: 'Visit the portal', method: 'GET', url: '/v1/portal' },
            ]));
        } catch (err) {
            logger.error('Setup init failed', errorFields(err));
            res.status(500).json(error(config.nodeId, 'INTERNAL', 'Setup failed. Please try again.'));
        }
    });

    return router;
}
