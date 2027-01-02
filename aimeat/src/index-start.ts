/**
 * @file src/index-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat start` / `serve` runtime: asset self-heal, server listen + banner, WebSocket upgrade routing (personal tunnel / connector tunnel / realtime P2P + echat), and graceful shutdown. Extracted from index.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-29 — The comment on the x-aimeat-features header says what the header decides. Nothing executable changed.
 *   2026-12-29 — The version check runs at start and every 24 hours (server-bootstrap/update-check-round.ts).
 *   2026-12-27 — An idle connection stays open for 75 s, not Node's 5 s: a busy node reset requests that had
 *     arrived on a connection it was about to close.
 *   2026-12-26 — A realtime upgrade with no credential that anonymous mode lets in is counted per network
 *     address at REALTIME_UPGRADES_PER_MINUTE, as the shared anonymous agent is; it was counted by no limit
 *     (security review portion 74, F-6deb2f4833).
 *   2026-12-26 — The start log names the node's mode and each setting that contradicts it (consumer accounts phase 4).
 *   2026-12-26 — A tunnel whose feature the operator turned off takes no new socket, and its open ones are
 *     closed (server-bootstrap/tunnel-switch.ts; security review portion U8). So do the realtime rooms.
 *   2026-12-25 — An upgrade is authenticated without the wsQueryToken setting, and the Deprecation headers
 *     on the 101 answer are gone: a session token in the URL is always refused (auth/ws-upgrade.ts).
 *   2026-12-24 — A realtime and an echat socket join with who opened them (services/realtime/removal.ts whoJoins),
 *     so a room can show account names and keep a removed participant out (security review, items 32.3 and 32.4).
 *   2026-12-24 — The start removes the folders an earlier run's chat agent processes left (goose/process-store.ts).
 *   2026-12-24 — Before the restarted process starts, this one closes its storage: on Windows a restore could not
 *     replace a database file this process still held open.
 *   2026-12-24 — The upgrade of a home computer (/v1/home-computers/socket), and its connections close at the stop.
 *   2026-12-23 — The config files that could not be read go to createServer (security review portion 50, F-a16d8ed388).
 *   2026-12-23 — The dev mode warning reads the host of the base address (isThisMachineUrl), not its
 *     text (security review portion 50, F-b6f09e1f2b).
 *   2026-12-22 — security review portion 32. An upgrade enters through server-bootstrap/upgrade-entry.ts:
 *     a client that leaves while its credential is read no longer ends the process, and a Host header or
 *     path that is no address is answered 400. A signed-in realtime upgrade is counted per account
 *     (REALTIME_UPGRADES_PER_MINUTE), and one caller opens a share of the echat rooms (EchatDoor).
 *   2026-12-20 — The stop's drain is the operator's setting node.shutdown_drain_seconds (5 s by default),
 *     read when the stop begins, and the last resort is the drain plus 20 s (config/runtime.ts
 *     shutdownTimes); both were fixed at 5 s and 25 s.
 *   2026-12-17 — The start log lists the active extensions from the lean listing, without their action
 *     scripts (security review portion 27, C5).
 *   2026-12-16 — The connector tunnel upgrade asks tunnelHolderRefusal (services/connect-tunnel/connection.ts),
 *     the rule the attach frame asks too: the node's shared anonymous token is refused with 403 FORBIDDEN,
 *     and a refused owner token now carries that code as well (security review portion 21, F-be0c725465).
 *   2026-12-16 — The stop can end in a new process of the node instead of the exit: index-start registers
 *     it as the node's restart (services/node/lifecycle.ts setRestarter), which the setup route asks
 *     for after it saved the server settings, and a process a restart started stops when the one that
 *     started it is gone (server-bootstrap/relaunch.ts). After such a restart the setup code the
 *     person already entered keeps working, and the start log says so instead of printing a new one.
 *   2026-12-14 — A personal tunnel and a realtime or echat socket opened with a credential ask every 30 s
 *     whether the node still honours it, and close with 4401 `credential_revoked` when it does not, as
 *     the connect tunnel and the event stream already did (auth/socket-credential-watch.ts; C-4).
 *   2026-12-11 — The echat upgrade admits an account of this node by its credential (a single-use
 *     ticket from the /v1/echat page) whatever echat.anonymous says; without one it is refused with
 *     401 SIGN_IN_REQUIRED, not a bare 403, where anonymous chat is off or the node is signed-in-only.
 *   2026-12-06 — The listen callback starts the queued background start steps (server-bootstrap/after-listen.ts).
 *   2026-12-04 — The realtime upgrade admits a connection without a credential to a room its creator
 *     opened to visitors, while realtime.visitor_rooms is on, counted per address
 *     (realtime.visitor_joins_per_minute). Everything else answers as before.
 *   2026-11-05 — The TOTP key warning counts AIMEAT_ENCRYPTION_KEY_1 as a key (codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-04 — The stop reaches the workflow engine and the scheduler through nodeContext()
 *     (services/node-context.ts; codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — The stop releases this process's lease just before it closes the event bus, so another
 *     process takes over what it held at once (services/process-lease.ts; codebase analysis 2026-11-03,
 *     item HA 2.5).
 *   2026-11-04 — The stop closes the event bus between the node's processes last (services/process/bus-relay.ts
 *     stopBusRelays; codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   2026-11-04 — The listening server is handed to services/request-injector.ts, which gives it the
 *     node's requests to itself in process (codebase analysis 2026-11-03, item D-j).
 *   2026-11-04 — The stop drains first (server-bootstrap/drain.ts): readiness 503, no new connection,
 *     live streams ended, requests in flight finished within 5 s, then the background work and the
 *     buffers, and exit 0; a 25 s last resort and a second signal exit 1 (codebase analysis
 *     2026-11-03, HA stage 1).
 *   2026-11-02 — At start, AIMEAT_PASSWORD_SIGN_IN=off with no operator account that has a passkey or an
 *     identity provider link logs a SECURITY warning; the node still starts (services/sign-in/sign-in-policy.ts).
 *     So does AIMEAT_TWO_STEP_REQUIRED other than off with AIMEAT_TOTP_ENABLED=false.
 *   2026-10-27 — secaudit2026oct26 (services/realtime-upgrade-guards.ts): the realtime socket takes no
 *     frame larger than its size check can pass (1009), the personal tunnel has the connect tunnel's
 *     ceiling, an anonymous echat upgrade is counted by the client address Express's trust-proxy rule
 *     gives, and its room comes from EchatDoor (the visitors' room limit; a room nobody joined is
 *     closed when its handshake ends).
 *   2026-10-27 -- The node listens on AIMEAT_BIND_HOST when it is set; without it on every address, as
 *     before (secaudit2026oct26, local-profile-from-default-baseurl-on-network-reachable-listener).
 *   2026-10-25 — secaudit2026oct22: on a signed-in-only node the realtime upgrade refuses a verified
 *     credential that is not a node account (isNodeAccount) with 401 SIGN_IN_REQUIRED, as the REST
 *     content-access gate does; node accounts join by header and by ticket as before.
 *   2026-10-23 — The setup code is issued on every node without an operator, loopback included: a
 *     request from outside the machine is asked for it there too, and the line says so (secaudit2026oct22).
 *   2026-10-17 — A node set to signed-in content access refuses an anonymous realtime or echat
 *     upgrade, whatever the anonymous mode says (plan doc-mvcn6c7e4e5q V1).
 *   2026-10-16 — The setup code is issued while the node has no OPERATOR, not only no owner, because the
 *     no-operator self-heal grants the role too; the line says where to use it in each case (Jouni, 2026-10-16).
 *   2026-10-16 — A node whose base URL is not loopback and that has no owner issues the one-time setup
 *     code (services/node/setup-code.ts) and prints it in the start banner at warn level, with where to
 *     enter it; POST /v1/setup/init refuses without it (Jouni, 2026-10-16).
 *   2026-10-16 — The settings loadConfig() set aside reach createServer, which records them on the
 *     Security page (Jouni, decision 2026-10-16).
 *   2026-10-16 — The posture header says "this node": the test and dev mode warnings are reported on
 *     any node whose public URL is not a loopback address, not only on the public profile (QA audit S1-08).
 *   2026-10-16 — The shutdown handler stops the workflow engine's sweep and the scheduler, and waits
 *     up to 4 s for scheduled runs in progress (Scheduler.shutdown; QA audit E4-07).
 *   2026-10-15 — The shutdown handler flushes the write buffers through flushProcessBuffers, which
 *     also flushes the agent refusal notes; they were lost on shutdown before (feature-list audit #30).
 *   v1.10.0 — 2026-10-12 — The three WebSocket servers add the Deprecation headers to the 101 answer
 *     of an upgrade let in on ?token= (upgradeDeprecationHeaderLines, Core 2026-11 HTTP-07).
 *   v1.9.1 — 2026-10-09 — The TOTP start-up warning says what a node without either key does now:
 *     it refuses to set the factor up, rather than store the secret in plain text.
 *   v1.9.0 — 2026-10-09 — The three upgrade code paths read their credential through
 *     authenticateUpgrade (auth/ws-upgrade.ts): the Authorization header, a single-use ?ticket= from
 *     POST /v1/ws/ticket, or the deprecated ?token= while AIMEAT_WS_QUERY_TOKEN is on (secrets audit
 *     2026-10-09, d3). A refusal names its code in X-AIMEAT-Error. A realtime upgrade with a credential
 *     that fails is refused; only an upgrade with no credential falls back to anonymous mode.
 *   v1.9.0 — 2026-10-10 — The connect tunnel upgrade reads X-AIMEAT-Install-Name, the name the
 *     connector reports for its installation, and hands it to the tunnel manager.
 *   v1.8.0 — 2026-10-09 — The generated admin secret is no longer written to stderr. While the node
 *     has no owner it goes to a 0600 file, admin-setup-secret in the data directory, and the log
 *     names only the file; once the node has an owner a file left from an earlier boot is deleted
 *     (services/admin-setup-secret.ts; secrets audit 2026-10-09, 1.4).
 *   v1.8.0 — 2026-10-12 — The connect tunnel upgrade reads X-AIMEAT-Features, what the connector's
 *     crew runtime honours beyond its tools, and hands it to the tunnel manager.
 *   v1.7.0 — 2026-10-09 — One boot warning when the deprecated static TURN pair is set: it names
 *     AIMEAT_TURN_SECRET as the replacement (services/realtime/turn-credentials.ts).
 *   v1.6.1 — 2026-10-05 — The anonymous chat connection limit counts with services/rate-buckets.ts
 *     in place of a hand copy that never pruned its map (secaudit 2026-10, C5).
 *   v1.6.0 — 2026-10-02 — The connect tunnel upgrade reads X-AIMEAT-Run-Modes, the run modes the
 *     connector can honour, and hands them to the tunnel manager beside the install id.
 *   v1.5.0 — 2026-10-02 — Graceful shutdown flushes the scope-use record (services/scope-use.ts).
 *   v1.4.0 — 2026-09-29 — Graceful shutdown flushes the classification audit buffer (TARGET-082 V4).
 *   v1.3.0 — 2026-09-26 — A WebSocket upgrade runs as this node (runAsNode, utils/gaii.ts), so it
 *     answers for this node also in a process that serves more than one node. The handler body is
 *     onUpgrade, unchanged. One node per process in production, so nothing there changes.
 *   v1.2.0 — 2026-09-24 — The personal tunnel upgrade asks the question its anchor door asks: is this
 *     the account holder in person (isOwnerPrincipal). It verified the token and then found the node
 *     by the token's owner NAME, so any of the owner's agents, and a visitor from another node sharing
 *     the name, took the tunnel over; a new socket replaces the live one (secaudit 2026-09, found in
 *     verification).
 *   v1.1.0 — 2026-09-17 — A failed listen is reported and ends the process. Express 5 hands the
 *     listen error to the same callback as success, and the banner used to print over it.
 *   v1.0.0 — 2026-07-13 — Extracted from index.ts (max-file-lines)
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { createServer, type ConfigSources } from './server.js';
import { securityPostureWarnings } from './config.js';
import type { AimeatConfig } from './config-types.js';
import { logger } from './utils/logger.js';
import { isThisMachineUrl } from './utils/blocked-ip.js';
import { runAsNode, localAccountName, resolveIdentity } from './utils/gaii.js';
import { turnDeprecationWarning } from './services/realtime/turn-credentials.js';
import { adminSetupSecretDir, syncAdminSetupSecretFile } from './services/node-admin/setup-secret.js';
import { setupCodeGateFor, setupCodeRequired } from './services/node/setup-code.js';
import { signedInOnly } from './config/visibility.js';
import { nodeModeConflicts } from './config/node-mode.js';
import { passwordOffLockoutWarning, twoStepWithoutTotpWarning } from './services/sign-in/sign-in-policy.js';
import { trackRequests, drainServer } from './server-bootstrap/drain.js';
import { noteListeningServer } from './services/request/injector.js';
import { runAfterListen } from './server-bootstrap/after-listen.js';
import { startUpdateCheckRounds } from './server-bootstrap/update-check-round.js';
import { relaunchProcess, watchRelaunchParent, takeCarriedSetupCode, SETUP_CODE_CARRY_ENV } from './server-bootstrap/relaunch.js';
import { setRestarter } from './services/node/lifecycle.js';
import { shutdownTimes } from './config/runtime.js';
import { HOME_SOCKET_PATH } from './services/home-link-record/contract.js';
import { homeHubOf, stopHomeLinks } from './services/home-link/start.js';
import { homeSocketUpgrade } from './services/home-link/upgrade.js';

/** How long shutdown waits for scheduled runs in progress; it runs beside the request drain. */
const SCHEDULER_SHUTDOWN_GRACE_MS = 4000;

/**
 * Start an AIMEAT node. Runs the post-upgrade asset self-heal, launches the HTTP
 * server (with the node banner + security posture warnings), wires the WebSocket
 * upgrade handler for the personal tunnel / connector forward tunnel / realtime P2P
 * rooms, and registers the graceful-shutdown handlers. Preserves the exact startup
 * sequence of the original inline block in index.ts.
 *
 * @param pkgRoot Package root (aimeat/ dir) — used to read package.json for the version.
 */
export async function runStart(config: AimeatConfig, sources: ConfigSources, pkgRoot: string): Promise<void> {
  const { envKeys, fileKeys, cliKeys, fileName, unreadFiles, settingFallbacks } = sources;

  // Self-heal runtime assets after a package upgrade. The server serves
  // CWD/{public,locales,static} ahead of the package's own copies, so an
  // `npm i -g aimeat@latest` alone would keep serving the pages/translations
  // scaffolded by the previous version. Refresh them here (operator edits preserved)
  // so the upgrade is the only step — no manual `aimeat update` to remember.
  try {
    const { autoHealAssets, findPackageRoot } = await import('./cli/scaffold.js');
    const assetsRoot = findPackageRoot(dirname(fileURLToPath(import.meta.url)));
    if (assetsRoot) {
      let pkgVersion = '0.0.0';
      try {
        pkgVersion = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf-8')).version as string;
      // eslint-disable-next-line aimeat/no-silent-catch -- leave 0.0.0 — still distinct from any real manifest version
      } catch { /* leave 0.0.0 — still distinct from any real manifest version */ }
      const healed = autoHealAssets(assetsRoot, process.cwd(), pkgVersion);
      if (healed && (healed.copied + healed.updated) > 0) {
        logger.info(`📦 Refreshed ${healed.copied + healed.updated} runtime file(s) for aimeat v${pkgVersion} — pages & translations are up to date.`);
        if (healed.skippedModified > 0) {
          logger.info(`   Your own edits were kept (${healed.skippedModified} customized file${healed.skippedModified === 1 ? '' : 's'} preserved).`);
        }
      }
    }
  } catch (err) {
    logger.warn(`Asset self-heal skipped: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Start the server
  // Auto-generate admin password if not set. It lives in memory for this process, and reaches a
  // person only through the 0600 file written below, never through a log.
  const generatedAdminSecret = config.adminPassword ? null : randomBytes(16).toString('base64url');
  if (generatedAdminSecret) config.adminPassword = generatedAdminSecret;
  const { app, tunnelManager, connectTunnelManager, realtimeManager, storage } = await createServer(config, { envKeys, fileKeys, cliKeys, fileName, unreadFiles, settingFallbacks });

  // The generated secret opens POST /v1/admin/setup/register, so it goes to a file only this
  // user can read, and only while the node has no owner (the `anonymous` system owner of
  // anonymous mode is nobody's and does not count). With an owner, or with a secret the operator
  // set, a file left from an earlier boot is deleted. Secrets audit 2026-10-09, 1.4.
  let hasOwner = true;
  let hasOperator = true;
  try {
    ({ anyOwner: hasOwner, anyOperator: hasOperator } = await storage.operatorAccountState());
    const written = syncAdminSetupSecretFile({ dir: adminSetupSecretDir(config), secret: generatedAdminSecret, hasOwner });
    if (written.action === 'written') {
      logger.info(`   Admin setup secret: written to ${written.path} (readable by this user only). Use it at ${config.baseUrl}/v1/admin/setup to create the first operator.`);
    } else if (written.action === 'removed') {
      logger.info(`   Admin setup secret file removed (${written.path}): the node has an owner, or an admin password is configured.`);
    }
  } catch (err) {
    logger.warn(`Admin setup secret could not be written to a file: ${err instanceof Error ? err.message : String(err)}. Set AIMEAT_ADMIN_PASSWORD to choose the secret yourself.`);
  }
  // A node that has no operator: every path that would make an account its operator (the first-owner
  // setup, the first registration, the no-operator self-heal at registration or sign-in) asks for this
  // one-time code, which only the start log carries (services/node/setup-code.ts; Jouni, 2026-10-16). It is
  // issued on a loopback node too, because a request from outside that machine is asked for it as well
  // (secaudit2026oct22; Jouni, 2026-10-23). Printed at warn level, so a node started with
  // AIMEAT_LOG_LEVEL=warn shows it.
  // After a restart the setup wizard asked for, the code the person already entered keeps working
  // (server-bootstrap/relaunch.ts), so the log does not print a new one.
  const carriedCode = takeCarriedSetupCode();
  const setupCodeCarried = !hasOperator && carriedCode !== null && setupCodeGateFor(config).adopt(carriedCode);
  const setupCode = !hasOperator && !setupCodeCarried ? setupCodeGateFor(config).issue() : null;
  // AIMEAT_BIND_HOST names the address; without it the node listens on every address, as before.
  const server = app.listen({ port: config.port, ...(config.bindHost ? { host: config.bindHost } : {}) }, (listenError?: Error) => {
    // Express 5 calls this for the server's 'error' event too, not only for 'listening'. Without
    // this check a node whose port was taken printed "AIMEAT node started", ran its schedulers and
    // served nothing, and the error was lost: every "node never bound its port" failure of the
    // nightly Postgres sweep from 2026-09-15 to 2026-09-17 was this. A node that cannot serve says
    // why and stops, so whatever supervises it sees the failure at once.
    if (listenError) {
      const code = (listenError as NodeJS.ErrnoException).code;
      logger.error(`AIMEAT node could not listen on port ${config.port}: ${code ?? ''} ${listenError.message}`.replace(/\s+/g, ' ').trim());
      if (code === 'EADDRINUSE') {
        logger.error(`Port ${config.port} is in use. Stop what holds it, or start this node with another port (--port or AIMEAT_PORT).`);
      }
      process.exit(1);
    }
    // The start steps that read a whole kind of rows run now, in the background (after-listen.ts).
    runAfterListen();
    startUpdateCheckRounds(storage, config);
    // ── Node type banner ──
    const bannerLabel =
      config.federationRole === 'operator' ? 'GENESIS-OPERATOR NODE' :
        config.federationRole === 'contributor' ? 'FEDERATION NODE' :
          config.nodeType === 'personal' ? 'PRIVATE NODE' :
            config.devMode ? 'DEV NODE' :
              'STANDALONE NODE';
    const pad = 4;
    const inner = bannerLabel.length + pad * 2;
    const line = '─'.repeat(inner + 2);
    logger.info('');
    logger.info(`   ┌${line}┐`);
    logger.info(`   │${' '.repeat(pad)}${bannerLabel}${' '.repeat(pad)}│`);
    logger.info(`   └${line}┘`);
    logger.info('');

    logger.info(`   ❤️  AIMEAT node started`);
    logger.info(`   Node ID:   ${config.nodeId}`);
    logger.info(`   Port:      ${config.port}`);
    logger.info(`   Storage:   ${config.storageProvider}${config.storageProvider === 'sqlite' ? ` (${config.sqlitePath})` : ''}`);
    logger.info(`   URL:       ${config.baseUrl}/`);
    logger.info(`   Protocol:  AIMEAT v1.3 | License: MIT`);
    if (config.anonymousMode) {
      logger.info(`   ⚠ ANONYMOUS MODE: No auth required — all agents share one memory space`);
      logger.info(`   Anonymous prompt: ${config.baseUrl}/v1/prompts/anonymous`);
      logger.info(`   Share with others: ${config.baseUrl}/v1/prompts/anonymous/share?format=text`);
    }
    if (tunnelManager) {
      logger.info(`   🔌 Personal Node tunnel: ws://localhost:${config.port}/v1/personal/tunnel`);
    }
    if (realtimeManager) {
      logger.info(`   📡 Realtime P2P rooms: ws://localhost:${config.port}/v1/realtime/ws`);
    }
    if (connectTunnelManager) {
      logger.info(`   🔗 Connector forward tunnel: ws://localhost:${config.port}/v1/connect/tunnel`);
    }
    logger.info(``);
    logger.info(`   Admin Setup: ${config.baseUrl}/v1/admin/setup`);
    if (setupCode) {
      logger.warn(hasOwner
        ? `   Setup code: ${setupCode}. This node has no operator: send it as setupCode when you register or sign in, and that account becomes the operator; it works once.`
        : `   Setup code: ${setupCode}. Enter it in the setup wizard at ${config.baseUrl}/v1/setup/wizard to create this node's first owner; it works once.`);
      if (!setupCodeRequired(config, true)) {
        logger.warn(`   The code is asked only from another machine or from outside a container (Docker); the setup from this machine itself needs none.`);
      }
    } else if (setupCodeCarried) {
      logger.warn(`   Setup code: the code from before the restart still works. Go on in the setup wizard at ${config.baseUrl}/v1/setup/wizard.`);
    }
    logger.info(`──────────────────────────────────────────────────────────`);

    // Security warnings
    if (config.totpEnabled && !config.encryptionKey && !config.totpSecretEncryptionKey && !config.encryptionKey1) {
      // A secret is never stored in plain text since 2026-10-09 (services/sign-in/totp.ts): without a key
      // the setup endpoint refuses instead.
      logger.warn('SECURITY: TOTP is enabled but neither AIMEAT_ENCRYPTION_KEY nor AIMEAT_TOTP_ENCRYPTION_KEY is set, so nobody can set up two-step sign-in.');
    }
    if (config.devMode) {
      const looksProduction = config.storageProvider !== 'memory' ||
        (config.baseUrl && !isThisMachineUrl(config.baseUrl));
      if (looksProduction) {
        logger.warn('SECURITY: Dev mode is ON with non-local configuration. Dev mode allows account wipe on duplicate registration.');
      }
    }
    const turnWarning = turnDeprecationWarning(config);
    if (turnWarning) logger.warn(`SECURITY: ${turnWarning}`);
    if (process.platform === 'win32' && !process.env.AIMEAT_KEY_PASSPHRASE) {
      logger.warn('SECURITY: Node key is stored unencrypted. Windows does not enforce Unix file permissions. Set AIMEAT_KEY_PASSPHRASE to encrypt.');
    }
    // Posture self-check: on a `public`-profile node, warn loudly on unsafe combinations so being
    // insecure on the internet is a conscious choice. Warn-only. See security-development-dna.md.
    const postureWarnings = securityPostureWarnings(config);
    if (postureWarnings.length > 0) {
      logger.warn(`SECURITY: this node has ${postureWarnings.length} risky setting(s) — override deliberately or harden:`);
      for (const msg of postureWarnings) logger.warn(`  • ${msg}`);
    }
    // A setting that takes away what the node's mode promises (config/node-mode.ts). Warned, and the node starts.
    for (const conflict of nodeModeConflicts(config)) logger.warn(`NODE MODE: ${conflict}`);
    // Password sign-in off with no operator who can sign in another way: warned, and the node starts
    // (services/sign-in/sign-in-policy.ts). It reads the store, so it is asked here, not in the sync check above.
    void passwordOffLockoutWarning(storage, config)
      .then(w => { if (w) logger.warn(`SECURITY: ${w}`); })
      .catch(err => logger.warn('the password sign-in lockout check did not run', { error: String(err) }));
    // Two-step sign-in required with TOTP off: warned, and the node starts.
    const twoStepWarning = twoStepWithoutTotpWarning(config);
    if (twoStepWarning) logger.warn(`SECURITY: ${twoStepWarning}`);

    // Log active service extensions and their instances
    // Lean: the log names actions by id, never their scripts (security review portion 27, C5).
    storage.listExtensions({ lean: true }).then(async (extensions) => {
      const active = extensions.filter(e => e.status === 'active');
      if (active.length === 0) return;

      logger.info('');
      for (const ext of active) {
        const instances = ext.instances?.supported
          ? await storage.listExtensionInstances(ext.name).catch(err => { logger.warn('runStart: continuing after a suppressed failure', { error: String(err) }); return []; })
          : [];
        const activeInstances = instances.filter(i => i.status === 'active');
        const actionIds = ext.actions.map(a => a.id).join(', ');

        logger.info(`   ────────────────────────────────────────────────────`);
        logger.info(`   Extension: ${ext.name} v${ext.version} [active]`);
        logger.info(`   Actions:   ${actionIds}`);
        if (ext.instances?.supported) {
          logger.info(`   Instances:  ${activeInstances.length} active / ${instances.length} total`);
          for (const inst of activeInstances) {
            const vis = (inst.config as Record<string, unknown>)?.visibility || 'public';
            logger.info(`     - ${inst.id} (${vis})`);
          }
        }
      }
      logger.info(`   ────────────────────────────────────────────────────`);
      logger.info('');
    }).catch(err => { logger.warn('vis: ignore', { error: String(err) }); });

    // Check and display maintenance mode warning
    storage.getMaintenanceMode().then(state => {
      if (state?.enabled) {
        logger.info('');
        logger.info(`   ┌──────────────────────────────────────────────────────┐`);
        logger.info(`   │  🚧 MAINTENANCE MODE IS ON                          │`);
        logger.info(`   │  Message: ${(state.message || '(none)').padEnd(41)}│`);
        logger.info(`   │  Since:   ${(state.enabledAt ?? 'unknown').padEnd(41)}│`);
        logger.info(`   │                                                      │`);
        logger.info(`   │  Run "aimeat maintenance off" to disable             │`);
        logger.info(`   └──────────────────────────────────────────────────────┘`);
        logger.info('');
      }
    }).catch(err => { logger.warn('vis: ignore', { error: String(err) }); });
  });
  // How long an idle connection stays open. With Node's default of 5 s, a process that is busy for a few
  // seconds closes connections before it reads the requests that arrived on them meanwhile, and their
  // callers get a connection reset. 75 s is over the 60 s that load balancers commonly keep one.
  server.keepAliveTimeout = 75_000;
  // The request counter the stop's drain reads, attached in the same tick as listen(), so it sees
  // every request (server-bootstrap/drain.ts).
  const requestTracker = trackRequests(server);
  // The node's requests to itself are handed to this server in process, as connections that are not
  // sockets, so they meet the same request counter and the same stop (services/request/injector.ts).
  noteListeningServer(config.port, server);

  // WebSocket upgrade handling for personal node tunnels + realtime P2P + connector forward tunnel
  const homeHub = homeHubOf(config.nodeId);
  if (tunnelManager || realtimeManager || connectTunnelManager || homeHub) {
    const { WebSocketServer } = await import('ws');
    const { authenticateUpgrade, refuseUpgrade } = await import('./auth/ws-upgrade.js');
    const { watchSocketCredential, SOCKET_REVOKED_CLOSE } = await import('./auth/socket-credential-watch.js');
    const { isAnonymousMode, isOwnerPrincipal } = await import('./auth/middleware.js');
    const { isNodeAccount } = await import('./services/audience.js');
    const { isAnonymousPrincipal } = await import('./auth/anonymous-principal.js');
    const { CONNECT_TUNNEL_PATH } = await import('./services/connect-tunnel/manager.js');
    const { tunnelHolderRefusal } = await import('./services/connect-tunnel/connection.js');
    const { realtimeMaxPayload, upgradeClientKey, visitorMayJoin, EchatDoor } = await import('./services/realtime/upgrade-guards.js');
    const { whoJoins } = await import('./services/realtime/removal.js');
    // Cap forward-tunnel frame size (ws defaults to 100 MiB). An authenticated
    // agent could otherwise buffer huge frames in memory (cheap DoS). Sized a
    // little above the largest JSON body the routes accept; bulk uploads use
    // presigned URLs, not the tunnel. The personal tunnel carries heartbeats and mailbox
    // acknowledgements, and has the same ceiling (secaudit2026oct26).
    const connectMaxPayload = (config.jsonBodyLimitLargeMb + 1) * 1024 * 1024;
    const tunnelWss = tunnelManager ? new WebSocketServer({ noServer: true, maxPayload: connectMaxPayload }) : null;
    // The realtime socket receives no frame larger than the room's size check can pass; the limit is
    // set again before each upgrade, so a saved realtime.max_message_size_bytes applies to the next
    // socket (services/realtime/upgrade-guards.ts; secaudit2026oct26).
    const realtimeWss = realtimeManager ? new WebSocketServer({ noServer: true, maxPayload: realtimeMaxPayload(config.realtimeMaxMessageSizeBytes) }) : null;
    const echatDoor = realtimeManager ? new EchatDoor(realtimeManager, config) : null;
    const connectWss = connectTunnelManager ? new WebSocketServer({ noServer: true, maxPayload: connectMaxPayload }) : null;

    // Echat anonymous connection rate limiter (10 connections per IP per minute). The counting is
    // services/rate-buckets.ts, which every limiter shares: the hand copy here never pruned its map,
    // so each new address stayed in memory for the life of the process (secaudit 2026-10, C5).
    const { rateBuckets } = await import('./services/rate-buckets.js');
    const echatTake = rateBuckets(60_000);
    const echatRateCheck = (ip: string): boolean => echatTake(`echat:${ip}`, 10).ok;
    const visitorTake = rateBuckets(60_000);
    // Signed-in realtime sockets one principal may open in a minute: a page that reconnects opens a few,
    // a load of tabs some dozens. A socket opened with a header needs no ticket request, so the HTTP
    // limits do not count it (security review portion 32).
    const REALTIME_UPGRADES_PER_MINUTE = 300;
    const accountTake = rateBuckets(60_000);

    const { watchSocketSwitch } = await import('./server-bootstrap/tunnel-switch.js');
    const personalOff = watchSocketSwitch(tunnelWss, config, 'personalNodes');
    const connectOff = watchSocketSwitch(connectWss, config, 'connectTunnel');
    const realtimeOff = watchSocketSwitch(realtimeWss, config, 'realtime');

    const onHomeSocket = homeHub ? homeSocketUpgrade(homeHub, request => upgradeClientKey(request, app.get('trust proxy fn') as Parameters<typeof upgradeClientKey>[1])) : null;

    const { onServerUpgrade } = await import('./server-bootstrap/upgrade-entry.js');
    const onUpgrade = async (request: IncomingMessage, url: URL, socket: Duplex, head: Buffer): Promise<void> => {
      // ── Personal tunnel upgrade ──
      if (url.pathname === '/v1/personal/tunnel' && tunnelManager && tunnelWss) {
        if (personalOff(socket)) return;
        try {
          // Header or single-use ticket (auth/ws-upgrade.ts).
          const auth = await authenticateUpgrade(request, url, 'personal-tunnel');
          if (auth.outcome === 'refused') { refuseUpgrade(socket, auth.status, auth.code, auth.message); return; }
          if (auth.outcome === 'none') { refuseUpgrade(socket, 401, 'AUTH_REQUIRED', 'Authentication required'); return; }
          const { payload } = auth;

          // The tunnel is the account holder's own, as POST /v1/personal/anchor is (requireRole
          // owner). The owner NAME alone is on every token of the account: its agents, its app
          // grants, and a visitor from another node that shares the local part. A new socket replaces
          // the live one, so any of them took the node's traffic over (secaudit 2026-09).
          if (!isOwnerPrincipal(payload)) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            socket.destroy();
            return;
          }

          const ownerName = (payload.owner as string) ?? '';
          const personalNode = await storage.getPersonalNodeByOwner(ownerName);
          if (!personalNode) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            socket.destroy();
            return;
          }

          tunnelWss.handleUpgrade(request, socket, head, (ws) => {
            tunnelManager.handleConnection(ws, personalNode.nodeId, ownerName, personalNode.agentGaiis);
            // Closed when the session it was opened with stops holding (auth/socket-credential-watch.ts).
            const stop = watchSocketCredential({
              token: auth.token, verified: payload, nodeId: config.nodeId,
              onEnded: () => ws.close(SOCKET_REVOKED_CLOSE.code, SOCKET_REVOKED_CLOSE.reason),
            });
            ws.once('close', stop);
          });
        } catch (err) {
          logger.warn('index-start: suppressed failure, continuing', { error: String(err) });
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      // ── Connector forward tunnel upgrade ──
      // Agent JWT (roles include 'agent') validated here; identity pinned to the
      // socket and the same raw token reused as the forward bearer. Express
      // middleware can't run on the raw upgrade, so verify manually like the
      // personal tunnel above.
      if (url.pathname === CONNECT_TUNNEL_PATH && connectTunnelManager && connectWss) {
        if (connectOff(socket)) return;
        try {
          // Header or single-use ticket (auth/ws-upgrade.ts). A ticket resolves to the token it was
          // minted with, which is reused as the forward bearer.
          const auth = await authenticateUpgrade(request, url, 'connect-tunnel');
          if (auth.outcome === 'refused') { refuseUpgrade(socket, auth.status, auth.code, auth.message); return; }
          if (auth.outcome === 'none') { refuseUpgrade(socket, 401, 'AUTH_REQUIRED', 'Authentication required'); return; }
          const { payload, token } = auth;
          // Only scoped external principals (agent OR ecosystem app) may hold a forward tunnel.
          // Owner/operator sessions bypass scopes and are not the connector's transport. The
          // tunnel manager keys by identity.sub, so a GEAI tunnel needs no further change. The node's
          // shared anonymous agent is refused too; the attach frame asks the same rule.
          const holderRefusal = tunnelHolderRefusal(payload);
          if (holderRefusal) { refuseUpgrade(socket, 403, 'FORBIDDEN', holderRefusal); return; }

          // Which installation this socket belongs to. A header rather than a claim in the
          // token, because it is a property of the MACHINE and the token is a property of the
          // agent: one credential is used from a laptop and a server, and the point is telling
          // those apart. Unsigned and untrusted by design — it decides which of an owner's OWN
          // daemons an offer goes to, and nothing else.
          const installHeader = request.headers['x-aimeat-install'];
          const installId = Array.isArray(installHeader) ? installHeader[0] : installHeader;
          // How the connector runs agents (`spawn`, `resident`), comma-separated. Also unsigned: it
          // decides only whether a proposed run mode is corrected to one the connector can run.
          const modesHeader = request.headers['x-aimeat-run-modes'];
          const runModes = Array.isArray(modesHeader) ? modesHeader[0] : modesHeader;
          // The name the connector reports for its installation (its host name unless the person
          // set one), URI-encoded. Unsigned as well: the owner reads it and nothing decides on it.
          const nameHeader = request.headers['x-aimeat-install-name'];
          const installName = Array.isArray(nameHeader) ? nameHeader[0] : nameHeader;
          // What the connector's crew runtime honours beyond its tools, comma-separated names.
          // Unsigned too: it decides what a page offers the connector's own owner, and which of the
          // owner's agents is asked as a crew runtime to check a proposed agent. So the node trusts no
          // permission word of that answer (services/agent/internal/proposal-scope-check.ts).
          const featuresHeader = request.headers['x-aimeat-features'];
          const features = Array.isArray(featuresHeader) ? featuresHeader[0] : featuresHeader;
          connectWss.handleUpgrade(request, socket, head, (ws) => {
            connectTunnelManager.handleConnection(ws, payload, token, installId ?? null, runModes ?? null, installName ?? null, features ?? null);
          });
        } catch (err) {
          logger.warn('index-start: suppressed failure, continuing', { error: String(err) });
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      // ── Realtime P2P upgrade ──
      if (url.pathname === '/v1/realtime/ws' && realtimeManager && realtimeWss && echatDoor) {
        if (realtimeOff(socket)) return;
        realtimeWss.options.maxPayload = realtimeMaxPayload(config.realtimeMaxMessageSizeBytes);
        // ── Echat anonymous connection ──
        const isEchat = url.searchParams.get('echat') === '1';
        if (isEchat) {
          const roomName = url.searchParams.get('room');
          if (!roomName) {
            socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
            socket.destroy();
            return;
          }
          // An account of this node joins with its own credential (the page's single-use ticket), whatever
          // echat.anonymous says. Without one, the socket is let in only where anonymous chat is on and
          // the node is not signed-in-only. A credential that fails is refused; it never falls back.
          let auth: Awaited<ReturnType<typeof authenticateUpgrade>>;
          try {
            auth = await authenticateUpgrade(request, url, 'realtime');
          } catch (err) {
            logger.warn('index-start: echat credential check failed', { error: String(err) });
            refuseUpgrade(socket, 401, 'AUTH_REQUIRED', 'The sign-in could not be checked. Sign in again.');
            return;
          }
          if (auth.outcome === 'refused') { refuseUpgrade(socket, auth.status, auth.code, auth.message); return; }
          const account = auth.outcome === 'verified' && isNodeAccount(auth.payload);
          if (!account && (!config.echatAnonymous || signedInOnly(config))) {
            refuseUpgrade(socket, 401, 'SIGN_IN_REQUIRED',
              'Encrypted chat on this node needs a sign-in to an account of this node. Sign in, and connect again.');
            return;
          }
          // Rate limit echat connections, signed in or not, per visitor: the address Express would give req.ip
          // (its trust-proxy rule), IPv6 by its /64. The socket address alone is the proxy's for every
          // visitor behind the documented same-host proxy (secaudit2026oct26).
          const clientKey = upgradeClientKey(request, app.get('trust proxy fn') as Parameters<typeof upgradeClientKey>[1]);
          if (!echatRateCheck(clientKey)) {
            refuseUpgrade(socket, 429, 'RATE_LIMITED', 'Too many chat connections from this network address. Try again in a minute.');
            return;
          }
          try {
            // The visitors' room limit, and a room nobody joined is closed once its handshake ends,
            // failed or not (services/realtime/upgrade-guards.ts EchatDoor; secaudit2026oct26).
            const opener = account && auth.outcome === 'verified' ? `account:${localAccountName(resolveIdentity(auth.payload, config.nodeId))}` : `address:${clientKey}`;
            const { room, settle } = await echatDoor.open(roomName, opener);
            socket.once('close', settle);
            if (socket.destroyed) settle();   // closed while the room was looked up
            const anonNick = 'anon-' + Math.random().toString(16).slice(2, 6);
            realtimeWss.handleUpgrade(request, socket, head, (ws) => {
              realtimeManager.handleUpgrade(ws, room.id, anonNick, false,
                whoJoins(auth.outcome === 'verified' ? auth.payload : null, config.nodeId, clientKey, request.headers['user-agent']));
              settle();
              // An account's socket ends with its credential, as the room socket below does.
              if (auth.outcome === 'verified') {
                const stop = watchSocketCredential({
                  token: auth.token, verified: auth.payload, nodeId: config.nodeId,
                  onEnded: () => ws.close(SOCKET_REVOKED_CLOSE.code, SOCKET_REVOKED_CLOSE.reason),
                });
                ws.once('close', stop);
              }
            });
          } catch (err: unknown) {
            if (err instanceof Error && err.message === 'ROOM_LIMIT_REACHED') {
              socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
            } else if (err instanceof Error && err.message === 'INVALID_ROOM_NAME') {
              socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
            } else {
              socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
            }
            socket.destroy();
          }
          return;
        }

        const roomId = url.searchParams.get('room');
        const nick = url.searchParams.get('nick') ?? 'anonymous';

        if (!roomId) {
          socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
          socket.destroy();
          return;
        }

        try {
          // Authenticate: Authorization header or single-use ticket (auth/ws-upgrade.ts). A credential
          // that fails is refused; only NO credential falls back to anonymous mode.
          const auth = await authenticateUpgrade(request, url, 'realtime');
          if (auth.outcome === 'refused') { refuseUpgrade(socket, auth.status, auth.code, auth.message); return; }
          // No credential and no anonymous mode: the one room that admits this connection is a room
          // its creator opened to visitors, on a node whose operator allows that
          // (realtime.visitor_rooms; services/realtime/upgrade-guards.ts visitorMayJoin). The socket
          // joins as a visitor: no identity, no token, the messages of that room only. A missing room
          // and a room closed to visitors get the same 401, as before this existed.
          let visitor = false;
          if (auth.outcome === 'none' && (!isAnonymousMode() || signedInOnly(config))) {
            if (!visitorMayJoin(realtimeManager.getRoom(roomId), config, signedInOnly(config))) {
              refuseUpgrade(socket, 401, 'AUTH_REQUIRED', 'Authentication required');
              return;
            }
            // Counted per address as req.ip would give it; the phones of one hall share one address,
            // so the operator sets the count (realtime.visitor_joins_per_minute, 0 is no limit).
            const perMinute = config.realtimeVisitorJoinsPerMinute;
            const clientKey = upgradeClientKey(request, app.get('trust proxy fn') as Parameters<typeof upgradeClientKey>[1]);
            if (perMinute > 0 && !visitorTake(`visitor:${clientKey}`, perMinute).ok) {
              refuseUpgrade(socket, 429, 'RATE_LIMITED', 'Too many connections without a sign-in from this network address. Try again in a minute.');
              return;
            }
            visitor = true;
          }
          // The REST content-access gate's rule on this path, where no Express middleware runs: a
          // signed-in-only node admits its own accounts, not an anonymous session minted while it
          // was open and not a visitor from another node (secaudit2026oct22).
          if (auth.outcome === 'verified' && signedInOnly(config) && !isNodeAccount(auth.payload)) {
            refuseUpgrade(socket, 401, 'SIGN_IN_REQUIRED',
              'This node shows its content to its own signed-in accounts only. Sign in to an account of this node, and connect again.');
            return;
          }

          // The node's shared anonymous agent is everybody without an account, so it is counted per address,
          // and so is a socket with no credential that anonymous mode let in. A visitor is counted above, at
          // the operator's own count (realtime.visitor_joins_per_minute), so it gets no second count here.
          const addressHolder = () => `address:${upgradeClientKey(request, app.get('trust proxy fn') as Parameters<typeof upgradeClientKey>[1])}`;
          const holder = auth.outcome !== 'verified' ? (visitor ? '' : addressHolder())
            : !isAnonymousPrincipal(auth.payload) ? `account:${localAccountName(resolveIdentity(auth.payload, config.nodeId))}`
              : addressHolder();
          if (holder && !accountTake(holder, REALTIME_UPGRADES_PER_MINUTE).ok) {
            refuseUpgrade(socket, 429, 'RATE_LIMITED', `At most ${REALTIME_UPGRADES_PER_MINUTE} realtime connections a minute for one account. Try again in a minute.`);
            return;
          }

          // Verify room exists
          const room = realtimeManager.getRoom(roomId);
          if (!room) {
            socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
            socket.destroy();
            return;
          }

          realtimeWss.handleUpgrade(request, socket, head, (ws) => {
            realtimeManager.handleUpgrade(ws, roomId, nick, visitor, whoJoins(auth.outcome === 'verified' ? auth.payload : null, config.nodeId,
              upgradeClientKey(request, app.get('trust proxy fn') as Parameters<typeof upgradeClientKey>[1]), request.headers['user-agent']));
            // A socket opened with a credential is closed when that credential stops holding; a visitor
            // or an anonymous-mode socket carries none (auth/socket-credential-watch.ts).
            if (auth.outcome === 'verified') {
              const stop = watchSocketCredential({
                token: auth.token, verified: auth.payload, nodeId: config.nodeId,
                onEnded: () => ws.close(SOCKET_REVOKED_CLOSE.code, SOCKET_REVOKED_CLOSE.reason),
              });
              ws.once('close', stop);
            }
          });
        } catch (err) {
          logger.warn('index-start: suppressed failure, continuing', { error: String(err) });
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      // ── A home computer that joined this node (services/home-link/upgrade.ts) ──
      if (url.pathname === HOME_SOCKET_PATH && onHomeSocket) {
        await onHomeSocket(request, socket, head);
        return;
      }

      // Unknown WebSocket path
      socket.destroy();
    };

    // An upgrade runs as THIS node (runAsNode, utils/gaii.ts). The server listens outside
    // createServer, so an upgrade arrives as no node, and this line gives it its node, also in a
    // process that serves more than one node. A production process serves one node, so nothing there
    // changes. An event that arrives later on the open socket arrives as no node again, and the socket
    // managers (connect-tunnel/manager.ts, personal-tunnel.ts, realtime-manager.ts) run each handler that
    // reaches storage or an identity as their node.
    onServerUpgrade(server, (request, url, socket, head) => runAsNode(config.nodeId, () => onUpgrade(request, url, socket, head)));

    if (tunnelManager) logger.info('WebSocket upgrade handler registered for /v1/personal/tunnel');
    if (realtimeManager) logger.info('WebSocket upgrade handler registered for /v1/realtime/ws');
    if (connectTunnelManager) logger.info('WebSocket upgrade handler registered for /v1/connect/tunnel');
  }

  // The folders of chat agent processes that a run of this node could not delete, because it was killed.
  const { removeLeftoverStores } = await import('./services/goose/process-store.js');
  void removeLeftoverStores(config);

  // Graceful shutdown: drain first, then stop the background work, write the buffers and exit 0.
  const { getStats: getStatsInstance } = await import('./services/stats.js');
  let stopping = false;
  // `then: 'restart'` ends the stop in a new process of the node instead of the exit
  // (server-bootstrap/relaunch.ts); the setup route asks for it through requestRestart().
  const handleShutdown = async (signal: string, then: 'exit' | 'restart' = 'exit') => {
    // A second signal during the stop is a person who does not want to wait: leave at once.
    if (stopping) { logger.warn(`Received ${signal} again during the stop; exiting now`); process.exit(1); }
    stopping = true;
    // The operator's drain (node.shutdown_drain_seconds), read now so a saved value counts at this stop;
    // the last resort follows it (config/runtime.ts shutdownTimes).
    const { drainMs, hardExitMs } = shutdownTimes(config.shutdownDrainSeconds);
    setTimeout(() => {
      logger.error(`The stop did not finish within ${hardExitMs / 1000} s; exiting`);
      process.exit(1);
    }, hardExitMs).unref();
    logger.info(`Received ${signal}: taking no new requests, finishing the ones in flight...`);
    // No new scheduled fire and no workflow sweep from here on; the runs in progress get a bounded
    // wait beside the request drain, and one still going after it is written to its run log as cut
    // off (Scheduler.shutdown).
    const { nodeContext } = await import('./services/node/context.js');
    nodeContext().workflow?.stop();
    const schedulerStopped = nodeContext().scheduler?.shutdown(SCHEDULER_SHUTDOWN_GRACE_MS)
      .catch(err => logger.warn('index-start: scheduler shutdown failed', { error: String(err) }));
    // Readiness 503, no new connection, live streams ended, requests in flight finished
    // (server-bootstrap/drain.ts).
    const drained = await drainServer(server, requestTracker, { timeoutMs: drainMs });
    logger.info(`Stop: ${drained.endedStreams} live stream(s) ended, requests drained in ${drained.waitedMs} ms`
      + (drained.cut > 0 ? `, ${drained.cut} cut at the ${drainMs / 1000} s limit` : ''));
    await schedulerStopped;
    // The chat agent is a child of this process; it goes when we go, or it is orphaned. After the
    // drain, so a chat turn in flight could finish.
    const { shutdownChat } = await import('./services/chat/session.js');
    shutdownChat();
    const statsInstance = getStatsInstance();
    if (statsInstance) await statsInstance.shutdown();
    // Every write buffer, the agent refusal notes included (server-bootstrap/process-buffers.ts).
    const { flushProcessBuffers } = await import('./server-bootstrap/process-buffers.js');
    await flushProcessBuffers();
    logger.info('Stop: buffered rows written');
    const { shutdownCache } = await import('./services/cache.js');
    shutdownCache();
    stopHomeLinks(config.nodeId);
    if (tunnelManager) await tunnelManager.shutdown();
    if (connectTunnelManager) await connectTunnelManager.shutdown();
    if (realtimeManager) await realtimeManager.shutdown();
    // This process's lease runs out now, so another process takes over what it held (the AI jobs
    // marked above, its workflow run locks) at once (services/process-lease.ts).
    const { releaseProcessLease } = await import('./services/process-lease.js');
    await releaseProcessLease();
    // Last before the exit: the events of the stop went to the other processes; then the listening
    // connection closes.
    const { stopBusRelays } = await import('./services/process/bus-relay.js');
    await stopBusRelays();
    logger.info('Server closed');
    if (then === 'restart') {
      const carry = setupCodeGateFor(config).carry();
      // This process waits while the new one runs, so it lets go of the database: a restore replaces
      // its file, which Windows refuses while anybody has it open.
      await (storage as unknown as { close?: () => unknown }).close?.();
      relaunchProcess(carry ? { [SETUP_CODE_CARRY_ENV]: carry } : {});
    }
    process.exit(0);
  };
  setRestarter(() => void handleShutdown('a restart the setup asked for', 'restart'));
  // A process a restart started stops when the process that started it is gone.
  watchRelaunchParent(() => void handleShutdown('the end of the process that started this one'));
  process.on('SIGTERM', () => void handleShutdown('SIGTERM'));
  process.on('SIGINT', () => void handleShutdown('SIGINT'));
  // Windows has no stop signal a process can catch (process.kill ends it at once), so a test node
  // started by a parent with an IPC channel takes the same stop as a message from that parent
  // (test/e2e-graceful-shutdown.ts). Only in test mode, and only the parent can send it.
  if (config.testMode && typeof process.send === 'function') {
    process.on('message', (msg) => { if (msg === 'aimeat:stop') void handleShutdown('the test stop message'); });
  }
}
